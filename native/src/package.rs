//! Patch only text ranges in XML parts. Preserve media, drawings, charts,
//! relationships and styles by copying all untouched ZIP entries verbatim.
use crate::{
    document::{Field, Kind, MAX_FIELDS},
    hangul::delta,
};
use anyhow::{Context, Result, bail, ensure};
use roxmltree::{Document as Tree, Node, ParsingOptions};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Cursor, Read, Write},
    ops::Range,
    sync::Arc,
};
use zip::{ZipArchive, ZipWriter};

const MAX_XML: usize = 24 * 1024 * 1024;
const MAX_TREE: usize = 1_000_000;
const SST: &str = "xl/sharedStrings.xml";
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
type Span = Range<usize>;
type Change = (Span, String);

struct Run {
    body: Span,
    // Inserting text in a self-closing element requires preserving its prefix.
    empty_name: Option<Box<str>>,
    space: Option<Span>,
    len: usize,
}
struct Shared {
    at: Span,
    runs: Vec<Run>,
    value: Arc<str>,
}
struct Strings {
    entries: Vec<Shared>,
    end: usize,
    unique: Option<Span>,
}
enum Target {
    Text(Vec<Run>),
    Number(Span),
    Shared { slot: Span, index: usize },
    Locked,
}
struct Point {
    part: Arc<str>,
    target: Target,
}
#[derive(Default)]
pub struct Package {
    xml: BTreeMap<Arc<str>, String>,
    strings: Option<Strings>,
    targets: Vec<Point>,
}

fn parse(xml: &str) -> Result<Tree<'_>> {
    Ok(Tree::parse_with_options(
        xml,
        ParsingOptions {
            nodes_limit: MAX_TREE as u32,
            allow_dtd: false,
            ..Default::default()
        },
    )?)
}
fn element(n: Node<'_, '_>, name: &str) -> bool {
    n.is_element() && n.tag_name().name() == name
}
fn numbered(name: &str, prefix: &str) -> Option<usize> {
    name.strip_prefix(prefix)?
        .strip_suffix(".xml")?
        .parse()
        .ok()
}
fn load(zip: &mut Archive<'_>, key: &str, budget: &mut u64) -> Result<String> {
    let entry = zip.by_name(key)?;
    ensure!(
        entry.size() <= MAX_XML as u64 && entry.size() <= *budget,
        "문서의 XML 데이터가 너무 큽니다."
    );
    let mut xml = String::new();
    let cap = entry.size();
    entry.take(cap + 1).read_to_string(&mut xml)?;
    ensure!(xml.len() as u64 == cap, "손상된 문서 조각입니다.");
    *budget -= cap;
    Ok(xml)
}
fn append_run(
    node: Node<'_, '_>,
    xml: &str,
    runs: &mut Vec<Run>,
    value: &mut String,
    space: bool,
) -> Result<()> {
    ensure!(
        node.children().all(|n| n.is_text()),
        "특수 문자가 포함된 텍스트 개체입니다."
    );
    let raw = &xml[node.range()];
    let end = node.range().end;
    let (body, empty_name, tag_end) = if raw.ends_with("/>") {
        let name = raw[1..]
            .split([' ', '/', '\t', '\r', '\n'])
            .next()
            .context("텍스트 태그 오류")?;
        (end - 2..end, Some(Box::from(name)), end - 2)
    } else {
        let finish = node.range().start + raw.rfind("</").context("텍스트 태그 오류")?;
        let mut quote = None;
        let tag = raw
            .char_indices()
            .find_map(|(at, c)| {
                if Some(c) == quote {
                    quote = None;
                } else if quote.is_none() {
                    match c {
                        '\'' | '"' => quote = Some(c),
                        '>' => return Some(at),
                        _ => {}
                    }
                }
                None
            })
            .context("텍스트 태그 오류")?;
        let open = node.range().start + tag;
        ensure!(open < finish, "텍스트 태그 오류");
        (open + 1..finish, None, open)
    };
    let text = node.text().unwrap_or_default();
    let space = if space {
        let existing = node.attributes().find(|a| {
            a.name() == "space" && a.namespace() == Some("http://www.w3.org/XML/1998/namespace")
        });
        match existing {
            Some(a) if a.value() != "preserve" => Some(a.range()),
            Some(_) => None,
            None => Some(tag_end..tag_end),
        }
    } else {
        None
    };
    runs.push(Run {
        body,
        empty_name,
        space,
        len: text.chars().count(),
    });
    value.push_str(text);
    Ok(())
}
fn texts(container: Node<'_, '_>, xml: &str) -> Result<(Vec<Run>, String)> {
    let mut value = String::new();
    let mut runs = Vec::new();
    for n in container.descendants().filter(|n| {
        element(*n, "t")
            && n.parent()
                .is_some_and(|p| element(p, "si") || element(p, "r") || element(p, "is"))
    }) {
        append_run(n, xml, &mut runs, &mut value, true)?;
    }
    Ok((runs, value))
}
fn shared_strings(xml: &str) -> Result<Strings> {
    let tree = parse(xml)?;
    let root = tree.root_element();
    ensure!(element(root, "sst"), "문자열표를 확인하세요.");
    let unique = root
        .attributes()
        .find(|a| a.name() == "uniqueCount")
        .map(|a| a.range_value());
    let mut entries = vec![];
    let mut end = root.range().start;
    for entry in root.children().filter(|n| element(*n, "si")) {
        ensure!(entries.len() < MAX_FIELDS, "문자열 항목이 너무 많습니다.");
        let (runs, value) = texts(entry, xml)?;
        end = entry.range().end;
        entries.push(Shared {
            at: entry.range(),
            runs,
            value: value.into(),
        });
    }
    Ok(Strings {
        entries,
        end,
        unique,
    })
}
fn sheet_names(zip: &mut Archive<'_>, budget: &mut u64) -> Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    if zip.index_for_name("xl/_rels/workbook.xml.rels").is_none() {
        return Ok(out);
    }
    let rels = load(zip, "xl/_rels/workbook.xml.rels", budget)?;
    let book = load(zip, "xl/workbook.xml", budget)?;
    let relationships = parse(&rels)?;
    let rel: HashMap<_, _> = relationships
        .descendants()
        .filter(|n| element(*n, "Relationship") && n.attribute("TargetMode") != Some("External"))
        .filter_map(|n| Some((n.attribute("Id")?, n.attribute("Target")?)))
        .collect();
    let workbook = parse(&book)?;
    for sheet in workbook.descendants().filter(|n| element(*n, "sheet")) {
        if let (Some(name), Some(id)) = (
            sheet.attribute("name"),
            sheet.attributes().find(|a| a.name() == "id"),
        ) && let Some(target) = rel.get(id.value())
        {
            let path = if let Some(stripped) = target.strip_prefix('/') {
                stripped.to_string()
            } else {
                format!("xl/{target}")
            };
            out.insert(path, name.chars().take(80).collect());
        }
    }
    Ok(out)
}
fn push(
    fields: &mut Vec<Field>,
    points: &mut Vec<Point>,
    part: &Arc<str>,
    label: String,
    value: Arc<str>,
    target: Target,
) -> Result<()> {
    ensure!(fields.len() < MAX_FIELDS, "편집 항목이 너무 많습니다.");
    fields.push(Field::new(label, value, matches!(target, Target::Locked)));
    points.push(Point {
        part: part.clone(),
        target,
    });
    Ok(())
}
fn cells(
    tree: &Tree<'_>,
    part: &Arc<str>,
    label: &str,
    xml: &str,
    fields: &mut Vec<Field>,
    package: &mut Package,
) -> Result<()> {
    let locked = tree.descendants().any(|n| element(n, "sheetProtection"));
    for node in tree
        .descendants()
        .filter(|n| element(*n, "c") && n.parent().is_some_and(|p| element(p, "row")))
    {
        let address = node.attribute("r").unwrap_or("셀");
        let raw = node
            .children()
            .find(|n| element(*n, "v"))
            .and_then(|v| v.first_child())
            .filter(|v| v.is_text());
        let formula = node.children().find(|n| element(*n, "f"));
        let (value, target): (Arc<str>, Target) = if let Some(f) = formula {
            (
                format!("={}", f.text().unwrap_or("")).into(),
                Target::Locked,
            )
        } else if let Some(inline) = node.children().find(|n| element(*n, "is")) {
            let (runs, value) = texts(inline, xml)?;
            if runs.is_empty() {
                continue;
            }
            (value.into(), Target::Text(runs))
        } else if let Some(v) = raw {
            let text = v.text().unwrap_or_default();
            match node.attribute("t").unwrap_or("n") {
                "s" => {
                    let index = text.trim().parse::<usize>()?;
                    let entry = package
                        .strings
                        .as_ref()
                        .and_then(|s| s.entries.get(index))
                        .context("셀 문자열 인덱스 오류")?;
                    let target = if entry.runs.is_empty() {
                        Target::Locked
                    } else {
                        Target::Shared {
                            slot: v.range(),
                            index,
                        }
                    };
                    (entry.value.clone(), target)
                }
                "n" => (text.into(), Target::Number(v.range())),
                _ => (text.into(), Target::Locked),
            }
        } else {
            continue;
        };
        push(
            fields,
            &mut package.targets,
            part,
            format!("{label} · {}", address.chars().take(12).collect::<String>()),
            value,
            if locked { Target::Locked } else { target },
        )?;
    }
    Ok(())
}

fn paragraphs(
    tree: &Tree<'_>,
    kind: Kind,
    part: &Arc<str>,
    label: &str,
    xml: &str,
    fields: &mut Vec<Field>,
    package: &mut Package,
) -> Result<()> {
    let mut runs = vec![];
    let mut text = String::new();
    let mut num = 0;
    let mut flush = |runs: &mut Vec<Run>, text: &mut String| -> Result<()> {
        if runs.is_empty() {
            return Ok(());
        }
        num += 1;
        push(
            fields,
            &mut package.targets,
            part,
            format!("{label} · {num}"),
            std::mem::take(text).into(),
            Target::Text(std::mem::take(runs)),
        )
    };
    // Follow paragraph identity instead of recursively flattening a nested
    // table or text box into its parent. Never cross a manual break.
    let mut parent = None;
    for n in tree.descendants().filter(Node::is_element) {
        match n.tag_name().name() {
            "t" => {
                let at = n
                    .ancestors()
                    .take(64)
                    .find(|p| element(*p, "p"))
                    .map(|p| p.id());
                if parent != at {
                    flush(&mut runs, &mut text)?;
                    parent = at;
                }
                if at.is_some()
                    && n.children().all(|ch| ch.is_text())
                    && n.parent()
                        .is_some_and(|p| matches!(p.tag_name().name(), "run" | "r"))
                {
                    append_run(n, xml, &mut runs, &mut text, kind != Kind::Hwpx)?;
                } else {
                    flush(&mut runs, &mut text)?;
                }
            }
            "p" | "tab" | "br" | "cr" | "lineBreak" | "fldChar" | "drawing" | "object"
            | "footnoteRef" | "fld" | "pic" | "tbl" | "control" | "instrText" => {
                flush(&mut runs, &mut text)?
            }
            _ => {}
        }
    }
    flush(&mut runs, &mut text)
}
pub fn open(kind: Kind, bytes: &[u8]) -> Result<(Package, Vec<Field>)> {
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() <= 10_000, "ZIP 항목이 너무 많습니다.");
    let mut names = HashSet::new();
    let mut parts = Vec::new();
    let mut unpacked = 0_u64;
    let mut budget = 64 * 1024 * 1024;
    let mut package = Package::default();
    let mut fields = Vec::new();
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i)?;
        ensure!(
            file.enclosed_name().is_some() && !file.encrypted() && !file.is_symlink(),
            "지원되지 않는 압축 파일입니다."
        );
        let name = file.name();
        ensure!(
            name.len() < 1024 && names.insert(name.to_ascii_lowercase()),
            "ZIP 파일 이름을 확인하세요."
        );
        let lower = name.to_ascii_lowercase();
        ensure!(
            !lower.starts_with("_xmlsignatures/")
                && !lower.ends_with("vbaproject.bin")
                && !lower.ends_with("/signatures.xml"),
            "서명 또는 매크로가 있는 문서는 여기서 수정할 수 없습니다."
        );
        unpacked = unpacked.saturating_add(file.size());
        ensure!(
            unpacked <= 512 * 1024 * 1024,
            "압축을 푼 문서가 너무 큽니다."
        );
        let index = match kind {
            Kind::Word if name == "word/document.xml" => Some(1),
            Kind::Sheet => numbered(name, "xl/worksheets/sheet"),
            Kind::Slides => numbered(name, "ppt/slides/slide"),
            Kind::Hwpx => numbered(name, "Contents/section"),
            _ => None,
        };
        if let Some(n) = index {
            parts.push((n, name.to_owned()));
        }
    }
    ensure!(!parts.is_empty(), "편집할 문서 본문을 찾지 못했습니다.");
    parts.sort_by_key(|p| p.0);
    if kind != Kind::Hwpx {
        ensure!(
            names.contains("[content_types].xml"),
            "Office 문서의 형식을 확인하세요."
        );
    } else {
        ensure!(
            names.contains("contents/content.hpf"),
            "한글 문서의 형식을 확인하세요."
        );
    }
    let mut locked = false;
    if kind == Kind::Word && names.contains("word/settings.xml") {
        let settings = load(&mut zip, "word/settings.xml", &mut budget)?;
        locked = parse(&settings)?.descendants().any(|n| {
            element(n, "documentProtection")
                && n.attributes()
                    .any(|a| a.name() == "enforcement" && matches!(a.value(), "1" | "true" | "on"))
        });
    }
    if kind == Kind::Sheet && zip.index_for_name(SST).is_some() {
        let xml = load(&mut zip, SST, &mut budget)?;
        package.strings = Some(shared_strings(&xml)?);
        package.xml.insert(SST.into(), xml);
    }
    let labels = if kind == Kind::Sheet {
        sheet_names(&mut zip, &mut budget)?
    } else {
        HashMap::new()
    };
    for (n, name) in parts {
        let part: Arc<str> = name.into();
        let xml = load(&mut zip, &part, &mut budget)?;
        let tree = parse(&xml)?;
        let label = match kind {
            Kind::Word => "본문".to_string(),
            Kind::Slides => format!("슬라이드 {n}"),
            Kind::Sheet => labels
                .get(&*part)
                .cloned()
                .unwrap_or_else(|| format!("시트 {n}")),
            Kind::Hwpx => format!("{}구역", n.saturating_add(1)),
            _ => bail!("문서 형식을 확인하세요."),
        };
        if kind == Kind::Sheet {
            cells(&tree, &part, &label, &xml, &mut fields, &mut package)?;
        } else {
            paragraphs(&tree, kind, &part, &label, &xml, &mut fields, &mut package)?;
        }
        package.xml.insert(part, xml);
    }
    if locked {
        for field in &mut fields {
            field.read_only = true;
        }
    }
    Ok((package, fields))
}

// Distribute the insertion into the run containing the start of the edit.
// A deletion spanning several runs never discards their formatting elements.
fn edit_runs(runs: &[Run], field: &Field, changes: &mut Vec<Change>) -> Result<()> {
    let (start, removed, insert) = delta(&field.original, &field.value);
    let finish = start + removed;
    let mut offset = 0;
    let mut old = field.original.char_indices();
    let mut inserted = false;
    for (idx, run) in runs.iter().enumerate() {
        let end = offset + run.len;
        let text: String = old.by_ref().take(run.len).map(|(_, ch)| ch).collect();
        let add = !inserted && start >= offset && (start < end || idx + 1 == runs.len());
        if add || (end > start && offset < finish) {
            let mut new: String = text.chars().take(start.saturating_sub(offset)).collect();
            if add {
                new.push_str(insert);
                inserted = true;
            }
            new.extend(text.chars().skip(finish.saturating_sub(offset)));
            if text != new {
                if (new.starts_with(char::is_whitespace) || new.ends_with(char::is_whitespace))
                    && let Some(space) = &run.space
                {
                    let attr = if space.is_empty() {
                        r#" xml:space="preserve""#
                    } else {
                        r#"xml:space="preserve""#
                    };
                    changes.push((space.clone(), attr.to_string()));
                }
                let escaped = quick_xml::escape::escape(&new);
                let content = if let Some(name) = &run.empty_name {
                    format!(">{escaped}</{name}>")
                } else {
                    escaped.into_owned()
                };
                changes.push((run.body.clone(), content));
            }
        }
        offset = end;
    }
    ensure!(
        inserted && old.next().is_none(),
        "문단의 원본이 변경되었습니다."
    );
    Ok(())
}
fn rewrite(xml: &str, span: Span, mut changes: Vec<Change>) -> Result<String> {
    changes.sort_by_key(|c| c.0.start);
    let mut start = span.start;
    let mut updated = String::with_capacity(span.len());
    for (range, new) in changes {
        ensure!(
            range.start >= start && range.end <= span.end,
            "편집 범위가 겹칩니다."
        );
        updated.push_str(&xml[start..range.start]);
        updated.push_str(&new);
        start = range.end;
        ensure!(updated.len() <= MAX_XML, "편집 결과가 너무 큽니다.");
    }
    updated.push_str(&xml[start..span.end]);
    Ok(updated)
}
impl Package {
    pub fn encode(&self, bytes: &[u8], fields: &[Field]) -> Result<Vec<u8>> {
        ensure!(
            fields.len() == self.targets.len(),
            "구조가 바뀐 파일입니다."
        );
        let mut edits: BTreeMap<&str, Vec<Change>> = BTreeMap::new();
        let mut additions = String::new();
        let mut added = 0;
        for (field, point) in fields.iter().zip(&self.targets) {
            if !field.changed() {
                continue;
            }
            let out = edits.entry(&point.part).or_default();
            match &point.target {
                Target::Text(runs) => edit_runs(runs, field, out)?,
                Target::Number(slot) => {
                    let value = field.value.trim();
                    ensure!(
                        value == field.value.as_ref()
                            && value.parse::<f64>().is_ok_and(f64::is_finite),
                        "{} 셀에는 숫자를 입력하세요.",
                        field.label
                    );
                    out.push((slot.clone(), value.to_owned()));
                }
                Target::Shared { slot, index } => {
                    let table = self.strings.as_ref().context("문자열표 오류")?;
                    let entry = &table.entries[*index];
                    let mut changes = Vec::new();
                    edit_runs(&entry.runs, field, &mut changes)?;
                    additions.push_str(&rewrite(&self.xml[SST], entry.at.clone(), changes)?);
                    ensure!(additions.len() <= MAX_XML, "문자열표가 너무 큽니다.");
                    out.push((slot.clone(), (table.entries.len() + added).to_string()));
                    added += 1;
                }
                Target::Locked => bail!("{} 항목은 읽기 전용입니다.", field.label),
            }
        }
        if let Some(table) = &self.strings
            && added > 0
        {
            let out = edits.entry(SST).or_default();
            out.push((table.end..table.end, additions));
            if let Some(index) = &table.unique {
                out.push((index.clone(), (table.entries.len() + added).to_string()));
            }
        }
        let mut input = ZipArchive::new(Cursor::new(bytes))?;
        let mut output = ZipWriter::new(Cursor::new(Vec::new()));
        output.set_raw_comment(input.comment().into())?;
        for i in 0..input.len() {
            let file = input.by_index_raw(i)?;
            if let Some(changes) = edits.remove(file.name()) {
                let xml = &self.xml[file.name()];
                let updated = rewrite(xml, 0..xml.len(), changes)?;
                parse(&updated)?;
                output.start_file(file.name(), file.options())?;
                output.write_all(updated.as_bytes())?;
            } else {
                output.raw_copy_file(file)?;
            }
        }
        ensure!(edits.is_empty(), "누락된 문서 내용이 있습니다.");
        Ok(output.finish()?.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Document;
    use zip::write::SimpleFileOptions;
    fn book(parts: &[(&str, &str)]) -> Result<Arc<[u8]>> {
        let mut z = ZipWriter::new(Cursor::new(Vec::new()));
        for (k, v) in [
            ("[Content_Types].xml", "<Types/>"),
            ("media/a.png", "test image"),
            ("charts/one.xml", "<chart/>"),
        ]
        .iter()
        .chain(parts)
        {
            z.start_file(*k, SimpleFileOptions::default())?;
            z.write_all(v.as_bytes())?;
        }
        Ok(z.finish()?.into_inner().into())
    }
    #[test]
    fn preserve_shared_strings_formulas_styles_and_media() -> Result<()> {
        let raw = book(&[
            (
                SST,
                r#"<sst count="2" uniqueCount="1"><si><r><rPr><b/></rPr><t>가</t></r><r><t>을</t></r></si></sst>"#,
            ),
            ("xl/workbook.xml", "<workbook/>"),
            (
                "xl/worksheets/sheet1.xml",
                r#"<worksheet><sheetData><row r="1"><c r="A1" t="s" s="3"><v>0</v></c><c r="B1" t="s"><v>0</v></c><c r="C1"><v>19</v></c><c r="D1"><f>C1*2</f><v>38</v></c></row></sheetData></worksheet>"#,
            ),
        ])?;
        let mut doc = Document::decode("기록.xlsx".into(), raw)?;
        doc.update(0, "처음 & 가을".into());
        doc.update(2, "230".into());
        doc.update(3, "=REF".into());
        let out = doc.bytes()?;
        let changed = Document::decode("수정.xlsx".into(), out.clone())?;
        assert_eq!(
            changed
                .fields
                .iter()
                .map(|f| f.value.as_ref())
                .collect::<Vec<_>>(),
            ["처음 & 가을", "가을", "230", "=C1*2"]
        );
        let mut z = ZipArchive::new(Cursor::new(out.as_ref()))?;
        let xml = load(&mut z, "xl/worksheets/sheet1.xml", &mut 12000)?;
        assert!(xml.contains(r#"<c r="A1" t="s" s="3"><v>1</v>"#));
        assert_eq!(load(&mut z, "media/a.png", &mut 12000)?, "test image");
        assert_eq!(load(&mut z, "charts/one.xml", &mut 12000)?, "<chart/>");
        doc.update(2, "=HYPERLINK()".into());
        assert!(doc.bytes().is_err());
        Ok(())
    }
    #[test]
    fn paragraph_splits_keep_manual_breaks_and_emphasis() -> Result<()> {
        for (name, path, prefix) in [
            ("계획.docx", "word/document.xml", "w"),
            ("제안.pptx", "ppt/slides/slide1.xml", "a"),
            ("한글.hwpx", "Contents/section0.xml", "hp"),
        ] {
            let run = if prefix == "hp" { "run" } else { "r" };
            let xml = format!(
                r#"<root xmlns:{prefix}="urn:folio"><{prefix}:p><{prefix}:{run}><b/><{prefix}:t>수&amp;금</{prefix}:t></{prefix}:{run}><{prefix}:{run}><i/><{prefix}:t>식사</{prefix}:t><{prefix}:br/><{prefix}:t/></{prefix}:{run}></{prefix}:p></root>"#
            );
            let raw = book(&[("Contents/content.hpf", "<doc/>"), (path, &xml)])?;
            let mut doc = Document::decode(name.into(), raw.clone())?;
            assert_eq!(doc.bytes()?.as_ref(), raw.as_ref());
            assert_eq!(doc.fields.len(), 2);
            doc.update(0, " 수요일 <저녁>식사".into());
            doc.update(1, " 시간 ".into());
            let updated = doc.bytes()?;
            let fresh = Document::decode(name.into(), updated.clone())?;
            assert_eq!(fresh.fields[0].value.as_ref(), " 수요일 <저녁>식사");
            assert_eq!(fresh.fields[1].value.as_ref(), " 시간 ");
            let mut z = ZipArchive::new(Cursor::new(updated.as_ref()))?;
            let content = load(&mut z, path, &mut 20000)?;
            for s in ["<b/>", "<i/>", ":br/>", "&lt;저녁&gt;", "식사"] {
                assert!(content.contains(s), "{content}");
            }
        }
        Ok(())
    }
    #[test]
    fn skip_protected_sheet_edits_and_reject_dtd() -> Result<()> {
        let raw = book(&[(
            "xl/worksheets/sheet2.xml",
            r#"<worksheet><sheetProtection/><row><c r="B1"><v>1</v></c></row></worksheet>"#,
        )])?;
        let mut doc = Document::decode("보호.xlsx".into(), raw)?;
        assert!(doc.fields[0].read_only);
        doc.update(0, "2".into());
        assert!(!doc.dirty());
        let raw = book(&[(
            "word/document.xml",
            r#"<!DOCTYPE foo [<!ENTITY mark "A">]><foo>&mark;</foo>"#,
        )])?;
        assert!(Document::decode("test.docx".into(), raw).is_err());
        Ok(())
    }
}

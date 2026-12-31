use super::*;
use wordcraft_doc::{
    Document, InlineObject, StoryRef,
    props::{Align, LineSpacing, Underline, VertAlign},
};
use wordcraft_engine::cmd::{equation, objects, para, review};
use wordcraft_engine::{Selection, Session, io};

fn configure_fonts() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if let Some(bytes) = crate::tools::read_font(&crate::tools::font_path()) {
            wordcraft_fonts::FontDb::global().add_font(bytes);
        }
    });
}

pub(super) fn print(name: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    configure_fonts();
    let doc = io::open_bytes(name, bytes).map_err(anyhow::Error::msg)?;
    io::save_bytes("print.pdf", &doc).map_err(anyhow::Error::msg)
}

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn Editor>> {
    if let Some(path) = path {
        return from_bytes(file_name(path)?, &read(path)?);
    }
    configure_fonts();
    Ok(Box::new(Word::new(Document::new())))
}

pub(super) fn from_bytes(name: &str, bytes: &[u8]) -> Result<Box<dyn Editor>> {
    configure_fonts();
    let doc = io::open_bytes(name, bytes).map_err(anyhow::Error::msg)?;
    let mut word = Word::new(doc);
    // Embedded programs and linked diagrams may lose relationships on DOCX export.
    word.replace_source = name.to_ascii_lowercase().ends_with(".docx")
        && zip::ZipArchive::new(std::io::Cursor::new(bytes)).is_ok_and(|archive| {
            !archive.file_names().any(|name| {
                let path = name.to_ascii_lowercase();
                [
                    "word/embeddings/",
                    "word/activex/",
                    "word/diagrams/",
                    "word/vbaproject.bin",
                ]
                .iter()
                .any(|prefix| path.starts_with(*prefix))
            })
        });
    Ok(Box::new(word))
}

struct Word {
    replace_source: bool,
    panel: &'static str,
    session: Session,
    history: History,
    page: usize,
    zoom: f32,
    scale: f32,
    origin: Point,
    offset: Point,
    scroll_limit: Point,
    reveal: bool,
    selecting: bool,
    caret: Option<Rect>,
    cache: Raster,
    more_format: bool,
    page_setup: bool,
    match_case: bool,
    number_position: &'static str,
    number_align: &'static str,
    counts: Option<(u64, Selection, [String; 3])>,
    query: String,
    replace: String,
    focus: Option<String>,
}
impl Word {
    fn new(doc: Document) -> Self {
        Self {
            replace_source: true,
            panel: "",
            session: Session::new(doc),
            history: History::default(),
            page: 0,
            zoom: 1.,
            scale: 1.,
            origin: [0.; 2],
            offset: [0.; 2],
            scroll_limit: [0.; 2],
            reveal: true,
            selecting: false,
            caret: None,
            more_format: false,
            page_setup: false,
            match_case: false,
            number_position: "bottom",
            number_align: "center",
            counts: None,
            query: String::new(),
            replace: String::new(),
            focus: None,
            cache: Raster::default(),
        }
    }

    fn run(&mut self, id: &str, params: Value) -> Result<()> {
        let s = &mut self.session;
        let before = (s.rev(), s.undo_mark());
        s.run(id, &params).map_err(|e| anyhow::anyhow!("{e}"))?;
        if before.1 != s.undo_mark() {
            self.history.change();
        } else if before.0 != s.rev() {
            self.history.amend();
        }
        self.reveal = true;
        Ok(())
    }

    fn turn(&mut self, page: usize, bottom: bool) {
        let layout = self.session.layout();
        let next = page.min(layout.pages.len().saturating_sub(1));
        if self.page != next {
            self.offset = [0., if bottom { f32::MAX } else { 0. }];
            self.page = next;
            self.reveal = false;
            self.session.set_page_hint(next);
        }
    }

    fn zoom(&mut self, k: f32) {
        self.zoom = (self.zoom * k).clamp(0.45, 4.);
        self.reveal = true;
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        match p.phase {
            Phase::Wheel if p.ctrl => self.zoom((p.delta[1] * 0.004).exp()),
            Phase::Wheel => {
                if p.delta[1] < 0. && self.offset[1] >= self.scroll_limit[1] {
                    self.turn(self.page + 1, false);
                } else if p.delta[1] > 0. && self.offset[1] <= 0. {
                    self.turn(self.page.saturating_sub(1), true);
                } else {
                    for i in 0..2 {
                        self.offset[i] =
                            (self.offset[i] - p.delta[i]).clamp(0., self.scroll_limit[i]);
                    }
                }
            }
            Phase::Up => self.selecting = false,
            Phase::Down | Phase::Move
                if p.button == Button::Left && (p.phase == Phase::Down || self.selecting) =>
            {
                let x = (p.at[0] - self.origin[0]) / self.scale;
                let y = (p.at[1] - self.origin[1]) / self.scale;
                let layout = self.session.layout();
                let story = self.session.sel.focus.story;
                if p.phase == Phase::Down
                    && !p.shift
                    && let Some(hit) = layout.object_at_in(self.page, x, y, 0., story)
                    && !hit.behind()
                    && let Some(
                        InlineObject::Image { .. }
                        | InlineObject::Shape { .. }
                        | InlineObject::Equation { .. },
                    ) = self
                        .session
                        .doc
                        .para_at(&hit.pos())
                        .and_then(|para| para.object_at(hit.off))
                {
                    self.panel = "개체";
                    let anchor = hit.pos();
                    let mut focus = anchor.clone();
                    focus.off += wordcraft_doc::para::OBJ.len_utf8();
                    self.session.set_selection(Selection { anchor, focus });
                    self.session.set_page_hint(self.page);
                    self.selecting = false;
                    return Ok(());
                }
                if let Some(pos) = layout.hit(self.page, x, y, story) {
                    let sel = if p.shift || self.selecting {
                        Selection {
                            anchor: self.session.sel.anchor.clone(),
                            focus: pos,
                        }
                    } else {
                        Selection::caret(pos)
                    };
                    if self.session.sel != sel {
                        self.session.set_selection(sel);
                    }
                    self.session.set_page_hint(self.page);
                    self.selecting = true;
                    self.reveal = true;
                    if p.clicks >= 3 {
                        self.run("select.paragraph", json!({}))?;
                    } else if p.clicks == 2 {
                        self.run("select.word", json!({}))?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn undo(&mut self, redo: bool) {
        let changed = if redo {
            self.session.redo()
        } else {
            self.session.undo()
        };
        if changed {
            self.history.step(redo);
            self.reveal = true;
        }
    }

    fn action(&mut self, id: &str) -> Result<()> {
        match id {
            "next" => self.turn(self.page + 1, false),
            "prev" => self.turn(self.page.saturating_sub(1), false),
            "fit" | "zoom.reset" => {
                self.zoom = 1.;
                self.offset = [0., 0.];
            }
            "zoom.in" => self.zoom(1.15),
            "zoom.out" => self.zoom(1. / 1.15),
            "undo" => self.undo(false),
            "redo" => self.undo(true),
            "review.wordCount" => {
                let v = self
                    .session
                    .run(id, &json!({}))
                    .map_err(|err| anyhow::anyhow!("{err}"))?;
                self.counts = Some((
                    self.session.rev(),
                    self.session.sel.clone(),
                    [
                        format!("단어 {}개 · 문단 {}개", v["words"], v["paragraphs"]),
                        format!("공백 포함 {}자", v["charactersWithSpaces"]),
                        format!("공백 제외 {}자", v["characters"]),
                    ],
                ));
                self.panel = "문서 통계";
            }
            "findMatchCase" => self.match_case ^= true,
            "pageNumber.top" => self.number_position = "top",
            "pageNumber.bottom" => self.number_position = "bottom",
            "pageNumber.current" => self.number_position = "current",
            "pageNumber.left" => self.number_align = "left",
            "pageNumber.center" => self.number_align = "center",
            "pageNumber.right" => self.number_align = "right",
            "insert.pageNumber" => self.run(
                id,
                json!({"position":self.number_position,"align":self.number_align}),
            )?,
            "style.Title" | "style.Subtitle" | "style.Quote" => {
                self.run("styles.apply", json!({"style":&id[6..]}))?
            }
            "insert.dateTime" => self.run(id, json!({"format":"yyyy-MM-dd","update":false}))?,
            "insert.link" | "find" | "review.newComment" | "insert.equation" => {
                let (panel, field) = match id {
                    "find" => ("찾기와 바꾸기", "search"),
                    "review.newComment" => ("검토", "comment"),
                    "insert.link" => ("링크와 책갈피", "link.target"),
                    _ => ("삽입", "insert.equation"),
                };
                self.panel = panel;
                self.focus = Some(field.into());
            }
            "insert.shape" | "insert.ellipse" | "insert.arrow" => {
                let kind = if id == "insert.shape" {
                    "rectangle"
                } else {
                    &id[7..]
                };
                self.run("insert.shape", json!({"kind":kind}))?;
                self.panel = "개체";
            }
            "textBox.toggle" => {
                let (mut anchor, part) =
                    objects::text_box_target(&self.session).context("글상자를 선택하세요.")?;
                let story = StoryRef::Part(part);
                let pos = if self.session.sel.focus.story == story {
                    anchor.off += wordcraft_doc::para::OBJ.len_utf8();
                    anchor
                } else {
                    self.session.doc.end_of(story)
                };
                self.session.set_selection(Selection::caret(pos));
                self.reveal = true;
            }
            "layout.break" => self.run(id, json!({"kind":"nextPage"}))?,
            "layout.continuous" => self.run("layout.break", json!({"kind":"continuous"}))?,
            "findNext" | "findPrev" | "replace" | "replaceAll" => {
                ensure!(!self.query.is_empty(), "찾을 내용을 입력하세요.");
                let action = if id == "findPrev" { "findPrevious" } else { id };
                self.run(
                    &format!("edit.{action}"),
                    json!({"text":self.query,"with":self.replace,"special":false,"matchCase":self.match_case}),
                )?;
            }
            "insert.table" => self.run(id, json!({"rows":3,"cols":3}))?,
            "moreFormat" => self.more_format ^= true,
            "pageSetup" => {
                self.page_setup = !self.page_setup;
                self.panel = if self.page_setup { "쪽" } else { "" };
                if self.page_setup {
                    self.focus = Some("margin-top".into());
                }
            }
            "insert.editHeader" | "insert.editFooter" => self.run(id, json!({"page":self.page}))?,
            "layout.landscape" | "layout.portrait" => {
                self.run("layout.orientation", json!({"value": &id[7..]}))?
            }
            "layout.A4" | "layout.A3" | "layout.Letter" | "layout.Legal" => {
                self.run("layout.size", json!({"name": &id[7..]}))?
            }
            "layout.normal" | "layout.moderate" | "layout.narrow" | "layout.wide" => {
                self.run("layout.margins", json!({"preset": &id[7..]}))?
            }
            "format.emphasisMark" => self.run(id, json!({"mark":"dot"}))?,
            "format.noEmphasis" => self.run("format.emphasisMark", json!({"mark":"none"}))?,
            "format.highlight" => self.run(id, json!({"color":"yellow"}))?,
            "format.unhighlight" => self.run("format.highlight", json!({"color":"none"}))?,
            "table.autofit" => self.run(id, json!({"mode":"window"}))?,
            "table.contents" | "table.fixed" => {
                self.run("table.autofit", json!({"mode":&id[6..]}))?
            }
            "table.borders.all" | "table.borders.outside" | "table.borders.none" => {
                self.run("table.borders", json!({"kind":&id[14..]}))?
            }
            "table.clearShading" => self.run("table.shading", json!({"color":null}))?,
            "table.cellAlign" => self.run(id, json!({"value":"center"}))?,
            "picture.original" => self.run("picture.size", json!({"original":true}))?,
            "format.subscript"
            | "format.superscript"
            | "format.doubleUnderline"
            | "para.heading3"
            | "para.keepNext"
            | "para.keepLines"
            | "table.selectRow"
            | "table.selectColumn"
            | "table.selectTable"
            | "table.splitTable"
            | "table.distributeRows"
            | "table.textDirection"
            | "table.merge"
            | "table.split"
            | "table.insertRowAbove"
            | "table.insertColumnLeft"
            | "table.distributeColumns"
            | "table.repeatHeader"
            | "insert.closeHeader"
            | "insert.removeHeader"
            | "insert.removeFooter"
            | "layout.differentFirstPage"
            | "layout.differentOddEven"
            | "review.previousChange"
            | "review.acceptAndNext"
            | "review.rejectAndNext"
            | "review.nextComment"
            | "review.previousComment"
            | "review.resolveComment"
            | "review.deleteComment"
            | "format.bold"
            | "format.italic"
            | "format.underline"
            | "format.strikethrough"
            | "format.clear"
            | "para.normal"
            | "para.heading1"
            | "para.heading2"
            | "para.alignLeft"
            | "para.alignCenter"
            | "para.alignRight"
            | "para.justify"
            | "para.bullets"
            | "para.numbering"
            | "para.indent"
            | "para.outdent"
            | "table.insertRowBelow"
            | "table.insertColumnRight"
            | "table.deleteRow"
            | "table.deleteColumn"
            | "table.deleteTable"
            | "insert.pageBreak"
            | "insert.horizontalLine"
            | "insert.removeLink"
            | "insert.blankPage"
            | "text.columnBreak"
            | "edit.copyFormat"
            | "edit.pasteFormat"
            | "format.growFont"
            | "format.shrinkFont"
            | "review.trackChanges"
            | "review.markup"
            | "review.acceptAll"
            | "review.rejectAll"
            | "review.accept"
            | "review.reject"
            | "review.nextChange"
            | "select.all" => self.run(id, json!({}))?,
            _ => {}
        }
        Ok(())
    }

    fn key(&mut self, key: Key) -> Result<()> {
        let wide = key.ctrl || key.alt;
        let command = match key.key.as_str() {
            "a" if key.ctrl => "select.all",
            "b" if key.ctrl => "format.bold",
            "i" if key.ctrl => "format.italic",
            "u" if key.ctrl => "format.underline",
            "f" if key.ctrl => return self.action("find"),
            "backspace" if wide => "text.deleteWordBack",
            "delete" if wide => "text.deleteWordForward",
            "backspace" => "text.backspace",
            "delete" => "text.delete",
            "enter" if key.ctrl => "insert.pageBreak",
            "enter" if key.shift => "text.lineBreak",
            "enter" => "text.newParagraph",
            "tab" if key.shift => "text.backTab",
            "tab" => "text.tab",
            "left" if wide => "caret.wordLeft",
            "right" if wide => "caret.wordRight",
            "left" => "caret.left",
            "right" => "caret.right",
            "up" if wide => "caret.paraUp",
            "down" if wide => "caret.paraDown",
            "up" => "caret.up",
            "down" => "caret.down",
            "home" if wide => "caret.docStart",
            "end" if wide => "caret.docEnd",
            "home" => "caret.home",
            "end" => "caret.end",
            "pageup" => "caret.pageUp",
            "pagedown" => "caret.pageDown",
            "escape" => "select.collapse",
            _ => return Ok(()),
        };
        self.run(command, json!({"extend":key.shift}))
    }

    fn set(&mut self, id: &str, text: String) -> Result<()> {
        match id {
            "input" if !text.is_empty() => self.run(
                "text.insert",
                json!({"text":text,"paragraphs":text.contains('\n')}),
            )?,
            "margin-top" | "margin-bottom" | "margin-left" | "margin-right" => {
                let mm = text.trim().parse::<f32>()?;
                ensure!((0.0..=1000.).contains(&mm), "여백을 확인하세요.");
                self.run("layout.margins", json!({(&id[7..]):mm * 72. / 25.4}))?;
            }
            "zoom" => {
                let percent = text.trim().trim_end_matches('%').parse::<f32>()?;
                ensure!(
                    (45.0..=400.).contains(&percent),
                    "45~400% 사이의 값을 입력하세요."
                );
                self.zoom = percent / 100.;
                self.reveal = true;
            }
            "link.target" if !text.trim().is_empty() => {
                let value = text.trim();
                ensure!(
                    !value.chars().any(|c| c.is_whitespace() || c.is_control())
                        && value.len() <= 4096,
                    "공백 없이 주소를 입력하세요."
                );
                if let Some(name) = value.strip_prefix('#').filter(|s| !s.is_empty()) {
                    self.run("insert.link", json!({"bookmark":name}))?;
                } else {
                    let lower = value.to_ascii_lowercase();
                    ensure!(
                        ["https://", "http://", "mailto:"]
                            .iter()
                            .any(|s| lower.strip_prefix(s).is_some_and(|v| !v.is_empty())),
                        "웹 주소, mailto: 주소 또는 #책갈피를 입력하세요."
                    );
                    self.run("insert.link", json!({"url":value}))?;
                }
            }
            "insert.bookmark" | "insert.deleteBookmark" if !text.trim().is_empty() => {
                self.run(id, json!({"name":text.trim()}))?
            }
            "references.footnote" | "references.endnote" if !text.trim().is_empty() => {
                self.run(id, json!({"text":text}))?
            }
            "layout.columns" => {
                let n = text.trim().parse::<u8>()?;
                ensure!((1..=12).contains(&n), "단 수는 1부터 12까지입니다.");
                self.run(id, json!({"count":n}))?;
            }
            "insert.equation" | "equation.set" if !text.trim().is_empty() => {
                self.run(id, json!({"linear":text,"edit":false}))?
            }
            "insert.textBox" if !text.trim().is_empty() => {
                self.run(id, json!({"text":text}))?;
                self.panel = "개체";
            }
            "size" | "toolbar-size" => {
                let n = text.parse::<f32>()?;
                ensure!((1.0..=999.).contains(&n), "글자 크기를 확인하세요.");
                self.run("format.size", json!({"size":n}))?;
            }
            "font" | "toolbar-font" => {
                self.run("format.font", json!({"name":text,"eastAsia":text}))?
            }
            "color" => self.run(
                "format.color",
                json!({"color":text.trim_start_matches('#')}),
            )?,
            "para.before" | "para.after" | "para.lineSpacing" | "para.exactly" | "shape.width"
            | "shape.height" | "picture.width" | "picture.height" | "table.columnWidth"
            | "table.rowHeight" => {
                let n = text.trim().parse::<f32>()?;
                let (command, key, min, max) = match id {
                    "para.before" => ("para.spacing", "before", 0., 1584.),
                    "para.after" => ("para.spacing", "after", 0., 1584.),
                    "para.lineSpacing" => (id, "value", 0.06, 132.),
                    "para.exactly" => ("para.lineSpacing", "exactly", 0.7, 1584.),
                    "shape.width" => ("shape.size", "width", 0.1, 1584.),
                    "shape.height" => ("shape.size", "height", 0.1, 1584.),
                    "picture.width" => ("picture.size", "width", 0.1, 1584.),
                    "picture.height" => ("picture.size", "height", 0.1, 1584.),
                    "table.columnWidth" => (id, "width", 6., 1584.),
                    _ => (id, "height", 1., 1584.),
                };
                ensure!(
                    (min..=max).contains(&n),
                    "{min}~{max} 사이의 값을 입력하세요."
                );
                self.run(command, json!({(key):n}))?;
            }
            "picture.altText" => self.run(id, json!({"text":text}))?,
            "shape.fill" | "table.shading" => {
                let color = text.trim().trim_start_matches('#');
                ensure!(
                    color.len() == 6 && color.bytes().all(|b| b.is_ascii_hexdigit()),
                    "6자리 HEX 색상을 입력하세요."
                );
                self.run(id, json!({"color":color}))?;
            }
            "insert.tableSize" | "table.splitSize" => {
                let (r, c) = text
                    .split_once(['x', 'X', '×'])
                    .context("행 × 열을 입력하세요.")?;
                let (rows, cols) = (r.trim().parse::<usize>()?, c.trim().parse::<usize>()?);
                ensure!(
                    (1..=1000).contains(&rows) && (1..=63).contains(&cols),
                    "행 1~1000, 열 1~63을 입력하세요."
                );
                if id == "table.splitSize" {
                    ensure!(rows <= 63, "행 1~63을 입력하세요.");
                    self.run("table.split", json!({"rows":rows,"columns":cols}))?;
                } else {
                    self.run("insert.table", json!({"rows":rows,"cols":cols}))?;
                }
            }
            "review.reply" if !text.trim().is_empty() => {
                let target = review::resolve_comment_target(&self.session, &Value::Null)
                    .map_err(|e| anyhow::anyhow!("{e}"))?;
                self.run(id, json!({"id":target,"text":text}))?;
            }
            _ if id.starts_with("review.editComment:") => {
                let target = id["review.editComment:".len()..].parse::<u32>()?;
                let c = self
                    .session
                    .doc
                    .comments
                    .get(&target)
                    .context("메모가 없습니다.")?;
                ensure!(
                    !c.resolved && !text.trim().is_empty(),
                    "열린 메모에 내용을 입력하세요."
                );
                if self.session.doc.plain_text(StoryRef::Part(c.part)) != text {
                    self.run("review.editComment", json!({"id":target,"text":text}))?;
                }
            }
            "page" => self.turn(text.parse::<usize>()?.saturating_sub(1), false),
            "search" => {
                self.query = text;
                if !self.query.is_empty() {
                    self.run("edit.find", json!({"text":self.query,"special":false}))?;
                }
            }
            "replacement" => self.replace = text,
            "comment" if !text.is_empty() => self.run("review.newComment", json!({"text":text}))?,
            _ => {}
        }
        Ok(())
    }

    fn controls(&self, scene: Scene, total: usize) -> View {
        use Control as C;
        let props = self.session.typing_props();
        let p = para::selection_para(&self.session);
        let mut side = vec![
            C::section("글자"),
            C::field(
                "font",
                "글꼴",
                props.font.as_deref().unwrap_or("Folio Sans"),
            ),
            C::field("size", "크기 (pt)", props.size.unwrap_or(11.)),
            C::field("color", "색상 (HEX)", ""),
            C::button("format.strikethrough", "취소선"),
            C::button("format.growFont", "글자 크게"),
            C::button("format.shrinkFont", "글자 작게"),
            C::button("edit.copyFormat", "서식 복사"),
            C::button("edit.pasteFormat", "서식 붙여넣기"),
            C::button("format.clear", "서식 지우기"),
            C::choice("moreFormat", "글자 및 문단 상세", self.more_format),
        ];
        if self.more_format {
            let (multiple, exact) = match p.line_spacing {
                LineSpacing::Multiple(v) => (v.to_string(), String::new()),
                LineSpacing::Exactly(v) => (String::new(), v.to_string()),
                LineSpacing::AtLeast(v) => {
                    side.push(C::note(format!("최소 줄 간격 {v} pt")));
                    Default::default()
                }
            };
            side.extend([
                C::choice(
                    "format.superscript",
                    "위 첨자",
                    props.vert_align == Some(VertAlign::Superscript),
                ),
                C::choice(
                    "format.subscript",
                    "아래 첨자",
                    props.vert_align == Some(VertAlign::Subscript),
                ),
                C::button("format.doubleUnderline", "이중 밑줄"),
                C::button("format.emphasisMark", "강조점"),
                C::button("format.noEmphasis", "강조점 지우기"),
                C::button("format.highlight", "노란색 강조"),
                C::button("format.unhighlight", "강조 지우기"),
                C::field("para.before", "문단 앞 (pt)", p.space_before),
                C::field("para.after", "문단 뒤 (pt)", p.space_after),
                C::field("para.lineSpacing", "줄 간격 (배수)", multiple),
                C::field("para.exactly", "고정 줄 간격 (pt)", exact),
                C::choice("para.keepNext", "다음 문단과 함께", p.keep_next),
                C::choice("para.keepLines", "문단 나누지 않기", p.keep_lines),
            ]);
        }
        side.extend([
            C::section("문단"),
            C::button("para.heading1", "제목 1"),
            C::button("para.heading2", "제목 2"),
            C::button("para.heading3", "제목 3"),
            C::button("style.Title", "문서 제목"),
            C::button("style.Subtitle", "부제목"),
            C::button("style.Quote", "인용"),
            C::button("para.normal", "본문"),
            C::button("para.justify", "양쪽 정렬"),
            C::button("para.bullets", "글머리 기호"),
            C::button("para.numbering", "번호 매기기"),
            C::button("para.indent", "들여쓰기"),
            C::button("para.outdent", "내어쓰기"),
            C::section("삽입"),
            C::field("insert.equation", "수식 (선형)", ""),
            C::field("insert.textBox", "글상자 내용", ""),
            C::button("insert.shape", "사각형"),
            C::button("insert.ellipse", "타원"),
            C::button("insert.arrow", "화살표"),
            C::button("layout.break", "구역 나누기 (다음 쪽)"),
            C::button("layout.continuous", "구역 나누기 (이어서)"),
            C::button("insert.table", "표 3 × 3"),
            C::field("insert.tableSize", "표 삽입 (행 × 열)", ""),
            C::files("picture", "그림 넣기…", false),
            C::button("insert.pageBreak", "쪽 나누기"),
            C::button("insert.horizontalLine", "구분선"),
            C::button("insert.blankPage", "빈 쪽"),
            C::button("insert.dateTime", "오늘 날짜"),
            C::field("references.footnote", "각주 내용", ""),
            C::field("references.endnote", "미주 내용", ""),
            C::section("링크와 책갈피"),
            C::field("link.target", "주소 또는 #책갈피", ""),
            C::button("insert.removeLink", "링크 제거"),
            C::field("insert.bookmark", "새 책갈피 이름", ""),
            C::field("insert.deleteBookmark", "지울 책갈피 이름", ""),
            C::section("쪽 번호"),
            C::choice("pageNumber.top", "위쪽", self.number_position == "top"),
            C::choice(
                "pageNumber.bottom",
                "아래쪽",
                self.number_position == "bottom",
            ),
            C::choice(
                "pageNumber.current",
                "커서 위치",
                self.number_position == "current",
            ),
        ]);
        if self.number_position != "current" {
            side.extend([
                C::choice("pageNumber.left", "왼쪽", self.number_align == "left"),
                C::choice("pageNumber.center", "가운데", self.number_align == "center"),
                C::choice("pageNumber.right", "오른쪽", self.number_align == "right"),
            ]);
        }
        side.extend([C::button("insert.pageNumber", "쪽 번호 넣기")]);
        if let Some((_, linear)) = equation::at_caret(&self.session) {
            side.extend([
                C::section("개체"),
                C::field("equation.set", "수식 편집", linear),
            ]);
        }
        let selected = objects::selected_or_text_box(&self.session);
        if let Some((_, InlineObject::Shape { w, h, .. })) = &selected {
            side.extend([
                C::section("개체"),
                C::field("shape.width", "너비 (pt)", w),
                C::field("shape.height", "높이 (pt)", h),
                C::field("shape.fill", "채우기 (HEX)", ""),
            ]);
            if let Some((_, part)) = objects::text_box_target(&self.session) {
                let inside = self.session.sel.focus.story == StoryRef::Part(part);
                side.push(C::button(
                    "textBox.toggle",
                    if inside {
                        "글상자 나가기"
                    } else {
                        "글상자 편집"
                    },
                ));
            }
        }
        if let Some((_, InlineObject::Image { w, h, alt, .. })) = selected {
            side.extend([
                C::section("개체"),
                C::field("picture.width", "너비 (pt)", w),
                C::field("picture.height", "높이 (pt)", h),
                C::field("picture.altText", "대체 텍스트", alt),
                C::button("picture.original", "원래 크기"),
            ]);
        }
        if !self.session.sel.focus.path.parent().is_empty() {
            side.extend([
                C::section("표"),
                C::button("table.selectTable", "표 전체 선택"),
                C::button("table.selectRow", "행 선택"),
                C::button("table.selectColumn", "열 선택"),
                C::button("table.merge", "선택한 셀 병합"),
                C::button("table.split", "두 열로 나누기"),
                C::field("table.splitSize", "셀 나누기 (행 × 열)", ""),
                C::button("table.splitTable", "현재 행부터 표 나누기"),
                C::field("table.columnWidth", "열 너비 (pt)", ""),
                C::field("table.rowHeight", "최소 행 높이 (pt)", ""),
                C::field("table.shading", "셀 배경 (HEX)", ""),
                C::button("table.clearShading", "셀 배경 지우기"),
                C::button("table.borders.all", "모든 테두리"),
                C::button("table.borders.outside", "바깥쪽 테두리"),
                C::button("table.borders.none", "테두리 없애기"),
                C::button("table.cellAlign", "셀 중앙 정렬"),
                C::button("table.textDirection", "셀 글자 방향 전환"),
                C::button("table.autofit", "창에 맞춤"),
                C::button("table.contents", "내용에 맞춤"),
                C::button("table.fixed", "열 너비 고정"),
                C::button("table.distributeColumns", "열 너비 균등하게"),
                C::button("table.distributeRows", "행 높이 균등하게"),
                C::button("table.repeatHeader", "제목 행 반복"),
                C::button("table.insertRowAbove", "위에 행 추가"),
                C::button("table.insertColumnLeft", "왼쪽에 열 추가"),
                C::button("table.insertRowBelow", "아래에 행 추가"),
                C::button("table.insertColumnRight", "오른쪽에 열 추가"),
                C::button("table.deleteRow", "행 삭제"),
                C::button("table.deleteColumn", "열 삭제"),
                C::button("table.deleteTable", "표 삭제"),
            ]);
        }
        side.extend([
            C::section("찾기와 바꾸기"),
            C::field("search", "찾을 내용", &self.query),
            C::field("replacement", "바꿀 내용", &self.replace),
            C::choice("findMatchCase", "대소문자 구별", self.match_case),
            C::button("findNext", "다음 찾기"),
            C::button("findPrev", "이전 찾기"),
            C::button("replace", "바꾸기"),
            C::button("replaceAll", "모두 바꾸기"),
            C::section("검토"),
            C::field("comment", "새 메모", ""),
            C::choice(
                "review.trackChanges",
                "변경 내용 추적",
                self.session.doc.settings.track_changes,
            ),
            C::button("review.previousChange", "이전 변경"),
            C::button("review.nextChange", "다음 변경"),
            C::button("review.accept", "변경 적용"),
            C::button("review.reject", "변경 거절"),
            C::button("review.acceptAndNext", "적용 후 다음 변경"),
            C::button("review.rejectAndNext", "거절 후 다음 변경"),
            C::choice(
                "review.markup",
                "변경 내용 표시",
                self.session.view.show_markup,
            ),
            C::button("review.acceptAll", "모든 변경 적용"),
            C::button("review.rejectAll", "모든 변경 거절"),
        ]);
        let doc = &self.session.doc;
        if !doc.comments.is_empty() {
            side.extend([
                C::button("review.previousComment", "이전 메모"),
                C::button("review.nextComment", "다음 메모"),
            ]);
            if let Ok(id) = review::resolve_comment_target(&self.session, &Value::Null) {
                let root = review::discussion_root(doc, id);
                let c = &doc.comments[&root];
                let replies = doc.comments.iter().filter(|(_, r)| r.parent == Some(root));
                for (&key, item) in std::iter::once((&root, c)).chain(replies) {
                    let text = doc.plain_text(StoryRef::Part(item.part));
                    side.push(C::note(format!("{}  {text}", item.author)));
                    if !c.resolved {
                        side.push(C::field(
                            format!("review.editComment:{key}"),
                            if key == root {
                                "메모 수정"
                            } else {
                                "답글 수정"
                            },
                            text,
                        ));
                    }
                }
                if !c.resolved {
                    side.push(C::field("review.reply", "답글", ""));
                }
                side.extend([
                    C::button(
                        "review.resolveComment",
                        if c.resolved {
                            "메모 다시 열기"
                        } else {
                            "메모 해결"
                        },
                    ),
                    C::button("review.deleteComment", "메모 삭제"),
                ]);
            }
        }
        side.extend([
            C::section("쪽"),
            C::field("page", "이동", self.page + 1),
            C::choice("pageSetup", "용지 및 머리글 설정", self.page_setup),
        ]);
        if self.session.in_header_footer() {
            side.push(C::button("insert.closeHeader", "본문으로 돌아가기"));
        }
        if self.page_setup {
            let section = wordcraft_engine::cmd::page::sect(&self.session);
            for (id, label, pt) in [
                ("margin-top", "위 여백 (mm)", section.margin_top),
                ("margin-bottom", "아래 여백 (mm)", section.margin_bottom),
                ("margin-left", "왼쪽 여백 (mm)", section.margin_left),
                ("margin-right", "오른쪽 여백 (mm)", section.margin_right),
            ] {
                side.push(C::field(id, label, format!("{:.2}", pt * 25.4 / 72.)));
            }
            side.extend([
                C::button("layout.A4", "A4"),
                C::button("layout.A3", "A3"),
                C::button("layout.Legal", "Legal"),
                C::button("layout.Letter", "Letter"),
                C::button("layout.portrait", "세로"),
                C::button("layout.landscape", "가로"),
                C::button("layout.normal", "기본 여백"),
                C::button("layout.moderate", "보통 여백"),
                C::button("layout.narrow", "좁은 여백"),
                C::button("layout.wide", "넓은 여백"),
                C::field("layout.columns", "단 수 (1~12)", ""),
                C::button("text.columnBreak", "단 나누기"),
                C::button("insert.editHeader", "머리글 편집"),
                C::button("insert.editFooter", "바닥글 편집"),
                C::button("layout.differentFirstPage", "첫 쪽 다르게 전환"),
                C::button("layout.differentOddEven", "홀짝 쪽 다르게 전환"),
                C::button("insert.removeHeader", "머리글 삭제"),
                C::button("insert.removeFooter", "바닥글 삭제"),
            ]);
        }
        if let Some((rev, selection, notes)) = &self.counts
            && *rev == self.session.rev()
            && selection == &self.session.sel
        {
            side.push(C::section("문서 통계"));
            side.extend(notes.iter().map(C::note));
        }
        side.extend([
            C::section("내보내기"),
            C::export("pdf", "PDF", "pdf"),
            C::export("odt", "OpenDocument", "odt"),
            C::export("md", "Markdown", "md"),
            C::export("png", "첫 쪽 PNG", "png"),
            C::export("rtf", "RTF", "rtf"),
            C::export("txt", "일반 텍스트", "txt"),
        ]);
        if let Some(index) = side
            .iter()
            .position(|c| matches!(c, C::Section(title) if title == self.panel))
        {
            side.rotate_left(index);
        }
        View {
            toolbar: vec![
                C::files("picture", "그림", false),
                C::button("insert.table", "표"),
                C::button("insert.equation", "수식"),
                C::button("insert.shape", "사각형"),
                C::button("insert.pageBreak", "쪽 나누기"),
                C::button("layout.break", "구역 나누기"),
                C::panel("insert.link", "링크", self.panel == "링크와 책갈피"),
                C::button("review.newComment", "메모"),
                C::panel("review.wordCount", "단어 수", false),
                C::panel("pageSetup", "쪽 설정", self.page_setup),
                C::button("find", "찾기"),
                C::button("prev", "이전 쪽"),
                C::button("next", "다음 쪽"),
                C::button("fit", "쪽 너비"),
                C::button("zoom.out", "축소"),
                C::field("zoom", "%", format!("{:.0}", self.zoom * 100.)),
                C::button("zoom.in", "확대"),
                C::Separator,
                C::choice("para.normal", "본문", p.style == "Normal"),
                C::choice("para.heading1", "제목 1", p.style == "Heading1"),
                C::choice("para.heading2", "제목 2", p.style == "Heading2"),
                C::choice("para.heading3", "제목 3", p.style == "Heading3"),
                C::field(
                    "toolbar-font",
                    "글꼴",
                    props.font.as_deref().unwrap_or("Folio Sans"),
                ),
                C::field("toolbar-size", "pt", props.size.unwrap_or(11.)),
                C::choice("format.bold", "굵게", props.bold.unwrap_or_default()),
                C::choice("format.italic", "기울임", props.italic.unwrap_or_default()),
                C::choice(
                    "format.underline",
                    "밑줄",
                    props.underline.unwrap_or_default() != Underline::None,
                ),
                C::choice(
                    "format.strikethrough",
                    "취소선",
                    props.strike.unwrap_or_default(),
                ),
                C::choice(
                    "format.superscript",
                    "위 첨자",
                    props.vert_align == Some(VertAlign::Superscript),
                ),
                C::choice(
                    "format.subscript",
                    "아래 첨자",
                    props.vert_align == Some(VertAlign::Subscript),
                ),
                C::button("format.clear", "서식 지우기"),
                C::button("edit.copyFormat", "서식 복사"),
                C::button("edit.pasteFormat", "서식 붙여넣기"),
                C::Separator,
                C::choice("para.alignLeft", "왼쪽", p.align == Align::Left),
                C::choice("para.alignCenter", "가운데", p.align == Align::Center),
                C::choice("para.alignRight", "오른쪽", p.align == Align::Right),
                C::choice("para.justify", "양쪽 정렬", p.align == Align::Justify),
                C::button("para.bullets", "글머리 기호"),
                C::button("para.numbering", "번호 매기기"),
            ],
            side,
            scene,
            status: format!(
                "{} / {total}쪽    ·    {:.0}%    ·    DOCX",
                self.page + 1,
                self.zoom * 100.
            ),
            ..View::default()
        }
    }
}
impl Editor for Word {
    fn can_replace_source(&self) -> bool {
        self.replace_source
    }
    fn extension(&self) -> &'static str {
        "docx"
    }
    fn revision(&self) -> u64 {
        self.history.revision()
    }
    fn can_undo(&self) -> bool {
        self.session.can_undo()
    }
    fn can_redo(&self) -> bool {
        self.session.can_redo()
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn text_input(&self) -> Option<Rect> {
        self.caret
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Value(id, text) => self.set(&id, text)?,
            Event::Action(id) => self.action(&id)?,
            Event::Key(key) => self.key(key)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Undo => self.undo(false),
            Event::Redo => self.undo(true),
            Event::Files(_, paths) => {
                for path in paths {
                    let bytes = crate::document::read(&path, 32 * 1024 * 1024)?;
                    self.run(
                        "insert.picture",
                        json!({"data":gridcraft_engine::io::base64_encode(&bytes)}),
                    )?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        let text = self.session.selected_clipboard_text();
        if text.is_empty() {
            return Ok(None);
        }
        if cut {
            self.run("edit.cut", json!({}))?;
        }
        Ok(Some(text))
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        if let Some((mime, data)) = text
            .trim()
            .strip_prefix("data:image/")
            .and_then(|s| s.split_once(";base64,"))
            && matches!(mime, "png" | "jpeg" | "gif" | "webp" | "bmp" | "tiff")
            && !data.contains(char::is_whitespace)
        {
            ensure!(
                data.len() <= (32usize << 20).div_ceil(3) * 4,
                "그림이 너무 큽니다."
            );
            return self.run("insert.picture", json!({"data":data}));
        }
        if !text.is_empty() {
            self.run("edit.pasteText", json!({"text":text}))?;
        }
        Ok(())
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let suffix = if format.is_empty() { "docx" } else { format };
        ensure!(
            matches!(
                suffix,
                "docx" | "pdf" | "odt" | "rtf" | "txt" | "md" | "png"
            ),
            "지원하지 않는 문서 형식입니다."
        );
        let bytes = io::save_bytes(&format!("folio.{suffix}"), &self.session.doc)
            .map_err(anyhow::Error::msg)?;
        std::fs::write(path, bytes)?;
        if format.is_empty() {
            self.session.close_typing();
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        let layout = self.session.layout();
        let cursor = layout.caret_on(&self.session.sel.focus, self.page);
        if self.reveal
            && let Some(c) = cursor
        {
            self.page = c.page;
        }
        self.page = self.page.min(layout.pages.len().saturating_sub(1));
        let page = layout
            .pages
            .get(self.page)
            .context("문서 페이지를 열 수 없습니다.")?;
        let zoom = ((size.w - 48.) / page.w).clamp(0.1, 1.35) * self.zoom;
        let scale = raster_scale(page.w, page.h, zoom, size.scale)?;
        self.scale = zoom;
        let markup = self.session.view.show_markup;
        let stamp = (
            self.session.rev(),
            self.page,
            scale.to_bits(),
            u32::from(markup),
        );
        let image = self.cache.get(stamp, || {
            let mut opts = wordcraft_render::RenderOptions::default();
            opts.display.markup = markup;
            opts.display.revisions = self.session.prefs.markup.clone();
            let rgba = wordcraft_render::render_page(&self.session.doc, page, scale, &opts);
            image::RgbaImage::from_raw(rgba.width, rgba.height, rgba.to_straight())
                .context("문서 화면을 그릴 수 없습니다.")
        })?;
        let (width, height) = (page.w * zoom, page.h * zoom);
        let left = ((size.w - width) * 0.5).max(24.);
        self.scroll_limit = [
            (width + 48. - size.w).max(0.),
            (height + 48. - size.h).max(0.),
        ];
        if self.reveal
            && let Some(c) = cursor
        {
            for (i, point, space) in [(0, c.x, size.w), (1, c.top, size.h)] {
                let z = 24. + point * zoom;
                let pad = space.min(120.) * 0.4;
                self.offset[i] = self.offset[i].clamp(z - space + pad, z - pad);
            }
        }
        self.reveal = false;
        for i in 0..2 {
            self.offset[i] = self.offset[i].clamp(0., self.scroll_limit[i]);
        }
        let [x, y] = [left - self.offset[0], 24. - self.offset[1]];
        self.origin = [x, y];
        let mut scene = Scene::new(0xe5ebf3);
        scene.rect([x + 1., y + 2., width + 1., height + 1.], 0xcdd9e6);
        scene.image([x, y, width, height], image);
        let cells = self.session.cell_range();
        if cells.is_some() || !self.session.sel.is_collapsed() {
            let sel = &self.session.sel;
            let rects = if let Some(range) = cells {
                wordcraft_engine::cmd::table_mouse::cell_rects(&layout, &self.session.doc, range)
            } else {
                layout.selection_rects(&self.session.doc, &sel.anchor, &sel.focus, self.page)
            };
            for (i, r) in rects {
                if i == self.page {
                    scene.tint(
                        [x + r.x * zoom, y + r.y * zoom, r.w * zoom, r.h * zoom],
                        0x257af0,
                        0.24,
                    );
                }
            }
        }
        let insertion = cursor.filter(|c| c.page == self.page).map(|c| {
            [
                x + c.x * zoom,
                y + c.top * zoom,
                (c.width * zoom).max(1.4),
                (c.height * zoom).max(1.4),
            ]
        });
        if let Some(r) = insertion
            && cells.is_none()
            && self.session.sel.is_collapsed()
        {
            scene.rect(r, 0x154f9f);
        }
        self.caret = Some(insertion.unwrap_or([x + 24., y + 24., 1., 16.]));
        Ok(self.controls(scene, layout.pages.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reopen(w: &Word) -> Document {
        let bytes = io::save_bytes("test.docx", &w.session.doc).unwrap();
        io::open_bytes("test.docx", &bytes).unwrap()
    }

    #[test]
    fn word_buttons_insert_links_and_count_without_changing_the_selection() -> Result<()> {
        let mut w = Word::new(Document::from_text("Alpha beta"));
        w.action("select.all")?;
        let selection = w.session.sel.clone();
        let before = w.revision();
        w.action("review.wordCount")?;
        let view = w.controls(Scene::default(), 1);
        assert!(
            view.side
                .iter()
                .any(|c| matches!(c,Control::Note(s) if s.contains("단어 2개")))
        );
        assert_eq!(w.session.sel, selection);
        w.action("insert.link")?;
        assert_eq!(w.take_focus().as_deref(), Some("link.target"));
        for bad in [
            "file:///tmp/item",
            "javascript:void(0)",
            "https://",
            "https://a\nb",
        ] {
            assert!(w.set("link.target", bad.into()).is_err());
        }
        assert_eq!(w.revision(), before);
        let url = "https://example.com/review";
        w.set("link.target", url.into())?;
        let doc = reopen(&w);
        assert_eq!(doc.plain_text(StoryRef::Body), "Alpha beta");
        assert_eq!(
            doc.body[0]
                .as_para()
                .unwrap()
                .props_of_char(0)
                .link
                .as_deref(),
            Some(url)
        );
        assert!(
            !w.controls(Scene::default(), 1)
                .side
                .iter()
                .any(|c| matches!(c,Control::Note(s) if s.contains("단어 2개")))
        );
        w.action("select.all")?;
        w.action("insert.removeLink")?;
        assert!(
            reopen(&w).body[0]
                .as_para()
                .unwrap()
                .props_of_char(0)
                .link
                .is_none()
        );
        w.undo(false);
        assert_eq!(
            reopen(&w).body[0]
                .as_para()
                .unwrap()
                .props_of_char(0)
                .link
                .as_deref(),
            Some(url)
        );
        Ok(())
    }

    #[test]
    fn word_copy_format_case_sensitive_search_and_export() -> Result<()> {
        let mut w = Word::new(Document::from_text("one ONE"));
        w.action("select.all")?;
        w.action("format.bold")?;
        w.action("edit.copyFormat")?;
        w.action("format.clear")?;
        w.action("edit.pasteFormat")?;
        assert_eq!(
            reopen(&w).body[0].as_para().unwrap().props_of_char(0).bold,
            Some(true)
        );
        w.set("search", "one".into())?;
        w.set("replacement", "two".into())?;
        w.action("findMatchCase")?;
        w.action("replaceAll")?;
        assert_eq!(reopen(&w).plain_text(StoryRef::Body), "two ONE");
        let dir = tempfile::tempdir()?;
        let rev = w.revision();
        for ext in ["md", "png"] {
            let view = w.controls(Scene::default(), 1);
            assert!(
                view.side.iter().any(
                    |c| matches!(c,Control::Export {id,ext:suffix,..} if id==ext&&suffix==ext)
                )
            );
            let path = dir.path().join(format!("output.{ext}"));
            w.write(&path, ext)?;
            let data = std::fs::read(&path)?;
            if ext == "md" {
                assert!(String::from_utf8(data)?.contains("two ONE"));
            } else {
                assert_eq!(image::guess_format(&data)?, image::ImageFormat::Png);
                let page = image::load_from_memory(&data)?.to_rgba8();
                assert!(
                    page.width() > 500
                        && page.height() > 500
                        && page.pixels().any(|p| p != page.get_pixel(0, 0))
                );
            }
            assert_eq!(w.revision(), rev);
        }
        Ok(())
    }

    #[test]
    fn word_page_presets_columns_styles_and_notes_reopen() -> Result<()> {
        let mut w = Word::new(Document::from_text("Report"));
        w.action("style.Title")?;
        w.action("layout.A3")?;
        w.action("layout.moderate")?;
        let a3 = wordcraft_engine::cmd::page::sect(&w.session).page_w;
        w.action("layout.Legal")?;
        w.action("layout.wide")?;
        assert!(wordcraft_engine::cmd::page::sect(&w.session).page_w < a3);
        assert!(w.set("layout.columns", "13".into()).is_err());
        w.set("layout.columns", "2".into())?;
        w.action("pageNumber.top")?;
        w.action("pageNumber.right")?;
        w.action("insert.pageNumber")?;
        let doc = reopen(&w);
        assert_eq!(
            doc.body[0].as_para().unwrap().props.style.as_deref(),
            Some("Title")
        );
        assert!(
            doc.parts
                .keys()
                .any(|part| doc.plain_text(StoryRef::Part(*part)).contains('1'))
        );
        for name in ["references.footnote", "references.endnote"] {
            let mut note = Word::new(Document::from_text("Body"));
            note.set(name, "설명".into())?;
            let doc = reopen(&note);
            assert!(
                doc.parts
                    .keys()
                    .any(|part| doc.plain_text(StoryRef::Part(*part)).contains("설명"))
            );
        }
        Ok(())
    }

    #[test]
    fn toolbar_fields_and_layout_roundtrip() -> Result<()> {
        let mut w = Word::new(Document::from_text("Title"));
        w.set("zoom", "125%".into())?;
        assert_eq!(w.zoom, 1.25);
        w.action("fit")?;
        assert_eq!(w.zoom, 1.);
        w.action("select.all")?;
        w.set("toolbar-font", "Arial".into())?;
        w.set("toolbar-size", "16".into())?;
        w.action("format.strikethrough")?;
        w.action("para.justify")?;
        let doc = reopen(&w);
        let para = doc.body[0].as_para().unwrap();
        let props = para.props_of_char(0);
        assert_eq!(props.font.as_deref(), Some("Arial"));
        assert_eq!(props.size, Some(16.));
        assert_eq!(props.strike, Some(true));
        assert_eq!(doc.styles.resolve_para(&para.props).align, Align::Justify);
        w.run("caret.docEnd", json!({}))?;
        w.action("layout.break")?;
        w.set("margin-left", "12.7".into())?;
        let doc = reopen(&w);
        assert_eq!(doc.sections().len(), 2);
        assert!((doc.last_section.margin_left - 36.).abs() < 0.1);
        Ok(())
    }

    #[test]
    fn equation_and_shape_roundtrip() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.action("insert.equation")?;
        assert_eq!(w.take_focus().as_deref(), Some("insert.equation"));
        w.set("insert.equation", "x+y".into())?;
        w.set("equation.set", "a+b".into())?;
        let doc = reopen(&w);
        assert!(
            doc.body
                .iter()
                .filter_map(|b| b.as_para())
                .flat_map(|p| &p.objects)
                .any(|o| matches!(o, InlineObject::Equation { linear, .. } if linear == "a+b"))
        );
        let mut w = Word::new(Document::new());
        w.action("insert.ellipse")?;
        w.set("shape.width", "144".into())?;
        let doc = reopen(&w);
        assert!(
            doc.body
                .iter()
                .filter_map(|b| b.as_para())
                .flat_map(|p| &p.objects)
                .any(|o| matches!(o, InlineObject::Shape { w, .. } if (*w - 144.).abs() < 0.1))
        );
        Ok(())
    }

    #[test]
    fn text_box_returns_to_body_and_keeps_text() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.set("insert.textBox", "Box".into())?;
        w.action("textBox.toggle")?;
        assert_eq!(w.session.sel.focus.story, StoryRef::Body);
        let doc = reopen(&w);
        assert!(
            doc.parts
                .keys()
                .any(|id| doc.plain_text(StoryRef::Part(*id)).contains("Box"))
        );
        Ok(())
    }

    #[test]
    fn merge_and_split_roundtrip() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.set("insert.tableSize", "2x2".into())?;
        w.action("table.selectRow")?;
        for (action, count) in [("table.merge", 1), ("table.split", 2)] {
            w.action(action)?;
            let doc = reopen(&w);
            let table = doc.body.iter().find_map(|b| b.as_table()).unwrap();
            assert_eq!(table.rows[0].cells.len(), count);
        }
        Ok(())
    }

    #[test]
    fn heading_spacing_and_highlight() -> Result<()> {
        let mut w = Word::new(Document::from_text("Title"));
        w.action("select.all")?;
        w.action("para.heading3")?;
        w.action("format.emphasisMark")?;
        w.set("para.before", "13".into())?;
        w.set("para.after", "7".into())?;
        w.set("para.lineSpacing", "1.5".into())?;
        let before = w.revision();
        assert!(w.set("para.before", "NaN".into()).is_err());
        assert_eq!(before, w.revision());
        w.action("format.highlight")?;
        w.undo(false);
        assert_eq!(before, w.revision());
        w.undo(true);
        let doc = reopen(&w);
        let p = doc.body[0].as_para().unwrap();
        assert_eq!(p.props.style.as_deref(), Some("Heading3"));
        assert_eq!(
            p.props_of_char(0).emphasis,
            Some(wordcraft_doc::props::EmphasisMark::Dot)
        );
        let props = doc.styles.resolve_para(&p.props);
        assert_eq!((props.space_before, props.space_after), (13., 7.));
        assert_eq!(props.line_spacing, LineSpacing::Multiple(1.5));
        assert_eq!(
            p.props_of_char(0).highlight,
            Some(wordcraft_doc::props::Highlight::Yellow)
        );
        Ok(())
    }

    #[test]
    fn table_dimensions_and_shading() -> Result<()> {
        let mut w = Word::new(Document::new());
        assert!(w.set("insert.tableSize", "2x64".into()).is_err());
        w.set("insert.tableSize", "2 × 4".into())?;
        w.set("table.shading", "#123456".into())?;
        w.action("table.insertRowBelow")?;
        let doc = reopen(&w);
        let t = doc.body.iter().find_map(|b| b.as_table()).unwrap();
        assert_eq!((t.rows.len(), t.grid.len()), (3, 4));
        assert!(t.rows[0].cells[0].props.shading.is_some());
        Ok(())
    }

    #[test]
    fn word_table_column_and_row_tools_survive_save() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.set("insert.tableSize", "3x2".into())?;
        let rev = w.revision();
        w.action("table.selectColumn")?;
        assert_eq!(rev, w.revision());
        w.set("table.shading", "123456".into())?;
        w.action("table.clearShading")?;
        w.undo(false);
        w.action("table.selectTable")?;
        w.action("table.borders.all")?;
        w.action("table.distributeRows")?;
        let doc = reopen(&w);
        let table = doc.body.iter().find_map(|b| b.as_table()).unwrap();
        for row in &table.rows {
            assert!(row.props.height.is_some());
            assert!(row.cells[0].props.shading.is_some());
            assert!(row.cells[1].props.shading.is_none());
        }
        Ok(())
    }

    #[test]
    fn pasted_picture_size_and_description() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.paste("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC")?;
        w.set("picture.width", "84".into())?;
        w.set("picture.altText", "dot".into())?;
        let doc = reopen(&w);
        let p = doc.body[0].as_para().unwrap();
        assert!(
            matches!(p.object_at(0),Some(InlineObject::Image{w,alt,..}) if (*w-84.).abs()<0.01 && alt=="dot")
        );
        Ok(())
    }

    #[test]
    fn landscape_and_running_text() -> Result<()> {
        let mut w = Word::new(Document::from_text("body"));
        w.action("layout.A4")?;
        w.action("layout.landscape")?;
        for (action, text) in [
            ("insert.editHeader", "top"),
            ("insert.editFooter", "bottom"),
        ] {
            w.action(action)?;
            w.set("input", text.into())?;
            w.action("insert.closeHeader")?;
            assert_eq!(w.session.sel.focus.story, StoryRef::Body);
        }
        let doc = reopen(&w);
        let sec = &doc.last_section;
        assert!(sec.page_w > sec.page_h);
        for (id, text) in [
            (sec.headers.default, "top"),
            (sec.footers.default, "bottom"),
        ] {
            assert!(doc.plain_text(StoryRef::Part(id.unwrap())).contains(text));
        }
        Ok(())
    }

    #[test]
    fn review_navigation_and_thread() -> Result<()> {
        let mut w = Word::new(Document::from_text("target"));
        w.action("select.all")?;
        w.set("comment", "question".into())?;
        let mark = w.revision();
        w.action("review.previousComment")?;
        assert_eq!(w.revision(), mark);
        w.set("review.reply", "answer".into())?;
        let reply = *w
            .session
            .doc
            .comments
            .iter()
            .find(|(_, c)| c.parent.is_some())
            .unwrap()
            .0;
        let field = format!("review.editComment:{reply}");
        w.set(&field, "수정한 답글".into())?;
        w.undo(false);
        let part = StoryRef::Part(w.session.doc.comments[&reply].part);
        assert_eq!(w.session.doc.plain_text(part), "answer");
        w.undo(true);
        w.action("review.resolveComment")?;
        assert!(w.set(&field, "이미 해결됨".into()).is_err());
        let doc = reopen(&w);
        assert_eq!(doc.comments.len(), 2);
        assert!(doc.comments.values().any(|c| {
            c.parent.is_some()
                && doc
                    .plain_text(StoryRef::Part(c.part))
                    .contains("수정한 답글")
        }));
        assert!(doc.comments.values().all(|c| c.resolved));
        w.action("review.deleteComment")?;
        assert!(w.session.doc.comments.is_empty());
        w.undo(false);
        assert_eq!(w.session.doc.comments.len(), 2);
        Ok(())
    }

    #[test]
    fn previous_change_rejects_insert() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.action("review.trackChanges")?;
        w.set("input", "new".into())?;
        let mark = w.revision();
        w.action("review.previousChange")?;
        assert_eq!(mark, w.revision());
        assert_eq!(w.session.selected_clipboard_text(), "new");
        w.action("review.rejectAndNext")?;
        assert!(!reopen(&w).plain_text(StoryRef::Body).contains("new"));
        Ok(())
    }

    #[test]
    fn word_bulk_review_preserves_tracking_and_undo() -> Result<()> {
        let mut w = Word::new(Document::new());
        w.action("review.trackChanges")?;
        w.set("input", "변경 기록".into())?;
        let rev = w.revision();
        let markup = w.session.view.show_markup;
        w.action("review.markup")?;
        assert_ne!(markup, w.session.view.show_markup);
        assert_eq!(rev, w.revision());
        w.action("review.acceptAll")?;
        assert_eq!(reopen(&w).plain_text(StoryRef::Body), "변경 기록");
        w.undo(false);
        w.action("review.rejectAll")?;
        let doc = reopen(&w);
        assert!(doc.settings.track_changes);
        assert!(doc.plain_text(StoryRef::Body).is_empty());
        w.undo(false);
        assert_eq!(reopen(&w).plain_text(StoryRef::Body), "변경 기록");
        Ok(())
    }
}

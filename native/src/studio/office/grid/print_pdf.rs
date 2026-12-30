//! GridCraft's print compositor measures non-Latin text in full ems and
//! emits UTF-16BE through Adobe GB1. GB1 has no Hangul mappings. Embed a
//! Unicode Korean face in *generated* print jobs only. Keep all page geometry,
//! images, paths, charts and other scripts from the original print engine.
use super::*;
use pdfcraft_cos::{
    Dict, Document, Object, Stream,
    content::{self, Op},
};
use pdfcraft_fonts::{embedding, pdf::Metrics};
use std::collections::HashMap;

const FACE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/.deps/folio-font/GothicA1-Regular.ttf"
));
const RESOURCE: &str = "FolioKR";

struct Face {
    reference: Object,
    metrics: Metrics,
    codes: HashMap<char, Vec<u8>>,
}
impl Face {
    fn load(doc: &mut Document) -> Result<Self> {
        let mut fonts = Dict::new();
        let name = embedding::embed(doc, &mut fonts, FACE, "GothicA1-Regular")
            .map_err(anyhow::Error::msg)?;
        let reference = fonts
            .remove(name.as_bytes())
            .context("한글 글꼴이 없습니다.")?;
        let font = doc
            .dict(&reference)
            .context("한글 글꼴 정보를 읽을 수 없습니다.")?;
        let metrics = Metrics::from_dict(doc, &font);
        // Align a following Latin run exactly where the print compositor put it.
        let cid = font
            .get(b"DescendantFonts")
            .and_then(Object::as_array)
            .and_then(|v| v.first())
            .and_then(Object::as_ref)
            .context("한글 글꼴 매핑이 없습니다.")?;
        doc.update_dict(cid, |dict| {
            dict.remove(b"W");
            dict.set(b"DW".to_vec(), Object::Int(1000));
        })?;
        Ok(Self {
            reference,
            metrics,
            codes: HashMap::new(),
        })
    }

    fn rewrite(&mut self, original: &Op, text: &str, out: &mut Vec<u8>) -> Result<()> {
        let mut active = false;
        let mut bytes = Vec::new();
        let mut switch = original.clone();
        switch.operands[0] = Object::name(RESOURCE);
        for c in text.chars() {
            let korean = is_hangul(c);
            if active != korean {
                show(&mut bytes, out);
                content::write_op(if korean { &switch } else { original }, out);
                active = korean;
            }
            if korean {
                if let std::collections::hash_map::Entry::Vacant(e) = self.codes.entry(c) {
                    let code = self
                        .metrics
                        .encode(c.encode_utf8(&mut [0; 4]))
                        .with_context(|| format!("한글 글꼴에 '{c}' 문자가 없습니다."))?;
                    e.insert(code);
                }
                bytes.extend_from_slice(&self.codes[&c]);
            } else {
                for unit in c.encode_utf16(&mut [0; 2]) {
                    bytes.extend_from_slice(&unit.to_be_bytes())
                }
            }
        }
        show(&mut bytes, out);
        if active {
            content::write_op(original, out)
        }
        Ok(())
    }
}

fn show(bytes: &mut Vec<u8>, out: &mut Vec<u8>) {
    if !bytes.is_empty() {
        content::write_op(
            &Op::new("Tj", vec![content::string(std::mem::take(bytes))]),
            out,
        );
    }
}
fn is_hangul(c: char) -> bool {
    matches!(c, 'ᄀ'..='ᇿ' | 'ㄱ'..='ㆎ' | '가'..='힣')
}

pub(super) fn localize(bytes: Vec<u8>) -> Result<Vec<u8>> {
    if !bytes
        .windows(b"UniGB-UTF16-H".len())
        .any(|w| w == b"UniGB-UTF16-H")
    {
        return Ok(bytes);
    }
    let source = Arc::new(bytes);
    let mut doc = Document::open(source.clone())?;
    let mut face = None;
    for page in pdfcraft_model::pages(&doc) {
        let Some(mut resources) = page.dict.get(b"Resources").and_then(|r| doc.dict(r)) else {
            continue;
        };
        let Some(mut fonts) = resources.get(b"Font").and_then(|r| doc.dict(r)) else {
            continue;
        };
        let Some(cid) = fonts.iter().find_map(|(name, object)| {
            let font = doc.dict(object)?;
            (font.get(b"Encoding")?.as_name()? == b"UniGB-UTF16-H").then(|| name.clone())
        }) else {
            continue;
        };
        let content = page
            .dict
            .get(b"Contents")
            .and_then(Object::as_ref)
            .context("인쇄할 페이지가 없습니다.")?;
        let stream = doc.get(content);
        let Object::Stream(stream) = stream.as_ref() else {
            bail!("인쇄할 페이지를 읽을 수 없습니다.")
        };
        let raw = stream.decoded()?;
        let mut font = None;
        let mut replacement = Vec::new();
        let mut pos = 0;
        for op in content::ops(&raw) {
            if op.is("Tf") {
                font = (op.name(0) == Some(cid.as_slice())).then_some(op);
                continue;
            }
            let Some(font) = font.as_ref() else { continue };
            if !op.is("Tj") {
                continue;
            }
            let Some(s) = op.operands.first().and_then(Object::as_string) else {
                continue;
            };
            let units = s
                .bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|u| u16::from_be_bytes(*u))
                .collect::<Vec<_>>();
            let text = String::from_utf16(&units)?;
            if !text.chars().any(is_hangul) {
                continue;
            }
            let face = match &mut face {
                Some(face) => face,
                None => face.insert(Face::load(&mut doc)?),
            };
            replacement.extend_from_slice(&raw[pos..op.span.start]);
            replacement.push(b'\n');
            face.rewrite(font, &text, &mut replacement)?;
            pos = op.span.end;
        }
        if pos == 0 {
            continue;
        }
        let font = face.as_ref().context("한글 글꼴이 없습니다.")?;
        replacement.extend_from_slice(&raw[pos..]);
        fonts.set(RESOURCE.as_bytes().to_vec(), font.reference.clone());
        resources.set(b"Font".to_vec(), Object::Dict(fonts));
        doc.update_dict(page.obj, |dict| {
            dict.set(b"Resources".to_vec(), Object::Dict(resources))
        })?;
        doc.set(
            content,
            Object::Stream(Stream::flate(Dict::new(), &replacement)),
        );
    }
    if face.is_none() {
        drop(doc);
        return Ok(Arc::unwrap_or_clone(source));
    }
    Ok(pdfcraft_cos::write_full(&doc, &Default::default())?)
}

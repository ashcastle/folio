//! Form values stay editable Unicode strings. The form compositor marks fields
//! whose simple /DA font cannot draw some characters. Give those text widgets
//! an embedded appearance too, for printers and viewers without system fonts.
use super::*;
use engine::form_appearance;
use pdfcraft_cos::{Dict, Document as Cos, Object, Stream, content};
use pdfcraft_fonts::{embedding, pdf::Metrics};

const NAME: &str = "FolioKR";
fn child(doc: &Cos, dict: &Dict, key: &[u8]) -> Dict {
    dict.get(key).and_then(|o| doc.dict(o)).unwrap_or_default()
}

/// Ask PdfCraft's form layout to emit Unicode instead of replacing Hangul
/// with '?'. This font description exists only in the layout copy. The saved
/// document gets the embedded TrueType font with its actual CIDs and ToUnicode.
fn layout_document(doc: &Cos, form: &Dict) -> Result<Cos> {
    let mut scratch = doc.clone();
    let mut form = form.clone();
    let mut dr = child(doc, &form, b"DR");
    let mut fonts = child(doc, &dr, b"Font");
    let mut unicode = Dict::new();
    unicode.set(b"Subtype".to_vec(), Object::name("Type0"));
    unicode.set(b"Encoding".to_vec(), Object::name("UniKS-UTF8-H"));
    fonts.set(NAME.as_bytes().to_vec(), Object::Dict(unicode));
    dr.set(b"Font".to_vec(), Object::Dict(fonts));
    form.set(b"DR".to_vec(), Object::Dict(dr));
    scratch.update_dict(
        scratch
            .root()
            .context("PDF 문서 정보를 읽을 수 없습니다.")?,
        |d| d.set(b"AcroForm".to_vec(), Object::Dict(form)),
    )?;
    Ok(scratch)
}

fn appearance(
    scratch: &mut Cos,
    field: &engine::FormField,
    widget: &engine::FormWidget,
    metrics: &Metrics,
    reference: &Object,
) -> Result<Option<Stream>> {
    let da = scratch
        .get(widget.obj)
        .as_dict()
        .and_then(|d| d.get(b"DA"))
        .and_then(|o| scratch.resolve(o).as_string().map(|s| s.to_text()));
    let da = form_appearance::parse_da(da.as_deref().unwrap_or(&field.da));
    let da = format!("/{NAME} {} Tf {}", da.size, da.color);
    scratch.update_dict(widget.obj, |d| {
        d.set(b"DA".to_vec(), content::string(da.into_bytes()))
    })?;
    let stream = form_appearance::field_appearance(scratch, field, widget, &field.value);
    let raw = stream.decoded()?;
    let mut data = vec![];
    let mut korean = false;
    let mut changed = false;
    for mut op in content::ops(&raw) {
        if op.is("Tf") {
            korean = op.name(0) == Some(NAME.as_bytes());
        }
        if korean
            && op.is("Tj")
            && let Some(s) = op.operands.first().and_then(Object::as_string)
        {
            let text = std::str::from_utf8(&s.bytes)?;
            let Some(encoded) = metrics.encode(text) else {
                return Ok(None);
            };
            op.operands[0] = content::string(encoded);
            changed = true;
        }
        content::write_op(&op, &mut data);
    }
    if !changed {
        return Ok(None);
    }
    let mut dict = stream.dict;
    let mut res = child(scratch, &dict, b"Resources");
    let mut fonts = child(scratch, &res, b"Font");
    fonts.set(NAME.as_bytes().to_vec(), reference.clone());
    res.set(b"Font".to_vec(), Object::Dict(fonts));
    dict.set(b"Resources".to_vec(), Object::Dict(res));
    Ok(Some(Stream::flate(dict, &data)))
}

impl Pdf {
    pub(super) fn field_appearances(&self, bytes: Arc<Vec<u8>>) -> Result<Arc<Vec<u8>>> {
        let doc = self.doc();
        if doc.info.encrypted
            || doc.is_signed()
            || !doc.allows_form_filling()
            || !doc.form.iter().any(|f| {
                f.kind == FormFieldKind::Text
                    && !f.has(field_flags::PASSWORD | field_flags::FILE_SELECT)
                    && f.value.iter().any(|s| s.chars().any(is_korean))
            })
        {
            return Ok(bytes);
        }
        let mut cos = Cos::open(bytes.clone())?;
        let root = cos.root().context("PDF 문서 정보를 읽을 수 없습니다.")?;
        let Some(form_entry) = cos
            .get(root)
            .as_dict()
            .and_then(|d| d.get(b"AcroForm"))
            .cloned()
        else {
            return Ok(bytes);
        };
        let Some(mut form) = cos.dict(&form_entry) else {
            return Ok(bytes);
        };
        let mut candidates = vec![];
        let mut unresolved = false;
        for field in doc.form.iter() {
            for w in &field.widgets {
                let obj = cos.get(w.obj);
                let Some(dict) = obj
                    .as_dict()
                    .filter(|d| d.name(b"Subtype") == Some(b"Widget"))
                else {
                    continue;
                };
                let Some(first) = pdfcraft_fonts::undrawn_mark(dict) else {
                    continue;
                };
                if is_korean(first) && field.kind == FormFieldKind::Text && self.writable(field, w)
                {
                    candidates.push((field, w));
                } else {
                    unresolved = true;
                }
            }
        }
        if candidates.is_empty() {
            return Ok(bytes);
        }
        let mut scratch = layout_document(&cos, &form)?;
        let mut dr = child(&cos, &form, b"DR");
        let mut fonts = child(&cos, &dr, b"Font");
        let key = embedding::embed(&mut cos, &mut fonts, KOREAN_FACE, "GothicA1-Regular")
            .map_err(anyhow::Error::msg)?;
        let reference = fonts
            .get(key.as_bytes())
            .context("양식용 한글 글꼴이 없습니다.")?
            .clone();
        let font = cos
            .dict(&reference)
            .context("한글 글꼴 정보를 읽을 수 없습니다.")?;
        let metrics = Metrics::from_dict(&cos, &font);
        let mut changed = false;
        for (field, widget) in candidates {
            let Some(stream) = appearance(&mut scratch, field, widget, &metrics, &reference)?
            else {
                unresolved = true;
                continue;
            };
            let mut ap = cos
                .get(widget.obj)
                .as_dict()
                .map(|d| child(&cos, d, b"AP"))
                .unwrap_or_default();
            ap.set(b"N".to_vec(), Object::Ref(cos.add(Object::Stream(stream))));
            cos.update_dict(widget.obj, |d| {
                d.set(b"AP".to_vec(), Object::Dict(ap));
                pdfcraft_fonts::set_undrawn_mark(d, None);
            })?;
            changed = true;
        }
        if !changed {
            return Ok(bytes);
        }
        dr.set(b"Font".to_vec(), Object::Dict(fonts));
        form.set(b"DR".to_vec(), Object::Dict(dr));
        if !unresolved {
            form.remove(b"NeedAppearances");
        }
        if let Some(r) = form_entry.as_ref() {
            cos.set(r, Object::Dict(form));
        } else {
            cos.update_dict(root, |d| d.set(b"AcroForm".to_vec(), Object::Dict(form)))?;
        }
        Ok(Arc::new(pdfcraft_cos::write_incremental(
            &cos,
            &Default::default(),
        )?))
    }
}
pub(super) fn is_korean(c: char) -> bool {
    matches!(c,'가'..='힣'|'ㄱ'..='ㆎ'|'ᄀ'..='ᇿ')
}

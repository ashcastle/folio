
// The shared Markdown writer normally emits image.<ext> next to the document.
// Officer delivers one file, so resolve every image against the same flow in
// document order. Never guess the target of a literal or ambiguous placeholder.
fn officer_markdown(doc: &Document) -> Result<String, String> {
    use craft_flow::{FBlock, Img, Inline};
    const LIMIT: usize = 32 * 1024 * 1024;
    const MISMATCH: &str = "그림 위치를 확인할 수 없습니다. 원본을 보존하려면 DOCX로 저장하세요.";
    const LARGE: &str = "그림을 포함한 Markdown은 32MB, 그림 한 장은 4MB까지 저장할 수 있습니다.";
    fn images<'a>(blocks: &'a [FBlock], found: &mut Vec<&'a Img>) {
        for block in blocks {
            match block {
                FBlock::Para(p) => {
                    for inline in &p.inlines {
                        if let Inline::Image(img) = inline { found.push(img); }
                    }
                }
                FBlock::Table(table) => {
                    for cell in table.rows.iter().flatten() { images(&cell.blocks, found); }
                }
            }
        }
    }
    let shared = to_shared(doc)?;
    let raw = craft_markdown::export(&shared);
    if raw.len() > LIMIT { return Err(LARGE.into()); }
    let flow = craft_flow::from_doc(&shared);
    let mut found = Vec::new();
    images(&flow.blocks, &mut found);
    if found.is_empty() { return Ok(raw); }
    if raw.matches("](image.").count() != found.len() { return Err(MISMATCH.into()); }
    let mut rest = raw.as_str();
    let mut out = String::with_capacity(raw.len());
    for img in found {
        let alt = craft_markdown::escape(&img.alt);
        let pattern = format!("![{alt}](image.{})", img.ext);
        let (before, after) = rest.split_once(pattern.as_str()).ok_or(MISMATCH)?;
        let ext = match craft_flow::sniff_image(&img.data) {
            Some(ext @ ("png" | "jpeg" | "gif" | "webp")) => ext,
            _ => return Err("Markdown에 넣을 수 없는 그림입니다. PNG나 JPEG로 바꿔 주세요.".into()),
        };
        let header = format!("![{alt}](data:image/{ext};base64,");
        let encoded = img.data.len().div_ceil(3) * 4;
        if img.data.len() > 4 * 1024 * 1024 ||
            out.len() + before.len() + header.len() + encoded + 1 + after.len() > LIMIT {
            return Err(LARGE.into());
        }
        out.push_str(before);
        out.push_str(&header);
        out.push_str(&craft_flow::base64_encode(&img.data));
        out.push(')');
        rest = after;
    }
    out.push_str(rest);
    Ok(out)
}

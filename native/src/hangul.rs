//! Native RHWP access. Body and table addresses use model indexes, never
//! screen coordinates. Binary saves always go to a separate document.
use crate::document::{Field, Kind, MAX_FIELDS};
use anyhow::{Result, ensure};
use rhwp::{DocumentCore, model::control::Control};
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

const TEMPLATE: &[u8] = include_bytes!("../.deps/rhwp/saved/blank2010.hwp");

// Native GPUI workers may have only a 512 KiB stack on macOS. RHWP's table
// layout can exceed it during initial pagination, even on an empty document.
// Keep the entire engine and its drop on one bounded stack on every platform.
// Scoped borrowing avoids copying either the source bytes or the edit list.
fn with_core<T: Send>(
    bytes: &[u8],
    run: impl FnOnce(&mut DocumentCore) -> Result<T> + Send,
) -> Result<T> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("folio-hangul".into())
            .stack_size(16 * 1024 * 1024)
            .spawn_scoped(scope, move || {
                let mut core =
                    DocumentCore::from_bytes(bytes).map_err(|e| anyhow::anyhow!("{e}"))?;
                run(&mut core)
            })?
            .join()
            .map_err(|_| anyhow::anyhow!("한글 문서를 처리하지 못했습니다."))?
    })
}

pub fn blank(kind: Kind) -> Result<Arc<[u8]>> {
    if kind == Kind::Hwp {
        return Ok(TEMPLATE.into());
    }
    with_core(TEMPLATE, |core| {
        Ok(core
            .export_hwpx_native()
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .into())
    })
}

#[derive(Clone, Copy)]
pub struct Address {
    section: usize,
    para: usize,
    cell: Option<(usize, usize, usize)>,
}

fn editable(core: &DocumentCore) -> Result<()> {
    let doc = core.document();
    ensure!(
        !doc.header.encrypted && !doc.header.distribution && !doc.is_hwp3_variant,
        "암호 문서, 배포용 문서, 한글 3 문서는 이 편집기에서 수정할 수 없습니다."
    );
    Ok(())
}
pub fn open(bytes: &[u8]) -> Result<(Vec<Address>, Vec<Field>)> {
    ensure!(
        bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
        "한글 파일 형식을 확인하세요."
    );
    with_core(bytes, |core| {
        editable(core)?;
        let mut points = Vec::new();
        let mut fields = Vec::new();
        let mut add = |at, label: String, value: &str| -> Result<()> {
            ensure!(
                points.len() < MAX_FIELDS,
                "한글 문서에 단락이 너무 많습니다."
            );
            points.push(at);
            fields.push(Field::new(label, value, value.contains(['\r', '\t'])));
            Ok(())
        };
        for (section, part) in core.document().sections.iter().enumerate() {
            for (para, body) in part.paragraphs.iter().enumerate() {
                let at = Address {
                    section,
                    para,
                    cell: None,
                };
                if !body.text.is_empty() || body.controls.is_empty() || part.paragraphs.len() == 1 {
                    add(
                        at,
                        format!("{}구역 · {}문단", section + 1, para + 1),
                        &body.text,
                    )?;
                }
                for (control, object) in body.controls.iter().enumerate() {
                    if let Control::Table(table) = object {
                        for (idx, cell) in table.cells.iter().enumerate() {
                            for (line, item) in cell.paragraphs.iter().enumerate() {
                                add(
                                    Address {
                                        cell: Some((control, idx, line)),
                                        ..at
                                    },
                                    format!(
                                        "표 · {}행 {}열 · {}",
                                        cell.row + 1,
                                        cell.col + 1,
                                        line + 1
                                    ),
                                    &item.text,
                                )?;
                            }
                        }
                    }
                }
            }
        }
        Ok((points, fields))
    })
}

// A grapheme may include several scalar values. Keep coincident prefix and
// suffix runs intact, and convert to RHWP's scalar offsets only at the end.
pub fn delta<'a>(old: &str, new: &'a str) -> (usize, usize, &'a str) {
    let prefix: usize = old
        .graphemes(true)
        .zip(new.graphemes(true))
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len())
        .sum();
    let suffix: usize = old[prefix..]
        .graphemes(true)
        .rev()
        .zip(new[prefix..].graphemes(true).rev())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len())
        .sum();
    (
        old[..prefix].chars().count(),
        old[prefix..old.len() - suffix].chars().count(),
        &new[prefix..new.len() - suffix],
    )
}
pub fn encode(bytes: &[u8], points: &[Address], fields: &[Field]) -> Result<Vec<u8>> {
    with_core(bytes, |core| {
        editable(core)?;
        ensure!(points.len() == fields.len(), "문단 수가 변경되었습니다.");
        for (
            &Address {
                section,
                para,
                cell,
            },
            field,
        ) in points.iter().zip(fields).rev()
        {
            if !field.changed() {
                continue;
            }
            let (pos, len, text) = delta(&field.original, &field.value);
            if let Some((control, idx, line)) = cell {
                if len > 0 {
                    core.delete_text_in_cell_native(section, para, control, idx, line, pos, len)
                        .map_err(|e| anyhow::anyhow!("{e}"))?;
                }
                if !text.is_empty() {
                    core.insert_text_in_cell_native(section, para, control, idx, line, pos, text)
                        .map_err(|e| anyhow::anyhow!("{e}"))?;
                }
            } else {
                if len > 0 {
                    core.delete_text_native(section, para, pos, len)
                        .map_err(|e| anyhow::anyhow!("{e}"))?;
                }
                if !text.is_empty() {
                    core.insert_text_native(section, para, pos, text)
                        .map_err(|e| anyhow::anyhow!("{e}"))?;
                }
            }
        }
        core.export_hwp_native().map_err(|e| anyhow::anyhow!("{e}"))
    })
}

pub fn preview(bytes: &[u8]) -> Result<Vec<u8>> {
    with_core(bytes, |core| {
        ensure!(
            core.page_count() <= 300,
            "미리 보기는 300쪽까지 지원합니다."
        );
        core.render_document_pdf_native()
            .map_err(|e| anyhow::anyhow!("{e}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Document;
    #[test]
    fn diff_preserves_combined_korean_and_emoji() {
        assert_eq!(delta("가🏫안녕😊", "가🏫학교😊"), (2, 2, "학교"));
        assert_eq!(delta("포도", "포도밭"), (2, 0, "밭"));
        assert_eq!(delta("👩‍🔧님", "👩‍💻님"), (0, 3, "👩‍💻"));
    }
    #[test]
    fn preview_from_small_platform_worker() -> Result<()> {
        std::thread::Builder::new()
            .stack_size(512 * 1024)
            .spawn(|| -> Result<()> {
                let hwpx = blank(Kind::Hwpx)?;
                ensure!(preview(&hwpx)?.starts_with(b"%PDF"), "missing preview");
                Ok(())
            })?
            .join()
            .unwrap()
    }

    #[test]
    fn korean_binary_text_can_be_revised_and_previewed() -> Result<()> {
        let mut doc = Document::decode("원본.hwp".into(), TEMPLATE.into())?;
        ensure!(!doc.fields.is_empty(), "blank");
        doc.update(0, "봄 여행 일정".into());
        let filled = doc.bytes()?;
        let mut doc = Document::decode("초안.hwp".into(), filled)?;
        assert_eq!(&*doc.fields[0].value, "봄 여행 일정");
        doc.update(0, "가을 여행 일정".into());
        let bytes = doc.bytes()?;
        let reopened = Document::decode("수정본.hwp".into(), bytes.clone())?;
        assert_eq!(&*reopened.fields[0].value, "가을 여행 일정");
        assert!(preview(&bytes)?.starts_with(b"%PDF"));
        Ok(())
    }
}

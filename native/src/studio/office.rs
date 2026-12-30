//! Rich editors use the native layout and file codecs. The document list,
//! operating system dialogs, composition, recovery and save are GPUI-owned.
mod deck;
mod grid;
mod pdf;
#[cfg(test)]
mod tests;
mod word;
use super::{api::*, history::History};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

pub(super) fn open(id: &str, path: Option<&Path>) -> Result<Box<dyn Editor>> {
    match id {
        "word" => word::open(path),
        "grid" => grid::open(path),
        "deck" => deck::open(path),
        "pdf" => pdf::open(path),
        _ => bail!("문서 종류를 확인하세요."),
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn legacy(snapshot: crate::legacy::WordSnapshot) -> Result<Box<dyn Editor>> {
    ensure!(
        snapshot.len() <= crate::MAX_DOCUMENT_BYTES,
        "문서가 너무 큽니다."
    );
    let name = file_name(snapshot.path())?.to_owned();
    word::from_bytes(&name, &snapshot.into_bytes())
}

fn file_name(path: &Path) -> Result<&str> {
    path.file_name()
        .and_then(|name| name.to_str())
        .context("파일 이름을 확인하세요.")
}

fn read(path: &Path) -> Result<Vec<u8>> {
    crate::document::read(path, crate::MAX_DOCUMENT_BYTES)
}

/// The native typesetters need more stack space than a platform task gets.
#[cfg(target_os = "macos")]
pub fn print_document(doc: &crate::document::Document) -> Result<Vec<u8>> {
    use crate::document::Kind;
    let kind = doc.kind;
    let bytes = if kind.plain() {
        Arc::from(doc.fields[0].value.as_bytes())
    } else {
        doc.bytes()?
    };
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(move || match kind {
            Kind::Hwp | Kind::Hwpx => crate::hangul::preview(&bytes),
            Kind::Word => word::print("print.docx", &bytes),
            Kind::Slides => deck::print(&bytes),
            Kind::Sheet => grid::print(&bytes),
            Kind::Pdf => pdf::print(&bytes),
            _ => word::print("print.txt", &bytes),
        })?
        .join()
        .map_err(|_| anyhow::anyhow!("인쇄할 문서를 만들지 못했습니다."))?
}

#[derive(Default)]
struct Raster {
    stamp: Option<(u64, usize, u32, u32)>,
    image: Option<Arc<image::RgbaImage>>,
}
impl Raster {
    fn get(
        &mut self,
        stamp: (u64, usize, u32, u32),
        render: impl FnOnce() -> Result<image::RgbaImage>,
    ) -> Result<Arc<image::RgbaImage>> {
        if self.stamp == Some(stamp)
            && let Some(image) = &self.image
        {
            return Ok(image.clone());
        }
        let image = Arc::new(render()?);
        self.stamp = Some(stamp);
        self.image = Some(image.clone());
        Ok(image)
    }
}

fn raster_scale(w: f32, h: f32, zoom: f32, scale: f32) -> Result<f32> {
    ensure!(
        w.is_finite() && h.is_finite() && w > 0. && h > 0. && w.max(h) < 100_000.,
        "페이지 크기를 확인하세요."
    );
    Ok((zoom * scale.clamp(1., 2.))
        .min(4800. / w.max(h))
        .min((9_000_000. / (w * h)).sqrt()))
}

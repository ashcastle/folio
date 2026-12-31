//! GUI clipboard actions and inter-editor copies are separate from Save.
//! The source worker exports a private, short-lived file. The receiving
//! worker imports it as an unsaved project with no link back to the source.
use super::api::{Editor, Event};
use anyhow::{Result, ensure};
use std::io::{Cursor, Write};
use tempfile::TempPath;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CopyTo {
    Photo,
    Material,
    Pdf,
}

impl CopyTo {
    pub fn for_tool(tool: &str) -> Option<Self> {
        match tool {
            "word" | "hwp" | "grid" | "design" => Some(Self::Pdf),
            "photo" => Some(Self::Material),
            "cad" | "fig" | "vector" | "deck" | "solid" | "light" | "material" | "texture"
            | "film" | "ani" | "effect" | "pdf" => Some(Self::Photo),
            _ => None,
        }
    }
    pub fn editor(self) -> &'static str {
        match self {
            Self::Photo => "photo",
            Self::Material => "material",
            Self::Pdf => "pdf",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Photo => "사진 편집으로 보내기",
            Self::Material => "재질로 보내기",
            Self::Pdf => "PDF 편집으로 보내기",
        }
    }
    pub(super) fn render(self, editor: &mut dyn Editor) -> Result<TempPath> {
        let ext = if self == Self::Pdf { "pdf" } else { "png" };
        let path = tempfile::Builder::new()
            .prefix("Folio-")
            .suffix(&format!(".{ext}"))
            .tempfile()?
            .into_temp_path();
        editor.write(&path, ext)?;
        let meta = path.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() > 0 && meta.len() <= crate::document::MAX_BYTES as u64,
            "보낼 사본의 크기를 확인하세요. 최대 96MB까지 보낼 수 있습니다."
        );
        Ok(path)
    }
}

pub fn accepts_bitmap(tool: &str) -> bool {
    matches!(
        tool,
        "word" | "grid" | "deck" | "pdf" | "photo" | "material" | "hwp"
    )
}

pub(super) fn paste_bitmap(tool: &str, editor: &mut dyn Editor, bytes: Vec<u8>) -> Result<()> {
    ensure!(accepts_bitmap(tool), "그림을 붙일 수 없는 작업입니다.");
    ensure!(
        bytes.len() <= crate::document::MAX_BYTES,
        "클립보드의 그림이 너무 큽니다."
    );
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    // Decode on the document thread, with bounded dimensions, before passing
    // an ordinary lossless PNG into the existing picture import path.
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(192 * 1024 * 1024);
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    reader.limits(limits);
    let picture = reader.decode()?;
    ensure!(
        u64::from(picture.width()) * u64::from(picture.height()) <= 36_000_000,
        "그림 해상도가 너무 큽니다."
    );
    let mut file = tempfile::Builder::new().suffix(".png").tempfile()?;
    picture.write_to(&mut file, image::ImageFormat::Png)?;
    file.flush()?;
    let path = file.into_temp_path();
    let id = match tool {
        "pdf" => "image",
        "hwp" => "insert:image",
        _ => "drop",
    };
    editor.event(Event::Files(id.into(), vec![path.to_path_buf()]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::{api::Size, open};
    #[test]
    fn clipboard_pixels_go_through_picture_import_and_undo_without_a_system_clipboard() -> Result<()>
    {
        let mut png = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(21, 32, image::Rgba([31, 56, 98, 255]))
            .write_to(&mut png, image::ImageFormat::Png)?;
        for id in ["word", "grid", "deck", "pdf", "photo", "material", "hwp"] {
            let mut editor = open(id, None, false)?;
            editor.view(Size {
                w: 850.,
                h: 510.,
                scale: 1.,
            })?;
            let start = editor.revision();
            paste_bitmap(id, &mut *editor, png.get_ref().clone())
                .map_err(|e| anyhow::anyhow!("{id}: {e:#}"))?;
            assert_ne!(start, editor.revision(), "{id}");
            assert!(editor.can_undo(), "{id}");
            editor.event(Event::Undo)?;
            assert_eq!(start, editor.revision(), "{id}");
            assert!(paste_bitmap(id, &mut *editor, vec![0; 12]).is_err());
            assert_eq!(start, editor.revision(), "{id}");
        }
        Ok(())
    }
}

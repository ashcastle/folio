//! A saved, read-only picture while the kernel opens an editable design.
//! Match the pinned SolidCraft thumbnail/2 cache key and decode limits.
//! Any missing, stale, malformed or out-of-budget cache is a normal miss.
use super::*;
use image::{ImageFormat, ImageReader, Limits, RgbaImage};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufReader, Cursor, Read, Seek, SeekFrom},
    sync::Arc,
};
use zip::ZipArchive;

const PNG_BYTES: u64 = 512 << 10;
const DOCUMENT_BYTES: u64 = 16 << 20;
const WIDTH: u32 = 512;
const HEIGHT: u32 = 384;

// Bound raw reads as well as the expanded parts. Never materialize linked
// assets, evaluated solids or the entire project to retrieve its picture.
struct Budget(File, u64);
impl Read for Budget {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = buf.len().min(self.1 as usize);
        if n == 0 && !buf.is_empty() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let read = self.0.read(&mut buf[..n])?;
        self.1 -= read as u64;
        Ok(read)
    }
}
impl Seek for Budget {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.0.seek(pos)
    }
}

fn part(zip: &mut ZipArchive<BufReader<Budget>>, name: &str, limit: u64) -> Option<Vec<u8>> {
    let file = zip.by_name(name).ok()?;
    let n = file.size();
    if file.compressed_size() > limit + 1024 || n > limit || n == 0 || !file.is_file() {
        return None;
    }
    let mut bytes = Vec::with_capacity(n as usize);
    file.take(n + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() == n as usize).then_some(bytes)
}

fn hash(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(hex, "{byte:02x}").expect("writing into a String cannot fail");
    }
    hex
}

fn cached(path: &Path) -> Option<RgbaImage> {
    if !matches!(
        path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
        "sc" | "solidcraft" | "scprt" | "scasm"
    ) || !path.symlink_metadata().ok()?.is_file()
    {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > u32::MAX as u64 {
        return None;
    }
    // SolidCraft writes a single-volume archive without a comment. Screen
    // directory size and entry count before allocating ZIP metadata.
    let mut tail = [0; 42];
    file.seek(SeekFrom::End(-42)).ok()?;
    file.read_exact(&mut tail).ok()?;
    let end = &tail[20..];
    let count = u16::from_le_bytes(end[10..12].try_into().ok()?);
    let size = u32::from_le_bytes(end[12..16].try_into().ok()?);
    let start = u32::from_le_bytes(end[16..20].try_into().ok()?);
    if tail.starts_with(b"PK\x06\x07")
        || !end.starts_with(b"PK\x05\x06\0\0\0\0")
        || end[20..] != [0, 0]
        || end[8..10] != end[10..12]
        || !(4..=4096).contains(&count)
        || size > 2 << 20
        || start as u64 + size as u64 + 22 != meta.len()
    {
        return None;
    }
    let mut zip = ZipArchive::new(BufReader::new(Budget(file, 24 << 20))).ok()?;
    if zip.len() != count as usize || zip.offset() != 0 {
        return None;
    }
    let container: Value = serde_json::from_slice(&part(&mut zip, "container.json", 4096)?).ok()?;
    if container["format"] != "solidcraft-container/1" {
        return None;
    }
    let key: Value = serde_json::from_slice(&part(&mut zip, "cache/thumbnail.json", 4096)?).ok()?;
    if key["format"] != "solidcraft-thumbnail/2" {
        return None;
    }
    let png = part(&mut zip, "cache/thumbnail.png", PNG_BYTES)?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || png.get(16..20)? != WIDTH.to_be_bytes()
        || png.get(20..24)? != HEIGHT.to_be_bytes()
        || key["payload"] != hash(&png)
        || key["document"] != hash(&part(&mut zip, "document.json", DOCUMENT_BYTES)?)
    {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(png), ImageFormat::Png);
    let mut limits = Limits::default();
    limits.max_image_width = Some(WIDTH);
    limits.max_image_height = Some(HEIGHT);
    limits.max_alloc = Some(4 << 20);
    reader.limits(limits);
    Some(reader.decode().ok()?.into_rgba8())
}

pub fn thumbnail(path: &Path, size: Size) -> Option<View> {
    picture(
        cached(path)?,
        size,
        "저장된 미리보기 · 3D 설계를 여는 중입니다.".into(),
    )
}

pub(super) fn partial(bytes: Vec<u8>, size: Size, status: String) -> Option<View> {
    picture(RgbaImage::from_raw(WIDTH, HEIGHT, bytes)?, size, status)
}

fn picture(image: RgbaImage, size: Size, status: String) -> Option<View> {
    if !size.w.is_finite() || !size.h.is_finite() || size.w < 64. || size.h < 64. {
        return None;
    }
    let scale = (size.w * 0.86 / WIDTH as f32)
        .min(size.h * 0.82 / HEIGHT as f32)
        .min(1.);
    let (w, h) = (WIDTH as f32 * scale, HEIGHT as f32 * scale);
    let mut scene = Scene::new(render::BACK);
    scene.image(
        [(size.w - w) * 0.5, (size.h - h) * 0.5, w, h],
        Arc::new(image),
    );
    Some(View {
        scene,
        status,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    const SIZE: Size = Size {
        w: 320.,
        h: 180.,
        scale: 2.,
    };
    const DOC: &[u8] = br#"{"name":"bracket"}"#;

    fn image(width: u32) -> Result<Vec<u8>> {
        let mut png = Cursor::new(Vec::new());
        RgbaImage::from_pixel(width, HEIGHT, image::Rgba([16, 32, 64, 255]))
            .write_to(&mut png, ImageFormat::Png)?;
        Ok(png.into_inner())
    }

    fn project(path: &Path, doc: &[u8], png: &[u8], payload: &str) -> Result<()> {
        let mut zip = ZipWriter::new(File::create(path)?);
        let key = json!({
            "format": "solidcraft-thumbnail/2",
            "document": hash(DOC),
            "payload": payload
        });
        let key = serde_json::to_vec(&key)?;
        for (name, data) in [
            (
                "container.json",
                br#"{"format":"solidcraft-container/1"}"#.as_slice(),
            ),
            ("document.json", doc),
            ("cache/thumbnail.json", &key),
            ("cache/thumbnail.png", png),
        ] {
            zip.start_file(name, SimpleFileOptions::default())?;
            zip.write_all(data)?;
        }
        zip.finish()?;
        Ok(())
    }

    #[test]
    fn saved_picture_is_read_only_and_never_used_for_an_import() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("부품.SC");
        let png = image(WIDTH)?;
        project(&path, DOC, &png, &hash(&png))?;
        let view = thumbnail(&path, SIZE).context("valid thumbnail missed")?;
        assert!(view.side.is_empty() && view.toolbar.is_empty());
        let [Mark::Image([x, y, w, h], picture)] = view.scene.marks.as_slice() else {
            bail!("expected one read-only image");
        };
        assert!(*x > 0. && *y > 0. && *w < SIZE.w && *h < SIZE.h);
        assert_eq!(picture.dimensions(), (WIDTH, HEIGHT));
        assert_eq!(picture.get_pixel(0, 0).0, [16, 32, 64, 255]);
        for extension in ["scprt", "scasm"] {
            let other = path.with_extension(extension);
            std::fs::copy(&path, &other)?;
            assert!(thumbnail(&other, SIZE).is_some());
        }
        let step = path.with_extension("step");
        std::fs::rename(&path, &step)?;
        assert!(thumbnail(&step, SIZE).is_none());
        Ok(())
    }

    #[test]
    fn stale_or_oversized_picture_is_a_cache_miss() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("기구.solidcraft");
        let png = image(WIDTH)?;
        project(&path, b"{}", &png, &hash(&png))?;
        assert!(thumbnail(&path, SIZE).is_none());
        project(&path, DOC, &png, &hash(b"stale"))?;
        assert!(thumbnail(&path, SIZE).is_none());
        let mut png = image(WIDTH + 1)?;
        project(&path, DOC, &png, &hash(&png))?;
        assert!(thumbnail(&path, SIZE).is_none());
        png = image(WIDTH)?;
        png.resize(PNG_BYTES as usize + 1, 0);
        project(&path, DOC, &png, &hash(&png))?;
        assert!(thumbnail(&path, SIZE).is_none());
        std::fs::write(&path, b"truncated")?;
        assert!(thumbnail(&path, SIZE).is_none());
        Ok(())
    }
}

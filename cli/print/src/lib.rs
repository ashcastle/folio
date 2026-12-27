//! The native compatibility backend in RHWP uses usvg and svg2pdf. Take a
//! single page from our in-memory RHWP instance and use the same coordinate
//! system, with a private embedded font catalog and no file or URL resolver.
use std::slice;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use svg2pdf::{usvg, ConversionOptions, PageOptions};

#[path = "../../../engines/studio/packed.rs"]
mod packed;

/// Decode the same checked resource shipped inside Folio.app.
///
/// # Safety
/// Callers provide disjoint readable and writable buffers with the stated lengths.
#[no_mangle]
pub unsafe extern "C" fn officer_unpack_studio(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_len: usize,
) -> i32 {
    if input.is_null()
        || input_len > 96 * 1024 * 1024
        || output.is_null()
        || output_len > 320 * 1024 * 1024
    {
        return 0;
    }
    std::panic::catch_unwind(|| {
        let src = unsafe { slice::from_raw_parts(input, input_len) };
        let dst = unsafe { slice::from_raw_parts_mut(output, output_len) };
        i32::from(packed::decode_into(src, dst).is_ok())
    })
    .unwrap_or(0)
}

const MIB: usize = 1024 * 1024;
const BAD_SVG: isize = -1;
const BAD_IMAGE: isize = -2;
const BAD_PDF: isize = -3;
const BAD_FONT: isize = -4;
static FONTS: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();

fn fonts(data: &[u8]) -> Arc<usvg::fontdb::Database> {
    FONTS
        .get_or_init(|| {
            let mut db = usvg::fontdb::Database::new();
            db.load_font_data(data.to_vec());
            db.set_serif_family("Folio Sans");
            db.set_sans_serif_family("Folio Sans");
            db.set_monospace_family("Folio Sans");
            Arc::new(db)
        })
        .clone()
}

fn render(svg: &str, font: &[u8]) -> Result<Vec<u8>, isize> {
    if svg.is_empty()
        || svg.len() > 32 * MIB
        || svg.contains("<!DOCTYPE")
        || svg.contains("<!ENTITY")
    {
        return Err(BAD_SVG);
    }
    let fontdb = fonts(font);
    if fontdb.is_empty() {
        return Err(BAD_FONT);
    }
    let bad = AtomicBool::new(false);
    let pixels = AtomicU64::new(0);
    let embedded = usvg::ImageHrefResolver::default_data_resolver();
    // An invalid drawing must not silently omit a stamp or an embedded figure.
    // Restrict to data images, with an aggregate decoded pixel budget per page.
    let options = usvg::Options {
        resources_dir: None,
        dpi: 96.,
        font_family: "Folio Sans".into(),
        fontdb,
        languages: vec!["ko".into(), "en".into()],
        image_href_resolver: usvg::ImageHrefResolver {
            resolve_string: Box::new(|_, _| {
                bad.store(true, Ordering::Relaxed);
                None
            }),
            resolve_data: Box::new(|mime, bytes, opt| {
                if let Ok((w, h)) = image::ImageReader::new(std::io::Cursor::new(bytes.as_slice()))
                    .with_guessed_format()
                    .map_err(|_| ())
                    .and_then(|r| r.into_dimensions().map_err(|_| ()))
                {
                    let area = u64::from(w) * u64::from(h);
                    if w <= 16384
                        && h <= 16384
                        && area > 0
                        && pixels.fetch_add(area, Ordering::Relaxed) + area <= 48_000_000
                    {
                        if let Some(img) = embedded(mime, bytes, opt) {
                            return Some(img);
                        }
                    }
                }
                bad.store(true, Ordering::Relaxed);
                None
            }),
        },
        ..usvg::Options::default()
    };
    let tree = usvg::Tree::from_str(svg, &options).map_err(|_| BAD_SVG)?;
    if bad.load(Ordering::Relaxed) {
        return Err(BAD_IMAGE);
    }
    let size = tree.size();
    if size.width() > 19200. || size.height() > 19200. {
        return Err(BAD_SVG);
    }
    // 96 CSS pixels = 72 PDF points. Keep text selectable and searchable.
    let pdf = svg2pdf::to_pdf(
        &tree,
        ConversionOptions::default(),
        PageOptions { dpi: 96. },
    )
    .map_err(|_| BAD_PDF)?;
    if pdf.len() > 64 * MIB || !pdf.starts_with(b"%PDF-") {
        return Err(BAD_PDF);
    }
    Ok(pdf)
}

/// # Safety
/// The Swift caller holds these buffers for the call. The output is either
/// untouched (failure) or an owned byte slice released via officer_free_page.
#[no_mangle]
pub unsafe extern "C" fn officer_print_page(
    svg: *const u8,
    len: usize,
    font: *const u8,
    font_len: usize,
    out: *mut *mut u8,
) -> isize {
    if svg.is_null() || font.is_null() || out.is_null() || len > 32 * MIB || font_len > 16 * MIB {
        return BAD_SVG;
    }
    std::panic::catch_unwind(|| {
        let Ok(page) = std::str::from_utf8(slice::from_raw_parts(svg, len)) else {
            return BAD_SVG;
        };
        match render(page, slice::from_raw_parts(font, font_len)) {
            Ok(data) => {
                let bytes = data.into_boxed_slice();
                let length = bytes.len();
                *out = Box::into_raw(bytes).cast::<u8>();
                length as isize
            }
            Err(code) => code,
        }
    })
    .unwrap_or(BAD_PDF)
}

/// # Safety
/// Receives exactly one successful allocation with its original length.
#[no_mangle]
pub unsafe extern "C" fn officer_free_page(p: *mut u8, n: usize) {
    if !p.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, n)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FONT: &[u8] = include_bytes!("../../../public/pdfjs/fonts/FolioSans-Regular.ttf");
    #[test]
    fn a4_size_and_korean_font() {
        let doc = r#"<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1122"><text x="24" y="24">한글 닭값 꽃잎 읽기 漢字·顔顏颜·ぼく</text></svg>"#;
        let bytes = render(doc, FONT).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("/MediaBox [0 0 595.5 841.5]"));
        assert!(text.contains("/ToUnicode"));
    }
    #[test]
    fn refuses_nonembedded_or_invalid_images() {
        for href in [
            "file:///not-readable.png",
            "https://example.invalid/image.jpg",
            "data:image/png;base64,aW52YWxpZA==",
        ] {
            let doc = format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><image x="0" y="0" width="20" height="20" href="{href}"/></svg>"#
            );
            assert_eq!(render(&doc, FONT).unwrap_err(), BAD_IMAGE);
        }
    }
}

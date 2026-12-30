//! Use the bundled PDF font if the system font stack cannot draw Korean.
use gpui::{App, Global, Styled, Window, px};
use std::{fs::File, io::Read, path::Path};

struct FolioSans;
impl Global for FolioSans {}

fn read_font(path: &Path) -> Option<Vec<u8>> {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../public/pdfjs/fonts/conversion.json")).ok()?;
    let mut data = Vec::new();
    File::open(path)
        .ok()?
        .take(16 * 1024 * 1024)
        .read_to_end(&mut data)
        .ok()?;
    let digest = crate::portable_tools::sha256_hex(&data);
    (digest == manifest["output_sha256"].as_str()?).then_some(data)
}

pub(super) fn prepare(window: &Window, cx: &mut App) {
    // Test the actual shaped run, including OS fallbacks. Avoid enumerating
    // system fonts or reading a 9.5 MiB font on a normal desktop.
    let probe = "한글";
    let line = window.text_system().shape_line(
        probe.into(),
        px(13.),
        &[window.text_style().to_run(probe.len())],
        None,
    );
    if !line.runs.is_empty()
        && line
            .runs
            .iter()
            .flat_map(|r| &r.glyphs)
            .all(|g| g.id.0 != 0)
    {
        return;
    }
    let font = cx.background_executor().spawn(async {
        read_font(&crate::tools::web_root().join("pdfjs/fonts/FolioSans-Regular.ttf"))
    });
    cx.spawn(async move |cx| {
        if let Some(data) = font.await {
            cx.update(|cx| {
                if cx.text_system().add_fonts(vec![data.into()]).is_ok() {
                    cx.set_global(FolioSans);
                    cx.refresh_windows();
                }
            });
        }
    })
    .detach();
}

pub(super) fn apply<T: Styled>(element: T, cx: &App) -> T {
    if cx.has_global::<FolioSans>() {
        element.font_family("Folio Sans")
    } else {
        element
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_bundled_font_is_loaded() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../public/pdfjs/fonts/FolioSans-Regular.ttf");
        assert!(read_font(&source).is_some());
        let temp = tempfile::tempdir().unwrap();
        let missing = temp.path().join("FolioSans-Regular.ttf");
        assert!(read_font(&missing).is_none());
        std::fs::write(&missing, b"not a font").unwrap();
        assert!(read_font(&missing).is_none());
    }
}

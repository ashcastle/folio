//! Desktop artwork shared by the tab strip, quick actions, native editors
//! and command search. The SVG data is loaded once per distinct symbol.
use super::{Kind, fonts, home};
use crate::studio::api::Control;
use gpui::{App, Context, Img, RenderImage, Window, div, img, prelude::*, px, rgb};
use std::sync::{Arc, LazyLock};

fn image(svg: &'static str) -> Arc<RenderImage> {
    home::raster(svg.as_bytes(), 48)
}

type IconEntry = (
    &'static str,
    &'static str,
    &'static LazyLock<Arc<RenderImage>>,
);

fn lookup(tool: &str, id: &str) -> Option<&'static Arc<RenderImage>> {
    fn exact(tool: &str, id: &str) -> Option<&'static Arc<RenderImage>> {
        let index = INDEX
            .binary_search_by(|(t, k, _)| (*t, *k).cmp(&(tool, id)))
            .ok()?;
        Some(LazyLock::force(INDEX[index].2))
    }
    exact(tool, id).or_else(|| exact("", id))
}

include!(concat!(env!("OUT_DIR"), "/toolbar.rs"));

pub(crate) fn app(id: &str, size: f32) -> Img {
    render(
        lookup("app", id).unwrap_or_else(|| panic!("Missing application icon {id}")),
        size,
    )
}

fn render(image: &Arc<RenderImage>, size: f32) -> Img {
    img(image.clone()).size(px(size)).flex_none()
}

pub(crate) fn path_icon(path: &std::path::Path, size: f32) -> Img {
    if let Ok(kind) = Kind::from_path(path) {
        app(kind.ext(), size)
    } else if let Some(id) = crate::studio::for_path(path) {
        studio(id, size)
    } else {
        app("open", size)
    }
}

pub(super) fn file(kind: Kind) -> Img {
    app(kind.ext(), 16.)
}

pub(super) fn studio(id: &str, size: f32) -> Img {
    home::art(id).size(px(size))
}

fn artwork(tool: &str, control: &Control) -> Option<&'static Arc<RenderImage>> {
    let (id, fallback) = match control {
        Control::Button {
            id, active: true, ..
        } if id == "play" || id == "study.play" => ("pause", None),
        Control::Button { id, .. } => (id.as_str(), None),
        Control::Export { id, .. } => (id.as_str(), Some("export")),
        Control::Files { id, .. } => (id.as_str(), Some("import")),
        _ => return None,
    };
    lookup(tool, id)
        .or_else(|| id.strip_prefix("tool.").and_then(|name| lookup(tool, name)))
        .or_else(|| id.split_once(':').and_then(|(name, _)| lookup(tool, name)))
        .or_else(|| fallback.and_then(|id| lookup("app", id)))
}

pub(super) fn swatch(control: &Control) -> Option<u32> {
    let Control::Button { id, .. } = control else {
        return None;
    };
    let (kind, color) = id.split_once(":#")?;
    if matches!(kind, "color" | "pen-color") && color.len() == 6 {
        u32::from_str_radix(color, 16).ok()
    } else {
        None
    }
}

pub(super) fn action(tool: &str, control: &Control, size: f32) -> Option<Img> {
    artwork(tool, control).map(|v| render(v, size))
}

struct Hint(String);
impl Render for Hint {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        fonts::apply(div(), cx)
            .max_w(px(390.))
            .bg(rgb(0x18355a))
            .text_color(rgb(0xffffff))
            .text_size(px(12.))
            .line_height(px(18.))
            .shadow_md()
            .rounded(px(4.))
            .px(px(9.))
            .py(px(4.))
            .child(self.0.clone())
    }
}
pub(crate) fn hint(
    label: impl Into<String>,
) -> impl Fn(&mut Window, &mut App) -> gpui::AnyView + 'static {
    let label = label.into();
    move |_, cx| cx.new(|_| Hint(label.clone())).into()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_bundled_symbol_is_visible_and_has_a_bounded_pixel_cache() {
        for (number, image) in all_icons().iter().enumerate() {
            let pixels = image.as_bytes(0).unwrap();
            assert!(
                pixels.len() <= 48 * 48 * 4,
                "icon {number} rasterized at source scale"
            );
            assert!(
                pixels.as_chunks::<4>().0.iter().any(|p| p[3] > 32),
                "empty icon {number}"
            );
        }
    }

    #[test]
    fn original_toolbar_assets_are_cached_and_model_commands_are_distinct() {
        let mut seen = std::collections::HashSet::new();
        for id in [
            "sketch", "box", "cylinder", "extrude", "revolve", "fillet", "chamfer", "hole", "move",
            "measure", "tree", "assembly", "fit", "view", "export",
        ] {
            let image = artwork("solid", &Control::button(id, id)).unwrap();
            assert!(seen.insert(Arc::as_ptr(image)), "{id}");
        }
        assert!(Arc::ptr_eq(
            lookup("app", "bold").unwrap(),
            lookup("word", "format.bold").unwrap()
        ));
        for kind in [
            Kind::Text,
            Kind::Csv,
            Kind::Tsv,
            Kind::Markdown,
            Kind::Word,
            Kind::Hwp,
            Kind::Hwpx,
            Kind::Sheet,
            Kind::Slides,
            Kind::Pdf,
        ] {
            assert!(lookup("app", kind.ext()).is_some());
        }
    }
}

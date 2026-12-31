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

fn catalog_index(tool: &str, id: &str) -> Option<usize> {
    let find = |scope: &str| {
        INDEX
            .binary_search_by(|(t, k, _)| (*t, *k).cmp(&(scope, id)))
            .ok()
    };
    find(tool).or_else(|| find(""))
}

// A fallback icon can describe many data-dependent controls. Only an exact
// match in the compiled catalog can be used as a persistent shortcut.
pub(super) fn fixed(tool: &str, id: &str) -> bool {
    catalog_index(tool, id).is_some()
        || id
            .strip_prefix("tool.")
            .is_some_and(|k| catalog_index(tool, k).is_some())
}

fn lookup(tool: &str, id: &str) -> Option<&'static Arc<RenderImage>> {
    catalog_index(tool, id).map(|index| LazyLock::force(INDEX[index].2))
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

// Asset indices, block names and graph ports belong to the document.
// A dotted name must not change its icon, or become a shortcut key.
fn instance_icon(tool: &str, id: &str) -> Option<&'static Arc<RenderImage>> {
    match tool {
        "ani" | "film" | "effect" | "sound" => {
            let index = id.strip_prefix("asset-")?;
            if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            lookup(tool, "asset")
        }
        "cad" if id.starts_with("block.choose.") => lookup(tool, "block.choose"),
        "material" => {
            let (op, suffix) = id.split_once('.')?;
            let group = match op {
                "connect" | "disconnect" | "wire" => op,
                "toggle" | "cycle" | "insert" | "remove" => {
                    let (class, _) = suffix.split_once('.')?;
                    if !matches!(class, "param" | "input") {
                        return None;
                    }
                    &id[..op.len() + 1 + class.len()]
                }
                _ => return None,
            };
            lookup(tool, group)
        }
        _ => None,
    }
}

fn artwork(tool: &str, control: &Control) -> Option<&'static Arc<RenderImage>> {
    let (id, fallback) = match control {
        Control::Button {
            id, active: true, ..
        } if id == "play" || id == "study.play" => ("pause", None),
        Control::Button {
            id, active: true, ..
        } if id == "record" => ("record-stop", None),
        Control::Button { id, .. } => (id.as_str(), None),
        Control::Export { id, .. } => (id.as_str(), Some("export")),
        Control::Files { id, .. } => (id.as_str(), Some("import")),
        _ => return None,
    };
    lookup(tool, id)
        .or_else(|| id.strip_prefix("tool.").and_then(|name| lookup(tool, name)))
        .or_else(|| id.split_once(':').and_then(|(name, _)| lookup(tool, name)))
        .or_else(|| {
            id.rsplit_once('.')
                .and_then(|(group, _)| lookup(tool, group))
        })
        .or_else(|| instance_icon(tool, id))
        .or_else(|| fallback.and_then(|id| lookup("app", id)))
}

pub(super) fn swatch(control: &Control) -> Option<u32> {
    let Control::Button { id, .. } = control else {
        return None;
    };
    let color = id
        .strip_prefix("swatch.")
        .or_else(|| id.strip_prefix("color:#"))
        .or_else(|| id.strip_prefix("pen-color:#"))?;
    if color.len() == 6 && color.bytes().all(|b| b.is_ascii_hexdigit()) {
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
    fn contextual_art_does_not_make_document_keys_persistent() {
        for (tool, id) in [
            ("cad", "block.choose.부품.오른쪽"),
            ("material", "toggle.param.색.활성"),
            ("material", "connect.normal.x"),
            ("sound", "asset-17"),
            ("film", "asset-3"),
            ("solid", "feature:98"),
            ("grid", "goto-name:수량"),
            ("pdf", "comment:73"),
        ] {
            assert!(
                artwork(tool, &Control::button(id, "name")).is_some(),
                "{tool}/{id}"
            );
            assert!(!fixed(tool, id), "{tool}/{id}");
        }
        for id in ["asset-", "asset-foo", "asset--1"] {
            assert!(instance_icon("film", id).is_none());
        }
        let record = Control::choice("record", "caption", true);
        assert!(Arc::ptr_eq(
            artwork("sound", &record).unwrap(),
            lookup("sound", "record-stop").unwrap()
        ));
        for (tool, ids) in [
            ("grid", &["chart:pie", "chart:scatter", "chart:bar"][..]),
            ("solid", &["kind:revolute", "kind:slider", "kind:rigid"][..]),
            (
                "pdf",
                &["comments-visibility", "field-toggle", "range-all"][..],
            ),
        ] {
            let distinct = ids
                .iter()
                .map(|id| Arc::as_ptr(artwork(tool, &Control::button(*id, "action")).unwrap()))
                .collect::<std::collections::HashSet<_>>();
            assert_eq!(distinct.len(), ids.len(), "{tool}");
        }
    }

    #[test]
    fn numbered_layers_and_colour_presets_use_their_own_art() {
        assert!(artwork("photo", &Control::button("layer.42", "이름")).is_some());
        for id in ["swatch.2a77ce", "color:#2A77CE", "pen-color:#2a77ce"] {
            assert_eq!(swatch(&Control::button(id, "색")), Some(0x2a77ce));
        }
        for id in ["layer.123456", "swatch.fff", "swatch.+12345"] {
            assert!(swatch(&Control::button(id, "색")).is_none());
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

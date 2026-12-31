//! Native photo, development and PBR workspaces. Every model is confined to
//! the tab's worker. The GPUI thread receives immutable previews and controls.
use super::api::*;
use anyhow::{Context, Result, bail, ensure};
use image::RgbaImage;
use std::{collections::VecDeque, path::Path, sync::Arc};

mod archive;
mod camera;
mod develop;
mod material;
mod pbr;
mod photo;
mod raster;
mod texture;

pub fn open(id: &str, path: Option<&Path>) -> Result<Box<dyn Editor>> {
    match id {
        "photo" => Ok(Box::new(photo::Photo::open(path)?)),
        "light" | "batch" => Ok(Box::new(develop::Develop::open(id == "batch", path)?)),
        "texture" => Ok(Box::new(texture::Texture::open(path)?)),
        "material" => Ok(Box::new(material::Material::open(path)?)),
        _ => bail!("사진 또는 재질 도구를 선택하세요."),
    }
}

const MIB: usize = 1024 * 1024;
const SURFACE: Color = 0x22262b;
const SUBTLE: Color = 0xabb5bf;
const INK: Color = 0xf2f5fa;
const ACCENT: Color = 0x67d9cb;

type Image = Arc<RgbaImage>;

/// Keep every control searchable. When GPUI opens the inspector at row zero,
/// bring the requested section to the top without changing document history.
#[derive(Default)]
struct Inspector(String);

impl Inspector {
    fn open(&mut self, id: &str) -> bool {
        if !id.starts_with("panel.") {
            return false;
        }
        id.clone_into(&mut self.0);
        true
    }
    fn show(
        &self,
        bar: &mut Vec<Control>,
        side: &mut [Control],
        at: usize,
        groups: &[(&str, &str, usize)],
    ) {
        let notes = side
            .iter()
            .take_while(|c| matches!(c, Control::Note(_)))
            .count();
        let mut buttons = Vec::new();
        for &(id, label, start) in groups {
            if start >= side.len() {
                continue;
            }
            let active = self.0 == id;
            if active && start > notes {
                side[notes..].rotate_left(start - notes);
            }
            // Contextual tools such as crop already have a toolbar button.
            if !label.is_empty() {
                buttons.push(Control::panel(id, label, active));
            }
        }
        bar.splice(at..at, buttons);
    }
}

/// Immutable image planes are shared by model snapshots. Charge the history
/// for planes replaced or changed by a command, not for a slider adjustment.
struct Step<T> {
    state: T,
    revision: u64,
    bytes: usize,
}

struct Journal<T> {
    state: T,
    revision: u64,
    serial: u64,
    past: VecDeque<Step<T>>,
    future: Vec<Step<T>>,
}

impl<T: Clone> Journal<T> {
    fn new(state: T) -> Self {
        Self {
            state,
            revision: 0,
            serial: 0,
            past: VecDeque::new(),
            future: vec![],
        }
    }

    fn commit(&mut self, state: T, bytes: usize) {
        self.past.push_back(Step {
            state: std::mem::replace(&mut self.state, state),
            revision: self.revision,
            bytes,
        });
        self.future.clear();
        let mut retained: usize = self.past.iter().map(|s| s.bytes).sum();
        while self.past.len() > 1 && (self.past.len() > 48 || retained > 256 * MIB) {
            if let Some(step) = self.past.pop_front() {
                retained -= step.bytes;
            }
        }
        self.touch();
    }

    /// One checkpoint for the entire drag, including a continuous brush stroke.
    fn begin(&mut self, bytes: usize) {
        self.commit(self.state.clone(), bytes);
    }

    fn touch(&mut self) {
        self.serial += 1;
        self.revision = self.serial;
    }

    fn restore(&mut self, redo: bool) {
        let step = if redo {
            self.future.pop()
        } else {
            self.past.pop_back()
        };
        if let Some(step) = step {
            let inverse = Step {
                state: std::mem::replace(&mut self.state, step.state),
                revision: std::mem::replace(&mut self.revision, step.revision),
                bytes: step.bytes,
            };
            if redo {
                self.past.push_back(inverse);
            } else {
                self.future.push(inverse);
            }
        }
    }
}

fn number(value: &str, min: f32, max: f32) -> Result<f32> {
    let n: f32 = value.trim().parse().context("숫자를 입력하세요.")?;
    ensure!((min..=max).contains(&n), "{min}부터 {max}까지 입력하세요.");
    Ok(n)
}

fn integer(value: &str, min: u32, max: u32) -> Result<u32> {
    let n = value.trim().parse().context("정수를 입력하세요.")?;
    ensure!((min..=max).contains(&n), "{min}부터 {max}까지 입력하세요.");
    Ok(n)
}

fn color(value: &str) -> Result<Color> {
    let s = value.trim().trim_start_matches('#');
    ensure!(
        s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()),
        "#RRGGBB 형식으로 색을 입력하세요."
    );
    Ok(Color::from_str_radix(s, 16)?)
}

fn rgb(c: Color) -> [u8; 3] {
    [(c >> 16) as u8, (c >> 8) as u8, c as u8]
}

fn packed([r, g, b]: [u8; 3]) -> Color {
    u32::from_be_bytes([0, r, g, b])
}

fn inside([x, y]: Point, [l, t, w, h]: Rect) -> bool {
    x >= l && x < l + w && y >= t && y < t + h
}

fn fit([x, y, w, h]: Rect, aspect: f32) -> Rect {
    let width = w.min(h * aspect).max(1.);
    let height = width / aspect;
    [x + (w - width) * 0.5, y + (h - height) * 0.5, width, height]
}

fn content(size: Size, bottom: f32) -> Rect {
    [
        20.,
        20.,
        (size.w - 40.).max(1.),
        (size.h - 40. - bottom).max(1.),
    ]
}

fn to_image(point: Point, rect: Rect, width: u32, height: u32) -> Point {
    [
        (point[0] - rect[0]) * width as f32 / rect[2],
        (point[1] - rect[1]) * height as f32 / rect[3],
    ]
}

#[derive(Clone, Copy)]
struct Viewport {
    zoom: f32,
    pan: Point,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            zoom: 1.,
            pan: [0., 0.],
        }
    }
}

impl Viewport {
    fn rect(&self, bounds: Rect, width: u32, height: u32) -> Rect {
        let [x, y, w, h] = fit(bounds, width as f32 / height as f32);
        [
            x + w * (1. - self.zoom) * 0.5 + self.pan[0],
            y + h * (1. - self.zoom) * 0.5 + self.pan[1],
            w * self.zoom,
            h * self.zoom,
        ]
    }

    fn pan(&mut self, delta: Point) {
        self.pan[0] += delta[0];
        self.pan[1] += delta[1];
    }

    fn wheel(&mut self, p: Pointer, bounds: Rect) {
        let next = (self.zoom * (p.delta[1] * 0.005).clamp(-1., 1.).exp()).clamp(0.1, 24.);
        let factor = next / self.zoom;
        for i in 0..2 {
            let distance = p.at[i] - bounds[i] - bounds[i + 2] * 0.5;
            self.pan[i] = (self.pan[i] - distance) * factor + distance;
        }
        self.zoom = next;
    }
}

#[cfg(test)]
mod check {
    use super::*;
    use image::Rgba;
    use std::fs;

    pub(super) const SIZE: Size = Size {
        w: 760.,
        h: 560.,
        scale: 1.,
    };

    pub(super) fn png(path: &Path, w: u32, h: u32) -> Result<Vec<u8>> {
        let pixels = RgbaImage::from_fn(w, h, |x, y| {
            Rgba([(x * 180 / w) as u8, (y * 180 / h) as u8, 40, 255])
        });
        let bytes = raster::encode(&pixels, "png", 90)?;
        fs::write(path, &bytes)?;
        Ok(bytes)
    }

    pub(super) fn pointer(phase: Phase, at: Point) -> Event {
        Event::Pointer(Pointer {
            phase,
            button: Button::Left,
            at,
            delta: [1., 1.],
            clicks: 1,
            ctrl: false,
            shift: false,
            alt: false,
        })
    }

    pub(super) fn action(id: &str) -> Event {
        Event::Action(id.into())
    }
    pub(super) fn field(id: &str, value: &str) -> Event {
        Event::Value(id.into(), value.into())
    }

    #[test]
    fn art_panels_reveal_working_controls_without_touching_history() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("frame.png");
        png(&file, 24, 18)?;
        for (id, groups) in [
            (
                "photo",
                &[
                    ("panel.layers", "레이어 ·"),
                    ("panel.size", "이미지 크기"),
                    ("panel.adjust", "사진 보정"),
                    ("panel.export", "내보내기"),
                ][..],
            ),
            (
                "material",
                &[
                    ("panel.nodes", "노드 추가"),
                    ("panel.graph", "그래프"),
                    ("panel.export", "내보내기"),
                ],
            ),
            (
                "texture",
                &[
                    ("panel.channels", "텍스처 채널"),
                    ("panel.size", "텍스처 설정"),
                    ("panel.bake", "메시 맵 베이크"),
                    ("panel.layers", "레이어"),
                    ("panel.export", "내보내기"),
                ],
            ),
            (
                "light",
                &[
                    ("panel.rating", "frame"),
                    ("panel.adjust", "사진 보정"),
                    ("panel.export", "현재 사진 내보내기"),
                ],
            ),
            (
                "batch",
                &[("panel.adjust", "사진 보정"), ("panel.size", "일괄 변환")],
            ),
        ] {
            let mut editor = open(
                id,
                matches!(id, "photo" | "light" | "batch").then_some(file.as_path()),
            )?;
            if id == "texture" {
                editor.event(action("uv"))?;
            }
            let revision = editor.revision();
            let first = editor.view(SIZE)?;
            for &(key, label) in groups {
                assert!(
                    first
                        .toolbar
                        .iter()
                        .any(|c| matches!(c,Control::Button{id,panel:true,..} if id==key)),
                    "{id} {key}"
                );
                editor.event(action(key))?;
                let v = editor.view(SIZE)?;
                assert!(
                    v.toolbar
                        .iter()
                        .any(|c| matches!(c,Control::Button{id,active:true,..} if id==key))
                );
                assert!(
                    matches!(v.side.iter().find(|c|!matches!(c,Control::Note(_))),Some(Control::Section(s)) if s.starts_with(label)),
                    "{id} {key} {:?}",
                    v.side.first()
                );
                assert_eq!(editor.revision(), revision);
            }
            if id == "batch" {
                assert!(matches!(&first.toolbar[1],Control::Button{id,..} if id=="batch-run"));
            }
        }
        Ok(())
    }

    #[test]
    fn reject_traversal_and_invalid_image_headers() -> Result<()> {
        use std::io::Write;
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(&mut bytes);
        writer.start_file("../secret", zip::write::SimpleFileOptions::default())?;
        writer.write_all(b"bad")?;
        writer.finish()?;
        assert!(archive::unpack(bytes.get_ref()).is_err());
        assert!(raster::decode(b"not an image", "png").is_err());
        assert!(raster::dimensions(8193, 8193).is_err());
        assert!(raster::dimensions(0, 100).is_err());
        Ok(())
    }
}

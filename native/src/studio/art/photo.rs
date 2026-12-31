//! Pixel layers, editable masks and a non-destructive Camera Raw adjustment.
//! Layer bounds can extend beyond the canvas. Cropping only changes the view
//! into those planes, so moving or undoing it does not resample the originals.
use super::*;
use camera::Tone;
use image::{Rgba, imageops as ops};
use raster::{Blend, Brush};
use rayon::prelude::*;
use std::{fs, path::PathBuf};

mod formats;
mod pcraft;
mod psd;
mod quick;
mod selection;
mod text;
use selection::Stencil;
mod transform;
use transform::{Region, Transform, region};

pub(super) fn layered(name: &str) -> bool {
    matches!(
        archive::extension(Path::new(name)).as_str(),
        "pcraft" | "psd" | "psb" | "ora" | "kra" | "krz" | "xcf"
    )
}

pub(super) fn decode(bytes: &[u8], name: &str) -> Result<image::DynamicImage> {
    if layered(name) {
        Ok(image::DynamicImage::ImageRgba8(
            formats::paper(bytes, name.into())?.render(0, false)?,
        ))
    } else {
        raster::decode(bytes, &archive::extension(Path::new(name)))
    }
}

pub(super) fn convert(
    bytes: &[u8],
    name: &str,
    format: &str,
    recipe: &develop::Recipe,
    size: (u32, u32),
    cutout: bool,
) -> Result<Vec<u8>> {
    let mut paper = formats::paper(bytes, name.into())?;
    ensure!(
        paper.warning.is_none(),
        "일부 레이어를 읽을 수 없어 변환을 건너뜁니다."
    );
    let [x, y, w, h] = recipe.region(paper.width, paper.height);
    paper.crop([x as f32, y as f32], [(x + w) as f32, (y + h) as f32]);
    if recipe.mirror {
        paper.rotate(true);
    }
    for _ in 0..recipe.rotate {
        paper.rotate(false);
    }
    if (paper.width, paper.height) != size {
        paper.resize(size.0, size.1, ops::FilterType::Lanczos3)?;
    }
    if cutout {
        ensure!(
            paper.layers.len() == 1 && paper.layer().mask.is_none(),
            "여러 레이어 또는 마스크가 있으면 사진 편집기에서 배경을 제거하세요."
        );
        paper.layer_mut().mask = Some(Arc::new(background_mask(&paper.layer().pixels)?));
    }
    if recipe.tone != Tone::default() {
        ensure!(
            paper.tone == Tone::default(),
            "기존 사진 보정이 있습니다. 원본 보정을 유지하거나 평면 이미지로 변환하세요."
        );
        paper.tone = recipe.tone.clone();
    }
    paper.validate()?;
    match format {
        "pcraft" => pcraft::save(&paper),
        "psd" => psd::save(&paper),
        "ora" => formats::ora(&paper),
        _ => bail!("레이어 출력 형식을 확인하세요."),
    }
}

const MAX_LAYERS: usize = 256;
const MAX_STORAGE: usize = 384 * MIB;
const MAX_OFFSET: i32 = 1_000_000;

#[derive(Clone)]
struct Layer {
    name: String,
    pixels: Image,
    text: Option<text::Type>,
    mask: Option<Image>,
    offset: [i32; 2],
    opacity: f32,
    visible: bool,
    locked: bool,
    blend: Blend,
}

impl Layer {
    fn new(name: impl Into<String>, pixels: RgbaImage) -> Self {
        Self {
            name: name.into(),
            pixels: Arc::new(pixels),
            text: None,
            mask: None,
            offset: [0, 0],
            opacity: 1.,
            visible: true,
            locked: false,
            blend: Blend::Normal,
        }
    }
    fn cost(&self) -> usize {
        self.pixels.len() + self.mask.as_ref().map_or(0, |m| m.len())
    }
    fn bounds(&self) -> [i32; 4] {
        [
            self.offset[0],
            self.offset[1],
            self.pixels.width() as i32,
            self.pixels.height() as i32,
        ]
    }
    fn editable(&self) -> Result<()> {
        ensure!(!self.locked, "이 레이어의 잠금을 먼저 해제하세요.");
        ensure!(self.visible, "숨긴 레이어입니다. 먼저 표시하세요.");
        Ok(())
    }
    fn paintable(&self, mask: bool) -> Result<()> {
        self.editable()?;
        ensure!(
            mask || self.text.is_none(),
            "문자를 직접 칠하려면 먼저 픽셀 레이어로 변환하세요."
        );
        ensure!(!mask || self.mask.is_some(), "마스크를 추가하세요.");
        Ok(())
    }
    fn masked(&self) -> RgbaImage {
        let mut pixels = (*self.pixels).clone();
        if let Some(mask) = &self.mask {
            for (p, m) in pixels.pixels_mut().zip(mask.pixels()) {
                p[3] = ((p[3] as u32 * m[0] as u32 + 127) / 255) as u8;
            }
        }
        pixels
    }
    fn image_mut(&mut self, mask: bool) -> Result<&mut RgbaImage> {
        let img = if mask {
            self.mask.as_mut().context("마스크를 추가하세요.")?
        } else {
            &mut self.pixels
        };
        Ok(Arc::make_mut(img))
    }
}

#[derive(Clone)]
struct Paper {
    name: String,
    width: u32,
    height: u32,
    layers: Vec<Layer>,
    selected: usize,
    tone: Tone,
    warning: Option<String>,
}

impl Paper {
    fn new(name: String, width: u32, height: u32, layers: Vec<Layer>) -> Result<Self> {
        let selected = layers.len().saturating_sub(1);
        let doc = Self {
            name,
            width,
            height,
            layers,
            selected,
            tone: Tone::default(),
            warning: None,
        };
        doc.validate()?;
        Ok(doc)
    }
    fn from_image(name: String, pixels: RgbaImage) -> Result<Self> {
        Self::new(
            name.clone(),
            pixels.width(),
            pixels.height(),
            vec![Layer::new(name, pixels)],
        )
    }
    fn blank() -> Result<Self> {
        let (w, h) = (1200, 800);
        let bg = Layer::new("배경", RgbaImage::from_pixel(w, h, Rgba([255; 4])));
        let paint = Layer::new("레이어 1", RgbaImage::new(w, h));
        Self::new("새 이미지".into(), w, h, vec![bg, paint])
    }
    fn validate(&self) -> Result<()> {
        raster::dimensions(self.width, self.height)?;
        ensure!(
            self.layers.len() <= MAX_LAYERS && self.selected < self.layers.len(),
            "레이어는 1개부터 256개까지 추가할 수 있습니다."
        );
        ensure!(
            self.cost() <= MAX_STORAGE,
            "모든 레이어의 픽셀 용량이 384MB를 초과합니다."
        );
        for layer in &self.layers {
            raster::dimensions(layer.pixels.width(), layer.pixels.height())?;
            if let Some(text) = &layer.text {
                text.validate()?;
            }
            ensure!(
                layer
                    .mask
                    .as_ref()
                    .is_none_or(|m| m.dimensions() == layer.pixels.dimensions()),
                "마스크 크기를 확인하세요."
            );
            ensure!(
                (0.0..=1.).contains(&layer.opacity)
                    && layer
                        .offset
                        .iter()
                        .all(|p| p.unsigned_abs() <= MAX_OFFSET as u32)
                    && layer.name.len() <= 8192,
                "레이어 속성을 확인하세요."
            );
        }
        self.tone.settings()?;
        Ok(())
    }
    fn cost(&self) -> usize {
        self.layers.iter().map(Layer::cost).sum()
    }
    fn layer(&self) -> &Layer {
        &self.layers[self.selected]
    }
    fn layer_mut(&mut self) -> &mut Layer {
        &mut self.layers[self.selected]
    }
    fn add(&mut self, layer: Layer) -> Result<()> {
        ensure!(
            self.layers.len() < MAX_LAYERS && self.cost() + layer.cost() <= MAX_STORAGE,
            "레이어 용량 한도를 초과합니다."
        );
        self.selected += 1;
        self.layers.insert(self.selected, layer);
        Ok(())
    }

    /// Each output row scans visible planes at the requested display scale.
    /// Brush previews therefore visit screen pixels even for large originals.
    fn render(&self, edge: u32, before: bool) -> Result<RgbaImage> {
        let (w, h) = raster::scaled(self.width, self.height, edge, false);
        let mut image = RgbaImage::new(w, h);
        let visible: Vec<_> = self
            .layers
            .iter()
            .filter(|l| l.visible && l.opacity > 0.)
            .collect();
        let xs: Vec<i32> = (0..w)
            .map(|i| (((2 * i + 1) * self.width) / (w * 2)) as i32)
            .collect();
        image
            .as_mut()
            .par_chunks_mut(4 * w as usize)
            .enumerate()
            .for_each(|(j, row)| {
                let y = ((2 * j as u32 + 1) * self.height / (h * 2)) as i32;
                for layer in &visible {
                    let [ox, oy, lw, lh] = layer.bounds();
                    if y < oy || y >= oy + lh {
                        continue;
                    }
                    let first = xs.partition_point(|v| *v < ox);
                    let end = xs.partition_point(|v| *v < ox + lw);
                    if first >= end {
                        continue;
                    }
                    let alpha = (layer.opacity * 255.).round() as u8;
                    let start = (y - oy) as usize * lw as usize * 4;
                    let pixels = &layer.pixels.as_raw()[start..start + lw as usize * 4];
                    let mask = layer
                        .mask
                        .as_ref()
                        .map(|m| &m.as_raw()[start..start + lw as usize * 4]);
                    for (p, &x) in row[first * 4..end * 4]
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(&xs[first..end])
                    {
                        let i = (x - ox) as usize * 4;
                        let opacity = mask
                            .map_or(alpha, |m| ((alpha as u32 * m[i] as u32 + 127) / 255) as u8);
                        layer.blend.over(p, &pixels[i..i + 4], opacity);
                    }
                }
            });
        if !before {
            raster::apply(&mut image, &self.tone, w as f32 / self.width as f32)?;
        }
        Ok(image)
    }

    fn rotate(&mut self, flip: bool) {
        for layer in &mut self.layers {
            let [x, y, w, h] = layer.bounds();
            layer.offset = if flip {
                [self.width as i32 - x - w, y]
            } else {
                [self.height as i32 - y - h, x]
            };
            if let Some(text) = &mut layer.text {
                text.transform(flip, w, h);
            }
            for image in std::iter::once(&mut layer.pixels).chain(layer.mask.iter_mut()) {
                *image = Arc::new(if flip {
                    ops::flip_horizontal(&**image)
                } else {
                    ops::rotate90(&**image)
                });
            }
        }
        if !flip {
            std::mem::swap(&mut self.width, &mut self.height);
        }
    }
    fn resize(&mut self, width: u32, height: u32, filter: ops::FilterType) -> Result<()> {
        raster::dimensions(width, height)?;
        let (sx, sy) = (
            width as f64 / self.width as f64,
            height as f64 / self.height as f64,
        );
        let mut total = 0usize;
        for layer in &mut self.layers {
            let [x, y, w, h] = layer.bounds();
            let (w, h) = (
                ((w as f64 * sx).round() as u32).max(1),
                ((h as f64 * sy).round() as u32).max(1),
            );
            raster::dimensions(w, h)?;
            total += w as usize * h as usize * 4 * (1 + usize::from(layer.mask.is_some()));
            ensure!(total <= MAX_STORAGE, "레이어 용량 한도를 초과합니다.");
            if let Some(text) = &mut layer.text {
                text.scale(
                    w as f64 / layer.pixels.width() as f64,
                    h as f64 / layer.pixels.height() as f64,
                );
            }
            layer.offset = [
                (x as f64 * sx).round() as i32,
                (y as f64 * sy).round() as i32,
            ];
            for image in std::iter::once(&mut layer.pixels).chain(layer.mask.iter_mut()) {
                *image = Arc::new(ops::resize(&**image, w, h, filter));
            }
        }
        self.width = width;
        self.height = height;
        Ok(())
    }
    fn crop(&mut self, [x, y]: Point, [r, b]: Point) {
        let left = x.min(r).round().clamp(0., (self.width - 1) as f32) as i32;
        let top = y.min(b).round().clamp(0., (self.height - 1) as f32) as i32;
        let right = (x.max(r).round() as i32).clamp(left + 1, self.width as i32);
        let bottom = (y.max(b).round() as i32).clamp(top + 1, self.height as i32);
        for l in &mut self.layers {
            l.offset[0] -= left;
            l.offset[1] -= top;
        }
        self.width = (right - left) as u32;
        self.height = (bottom - top) as u32;
    }
    fn merge_down(&mut self) -> Result<()> {
        let i = self.selected;
        ensure!(i > 0, "아래 레이어가 없습니다.");
        self.layer().editable()?;
        self.layers[i - 1].editable()?;
        let bottom = &self.layers[i - 1];
        let mut pair = Self::new(
            bottom.name.clone(),
            self.width,
            self.height,
            self.layers[i - 1..=i].to_vec(),
        )?;
        let [x, y, w, h] = bottom.bounds();
        let [u, v, a, b] = self.layer().bounds();
        let (l, t) = (x.min(u), y.min(v));
        pair.width = ((x + w).max(u + a) - l) as u32;
        pair.height = ((y + h).max(v + b) - t) as u32;
        raster::dimensions(pair.width, pair.height)?;
        for layer in &mut pair.layers {
            layer.offset = [layer.offset[0] - l, layer.offset[1] - t];
        }
        let mut layer = Layer::new(bottom.name.clone(), pair.render(0, true)?);
        layer.offset = [l, t];
        self.layers.splice((i - 1)..=i, [layer]);
        self.selected -= 1;
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Tool {
    Brush,
    Erase,
    Pick,
    Move,
    Crop,
    Select,
    Ellipse,
    Lasso,
    Transform,
    Pan,
    Line,
    Rectangle,
    Oval,
    Fill,
}

impl Tool {
    const TOOLS: [(Self, &'static str, &'static str); 13] = [
        (Self::Brush, "brush", "브러시"),
        (Self::Erase, "erase", "지우개"),
        (Self::Pick, "pick", "스포이트"),
        (Self::Fill, "bucket", "페인트 통"),
        (Self::Line, "line", "직선"),
        (Self::Rectangle, "box", "사각형"),
        (Self::Oval, "oval", "타원"),
        (Self::Move, "move", "레이어 이동"),
        (Self::Select, "select", "영역 선택"),
        (Self::Ellipse, "select-ellipse", "타원 선택"),
        (Self::Lasso, "lasso", "올가미"),
        (Self::Crop, "crop", "자르기"),
        (Self::Pan, "pan", "손 도구"),
    ];
}

struct Drag {
    tool: Tool,
    start: Point,
    last: Point,
    origin: [i32; 2],
    begun: bool,
    path: Vec<Point>,
}
struct Preview {
    revision: u64,
    edge: u32,
    before: bool,
    image: Image,
}
const SAMPLERS: [(&str, &str, ops::FilterType); 4] = [
    ("resample.lanczos", "란초스", ops::FilterType::Lanczos3),
    ("resample.cubic", "쌍삼차", ops::FilterType::CatmullRom),
    ("resample.linear", "쌍선형", ops::FilterType::Triangle),
    (
        "resample.nearest",
        "가장 가까운 픽셀",
        ops::FilterType::Nearest,
    ),
];

pub(super) struct Photo {
    resample: ops::FilterType,
    crop_box: Region,
    blur: f32,
    sharpen: [f32; 3],
    inspector: Inspector,
    journal: Journal<Paper>,
    brush: Brush,
    tool: Tool,
    drag: Option<Drag>,
    rect: Rect,
    bounds: Rect,
    viewport: Viewport,
    mask: bool,
    selection: Option<Region>,
    stencil: Option<Stencil>,
    quick: Option<Box<quick::QuickMask>>,
    feather: f32,
    transform: Option<Transform>,
    before: bool,
    preview: Option<Preview>,
    lock_aspect: bool,
    resize: [u32; 2],
    cursor: Option<Point>,
    focus_text: bool,
}

impl Photo {
    pub(super) fn open(path: Option<&Path>) -> Result<Self> {
        let paper = if let Some(path) = path {
            formats::open(path)?
        } else {
            Paper::blank()?
        };
        let resize = [paper.width, paper.height];
        Ok(Self {
            inspector: Inspector::default(),
            journal: Journal::new(paper),
            crop_box: [0, 0, resize[0], resize[1]],
            resample: ops::FilterType::Lanczos3,
            blur: 2.,
            sharpen: [1.5, 100., 4.],
            brush: Brush::default(),
            tool: Tool::Brush,
            drag: None,
            rect: [0.; 4],
            bounds: [0.; 4],
            viewport: Viewport::default(),
            mask: false,
            selection: None,
            stencil: None,
            quick: None,
            feather: 2.,
            transform: None,
            before: false,
            preview: None,
            lock_aspect: true,
            resize,
            cursor: None,
            focus_text: false,
        })
    }
    fn reset(&mut self) {
        self.selection = None;
        self.stencil = None;
        self.quick = None;
        self.transform = None;
        self.preview = None;
        self.before = false;
        self.mask = false;
        self.drag = None;
        self.resize = [self.journal.state.width, self.journal.state.height];
        self.crop_box = [0, 0, self.resize[0], self.resize[1]];
    }
    fn preview(&mut self, edge: u32) -> Result<Image> {
        let revision = self.revision();
        if let Some(cache) = &self.preview
            && cache.edge == edge
            && cache.revision == revision
            && cache.before == self.before
        {
            return Ok(cache.image.clone());
        }
        let draft = self
            .transform
            .filter(|t| t.small() && self.journal.state.layer().cost() <= 16 * MIB)
            .and_then(|t| {
                t.apply(&self.journal.state, self.selection, self.stencil.as_ref())
                    .ok()
            });
        let image = Arc::new(
            draft
                .as_ref()
                .unwrap_or(&self.journal.state)
                .render(edge, self.before)?,
        );
        self.preview = Some(Preview {
            revision,
            edge,
            before: self.before,
            image: image.clone(),
        });
        Ok(image)
    }
    fn commit(&mut self, next: Paper, bytes: usize) -> Result<()> {
        next.validate()?;
        self.journal.commit(next, bytes);
        self.before = false;
        Ok(())
    }
    fn import(&mut self, id: &str, paths: Vec<PathBuf>) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let mut next = self.journal.state.clone();
        let mut cost = 0;
        for path in paths {
            let source = formats::open(&path)?;
            let offset = [
                (next.width as i32 - source.width as i32) / 2,
                (next.height as i32 - source.height as i32) / 2,
            ];
            let plain = source.tone == Tone::default();
            ensure!(
                id != "layers" || plain,
                "전체 사진 보정은 별도 레이어에 적용할 수 없습니다. 합성 이미지로 가져오세요."
            );
            if plain && matches!(id, "layers" | "drop") {
                // Preserve the selected layer's neighbours and their masks.
                // A dropped flat image can also move directly into the new
                // document without allocating and blending another full plane.
                for mut layer in source.layers {
                    layer.offset[0] += offset[0];
                    layer.offset[1] += offset[1];
                    cost += layer.cost();
                    next.add(layer)?;
                }
                if let Some(warning) = source.warning {
                    next.warning = Some(format!("가져온 파일 · {warning}"));
                }
            } else {
                let mut layer = Layer::new(archive::name(&path), source.render(0, false)?);
                layer.offset = offset;
                cost += layer.cost();
                next.add(layer)?;
            }
        }
        self.commit(next, cost)?;
        self.mask = false;
        Ok(())
    }

    fn action(&mut self, id: &str) -> Result<()> {
        self.drag = None;
        if let Some(t) = self.transform {
            match id {
                "transform-apply" => {
                    let cost = self.journal.state.layer().cost();
                    let next =
                        t.apply(&self.journal.state, self.selection, self.stencil.as_ref())?;
                    self.commit(next, cost)?;
                    self.reset();
                    self.tool = Tool::Move;
                    return Ok(());
                }
                "transform-cancel" => {
                    self.transform = None;
                    self.preview = None;
                    return Ok(());
                }
                "fit" | "actual" => {}
                _ => bail!("먼저 변형을 적용하거나 취소하세요."),
            }
        }
        if self.inspector.open(id) {
            return Ok(());
        }
        match id {
            "quick-mask" => {
                self.start_quick();
                return Ok(());
            }
            "brush" | "erase" | "bucket" | "line" | "box" | "oval" => {
                self.inspector.0 = "brush".into()
            }
            "new-layer" | "duplicate" => self.inspector.0 = "panel.layers".into(),
            "new-text" | "select" | "select-ellipse" | "lasso" | "pick" | "move" | "pan" => {
                self.inspector.0.clear()
            }
            "crop" => self.inspector.0 = "crop".into(),
            "mask-add" | "mask-selection" | "mask-edit" | "remove-background" => {
                self.inspector.0 = "mask".into()
            }
            _ => {}
        }
        if let Some((_, _, filter)) = SAMPLERS.iter().find(|row| row.0 == id) {
            self.resample = *filter;
            return Ok(());
        }
        if let Some((tool, _, _)) = Tool::TOOLS.iter().find(|(_, key, _)| *key == id) {
            self.tool = *tool;
            return Ok(());
        }
        let paper = &self.journal.state;
        if let Some(num) = id.strip_prefix("layer.") {
            let n = integer(num, 0, paper.layers.len() as u32 - 1)?;
            self.journal.state.selected = n as usize;
            self.mask = false;
            return Ok(());
        }
        if let Some(hex) = id.strip_prefix("swatch.") {
            self.brush.color = color(hex)?;
            return Ok(());
        }
        let mut next = paper.clone();
        let i = next.selected;
        let mut cost = 0;
        let mut reset = false;
        match id {
            "transform" => {
                self.transform = Some(Transform::new(paper.layer(), self.selection)?);
                self.preview = None;
                self.before = false;
                return Ok(());
            }
            "select-all" => {
                self.stencil = None;
                self.selection = Some([0, 0, paper.width, paper.height]);
                return Ok(());
            }
            "deselect" => {
                self.selection = None;
                self.stencil = None;
                return Ok(());
            }
            "select-copy" => {
                let layer = transform::extract(
                    paper.layer(),
                    self.selection.context("영역을 선택하세요.")?,
                    self.stencil.as_ref(),
                )?;
                cost = layer.cost();
                next.add(layer)?;
                self.mask = false;
            }
            "select-crop" => {
                let [x, y, w, h] = self.selection.context("영역을 선택하세요.")?;
                next.crop([x as f32, y as f32], [(x + w) as f32, (y + h) as f32]);
                reset = true;
            }
            "trim" => {
                let img = paper.render(0, true)?;
                let (mut l, mut t, mut r, mut b) = (paper.width, paper.height, 0, 0);
                for (x, y, _) in img.enumerate_pixels().filter(|(_, _, p)| p[3] > 0) {
                    l = l.min(x);
                    t = t.min(y);
                    r = r.max(x + 1);
                    b = b.max(y + 1);
                }
                ensure!(r > l && b > t, "표시된 픽셀이 없습니다.");
                next.crop([l as f32, t as f32], [r as f32, b as f32]);
                reset = true;
            }
            "fit" => {
                self.viewport = Viewport::default();
                return Ok(());
            }
            "actual" => {
                self.viewport = Viewport::default();
                self.viewport.zoom = paper.width as f32
                    / self.viewport.rect(self.bounds, paper.width, paper.height)[2];
                return Ok(());
            }
            "aspect" => {
                self.lock_aspect ^= true;
                return Ok(());
            }
            "compare" => {
                self.before ^= true;
                return Ok(());
            }
            "mask-invert" | "mask-feather" => {
                next.layer().paintable(true)?;
                let plane = next.layer_mut().image_mut(true)?;
                cost = plane.len();
                if id == "mask-invert" {
                    ops::invert(plane)
                } else {
                    *plane = ops::blur(plane, self.feather)
                }
            }
            "mask-edit" => {
                ensure!(paper.layer().mask.is_some(), "마스크를 먼저 추가하세요.");
                self.mask ^= true;
                return Ok(());
            }
            "mask-add" | "mask-selection" | "remove-background" => {
                ensure!(paper.layer().mask.is_none(), "이미 마스크가 있습니다.");
                next.layer().editable()?;
                let image = &next.layer().pixels;
                ensure!(
                    paper.cost() + image.len() <= MAX_STORAGE,
                    "레이어 용량 한도를 초과합니다."
                );
                cost = image.len();
                let (w, h) = image.dimensions();
                let mask = match id {
                    "remove-background" => background_mask(image)?,
                    "mask-selection" => {
                        ensure!(self.selection.is_some(), "영역을 먼저 선택하세요.");
                        let [l, t, a, b] = region(next.layer(), self.selection)?;
                        RgbaImage::from_fn(w, h, |x, y| {
                            if x >= l
                                && x < l + a
                                && y >= t
                                && y < t + b
                                && self
                                    .stencil
                                    .as_ref()
                                    .is_none_or(|s| s.contains(next.layer().offset, x, y))
                            {
                                Rgba([255; 4])
                            } else {
                                Rgba([0, 0, 0, 255])
                            }
                        })
                    }
                    _ => RgbaImage::from_pixel(w, h, Rgba([255; 4])),
                };
                next.layer_mut().mask = Some(Arc::new(mask));
                self.mask = true;
            }
            "mask-remove" | "mask-apply" => {
                next.layer().editable()?;
                ensure!(next.layer().mask.is_some(), "마스크를 먼저 추가하세요.");
                cost = next.layer().cost();
                if id == "mask-apply" {
                    next.layer().paintable(false)?;
                    next.layer_mut().pixels = Arc::new(next.layer().masked());
                }
                next.layer_mut().mask = None;
                self.mask = false;
            }
            "visibility" => next.layer_mut().visible ^= true,
            "lock" => next.layer_mut().locked ^= true,
            "new-text" => {
                self.insert_text("텍스트")?;
                self.focus_text = true;
                return Ok(());
            }
            "rasterize" => {
                next.layer().editable()?;
                ensure!(
                    next.layer_mut().text.take().is_some(),
                    "문자 레이어를 선택하세요."
                );
                self.mask = false;
            }
            "background" => {
                cost = next.width as usize * next.height as usize * 4;
                ensure!(
                    paper.cost() + cost <= MAX_STORAGE && next.layers.len() < MAX_LAYERS,
                    "레이어 용량 한도를 초과합니다."
                );
                let [r, g, b] = rgb(self.brush.color);
                next.layers.insert(
                    i,
                    Layer::new(
                        "배경",
                        RgbaImage::from_pixel(next.width, next.height, Rgba([r, g, b, 255])),
                    ),
                );
                self.mask = false;
            }
            "new-layer" => {
                cost = next.width as usize * next.height as usize * 4;
                ensure!(
                    paper.cost() + cost <= MAX_STORAGE,
                    "레이어 용량 한도를 초과합니다."
                );
                next.add(Layer::new(
                    format!("레이어 {}", next.layers.len() + 1),
                    RgbaImage::new(next.width, next.height),
                ))?;
                self.mask = false;
            }
            "duplicate" => {
                let mut layer = next.layer().clone();
                layer.name.push_str(" 사본");
                layer.locked = false;
                next.add(layer)?;
                self.mask = false;
            }
            "delete" => {
                ensure!(next.layers.len() > 1, "마지막 레이어는 삭제할 수 없습니다.");
                ensure!(!next.layer().locked, "레이어 잠금을 해제하세요.");
                cost = next.layers.remove(i).cost();
                next.selected = i.min(next.layers.len() - 1);
                self.mask = false;
            }
            "front" | "back" => {
                let layer = next.layers.remove(i);
                next.selected = if id == "front" { next.layers.len() } else { 0 };
                next.layers.insert(next.selected, layer);
            }
            "up" | "down" => {
                let target = if id == "up" {
                    (i + 1).min(next.layers.len() - 1)
                } else {
                    i.saturating_sub(1)
                };
                if target == i {
                    return Ok(());
                }
                next.layers.swap(i, target);
                next.selected = target;
            }
            "merge" => {
                cost = next.layer().cost() + next.layers[i.saturating_sub(1)].cost();
                next.merge_down()?;
                self.mask = false;
            }
            "flatten" => {
                cost = next.cost();
                next.layers = vec![Layer::new("병합된 이미지", paper.render(0, false)?)];
                next.tone = Tone::default();
                next.selected = 0;
                self.mask = false;
            }
            "rotate" | "mirror" | "rotate-left" | "rotate-180" | "flip-y" => {
                cost = next.cost();
                let turns = match id {
                    "rotate-left" => 3,
                    "rotate-180" | "flip-y" => 2,
                    "mirror" => 0,
                    _ => 1,
                };
                for _ in 0..turns {
                    next.rotate(false);
                }
                if matches!(id, "mirror" | "flip-y") {
                    next.rotate(true);
                }
                reset = true;
            }
            "crop-coordinates" => {
                let [x, y, w, h] = self.crop_box;
                ensure!(
                    x + w <= next.width && y + h <= next.height,
                    "자르기 영역이 캔버스를 벗어납니다."
                );
                if w == next.width && h == next.height {
                    return Ok(());
                }
                next.crop([x as f32, y as f32], [(x + w) as f32, (y + h) as f32]);
                reset = true;
            }
            "resize" => {
                if self.resize == [next.width, next.height] {
                    return Ok(());
                }
                cost = next.cost();
                next.resize(self.resize[0], self.resize[1], self.resample)?;
                reset = true;
            }
            "auto-tone" | "auto-color" | "auto-contrast" | "fill" | "clear" | "invert" | "blur"
            | "sharpen" => {
                next.layer().paintable(self.mask)?;
                let [x, y, w, h] = region(next.layer(), self.selection)?;
                let offset = next.layer().offset;
                let selected = |u, v| {
                    self.stencil
                        .as_ref()
                        .is_none_or(|s| s.contains(offset, x + u, y + v))
                };
                let full = next.layer_mut().image_mut(self.mask)?;
                cost = full.len();
                let mut clipped = self
                    .selection
                    .map(|_| ops::crop_imm(&*full, x, y, w, h).to_image());
                let pixels = clipped.as_mut().unwrap_or(full);
                match id {
                    "auto-tone" | "auto-contrast" => {
                        selection::stretch(pixels, id == "auto-tone", selected)
                    }
                    "invert" => ops::invert(pixels),
                    "clear" => pixels.fill(if self.mask { 255 } else { 0 }),
                    "auto-color" => selection::neutralize(pixels, selected)?,
                    "blur" => *pixels = selection::blur(pixels, self.blur),
                    "sharpen" => {
                        let [radius, amount, threshold] = self.sharpen;
                        let soft = selection::blur(pixels, radius);
                        for (pixel, blurred) in pixels.pixels_mut().zip(soft.pixels()) {
                            for c in 0..3 {
                                let value = f32::from(pixel[c]);
                                let delta = value - f32::from(blurred[c]);
                                if delta.abs() > threshold {
                                    pixel[c] = (value + delta * amount / 100.).round() as u8;
                                }
                            }
                        }
                    }
                    _ => {
                        let [r, g, b] = if self.mask {
                            [0; 3]
                        } else {
                            rgb(self.brush.color)
                        };
                        for pixel in pixels.pixels_mut() {
                            *pixel = Rgba([r, g, b, 255]);
                        }
                    }
                }
                if let Some(patch) = clipped {
                    for (u, v, p) in patch.enumerate_pixels() {
                        if selected(u, v) {
                            full[(x + u, y + v)] = *p;
                        }
                    }
                }
            }
            _ => {
                if let Some(key) = id.strip_prefix("blend.") {
                    next.layer_mut().blend = Blend::parse(key)?;
                } else if let Some(key) = id.strip_prefix("preset.") {
                    let image = if key == "auto" {
                        Some(next.render(512, true)?)
                    } else {
                        None
                    };
                    next.tone.preset(key, image.as_ref())?;
                } else {
                    return Ok(());
                }
            }
        }
        self.commit(next, cost)?;
        if reset {
            self.reset();
            self.viewport = Viewport::default();
        }
        Ok(())
    }

    fn field(&mut self, key: &str, value: &str) -> Result<()> {
        if let Some(t) = &mut self.transform {
            t.field(key, value)?;
            self.preview = None;
            return Ok(());
        }
        if key == "mask-radius" {
            self.feather = number(value, 0.5, 32.)?;
            return Ok(());
        }
        match key {
            "blur-radius" => self.blur = number(value, 0.1, 256.)?,
            "sharp-radius" => self.sharpen[0] = number(value, 0.1, 100.)?,
            "sharp-amount" => self.sharpen[1] = number(value, 1., 500.)?,
            "sharp-threshold" => self.sharpen[2] = integer(value, 0, 255)? as f32,
            "crop-x" => self.crop_box[0] = integer(value, 0, self.journal.state.width - 1)?,
            "crop-y" => self.crop_box[1] = integer(value, 0, self.journal.state.height - 1)?,
            "crop-w" => self.crop_box[2] = integer(value, 1, self.journal.state.width)?,
            "crop-h" => self.crop_box[3] = integer(value, 1, self.journal.state.height)?,
            "resize-percent" => {
                let scale = number(value, 1., 400.)? / 100.;
                let b = &self.journal.state;
                let size = [b.width, b.height].map(|v| ((v as f32 * scale).round() as u32).max(1));
                raster::dimensions(size[0], size[1])?;
                self.resize = size;
            }
            _ => return self.edit_field(key, value),
        }
        Ok(())
    }
    fn edit_field(&mut self, key: &str, value: &str) -> Result<()> {
        if key.starts_with("brush.") {
            return self.brush.set(key, value);
        }
        let mut next = self.journal.state.clone();
        match key {
            "text.value" | "text.size" | "text.color" => {
                let cost = next.layer().cost();
                next.layer_mut().edit_text(key, value)?;
                return self.commit(next, cost);
            }
            "width" | "height" => {
                let i = usize::from(key == "height");
                let n = integer(value, 1, 32768)?;
                let mut resize = self.resize;
                resize[i] = n;
                if self.lock_aspect {
                    let size = [next.width, next.height];
                    resize[1 - i] =
                        ((n as f64 * size[1 - i] as f64 / size[i] as f64).round() as u32).max(1);
                }
                raster::dimensions(resize[0], resize[1])?;
                self.resize = resize;
                return Ok(());
            }
            "name" => {
                let name = value.trim();
                ensure!(
                    !name.is_empty() && name.len() <= 1024 && !name.chars().any(char::is_control),
                    "레이어 이름을 확인하세요."
                );
                next.layer_mut().name = name.to_owned();
            }
            "opacity" => next.layer_mut().opacity = number(value, 0., 100.)? / 100.,
            "x" | "y" => {
                let offset = number(value, -MAX_OFFSET as f32, MAX_OFFSET as f32)?.round() as i32;
                next.layer().editable()?;
                next.layer_mut().offset[usize::from(key == "y")] = offset;
            }
            _ => {
                if let Some(key) = key.strip_prefix("tone.") {
                    next.tone.set(key, value)?;
                } else {
                    return Ok(());
                }
            }
        }
        self.commit(next, 0)
    }

    fn point(&self, at: Point) -> Point {
        let p = &self.journal.state;
        to_image(at, self.rect, p.width, p.height)
    }
    fn local(&self, at: Point) -> Point {
        let [x, y] = self.point(at);
        let [a, b] = self.journal.state.layer().offset;
        [x - a as f32, y - b as f32]
    }
    fn paint(&mut self, tool: Tool, from: Point, to: Point, first: bool) -> Result<()> {
        if self.quick.is_some() {
            let (a, b) = (self.point(from), self.point(to));
            if let Some(quick) = &mut self.quick {
                quick.paint(a, b, self.brush.radius, tool == Tool::Erase, first);
            }
            return Ok(());
        }
        let start = self.local(from);
        let end = self.local(to);
        let layer = self.journal.state.layer();
        layer.paintable(self.mask)?;
        let [x, y, w, h] = region(layer, self.selection)?;
        let offset = layer.offset;
        let cost = layer.pixels.len();
        if first {
            self.journal.begin(cost);
        } else {
            self.journal.touch();
        }
        let mask = self.mask;
        let pixels = self.journal.state.layer_mut().image_mut(mask)?;
        let mut brush = self.brush;
        brush.clip = Some([x, y, w, h]);
        let erase = tool == Tool::Erase;
        if mask {
            brush.color = if erase { 0xffffff } else { 0 };
        }
        // Retain just the stroke footprint to restore excluded pixels after rasterizing.
        let saved = self
            .stencil
            .as_ref()
            .filter(|_| tool != Tool::Fill)
            .and_then(|s| {
                let r = brush.radius + 1.;
                let l = x.max((start[0].min(end[0]) - r) as u32);
                let t = y.max((start[1].min(end[1]) - r) as u32);
                let right = (x + w).min((start[0].max(end[0]) + r) as u32);
                let bottom = (y + h).min((start[1].max(end[1]) + r) as u32);
                (l < right && t < bottom).then(|| {
                    (
                        s,
                        l,
                        t,
                        ops::crop_imm(&*pixels, l, t, right - l, bottom - t).to_image(),
                    )
                })
            });
        match tool {
            Tool::Rectangle | Tool::Oval | Tool::Line => {
                let points = shape(tool, start, end);
                for pair in points.windows(2) {
                    brush.line(pixels, pair[0], pair[1], false);
                }
            }
            Tool::Fill => fill_where(pixels, end, brush.color, |u, v| {
                u >= x
                    && v >= y
                    && u < x + w
                    && v < y + h
                    && self
                        .stencil
                        .as_ref()
                        .is_none_or(|s| s.contains(offset, u, v))
            }),
            _ if first => brush.stamp(pixels, start, erase && !mask),
            _ => brush.line(pixels, start, end, erase && !mask),
        }
        if let Some((s, l, t, prior)) = saved {
            for (u, v, p) in prior.enumerate_pixels() {
                if !s.contains(offset, l + u, t + v) {
                    pixels[(l + u, t + v)] = *p;
                }
            }
        }
        self.before = false;
        Ok(())
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        self.cursor = Some(p.at);
        match p.phase {
            Phase::Wheel => {
                if self.drag.is_none() {
                    self.viewport.wheel(p, self.bounds)
                }
            }
            Phase::Down => {
                self.drag = None;
                let tool = if p.button != Button::Left {
                    Tool::Pan
                } else if self.transform.is_some() {
                    let at = self.point(p.at);
                    let zoom = self.rect[2] / self.journal.state.width as f32;
                    if let Some(t) = &mut self.transform {
                        t.start(at, zoom);
                    }
                    Tool::Transform
                } else if p.alt && self.quick.is_none() {
                    Tool::Pick
                } else {
                    self.tool
                };
                if !matches!(tool, Tool::Pan | Tool::Transform) && !inside(p.at, self.rect) {
                    return Ok(());
                }
                if tool == Tool::Pick {
                    let img = self.preview(0)?;
                    let [x, y] = self.point(p.at);
                    if let Some(pixel) = img.get_pixel_checked(x as u32, y as u32) {
                        self.brush.color = packed([pixel[0], pixel[1], pixel[2]]);
                    }
                    return Ok(());
                }
                if self.quick.is_none()
                    && !matches!(
                        tool,
                        Tool::Pan
                            | Tool::Crop
                            | Tool::Select
                            | Tool::Ellipse
                            | Tool::Lasso
                            | Tool::Transform
                    )
                {
                    let layer = self.journal.state.layer();
                    layer.editable()?;
                    if tool != Tool::Move {
                        ensure!(
                            inside(
                                self.local(p.at),
                                [
                                    0.,
                                    0.,
                                    layer.pixels.width() as f32,
                                    layer.pixels.height() as f32
                                ]
                            ),
                            "레이어 밖입니다. 새 레이어를 추가하거나 레이어를 이동하세요."
                        );
                    }
                }
                let begun = matches!(tool, Tool::Brush | Tool::Erase | Tool::Fill);
                if begun {
                    self.paint(tool, p.at, p.at, true)?;
                }
                if tool != Tool::Fill {
                    self.drag = Some(Drag {
                        tool,
                        start: p.at,
                        last: p.at,
                        origin: self.journal.state.layer().offset,
                        begun,
                        path: vec![p.at],
                    });
                }
            }
            Phase::Move | Phase::Up => {
                let Some(mut drag) = self.drag.take() else {
                    return Ok(());
                };
                let done = p.phase == Phase::Up;
                let changed = drag.last != p.at;
                match drag.tool {
                    Tool::Brush | Tool::Erase if changed => {
                        self.paint(drag.tool, drag.last, p.at, false)?
                    }
                    Tool::Pan if changed => self
                        .viewport
                        .pan([p.at[0] - drag.last[0], p.at[1] - drag.last[1]]),
                    Tool::Move if changed => {
                        let start = self.point(drag.start);
                        let at = self.point(p.at);
                        let target = std::array::from_fn(|i| {
                            (drag.origin[i] as f32 + at[i] - start[i])
                                .round()
                                .clamp(-MAX_OFFSET as f32, MAX_OFFSET as f32)
                                as i32
                        });
                        if self.journal.state.layer().offset != target {
                            if !drag.begun {
                                self.journal.begin(0);
                                drag.begun = true;
                            } else {
                                self.journal.touch();
                            }
                            self.journal.state.layer_mut().offset = target;
                        }
                    }
                    Tool::Transform if changed => {
                        let (at, last) = (self.point(p.at), self.point(drag.last));
                        if let Some(t) = &mut self.transform {
                            t.drag(at, last);
                        }
                        self.preview = None;
                    }
                    Tool::Lasso => {
                        if changed {
                            ensure!(drag.path.len() < 4096, "올가미 경로가 너무 깁니다.");
                            drag.path.push(p.at);
                        }
                        if done {
                            let paper = &self.journal.state;
                            let (mut l, mut t, mut r, mut b) = (paper.width, paper.height, 0, 0);
                            drag.path.push(drag.start);
                            for pt in &mut drag.path {
                                let [x, y] = self.point(*pt);
                                let x = x.clamp(0., paper.width as f32);
                                let y = y.clamp(0., paper.height as f32);
                                *pt = [x, y];
                                l = l.min(x as u32);
                                t = t.min(y as u32);
                                r = r.max(x.ceil() as u32);
                                b = b.max(y.ceil() as u32);
                            }
                            let rect = [l, t, r - l, b - t];
                            self.stencil =
                                Some(Stencil::new(rect, std::mem::take(&mut drag.path), false)?);
                            self.selection = Some(rect);
                        }
                    }
                    Tool::Select | Tool::Ellipse if done => {
                        let start = self.point(drag.start);
                        let end = self.point(p.at);
                        let doc = &self.journal.state;
                        let bounds = [doc.width, doc.height];
                        let mut rect = [0; 4];
                        for i in 0..2 {
                            let a = (start[i].round() as u32).min(bounds[i]);
                            let b = (end[i].round() as u32).min(bounds[i]);
                            rect[i] = a.min(b);
                            rect[i + 2] = a.abs_diff(b);
                        }
                        let [x, y, w, h] = rect;
                        self.stencil = if drag.tool == Tool::Ellipse && w * h > 0 {
                            Some(Stencil::new(
                                rect,
                                shape(
                                    Tool::Oval,
                                    [x as f32, y as f32],
                                    [(x + w) as f32, (y + h) as f32],
                                ),
                                true,
                            )?)
                        } else {
                            None
                        };
                        self.selection = (w > 0 && h > 0).then_some(rect);
                    }
                    Tool::Crop
                        if done
                            && (p.at[0] - drag.start[0]).abs() >= 3.
                            && (p.at[1] - drag.start[1]).abs() >= 3. =>
                    {
                        let mut next = self.journal.state.clone();
                        next.crop(self.point(drag.start), self.point(p.at));
                        self.commit(next, 0)?;
                        self.reset();
                        self.viewport = Viewport::default();
                        self.tool = Tool::Brush;
                    }
                    Tool::Line | Tool::Rectangle | Tool::Oval if done => {
                        self.paint(drag.tool, drag.start, p.at, true)?
                    }
                    _ => {}
                }
                drag.last = p.at;
                if !done {
                    self.drag = Some(drag);
                }
            }
        }
        Ok(())
    }
}

fn shape(tool: Tool, a: Point, b: Point) -> Vec<Point> {
    match tool {
        Tool::Oval | Tool::Ellipse => (0..=96)
            .map(|i| {
                let angle = i as f32 * std::f32::consts::TAU / 96.;
                [
                    (a[0] + b[0] + (b[0] - a[0]) * angle.cos()) * 0.5,
                    (a[1] + b[1] + (b[1] - a[1]) * angle.sin()) * 0.5,
                ]
            })
            .collect(),
        Tool::Rectangle | Tool::Crop | Tool::Select => vec![a, [b[0], a[1]], b, [a[0], b[1]], a],
        _ => vec![a, b],
    }
}

/// Remove only colors connected to the border. An enclosed patch matching
/// the backdrop remains part of the foreground, including on noisy photos.
pub(super) fn background_mask(img: &RgbaImage) -> Result<RgbaImage> {
    let (w, h) = img.dimensions();
    let edge = (0..w)
        .flat_map(|x| [(x, 0), (x, h - 1)])
        .chain((0..h).flat_map(|y| [(0, y), (w - 1, y)]));
    let mut bins = [0u32; 4096];
    for xy in edge.clone() {
        let [r, g, b, _] = img[xy].0.map(|v| usize::from(v >> 4));
        bins[r * 256 + g * 16 + b] += 1;
    }
    let index = bins
        .iter()
        .enumerate()
        .max_by_key(|(_, n)| **n)
        .map_or(0, |v| v.0);
    let background = [index >> 8, (index >> 4) & 15, index & 15].map(|v| v as u8 * 16 + 8);
    let mut mask = RgbaImage::from_fn(w, h, |x, y| {
        let p = img[(x, y)];
        if p[3] == 0 || (0..3).all(|i| p[i].abs_diff(background[i]) <= 36) {
            Rgba([128, 128, 128, 255])
        } else {
            Rgba([255; 4])
        }
    });
    for (x, y) in edge {
        if mask[(x, y)][0] == 128 {
            fill(&mut mask, [x as f32, y as f32], 0);
        }
    }
    let mut subject = false;
    for p in mask.pixels_mut().filter(|p| p[0] != 0) {
        *p = Rgba([255; 4]);
        subject = true;
    }
    ensure!(
        subject,
        "피사체와 배경을 구분하지 못했습니다. 영역을 선택해 마스크를 만드세요."
    );
    Ok(mask)
}

/// Scanline fill avoids recursion and stores spans instead of all visited pixels.
fn fill(img: &mut RgbaImage, at: Point, color: Color) {
    fill_where(img, at, color, |_, _| true)
}
fn fill_where(img: &mut RgbaImage, at: Point, color: Color, allowed: impl Fn(u32, u32) -> bool) {
    if at[0] < 0. || at[1] < 0. {
        return;
    }
    let (x, y) = (at[0] as u32, at[1] as u32);
    let Some(&old) = img.get_pixel_checked(x, y) else {
        return;
    };
    let [r, g, b] = rgb(color);
    let new = Rgba([r, g, b, 255]);
    if old == new {
        return;
    }
    let mut todo = vec![(x, y)];
    while let Some((mut x, y)) = todo.pop() {
        if !allowed(x, y) || img[(x, y)] != old {
            continue;
        }
        while x > 0 && allowed(x - 1, y) && img[(x - 1, y)] == old {
            x -= 1;
        }
        let mut spans = [false, false];
        while x < img.width() && allowed(x, y) && img[(x, y)] == old {
            img[(x, y)] = new;
            for (i, row) in [y.wrapping_sub(1), y + 1].into_iter().enumerate() {
                let same = row < img.height() && allowed(x, row) && img[(x, row)] == old;
                if same && !spans[i] {
                    todo.push((x, row));
                }
                spans[i] = same;
            }
            x += 1;
        }
    }
}

impl Editor for Photo {
    fn wants_hover(&self) -> bool {
        matches!(self.tool, Tool::Brush | Tool::Erase)
    }
    fn extension(&self) -> &'static str {
        "pcraft"
    }
    fn can_replace_source(&self) -> bool {
        self.journal.state.warning.is_none()
    }
    fn revision(&self) -> u64 {
        self.journal.revision
    }
    fn can_undo(&self) -> bool {
        if let Some(quick) = &self.quick {
            return !quick.edits.past.is_empty();
        }
        !self.journal.past.is_empty()
    }
    fn can_redo(&self) -> bool {
        if let Some(quick) = &self.quick {
            return !quick.edits.future.is_empty();
        }
        !self.journal.future.is_empty()
    }
    fn take_focus(&mut self) -> Option<String> {
        (std::mem::take(&mut self.focus_text) && self.journal.state.layer().text.is_some())
            .then(|| "text.value".into())
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.drag.is_some() || self.transform.is_some() {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        if self.quick.is_some() {
            return Ok(None);
        }
        let Some(text) = self.journal.state.layer().text.as_ref() else {
            return Ok(None);
        };
        let body = text.body.clone();
        if cut {
            self.action("delete")?;
        }
        Ok(Some(body))
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        ensure!(
            self.quick.is_none(),
            "먼저 빠른 마스크를 적용하거나 취소하세요."
        );
        ensure!(
            self.transform.is_none(),
            "먼저 변형을 적용하거나 취소하세요."
        );
        if text.is_empty() {
            return Ok(());
        }
        ensure!(text.len() <= 4096, "문자는 4KB까지 붙여넣을 수 있습니다.");
        self.insert_text(text)
    }
    fn event(&mut self, event: Event) -> Result<()> {
        if self.quick.is_some() {
            return self.quick_event(event);
        }
        match event {
            Event::Undo | Event::Redo => {
                self.journal.restore(matches!(event, Event::Redo));
                self.reset();
            }
            Event::Action(id) => self.action(&id)?,
            Event::Value(key, v) => self.field(&key, &v)?,
            Event::Files(_, _) if self.transform.is_some() => {
                bail!("먼저 변형을 적용하거나 취소하세요.")
            }
            Event::Files(id, paths) => self.import(&id, paths)?,
            Event::Key(k) if self.transform.is_some() => match k.key.as_str() {
                "escape" => self.action("transform-cancel")?,
                "enter" => self.action("transform-apply")?,
                _ => {}
            },
            Event::Key(k) if k.ctrl => match k.key.as_str() {
                "t" => self.action("transform")?,
                "a" => self.action("select-all")?,
                "d" => self.action("deselect")?,
                "j" => self.action(if self.selection.is_some() {
                    "select-copy"
                } else {
                    "duplicate"
                })?,
                _ => {}
            },
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(key) if !key.ctrl && !key.alt => match key.key.as_str() {
                "b" => self.action("brush")?,
                "e" => self.action("erase")?,
                "i" => self.action("pick")?,
                "c" => self.action("crop")?,
                "m" => self.action("select")?,
                "q" => self.action("quick-mask")?,
                "l" => self.action("lasso")?,
                "delete" | "backspace" if self.selection.is_some() => self.action("clear")?,
                "v" => self.action("move")?,
                "g" => self.action("bucket")?,
                "h" => self.action("pan")?,
                "t" => self.action("new-text")?,
                "0" => self.action("fit")?,
                "[" => self.brush.radius = (self.brush.radius / 1.2).max(1.),
                "]" => self.brush.radius = (self.brush.radius * 1.2).min(512.),
                "escape" => {
                    self.drag = None;
                    self.selection = None;
                    self.stencil = None;
                    self.tool = Tool::Brush;
                }
                _ => {}
            },
            Event::Visible(false) => {
                self.drag = None;
                self.preview = None;
            }
            _ => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        let mut view = View {
            scene: Scene::new(SURFACE),
            ..View::default()
        };
        self.bounds = content(size, 0.);
        let edge = (size.w.max(size.h) * size.scale * self.viewport.zoom).clamp(320., 1800.) as u32;
        let pixels = self.preview(edge)?;
        let preview_size = pixels.dimensions();
        let paper = &self.journal.state;
        let layer = paper.layer();
        self.rect = self.viewport.rect(self.bounds, paper.width, paper.height);
        let [x, y, w, h] = self.rect;
        let scene = &mut view.scene;
        scene.rect([x + 3., y + 5., w, h], 0x16191d);
        scene.rect(self.rect, 0xc3c6cb);
        scene.image(self.rect, pixels);
        let zoom = w / paper.width as f32;
        if let Some(t) = self.transform {
            t.draw(scene, zoom, [x, y]);
            t.controls(&mut view.side);
            view.toolbar.extend([
                Control::button("transform-apply", "변형 적용"),
                Control::button("transform-cancel", "취소"),
                Control::button("fit", "화면 맞춤"),
            ]);
            view.status = "자유 변형 · Enter 적용 · Esc 취소".into();
            return Ok(view);
        }
        if let Some(quick) = &mut self.quick {
            scene.image(self.rect, quick.edits.state.display(preview_size, true));
        } else if let Some(stencil) = &mut self.stencil {
            if stencil.path.is_empty() {
                scene.image(self.rect, stencil.display(preview_size, false));
            } else {
                let path: Vec<Point> = stencil
                    .path
                    .iter()
                    .map(|[u, v]| [x + u * zoom, y + v * zoom])
                    .collect();
                scene.path(path.clone(), 3., 0x171a20);
                scene.path(path, 1., ACCENT);
            }
        } else if let Some([u, v, a, b]) = self.selection {
            let frame = [
                x + u as f32 * zoom,
                y + v as f32 * zoom,
                a as f32 * zoom,
                b as f32 * zoom,
            ];
            scene.outline(frame, 3., 0x171a20);
            scene.outline(frame, 1., ACCENT);
        }
        if self.tool == Tool::Move {
            let [lx, ly, lw, lh] = layer.bounds();
            scene.outline(
                [
                    x + lx as f32 * zoom,
                    y + ly as f32 * zoom,
                    lw as f32 * zoom,
                    lh as f32 * zoom,
                ],
                1.,
                ACCENT,
            );
        }
        if let Some(drag) = &self.drag
            && matches!(
                drag.tool,
                Tool::Line
                    | Tool::Rectangle
                    | Tool::Oval
                    | Tool::Crop
                    | Tool::Select
                    | Tool::Ellipse
                    | Tool::Lasso
            )
        {
            let crop = matches!(
                drag.tool,
                Tool::Crop | Tool::Select | Tool::Ellipse | Tool::Lasso
            );
            let line = if crop {
                1.5
            } else {
                (2. * self.brush.radius * zoom).max(1.)
            };
            scene.path(
                if drag.tool == Tool::Lasso {
                    let mut path = drag.path.clone();
                    path.push(drag.start);
                    path
                } else {
                    shape(drag.tool, drag.start, drag.last)
                },
                line,
                if crop { ACCENT } else { self.brush.color },
            );
        }
        if let Some([u, v]) = self.cursor
            && inside([u, v], self.rect)
            && matches!(self.tool, Tool::Brush | Tool::Erase)
        {
            let r = zoom * self.brush.radius;
            let ring = shape(Tool::Oval, [u - r, v - r], [u + r, v + r]);
            scene.path(ring.clone(), 2., 0x202020);
            scene.path(ring, 1., 0xffffff);
        }
        if self.quick.is_some() {
            self.quick_controls(&mut view);
            return Ok(view);
        }
        scene.rect([12., 12., 23., 23.], self.brush.color);
        scene.outline([12., 12., 23., 23.], 1., INK);
        if self.before {
            scene.text([42., 14.], "보정 전", 14., INK);
        }
        view.toolbar.extend([
            Control::files("import", "합성 이미지로 가져오기", true),
            Control::panel("new-layer", "새 레이어", false),
            Control::button("duplicate", "레이어 복제"),
        ]);
        for (tool, key, name) in Tool::TOOLS {
            view.toolbar
                .push(if matches!(tool, Tool::Brush | Tool::Crop) {
                    Control::panel(key, name, self.tool == tool)
                } else {
                    Control::choice(key, name, self.tool == tool)
                });
            if tool == Tool::Lasso {
                view.toolbar
                    .push(Control::panel("quick-mask", "빠른 마스크", false));
            }
        }
        view.toolbar.extend([
            Control::panel("transform", "자유 변형", false),
            Control::panel("new-text", "문자", false),
            Control::button("fit", "화면 맞춤"),
            Control::button("actual", "100%"),
            Control::choice("compare", "보정 전", self.before),
            Control::button("rotate", "90° 회전"),
            Control::button("mirror", "좌우 반전"),
            Control::button("preset.auto", "자동 보정"),
        ]);
        if matches!(self.inspector.0.as_str(), "panel.adjust" | "panel.filters") {
            view.toolbar.extend([
                Control::button("auto-tone", "자동 톤"),
                Control::button("blur", "흐리게"),
                Control::button("sharpen", "선명하게"),
            ]);
        }
        if layer.mask.is_some() {
            view.toolbar
                .push(Control::panel("mask-edit", "마스크 편집", self.mask));
        } else {
            view.toolbar
                .push(Control::panel("mask-add", "마스크 추가", false));
            view.toolbar
                .push(Control::button("remove-background", "배경 제거"));
            if self.selection.is_some() {
                view.toolbar
                    .push(Control::button("mask-selection", "선택 마스크"));
            }
        }
        if self.selection.is_some() {
            view.toolbar.extend([
                Control::button("select-copy", "선택 복사"),
                Control::button("deselect", "선택 해제"),
            ]);
        }
        let side = &mut view.side;
        if let Some(note) = &paper.warning {
            side.push(Control::note(note));
        }
        if let Some([x, y, w, h]) = self.selection {
            side.extend([
                Control::section(format!("선택 {w} × {h} · {x}, {y}")),
                Control::button("select-copy", "새 레이어로 복사"),
                Control::button("select-crop", "선택 영역으로 자르기"),
                Control::button("deselect", "선택 해제"),
            ]);
        }
        if let Some(text) = &layer.text {
            text.controls(side);
        }
        let layers = side.len();
        side.push(Control::section(format!("레이어 · {}", paper.layers.len())));
        side.push(Control::button("new-layer", "새 레이어"));
        side.push(Control::files("layers", "레이어 유지해 가져오기", true));
        for (i, layer) in paper.layers.iter().enumerate().rev() {
            let flag = if !layer.visible {
                "○"
            } else if layer.locked {
                "◆"
            } else {
                "●"
            };
            let mask = if layer.mask.is_some() { " ◧" } else { "" };
            let prefix = if layer.text.is_some() { "T " } else { "" };
            side.push(Control::choice(
                format!("layer.{i}"),
                format!("{flag} {prefix}{}{mask}", layer.name),
                i == paper.selected,
            ));
        }
        side.push(Control::field("name", "이름", &layer.name));
        side.push(Control::field(
            "opacity",
            "불투명도 %",
            (layer.opacity * 100.).round(),
        ));
        side.push(Control::choice("visibility", "레이어 표시", layer.visible));
        side.push(Control::choice("lock", "잠금", layer.locked));
        let brush = side.len();
        if matches!(
            self.tool,
            Tool::Brush | Tool::Erase | Tool::Line | Tool::Oval | Tool::Rectangle | Tool::Fill
        ) {
            self.brush.controls(side);
            for (hex, name) in [
                ("171a20", "검정"),
                ("ffffff", "흰색"),
                ("e35650", "빨강"),
                ("edaa33", "노랑"),
                ("248a6c", "초록"),
                ("2a77ce", "파랑"),
            ] {
                side.push(Control::choice(
                    format!("swatch.{hex}"),
                    name,
                    self.brush.color == color(hex)?,
                ));
            }
        }
        side.push(Control::section("레이어 편집"));
        side.push(Control::field("x", "가로 위치 px", layer.offset[0]));
        side.push(Control::field("y", "세로 위치 px", layer.offset[1]));
        for (id, title) in [
            ("duplicate", "복제"),
            ("up", "위로"),
            ("down", "아래로"),
            ("front", "맨 앞으로"),
            ("back", "맨 뒤로"),
            ("background", "아래에 전경색 배경 추가"),
            ("merge", "아래와 병합"),
            ("delete", "레이어 삭제"),
            ("select-all", "모두 선택"),
            (
                "fill",
                if self.selection.is_some() {
                    "선택 영역 채우기"
                } else {
                    "전체 채우기"
                },
            ),
            (
                "clear",
                if self.selection.is_some() {
                    "선택 영역 지우기"
                } else {
                    "전체 지우기"
                },
            ),
            ("invert", "색 반전"),
            ("flatten", "모두 병합"),
        ] {
            side.push(Control::button(id, title));
        }
        let mask = side.len();
        side.push(Control::section("레이어 마스크"));
        if layer.mask.is_some() {
            side.push(Control::choice("mask-edit", "마스크 편집", self.mask));
            side.push(Control::note("브러시로 가리고 지우개로 다시 표시합니다."));
            side.push(Control::button("mask-invert", "마스크 전체 반전"));
            side.push(Control::field("mask-radius", "페더 반경 px", self.feather));
            side.push(Control::button("mask-feather", "마스크 경계 부드럽게"));
            side.push(Control::button("mask-apply", "마스크 적용"));
            side.push(Control::button("mask-remove", "마스크 제거"));
        } else {
            side.push(Control::button("mask-add", "마스크 추가"));
            if self.selection.is_some() {
                side.push(Control::button(
                    "mask-selection",
                    "선택 영역으로 마스크 만들기",
                ));
            }
            side.push(Control::button("remove-background", "단색 배경 제거"));
        }
        layer.blend.controls(side);
        let size = side.len();
        side.push(Control::section("이미지 크기"));
        side.extend([
            Control::button("trim", "투명 여백 자르기"),
            Control::button("rotate-left", "왼쪽으로 90°"),
            Control::button("rotate-180", "180° 회전"),
            Control::button("flip-y", "상하 반전"),
        ]);
        side.push(Control::field(
            "resize-percent",
            "너비 기준 %",
            (self.resize[0] as f32 * 1000. / paper.width as f32).round() / 10.,
        ));
        side.push(Control::field("width", "너비 px", self.resize[0]));
        side.push(Control::field("height", "높이 px", self.resize[1]));
        side.push(Control::choice("aspect", "비율 유지", self.lock_aspect));
        for (id, name, filter) in SAMPLERS {
            side.push(Control::choice(id, name, self.resample == filter));
        }
        side.push(Control::button("resize", "크기 적용"));
        let crop = side.len();
        let [x, y, w, h] = self.crop_box;
        side.extend([
            Control::section("좌표로 자르기"),
            Control::field("crop-x", "왼쪽 px", x),
            Control::field("crop-y", "위쪽 px", y),
            Control::field("crop-w", "너비 px", w),
            Control::field("crop-h", "높이 px", h),
            Control::button("crop-coordinates", "지정 영역으로 자르기"),
        ]);
        let filters = side.len();
        side.extend([
            Control::section("레이어 필터"),
            Control::button("auto-tone", "자동 톤"),
            Control::button("auto-contrast", "자동 대비"),
            Control::button("auto-color", "자동 색상"),
            Control::field("blur-radius", "흐림 반경 px", self.blur),
            Control::button("blur", "가우시안 흐림"),
            Control::field("sharp-radius", "선명 반경 px", self.sharpen[0]),
            Control::field("sharp-amount", "강도 %", self.sharpen[1]),
            Control::field("sharp-threshold", "임곗값", self.sharpen[2]),
            Control::button("sharpen", "선명하게"),
        ]);
        let adjust = side.len();
        paper.tone.controls(side);
        let export = side.len();
        side.push(Control::section("내보내기"));
        raster::formats(side);
        if paper.tone != Tone::default() {
            side.push(Control::note("PSD·ORA는 보정 결과를 맨 위에 기록합니다. 원본 레이어는 숨겨 두며, 보정값을 다시 편집하려면 PCraft로 저장하세요."));
        }
        if paper.layers.iter().any(|layer| layer.text.is_some()) {
            side.push(Control::note(
                "PSD·ORA로 내보내면 문자가 픽셀로 변환됩니다. 다시 편집하려면 PCraft로 저장하세요.",
            ));
        }
        side.push(Control::export("psd", "Photoshop PSD", "psd"));
        side.push(Control::export("ora", "OpenRaster ORA", "ora"));
        self.inspector.show(
            &mut view.toolbar,
            side,
            1,
            &[
                ("panel.layers", "레이어", layers),
                ("panel.adjust", "보정", adjust),
                ("panel.size", "크기", size),
                ("panel.filters", "필터", filters),
                ("crop", "", crop),
                ("panel.export", "내보내기", export),
                ("brush", "", brush),
                ("mask", "", mask),
            ],
        );
        let target = if self.mask {
            "마스크 · 브러시로 가리기 · 지우개로 표시"
        } else if self.tool == Tool::Crop {
            "드래그하여 자르기"
        } else {
            "휠 확대 · 우클릭 이동 · Alt 색상 추출"
        };
        view.status = format!(
            "{} × {}    {:.0}%    {}    #{:06X}    {}",
            paper.width,
            paper.height,
            zoom * 100.,
            layer.name,
            self.brush.color,
            target
        );
        Ok(view)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        ensure!(
            self.transform.is_none(),
            "먼저 변형을 적용하거나 취소하세요."
        );
        let paper = &self.journal.state;
        let bytes = match format {
            "" => pcraft::save(paper)?,
            "psd" => psd::save(paper)?,
            "ora" => formats::ora(paper)?,
            fmt => raster::encode(&paper.render(0, false)?, fmt, 94)?,
        };
        ensure!(
            bytes.len() <= archive::LIMIT,
            "512MB를 초과합니다. 크기나 레이어 수를 줄여 주세요."
        );
        Ok(fs::write(path, bytes)?)
    }
}

#[cfg(test)]
mod tests {
    use super::super::check::*;
    use super::*;
    use tempfile::tempdir;

    fn quick_key(key: &str) -> Event {
        Event::Key(Key {
            key: key.into(),
            ctrl: false,
            alt: false,
            shift: false,
        })
    }

    #[test]
    fn quick_mask_paints_only_temporary_selection_even_on_a_locked_layer() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("quick.png");
        png(&path, 32, 20)?;
        let mut doc = Photo::open(Some(&path))?;
        let view = doc.view(SIZE)?;
        assert!(
            view.toolbar
                .iter()
                .any(|c| matches!(c, Control::Button { id, .. } if id == "quick-mask"))
        );
        let [x, y, w, h] = doc.rect;
        let at = |u: f32, v: f32| [x + w * u / 32., y + h * v / 20.];
        doc.event(action("mask-add"))?;
        doc.journal.state.layer_mut().locked = true;
        let original = doc.journal.state.layer().clone();
        let revision = doc.revision();
        let selected = doc.journal.state.selected;
        assert!(doc.can_undo());
        doc.event(quick_key("q"))?;
        assert!(!doc.can_undo());
        doc.event(quick_key("q"))?;
        assert!(doc.selection.is_none() && doc.stencil.is_none());
        doc.event(action("quick-mask"))?;
        assert!(doc.event(action("delete")).is_err());
        assert!(doc.event(field("opacity", "40")).is_err());
        doc.event(field("brush.radius", "2"))?;
        doc.event(pointer(Phase::Down, at(6., 10.)))?;
        doc.event(pointer(Phase::Move, at(12., 10.)))?;
        doc.event(pointer(Phase::Up, at(24., 10.)))?;
        let masked = |doc: &Photo| {
            !doc.quick
                .as_ref()
                .unwrap()
                .edits
                .state
                .contains([0, 0], 16, 10)
        };
        assert!(masked(&doc));
        doc.view(SIZE)?;
        let overlay = doc
            .quick
            .as_ref()
            .unwrap()
            .edits
            .state
            .overlay
            .as_ref()
            .unwrap();
        assert!(overlay[(16, 10)][3] > 0);
        assert_eq!(overlay[(0, 0)][3], 0);
        doc.event(Event::Undo)?;
        assert!(!masked(&doc));
        assert!(!doc.can_undo() && doc.can_redo());
        doc.event(Event::Redo)?;
        assert!(masked(&doc));
        doc.event(quick_key("e"))?;
        doc.event(pointer(Phase::Down, at(16., 10.)))?;
        doc.event(pointer(Phase::Up, at(16., 10.)))?;
        assert!(!masked(&doc));
        let out = dir.path().join("clean.png");
        doc.write(&out, "png")?;
        assert_eq!(image::open(&out)?.to_rgba8(), *original.pixels);
        doc.event(quick_key("enter"))?;
        assert!(doc.quick.is_none() && doc.mask);
        let stencil = doc.stencil.as_ref().unwrap();
        assert!(stencil.contains([0, 0], 16, 10));
        assert!(!stencil.contains([0, 0], 8, 10));
        assert_eq!(doc.revision(), revision);
        assert_eq!(doc.journal.state.selected, selected);
        assert_eq!(doc.journal.state.layers.len(), 1);
        let layer = doc.journal.state.layer();
        assert!(Arc::ptr_eq(&original.pixels, &layer.pixels));
        assert!(Arc::ptr_eq(
            original.mask.as_ref().unwrap(),
            layer.mask.as_ref().unwrap()
        ));
        assert!(doc.can_undo());
        doc.view(SIZE)?;
        doc.event(action("select-copy"))?;
        let copy = &doc.journal.state.layer().pixels;
        assert_eq!(copy[(8, 10)][3], 0);
        assert_eq!(copy[(16, 10)][3], 255);
        Ok(())
    }

    #[test]
    fn quick_mask_cancel_restores_ellipse_and_inverted_mask_crops_tightly() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("selection.png");
        png(&path, 31, 19)?;
        let mut doc = Photo::open(Some(&path))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        let at = |u: f32, v: f32| [x + w * u / 31., y + h * v / 19.];
        doc.event(action("select-ellipse"))?;
        doc.event(pointer(Phase::Down, at(2., 2.)))?;
        doc.event(pointer(Phase::Up, at(14., 14.)))?;
        let path = doc.stencil.as_ref().unwrap().path.clone();
        doc.event(action("quick-mask"))?;
        let draft = &doc.quick.as_ref().unwrap().edits.state;
        assert!(draft.contains([0, 0], 8, 8));
        assert!(!draft.contains([0, 0], 2, 2));
        doc.event(action("quick-invert"))?;
        doc.event(quick_key("escape"))?;
        assert_eq!(doc.stencil.as_ref().unwrap().path, path);
        assert!(doc.tool == Tool::Ellipse);

        doc.event(action("deselect"))?;
        doc.event(action("quick-mask"))?;
        doc.event(action("quick-invert"))?;
        assert!(doc.event(action("quick-mask")).is_err());
        assert!(doc.quick.is_some());
        doc.event(action("erase"))?;
        doc.event(field("brush.radius", "2"))?;
        doc.event(pointer(Phase::Down, at(10., 8.)))?;
        doc.event(pointer(Phase::Up, at(10., 8.)))?;
        doc.event(action("quick-mask"))?;
        assert_eq!(doc.selection, Some([8, 6, 4, 4]));
        assert!(!doc.can_undo());
        doc.event(action("mask-selection"))?;
        let mask = doc.journal.state.layer().mask.as_ref().unwrap();
        assert_eq!(mask[(10, 8)][0], 255);
        assert_eq!(mask[(8, 6)][0], 0);
        assert_eq!(mask[(0, 0)][0], 0);
        Ok(())
    }

    #[test]
    fn precise_crop_resample_and_layer_filters() -> Result<()> {
        let dir = tempdir()?;
        let file = dir.path().join("cast.png");
        let mut pixels = RgbaImage::from_pixel(20, 16, Rgba([180, 90, 60, 255]));
        pixels[(6, 6)] = Rgba([42, 35, 26, 255]);
        pixels.save(&file)?;
        let mut doc = Photo::open(Some(&file))?;
        doc.event(action("panel.filters"))?;
        assert!(
            matches!(doc.view(SIZE)?.side.first(),Some(Control::Section(label)) if label=="레이어 필터")
        );
        doc.selection = Some([0, 0, 4, 4]);
        doc.event(action("auto-color"))?;
        assert_eq!(
            doc.journal.state.layer().pixels[(0, 0)],
            Rgba([110, 110, 110, 255])
        );
        assert_eq!(doc.journal.state.layer().pixels[(4, 4)], pixels[(4, 4)]);
        doc.event(Event::Undo)?;
        doc.event(field("sharp-amount", "150"))?;
        doc.event(action("sharpen"))?;
        assert!(doc.journal.state.layer().pixels[(6, 6)][0] < 42);
        doc.event(Event::Undo)?;
        doc.event(field("blur-radius", "5"))?;
        doc.event(action("blur"))?;
        assert!(doc.journal.state.layer().pixels[(6, 6)][0] > 42);
        doc.event(Event::Undo)?;
        doc.event(field("crop-x", "4"))?;
        assert!(doc.event(action("crop-coordinates")).is_err());
        doc.event(field("crop-w", "12"))?;
        doc.event(action("crop-coordinates"))?;
        assert_eq!(doc.journal.state.layer().offset, [-4, 0]);
        doc.event(field("resize-percent", "200"))?;
        doc.event(action("resample.nearest"))?;
        doc.event(action("resize"))?;
        let image = doc.journal.state.render(0, true)?;
        assert_eq!(image.dimensions(), (24, 32));
        assert_eq!(image[(5, 13)], pixels[(6, 6)]);
        Ok(())
    }
    #[test]
    fn border_cutout_and_background_are_independent_undo_steps() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("disc.png");
        let blue = Rgba([51, 105, 192, 255]);
        RgbaImage::from_fn(32, 24, |x, y| {
            if (8..24).contains(&x) && (5..19).contains(&y) && (x, y) != (12, 12) {
                Rgba([212, 47, 20, 255])
            } else {
                blue
            }
        })
        .save(&input)?;
        let mut doc = Photo::open(Some(&input))?;
        doc.event(action("remove-background"))?;
        doc.event(field("brush.color", "#eeddaa"))?;
        doc.event(action("background"))?;
        let output = doc.journal.state.render(0, false)?;
        assert_eq!(output[(0, 0)], Rgba([238, 221, 170, 255]));
        assert_eq!(output[(12, 12)], blue);
        doc.event(Event::Undo)?;
        assert_eq!(doc.journal.state.render(0, false)?[(0, 0)][3], 0);
        doc.event(Event::Undo)?;
        assert_eq!(doc.journal.state.render(0, false)?[(0, 0)], blue);
        Ok(())
    }

    #[test]
    fn ellipse_clips_brush_transform_and_persistent_soft_mask() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("ellipse.png");
        png(&path, 32, 24)?;
        let mut doc = Photo::open(Some(&path))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        let at = |u: f32, v: f32| [x + w * u / 32., y + h * v / 24.];
        let select = |doc: &mut Photo| -> Result<()> {
            doc.event(action("select-ellipse"))?;
            doc.event(pointer(Phase::Down, at(16., 16.)))?;
            doc.event(pointer(Phase::Up, at(4., 4.)))
        };
        select(&mut doc)?;
        let original = doc.journal.state.layer().pixels.clone();
        doc.event(action("brush"))?;
        doc.event(field("brush.radius", "24"))?;
        doc.event(field("brush.color", "#ff0000"))?;
        doc.event(pointer(Phase::Down, at(10., 10.)))?;
        doc.event(pointer(Phase::Up, at(10., 10.)))?;
        let red = Rgba([255, 0, 0, 255]);
        assert_eq!(doc.journal.state.layer().pixels[(4, 4)], original[(4, 4)]);
        assert_eq!(doc.journal.state.layer().pixels[(10, 10)], red);
        doc.event(action("transform"))?;
        doc.event(field("transform-x", "24"))?;
        doc.event(action("transform-apply"))?;
        let out = doc.journal.state.render(0, true)?;
        assert_eq!(out[(4, 4)], original[(4, 4)]);
        assert_eq!(out[(10, 10)][3], 0);
        assert_eq!(out[(24, 10)], red);
        assert_eq!(out[(18, 4)], original[(18, 4)]);
        doc.event(Event::Undo)?;
        select(&mut doc)?;
        doc.event(action("mask-selection"))?;
        doc.event(action("mask-invert"))?;
        let hard = doc.journal.state.layer().masked();
        assert_eq!(hard[(10, 10)][3], 0);
        assert_eq!(hard[(4, 4)][3], 255);
        doc.event(field("mask-radius", "1.5"))?;
        doc.event(action("mask-feather"))?;
        let soft = doc.journal.state.layer().masked();
        assert!((1..255).contains(&soft[(4, 10)][3]));
        let file = dir.path().join("soft.pcraft");
        doc.write(&file, "")?;
        assert_eq!(
            Photo::open(Some(&file))?.journal.state.layer().masked(),
            soft
        );
        doc.event(Event::Undo)?;
        assert_eq!(doc.journal.state.layer().masked(), hard);
        Ok(())
    }

    #[test]
    fn concave_lasso_blocks_bucket_shortcuts_and_copies_only_selected_pixels() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("u.png");
        let white = Rgba([255u8; 4]);
        let mut img = RgbaImage::from_pixel(24, 24, white);
        for x in 8..16 {
            img[(x, 16)] = Rgba([0, 0, 0, 255]);
        }
        for y in 16..24 {
            img[(12, y)] = Rgba([0, 0, 0, 255]);
        }
        img.save(&path)?;
        let mut doc = Photo::open(Some(&path))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        let at = |u: f32, v: f32| [x + w * u / 24., y + h * v / 24.];
        doc.event(action("lasso"))?;
        doc.event(pointer(Phase::Down, at(2., 2.)))?;
        for (u, v) in [
            (8., 2.),
            (8., 16.),
            (16., 16.),
            (16., 2.),
            (22., 2.),
            (22., 22.),
        ] {
            doc.event(pointer(Phase::Move, at(u, v)))?;
        }
        doc.event(pointer(Phase::Up, at(2., 22.)))?;
        doc.event(action("bucket"))?;
        doc.event(field("brush.color", "#ff0000"))?;
        doc.event(pointer(Phase::Down, at(5., 5.)))?;
        assert_eq!(
            doc.journal.state.layer().pixels[(5, 5)],
            Rgba([255, 0, 0, 255])
        );
        assert_eq!(doc.journal.state.layer().pixels[(18, 5)], white);
        doc.event(action("select-copy"))?;
        let layer = doc.journal.state.layer();
        let sample = |x: i32, y: i32| {
            layer.pixels[((x - layer.offset[0]) as u32, (y - layer.offset[1]) as u32)]
        };
        assert_eq!(sample(12, 5)[3], 0);
        assert_eq!(sample(18, 5), white);
        Ok(())
    }

    #[test]
    fn stretch_ignores_hidden_and_excluded_samples_and_preserves_alpha() {
        let mut img = RgbaImage::from_raw(
            4,
            1,
            vec![
                20, 40, 60, 128, 80, 60, 60, 255, 0, 255, 0, 0, 255, 0, 0, 255,
            ],
        )
        .unwrap();
        let mut tone = img.clone();
        selection::stretch(&mut tone, true, |x, _| x < 3);
        assert_eq!(tone[(0, 0)], Rgba([0, 0, 60, 128]));
        assert_eq!(tone[(1, 0)], Rgba([255, 255, 60, 255]));
        assert_eq!(tone[(2, 0)], img[(2, 0)]);
        assert_eq!(tone[(3, 0)], img[(3, 0)]);
        selection::stretch(&mut img, false, |x, _| x < 3);
        assert_eq!(img[(0, 0)], Rgba([0, 85, 170, 128]));
    }

    #[test]
    fn selection_clips_paint_and_transforms_without_touching_the_rest() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("input.png");
        png(&path, 40, 24)?;
        let mut doc = Photo::open(Some(&path))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        let at = |u: f32, v: f32| [x + w * u / 40., y + h * v / 24.];
        doc.event(action("select"))?;
        doc.event(pointer(Phase::Down, at(14., 12.)))?;
        doc.event(pointer(Phase::Up, at(4., 6.)))?;
        assert_eq!(doc.selection, Some([4, 6, 10, 6]));
        let original = doc.journal.state.layer().pixels.clone();
        doc.event(action("brush"))?;
        doc.event(field("brush.color", "#ff0000"))?;
        doc.event(pointer(Phase::Down, at(8., 9.)))?;
        doc.event(pointer(Phase::Up, at(8., 9.)))?;
        let changed = doc.journal.state.layer().pixels.clone();
        assert_eq!(changed[(4, 6)], Rgba([255, 0, 0, 255]));
        assert_eq!(changed[(3, 6)], original[(3, 6)]);
        doc.event(action("mask-add"))?;
        let revision = doc.revision();
        doc.event(action("transform"))?;
        doc.event(field("transform-angle", "31"))?;
        doc.view(SIZE)?;
        doc.event(action("transform-cancel"))?;
        assert_eq!(doc.revision(), revision);
        doc.event(action("transform"))?;
        doc.event(field("transform-angle", "90"))?;
        doc.event(field("transform-x", "25"))?;
        doc.event(action("transform-apply"))?;
        let layer = doc.journal.state.layer();
        assert_eq!(layer.bounds(), [22, 4, 6, 10]);
        assert_eq!(layer.mask.as_ref().unwrap().dimensions(), (6, 10));
        let output = doc.journal.state.render(0, true)?;
        assert_eq!(output[(6, 8)][3], 0);
        assert_eq!(output[(25, 8)], Rgba([255, 0, 0, 255]));
        assert_eq!(output[(3, 6)], original[(3, 6)]);
        let path = dir.path().join("selection.pcraft");
        doc.write(&path, "")?;
        assert_eq!(
            Photo::open(Some(&path))?.journal.state.render(0, true)?,
            output
        );
        doc.event(Event::Undo)?;
        assert_eq!(doc.revision(), revision);
        assert_eq!(doc.journal.state.layer().pixels, changed);
        Ok(())
    }

    #[test]
    fn one_undo_per_stroke_and_distinct_revision_after_branch() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("base.png");
        let original = png(&input, 120, 80)?;
        let mut photo = Photo::open(Some(&input))?;
        photo.view(SIZE)?;
        photo.event(action("new-layer"))?;
        photo.event(field("brush.color", "#fc4832"))?;
        photo.event(field("brush.radius", "5"))?;
        let revision = photo.revision();
        photo.event(pointer(Phase::Down, [160., 280.]))?;
        assert!(!photo.autosave(&dir.path().join("draft.pcraft"))?);
        photo.event(pointer(Phase::Move, [320., 280.]))?;
        photo.event(pointer(Phase::Up, [620., 280.]))?;
        let done = photo.revision();
        let output = photo.journal.state.render(0, false)?;
        assert_eq!(output[(60, 40)].0, [252, 72, 50, 255]);
        photo.event(Event::Undo)?;
        assert_eq!(photo.revision(), revision);
        assert_eq!(
            raster::encode(&photo.journal.state.render(0, false)?, "png", 90)?,
            original
        );
        photo.event(Event::Redo)?;
        assert_eq!(photo.revision(), done);
        assert_eq!(photo.journal.state.render(0, false)?, output);
        photo.event(Event::Undo)?;
        photo.event(action("fill"))?;
        assert!(!photo.can_redo() && photo.revision() > done);
        assert_eq!(fs::read(input)?, original);
        Ok(())
    }

    #[test]
    fn importing_a_stack_keeps_type_and_masks_and_undo_restores_target() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("base.png");
        png(&input, 96, 64)?;
        let mut original = Photo::open(Some(&input))?;
        original.paste("테스트")?;
        original.event(action("mask-add"))?;
        let stacked = dir.path().join("layers.pcraft");
        original.write(&stacked, "")?;
        let mut target = Photo::open(Some(&input))?;
        target.event(Event::Files("layers".into(), vec![stacked.clone()]))?;
        assert_eq!(target.journal.state.layers.len(), 3);
        assert_eq!(target.copy(false)?.as_deref(), Some("테스트"));
        assert!(target.journal.state.layer().mask.is_some());
        target.event(Event::Undo)?;
        assert_eq!(target.journal.state.layers.len(), 1);
        assert_eq!(target.revision(), 0);
        original.event(field("tone.exposure", "1.0"))?;
        original.write(&stacked, "")?;
        assert!(
            target
                .event(Event::Files("layers".into(), vec![stacked.clone()]))
                .is_err()
        );
        assert_eq!(target.revision(), 0);
        target.event(Event::Files("import".into(), vec![stacked]))?;
        assert_eq!(target.journal.state.layers.len(), 2);
        assert!(target.journal.state.layer().text.is_none());
        Ok(())
    }

    #[test]
    fn multilayer_mask_and_negative_tiles_roundtrip_without_flattening() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("photo.png");
        png(&input, 300, 274)?;
        let mut photo = Photo::open(Some(&input))?;
        photo.event(action("duplicate"))?;
        photo.event(field("x", "-43"))?;
        photo.event(field("y", "12"))?;
        photo.event(field("name", "밝은 부분"))?;
        photo.event(field("opacity", "55"))?;
        photo.event(action("blend.screen"))?;
        photo.event(action("mask-add"))?;
        photo.view(SIZE)?;
        photo.event(pointer(Phase::Down, [380., 280.]))?;
        photo.event(pointer(Phase::Up, [380., 280.]))?;
        photo.event(field("tone.highlights", "-35"))?;
        let original = photo.journal.state.render(0, false)?;
        let project = dir.path().join("test.pcraft");
        photo.write(&project, "")?;
        let mut copy = Photo::open(Some(&project))?;
        assert!(copy.can_replace_source());
        assert_eq!(copy.journal.state.layers.len(), 2);
        let layer = copy.journal.state.layer();
        assert_eq!(layer.offset, [-43, 12]);
        assert_eq!(layer.name, "밝은 부분");
        assert_eq!(layer.blend, Blend::Screen);
        assert!(layer.mask == photo.journal.state.layer().mask);
        assert_eq!(copy.journal.state.tone.highlights, -35.);
        assert!(copy.journal.state.render(0, false)? == original);
        copy.event(action("mask-remove"))?;
        assert!(copy.journal.state.render(0, false)? != original);
        copy.event(action("rotate"))?;
        assert_eq!(copy.journal.state.width, 274);
        copy.event(field("width", "137"))?;
        copy.event(action("resize"))?;
        assert_eq!(
            copy.journal.state.render(0, false)?.dimensions(),
            (137, 150)
        );
        Ok(())
    }

    #[test]
    fn export_reopens_layered_psd_ora_and_lossless_rasters() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("source.png");
        png(&input, 64, 48)?;
        let mut photo = Photo::open(Some(&input))?;
        photo.event(action("duplicate"))?;
        photo.event(field("name", "사본 & <1>"))?;
        photo.event(action("blend.multiply"))?;
        photo.event(action("mask-add"))?;
        photo.view(SIZE)?;
        photo.event(pointer(Phase::Down, [380., 280.]))?;
        photo.event(pointer(Phase::Up, [380., 280.]))?;
        let merged = photo.journal.state.render(0, false)?;
        for fmt in ["psd", "ora", "png", "qoi", "jxl", "webp", "tiff", "bmp"] {
            let out = dir.path().join(format!("export.{fmt}"));
            photo
                .write(&out, fmt)
                .with_context(|| format!("{fmt} export"))?;
            let opened = Photo::open(Some(&out)).with_context(|| format!("{fmt} import"))?;
            if matches!(fmt, "psd" | "ora") {
                assert_eq!(opened.journal.state.layers.len(), 2);
                assert_eq!(opened.journal.state.layer().name, "사본 & <1>");
            }
            assert!(
                opened.journal.state.render(0, false)? == merged,
                "{fmt} pixels differ"
            );
        }
        Ok(())
    }

    #[test]
    fn reads_krita_tiles_as_editable_pixels() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("test.kra");
        let mut writer = archive::Writer::create(&path)?;
        writer.put("mimetype", b"application/x-krita", false)?;
        writer.put("maindoc.xml",br#"<DOC><IMAGE width="2" height="1" name="Test" colorspacename="RGBA"><layers><layer name="ink" filename="layer1" colorspacename="RGBA" nodetype="paintlayer"/></layers></IMAGE></DOC>"#,true)?;
        let mut data =
            b"VERSION 2\nTILEWIDTH 2\nTILEHEIGHT 1\nPIXELSIZE 4\nDATA 1\n0,0,LZF,9\n".to_vec();
        data.extend([0, 0, 0, 255, 255, 0, 255, 0, 255]);
        writer.put("Test/layers/layer1", &data, true)?;
        writer.finish()?;
        let doc = Photo::open(Some(&path))?;
        assert_eq!(doc.journal.state.layer().name, "ink");
        assert_eq!(
            doc.journal.state.layer().pixels.as_raw(),
            &[255, 0, 0, 255, 0, 255, 0, 255]
        );
        Ok(())
    }

    #[test]
    fn fill_stays_in_connected_area_and_blends_over_clear() {
        let mut img = RgbaImage::new(7, 5);
        for y in 0..5 {
            img[(3, y)] = Rgba([255; 4]);
        }
        fill(&mut img, [1., 2.], 0xff00ee);
        assert_eq!(img[(2, 4)].0, [255, 0, 238, 255]);
        assert_eq!(img[(5, 4)].0, [0; 4]);
        let mut dest = [0; 4];
        Blend::Multiply.over(&mut dest, &[25, 64, 128, 200], 128);
        assert_eq!(dest, [25, 64, 128, 100]);
    }
}

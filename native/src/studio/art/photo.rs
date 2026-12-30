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
mod text;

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
    fn resize(&mut self, width: u32, height: u32) -> Result<()> {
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
                *image = Arc::new(ops::resize(&**image, w, h, ops::FilterType::Lanczos3));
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
    Pan,
    Line,
    Rectangle,
    Oval,
    Fill,
}

impl Tool {
    const TOOLS: [(Self, &'static str, &'static str); 10] = [
        (Self::Brush, "brush", "브러시"),
        (Self::Erase, "erase", "지우개"),
        (Self::Pick, "pick", "스포이트"),
        (Self::Fill, "bucket", "페인트 통"),
        (Self::Line, "line", "직선"),
        (Self::Rectangle, "box", "사각형"),
        (Self::Oval, "oval", "타원"),
        (Self::Move, "move", "레이어 이동"),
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
}
struct Preview {
    revision: u64,
    edge: u32,
    before: bool,
    image: Image,
}
pub(super) struct Photo {
    journal: Journal<Paper>,
    brush: Brush,
    tool: Tool,
    drag: Option<Drag>,
    rect: Rect,
    bounds: Rect,
    viewport: Viewport,
    mask: bool,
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
            journal: Journal::new(paper),
            brush: Brush::default(),
            tool: Tool::Brush,
            drag: None,
            rect: [0.; 4],
            bounds: [0.; 4],
            viewport: Viewport::default(),
            mask: false,
            before: false,
            preview: None,
            lock_aspect: true,
            resize,
            cursor: None,
            focus_text: false,
        })
    }
    fn reset(&mut self) {
        self.before = false;
        self.mask = false;
        self.drag = None;
        self.resize = [self.journal.state.width, self.journal.state.height];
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
        let image = Arc::new(self.journal.state.render(edge, self.before)?);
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
            "mask-edit" => {
                ensure!(paper.layer().mask.is_some(), "마스크를 먼저 추가하세요.");
                self.mask ^= true;
                return Ok(());
            }
            "mask-add" => {
                ensure!(paper.layer().mask.is_none(), "이미 마스크가 있습니다.");
                next.layer().editable()?;
                let image = &next.layer().pixels;
                ensure!(
                    paper.cost() + image.len() <= MAX_STORAGE,
                    "레이어 용량 한도를 초과합니다."
                );
                cost = image.len();
                next.layer_mut().mask = Some(Arc::new(RgbaImage::from_pixel(
                    image.width(),
                    image.height(),
                    Rgba([255; 4]),
                )));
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
            "rotate" | "mirror" => {
                cost = next.cost();
                next.rotate(id == "mirror");
                reset = true;
            }
            "resize" => {
                if self.resize == [next.width, next.height] {
                    return Ok(());
                }
                cost = next.cost();
                next.resize(self.resize[0], self.resize[1])?;
                reset = true;
            }
            "fill" | "clear" | "invert" | "blur" | "sharpen" => {
                next.layer().paintable(self.mask)?;
                let pixels = next.layer_mut().image_mut(self.mask)?;
                cost = pixels.len();
                match id {
                    "invert" => ops::invert(pixels),
                    "clear" => pixels.fill(if self.mask { 255 } else { 0 }),
                    "blur" => *pixels = ops::blur(pixels, 2.),
                    "sharpen" => *pixels = ops::unsharpen(pixels, 1.5, 4),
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
        let start = self.local(from);
        let end = self.local(to);
        let layer = self.journal.state.layer();
        layer.paintable(self.mask)?;
        let cost = layer.pixels.len();
        if first {
            self.journal.begin(cost);
        } else {
            self.journal.touch();
        }
        let mask = self.mask;
        let pixels = self.journal.state.layer_mut().image_mut(mask)?;
        let mut brush = self.brush;
        let erase = tool == Tool::Erase;
        if mask {
            brush.color = if erase { 0xffffff } else { 0 };
        }
        match tool {
            Tool::Rectangle | Tool::Oval | Tool::Line => {
                let points = shape(tool, start, end);
                for pair in points.windows(2) {
                    brush.line(pixels, pair[0], pair[1], false);
                }
            }
            Tool::Fill => fill(pixels, end, brush.color),
            _ if first => brush.stamp(pixels, start, erase && !mask),
            _ => brush.line(pixels, start, end, erase && !mask),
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
                } else if p.alt {
                    Tool::Pick
                } else {
                    self.tool
                };
                if tool != Tool::Pan && !inside(p.at, self.rect) {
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
                if !matches!(tool, Tool::Pan | Tool::Crop) {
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
        Tool::Oval => (0..=96)
            .map(|i| {
                let angle = i as f32 * std::f32::consts::TAU / 96.;
                [
                    (a[0] + b[0] + (b[0] - a[0]) * angle.cos()) * 0.5,
                    (a[1] + b[1] + (b[1] - a[1]) * angle.sin()) * 0.5,
                ]
            })
            .collect(),
        Tool::Rectangle | Tool::Crop => vec![a, [b[0], a[1]], b, [a[0], b[1]], a],
        _ => vec![a, b],
    }
}

/// Scanline fill avoids recursion and stores spans instead of all visited pixels.
fn fill(img: &mut RgbaImage, at: Point, color: Color) {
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
        if img[(x, y)] != old {
            continue;
        }
        while x > 0 && img[(x - 1, y)] == old {
            x -= 1;
        }
        let mut spans = [false, false];
        while x < img.width() && img[(x, y)] == old {
            img[(x, y)] = new;
            for (i, row) in [y.wrapping_sub(1), y + 1].into_iter().enumerate() {
                let same = row < img.height() && img[(x, row)] == old;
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
        !self.journal.past.is_empty()
    }
    fn can_redo(&self) -> bool {
        !self.journal.future.is_empty()
    }
    fn take_focus(&mut self) -> Option<String> {
        (std::mem::take(&mut self.focus_text) && self.journal.state.layer().text.is_some())
            .then(|| "text.value".into())
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.drag.is_some() {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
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
        if text.is_empty() {
            return Ok(());
        }
        ensure!(text.len() <= 4096, "문자는 4KB까지 붙여넣을 수 있습니다.");
        self.insert_text(text)
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Undo | Event::Redo => {
                self.journal.restore(matches!(event, Event::Redo));
                self.reset();
            }
            Event::Action(id) => self.action(&id)?,
            Event::Value(key, v) => self.field(&key, &v)?,
            Event::Files(id, paths) => self.import(&id, paths)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(key) if !key.ctrl && !key.alt => match key.key.as_str() {
                "b" => self.action("brush")?,
                "e" => self.action("erase")?,
                "i" => self.action("pick")?,
                "c" => self.action("crop")?,
                "v" => self.action("move")?,
                "g" => self.action("bucket")?,
                "h" => self.action("pan")?,
                "t" => self.action("new-text")?,
                "0" => self.action("fit")?,
                "[" => self.brush.radius = (self.brush.radius / 1.2).max(1.),
                "]" => self.brush.radius = (self.brush.radius * 1.2).min(512.),
                "escape" => {
                    self.drag = None;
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
        let paper = &self.journal.state;
        let layer = paper.layer();
        self.rect = self.viewport.rect(self.bounds, paper.width, paper.height);
        let [x, y, w, h] = self.rect;
        let scene = &mut view.scene;
        scene.rect([x + 3., y + 5., w, h], 0x16191d);
        scene.rect(self.rect, 0xc3c6cb);
        scene.image(self.rect, pixels);
        let zoom = w / paper.width as f32;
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
                Tool::Line | Tool::Rectangle | Tool::Oval | Tool::Crop
            )
        {
            let crop = drag.tool == Tool::Crop;
            let line = if crop {
                1.5
            } else {
                (2. * self.brush.radius * zoom).max(1.)
            };
            scene.path(
                shape(drag.tool, drag.start, drag.last),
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
        scene.rect([12., 12., 23., 23.], self.brush.color);
        scene.outline([12., 12., 23., 23.], 1., INK);
        if self.before {
            scene.text([42., 14.], "보정 전", 14., INK);
        }
        view.toolbar
            .push(Control::files("import", "합성 이미지로 가져오기", true));
        for (tool, key, name) in Tool::TOOLS {
            view.toolbar
                .push(Control::choice(key, name, self.tool == tool));
        }
        view.toolbar.extend([
            Control::button("new-text", "문자"),
            Control::button("fit", "화면 맞춤"),
            Control::button("actual", "100%"),
            Control::choice("compare", "보정 전", self.before),
            Control::button("rotate", "90° 회전"),
            Control::button("mirror", "좌우 반전"),
        ]);
        let side = &mut view.side;
        if let Some(note) = &paper.warning {
            side.push(Control::note(note));
        }
        if let Some(text) = &layer.text {
            text.controls(side);
        }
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
            ("merge", "아래와 병합"),
            ("delete", "레이어 삭제"),
            ("fill", "전체 채우기"),
            ("clear", "전체 지우기"),
            ("invert", "색 반전"),
            ("blur", "흐리게"),
            ("sharpen", "선명하게"),
            ("flatten", "모두 병합"),
        ] {
            side.push(Control::button(id, title));
        }
        side.push(Control::section("레이어 마스크"));
        if layer.mask.is_some() {
            side.push(Control::choice("mask-edit", "마스크 편집", self.mask));
            side.push(Control::note("브러시로 가리고 지우개로 다시 표시합니다."));
            side.push(Control::button("mask-apply", "마스크 적용"));
            side.push(Control::button("mask-remove", "마스크 제거"));
        } else {
            side.push(Control::button("mask-add", "마스크 추가"));
        }
        layer.blend.controls(side);
        side.push(Control::section("이미지 크기"));
        side.push(Control::field("width", "너비 px", self.resize[0]));
        side.push(Control::field("height", "높이 px", self.resize[1]));
        side.push(Control::choice("aspect", "비율 유지", self.lock_aspect));
        side.push(Control::button("resize", "크기 적용"));
        paper.tone.controls(side);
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

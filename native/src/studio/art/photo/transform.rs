//! Selections are in canvas coordinates, while brush clips address layer pixels.
//! Keep the source immutable until Apply, including across repeated handle drags.
use super::*;

pub(super) type Region = [u32; 4];

pub(super) fn region(layer: &Layer, selection: Option<Region>) -> Result<Region> {
    let [ox, oy, w, h] = layer.bounds();
    let Some([x, y, width, height]) = selection else {
        return Ok([0, 0, w as u32, h as u32]);
    };
    let (x, y) = (x as i32 - ox, y as i32 - oy);
    let (r, b) = ((x + width as i32).min(w), (y + height as i32).min(h));
    let (x, y) = (x.max(0), y.max(0));
    ensure!(x < r && y < b, "선택 영역이 레이어 밖에 있습니다.");
    Ok([x as u32, y as u32, (r - x) as u32, (b - y) as u32])
}

pub(super) fn extract(
    layer: &Layer,
    selection: Region,
    stencil: Option<&Stencil>,
) -> Result<Layer> {
    let [x, y, w, h] = region(layer, Some(selection))?;
    let crop = |img: &Image| Arc::new(ops::crop_imm(&**img, x, y, w, h).to_image());
    let mut output = layer.clone();
    output.text = None;
    output.name.push_str(" 선택 영역");
    output.locked = false;
    output.pixels = crop(&layer.pixels);
    output.mask = layer.mask.as_ref().map(crop);
    output.offset[0] += x as i32;
    output.offset[1] += y as i32;
    if let Some(s) = stencil {
        for (x, y, p) in Arc::make_mut(&mut output.pixels).enumerate_pixels_mut() {
            if !s.contains(output.offset, x, y) {
                *p = Rgba([0; 4]);
            }
        }
    }
    Ok(output)
}

#[derive(Clone, Copy)]
pub(super) struct Transform {
    center: Point,
    size: Point,
    angle: f32,
    handle: Option<usize>,
}

fn rotate([x, y]: Point, (sin, cos): (f32, f32)) -> Point {
    [cos * x - sin * y, sin * x + cos * y]
}

impl Transform {
    pub(super) fn new(layer: &Layer, selection: Option<Region>) -> Result<Self> {
        layer.editable()?;
        if selection.is_some() {
            layer.paintable(false)?;
        }
        let [x, y, w, h] = region(layer, selection)?;
        let [ox, oy] = layer.offset;
        Ok(Self {
            center: [
                ox as f32 + x as f32 + w as f32 * 0.5,
                oy as f32 + y as f32 + h as f32 * 0.5,
            ],
            size: [w as f32, h as f32],
            angle: 0.,
            handle: None,
        })
    }
    pub(super) fn field(&mut self, key: &str, value: &str) -> Result<()> {
        match key {
            "transform-angle" => self.angle = number(value, -360., 360.)?,
            "transform-w" | "transform-h" => {
                self.size[usize::from(key == "transform-h")] = integer(value, 1, 32768)? as f32
            }
            "transform-x" | "transform-y" => {
                self.center[usize::from(key == "transform-y")] = number(value, -1e6, 1e6)?
            }
            _ => bail!("변형 항목을 확인하세요."),
        }
        Ok(())
    }
    pub(super) fn controls(&self, side: &mut Vec<Control>) {
        side.extend([
            Control::section("자유 변형"),
            Control::note("가운데를 끌어 이동 · 모서리로 크기 변경 · 위 점으로 회전"),
            Control::field("transform-w", "너비 px", self.size[0]),
            Control::field("transform-h", "높이 px", self.size[1]),
            Control::field("transform-angle", "회전 °", self.angle),
            Control::field("transform-x", "중심 X", self.center[0]),
            Control::field("transform-y", "중심 Y", self.center[1]),
            Control::button("transform-apply", "변형 적용"),
            Control::button("transform-cancel", "변형 취소"),
        ]);
    }
    fn handles(&self, zoom: f32) -> [Point; 5] {
        let [x, y] = self.size.map(|v| v * 0.5);
        [[-x, -y], [x, -y], [x, y], [-x, y], [0., -y - 17. / zoom]].map(|p| {
            let delta = rotate(p, self.angle.to_radians().sin_cos());
            [self.center[0] + delta[0], self.center[1] + delta[1]]
        })
    }
    pub(super) fn draw(&self, scene: &mut Scene, zoom: f32, origin: Point) {
        let [a, b, c, d, r] = self
            .handles(zoom)
            .map(|[x, y]| [origin[0] + x * zoom, origin[1] + y * zoom]);
        scene.path(vec![a, b, c, d, a], 2., ACCENT);
        scene.line([(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.], r, 1., ACCENT);
        for p in [a, b, c, d, r] {
            scene.circle(p, 5., 0x17232a);
            scene.circle(p, 3.5, ACCENT);
        }
    }
    pub(super) fn start(&mut self, at: Point, zoom: f32) {
        let distance = |p: Point| (at[0] - p[0]).hypot(at[1] - p[1]) * zoom;
        self.handle = self.handles(zoom).iter().position(|p| distance(*p) < 10.);
    }
    pub(super) fn drag(&mut self, at: Point, last: Point) {
        let [dx, dy] = [at[0] - self.center[0], at[1] - self.center[1]];
        match self.handle {
            Some(4) => self.angle = (dx.atan2(-dy).to_degrees() * 10.).round() / 10.,
            Some(_) => {
                self.size = rotate([dx, dy], (-self.angle).to_radians().sin_cos())
                    .map(|v| (2. * v.abs()).round().clamp(1., 32768.))
            }
            None => {
                for i in 0..2 {
                    self.center[i] = (self.center[i] + at[i] - last[i]).clamp(-1e6, 1e6);
                }
            }
        }
    }
    fn output(&self) -> [u32; 2] {
        let (s, c) = self.angle.to_radians().sin_cos();
        let [w, h] = self.size;
        [w * c.abs() + h * s.abs(), h * c.abs() + w * s.abs()]
            .map(|v| (v - 0.005).ceil().max(1.) as u32)
    }
    pub(super) fn small(&self) -> bool {
        let [w, h] = self.output();
        w as u64 * h as u64 <= 2 * MIB as u64
    }
    fn resample(&self, src: &RgbaImage) -> RgbaImage {
        let [w, h] = self.output();
        let inverse = (-self.angle).to_radians().sin_cos();
        let (sw, sh) = (src.width() as f32, src.height() as f32);
        RgbaImage::from_fn(w, h, |x, y| {
            let [u, v] = rotate(
                [
                    x as f32 + 0.5 - w as f32 * 0.5,
                    y as f32 + 0.5 - h as f32 * 0.5,
                ],
                inverse,
            );
            let (u, v) = (u / self.size[0] + 0.5, v / self.size[1] + 0.5);
            if !(0.0..1.).contains(&u) || !(0.0..1.).contains(&v) {
                return Rgba([0; 4]);
            }
            let (u, v) = (
                (u * sw - 0.5).clamp(0., sw - 1.),
                (v * sh - 0.5).clamp(0., sh - 1.),
            );
            let (i, j) = (u as u32, v as u32);
            let (a, b) = (u.fract(), v.fract());
            let mut sums = [0f32; 4];
            for (x, wx) in [(i, 1. - a), ((i + 1).min(src.width() - 1), a)] {
                for (y, wy) in [(j, 1. - b), ((j + 1).min(src.height() - 1), b)] {
                    let p = src[(x, y)];
                    let alpha = wx * wy * p[3] as f32;
                    for k in 0..3 {
                        sums[k] += p[k] as f32 * alpha;
                    }
                    sums[3] += alpha;
                }
            }
            let alpha = sums[3];
            if alpha > 0. {
                for c in &mut sums[..3] {
                    *c /= alpha;
                }
            }
            Rgba(sums.map(|value| value.round() as u8))
        })
    }
    pub(super) fn apply(
        &self,
        paper: &Paper,
        selection: Option<Region>,
        stencil: Option<&Stencil>,
    ) -> Result<Paper> {
        let [w, h] = self.output();
        raster::dimensions(w, h)?;
        let src = paper.layer();
        let remaining = paper.cost() - if selection.is_none() { src.cost() } else { 0 };
        ensure!(
            remaining + w as usize * h as usize * 4 * (1 + usize::from(src.mask.is_some()))
                <= MAX_STORAGE,
            "레이어 용량 한도를 초과합니다."
        );
        let mut next = paper.clone();
        if let Some(rect) = selection {
            let [x, y, w, h] = region(src, selection)?;
            let layer = extract(src, rect, stencil)?;
            let pixels = next.layer_mut().image_mut(false)?;
            for v in y..y + h {
                for u in x..x + w {
                    if stencil.is_none_or(|s| s.contains(src.offset, u, v)) {
                        pixels[(u, v)] = Rgba([0; 4]);
                    }
                }
            }
            next.add(layer)?;
        }
        let layer = next.layer_mut();
        if let Some(text) = &mut layer.text {
            ensure!(
                self.angle % 90. == 0.,
                "문자는 90° 단위로 회전하거나 먼저 픽셀로 변환하세요."
            );
            let [mut a, mut b] = self.size.map(|n| n as i32);
            text.scale(
                a as f64 / layer.pixels.width() as f64,
                b as f64 / layer.pixels.height() as f64,
            );
            for _ in 0..self.angle.rem_euclid(360.) as u32 / 90 {
                text.transform(false, a, b);
                std::mem::swap(&mut a, &mut b);
            }
        }
        layer.offset = [
            (self.center[0] - w as f32 / 2.).round() as i32,
            (self.center[1] - h as f32 / 2.).round() as i32,
        ];
        if self.angle != 0. || layer.pixels.dimensions() != (w, h) {
            for plane in std::iter::once(&mut layer.pixels).chain(layer.mask.iter_mut()) {
                *plane = Arc::new(self.resample(plane));
            }
        }
        next.validate()?;
        Ok(next)
    }
}

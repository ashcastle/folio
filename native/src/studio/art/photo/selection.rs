use super::*;

// Canvas-space path for display, pixel-centre coverage for all edits.
#[derive(Clone)]
pub(super) struct Stencil {
    pub path: Vec<Point>,
    bounds: Region,
    bits: Vec<u64>,
    pub overlay: Option<Image>,
}

impl Stencil {
    pub fn contains(&self, [ox, oy]: [i32; 2], x: u32, y: u32) -> bool {
        let [l, t, w, h] = self.bounds;
        let (u, v) = (
            (ox + x as i32 - l as i32) as u32,
            (oy + y as i32 - t as i32) as u32,
        );
        if u >= w || v >= h {
            return false;
        }
        let i = v * w + u;
        self.bits[i as usize / 64] & (1 << (i % 64)) != 0
    }

    pub fn new(bounds: Region, path: Vec<Point>, ellipse: bool) -> Result<Self> {
        let [l, t, w, h] = bounds;
        let mut bits = vec![0u64; (w as usize * h as usize).div_ceil(64)];
        let mut cuts = Vec::new();
        for row in 0..h {
            let y = row as f32 + 0.5;
            cuts.clear();
            if ellipse {
                let r = w as f32 * 0.5;
                let dx = r * (1. - (2. * y / h as f32 - 1.).powi(2)).sqrt();
                cuts.extend([r - dx, r + dx]);
            } else {
                let y = y + t as f32;
                for edge in path.windows(2) {
                    let [[a, b], [c, d]] = [edge[0], edge[1]];
                    if (b > y) != (d > y) {
                        cuts.push(a + (y - b) * (c - a) / (d - b) - l as f32);
                    }
                }
                cuts.sort_unstable_by(f32::total_cmp);
            }
            let pixel = |x: f32| ((x - 0.5).ceil() as u32).min(w);
            for pair in cuts.as_chunks::<2>().0 {
                for x in pixel(pair[0])..pixel(pair[1]) {
                    let i = row * w + x;
                    bits[i as usize / 64] |= 1 << (i % 64);
                }
            }
        }
        ensure!(bits.iter().any(|&n| n != 0), "선택한 픽셀이 없습니다.");
        Ok(Self {
            path,
            bounds,
            bits,
            overlay: None,
        })
    }

    /// Quick Mask works in canvas coordinates, including pixels outside the
    /// selected layer. The original selection stays intact until Apply.
    pub fn canvas(w: u32, h: u32, selection: Option<Region>, stencil: Option<&Self>) -> Self {
        let mut draft = Self {
            path: vec![],
            bounds: [0, 0, w, h],
            bits: vec![0; (w as usize * h as usize).div_ceil(64)],
            overlay: None,
        };
        if let Some([x, y, width, height]) = selection {
            for v in y..y.saturating_add(height).min(h) {
                for u in x..x.saturating_add(width).min(w) {
                    if stencil.is_none_or(|s| s.contains([0, 0], u, v)) {
                        draft.set(v * w + u, true);
                    }
                }
            }
        } else {
            draft.invert();
        }
        draft
    }

    pub fn cost(&self) -> usize {
        self.bits.len() * size_of::<u64>()
    }

    pub fn invert(&mut self) {
        for word in &mut self.bits {
            *word = !*word;
        }
    }

    fn set(&mut self, index: u32, selected: bool) {
        let word = &mut self.bits[index as usize / 64];
        let bit = 1 << (index % 64);
        if selected {
            *word |= bit;
        } else {
            *word &= !bit;
        }
    }

    // Test distance to the whole segment, avoiding gaps between pointer events.
    pub fn stroke(&mut self, a: Point, b: Point, radius: f32, selected: bool) {
        let [_, _, width, height] = self.bounds;
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let length2 = (dx * dx + dy * dy).max(f32::EPSILON);
        let l = (a[0].min(b[0]) - radius) as u32;
        let t = (a[1].min(b[1]) - radius) as u32;
        let r = ((a[0].max(b[0]) + radius).ceil() as u32).min(width);
        let bottom = ((a[1].max(b[1]) + radius).ceil() as u32).min(height);
        for y in t..bottom {
            for x in l..r {
                let u = x as f32 + 0.5 - a[0];
                let v = y as f32 + 0.5 - a[1];
                let f = ((u * dx + v * dy) / length2).clamp(0., 1.);
                if (u - f * dx).powi(2) + (v - f * dy).powi(2) <= radius * radius {
                    self.set(y * width + x, selected);
                }
            }
        }
    }

    pub fn extent(&self) -> Option<Region> {
        let [_, _, w, h] = self.bounds;
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        for y in 0..h {
            let selected = |x: &u32| self.contains([0, 0], *x, y);
            if let Some(left) = (0..w).find(selected) {
                let right = (left..w).rfind(selected).unwrap_or(left);
                l = l.min(left);
                t = t.min(y);
                r = r.max(right + 1);
                b = y + 1;
            }
        }
        (r > l).then(|| [l, t, r - l, b - t])
    }

    /// Only generate a screen-resolution overlay. Disjoint islands and holes
    /// stay visible after applying, without tracing millions of path segments.
    pub fn display(&mut self, (w, h): (u32, u32), editing: bool) -> Image {
        if let Some(cache) = &self.overlay
            && cache.dimensions() == (w, h)
        {
            return cache.clone();
        }
        let [_, _, width, height] = self.bounds;
        let selected = |x: u32, y: u32| {
            self.contains(
                [0, 0],
                (2 * x + 1) * width / (2 * w),
                (2 * y + 1) * height / (2 * h),
            )
        };
        let image = Arc::new(RgbaImage::from_fn(w, h, |x, y| {
            let inside = selected(x, y);
            if editing && !inside {
                Rgba([245, 30, 56, 118])
            } else if !editing
                && inside
                && (x == 0
                    || y == 0
                    || x + 1 == w
                    || y + 1 == h
                    || !selected(x - 1, y)
                    || !selected(x + 1, y)
                    || !selected(x, y - 1)
                    || !selected(x, y + 1))
            {
                let value = if (x + y) % 8 < 4 { 255 } else { 0 };
                Rgba([value, value, value, 255])
            } else {
                Rgba([0; 4])
            }
        }));
        self.overlay = Some(image.clone());
        image
    }
}

pub(super) fn stretch(image: &mut RgbaImage, separate: bool, selected: impl Fn(u32, u32) -> bool) {
    let (mut low, mut high) = ([255u8; 3], [0u8; 3]);
    for (x, y, p) in image.enumerate_pixels() {
        if p[3] == 0 || !selected(x, y) {
            continue;
        }
        for c in 0..3 {
            let i = if separate { c } else { 0 };
            low[i] = low[i].min(p[c]);
            high[i] = high[i].max(p[c]);
        }
    }
    for (x, y, p) in image.enumerate_pixels_mut() {
        if p[3] == 0 || !selected(x, y) {
            continue;
        }
        for c in 0..3 {
            let i = if separate { c } else { 0 };
            if high[i] > low[i] {
                let range = (high[i] - low[i]) as u16;
                p[c] = (((p[c] - low[i]) as u16 * 255 + range / 2) / range) as u8;
            }
        }
    }
}

pub(super) fn blur(image: &RgbaImage, radius: f32) -> RgbaImage {
    if radius <= 4. {
        ops::blur(image, radius)
    } else {
        ops::fast_blur(image, radius)
    }
}

// Gray-world white balance. Weight by coverage and do not sample outside
// the active lasso, even though its bounding box is rectangular.
pub(super) fn neutralize(image: &mut RgbaImage, selected: impl Fn(u32, u32) -> bool) -> Result<()> {
    let mut sum = [0f64; 3];
    for (x, y, p) in image.enumerate_pixels() {
        if selected(x, y) {
            for c in 0..3 {
                sum[c] += f64::from(p[c]) * f64::from(p[3]);
            }
        }
    }
    ensure!(
        sum.iter().all(|&n| n > 0.),
        "색상 정보가 있는 영역을 선택하세요."
    );
    let mean = sum.iter().sum::<f64>() / 3.;
    let gain = sum.map(|s| (mean / s).clamp(0.25, 4.));
    for p in image.pixels_mut().filter(|p| p[3] > 0) {
        for c in 0..3 {
            p[c] = (f64::from(p[c]) * gain[c]).round() as u8;
        }
    }
    Ok(())
}

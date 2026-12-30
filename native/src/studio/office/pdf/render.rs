//! Raster cache in device pixels, selection in page-view points. Tiled at
//! high magnification so panning never allocates a giant off-screen page.
use super::*;
use image::RgbaImage;
use pdfcraft_render::{Tile, device_pixels};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const TILE: u32 = 1024;
const MAX_CACHED: usize = 64 << 20;
const MAX_HITS: usize = 20_000;

#[derive(Clone, Copy)]
pub(super) struct Viewport {
    pub size: Size,
    pub zoom: f32,
    pub rect: Rect,
    pub limit: Point,
}
impl Default for Viewport {
    fn default() -> Self {
        Self {
            size: Size {
                w: 800.,
                h: 600.,
                scale: 1.,
            },
            zoom: 1.,
            rect: [0.; 4],
            limit: [0.; 2],
        }
    }
}

impl Viewport {
    pub fn screen(self, [x, y]: Point) -> Point {
        [self.rect[0] + x * self.zoom, self.rect[1] + y * self.zoom]
    }
    pub fn page(self, [x, y]: Point) -> Point {
        [
            (x - self.rect[0]) / self.zoom,
            (y - self.rect[1]) / self.zoom,
        ]
    }
    pub fn bounds(self, [a, b, c, d]: Rect) -> Rect {
        let [x, y] = self.screen([a, b]);
        [x, y, (c - a) * self.zoom, (d - b) * self.zoom]
    }
    pub fn visible(self, [x, y, w, h]: Rect) -> bool {
        x < self.size.w && y < self.size.h && x + w >= 0. && y + h >= 0.
    }
}
pub(super) fn box_of([a, b]: Point, [c, d]: Point) -> Rect {
    [a.min(c), b.min(d), a.max(c), b.max(d)]
}
pub(super) fn hit([a, b, c, d]: Rect, [x, y]: Point) -> bool {
    x >= a && x <= c && y >= b && y <= d
}

#[derive(Default)]
pub(super) struct Cache {
    renderer: Option<PageRenderer>,
    images: VecDeque<(RenderRequest, Arc<RgbaImage>)>,
    bytes: usize,
    text: VecDeque<(usize, Arc<PageText>)>,
}

impl Search {
    pub(super) fn restart(&mut self) {
        self.hits.clear();
        self.current = None;
        self.scan = (!self.query.trim().is_empty()).then_some(0);
        self.skipped = 0;
    }
}

impl Pdf {
    pub(super) fn layout(&mut self) {
        let Size { w, h, .. } = self.viewport.size;
        let area = [(w - 2. * MARGIN).max(1.), (h - 2. * MARGIN).max(1.)];
        let width = self.info().width.max(1.);
        let height = self.info().height.max(1.);
        let z = match self.zoom {
            Zoom::Page => (area[0] / width).min(area[1] / height),
            Zoom::Width => area[0] / width,
            Zoom::Custom(z) => z,
        }
        .clamp(0.000001, 32.);
        let (pw, ph) = (width * z, height * z);
        let limit = [(pw - area[0]).max(0.), (ph - area[1]).max(0.)];
        for (scroll, max) in self.scroll.iter_mut().zip(limit) {
            *scroll = scroll.clamp(0., max)
        }
        self.viewport.rect = [
            MARGIN + (area[0] - pw).max(0.) / 2. - self.scroll[0],
            MARGIN + (area[1] - ph).max(0.) / 2. - self.scroll[1],
            pw,
            ph,
        ];
        self.viewport.zoom = z;
        self.viewport.limit = limit;
    }

    pub(super) fn zoom_at(&mut self, z: f32, at: Point) {
        let p = self.viewport.page(at);
        self.zoom = Zoom::Custom(z.clamp(0.05, 32.));
        self.layout();
        let q = self.viewport.screen(p);
        self.scroll[0] += q[0] - at[0];
        self.scroll[1] += q[1] - at[1];
        self.layout();
    }
    pub(super) fn center(&self) -> Point {
        [self.viewport.size.w / 2., self.viewport.size.h / 2.]
    }
    pub(super) fn show_area(&mut self, b: Rect) {
        let [x, y, w, h] = self.viewport.bounds(b);
        let s = self.viewport.size;
        if x < 0. || x + w > s.w {
            self.scroll[0] += x + (w - s.w) / 2.;
        }
        if y < 0. || y + h > s.h {
            self.scroll[1] += y + (h - s.h) / 2.;
        }
        self.layout();
    }
    pub(super) fn user_bounds(&self, r: [f64; 4]) -> Rect {
        let [x1, y1, x2, y2] = r.map(|v| v as f32);
        box_of(
            self.info().user_to_view(x1, y1),
            self.info().user_to_view(x2, y2),
        )
    }
    pub(super) fn object_bounds(&self, r: [f64; 4]) -> Rect {
        let [a, b, c, d] = r.map(|v| v as f32);
        [a, self.info().height - d, c, self.info().height - b]
    }
    pub(super) fn display_bounds(&self, [a, b, c, d]: Rect) -> [f64; 4] {
        [a, self.info().height - d, c, self.info().height - b].map(f64::from)
    }
    fn renderer(&mut self) -> Result<&mut PageRenderer> {
        if self.cache.renderer.is_none() {
            let config = self
                .session
                .render_config(self.id)
                .context("문서 표시 설정이 없습니다.")?
                .on_screen();
            self.cache.renderer = Some(PageRenderer::new(
                self.field_appearances(self.doc().display.clone())?,
                config,
            ));
        }
        self.cache
            .renderer
            .as_mut()
            .context("페이지를 그릴 수 없습니다.")
    }
    pub(super) fn page_text(&mut self, page: usize) -> Result<Arc<PageText>> {
        if let Some((_, t)) = self.cache.text.iter().find(|(p, _)| *p == page) {
            return Ok(t.clone());
        }
        let out = self.renderer()?.render(RenderRequest {
            page,
            kind: RequestKind::Text,
            ..Default::default()
        });
        if let Some(e) = out.error {
            bail!("{}쪽 텍스트를 읽을 수 없습니다. {e}", page + 1)
        }
        let text = out.text.context("텍스트가 없는 페이지입니다.")?;
        let mut glyphs = text.glyphs.len();
        let keep = self
            .cache
            .text
            .iter()
            .take(15)
            .take_while(|(_, p)| {
                glyphs += p.glyphs.len();
                glyphs <= 160_000
            })
            .count();
        self.cache.text.truncate(keep);
        self.cache.text.push_front((page, text.clone()));
        Ok(text)
    }
    pub(super) fn raster(&mut self, req: RenderRequest) -> Result<Arc<RgbaImage>> {
        if let Some(i) = self.cache.images.iter().position(|(r, _)| *r == req)
            && let Some(entry) = self.cache.images.remove(i)
        {
            let image = entry.1.clone();
            self.cache.images.push_front(entry);
            return Ok(image);
        }
        let page = self.renderer()?.render(req);
        if let Some(e) = page.error {
            bail!("{}쪽 표시 오류 • {e}", req.page + 1)
        }
        let img = Arc::new(
            RgbaImage::from_raw(page.width, page.height, page.rgba.to_vec())
                .context("페이지 영상이 잘못되었습니다.")?,
        );
        if img.len() <= MAX_CACHED {
            while self.cache.bytes + img.len() > MAX_CACHED || self.cache.images.len() >= 32 {
                if let Some((_, item)) = self.cache.images.pop_back() {
                    self.cache.bytes -= item.len();
                } else {
                    break;
                }
            }
            self.cache.bytes += img.len();
            self.cache.images.push_front((req, img.clone()));
        }
        Ok(img)
    }
    fn draw_page(&mut self, s: &mut Scene) -> Result<()> {
        let v = self.viewport;
        let [x, y, w, h] = v.rect;
        s.rect([x + 2., y + 3., w, h], 0xc4cbd5);
        s.rect(v.rect, 0xffffff);
        let dpr = v
            .size
            .scale
            .clamp(1., 4.)
            .min(5100. / v.size.w.max(v.size.h).max(1.));
        let scale = v.zoom * dpr;
        let (pw, ph) = (
            device_pixels(self.info().width, scale),
            device_pixels(self.info().height, scale),
        );
        let request = RenderRequest {
            page: self.page,
            scale,
            ..Default::default()
        };
        if (u64::from(pw) * u64::from(ph) <= 4_000_000 && pw.max(ph) <= 4096) || scale < 0.01 {
            s.image(v.rect, self.raster(request)?);
        } else {
            // Align tiles with the page, so neighboring views reuse the exact
            // same GPU images even when the cursor or scrollbar moves.
            let x0 = ((-x * dpr).max(0.) as u32 / TILE) * TILE;
            let y0 = ((-y * dpr).max(0.) as u32 / TILE) * TILE;
            let x1 = pw.min(((v.size.w - x) * dpr).ceil() as u32);
            let y1 = ph.min(((v.size.h - y) * dpr).ceil() as u32);
            for ty in (y0..y1).step_by(TILE as usize) {
                for tx in (x0..x1).step_by(TILE as usize) {
                    let t = Tile {
                        x: tx,
                        y: ty,
                        w: (pw - tx).min(TILE),
                        h: (ph - ty).min(TILE),
                    };
                    let img = self.raster(RenderRequest {
                        tile: Some(t),
                        ..request
                    })?;
                    s.image(
                        [
                            x + tx as f32 / dpr,
                            y + ty as f32 / dpr,
                            t.w as f32 / dpr,
                            t.h as f32 / dpr,
                        ],
                        img,
                    );
                }
            }
        }
        s.outline(v.rect, 1., 0xc5ccd7);
        Ok(())
    }

    pub(super) fn search_more(&mut self) -> Result<()> {
        let begin = Instant::now();
        let was_empty = self.search.hits.is_empty();
        while let Some(page) = self.search.scan {
            if let Ok(text) = self.page_text(page) {
                let hits = text.find_opts_limited(
                    self.search.query.trim(),
                    self.search.case,
                    self.search.whole,
                    MAX_HITS - self.search.hits.len(),
                );
                self.search.hits.extend(hits.into_iter().map(|r| (page, r)));
            } else {
                self.search.skipped += 1
            }
            self.search.scan =
                (page + 1 < self.count() && self.search.hits.len() < MAX_HITS).then_some(page + 1);
            if begin.elapsed() >= Duration::from_millis(14) {
                break;
            }
        }
        if was_empty && !self.search.hits.is_empty() && self.selected.is_none() {
            let i = self
                .search
                .hits
                .iter()
                .position(|(p, _)| *p >= self.page)
                .unwrap_or(0);
            self.show_match(i)?;
        }
        Ok(())
    }
    pub(super) fn show_match(&mut self, i: usize) -> Result<()> {
        if let Some((page, range)) = self.search.hits.get(i).cloned() {
            if self.page != page {
                self.goto(page)
            }
            self.search.current = Some(i);
            if let Some(r) = self.page_text(page)?.line_rects(range.clone()).first() {
                self.show_area(*r)
            }
            self.selected = Some(Selection::Text(range));
        }
        Ok(())
    }
    pub(super) fn change_match(&mut self, step: isize) -> Result<()> {
        if self.search.hits.is_empty() {
            self.focus = Some("search".into());
            return Ok(());
        }
        let i = (self.search.current.unwrap_or(0) as isize + step)
            .rem_euclid(self.search.hits.len() as isize);
        self.show_match(i as usize)
    }
    fn overlay(&mut self, s: &mut Scene) -> Result<()> {
        let v = self.viewport;
        let page = self.page;
        if self.forms {
            for f in self.doc().form.iter() {
                for w in f
                    .widgets
                    .iter()
                    .filter(|w| w.page == Some(page) && !w.hidden)
                {
                    let r = v.bounds(self.user_bounds(w.rect));
                    if v.visible(r) {
                        s.tint(r, 0x4383e3, 0.1)
                    }
                }
            }
        }
        if self.search.hits.iter().any(|(p, _)| *p == page) {
            let text = self.page_text(page)?;
            for (i, (_, range)) in self
                .search
                .hits
                .iter()
                .enumerate()
                .filter(|(_, (p, _))| *p == page)
            {
                let current = Some(i) == self.search.current;
                for bounds in text.line_rects(range.clone()) {
                    let r = v.bounds(bounds);
                    if v.visible(r) {
                        s.tint(r, if current { 0xff902a } else { 0xffdb36 }, 0.4)
                    }
                }
            }
        }
        for &r in &self.differences {
            let r = v.bounds(r);
            s.tint(r, 0xe5563b, 0.16);
            s.outline(r, 1.7, 0xc24230);
        }
        if let Some(Selection::Text(range)) = self.selected.clone() {
            for bounds in self.page_text(page)?.line_rects(range) {
                let r = v.bounds(bounds);
                if v.visible(r) {
                    s.tint(r, 0x377ae5, 0.3)
                }
            }
        }
        if let Some(r) = self.selection_rect() {
            let mut rect = v.bounds(r);
            if let Some(Drag::Move(a, b)) = &self.drag {
                rect[0] += (b[0] - a[0]) * v.zoom;
                rect[1] += (b[1] - a[1]) * v.zoom;
            }
            s.outline(rect, 1.5, 0x1d65d0);
        }
        if let Some(Drag::Draw(points)) = &self.drag
            && let Some((&a, &b)) = points.first().zip(points.last())
        {
            let rect = v.bounds(box_of(a, b));
            match self.tool {
                Tool::Ink => s.path(
                    points.iter().map(|p| v.screen(*p)).collect(),
                    self.weight as f32 * v.zoom,
                    self.color,
                ),
                Tool::Arrow => s.line(
                    v.screen(a),
                    v.screen(b),
                    self.weight as f32 * v.zoom,
                    self.color,
                ),
                Tool::Oval => {
                    let [x, y, w, h] = rect;
                    let outline = (0..=48)
                        .map(|i| {
                            let t = std::f32::consts::TAU * i as f32 / 48.;
                            [x + w * (1. + t.cos()) / 2., y + h * (1. + t.sin()) / 2.]
                        })
                        .collect();
                    s.path(outline, self.weight as f32 * v.zoom, self.color)
                }
                Tool::Highlight => s.tint(rect, self.marker, 0.4),
                _ => s.outline(rect, 1.5, self.color),
            }
        }
        Ok(())
    }

    pub(super) fn view(&mut self, size: Size) -> Result<View> {
        self.viewport.size = size;
        self.layout();
        let mut scene = Scene::new(0xe4e8ee);
        if let Err(e) = self
            .draw_page(&mut scene)
            .and_then(|()| self.overlay(&mut scene))
        {
            scene.text([24., 26.], e.to_string(), 14., 0xa3342c);
        }
        let (toolbar, side) = self.controls();
        let zoom = self.viewport.zoom * 100.;
        let hint = if self.message.is_empty() {
            self.tool.hint()
        } else {
            &self.message
        };
        let status = format!(
            "PDF   ·   {} / {}쪽   ·   {zoom:.0}%   ·   {hint}",
            self.page + 1,
            self.count()
        );
        Ok(View {
            toolbar,
            side,
            scene,
            status,
            repaint_ms: self.search.scan.map(|_| 16),
        })
    }
}

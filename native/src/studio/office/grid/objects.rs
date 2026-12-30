//! GridCraft computes chart values, ticks, series, labels and geometry.
//! Reuse the raster for panning, with labels shaped by GPUI like cell text.
use super::*;
use canvas::{GREEN, color, intersect, resolved, width};
use gridcraft_chart::{self as charts, Prim};
use image::RgbaImage;

#[derive(Default)]
pub(super) struct Cache {
    entries: Vec<(Object, Graphic)>,
    bytes: usize,
}
struct Graphic {
    image: Arc<RgbaImage>,
    labels: Vec<Prim>,
}
impl Cache {
    fn get(&mut self, o: Object, build: impl FnOnce() -> Option<Graphic>) -> Option<&Graphic> {
        if let Some(i) = self.entries.iter().position(|(key, _)| *key == o) {
            return Some(&self.entries[i].1);
        }
        let item = build()?;
        while !self.entries.is_empty()
            && (item.image.len() + self.bytes > 72 << 20 || self.entries.len() >= 64)
        {
            self.bytes -= self.entries.remove(0).1.image.len();
        }
        self.bytes += item.image.len();
        self.entries.push((o, item));
        self.entries.last().map(|x| &x.1)
    }
}
fn chart_image(wb: &Workbook, si: usize, c: &model::Chart) -> Option<Graphic> {
    let data = charts::resolve(wb, si, c);
    let w = c.anchor.width.clamp(1., 4000.);
    let h = c.anchor.height.clamp(1., 4000.);
    let scale = (2200. / w.max(h)).min(2.5);
    let (w, h) = (
        (w * scale).round().max(1.) as u32,
        (h * scale).round().max(1.) as u32,
    );
    // Render in the chart's native points, then scale each primitive uniformly.
    let mut prims = charts::render(
        c,
        &data,
        w as f32 / scale,
        h as f32 / scale,
        &charts::ApproxMeasure,
    );
    let mut labels = vec![];
    for p in &mut prims {
        match p {
            Prim::Text { .. } => labels.push(p.clone()),
            Prim::Rect {
                x,
                y,
                w,
                h,
                stroke,
                radius,
                ..
            } => {
                *x *= scale;
                *y *= scale;
                *w *= scale;
                *h *= scale;
                *radius *= scale;
                if let Some((_, n)) = stroke {
                    *n *= scale
                }
            }
            Prim::Line { pts, width, .. } => {
                *width *= scale;
                for [x, y] in pts {
                    *x *= scale;
                    *y *= scale;
                }
            }
            Prim::Polygon { pts, stroke, .. } => {
                for [x, y] in pts {
                    *x *= scale;
                    *y *= scale;
                }
                if let Some((_, n)) = stroke {
                    *n *= scale
                }
            }
            Prim::Wedge {
                cx,
                cy,
                r_outer,
                r_inner,
                stroke,
                ..
            } => {
                *cx *= scale;
                *cy *= scale;
                *r_outer *= scale;
                *r_inner *= scale;
                if let Some((_, n)) = stroke {
                    *n *= scale
                }
            }
            Prim::Circle {
                cx, cy, r, stroke, ..
            } => {
                *cx *= scale;
                *cy *= scale;
                *r *= scale;
                if let Some((_, n)) = stroke {
                    *n *= scale
                }
            }
        }
    }
    let image = RgbaImage::from_raw(w, h, charts::rasterize(&prims, w, h, [255; 4]))?;
    Some(Graphic {
        image: Arc::new(image),
        labels,
    })
}
fn image_data(data: &[u8]) -> Option<Graphic> {
    let (w, h) = io::image_size(data)?;
    if u64::from(w) * u64::from(h) > 32_000_000 {
        return None;
    }
    let mut im = image::load_from_memory(data).ok()?;
    if w.max(h) > 2800 {
        im = im.thumbnail(2800, 2800);
    }
    Some(Graphic {
        image: Arc::new(im.into_rgba8()),
        labels: vec![],
    })
}
impl Grid {
    pub(super) fn active_chart(&self) -> Option<&model::Chart> {
        let Object { id, kind: "chart" } = self.object? else {
            return None;
        };
        self.sheet().charts.iter().find(|c| c.id == id)
    }
    pub(super) fn reveal_object(&mut self) {
        if let Some(c) = self.active_chart() {
            self.reveal_cell(c.anchor.cell);
        }
    }
    fn anchor_rect(&self, a: &model::Anchor, o: Object) -> Rect {
        let l = &self.layout;
        let rect = [
            l.cols.pos(a.cell.col) + a.dx * l.z,
            l.rows.pos(a.cell.row) + a.dy * l.z,
            a.width * l.z,
            a.height * l.z,
        ];
        if let Some(Drag::Object {
            object,
            rect: preview,
            ..
        }) = &self.drag
            && o == *object
        {
            *preview
        } else {
            rect
        }
    }
    pub(super) fn draw_objects(&mut self, s: &mut Scene) -> Result<()> {
        let wb = self.doc().wb.clone();
        if wb.show_objects == model::ShowObjects::None {
            return Ok(());
        }
        let si = self.doc().sheet_index();
        let sh = &wb.sheets[si];

        for shape in &sh.shapes {
            let obj = Object {
                kind: "shape",
                id: shape.id,
            };
            let rect = self.anchor_rect(&shape.anchor, obj);
            if intersect(rect, self.layout.clip(shape.anchor.cell)).is_none() {
                continue;
            }
            let [x, y, w, h] = rect;
            let fill = resolved(&wb, shape.fill, 0xe3edf9);
            let stroke = resolved(&wb, shape.line, 0x50719b);
            let line = shape.format.line_width_pt.unwrap_or(1.) as f32 * (4. / 3.) * self.layout.z;
            use model::ShapeKind::*;
            match shape.kind {
                Line | Arrow => {
                    s.line([x, y], [x + w, y + h], line, stroke);
                    if shape.kind == Arrow {
                        let angle = h.atan2(w);
                        s.polygon(
                            [0., -0.42, 0.42]
                                .into_iter()
                                .map(|v| {
                                    let n = if v == 0. { 0. } else { 12. };
                                    [x + w - n * (angle + v).cos(), y + h - n * (angle + v).sin()]
                                })
                                .collect(),
                            stroke,
                        )
                    }
                }
                Ellipse | Triangle => {
                    let mut outline = if shape.kind == Triangle {
                        vec![[x + w / 2., y], [x + w, y + h], [x, y + h]]
                    } else {
                        (0..48)
                            .map(|i| {
                                let a = std::f32::consts::TAU * i as f32 / 48.;
                                [x + w * (1. + a.cos()) / 2., y + h * (1. + a.sin()) / 2.]
                            })
                            .collect()
                    };
                    if !shape.format.no_fill {
                        s.polygon(outline.clone(), fill);
                    }
                    if !shape.format.no_line {
                        outline.push(outline[0]);
                        s.path(outline, line, stroke);
                    }
                }
                Ink => {
                    let points = shape
                        .text
                        .split(';')
                        .filter_map(|p| {
                            let (a, b) = p.split_once(',')?;
                            let (dx, dy) = (a.parse::<f32>().ok()?, b.parse::<f32>().ok()?);
                            (dx.is_finite() && dy.is_finite())
                                .then_some([x + dx * self.layout.z, y + dy * self.layout.z])
                        })
                        .take(65536)
                        .collect();
                    s.path(points, line, stroke);
                }
                _ => {
                    if !shape.format.no_fill && shape.kind != TextBox {
                        s.rect(rect, fill)
                    }
                    if !shape.format.no_line {
                        s.outline(rect, line, stroke)
                    }
                }
            }
            if !shape.text.is_empty() && shape.kind != Ink {
                let font = shape.format.font_size.unwrap_or(12.) * (4. / 3.) * self.layout.z;
                s.styled_text(
                    [x + 4., y + (h - font * 1.2).max(0.) / 2.],
                    &shape.text,
                    font,
                    0x213a53,
                    shape.format.bold,
                    shape.format.italic,
                    rect,
                );
            }
            self.layout.objects.push((rect, obj));
        }
        for pic in &sh.images {
            let obj = Object {
                kind: "image",
                id: pic.id,
            };
            let rect = self.anchor_rect(&pic.anchor, obj);
            if intersect(rect, self.layout.clip(pic.anchor.cell)).is_none() {
                continue;
            }
            if let Some(g) = self.cache.get(obj, || image_data(&pic.data)) {
                s.image(rect, g.image.clone())
            } else {
                s.outline(rect, 1., 0x9da9b8);
                s.text(
                    [rect[0] + 4., rect[1] + 4.],
                    "이미지를 읽을 수 없습니다.",
                    12.,
                    0x9c3030,
                )
            }
            self.layout.objects.push((rect, obj));
        }
        for c in &sh.charts {
            let obj = Object {
                kind: "chart",
                id: c.id,
            };
            let rect = self.anchor_rect(&c.anchor, obj);
            let Some(clip) = intersect(rect, self.layout.clip(c.anchor.cell)) else {
                continue;
            };
            let Some(g) = self.cache.get(obj, || chart_image(&wb, si, c)) else {
                continue;
            };
            s.image(rect, g.image.clone());
            s.outline(rect, 1., 0xc8d1da);
            let z = rect[2] / c.anchor.width.max(1.);
            for p in &g.labels {
                if let Prim::Text {
                    x,
                    y,
                    text,
                    size,
                    bold,
                    color: [r, g, b, _],
                    align,
                    valign,
                    ..
                } = p
                {
                    let f = (*size * z).clamp(5., 140.);
                    let width = width(text, f);
                    let tx = rect[0] + *x * z
                        - match align {
                            charts::HAlign::Left => 0.,
                            charts::HAlign::Center => width * 0.5,
                            charts::HAlign::Right => width,
                        };
                    let ty = rect[1] + *y * z
                        - match valign {
                            charts::VAlign::Top => 0.,
                            charts::VAlign::Middle => f * 0.58,
                            charts::VAlign::Bottom => f * 1.16,
                        };
                    s.styled_text([tx, ty], text, f, color([*r, *g, *b]), *bold, false, clip);
                }
            }
            self.layout.objects.push((rect, obj));
        }
        if let Some((rect, _)) = self
            .layout
            .objects
            .iter()
            .find(|(_, o)| Some(*o) == self.object)
        {
            let [x, y, w, h] = *rect;
            s.outline(*rect, 2., GREEN);
            for a in [x, x + w] {
                for b in [y, y + h] {
                    s.rect([a - 4., b - 4., 8., 8.], GREEN)
                }
            }
        }
        Ok(())
    }
}

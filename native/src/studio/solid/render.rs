//! Depth-tested display meshes for the GPUI canvas. The same projection and
//! per-pixel face identifiers drive picking. No shader compilation is needed.
use super::{
    Color, Point, Scene, Selection, Style,
    kernel::{Body, Model},
    math::*,
};
use image::RgbaImage;
use std::{collections::HashMap, sync::Arc};

pub(super) const BACK: Color = 0x1b2635;
pub(super) const ACCENT: Color = 0x59d2ff;
pub(super) const GOLD: Color = 0xffc45c;
const NONE: u32 = u32::MAX;

#[derive(Clone, Copy)]
struct Material {
    color: [f32; 3],
    opacity: f32,
}

#[derive(Clone, Copy, Default)]
struct Vertex {
    x: f32,
    y: f32,
    depth: f32,
    light: f32,
}

impl Vertex {
    fn project(cam: Camera, at: P3, scale: f32) -> Self {
        let [x, y, z] = cam.project(at);
        Self {
            x: x as f32 * scale,
            y: y as f32 * scale,
            depth: z as f32 * scale,
            light: 1.,
        }
    }
}

pub(super) struct Surface {
    pub image: Arc<RgbaImage>,
    scale: f32,
    z: Vec<f32>,
    face: Vec<u32>,
}

struct Raster {
    w: usize,
    h: usize,
    scale: f32,
    pixels: Vec<[u8; 4]>,
    depth: Vec<f32>,
    face: Vec<u32>,
}

// Keep the coordinates of the full viewport for lighting and coverage.
// Each band borrows disjoint rows in the final framebuffer.
struct Band<'a> {
    w: usize,
    h: usize,
    scale: f32,
    rows: std::ops::Range<usize>,
    pixels: &'a mut [[u8; 4]],
    depth: &'a mut [f32],
    face: &'a mut [u32],
    translucent: Vec<[f32; 6]>,
    spans: Vec<[usize; 2]>,
}

fn rgb(color: Color) -> [u8; 3] {
    [(color >> 16) as u8, (color >> 8) as u8, color as u8]
}

fn paint(dest: &mut [u8; 4], color: [u8; 3], alpha: f32) {
    let dst = dest[3] as f32 * (1. - alpha);
    let a = alpha * 255. + dst;
    if a > 0.5 {
        let f = dst / a;
        for i in 0..3 {
            dest[i] = (dest[i] as f32 * f + color[i] as f32 * (1. - f) + 0.5) as u8;
        }
        dest[3] = (a + 0.5) as u8;
    }
}

impl Raster {
    fn new(cam: Camera, drag: bool) -> Self {
        let area = (cam.size.w.max(1.) * cam.size.h.max(1.)).max(1.);
        let limit: f32 = if drag { 540_000. } else { 2_650_000. };
        let target = if drag {
            0.9
        } else {
            cam.size.scale.clamp(1.35, 2.)
        };
        let scale = target.min((limit / area).sqrt());
        let w = (cam.size.w * scale).ceil().max(1.) as usize;
        let h = (cam.size.h * scale).ceil().max(1.) as usize;
        Self {
            w,
            h,
            scale,
            pixels: vec![[0; 4]; w * h],
            depth: vec![f32::NEG_INFINITY; w * h],
            face: vec![NONE; w * h],
        }
    }
    fn full(&mut self) -> Band<'_> {
        Band {
            w: self.w,
            h: self.h,
            scale: self.scale,
            rows: 0..self.h,
            pixels: &mut self.pixels,
            depth: &mut self.depth,
            face: &mut self.face,
            translucent: Vec::new(),
            spans: Vec::new(),
        }
    }
}

impl Band<'_> {
    fn render_parts(
        &mut self,
        bodies: &[(&Body, u32)],
        cam: Camera,
        style: Style,
        selected: &[Selection],
    ) {
        self.layer(bodies, cam, selected, false, style);
        if bodies
            .iter()
            .any(|(b, _)| b.opacity < 0.999 || b.faces.iter().any(|(_, _, a)| *a < 0.999))
        {
            self.glass();
            self.layer(bodies, cam, selected, true, style);
            self.composite(style);
        }
        for &(b, _) in bodies {
            self.outlines(b, cam, selected, style);
        }
    }

    fn layer(
        &mut self,
        bodies: &[(&Body, u32)],
        cam: Camera,
        selected: &[Selection],
        translucent: bool,
        style: Style,
    ) {
        let light = cam
            .up
            .times(0.58)
            .plus(cam.eye.times(0.64))
            .minus(cam.right.times(0.51))
            .unit();
        let half = light.plus(cam.eye).unit();
        for &(body, body_index) in bodies {
            if body.facets.is_empty() {
                continue;
            }
            let mut base = Material {
                color: body
                    .color
                    .map_or([165., 190., 215.], |a| a.map(|x| x * 255.)),
                opacity: body.opacity.clamp(0., 1.),
            };
            let all = selected
                .iter()
                .any(|item| matches!(item,Selection::Body(n) if n==&body.name));
            let mut materials: HashMap<u32, Material> = body
                .faces
                .iter()
                .map(|&(i, color, opacity)| {
                    (
                        i,
                        Material {
                            color: color.map(f32::from),
                            opacity: opacity.clamp(0., 1.),
                        },
                    )
                })
                .collect();
            let has_glass = base.opacity < 0.999 || materials.values().any(|m| m.opacity < 0.999);
            if translucent && !has_glass {
                continue;
            }
            if !translucent && base.opacity < 0.999 && materials.is_empty() {
                continue;
            }
            if all {
                base.color = [85., 186., 242.];
                for m in materials.values_mut() {
                    m.color = base.color;
                }
            }
            for item in selected {
                if let Selection::Face {
                    body: name, index, ..
                } = item
                    && name == &body.name
                {
                    materials.entry(*index).or_insert(base).color = [54., 204., 255.];
                }
            }
            let vertices: Vec<_> = body
                .points
                .iter()
                .map(|v| {
                    let mut p = Vertex::project(cam, v.at, self.scale);
                    if style == Style::Wire {
                        return p;
                    }
                    let n = v.normal.map(f64::from);
                    let facing = cam.eye.dot(n);
                    let normal = if facing < 0. { n.times(-1.) } else { n };
                    let diffuse = light.dot(normal).max(0.);
                    let rim = (1. - facing.abs()).clamp(0., 1.);
                    p.light = (0.58
                        + diffuse * 0.48
                        + half.dot(normal).max(0.).powi(32) * 0.24
                        + rim * rim * 0.1) as f32;
                    p
                })
                .collect();
            for (i, tri) in body.facets.iter().enumerate() {
                let mat = if materials.is_empty() {
                    base
                } else {
                    *materials.get(&tri.face).unwrap_or(&base)
                };
                if (mat.opacity < 0.999) != translucent || mat.opacity <= 0. {
                    continue;
                }
                let vs = tri.vertices.map(|i| vertices[i as usize]);
                self.triangle(vs, mat, body_index + i as u32, translucent, style);
            }
        }
    }

    fn triangle(
        &mut self,
        [mut a, mut b, mut c]: [Vertex; 3],
        mat: Material,
        id: u32,
        glass: bool,
        style: Style,
    ) {
        // At assembly scale many facets miss every sample in this band.
        // Check the half-open row range before sorting the three vertices.
        let low = a.y.min(b.y).min(c.y);
        let high = a.y.max(b.y).max(c.y);
        let top = ((low - 0.5).ceil() as usize).max(self.rows.start);
        let bottom = ((high - 0.5).ceil() as usize).min(self.rows.end);
        if top >= bottom {
            return;
        }
        // Reject only strict gaps at a column centre to preserve shared edges.
        let left = a.x.min(b.x).min(c.x);
        let right = a.x.max(b.x).max(c.x);
        if right < 0.5
            || left >= self.w as f32
            || (f64::from(left) - 0.5).ceil() > f64::from(right) - 0.5
        {
            return;
        }
        if b.y < a.y {
            std::mem::swap(&mut a, &mut b);
        }
        if c.y < a.y {
            std::mem::swap(&mut a, &mut c);
        }
        if c.y < b.y {
            std::mem::swap(&mut b, &mut c);
        }
        let mid = ((b.y - 0.5).ceil() as usize).clamp(top, bottom);
        let (bx, by) = (b.x as f64 - a.x as f64, b.y as f64 - a.y as f64);
        let (cx, cy) = (c.x as f64 - a.x as f64, c.y as f64 - a.y as f64);
        let det = bx * cy - by * cx;
        if !det.is_finite() || det.abs() < 1e-7 {
            return;
        }
        let gradients = |u: f32, v: f32, w: f32| {
            let (v, w) = (v as f64 - u as f64, w as f64 - u as f64);
            ((v * cy - w * by) / det, (w * bx - v * cx) / det)
        };
        let (dzx, dzy) = gradients(a.depth, b.depth, c.depth);
        let (dlx, dly) = gradients(a.light, b.light, c.light);
        // Walk the two spans in row order. Both adjacent triangles use the
        // same low-to-high edge and half-open pixel range, so a shared seam
        // contributes exactly once even on translucent parts.
        let slope = cx / cy;
        for (p, q, rows) in [(a, b, top..mid), (b, c, mid..bottom)] {
            if rows.is_empty() {
                continue;
            }
            let other = (q.x as f64 - p.x as f64) / (q.y as f64 - p.y as f64);
            for y in rows {
                let dy = y as f64 + 0.5 - a.y as f64;
                let x1 = a.x as f64 + slope * dy;
                let x2 = p.x as f64 + other * (y as f64 + 0.5 - p.y as f64);
                let from = (x1.min(x2) - 0.5).ceil() as usize;
                let to = ((x1.max(x2) - 0.5).ceil() as usize).min(self.w);
                if from >= to {
                    continue;
                }
                let y = y - self.rows.start;
                if glass {
                    let [left, right] = &mut self.spans[y];
                    *left = (*left).min(from);
                    *right = (*right).max(to);
                }
                let dx = from as f64 + 0.5 - a.x as f64;
                let mut z = a.depth as f64 + dx * dzx + dy * dzy;
                let mut lighting = a.light as f64 + dx * dlx + dy * dly;
                for i in (y * self.w + from)..(y * self.w + to) {
                    let depth = z as f32;
                    let shade = lighting as f32;
                    z += dzx;
                    lighting += dlx;
                    if depth <= self.depth[i] {
                        continue;
                    }
                    if glass {
                        // Weighted, order-independent glass. Keep the nearest
                        // translucent face pickable in front of opaque solids.
                        let acc = &mut self.translucent[i];
                        if acc[3] == 0. {
                            acc[4] = 1.;
                            acc[5] = f32::NEG_INFINITY;
                        }
                        if depth > acc[5] {
                            acc[5] = depth;
                            self.face[i] = id;
                        }
                        let opacity = mat.opacity;
                        let weight = opacity * (1. + (depth / self.h as f32).clamp(-0.85, 0.85));
                        for (value, color) in acc[..3].iter_mut().zip(mat.color) {
                            *value += color * shade * weight;
                        }
                        acc[3] += weight;
                        acc[4] *= 1. - opacity;
                    } else {
                        self.depth[i] = depth;
                        self.face[i] = id;
                        if style != Style::Wire {
                            let [r, g, b] = mat.color.map(|c| (c * shade + 0.5) as u8);
                            self.pixels[i] = [r, g, b, 255];
                        }
                    }
                }
            }
        }
    }

    fn glass(&mut self) {
        // Start with zeroed pages. Only a pixel with a visible glass
        // sample needs an initial transmission and depth.
        self.translucent = vec![[0.; 6]; self.w * self.rows.len()];
        self.spans = vec![[self.w, 0]; self.rows.len()];
    }

    fn composite(&mut self, style: Style) {
        // Skip untouched margins, especially when zoomed into one part.
        for (y, &[left, right]) in self.spans.iter().enumerate() {
            for i in y * self.w + left..y * self.w + right {
                let [r, g, b, weight, transmission, depth] = self.translucent[i];
                if weight > 0. {
                    self.depth[i] = depth;
                    if style != Style::Wire {
                        paint(
                            &mut self.pixels[i],
                            [r, g, b].map(|x| (x / weight) as u8),
                            1. - transmission,
                        );
                    }
                }
            }
        }
        self.translucent = vec![];
    }

    fn outlines(&mut self, body: &Body, cam: Camera, selected: &[Selection], style: Style) {
        for edge in &body.outlines {
            let marked = selected.iter().any(|s|
                matches!(s,Selection::Edge{body:name,index,..} if name==&body.name && Some(*index)==edge.index));
            if style == Style::Smooth && !marked {
                continue;
            }
            let wire = style == Style::Wire;
            let color = if marked {
                GOLD
            } else if wire {
                0xbee4ff
            } else {
                0x243e58
            };
            let width = if marked { 2.8 } else { 1.15 };
            let scale = self.scale;
            let mut line = edge
                .path
                .iter()
                .map(|&point| Vertex::project(cam, point, scale));
            if let Some(mut a) = line.next() {
                for b in line {
                    self.segment(a, b, color, width, wire);
                    a = b;
                }
            }
        }
    }

    fn segment(&mut self, a: Vertex, b: Vertex, color: Color, width: f32, wire: bool) {
        let (dx, dy, dz) = (b.x - a.x, b.y - a.y, b.depth - a.depth);
        let horizontal = dx.abs() >= dy.abs();
        let (start, delta, limit) = if horizontal {
            (a.x, dx, self.w)
        } else {
            (a.y, dy, self.h)
        };
        if delta.abs() < 1e-6 || !delta.is_finite() {
            return;
        }
        let from = start.min(start + delta).floor().max(0.) as usize;
        let to = ((start.max(start + delta).ceil() as usize).min(limit)).max(from);
        let r = (width * self.scale * 0.5).max(0.55);
        let radius = r.ceil() as i32;
        let rgb = rgb(color);
        let (from, to) = if horizontal {
            if a.y.max(b.y) + r + 1. < self.rows.start as f32
                || a.y.min(b.y) - r - 1. > self.rows.end as f32
            {
                return;
            }
            (from, to)
        } else {
            (from.max(self.rows.start), to.min(self.rows.end))
        };
        for major in from..to {
            let t = ((major as f32 + 0.5 - start) / delta).clamp(0., 1.);
            let minor = if horizontal {
                a.y + t * dy
            } else {
                a.x + t * dx
            };
            let level = a.depth + t * dz;
            let other = (if horizontal { self.h } else { self.w }) as f32;
            if minor < -r - 1. || minor > other + r + 1. {
                continue;
            }
            let nearest = minor.floor() as i32;
            for n in nearest - radius..=nearest + radius {
                if n < 0 || n as f32 >= other {
                    continue;
                }
                let idx = if horizontal {
                    if !self.rows.contains(&(n as usize)) {
                        continue;
                    }
                    (n as usize - self.rows.start) * self.w + major
                } else {
                    (major - self.rows.start) * self.w + n as usize
                };
                let front = level + 1.4 * self.scale >= self.depth[idx];
                if !front && !wire {
                    continue;
                }
                let coverage = (r + 0.5 - (minor - n as f32 - 0.5).abs()).clamp(0., 1.);
                let opacity = if front { 1. } else { 0.28 };
                paint(&mut self.pixels[idx], rgb, coverage * opacity);
            }
        }
    }
}

impl Raster {
    fn scene(model: &Model, cam: Camera, style: Style, selected: &[Selection], drag: bool) -> Self {
        let mut raster = Raster::new(cam, drag);
        for cloud in &model.clouds {
            let step = if drag {
                cloud.count.div_ceil(150_000).max(1)
            } else {
                1
            };
            for &(p, [r, g, b]) in cloud.points.iter().step_by(step) {
                let v = Vertex::project(cam, p, raster.scale);
                if v.x < 0. || v.x >= raster.w as f32 || v.y < 0. || v.y >= raster.h as f32 {
                    continue;
                }
                let radius = if cloud.count <= 100_000 { 2 } else { 1 };
                for y in v.y as usize..(v.y as usize + radius).min(raster.h) {
                    for x in v.x as usize..(v.x as usize + radius).min(raster.w) {
                        let i = y * raster.w + x;
                        if v.depth > raster.depth[i] {
                            raster.pixels[i] = [r, g, b, 255];
                            raster.depth[i] = v.depth;
                        }
                    }
                }
            }
        }
        // A focused view of a large assembly typically covers only a few
        // bodies. Cull before transforming vertices, but keep global facet
        // offsets for picking and allow room for antialiased edge strokes.
        let pad = 4. + 3. / raster.scale;
        let rect = [-pad, -pad, cam.size.w + 2. * pad, cam.size.h + 2. * pad];
        let mut index = 0;
        let mut bodies = Vec::new();
        for body in &model.bodies {
            if body.bounds.is_some_and(|b| cam.intersects(b, rect)) {
                bodies.push((body, index));
            }
            index += body.facets.len() as u32;
        }
        // Partition only substantial assemblies. Each worker projects the
        // bodies intersecting its rows, so avoid repeating a dominant mesh
        // and bound extra vertex storage to 64 MiB across all workers.
        let count = bodies.iter().map(|(b, _)| b.facets.len()).sum::<usize>();
        let jobs = if count >= 150_000
            && bodies.len() >= 8
            && bodies.iter().all(|(b, _)| b.facets.len() <= count / 3)
        {
            let largest = bodies
                .iter()
                .map(|(b, _)| b.points.len())
                .max()
                .unwrap_or(0)
                .max(1);
            rayon::current_num_threads()
                .min(8)
                .min(count / 35_000)
                .min(raster.h / 64)
                .min((64 << 20) / std::mem::size_of::<Vertex>() / largest)
        } else {
            1
        };
        raster.paint_bodies(&bodies, cam, style, selected, jobs);
        raster
    }

    fn paint_bodies(
        &mut self,
        bodies: &[(&Body, u32)],
        cam: Camera,
        style: Style,
        selected: &[Selection],
        jobs: usize,
    ) {
        use rayon::prelude::*;
        if jobs < 2 {
            self.full().render_parts(bodies, cam, style, selected);
            return;
        }
        let (w, h, scale) = (self.w, self.h, self.scale);
        let rows = h.div_ceil(jobs);
        let len = rows * w;
        let pad = 4. + 3. / scale;
        // Every slice sees the same body order and global facet offsets.
        // Ties in depth, transparency and edge coverage match a single pass.
        self.pixels
            .par_chunks_mut(len)
            .zip(self.depth.par_chunks_mut(len))
            .zip(self.face.par_chunks_mut(len))
            .enumerate()
            .for_each(|(n, ((pixels, depth), face))| {
                let rows = n * rows..n * rows + pixels.len() / w;
                let rect = [
                    -pad,
                    rows.start as f32 / scale - pad,
                    cam.size.w + 2. * pad,
                    rows.len() as f32 / scale + 2. * pad,
                ];
                let visible: Vec<_> = bodies
                    .iter()
                    .copied()
                    .filter(|(b, _)| b.bounds.is_some_and(|v| cam.intersects(v, rect)))
                    .collect();
                let mut band = Band {
                    w,
                    h,
                    scale,
                    rows,
                    pixels,
                    depth,
                    face,
                    translucent: Vec::new(),
                    spans: Vec::new(),
                };
                band.render_parts(&visible, cam, style, selected);
            });
    }

    fn finish(self) -> Surface {
        let raster = self;
        let img = RgbaImage::from_raw(
            raster.w as u32,
            raster.h as u32,
            raster.pixels.into_flattened(),
        )
        .expect("one pixel per z entry");
        Surface {
            image: Arc::new(img),
            scale: raster.scale,
            z: raster.depth,
            face: raster.face,
        }
    }
}

impl super::Solid {
    pub(super) fn snapshot(&self, path: &std::path::Path) -> anyhow::Result<()> {
        let cam = self.camera;
        let mut r = Raster::scene(&self.model, cam, self.style, &[], false);
        let mut sketch = r.full();
        for sk in self.model.sketches.iter().filter(|s| s.visible) {
            for path in &sk.paths {
                for line in path.windows(2) {
                    let mut a = Vertex::project(cam, line[0], sketch.scale);
                    let mut b = Vertex::project(cam, line[1], sketch.scale);
                    a.depth = 1e12;
                    b.depth = 1e12;
                    sketch.segment(a, b, 0x2585ba, 1.6, false);
                }
            }
        }
        r.finish()
            .image
            .save_with_format(path, image::ImageFormat::Png)?;
        Ok(())
    }
}

impl Surface {
    pub fn render(
        model: &Model,
        cam: Camera,
        style: Style,
        selected: &[Selection],
        drag: bool,
    ) -> Self {
        Raster::scene(model, cam, style, selected, drag).finish()
    }

    fn pixel(&self, [x, y]: Point) -> Option<usize> {
        let x = (x * self.scale).floor();
        let y = (y * self.scale).floor();
        let w = self.image.width() as usize;
        let h = self.image.height() as usize;
        (x >= 0. && y >= 0. && x < w as f32 && y < h as f32).then(|| y as usize * w + x as usize)
    }

    pub fn pick(
        &self,
        model: &Model,
        cam: Camera,
        at: Point,
        prefer_edge: bool,
    ) -> Option<Selection> {
        let mut edge = None;
        let mut limit = if prefer_edge { 9. } else { 4.5 };
        let cursor = [at[0] - 10., at[1] - 10., 20., 20.];
        for body in &model.bodies {
            if !body.bounds.is_some_and(|b| cam.intersects(b, cursor)) {
                continue;
            }
            for line in &body.outlines {
                let Some(index) = line.index else {
                    continue;
                };
                for segment in line.path.windows(2) {
                    let (a, b) = (segment[0], segment[1]);
                    let (dist, t) = on_segment(at, cam.xy(a), cam.xy(b));
                    if dist >= limit {
                        continue;
                    }
                    let p = a.plus(b.minus(a).times(t as f64));
                    let depth = cam.project(p)[2] as f32 * self.scale;
                    if let Some(i) = self.pixel(cam.xy(p))
                        && depth + self.scale * 1.7 < self.z[i]
                    {
                        continue;
                    }
                    limit = dist;
                    edge = Some(Selection::Edge {
                        body: body.name.clone(),
                        index,
                        at: p,
                    });
                }
            }
        }
        if edge.is_some() {
            return edge;
        }
        let i = self.pixel(at)?;
        let mut tri = self.face[i];
        if tri == NONE {
            return None;
        }
        for body in &model.bodies {
            if let Some(facet) = body.facets.get(tri as usize) {
                if body.mesh || facet.face == NONE {
                    return Some(Selection::Body(body.name.clone()));
                }
                let [a, b, c] = facet.vertices.map(|j| body.points[j as usize].at);
                let normal = b.minus(a).cross(c.minus(a)).unit();
                let origin = cam.world(at, 0.);
                let den = normal.dot(cam.eye);
                let p = if den.abs() < 1e-9 {
                    cam.world(at, (self.z[i] / self.scale) as f64)
                } else {
                    origin.plus(cam.eye.times(normal.dot(a.minus(origin)) / den))
                };
                return Some(Selection::Face {
                    body: body.name.clone(),
                    index: facet.face,
                    at: p,
                });
            }
            tri -= body.facets.len() as u32;
        }
        None
    }
}

pub(super) fn guides(scene: &mut Scene, cam: Camera, plane: Plane, grid: bool) {
    let step = cam.grid_step();
    let center = plane.local(cam.center);
    let span = (cam.size.w.hypot(cam.size.h) as f64 / cam.scale()).max(step);
    let count = ((span / step).ceil() as i64).clamp(1, 120);
    let radius = span * 2.;
    let plane_origin = plane.world(center);
    for (a, b, o, color) in [
        (plane.x, plane.y, center[0], 0x458773),
        (plane.y, plane.x, center[1], 0xb35c67),
    ] {
        let middle = (o / step).round() as i64;
        for i in middle.saturating_sub(count)..=middle.saturating_add(count) {
            if !grid && i != 0 {
                continue;
            }
            let (width, line) = if i == 0 {
                (1.4, color)
            } else if i % 5 == 0 {
                (1., 0x334458)
            } else {
                (0.8, 0x263447)
            };
            let p = plane_origin.plus(a.times(i as f64 * step - o));
            scene.line(
                cam.xy(p.minus(b.times(radius))),
                cam.xy(p.plus(b.times(radius))),
                width,
                line,
            );
        }
    }
}

pub(super) fn compass(scene: &mut Scene, cam: Camera) {
    if cam.size.w < 175. || cam.size.h < 150. {
        return;
    }
    let origin = [cam.size.w - 59., 61.];
    scene.circle(origin, 43., 0x101c2b);
    let mut axes = [(X, 0xff7981, "X"), (Y, 0x7bd7a0, "Y"), (Z, 0x66b8ff, "Z")];
    axes.sort_by(|a, b| a.0.dot(cam.eye).total_cmp(&b.0.dot(cam.eye)));
    for (axis, color, text) in axes {
        let p = [
            origin[0] + axis.dot(cam.right) as f32 * 30.,
            origin[1] - axis.dot(cam.up) as f32 * 30.,
        ];
        scene.line(origin, p, 2.25, color);
        scene.circle(p, 8., color);
        scene.text([p[0] - 3.6, p[1] - 6.], text, 10., 0x172231);
    }
    scene.circle(origin, 2., 0xf0f5f9);
}

pub(super) fn compass_hit(cam: Camera, at: Point) -> Option<&'static str> {
    if cam.size.w < 175. || cam.size.h < 150. {
        return None;
    }
    let origin = [cam.size.w - 59., 61.];
    for (axis, action) in [(X, "right"), (Y, "front"), (Z, "top")] {
        let p = [
            origin[0] + axis.dot(cam.right) as f32 * 30.,
            origin[1] - axis.dot(cam.up) as f32 * 30.,
        ];
        if distance(at, p) < 10. {
            return Some(action);
        }
    }
    (distance(origin, at) < 43.).then_some("home")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_match_one_pass_in_colour_depth_and_picks() {
        use super::super::kernel::{Edge, Facet, Vertex as Point3};
        let mut camera = Camera::default();
        camera.size.w = 243.;
        camera.size.h = 217.;
        camera.align(X, Y);
        let mut bodies = Vec::new();
        for (i, (depth, opacity)) in [(0., 1.), (0., 1.), (5., 0.4), (-8., 0.2)]
            .into_iter()
            .enumerate()
        {
            let mut b: Body = serde_json::from_value(serde_json::json!({
                "name":i.to_string(),"feature":i,"visible":true,"mesh":false,
                "opacity":opacity,"faces":[],"vertices":4,"triangles":2,"edges":1,
            }))
            .unwrap();
            let x = i as f64 * 7.;
            let points = [
                [-40. + x, -56., depth],
                [21. + x, -56., depth],
                [21. + x, 56., depth],
                [-40. + x, 56., depth],
            ];
            b.bounds = Some([points[0], points[2]]);
            b.points.extend(points.map(|at| Point3 {
                at,
                normal: [0., 0., 1.],
            }));
            b.facets.push(Facet {
                vertices: [0, 1, 2],
                face: 12,
            });
            b.facets.push(Facet {
                vertices: [0, 2, 3],
                face: 13,
            });
            b.outlines.push(Edge {
                index: Some(3),
                path: vec![points[0], points[1], points[2], points[0]],
            });
            bodies.push(b);
        }
        let selected = [Selection::Edge {
            body: "2".into(),
            index: 3,
            at: [0.; 3],
        }];
        let refs: Vec<_> = bodies.iter().zip([0, 2, 4, 6]).collect();
        for style in [Style::Edges, Style::Smooth, Style::Wire] {
            let render = |jobs| {
                let mut r = Raster::new(camera, false);
                r.paint_bodies(&refs, camera, style, &selected, jobs);
                r
            };
            let full = render(1);
            assert!(full.face.iter().any(|&i| i != NONE));
            for jobs in [2, 3, 8] {
                let tiled = render(jobs);
                assert!(tiled.pixels == full.pixels);
                assert!(tiled.depth == full.depth);
                assert!(tiled.face == full.face);
            }
            camera.orbit(0.2, 0.35);
        }
    }

    #[test]
    fn adjacent_translucent_triangles_share_one_boundary() {
        let mat = Material {
            color: [95., 160., 185.],
            opacity: 0.35,
        };
        let vertex = |x: f32, y: f32| Vertex {
            x,
            y,
            depth: x * 0.125 - y * 0.25,
            light: 1.,
        };
        let [a, b, c, d] = [
            vertex(4., 4.),
            vertex(28., 4.),
            vertex(28., 28.),
            vertex(4., 28.),
        ];
        // The pixel centres on the diagonal must have exactly the same
        // opacity as the triangle interiors, irrespective of winding.
        for pair in [
            [[a, b, c], [d, c, a]],
            [[a, b, d], [b, c, d]],
            [[a, d, c], [c, b, a]],
        ] {
            let mut camera = Camera::default();
            camera.size.w = 32.;
            camera.size.h = 32.;
            let mut frame = Raster::new(camera, false);
            let mut raster = frame.full();
            raster.glass();
            for t in pair {
                raster.triangle(t, mat, 0, true, Style::Smooth);
            }
            raster.composite(Style::Smooth);
            for (i, pixel) in raster.pixels.iter().enumerate() {
                let (x, y) = (i % raster.w, i / raster.w);
                if (4..28).contains(&x) && (4..28).contains(&y) {
                    assert_eq!(pixel[3], 89);
                    let depth = (x as f32 + 0.5) * 0.125 - (y as f32 + 0.5) * 0.25;
                    assert!((raster.depth[i] - depth).abs() < 1e-6);
                } else {
                    assert_eq!(pixel[3], 0);
                }
            }
        }
    }
}

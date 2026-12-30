//! Orthographic CAD projection. Compute in millimetres and f64 until the
//! final projection, including cursor rays and the local plane of each sketch.
use super::kernel::{Model, Sketch};
use super::{Point, Rect, Size};

pub(super) type P2 = [f64; 2];
pub(super) type P3 = [f64; 3];
pub(super) const X: P3 = [1., 0., 0.];
pub(super) const Y: P3 = [0., 1., 0.];
pub(super) const Z: P3 = [0., 0., 1.];

pub(super) fn bounds(points: impl Iterator<Item = P3>) -> Option<[P3; 2]> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in points {
        for i in 0..3 {
            min[i] = min[i].min(p[i]);
            max[i] = max[i].max(p[i]);
        }
    }
    (min[0] <= max[0]).then_some([min, max])
}

pub(super) trait Vector: Sized + Copy {
    fn plus(self, b: Self) -> Self;
    fn minus(self, b: Self) -> Self;
    fn dot(self, b: Self) -> f64;
    fn cross(self, b: Self) -> Self;
    fn times(self, f: f64) -> Self;
    fn norm(self) -> f64 {
        self.dot(self).sqrt()
    }
    fn unit(self) -> Self {
        self.times(1.0 / self.norm().max(f64::EPSILON))
    }
    fn rotate(self, around: Self, angle: f64) -> Self {
        let (sn, cs) = angle.sin_cos();
        self.times(cs)
            .plus(around.cross(self).times(sn))
            .plus(around.times(around.dot(self) * (1. - cs)))
    }
}
impl Vector for P3 {
    fn plus(self, b: Self) -> Self {
        [self[0] + b[0], self[1] + b[1], self[2] + b[2]]
    }
    fn minus(self, b: Self) -> Self {
        [self[0] - b[0], self[1] - b[1], self[2] - b[2]]
    }
    fn dot(self, b: Self) -> f64 {
        self[0] * b[0] + self[1] * b[1] + self[2] * b[2]
    }
    fn cross(self, b: Self) -> Self {
        [
            self[1] * b[2] - self[2] * b[1],
            self[2] * b[0] - self[0] * b[2],
            self[0] * b[1] - self[1] * b[0],
        ]
    }
    fn times(self, f: f64) -> Self {
        [self[0] * f, self[1] * f, self[2] * f]
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Plane {
    pub origin: P3,
    pub x: P3,
    pub y: P3,
}

impl From<&Sketch> for Plane {
    fn from(sk: &Sketch) -> Self {
        Self {
            origin: sk.origin,
            x: sk.x,
            y: sk.y,
        }
    }
}

impl Plane {
    pub const XY: Self = Self {
        origin: [0.; 3],
        x: X,
        y: Y,
    };
    pub fn world(self, p: P2) -> P3 {
        self.origin
            .plus(self.x.times(p[0]))
            .plus(self.y.times(p[1]))
    }
    pub fn local(self, p: P3) -> P2 {
        let d = p.minus(self.origin);
        [self.x.dot(d), self.y.dot(d)]
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Camera {
    pub size: Size,
    pub center: P3,
    pub right: P3,
    pub up: P3,
    pub eye: P3,
    pub span: f64,
}

impl Default for Camera {
    fn default() -> Self {
        let mut cam = Self {
            size: Size {
                w: 880.,
                h: 620.,
                scale: 1.,
            },
            center: [0.; 3],
            right: X,
            up: Y,
            eye: Z,
            span: 130.,
        };
        cam.home();
        cam
    }
}

impl Camera {
    pub fn home(&mut self) {
        self.align(X, Z);
        self.orbit(35f64.to_radians(), (-29f64).to_radians());
    }

    pub fn align(&mut self, right: P3, up: P3) {
        self.right = right.unit();
        self.eye = self.right.cross(up).unit();
        self.up = self.eye.cross(self.right).unit();
    }

    pub fn orbit(&mut self, yaw: f64, pitch: f64) {
        let right = self.right.rotate(Z, yaw);
        let up = self.up.rotate(Z, yaw).rotate(right, pitch);
        self.align(right, up);
    }

    pub fn scale(self) -> f64 {
        self.size.w.min(self.size.h).max(1.) as f64 / self.span
    }

    pub fn project(self, p: P3) -> P3 {
        let d = p.minus(self.center);
        let scale = self.scale();
        [
            self.size.w as f64 * 0.5 + d.dot(self.right) * scale,
            self.size.h as f64 * 0.5 - d.dot(self.up) * scale,
            d.dot(self.eye) * scale,
        ]
    }

    pub fn xy(self, p: P3) -> Point {
        let [x, y, _] = self.project(p);
        [x as f32, y as f32]
    }

    // Orthographic projection of a world-space box. Projecting its centre
    // and half extents encloses all eight corners at any orbit angle.
    pub fn intersects(self, [min, max]: [P3; 2], rect: Rect) -> bool {
        let [left, top, width, height] = rect.map(f64::from);
        let [x, y, _] = self.project(min.plus(max).times(0.5));
        let half = max.minus(min).times(0.5 * self.scale());
        let dx = half.dot(self.right.map(f64::abs));
        let dy = half.dot(self.up.map(f64::abs));
        !(x + dx < left || x - dx > left + width || y + dy < top || y - dy > top + height)
    }

    pub fn world(self, [x, y]: Point, depth: f64) -> P3 {
        let k = 1. / self.scale();
        self.center
            .plus(self.right.times((x as f64 - self.size.w as f64 * 0.5) * k))
            .plus(self.up.times((self.size.h as f64 * 0.5 - y as f64) * k))
            .plus(self.eye.times(depth * k))
    }

    pub fn intersect(self, plane: Plane, at: Point) -> Option<P2> {
        let origin = self.world(at, 0.);
        let normal = plane.x.cross(plane.y);
        let den = normal.dot(self.eye);
        if den.abs() < 1e-5 {
            return None;
        }
        let t = normal.dot(plane.origin.minus(origin)) / den;
        Some(plane.local(origin.plus(self.eye.times(t))))
    }

    pub fn pan(&mut self, [dx, dy]: Point) {
        let k = 1. / self.scale();
        self.center = self
            .center
            .minus(self.right.times(dx as f64 * k))
            .plus(self.up.times(dy as f64 * k));
    }

    pub fn zoom(&mut self, at: Point, factor: f64) {
        let anchor = self.world(at, 0.);
        self.span = (self.span / factor).clamp(1e-6, 1e12);
        self.center = self.center.plus(anchor.minus(self.world(at, 0.)));
    }

    pub fn fit(&mut self, model: &Model) {
        let bodies = model.bodies.iter().filter_map(|b| b.bounds).flatten();
        let sketches = model
            .sketches
            .iter()
            .filter(|sk| sk.visible)
            .flat_map(|sk| {
                let plane = Plane::from(sk);
                sk.paths
                    .iter()
                    .flatten()
                    .copied()
                    .chain(sk.points.iter().map(move |(_, p)| plane.world(*p)))
            });
        let clouds = model
            .clouds
            .iter()
            .flat_map(|cloud| cloud.points.iter().map(|p| p.0));
        let Some(extents) = bounds(bodies.chain(sketches).chain(clouds)) else {
            self.center = [0.; 3];
            self.span = 130.;
            return;
        };
        self.fit_bounds(extents);
    }

    pub fn fit_bounds(&mut self, [min, max]: [P3; 2]) {
        self.center = min.plus(max).times(0.5);
        let extent = max.minus(min);
        let ratio = self.size.w.min(self.size.h).max(1.) as f64;
        let width = extent.dot(self.right.map(f64::abs)) * ratio / self.size.w.max(1.) as f64;
        let height = extent.dot(self.up.map(f64::abs)) * ratio / self.size.h.max(1.) as f64;
        let span = width.max(height);
        self.span = if span < 1e-8 {
            60.
        } else {
            (span * 1.4).clamp(1e-6, 1e12)
        };
    }

    pub fn grid_step(self) -> f64 {
        let wanted = 19. / self.scale();
        let unit = 10f64.powf(wanted.log10().floor());
        unit * if wanted < 1.5 * unit {
            1.
        } else if wanted < 3.5 * unit {
            2.
        } else if wanted < 7.5 * unit {
            5.
        } else {
            10.
        }
    }
}

pub(super) fn distance(a: Point, b: Point) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

pub(super) fn on_segment(at: Point, a: Point, b: Point) -> (f32, f32) {
    let d = [b[0] - a[0], b[1] - a[1]];
    let len = d[0] * d[0] + d[1] * d[1];
    let t = (((at[0] - a[0]) * d[0] + (at[1] - a[1]) * d[1]) / len.max(1e-12)).clamp(0., 1.);
    (distance(at, [a[0] + t * d[0], a[1] + t * d[1]]), t)
}

pub(super) fn mm(value: f64) -> String {
    if value.abs() < 5e-10 {
        return "0".into();
    }
    format!("{value:.6}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_cursor_and_plane_coordinates() {
        let mut c = Camera::default();
        let at = [412.3, 130.];
        let before = c.world(at, 0.);
        c.zoom(at, 1.7);
        assert!(c.world(at, 0.).minus(before).norm() < 1e-10);
        c.pan([5., 4.]);
        let plane = Plane {
            origin: [-10., 2., 5.],
            x: Y,
            y: Z,
        };
        let xy = [22.5, -3.125];
        let after = c.intersect(plane, c.xy(plane.world(xy))).unwrap();
        assert!((after[0] - xy[0]).hypot(after[1] - xy[1]) < 0.00003);
        c.align(X, Y);
        assert!(c.intersect(plane, at).is_none());
    }
}

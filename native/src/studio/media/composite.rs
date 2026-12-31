//! The camera is a world-to-stage transform. Lights and adjustment layers
//! operate on premultiplied pixels already painted below them.
use super::*;

impl Source {
    pub(super) fn is_effect(&self) -> bool {
        matches!(self, Self::Light | Self::Camera | Self::Adjustment)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Camera {
    center: Point,
    aspect: f32,
    pub zoom: f32,
    angle: f32,
}

impl Document {
    pub(super) fn camera(&self, time: f64, solo: bool) -> Camera {
        let active = self
            .clips
            .iter()
            .filter(|c| {
                matches!(c.source, Source::Camera)
                    && !c.picture_off
                    && c.contains(time)
                    && self.enabled(c, solo)
            })
            .max_by_key(|c| c.layer);
        let mut view = Camera {
            center: [50., 50.],
            aspect: self.width as f32 / self.height as f32,
            zoom: 1.,
            angle: 0.,
        };
        if let Some(camera) = active {
            let p = camera.pose_at(time);
            let strength = p.alpha / 100. * camera.visual_envelope(time);
            view.center = [50. + (p.x - 50.) * strength, 50. + (p.y - 50.) * strength];
            view.zoom = 1. + (p.w / 100. - 1.) * strength;
            view.angle = p.angle * strength;
        }
        view
    }
}
impl Camera {
    pub(super) fn project(self, mut p: Pose) -> Pose {
        if self.center == [50., 50.] && self.zoom == 1. && self.angle == 0. {
            return p;
        }
        let (sin, cos) = self.angle.to_radians().sin_cos();
        let (x, y) = ((p.x - self.center[0]) * self.aspect, p.y - self.center[1]);
        p.x = 50. + (cos * x + sin * y) * self.zoom / self.aspect;
        p.y = 50. + (cos * y - sin * x) * self.zoom;
        p.angle -= self.angle;
        p.w *= self.zoom;
        p.h *= self.zoom;
        p
    }
    pub(super) fn inverse_delta(self, [dx, dy]: Point) -> Point {
        let (sin, cos) = self.angle.to_radians().sin_cos();
        [
            (cos * dx - sin * dy / self.aspect) / self.zoom,
            (cos * dy + sin * dx * self.aspect) / self.zoom,
        ]
    }
    pub(super) fn world(self, [u, v]: Point) -> Point {
        let [x, y] = self.inverse_delta([u - 0.5, v - 0.5]);
        [self.center[0] / 100. + x, self.center[1] / 100. + y]
    }
}

pub(super) fn grade(pixel: &mut [u8; 4], c: &Clip, strength: f32) {
    let y = pixel[0] as f32 * 0.2126 + pixel[1] as f32 * 0.7152 + pixel[2] as f32 * 0.0722;
    let max = pixel[3] as f32;
    for ch in &mut pixel[..3] {
        let val = *ch as f32;
        let sat = y + (val - y) * (c.saturation / 100.);
        let out = ((sat - max / 2.) * (c.contrast / 100.) + max * (0.5 + c.brightness / 100.))
            .clamp(0., max);
        *ch = (val + (out - val) * strength).round() as u8;
    }
}

pub(super) fn apply(surface: &mut tiny_skia::Pixmap, c: &Clip, p: Pose, strength: f32) {
    let (width, height) = (surface.width() as usize, surface.height() as usize);
    let (cx, cy) = (p.x * width as f32 / 100., p.y * height as f32 / 100.);
    let (rx, ry) = (p.w * width as f32 / 200., p.h * height as f32 / 200.);
    let (sin, cos) = p.angle.to_radians().sin_cos();
    let (ex, ey) = (
        cos.abs() * rx + sin.abs() * ry,
        sin.abs() * rx + cos.abs() * ry,
    );
    let left = ((cx - ex).floor() as usize).min(width);
    let right = ((cx + ex).ceil() as usize).min(width);
    let top = ((cy - ey).floor() as usize).min(height);
    let bottom = ((cy + ey).ceil() as usize).min(height);
    let light = matches!(c.source, Source::Light);
    let rgb = [16, 8, 0].map(|shift| ((c.color >> shift) & 255) as f32 / 255.);
    let pixels = surface.data_mut().as_chunks_mut::<4>().0;
    for row in top..bottom {
        let y = row as f32 + 0.5 - cy;
        for (i, pixel) in pixels[row * width + left..row * width + right]
            .iter_mut()
            .enumerate()
        {
            let x = (left + i) as f32 + 0.5 - cx;
            let u = (cos * x + sin * y) / rx;
            let v = (cos * y - sin * x) / ry;
            if light {
                let weight = 1. - u * u - v * v;
                if weight <= 0. {
                    continue;
                }
                let a = pixel[3] as f32;
                for (ch, tint) in pixel.iter_mut().zip(rgb) {
                    let value = *ch as f32;
                    *ch = (value + (a - value) * tint * strength * weight * weight).round() as u8;
                }
            } else if u.abs() <= 1. && v.abs() <= 1. {
                grade(pixel, c, strength);
            }
        }
    }
}

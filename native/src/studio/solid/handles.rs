//! Dimension and translation arrows are projected with the same camera as
//! the faces. A drag changes the field only. On release the kernel computes
//! one exact preview on a scratch design, and Apply commits one history step.
use super::*;

const AXES: [(P3, &str, Color); 3] = [(X, "X", 0xff7668), (Y, "Y", 0x59dfab), (Z, "Z", 0x66bcff)];

#[derive(Clone, Copy)]
pub(super) struct Handle {
    pub key: &'static str,
    start: Point,
    pub tip: Point,
    unit: Point,
    pixels_per_mm: f64,
    value: f64,
    color: Color,
    label: &'static str,
}

impl Handle {
    fn at(self, along: f32, side: f32) -> Point {
        let [dx, dy] = self.unit;
        [
            self.tip[0] + along * dx - side * dy,
            self.tip[1] + along * dy + side * dx,
        ]
    }

    fn draw(self, scene: &mut Scene, active: bool) {
        let color = if active { render::GOLD } else { self.color };
        scene.line(self.start, self.tip, 5., render::BACK);
        scene.line(self.start, self.tip, 2.5, color);
        scene.polygon(
            vec![self.at(-13., -6.), self.at(3., 0.), self.at(-13., 6.)],
            render::BACK,
        );
        scene.polygon(
            vec![self.at(-12., -4.5), self.tip, self.at(-12., 4.5)],
            color,
        );
        let [x, y] = self.at(13., 0.);
        scene.circle([x, y], 10., render::BACK);
        scene.text([x - 4., y - 8.], self.label, 12., color);
        if active {
            let value = format!("{} mm", mm(self.value));
            let width = 7. * value.len() as f32 + 16.;
            scene.rect([x - width / 2., y + 15., width, 23.], render::BACK);
            scene.text([x - width / 2. + 8., y + 18.], value, 12., color);
        }
    }
}

impl Solid {
    fn numeric(&self, key: &str) -> Option<f64> {
        self.field(key)
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && n.abs() < 1e12)
    }

    fn base(&self) -> Option<P3> {
        Some([self.numeric("x")?, self.numeric("y")?, self.numeric("z")?])
    }

    fn cylinder_axes(&self) -> [P3; 3] {
        match self.axis {
            "X" => [Y, Z, X],
            "Y" => [Z, X, Y],
            _ => [X, Y, Z],
        }
    }

    // Dimension guides respond to typing and dragging without evaluating a
    // Boolean. Hide them when an input expression needs kernel evaluation.
    fn draft(&self, scene: &mut Scene) -> Option<()> {
        let o = self.base()?;
        let radius = self.numeric("radius");
        let mut path = |pts: Vec<P3>| {
            let projected: Vec<_> = pts.into_iter().map(|p| self.camera.xy(p)).collect();
            if projected
                .iter()
                .flatten()
                .all(|v| v.is_finite() && v.abs() < 1e6)
            {
                scene.path(projected, 1.1, 0x75b0da);
            }
        };
        let ring = |o: P3, x: P3, y: P3, r: f64| {
            (0..=80)
                .map(|i| {
                    let (s, c) = (std::f64::consts::TAU * i as f64 / 80.).sin_cos();
                    o.plus(x.times(r * c)).plus(y.times(r * s))
                })
                .collect::<Vec<_>>()
        };
        match self.tool {
            Tool::Box => {
                let x = X.times(self.numeric("length")?);
                let y = Y.times(self.numeric("width")?);
                let z = Z.times(self.numeric("height")?);
                let bottom = [o, o.plus(x), o.plus(x).plus(y), o.plus(y), o];
                path(bottom.to_vec());
                path(bottom.map(|p| p.plus(z)).to_vec());
                for &p in &bottom[..4] {
                    path(vec![p, p.plus(z)]);
                }
            }
            Tool::Cylinder | Tool::Cone => {
                let [x, y, z] = self.cylinder_axes();
                let r = radius?;
                let h = z.times(self.numeric("height")?);
                path(ring(o, x, y, r));
                let top = if self.tool == Tool::Cone {
                    self.numeric("top_radius")?
                } else {
                    r
                };
                if top > 0. {
                    path(ring(o.plus(h), x, y, top));
                }
                for d in [x, y, x.times(-1.), y.times(-1.)] {
                    path(vec![o.plus(d.times(r)), o.plus(h).plus(d.times(top))]);
                }
            }
            Tool::Torus => {
                let (a, b) = (self.numeric("major")?, self.numeric("minor")?);
                for r in [a - b, a + b] {
                    path(ring(o, X, Y, r));
                }
                for d in [X, Y, X.times(-1.), Y.times(-1.)] {
                    path(ring(o.plus(d.times(a)), d, Z, b));
                }
            }
            Tool::Sphere => {
                let r = radius?;
                for (x, y) in [(X, Y), (X, Z), (Y, Z), (self.camera.right, self.camera.up)] {
                    path(ring(o, x, y, r));
                }
            }
            Tool::Hole
                if self.field("hole_type") != "thread"
                    && matches!(self.selected.last(), Some(Selection::Face { .. })) =>
            {
                let (_, n) = self.extrusion_origin()?;
                let x = n.cross(if n[2].abs() < 0.9 { Z } else { Y }).unit();
                let y = n.cross(x);
                path(ring(o, x, y, self.numeric("diameter")? * 0.5));
                if matches!(self.field("hole_type"), "counterbore" | "countersink") {
                    path(ring(o, x, y, self.numeric("head_diameter")? * 0.5));
                }
            }
            _ => {}
        }
        Some(())
    }

    fn extrusion_origin(&self) -> Option<(P3, P3)> {
        if let Some(Selection::Face { body, index, at }) = self.selected.last() {
            let b = self.model.body(body)?;
            let f = b.facets.iter().find(|f| f.face == *index)?;
            let [p, q, r] = f.vertices.map(|i| b.points[i as usize].at);
            let normal = q.minus(p).cross(r.minus(p)).unit();
            if normal.norm() < 0.99 {
                return None;
            }
            return Some((*at, normal));
        }
        let sk = self.model.sketch(self.profile()?)?;
        let center = bounds(sk.paths.iter().flatten().copied())
            .map_or(sk.origin, |[a, b]| a.plus(b).times(0.5));
        Some((center, sk.x.cross(sk.y).unit()))
    }

    pub(super) fn handles(&self) -> Vec<Handle> {
        let mut list = vec![];
        let cam = self.camera;
        let mut add =
            |key: &'static str, origin: P3, axis: P3, label: &'static str, color: Color| {
                let Some(value) = self.numeric(key) else {
                    return;
                };
                let d = [axis.dot(cam.right), -axis.dot(cam.up)];
                let mag = d[0].hypot(d[1]);
                // A face normal points at the viewer in a top/front/side view.
                // Keep a vertical distance control even in that projection.
                let (unit, scale) = if mag < 0.08 {
                    if !matches!(
                        self.tool,
                        Tool::Extrude | Tool::Dome | Tool::Press | Tool::Offset
                    ) {
                        return;
                    }
                    ([0., -1.], axis.norm())
                } else {
                    ([(d[0] / mag) as f32, (d[1] / mag) as f32], mag)
                };
                let pixels_per_mm = scale * cam.scale();
                let start = cam.xy(origin);
                let length = if self.tool == Tool::Move {
                    60.
                } else {
                    (value * pixels_per_mm) as f32 + 28.
                };
                let tip = [start[0] + unit[0] * length, start[1] + unit[1] * length];
                if !start
                    .iter()
                    .chain(&tip)
                    .all(|v| v.is_finite() && v.abs() < 1e7)
                {
                    return;
                }
                list.push(Handle {
                    key,
                    start,
                    tip,
                    unit,
                    pixels_per_mm,
                    value,
                    color,
                    label,
                });
            };
        match self.tool {
            Tool::Move | Tool::Box => {
                let Some(mut origin) = self.base() else {
                    return list;
                };
                let keys = if self.tool == Tool::Move {
                    let Ok(names) = self.targets() else {
                        return list;
                    };
                    let Some([min, max]) = bounds(
                        names
                            .iter()
                            .filter_map(|name| self.model.body(name)?.bounds)
                            .flatten(),
                    ) else {
                        return list;
                    };
                    origin = origin.plus(min.plus(max).times(0.5));
                    ["x", "y", "z"]
                } else {
                    ["length", "width", "height"]
                };
                for (key, (axis, label, color)) in keys.into_iter().zip(AXES) {
                    add(key, origin, axis, label, color);
                }
            }
            Tool::Press | Tool::Dome | Tool::Offset
                if matches!(self.selected.last(), Some(Selection::Face { .. })) =>
            {
                if let Some((origin, normal)) = self.extrusion_origin() {
                    let key = if self.tool == Tool::Dome {
                        "height"
                    } else {
                        "distance"
                    };
                    add(key, origin, normal, "D", render::ACCENT);
                }
            }
            Tool::Torus => {
                if let (Some(o), Some(r)) = (self.base(), self.numeric("major")) {
                    let (radial, other) = if X.dot(cam.right).abs() > Y.dot(cam.right).abs() {
                        (X, Y)
                    } else {
                        (Y, X)
                    };
                    add("major", o, radial, "R", render::GOLD);
                    add("minor", o.plus(other.times(r)), other, "r", render::ACCENT);
                }
            }
            Tool::Extrude => {
                let Some((origin, normal)) = self.extrusion_origin() else {
                    return list;
                };
                let Some(offset) = self.numeric("start_offset") else {
                    return list;
                };
                let origin = origin.plus(normal.times(offset));
                let factor = match self.direction {
                    "negative" => -1.,
                    "symmetric" => 0.5,
                    _ => 1.,
                };
                add(
                    "distance",
                    origin,
                    normal.times(factor),
                    "D",
                    render::ACCENT,
                );
                if self.direction != "symmetric" && !self.field("distance2").is_empty() {
                    add(
                        "distance2",
                        origin,
                        normal.times(-factor),
                        "D",
                        render::GOLD,
                    );
                }
            }
            Tool::Cylinder | Tool::Sphere | Tool::Cone => {
                let Some(origin) = self.base() else {
                    return list;
                };
                let mut radial = cam.right;
                if matches!(self.tool, Tool::Cylinder | Tool::Cone) {
                    let [x, y, z] = self.cylinder_axes();
                    radial = if x.dot(cam.right).abs() > y.dot(cam.right).abs() {
                        x
                    } else {
                        y
                    };
                    if radial.dot(cam.right) < 0. {
                        radial = radial.times(-1.);
                    }
                    add("height", origin, z, "H", render::ACCENT);
                    if self.tool == Tool::Cone
                        && let Some(h) = self.numeric("height")
                    {
                        add(
                            "top_radius",
                            origin.plus(z.times(h)),
                            radial.times(-1.),
                            "r",
                            render::GOLD,
                        );
                    }
                }
                add("radius", origin, radial, "R", render::GOLD);
            }
            _ => {}
        }
        list
    }

    pub(super) fn handle_at(&self, point: Point) -> Option<Handle> {
        if render::compass_hit(self.camera, point).is_some() {
            return None;
        }
        self.handles()
            .into_iter()
            .filter_map(|handle| {
                let (d, t) = on_segment(point, handle.start, handle.at(13., 0.));
                (d <= 10. && t > 0.14).then_some((d, handle))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|item| item.1)
    }

    pub(super) fn drag_handle(&mut self, handle: Handle, start: Point, p: Pointer) {
        let delta = (p.at[0] - start[0]) * handle.unit[0] + (p.at[1] - start[1]) * handle.unit[1];
        let mut value = handle.value + delta as f64 / handle.pixels_per_mm;
        if !p.alt && self.snap {
            let step = self.camera.grid_step() * 0.1;
            value = (value / step).round() * step;
        }
        if handle.key == "top_radius" {
            value = value.max(0.);
        } else if matches!(
            self.tool,
            Tool::Box | Tool::Cylinder | Tool::Sphere | Tool::Cone | Tool::Torus | Tool::Dome
        ) {
            value = value.max(0.000001);
        }
        self.dismiss_preview();
        self.fields.insert(handle.key.into(), mm(value));
    }

    pub(super) fn draw_handles(&self, scene: &mut Scene) {
        if self.preview.is_none() {
            self.draft(scene);
        }
        let active = self
            .drag
            .filter(|d| d.moved)
            .and_then(|d| d.handle)
            .map(|h| h.key);
        let handles = self.handles();
        for handle in &handles {
            handle.draw(scene, active == Some(handle.key));
        }
        if let Some(handle) = handles.first() {
            scene.circle(handle.start, 5., render::BACK);
            scene.circle(handle.start, 3., 0xedf7ff);
        }
    }
}

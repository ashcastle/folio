//! GPUI sketch entities and live construction guides. Both mouse gestures
//! and exact property fields commit through the same CAD command.
use super::*;
use render::{ACCENT, GOLD};
use std::f64::consts::TAU;

fn segment_distance(at: Point, cam: Camera, path: &[P3]) -> f32 {
    path.windows(2)
        .map(|p| on_segment(at, cam.xy(p[0]), cam.xy(p[1])).0)
        .fold(f32::INFINITY, f32::min)
}

fn arc(a: P2, m: P2, b: P2) -> Vec<P2> {
    let [x, y] = [m[0] - a[0], m[1] - a[1]];
    let [u, v] = [b[0] - a[0], b[1] - a[1]];
    let d = 2. * (x * v - y * u);
    if d.abs() < 1e-10 {
        return vec![a, m, b];
    }
    let p2 = x * x + y * y;
    let q2 = u * u + v * v;
    let c = [a[0] + (v * p2 - y * q2) / d, a[1] + (x * q2 - u * p2) / d];
    let r = (a[0] - c[0]).hypot(a[1] - c[1]);
    let angle = |p: P2| (p[1] - c[1]).atan2(p[0] - c[0]);
    let start = angle(a);
    let mut sweep = (angle(b) - start).rem_euclid(TAU);
    if (angle(m) - start).rem_euclid(TAU) > sweep {
        sweep -= TAU;
    }
    (0..=72)
        .map(|i| {
            let angle = start + sweep * i as f64 / 72.;
            [c[0] + angle.cos() * r, c[1] + angle.sin() * r]
        })
        .collect()
}

impl Solid {
    pub(super) fn sketch_pos(&self, at: Point, snap: bool) -> Option<P2> {
        let sk = self.model.active_sketch()?;
        let frame = Plane::from(sk);
        let uv = self.camera.intersect(frame, at)?;
        if !snap || !self.snap {
            return Some(uv);
        }
        let mut found = None;
        let mut nearest = 8.;
        for (_, p) in &sk.points {
            let d = distance(self.camera.xy(frame.world(*p)), at);
            if d < nearest {
                nearest = d;
                found = Some(*p);
            }
        }
        let step = self.camera.grid_step();
        Some(found.unwrap_or_else(|| uv.map(|u| (u / step).round() * step)))
    }

    pub(super) fn sketch_pick(&self, at: Point) -> Option<Selection> {
        let sk = self.model.active_sketch()?;
        let frame = Plane::from(sk);
        let mut pick = None;
        let mut d = 7.;
        if !self.tool.trims() {
            for (id, p) in &sk.points {
                let dist = distance(self.camera.xy(frame.world(*p)), at);
                if dist < d {
                    d = dist;
                    pick = Some(Selection::Point(id.clone()));
                }
            }
        }
        if pick.is_some() {
            return pick;
        }
        for (line, path) in sk.lines.iter().zip(&sk.paths) {
            let dist = segment_distance(at, self.camera, path);
            if dist < d && !line.0.is_empty() {
                d = dist;
                pick = Some(Selection::Curve(line.0.clone()));
            }
        }
        pick
    }

    pub(super) fn trim_at(&mut self, at: Point) -> Result<()> {
        let Some(Selection::Curve(id)) = self.sketch_pick(at) else {
            bail!("편집할 곡선을 클릭하세요.")
        };
        // A grid snap could jump to the opposite side of an intersection.
        let pos = self
            .sketch_pos(at, false)
            .context("스케치를 정면에서 보세요.")?;
        let (cmd, params) = match self.tool {
            Tool::Trim => ("sketch.trim", json!({"curve":id,"at":pos})),
            Tool::Extend => ("sketch.extend", json!({"curve":id,"at":pos})),
            Tool::Break => ("sketch.break", json!({"curve":id,"points":[pos]})),
            _ => return Ok(()),
        };
        self.change(cmd, params)?;
        self.selected.clear();
        Ok(())
    }

    pub(super) fn sketch_under(&self, at: Point) -> Option<u64> {
        self.model
            .sketches
            .iter()
            .rev()
            .find(|s| {
                s.visible
                    && s.paths
                        .iter()
                        .any(|line| segment_distance(at, self.camera, line) < 5.)
            })
            .map(|s| s.feature)
    }

    fn set_xy(&mut self, keys: [&str; 2], p: P2) {
        for (key, value) in keys.into_iter().zip(p) {
            self.fields.insert(key.into(), value.to_string());
        }
    }

    pub(super) fn draw_at(&mut self, p: P2) -> Result<()> {
        if self.tool == Tool::Spline {
            ensure!(
                self.anchors.len() < 500,
                "맞춤점은 500개까지 추가할 수 있습니다."
            );
            if self.anchors.last() != Some(&p) {
                self.anchors.push(p);
            }
            return Ok(());
        }
        if self.anchors.is_empty() {
            self.set_xy(["x", "y"], p);
            if matches!(self.tool, Tool::Point | Tool::Text) {
                return self.apply_drawing();
            }
            self.anchors.push(p);
            return Ok(());
        }
        let a = self.anchors[0];
        let radius = (p[0] - a[0]).hypot(p[1] - a[1]);
        ensure!(radius > 1e-9, "첫 점과 다른 위치를 선택하세요.");
        self.set_xy(["x", "y"], a);
        match self.tool {
            Tool::Arc if self.anchors.len() == 1 => {
                self.set_xy(["xm", "ym"], p);
                self.anchors.push(p);
                return Ok(());
            }
            Tool::Circle | Tool::Polygon => {
                self.fields.insert("radius".into(), radius.to_string());
            }
            Tool::Rect
            | Tool::Line
            | Tool::Arc
            | Tool::CenterRect
            | Tool::RoundedRect
            | Tool::Diameter
            | Tool::Ellipse
            | Tool::Slot => self.set_xy(["x2", "y2"], p),
            _ => return Ok(()),
        }
        let closed = self.tool == Tool::Line
            && self.model.active_sketch().is_some_and(|sk| {
                sk.points
                    .iter()
                    .any(|(_, at)| (at[0] - p[0]).hypot(at[1] - p[1]) < 1e-8)
            });
        self.apply_drawing()?;
        if self.tool == Tool::Line && !closed {
            self.anchors.push(p);
            self.set_xy(["x", "y"], p);
        }
        Ok(())
    }

    pub(super) fn draw_sketches(&self, scene: &mut Scene) {
        let cam = self.camera;
        let visible = |p: Point| {
            p[0] >= -7. && p[1] >= -7. && p[0] <= cam.size.w + 7. && p[1] <= cam.size.h + 7.
        };
        let route = self.path_sketch().map(|sk| sk.feature);
        for sk in self
            .preview
            .as_ref()
            .unwrap_or(&self.model)
            .sketches
            .iter()
            .filter(|sk| sk.visible)
        {
            let active = self.model.active == Some(sk.feature);
            let marked = !active
                && (self.feature == Some(sk.feature)
                    || self.sections.contains(&sk.feature)
                    || self.guides.contains(&sk.feature)
                    || route == Some(sk.feature));
            for ((id, construction, fixed), line) in sk.lines.iter().zip(&sk.paths) {
                let picked = active
                    && self
                        .selected
                        .iter()
                        .any(|s| matches!(s,Selection::Curve(k) if k==id));
                let color = if picked || marked {
                    GOLD
                } else if !active {
                    0x82b1d0
                } else if *construction {
                    0x7996b0
                } else if *fixed {
                    0x76d4ae
                } else {
                    ACCENT
                };
                let width = if picked {
                    3.2
                } else if *construction {
                    1.1
                } else {
                    1.9
                };
                if line.len() > 1 {
                    scene.path(line.iter().map(|&p| cam.xy(p)).collect(), width, color);
                }
            }
            if !active {
                continue;
            }
            let frame = Plane::from(sk);
            let origin = cam.xy(sk.origin);
            if visible(origin) {
                scene.circle(origin, 4.5, 0xf9b776);
                scene.circle(origin, 2., render::BACK);
            }
            for (id, p) in &sk.points {
                let screen = cam.xy(frame.world(*p));
                if !visible(screen) {
                    continue;
                }
                let picked = self
                    .selected
                    .iter()
                    .any(|s| matches!(s,Selection::Point(k) if k==id));
                scene.circle(
                    screen,
                    if picked { 5. } else { 3. },
                    if picked { GOLD } else { 0xceedfc },
                );
            }
            if let Some(grip) = self.drag.filter(|d| d.grip && d.moved)
                && let Some(p) = self.cursor
            {
                let to = cam.xy(frame.world(p));
                scene.line(grip.start, to, 1.6, GOLD);
                scene.circle(to, 4., GOLD);
                scene.text(
                    [to[0] + 8., to[1] + 8.],
                    format!("{}, {} mm", mm(p[0]), mm(p[1])),
                    12.,
                    GOLD,
                );
            }
            if self.tool.drawing()
                && let Some(p) = self.cursor
            {
                self.draw_preview(scene, frame, p);
            }
        }
    }

    fn draw_preview(&self, scene: &mut Scene, frame: Plane, cursor: P2) {
        let project = |p| self.camera.xy(frame.world(p));
        let at = project(cursor);
        let mut caption = format!("{}, {} mm", mm(cursor[0]), mm(cursor[1]));
        if let Some(&a) = self.anchors.first() {
            let dx = cursor[0] - a[0];
            let dy = cursor[1] - a[1];
            let r = dx.hypot(dy);
            let path = match self.tool {
                Tool::Spline => {
                    caption = format!("맞춤점 {}개 · Enter 완료", self.anchors.len());
                    self.anchors.iter().copied().chain([cursor]).collect()
                }
                Tool::CenterRect => {
                    caption = format!("{} × {} mm", mm(dx.abs() * 2.), mm(dy.abs() * 2.));
                    let start = [a[0] - dx, a[1] - dy];
                    vec![
                        start,
                        [cursor[0], start[1]],
                        cursor,
                        [start[0], cursor[1]],
                        start,
                    ]
                }
                Tool::Diameter | Tool::Ellipse | Tool::Slot if r > 1e-9 => {
                    let radius = if self.tool == Tool::Diameter {
                        r / 2.
                    } else if self.tool == Tool::Slot {
                        self.field("width").parse::<f64>().unwrap_or(0.) * 0.5
                    } else {
                        self.field("radius").parse::<f64>().unwrap_or(0.)
                    };
                    let minor = if radius.is_finite() { radius } else { 0. };
                    let major = if self.tool == Tool::Ellipse { r } else { minor };
                    let mid = [(cursor[0] + a[0]) * 0.5, (cursor[1] + a[1]) * 0.5];
                    let n = if self.tool == Tool::Slot { 98 } else { 96 };
                    (0..=n)
                        .map(|i| {
                            let (center, j) = if self.tool == Tool::Ellipse {
                                (a, i)
                            } else if self.tool == Tool::Diameter {
                                (mid, i)
                            } else if i <= 48 {
                                (cursor, i)
                            } else if i <= 97 {
                                (a, i - 1)
                            } else {
                                (cursor, 0)
                            };
                            let t = TAU * (j as f64 / 96. - 0.25);
                            let (along, across) = (t.cos() * major / r, t.sin() * minor / r);
                            [
                                center[0] + dx * along - dy * across,
                                center[1] + dy * along + dx * across,
                            ]
                        })
                        .collect()
                }
                Tool::Rect | Tool::RoundedRect => {
                    caption = format!("{} × {} mm", mm(dx.abs()), mm(dy.abs()));
                    if self.tool == Tool::RoundedRect
                        && let Ok(radius) = self.number("radius")
                        && radius > 0.
                        && 2. * radius < dx.abs().min(dy.abs())
                    {
                        let (left, right) =
                            (a[0].min(cursor[0]) + radius, a[0].max(cursor[0]) - radius);
                        let (bottom, top) =
                            (a[1].min(cursor[1]) + radius, a[1].max(cursor[1]) - radius);
                        let mut path = vec![];
                        for (i, [x, y]) in
                            [[right, top], [left, top], [left, bottom], [right, bottom]]
                                .into_iter()
                                .enumerate()
                        {
                            for j in 0..=12 {
                                let t = TAU * (i * 12 + j) as f64 / 48.;
                                path.push([x + radius * t.cos(), y + radius * t.sin()]);
                            }
                        }
                        path.push(path[0]);
                        path
                    } else {
                        vec![a, [cursor[0], a[1]], cursor, [a[0], cursor[1]], a]
                    }
                }
                Tool::Circle | Tool::Polygon => {
                    caption = format!("R {} mm", mm(r));
                    let sides = if self.tool == Tool::Circle {
                        96
                    } else {
                        self.field("sides")
                            .parse::<usize>()
                            .unwrap_or(6)
                            .clamp(3, 200)
                    };
                    scene.line(project(a), at, 1., 0xb79461);
                    (0..=sides)
                        .map(|i| {
                            let t = TAU * i as f64 / sides as f64;
                            [a[0] + t.cos() * r, a[1] + t.sin() * r]
                        })
                        .collect()
                }
                Tool::Arc if self.anchors.len() == 2 => arc(a, self.anchors[1], cursor),
                _ => {
                    caption = format!("{} mm", mm(r));
                    vec![a, cursor]
                }
            };
            scene.path(path.into_iter().map(project).collect(), 1.65, GOLD);
            for &point in &self.anchors {
                scene.circle(project(point), 3.5, GOLD);
            }
        }
        scene.line([at[0] - 7., at[1]], [at[0] + 7., at[1]], 1.2, GOLD);
        scene.line([at[0], at[1] - 7.], [at[0], at[1] + 7.], 1.2, GOLD);
        let w = (caption.chars().count() as f32 * 7.6 + 12.).max(85.);
        let x = (at[0] + 15.).min(self.camera.size.w - w - 4.).max(4.);
        let y = (at[1] + 14.).min(self.camera.size.h - 28.).max(4.);
        scene.rect([x, y, w, 22.], 0x101c2b);
        scene.text([x + 6., y + 3.5], caption, 12., GOLD);
    }

    pub(super) fn draw_labels(&self, scene: &mut Scene) {
        let cam = self.camera;
        if cam.size.w < 210. || cam.size.h < 135. {
            return;
        }
        let h = cam.size.h;
        let step = cam.grid_step();
        let length = (step * cam.scale() * 4.) as f32;
        let y = h - 21.;
        scene.rect([12., h - 47., length + 18., 36.], 0x101c2b);
        scene.text(
            [20., y - 21.],
            format!("{} mm", mm(step * 4.)),
            11.,
            0xc7d8ec,
        );
        scene.line([20., y], [20. + length, y], 1.2, 0xd8e8fb);
        for i in 0..=4 {
            let x = 20. + i as f32 * length / 4.;
            scene.line([x, y - 3.], [x, y + 3.], 1., 0xd8e8fb);
        }
        if self.preview.is_some() {
            scene.rect([12., 12., 84., 28.], 0x101c2b);
            scene.text([24., 18.], "미리보기", 12., GOLD);
        }
        if let Some(sk) = self.model.active_sketch() {
            scene.rect([12., 12., 174., 28.], 0x101c2b);
            scene.text(
                [20., 18.],
                format!("스케치 · 영역 {} · 자유도 {}", sk.profiles, sk.dof),
                12.,
                ACCENT,
            );
        } else if self.preview.is_none()
            && self.selected.is_empty()
            && self.model.bodies.is_empty()
            && self.model.sketches.is_empty()
            && self.model.clouds.is_empty()
        {
            let at = cam.xy([0.; 3]);
            scene.circle(at, 5., 0x99bacd);
            scene.circle(at, 2.5, render::BACK);
            scene.text([at[0] + 11., at[1] + 8.], "원점", 11., 0x9eb4cf);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arc_follows_through_point() {
        let points = arc([-10., 0.], [0., 10.], [10., 0.]);
        assert!((points[36][1] - 10.).abs() < 1e-9);
        assert!((points[72][0] - 10.).abs() < 1e-9);
    }
}

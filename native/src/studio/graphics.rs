//! Native drawing tools share canvas navigation, preview gestures, typed
//! coordinates, selection handles and the inspector. Their own Rust engines
//! own all geometry, document history, file codecs and final pixels.
mod cad;
mod design;
mod fig;
#[cfg(test)]
mod tests;
mod vector;

use super::{api::*, history::History};
use anyhow::{Context, Result, bail, ensure};
use image::RgbaImage;
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

type XY = [f64; 2];
type Area = [f64; 4]; // left, top, right, bottom in drawing coordinates
const BG: u32 = 0xe1e8f2;
const SELECT: u32 = 0x1262c4;

pub fn open(id: &str, path: Option<&Path>) -> Result<Box<dyn Editor>> {
    let model: Box<dyn Model> = match id {
        "cad" => Box::new(cad::Cad::open(path)?),
        "vector" => Box::new(vector::Vector::open(path)?),
        "fig" => Box::new(fig::Fig::open(path)?),
        "design" => Box::new(design::Design::open(path)?),
        _ => bail!("도면 또는 디자인 도구를 선택하세요."),
    };
    Ok(Box::new(Board::new(model)))
}

trait Model {
    fn extension(&self) -> &'static str;
    fn tools(&self) -> &'static [(&'static str, &'static str)];
    fn options(&self) -> Vec<Control>;
    fn bounds(&self) -> Area;
    fn selected(&self) -> Vec<Area>;
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()>;
    fn render(&self, camera: Camera) -> Result<RgbaImage>;
    /// Returns true only after committing an engine undo step.
    fn apply(&mut self, cmd: &str, args: &Params) -> Result<bool>;
    fn undo(&mut self, redo: bool) -> Result<()>;
    fn write(&mut self, path: &Path, format: &str) -> Result<()>;
    fn y_up(&self) -> bool {
        false
    }
    fn can_replace(&self) -> bool {
        true
    }
    fn import(&mut self, _: &Path, _: &Params) -> Result<()> {
        bail!("이 파일은 열기 메뉴에서 여세요.")
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Camera {
    center: XY,
    zoom: f64,
    y: f64,
    width: u32,
    height: u32,
}
impl Camera {
    fn fit(&mut self, area: Area) {
        let [x0, y0, x1, y1] = area;
        if area.iter().all(|n| n.is_finite()) && x1 >= x0 && y1 >= y0 {
            self.center = [x0 * 0.5 + x1 * 0.5, y0 * 0.5 + y1 * 0.5];
            self.zoom = (0.84
                * (self.width as f64 / (x1 - x0).max(1.))
                    .min(self.height as f64 / (y1 - y0).max(1.)))
            .clamp(0.000001, 10000.);
        }
    }
    fn screen(&self, [x, y]: XY) -> Point {
        [
            (self.width as f64 * 0.5 + (x - self.center[0]) * self.zoom) as f32,
            (self.height as f64 * 0.5 + (y - self.center[1]) * self.zoom * self.y) as f32,
        ]
    }
    fn world(&self, [x, y]: Point) -> XY {
        [
            self.center[0] + (x as f64 - self.width as f64 * 0.5) / self.zoom,
            self.center[1] + (y as f64 - self.height as f64 * 0.5) * self.y / self.zoom,
        ]
    }
    fn rect(&self, [x0, y0, x1, y1]: Area) -> Rect {
        let a = self.screen([x0, y0]);
        let b = self.screen([x1, y1]);
        [
            a[0].min(b[0]),
            a[1].min(b[1]),
            (b[0] - a[0]).abs(),
            (b[1] - a[1]).abs(),
        ]
    }
    fn scale(&self, scale: f32) -> Self {
        let mut result = *self;
        let ratio = scale
            .clamp(1., 2.)
            .min(4096. / self.width.max(self.height) as f32)
            .min((8_000_000. / (self.width as f32 * self.height as f32)).sqrt());
        result.width = ((self.width as f32 * ratio).round() as u32).max(1);
        result.height = ((self.height as f32 * ratio).round() as u32).max(1);
        result.zoom *= ratio as f64;
        result
    }
}

struct Params {
    start: XY,
    end: XY,
    fill: String,
    stroke: String,
    weight: f64,
    text: String,
    size: f64,
    angle: f64,
    detail: String,
}
impl Params {
    fn rect(&self) -> Area {
        let [x, y] = self.start;
        let [u, v] = self.end;
        [x.min(u), y.min(v), x.max(u), y.max(v)]
    }
    fn delta(&self) -> XY {
        [self.end[0] - self.start[0], self.end[1] - self.start[1]]
    }
    fn length(&self) -> f64 {
        let [a, b] = self.delta();
        a.hypot(b)
    }
}
fn value(text: &str) -> Result<f64> {
    let v: f64 = text.trim().parse().context("숫자를 입력하세요.")?;
    ensure!(
        v.is_finite() && v.abs() <= 1.0e9,
        "좌표나 크기가 범위를 벗어났습니다."
    );
    Ok(v)
}
fn xy(text: &str) -> Result<XY> {
    let mut parts = text.split([',', ' ']).filter(|s| !s.is_empty());
    let point = [
        value(parts.next().context("X, Y를 입력하세요.")?)?,
        value(parts.next().context("X, Y를 입력하세요.")?)?,
    ];
    ensure!(parts.next().is_none(), "좌표는 X, Y로 입력하세요.");
    Ok(point)
}
fn color(text: &str) -> Result<String> {
    let s = text.trim().trim_start_matches('#');
    ensure!(
        s.len() == 6 && s.bytes().all(|c| c.is_ascii_hexdigit()),
        "색상은 #2563EB처럼 입력하세요."
    );
    Ok(format!("#{s}"))
}
fn position([x, y]: XY) -> String {
    format!("{x:.2}, {y:.2}")
}

struct Board {
    model: Box<dyn Model>,
    history: History,
    camera: Camera,
    cache: Option<(Camera, Arc<RgbaImage>)>,
    fit: bool,
    grid: bool,
    snap: bool,
    spacing: f64,
    action: &'static str,
    pressed: Option<Button>,
    start: Option<XY>,
    pointer: XY,
    args: Params,
    panning: bool,
    moving: bool,
    tip: String,
    focus: Option<String>,
    fast: bool,
}
impl Board {
    fn new(model: Box<dyn Model>) -> Self {
        let cad = model.y_up();
        Self {
            camera: Camera {
                width: 1,
                height: 1,
                center: [0., 0.],
                zoom: 1.,
                y: if cad { -1. } else { 1. },
            },
            model,
            history: History::default(),
            cache: None,
            fit: true,
            grid: cad,
            snap: false,
            spacing: if cad { 5. } else { 8. },
            action: "select",
            pressed: None,
            start: None,
            pointer: [0., 0.],
            args: Params {
                start: [0., 0.],
                end: [100., 60.],
                text: "텍스트".into(),
                size: if cad { 5. } else { 24. },
                fill: "#538AE2".into(),
                stroke: "#1E477E".into(),
                weight: if cad { 0.25 } else { 1. },
                angle: 30.,
                detail: String::new(),
            },
            panning: false,
            moving: false,
            tip: String::new(),
            focus: None,
            fast: false,
        }
    }
    fn apply(&mut self, cmd: &str) -> Result<()> {
        self.cache = None;
        self.tip.clear();
        if self.model.apply(cmd, &self.args)? {
            self.history.change();
        }
        if cmd.starts_with("page.") || cmd == "artboard.add" {
            self.fit = true;
        }
        Ok(())
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        if if redo {
            self.history.can_redo()
        } else {
            self.history.can_undo()
        } {
            self.model.undo(redo)?;
            self.history.step(redo);
            self.cache = None;
            self.start = None;
        }
        Ok(())
    }
    fn action(&mut self, id: &str) -> Result<()> {
        if id == "select" || id == "hand" || self.model.tools().iter().any(|t| t.0 == id) {
            self.action = if id == "select" {
                "select"
            } else if id == "hand" {
                "hand"
            } else {
                self.model.tools().iter().find(|t| t.0 == id).unwrap().0
            };
            self.start = None;
            self.pressed = None;
            self.tip.clear();
            if self.action == "text" {
                self.focus = Some("text".into());
            }
            return Ok(());
        }
        match id {
            "fit" => self.fit = true,
            "zoom.in" => self.zoom(1.2, None),
            "zoom.out" => self.zoom(1. / 1.2, None),
            "zoom.reset" => {
                self.camera.zoom = 1.;
                self.fit = false;
            }
            "grid" => self.grid = !self.grid,
            "snap" => self.snap = !self.snap,
            "apply" => self.execute_tool()?,
            "undo" => self.undo(false)?,
            "redo" => self.undo(true)?,
            _ => self.apply(id)?,
        }
        Ok(())
    }
    fn zoom(&mut self, ratio: f64, anchor: Option<Point>) {
        self.fit = false;
        let old = anchor.map(|point| self.camera.world(point));
        self.camera.zoom = (self.camera.zoom * ratio).clamp(0.000001, 10000.);
        if let Some((at, before)) = anchor.zip(old) {
            let after = self.camera.world(at);
            for i in 0..2 {
                self.camera.center[i] += before[i] - after[i];
            }
        }
    }
    fn execute_tool(&mut self) -> Result<()> {
        self.start = None;
        if self.action == "measure" {
            let [dx, dy] = self.args.delta();
            self.tip = format!(
                "거리 {:.3}  ·  각도 {:.2}°  ·  ΔX {dx:.2}  ΔY {dy:.2}",
                self.args.length(),
                dy.atan2(dx).to_degrees()
            );
            return Ok(());
        }
        ensure!(
            self.action != "hand" && self.action != "select",
            "도구를 선택하세요."
        );
        self.apply(self.action)
    }
    fn set(&mut self, id: &str, s: &str) -> Result<()> {
        match id {
            "start" => self.args.start = xy(s)?,
            "end" => self.args.end = xy(s)?,
            "angle" => self.args.angle = value(s)?,
            "size" => self.args.size = value(s)?.clamp(0.01, 10000.),
            "weight" => self.args.weight = value(s)?.clamp(0., 1000.),
            "fill" => self.args.fill = color(s)?,
            "stroke" => self.args.stroke = color(s)?,
            "spacing" => self.spacing = value(s)?.clamp(0.01, 1.0e6),
            "text" => self.args.text = s.to_owned(),
            _ => {
                self.args.detail = s.to_owned();
                self.apply(id)?;
            }
        }
        Ok(())
    }
    fn pointer(&mut self, p: Pointer) -> Result<()> {
        if p.phase == Phase::Wheel {
            self.fast = true;
            self.zoom(
                (p.delta[1] as f64 * 0.0045).clamp(-0.8, 0.8).exp(),
                Some(p.at),
            );
            return Ok(());
        }
        let mut at = self.camera.world(p.at);
        if self.snap && self.action != "select" && !p.alt {
            at = at.map(|v| (v / self.spacing).round() * self.spacing);
        }
        if let Some([x, y]) = self.start
            && p.shift
        {
            let [dx, dy] = [at[0] - x, at[1] - y];
            if matches!(self.action, "rect" | "ellipse" | "frame") {
                let side = dx.abs().max(dy.abs());
                at = [x + dx.signum() * side, y + dy.signum() * side];
            } else if dx.abs() > dy.abs() {
                at[1] = y;
            } else {
                at[0] = x;
            }
        }
        self.pointer = at;
        match p.phase {
            Phase::Down => {
                self.pressed = Some(p.button);
                self.panning = p.button == Button::Middle || self.action == "hand" || p.alt;
                if self.panning {
                    return Ok(());
                }
                if p.button == Button::Right {
                    return self.action("select");
                }
                if self.action == "select" {
                    self.model
                        .select(at, 6. / self.camera.zoom, p.shift || p.ctrl)?;
                    self.moving = !self.model.selected().is_empty() && !p.shift;
                    self.start = self.moving.then_some(at);
                } else if let Some(first) = self.start.take() {
                    self.args.start = first;
                    self.args.end = at;
                    self.pressed = None;
                    self.execute_tool()?;
                } else {
                    self.start = Some(at);
                    self.args.start = at;
                }
            }
            Phase::Move if self.panning => {
                self.fit = false;
                self.fast = true;
                self.camera.center[0] -= f64::from(p.delta[0]) / self.camera.zoom;
                self.camera.center[1] -= f64::from(p.delta[1]) * self.camera.y / self.camera.zoom;
            }
            Phase::Up => {
                if self.pressed.take().is_none() {
                    return Ok(());
                }
                if self.panning {
                    self.panning = false;
                    self.fast = false;
                    return Ok(());
                }
                if let Some(start) = self.start {
                    let travelled = (at[0] - start[0]).hypot(at[1] - start[1]) * self.camera.zoom;
                    if self.moving {
                        self.moving = false;
                        self.start = None;
                        if travelled > 2. {
                            self.args.start = start;
                            self.args.end = at;
                            self.apply("move")?;
                        }
                    } else if travelled > 2. || matches!(self.action, "text" | "point") {
                        self.args.end = at;
                        self.execute_tool()?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn key(&mut self, k: Key) -> Result<()> {
        let key = k.key.as_str();
        match (k.ctrl, key) {
            (true, "=" | "+") => self.action("zoom.in"),
            (true, "-") => self.action("zoom.out"),
            (true, "0") => self.action("fit"),
            (true, "d") => self.apply("duplicate"),
            (true, "a") => self.apply("select.all"),
            (false, "delete" | "backspace") => self.apply("delete"),
            (false, "escape" | "v") => self.action("select"),
            (false, "enter") if self.start.is_some() => {
                self.args.end = self.pointer;
                self.execute_tool()
            }
            (false, "left" | "right" | "up" | "down") => {
                let step = if k.shift { 10. } else { 1. };
                self.args.start = [0., 0.];
                self.args.end = match key {
                    "left" => [-step, 0.],
                    "right" => [step, 0.],
                    "up" => [0., -self.camera.y * step],
                    _ => [0., self.camera.y * step],
                };
                self.apply("move")
            }
            (false, "h") => self.action("hand"),
            (false, "r") => self.action("rect"),
            (false, "l") => self.action("line"),
            (false, "t") => self.action("text"),
            (false, "c" | "o") => self.action(if self.model.y_up() {
                "circle"
            } else {
                "ellipse"
            }),
            (false, "f") => self.action("fit"),
            (false, "g") => self.action("grid"),
            _ => Ok(()),
        }
    }
    fn overlay(&self, scene: &mut Scene) {
        let cam = self.camera;
        let (w, h) = (cam.width as f32, cam.height as f32);
        if self.grid {
            let spacing = self.spacing * cam.zoom;
            let interval = (spacing * 10f64.powf((16. / spacing).log10().ceil().max(0.))) as f32;
            let origin = cam.screen([0., 0.]);
            if interval.is_finite() && interval > 1. {
                let mut x = origin[0].rem_euclid(interval);
                while x < w {
                    let mut y = origin[1].rem_euclid(interval);
                    while y < h {
                        scene.rect(
                            [x, y, 1., 1.],
                            if self.model.y_up() {
                                0x738497
                            } else {
                                0x9eafc8
                            },
                        );
                        y += interval;
                    }
                    x += interval;
                }
            }
            if self.model.y_up() {
                let [x, y] = origin;
                scene.line([x, y], [x + 25., y], 1.8, 0xf08576);
                scene.line([x, y], [x, y - 25.], 1.8, 0x68d1a6);
            }
        }
        for area in self.model.selected() {
            let [mut x, mut y, w, h] = cam.rect(area);
            if let Some(start) = self.start
                && self.moving
            {
                let a = cam.screen(start);
                let b = cam.screen(self.pointer);
                x += b[0] - a[0];
                y += b[1] - a[1];
            }
            let color = if self.model.y_up() { 0x6ad6ff } else { SELECT };
            scene.outline([x, y, w, h], 1.3, color);
            for x in [x, x + w] {
                for y in [y, y + h] {
                    scene.rect([x - 3., y - 3., 6., 6.], color);
                }
            }
        }
        if let Some(start) = self.start.filter(|_| !self.moving) {
            let [x, y] = cam.screen(start);
            let [u, v] = cam.screen(self.pointer);
            let color = if self.model.y_up() { 0x66c7ff } else { SELECT };
            match self.action {
                "rect" | "frame" | "textbox" | "image" => {
                    scene.outline([x, y, u - x, v - y], 1.3, color)
                }
                "circle" | "ellipse" => {
                    let (cx, cy, rx, ry) = if self.action == "circle" {
                        let r = (u - x).hypot(v - y);
                        (x, y, r, r)
                    } else {
                        ((u + x) / 2., (v + y) / 2., (u - x) / 2., (v - y) / 2.)
                    };
                    scene.path(
                        (0..=64)
                            .map(|i| {
                                let a = i as f32 * std::f32::consts::TAU / 64.;
                                [cx + rx * a.cos(), cy + ry * a.sin()]
                            })
                            .collect(),
                        1.5,
                        color,
                    );
                }
                _ => scene.line([x, y], [u, v], 1.5, color),
            }
            let dist = (self.pointer[0] - start[0]).hypot(self.pointer[1] - start[1]);
            let left = (u + 12.).min(w - 104.);
            let top = (v + 12.).min(h - 28.);
            scene.rect([left, top, 98., 24.], 0x143e72);
            scene.text([left + 6., top + 4.], format!("{dist:.2}"), 12., 0xffffff);
        }
    }
}
impl Editor for Board {
    fn wants_hover(&self) -> bool {
        true
    }
    fn extension(&self) -> &'static str {
        self.model.extension()
    }
    fn can_replace_source(&self) -> bool {
        self.model.can_replace()
    }
    fn revision(&self) -> u64 {
        self.history.revision()
    }
    fn can_undo(&self) -> bool {
        self.history.can_undo()
    }
    fn can_redo(&self) -> bool {
        self.history.can_redo()
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        self.args.text = text.into();
        self.args.start = self.pointer;
        self.apply("text")
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Action(cmd) => self.action(&cmd)?,
            Event::Value(id, text) => self.set(&id, &text)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) => self.key(k)?,
            Event::Undo => self.undo(false)?,
            Event::Redo => self.undo(true)?,
            Event::Files(_, paths) => {
                for path in paths {
                    self.model.import(&path, &self.args)?;
                    self.cache = None;
                    self.history.change();
                }
            }
            Event::Visible(false) => {
                self.pressed = None;
                self.panning = false;
                self.moving = false;
                self.start = None;
                self.fast = false;
            }
            Event::Tick => self.fast = false,
            Event::Visible(true) => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        self.camera.width = size.w.round().max(1.) as u32;
        self.camera.height = size.h.round().max(1.) as u32;
        // Recenter only at open or on an explicit fit. Recomputing content
        // bounds after each stroke makes the drawing move under the pointer.
        if self.fit {
            self.camera.fit(self.model.bounds());
            self.fit = false;
        }
        let actual = self.camera.scale(if self.fast { 1. } else { size.scale });
        if self.cache.as_ref().is_none_or(|(cam, _)| *cam != actual) {
            self.cache = Some((actual, Arc::new(self.model.render(actual)?)));
        }
        let mut scene = Scene::new(BG);
        scene.image(
            [0., 0., size.w, size.h],
            self.cache.as_ref().unwrap().1.clone(),
        );
        self.overlay(&mut scene);
        let mut toolbar = vec![
            Control::choice("select", "선택", self.action == "select"),
            Control::choice("hand", "이동", self.action == "hand"),
            Control::Separator,
        ];
        toolbar.extend(
            self.model
                .tools()
                .iter()
                .map(|&(id, label)| Control::choice(id, label, id == self.action)),
        );
        toolbar.extend([
            Control::Separator,
            Control::button("zoom.out", "−"),
            Control::button("fit", "맞춤"),
            Control::button("zoom.in", "+"),
            Control::choice("grid", "격자", self.grid),
            Control::choice("snap", "스냅", self.snap),
        ]);
        let selected = self.model.selected();
        let mut side = vec![];
        if !selected.is_empty() {
            side.push(Control::section(format!("선택한 개체 {}", selected.len())));
            let [x, y, u, v] = selected[0];
            side.push(Control::note(format!(
                "X {x:.1}   Y {y:.1}   ·   {:.1} × {:.1}",
                u - x,
                v - y
            )));
            side.extend([
                Control::button("duplicate", "복제"),
                Control::button("delete", "삭제"),
                Control::field("angle", "각도 °", self.args.angle),
                Control::button("rotate", "회전"),
            ]);
        }
        if self.action != "hand" && self.action != "select" {
            let title = self
                .model
                .tools()
                .iter()
                .find(|t| t.0 == self.action)
                .map(|t| t.1)
                .unwrap_or_default();
            side.push(Control::section(title));
            if self.action == "arc" {
                side.push(Control::field("angle", "중심각 °", self.args.angle));
            }
            if self.action == "text" {
                side.extend([
                    Control::field("text", "내용", &self.args.text),
                    Control::field("size", "글자 크기", self.args.size),
                ]);
            }
            side.push(Control::field("start", "시작점", position(self.args.start)));
            if !matches!(self.action, "point" | "text") {
                side.push(Control::field("end", "끝점", position(self.args.end)));
            }
            side.push(Control::button("apply", "좌표로 적용"));
        }
        if !self.model.y_up() {
            side.extend([
                Control::section("모양"),
                Control::field("fill", "채우기", &self.args.fill),
                Control::field("stroke", "선", &self.args.stroke),
                Control::field("weight", "선 두께", self.args.weight),
            ]);
            if !selected.is_empty() {
                side.push(Control::button("style", "선택 영역에 적용"));
            }
        }
        if self.grid || self.snap {
            side.push(Control::field("spacing", "격자 간격", self.spacing));
        }
        side.extend(self.model.options());
        let help = if !self.tip.is_empty() {
            self.tip.as_str()
        } else if self.action == "select" {
            "클릭으로 선택 · 드래그로 이동 · Shift로 추가 선택"
        } else if self.action == "hand" {
            "드래그로 화면 이동 · 휠로 확대"
        } else if self.action == "text" {
            "내용을 입력하고 도면에서 위치를 선택하세요."
        } else {
            "드래그하거나 시작점과 끝점을 클릭하세요. Shift로 방향 고정"
        };
        let status = format!(
            "{help}     ·     {}     ·     {:.1}%",
            position(self.pointer),
            self.camera.zoom * 100.
        );
        Ok(View {
            scene,
            toolbar,
            side,
            status,
            repaint_ms: self.fast.then_some(110),
        })
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        self.model.write(path, format)
    }
}

fn load(path: &Path) -> Result<Vec<u8>> {
    crate::document::read(path, 256 * 1024 * 1024)
}
fn file_name(path: &Path) -> Result<&str> {
    path.file_name()
        .and_then(|n| n.to_str())
        .context("파일 이름을 확인하세요.")
}
fn from_pixmap(pix: tiny_skia::Pixmap) -> Result<RgbaImage> {
    let (width, height) = (pix.width(), pix.height());
    let mut pixels = pix.take();
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let alpha = pixel[3] as u32;
        if alpha != 255 && alpha != 0 {
            for c in &mut pixel[..3] {
                *c = ((u32::from(*c) * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    RgbaImage::from_raw(width, height, pixels).context("이미지 크기를 확인하세요.")
}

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
    fn count(&self) -> usize {
        self.selected().len()
    }
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()>;
    fn render(&self, camera: Camera) -> Result<RgbaImage>;
    /// Returns true only after committing an engine undo step.
    fn apply(&mut self, cmd: &str, args: &Params) -> Result<bool>;
    fn undo(&mut self, redo: bool) -> Result<()>;
    fn write(&mut self, path: &Path, format: &str) -> Result<()>;
    fn recover(&mut self, path: &Path) -> Result<()> {
        self.write(path, "")
    }
    fn node_pick(&mut self, _: XY, _: f64) -> Result<bool> {
        Ok(false)
    }
    fn node_overlay(&self, _: &mut Scene, _: Camera, _: Option<XY>) {}
    fn clear_node(&mut self) {}
    fn object_snap(&self, _: XY, _: f64) -> Option<XY> {
        None
    }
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
    tolerance: f64,
    start: XY,
    end: XY,
    fill: String,
    stroke: String,
    weight: f64,
    text: String,
    size: f64,
    angle: f64,
    detail: String,
    vertices: Vec<XY>,
}
impl Params {
    fn ink(&self) -> Result<figcraft_geom::BezPath> {
        ensure!(self.weight > 0., "선 두께를 0보다 크게 지정하세요.");
        let points: Vec<_> = self
            .vertices
            .iter()
            .map(|&[x, y]| figcraft_geom::Point::new(x, y))
            .collect();
        let px = self.tolerance;
        let path = figcraft_geom::smooth_stroke(&points, 2. * px, 1.5 * px, 0.75 * px);
        ensure!(path.segments().next().is_some(), "선을 그려 주세요.");
        Ok(path)
    }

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
// Keep style runs and anchored objects outside the changed UTF-8 range.
fn text_change<'a>(old: &str, new: &'a str) -> (usize, usize, &'a str) {
    let start: usize = old
        .chars()
        .zip(new.chars())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum();
    let tail: usize = old[start..]
        .chars()
        .rev()
        .zip(new[start..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum();
    (start, old.len() - tail, &new[start..new.len() - tail])
}
fn positive(text: &str) -> Result<f64> {
    let n = value(text)?;
    ensure!(n > 0., "양수를 입력하세요.");
    Ok(n)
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
    drawing_history: Option<History>,
    camera: Camera,
    cache: Option<(Camera, Arc<RgbaImage>)>,
    fit: bool,
    grid: bool,
    snap: bool,
    osnap: bool,
    snapped: bool,
    spacing: f64,
    action: &'static str,
    inspector: &'static str,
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
            drawing_history: None,
            cache: None,
            fit: true,
            grid: cad,
            snap: false,
            osnap: false,
            snapped: false,
            spacing: if cad { 5. } else { 8. },
            action: "select",
            inspector: "",
            pressed: None,
            start: None,
            pointer: [0., 0.],
            args: Params {
                tolerance: 0.,
                start: [0., 0.],
                end: [100., 60.],
                text: "텍스트".into(),
                size: if cad { 5. } else { 24. },
                fill: "#538AE2".into(),
                stroke: "#1E477E".into(),
                weight: if cad { 0.25 } else { 1. },
                angle: 30.,
                detail: String::new(),
                vertices: vec![],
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
        let changed = self.model.apply(cmd, &self.args)?;
        // BEDIT swaps the engine's drawing and undo stack for an isolated one.
        match cmd {
            "block.edit" => {
                self.drawing_history = Some(std::mem::take(&mut self.history));
                self.fit = true;
                self.action("select")?;
            }
            "block.save" | "block.discard" => {
                self.history = self
                    .drawing_history
                    .take()
                    .context("블록 편집 기록이 없습니다.")?;
                self.fit = true;
                self.action("select")?;
            }
            _ => {}
        }
        if changed {
            self.history.change();
        }
        if cmd.starts_with("page.") || cmd == "artboard.add" {
            self.fit = true;
        }
        Ok(())
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        if !self.args.vertices.is_empty() {
            if !redo {
                self.args.vertices.pop();
                self.start = self.args.vertices.last().copied();
                if let Some(at) = self.start {
                    self.args.start = at;
                }
            }
            return Ok(());
        }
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
        if let Some(panel) = ["layers", "export", "align", "text.properties"]
            .into_iter()
            .find(|&key| key == id)
        {
            self.inspector = panel;
            if self.inspector == "text.properties" {
                self.focus = Some("text.edit".into());
            }
            return Ok(());
        }
        if id == "select" || id == "hand" || self.model.tools().iter().any(|t| t.0 == id) {
            self.inspector = match id {
                "hatch" => "hatch",
                "block.insert" => "block",
                _ => "",
            };
            self.model.clear_node();
            self.focus = None;
            self.args.vertices.clear();
            self.snapped = false;
            self.moving = false;
            self.panning = false;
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
            if matches!(self.action, "text" | "mtext") {
                self.focus = Some("text".into());
            }
            return Ok(());
        }
        match id {
            "delete" if self.action == "node" => self.apply("node.delete")?,
            "fit" => self.fit = true,
            "fit.selection" => {
                let bounds = self
                    .model
                    .selected()
                    .into_iter()
                    .reduce(|a, b| {
                        [
                            a[0].min(b[0]),
                            a[1].min(b[1]),
                            a[2].max(b[2]),
                            a[3].max(b[3]),
                        ]
                    })
                    .context("맞출 개체를 선택하세요.")?;
                self.fit = false;
                self.camera.fit(bounds);
            }
            "zoom.in" => self.zoom(1.2, None),
            "zoom.out" => self.zoom(1. / 1.2, None),
            "zoom.reset" => {
                self.camera.zoom = 1.;
                self.fit = false;
            }
            "grid" => self.grid = !self.grid,
            "snap" => self.snap = !self.snap,
            "osnap" => {
                self.osnap = !self.osnap;
                self.snapped = false;
            }
            "apply" if matches!(self.action, "pline" | "spline") => {
                if self.args.vertices.is_empty() {
                    self.vertex(self.args.start);
                }
                self.vertex(self.args.end);
            }
            "pline.finish" | "pline.close" | "pline.spline" => {
                let id = match (self.action, id) {
                    ("spline", "pline.close") => "spline.close",
                    ("spline", _) => "pline.spline",
                    _ => id,
                };
                ensure!(
                    self.args.vertices.len() >= if id.ends_with(".close") { 3 } else { 2 },
                    "꼭짓점을 더 지정하세요."
                );
                self.apply(id)?;
                self.args.vertices.clear();
                self.start = None;
            }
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
        if self.action == "window" {
            self.apply("window")?;
            return self.action("select");
        }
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
    fn vertex(&mut self, at: XY) {
        if self.args.vertices.last() != Some(&at) {
            self.args.vertices.push(at);
        }
        self.start = Some(at);
        self.args.start = at;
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
        let pick = matches!(self.action, "trim" | "extend");
        let drawing = !matches!(self.action, "select" | "hand") && !pick && !p.alt && !self.panning;
        self.snapped = false;
        if drawing
            && self.osnap
            && !p.shift
            && let Some(hit) = self.model.object_snap(at, 9. / self.camera.zoom)
        {
            at = hit;
            self.snapped = true;
        } else if drawing && self.snap {
            at = at.map(|v| (v / self.spacing).round() * self.spacing);
        }
        if let Some([x, y]) = self.start
            && p.shift
        {
            let [dx, dy] = [at[0] - x, at[1] - y];
            if matches!(
                self.action,
                "rect" | "ellipse" | "frame" | "frame.ellipse" | "frame.polygon" | "section"
            ) {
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
                if self.action == "pencil" {
                    self.args.vertices.clear();
                    self.args.tolerance = 1. / self.camera.zoom;
                    self.vertex(at);
                    return Ok(());
                }
                if self.action == "node" {
                    let tol = 7. / self.camera.zoom;
                    self.start = None;
                    self.pressed = None;
                    if self.model.node_pick(at, tol)? {
                        self.start = Some(at);
                        self.pressed = Some(p.button);
                    } else if p.clicks >= 2 {
                        self.args.start = at;
                        self.args.tolerance = tol;
                        self.apply("node.insert")?;
                    }
                    return Ok(());
                }
                if pick {
                    self.pressed = None;
                    self.model.select(at, 6. / self.camera.zoom, false)?;
                    self.args.start = at;
                    return self.apply(self.action);
                }
                if matches!(self.action, "pline" | "spline") {
                    if p.clicks >= 2 && self.args.vertices.len() >= 2 {
                        self.pressed = None;
                        return self.action("pline.finish");
                    }
                    self.vertex(at);
                } else if self.action == "select" {
                    self.model
                        .select(at, 6. / self.camera.zoom, p.shift || p.ctrl)?;
                    if p.clicks >= 2
                        && self
                            .model
                            .options()
                            .iter()
                            .any(|c| matches!(c,Control::Field{id,..} if id=="text.edit"))
                    {
                        self.inspector = "text.properties";
                        self.focus = Some("text.edit".into());
                        self.pressed = None;
                        return Ok(());
                    }
                    self.moving = !self.model.selected().is_empty() && !p.shift && !p.ctrl;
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
            Phase::Move if self.action == "pencil" && self.pressed == Some(Button::Left) => {
                if self.args.vertices.len() < 32768 {
                    self.vertex(at);
                }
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
                    if self.action == "pencil" {
                        self.vertex(at);
                        self.start = None;
                        let result = if self.args.vertices.len() > 1 {
                            self.apply("pencil")
                        } else {
                            Ok(())
                        };
                        self.args.vertices.clear();
                        result?;
                    } else if self.action == "node" {
                        self.start = None;
                        if travelled > 2. {
                            self.args.start = start;
                            self.args.end = at;
                            self.apply("node.move")?;
                        }
                    } else if matches!(self.action, "pline" | "spline") {
                        if travelled > 2. {
                            self.vertex(at);
                        }
                    } else if self.moving {
                        self.moving = false;
                        self.start = None;
                        if travelled > 2. {
                            self.args.start = start;
                            self.args.end = at;
                            self.apply("move")?;
                        }
                    } else if travelled > 2.
                        || matches!(
                            self.action,
                            "text" | "point" | "block.insert" | "hatch" | "dimangular"
                        )
                    {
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
            (false, "enter") if matches!(self.action, "pline" | "spline") => {
                self.action("pline.finish")
            }
            (false, "backspace") if matches!(self.action, "pline" | "spline") => self.undo(false),
            (false, "f3") if self.model.y_up() => self.action("osnap"),
            (false, "p") if self.model.tools().iter().any(|t| t.0 == "pline") => {
                self.action("pline")
            }
            (false, "delete" | "backspace") if self.action == "node" => self.apply("node.delete"),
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
                self.apply(if self.action == "node" {
                    "node.move"
                } else {
                    "move"
                })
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
    fn toolbar(&self, side: &[Control], selected: bool) -> Vec<Control> {
        use Control as C;
        let mut bar = vec![
            C::choice("select", "선택", self.action == "select"),
            C::choice("hand", "화면 이동", self.action == "hand"),
            C::button("select.all", "전체 선택"),
        ];
        for &(id, label) in self.model.tools() {
            if matches!(id, "rect" | "trim" | "dimension" | "text")
                || (id == "line" && self.model.y_up())
            {
                bar.push(C::Separator);
            }
            bar.push(
                if matches!(
                    id,
                    "text" | "mtext" | "hatch" | "block.insert" | "node" | "arc"
                ) {
                    C::panel(id, label, id == self.action)
                } else {
                    C::choice(id, label, id == self.action)
                },
            );
        }
        // Reuse the inspector's availability and active state for contextual actions.
        let promote = |bar: &mut Vec<C>, commands: &[&str]| {
            let before = bar.len();
            for &key in commands {
                if let Some(button) = side
                    .iter()
                    .find(|c| matches!(c,C::Button{id,..} if id==key))
                {
                    if bar.len() == before {
                        bar.push(C::Separator);
                    }
                    bar.push(match key {
                        "artboard.add" => C::button(key, "아트보드 추가"),
                        "block.edit" => C::button(key, "블록 편집"),
                        _ => button.clone(),
                    });
                }
            }
        };
        if matches!(self.action, "pline" | "spline") {
            promote(&mut bar, &["pline.finish", "pline.close", "pline.spline"]);
        } else if self.action == "node" {
            promote(&mut bar, &["node.smooth", "node.corner", "node.delete"]);
        } else if self.drawing_history.is_some() {
            promote(&mut bar, &["block.save", "block.discard"]);
        } else if selected {
            promote(
                &mut bar,
                &[
                    "duplicate",
                    "rotate",
                    "mirror",
                    "explode",
                    "block.edit",
                    "delete",
                ],
            );
            let text = side
                .iter()
                .any(|c| matches!(c,C::Field{id,..} if id=="text.edit"));
            if text {
                bar.push(C::panel(
                    "text.properties",
                    "문자 편집",
                    self.inspector == "text.properties",
                ));
                promote(&mut bar, &["text.left", "text.center", "text.right"]);
            } else if !self.model.y_up() {
                if self.model.count() > 1 {
                    bar.push(C::panel("align", "정렬", self.inspector == "align"));
                }
                promote(
                    &mut bar,
                    &[
                        "object.group",
                        "object.ungroup",
                        "arrange.front",
                        "arrange.back",
                        "paint.swap",
                    ],
                );
                promote(&mut bar, &["bool.union", "bool.subtract", "bool.intersect"]);
                promote(
                    &mut bar,
                    &["layout.horizontal", "layout.vertical", "component.create"],
                );
            }
        }
        promote(
            &mut bar,
            &[
                "page.prev",
                "page.next",
                "page.add",
                "page.copy",
                "artboard.add",
            ],
        );
        bar.extend([
            C::Separator,
            C::button("zoom.out", "축소"),
            C::button("fit", "전체 맞춤"),
            C::button("zoom.in", "확대"),
            C::button("zoom.reset", "100%"),
        ]);
        if selected {
            bar.push(C::button("fit.selection", "선택 맞춤"));
        }
        bar.extend([
            C::choice("grid", "격자", self.grid),
            C::choice("snap", "격자 스냅", self.snap),
        ]);
        if self.model.y_up() {
            bar.push(C::choice("osnap", "객체 스냅", self.osnap));
        } else {
            promote(&mut bar, &["outline"]);
        }
        bar.push(C::Separator);
        if self.model.extension() != "designcraft" {
            bar.push(C::panel(
                "layers",
                if self.model.y_up() {
                    "도면층"
                } else {
                    "레이어"
                },
                self.inspector == "layers",
            ));
        }
        if self.drawing_history.is_none() {
            bar.push(C::panel("export", "내보내기", self.inspector == "export"));
        }
        bar
    }
    // Keep every command searchable while moving the requested group to the
    // top of the inspector, even in drawings that have hundreds of layers.
    fn prioritize(&self, side: &mut [Control]) {
        let fig_layers = self.inspector == "layers"
            && side
                .iter()
                .any(|c| matches!(c,Control::Button{id,..} if id.starts_with("item.")));
        let start = side.iter().position(|c| match c {
            Control::Export { .. } => self.inspector == "export",
            Control::Field { id, .. } | Control::Button { id, .. } => match self.inspector {
                "layers" if fig_layers => id.starts_with("item."),
                "layers" => id == "layer.add" || id == "page.new",
                "align" => id.starts_with("align."),
                "text.properties" => id == "text.edit",
                "hatch" => id == "hatch.pattern",
                "block" => id == "block.create" || id == "block.filter" || id == "block.scale",
                _ => false,
            },
            _ => false,
        });
        if let Some(i) = start {
            let heading = i > 0 && matches!(side[i - 1], Control::Section(_));
            side.rotate_left(i - usize::from(heading));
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
        if self.snapped {
            let [x, y] = cam.screen(self.pointer);
            scene.outline([x - 5., y - 5., 10., 10.], 2., 0x55ee87);
        }
        if self.args.vertices.len() > 1 {
            scene.path(
                self.args.vertices.iter().map(|&p| cam.screen(p)).collect(),
                1.5,
                0x66c7ff,
            );
        }
        if self.action == "node" {
            self.model.node_overlay(
                scene,
                cam,
                self.start
                    .map(|[x, y]| [self.pointer[0] - x, self.pointer[1] - y]),
            );
            return;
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
                "window" => scene.outline(
                    [x.min(u), y.min(v), (u - x).abs(), (v - y).abs()],
                    1.5,
                    if u < x { 0x55ee87 } else { color },
                ),
                "rect" | "frame" | "frame.polygon" | "section" | "mtext" | "textbox" | "image" => {
                    scene.outline(
                        [x.min(u), y.min(v), (u - x).abs(), (v - y).abs()],
                        1.3,
                        color,
                    )
                }
                "circle" | "ellipse" | "frame.ellipse" => {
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
        if let Some(host) = &self.drawing_history {
            if self.history.revision() == 0 {
                return host.revision();
            }
            return (1u64 << 63) | self.history.revision();
        }
        self.history.revision()
    }
    fn can_undo(&self) -> bool {
        !self.args.vertices.is_empty() || self.history.can_undo()
    }
    fn can_redo(&self) -> bool {
        self.args.vertices.is_empty() && self.history.can_redo()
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
                self.args.vertices.clear();
                self.snapped = false;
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
        let selected = self.model.selected();
        let mut side = vec![];
        if !selected.is_empty() && self.action != "node" {
            side.push(Control::section(format!(
                "선택한 개체 {}",
                self.model.count()
            )));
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
        if self.action == "pencil" {
            side.push(Control::note(
                "드래그로 자유 곡선을 그리세요. 마우스를 놓으면 경로 하나가 만들어집니다.",
            ));
        } else if self.action == "node" {
            side.push(Control::note(
                "기준점·핸들을 끌어 이동 · 선분 두 번 클릭으로 추가 · Delete로 기준점 삭제",
            ));
        } else if matches!(self.action, "trim" | "extend") {
            side.push(Control::note("자를 부분 또는 연장할 끝을 클릭하세요."));
        } else if self.action != "hand" && self.action != "select" {
            let title = self
                .model
                .tools()
                .iter()
                .find(|t| t.0 == self.action)
                .map(|t| t.1)
                .unwrap_or_default();
            side.push(Control::section(title));
            if matches!(self.action, "pline" | "spline") {
                side.extend([
                    Control::note(format!(
                        "꼭짓점 {}개 · Enter 완료 · Backspace 취소",
                        self.args.vertices.len()
                    )),
                    Control::button("pline.finish", "완료"),
                    Control::button("pline.close", "닫고 완료"),
                ]);
                if self.model.y_up() && self.action == "pline" {
                    side.push(Control::button("pline.spline", "맞춤점 스플라인으로 완료"));
                }
            }

            match self.action {
                "dimradius" | "dimdiameter" => {
                    side.push(Control::note("중심에서 원주까지 드래그하세요."))
                }
                "dimangular" => {
                    side.push(Control::note("선 두 개를 선택하고 치수 위치를 클릭하세요."))
                }
                "hatch" => side.push(Control::note("닫힌 영역 안쪽을 클릭하세요.")),
                "block.insert" => side.push(Control::note(
                    "아래에서 블록을 선택한 뒤 삽입점을 클릭하세요.",
                )),
                "mtext" => side.push(Control::note(
                    r"폭을 드래그하세요. 줄바꿈은 \P로 입력합니다.",
                )),
                _ => {}
            }
            if self.action == "arc" && selected.is_empty() {
                side.push(Control::field("angle", "중심각 °", self.args.angle));
            }
            if matches!(self.action, "text" | "mtext") {
                side.extend([
                    Control::field("text", "내용", &self.args.text),
                    Control::field("size", "글자 크기", self.args.size),
                ]);
            }
            if self.args.vertices.is_empty() {
                side.push(Control::field("start", "시작점", position(self.args.start)));
            }
            if !matches!(
                self.action,
                "point" | "text" | "block.insert" | "hatch" | "dimangular"
            ) {
                side.push(Control::field("end", "끝점", position(self.args.end)));
            }
            side.push(Control::button("apply", "좌표로 적용"));
        }
        if !self.model.y_up() && self.action != "node" {
            side.extend([
                Control::section("모양"),
                Control::field("fill", "채우기", &self.args.fill),
                Control::field("stroke", "선", &self.args.stroke),
                Control::field("weight", "선 두께", self.args.weight),
            ]);
            if !selected.is_empty() {
                side.extend([
                    Control::button("style", "선택 영역에 적용"),
                    Control::button("arrange.front", "맨 앞으로"),
                    Control::button("arrange.back", "맨 뒤로"),
                ]);
                if self.model.count() > 1 {
                    if matches!(self.model.extension(), "figcraft" | "vectorcraft") {
                        side.extend([
                            Control::button("bool.union", "합치기"),
                            Control::button("bool.subtract", "빼기"),
                            Control::button("bool.intersect", "교차"),
                        ]);
                    }
                    for (edge, label) in [
                        ("left", "왼쪽"),
                        ("hcenter", "가로 가운데"),
                        ("right", "오른쪽"),
                        ("top", "위"),
                        ("vcenter", "세로 가운데"),
                        ("bottom", "아래"),
                    ] {
                        side.push(Control::button(
                            format!("align.{edge}"),
                            format!("{label} 정렬"),
                        ));
                    }
                }
            }
        }
        if self.grid || self.snap {
            side.push(Control::field("spacing", "격자 간격", self.spacing));
        }
        side.extend(self.model.options());
        let toolbar = self.toolbar(&side, !selected.is_empty());
        if !self.inspector.is_empty() {
            self.prioritize(&mut side);
        }
        let help = if !self.tip.is_empty() {
            self.tip.as_str()
        } else if self.action == "select" {
            "클릭으로 선택 · 드래그로 이동 · Shift로 추가 선택"
        } else if matches!(self.action, "hatch" | "block.insert" | "dimangular") {
            "도면에서 위치를 클릭하거나 좌표를 입력하세요."
        } else if self.action == "window" {
            "왼쪽에서 오른쪽으로 포함 선택 · 오른쪽에서 왼쪽으로 교차 선택"
        } else if self.action == "hand" {
            "드래그로 화면 이동 · 휠로 확대"
        } else if matches!(self.action, "pline" | "spline") {
            "꼭짓점 클릭 · Enter 완료 · Esc 취소"
        } else if self.action == "node" {
            "기준점 또는 핸들 끌기 · 선분 두 번 클릭으로 추가"
        } else if matches!(self.action, "trim" | "extend") {
            "자를 부분 또는 연장할 끝을 클릭하세요."
        } else if matches!(self.action, "text" | "mtext") {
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
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        self.model.recover(path)?;
        Ok(true)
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

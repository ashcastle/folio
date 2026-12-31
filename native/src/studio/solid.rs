//! The 3D editor lives in one GPUI tab. SolidCraft is a private, windowless
//! geometry engine. The camera, picks, input tools and controls live here.
use super::api::*;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

mod assembly;
mod clipboard;
mod commands;
mod controls;
mod handles;
mod kernel;
mod math;
mod measure;
mod motion;
mod preview;
pub use preview::thumbnail;
mod render;
mod repair;
mod sketch;
#[cfg(test)]
mod tests;

pub(crate) use kernel::prepare_home;
use kernel::{Kernel, Model};
use math::*;
use render::Surface;

#[derive(Clone, Debug)]
enum Selection {
    Body(String),
    Face { body: String, index: u32, at: P3 },
    Edge { body: String, index: u32, at: P3 },
    Curve(String),
    Point(String),
}

impl Selection {
    fn body(&self) -> Option<&str> {
        match self {
            Self::Body(name) | Self::Face { body: name, .. } | Self::Edge { body: name, .. } => {
                Some(name)
            }
            _ => None,
        }
    }
    fn entity(&self) -> Option<&str> {
        if let Self::Curve(id) | Self::Point(id) = self {
            Some(id)
        } else {
            None
        }
    }
    fn location(&self) -> Option<P3> {
        match self {
            Self::Face { at, .. } | Self::Edge { at, .. } => Some(*at),
            _ => None,
        }
    }
    fn same(&self, other: &Selection) -> bool {
        match (self, other) {
            (Self::Body(a), Self::Body(b))
            | (Self::Curve(a), Self::Curve(b))
            | (Self::Point(a), Self::Point(b)) => a == b,
            (
                Self::Face {
                    body: a, index: i, ..
                },
                Self::Face {
                    body: b, index: j, ..
                },
            )
            | (
                Self::Edge {
                    body: a, index: i, ..
                },
                Self::Edge {
                    body: b, index: j, ..
                },
            ) => a == b && i == j,
            _ => false,
        }
    }
    fn label(&self) -> String {
        match self {
            Self::Body(name) => name.clone(),
            Self::Face { body, index, .. } => format!("{body} · 면 {}", u64::from(*index) + 1),
            Self::Edge { body, index, .. } => format!("{body} · 모서리 {}", u64::from(*index) + 1),
            Self::Curve(id) => format!("곡선 {id}"),
            Self::Point(id) => format!("점 {id}"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Style {
    Edges,
    Smooth,
    Wire,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Panel {
    Model,
    Plane,
    More,
    Assembly,
    Motion,
    SketchTools,
    View,
    Export,
    Tree,
    Measure,
    Params,
    Constraints,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tool {
    Select,
    Box,
    Cylinder,
    Sphere,
    Extrude,
    Revolve,
    Cone,
    Torus,
    Coil,
    Sweep,
    Loft,
    Pipe,
    Path,
    Dome,
    Thread,
    Press,
    Offset,
    Draft,
    Split,
    CenterRect,
    RoundedRect,
    Diameter,
    Slot,
    Ellipse,
    Spline,
    Text,
    Trim,
    Extend,
    Break,
    SketchOffset,
    SketchFillet,
    SketchChamfer,
    SketchMirror,
    SketchScale,
    SketchArray,
    SketchCircular,

    Hole,
    Move,
    Combine,
    Scale,
    Fillet,
    Chamfer,
    Shell,
    Mirror,
    Array,
    Circular,
    MeshConvert,
    MeshReduce,
    Paint,
    Line,
    Rect,
    Circle,
    Point,
    Polygon,
    Arc,
    Dimension,
    Shift,
}

#[derive(Clone, Copy)]
struct Drag {
    start: Point,
    last: Point,
    button: Button,
    moved: bool,
    pan: bool,
    draw: bool,
    grip: bool,
    handle: Option<handles::Handle>,
}

struct Solid {
    kernel: Kernel,
    model: Model,
    preview: Option<Model>,
    project_ext: &'static str,
    camera: Camera,
    fit_pending: bool,
    surface: Option<Surface>,
    drag: Option<Drag>,
    fast: bool,
    style: Style,
    grid: bool,
    snap: bool,
    construction: bool,
    anchors: Vec<P2>,
    sections: Vec<u64>,
    guides: Vec<u64>,
    timeline: motion::Timeline,
    cursor: Option<P2>,
    selected: Vec<Selection>,
    feature: Option<u64>,
    repair: Option<repair::Reference>,
    tool: Tool,
    panel: Panel,
    fields: BTreeMap<String, String>,
    operation: &'static str,
    axis: &'static str,
    plane: &'static str,
    direction: &'static str,
    copy: bool,
    measure: measure::Report,
    parameters: Vec<(String, String, String)>,
    clipboard: Option<clipboard::Clip>,
    status: String,
}

pub fn open(id: &str, path: Option<&Path>) -> Result<Box<dyn Editor>> {
    ensure!(id == "solid", "3D 설계 도구 이름을 확인하세요.");
    Ok(Box::new(Solid::open(path)?))
}

pub fn open_watched(
    path: &Path,
    size: Size,
    mut show: impl FnMut(Option<View>, String, Option<f32>) -> bool,
) -> Result<Box<dyn Editor>> {
    let saved = thumbnail(path, size);
    let partial = saved.is_none();
    ensure!(show(saved, String::new(), None), "3D 설계 열기 취소");
    let mut report = |update: Option<kernel::Update>| {
        let ([done, total], work, rgba) = match update {
            None => return show(None, String::new(), None),
            Some(kernel::Update::FinishingCache) => {
                return show(None, "이전 탭의 설계 캐시 저장 중…".into(), None);
            }
            Some(kernel::Update::Loading {
                features,
                work,
                rgba,
            }) => (features, work, rgba),
        };
        // Stage counts exclude file I/O and the final render.
        let (status, progress) = match work {
            Some([n, count]) if n < count => (
                format!("형상 불러오는 중 · {n} / {count}"),
                Some(n as f32 / count as f32),
            ),
            _ if done < total => (
                format!("설계 이력 계산 중 · {done} / {total}"),
                Some(done as f32 / total as f32),
            ),
            _ if total > 0 => ("3D 화면을 그리는 중…".into(), None),
            _ => ("설계 데이터를 읽는 중…".into(), None),
        };
        let frame = if rgba.is_empty() {
            None
        } else {
            preview::partial(rgba, size, status.clone())
        };
        show(frame, status, progress)
    };
    let (kernel, model) = Kernel::start_reporting(Some(path), partial, Some(&mut report))?;
    Ok(Box::new(Solid::from_model(Some(path), kernel, model)?))
}

impl Solid {
    fn open(path: Option<&Path>) -> Result<Self> {
        let (kernel, model) = Kernel::start(path)?;
        Self::from_model(path, kernel, model)
    }

    fn from_model(path: Option<&Path>, kernel: Kernel, model: Model) -> Result<Self> {
        let ext = path
            .and_then(Path::extension)
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        // Never overwrite imported exchange files with project bytes.
        let project_ext = match ext.as_str() {
            "sc" => "sc",
            "scasm" => "scasm",
            "scprt" => "scprt",
            _ => "solidcraft",
        };
        let mut result = Self {
            kernel,
            model,
            preview: None,
            project_ext,
            camera: Camera::default(),
            fit_pending: true,
            surface: None,
            drag: None,
            fast: false,
            style: Style::Edges,
            grid: true,
            snap: true,
            construction: false,
            anchors: vec![],
            sections: vec![],
            guides: vec![],
            timeline: Default::default(),
            cursor: None,
            selected: vec![],
            feature: None,
            repair: None,
            tool: Tool::Select,
            panel: Panel::Model,
            fields: BTreeMap::new(),
            operation: "new",
            axis: "Z",
            plane: "XY",
            direction: "positive",
            copy: false,
            measure: measure::Report::default(),
            parameters: vec![],
            clipboard: None,
            status: String::new(),
        };
        if result.model.active.is_some() {
            result.align_sketch();
        }
        Ok(result)
    }

    fn invalidate(&mut self, fast: bool) {
        self.surface = None;
        self.fast = fast;
    }

    fn fit(&mut self) {
        self.camera
            .fit(self.preview.as_ref().unwrap_or(&self.model));
        self.fit_pending = false;
        self.invalidate(false);
    }

    fn selected_bounds(&self) -> Option<[P3; 2]> {
        let model = self.preview.as_ref().unwrap_or(&self.model);
        bounds(
            self.selected
                .iter()
                .filter_map(Selection::body)
                .filter_map(|name| model.body(name)?.bounds)
                .flatten(),
        )
    }

    fn align_sketch(&mut self) {
        if let Some(sketch) = self.model.active_sketch() {
            self.camera.align(sketch.x, sketch.y);
            if self.model.bodies.is_empty() && sketch.paths.is_empty() {
                self.camera.center = sketch.origin;
                self.camera.span = 130.;
            }
        }
        self.invalidate(false);
    }

    fn dismiss_preview(&mut self) {
        self.timeline.running = false;
        if self.preview.take().is_some() {
            self.invalidate(false);
        }
    }

    fn install(&mut self, model: Model) {
        self.dismiss_preview();
        self.repair = None;
        let first_body = self.model.bodies.is_empty() && !model.bodies.is_empty();
        let changed_sketch = self.model.active != model.active;
        self.model = model;
        self.measure = measure::Report::default();
        self.parameters.clear();
        self.feature = self.feature.filter(|&id| self.model.feature(id).is_some());
        self.selected.retain(|item| match item {
            Selection::Body(name) => self.model.body(name).is_some(),
            Selection::Face { body, index, .. } => self
                .model
                .body(body)
                .is_some_and(|b| b.facets.iter().any(|t| t.face == *index)),
            Selection::Edge { body, index, .. } => self
                .model
                .body(body)
                .is_some_and(|b| b.outlines.iter().any(|e| e.index == Some(*index))),
            Selection::Curve(id) => self
                .model
                .active_sketch()
                .is_some_and(|s| s.lines.iter().any(|line| line.0 == *id)),
            Selection::Point(id) => self
                .model
                .active_sketch()
                .is_some_and(|s| s.points.iter().any(|p| p.0 == *id)),
        });
        if changed_sketch {
            self.selected.clear();
            self.choose(Tool::Select);
            if self.model.active.is_some() {
                self.align_sketch();
            } else {
                self.camera.home();
            }
        }
        if first_body {
            self.fit();
        }
        self.invalidate(false);
    }

    fn change(&mut self, command: &str, params: Value) -> Result<()> {
        let model = self.kernel.edit(command, params)?;
        self.install(model);
        Ok(())
    }

    fn pending_spline(&self) -> bool {
        self.tool == Tool::Spline && !self.anchors.is_empty()
    }

    fn history(&mut self, undo: bool) -> Result<()> {
        self.drag = None;
        if self.pending_spline() {
            if undo {
                self.anchors.pop();
            }
            return Ok(());
        }
        self.change(if undo { "edit.undo" } else { "edit.redo" }, json!({}))?;
        self.choose(Tool::Select);
        self.status = if undo {
            "실행 취소"
        } else {
            "다시 실행"
        }
        .into();
        Ok(())
    }

    fn set_selection(&mut self, pick: Option<Selection>, add: bool) {
        self.dismiss_preview();
        self.repair = None;
        self.fields.remove("body.rename");
        if !add {
            self.selected.clear();
        }
        if let Some(item) = pick {
            if let Some(i) = self.selected.iter().position(|p| p.same(&item)) {
                self.selected.remove(i);
            } else {
                if let Some(at) = item.location()
                    && self.tool == Tool::Hole
                {
                    for (key, x) in ["x", "y", "z"].into_iter().zip(at) {
                        self.fields.insert(key.into(), mm(x));
                    }
                }
                self.selected.push(item);
            }
        }
        self.feature = self
            .selected
            .last()
            .and_then(Selection::body)
            .and_then(|n| self.model.body(n))
            .map(|b| b.feature);
        if self.tool == Tool::Select
            && !matches!(
                self.panel,
                Panel::Constraints | Panel::Plane | Panel::Assembly | Panel::SketchTools
            )
        {
            self.panel = Panel::Model;
        }
        self.status = self
            .selected
            .last()
            .map_or_else(String::new, Selection::label);
        self.invalidate(false);
    }

    fn pick(&mut self, p: Pointer) -> Result<()> {
        if let Some(action) = render::compass_hit(self.camera, p.at) {
            return self.action(action);
        }
        if self.panel == Panel::Motion {
            return Ok(());
        }
        if self.model.active.is_some() {
            if self.tool.trims() {
                return self.trim_at(p.at);
            }
            let item = self.sketch_pick(p.at);
            self.set_selection(item, p.shift || p.ctrl);
            return Ok(());
        }
        if self.picking_reference() {
            return self.pick_reference(p.at);
        }
        if self.panel != Panel::Assembly
            && matches!(
                self.tool,
                Tool::Select
                    | Tool::Extrude
                    | Tool::Revolve
                    | Tool::Sweep
                    | Tool::Loft
                    | Tool::Pipe
                    | Tool::Path
            )
            && let Some(id) = self.sketch_under(p.at)
        {
            if self.tool == Tool::Loft {
                return self.toggle_section(id);
            }
            if matches!(self.tool, Tool::Pipe | Tool::Path)
                || (self.tool == Tool::Sweep
                    && self.model.sketch(id).is_some_and(|s| s.profiles == 0))
            {
                return self.select_path(id);
            }
            if self.tool != Tool::Select {
                return self.select_profile(id);
            }
            self.select_feature(id)?;
            if p.clicks >= 2 {
                return self.action("edit.sketch");
            }
            return Ok(());
        }
        self.dismiss_preview();
        self.ensure_surface();
        let edge_tool = matches!(self.tool, Tool::Fillet | Tool::Chamfer);
        let mut pick = self
            .surface
            .as_ref()
            .and_then(|s| s.pick(&self.model, self.camera, p.at, edge_tool));
        if p.clicks >= 2
            || matches!(
                self.tool,
                Tool::Move
                    | Tool::Combine
                    | Tool::Mirror
                    | Tool::Scale
                    | Tool::Array
                    | Tool::Circular
                    | Tool::Split
                    | Tool::Path
                    | Tool::MeshConvert
                    | Tool::MeshReduce
            )
        {
            pick = pick.and_then(|p| p.body().map(|s| Selection::Body(s.to_owned())));
        }
        self.set_selection(pick, p.shift || p.ctrl || self.tool == Tool::Combine);
        Ok(())
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        if !p.at.iter().chain(&p.delta).all(|x| x.is_finite()) {
            return Ok(());
        }
        if self.panel == Panel::Motion && self.scrub(p)? {
            return Ok(());
        }
        if self.model.active.is_some() {
            self.cursor = self.sketch_pos(p.at, !p.alt);
        }
        match p.phase {
            Phase::Down => {
                let direct = p.button == Button::Left && !p.ctrl && !p.shift;
                let draw = self.tool.drawing() && direct;
                let handle = if direct { self.handle_at(p.at) } else { None };
                let pan = !matches!(p.button, Button::Left)
                    || p.ctrl
                    || (self.model.active.is_some() && !draw && !p.shift);
                let grip = self.model.active.is_some()
                    && self.tool == Tool::Select
                    && p.button == Button::Left
                    && !p.ctrl
                    && !p.shift
                    && render::compass_hit(self.camera, p.at).is_none()
                    && self.sketch_pick(p.at).is_some();
                self.drag = Some(Drag {
                    start: p.at,
                    last: p.at,
                    button: p.button,
                    moved: false,
                    pan,
                    draw,
                    grip,
                    handle,
                });
            }
            Phase::Move => {
                if let Some(mut drag) = self.drag {
                    if !drag.moved && distance(p.at, drag.start) < 3. {
                        return Ok(());
                    }
                    if let Some(handle) = drag.handle {
                        self.drag_handle(handle, drag.start, p);
                    } else if drag.grip {
                        if !drag.moved {
                            self.set_selection(self.sketch_pick(drag.start), false);
                        }
                    } else if drag.draw {
                        if !drag.moved
                            && self.anchors.is_empty()
                            && !matches!(self.tool, Tool::Point | Tool::Text)
                            && let Some(start) = self.sketch_pos(drag.start, !p.alt)
                        {
                            self.anchors.push(start);
                        }
                    } else {
                        let delta = [p.at[0] - drag.last[0], p.at[1] - drag.last[1]];
                        if drag.pan {
                            self.camera.pan(delta);
                        } else {
                            self.camera
                                .orbit(-delta[0] as f64 * 0.008, -delta[1] as f64 * 0.008);
                        }
                        self.invalidate(true);
                    }
                    drag.moved = true;
                    drag.last = p.at;
                    self.drag = Some(drag);
                }
            }
            Phase::Up => {
                if self
                    .drag
                    .is_some_and(|drag| !drag.moved && distance(p.at, drag.start) >= 3.)
                {
                    self.pointer(Pointer {
                        phase: Phase::Move,
                        ..p
                    })?;
                }
                let Some(drag) = self.drag.take() else {
                    return Ok(());
                };
                if let Some(handle) = drag.handle {
                    if drag.moved {
                        self.drag_handle(handle, drag.start, p);
                        self.action("preview")?;
                    }
                } else if drag.grip && drag.moved {
                    let entity = self
                        .selected
                        .last()
                        .and_then(Selection::entity)
                        .context("스케치 항목을 선택하세요.")?;
                    let from = self
                        .sketch_pos(drag.start, false)
                        .context("스케치 정면 보기로 전환하세요.")?;
                    let to = self.cursor.context("스케치 정면 보기로 전환하세요.")?;
                    let params = json!({"entity":entity,"from":from,"to":to,"live":true});
                    self.change("sketch.drag", params)?;
                } else if drag.draw {
                    if !drag.moved
                        && let Some(action) = render::compass_hit(self.camera, p.at)
                    {
                        return self.action(action);
                    }
                    self.draw_at(self.cursor.context("스케치 정면 보기로 전환하세요.")?)?;
                } else if drag.moved {
                    self.invalidate(false);
                } else if drag.button == Button::Left {
                    self.pick(p)?;
                } else if drag.button == Button::Right {
                    self.choose(Tool::Select);
                }
            }
            Phase::Wheel => {
                let factor = (p.delta[1] as f64 * 0.006).clamp(-1., 1.).exp();
                self.camera.zoom(p.at, factor);
                self.invalidate(true);
                if self.model.active.is_some() {
                    self.cursor = self.sketch_pos(p.at, !p.alt);
                }
            }
        }
        Ok(())
    }

    fn key(&mut self, key: Key) -> Result<()> {
        if key.ctrl || key.alt {
            return Ok(());
        }
        let sketch = self.model.active.is_some();
        let action = match key.key.to_ascii_lowercase().as_str() {
            "escape" | "esc" | "delete" | "backspace" if self.picking_reference() => {
                "repair.cancel"
            }
            "enter" | "return" if self.picking_reference() => "repair.apply",
            "escape" | "esc" if self.panel == Panel::Motion && self.preview.is_some() => {
                "study.reset"
            }
            "space" | " " if self.panel == Panel::Motion => "study.play",
            "left" if self.panel == Panel::Motion => "study.prev",
            "right" if self.panel == Panel::Motion => "study.next",
            "escape" | "esc" => "cancel",
            "delete" | "backspace" if self.pending_spline() => "spline.back",
            "delete" | "backspace" => "delete",
            "enter" | "return" if self.tool != Tool::Select => "apply",
            "enter" | "return" if sketch => "finish",
            "f" if key.shift && !sketch => "fit.selection",
            "f" => "fit",
            "home" => "home",
            "1" => "top",
            "2" => "front",
            "3" => "right",
            "g" => "grid",
            "s" if !sketch => "sketch.xy",
            "e" if !sketch => "extrude",
            "j" if !sketch => "assembly",
            "r" if !sketch => "revolve",
            "t" if sketch => "trim",
            "x" if sketch && !self.selected.is_empty() => "construction.toggle",
            "x" if sketch => "construction",
            "b" if !sketch => "box",
            "m" if !sketch => "move",
            "q" if !sketch => "press",
            "h" if !sketch => "hole",
            "l" if sketch => "line",
            "r" if sketch => "rect",
            "c" if sketch => "circle",
            "d" if sketch => "dimension",
            "p" if sketch => "point",
            _ => return Ok(()),
        };
        self.action(action)
    }

    fn ensure_surface(&mut self) {
        let model = self.preview.as_ref().unwrap_or(&self.model);
        if self.surface.is_none()
            && (!model.clouds.is_empty()
                || model
                    .bodies
                    .iter()
                    .any(|b| !b.points.is_empty() || !b.outlines.is_empty()))
        {
            let marks = if self.preview.is_some() {
                &[][..]
            } else {
                &self.selected
            };
            self.surface = Some(Surface::render(
                model,
                self.camera,
                self.style,
                marks,
                self.fast,
            ));
        }
    }

    fn scene(&mut self) -> Scene {
        let mut scene = Scene::new(render::BACK);
        let size = self.camera.size;
        let plane = self
            .model
            .active_sketch()
            .map(Plane::from)
            .unwrap_or_else(|| {
                if self.camera.eye[2].abs() < 0.03 {
                    if self.camera.eye[1].abs() >= self.camera.eye[0].abs() {
                        Plane {
                            origin: [0.; 3],
                            x: X,
                            y: Z,
                        }
                    } else {
                        Plane {
                            origin: [0.; 3],
                            x: Y,
                            y: Z,
                        }
                    }
                } else {
                    Plane::XY
                }
            });
        render::guides(&mut scene, self.camera, plane, self.grid);
        self.ensure_surface();
        if let Some(surface) = self.surface.as_ref() {
            scene.image([0., 0., size.w, size.h], surface.image.clone());
        }
        self.draw_sketches(&mut scene);
        self.draw_handles(&mut scene);
        self.draw_reference(&mut scene);
        self.draw_measurement(&mut scene);
        render::compass(&mut scene, self.camera);
        self.draw_labels(&mut scene);
        self.draw_timeline(&mut scene);
        scene
    }
}

impl Editor for Solid {
    fn wants_hover(&self) -> bool {
        self.model.active.is_some()
    }
    fn extension(&self) -> &'static str {
        self.project_ext
    }
    fn revision(&self) -> u64 {
        self.model.revision
    }
    fn can_undo(&self) -> bool {
        self.pending_spline() || self.model.undo
    }
    fn can_redo(&self) -> bool {
        !self.pending_spline() && self.model.redo
    }

    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        self.copy_selection(cut)
    }

    fn paste(&mut self, text: &str) -> Result<()> {
        self.paste_selection(text)
    }

    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Action(action) => self.action(&action)?,
            Event::Value(key, value) => {
                if self.fields.get(&key) != Some(&value) {
                    self.dismiss_preview();
                }
                self.fields.insert(key, value);
            }
            Event::Files(id, paths) if id == "insert" => {
                let path = paths.first().context("불러올 부품을 선택하세요.")?;
                let model = self.kernel.read_file("insert", path)?;
                self.install(model);
                self.choose(Tool::Select);
                self.fit();
                self.status = "부품을 불러왔습니다.".into();
            }
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) => self.key(k)?,
            Event::Undo => self.history(true)?,
            Event::Redo => self.history(false)?,
            Event::Tick if self.timeline.running => self.advance_motion()?,
            Event::Tick if self.fast && self.drag.is_none() => self.invalidate(false),
            Event::Visible(false) => {
                self.timeline.running = false;
                self.timeline.dragging = false;
                self.drag = None;
                self.invalidate(false);
            }
            _ => {}
        }
        Ok(())
    }

    fn view(&mut self, size: Size) -> Result<View> {
        ensure!(
            [size.w, size.h, size.scale]
                .into_iter()
                .all(|v| v.is_finite() && (0.0..=65536.).contains(&v)),
            "3D 작업 영역 크기를 확인하세요."
        );
        if size != self.camera.size {
            self.camera.size = Size {
                w: size.w.max(1.),
                h: size.h.max(1.),
                scale: size.scale.max(1.),
            };
            self.invalidate(false);
        }
        if self.fit_pending && size.w > 1. && size.h > 1. {
            self.fit();
        }
        let side = self.controls();
        Ok(View {
            toolbar: self.toolbar(&side),
            side,
            scene: self.scene(),
            status: self.message(),
            repaint_ms: if self.timeline.running {
                Some(33)
            } else {
                (self.fast && self.drag.is_none()).then_some(90)
            },
        })
    }

    fn stage_project(&mut self, temp: &Path, target: ProjectWrite<'_>) -> Result<bool> {
        self.kernel.save(temp, target)?;
        Ok(true)
    }

    fn autosave(&mut self, path: &Path) -> Result<bool> {
        self.stage_project(path, ProjectWrite::Recovery(path))
    }

    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        if format.is_empty() {
            return self.kernel.save(path, ProjectWrite::Save(path));
        }
        if format == "png" {
            return self.snapshot(path);
        }
        if format == "obj" {
            // SolidCraft writes an OBJ and a companion material library.
            // Publish them as a single atomic ZIP without a dangling .mtl
            // next to the host's temporary save filename.
            let dir = tempfile::tempdir()?;
            self.kernel.export(&dir.path().join("model.obj"))?;
            let mut zip = zip::ZipWriter::new(std::fs::File::create(path)?);
            for name in ["model.obj", "model.mtl"] {
                let file = dir.path().join(name);
                if file.is_file() {
                    zip.start_file(name, zip::write::SimpleFileOptions::default())?;
                    std::io::copy(&mut std::fs::File::open(file)?, &mut zip)?;
                }
            }
            zip.finish()?;
            return Ok(());
        }
        ensure!(
            matches!(format, "step" | "stl" | "3mf" | "glb" | "3dm" | "usdz"),
            "지원하지 않는 3D 내보내기 형식입니다."
        );
        ensure!(
            path.extension()
                .and_then(|x| x.to_str())
                .is_some_and(|v| v.eq_ignore_ascii_case(format)),
            "파일 확장자가 내보내기 형식과 다릅니다."
        );
        self.kernel.export(path)
    }
}

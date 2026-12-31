//! Folio's private SolidCraft worker. One process owns exactly one design.
//! All input, selection and drawing live in the GPUI tab. There is no window,
//! event loop, socket, script console or external command dispatcher here.

use cad_values::Vec3;
use serde_json::{Value, json};
use solidcraft_engine::{Session, StepId, view};
use std::{
    collections::HashMap,
    error::Error,
    io::{self, BufReader, BufWriter, Read, Write},
    path::Path,
};

#[path = "folio/display.rs"]
mod display;
#[path = "folio/loading.rs"]
mod loading;

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const HEADER: usize = 16 << 20;
const GEOMETRY: usize = 512 << 20;

fn xyz(v: Vec3) -> [f64; 3] {
    [v.x, v.y, v.z]
}

#[derive(Default)]
struct Reply {
    head: Value,
    bytes: Vec<u8>,
}

impl Reply {
    fn result(value: Value) -> Self {
        Self {
            head: json!({"result":value}),
            bytes: vec![],
        }
    }

    fn reserve(&mut self, bytes: usize) -> Result<()> {
        if bytes > GEOMETRY - self.bytes.len() {
            return Err("표시할 형상이 너무 큽니다. 부품을 나눠서 여세요.".into());
        }
        self.bytes.try_reserve(bytes)?;
        Ok(())
    }

    fn point(&mut self, point: Vec3) {
        for x in xyz(point) {
            self.bytes.extend(x.to_le_bytes());
        }
    }

    fn line(&mut self, points: &[Vec3]) -> Result<()> {
        self.reserve(4 + 24 * points.len())?;
        self.bytes.extend((points.len() as u32).to_le_bytes());
        for &point in points {
            self.point(point);
        }
        Ok(())
    }

    fn write_body(&mut self, body: &solidcraft_engine::doc::ModelBody) -> Result<[usize; 3]> {
        let mesh = body.mesh();
        self.reserve(36 * mesh.positions.len() + 16 * mesh.triangles.len())?;
        for (i, &point) in mesh.positions.iter().enumerate() {
            self.point(point);
            let n = mesh.normals.get(i).map_or([0.; 3], |v| v.to_f32());
            for x in n {
                self.bytes.extend(x.to_le_bytes());
            }
        }
        for (i, &[a, b, c]) in mesh.triangles.iter().enumerate() {
            let face = mesh.tri_face.get(i).copied().unwrap_or(u32::MAX);
            for index in [a, b, c, face] {
                self.bytes.extend(index.to_le_bytes());
            }
        }
        let mut edges = 0;
        for (i, points) in mesh.edges.iter().enumerate() {
            if points.len() < 2 || mesh.seams.get(i) == Some(&true) {
                continue;
            }
            self.reserve(4)?;
            let index = if mesh.display_only_edges {
                u32::MAX
            } else {
                i as u32
            };
            self.bytes.extend(index.to_le_bytes());
            self.line(points)?;
            edges += 1;
        }
        Ok([mesh.positions.len(), mesh.triangles.len(), edges])
    }

    // Vertex records use world-space doubles, then three f32 normal components.
    // Faces and edges keep their kernel indices, including gaps from hidden seams.
    fn geometry(
        &mut self,
        s: &Session,
        display: &display::Display,
        keep: Option<&display::Entry>,
    ) -> Result<()> {
        let state = s.world_state()?;
        let entries: Vec<_> = state
            .bodies
            .iter()
            .map(|body| {
                (
                    body,
                    s.body_visible(&body.name),
                    s.display_opacity(&body.name),
                    display.get(body),
                )
            })
            .collect();
        // Use SolidCraft's own scheduler to tessellate independent visible
        // bodies. The same cached meshes are read below in document order.
        // Do not start jobs for small edits or already meshed assemblies.
        const PARALLEL_MIN: usize = 4;
        if entries.len() >= PARALLEL_MIN {
            let cold: Vec<_> = entries
                .iter()
                .filter_map(|&(body, visible, opacity, saved)| {
                    (visible && opacity > 0.0 && saved.is_none() && body.cached_mesh().is_none())
                        .then_some(body)
                })
                .collect();
            if cold.len() >= PARALLEL_MIN {
                solidcraft_engine::kernel::for_each_on_threads(&cold, 8, |body| {
                    let _ = body.mesh();
                });
            }
        }
        let mut display_hits = 0usize;
        let mut bodies = Vec::with_capacity(entries.len());
        for (body, visible, opacity, saved) in entries {
            let mut meta = json!({
                "name":body.name, "feature":body.feature, "visible":visible, "mesh":body.body.is_mesh(),
                "color":s.doc.body_color(body), "opacity":s.doc.model_body_opacity(body) * opacity,
                "vertices":0, "triangles":0, "edges":0, "faces":[]
            });
            if visible && opacity > 0.0 {
                let [vertices, triangles, edges] = if let Some((data, counts)) = saved {
                    display_hits += 1;
                    self.reserve(data.len())?;
                    self.bytes.extend_from_slice(data);
                    counts
                } else {
                    self.write_body(body)?
                };
                meta["vertices"] = json!(vertices);
                meta["triangles"] = json!(triangles);
                meta["edges"] = json!(edges);
                meta["faces"] = Value::Array(
                    s.doc
                        .face_colors(body)
                        .into_iter()
                        .map(|(i, look)| json!([i, look.color, look.opacity * opacity]))
                        .collect(),
                );
            }
            bodies.push(meta);
        }
        if display_hits != 0 {
            self.head["display_hits"] = json!(display_hits);
        }
        if let Some(entry) = keep {
            let _ = entry.save(&bodies, &self.bytes);
        }
        let mut sketches = Vec::new();
        for sk in &state.sketches {
            let mut lines = Vec::new();
            let mut points = Vec::new();
            let visible = view::sketch_shown(s, sk.feature);
            if visible {
                let shown = view::sketch_curves_visible(&sk.sketch);
                for (i, curve) in sk.sketch.curves.iter().enumerate() {
                    if shown.get(i) != Some(&true) {
                        continue;
                    }
                    for part in view::world_curve_parts(&sk.sketch, i, &sk.plane) {
                        self.line(&part)?;
                        lines.push(json!([
                            curve.id,
                            curve.construction,
                            sk.report.curve_determined.get(i).copied().unwrap_or(false)
                        ]));
                    }
                }
                for wire in &sk.sketch.wires {
                    self.line(&wire.pts)?;
                    lines.push(json!(["", false, false]));
                }
                for (i, point) in sk.sketch.points.iter().enumerate() {
                    if view::sketch_point_visible(&sk.sketch, i) {
                        points.push(json!([point.id, [point.pos.x, point.pos.y]]));
                    }
                }
            }
            sketches.push(json!({
                "feature":sk.feature, "visible":visible, "profiles":sk.profiles.len(),
                "origin":xyz(sk.plane.origin), "x":xyz(sk.plane.x), "y":xyz(sk.plane.y),
                "lines":lines, "points":points, "dof":sk.report.shown_dof()
            }));
        }
        let mut clouds = Vec::new();
        for cloud in view::shown_point_clouds(s) {
            let filter = cloud.point_filter();
            let shade = cloud.shade(cloud.color_range());
            // Bound only the display sample. The design retains every point
            // imported by the kernel, including filtered or hidden points.
            let stride = cloud.len().div_ceil(2_000_000).max(1);
            self.reserve(cloud.len().div_ceil(stride) * 27)?;
            let mut count = 0;
            for i in (0..cloud.len()).step_by(stride) {
                if let Some(world) = cloud.world_point(i)
                    && filter.keeps(i, world)
                {
                    self.point(world);
                    self.bytes.extend(shade(i));
                    count += 1;
                }
            }
            clouds.push(json!({"name":cloud.name,"count":count,"total":cloud.len()}));
        }
        self.head["clouds"] = Value::Array(clouds);
        let results: HashMap<_, _> = s.model.results.iter().map(|row| (row.id, row)).collect();
        let features = s
            .doc
            .features
            .iter()
            .map(|f| {
                let inputs: Vec<_> = f
                    .kind
                    .inputs()
                    .into_iter()
                    .zip(&f.param_names)
                    .map(|((label, expression, _), name)| json!([name, label, expression]))
                    .collect();
                let result = results.get(&f.id);
                json!({
                    "id":f.id, "name":f.name, "kind":f.kind.type_name(), "suppressed":f.suppressed,
                    "inputs":inputs, "error":result.and_then(|r| r.error.as_ref()),
                    "warning":result.and_then(|r| r.warning.as_ref())
                })
            })
            .collect();
        // Keep the geometry packet independent of the full assembly graph.
        // Display values use the same millimetres/degrees as joint.drive.
        if !s.doc.occurrences.is_empty() {
            self.head["active_component"] = json!(s.active_component);
            self.head["occurrences"] = Value::Array(
                s.doc
                    .occurrences
                    .iter()
                    .map(|o| json!([o.id, o.name, o.grounded, o.component, o.parent]))
                    .collect(),
            );
        }
        if !s.doc.assembly.studies.is_empty() {
            self.head["studies"] = Value::Array(
                s.doc
                    .assembly
                    .studies
                    .iter()
                    .map(|m| json!([m.id, m.name, m.steps]))
                    .collect(),
            );
        }
        if !s.doc.assembly.joints.is_empty() {
            self.head["joints"] = Value::Array(
                s.doc
                    .assembly
                    .joints
                    .iter()
                    .map(|j| {
                        let axes: Vec<_> = j
                            .kind
                            .dofs()
                            .iter()
                            .enumerate()
                            .map(|(i, label)| {
                                let n = j.values.get(i).copied().unwrap_or_default();
                                json!([
                                    label,
                                    if j.kind.is_angle(i) {
                                        n.to_degrees()
                                    } else {
                                        n
                                    }
                                ])
                            })
                            .collect();
                        let limits: Vec<_> = j
                            .limits
                            .iter()
                            .enumerate()
                            .map(|(i, pair)| {
                                pair.map(|(lo, hi)| {
                                    let bound = |n: f64, k: usize| {
                                        j.exprs
                                            .limits
                                            .get(i)
                                            .and_then(|ends| ends[k].clone())
                                            .unwrap_or_else(|| {
                                                if j.kind.is_angle(i) {
                                                    n.to_degrees()
                                                } else {
                                                    n
                                                }
                                                .to_string()
                                            })
                                    };
                                    [bound(lo, 0), bound(hi, 1)]
                                })
                            })
                            .collect();
                        json!([j.id, j.name, j.kind, axes, limits])
                    })
                    .collect(),
            );
        }
        self.head["features"] = Value::Array(features);
        self.head["bodies"] = Value::Array(bodies);
        self.head["sketches"] = Value::Array(sketches);
        self.head["active"] = json!(s.active_sketch);
        self.head["undo"] = json!(!s.undo.is_empty() || s.active_sketch.is_some());
        self.head["redo"] = json!(!s.redo.is_empty());
        Ok(())
    }

    fn encode(mut self) -> Result<(Vec<u8>, Vec<u8>)> {
        self.head["v"] = json!(1);
        self.head["bytes"] = json!(self.bytes.len());
        let head = serde_json::to_vec(&self.head)?;
        if head.len() > HEADER {
            return Err("3D 모델의 표시 정보가 너무 큽니다.".into());
        }
        Ok((head, self.bytes))
    }
}

// A StepId survives undo/redo. The set of steps is bounded by SolidCraft,
// whose history can also merge a whole sketch edit into a single step.
#[derive(Default, Clone)]
struct Revisions {
    steps: Vec<(StepId, u64, u64)>,
    current: u64,
    last: u64,
}

impl Revisions {
    fn visit(
        &mut self,
        s: &Session,
        before: Option<StepId>,
        first_before: Option<StepId>,
        command: &str,
    ) {
        let previous = s.undo.last().map(|step| step.id);
        if previous == before {
            return;
        }
        let first = s.redo.last().map(|step| step.id);
        if command == "edit.undo" {
            if let Some((_, rev, _)) = self.steps.iter().find(|step| Some(step.0) == first) {
                self.current = *rev;
                return;
            }
        }
        let Some(id) = previous else {
            self.current = 0;
            return;
        };
        if let Some((_, _, rev)) = self.steps.iter().find(|step| step.0 == id) {
            self.current = *rev;
            return;
        }
        self.last += 1;
        // Finishing an edit to the first sketch in a loaded project may
        // replace its entire temporary history with one new StepId. Undo
        // must return to the saved project, not to the last draft revision.
        let start = s
            .undo
            .iter()
            .rev()
            .nth(1)
            .and_then(|prev| self.steps.iter().find(|row| row.0 == prev.id))
            .map(|row| row.2)
            .or_else(|| {
                self.steps
                    .iter()
                    .find(|row| Some(row.0) == first_before)
                    .map(|row| row.1)
            })
            .unwrap_or(self.current);
        self.steps.push((id, start, self.last));
        self.current = self.last;
        if self.steps.len() > s.undo.len() + s.redo.len() + 32 {
            self.steps
                .retain(|row| s.undo.iter().chain(&s.redo).any(|step| step.id == row.0));
        }
    }
}

fn field<'a>(q: &'a Value, id: &str) -> Result<&'a str> {
    q[id]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing {id}").into())
}

fn path(q: &Value) -> Result<(&str, String)> {
    let name = field(q, "path")?;
    let ext = Path::new(name)
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or_default();
    let ext = if !ext.is_empty() && ext.bytes().all(|v| v.is_ascii_digit()) {
        Path::new(name)
            .file_stem()
            .and_then(|stem| Path::new(stem).extension())
            .and_then(|s| s.to_str())
            .filter(|s| s.eq_ignore_ascii_case("prt") || s.eq_ignore_ascii_case("asm"))
            .unwrap_or(ext)
    } else {
        ext
    };
    Ok((name, ext.to_ascii_lowercase()))
}

// Keep private IPC closed to general command execution, plugins and scripts.
// Only user-picked paths enter the file commands, separately from geometry.
fn allowed(id: &str) -> bool {
    matches!(
        id,
        "edit.undo"
            | "edit.redo"
            | "solid.box"
            | "solid.cylinder"
            | "solid.sphere"
            | "solid.extrude"
            | "solid.revolve"
            | "solid.cone"
            | "solid.torus"
            | "solid.coil"
            | "solid.sweep"
            | "solid.loft"
            | "solid.pipe"
            | "solid.dome"
            | "solid.pattern.path"
            | "solid.draft"
            | "solid.split_body"
            | "solid.offset_face"
            | "solid.press_pull"
            | "solid.thread"
            | "solid.fillet"
            | "solid.chamfer"
            | "solid.shell"
            | "solid.hole"
            | "solid.move"
            | "solid.combine"
            | "solid.mirror"
            | "solid.pattern.rectangular"
            | "solid.pattern.circular"
            | "solid.scale"
            | "solid.remove"
            | "mesh.convert"
            | "mesh.reduce"
            | "sketch.create"
            | "sketch.edit"
            | "sketch.finish"
            | "sketch.cancel"
            | "sketch.rectangle.two_point"
            | "sketch.rectangle.center"
            | "sketch.rectangle.rounded"
            | "sketch.circle.two_point"
            | "sketch.ellipse"
            | "sketch.slot.center_to_center"
            | "sketch.spline.fit_point"
            | "sketch.text"
            | "sketch.construction"
            | "sketch.trim"
            | "sketch.break"
            | "sketch.extend"
            | "sketch.offset"
            | "sketch.fillet"
            | "sketch.chamfer.equal_distance"
            | "sketch.mirror"
            | "sketch.scale"
            | "sketch.pattern.rectangular"
            | "sketch.pattern.circular"
            | "sketch.circle.center"
            | "sketch.line"
            | "sketch.arc.three_point"
            | "sketch.polygon.inscribed"
            | "sketch.point"
            | "sketch.dimension"
            | "sketch.constraint.fix"
            | "sketch.constraint.horizontal_vertical"
            | "sketch.constraint.equal"
            | "sketch.constraint.coincident"
            | "sketch.constraint.parallel"
            | "sketch.constraint.perpendicular"
            | "sketch.constraint.tangent"
            | "sketch.constraint.concentric"
            | "sketch.constraint.collinear"
            | "sketch.constraint.midpoint"
            | "sketch.constraint.symmetry"
            | "sketch.move"
            | "sketch.drag"
            | "sketch.copy"
            | "sketch.cut"
            | "sketch.paste"
            | "body.rename"
            | "component.from_bodies"
            | "component.create"
            | "component.activate"
            | "component.move_bodies"
            | "occurrence.copy"
            | "occurrence.reparent"
            | "joint.limits"
            | "motion.study"
            | "motion.play"
            | "motion.delete"
            | "occurrence.ground"
            | "occurrence.move"
            | "component.capture_position"
            | "component.revert_position"
            | "joint.create"
            | "joint.as_built"
            | "joint.drive"
            | "joint.delete"
            | "sketch.delete"
            | "timeline.suppress"
            | "timeline.delete"
            | "timeline.rename"
            | "timeline.copy"
            | "timeline.paste"
            | "timeline.edit"
            | "timeline.rollback"
            | "parameters.add"
            | "parameters.change"
            | "parameters.delete"
            | "browser.visibility"
            | "appearance.assign"
    )
}

#[derive(Default)]
struct Design {
    session: Session,
    revisions: Revisions,
    reusable: bool,
    display: display::Display,
}

impl Design {
    // Both optimizations require a freshly opened, self-contained
    // design. Extend this list only for operations with no external input.
    fn self_contained(&self) -> bool {
        use solidcraft_engine::doc::FeatureKind as F;
        let s = &self.session;
        s.doc.features.len() >= 1024
            && !s.is_dirty()
            && s.provenance_chain.is_none()
            && s.provenance.is_none()
            && s.disk.as_ref().is_some_and(|d| d.len <= (64 << 20))
            && s.doc.links.is_empty()
            && s.doc.canvases.is_empty()
            && s.doc.point_clouds.is_empty()
            && s.doc.features.iter().all(|f| match &f.kind {
                F::Sketch { sketch, .. } => sketch.links.is_empty(),
                F::BodyTransfer { .. }
                | F::Box { .. }
                | F::Cylinder { .. }
                | F::Sphere { .. }
                | F::Extrude { .. }
                | F::Sweep { .. }
                | F::Move { .. }
                | F::Revolve { .. }
                | F::Fillet { .. }
                | F::Scale { .. }
                | F::Pattern { .. }
                | F::Coil { .. }
                | F::Shell { .. }
                | F::Hole { .. }
                | F::Remove { .. } => true,
                _ => false,
            })
    }

    fn open_file(&mut self, q: &Value, name: &str, native: bool) -> Result<(Vec<u8>, Vec<u8>)> {
        let mut fresh = Self::default();
        fresh.session.execute("doc.open", &json!({"path":name}))?;
        // A drawing file loads its linked design. The GPUI editor owns
        // the model history, irrespective of any saved drawing focus.
        fresh.session.model_focus = true;
        let local = native && fresh.self_contained();
        let mut keep = None;
        if local
            && q["display_cache"] == true
            && let Some(entry) = display::Entry::new(&fresh.session, name)
        {
            if let Some(saved) = entry.load(&fresh.session) {
                fresh.display = saved;
            } else {
                keep = Some(entry);
            }
        }
        fresh.reusable = local
            && q["reuse_pending"] == true
            && (fresh.session.model.recomputed > 0 || keep.is_some());
        let reply = fresh.open_state(false, keep.as_ref())?;
        *self = fresh;
        Ok(reply)
    }

    fn handle(&mut self, q: &Value) -> Result<(Vec<u8>, Vec<u8>)> {
        let operation = field(q, "op")?;
        if operation == "finish-cache" {
            if q["poll"] == true
                && self.reusable
                && solidcraft_engine::io::ImportCache::writes_pending()
            {
                return Ok((br#"{"v":1,"bytes":0,"pending":true}"#.to_vec(), Vec::new()));
            }
            // The host asks only on a normal tab close. A cancelled open
            // or a broken pipe must still terminate immediately.
            solidcraft_engine::wait_for_kept_designs();
            return Ok((br#"{"v":1,"bytes":0}"#.to_vec(), Vec::new()));
        }
        let reusable = std::mem::take(&mut self.reusable);
        if operation == "open" {
            let (name, ext) = path(q)?;
            if reusable
                && q["reuse_pending"] == true
                && self.session.path.as_deref() == Some(name)
                && self
                    .session
                    .disk
                    .as_ref()
                    .is_some_and(|d| d.same_opened_file(name))
            {
                self.reusable = true;
                return self.open_state(true, None);
            }
            if !matches!(
                ext.as_str(),
                "sc" | "scprt"
                    | "scasm"
                    | "solidcraft"
                    | "scdwg"
                    | "osd"
                    | "usd"
                    | "usda"
                    | "usdc"
                    | "usdz"
                    | "kicad_pcb"
                    | "kicad_pro"
                    | "pcd"
                    | "e57"
                    | "pts"
                    | "step"
                    | "stp"
                    | "igs"
                    | "iges"
                    | "obj"
                    | "stl"
                    | "ply"
                    | "3mf"
                    | "glb"
                    | "gltf"
                    | "3dm"
                    | "fcstd"
                    | "prt"
                    | "asm"
            ) {
                return Err("지원하지 않는 3D 파일 형식입니다.".into());
            }
            let native = matches!(ext.as_str(), "sc" | "scprt" | "scasm" | "solidcraft");
            // Only a private initial history can overlap drawing. The helper
            // finishes before the caller can issue an edit or undo command.
            return if native {
                solidcraft_engine::doc::Model::with_parallel_undo(|| {
                    self.open_file(q, name, native)
                })
            } else {
                self.open_file(q, name, native)
            };
        }
        if operation == "state" {
            return self.state();
        }
        if operation == "save" {
            let (name, ext) = path(q)?;
            if !matches!(ext.as_str(), "sc" | "scprt" | "scasm" | "solidcraft") {
                return Err("3D 프로젝트 확장자를 확인하세요.".into());
            }
            // SolidCraft derives the design name and rebases links using the
            // save path. Only the host's staging file may receive bytes.
            let mut destination = Path::new(name).to_owned();
            if let Some(value) = q.get("filename") {
                let filename = value.as_str().ok_or("파일 이름 누락")?;
                let file = Path::new(filename);
                if file.file_name().and_then(|s| s.to_str()) != Some(filename)
                    || !file
                        .extension()
                        .and_then(|s| s.to_str())
                        .is_some_and(|s| s.eq_ignore_ascii_case(&ext))
                {
                    return Err("3D 프로젝트 이름을 확인하세요.".into());
                }
                destination.set_file_name(file);
            }
            // Saving a recovery copy must never change the active source path,
            // relative links, undo stack, or what Close considers already saved.
            // Skip optional evaluated shapes and preview generation on the
            // autosave timer. The host compares fingerprints before publishing,
            // including after previous saves that only ran on scratch sessions.
            let cache = q["recovery"] != true;
            let (_, bytes) = self.session.scratch().prepare_host_save(
                "file.save_as",
                &json!({"path":destination, "format":"container", "compression":"fast",
                        "cache":cache, "overwrite":true}),
            )?;
            std::fs::write(name, &bytes)?;
            return Reply::result(json!({"size":bytes.len()})).encode();
        }
        if operation == "export" {
            let (name, ext) = path(q)?;
            if !matches!(
                ext.as_str(),
                "step" | "stp" | "stl" | "obj" | "3mf" | "glb" | "3dm" | "usdz"
            ) {
                return Err("지원하지 않는 3D 내보내기 형식입니다.".into());
            }
            let result = self.session.execute("file.export", &json!({"path":name}))?;
            return Reply::result(result).encode();
        }
        if operation == "query" {
            let command = field(q, "command")?;
            if !matches!(
                command,
                "inspect.measure"
                    | "inspect.interference"
                    | "inspect.center_of_mass"
                    | "timeline.inspect"
                    | "parameters.list"
                    | "motion.list"
                    | "model.faces"
                    | "model.edges"
            ) {
                return Err("지원하지 않는 3D 조회입니다.".into());
            }
            let result = self.session.execute(command, &q["params"])?;
            return Reply::result(result).encode();
        }
        if operation == "preview" {
            let id = field(q, "command")?;
            if !allowed(id)
                || !(id.starts_with("solid.")
                    || id.starts_with("mesh.")
                    || id == "appearance.assign"
                    || id == "motion.play")
                || !q["params"].is_object()
            {
                return Err("미리 볼 수 없는 명령입니다.".into());
            }
            let mut copy = self.session.scratch();
            copy.execute(id, &q["params"])?;
            let mut reply = Reply {
                head: json!({"revision":self.revisions.current}),
                bytes: vec![],
            };
            reply.geometry(&copy, &self.display, None)?;
            return reply.encode();
        }
        let (command, params) = match operation {
            "edit" => {
                let id = field(q, "command")?;
                if !allowed(id) || !q["params"].is_object() {
                    return Err("지원하지 않는 3D 편집 명령입니다.".into());
                }
                // A transient pose must run on the preview scratch session.
                if id == "motion.play" && q["params"].get("preview").is_some() {
                    return Err("모션 미리보기는 별도 요청을 사용하세요.".into());
                }
                // SolidCraft can also read a font file. This editor uses only
                // its built-in face and never accepts paths through a text edit.
                if id == "sketch.text"
                    && q["params"].as_object().is_none_or(|p| {
                        p.keys()
                            .any(|key| !matches!(key.as_str(), "text" | "at" | "height" | "angle"))
                    })
                {
                    return Err("지원하지 않는 스케치 문자 설정입니다.".into());
                }
                (id, q["params"].clone())
            }
            "insert" => {
                let (name, ext) = path(q)?;
                let id = match ext.as_str() {
                    "sc" | "scprt" | "scasm" | "solidcraft" => "component.insert_design",
                    "step" | "stp" | "iges" | "igs" | "3dm" | "fcstd" | "prt" | "asm" => {
                        "file.insert_step"
                    }
                    "obj" | "stl" | "ply" | "3mf" | "glb" | "gltf" | "osd" | "usd" | "usda"
                    | "usdc" | "usdz" => "file.insert_mesh",
                    _ => return Err("불러올 부품의 형식을 확인하세요.".into()),
                };
                let mut params = json!({"path":name});
                if id == "component.insert_design" {
                    params["structure"] = json!(true);
                }
                (id, params)
            }
            _ => return Err("지원하지 않는 3D 요청입니다.".into()),
        };
        let previous = self.session.undo.last().map(|step| step.id);
        let first = self.session.undo.first().map(|step| step.id);
        let revisions = self.revisions.clone();
        let checkpoint = self.session.internal_checkpoint();
        // An edit and the corresponding display data are one transaction. A
        // failed solve or a frame exceeding the limits leaves the tab intact.
        let result = (|| {
            self.session.execute(command, &params)?;
            self.revisions
                .visit(&self.session, previous, first, command);
            self.state()
        })();
        if result.is_ok() {
            self.session.drop_checkpoint(checkpoint);
        } else {
            self.session.restore_checkpoint(checkpoint)?;
            self.revisions = revisions;
        }
        result
    }

    fn state(&self) -> Result<(Vec<u8>, Vec<u8>)> {
        self.open_state(false, None)
    }

    fn open_state(
        &self,
        resumed: bool,
        keep: Option<&display::Entry>,
    ) -> Result<(Vec<u8>, Vec<u8>)> {
        let mut reply = Reply {
            head: json!({"revision":self.revisions.current, "recomputed":self.session.model.recomputed}),
            bytes: Vec::new(),
        };
        if self.reusable {
            reply.head["reusable"] = json!(true);
        }
        if resumed {
            reply.head["recomputed"] = json!(0);
        }
        reply.geometry(&self.session, &self.display, keep)?;
        reply.encode()
    }
}

fn send(output: &mut impl Write, head: &[u8], payload: &[u8]) -> io::Result<()> {
    output.write_all(&(head.len() as u32).to_le_bytes())?;
    output.write_all(head)?;
    output.write_all(payload)?;
    output.flush()
}

fn run() -> io::Result<()> {
    solidcraft_engine::kernel::start();
    solidcraft_engine::kernel::held_kernel::install(Vec::new());
    solidcraft_engine::io::set_source_commit("b294063f26b7ab30f7e0ca9e6365f7a8d9397359");
    solidcraft_engine_app::install();
    let mut design = Design::default();
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout());
    loop {
        let mut size = [0; 4];
        if input.read(&mut size[..1])? == 0 {
            return Ok(());
        }
        input.read_exact(&mut size[1..])?;
        let len = u32::from_le_bytes(size) as usize;
        if !(1..=HEADER).contains(&len) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut request = vec![0; len];
        input.read_exact(&mut request)?;
        let result = serde_json::from_slice::<Value>(&request)
            .map_err(Into::into)
            .and_then(|q| {
                if q["op"] == "open" && q["progress"] == true {
                    loading::open(&mut design, &q, &mut output)
                } else {
                    design.handle(&q)
                }
            });
        let (head, payload) = result.unwrap_or_else(|e| {
            let error = e.to_string().chars().take(4096).collect::<String>();
            (
                json!({"v":1,"bytes":0,"error":error})
                    .to_string()
                    .into_bytes(),
                Vec::new(),
            )
        });
        send(&mut output, &head, &payload)?;
    }
}

fn main() -> io::Result<()> {
    if std::env::args_os().skip(1).collect::<Vec<_>>() != ["--worker-v1"] {
        return Err(io::Error::other("Open 3D designs inside Folio."));
    }
    std::thread::Builder::new()
        .name("solidcraft".into())
        .stack_size(16 << 20)
        .spawn(run)?
        .join()
        .map_err(|_| io::Error::other("3D kernel stopped"))?
}

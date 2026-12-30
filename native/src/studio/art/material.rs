//! Editable MaterialCraft graph and native CPU evaluator. GPUI draws the
//! canvas and ports directly. Neither imports nor rendering execute scripts
//! or consult external resource paths.
use super::*;
use materialcraft_core::{
    ComponentUsage, Gradient, GradientKey, Graph, GraphInstance, Node, NodeId, Package, Resource,
    ResourceBytes, Value,
};
use materialcraft_eval as eval;
use materialcraft_formats as formats;
use materialcraft_nodes as nodes;
use pbr::{Channel, Maps, Viewer};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Mutex};
use texturecraft_geom::{Mesh, primitives};
use texturecraft_texel::{linear_to_srgb, srgb_to_linear};
mod controls;
mod engine;
mod package;

const GENERATORS: [(&str, &str); 16] = [
    ("brick_1", "벽돌"),
    ("brick_2", "타일"),
    ("brick_3", "불규칙 벽돌"),
    ("checker_1", "체커"),
    ("checker_2", "변형 체커"),
    ("gaussian_1", "가우시안 노이즈"),
    ("gaussian_2", "미세 노이즈"),
    ("gaussian_spots_1", "반점"),
    ("crystal_1", "결정"),
    ("gradient_linear_1", "선형 그라디언트"),
    ("clouds_1", "구름"),
    ("bnw_spots_3", "흑백 얼룩"),
    ("directionnal_noise", "방향성 노이즈"),
    ("dirt_3", "먼지"),
    ("fur_1", "섬유"),
    ("starburst", "방사형"),
];
const NODES: [(&str, &str); 20] = [
    ("uniform", "단색"),
    ("blend", "혼합"),
    ("gradient_map", "그라디언트 맵"),
    ("levels", "레벨"),
    ("hsl", "색상 · 채도"),
    ("grayscale_conversion", "흑백 변환"),
    ("normal", "노멀 변환"),
    ("blur", "흐리게"),
    ("directional_blur", "방향 흐림"),
    ("emboss", "엠보싱"),
    ("transformation", "변형"),
    ("warp", "왜곡"),
    ("directional_warp", "방향 왜곡"),
    ("distance", "거리"),
    ("channels_shuffle", "채널 재배치"),
    ("gradient_dynamic", "동적 그라디언트"),
    ("curve", "곡선"),
    ("dot", "연결점"),
    ("input_color", "색상 입력"),
    ("input_grayscale", "그레이 입력"),
];

#[derive(Clone)]
struct Model {
    package: Package,
    index: usize,
    selected: Option<NodeId>,
    warning: Option<String>,
}

impl Model {
    fn graph(&self) -> &Graph {
        &self.package.graphs[self.index]
    }
    fn graph_mut(&mut self) -> &mut Graph {
        &mut self.package.graphs[self.index]
    }
    fn id(&self) -> Result<NodeId> {
        self.selected.context("노드를 먼저 선택하세요.")
    }
    fn node(&self) -> Result<&Node> {
        Ok(self.graph().node(self.id()?)?)
    }
    fn node_mut(&mut self) -> Result<&mut Node> {
        let id = self.id()?;
        Ok(self.graph_mut().node_mut(id)?)
    }
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.package.graphs.is_empty() && self.index < self.package.graphs.len(),
            "편집 가능한 재질 그래프가 없습니다."
        );
        package::validate(&self.package)
    }
    fn new() -> Result<Self> {
        let mut package = Package::new("Material");
        let mut graph = Graph::new("Surface");
        graph.size = [9, 9];
        graph.absolute_output_size = Some([9, 9]);
        package.graphs.push(graph);
        let mut model = Self {
            package,
            index: 0,
            selected: None,
            warning: None,
        };
        let texture = model.generator("brick_1", [0., 32.])?;
        let params = &mut model.graph_mut().node_mut(texture)?.params;
        params.insert("Tiling".into(), Value::Int(5));
        params.insert("Interstice_Width".into(), Value::Float(0.064));
        params.insert("Edge_Smoothness".into(), Value::Float(0.1));
        let port = model.first_output(texture)?;
        let graph = model.graph_mut();
        let ramp = graph.add_node("gradient_map", [225., 0.]);
        let gradient = Gradient {
            keys: vec![
                GradientKey::new(0., [0.028, 0.040, 0.045, 1.]),
                GradientKey::new(1., [0.72, 0.255, 0.075, 1.]),
            ],
        };
        graph
            .node_mut(ramp)?
            .params
            .insert("gradient".into(), Value::Gradient(gradient));
        let normal = graph.add_node("normal", [225., 164.]);
        graph
            .node_mut(normal)?
            .params
            .insert("opengl".into(), Value::Bool(true));
        graph
            .node_mut(normal)?
            .params
            .insert("intensity".into(), Value::Float(1.35));
        graph.connect(texture, &port, ramp, "input")?;
        graph.connect(texture, &port, normal, "input")?;
        for (row, channel, from) in [(0, Channel::BaseColor, ramp), (1, Channel::Normal, normal)] {
            let output = model.output(channel, [463., row as f32 * 164.])?;
            model.graph_mut().connect(from, "output", output, "input")?;
        }
        for (row, channel, amount) in [(2, Channel::Roughness, 0.62), (3, Channel::Metallic, 0.08)]
        {
            let source = model
                .graph_mut()
                .add_node("uniform", [225., row as f32 * 164.]);
            model
                .graph_mut()
                .node_mut(source)?
                .params
                .insert("color_mode".into(), Value::Bool(false));
            model
                .graph_mut()
                .node_mut(source)?
                .params
                .insert("color".into(), Value::Color([amount, amount, amount, 1.]));
            let output = model.output(channel, [463., row as f32 * 164.])?;
            model
                .graph_mut()
                .connect(source, "output", output, "input")?;
        }
        model.selected = Some(ramp);
        Ok(model)
    }
    fn first_output(&self, id: NodeId) -> Result<String> {
        let node = self.graph().node(id)?;
        let (_, outputs) = eval::ports(&self.package, self.graph(), node);
        outputs
            .into_iter()
            .find(|p| p.kind != nodes::PortKind::Value)
            .map(|p| p.id)
            .context("이미지 출력이 없는 노드입니다.")
    }
    fn output(&mut self, channel: Channel, pos: Point) -> Result<NodeId> {
        if let Some(output) = self
            .graph()
            .nodes
            .iter()
            .find(|n| n.def == "output" && eval::output_usage(n) == channel.id())
        {
            return Ok(output.id);
        }
        let id = self.graph_mut().add_node("output", pos);
        let params = &mut self.graph_mut().node_mut(id)?.params;
        params.insert("identifier".into(), Value::Text(channel.id().to_owned()));
        params.insert(
            "usage".into(),
            Value::Enum(ComponentUsage::index(channel.id())),
        );
        Ok(id)
    }

    /// Copy a known generator from the bundled native SBS library into a
    /// private helper graph. The saved package then stands on its own.
    fn generator(&mut self, key: &str, pos: Point) -> Result<NodeId> {
        let &(builtin, label) = GENERATORS
            .iter()
            .find(|(s, _)| *s == key)
            .context("패턴을 확인하세요.")?;
        let helper_name = format!("Folio_{builtin}");
        let path = format!("Sources/{helper_name}");
        ensure!(
            self.graph().sbs_path() != path,
            "현재 그래프를 자신에게 연결할 수 없습니다."
        );
        if !self.package.graphs.iter().any(|g| g.sbs_path() == path) {
            let uri = format!("sbs://{builtin}.sbs");
            let data = formats::sbs::library::read(&uri).map_err(anyhow::Error::msg)?;
            let read = if formats::project::is_archive(&data) {
                formats::project::read_files(
                    &formats::project::unpack(&data)?,
                    &uri,
                    None,
                    &|_| None,
                )?
            } else {
                formats::sbs::read_sbs(&data, &uri, &|_| None)?
            };
            ensure!(
                read.pkg.graphs.len() == 1
                    && read.pkg.resources.is_empty()
                    && read.warnings.is_empty(),
                "기본 재질 그래프를 확인하세요."
            );
            let mut helper = read.pkg.graphs[0].clone();
            helper.folder = "Sources".into();
            helper.name = helper_name;
            self.package.graphs.push(helper);
        }
        let helper = self
            .package
            .graphs
            .iter()
            .find(|g| g.sbs_path() == path)
            .context("패턴을 찾을 수 없습니다.")?;
        let (inputs, outputs) = nodes::graph_interface::graph_ports(helper);
        ensure!(!outputs.is_empty(), "패턴의 출력이 없습니다.");
        let instance = GraphInstance {
            label: label.into(),
            package: String::new(),
            graph: path,
            inputs,
            outputs,
            defaults: BTreeMap::new(),
        };
        self.place_instance(instance, pos)
    }

    fn place_instance(&mut self, instance: GraphInstance, pos: Point) -> Result<NodeId> {
        let graph = self.graph_mut();
        let id = graph.add_node("graph_instance", pos);
        let node = graph.node_mut(id)?;
        node.label.clone_from(&instance.label);
        node.instance = Some(instance);
        Ok(id)
    }

    fn link(&mut self, from: NodeId, output: &str, to: NodeId, input: &str) -> Result<()> {
        let graph = self.graph();
        let (_, sources) = eval::ports(&self.package, graph, graph.node(from)?);
        let (targets, _) = eval::ports(&self.package, graph, graph.node(to)?);
        let src = sources
            .iter()
            .find(|p| p.id == output)
            .context("출력 단자를 확인하세요.")?;
        let dest = targets
            .iter()
            .find(|p| p.id == input)
            .context("입력 단자를 확인하세요.")?;
        ensure!(
            (src.kind == nodes::PortKind::Value) == (dest.kind == nodes::PortKind::Value),
            "값 단자와 이미지 단자는 연결할 수 없습니다."
        );
        self.graph_mut()
            .connect(from, output, to, input)
            .context("연결할 수 없습니다. 순환 연결인지 확인하세요.")?;
        Ok(())
    }
    fn add_bitmap(&mut self, path: &Path, at: Point) -> Result<NodeId> {
        let source = raster::decode(&archive::read(path)?, &archive::extension(path))?;
        ensure!(
            u64::from(source.width()) * u64::from(source.height()) <= 16 * MIB as u64,
            "맵 크기를 1,677만 화소 이하로 줄여 주세요."
        );
        // Keep grayscale and 16-bit data maps in their native precision.
        // Float textures stay linear in the embedded OpenEXR resource.
        let format = match source.color() {
            image::ColorType::Rgb32F | image::ColorType::Rgba32F => image::ImageFormat::OpenExr,
            _ => image::ImageFormat::Png,
        };
        let ext = if format == image::ImageFormat::OpenExr {
            "exr"
        } else {
            "png"
        };
        let mut encoded = std::io::Cursor::new(Vec::new());
        source.write_to(&mut encoded, format)?;
        ensure!(
            encoded.get_ref().len() <= 128 * MIB,
            "이미지 노드는 128MB까지 지원합니다."
        );
        let mut n = self.package.resources.len() + 1;
        while self.package.resource(&format!("Bitmap_{n}")).is_some() {
            n += 1;
        }
        let name = format!("Bitmap_{n}");
        self.package.resources.push(Resource::new(
            &name,
            format!("{name}.{ext}"),
            ResourceBytes::new(encoded.into_inner()),
        ));
        let graph = self.graph_mut();
        let id = graph.add_node("bitmap", at);
        let node = graph.node_mut(id)?;
        node.params.insert("resource".into(), Value::Text(name));
        node.label = archive::name(path);
        Ok(id)
    }
}

pub(super) fn maps_from(bytes: &[u8], ext: &str, edge: u32) -> Result<Maps> {
    let model = Model::read(bytes, ext)?;
    let render = engine::render(
        &model,
        edge,
        &Mutex::new(eval::Cache::new(128 * MIB)),
        false,
    )?;
    render.require_outputs()?;
    Ok(render.maps)
}

mod canvas;

#[derive(Clone, Copy, PartialEq)]
enum Preview {
    Surface,
    Map,
    Node,
}

#[derive(Clone, Copy)]
enum Drag {
    Pan,
    Rotate,
    Light,
    Node {
        id: NodeId,
        start: Point,
        original: Point,
        moved: bool,
    },
    Wire,
}

pub(super) struct Material {
    journal: Journal<Model>,
    cache: Mutex<eval::Cache>,
    render: Option<engine::Render>,
    viewer: Viewer,
    mesh: Mesh,
    mesh_id: &'static str,
    preview: Preview,
    channel: Channel,
    layout: canvas::Layout,
    drag: Option<Drag>,
    pending: Option<(NodeId, String)>,
    cursor: Point,
    focus: Option<String>,
}

impl Material {
    pub(super) fn open(path: Option<&Path>) -> Result<Self> {
        let model = match path {
            Some(p) => Model::read(&archive::read(p)?, &archive::extension(p))?,
            None => Model::new()?,
        };
        Ok(Self {
            journal: Journal::new(model),
            cache: Mutex::new(eval::Cache::new(128 * MIB)),
            render: None,
            viewer: Viewer::default(),
            mesh: primitives::sphere(1., 96, 48),
            mesh_id: "sphere",
            preview: Preview::Surface,
            channel: Channel::BaseColor,
            layout: canvas::Layout::default(),
            drag: None,
            pending: None,
            cursor: [0., 0.],
            focus: None,
        })
    }
    fn model(&self) -> &Model {
        &self.journal.state
    }

    fn commit(&mut self, next: Model, fit: bool) -> Result<()> {
        next.validate()?;
        let before = package::resource_bytes(&self.model().package);
        let after = package::resource_bytes(&next.package);
        self.journal.commit(next, before.abs_diff(after));
        self.invalidate(fit);
        Ok(())
    }
    fn invalidate(&mut self, fit: bool) {
        self.pending = None;
        self.drag = None;
        self.render = None;
        self.layout.fit |= fit;
    }
    fn select(&mut self, id: NodeId) -> Result<()> {
        self.model().graph().node(id)?;
        self.journal.state.selected = Some(id);
        Ok(())
    }
    fn assign(next: &mut Model, c: Channel) -> Result<()> {
        let from = next.id()?;
        let output = eval::ports(&next.package, next.graph(), next.node()?)
            .1
            .into_iter()
            .find(|p| p.kind != nodes::PortKind::Value && Channel::parse(&p.id) == Some(c))
            .map(|p| p.id)
            .map_or_else(|| next.first_output(from), Ok)?;
        let [x, y] = next.node()?.pos;
        let pos = vacant(next.graph(), [x + 230., y]);
        let to = next.output(c, pos)?;
        next.link(from, &output, to, "input")
    }
    fn add(&mut self, key: &str, generator: bool) -> Result<()> {
        let mut next = self.model().clone();
        let pos = insertion(&next);
        let id = if generator {
            next.generator(key, pos)?
        } else {
            ensure!(
                NODES.iter().any(|(k, _)| *k == key),
                "노드 종류를 확인하세요."
            );
            let selected = next.selected;
            let id = next.graph_mut().add_node(key, pos);
            if let Some(from) = selected
                && let Ok(output) = next.first_output(from)
            {
                let (inputs, _) = eval::ports(&next.package, next.graph(), next.graph().node(id)?);
                if let Some(input) = inputs.iter().find(|p| p.kind != nodes::PortKind::Value) {
                    next.link(from, &output, id, &input.id)?;
                }
            }
            id
        };
        next.selected = Some(id);
        self.commit(next, true)
    }
    fn import(&mut self, paths: Vec<PathBuf>) -> Result<()> {
        ensure!(
            !paths.is_empty() && paths.len() <= 32,
            "한 번에 이미지나 재질 파일을 1~32개 선택하세요."
        );
        let mut next = self.model().clone();
        let [x, y] = insertion(&next);
        for path in paths {
            let pos = vacant(next.graph(), [x, y]);
            let ext = archive::extension(&path);
            let id = if matches!(ext.as_str(), "mcraft" | "sbs" | "mcmat") {
                next.add_material(&path, &ext, pos)?
            } else {
                next.add_bitmap(&path, pos)?
            };
            next.selected = Some(id);
            next.validate()?;
        }
        self.commit(next, true)
    }
    fn action(&mut self, id: &str) -> Result<()> {
        match id {
            "fit" => {
                self.layout.fit = true;
                self.viewer.fit();
                return Ok(());
            }
            "surface" => {
                self.preview = Preview::Surface;
                return Ok(());
            }
            "node-preview" => {
                self.preview = Preview::Node;
                return Ok(());
            }
            "sphere" | "cube" | "torus" | "plane" => {
                (self.mesh_id, self.mesh) = match id {
                    "cube" => ("cube", primitives::cube(2.)),
                    "torus" => ("torus", primitives::torus(0.8, 0.36, 96, 48)),
                    "plane" => ("plane", primitives::plane(2., 2)),
                    _ => ("sphere", primitives::sphere(1., 96, 48)),
                };
                self.viewer.fit();
                self.preview = Preview::Surface;
                return Ok(());
            }
            _ => {}
        }
        if let Some(s) = id.strip_prefix("select.") {
            return self.select(NodeId(s.parse()?));
        }
        if let Some(s) = id.strip_prefix("add.") {
            return self.add(s, false);
        }
        if let Some(s) = id.strip_prefix("source.") {
            return self.add(s, true);
        }
        if let Some(s) = id.strip_prefix("channel.") {
            self.channel = Channel::parse(s).context("출력 채널을 확인하세요.")?;
            self.preview = Preview::Map;
            return Ok(());
        }
        if let Some(s) = id.strip_prefix("graph.") {
            let index = s.parse::<usize>()?;
            let graph = self
                .model()
                .package
                .graphs
                .get(index)
                .context("그래프를 확인하세요.")?;
            ensure!(
                graph.function.is_none(),
                "함수 그래프는 이미지 편집기에서 편집할 수 없습니다."
            );
            let selected = graph.nodes.first().map(|n| n.id);
            self.journal.state.index = index;
            self.journal.state.selected = selected;
            self.viewer.invalidate();
            self.invalidate(true);
            return Ok(());
        }
        let mut next = self.model().clone();
        let mut fit = false;
        match id {
            "duplicate" => {
                let mut node = next.node()?.clone();
                ensure!(node.def != "output", "출력 노드는 채널로 추가하세요.");
                node.pos = vacant(next.graph(), [node.pos[0], node.pos[1] + 156.]);
                let old = node.id;
                let new = next.graph_mut().add_node(&node.def, node.pos);
                node.id = new;
                *next.graph_mut().node_mut(new)? = node;
                let wires = next
                    .graph()
                    .connections
                    .iter()
                    .filter(|c| c.to == old)
                    .cloned()
                    .collect::<Vec<_>>();
                for c in wires {
                    next.link(c.from, &c.from_port, new, &c.to_port)?;
                }
                next.selected = Some(new);
                fit = true;
            }
            "disable" => {
                let n = next.node_mut()?;
                n.disabled = !n.disabled;
            }
            "delete" => {
                let id = next.id()?;
                next.graph_mut().remove_nodes(&[id]);
                next.selected = None;
            }
            "new-graph" => {
                let mut n = next.package.graphs.len() + 1;
                while next
                    .package
                    .graphs
                    .iter()
                    .any(|g| g.name == format!("Surface_{n}"))
                {
                    n += 1;
                }
                let mut graph = Graph::new(&format!("Surface_{n}"));
                graph.size = [9; 2];
                graph.absolute_output_size = Some([9; 2]);
                let id = graph.add_node("uniform", [0., 0.]);
                next.index = next.package.graphs.len();
                next.package.graphs.push(graph);
                next.selected = Some(id);
                Self::assign(&mut next, Channel::BaseColor)?;
                fit = true;
            }
            _ => {
                if let Some(s) = id.strip_prefix("assign.") {
                    let channel = Channel::parse(s).context("채널을 확인하세요.")?;
                    Self::assign(&mut next, channel)?;
                    self.channel = channel;
                    fit = true;
                } else if let Some(input) = id.strip_prefix("disconnect.") {
                    let target = next.id()?;
                    if !next.graph_mut().disconnect(target, input) {
                        return Ok(());
                    }
                } else if let Some(port) = id.strip_prefix("wire.") {
                    self.pending = Some((next.id()?, port.to_owned()));
                    return Ok(());
                } else if let Some(port) = id.strip_prefix("connect.") {
                    let (from, output) = self
                        .pending
                        .as_ref()
                        .context("먼저 출력 단자를 누르세요.")?;
                    let to = next.id()?;
                    next.link(*from, output, to, port)?;
                } else if let Some(s) = id.strip_prefix("resolution.") {
                    let px = integer(s, 32, 4096)?;
                    ensure!(
                        px.is_power_of_two(),
                        "해상도는 2의 거듭제곱으로 선택하세요."
                    );
                    let g = next.graph_mut();
                    let exp = px.ilog2();
                    g.size = [exp; 2];
                    g.absolute_output_size = Some([exp as i32; 2]);
                    g.relative_output_size = None;
                    g.output_size_function = None;
                } else if let Some(s) = id.strip_prefix("toggle.") {
                    let value = controls::value(&next, s)?;
                    let Value::Bool(b) = value else {
                        bail!("켜기 또는 끄기 속성이 아닙니다.")
                    };
                    controls::set(&mut next, s, if b { "false" } else { "true" })?;
                } else if let Some(s) = id.strip_prefix("cycle.") {
                    controls::cycle(&mut next, s)?;
                } else if let Some(s) = id.strip_prefix("insert.") {
                    controls::set(&mut next, &format!("{s}@insert"), "")?;
                } else if let Some(s) = id.strip_prefix("remove.") {
                    let (key, position) = s.split_once('@').context("제어점을 확인하세요.")?;
                    controls::set(&mut next, &format!("{key}@remove{position}"), "")?;
                } else {
                    bail!("재질 명령을 확인하세요.");
                }
            }
        }
        self.commit(next, fit)
    }
    fn field(&mut self, id: &str, text: &str) -> Result<()> {
        let mut next = self.model().clone();
        match id {
            "label" => {
                ensure!(text.chars().count() <= 120, "이름은 120자까지 입력하세요.");
                next.node_mut()?.label = text.to_owned();
            }
            "seed" => {
                let g = next.graph_mut();
                g.seed = text.trim().parse().context("정수 시드를 입력하세요.")?;
                g.seed_function = None;
            }
            _ => controls::set(&mut next, id, text)?,
        }
        self.commit(next, false)
    }
}

fn insertion(next: &Model) -> Point {
    let pos = next
        .node()
        .map(|n| [n.pos[0] + 225., n.pos[1]])
        .unwrap_or([0., 0.]);
    vacant(next.graph(), pos)
}

fn vacant(graph: &Graph, mut pos: Point) -> Point {
    while graph
        .nodes
        .iter()
        .any(|n| (n.pos[0] - pos[0]).abs() < 187. && (n.pos[1] - pos[1]).abs() < 140.)
    {
        pos[1] += 156.;
    }
    pos
}

impl Editor for Material {
    fn wants_hover(&self) -> bool {
        true
    }
    fn extension(&self) -> &'static str {
        "mcraft"
    }
    fn revision(&self) -> u64 {
        self.journal.revision
    }
    fn can_replace_source(&self) -> bool {
        self.model().warning.is_none()
    }
    fn can_undo(&self) -> bool {
        !self.journal.past.is_empty()
    }
    fn can_redo(&self) -> bool {
        !self.journal.future.is_empty()
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Undo | Event::Redo => {
                self.journal.restore(matches!(event, Event::Redo));
                self.invalidate(false);
                self.viewer.invalidate();
            }
            Event::Value(id, s) => return self.field(&id, &s),
            Event::Action(s) => return self.action(&s),
            Event::Files(_, paths) => return self.import(paths),
            Event::Pointer(p) => return self.pointer(p),
            Event::Key(k) => match k.key.as_str() {
                "backspace" | "delete" if self.model().selected.is_some() => {
                    return self.action("delete");
                }
                "d" if k.ctrl => return self.action("duplicate"),
                "escape" => {
                    self.pending = None;
                    self.drag = None;
                }
                "f" | "0" => return self.action("fit"),
                "enter" if self.model().selected.is_some() => self.focus = Some("label".into()),
                _ => {}
            },
            Event::Visible(false) => {
                self.drag = None;
                self.pending = None;
            }
            _ => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        if self.render.is_none() {
            let edge = if cfg!(debug_assertions) { 128 } else { 256 };
            self.render = Some(engine::render(self.model(), edge, &self.cache, true)?);
        }
        let mut view = View {
            scene: Scene::new(0x171a20),
            ..View::default()
        };
        self.draw(&mut view.scene, size);
        self.controls(&mut view);
        Ok(view)
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.drag.is_some() {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let model = self.model();
        let bytes = match format {
            "" => model.project_bytes()?,
            "mcmat" => formats::material::write_material(&model.package, model.index)?,
            "sbs" => {
                ensure!(
                    model.package.resources.is_empty() && model.package.dependencies.is_empty(),
                    "첨부 파일이 있는 재질은 MCRAFT 또는 MCMAT로 저장하세요."
                );
                formats::sbs::write_sbs(&model.package)?
            }
            "png16" | "maps16" => {
                return engine::export16(
                    model,
                    &self.cache,
                    path,
                    (format == "png16").then_some(self.channel),
                );
            }
            "maps" | "png" => {
                let size = model.graph().size_px();
                let edge = size[0].max(size[1]);
                let render = engine::render(model, edge, &self.cache, false)?;
                render.require_outputs()?;
                if format == "maps" {
                    return pbr::export_maps(path, &render.maps);
                }
                let image = render
                    .maps
                    .get(&self.channel)
                    .context("선택한 출력 채널의 연결을 확인하세요.")?;
                raster::encode(image, "png", 94)?
            }
            _ => bail!("재질 저장 형식을 확인하세요."),
        };
        fs::write(path, bytes)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;

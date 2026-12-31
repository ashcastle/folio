use super::*;
use materialcraft_core::{CurvePoint, ExposedParameter};

pub(super) fn title(node: &Node) -> String {
    if !node.label.is_empty() {
        return node.label.clone();
    }
    if node.def == "output"
        && let Some(c) = Channel::parse(eval::output_usage(node))
    {
        return format!("{} 출력", pbr::title(c));
    }
    if let Some((_, s)) = NODES.iter().find(|(key, _)| *key == node.def) {
        return s.to_string();
    }
    if let Some(instance) = &node.instance {
        return instance.label.clone();
    }
    nodes::find(&node.def)
        .map(|def| def.label.to_owned())
        .unwrap_or_else(|| node.def.clone())
}

fn label<'a>(id: &str, fallback: &'a str) -> &'a str {
    match id {
        "color" => "색상",
        "color_mode" => "컬러",
        "intensity" => "강도",
        "mode" => "혼합 방식",
        "opacity" => "불투명도",
        "angle" => "각도 (회전)",
        "position" => "위치",
        "offset" => "이동",
        "opacity_mask" => "투명도 마스크",
        "repeat" => "반복",
        "alpha" => "알파",
        "hue" => "색조",
        "saturation" => "채도",
        "lightness" => "명도",
        "in_low" => "입력 흑점",
        "in_high" => "입력 백점",
        "in_mid" => "중간톤",
        "out_low" => "출력 흑점",
        "out_high" => "출력 백점",
        "height_alpha" => "높이 알파",
        "identifier" => "식별자",
        "highlight" => "밝은 부분",
        "shadow" => "그림자",
        "red" => "빨강",
        "green" => "초록",
        "blue" => "파랑",
        "Tiling" => "반복 수",
        "Edge_Smoothness" => "가장자리",
        "Interstice_Width" => "간격",
        _ => fallback,
    }
}

struct Spec<'a> {
    key: String,
    label: &'a str,
    current: &'a Value,
    range: (f32, f32),
    options: Vec<(i32, &'a str)>,
}

impl<'a> Spec<'a> {
    fn exposed(e: &'a ExposedParameter, prefix: &str, current: Option<&'a Value>) -> Self {
        let range = if e.clamp && e.min.is_finite() && e.max.is_finite() {
            (e.min.min(e.max), e.min.max(e.max))
        } else {
            (-65536., 65536.)
        };
        Self {
            key: format!("{prefix}{}", e.id),
            label: label(&e.id, if e.label.is_empty() { &e.id } else { &e.label }),
            current: current.unwrap_or(&e.default),
            range,
            options: e
                .options
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    (
                        e.option_values.get(i).copied().unwrap_or(i as i32),
                        s.as_str(),
                    )
                })
                .collect(),
        }
    }
    fn node(model: &'a Model) -> Vec<Self> {
        let Ok(n) = model.node() else { return vec![] };
        if let Some((_, g)) = model.package.instance_graph(n) {
            return g
                .exposed
                .iter()
                .map(|e| Self::exposed(e, "param.", n.params.get(&e.id)))
                .collect();
        }
        let Some(def) = nodes::find(&n.def) else {
            return vec![];
        };
        def.params
            .iter()
            .filter(|p| {
                !p.resource
                    && !matches!(
                        p.id,
                        "group" | "description" | "user_data" | "usage_color_space"
                    )
            })
            .map(|p| {
                let (low, high) = p.hard_limits();
                Self {
                    key: format!("param.{}", p.id),
                    label: label(p.id, p.label),
                    current: n.params.get(p.id).unwrap_or(&p.default),
                    range: (low.max(-65536.), high.min(65536.)),
                    options: p
                        .options
                        .iter()
                        .enumerate()
                        .map(|(i, s)| (i as i32, *s))
                        .collect(),
                }
            })
            .collect()
    }
    fn graph(model: &'a Model) -> Vec<Self> {
        let g = model.graph();
        g.exposed
            .iter()
            .map(|e| Self::exposed(e, "input.", g.inputs.get(&e.id)))
            .collect()
    }
    fn get(model: &'a Model, key: &str) -> Result<Self> {
        let fields = if key.starts_with("input.") {
            Self::graph(model)
        } else {
            Self::node(model)
        };
        fields
            .into_iter()
            .find(|s| s.key == key)
            .context("변경할 속성을 찾을 수 없습니다.")
    }
    fn controls(&self, list: &mut Vec<Control>) {
        let id = &self.key;
        let title = self.label;
        let number = |xs: &[f32]| {
            xs.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        };
        let field = |value: String| Control::field(id, title, value);
        let control = match self.current {
            Value::Bool(b) => Control::choice(
                format!("toggle.{id}"),
                format!("{} · {}", title, if *b { "켬" } else { "끔" }),
                *b,
            ),
            Value::Enum(_) | Value::Int(_) if !self.options.is_empty() => {
                let index = self.current.as_i32().unwrap_or_default();
                let name = self
                    .options
                    .iter()
                    .find(|(n, _)| *n == index)
                    .map(|(_, s)| *s)
                    .unwrap_or("선택");
                Control::button(format!("cycle.{id}"), format!("{title} · {name} ›"))
            }
            Value::Float(x) => field(x.to_string()),
            Value::Int(x) => field(x.to_string()),
            Value::Enum(x) => field(x.to_string()),
            Value::Color(c) => {
                list.push(field(hex(*c)));
                Control::field(format!("{id}@alpha"), "알파", c[3])
            }
            Value::Text(value) => field(value.clone()),
            Value::Gradient(g) => {
                list.push(Control::section("그라디언트"));
                for (i, k) in g.keys.iter().enumerate() {
                    list.push(Control::field(
                        format!("{id}@color{i}"),
                        format!("색상 {}", i + 1),
                        hex(k.color),
                    ));
                    list.push(Control::field(format!("{id}@pos{i}"), "위치 0~1", k.pos));
                    list.push(Control::field(format!("{id}@alpha{i}"), "알파", k.color[3]));
                    if g.keys.len() > 2 {
                        list.push(Control::button(
                            format!("remove.{id}@{i}"),
                            format!("색상 {} 삭제", i + 1),
                        ));
                    }
                }
                Control::button(format!("insert.{id}"), "색상 추가")
            }
            Value::Curve(c) => {
                list.push(Control::section("곡선 · 입력, 출력"));
                for (i, p) in c.points.iter().enumerate() {
                    list.push(Control::field(
                        format!("{id}@point{i}"),
                        format!("제어점 {}", i + 1),
                        number(&[p.x, p.y]),
                    ));
                    if c.points.len() > 2 {
                        list.push(Control::button(
                            format!("remove.{id}@{i}"),
                            format!("제어점 {} 삭제", i + 1),
                        ));
                    }
                }
                Control::button(format!("insert.{id}"), "제어점 추가")
            }
            Value::PatternGraph(_) | Value::Function(_) => {
                Control::note(format!("{title} · 원본 함수 유지"))
            }
            value => {
                let count = value
                    .type_name()
                    .chars()
                    .last()
                    .and_then(|c| c.to_digit(10))
                    .unwrap_or(1);
                let Some(xs) = value.as_vec4() else { return };
                field(number(&xs[..count.min(4) as usize]))
            }
        };
        list.push(control);
    }
}

fn hex(c: [f32; 4]) -> String {
    let value =
        packed([c[0], c[1], c[2]].map(|v| (linear_to_srgb(v.max(0.)) * 255.).round() as u8));
    format!("#{value:06X}")
}
pub(super) fn rgba(text: &str, a: f32) -> Result<[f32; 4]> {
    let [r, g, b] = rgb(color(text)?).map(|v| srgb_to_linear(v as f32 / 255.));
    Ok([r, g, b, a])
}
fn components(text: &str, range: (f32, f32)) -> Result<Vec<f32>> {
    text.split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .map(|s| number(s, range.0, range.1))
        .collect()
}
fn position(xs: impl Iterator<Item = f32>) -> f32 {
    let mut prev = 0.;
    let mut best = 0.;
    let mut at = 0.5;
    for x in xs.chain(std::iter::once(1.)) {
        if x - prev > best {
            best = x - prev;
            at = (x + prev) * 0.5;
        }
        prev = x;
    }
    at
}

pub(super) fn value(model: &Model, key: &str) -> Result<Value> {
    Ok(Spec::get(model, key)?.current.clone())
}
pub(super) fn cycle(model: &mut Model, key: &str) -> Result<()> {
    let spec = Spec::get(model, key)?;
    ensure!(!spec.options.is_empty(), "선택 가능한 값이 없습니다.");
    let i = spec
        .options
        .iter()
        .position(|(n, _)| Some(*n) == spec.current.as_i32())
        .map_or(0, |j| (j + 1) % spec.options.len());
    let next = spec.options[i].0.to_string();
    set(model, key, &next)
}
pub(super) fn set(model: &mut Model, key: &str, text: &str) -> Result<()> {
    ensure!(text.len() <= 4096, "속성 값이 너무 깁니다.");
    let (key, part) = key.split_once('@').unwrap_or((key, ""));
    let spec = Spec::get(model, key)?;
    let mut new = spec.current.clone();
    match &mut new {
        Value::Color(c) => {
            if part == "alpha" {
                c[3] = number(text, 0., 1.)?;
            } else {
                *c = rgba(text, c[3])?;
            }
        }
        Value::Bool(x) => *x = text.parse().context("true 또는 false 값을 입력하세요.")?,
        Value::Enum(_) | Value::Int(_) if !spec.options.is_empty() => {
            let next: i32 = text.parse().context("옵션 번호를 입력하세요.")?;
            ensure!(
                spec.options.iter().any(|(n, _)| *n == next),
                "옵션 번호를 확인하세요."
            );
            new = spec
                .current
                .coerce_json(&serde_json::json!(next))
                .context("선택한 옵션을 적용할 수 없습니다.")?;
        }
        Value::Text(s) => *s = text.to_owned(),
        Value::Gradient(g) => {
            if part == "insert" {
                ensure!(
                    g.keys.len() < 128,
                    "그라디언트는 최대 128개 색을 지원합니다."
                );
                let pos = position(g.keys.iter().map(|k| k.pos));
                g.keys.push(GradientKey::new(pos, [0.5, 0.5, 0.5, 1.]));
            } else if let Some(s) = part.strip_prefix("remove") {
                let i: usize = s.parse()?;
                ensure!(
                    i < g.keys.len() && g.keys.len() > 2,
                    "최소 두 색이 필요합니다."
                );
                g.keys.remove(i);
            } else {
                let start = part
                    .find(|c: char| c.is_ascii_digit())
                    .context("색상 번호를 확인하세요.")?;
                let i: usize = part[start..].parse()?;
                let k = g.keys.get_mut(i).context("색상 번호를 확인하세요.")?;
                match &part[..start] {
                    "color" => k.color = rgba(text, k.color[3])?,
                    "pos" => k.pos = number(text, 0., 1.)?,
                    "alpha" => k.color[3] = number(text, 0., 1.)?,
                    _ => bail!("그라디언트 속성을 확인하세요."),
                }
            }
            g.sort();
        }
        Value::Curve(c) => {
            if part == "insert" {
                ensure!(
                    c.points.len() < 128,
                    "곡선은 최대 128개 제어점을 지원합니다."
                );
                let x = position(c.points.iter().map(|p| p.x));
                c.points.push(CurvePoint::new(x, x));
            } else if let Some(s) = part.strip_prefix("remove") {
                let i: usize = s.parse()?;
                ensure!(
                    i < c.points.len() && c.points.len() > 2,
                    "최소 두 점이 필요합니다."
                );
                c.points.remove(i);
            } else {
                let i: usize = part
                    .strip_prefix("point")
                    .context("제어점 번호를 확인하세요.")?
                    .parse()?;
                let values = components(text, (0., 1.))?;
                ensure!(
                    values.len() == 2,
                    "입력, 출력 순으로 0~1 사이 값을 입력하세요."
                );
                let p = c.points.get_mut(i).context("제어점 번호를 확인하세요.")?;
                *p = CurvePoint::new(values[0], values[1]);
            }
            c.points.sort_by(|a, b| a.x.total_cmp(&b.x));
        }
        Value::Function(_) | Value::PatternGraph(_) => bail!("함수는 변경할 수 없습니다."),
        Value::Enum(v) => *v = integer(text, 0, 65535)?,
        value => {
            let count = value
                .type_name()
                .chars()
                .last()
                .and_then(|c| c.to_digit(10))
                .unwrap_or(1);
            let values = components(text, spec.range)?;
            ensure!(
                values.len() == count as usize,
                "쉼표로 구분해 숫자 {count}개를 입력하세요."
            );
            if value.type_name().starts_with("int") {
                ensure!(values.iter().all(|n| n.fract() == 0.), "정수를 입력하세요.");
            }
            let json = if count == 1 {
                serde_json::json!(values[0])
            } else {
                serde_json::json!(values)
            };
            *value = value
                .coerce_json(&json)
                .context("숫자 형식을 확인하세요.")?;
        }
    }
    if let Some(key) = key.strip_prefix("input.") {
        model.graph_mut().inputs.insert(key.into(), new);
    } else {
        let key = key.strip_prefix("param.").context("속성을 확인하세요.")?;
        let node = model.node_mut()?;
        ensure!(
            !node.bindings.contains_key(key) && !node.functions.contains_key(key),
            "입력 또는 함수가 제어하는 값입니다."
        );
        node.params.insert(key.into(), new);
    }
    Ok(())
}

impl Material {
    pub(super) fn controls(&self, view: &mut View) {
        let model = self.model();
        let graph = model.graph();
        let Some(render) = &self.render else { return };
        let [w, h] = graph.size_px();
        let pending = self.pending.is_some();
        view.toolbar = vec![
            Control::button("fit", "화면 맞춤"),
            Control::choice("surface", "3D 재질", self.preview == Preview::Surface),
            Control::choice("node-preview", "노드 보기", self.preview == Preview::Node),
            Control::Separator,
            Control::panel("add-comment", "주석", false),
            Control::panel("add-frame", "프레임", false),
            Control::button("add.uniform", "+ 단색"),
            Control::button("add.blend", "+ 혼합"),
            Control::button("source.crystal_1", "+ 결정"),
            Control::button("add.normal", "+ 노멀"),
            Control::files("bitmap", "이미지·재질 노드", true),
            Control::export("maps", "PBR 맵 ZIP", "zip"),
        ];
        view.toolbar.extend([
            Control::button("pbr-graph", "PBR 그래프"),
            Control::button("select-all", "모두 선택"),
        ]);
        if model.selected.is_some()
            && !graph
                .nodes
                .iter()
                .any(|n| model.chosen(n.id) && n.def == "output")
        {
            view.toolbar.push(Control::button("duplicate", "노드 복제"));
        }
        if model.selected.is_some() || model.annotation.is_some() {
            view.toolbar.push(Control::button("delete", "선택 삭제"));
        }
        if !model.others.is_empty() {
            view.toolbar.extend([
                Control::button("align.left", "왼쪽 정렬"),
                Control::button("align.top", "위 정렬"),
                Control::button("align.hdistribute", "가로 간격"),
                Control::button("align.vdistribute", "세로 간격"),
            ]);
        }
        let list = &mut view.side;
        if let Some(warning) = &model.warning {
            list.push(Control::note(warning));
        }
        if let Some((id, err)) = render.errors.first_key_value() {
            list.push(Control::note(format!("노드 {} · {err}", id.0)));
        }
        if let Some(item) = model.annotation {
            match item {
                Annotation::Frame(i) => {
                    let f = &graph.frames[i];
                    list.extend([
                        Control::section("프레임"),
                        Control::field("item-text", "제목", &f.title),
                        Control::field("item-description", "설명", &f.description),
                        Control::choice("frame-title", "제목 표시", f.title_visible),
                        Control::field("item-color", "영역 색상", hex(f.color)),
                        Control::field("item-opacity", "불투명도", f.color[3]),
                        Control::button("frame-contents", "영역 안 노드 선택"),
                        Control::button("delete", "프레임만 삭제"),
                    ]);
                }
                Annotation::Comment(i) => {
                    list.extend([
                        Control::section("주석"),
                        Control::field("item-text", "내용", &graph.comments[i].text),
                        Control::button("delete", "주석 삭제"),
                    ]);
                }
            }
            let [x, y, w, h] = item.rect(graph);
            list.extend([
                Control::field("item-x", "X", x),
                Control::field("item-y", "Y", y),
                Control::field("item-width", "너비", w),
                Control::field("item-height", "높이", h),
            ]);
        }
        if !model.others.is_empty() {
            list.push(Control::section(format!(
                "노드 {}개 정렬",
                model.others.len() + 1
            )));
            for (key, label) in [
                ("left", "왼쪽"),
                ("right", "오른쪽"),
                ("top", "위"),
                ("bottom", "아래"),
                ("hcenter", "가로 중앙"),
                ("vcenter", "세로 중앙"),
                ("hdistribute", "가로 간격"),
                ("vdistribute", "세로 간격"),
                ("grid", "격자에 맞춤"),
            ] {
                list.push(Control::button(format!("align.{key}"), label));
            }
        }
        if let Ok(n) = model.node() {
            list.push(Control::section(format!("{} · {}", n.id.0, title(n))));
            list.push(Control::field("label", "이름", &n.label));
            list.push(Control::choice("disable", "우회", n.disabled));
            if !graph
                .nodes
                .iter()
                .any(|n| model.chosen(n.id) && n.def == "output")
            {
                list.push(Control::button("duplicate", "노드 복제"));
                list.push(Control::button("duplicate-unlinked", "연결 없이 복제"));
            }
            list.push(Control::button("delete", "노드 삭제"));
            if graph.connections.iter().any(|edge| edge.to == n.id) {
                list.push(Control::button(
                    "select-upstream",
                    "연결된 입력 노드 모두 선택",
                ));
            }
            if graph.connections.iter().any(|edge| edge.from == n.id) {
                list.push(Control::button(
                    "select-downstream",
                    "연결된 출력 노드 모두 선택",
                ));
            }
            for spec in Spec::node(model) {
                spec.controls(list);
            }
            let (inputs, outputs) = eval::ports(&model.package, graph, n);
            if !inputs.is_empty() || !outputs.is_empty() {
                list.push(Control::section("단자 연결"));
            }
            for p in inputs {
                if pending {
                    list.push(Control::button(
                        format!("connect.{}", p.id),
                        format!("→ {} 연결", p.label),
                    ));
                }
                if let Some(c) = graph.input_of(n.id, &p.id) {
                    list.push(Control::button(
                        format!("disconnect.{}", p.id),
                        format!("{} ← {} 해제", p.label, c.from.0),
                    ));
                } else if !pending {
                    list.push(Control::note(format!("{} · 입력 없음", p.label)));
                }
            }
            for p in &outputs {
                list.push(Control::button(
                    format!("wire.{}", p.id),
                    format!("{} → 연결 시작", p.label),
                ));
            }
            if outputs.iter().any(|p| p.kind != nodes::PortKind::Value) {
                list.push(Control::section("선택 노드를 출력에 연결"));
                for (c, label) in pbr::CHANNELS {
                    let active = graph.connections.iter().any(|wire| {
                        wire.from == n.id
                            && graph.node(wire.to).is_ok_and(|node| {
                                node.def == "output" && eval::output_usage(node) == c.id()
                            })
                    });
                    list.push(Control::choice(format!("assign.{}", c.id()), label, active));
                }
            }
        }
        list.push(Control::section("출력 및 미리보기"));
        for c in render.maps.keys() {
            list.push(Control::choice(
                format!("channel.{}", c.id()),
                pbr::title(*c),
                self.preview == Preview::Map && *c == self.channel,
            ));
        }
        for (id, label) in [
            ("sphere", "구"),
            ("cube", "정육면체"),
            ("torus", "고리"),
            ("plane", "평면"),
        ] {
            list.push(Control::choice(
                id,
                label,
                self.mesh_id == id && self.preview == Preview::Surface,
            ));
        }
        list.push(Control::section(format!("{} × {} px", w, h)));
        list.push(Control::field("width", "너비 px", w));
        list.push(Control::field("height", "높이 px", h));
        for edge in [128, 256, 512, 1024, 2048] {
            list.push(Control::choice(
                format!("resolution.{edge}"),
                format!("{edge} px"),
                w == edge && h == edge,
            ));
        }
        list.push(Control::field("seed", "시드", graph.seed));
        for spec in Spec::graph(model) {
            spec.controls(list);
        }
        let export = list.len();
        list.push(Control::section("내보내기"));
        list.push(Control::export(
            "png",
            format!("{} PNG", pbr::title(self.channel)),
            "png",
        ));
        if render.authored.contains(&self.channel) {
            list.push(Control::export(
                "png16",
                format!("{} 16비트 PNG", pbr::title(self.channel)),
                "png",
            ));
        }
        if !render.authored.is_empty() {
            list.push(Control::export("maps16", "그래프 출력 16비트 ZIP", "zip"));
        }
        list.push(Control::export("mcmat", "재질 MCMAT", "mcmat"));
        if model.package.resources.is_empty() && model.package.dependencies.is_empty() {
            list.push(Control::export("sbs", "그래프 SBS", "sbs"));
        }
        let nodes = list.len();
        list.push(Control::section("노드 추가"));
        for (key, label) in NODES {
            list.push(Control::button(format!("add.{key}"), label));
        }
        list.push(Control::section("패턴 생성기"));
        for (key, label) in GENERATORS {
            list.push(Control::button(format!("source.{key}"), label));
        }
        let graphs = list.len();
        list.push(Control::section("그래프"));
        list.push(Control::field("graph-name", "그래프 이름", &graph.name));
        list.extend([
            Control::button("new-graph", "새 그래프"),
            Control::button("pbr-graph", "PBR 출력 6개로 시작"),
            Control::button("empty-graph", "빈 그래프"),
            Control::button("duplicate-graph", "그래프 복제"),
        ]);
        for (i, g) in model
            .package
            .graphs
            .iter()
            .enumerate()
            .filter(|(_, g)| g.function.is_none())
        {
            list.push(Control::choice(
                format!("graph.{i}"),
                g.sbs_path(),
                i == model.index,
            ));
        }
        for (index, item) in arrange::annotations(graph).enumerate() {
            let label = match item {
                Annotation::Frame(i) => format!("영역 · {}", graph.frames[i].title),
                Annotation::Comment(i) => format!("주석 · {}", graph.comments[i].text),
            };
            list.push(Control::choice(
                format!("annotation.{index}"),
                label,
                model.annotation == Some(item),
            ));
        }
        list.push(Control::section("노드 선택"));
        list.push(Control::button("select-all", "모두 선택"));
        for n in &graph.nodes {
            list.push(Control::choice(
                format!("select.{}", n.id.0),
                format!("{} · {}", n.id.0, title(n)),
                model.chosen(n.id),
            ));
        }
        self.inspector.show(
            &mut view.toolbar,
            list,
            4,
            &[
                ("panel.nodes", "노드 추가", nodes),
                ("panel.graph", "그래프", graphs),
                ("panel.export", "내보내기", export),
            ],
        );
        view.status = if pending {
            "연결할 입력 단자를 선택하세요 · Esc 취소".into()
        } else {
            format!(
                "노드 {} · 연결 {} · 맵 {}   |   Shift 클릭·드래그 다중 선택 · 단자 드래그 연결 · 입력 우클릭 해제",
                graph.nodes.len(),
                graph.connections.len(),
                render.maps.len()
            )
        };
    }
}

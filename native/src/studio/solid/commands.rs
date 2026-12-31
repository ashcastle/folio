//! Map GPUI controls onto typed SolidCraft operations. Numeric coordinates
//! are millimetres. Length and angle inputs also accept design expressions.
use super::*;

pub(super) const TOOLS: &[(&str, &str, Tool)] = &[
    ("select", "선택", Tool::Select),
    ("box", "직육면체", Tool::Box),
    ("cylinder", "원기둥", Tool::Cylinder),
    ("sphere", "구", Tool::Sphere),
    ("extrude", "돌출", Tool::Extrude),
    ("revolve", "회전 돌출", Tool::Revolve),
    ("cone", "원뿔", Tool::Cone),
    ("torus", "도넛", Tool::Torus),
    ("coil", "코일", Tool::Coil),
    ("sweep", "스윕", Tool::Sweep),
    ("loft", "로프트", Tool::Loft),
    ("pipe", "파이프", Tool::Pipe),
    ("path", "경로 배열", Tool::Path),
    ("dome", "돔", Tool::Dome),
    ("thread", "나사산", Tool::Thread),
    ("press", "밀기 · 당기기", Tool::Press),
    ("offset", "면 오프셋", Tool::Offset),
    ("draft", "구배", Tool::Draft),
    ("split", "바디 분할", Tool::Split),
    ("rect.center", "중심 직사각형", Tool::CenterRect),
    ("rect.rounded", "둥근 직사각형", Tool::RoundedRect),
    ("circle.two", "두 점 원", Tool::Diameter),
    ("slot", "슬롯", Tool::Slot),
    ("ellipse", "타원", Tool::Ellipse),
    ("spline", "맞춤점 스플라인", Tool::Spline),
    ("text", "문자", Tool::Text),
    ("trim", "자르기", Tool::Trim),
    ("extend", "연장", Tool::Extend),
    ("break", "곡선 분할", Tool::Break),
    ("sketch.offset", "곡선 오프셋", Tool::SketchOffset),
    ("sketch.fillet", "스케치 필렛", Tool::SketchFillet),
    ("sketch.chamfer", "스케치 모따기", Tool::SketchChamfer),
    ("sketch.mirror", "스케치 대칭", Tool::SketchMirror),
    ("sketch.scale", "스케치 축척", Tool::SketchScale),
    ("sketch.array", "직선 배열", Tool::SketchArray),
    ("sketch.circular", "원형 배열", Tool::SketchCircular),
    ("hole", "구멍", Tool::Hole),
    ("move", "이동 · 복사", Tool::Move),
    ("combine", "결합", Tool::Combine),
    ("scale", "축척", Tool::Scale),
    ("fillet", "필렛", Tool::Fillet),
    ("chamfer", "모따기", Tool::Chamfer),
    ("shell", "속 비우기", Tool::Shell),
    ("mirror", "대칭", Tool::Mirror),
    ("array", "직선 배열", Tool::Array),
    ("circular", "원형 배열", Tool::Circular),
    ("mesh.convert", "메시를 솔리드로 변환", Tool::MeshConvert),
    ("mesh.reduce", "메시 단순화", Tool::MeshReduce),
    ("paint", "색상 · 투명도", Tool::Paint),
    ("line", "선", Tool::Line),
    ("rect", "직사각형", Tool::Rect),
    ("circle", "원", Tool::Circle),
    ("point", "점", Tool::Point),
    ("polygon", "정다각형", Tool::Polygon),
    ("arc", "3점 호", Tool::Arc),
    ("dimension", "치수", Tool::Dimension),
    ("shift", "스케치 이동", Tool::Shift),
];

impl Tool {
    pub(super) fn drawing(self) -> bool {
        matches!(
            self,
            Self::Line
                | Self::Rect
                | Self::Circle
                | Self::Point
                | Self::Polygon
                | Self::Arc
                | Self::CenterRect
                | Self::RoundedRect
                | Self::Diameter
                | Self::Slot
                | Self::Ellipse
                | Self::Spline
                | Self::Text
        )
    }
    pub(super) fn trims(self) -> bool {
        matches!(self, Self::Trim | Self::Extend | Self::Break)
    }
    pub(super) fn route(self) -> bool {
        matches!(self, Self::Sweep | Self::Pipe | Self::Path)
    }
    pub(super) fn sketch(self) -> bool {
        self.drawing()
            || self.trims()
            || matches!(
                self,
                Self::Dimension
                    | Self::Shift
                    | Self::SketchOffset
                    | Self::SketchFillet
                    | Self::SketchChamfer
                    | Self::SketchMirror
                    | Self::SketchScale
                    | Self::SketchArray
                    | Self::SketchCircular
            )
    }
    pub(super) fn boolean(self) -> bool {
        matches!(
            self,
            Self::Box
                | Self::Sphere
                | Self::Cylinder
                | Self::Extrude
                | Self::Revolve
                | Self::Cone
                | Self::Torus
                | Self::Coil
                | Self::Sweep
                | Self::Loft
                | Self::Pipe
                | Self::Combine
        )
    }
    pub(super) fn name(self) -> &'static str {
        TOOLS
            .iter()
            .find(|item| item.2 == self)
            .map_or("", |item| item.1)
    }
    pub(super) fn fields(self) -> &'static [(&'static str, &'static str, &'static str)] {
        match self {
            Self::Box => &[
                ("length", "길이", "60"),
                ("width", "너비", "40"),
                ("height", "높이", "10"),
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("z", "시작 Z", "0"),
            ],
            Self::Cylinder => &[
                ("radius", "반지름", "10"),
                ("height", "높이", "25"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "바닥 Z", "0"),
            ],
            Self::Cone => &[
                ("radius", "밑면 반지름", "15"),
                ("top_radius", "윗면 반지름", "0"),
                ("height", "높이", "30"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "바닥 Z", "0"),
            ],
            Self::Torus => &[
                ("major", "중심 반지름", "20"),
                ("minor", "단면 반지름", "5"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "중심 Z", "0"),
            ],
            Self::Coil => &[
                ("diameter", "지름", "20"),
                ("pitch", "피치", "6"),
                ("turns", "회전 수", "4"),
                ("wire", "선 지름", "2"),
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("z", "시작 Z", "0"),
            ],
            Self::Pipe => &[("diameter", "지름", "4"), ("wall", "벽 두께", "")],
            Self::Dome => &[("height", "높이", "5")],
            Self::Thread => &[("thread", "나사 규격", "M6"), ("length", "길이", "")],
            Self::Offset | Self::Press | Self::SketchOffset | Self::SketchChamfer => {
                &[("distance", "거리", "2")]
            }
            Self::Draft => &[("angle", "구배 각도 °", "3")],
            Self::Split => &[("offset", "평면 위치", "5")],
            Self::Path => &[("count", "개수", "4"), ("spacing", "간격", "10")],
            Self::Sphere => &[
                ("radius", "반지름", "20"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "중심 Z", "0"),
            ],
            Self::Extrude => &[
                ("distance", "거리", "10"),
                ("distance2", "반대쪽 거리", ""),
                ("start_offset", "시작 오프셋", "0"),
                ("taper", "구배 각도 °", "0"),
                ("profile", "프로파일", ""),
            ],
            Self::Revolve => &[("angle", "각도 °", "360")],
            Self::Hole => &[
                ("diameter", "지름", "6"),
                ("thread", "나사 규격", "M6"),
                ("thread_depth", "나사 깊이", ""),
                ("depth", "깊이", ""),
                ("head_diameter", "머리 지름", "10"),
                ("head_depth", "머리 깊이", "3"),
                ("head_angle", "머리 각도 °", "90"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "시작 Z", "0"),
            ],
            Self::Move => &[
                ("x", "이동 X", "10"),
                ("y", "이동 Y", "0"),
                ("z", "이동 Z", "0"),
                ("angle", "회전 °", "0"),
            ],
            Self::Scale => &[
                ("factor", "배율", "1.5"),
                ("x", "기준 X", "0"),
                ("y", "기준 Y", "0"),
                ("z", "기준 Z", "0"),
            ],
            Self::Fillet | Self::SketchFillet => &[("radius", "반지름", "2")],
            Self::Chamfer => &[("distance", "거리", "1"), ("distance2", "두 번째 거리", "")],
            Self::Shell => &[("thickness", "두께", "2")],
            Self::Array => &[
                ("count", "개수", "3"),
                ("spacing", "간격", "70"),
                ("count2", "행 개수", "1"),
                ("spacing2", "행 간격", "50"),
            ],
            Self::Circular => &[
                ("count", "개수", "6"),
                ("angle", "각도 °", "360"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("z", "중심 Z", "0"),
            ],
            Self::Paint => &[
                ("color", "색상 코드", "#3587c9"),
                ("opacity", "불투명도 %", "100"),
            ],
            Self::MeshConvert => &[("tolerance", "공차", "0.05")],
            Self::MeshReduce => &[
                ("percentage", "유지 비율 %", "50"),
                ("triangle_count", "삼각형 개수", ""),
            ],
            Self::CenterRect => &[
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("x2", "꼭짓점 X", "20"),
                ("y2", "꼭짓점 Y", "10"),
            ],
            Self::RoundedRect => &[
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("x2", "끝 X", "60"),
                ("y2", "끝 Y", "40"),
                ("radius", "반지름", "5"),
            ],
            Self::Slot => &[
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("x2", "끝 X", "30"),
                ("y2", "끝 Y", "0"),
                ("width", "너비", "8"),
            ],
            Self::Ellipse => &[
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("x2", "장축 끝 X", "20"),
                ("y2", "장축 끝 Y", "0"),
                ("radius", "단축 반지름", "10"),
            ],
            Self::Text => &[
                ("text", "내용", "ABC"),
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("height", "높이", "5"),
                ("angle", "회전 °", "0"),
            ],
            Self::SketchScale => &[
                ("factor", "배율", "1.5"),
                ("x", "기준 X", "0"),
                ("y", "기준 Y", "0"),
            ],
            Self::SketchCircular => &[
                ("count", "개수", "6"),
                ("angle", "각도 °", "360"),
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
            ],
            Self::SketchArray => &[
                ("count", "개수", "3"),
                ("spacing", "간격", "20"),
                ("count2", "행 개수", "1"),
                ("spacing2", "행 간격", "20"),
            ],
            Self::Line | Self::Rect | Self::Diameter => &[
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("x2", "끝 X", "60"),
                ("y2", "끝 Y", "40"),
            ],
            Self::Circle => &[
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("radius", "반지름", "10"),
            ],
            Self::Point => &[("x", "위치 X", "0"), ("y", "위치 Y", "0")],
            Self::Polygon => &[
                ("x", "중심 X", "0"),
                ("y", "중심 Y", "0"),
                ("radius", "반지름", "25"),
                ("sides", "변 개수", "6"),
            ],
            Self::Arc => &[
                ("x", "시작 X", "0"),
                ("y", "시작 Y", "0"),
                ("xm", "통과 X", "15"),
                ("ym", "통과 Y", "15"),
                ("x2", "끝 X", "30"),
                ("y2", "끝 Y", "0"),
            ],
            Self::Dimension => &[("value", "치수", "10")],
            Self::Shift => &[
                ("x", "이동 X", "10"),
                ("y", "이동 Y", "0"),
                ("angle", "회전 °", "0"),
            ],
            _ => &[],
        }
    }
}

impl Solid {
    pub(super) fn choose(&mut self, tool: Tool) {
        self.dismiss_preview();
        self.repair = None;
        self.tool = tool;
        self.panel = Panel::Model;
        self.fields.clear();
        self.anchors.clear();
        self.sections.clear();
        self.guides.clear();
        self.timeline = Default::default();
        self.copy = false;
        self.direction = "positive";
        self.operation = if tool == Tool::Combine { "join" } else { "new" };
        self.axis = match tool {
            Tool::Array | Tool::SketchMirror => "X",
            // Lowercase axes refer to the sketch plane. A world Y axis
            // cannot revolve a profile drawn on XZ or a tilted face.
            Tool::Revolve => "y",
            _ => "Z",
        };
        self.plane = "XY";
        for &(name, _, value) in tool.fields() {
            self.fields.insert(name.into(), value.into());
        }
        if tool.route()
            && let Some(sk) = self.model.sketches.iter().rev().find(|sk| {
                sk.visible
                    && sk.profiles == 0
                    && sk.lines.iter().any(|(id, c, _)| !id.is_empty() && !c)
            })
        {
            self.fields.insert("path_id".into(), sk.feature.to_string());
        }
        if matches!(
            tool,
            Tool::Cylinder | Tool::Hole | Tool::Sphere | Tool::Coil | Tool::Torus | Tool::Cone
        ) && let Some(at) = self.selected.last().and_then(Selection::location)
        {
            for (key, x) in ["x", "y", "z"].into_iter().zip(at) {
                self.fields.insert(key.into(), mm(x));
            }
        }
        if tool == Tool::Paint
            && let Some(body) = self
                .selected
                .last()
                .and_then(Selection::body)
                .and_then(|n| self.model.body(n))
        {
            if let Some([r, g, b]) = body.color {
                self.fields.insert(
                    "color".into(),
                    format!(
                        "#{:02x}{:02x}{:02x}",
                        (r * 255.).round() as u8,
                        (g * 255.).round() as u8,
                        (b * 255.).round() as u8
                    ),
                );
            }
            self.fields
                .insert("opacity".into(), mm(body.opacity as f64 * 100.));
        }
        self.status.clear();
    }

    pub(super) fn field(&self, key: &str) -> &str {
        self.fields.get(key).map_or("", |x| x.trim())
    }

    pub(super) fn number(&self, key: &str) -> Result<f64> {
        self.field(key)
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite())
            .context("숫자 값을 확인하세요.")
    }

    pub(super) fn expr(&self, key: &str) -> Result<Value> {
        let text = self.field(key);
        ensure!(!text.is_empty(), "치수 또는 수식을 입력하세요.");
        if let Ok(value) = text.parse::<f64>() {
            ensure!(value.is_finite(), "유한한 값을 입력하세요.");
            Ok(json!(value))
        } else {
            Ok(json!(text))
        }
    }

    fn count(&self, key: &str, min: usize, max: usize) -> Result<usize> {
        self.field(key)
            .parse::<usize>()
            .ok()
            .filter(|n| (min..=max).contains(n))
            .with_context(|| format!("{min}~{max} 사이의 정수를 입력하세요."))
    }

    pub(super) fn bodies(&self) -> Vec<&str> {
        let mut names = vec![];
        for body in self.selected.iter().filter_map(Selection::body) {
            if !names.contains(&body) {
                names.push(body);
            }
        }
        names
    }

    pub(super) fn targets(&self) -> Result<Vec<&str>> {
        let names = self.bodies();
        if names.is_empty() {
            let mut visible = self.model.bodies.iter().filter(|b| b.visible);
            if let Some(one) = visible.next()
                && visible.next().is_none()
            {
                return Ok(vec![one.name.as_str()]);
            }
            bail!("대상 바디를 선택하세요.");
        }
        Ok(names)
    }

    pub(super) fn entities(&self) -> Result<Vec<&str>> {
        let entities: Vec<_> = self.selected.iter().filter_map(Selection::entity).collect();
        ensure!(!entities.is_empty(), "스케치의 점이나 곡선을 선택하세요.");
        Ok(entities)
    }

    pub(super) fn profile(&self) -> Option<u64> {
        self.field("sweep.profile")
            .parse::<u64>()
            .ok()
            .or(self.feature)
            .and_then(|id| self.model.sketch(id))
            .filter(|sk| sk.profiles > 0)
            .or_else(|| self.model.sketches.iter().rev().find(|sk| sk.profiles > 0))
            .map(|s| s.feature)
    }

    pub(super) fn select_profile(&mut self, id: u64) -> Result<()> {
        ensure!(
            self.model.sketch(id).is_some_and(|sk| sk.profiles > 0),
            "닫힌 영역이 있는 스케치를 선택하세요."
        );
        self.dismiss_preview();
        if self.tool == Tool::Sweep {
            self.selected
                .retain(|s| matches!(s, Selection::Edge { .. }));
            self.fields.insert("sweep.profile".into(), id.to_string());
        } else {
            self.selected.clear();
        }
        self.feature = Some(id);
        self.fields.remove("profile");
        self.invalidate(false);
        Ok(())
    }

    pub(super) fn toggle_section(&mut self, id: u64) -> Result<()> {
        ensure!(
            self.tool == Tool::Loft && self.model.sketch(id).is_some_and(|s| s.profiles > 0),
            "닫힌 스케치를 선택하세요."
        );
        self.dismiss_preview();
        if let Some(i) = self.sections.iter().position(|&v| v == id) {
            self.sections.remove(i);
        } else {
            ensure!(
                self.sections.len() < 50,
                "단면은 50개까지 선택할 수 있습니다."
            );
            self.sections.push(id);
        }
        Ok(())
    }

    pub(super) fn select_path(&mut self, id: u64) -> Result<()> {
        ensure!(
            self.tool.route() && self.model.sketch(id).is_some_and(|sk| sk.visible),
            "표시된 경로 스케치를 선택하세요."
        );
        self.dismiss_preview();
        self.selected
            .retain(|s| !matches!(s, Selection::Edge { .. }));
        self.fields.insert("path_id".into(), id.to_string());
        self.fields.remove("curves");
        Ok(())
    }

    pub(super) fn path_sketch(&self) -> Option<&kernel::Sketch> {
        self.model
            .sketch(self.field("path_id").parse().ok()?)
            .filter(|sk| sk.visible)
    }

    pub(super) fn curve_ids(sk: &kernel::Sketch) -> Vec<&str> {
        let mut seen = std::collections::BTreeSet::new();
        sk.lines
            .iter()
            .filter(|(id, c, _)| !*c && !id.is_empty() && seen.insert(id.as_str()))
            .map(|line| line.0.as_str())
            .collect()
    }

    fn chain(&self, sk: &kernel::Sketch, key: &str) -> Result<Value> {
        let curves = Self::curve_ids(sk);
        ensure!(!curves.is_empty(), "경로에 일반 곡선이 필요합니다.");
        let text = self.field(key);
        if text.is_empty() {
            return Ok(json!(curves));
        }
        let ids: Vec<_> = text.split(',').map(str::trim).collect();
        ensure!(
            ids.len() <= curves.len() && ids.iter().all(|id| curves.contains(id)),
            "표시된 곡선 ID를 경로 순서대로 입력하세요."
        );
        Ok(json!(ids))
    }

    pub(super) fn edge_route(&self) -> bool {
        matches!(self.tool, Tool::Pipe | Tool::Sweep)
            && matches!(self.selected.last(), Some(Selection::Edge { .. }))
    }

    pub(super) fn continuity(&self, end: &str) -> &str {
        match self.field(end) {
            v @ ("g1" | "g2" | "g3") => v,
            _ => "g0",
        }
    }

    fn guide_params(&self, params: &mut Value) -> Result<()> {
        let mut guides = vec![];
        for id in &self.guides {
            let sk = self.model.sketch(*id).context("안내 곡선을 확인하세요.")?;
            guides
                .push(json!({"sketch":id,"curves":self.chain(sk,&format!("guide.curves:{id}"))?}));
        }
        let center =
            self.tool == Tool::Loft && guides.len() == 1 && self.field("guide.center") == "true";
        if center {
            params["centerline"] = guides.remove(0);
        } else if !guides.is_empty() {
            if guides.len() <= 2 && self.field("guide.stretch") == "true" {
                params["rail_fit"] = json!("stretch");
            }
            params["rails"] = Value::Array(guides);
        } else if self.tool == Tool::Sweep {
            if self.field("sweep.parallel") == "true" {
                params["orientation"] = json!("parallel");
            }
            for key in ["twist", "scale"] {
                if !self.field(key).is_empty() {
                    params[key] = self.expr(key)?;
                }
            }
        }
        if self.tool == Tool::Loft && !center && self.guides.len() <= 2 {
            params["continuity"] =
                json!([self.continuity("loft.start"), self.continuity("loft.end")]);
        }
        Ok(())
    }

    fn apply(&mut self, preview: bool) -> Result<()> {
        let mut params = json!({});
        let op = self.tool;
        let axis = match self.axis {
            "X" => X,
            "Y" => Y,
            _ => Z,
        };
        let xyz =
            || -> Result<Value> { Ok(json!([self.expr("x")?, self.expr("y")?, self.expr("z")?])) };
        let xy = || -> Result<Value> { Ok(json!([self.expr("x")?, self.expr("y")?])) };
        let xy2 = || -> Result<Value> { Ok(json!([self.expr("x2")?, self.expr("y2")?])) };
        let id = match op {
            Tool::Select => return Ok(()),
            Tool::Box => {
                params = json!({"length":self.expr("length")?,"width":self.expr("width")?,
                    "height":self.expr("height")?,"corner":xyz()?});
                "solid.box"
            }
            Tool::Torus => {
                params = json!({"major":self.expr("major")?,"minor":self.expr("minor")?,"center":xyz()?});
                "solid.torus"
            }
            Tool::Coil => {
                params = json!({"diameter":self.expr("diameter")?,"pitch":self.expr("pitch")?,"revolutions":self.expr("turns")?,
                    "section_size":self.expr("wire")?,"axis":self.axis,"base":xyz()?});
                "solid.coil"
            }
            Tool::Cone => {
                params = json!({"radius":self.expr("radius")?,"top_radius":self.expr("top_radius")?,
                    "height":self.expr("height")?,"base":xyz()?,"axis":self.axis});
                "solid.cone"
            }
            Tool::Sweep | Tool::Pipe | Tool::Path => {
                if self.edge_route() {
                    let bodies = self.bodies();
                    ensure!(bodies.len() == 1, "한 바디의 연결된 모서리를 선택하세요.");
                    let edges: Vec<_> = self
                        .selected
                        .iter()
                        .filter_map(|s| {
                            if let Selection::Edge { at, .. } = s {
                                Some(at)
                            } else {
                                None
                            }
                        })
                        .collect();
                    ensure!(
                        edges.len() == self.selected.len(),
                        "모서리만 순서대로 선택하세요."
                    );
                    params = json!({"path_body":bodies[0],"path_edges":edges});
                } else {
                    let sk = self.path_sketch().context("경로 스케치를 선택하세요.")?;
                    params = json!({"path_sketch":sk.feature,"path":self.chain(sk,"curves")?});
                }
                if op == Tool::Sweep {
                    if let Some(Selection::Face { body, at, .. }) = self.selected.last() {
                        params["face"] = json!(at);
                        params["face_body"] = json!(body);
                    } else {
                        let profile = self.profile().context("닫힌 단면을 선택하세요.")?;
                        ensure!(
                            Some(profile) != params["path_sketch"].as_u64(),
                            "단면과 경로에 서로 다른 스케치를 선택하세요."
                        );
                        params["sketch"] = json!(profile);
                    }
                    self.guide_params(&mut params)?;
                    "solid.sweep"
                } else if op == Tool::Pipe {
                    params["diameter"] = self.expr("diameter")?;
                    if !self.field("wall").is_empty() {
                        params["wall"] = self.expr("wall")?;
                    }
                    "solid.pipe"
                } else {
                    params["bodies"] = json!(self.targets()?);
                    params["count"] = json!(self.count("count", 2, 1000)?);
                    params["spacing"] = self.expr("spacing")?;
                    "solid.pattern.path"
                }
            }
            Tool::Loft => {
                ensure!(
                    self.sections.len() >= 2,
                    "연결할 단면을 두 개 이상 순서대로 선택하세요."
                );
                params["sections"] = Value::Array(
                    self.sections
                        .iter()
                        .map(|id| json!({"sketch":id}))
                        .collect(),
                );
                self.guide_params(&mut params)?;
                "solid.loft"
            }
            Tool::Dome | Tool::Press | Tool::Thread => {
                let [Selection::Face { at, body, .. }] = self.selected.as_slice() else {
                    bail!("면 한 개를 선택하세요.")
                };
                params = json!({"face":at,"body":body});
                if op == Tool::Dome {
                    params["height"] = self.expr("height")?;
                    "solid.dome"
                } else if op == Tool::Thread {
                    params["designation"] = json!(self.field("thread"));
                    params["modeled"] = json!(self.field("modeled") == "true");
                    if !self.field("length").is_empty() {
                        params["length"] = self.expr("length")?;
                    }
                    "solid.thread"
                } else {
                    params["distance"] = self.expr("distance")?;
                    "solid.press_pull"
                }
            }
            Tool::Offset | Tool::Draft => {
                let bodies = self.bodies();
                let faces: Vec<_> = self
                    .selected
                    .iter()
                    .filter_map(|s| {
                        if let Selection::Face { at, .. } = s {
                            Some(at)
                        } else {
                            None
                        }
                    })
                    .collect();
                ensure!(
                    bodies.len() == 1 && faces.len() == self.selected.len(),
                    "한 바디에서 면을 선택하세요."
                );
                params = json!({"faces":faces,"body":bodies[0]});
                if op == Tool::Draft {
                    params["angle"] = self.expr("angle")?;
                    params["neutral"] = json!(self.plane);
                    "solid.draft"
                } else {
                    params["distance"] = self.expr("distance")?;
                    "solid.offset_face"
                }
            }
            Tool::Split => {
                let targets = self.targets()?;
                ensure!(targets.len() == 1, "분할할 바디 한 개를 선택하세요.");
                let normal = match self.plane {
                    "XZ" => Y,
                    "YZ" => X,
                    _ => Z,
                };
                params = json!({"body":targets[0],"plane":{"normal":normal,"origin":normal.times(self.number("offset")?)}});
                "solid.split_body"
            }
            Tool::Cylinder => {
                params = json!({"radius":self.expr("radius")?,"height":self.expr("height")?,
                    "base":xyz()?,"axis":self.axis});
                "solid.cylinder"
            }
            Tool::Sphere => {
                params = json!({"radius":self.expr("radius")?,"center":xyz()?});
                "solid.sphere"
            }
            Tool::Extrude | Tool::Revolve => {
                if let Some(Selection::Face { body, at, .. }) = self.selected.last() {
                    params["face"] = json!(at);
                    params["face_body"] = json!(body);
                } else {
                    params["sketch"] =
                        json!(self.profile().context("닫힌 스케치나 평면을 선택하세요.")?);
                }
                if op == Tool::Extrude {
                    params["distance"] = self.expr("distance")?;
                    params["direction"] = json!(self.direction);
                    if self.direction != "symmetric" && !self.field("distance2").is_empty() {
                        params["distance2"] = self.expr("distance2")?;
                    }
                    if self.field("start_offset") != "0" {
                        params["start_offset"] = self.expr("start_offset")?;
                    }
                    if self.field("taper") != "0" {
                        params["taper"] = self.expr("taper")?;
                    }
                    if let Some(id) = params["sketch"].as_u64()
                        && !self.field("profile").is_empty()
                    {
                        let n = self
                            .model
                            .sketch(id)
                            .context("스케치를 선택하세요.")?
                            .profiles;
                        let index = self.count("profile", 1, n)?;
                        params["profiles"] = json!([index - 1]);
                    }
                    "solid.extrude"
                } else {
                    params["axis"] = json!(self.axis);
                    params["angle"] = self.expr("angle")?;
                    "solid.revolve"
                }
            }
            Tool::Hole => {
                params["position"] = xyz()?;
                if let Some(body) = self.selected.last().and_then(Selection::body) {
                    params["body"] = json!(body);
                }
                match self.field("hole_type") {
                    "thread" => {
                        ensure!(!self.field("thread").is_empty(), "나사 규격을 입력하세요.");
                        params["thread"] = json!(self.field("thread"));
                        params["modeled"] = json!(self.field("modeled") == "true");
                        if !self.field("thread_depth").is_empty() {
                            params["thread_depth"] = self.expr("thread_depth")?;
                        }
                    }
                    kind => {
                        params["diameter"] = self.expr("diameter")?;
                        if kind == "counterbore" {
                            params["type"] = json!(kind);
                            params["cb_diameter"] = self.expr("head_diameter")?;
                            params["cb_depth"] = self.expr("head_depth")?;
                        } else if kind == "countersink" {
                            params["type"] = json!(kind);
                            params["cs_diameter"] = self.expr("head_diameter")?;
                            params["cs_angle"] = self.expr("head_angle")?;
                        }
                    }
                }
                if !self.field("depth").is_empty() {
                    params["depth"] = self.expr("depth")?;
                }
                "solid.hole"
            }
            Tool::Move => {
                params = json!({"bodies":self.targets()?,"translate":xyz()?,"axis":axis,"angle":self.expr("angle")?,"copy":self.copy});
                "solid.move"
            }
            Tool::Combine => {
                let list = self.targets()?;
                ensure!(
                    list.len() > 1,
                    "기준 바디와 결합할 바디를 차례로 선택하세요."
                );
                params = json!({"target":list[0],"tools":list[1..]});
                "solid.combine"
            }
            Tool::Scale => {
                params =
                    json!({"bodies":self.targets()?,"factor":self.expr("factor")?,"origin":xyz()?});
                "solid.scale"
            }
            Tool::Fillet | Tool::Chamfer => {
                let edges: Vec<_> = self
                    .selected
                    .iter()
                    .filter_map(|s| match s {
                        Selection::Edge { body, index, .. } => {
                            Some(json!({"body":body,"index":index}))
                        }
                        _ => None,
                    })
                    .collect();
                if op == Tool::Fillet {
                    let faces: Vec<_> = self
                        .selected
                        .iter()
                        .filter_map(|s| match s {
                            Selection::Face { at, .. } => Some(*at),
                            _ => None,
                        })
                        .collect();
                    ensure!(
                        !edges.is_empty() || !faces.is_empty(),
                        "필렛을 적용할 모서리나 면을 선택하세요."
                    );
                    params["radius"] = self.expr("radius")?;
                    if !edges.is_empty() {
                        params["edges"] = json!(edges);
                    }
                    if !faces.is_empty() {
                        params["faces"] = json!(faces);
                    }
                    "solid.fillet"
                } else {
                    ensure!(!edges.is_empty(), "모따기할 모서리를 선택하세요.");
                    params = json!({"edges":edges,"distance":self.expr("distance")?});
                    if !self.field("distance2").is_empty() {
                        params["distance2"] = self.expr("distance2")?;
                    }
                    "solid.chamfer"
                }
            }
            Tool::Shell => {
                let faces: Vec<_> = self
                    .selected
                    .iter()
                    .filter_map(|s| match s {
                        Selection::Face { at, .. } => Some(*at),
                        _ => None,
                    })
                    .collect();
                let targets = self.targets()?;
                ensure!(targets.len() == 1, "바디 한 개에서 뚫을 면을 선택하세요.");
                params =
                    json!({"body":targets[0],"faces":faces,"thickness":self.expr("thickness")?});
                "solid.shell"
            }
            Tool::Mirror => {
                params = json!({"bodies":self.targets()?,"plane":self.plane});
                "solid.mirror"
            }
            Tool::Array => {
                params = json!({"bodies":self.targets()?,"dir1":axis,"count1":self.count("count",2,1000)?,
                    "spacing1":self.expr("spacing")?});
                let rows = self.count("count2", 1, 1000)?;
                if rows > 1 {
                    params["dir2"] = json!(if self.axis == "X" { Y } else { X });
                    params["count2"] = json!(rows);
                    params["spacing2"] = self.expr("spacing2")?;
                }
                "solid.pattern.rectangular"
            }
            Tool::Circular => {
                params = json!({"bodies":self.targets()?,"axis":{"origin":xyz()?,"dir":axis},"count":self.count("count",2,1000)?,
                    "angle":self.expr("angle")?});
                "solid.pattern.circular"
            }
            Tool::MeshConvert | Tool::MeshReduce => {
                let targets = self.targets()?;
                ensure!(
                    targets.len() == 1 && self.model.body(targets[0]).is_some_and(|b| b.mesh),
                    "메시 바디 한 개를 선택하세요."
                );
                params["body"] = json!(targets[0]);
                if op == Tool::MeshConvert {
                    params["tolerance"] = self.expr("tolerance")?;
                    params["method"] = json!(if self.field("reconstruct") == "true" {
                        "reconstruct"
                    } else {
                        "standard"
                    });
                    params["repair"] = json!(self.field("repair") == "true");
                    "mesh.convert"
                } else {
                    if self.field("triangle_count").is_empty() {
                        let percentage = self.number("percentage")?;
                        ensure!(
                            percentage > 0. && percentage < 100.,
                            "유지 비율은 0%보다 크고 100%보다 작아야 합니다."
                        );
                        params["percentage"] = json!(percentage);
                    } else {
                        params["triangle_count"] =
                            json!(self.count("triangle_count", 1, u32::MAX as usize)?);
                    }
                    "mesh.reduce"
                }
            }
            Tool::Paint => {
                let opacity = self.number("opacity")?;
                ensure!((0.0..=100.).contains(&opacity), "불투명도는 0~100%입니다.");
                params = json!({"color":self.field("color"),"opacity":opacity/100.});
                if let Some(Selection::Face { body, .. }) = self.selected.last() {
                    let faces: Vec<_> = self
                        .selected
                        .iter()
                        .filter_map(|s| match s {
                            Selection::Face { body: n, at, .. } if n == body => Some(*at),
                            _ => None,
                        })
                        .collect();
                    ensure!(
                        faces.len() == self.selected.len(),
                        "같은 바디의 면만 선택하세요."
                    );
                    params["body"] = json!(body);
                    params["faces"] = json!(faces);
                } else {
                    params["bodies"] = json!(self.targets()?);
                }
                "appearance.assign"
            }
            Tool::Line => {
                params = json!({"points":[xy()?,xy2()?],"infer":true});
                "sketch.line"
            }
            Tool::CenterRect => {
                params = json!({"center":xy()?,"corner":xy2()?});
                "sketch.rectangle.center"
            }
            Tool::RoundedRect => {
                params = json!({"p0":xy()?,"p1":xy2()?,"radius":self.expr("radius")?});
                "sketch.rectangle.rounded"
            }
            Tool::Diameter => {
                params = json!({"p0":xy()?,"p1":xy2()?});
                "sketch.circle.two_point"
            }
            Tool::Slot => {
                params = json!({"p0":xy()?,"p1":xy2()?,"width":self.expr("width")?});
                "sketch.slot.center_to_center"
            }
            Tool::Ellipse => {
                params = json!({"center":xy()?,"major":xy2()?,"minor_radius":self.expr("radius")?});
                "sketch.ellipse"
            }
            Tool::Text => {
                ensure!(!self.field("text").is_empty(), "문자를 입력하세요.");
                params = json!({"text":self.fields["text"],"at":xy()?,"height":self.expr("height")?,"angle":self.expr("angle")?});
                "sketch.text"
            }
            Tool::Spline => {
                ensure!(self.anchors.len() >= 2, "맞춤점을 두 개 이상 찍으세요.");
                params = json!({"points":self.anchors});
                "sketch.spline.fit_point"
            }
            Tool::Trim | Tool::Extend | Tool::Break => bail!("편집할 곡선을 클릭하세요."),
            Tool::SketchOffset => {
                params = json!({"curves":self.entities()?,"distance":self.expr("distance")?});
                "sketch.offset"
            }
            Tool::SketchFillet | Tool::SketchChamfer => {
                let entities = self.entities()?;
                ensure!(
                    entities.len() == 2,
                    "모서리를 이루는 선 두 개를 선택하세요."
                );
                params = json!({"a":entities[0],"b":entities[1]});
                if op == Tool::SketchFillet {
                    params["radius"] = self.expr("radius")?;
                    "sketch.fillet"
                } else {
                    params["distance"] = self.expr("distance")?;
                    "sketch.chamfer.equal_distance"
                }
            }
            Tool::SketchMirror => {
                params = json!({"entities":self.entities()?,"line":self.axis.to_ascii_lowercase()});
                "sketch.mirror"
            }
            Tool::SketchScale => {
                params = json!({"entities":self.entities()?,"base":xy()?,"factor":self.number("factor")?});
                "sketch.scale"
            }
            Tool::SketchArray => {
                let count = self.count("count", 2, 500)?;
                let rows = self.count("count2", 1, 500 / count)?;
                params = json!({"entities":self.entities()?,"count":count,"spacing":self.expr("spacing")?});
                if rows > 1 {
                    params["count2"] = json!(rows);
                    params["spacing2"] = self.expr("spacing2")?;
                }
                "sketch.pattern.rectangular"
            }
            Tool::SketchCircular => {
                params = json!({"entities":self.entities()?,"center":xy()?,"angle":self.expr("angle")?,"count":self.count("count",2,500)?});
                "sketch.pattern.circular"
            }
            Tool::Rect => {
                params = json!({"p0":xy()?,"p1":xy2()?});
                "sketch.rectangle.two_point"
            }
            Tool::Circle => {
                params = json!({"center":xy()?,"radius":self.expr("radius")?});
                "sketch.circle.center"
            }
            Tool::Point => {
                params = json!({"point":xy()?});
                "sketch.point"
            }
            Tool::Polygon => {
                params = json!({"center":xy()?,"radius":self.expr("radius")?,"sides":self.count("sides",3,200)?});
                "sketch.polygon.inscribed"
            }
            Tool::Arc => {
                params = json!({"start":xy()?,"end":xy2()?,"through":[self.expr("xm")?,self.expr("ym")?]});
                "sketch.arc.three_point"
            }
            Tool::Dimension => {
                params = json!({"entities":self.entities()?,"value":self.expr("value")?});
                "sketch.dimension"
            }
            Tool::Shift => {
                params = json!({"entities":self.entities()?,"translate":xy()?,"angle":self.expr("angle")?,"copy":self.copy});
                "sketch.move"
            }
        };
        if matches!(op, Tool::Fillet | Tool::Chamfer) && self.field("tangent") == "false" {
            params["tangent_chain"] = json!(false);
        }
        if op.boolean() {
            params["operation"] = json!(self.operation);
            let name = self.field("body_name");
            if self.operation == "new_component" && !self.field("component_name").is_empty() {
                params["component_name"] = json!(self.field("component_name"));
            }
            if !name.is_empty() && matches!(self.operation, "new" | "new_component") {
                params["body_name"] = json!(name);
            }
        }
        if op.drawing() && op != Tool::Text {
            params["construction"] = json!(self.construction);
        }
        // An array often extends well beyond the framing of its seed.
        // Keep orientation and expose the result without a second action.
        let show_copies = matches!(
            op,
            Tool::Array
                | Tool::Circular
                | Tool::Mirror
                | Tool::Path
                | Tool::Loft
                | Tool::Sweep
                | Tool::Pipe
        ) || (op == Tool::Move && self.copy);
        if preview {
            self.preview = Some(self.kernel.preview(id, params)?);
            if self.model.bodies.is_empty() || show_copies {
                self.fit();
            }
            self.invalidate(false);
            return Ok(());
        }
        let fit_copies = show_copies && self.preview.is_none();
        self.change(id, params)?;
        if fit_copies {
            self.fit();
        }
        self.selected.clear();
        if !op.drawing() {
            self.feature = self.model.features.last().map(|f| f.id);
            self.choose(Tool::Select);
        } else {
            self.anchors.clear();
        }
        self.status = format!("{} 적용", op.name());
        Ok(())
    }

    pub(super) fn apply_drawing(&mut self) -> Result<()> {
        ensure!(self.tool.drawing(), "그리기 도구를 선택하세요.");
        self.apply(false)
    }

    fn constrain(&mut self, kind: &str) -> Result<()> {
        let items = self.entities()?;
        let (id, params) = match kind {
            "fix" => ("fix", json!({"entities":items})),
            "horizontal" | "vertical" => {
                let params = if items.len() == 1 {
                    json!({"line":items[0],"mode":kind})
                } else {
                    json!({"points":items,"mode":kind})
                };
                ("horizontal_vertical", params)
            }
            "symmetry" => {
                ensure!(items.len() == 3, "두 점과 대칭축을 순서대로 선택하세요.");
                (kind, json!({"a":items[0],"b":items[1],"line":items[2]}))
            }
            "coincident" | "equal" | "parallel" | "perpendicular" | "tangent" | "concentric"
            | "collinear" | "midpoint" => {
                ensure!(items.len() == 2, "점이나 곡선 두 개를 선택하세요.");
                (kind, json!({"a":items[0],"b":items[1]}))
            }
            _ => bail!("구속조건을 확인하세요."),
        };
        self.change(&format!("sketch.constraint.{id}"), params)?;
        self.status = "구속조건 적용".into();
        Ok(())
    }

    fn edit_inputs(&mut self) -> Result<()> {
        let mut changes = json!({});
        for (key, value) in &self.fields {
            if let Some(name) = key.strip_prefix("param:")
                && !value.trim().is_empty()
            {
                changes[name] = self.expr(key)?;
            }
        }
        ensure!(
            changes.as_object().is_some_and(|o| !o.is_empty()),
            "변경할 치수를 입력하세요."
        );
        self.change("parameters.change", json!({"changes":changes}))?;
        self.fields.clear();
        if self.panel == Panel::Params {
            self.load_parameters()?;
        }
        self.status = "치수 변경".into();
        Ok(())
    }

    fn load_parameters(&mut self) -> Result<()> {
        let data = self
            .kernel
            .query("parameters.list", json!({"filter":"user"}))?;
        self.parameters = data["parameters"]
            .as_array()
            .context("매개변수 목록을 읽을 수 없습니다.")?
            .iter()
            .filter_map(|p| {
                Some((
                    p["name"].as_str()?.into(),
                    p["expression"].as_str()?.into(),
                    p["unit"].as_str()?.into(),
                ))
            })
            .collect();
        self.panel = Panel::Params;
        Ok(())
    }

    pub(super) fn select_feature(&mut self, id: u64) -> Result<()> {
        let f = self
            .model
            .feature(id)
            .context("선택한 피처를 찾을 수 없습니다.")?;
        self.status = f.name.clone();
        self.repair = repair::Reference::inspect(&mut self.kernel, f);
        self.feature = Some(id);
        self.fields.clear();
        self.selected.clear();
        self.tool = Tool::Select;
        self.panel = Panel::Tree;
        self.invalidate(false);
        Ok(())
    }

    fn selected_feature(&self) -> Result<u64> {
        self.feature.context("피처를 선택하세요.")
    }

    fn make_sketch(&mut self, plane: Value) -> Result<()> {
        let mut params = json!({"plane":plane});
        if !self.field("plane.offset").is_empty() {
            params["offset"] = self.expr("plane.offset")?;
        }
        self.change("sketch.create", params)?;
        self.feature = self.model.active;
        self.choose(Tool::Rect);
        Ok(())
    }

    fn show_panel(&mut self, panel: Panel) {
        self.choose(Tool::Select);
        self.panel = panel;
    }

    pub(super) fn action(&mut self, action: &str) -> Result<()> {
        if let Some(&(_, _, tool)) = TOOLS.iter().find(|t| t.0 == action) {
            if tool != Tool::Select {
                ensure!(
                    tool.sketch() == self.model.active.is_some(),
                    "먼저 스케치 편집을 마치거나 시작하세요."
                );
            }
            self.choose(tool);
            return Ok(());
        }
        if matches!(
            action,
            "new" | "join" | "cut" | "intersect" | "positive" | "negative" | "symmetric" | "copy"
        ) || action.starts_with("axis.")
            || action.starts_with("plane.")
        {
            self.dismiss_preview();
        }
        match action {
            "error.feature" => {
                let f = self
                    .model
                    .features
                    .iter()
                    .find(|f| f.error.is_some())
                    .context("재생성 오류가 없습니다.")?;
                self.select_feature(f.id)?;
            }
            "repair.pick" => self.start_repick()?,
            "repair.cancel" => self.select_feature(self.selected_feature()?)?,
            "repair.apply" => self.repair_reference()?,
            "preview" if self.preview.is_some() => self.dismiss_preview(),
            "preview" => self.apply(true)?,
            "apply" => self.apply(false)?,
            "cancel" => {
                if self.tool == Tool::Select && self.panel == Panel::Model {
                    self.feature = None;
                    self.selected.clear();
                }
                self.choose(Tool::Select);
                self.invalidate(false);
            }
            "guide.center" | "guide.stretch" | "sweep.parallel" => {
                self.dismiss_preview();
                let on = self.field(action) != "true";
                self.fields.insert(action.into(), on.to_string());
            }
            id if id.starts_with("guide:") && matches!(self.tool, Tool::Sweep | Tool::Loft) => {
                let id = id[6..].parse::<u64>()?;
                ensure!(
                    self.model
                        .sketch(id)
                        .is_some_and(|s| s.visible && s.profiles == 0),
                    "열린 안내 곡선을 선택하세요."
                );
                self.dismiss_preview();
                if let Some(i) = self.guides.iter().position(|&g| g == id) {
                    self.guides.remove(i);
                } else {
                    ensure!(
                        self.guides.len() < if self.tool == Tool::Sweep { 2 } else { 16 },
                        "안내 곡선 개수를 확인하세요."
                    );
                    self.guides.push(id);
                }
            }
            id if self.tool == Tool::Loft && id.starts_with("loft.") => {
                let (end, continuity) = id.split_once(':').context("끝 조건을 확인하세요.")?;
                ensure!(
                    matches!(end, "loft.start" | "loft.end")
                        && matches!(continuity, "g0" | "g1" | "g2" | "g3"),
                    "끝 조건을 확인하세요."
                );
                self.dismiss_preview();
                self.fields.insert(end.into(), continuity.into());
            }
            "more" => self.show_panel(Panel::More),
            "assembly" if self.model.active.is_none() => self.show_panel(Panel::Assembly),
            "motion" if self.model.active.is_none() => {
                self.show_motion(self.model.studies.last().map(|s| s.0))?
            }
            "part.root" if self.model.active.is_none() => self.assembly_action(action)?,
            id if self.panel == Panel::Motion
                && (id.starts_with("study.") || id.starts_with("study:")) =>
            {
                self.motion_action(id)?
            }
            "sketch.more" if self.model.active.is_some() => self.show_panel(Panel::SketchTools),
            "construction.toggle" if self.model.active.is_some() => {
                self.change("sketch.construction", json!({"curves":self.entities()?}))?;
            }
            "spline.back" if self.tool == Tool::Spline => {
                self.anchors.pop();
            }
            "export" => self.show_panel(Panel::Export),
            "tree" => self.show_panel(Panel::Tree),
            "view" => self.show_panel(Panel::View),
            "constraints" => self.show_panel(Panel::Constraints),
            "params" => {
                self.choose(Tool::Select);
                self.load_parameters()?;
            }
            "params.add" => {
                let params =
                    json!({"name":self.field("name"),"expression":self.expr("expression")?});
                self.change("parameters.add", params)?;
                self.fields.clear();
                self.load_parameters()?;
            }
            "inputs" => self.edit_inputs()?,
            "timeline.here" | "timeline.end" if self.panel == Panel::Tree => {
                let params = if action == "timeline.here" {
                    json!({"feature":self.selected_feature()?})
                } else {
                    json!({"position":"end"})
                };
                self.change("timeline.rollback", params)?;
                self.fields.clear();
                self.fit();
                self.status = if action == "timeline.here" {
                    "선택한 피처까지 계산했습니다."
                } else {
                    "이력 끝까지 계산했습니다."
                }
                .into();
            }
            "measure" => self.inspect()?,
            "center" => self.center_of_mass()?,
            "interference" => self.interference()?,
            "sketch" => self.show_panel(Panel::Plane),
            "sketch.xy" => self.make_sketch(json!("XY"))?,
            "sketch.xz" => self.make_sketch(json!("XZ"))?,
            "sketch.yz" => self.make_sketch(json!("YZ"))?,
            "sketch.face" => {
                let Some(Selection::Face { body, index, at }) = self.selected.last() else {
                    bail!("평면을 선택하세요.");
                };
                self.make_sketch(json!({"face":at,"body":body,"index":index}))?;
            }
            "finish" => {
                if self.pending_spline() {
                    self.apply_drawing()?;
                }
                let id = self.model.active;
                self.change("sketch.finish", json!({}))?;
                self.feature = id.filter(|&id| self.model.feature(id).is_some());
                self.fit();
            }
            "cancel.sketch" => self.change("sketch.cancel", json!({}))?,
            "edit.sketch" => {
                let id = self.selected_feature()?;
                self.change("sketch.edit", json!({"sketch":id}))?;
                self.fit();
            }
            "delete" if self.model.active.is_some() => {
                let params = json!({"entities":self.entities()?});
                self.change("sketch.delete", params)?;
                self.selected.clear();
            }
            "body.rename" => {
                let Some(Selection::Body(body)) = self.selected.last() else {
                    bail!("이름을 바꿀 바디를 선택하세요.");
                };
                let name = self.field("body.rename").to_owned();
                ensure!(!name.is_empty(), "바디 이름을 입력하세요.");
                self.change("body.rename", json!({"body":body,"name":name}))?;
                self.set_selection(Some(Selection::Body(name)), false);
            }
            "delete"
                if self.panel != Panel::Tree
                    && !self.selected.is_empty()
                    && self
                        .selected
                        .iter()
                        .all(|s| matches!(s, Selection::Body(_))) =>
            {
                self.change("solid.remove", json!({"bodies":self.bodies()}))?;
                self.choose(Tool::Select);
            }
            "delete" if self.panel != Panel::Tree => {
                bail!("이력에서 삭제할 피처를 선택하세요.");
            }
            "delete" | "suppress" | "rename" => {
                let id = self.selected_feature()?;
                let mut params = json!({"feature":id});
                if action == "rename" {
                    params["name"] = json!(self.field("rename"));
                }
                self.change(&format!("timeline.{action}"), params)?;
                self.fields.clear();
            }
            "visibility" => {
                let id = self.selected_feature()?;
                let sk = self.model.sketch(id).context("스케치를 선택하세요.")?;
                self.change(
                    "browser.visibility",
                    json!({"items":[id],"visible":!sk.visible}),
                )?;
            }
            "isolate" => {
                let bodies = self.bodies();
                ensure!(!bodies.is_empty(), "표시할 바디를 선택하세요.");
                let params = json!({"items":bodies, "visible":true, "isolate":true});
                self.change("browser.visibility", params)?;
                self.fit();
                self.status =
                    "선택한 바디만 표시합니다. 바디 표시 복원으로 돌아갈 수 있습니다.".into();
            }
            "restore.bodies" => {
                self.change(
                    "browser.visibility",
                    json!({"visible":true,"unisolate":true}),
                )?;
                self.fit();
                self.status = "바디 표시를 복원했습니다.".into();
            }
            "grid" => self.grid = !self.grid,
            "snap" => self.snap = !self.snap,
            "construction" => self.construction = !self.construction,
            "copy" => self.copy = !self.copy,
            "hole.simple" | "hole.counterbore" | "hole.countersink" | "hole.thread" => {
                self.dismiss_preview();
                self.fields.insert(
                    "hole_type".into(),
                    action.trim_start_matches("hole.").into(),
                );
            }
            "modeled" | "tangent" | "repair" | "reconstruct" => {
                self.dismiss_preview();
                let new_state = if action != "tangent" {
                    self.field(action) != "true"
                } else {
                    self.field(action) == "false"
                };
                self.fields.insert(action.to_owned(), new_state.to_string());
            }
            "zoom.in" | "zoom.out" => {
                let size = self.camera.size;
                let factor = if action == "zoom.in" { 1.25 } else { 0.8 };
                self.camera.zoom([size.w * 0.5, size.h * 0.5], factor);
                self.fit_pending = false;
                self.invalidate(false);
            }
            "fit" => self.fit(),
            "fit.selection" => {
                let extents = self
                    .selected_bounds()
                    .context("표시된 바디를 선택하세요.")?;
                self.camera.fit_bounds(extents);
                self.fit_pending = false;
                self.invalidate(false);
            }
            "align" => self.align_sketch(),
            "home" | "top" | "front" | "right" | "back" | "left" | "bottom" => {
                match action {
                    "top" => self.camera.align(X, Y),
                    "front" => self.camera.align(X, Z),
                    "right" => self.camera.align(Y, Z),
                    "back" => self.camera.align(X.times(-1.), Z),
                    "left" => self.camera.align(Y.times(-1.), Z),
                    "bottom" => self.camera.align(X, Y.times(-1.)),
                    _ => self.camera.home(),
                }
                self.fit();
            }
            "edges" | "smooth" | "wire" => {
                self.style = match action {
                    "smooth" => Style::Smooth,
                    "wire" => Style::Wire,
                    _ => Style::Edges,
                };
                self.invalidate(false);
            }
            "component.new" if self.tool.boolean() && self.tool != Tool::Combine => {
                self.dismiss_preview();
                self.operation = if self.operation == "new_component" {
                    "new"
                } else {
                    "new_component"
                };
            }
            "new" => self.operation = "new",
            "join" => self.operation = "join",
            "cut" => self.operation = "cut",
            "intersect" => self.operation = "intersect",
            "positive" => self.direction = "positive",
            "negative" => self.direction = "negative",
            "symmetric" => self.direction = "symmetric",
            "axis.x" => self.axis = "X",
            "axis.y" => self.axis = "Y",
            "axis.z" => self.axis = "Z",
            "axis.local.x" => self.axis = "x",
            "axis.local.y" => self.axis = "y",
            "plane.xy" => self.plane = "XY",
            "plane.xz" => self.plane = "XZ",
            "plane.yz" => self.plane = "YZ",
            _ => {
                if let Some(name) = action.strip_prefix("param.delete:") {
                    ensure!(
                        self.panel == Panel::Params && self.parameters.iter().any(|p| p.0 == name),
                        "사용자 매개변수를 선택하세요."
                    );
                    self.change("parameters.delete", json!({"name":name}))?;
                    self.fields.remove(&format!("param:{name}"));
                    self.load_parameters()?;
                } else if let Some(index) = action.strip_prefix("feature:") {
                    self.select_feature(index.parse()?)?;
                } else if let Some(index) = action.strip_prefix("section:") {
                    self.toggle_section(index.parse()?)?;
                } else if let Some(index) = action.strip_prefix("path:") {
                    self.select_path(index.parse()?)?;
                } else if let Some(index) = action.strip_prefix("profile:") {
                    self.select_profile(index.parse()?)?;
                } else if let Some(kind) = action.strip_prefix("constraint:") {
                    self.constrain(kind)?;
                } else if let Some(index) = action.strip_prefix("body:") {
                    let body = self
                        .model
                        .bodies
                        .get(index.parse::<usize>()?)
                        .context("바디를 선택하세요.")?;
                    self.set_selection(
                        Some(Selection::Body(body.name.clone())),
                        self.tool == Tool::Combine || self.panel == Panel::Assembly,
                    );
                } else if let Some(index) = action.strip_prefix("show:") {
                    let body = self
                        .model
                        .bodies
                        .get(index.parse::<usize>()?)
                        .context("바디를 선택하세요.")?;
                    self.change(
                        "browser.visibility",
                        json!({"items":[body.name],"visible":!body.visible}),
                    )?;
                } else if self.panel == Panel::Assembly {
                    self.assembly_action(action)?;
                } else {
                    bail!("지원하지 않는 3D 도구입니다.");
                }
            }
        }
        Ok(())
    }
}

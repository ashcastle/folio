//! Keep the primary tools on the GPUI toolbar. The inspector exposes the
//! current command, the component list, and the editable feature history.
use super::*;
use Control as C;

fn tool_name(kind: &str) -> &str {
    match kind.trim_end_matches("Feature") {
        "Sketch" => "스케치",
        "Box" => "직육면체",
        "Cylinder" => "원기둥",
        "Sphere" => "구",
        "Extrude" => "돌출",
        "Revolve" => "회전 돌출",
        "Hole" => "구멍",
        "Fillet" => "필렛",
        "Chamfer" => "모따기",
        "OffsetFaces" => "면 오프셋",
        "Combine" => "결합",
        "Shell" => "속 비우기",
        "Move" => "이동",
        "Scale" => "축척",
        "Remove" => "바디 제거",
        "BodyTransfer" => "바디 가져오기",
        "MeshConvert" => "메시 변환",
        "MeshReduce" => "메시 단순화",
        "Mirror" => "대칭",
        "Base" | "Import" => "가져오기",
        "Mesh" => "메시",
        "RectangularPattern" => "직선 배열",
        "CircularPattern" => "원형 배열",
        "PathPattern" => "경로 배열",
        name => name,
    }
}

// Translate the standard numbered captions. Preserve user names and the
// original kernel identifier in the name editor, saved file and commands.
fn feature_label(f: &kernel::Feature) -> String {
    let kind = f.kind.trim_end_matches("Feature");
    if let Some(n) = f.name.strip_prefix(kind)
        && !n.is_empty()
        && n.bytes().all(|c| c.is_ascii_digit())
        && tool_name(kind) != kind
    {
        format!("{} {n}", tool_name(kind))
    } else {
        f.name.clone()
    }
}

impl Solid {
    fn button(&self, id: &str) -> Control {
        let &(_, label, tool) = commands::TOOLS
            .iter()
            .find(|t| t.0 == id)
            .expect("registered modeling tool");
        C::choice(id, label, self.tool == tool && self.panel == Panel::Model)
    }

    pub(super) fn toolbar(&self) -> Vec<C> {
        if self.tool != Tool::Select && !self.tool.sketch() {
            return vec![
                C::choice("preview", "미리보기", self.preview.is_some()),
                C::button("apply", "적용"),
                C::button("cancel", "취소"),
                C::Separator,
                C::button("fit", "맞춤"),
                C::button("home", "등각 보기"),
                C::button("top", "위"),
                C::button("front", "앞"),
                C::button("right", "오른쪽"),
            ];
        }
        let mut bar = vec![self.button("select")];
        if self.model.active.is_some() {
            bar.extend(
                [
                    "line",
                    "rect",
                    "circle",
                    "arc",
                    "polygon",
                    "point",
                    "dimension",
                    "shift",
                ]
                .map(|t| self.button(t)),
            );
            bar.extend([
                C::choice("constraints", "구속", self.panel == Panel::Constraints),
                C::choice("snap", "스냅", self.snap),
                C::button("align", "정면"),
                C::button("finish", "스케치 완료"),
            ]);
        } else {
            bar.push(C::choice("sketch", "스케치", self.panel == Panel::Plane));
            bar.extend(
                ["box", "cylinder", "extrude", "hole", "fillet", "move"].map(|t| self.button(t)),
            );
            bar.extend([
                C::choice("more", "추가 도구", self.panel == Panel::More),
                C::choice("measure", "측정", self.panel == Panel::Measure),
                C::choice("tree", "이력", self.panel == Panel::Tree),
            ]);
        }
        bar.extend([
            C::Separator,
            C::button("fit", "맞춤"),
            C::choice("view", "보기", self.panel == Panel::View),
        ]);
        if self.model.active.is_none() {
            bar.push(C::choice("export", "내보내기", self.panel == Panel::Export));
        }
        bar
    }

    pub(super) fn controls(&self) -> Vec<C> {
        let mut side = Vec::new();
        if self.tool != Tool::Select {
            self.tool_controls(&mut side);
            return side;
        }
        match self.panel {
            Panel::Model if self.model.active.is_some() => {
                side.push(C::section("스케치 편집"));
                if !self.selected.is_empty() {
                    self.selection(&mut side);
                    side.push(C::button("delete", "선택 삭제"));
                } else {
                    side.push(C::note("선을 클릭하거나 Shift로 여러 항목을 선택하세요."));
                }
                side.extend([
                    self.button("dimension"),
                    C::button("constraints", "구속조건"),
                    self.button("shift"),
                    C::choice("construction", "보조선", self.construction),
                    C::button("finish", "스케치 완료"),
                    C::button("cancel.sketch", "스케치 취소"),
                ]);
            }
            Panel::Model => {
                if self.selected.is_empty() {
                    self.error_link(&mut side, None);
                    if self.model.features.is_empty()
                        && self.model.bodies.is_empty()
                        && self.model.clouds.is_empty()
                    {
                        side.push(C::section("첫 스케치"));
                        side.push(C::note("작업할 평면을 선택하세요."));
                        self.plane_controls(&mut side);
                        side.push(C::section("입체 만들기"));
                        side.extend(["box", "cylinder", "sphere"].map(|id| self.button(id)));
                    } else {
                        side.push(C::section("모델"));
                        side.push(C::note(format!(
                            "바디 {}개 · 피처 {}개",
                            self.model.bodies.len(),
                            self.model.features.len()
                        )));
                        if self.profile().is_some() {
                            side.extend([self.button("extrude"), self.button("revolve")]);
                        }
                    }
                } else {
                    self.selection(&mut side);
                    if self.selected_bounds().is_some() {
                        side.push(C::button("fit.selection", "선택 바디 맞춤 · Shift+F"));
                        if self.model.bodies.iter().filter(|b| b.visible).count()
                            > self.bodies().len()
                        {
                            side.push(C::button("isolate", "선택 바디만 표시"));
                        }
                    }
                    if matches!(self.selected.last(), Some(Selection::Face { .. })) {
                        side.push(C::button("sketch.face", "이 면에 스케치"));
                        side.extend([self.button("extrude"), self.button("hole")]);
                    }
                    if matches!(self.selected.last(), Some(Selection::Edge { .. })) {
                        side.extend([self.button("fillet"), self.button("chamfer")]);
                    }
                    if let [Selection::Body(name)] = self.selected.as_slice() {
                        if let Some(body) = self.model.body(name).filter(|b| b.mesh) {
                            side.push(C::note(format!("메시 · 삼각형 {}개", body.facets.len())));
                            side.extend([self.button("mesh.convert"), self.button("mesh.reduce")]);
                        }
                        side.push(C::field(
                            "body.rename",
                            "이름",
                            self.fields.get("body.rename").unwrap_or(name),
                        ));
                        side.push(C::button("body.rename", "바디 이름 변경"));
                        side.push(C::button("delete", "바디 제거"));
                    }
                    side.extend([self.button("paint"), C::button("measure", "선택 측정")]);
                    if let Some((i, body)) = self
                        .selected
                        .last()
                        .and_then(Selection::body)
                        .and_then(|name| {
                            self.model
                                .bodies
                                .iter()
                                .enumerate()
                                .find(|(_, b)| b.name == name)
                        })
                    {
                        let label = if body.visible {
                            "바디 숨기기"
                        } else {
                            "다시 표시"
                        };
                        side.push(C::button(format!("show:{i}"), label));
                    }
                }
                side.extend([
                    C::section("설계 관리"),
                    C::files("insert", "부품 불러오기", false),
                    C::button("params", "사용자 매개변수"),
                    C::button("tree", "피처 이력"),
                ]);
                self.body_controls(&mut side);
            }
            Panel::Plane => {
                side.push(C::section("스케치 평면"));
                self.plane_controls(&mut side);
                if matches!(self.selected.last(), Some(Selection::Face { .. })) {
                    side.push(C::button("sketch.face", "선택한 면에 스케치"));
                } else {
                    side.push(C::note("모델의 평면을 클릭해도 됩니다."));
                }
            }
            Panel::More => {
                for (title, tools) in [
                    ("만들기", &["sphere", "revolve"][..]),
                    (
                        "수정",
                        &["chamfer", "shell", "combine", "scale", "paint"][..],
                    ),
                    ("복제", &["mirror", "array", "circular"][..]),
                ] {
                    side.push(C::section(title));
                    side.extend(tools.iter().map(|t| self.button(t)));
                }
                if self.model.bodies.iter().any(|b| b.mesh) {
                    side.extend([
                        C::section("메시"),
                        self.button("mesh.convert"),
                        self.button("mesh.reduce"),
                    ]);
                }
                self.analysis_controls(&mut side);
                side.extend([
                    C::button("params", "매개변수"),
                    C::files("insert", "부품 불러오기", false),
                ]);
            }
            Panel::View => {
                side.push(C::section("표시 방식"));
                side.extend([
                    C::choice("edges", "음영과 모서리", self.style == Style::Edges),
                    C::choice("smooth", "음영", self.style == Style::Smooth),
                    C::choice("wire", "와이어프레임", self.style == Style::Wire),
                    C::choice("grid", "격자", self.grid),
                    C::section("시점"),
                ]);
                if self.model.active.is_some() {
                    side.push(C::button("align", "스케치 평면"));
                }
                for (id, label) in [
                    ("home", "등각"),
                    ("top", "위"),
                    ("front", "앞"),
                    ("right", "오른쪽"),
                    ("left", "왼쪽"),
                    ("back", "뒤"),
                    ("bottom", "아래"),
                ] {
                    side.push(C::button(id, label));
                }
                side.push(C::note("드래그로 회전 · 오른쪽 드래그로 이동 · 휠로 확대"));
            }
            Panel::Export => {
                side.push(C::section("모델 내보내기"));
                side.push(C::export("obj", "OBJ + MTL · ZIP", "zip"));
                for (id, title) in [
                    ("step", "STEP"),
                    ("3dm", "Rhino 3DM"),
                    ("usdz", "USDZ"),
                    ("stl", "STL"),
                    ("3mf", "3MF"),
                    ("glb", "GLB"),
                    ("png", "현재 시점 PNG"),
                ] {
                    side.push(C::export(id, title, id));
                }
                side.push(C::note("편집 가능한 원본은 저장 명령으로 보관하세요."));
            }
            Panel::Tree => self.history_controls(&mut side),
            Panel::Measure => {
                side.push(C::section("측정 결과"));
                side.extend(self.measure.notes.iter().map(C::note));
                if self.measure.notes.is_empty() {
                    side.push(C::note("측정할 바디를 선택하세요."));
                }
                self.analysis_controls(&mut side);
                if !self.selected.is_empty() {
                    self.selection(&mut side);
                }
            }
            Panel::Params => {
                side.extend([
                    C::section("사용자 매개변수"),
                    C::field("name", "이름", self.field("name")),
                    C::field("expression", "값 · 수식", self.field("expression")),
                    C::button("params.add", "추가"),
                ]);
                if !self.parameters.is_empty() {
                    for (name, value, unit) in &self.parameters {
                        let key = format!("param:{name}");
                        side.push(C::field(
                            &key,
                            format!("{name} {unit}"),
                            self.fields.get(&key).unwrap_or(value),
                        ));
                    }
                    side.push(C::button("inputs", "변경 적용"));
                }
            }
            Panel::Constraints => {
                side.push(C::section("스케치 구속조건"));
                if !self.selected.is_empty() {
                    self.selection(&mut side);
                } else {
                    side.push(C::note("Shift로 점 또는 곡선을 함께 선택하세요."));
                }
                for (id, label) in [
                    ("fix", "고정 · 해제"),
                    ("horizontal", "수평"),
                    ("vertical", "수직"),
                    ("coincident", "일치"),
                    ("parallel", "평행"),
                    ("perpendicular", "직각"),
                    ("tangent", "접선"),
                    ("equal", "동일"),
                ] {
                    side.push(C::button(format!("constraint:{id}"), label));
                }
            }
        }
        if self.panel != Panel::Model {
            side.push(C::button("cancel", "돌아가기"));
        }
        side
    }

    fn analysis_controls(&self, side: &mut Vec<C>) {
        if self.model.bodies.is_empty() {
            return;
        }
        side.extend([
            C::section("검사"),
            C::button("measure", "치수와 부피"),
            C::button("center", "질량 중심"),
        ]);
        if self.model.bodies.len() > 1 {
            let scope = match self.bodies().len() {
                0 => "전체 간섭 검사",
                1 => "다른 바디와 간섭 검사",
                _ => "선택한 바디 간섭 검사",
            };
            side.push(C::button("interference", scope));
        }
    }

    fn selection(&self, side: &mut Vec<C>) {
        side.push(C::section(format!("선택 {}개", self.selected.len())));
        for item in self.selected.iter().take(8) {
            side.push(C::note(item.label()));
        }
        if let Some(p) = self.selected.last().and_then(Selection::location) {
            let [x, y, z] = p.map(mm);
            side.push(C::note(format!("X {x} · Y {y} · Z {z}")));
        }
    }

    fn body_controls(&self, side: &mut Vec<C>) {
        if !self.model.clouds.is_empty() {
            side.push(C::section("점군"));
            for cloud in &self.model.clouds {
                side.push(C::note(format!("{} · 점 {}개", cloud.name, cloud.total)));
                if cloud.total > cloud.count {
                    side.push(C::note(format!("표시 {}개", cloud.count)));
                }
            }
        }
        if self.model.bodies.is_empty() {
            return;
        }
        side.push(C::section("바디"));
        if self.tool == Tool::Select && self.model.bodies.iter().any(|b| !b.visible) {
            side.push(C::button("restore.bodies", "바디 표시 복원"));
            side.push(C::note(
                "격리 전 상태로 돌아갑니다. 격리하지 않았다면 모두 표시합니다.",
            ));
        }
        for (i, b) in self.model.bodies.iter().enumerate() {
            let label = if b.visible {
                if b.mesh {
                    format!("메시 · {}", b.name)
                } else {
                    b.name.clone()
                }
            } else {
                format!("숨김 · {}", b.name)
            };
            side.push(C::choice(
                format!("body:{i}"),
                label,
                self.selected.iter().any(|s| s.body() == Some(&b.name)),
            ));
            let has_button = self.tool == Tool::Select
                && self.panel == Panel::Model
                && self.selected.last().and_then(Selection::body) == Some(&b.name);
            if !b.visible && !has_button {
                side.push(C::button(format!("show:{i}"), "다시 표시"));
            }
        }
    }

    fn error_link(&self, side: &mut Vec<C>, current: Option<u64>) {
        if let Some(f) = self.model.features.iter().find(|f| f.error.is_some())
            && current != Some(f.id)
        {
            side.push(C::section("재생성 오류"));
            side.push(C::button(
                "error.feature",
                format!("확인 · {}", feature_label(f)),
            ));
        }
    }

    fn history_controls(&self, side: &mut Vec<C>) {
        self.error_link(side, self.feature);
        if let Some(f) = self.feature.and_then(|id| self.model.feature(id)) {
            side.push(C::section(tool_name(&f.kind)));
            if let Some(reference) = &self.repair {
                self.reference_controls(reference, side);
                if self.picking_reference() {
                    return;
                }
            } else if let Some(issue) = f.error.as_ref().or(f.warning.as_ref()) {
                side.push(C::note(issue));
            }
            side.push(C::field(
                "rename",
                "이름",
                self.fields.get("rename").unwrap_or(&f.name),
            ));
            side.push(C::button("rename", "이름 바꾸기"));
            if let Some(sketch) = self.model.sketch(f.id) {
                side.push(C::button("edit.sketch", "스케치 편집"));
                side.push(C::button(
                    "visibility",
                    if sketch.visible {
                        "스케치 숨기기"
                    } else {
                        "스케치 표시"
                    },
                ));
                side.push(self.button("extrude"));
            }
            if !f.inputs.is_empty() {
                side.push(C::section("치수와 수식"));
                for (name, label, expr) in &f.inputs {
                    let key = format!("param:{name}");
                    side.push(C::field(
                        &key,
                        format!("{} · {name}", input_label(label)),
                        self.fields.get(&key).unwrap_or(expr),
                    ));
                }
                side.push(C::button("inputs", "치수 적용"));
            }
            side.push(C::button(
                "suppress",
                if f.suppressed {
                    "피처 켜기"
                } else {
                    "피처 끄기"
                },
            ));
            side.push(C::button("delete", "피처 삭제"));
        }
        side.push(C::section("피처 이력"));
        if self.model.features.is_empty() {
            side.push(C::note("아직 피처가 없습니다."));
        }
        for (i, f) in self.model.features.iter().enumerate().rev() {
            let prefix = if f.error.is_some() {
                "오류 · "
            } else if f.suppressed {
                "꺼짐 · "
            } else {
                ""
            };
            side.push(C::choice(
                format!("feature:{}", f.id),
                format!("{}  {prefix}{}", i + 1, feature_label(f)),
                self.feature == Some(f.id),
            ));
        }
    }

    fn plane_controls(&self, side: &mut Vec<C>) {
        for (id, label) in [
            ("sketch.xy", "XY · 위"),
            ("sketch.xz", "XZ · 앞"),
            ("sketch.yz", "YZ · 옆"),
        ] {
            side.push(C::button(id, label));
        }
    }

    fn tool_controls(&self, side: &mut Vec<C>) {
        let tool = self.tool;
        side.push(C::section(tool.name()));
        if matches!(
            tool,
            Tool::Move | Tool::Extrude | Tool::Box | Tool::Sphere | Tool::Cylinder
        ) {
            side.push(C::note("화살표를 드래그하거나 값을 입력하세요."));
        }
        if tool.drawing() {
            side.push(C::note(if tool == Tool::Arc {
                "시작점, 통과점, 끝점을 지정하세요."
            } else if tool == Tool::Point {
                "점을 찍거나 좌표를 입력하세요."
            } else {
                "두 점을 지정하거나 수치를 입력하세요."
            }));
            side.push(C::choice("construction", "보조선", self.construction));
        }
        if matches!(tool, Tool::Extrude | Tool::Revolve) {
            let face = matches!(self.selected.last(), Some(Selection::Face { .. }));
            if face {
                side.push(C::note("선택한 평면"));
            } else if let Some(sk) = self.profile().and_then(|id| self.model.sketch(id)) {
                let name = self.model.feature(sk.feature).map_or("스케치", |f| &f.name);
                side.push(C::note(format!("{name} · 영역 {}개", sk.profiles)));
            } else {
                side.push(C::note("닫힌 스케치나 평면을 선택하세요."));
            }
            let options = self.model.sketches.iter().filter(|s| s.profiles > 0);
            if face || options.clone().count() > 1 {
                for sk in options {
                    let label = self.model.feature(sk.feature).map_or("스케치", |f| &f.name);
                    side.push(C::choice(
                        format!("profile:{}", sk.feature),
                        label,
                        !face && self.profile() == Some(sk.feature),
                    ));
                }
            }
        }
        if tool == Tool::Hole {
            side.push(C::note(
                "면을 눌러 중심을 정하세요. 깊이를 비우면 관통합니다.",
            ));
            let kind = self.field("hole_type");
            for (option, name) in [
                ("simple", "일반"),
                ("counterbore", "카운터보어"),
                ("countersink", "카운터싱크"),
                ("thread", "탭 구멍"),
            ] {
                side.push(C::choice(
                    format!("hole.{option}"),
                    name,
                    kind == option || (kind.is_empty() && option == "simple"),
                ));
            }
            if kind == "thread" {
                side.push(C::choice(
                    "modeled",
                    "나사산을 실제 형상으로 만들기",
                    self.field("modeled") == "true",
                ));
            }
        }
        if matches!(tool, Tool::Fillet | Tool::Chamfer) {
            side.push(C::choice(
                "tangent",
                "접하는 모서리도 함께 적용",
                self.field("tangent") != "false",
            ));
        }
        if tool == Tool::Array {
            side.push(C::note(format!(
                "{}축으로 복제 · {}축으로 행 추가",
                self.axis,
                if self.axis == "X" { "Y" } else { "X" }
            )));
        }
        if tool == Tool::Combine {
            side.push(C::note("기준 바디와 결합할 바디를 차례로 선택하세요."));
        }
        if tool == Tool::MeshConvert {
            side.extend([
                C::choice(
                    "repair",
                    "변환 전 메시 복구",
                    self.field("repair") == "true",
                ),
                C::choice(
                    "reconstruct",
                    "곡면 재구성",
                    self.field("reconstruct") == "true",
                ),
            ]);
        }
        if tool == Tool::MeshReduce {
            side.push(C::note(
                "원본을 유지하고 사본을 만듭니다. 삼각형 개수를 비우면 유지 비율을 사용합니다.",
            ));
            if let Some(reduced) = self.preview.as_ref().and_then(|p| {
                p.bodies
                    .iter()
                    .find(|body| body.mesh && self.model.body(&body.name).is_none())
            }) {
                side.push(C::note(format!("사본 · 삼각형 {}개", reduced.facets.len())));
            }
        }
        for &(key, label, _) in tool.fields() {
            if tool == Tool::Hole {
                let kind = self.field("hole_type");
                let show = match key {
                    "head_diameter" => matches!(kind, "counterbore" | "countersink"),
                    "head_depth" => kind == "counterbore",
                    "head_angle" => kind == "countersink",
                    "thread" | "thread_depth" => kind == "thread",
                    "diameter" => kind != "thread",
                    _ => true,
                };
                if !show {
                    continue;
                }
            }
            if key == "distance2" && tool == Tool::Extrude && self.direction == "symmetric" {
                continue;
            }
            if key == "profile"
                && (matches!(self.selected.last(), Some(Selection::Face { .. }))
                    || self
                        .profile()
                        .and_then(|id| self.model.sketch(id))
                        .is_none_or(|s| s.profiles <= 1))
            {
                continue;
            }
            side.push(C::field(key, label, self.field(key)));
        }
        if matches!(tool, Tool::Move | Tool::Shift) {
            side.push(C::choice("copy", "원본 유지 · 복사", self.copy));
        }
        if matches!(
            tool,
            Tool::Move | Tool::Cylinder | Tool::Revolve | Tool::Array | Tool::Circular
        ) {
            side.push(C::section("축"));
            if tool == Tool::Revolve {
                side.extend([
                    C::choice("axis.local.x", "스케치 X", self.axis == "x"),
                    C::choice("axis.local.y", "스케치 Y", self.axis == "y"),
                ]);
            }
            side.extend(
                [("axis.x", "X"), ("axis.y", "Y"), ("axis.z", "Z")]
                    .map(|(id, axis)| C::choice(id, axis, self.axis == axis)),
            );
        }
        if tool == Tool::Mirror {
            for (id, plane) in [("plane.xy", "XY"), ("plane.xz", "XZ"), ("plane.yz", "YZ")] {
                side.push(C::choice(id, plane, self.plane == plane));
            }
        }
        if tool == Tool::Extrude {
            for (id, label) in [
                ("positive", "정방향"),
                ("negative", "반대 방향"),
                ("symmetric", "양방향"),
            ] {
                side.push(C::choice(id, label, self.direction == id));
            }
        }
        if tool.boolean() {
            if tool != Tool::Combine && self.operation == "new" {
                side.push(C::field("body_name", "바디 이름", self.field("body_name")));
            }
            if !self.model.bodies.is_empty() {
                side.push(C::section("연산"));
                for (id, label) in [
                    ("new", "새 바디"),
                    ("join", "합치기"),
                    ("cut", "잘라내기"),
                    ("intersect", "교차"),
                ] {
                    if id != "new" || tool != Tool::Combine {
                        side.push(C::choice(id, label, self.operation == id));
                    }
                }
            }
        }
        if !tool.sketch() {
            side.push(C::choice("preview", "미리보기", self.preview.is_some()));
        }
        side.extend([C::button("apply", "적용"), C::button("cancel", "취소")]);
        if !self.selected.is_empty() {
            self.selection(side);
        }
        if matches!(
            tool,
            Tool::Combine
                | Tool::Paint
                | Tool::Move
                | Tool::Scale
                | Tool::Mirror
                | Tool::Array
                | Tool::Circular
                | Tool::MeshConvert
                | Tool::MeshReduce
        ) {
            self.body_controls(side);
        }
    }

    pub(super) fn message(&self) -> String {
        if self.preview.is_some() {
            return "미리보기 · 적용을 누르면 설계에 반영됩니다.".into();
        }
        if self.picking_reference() {
            return "참조 다시 선택 · 클릭으로 지정 · Enter로 연결 · Esc로 취소".into();
        }
        if let Some(f) = self.model.features.iter().find(|f| f.error.is_some()) {
            return format!("{} · 재생성 오류 · 이력에서 확인하세요.", f.name);
        }
        if let Some(sk) = self.model.active_sketch() {
            let hint = if self.tool.drawing() {
                "클릭 또는 드래그 · Alt로 스냅 해제 · Esc로 선택 전환"
            } else {
                "Shift로 다중 선택 · R 직사각형 · L 선 · C 원"
            };
            return format!("스케치 · 닫힌 영역 {}개 · {hint}", sk.profiles);
        }
        if self.tool != Tool::Select {
            return format!("{} · 길이 mm · 각도 ° · 수식 입력 가능", self.tool.name());
        }
        if !self.status.is_empty() {
            return self.status.clone();
        }
        format!(
            "바디 {}개 · 드래그 회전 · 오른쪽 드래그 이동 · 휠 확대 · F 맞춤",
            self.model.bodies.len()
        )
    }
}

fn input_label(label: &str) -> &str {
    match label.to_ascii_lowercase().as_str() {
        "length" => "길이",
        "width" => "너비",
        "height" => "높이",
        "diameter" => "지름",
        "radius" => "반지름",
        "distance" => "거리",
        "distance 2" => "두 번째 거리",
        "distance 3" => "세 번째 거리",
        "offset" => "오프셋",
        "start offset" => "시작 오프셋",
        "x distance" => "이동 X",
        "y distance" => "이동 Y",
        "z distance" => "이동 Z",
        "thickness" => "두께",
        "thickness 2" => "두 번째 두께",
        "angle" => "각도",
        "angle 2" => "두 번째 각도",
        "total angle" => "전체 각도",
        "scale factor" => "배율",
        "depth" => "깊이",
        "thread depth" => "나사 깊이",
        "edge radius" => "모서리 반지름",
        "taper" | "taper angle" => "구배 각도",
        "taper angle 2" => "두 번째 구배",
        "count" | "quantity" => "개수",
        "spacing" => "간격",
        _ => label,
    }
}

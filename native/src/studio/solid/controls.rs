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
        "Torus" => "도넛",
        "Cone" => "원뿔",
        "Coil" => "코일",
        "Sweep" => "스윕",
        "Loft" => "로프트",
        "Pipe" => "파이프",
        "Dome" => "돔",
        "Thread" => "나사산",
        "Draft" => "구배",
        "SplitBody" => "바디 분할",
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
        let active = self.tool == tool && self.panel == Panel::Model;
        if tool == Tool::Select || (tool.drawing() && tool != Tool::Text) || tool.trims() {
            C::choice(id, label, active)
        } else {
            C::panel(id, label, active)
        }
    }

    pub(super) fn toolbar(&self, side: &[C]) -> Vec<C> {
        // Keep context-specific commands next to their live selections. Use
        // the same availability, labels and toggle state as the inspector.
        if matches!(
            self.panel,
            Panel::Assembly | Panel::Constraints | Panel::View
        ) {
            let mut bar = vec![C::panel(
                "select",
                if self.model.active.is_some() {
                    "스케치로 돌아가기"
                } else {
                    "모델로 돌아가기"
                },
                false,
            )];
            match self.panel {
                Panel::Assembly => {
                    bar.push(C::files("insert", "부품 불러오기", false));
                    for &group in &[
                        &[
                            "part.create",
                            "components",
                            "part.root",
                            "part.activate",
                            "part.nest",
                            "part.unnest",
                            "part.transfer",
                        ][..],
                        &[
                            "part.ground",
                            "part.move",
                            "part.copy",
                            "joint",
                            "joint.built",
                        ][..],
                        &[
                            "joint.drive",
                            "position.capture",
                            "position.revert",
                            "motion",
                        ][..],
                    ] {
                        let len = bar.len();
                        for &key in group {
                            if key == "components" && self.bodies().is_empty() {
                                continue;
                            }
                            if let Some(c) = side
                                .iter()
                                .find(|c| matches!(c,C::Button{id,..} if id==key))
                            {
                                if bar.len() == len {
                                    bar.push(C::Separator);
                                }
                                bar.push(c.clone());
                            }
                        }
                    }
                    self.view_buttons(&mut bar);
                }
                Panel::Constraints => {
                    bar.extend([self.button("dimension"), C::Separator]);
                    bar.extend(
                        side.iter()
                            .filter(
                                |c| matches!(c,C::Button{id,..} if id.starts_with("constraint:")),
                            )
                            .cloned(),
                    );
                    bar.extend([
                        C::Separator,
                        C::button("align", "스케치 정면"),
                        C::button("finish", "스케치 완료"),
                    ]);
                }
                Panel::View => {
                    self.view_buttons(&mut bar);
                    bar.extend(side.iter().filter(|c|matches!(c,C::Button{id,..} if matches!(id.as_str(),"left"|"back"|"bottom"|"align"))).cloned());
                    bar.push(C::Separator);
                    bar.extend(side.iter().filter(|c|matches!(c,C::Button{id,..} if matches!(id.as_str(),"edges"|"smooth"|"wire"))).cloned());
                }
                _ => unreachable!(),
            }
            return bar;
        }
        if self.panel == Panel::Motion {
            if self.study().is_none() {
                return vec![
                    C::panel("assembly", "조립", false),
                    C::button("study.save", "키프레임 저장"),
                    C::button("cancel", "닫기"),
                ];
            }
            return vec![
                C::panel("assembly", "조립", false),
                C::button("study.first", "처음"),
                C::button("study.prev", "이전"),
                C::choice(
                    "study.play",
                    if self.timeline.running {
                        "일시정지"
                    } else {
                        "재생"
                    },
                    self.timeline.running,
                ),
                C::button("study.next", "다음"),
                C::button("study.last", "끝"),
                C::button("study.apply", "현재 위치 적용"),
                C::button("fit", "맞춤"),
                C::button("cancel", "닫기"),
            ];
        }
        if self.tool != Tool::Select && !self.tool.sketch() {
            let mut bar = vec![
                C::choice("preview", "미리보기", self.preview.is_some()),
                C::button("apply", "적용"),
                C::button("cancel", "취소"),
            ];
            self.view_buttons(&mut bar);
            return bar;
        }
        let mut bar = vec![self.button("select")];
        if self.model.active.is_some() {
            bar.extend(
                [
                    "line", "rect", "circle", "arc", "ellipse", "slot", "spline", "polygon",
                    "point", "text",
                ]
                .map(|t| self.button(t)),
            );
            bar.push(C::Separator);
            bar.extend(
                [
                    "dimension",
                    "trim",
                    "extend",
                    "sketch.offset",
                    "sketch.fillet",
                    "sketch.mirror",
                    "sketch.array",
                    "sketch.circular",
                    "shift",
                ]
                .map(|t| self.button(t)),
            );
            bar.extend([
                C::panel(
                    "sketch.more",
                    "스케치 도구",
                    self.panel == Panel::SketchTools,
                ),
                C::panel("constraints", "구속", self.panel == Panel::Constraints),
                C::choice("construction", "보조선", self.construction),
                C::choice("snap", "스냅", self.snap),
                C::button("align", "스케치 정면"),
                C::button("finish", "스케치 완료"),
            ]);
        } else {
            bar.push(C::panel("sketch", "스케치", self.panel == Panel::Plane));
            if matches!(self.selected.last(), Some(Selection::Face { .. })) {
                bar.push(C::button("sketch.face", "이 면에 스케치"));
            } else {
                bar.push(C::button("sketch.xy", "XY 스케치"));
            }
            bar.push(C::Separator);
            bar.extend(
                [
                    "box", "cylinder", "sphere", "extrude", "revolve", "sweep", "loft", "hole",
                ]
                .map(|t| self.button(t)),
            );
            bar.push(C::Separator);
            bar.extend(
                [
                    "fillet", "chamfer", "shell", "press", "combine", "move", "mirror", "array",
                    "circular",
                ]
                .map(|t| self.button(t)),
            );
            bar.extend([
                C::panel("more", "모델 도구", self.panel == Panel::More),
                C::Separator,
                C::panel("assembly", "조립", self.panel == Panel::Assembly),
            ]);
            if !self.model.studies.is_empty()
                || self.model.joints.iter().any(|j| !j.axes.is_empty())
            {
                bar.push(C::panel("motion", "모션 스터디", false));
            }
            bar.extend([
                C::panel("measure", "측정", self.panel == Panel::Measure),
                C::panel("params", "매개변수", self.panel == Panel::Params),
                C::panel("tree", "이력", self.panel == Panel::Tree),
            ]);
        }
        self.view_buttons(&mut bar);
        bar.push(C::panel("view", "보기", self.panel == Panel::View));
        if self.model.active.is_none() {
            bar.push(C::panel("export", "내보내기", self.panel == Panel::Export));
        }
        bar
    }

    fn view_buttons(&self, bar: &mut Vec<C>) {
        bar.extend([
            C::Separator,
            C::button("zoom.out", "축소"),
            C::button("fit", "전체 맞춤"),
            C::button("zoom.in", "확대"),
            C::button("home", "등각 보기"),
            C::button("top", "위에서"),
            C::button("front", "앞에서"),
            C::button("right", "오른쪽에서"),
            C::choice("grid", "격자", self.grid),
        ]);
    }

    pub(super) fn controls(&self) -> Vec<C> {
        let mut side = Vec::new();
        if self.model.active_component != 0 && self.panel == Panel::Model {
            if let Some(part) = self
                .model
                .occurrences
                .iter()
                .find(|o| o.component == self.model.active_component)
            {
                side.push(C::section(format!("부품 편집 · {}", part.name)));
            }
            if self.tool == Tool::Select && self.model.active.is_none() {
                side.push(C::button("part.root", "최상위 설계 편집"));
            }
        }
        if self.tool != Tool::Select {
            self.tool_controls(&mut side);
            return side;
        }
        match self.panel {
            Panel::Model if self.model.active.is_some() => {
                side.push(C::section("스케치 편집"));
                if !self.selected.is_empty() {
                    self.selection(&mut side);
                    side.push(C::button("construction.toggle", "일반선 · 보조선 전환"));
                    side.push(C::button("delete", "선택 삭제"));
                } else {
                    side.push(C::note("선을 클릭하거나 Shift로 여러 항목을 선택하세요."));
                }
                side.extend([
                    C::button("sketch.more", "그리기 · 편집 · 배열"),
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
                        side.extend(
                            ["box", "cylinder", "sphere", "cone", "torus", "coil"]
                                .map(|id| self.button(id)),
                        );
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
                        side.extend(
                            [
                                "extrude", "hole", "press", "offset", "draft", "dome", "thread",
                            ]
                            .map(|id| self.button(id)),
                        );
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
                    C::button("more", "만들기 · 수정 · 복제"),
                    C::button("assembly", "조립 · 조인트"),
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
            Panel::Assembly => self.assembly_controls(&mut side),
            Panel::Motion => self.motion_controls(&mut side),
            Panel::SketchTools => {
                for (title, tools) in [
                    (
                        "그리기",
                        &[
                            "rect.center",
                            "rect.rounded",
                            "circle.two",
                            "ellipse",
                            "slot",
                            "spline",
                            "text",
                        ][..],
                    ),
                    (
                        "편집",
                        &[
                            "trim",
                            "extend",
                            "break",
                            "sketch.offset",
                            "sketch.fillet",
                            "sketch.chamfer",
                            "shift",
                            "sketch.scale",
                        ][..],
                    ),
                    (
                        "복제",
                        &["sketch.mirror", "sketch.array", "sketch.circular"][..],
                    ),
                ] {
                    side.push(C::section(title));
                    side.extend(tools.iter().map(|t| self.button(t)));
                }
                if !self.selected.is_empty() {
                    side.push(C::button("construction.toggle", "일반선 · 보조선 전환"));
                }
            }
            Panel::More => {
                for (title, tools) in [
                    (
                        "만들기",
                        &[
                            "extrude", "revolve", "sweep", "loft", "pipe", "coil", "dome", "thread",
                        ][..],
                    ),
                    (
                        "기본 입체",
                        &["box", "cylinder", "sphere", "cone", "torus"][..],
                    ),
                    (
                        "수정",
                        &[
                            "fillet", "chamfer", "press", "offset", "draft", "split", "shell",
                            "combine", "scale", "paint",
                        ][..],
                    ),
                    ("복제", &["mirror", "array", "circular", "path"][..]),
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
                        side.push(C::button(
                            format!("param.delete:{name}"),
                            format!("{name} 삭제"),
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
                    ("collinear", "공선"),
                    ("concentric", "동심"),
                    ("midpoint", "중점"),
                    ("symmetry", "대칭 · 두 점과 축"),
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
                side.extend([
                    self.button("extrude"),
                    self.button("revolve"),
                    self.button("sweep"),
                    self.button("loft"),
                ]);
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
            side.push(C::button("timeline.here", "이 피처까지 계산"));
            side.push(C::button("delete", "피처 삭제"));
        }
        side.push(C::section("피처 이력"));
        if self.model.features.is_empty() {
            side.push(C::note("아직 피처가 없습니다."));
        } else {
            side.push(C::button("timeline.end", "이력 끝까지 계산"));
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
        side.push(C::field(
            "plane.offset",
            "평면 오프셋",
            self.field("plane.offset"),
        ));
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
            Tool::Move
                | Tool::Extrude
                | Tool::Box
                | Tool::Sphere
                | Tool::Cylinder
                | Tool::Cone
                | Tool::Torus
                | Tool::Press
                | Tool::Offset
                | Tool::Dome
        ) {
            side.push(C::note("화살표를 드래그하거나 값을 입력하세요."));
        }
        if tool.trims() {
            side.push(C::note(match tool {
                Tool::Trim => "교차점 사이에서 지울 부분을 클릭하세요.",
                Tool::Break => "곡선을 나눌 위치를 클릭하세요.",
                _ => "늘릴 쪽의 곡선을 클릭하세요.",
            }));
            side.push(C::button("cancel", "편집 완료"));
            return;
        }
        if tool == Tool::Text {
            side.push(C::note(
                "문자를 입력하고 기준점을 클릭하세요. 내장 글꼴을 사용합니다.",
            ));
        } else if tool == Tool::Spline {
            side.push(C::note(format!(
                "맞춤점 {}개 · Enter로 완료",
                self.anchors.len()
            )));
            side.push(C::button("spline.back", "마지막 점 취소"));
            side.push(C::choice("construction", "보조선", self.construction));
        } else if tool.drawing() {
            side.push(C::note(if tool == Tool::Arc {
                "시작점, 통과점, 끝점을 지정하세요."
            } else if tool == Tool::Point {
                "점을 찍거나 좌표를 입력하세요."
            } else {
                "두 점을 지정하거나 수치를 입력하세요."
            }));
            side.push(C::choice("construction", "보조선", self.construction));
        }
        if tool == Tool::Loft {
            side.push(C::note(
                "단면을 순서대로 선택하세요. 다시 누르면 제외합니다.",
            ));
            for sk in self.model.sketches.iter().filter(|sk| sk.profiles > 0) {
                let name = self
                    .model
                    .feature(sk.feature)
                    .map(feature_label)
                    .unwrap_or_default();
                let order = self.sections.iter().position(|&v| v == sk.feature);
                let label = if let Some(i) = order {
                    format!("{} · {name}", i + 1)
                } else {
                    name
                };
                side.push(C::choice(
                    format!("section:{}", sk.feature),
                    label,
                    order.is_some(),
                ));
            }
            if self
                .model
                .sketches
                .iter()
                .filter(|sk| sk.profiles > 0)
                .count()
                < 2
            {
                side.push(C::note(
                    "서로 다른 평면에 닫힌 스케치를 두 개 이상 만드세요.",
                ));
            }
        }
        if tool.route() {
            side.push(C::section("경로 스케치"));
            if tool != Tool::Path {
                side.push(C::note(
                    "바디 모서리도 Shift로 순서대로 선택할 수 있습니다.",
                ));
            }
            let route = self.path_sketch();
            for sk in self
                .model
                .sketches
                .iter()
                .filter(|sk| sk.visible && !sk.lines.is_empty())
            {
                let name = self
                    .model
                    .feature(sk.feature)
                    .map(feature_label)
                    .unwrap_or_default();
                side.push(C::choice(
                    format!("path:{}", sk.feature),
                    name,
                    !self.edge_route() && route.is_some_and(|s| s.feature == sk.feature),
                ));
            }
            if self.edge_route() {
                side.push(C::note(format!("선택 모서리 {}개", self.selected.len())));
            } else if let Some(sk) = route {
                let curves = Self::curve_ids(sk);
                side.push(C::note(format!("전체 경로 · {}", curves.join(", "))));
                if curves.len() > 1 {
                    side.push(C::field("curves", "곡선 순서", self.field("curves")));
                }
            } else {
                side.push(C::note(
                    "경로를 그린 뒤 선택하세요. 숨긴 스케치는 이력에서 표시할 수 있습니다.",
                ));
            }
        }
        if tool == Tool::Sweep {
            side.push(C::section("단면 스케치"));
            let profile = if matches!(self.selected.last(), Some(Selection::Face { .. })) {
                side.push(C::note("선택한 평면"));
                None
            } else {
                self.profile()
            };
            for sk in self.model.sketches.iter().filter(|sk| sk.profiles > 0) {
                let name = self
                    .model
                    .feature(sk.feature)
                    .map(feature_label)
                    .unwrap_or_default();
                side.push(C::choice(
                    format!("profile:{}", sk.feature),
                    name,
                    profile == Some(sk.feature),
                ));
            }
            if profile.is_none() && !matches!(self.selected.last(), Some(Selection::Face { .. })) {
                side.push(C::note("닫힌 단면 스케치를 만들거나 평면을 선택하세요."));
            }
        }
        if matches!(tool, Tool::Sweep | Tool::Loft) {
            let mut title = true;
            for sk in self
                .model
                .sketches
                .iter()
                .filter(|s| s.visible && s.profiles == 0 && !s.lines.is_empty())
            {
                if title {
                    side.push(C::section("안내 곡선 · 선택 사항"));
                    title = false;
                }
                let name = self
                    .model
                    .feature(sk.feature)
                    .map(feature_label)
                    .unwrap_or_default();
                let active = self.guides.contains(&sk.feature);
                side.push(C::choice(format!("guide:{}", sk.feature), name, active));
                if active {
                    let key = format!("guide.curves:{}", sk.feature);
                    let ids = Self::curve_ids(sk);
                    if ids.len() > 1 {
                        side.push(C::note(ids.join(", ")));
                        side.push(C::field(&key, "곡선 순서", self.field(&key)));
                    }
                }
            }
            let center = tool == Tool::Loft && self.guides.len() == 1;
            if center {
                side.push(C::choice(
                    "guide.center",
                    "중심선으로 사용",
                    self.field("guide.center") == "true",
                ));
            }
            if self.guides.len() <= 2 && !(center && self.field("guide.center") == "true") {
                if !self.guides.is_empty() {
                    side.push(C::choice(
                        "guide.stretch",
                        "안내 방향으로만 늘이기",
                        self.field("guide.stretch") == "true",
                    ));
                }
                if tool == Tool::Loft {
                    for (end, label) in [("loft.start", "시작 단면"), ("loft.end", "끝 단면")]
                    {
                        side.push(C::section(label));
                        for (c, name) in [
                            ("g0", "G0 · 위치"),
                            ("g1", "G1 · 접선"),
                            ("g2", "G2 · 곡률"),
                            ("g3", "G3 · 곡률 변화"),
                        ] {
                            side.push(C::choice(
                                format!("{end}:{c}"),
                                name,
                                self.continuity(end) == c,
                            ));
                        }
                    }
                }
            }
            if tool == Tool::Sweep && self.guides.is_empty() {
                side.extend([
                    C::choice(
                        "sweep.parallel",
                        "단면 방향 유지",
                        self.field("sweep.parallel") == "true",
                    ),
                    C::field("twist", "비틀림 °", self.field("twist")),
                    C::field("scale", "끝 배율", self.field("scale")),
                ]);
            }
        }
        if matches!(tool, Tool::SketchFillet | Tool::SketchChamfer) {
            side.push(C::note("모서리의 두 선을 Shift로 함께 선택하세요."));
        } else if tool.sketch() && !tool.drawing() {
            side.push(C::note(
                "스케치에서 항목을 클릭하세요. Shift로 여러 항목을 선택합니다.",
            ));
        }
        if tool == Tool::Thread {
            side.push(C::note(
                "원통형 면을 선택하세요. 길이를 비우면 전체에 적용합니다.",
            ));
            side.push(C::choice(
                "modeled",
                "나사산을 실제 형상으로 만들기",
                self.field("modeled") == "true",
            ));
        }
        if matches!(tool, Tool::Press | Tool::Dome | Tool::Draft | Tool::Offset) {
            side.push(C::note(if matches!(tool, Tool::Draft | Tool::Offset) {
                "같은 바디의 면을 Shift로 함께 선택하세요."
            } else {
                "작업할 면 한 개를 선택하세요."
            }));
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
            Tool::Move
                | Tool::Cylinder
                | Tool::Revolve
                | Tool::Array
                | Tool::Circular
                | Tool::Cone
                | Tool::Coil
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
        if tool == Tool::SketchMirror {
            side.extend([
                C::choice("axis.x", "X축", self.axis == "X"),
                C::choice("axis.y", "Y축", self.axis == "Y"),
            ]);
        }
        if matches!(tool, Tool::Mirror | Tool::Split | Tool::Draft) {
            if tool == Tool::Draft {
                side.push(C::section("중립 평면"));
            }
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
            if tool != Tool::Combine {
                side.push(C::choice(
                    "component.new",
                    "새 부품으로 만들기",
                    self.operation == "new_component",
                ));
            }
            if self.operation == "new_component" {
                side.push(C::field(
                    "component_name",
                    "부품 이름",
                    self.field("component_name"),
                ));
            }
            if tool != Tool::Combine && matches!(self.operation, "new" | "new_component") {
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
                | Tool::Path
                | Tool::Split
                | Tool::MeshConvert
                | Tool::MeshReduce
        ) {
            self.body_controls(side);
        }
    }

    pub(super) fn message(&self) -> String {
        if self.panel == Panel::Motion {
            if self.study().is_none() {
                return "새 모션 스터디 · 움직일 조인트의 키프레임을 입력하고 저장하세요.".into();
            }
            return "모션 스터디 · 아래 시간 막대를 드래그해 미리보기 · Space 재생 · 방향키로 한 프레임 이동".into();
        }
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

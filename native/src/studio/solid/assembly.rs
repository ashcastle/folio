//! Assembly selections use immutable occurrence and joint IDs. Body names
//! alone do not distinguish two instances of the same part.
use super::*;
use Control as C;

const KINDS: &[(&str, &str)] = &[
    ("rigid", "고정"),
    ("revolute", "회전"),
    ("slider", "슬라이더"),
    ("cylindrical", "원통"),
    ("pin_slot", "핀 · 슬롯"),
    ("planar", "평면"),
    ("ball", "볼"),
];

impl Solid {
    fn joint_kind(&self) -> &'static str {
        KINDS
            .iter()
            .find(|k| k.0 == self.field("joint.kind"))
            .map_or("rigid", |k| k.0)
    }

    pub(super) fn selected_joint(&self) -> Option<&kernel::Joint> {
        let id = self.field("joint.id").parse::<u64>().ok()?;
        self.model.joints.iter().find(|j| j.id == id)
    }

    fn part(&self, key: &str) -> Option<u64> {
        let id = self.field(key).parse::<u64>().ok()?;
        self.model
            .occurrences
            .iter()
            .any(|o| o.id == id)
            .then_some(id)
    }

    pub(super) fn assembly_controls(&self, side: &mut Vec<C>) {
        side.extend([
            C::section("조립"),
            C::files("insert", "부품 불러오기", false),
        ]);
        if !self.model.studies.is_empty() || self.model.joints.iter().any(|j| !j.axes.is_empty()) {
            side.push(C::panel("motion", "모션 스터디 · 재생", false));
        }
        if self.model.active_component != 0 {
            side.push(C::button("part.root", "최상위 설계 편집"));
        }
        side.extend([
            C::field(
                "part.name",
                "새 부품 이름 · 선택 사항",
                self.field("part.name"),
            ),
            C::button("part.create", "하위 부품 생성 및 편집"),
        ]);
        if self.model.occurrences.is_empty() {
            side.push(C::note("조립할 바디를 선택한 뒤 각각 부품으로 만드세요."));
        }
        if !self.model.joints.is_empty() {
            side.push(C::section("조인트"));
            let selected = self.selected_joint();
            for j in &self.model.joints {
                let kind = KINDS
                    .iter()
                    .find(|k| k.0 == j.kind)
                    .map_or(j.kind.as_str(), |k| k.1);
                side.push(C::choice(
                    format!("joint:{}", j.id),
                    format!("{} · {kind}", j.name),
                    selected.is_some_and(|v| v.id == j.id),
                ));
            }
            if let Some(j) = selected {
                for (i, (axis, n)) in j.axes.iter().enumerate() {
                    let label = match axis.as_str() {
                        "angle" => "회전 °",
                        "distance" | "slide" => "이동 mm",
                        "x" => "X mm",
                        "y" => "Y mm",
                        "z" => "Z mm",
                        "yaw" => "요 °",
                        "pitch" => "피치 °",
                        "roll" => "롤 °",
                        other => other,
                    };
                    let key = format!("motion:{i}");
                    side.push(C::field(
                        &key,
                        label,
                        self.fields.get(&key).cloned().unwrap_or_else(|| mm(*n)),
                    ));
                }
                if !j.axes.is_empty() {
                    for (i, (axis, _)) in j.axes.iter().enumerate() {
                        let bounds = j.limits.get(i).and_then(Option::as_ref);
                        for (k, end) in ["최소", "최대"].into_iter().enumerate() {
                            let key = format!("limit:{i}:{k}");
                            let value = self.fields.get(&key).cloned().unwrap_or_else(|| {
                                let s = bounds.map_or("", |pair| pair[k].as_str());
                                s.parse().map(mm).unwrap_or_else(|_| s.into())
                            });
                            side.push(C::field(key, format!("{axis} {end}"), value));
                        }
                        side.push(C::button(format!("limit.set:{i}"), "이동 범위 적용"));
                        if bounds.is_some() {
                            side.push(C::button(format!("limit.clear:{i}"), "이동 범위 해제"));
                        }
                    }
                    side.extend([
                        C::button("joint.drive", "조인트 구동"),
                        C::button("position.capture", "현재 위치 기록"),
                        C::button("position.revert", "기록된 위치로 복원"),
                    ]);
                }
                side.push(C::button("joint.delete", "조인트 삭제"));
            }
        }
        let (a, b) = (self.part("part.a"), self.part("part.b"));
        if !self.model.occurrences.is_empty() {
            side.push(C::section("부품 위치"));
            side.push(C::note(
                "한 부품을 선택해 이동하거나 두 부품을 순서대로 선택해 연결하세요.",
            ));
            let parents: BTreeMap<_, _> = self
                .model
                .occurrences
                .iter()
                .map(|o| (o.component, o.name.as_str()))
                .collect();
            for part in &self.model.occurrences {
                let (id, grounded) = (&part.id, &part.grounded);
                let name = &part.name;
                let parent = parents
                    .get(&part.parent)
                    .map_or(String::new(), |s| format!("{s} / "));
                let active = if part.component == self.model.active_component {
                    "편집 · "
                } else {
                    ""
                };
                let mark = if Some(*id) == a {
                    "A · "
                } else if Some(*id) == b {
                    "B · "
                } else {
                    ""
                };
                let lock = if *grounded { " · 고정됨" } else { "" };
                side.push(C::choice(
                    format!("part:{id}"),
                    format!("{mark}{active}{parent}{name}{lock}"),
                    !mark.is_empty(),
                ));
            }
            if b.is_some() {
                side.push(C::button("part.nest", "A 부품을 B 아래로 이동"));
            }
            if let Some(part) = self.model.occurrences.iter().find(|o| Some(o.id) == a)
                && b.is_none()
            {
                let grounded = &part.grounded;
                side.push(C::button("part.activate", "이 부품 편집"));
                if part.parent != 0 {
                    side.push(C::button("part.unnest", "최상위로 이동"));
                }
                if !self.bodies().is_empty() {
                    side.push(C::button("part.transfer", "선택한 바디를 이 부품으로 이동"));
                }
                side.push(C::button(
                    "part.ground",
                    if *grounded {
                        "고정 해제"
                    } else {
                        "부품 고정"
                    },
                ));
                for (key, label) in [("x", "이동 X"), ("y", "이동 Y"), ("z", "이동 Z")] {
                    side.push(C::field(
                        key,
                        label,
                        self.fields.get(key).map_or("0", String::as_str),
                    ));
                }
                side.push(C::button("part.copy", "지정한 거리만큼 인스턴스 복제"));
                if !grounded {
                    side.push(C::field(
                        "angle",
                        "Z축 회전 °",
                        self.fields.get("angle").map_or("0", String::as_str),
                    ));
                    side.push(C::button("part.move", "부품 이동"));
                }
            }
        }
        if self.model.occurrences.len() >= 2 {
            side.push(C::section("조인트 만들기"));
            let faces = matches!(
                self.selected.as_slice(),
                [Selection::Face { .. }, Selection::Face { .. }]
            );
            if faces || b.is_some() {
                for &(kind, label) in KINDS {
                    side.push(C::choice(
                        format!("kind:{kind}"),
                        label,
                        self.joint_kind() == kind,
                    ));
                }
                side.push(C::field("joint.name", "이름", self.field("joint.name")));
                if faces {
                    side.push(C::button("joint", "선택한 두 면 맞춤"));
                }
                if b.is_some() {
                    side.push(C::button("joint.built", "현재 위치에서 A · B 연결"));
                }
            } else {
                side.push(C::note(
                    "두 부품을 선택하거나 화면에서 Shift로 두 면을 선택하세요.",
                ));
            }
        }
        if !self.model.bodies.is_empty() {
            side.push(C::section("바디를 부품으로 변환"));
            for (i, body) in self.model.bodies.iter().enumerate() {
                side.push(C::choice(
                    format!("body:{i}"),
                    &body.name,
                    self.selected
                        .iter()
                        .any(|s| s.body() == Some(body.name.as_str())),
                ));
            }
            side.push(C::button("components", "선택한 바디로 부품 만들기"));
        }
    }

    pub(super) fn assembly_action(&mut self, action: &str) -> Result<()> {
        if let Some(kind) = action.strip_prefix("kind:")
            && KINDS.iter().any(|k| k.0 == kind)
        {
            self.fields.insert("joint.kind".into(), kind.into());
            return Ok(());
        }
        if let Some(id) = action.strip_prefix("part:") {
            let n = id.parse::<u64>()?;
            ensure!(
                self.model.occurrences.iter().any(|o| o.id == n),
                "부품을 선택하세요."
            );
            let (a, b) = (self.part("part.a"), self.part("part.b"));
            if a == Some(n) || b.is_some() {
                self.fields.remove("part.b");
                if a == Some(n) {
                    self.fields.remove("part.a");
                } else if b != Some(n) {
                    self.fields.insert("part.a".into(), id.into());
                }
            } else {
                self.fields.insert(
                    if a.is_none() { "part.a" } else { "part.b" }.into(),
                    id.into(),
                );
            }
            return Ok(());
        }
        if let Some(id) = action.strip_prefix("joint:") {
            let n = id.parse::<u64>()?;
            ensure!(
                self.model.joints.iter().any(|j| j.id == n),
                "조인트를 선택하세요."
            );
            self.fields
                .retain(|k, _| !k.starts_with("motion:") && !k.starts_with("limit:"));
            self.fields.insert("joint.id".into(), id.into());
            return Ok(());
        }
        if let Some((op, index)) = action.split_once(':')
            && matches!(op, "limit.set" | "limit.clear")
        {
            let i = index.parse::<usize>()?;
            let joint = self.selected_joint().context("조인트를 선택하세요.")?;
            ensure!(i < joint.axes.len(), "이동축을 선택하세요.");
            let mut params = json!({"joint":joint.id,"index":i});
            if op == "limit.set" {
                for (k, name) in ["min", "max"].into_iter().enumerate() {
                    let key = format!("limit:{i}:{k}");
                    params[name] = if self.fields.contains_key(&key) {
                        self.expr(&key)?
                    } else {
                        json!(
                            joint
                                .limits
                                .get(i)
                                .and_then(Option::as_ref)
                                .context("최소와 최대를 입력하세요.")?[k]
                        )
                    };
                }
            }
            self.change("joint.limits", params)?;
            self.fields
                .retain(|k, _| !k.starts_with("limit:") && !k.starts_with("motion:"));
            return Ok(());
        }
        let part = |key: &str| {
            self.part(key)
                .and_then(|id| self.model.occurrences.iter().find(|o| o.id == id))
                .context("부품을 선택하세요.")
        };
        let (command, params) = match action {
            "part.create" => {
                let name = self.field("part.name");
                let mut params = json!({"activate":true});
                if !name.is_empty() {
                    params["name"] = json!(name);
                }
                ("component.create", params)
            }
            "part.root" => ("component.activate", json!({"component":0})),
            "part.activate" => {
                let o = part("part.a")?;
                (
                    "component.activate",
                    json!({"component":o.component,"occurrence":o.id}),
                )
            }
            "part.transfer" => {
                let bodies = self.bodies();
                ensure!(!bodies.is_empty(), "이동할 바디를 선택하세요.");
                (
                    "component.move_bodies",
                    json!({"component":part("part.a")?.component,"bodies":bodies}),
                )
            }
            "part.nest" | "part.unnest" => {
                let parent = if action == "part.nest" {
                    part("part.b")?.component
                } else {
                    0
                };
                (
                    "occurrence.reparent",
                    json!({"occurrence":part("part.a")?.id,"parent":parent}),
                )
            }
            "components" => {
                let names = self.bodies();
                ensure!(!names.is_empty(), "변환할 바디를 선택하세요.");
                ("component.from_bodies", json!({"bodies":names}))
            }
            "part.ground" | "part.move" | "part.copy" => {
                let id = self.part("part.a").context("부품 한 개를 선택하세요.")?;
                ensure!(self.part("part.b").is_none(), "부품 한 개를 선택하세요.");
                if action == "part.ground" {
                    let grounded = self
                        .model
                        .occurrences
                        .iter()
                        .any(|o| o.id == id && o.grounded);
                    (
                        "occurrence.ground",
                        json!({"occurrence":id,"grounded":!grounded}),
                    )
                } else {
                    let value = |key: &str| {
                        if self.field(key).is_empty() {
                            Ok(0.)
                        } else {
                            self.number(key)
                        }
                    };
                    let delta = [value("x")?, value("y")?, value("z")?];
                    if action == "part.copy" {
                        (
                            "occurrence.copy",
                            json!({"occurrence":id,"in_place":true,"translate":delta}),
                        )
                    } else {
                        (
                            "occurrence.move",
                            json!({"occurrence":id,"space":"world","translate":delta,"axis":Z,"angle":format!("{} deg",value("angle")?)}),
                        )
                    }
                }
            }
            "joint" => {
                let [Selection::Face { at: a, .. }, Selection::Face { at: b, .. }] =
                    self.selected.as_slice()
                else {
                    bail!("두 부품의 면을 순서대로 선택하세요.")
                };
                (
                    "joint.create",
                    json!({"a":{"face":a},"b":{"face":b},"type":self.joint_kind(),"name":self.field("joint.name")}),
                )
            }
            "joint.built" => {
                let a = self.part("part.a").context("기준 부품을 선택하세요.")?;
                let b = self.part("part.b").context("두 번째 부품을 선택하세요.")?;
                ensure!(a != b, "다른 부품을 선택하세요.");
                (
                    "joint.as_built",
                    json!({"a":a,"b":b,"type":self.joint_kind(),"name":self.field("joint.name")}),
                )
            }
            "joint.drive" | "joint.delete" => {
                let j = self.selected_joint().context("조인트를 선택하세요.")?;
                if action == "joint.drive" {
                    ensure!(!j.axes.is_empty(), "움직일 수 있는 조인트를 선택하세요.");
                    let values = j
                        .axes
                        .iter()
                        .enumerate()
                        .map(|(i, (_, v))| {
                            let key = format!("motion:{i}");
                            if self.field(&key).is_empty() {
                                Ok(*v)
                            } else {
                                self.number(&key)
                            }
                        })
                        .collect::<Result<Vec<_>>>()?;
                    ("joint.drive", json!({"joint":j.id,"values":values}))
                } else {
                    ("joint.delete", json!({"joint":j.id}))
                }
            }
            "position.capture" => ("component.capture_position", json!({})),
            "position.revert" => ("component.revert_position", json!({})),
            _ => bail!("지원하지 않는 조립 명령입니다."),
        };
        self.change(command, params)?;
        self.selected.clear();
        if matches!(action, "part.activate" | "part.create" | "part.root") {
            self.choose(Tool::Select);
        }
        self.fields.retain(|k, _| {
            k == "joint.id"
                && matches!(
                    action,
                    "joint.drive" | "position.capture" | "position.revert"
                )
        });
        if matches!(action, "joint" | "joint.built")
            && let Some(j) = self.model.joints.last()
        {
            self.fields.insert("joint.id".into(), j.id.to_string());
        }
        self.fit();
        Ok(())
    }
}

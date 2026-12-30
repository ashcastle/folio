//! Repair one broken topology reference only after the user confirms the
//! existing point or selects another one. SolidCraft resolves the point on
//! the model immediately before the feature and records an undoable edit.
use super::*;

pub(super) struct Reference {
    feature: u64,
    field: &'static str,
    body: Option<String>,
    saved: P3,
    picking: bool,
}

impl Reference {
    pub fn inspect(kernel: &mut Kernel, f: &kernel::Feature) -> Option<Self> {
        if f.suppressed || !f.error.as_deref()?.ends_with("reselect it") {
            return None;
        }
        let field = match f.kind.as_str() {
            "FilletFeature" | "ChamferFeature" => "edges",
            "OffsetFacesFeature" => "faces",
            _ => return None,
        };
        let info = kernel
            .query("timeline.inspect", json!({"feature":f.id}))
            .ok()?;
        // Resubmitting an entire list would also rename valid references.
        // Never do that for a feature which has multiple picks.
        let def = &info["definition"];
        let [point] = def[field].as_array()?.as_slice() else {
            return None;
        };
        let saved: P3 = serde_json::from_value(point.clone()).ok()?;
        if info["rolled_back"] != false || !saved.into_iter().all(f64::is_finite) {
            return None;
        }
        Some(Self {
            feature: f.id,
            field,
            body: def["body"].as_str().map(str::to_owned),
            saved,
            picking: false,
        })
    }

    fn edge(&self) -> bool {
        self.field == "edges"
    }
}

impl Solid {
    pub(super) fn picking_reference(&self) -> bool {
        self.repair.as_ref().is_some_and(|r| r.picking)
    }

    pub(super) fn start_repick(&mut self) -> Result<()> {
        let target = self.repair.as_mut().context("복구할 참조를 선택하세요.")?;
        target.picking = true;
        self.selected.clear();
        self.invalidate(false);
        Ok(())
    }

    pub(super) fn pick_reference(&mut self, at: Point) -> Result<()> {
        // A missed second click must not leave an old candidate armed for Enter.
        if !self.selected.is_empty() {
            self.selected.clear();
            self.invalidate(false);
        }
        self.ensure_surface();
        let target = self.repair.as_ref().context("복구할 참조를 선택하세요.")?;
        let pick = self
            .surface
            .as_ref()
            .and_then(|s| s.pick(&self.model, self.camera, at, target.edge()));
        let pick = match pick {
            Some(p @ Selection::Edge { .. }) if target.edge() => p,
            Some(p @ Selection::Face { .. }) if !target.edge() => p,
            _ if target.edge() => bail!("모서리를 선택하세요."),
            _ => bail!("면의 안쪽을 선택하세요."),
        };
        if let Some(body) = target.body.as_deref() {
            ensure!(pick.body() == Some(body), "{body} 바디에서 선택하세요.");
        }
        self.selected = vec![pick];
        self.invalidate(false);
        Ok(())
    }

    pub(super) fn repair_reference(&mut self) -> Result<()> {
        let target = self.repair.as_ref().context("복구할 참조를 선택하세요.")?;
        let id = target.feature;
        let point = if target.picking {
            self.selected
                .first()
                .and_then(Selection::location)
                .context("다시 연결할 위치를 선택하세요.")?
        } else {
            target.saved
        };
        let params = json!({"feature":id,"set":{(target.field):[point]}});
        self.change("timeline.edit", params)?;
        self.select_feature(id)?;
        if self.model.feature(id).is_some_and(|f| f.error.is_none()) {
            self.status = "참조를 다시 연결했습니다.".into();
        }
        Ok(())
    }

    pub(super) fn draw_reference(&self, scene: &mut Scene) {
        if let Some(r) = &self.repair {
            let point = self
                .selected
                .first()
                .and_then(Selection::location)
                .unwrap_or(r.saved);
            let [x, y] = self.camera.xy(point);
            if (0.0..self.camera.size.w).contains(&x) && (0.0..self.camera.size.h).contains(&y) {
                scene.circle([x, y], 6., 0x182433);
                scene.circle([x, y], 4., 0xffba64);
            }
        }
    }

    pub(super) fn reference_controls(&self, r: &Reference, side: &mut Vec<Control>) {
        let label = if r.edge() { "모서리" } else { "면" };
        let point = self.selected.first().and_then(Selection::location);
        let [x, y, z] = point.unwrap_or(r.saved).map(mm);
        let position = if point.is_some() {
            "선택 위치"
        } else {
            "저장 위치"
        };
        side.push(Control::note(format!(
            "{label} 참조가 끊겼습니다.\n{position}  {x}, {y}, {z} mm"
        )));
        if r.picking {
            if point.is_some() {
                side.push(Control::button("repair.apply", "선택한 위치로 연결"));
            } else {
                side.push(Control::note(if r.edge() {
                    "연결할 모서리를 클릭하세요."
                } else {
                    "연결할 면을 클릭하세요."
                }));
            }
            side.push(Control::button("repair.cancel", "선택 취소"));
        } else {
            side.push(Control::button("repair.pick", format!("{label} 다시 선택")));
            side.push(Control::button("repair.apply", "저장된 위치로 연결"));
        }
    }
}

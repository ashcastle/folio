//! Use the kernel's topology IDs to measure the underlying curves, surfaces
//! and their closest points independently of zoom and display tessellation.
use super::*;

#[derive(Debug, Default)]
pub(super) struct Report {
    pub notes: Vec<String>,
    pub witness: Option<[P3; 2]>,
    pub markers: Vec<(P3, String)>,
}

fn center(data: &Value) -> Option<P3> {
    let point: P3 = serde_json::from_value(data["center"].clone()).ok()?;
    point.iter().all(|v| v.is_finite()).then_some(point)
}

fn item(s: &Selection) -> Option<Value> {
    match s {
        Selection::Face { body, index, .. } => {
            Some(json!({"type":"face","body":body,"index":index}))
        }
        Selection::Edge { body, index, .. } => {
            Some(json!({"type":"edge","body":body,"index":index}))
        }
        _ => None,
    }
}

fn witness(data: &Value, a: &str, b: &str) -> Option<[P3; 2]> {
    let points: [P3; 2] = serde_json::from_value(json!([data[a], data[b]])).ok()?;
    points
        .iter()
        .flatten()
        .all(|v| v.is_finite())
        .then_some(points)
}

impl Solid {
    fn show_report(&mut self, report: Report) {
        self.choose(Tool::Select);
        self.status = report.notes.first().cloned().unwrap_or_default();
        self.measure = report;
        self.panel = Panel::Measure;
    }

    pub(super) fn center_of_mass(&mut self) -> Result<()> {
        let params = json!({"bodies":self.bodies()});
        let data = self.kernel.query("inspect.center_of_mass", params)?;
        let point = center(&data).context("질량 중심을 계산하지 못했습니다.")?;
        let [x, y, z] = point.map(mm);
        let mut notes = vec![
            format!(
                "질량 중심 · {}개 바디",
                data["bodies"].as_array().map_or(0, Vec::len)
            ),
            format!("X {x} · Y {y} · Z {z} mm"),
        ];
        if let Some(skipped) = data["skipped"].as_array().filter(|v| !v.is_empty()) {
            notes.push(format!("제외된 바디 {}개", skipped.len()));
            notes.extend(
                skipped
                    .iter()
                    .take(8)
                    .filter_map(|item| item["body"].as_str().map(str::to_owned)),
            );
        }
        self.show_report(Report {
            notes,
            markers: vec![(point, "질량 중심".into())],
            ..Default::default()
        });
        Ok(())
    }

    pub(super) fn interference(&mut self) -> Result<()> {
        // One selection means that body against the rest of the assembly.
        // A multi-selection intentionally limits the pairs under inspection.
        let names = self.bodies();
        let mut params = json!({"budget_s":10, "limit":16});
        if !names.is_empty() {
            params["bodies"] = json!(names);
            if names.len() == 1 {
                params["against"] = json!("*");
            }
        }
        let data = self.kernel.query("inspect.interference", params)?;
        self.show_report(overlaps(&data)?);
        Ok(())
    }

    pub(super) fn inspect(&mut self) -> Result<()> {
        let names = self.bodies();
        let params = if names.is_empty() {
            json!({})
        } else {
            json!({"bodies":names})
        };
        let result = self.kernel.query("inspect.measure", params)?;
        let total = &result["total"];
        let mut notes = vec![];
        let mut endpoints = None;
        if (1..=2).contains(&self.selected.len())
            && let Some(items) = self.selected.iter().map(item).collect::<Option<Vec<_>>>()
        {
            let data = self
                .kernel
                .query("inspect.measure", json!({"items":items}))?;
            endpoints =
                witness(&data, "center_from", "center_to").or_else(|| witness(&data, "from", "to"));
            let first = if self.selected.len() == 1 {
                &data["items"][0]
            } else {
                &Value::Null
            };
            for (record, key, title, unit) in [
                (&data, "center_distance", "중심 거리", "mm"),
                (&data, "min", "최소 거리", "mm"),
                (&data, "max", "최대 거리", "mm"),
                (&data, "diameter", "지름", "mm"),
                (&data, "radius", "반지름", "mm"),
                (&data, "angle_deg", "각도", "°"),
                (&data, "circumference", "원주", "mm"),
                (first, "length_mm", "모서리 길이", "mm"),
                (first, "area_mm2", "선택 면적", "mm²"),
                (first, "perimeter_mm", "둘레", "mm"),
                (first, "inner_perimeter_mm", "안쪽 둘레", "mm"),
            ] {
                if let Some(n) = record[key].as_f64() {
                    notes.push(format!("{title}  {} {unit}", mm(n)));
                }
            }
            if data["closest_exact"] == false {
                notes.push("최단 거리는 근삿값입니다.".into());
            }
        }
        for (key, title, unit) in [
            ("volume_mm3", "부피", "mm³"),
            ("area_mm2", "표면적", "mm²"),
            ("mass_g", "질량", "g"),
        ] {
            if let Some(n) = total[key].as_f64()
                && (key != "mass_g" || n > 0.)
            {
                notes.push(format!("{title}  {} {unit}", mm(n)));
            }
        }
        if let (Some(f), Some(e)) = (total["faces"].as_u64(), total["edges"].as_u64()) {
            notes.push(format!("면 {f}개 · 모서리 {e}개"));
        }
        if total["open_bodies_skipped"].as_u64().unwrap_or(0) > 0 {
            notes.push("열린 바디는 부피에서 제외됩니다.".into());
        }
        if let Some(warnings) = result["warnings"].as_array() {
            notes.extend(warnings.iter().filter_map(Value::as_str).map(str::to_owned));
        }
        self.show_report(Report {
            notes,
            witness: endpoints,
            ..Default::default()
        });
        Ok(())
    }

    pub(super) fn draw_measurement(&self, scene: &mut Scene) {
        if self.panel != Panel::Measure {
            return;
        }
        for (point, label) in &self.measure.markers {
            let [x, y] = self.camera.xy(*point);
            if !(0. ..self.camera.size.w).contains(&x) || !(0. ..self.camera.size.h).contains(&y) {
                continue;
            }
            scene.circle([x, y], 7., render::BACK);
            scene.circle([x, y], 5., render::GOLD);
            scene.circle([x, y], 2.5, render::BACK);
            scene.rect(
                [
                    x + 9.,
                    y - 11.,
                    12. * label.chars().count() as f32 + 10.,
                    22.,
                ],
                render::BACK,
            );
            scene.text([x + 14., y - 8.], label.clone(), 12., render::GOLD);
        }
        let Some([a, b]) = self.measure.witness else {
            return;
        };
        let value = a.minus(b).norm();
        if value < 1e-9 {
            return;
        }
        let [u, v] = [a, b].map(|p| self.camera.xy(p));
        let [x, y] = self.camera.xy(a.plus(b).times(0.5));
        let label = format!("{} mm", mm(value));
        let width = label.len() as f32 * 7.7 + 12.;
        scene.line(u, v, 4., render::BACK);
        scene.line(u, v, 1.8, render::GOLD);
        for p in [u, v] {
            scene.circle(p, 4., render::BACK);
            scene.circle(p, 2.5, render::GOLD);
        }
        scene.rect([x - width / 2., y - 27., width, 22.], render::BACK);
        scene.text([x - width / 2. + 6., y - 24.], label, 12., render::GOLD);
    }
}

fn overlaps(data: &Value) -> Result<Report> {
    let hits = data["interferences"]
        .as_array()
        .context("간섭 검사 결과를 읽을 수 없습니다.")?;
    let count = data["count"]
        .as_u64()
        .context("간섭 개수를 확인할 수 없습니다.")?;
    let mut report = Report::default();
    let missing = data["unchecked"].as_array().map_or(0, Vec::len);
    let skipped = data["skipped_pairs"].as_u64().unwrap_or(0);
    let small = data["pairs_below_threshold"].as_u64().unwrap_or(0);
    let limited = data["budget_exceeded"] == true || data["truncated"] == true;
    let notes = &mut report.notes;
    if data["note"].is_string() {
        notes.push("비교할 수 있는 바디 쌍이 없습니다.".into());
    } else if limited || missing > 0 || skipped > 0 {
        notes.push(format!("일부만 검사 · 확인된 간섭 {count}건"));
    } else {
        notes.push(format!("간섭 {count}건"));
    }
    if data["budget_exceeded"] == true {
        notes.push("검사 시간 초과 · 바디를 선택해 범위를 좁혀 보세요.".into());
    }
    if missing > 0 || skipped > 0 {
        notes.push(format!("미검사 항목 {missing}개 · 생략한 쌍 {skipped}개"));
    }
    if small > 0 {
        notes.push(format!("허용 오차 이하의 교차 {small}건 제외"));
    }
    if count > hits.len() as u64 {
        notes.push(format!("교차 부피가 큰 순서로 {}건 표시", hits.len()));
    }
    for (i, hit) in hits.iter().enumerate() {
        let a = hit["a"].as_str().context("간섭 바디 정보 없음")?;
        let b = hit["b"].as_str().context("간섭 바디 정보 없음")?;
        let volume = hit["volume_mm3"].as_f64().context("교차 부피 정보 없음")?;
        notes.push(format!("{}. {a} · {b}  {} mm³", i + 1, mm(volume)));
        if let Some(at) = center(hit) {
            report.markers.push((at, (i + 1).to_string()));
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untested_or_timed_out_pairs_are_not_reported_as_clear() -> Result<()> {
        let mut data = json!({
            "count":0, "interferences":[], "budget_exceeded":true,
            "unchecked":[{"a":"미검사"}], "pairs_below_threshold":2
        });
        let report = overlaps(&data)?;
        assert!(report.notes[0].contains("일부"));
        assert!(report.notes.iter().any(|s| s.contains("시간 초과")));
        assert!(report.notes.iter().any(|s| s.contains("허용 오차")));
        data["note"] = json!("no comparable pairs");
        assert!(overlaps(&data)?.notes[0].contains("비교할 수 있는"));
        Ok(())
    }
}

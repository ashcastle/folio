//! The timeline runs on scratch sessions. Only saving tracks or explicitly
//! applying one pose mutates the document or contributes a history step.
use super::*;
use Control as C;
use serde::{Deserialize, Serialize};

#[derive(Default)]
pub(super) struct Timeline {
    id: Option<u64>,
    frame: u32,
    tracks: Vec<Track>,
    pub running: bool,
    pub dragging: bool,
}

#[derive(Clone, Deserialize, Serialize)]
struct Track {
    joint: u64,
    index: usize,
    points: Vec<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    expressions: Vec<Option<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    easings: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    curves: Vec<Option<String>>,
}

impl Track {
    fn text(&self) -> String {
        self.points
            .iter()
            .map(|[x, y]| format!("{x}={}", mm(*y)))
            .collect::<Vec<_>>()
            .join(", ")
    }

    fn parse(text: &str, steps: u32, joint: u64, index: usize, ease: bool) -> Result<Self> {
        let mut points: Vec<[f64; 2]> = vec![];
        for entry in text.split(',') {
            let (t, v) = entry
                .trim()
                .split_once('=')
                .context("프레임=값 형식으로 입력하세요.")?;
            let t = t
                .trim()
                .parse::<f64>()
                .context("프레임 번호를 확인하세요.")?;
            let v = v
                .trim()
                .parse::<f64>()
                .context("키프레임 값을 확인하세요.")?;
            ensure!(
                points.len() < 10000
                    && v.is_finite()
                    && (0.0..=f64::from(steps)).contains(&t)
                    && points.last().is_none_or(|p| p[0] < t),
                "키프레임을 0부터 마지막 프레임까지 오름차순으로 입력하세요."
            );
            points.push([t, v]);
        }
        let easings = if ease {
            vec!["ease_in_out".into(); points.len().saturating_sub(1)]
        } else {
            vec![]
        };
        Ok(Self {
            joint,
            index,
            points,
            easings,
            expressions: vec![],
            curves: vec![],
        })
    }
}

impl Solid {
    pub(super) fn study(&self) -> Option<&(u64, String, u32)> {
        self.model
            .studies
            .iter()
            .find(|m| Some(m.0) == self.timeline.id)
    }

    pub(super) fn show_motion(&mut self, id: Option<u64>) -> Result<()> {
        let mut tracks = vec![];
        if let Some(id) = id {
            ensure!(
                self.model.studies.iter().any(|m| m.0 == id),
                "모션 스터디를 선택하세요."
            );
            let mut data = self.kernel.query("motion.list", json!({}))?;
            let study = data["studies"]
                .as_array_mut()
                .and_then(|a| a.iter_mut().find(|s| s["id"].as_u64() == Some(id)))
                .context("모션 스터디를 찾을 수 없습니다.")?;
            tracks = serde_json::from_value(study["keys"].take())?;
        }
        self.choose(Tool::Select);
        self.panel = Panel::Motion;
        self.selected.clear();
        self.timeline = Timeline {
            id,
            tracks,
            ..Default::default()
        };
        let (name, steps) = self
            .study()
            .map_or((String::new(), 60), |m| (m.1.clone(), m.2));
        self.fields.insert("study.name".into(), name);
        self.fields.insert("study.steps".into(), steps.to_string());
        self.invalidate(false);
        Ok(())
    }

    pub(super) fn motion_controls(&self, side: &mut Vec<C>) {
        side.push(C::section("모션 스터디"));
        for (id, name, _) in &self.model.studies {
            side.push(C::choice(
                format!("study:{id}"),
                name,
                Some(*id) == self.timeline.id,
            ));
        }
        side.push(C::button("study.new", "새 모션 스터디"));
        if let Some((_, _, last)) = self.study() {
            side.extend([
                C::section(format!("재생 · {} / {last}", self.timeline.frame)),
                C::field(
                    "study.frame",
                    "프레임",
                    self.fields
                        .get("study.frame")
                        .cloned()
                        .unwrap_or_else(|| self.timeline.frame.to_string()),
                ),
                C::button("study.show", "프레임 미리보기"),
                C::button("study.apply", "이 위치를 설계에 적용"),
                C::button("study.reset", "미리보기 닫기"),
            ]);
            let pose = self.preview.as_ref().unwrap_or(&self.model);
            for track in &self.timeline.tracks {
                if let Some(j) = pose.joints.iter().find(|j| j.id == track.joint)
                    && let Some((axis, v)) = j.axes.get(track.index)
                {
                    side.push(C::note(format!("{} · {axis} {}", j.name, mm(*v))));
                }
            }
        }
        side.extend([
            C::section("키프레임 편집"),
            C::field("study.name", "이름", self.field("study.name")),
            C::field("study.steps", "마지막 프레임", self.field("study.steps")),
            C::note("프레임=값을 쉼표로 구분해 입력하세요. 각도는 °, 거리는 mm입니다."),
            C::note("예시  0=0, 30=90, 60=0"),
            C::choice(
                "study.ease",
                "변경한 축에 가감속 적용",
                self.field("study.ease") == "true",
            ),
        ]);
        for j in &self.model.joints {
            for (i, (axis, _)) in j.axes.iter().enumerate() {
                let key = format!("track:{}:{i}", j.id);
                let track = self
                    .timeline
                    .tracks
                    .iter()
                    .find(|t| t.joint == j.id && t.index == i);
                if track.is_some_and(|t| !t.expressions.is_empty() || !t.curves.is_empty()) {
                    side.push(C::note(
                        "이 축을 편집하면 수식이 숫자 키프레임으로 바뀝니다.",
                    ));
                }
                let text = self
                    .fields
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| track.map(Track::text).unwrap_or_default());
                side.push(C::field(key, format!("{} · {axis}", j.name), text));
            }
        }
        side.push(C::button("study.save", "키프레임 저장"));
        if self.study().is_some() {
            side.push(C::button("study.delete", "모션 스터디 삭제"));
        }
    }

    fn save_study(&mut self) -> Result<()> {
        let steps = self
            .field("study.steps")
            .parse::<u32>()
            .ok()
            .filter(|n| (1..=100000).contains(n))
            .context("마지막 프레임을 1~100000으로 지정하세요.")?;
        let mut tracks = self.timeline.tracks.clone();
        for j in &self.model.joints {
            for i in 0..j.axes.len() {
                let Some(text) = self.fields.get(&format!("track:{}:{i}", j.id)) else {
                    continue;
                };
                let prior = tracks.iter().position(|t| t.joint == j.id && t.index == i);
                if let Some(n) = prior {
                    if tracks[n].text() == *text {
                        continue;
                    }
                    tracks.remove(n);
                }
                if !text.trim().is_empty() {
                    tracks.push(Track::parse(
                        text,
                        steps,
                        j.id,
                        i,
                        self.field("study.ease") == "true",
                    )?);
                }
            }
        }
        ensure!(!tracks.is_empty(), "움직일 축에 키프레임을 입력하세요.");
        ensure!(
            tracks
                .iter()
                .flat_map(|t| &t.points)
                .all(|p| p[0] <= f64::from(steps)),
            "마지막 프레임 뒤에 키프레임이 있습니다."
        );
        let mut params = json!({"steps":steps,"keys":tracks});
        if !self.field("study.name").is_empty() {
            params["name"] = json!(self.field("study.name"));
        }
        if let Some(id) = self.timeline.id {
            params["study"] = json!(id);
        }
        self.change("motion.study", params)?;
        let id = self
            .timeline
            .id
            .or_else(|| self.model.studies.last().map(|m| m.0));
        self.show_motion(id)
    }

    fn show_frame(&mut self, frame: u32, apply: bool) -> Result<()> {
        let &(id, _, last) = self.study().context("모션 스터디를 선택하세요.")?;
        ensure!(frame <= last, "마지막 프레임을 확인하세요.");
        let params = json!({"study":id,"step":frame});
        if apply {
            self.change("motion.play", params)?;
        } else {
            self.preview = Some(self.kernel.preview("motion.play", params)?);
            self.invalidate(false);
        }
        self.timeline.frame = frame;
        self.fields.remove("study.frame");
        Ok(())
    }

    pub(super) fn motion_action(&mut self, action: &str) -> Result<()> {
        if action == "study.new" {
            return self.show_motion(None);
        }
        if let Some(id) = action.strip_prefix("study:") {
            return self.show_motion(Some(id.parse()?));
        }
        let running = std::mem::take(&mut self.timeline.running);
        if action == "study.save" {
            return self.save_study();
        }
        if action == "study.ease" {
            let enabled = self.field(action) != "true";
            self.fields.insert(action.into(), enabled.to_string());
            return Ok(());
        }
        let &(id, _, last) = self.study().context("모션 스터디를 선택하세요.")?;
        let frame = self.timeline.frame;
        match action {
            "study.delete" => {
                self.change("motion.delete", json!({"study":id}))?;
                self.show_motion(None)?;
            }
            "study.first" => self.show_frame(0, false)?,
            "study.last" => self.show_frame(last, false)?,
            "study.prev" => self.show_frame(frame.saturating_sub(1), false)?,
            "study.next" => self.show_frame((frame + 1).min(last), false)?,
            "study.play" if !running => {
                self.show_frame(if frame >= last { 0 } else { frame }, false)?;
                self.timeline.running = true;
            }
            "study.play" => {}
            "study.reset" => self.dismiss_preview(),
            "study.show" | "study.apply" => {
                let target = if self.fields.contains_key("study.frame") {
                    self.field("study.frame")
                        .parse()
                        .context("프레임 번호를 입력하세요.")?
                } else {
                    frame
                };
                self.show_frame(target, action == "study.apply")?;
            }
            _ => bail!("지원하지 않는 모션 명령입니다."),
        }
        Ok(())
    }

    pub(super) fn advance_motion(&mut self) -> Result<()> {
        self.timeline.running = false;
        let last = self.study().context("모션 스터디를 선택하세요.")?.2;
        let next = (self.timeline.frame + 1).min(last);
        self.show_frame(next, false)?;
        self.timeline.running = next < last;
        Ok(())
    }

    fn timeline_bounds(&self) -> Option<(f32, f32, f32, u32)> {
        let size = self.camera.size;
        if self.panel != Panel::Motion || size.w < 260. || size.h < 130. {
            return None;
        }
        Some((24., size.w - 48., size.h - 76., self.study()?.2.max(1)))
    }

    pub(super) fn draw_timeline(&self, scene: &mut Scene) {
        let Some((x, w, y, last)) = self.timeline_bounds() else {
            return;
        };
        scene.rect([x - 10., y - 17., w + 20., 34.], 0x101c2b);
        scene.line([x, y], [x + w, y], 2., 0x647e93);
        for track in &self.timeline.tracks {
            for [t, _] in track.points.iter().take(1000) {
                if (0.0..=f64::from(last)).contains(t) {
                    scene.circle([x + w * (*t as f32 / last as f32), y], 3., render::GOLD);
                }
            }
        }
        let head = x + w * self.timeline.frame as f32 / last as f32;
        scene.line([head, y - 12.], [head, y + 12.], 2.5, render::ACCENT);
        scene.circle([head, y], 5., render::ACCENT);
    }

    pub(super) fn scrub(&mut self, p: Pointer) -> Result<bool> {
        let Some((x, w, y, last)) = self.timeline_bounds() else {
            return Ok(false);
        };
        if p.phase == Phase::Down {
            self.timeline.dragging = p.button == Button::Left && (p.at[1] - y).abs() <= 17.;
        }
        if !self.timeline.dragging {
            return Ok(false);
        }
        self.timeline.running = false;
        if p.phase == Phase::Up {
            self.timeline.dragging = false;
        }
        let frame = (((p.at[0] - x) / w).clamp(0., 1.) * last as f32).round() as u32;
        if frame != self.timeline.frame || self.preview.is_none() {
            self.show_frame(frame, false)?;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_are_bounded_ordered_and_use_display_units() {
        let t = Track::parse("0=0, 5=-25, 10=10", 10, 3, 1, true).unwrap();
        assert_eq!(t.easings.len(), 2);
        assert_eq!(t.text(), "0=0, 5=-25, 10=10");
        let a = Track::parse("0=29.999999999999996", 10, 3, 1, false).unwrap();
        assert_eq!(a.text(), "0=30");
        for input in ["5=NaN", "0=0, 0=10", "6=0, 5=1", "11=2", "1=3.2,"] {
            assert!(Track::parse(input, 10, 3, 1, false).is_err());
        }
    }
}

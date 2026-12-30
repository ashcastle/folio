//! A clipboard belongs to the tab's SolidCraft session. Only its description
//! leaves the tab. Never interpret text from the system clipboard as commands.
use super::*;

pub(super) struct Clip {
    label: String,
    content: Content,
}

enum Content {
    Sketch,
    Feature,
    Bodies(Vec<String>, bool),
}

impl Solid {
    pub(super) fn copy_selection(&mut self, cut: bool) -> Result<Option<String>> {
        let (content, label) = if self.model.active.is_some() {
            let params = json!({"entities":self.entities()?});
            let label = format!("3D 스케치 · 항목 {}개", self.selected.len());
            self.change(if cut { "sketch.cut" } else { "sketch.copy" }, params)?;
            (Content::Sketch, label)
        } else if self.panel == Panel::Tree {
            ensure!(!cut, "이력에서는 피처를 복사할 수 있습니다.");
            let f = self
                .feature
                .and_then(|id| self.model.feature(id))
                .context("피처를 선택하세요.")?;
            let label = format!("3D 피처 · {}", f.name);
            self.change("timeline.copy", json!({"features":[f.id]}))?;
            (Content::Feature, label)
        } else {
            let names = self.bodies();
            ensure!(!names.is_empty(), "복사할 바디를 선택하세요.");
            let label = format!("3D 바디 · {}", names.join(", "));
            (
                Content::Bodies(names.into_iter().map(str::to_owned).collect(), cut),
                label,
            )
        };
        self.status = if matches!(content, Content::Bodies(_, true)) {
            "붙여넣은 뒤 위치를 정하고 적용하면 바디가 이동합니다.".into()
        } else {
            format!("{label} · 이 설계에 붙여넣을 수 있습니다.")
        };
        self.clipboard = Some(Clip {
            label: label.clone(),
            content,
        });
        Ok(Some(label))
    }

    pub(super) fn paste_selection(&mut self, text: &str) -> Result<()> {
        let clip = self
            .clipboard
            .as_ref()
            .filter(|item| item.label == text)
            .context("이 설계에서 복사한 항목만 붙여넣을 수 있습니다.")?;
        match &clip.content {
            Content::Sketch => {
                let sk = self
                    .model
                    .active_sketch()
                    .context("붙여넣을 스케치를 편집하세요.")?;
                let mut seen: std::collections::HashSet<_> = sk
                    .lines
                    .iter()
                    .map(|line| line.0.clone())
                    .chain(sk.points.iter().map(|p| p.0.clone()))
                    .collect();
                self.change("sketch.paste", json!({}))?;
                self.choose(Tool::Select);
                self.selected.clear();
                if let Some(sk) = self.model.active_sketch() {
                    for (id, _, _) in &sk.lines {
                        if !id.is_empty() && seen.insert(id.clone()) {
                            self.selected.push(Selection::Curve(id.clone()));
                        }
                    }
                    if self.selected.is_empty() {
                        self.selected.extend(
                            sk.points
                                .iter()
                                .filter(|(id, _)| !seen.contains(id))
                                .map(|(id, _)| Selection::Point(id.clone())),
                        );
                    }
                }
            }
            Content::Feature => {
                ensure!(
                    self.model.active.is_none(),
                    "스케치를 완료한 뒤 피처를 붙여넣으세요."
                );
                self.change("timeline.paste", json!({"translate":[10,10,0]}))?;
                self.choose(Tool::Select);
                self.selected.clear();
                self.feature = self.model.features.last().map(|f| f.id);
                self.fit();
            }
            Content::Bodies(names, cut) => {
                ensure!(
                    self.model.active.is_none(),
                    "스케치를 완료한 뒤 바디를 붙여넣으세요."
                );
                ensure!(
                    names.iter().all(|name| self.model.body(name).is_some()),
                    "원본 바디가 변경되었습니다. 다시 복사하세요."
                );
                self.selected = names.iter().cloned().map(Selection::Body).collect();
                // Let the user position an exact native body copy. Cutting
                // takes effect only upon Apply, preserving one-step Undo.
                let copy = !cut;
                self.choose(Tool::Move);
                self.copy = copy;
                self.action("preview")?;
            }
        }
        self.invalidate(false);
        Ok(())
    }
}

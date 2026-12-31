//! Temporary binary selection channel. Its history and preview never enter
//! the document, dirty flag, layered files, or flattened exports.
use super::*;

pub(super) struct QuickMask {
    previous: Tool,
    pub edits: Journal<Stencil>,
}

impl QuickMask {
    fn checkpoint(&mut self) {
        // Undo stores only the one-bit plane, never the RGBA preview.
        self.edits.state.overlay = None;
        self.edits.begin(self.edits.state.cost());
    }

    pub fn paint(&mut self, a: Point, b: Point, radius: f32, add: bool, first: bool) {
        if first {
            self.checkpoint();
        }
        self.edits.state.overlay = None;
        self.edits.state.stroke(a, b, radius, add);
    }
}

impl Photo {
    pub(super) fn start_quick(&mut self) {
        let paper = &self.journal.state;
        self.quick = Some(Box::new(QuickMask {
            previous: self.tool,
            edits: Journal::new(Stencil::canvas(
                paper.width,
                paper.height,
                self.selection,
                self.stencil.as_ref(),
            )),
        }));
        self.tool = Tool::Brush;
        self.focus_text = false;
    }

    fn finish_quick(&mut self, apply: bool) -> Result<()> {
        let Some(mut quick) = self.quick.take() else {
            return Ok(());
        };
        if apply && quick.edits.revision != 0 {
            let Some(bounds) = quick.edits.state.extent() else {
                self.quick = Some(quick);
                bail!("선택 영역이 비어 있습니다. 지우개로 선택할 부분을 표시하세요.");
            };
            quick.edits.state.overlay = None;
            self.stencil = Some(quick.edits.state);
            self.selection = Some(bounds);
        }
        self.tool = quick.previous;
        Ok(())
    }

    pub(super) fn quick_event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Undo | Event::Redo => {
                self.drag = None;
                if let Some(quick) = &mut self.quick {
                    quick.edits.state.overlay = None;
                    quick.edits.restore(matches!(event, Event::Redo));
                }
            }
            Event::Action(id) => {
                self.drag = None;
                match id.as_str() {
                    "quick-mask" => self.finish_quick(true)?,
                    "quick-cancel" => self.finish_quick(false)?,
                    "quick-invert" => {
                        if let Some(quick) = &mut self.quick {
                            quick.checkpoint();
                            quick.edits.state.invert();
                        }
                    }
                    "brush" => self.tool = Tool::Brush,
                    "erase" => self.tool = Tool::Erase,
                    "pan" => self.tool = Tool::Pan,
                    "fit" | "actual" => self.action(&id)?,
                    _ => bail!("먼저 빠른 마스크를 적용하거나 취소하세요."),
                }
            }
            Event::Value(id, value) if id == "brush.radius" => self.brush.set(&id, &value)?,
            Event::Value(..) | Event::Files(..) => {
                bail!("먼저 빠른 마스크를 적용하거나 취소하세요.")
            }
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) if !k.ctrl && !k.alt => {
                let command = match k.key.as_str() {
                    "q" | "enter" => "quick-mask",
                    "escape" => "quick-cancel",
                    "b" => "brush",
                    "e" => "erase",
                    "h" => "pan",
                    "0" => "fit",
                    "[" | "]" => {
                        let factor = if k.key == "[" { 1. / 1.2 } else { 1.2 };
                        self.brush.radius = (self.brush.radius * factor).clamp(1., 512.);
                        return Ok(());
                    }
                    _ => return Ok(()),
                };
                self.quick_event(Event::Action(command.into()))?;
            }
            Event::Visible(false) => {
                self.drag = None;
                self.preview = None;
                if let Some(quick) = &mut self.quick {
                    quick.edits.state.overlay = None;
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn quick_controls(&self, view: &mut View) {
        view.toolbar.extend([
            Control::panel("quick-mask", "선택 적용", true),
            Control::button("quick-cancel", "취소"),
            Control::choice("brush", "선택에서 빼기", self.tool == Tool::Brush),
            Control::choice("erase", "선택에 더하기", self.tool == Tool::Erase),
            Control::button("quick-invert", "선택 반전"),
            Control::choice("pan", "손 도구", self.tool == Tool::Pan),
            Control::button("fit", "화면 맞춤"),
            Control::button("actual", "100%"),
        ]);
        view.side.extend([
            Control::section("빠른 마스크"),
            Control::note("빨간 부분은 선택에서 제외됩니다. 브러시로 빼고 지우개로 더하세요."),
            Control::field("brush.radius", "반경 px", self.brush.radius.round()),
            Control::note("빈 영역부터 그리려면 선택을 반전하고 지우개로 칠하세요."),
        ]);
        view.status = format!(
            "빠른 마스크 · 반경 {:.0}px · [ ] 크기 · B 빼기 · E 더하기 · Q 적용 · Esc 취소",
            self.brush.radius
        );
    }
}

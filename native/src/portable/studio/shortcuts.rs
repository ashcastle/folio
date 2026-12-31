//! Command history is shared by tabs for the same tool. A recording and a
//! running sequence always belong to one tab. Only built-in IDs go to disk.
use super::*;
use personal::Personal;
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    rc::Weak,
};

type Shared = Rc<RefCell<Personal>>;
thread_local! {
    static SETTINGS: RefCell<HashMap<&'static str,Weak<RefCell<Personal>>>> = RefCell::new(HashMap::new());
}
pub(super) struct Shortcuts {
    tool: &'static str,
    flush: Option<Task<()>>,
    pub(super) prefs: Shared,
    pub(super) recording: Option<Vec<String>>,
    pub(super) skipped: bool,
    pending: VecDeque<(u64, String)>,
    playback: Option<(u64, std::vec::IntoIter<String>)>,
}

pub(super) fn fixed(tool: &str, key: &str) -> bool {
    personal::valid_key(key) && icons::fixed(tool, key)
}

fn recordable(tool: &str, control: &Control) -> bool {
    // No free text, user-defined objects, file requests, clipboard,
    // recording devices, asynchronous jobs, or live presentation controls.
    let Control::Button {
        id, panel: false, ..
    } = control
    else {
        return false;
    };
    fixed(tool, id)
        && ![
            "clipboard.",
            "show.",
            "batch-",
            "bake",
            "record",
            "study.",
            "export.",
            "import.",
        ]
        .iter()
        .any(|prefix| id.starts_with(prefix))
        && !matches!(
            id.as_str(),
            "loop"
                | "play"
                | "record-stop"
                | "block.discard"
                | "version-save"
                | "seal-remove"
                | "import"
                | "export"
                | "output"
                | "print"
                | "show"
        )
        && !(tool == "deck" && matches!(id.as_str(), "next" | "prev" | "stop"))
}

pub(super) fn find<'a>(view: &'a api::View, key: &str) -> Option<&'a Control> {
    view.toolbar
        .iter()
        .chain(&view.side)
        .find(|c| matches!(c, Control::Button{id,..} if id==key))
}

impl Shortcuts {
    pub(super) fn open(tool: &'static str) -> Self {
        let prefs = SETTINGS.with_borrow_mut(|all| {
            let item = all.entry(tool).or_default();
            item.upgrade().unwrap_or_else(|| {
                let value = Rc::new(RefCell::new(Personal::read(tool)));
                *item = Rc::downgrade(&value);
                value
            })
        });
        Self {
            tool,
            prefs,
            flush: None,
            recording: None,
            skipped: false,
            pending: VecDeque::new(),
            playback: None,
        }
    }
    pub(super) fn stop(&mut self) -> bool {
        self.playback.take().is_some()
    }
    pub(super) fn reset(&mut self, start: bool) {
        self.pending.clear();
        self.playback = None;
        self.recording = start.then(Vec::new);
        self.skipped = false;
    }
    pub(super) fn waiting(&self) -> bool {
        !self.pending.is_empty()
    }

    fn note(&mut self, tool: &str, control: &Control, serial: u64) {
        let Some(steps) = &self.recording else { return };
        self.skipped = true;
        if steps.len() + self.pending.len() < 32
            && recordable(tool, control)
            && let Control::Button { id, .. } = control
        {
            self.skipped = false;
            self.pending.push_back((serial, id.clone()));
        }
    }
    fn acknowledge(&mut self, processed: u64, failed: bool) {
        while self
            .pending
            .front()
            .is_some_and(|(serial, _)| *serial <= processed)
        {
            let (_, id) = self.pending.pop_front().unwrap();
            if failed {
                self.skipped = true
            } else if let Some(steps) = &mut self.recording {
                steps.push(id)
            }
        }
    }
}

impl Drop for Shortcuts {
    fn drop(&mut self) {
        // Closing a tab before the idle timer fires still preserves the last command.
        if self.flush.is_some() {
            let _ = self.prefs.borrow().save(self.tool);
        }
    }
}

impl Pane {
    pub(super) fn persist_commands(&mut self) {
        self.shortcuts.flush = None;
        if self.shortcuts.prefs.borrow().save(self.id).is_err() {
            self.error = Some(tr("명령 설정을 저장하지 못했습니다. 이번에만 적용됩니다.").into());
        }
    }

    pub(super) fn note_activation(&mut self, control: &Control, cx: &mut Context<Self>) {
        let Some(frame) = self.frame.as_ref() else {
            return;
        };
        if let Control::Button { id, .. } = control
            && fixed(self.id, id)
            && find(&frame.view, id).is_some()
            && self.shortcuts.prefs.borrow().recent.first() != Some(id)
        {
            self.shortcuts.prefs.borrow_mut().used(id);
            // Skip disk I/O on the button's critical path. Dropping the
            // previous task coalesces bursts of commands into a single write.
            self.shortcuts.flush = Some(cx.spawn(async move |pane, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(900))
                    .await;
                let _ = pane.update(cx, |p, cx| {
                    p.persist_commands();
                    if p.error.is_some() {
                        cx.notify();
                    }
                });
            }));
        }
        if self.shortcuts.recording.is_some() {
            self.shortcuts.note(self.id, control, self.submitted + 1);
            cx.notify();
        }
    }

    // Never enqueue more than one step. Wait for its new controls, check the
    // serial and stop on any error, changed input, focus request, or tab switch.
    pub(super) fn play_steps(
        &mut self,
        mut steps: std::vec::IntoIter<String>,
        cx: &mut Context<Self>,
    ) {
        let Some(key) = steps.next() else { return };
        if !self.visible
            || self.failed
            || self.pending()
            || self.field.is_some()
            || self.shortcuts.recording.is_some()
            || !self
                .frame
                .as_ref()
                .and_then(|f| find(&f.view, &key))
                .is_some_and(|c| recordable(self.id, c))
        {
            self.error = Some(format!(
                "{} · {key}",
                tr("여기서 실행할 수 없어 작업 순서를 멈췄습니다.")
            ));
            cx.notify();
            return;
        }
        self.input(Event::Action(key), cx);
        if !self.failed && steps.len() > 0 {
            self.shortcuts.playback = Some((self.submitted, steps));
        }
        cx.notify();
    }
    pub(super) fn finish_step(&mut self, failed: bool, _w: &mut Window, cx: &mut Context<Self>) {
        self.shortcuts.acknowledge(self.processed, failed);
        if let Some((serial, _)) = &self.shortcuts.playback
            && *serial <= self.processed
        {
            let (serial, steps) = self.shortcuts.playback.take().unwrap();
            if !failed && serial == self.processed && self.commands.is_none() {
                self.play_steps(steps, cx);
            }
        }
    }

    pub(super) fn shortcuts_bar(
        &self,
        mut bar: Stateful<Div>,
        width: f32,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        if self.shortcuts.playback.is_some() {
            return bar.child(
                chip("stop-sequence")
                    .flex_none()
                    .child(icons::app("end-steps", 16.))
                    .tooltip(icons::hint(tr("실행 중지  Esc")))
                    .on_click(cx.listener(|p, _, _, cx| {
                        p.shortcuts.stop();
                        cx.notify();
                    })),
            );
        }
        if let Some(steps) = &self.shortcuts.recording {
            let name = if self.shortcuts.skipped {
                tr("기록 제외")
            } else {
                tr("기록 중")
            };
            return bar.child(
                chip("recording")
                    .flex_none()
                    .gap(px(5.))
                    .px(px(5.))
                    .bg(rgb(0xffe9e3))
                    .text_color(rgb(0xa62c13))
                    .child(icons::app("end-steps", 15.))
                    .child(if width > 850. {
                        format!("{name} · {}", steps.len())
                    } else {
                        steps.len().to_string()
                    })
                    .tooltip(icons::hint(tr("기록 마치기")))
                    .on_click(cx.listener(|p, _, w, cx| p.end_recording(w, cx))),
            );
        }
        let limit = if width >= 1460. {
            7
        } else if width >= 1060. {
            3
        } else {
            0
        };
        let Some(frame) = &self.frame else { return bar };
        for (i, key) in self
            .shortcuts
            .prefs
            .borrow()
            .favorites
            .iter()
            .filter(|k| fixed(self.id, k))
            .filter(|k| find(&frame.view, k).is_some())
            .take(limit)
            .enumerate()
        {
            let Some(control @ Control::Button { label, .. }) = find(&frame.view, key) else {
                continue;
            };
            let icon =
                icons::action(self.id, control, 18.).unwrap_or_else(|| icons::app("favorite", 16.));
            let caption = language::control(key, label).to_owned();
            let key = key.clone();
            let b = chip(("pinned", i))
                .flex_none()
                .px(px(5.))
                .bg(rgb(0xe8f1ff))
                .child(icon)
                .tooltip(icons::hint(caption));
            #[cfg(feature = "visual-tests")]
            let b = super::super::qa::interactions::target(b, &format!("pinned-{i}"));
            bar = bar.child(b.on_click(cx.listener(move |p, _, w, cx| {
                if let Some(c) = p.frame.as_ref().and_then(|f| find(&f.view, &key)).cloned() {
                    p.activate(c, w, cx)
                }
            })));
        }
        bar
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_successful_fixed_local_buttons_become_steps() {
        let mut s = Shortcuts::open("solid");
        s.reset(true);
        for id in ["box", "fit", "cylinder"] {
            s.note(
                "solid",
                &Control::button(id, id),
                s.pending.len() as u64 + 1,
            );
        }
        assert!(s.waiting());
        s.acknowledge(2, false);
        s.acknowledge(3, true);
        assert_eq!(s.recording.take().unwrap(), ["box", "fit"]);
        for (tool, key) in [
            ("sound", "record"),
            ("film", "play"),
            ("photo", "layer.2"),
            ("pdf", "clipboard.copy"),
            ("pdf", "seal-remove"),
            ("film", "asset-1"),
            ("grid", "clipboard.paste-values"),
            ("light", "version-save"),
            ("deck", "show.rehearse"),
            ("material", "remove.param.name"),
            ("solid", "param.delete:secret"),
            ("batch", "batch-run"),
            ("texture", "bake"),
        ] {
            assert!(!recordable(tool, &Control::button(key, "Private")));
        }
        assert!(!recordable(
            "solid",
            &Control::field("box", "box", "secret")
        ));
        assert!(!recordable("solid", &Control::panel("box", "box", false)));
        assert!(!recordable("solid", &Control::files("box", "box", true)));
    }
    #[test]
    fn recording_is_per_tab_and_pins_are_per_tool() {
        let a = Shortcuts::open("solid");
        let mut b = Shortcuts::open("solid");
        let c = Shortcuts::open("word");
        b.reset(true);
        assert!(Rc::ptr_eq(&a.prefs, &b.prefs));
        assert!(!Rc::ptr_eq(&a.prefs, &c.prefs));
        assert!(a.recording.is_none());
        b.note("solid", &Control::button("box", "box"), 5);
        b.reset(true);
        b.acknowledge(5, false);
        assert!(b.recording.take().unwrap().is_empty());
    }
}

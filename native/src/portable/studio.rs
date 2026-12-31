//! A GPUI tab shared by the modeling, graphics, media and office tools.
mod canvas;
mod commands;
mod input;
mod personal;
mod shortcuts;
use super::{Command, Document, Editor, Kind, home, icons, language, tr};
use crate::studio::{
    api::{self, Control, Event},
    exchange::{self, CopyTo},
    worker::{self, Frame, Request, Source},
};
use anyhow::Result;
use gpui::{
    Bounds, ClickEvent, Context, Div, Entity, EventEmitter, FocusHandle, FontWeight, KeyDownEvent,
    ListAlignment, ListState, PathPromptOptions, Pixels, Stateful, Subscription, Task, Window, div,
    list, prelude::*, px, rgb,
};
use std::{
    cell::Cell,
    path::{Path, PathBuf},
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

pub(super) enum Signal {
    Refresh,
    CancelOpen,
    Opened(Option<PathBuf>),
    Command(Command),
    Export(String, String),
    Saved(Result<PathBuf, String>),
    Failed(String),
}
struct Field {
    id: String,
    initial: String,
    input: Entity<Editor>,
    _blur: Subscription,
}

pub(super) struct Pane {
    pub id: &'static str,
    pub focus: FocusHandle,
    pub file: Option<PathBuf>,
    pub target: Option<PathBuf>,
    failed_source: Option<PathBuf>,
    pub ext: &'static str,
    pub dirty: bool,
    pub export_warning: Option<&'static str>,
    pub failed: bool,
    pub ready: bool,
    pub(super) progress: Option<f32>,
    pub title: String,
    pub summary: String,
    pub frame: Option<Arc<Frame>>,
    pub send: worker::Sender,
    opening: Option<worker::Replies>,
    undo: bool,
    redo: bool,
    pub(super) error: Option<String>,
    field: Option<Field>,
    commands: Option<commands::Search>,
    shortcuts: shortcuts::Shortcuts,
    caret: Option<api::Rect>,
    composition: input::Composition,
    geometry: Rc<Cell<(Bounds<Pixels>, f32)>>,
    pressed: api::Button,
    last: Option<api::Point>,
    pub(super) inspector: bool,
    pub(super) toolbar_scroll: gpui::ScrollHandle,
    pub(super) properties: ListState,
    visible: bool,
    tick: Option<Task<()>>,
    notice: Option<Task<()>>,
    processing: bool,
    submitted: u64,
    processed: u64,
    opened: Instant,
}

impl EventEmitter<Signal> for Pane {}

fn inspector_width(width: f32) -> f32 {
    (width * 0.21).clamp(215., 272.).round()
}

impl Pane {
    pub(super) fn language_changed(&mut self, cx: &mut Context<Self>) {
        self.commands = None;
        // Labels can change width and property rows can wrap after a switch.
        let top = self.properties.logical_scroll_top();
        self.properties
            .reset_with_uniform_height(self.properties.item_count(), px(34.));
        if self.properties.item_count() != 0 {
            self.properties.scroll_to(top);
        }
        cx.notify();
    }
    pub fn open(
        id: &'static str,
        source: Source,
        number: usize,
        w: &mut Window,
        cx: &mut gpui::App,
    ) -> Result<Entity<Self>> {
        let screen = w.viewport_size();
        let width = f32::from(screen.width);
        // Tabs, header, one toolbar row and status. The canvas still sends
        // its exact size after layout (e.g. if a narrow toolbar wraps).
        let size = api::Size {
            w: (width - inspector_width(width)).max(320.),
            h: (f32::from(screen.height) - (37. + 28. + 39. + 59. + 26.)).max(180.),
            scale: w.scale_factor(),
        };
        let (file, title) = match &source {
            Source::File(path) => (Some(path.clone()), name(path)),
            #[cfg(not(target_os = "macos"))]
            Source::Legacy(file) => (Some(file.path().to_owned()), name(file.path())),
            Source::New => (None, format!("{} {number}", home::title(id))),
            Source::Copy(_) => (None, format!("{} 사본 {number}", home::title(id))),
            Source::Recovery(draft) => (
                None,
                format!("복구본 {}", draft.name.trim_start_matches("복구본 ")),
            ),
        };
        let recovering = matches!(&source, Source::Recovery(_) | Source::Copy(_));
        let (send, recv) = worker::start(id, source, size)?;
        let opening = Some(recv.clone());
        Ok(cx.new(|cx: &mut Context<Self>| {
            cx.on_release_in(w, |pane, w, _| pane.release_images(None, w))
                .detach();
            cx.spawn_in(w, async move |pane, cx| {
                while let Ok(reply) = recv.recv().await {
                    let result = pane.update_in(cx, |pane, w, cx| match reply {
                        Ok(worker::Reply::Changed(state)) => pane.receive(state, w, cx),
                        Ok(worker::Reply::Progress(status, progress)) => {
                            if status != pane.summary {
                                pane.summary = status;
                                pane.progress = progress;
                                cx.emit(Signal::Refresh);
                                cx.notify();
                            }
                        }
                        Ok(worker::Reply::Preview(frame, progress)) => {
                            let first = pane.frame.is_none();
                            pane.progress = progress;
                            pane.show_frame(frame, w);
                            if first
                                && (cfg!(feature = "visual-tests")
                                    || std::env::var_os("FOLIO_PROFILE").is_some())
                            {
                                eprintln!(
                                    "Folio {} GPUI preview prepared in {:?}.",
                                    pane.id,
                                    pane.opened.elapsed()
                                );
                            }
                            cx.emit(Signal::Refresh);
                            cx.notify();
                        }
                        Err(e) => pane.fail(format!("{e:#}"), cx),
                    });
                    if result.is_err() {
                        break;
                    }
                }
            })
            .detach();
            Self {
                id,
                focus: cx.focus_handle(),
                file,
                title,
                send,
                opening,
                target: None,
                failed_source: None,
                summary: tr("불러오는 중…").into(),
                ext: "",
                // The only surviving copy must not be discarded by Close
                // while the worker is still reading it.
                dirty: recovering,
                export_warning: None,
                failed: false,
                ready: false,
                progress: None,
                frame: None,
                undo: false,
                redo: false,
                error: None,
                field: None,
                commands: None,
                shortcuts: shortcuts::Shortcuts::open(id),
                caret: None,
                composition: Default::default(),
                geometry: Default::default(),
                pressed: api::Button::None,
                last: None,
                inspector: true,
                toolbar_scroll: gpui::ScrollHandle::new(),
                properties: ListState::new(0, ListAlignment::Top, px(120.)),
                visible: true,
                tick: None,
                notice: None,
                processing: false,
                submitted: 0,
                processed: 0,
                opened: Instant::now(),
            }
        }))
    }
    fn fail(&mut self, message: String, cx: &mut Context<Self>) {
        self.notice = None;
        self.processing = false;
        self.opening = None;
        if !self.ready {
            // A failed tab must not intercept a subsequent open of a repaired file.
            self.failed_source = self.file.take();
            self.dirty = false;
        }
        self.failed = true;
        self.progress = None;
        self.error = Some(message.clone());
        self.summary = tr("작업을 계속할 수 없습니다.").into();
        self.processed = self.submitted;
        self.tick = None;
        cx.emit(Signal::Failed(message));
        cx.notify();
    }
    pub fn accepts_drop(&self, files: &[PathBuf], w: &Window) -> bool {
        self.ready
            && !self.failed
            && self.geometry.get().0.contains(&w.mouse_position())
            && crate::studio::can_import_drop(self.id, files)
    }
    fn release_images(&mut self, next: Option<&Frame>, w: &mut Window) {
        if let Some(frame) = self.frame.take() {
            for (index, image) in frame.images.iter().enumerate() {
                if !next.is_some_and(|f| f.images.iter().any(|i| Arc::ptr_eq(i, image)))
                    && !frame.images[..index].iter().any(|i| Arc::ptr_eq(i, image))
                {
                    let _ = w.drop_image(image.clone());
                }
            }
        }
    }
    fn show_frame(&mut self, frame: Frame, w: &mut Window) {
        // Keep a user's position in long lists, but start a new inspector
        // at its top when the selected tool replaces the previous controls.
        fn section(f: &Frame) -> Option<&str> {
            f.view.side.iter().find_map(|c| match c {
                Control::Section(title) => Some(title.as_str()),
                _ => None,
            })
        }
        // Two different panels can start with the same warning section.
        fn selected_tools(f: &Frame) -> impl Iterator<Item = &str> {
            f.view.toolbar.iter().filter_map(|c| match c {
                Control::Button {
                    id, active: true, ..
                } => Some(id.as_str()),
                _ => None,
            })
        }
        let same_section = self.frame.as_ref().is_some_and(|old| {
            section(old) == section(&frame) && selected_tools(old).eq(selected_tools(&frame))
        });
        let rows = frame.view.side.len();
        if !same_section || self.properties.item_count() != rows {
            let position = self.properties.logical_scroll_top();
            // A button and its gap are about 34 px. GPUI measures visible
            // rows individually, including wrapping notes and text inputs.
            self.properties.reset_with_uniform_height(rows, px(34.));
            if same_section && rows != 0 {
                self.properties.scroll_to(position);
            }
        }
        self.summary = frame.view.status.clone();
        self.release_images(Some(&frame), w);
        self.frame = Some(Arc::new(frame));
    }
    fn receive(&mut self, reply: worker::State, w: &mut Window, cx: &mut Context<Self>) {
        self.opening = None;
        let first = !self.ready;
        let before = (self.dirty, self.pending());
        let failed_step = reply.message.is_some() || reply.focus.is_some();
        self.processed = reply.processed;
        if self.processed >= self.submitted {
            self.notice = None;
            self.processing = false;
        }
        self.caret = reply.caret;
        self.file = reply.file;
        if let Some(file) = &self.file {
            self.title = name(file);
        }
        self.target = reply.target;
        self.ext = reply.extension;
        self.dirty = reply.dirty;
        self.export_warning = reply.export_warning;
        self.undo = reply.undo;
        self.redo = reply.redo;
        self.ready = true;
        self.progress = None;
        if let Some(frame) = reply.frame {
            self.show_frame(frame, w);
        }
        if let Some(text) = reply.clipboard {
            cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
        }
        if self.visible
            && self.commands.is_none()
            && let Some(id) = reply.focus
            && let Some(frame) = &self.frame
            && let Some((index, value)) = frame
                .view
                .side
                .iter()
                .chain(&frame.view.toolbar)
                .enumerate()
                .find_map(|(index, c)| match c {
                    Control::Field {
                        id: field, value, ..
                    } if *field == id => Some((index, value.clone())),
                    _ => None,
                })
        {
            if index < frame.view.side.len() {
                self.inspector = true;
                self.properties.scroll_to_reveal_item(index);
            }
            if let Err(e) = self.edit(id, value, w, cx) {
                self.error = Some(e.to_string());
            }
        }
        if reply.message.is_some() {
            self.error = reply.message;
        }
        if first {
            if cfg!(feature = "visual-tests") || std::env::var_os("FOLIO_PROFILE").is_some() {
                eprintln!(
                    "Folio {} GPUI first frame prepared in {:?}.",
                    self.id,
                    self.opened.elapsed()
                );
            }
            cx.emit(Signal::Opened(self.file.clone()));
        }
        if let Some(result) = reply.saved {
            cx.emit(Signal::Saved(result.map_err(|e| format!("{e:#}"))));
        } else if !first && before != (self.dirty, self.pending()) {
            cx.emit(Signal::Refresh);
        }
        self.finish_step(failed_step, w, cx);
        self.animate(cx);
        cx.notify();
    }
    fn animate(&mut self, cx: &mut Context<Self>) {
        let Some(ms) = self
            .frame
            .as_ref()
            .and_then(|frame| frame.view.repaint_ms)
            .filter(|_| self.visible && !self.failed)
        else {
            self.tick = None;
            return;
        };
        if self.tick.is_none() {
            self.tick = Some(cx.spawn(async move |pane, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(ms.clamp(8, 60000)))
                    .await;
                let _ = pane.update(cx, |pane, cx| {
                    pane.tick = None;
                    if pane.visible {
                        pane.input(Event::Tick, cx);
                    }
                });
            }));
        }
    }
    pub(super) fn simple_source(&self) -> Option<&Path> {
        self.file.as_deref().or(self.failed_source.as_deref())
    }
    pub(super) fn simple_kind(&self) -> Option<Kind> {
        let kind = match self.id {
            "word" => Kind::Word,
            "grid" => Kind::Sheet,
            "deck" => Kind::Slides,
            "hwp" => Kind::Hwpx,
            _ => return None,
        };
        match self.simple_source() {
            Some(path) => Kind::from_path(path)
                .ok()
                .filter(|k| *k == kind || (*k == Kind::Hwp && kind == Kind::Hwpx)),
            None if self.ready && !self.failed => Some(kind),
            _ => None,
        }
    }
    pub(super) fn has_simple_editor(&self) -> bool {
        self.simple_kind().is_some()
    }
    #[cfg(feature = "visual-tests")]
    pub(super) fn searching_commands(&self) -> bool {
        self.commands.is_some()
    }

    pub(super) fn has_clipboard(&self) -> bool {
        matches!(
            self.id,
            "word"
                | "deck"
                | "grid"
                | "pdf"
                | "photo"
                | "hwp"
                | "solid"
                | "film"
                | "ani"
                | "sound"
                | "effect"
        )
    }
    pub(super) fn toggle_inspector(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.commit(w, cx);
        self.inspector = !self.inspector;
        w.focus(&self.focus, cx);
        cx.notify();
    }
    pub(super) fn use_control(
        &mut self,
        control: Control,
        side: bool,
        index: usize,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if side {
            self.inspector = true;
            self.properties.scroll_to_reveal_item(index);
        }
        self.activate(control, w, cx);
        cx.notify();
    }
    /// Snapshot stamp for an explicit text insertion. Reject stale drafts, queued
    /// edits, loading tabs and IME/inspector edits owned by other inputs.
    pub(super) fn writing_target(&self) -> Option<u64> {
        (self.visible
            && self.ready
            && !self.failed
            && !self.pending()
            && self.field.is_none()
            && self.commands.is_none()
            && !self.composition.active())
        .then_some(self.submitted)
    }
    pub fn pending(&self) -> bool {
        !self.failed && (self.submitted > self.processed || (!self.ready && self.dirty))
    }
    pub fn set_visible(&mut self, visible: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.visible == visible {
            return;
        }
        if !visible {
            self.commit(w, cx);
            self.commands = None;
            self.shortcuts.stop();
            self.last = None;
            self.pressed = api::Button::None;
            self.tick = None;
        }
        self.visible = visible;
        self.input(Event::Visible(visible), cx);
        if visible {
            cx.notify();
        }
    }
    pub fn can_cancel_open(&self) -> bool {
        // A recovery tab already owns unsaved work. Only regular file opens
        // may be dismissed before the editor has reported its first revision.
        self.file.is_some() && !self.ready && !self.failed && !self.dirty
    }
    pub fn discard(&mut self) {
        // Let a file open notice cancellation without waiting behind a long
        // model evaluation. An already-open editor still consumes Discard
        // in order to unpublish its recovery copy.
        if let Some(opening) = self.opening.take() {
            opening.close();
        }
        let solid = self
            .file
            .as_deref()
            .filter(|_| self.id == "solid" && self.ready && !self.dirty && !self.failed);
        let _ = self.send.send(Request::discard(solid));
    }
    pub fn input(&mut self, event: Event, cx: &mut Context<Self>) {
        if self.failed || !self.ready && !matches!(event, Event::Visible(_)) {
            return;
        }
        if !matches!(
            &event,
            Event::Tick
                | Event::Pointer(api::Pointer {
                    phase: api::Phase::Move,
                    button: api::Button::None,
                    ..
                })
        ) {
            self.shortcuts.stop();
        }
        let event = match event {
            Event::Action(id)
                if matches!(id.as_str(), "clipboard.paste" | "clipboard.paste-values") =>
            {
                let Some(item) = cx.read_from_clipboard() else {
                    return;
                };
                match item.text().filter(|s| !s.is_empty()) {
                    Some(text) => Event::Value(id, text),
                    None if id == "clipboard.paste" && exchange::accepts_bitmap(self.id) => {
                        if let Some(image) = item.into_entries().find_map(|e| match e {
                            gpui::ClipboardEntry::Image(img) => Some(img),
                            _ => None,
                        }) {
                            self.submitted += 1;
                            if self
                                .send
                                .send(Request::PasteImage(self.submitted, image.bytes))
                                .is_err()
                            {
                                self.fail("도구와 연결이 끊어졌습니다.".into(), cx);
                            }
                        }
                        return;
                    }
                    _ => return,
                }
            }
            other => other,
        };
        let edit = !matches!(
            &event,
            Event::Tick
                | Event::Visible(_)
                | Event::Pointer(api::Pointer {
                    phase: api::Phase::Move | api::Phase::Wheel,
                    button: api::Button::None,
                    ..
                })
        );
        if edit {
            self.submitted += 1;
            if !matches!(&event, Event::Pointer(_)) {
                self.error = None;
            }
            // A cold first command or an expensive feature may outlast the
            // first frame. Show feedback without flashing on fast edits or
            // creating timers for each pen sample and keystroke.
            if self.notice.is_none() && !matches!(event, Event::Pointer(_) | Event::Key(_)) {
                self.notice = Some(cx.spawn(async move |pane, cx| {
                    cx.background_executor()
                        .timer(Duration::from_millis(200))
                        .await;
                    let _ = pane.update(cx, |pane, cx| {
                        if pane.ready && pane.pending() {
                            pane.processing = true;
                            cx.notify();
                        }
                    });
                }));
            }
        }
        if self
            .send
            .send(Request::Input(self.submitted, event))
            .is_err()
        {
            self.fail("도구와 연결이 끊어졌습니다.".into(), cx);
        }
    }
    pub fn commit(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.commit_marked(cx);
        self.submit(false, w, cx);
    }
    fn submit(&mut self, explicit: bool, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(field) = self.field.take() {
            if field.id.ends_with(".password") && !explicit {
                cx.notify();
                return;
            }
            let text = field.input.update(cx, |e, cx| {
                e.commit_composition(w, cx);
                e.take_value()
            });
            if text != field.initial {
                self.input(Event::Value(field.id, text), cx);
            }
            cx.notify();
        }
    }
    #[cfg(target_os = "macos")]
    pub fn editing(&self) -> Option<&Entity<Editor>> {
        self.field
            .as_ref()
            .map(|f| &f.input)
            .or_else(|| self.commands.as_ref().map(|search| &search.input))
    }
    fn edit(
        &mut self,
        id: String,
        value: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        self.commit(w, cx);
        let doc = Document::blank(Kind::Text, 0)?;
        let input = cx.new(|cx| Editor::search_field(doc, cx));
        let value = if id.ends_with(".password") {
            String::new()
        } else {
            value
        };
        input.update(cx, |e, cx| {
            if id.ends_with(".password") {
                e.mask();
            }
            e.focus_query(Some(&value), w, cx)
        });
        let focus = input.read(cx).focus.clone();
        let blur = cx.on_blur(&focus, w, |pane, w, cx| pane.commit(w, cx));
        self.field = Some(Field {
            id,
            initial: value,
            input,
            _blur: blur,
        });
        cx.notify();
        Ok(())
    }
    pub(super) fn key(&mut self, e: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let k = &e.keystroke;
        let key = k.key.as_str();
        if self.commands.is_some() {
            // Text and menu shortcuts belong to the query field while open.
            return;
        }
        if key == "escape" && self.shortcuts.stop() {
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if key == "escape" && self.can_cancel_open() {
            cx.stop_propagation();
            cx.emit(Signal::CancelOpen);
            return;
        }
        if let Some(field) = &self.field {
            if field.input.read(cx).buffer.marked.is_some() {
                return;
            }
            match key {
                "escape" => {
                    self.field = None;
                    cx.notify();
                }
                "enter" => self.submit(true, w, cx),
                _ => return,
            }
            w.focus(&self.focus, cx);
            cx.stop_propagation();
            return;
        }
        let ctrl = k.modifiers.control || k.modifiers.secondary(cx);
        if ctrl
            && matches!(
                key,
                "q" | "w" | "s" | "o" | "n" | "t" | "tab" | "z" | "y" | "p" | "k"
            )
        {
            return;
        }
        if self.caret.is_some()
            && !ctrl
            && (self.composition.active()
                || k.key_char.is_some()
                    && !matches!(key, "enter" | "tab" | "backspace" | "delete" | "escape"))
        {
            // The platform will call the GPUI input handler after key dispatch.
            return;
        }
        if ctrl && matches!(key, "c" | "x" | "v") {
            let action = match key {
                "c" => "clipboard.copy",
                "x" => "clipboard.cut",
                _ => "clipboard.paste",
            };
            self.input(Event::Action(action.into()), cx);
        } else if key == "escape" && self.error.take().is_some() {
            cx.notify();
        } else {
            self.input(
                Event::Key(api::Key {
                    key: key.into(),
                    ctrl,
                    shift: k.modifiers.shift,
                    alt: k.modifiers.alt,
                }),
                cx,
            );
        }
        cx.stop_propagation();
    }

    fn activate(&mut self, control: Control, w: &mut Window, cx: &mut Context<Self>) {
        self.commit(w, cx);
        w.focus(&self.focus, cx);
        self.note_activation(&control, cx);
        match control {
            Control::Button { id, panel, .. } => {
                if panel {
                    self.inspector = true;
                    if self.properties.item_count() > 0 {
                        self.properties.scroll_to_reveal_item(0);
                    }
                    cx.notify();
                }
                self.input(Event::Action(id), cx);
            }
            Control::Field { id, value, .. } => {
                if let Err(e) = self.edit(id, value, w, cx) {
                    self.error = Some(e.to_string());
                    cx.notify();
                }
            }
            Control::Files { id, multiple, .. } => {
                let answer = cx.prompt_for_paths(PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple,
                    prompt: Some(tr("가져오기").into()),
                });
                cx.spawn_in(w, async move |pane, cx| {
                    let picked = answer.await;
                    let _ = pane.update_in(cx, |pane, _, cx| match picked {
                        Ok(Ok(Some(files))) => pane.input(Event::Files(id, files), cx),
                        Ok(Err(e)) => {
                            pane.error = Some(e.to_string());
                            cx.notify();
                        }
                        _ => {}
                    });
                })
                .detach();
            }
            Control::Export { id, ext, .. } => cx.emit(Signal::Export(id, ext)),
            _ => {}
        }
    }
    fn tools(&self, frame: &Frame, width: f32, height: f32, cx: &Context<Self>) -> Div {
        let compact = height < 610. || width < 930.;
        let gap = if compact { 2. } else { 3. };
        let row = if compact { 30. } else { 48. };
        let rows = if height < 530. {
            2.
        } else if height >= 940. {
            4.
        } else {
            3.
        };
        let step = row + gap;
        let scroll = self.toolbar_scroll.clone();
        let more = scroll.max_offset().y > px(0.);
        let mut tools = div()
            .id("studio-toolbar")
            .flex()
            .flex_1()
            .min_w_0()
            .flex_wrap()
            .items_center()
            .gap(px(gap))
            .px(px(if compact { 6. } else { 9. }))
            .max_h(px(rows * step - gap))
            .overflow_y_scroll()
            .track_scroll(&scroll);
        for (index, control) in frame.view.toolbar.iter().enumerate() {
            tools = tools.child(self.action(control, false, index, compact, cx));
        }
        let mut strip = div()
            .relative()
            .py(px(5.))
            .w_full()
            .flex()
            .flex_none()
            .items_center()
            .bg(rgb(0xffffff))
            .border_b_1()
            .border_color(rgb(0xc3d3e9))
            .child(tools);
        if more {
            let mut arrows = div().flex_none().flex().flex_col().gap(px(2.)).mr(px(5.));
            for (key, label, direction) in [
                ("up", "위쪽 도구 보기", 1.),
                ("down", "아래쪽 도구 보기", -1.),
            ] {
                let button = chip(if direction > 0. {
                    "more-tools-up"
                } else {
                    "more-tools-down"
                })
                .px(px(4.))
                .w(px(25.))
                .h(px(27.))
                .bg(rgb(0xe7f0fc))
                .child(icons::app(key, 16.))
                .tooltip(icons::hint(tr(label)));
                #[cfg(feature = "visual-tests")]
                let button = super::qa::interactions::target(
                    button,
                    if direction > 0. {
                        "tools-up"
                    } else {
                        "tools-down"
                    },
                );
                arrows = arrows.child(button.on_click(cx.listener(move |p, _, _, cx| {
                    let mut offset = p.toolbar_scroll.offset();
                    let top = -p.toolbar_scroll.max_offset().y;
                    offset.y = (offset.y + px(step * direction)).clamp(top, px(0.));
                    p.toolbar_scroll.set_offset(offset);
                    cx.stop_propagation();
                    cx.notify();
                })));
            }
            strip = strip.child(arrows);
        }
        // Max scroll is known after layout. Redraw once when overflow starts
        // or ends, without continuously polling the scroll position.
        let pane = cx.weak_entity();
        strip.child(
            gpui::canvas(
                |_, _, _| (),
                move |_, _, _, cx| {
                    if (scroll.max_offset().y > px(0.)) != more {
                        cx.defer(move |cx| {
                            let _ = pane.update(cx, |_, cx| cx.notify());
                        });
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
    }
    fn action(
        &self,
        control: &Control,
        side: bool,
        index: usize,
        compact: bool,
        cx: &Context<Self>,
    ) -> Div {
        let tag = if side {
            "studio-property"
        } else {
            "studio-tool"
        };
        let mut row = div()
            .flex()
            .items_center()
            .flex_none()
            .min_w_0()
            .gap(px(6.))
            .when(side, |d| d.w_full());
        // Panel buttons need a readable name even in a short window.
        // They use an inline icon and label, sharing the other buttons' row.
        let panel = matches!(control, Control::Button { panel: true, .. });
        let intent = control.clone();
        let activate =
            move |pane: &mut Pane, _: &ClickEvent, w: &mut Window, cx: &mut Context<Self>| {
                cx.stop_propagation();
                #[cfg(feature = "visual-tests")]
                if super::qa::interactions::intercepted(side, index) {
                    return;
                }
                pane.activate(intent.clone(), w, cx);
            };
        let mut button = chip((tag, index)).on_click(cx.listener(activate));
        #[cfg(feature = "visual-tests")]
        {
            button = super::qa::interactions::action_target(button, side, index);
        }
        match control {
            Control::Separator => {
                return if side {
                    row.my(px(5.)).h(px(1.)).bg(rgb(0xcddbec))
                } else {
                    row.mx(px(3.)).h(px(17.)).w(px(1.)).bg(rgb(0xc0cfe2))
                };
            }
            Control::Section(title) => {
                return row
                    .mt(px(8.))
                    .mb(px(2.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0x16499b))
                    .child(
                        language::section(
                            self.id,
                            title,
                            self.frame.as_ref().and_then(|f| f.view.side.get(index + 1)),
                        )
                        .to_owned(),
                    );
            }
            Control::Note(note) => {
                return row
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(rgb(0x486181))
                    .child(
                        div()
                            .min_w_0()
                            .whitespace_normal()
                            .when(side, |d| d.w_full())
                            .child(note.clone()),
                    );
            }
            Control::Field { id, label, value } => {
                let label = language::control(id, label);
                row = row.child(
                    div()
                        .max_w(px(112.))
                        .min_w_0()
                        .when(!language::english(), |d| d.truncate())
                        .when(language::english(), |d| d.whitespace_normal())
                        .child(label.to_owned()),
                );
                let col = div()
                    .min_w_0()
                    .rounded(px(4.))
                    .bg(rgb(0xffffff))
                    .when(side, |d| d.flex_1())
                    .when(!side, |d| {
                        d.w(px(match id.as_str() {
                            "zoom" | "format:line-spacing" | "toolbar-size" | "font-size" => 60.,
                            _ => 100.,
                        }))
                    });
                if let Some(field) = self.field.as_ref().filter(|f| &f.id == id) {
                    return row.child(
                        col.h(px(if compact { 30. } else { 35. }))
                            .overflow_hidden()
                            .border_1()
                            .border_color(rgb(0x1e66c1))
                            .child(field.input.clone()),
                    );
                }
                return row.child(
                    col.child(
                        button
                            .w_full()
                            .justify_start()
                            .border_1()
                            .border_color(rgb(0xc6d5e9))
                            .child(div().min_w_0().truncate().child(if value.is_empty() {
                                tr("입력…").into()
                            } else {
                                value.clone()
                            })),
                    ),
                );
            }
            Control::Button { id, label, .. }
            | Control::Files { id, label, .. }
            | Control::Export { id, label, .. } => {
                let label = language::control(id, label);
                let active = matches!(control, Control::Button { active: true, .. });
                let icon = icons::action(
                    self.id,
                    control,
                    if side {
                        17.
                    } else if compact {
                        if panel { 16. } else { 19. }
                    } else {
                        23.
                    },
                );
                let swatch = icons::swatch(control);
                let illustrated = icon.is_some() || swatch.is_some();
                button = button.gap(px(6.)).tooltip(icons::hint(label));
                if active {
                    button = button
                        .bg(rgb(0xd6e9ff))
                        .border_1()
                        .border_color(rgb(0x6597d8))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0x063b82));
                } else if !matches!(control, Control::Button { .. }) {
                    button = button
                        .text_color(rgb(0x124d97))
                        .font_weight(FontWeight::SEMIBOLD);
                }
                if !side && illustrated {
                    button = if compact && panel {
                        button.gap(px(3.)).px(px(5.)).h(px(30.)).text_size(px(12.))
                    } else if compact {
                        button.px(px(3.)).w(px(28.)).h(px(30.))
                    } else {
                        button
                            .flex_col()
                            .gap(px(1.))
                            .min_w(px(44.))
                            .px(px(5.))
                            .h(px(48.))
                            .text_size(px(12.))
                            .line_height(px(16.))
                    };
                }
                if let Some(color) = swatch {
                    button = button.child(
                        div()
                            .flex_none()
                            .size(px(if side || compact { 15. } else { 20. }))
                            .bg(rgb(color))
                            .border_1()
                            .border_color(rgb(0x8496b0))
                            .rounded(px(4.)),
                    );
                } else if let Some(icon) = icon {
                    button = button.child(icon);
                }
                if side || panel || !illustrated || !compact {
                    button = button.child(div().min_w_0().truncate().child(label.to_owned()));
                }
            }
        }
        #[cfg(feature = "visual-tests")]
        if !side
            && let Control::Button { id, .. }
            | Control::Files { id, .. }
            | Control::Export { id, .. } = control
        {
            button = super::qa::interactions::target(button, id);
        }
        row.child(button.when(side, |d| {
            d.w_full().justify_start().when(
                !matches!(control, Control::Button { active: true, .. }),
                |d| d.border_1().border_color(rgb(0xccdbed)),
            )
        }))
    }
}
fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .replace(['\n', '\t', '\r'], " ")
}
fn chip(id: impl Into<gpui::ElementId>) -> Stateful<Div> {
    div()
        .id(id)
        .min_w_0()
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .rounded(px(4.))
        .h(px(29.))
        .px(px(8.))
        .hover(|d| d.bg(rgb(0xdbeafe)).text_color(rgb(0x06387a)))
        .active(|d| d.bg(rgb(0xc5daf8)))
}
impl Render for Pane {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = div()
            .id("studio")
            .relative()
            .capture_key_down(cx.listener(Self::command_key))
            .track_focus(&self.focus)
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .bg(rgb(0xe7eef8))
            .on_key_down(cx.listener(Self::key))
            .on_mouse_move(cx.listener(Self::moved));
        let width = f32::from(w.viewport_size().width);
        let mut header = div()
            .id("studio-actions")
            .overflow_x_scroll()
            .flex()
            .items_center()
            .flex_none()
            .gap(px(3.))
            .px(px(9.))
            .h(px(39.))
            .bg(rgb(0xf5f8fe))
            .border_b_1()
            .border_color(rgb(0xc3d3e9))
            .child(icons::studio(self.id, 24.))
            .child(
                div()
                    .flex_none()
                    .mr(px(5.))
                    .pl(px(4.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0x15458e))
                    .child(tr(home::title(self.id))),
            );
        let live = self.ready && !self.failed;
        for (tag, label, command, enabled) in [
            ("new", "같은 도구로 새 탭", Command::NewTool(self.id), true),
            ("open", "열기…", Command::Open, true),
            ("save", "저장", Command::Save(false), live),
            ("save-as", "다른 이름으로…", Command::Save(true), live),
            (
                "undo",
                "실행 취소",
                Command::History(false),
                live && self.undo,
            ),
            (
                "redo",
                "다시 실행",
                Command::History(true),
                live && self.redo,
            ),
        ] {
            let item = chip(tag)
                .flex_none()
                .px(px(6.))
                .gap(px(5.))
                .tooltip(icons::hint(tr(label)))
                .child(icons::app(tag, 16.))
                .when(width > 870.0 && matches!(tag, "open" | "save"), |b| {
                    b.child(tr(label))
                });
            header = header.child(if enabled {
                item.on_click(
                    cx.listener(move |_, _: &ClickEvent, _, cx| cx.emit(Signal::Command(command))),
                )
            } else {
                item.opacity(0.4).cursor_default()
            });
        }
        if live && super::printing::supports(self.id) {
            for (id, label, command) in [
                ("print-preview", "인쇄 미리 보기", Command::PrintPreview),
                ("print", "인쇄…", Command::Print),
            ] {
                let b = chip(id);
                #[cfg(feature = "visual-tests")]
                let b = super::qa::interactions::target(b, id);
                header = header.child(
                    b.flex_none()
                        .px(px(5.))
                        .tooltip(icons::hint(tr(label)))
                        .child(icons::app(id, 16.))
                        .on_click(
                            cx.listener(move |_, _, _, cx| cx.emit(Signal::Command(command))),
                        ),
                );
            }
        }
        if (live || (self.failed && !self.dirty)) && self.has_simple_editor() {
            header = header.child(
                chip("simple")
                    .flex_none()
                    .gap(px(4.))
                    .tooltip(icons::hint(tr("원본의 문단과 셀을 간편 편집기로 열기")))
                    .child(icons::app("simple", 18.))
                    .when(width > 940., |b| b.child(tr("간편 편집")))
                    .on_click(
                        cx.listener(|_, _, _, cx| cx.emit(Signal::Command(Command::SimpleEditor))),
                    ),
            );
        }
        if live && self.has_clipboard() {
            header = header.child(
                div()
                    .mx(px(3.))
                    .h(px(16.))
                    .w(px(1.))
                    .bg(rgb(0xb5c9e2))
                    .flex_none(),
            );
            for (name, label, key) in [
                ("cut", "잘라내기", "clipboard.cut"),
                ("copy", "복사", "clipboard.copy"),
                ("paste", "붙여넣기", "clipboard.paste"),
            ] {
                header = header.child(
                    chip(name)
                        .flex_none()
                        .px(px(5.))
                        .tooltip(icons::hint(tr(label)))
                        .child(icons::app(name, 18.))
                        .on_click(cx.listener(move |pane, _, w, cx| {
                            pane.activate(Control::button(key, label), w, cx);
                            cx.notify();
                        })),
                );
            }
        }
        if live && let Some(dest) = CopyTo::for_tool(self.id) {
            let send = chip("send-to");
            #[cfg(feature = "visual-tests")]
            let send = super::qa::interactions::target(send, "send-to");
            header = header.child(
                send.flex_none()
                    .px(px(6.))
                    .gap(px(4.))
                    .tooltip(icons::hint(tr(dest.label())))
                    .child(icons::studio(dest.editor(), 19.))
                    .when(
                        width >= if language::english() { 1270. } else { 1160. },
                        |b| b.child(tr(dest.label())),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(Signal::Command(Command::SendTo(dest)))
                    })),
            );
        }
        let side = self.frame.as_ref().is_some_and(|f| !f.view.side.is_empty());
        if self.processing {
            header = header.child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .pl(px(10.))
                    .text_color(rgb(0x15458e))
                    .child(if self.id == "solid" {
                        tr("3D 계산 중…")
                    } else {
                        tr("작업 적용 중…")
                    }),
            );
        }
        if self.can_cancel_open() {
            let cancel = chip("cancel-open");
            #[cfg(feature = "visual-tests")]
            let cancel = super::qa::interactions::target(cancel, "cancel-open");
            header = header.child(div().flex_1()).child(
                cancel
                    .flex_none()
                    .bg(rgb(0xdce9fb))
                    .text_color(rgb(0x0b468f))
                    .child(tr("열기 취소"))
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(Signal::CancelOpen))),
            );
        }
        if live {
            header = self.shortcuts_bar(header, width, cx);
            header = header.child(div().flex_1()).child(
                chip("command-search")
                    .flex_none()
                    .bg(rgb(0xe6effc))
                    .gap(px(6.))
                    .tooltip(icons::hint(if cfg!(target_os = "macos") {
                        tr("명령 찾기  ⌘K")
                    } else {
                        tr("명령 찾기  Ctrl+K")
                    }))
                    .child(icons::app("find", 16.))
                    .when(width > if language::english() { 870. } else { 730. }, |d| {
                        d.child(tr("명령 찾기"))
                    })
                    .on_click(cx.listener(|pane, _, w, cx| pane.toggle_commands(w, cx))),
            );
        }
        if side {
            header = header.child(
                chip("inspector")
                    .flex_none()
                    .when(self.inspector, |b| {
                        b.bg(rgb(0xdce9fb)).text_color(rgb(0x0b468f))
                    })
                    .gap(px(5.))
                    .child(icons::app("inspector", 16.))
                    .when(width > if language::english() { 750. } else { 655. }, |b| {
                        b.child(tr("속성"))
                    })
                    .tooltip(icons::hint(tr("속성 창 표시 또는 숨기기")))
                    .on_click(cx.listener(|pane, _: &ClickEvent, w, cx| {
                        pane.toggle_inspector(w, cx);
                    })),
            );
        }
        root = root.child(header);
        if let Some(fraction) = self.progress {
            root = root.child(
                div()
                    .flex_none()
                    .w_full()
                    .h(px(3.))
                    .bg(rgb(0xdce9fb))
                    .child(div().h_full().w(gpui::relative(fraction)).bg(rgb(0x1c68d8))),
            );
        }
        if let Some(error) = &self.error {
            root = root.child(
                div()
                    .flex()
                    .items_center()
                    .flex_none()
                    .px(px(14.))
                    .py(px(6.))
                    .bg(rgb(0xfff3db))
                    .text_color(rgb(0x713c08))
                    .child(
                        div()
                            .id("studio-error")
                            .max_h(px(80.))
                            .overflow_y_scroll()
                            .flex_1()
                            .min_w_0()
                            .child(error.clone()),
                    )
                    .when(!self.failed, |d| {
                        d.child(chip("dismiss").child(tr("닫기")).on_click(cx.listener(
                            |pane, _, _, cx| {
                                pane.error = None;
                                cx.notify();
                            },
                        )))
                    }),
            );
        }
        let Some(frame) = self.frame.clone().filter(|_| !self.failed) else {
            return root.child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(12.))
                    .child(home::art(self.id).size(px(64.)))
                    .child(
                        div()
                            .text_size(px(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(self.title.clone()),
                    )
                    .child(div().text_color(rgb(0x486181)).child(if self.failed {
                        tr("다른 파일을 열거나 시작 화면에서 새 작업을 선택하세요.").to_string()
                    } else {
                        self.summary.clone()
                    }))
                    .when(self.failed, |d| {
                        d.child(
                            chip("back")
                                .bg(rgb(0xffffff))
                                .child(tr("시작 화면"))
                                .on_click(cx.listener(|_, _, _, cx| {
                                    cx.emit(Signal::Command(Command::Home))
                                })),
                        )
                    }),
            );
        };
        if !live {
            root = root.child(
                div()
                    .flex_none()
                    .bg(rgb(0xe9f2ff))
                    .text_color(rgb(0x15458e))
                    .px(px(14.))
                    .py(px(6.))
                    .child(format!(
                        "미리보기 · {}",
                        self.summary.trim_start_matches("저장된 미리보기 · ")
                    )),
            );
        }
        if !frame.view.toolbar.is_empty() {
            root = root.child(self.tools(&frame, width, f32::from(w.viewport_size().height), cx));
        }
        let mut body = div()
            .flex()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .child(self.surface(frame.clone(), cx));
        if side && self.inspector {
            // Only build controls near the viewport. A design can have
            // thousands of bodies or features even when the camera moves
            // without making any change to the inspector.
            let rows = list(
                self.properties.clone(),
                cx.processor(move |pane, index: usize, _, cx| {
                    let controls = &frame.view.side;
                    div()
                        .w_full()
                        .flex()
                        .flex_col()
                        .px(px(12.))
                        .when(index == 0, |d| d.pt(px(6.)))
                        .pb(px(if index + 1 == controls.len() { 18. } else { 5. }))
                        .child(pane.action(&controls[index], true, index, false, cx))
                        .into_any_element()
                }),
            )
            .size_full();
            let panel = div()
                .id("studio-inspector")
                .flex_none()
                .h_full()
                .min_h_0()
                .w(px(inspector_width(w.viewport_size().width.into())))
                .bg(rgb(0xf7faff))
                .border_l_1()
                .border_color(rgb(0xc1d3ee))
                .child(rows);
            body = body.child(panel);
        }
        root.child(body).when(self.commands.is_some(), |d| {
            d.child(self.command_view(w, cx))
        })
    }
}

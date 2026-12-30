//! GPUI desktop on Linux and Windows. Editors own their input focus, selection
//! and undo history for the whole lifetime of a tab.
mod buffer;
mod editor;
mod fonts;
mod grid;
mod markdown;
mod pages;
pub(super) mod prompt;

use crate::{
    document::{Document, Kind},
    history::History,
    home::{self, Action},
    legacy, portable_tools, recovery, tools,
};
use anyhow::{Context as _, Result, anyhow, ensure};
use editor::Editor;
use gpui::{
    ClickEvent, Context, Div, Entity, FocusHandle, FontWeight, KeyDownEvent, PathPromptOptions,
    PromptLevel, ScrollHandle, Stateful, Subscription, Window, div, prelude::*, px, rgb,
};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

struct Tab {
    draft: recovery::Draft,
    editor: Entity<Editor>,
    _subscription: Subscription,
}

pub struct Portable {
    tabs: Vec<Tab>,
    active: Option<usize>,
    history: History,
    focus: FocusHandle,
    solid_fallback: bool,
    strip: ScrollHandle,
    query: Option<Entity<Editor>>,
    status: String,
    number: usize,
    busy: bool,
    saving: bool,
    after_save: Option<Command>,
    queued: Vec<PathBuf>,
}

#[derive(Clone, Copy, PartialEq)]
enum After {
    Stay,
    Close,
    Quit,
    FullEditor,
}

enum SaveOutcome {
    Saved(Document),
    Exported,
    Cancelled,
}

#[derive(Clone, Copy)]
enum Command {
    Home,
    Open,
    Tab(usize),
    Close(usize),
    New(Kind),
    Save(bool),
    Quit,
    History(bool),
    FullEditor,
    Pdf,
    Find,
    FindNext(bool),
    HideFind,
    Preview,
    Format(&'static str),
    Zoom(i8),
}

fn initial_design(paths: &[PathBuf]) -> Option<&Path> {
    match paths {
        [path] if tools::solid_path(path) => Some(path),
        _ => None,
    }
}

impl Portable {
    pub fn new(paths: Vec<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        fonts::prepare(window, cx);
        recovery::discover(cx, |desk| &mut desk.history);
        let owner = cx.weak_entity();
        window.on_window_should_close(cx, move |w, cx| {
            owner
                .update(cx, |this, cx| {
                    this.run(Command::Quit, w, cx);
                    false
                })
                .unwrap_or(true)
        });
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        window.set_window_title("Folio");
        let mut desk = Self {
            tabs: vec![],
            active: None,
            history: History::load(),
            focus,
            solid_fallback: false,
            strip: ScrollHandle::new(),
            query: None,
            status: String::new(),
            number: 1,
            busy: false,
            saving: false,
            after_save: None,
            queued: vec![],
        };
        // The window renderer is now available, so a Windows graphics retry
        // cannot open the file twice. Overlap a single model's startup with
        // the first GPUI frame. Keep mixed requests in their original order.
        if let Some(path) = initial_design(&paths)
            && desk.try_open_model(Some(path), window, cx)
        {
            return desk;
        }
        if !paths.is_empty() {
            cx.on_next_frame(window, move |this, w, cx| this.load(paths, w, cx));
        }
        desk
    }

    fn current(&self) -> Option<&Entity<Editor>> {
        self.tabs.get(self.active?).map(|tab| &tab.editor)
    }

    fn refresh(&self, w: &mut Window, cx: &mut Context<Self>) {
        let title = self
            .current()
            .map(|e| format!("{} · Folio", e.read(cx).title()));
        w.set_window_title(title.as_deref().unwrap_or("Folio"));
        w.set_window_edited(
            self.tabs
                .iter()
                .any(|t| t.editor.read(cx).buffer.doc.dirty()),
        );
        cx.notify();
    }

    fn switch(&mut self, index: Option<usize>, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(editor) = self.current() {
            editor.update(cx, |e, cx| e.commit_composition(w, cx));
        }
        self.active = index.filter(|i| *i < self.tabs.len());
        self.query = None;
        self.status.clear();
        if let Some(i) = self.active {
            self.strip.scroll_to_item(i);
            let focus = self.tabs[i].editor.read(cx).focus.clone();
            w.focus(&focus, cx);
        } else {
            w.focus(&self.focus, cx);
        }
        self.refresh(w, cx);
    }

    fn issue(&mut self, error: anyhow::Error, w: &mut Window, cx: &mut Context<Self>) {
        self.status = error.to_string();
        drop(w.prompt(
            PromptLevel::Warning,
            "작업을 마치지 못했습니다.",
            Some(&self.status),
            &["확인"],
            cx,
        ));
        cx.notify();
    }

    fn select_open_file(&mut self, path: &Path, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if let Some(index) = self
            .tabs
            .iter()
            .position(|tab| tab.editor.read(cx).buffer.doc.path.as_deref() == Some(path))
        {
            self.switch(Some(index), w, cx);
            return true;
        }
        false
    }

    fn add(&mut self, doc: Document, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        if let Some(path) = &doc.path {
            if self.select_open_file(path, w, cx) {
                return Ok(());
            }
            if doc.fields.is_empty() {
                portable_tools::open("editor", Some(path), cx)?;
                self.history.record(path);
                return Ok(());
            }
            self.history.record(path);
        }
        ensure!(!doc.fields.is_empty(), "편집할 항목이 없습니다.");
        let editor = cx.new(|cx| Editor::new(doc, w.viewport_size().width >= px(815.), cx));
        let subscription =
            cx.subscribe_in(&editor, w, |this, editor, _: &editor::Changed, w, cx| {
                this.record_draft(editor, cx);
                if !this.busy {
                    this.status.clear();
                }
                this.refresh(w, cx);
            });
        self.tabs.push(Tab {
            draft: recovery::Draft::new(cx),
            editor,
            _subscription: subscription,
        });
        self.number += 1;
        self.switch(Some(self.tabs.len() - 1), w, cx);
        Ok(())
    }

    fn record_draft(&mut self, editor: &Entity<Editor>, cx: &gpui::App) {
        if let Some(tab) = self.tabs.iter_mut().find(|tab| &tab.editor == editor) {
            tab.draft.record(&editor.read(cx).buffer.doc);
        }
    }

    fn open_tool(
        &mut self,
        id: &str,
        path: Option<&Path>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        if id == "solid" && self.try_open_model(path, w, cx) {
            return Ok(());
        }
        portable_tools::open(id, path, cx)?;
        if let Some(path) = path {
            self.history.record(path);
        }
        Ok(())
    }

    fn try_open_model(
        &mut self,
        path: Option<&Path>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.solid_fallback || !tools::solid_helper().is_file() {
            return false;
        }
        self.status = tools::MODEL_STATUS.into();
        let model = tools::open_model(path, cx, |desk, file| desk.history.record_opened(file));
        let path = path.map(Path::to_path_buf);
        cx.spawn_in(w, async move |this, cx| {
            let exit = model.await;
            let _ = this.update_in(cx, |this, w, cx| {
                if this.status == tools::MODEL_STATUS {
                    this.status.clear();
                    cx.notify();
                }
                match exit {
                    tools::ModelExit::Closed => {}
                    tools::ModelExit::InvalidInput => {
                        this.issue(anyhow!(tools::MODEL_INPUT_ERROR), w, cx)
                    }
                    tools::ModelExit::Failed => this.issue(anyhow!(tools::MODEL_FAILED), w, cx),
                    tools::ModelExit::Retry => {
                        this.solid_fallback |= path.is_none();
                        if let Err(error) = portable_tools::open("solid", path.as_deref(), cx) {
                            this.issue(error, w, cx);
                        }
                    }
                }
            });
        })
        .detach();
        true
    }

    pub fn home_action(&mut self, action: Action, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        match action {
            Action::New(kind) => self.run(Command::New(kind), w, cx),
            Action::Open => self.pick(w, cx),
            Action::Recover(i) => {
                let Some(draft) = self.history.drafts.get(i) else {
                    return;
                };
                self.busy = true;
                let choice = draft.choose(w, cx);
                cx.spawn_in(w, async move |this, cx| {
                    let result = choice.await;
                    let _ = this.update_in(cx, |desk, w, cx| {
                        desk.busy = false;
                        match result {
                            Ok(recovery::Choice::Open(doc, lease)) => match desk.add(*doc, w, cx) {
                                Ok(()) => {
                                    let tab = desk.tabs.last_mut().unwrap();
                                    tab.draft.attach(&tab.editor.read(cx).buffer.doc, lease);
                                    desk.history.drafts.remove(i);
                                }
                                Err(e) => desk.issue(e, w, cx),
                            },
                            Ok(recovery::Choice::Deleted) => {
                                desk.history.drafts.remove(i);
                            }
                            Ok(recovery::Choice::Later) => {}
                            Err(e) => desk.issue(e, w, cx),
                        }
                        desk.drain_files(w, cx);
                        cx.notify();
                    });
                })
                .detach();
            }
            Action::Recent(i) => {
                let file = self.history.lookup(i, cx);
                cx.spawn_in(w, async move |this, cx| {
                    let path = file.await;
                    let _ = this.update_in(cx, |desk, w, cx| match path {
                        Some(path) => desk.load(vec![path], w, cx),
                        None => desk.issue(anyhow!("최근 문서의 위치를 확인하세요."), w, cx),
                    });
                })
                .detach();
            }
            Action::Forget(i) => self.history.forget(i),
            Action::Clear => self.history.clear(),
            Action::Tool(id) => {
                if let Err(e) = self.open_tool(id, None, w, cx) {
                    self.issue(e, w, cx);
                }
            }
        }
        cx.notify();
    }

    fn pick(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let answer = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("열기".into()),
        });
        self.busy = true;
        cx.spawn_in(w, async move |this, cx| {
            let selected = answer.await;
            let _ = this.update_in(cx, |this, w, cx| {
                this.busy = false;
                match selected {
                    Ok(Ok(Some(paths))) => this.load(paths, w, cx),
                    Ok(Err(e)) => this.issue(e, w, cx),
                    _ => cx.notify(),
                }
                this.drain_files(w, cx);
            });
        })
        .detach();
    }

    fn drain_files(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.busy && !self.queued.is_empty() {
            let files = std::mem::take(&mut self.queued);
            self.load(files, w, cx);
        }
    }

    fn load(&mut self, paths: Vec<PathBuf>, w: &mut Window, cx: &mut Context<Self>) {
        const OPENING: &str = "문서를 여는 중…";
        if paths.is_empty() {
            return;
        }
        if self.busy {
            self.queued.extend(paths);
            return;
        }
        self.busy = true;
        self.status = OPENING.into();
        cx.notify();
        let mut check_tabs = !self.tabs.is_empty();
        cx.spawn_in(w, async move |this, cx| {
            let mut errors = vec![];
            for path in paths {
                let name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                if let Some(format) = legacy::Format::from_path(&path) {
                    let result = cx
                        .background_spawn(async move {
                            let snapshot = std::panic::catch_unwind(|| format.snapshot(&path))
                                .map_err(|_| anyhow!("문서 형식을 확인하세요."))??;
                            ensure!(
                                tools::packs().join("word.ofw").is_file(),
                                "문서 교정 도구를 찾을 수 없습니다. DOCX로 저장한 뒤 열어 주세요."
                            );
                            Ok(snapshot)
                        })
                        .await;
                    if this
                        .update_in(cx, |this, _, cx| {
                            match result.and_then(|file| portable_tools::open_word(file, cx)) {
                                Ok(path) => this.history.record_opened(path),
                                Err(e) => errors.push(format!("{name}  {e}")),
                            }
                        })
                        .is_err()
                    {
                        return;
                    }
                    continue;
                }
                if !matches!(Kind::from_path(&path),Ok(kind) if kind != Kind::Pdf) {
                    let id = if tools::solid_path(&path) {
                        "solid"
                    } else {
                        "editor"
                    };
                    if this
                        .update_in(cx, |this, w, cx| {
                            if let Err(e) = this.open_tool(id, Some(&path), w, cx) {
                                errors.push(format!("{name}  {e}"));
                            }
                        })
                        .is_err()
                    {
                        return;
                    }
                    continue;
                }
                // Selecting an existing tab must not reread a workbook or
                // paginate an HWP again. Resolve relative paths off the UI
                // thread and keep the final identity check in add().
                let path = if check_tabs {
                    let path = cx
                        .background_spawn(async move { path.canonicalize().unwrap_or(path) })
                        .await;
                    if this
                        .update_in(cx, |this, w, cx| this.select_open_file(&path, w, cx))
                        .unwrap_or(true)
                    {
                        continue;
                    }
                    path
                } else {
                    check_tabs = true;
                    path
                };
                let result = cx
                    .background_spawn(async move {
                        std::panic::catch_unwind(|| Document::open(&path))
                            .map_err(|_| anyhow!("문서 형식을 확인하세요."))?
                    })
                    .await;
                if this
                    .update_in(cx, |this, w, cx| {
                        if let Err(e) = result.and_then(|doc| this.add(doc, w, cx)) {
                            errors.push(format!("{name}  {e}"));
                        }
                    })
                    .is_err()
                {
                    return;
                }
            }
            let _ = this.update_in(cx, |this, w, cx| {
                this.busy = false;
                // A file association or drop can start the modeler, which
                // still owns its launch status after this batch is done.
                if this.status == OPENING {
                    this.status.clear();
                }
                if !errors.is_empty() {
                    this.issue(anyhow!(errors.join("\n")), w, cx);
                }
                this.refresh(w, cx);
                this.drain_files(w, cx);
            });
        })
        .detach();
    }

    fn save(
        &mut self,
        other: bool,
        after: After,
        pdf: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(editor) = self.current().cloned() else {
            return;
        };
        editor.update(cx, |e, cx| e.commit_composition(w, cx));
        let doc = editor.read(cx).buffer.doc.clone();
        let ask = pdf || other || doc.path.is_none() || doc.kind == Kind::Hwp;
        let prompt = ask.then(|| {
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let folder = doc.path.as_deref().and_then(Path::parent).unwrap_or(&home);
            let stem = Path::new(&doc.title)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let suggestion = if pdf {
                format!("{stem}.pdf")
            } else if doc.path.is_some() {
                format!("{stem} 사본.{}", doc.kind.ext())
            } else {
                doc.title.clone()
            };
            cx.prompt_for_new_path(folder, Some(&suggestion))
        });
        self.busy = true;
        self.saving = true;
        self.status = "저장 중…".into();
        cx.notify();
        cx.spawn_in(w, async move |this, cx| {
            let path = match prompt {
                Some(answer) => answer.await.unwrap_or(Ok(None)),
                None => Ok(doc.path.clone()),
            };
            let result = match path {
                Ok(Some(mut path)) => {
                    cx.background_spawn(async move {
                        if path.extension().is_none() {
                            path.set_extension(if pdf { "pdf" } else { doc.kind.ext() });
                        }
                        std::panic::catch_unwind(|| {
                            if pdf {
                                write_pdf(&doc, &path)?;
                                Ok(SaveOutcome::Exported)
                            } else {
                                doc.save(&path).map(SaveOutcome::Saved)
                            }
                        })
                        .map_err(|_| anyhow!("저장 중 오류가 발생했습니다."))?
                    })
                    .await
                }
                Ok(None) => Ok(SaveOutcome::Cancelled),
                Err(e) => Err(e),
            };
            let _ = this.update_in(cx, |this, w, cx| {
                let pending = this.after_save.take();
                let quit = matches!(pending, Some(Command::Quit));
                this.busy = false;
                this.saving = false;
                this.status.clear();
                match result {
                    Ok(SaveOutcome::Saved(saved)) => {
                        if let Some(path) = &saved.path {
                            this.history.record(path);
                        }
                        editor.update(cx, |e, cx| {
                            e.accept_save(saved, cx);
                        });
                        this.record_draft(&editor, cx);
                        if editor.read(cx).buffer.doc.dirty() {
                            this.status = "저장한 뒤 추가로 편집한 내용이 있습니다.".into();
                        } else {
                            this.status = "저장됨".into();
                            if quit {
                                this.finish(After::Quit, w, cx);
                            } else if after == After::Stay
                                && let Some(command) = pending
                            {
                                this.run(command, w, cx);
                            } else {
                                this.finish(after, w, cx);
                            }
                        }
                    }
                    Ok(SaveOutcome::Exported) => {
                        this.status = "PDF로 저장했습니다.".into();
                        if quit {
                            this.close(After::Quit, w, cx);
                        }
                    }
                    Ok(SaveOutcome::Cancelled) => {}
                    Err(e) => this.issue(e, w, cx),
                }
                this.refresh(w, cx);
                this.drain_files(w, cx);
            });
        })
        .detach();
    }

    fn close(&mut self, after: After, w: &mut Window, cx: &mut Context<Self>) {
        if after == After::Quit {
            if let Some(i) = self
                .tabs
                .iter()
                .position(|t| t.editor.read(cx).buffer.doc.dirty())
            {
                self.switch(Some(i), w, cx);
            } else {
                self.queued.clear();
                w.remove_window();
                return;
            }
        }
        let Some(editor) = self.current() else {
            return;
        };
        let doc = &editor.read(cx).buffer.doc;
        if !doc.dirty() {
            self.finish(after, w, cx);
            return;
        }
        let question = format!("‘{}’의 변경 사항을 저장할까요?", doc.title);
        let answer = w.prompt(
            PromptLevel::Warning,
            &question,
            Some("저장하지 않고 닫으면 변경 사항이 사라집니다."),
            &[
                gpui::PromptButton::ok("저장"),
                gpui::PromptButton::cancel("취소"),
                gpui::PromptButton::new("저장 안 함"),
            ],
            cx,
        );
        self.busy = true;
        cx.spawn_in(w, async move |this, cx| {
            let answer = answer.await.unwrap_or(1);
            let _ = this.update_in(cx, |this, w, cx| {
                this.busy = false;
                match answer {
                    0 => this.save(false, after, false, w, cx),
                    2 => this.finish(after, w, cx),
                    _ => this.switch(this.active, w, cx),
                }
                this.drain_files(w, cx);
            });
        })
        .detach();
    }

    fn finish(&mut self, after: After, w: &mut Window, cx: &mut Context<Self>) {
        if after == After::FullEditor {
            if let Some(editor) = self.current() {
                let path = editor.read(cx).buffer.doc.path.clone();
                if let Err(e) = portable_tools::open("editor", path.as_deref(), cx) {
                    self.issue(e, w, cx);
                }
            }
        } else if matches!(after, After::Close | After::Quit)
            && let Some(i) = self.active.take()
        {
            self.tabs.remove(i).draft.clear();
            let index = self.tabs.len().checked_sub(1).map(|last| i.min(last));
            self.switch(index, w, cx);
            if after == After::Quit {
                self.close(After::Quit, w, cx);
            }
        }
    }

    fn show_find(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(editor) = self.current().cloned() else {
            return;
        };
        editor.update(cx, |e, cx| e.commit_composition(w, cx));
        let selected = {
            let b = &editor.read(cx).buffer;
            let range = b.selection.range();
            (!range.is_empty() && range.len() <= 512).then(|| b.text()[range].to_string())
        };
        if self.query.is_none() {
            match Document::blank(Kind::Text, 0) {
                Ok(doc) => self.query = Some(cx.new(|cx| Editor::search_field(doc, cx))),
                Err(e) => self.issue(e, w, cx),
            }
        }
        if let Some(query) = &self.query {
            query.update(cx, |q, cx| q.focus_query(selected.as_deref(), w, cx));
            self.status.clear();
            cx.notify();
        }
    }

    fn run(&mut self, op: Command, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            // The file may already be on disk while the UI is still handling
            // its save. Honor the latest tab request when that save succeeds.
            if self.saving
                && !matches!(self.after_save, Some(Command::Quit))
                && matches!(
                    op,
                    Command::Quit
                        | Command::New(_)
                        | Command::Home
                        | Command::Tab(_)
                        | Command::Close(_)
                )
            {
                self.after_save = Some(op);
            }
            return;
        }
        match op {
            Command::Open => self.pick(w, cx),
            Command::New(kind) => {
                let doc = Document::blank(kind, self.number);
                if let Err(e) = doc.and_then(|doc| self.add(doc, w, cx)) {
                    self.issue(e, w, cx);
                }
            }
            Command::Home => self.switch(None, w, cx),
            Command::Tab(i) => self.switch(Some(i), w, cx),
            Command::Close(i) => {
                self.switch(Some(i), w, cx);
                self.close(After::Close, w, cx);
            }
            Command::Quit => self.close(After::Quit, w, cx),
            Command::Save(other) => self.save(other, After::Stay, false, w, cx),
            Command::Pdf => self.save(false, After::Stay, true, w, cx),
            Command::Find => self.show_find(w, cx),
            Command::FindNext(forward) => {
                if let (Some(query), Some(editor)) = (&self.query, self.current()) {
                    let needle = query.read(cx).buffer.doc.fields[0].value.clone();
                    let found = editor.update(cx, |e, cx| e.find(&needle, forward, w, cx));
                    self.status = if found || needle.is_empty() {
                        String::new()
                    } else {
                        "일치하는 항목이 없습니다.".into()
                    };
                    cx.notify();
                }
            }
            Command::HideFind => {
                self.query = None;
                self.status.clear();
                if let Some(editor) = self.current() {
                    let focus = editor.read(cx).focus.clone();
                    w.focus(&focus, cx);
                }
                cx.notify();
            }
            Command::Preview => {
                if let Some(editor) = self.current() {
                    editor.update(cx, |e, cx| e.toggle_preview(cx));
                    cx.notify();
                }
            }
            Command::Format(marker) => {
                if let Some(editor) = self.current() {
                    editor.update(cx, |e, cx| e.format(marker, w, cx));
                }
            }
            Command::History(redo) => {
                if let Some(editor) = self.current() {
                    editor.update(cx, |e, cx| e.history(redo, w, cx));
                }
            }
            Command::Zoom(delta) => {
                if let Some(editor) = self.current() {
                    editor.update(cx, |e, cx| e.zoom(delta, cx));
                }
            }
            Command::FullEditor => {
                if let Some(editor) = self.current() {
                    let doc = &editor.read(cx).buffer.doc;
                    if doc.dirty() || doc.path.is_none() {
                        self.save(false, After::FullEditor, false, w, cx);
                    } else {
                        self.finish(After::FullEditor, w, cx);
                    }
                }
            }
        }
    }

    fn key(&mut self, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        let m = key.modifiers;
        if event.prefer_character_input || m.alt {
            return;
        }
        if let Some(query) = &self.query
            && query.read(cx).buffer.marked.is_none()
        {
            let op = match key.key.as_str() {
                "escape" => Some(Command::HideFind),
                "f3" => Some(Command::FindNext(!m.shift)),
                "enter" if query.read(cx).focus.is_focused(w) => Some(Command::FindNext(!m.shift)),
                _ => None,
            };
            if let Some(op) = op {
                self.run(op, w, cx);
                cx.stop_propagation();
                return;
            }
        }
        if !(m.control || m.secondary(cx)) {
            return;
        }
        let op = match key.key.as_str() {
            "n" => Command::New(Kind::Text),
            "t" => Command::New(Kind::Markdown),
            "o" => Command::Open,
            "f" => Command::Find,
            "g" if self.query.is_some() => Command::FindNext(!m.shift),
            "s" => Command::Save(m.shift),
            "w" => {
                if let Some(i) = self.active {
                    Command::Close(i)
                } else {
                    return;
                }
            }
            "q" => Command::Quit,
            "tab" if !self.tabs.is_empty() => {
                let len = self.tabs.len();
                let next = if m.shift {
                    self.active.unwrap_or(0) + len - 1
                } else {
                    self.active.map_or(0, |i| i + 1)
                };
                Command::Tab(next % len)
            }
            "z" => Command::History(m.shift),
            "y" => Command::History(true),
            "v" if m.shift => Command::Preview,
            "b" => Command::Format("**"),
            "i" => Command::Format("*"),
            "=" | "+" => Command::Zoom(1),
            "-" => Command::Zoom(-1),
            "0" => Command::Zoom(0),
            _ => return,
        };
        self.run(op, w, cx);
        cx.stop_propagation();
    }
}

fn write_pdf(doc: &Document, path: &Path) -> Result<()> {
    ensure!(
        matches!(doc.kind, Kind::Hwp | Kind::Hwpx) && Kind::from_path(path)? == Kind::Pdf,
        "PDF 확장자로 저장하세요."
    );
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("폴더를 선택하세요.")?)?;
    file.write_all(&crate::hangul::preview(&doc.bytes()?)?)?;
    file.as_file().sync_all()?;
    file.persist_noclobber(path)
        .context("다른 이름으로 저장하세요.")?;
    Ok(())
}

fn button(id: impl Into<gpui::ElementId>, op: Command, cx: &Context<Portable>) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .items_center()
        .justify_center()
        .flex_none()
        .h(px(27.))
        .px(px(8.))
        .cursor_pointer()
        .rounded(px(3.))
        .hover(|s| s.bg(rgb(0xdceaff)).text_color(rgb(0x053c93)))
        .active(|s| s.bg(rgb(0xc0d9ff)))
        .on_click(cx.listener(move |this, _: &ClickEvent, w, cx| {
            cx.stop_propagation();
            this.run(op, w, cx);
        }))
}

impl Render for Portable {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let width = f32::from(w.viewport_size().width);
        let mut root = div()
            .map(|root| fonts::apply(root, cx))
            .id("folio")
            .key_context("Folio")
            .track_focus(&self.focus)
            .flex()
            .flex_col()
            .size_full()
            .bg(rgb(0xf2f6fd))
            .text_color(rgb(0x173253))
            .text_size(px(13.))
            .line_height(px(20.))
            .on_key_down(cx.listener(Self::key))
            .map(|root| crate::drop_files::listen(root, w, cx, Self::load));
        if !self.tabs.is_empty() {
            let mut strip = div()
                .id("tabs")
                .flex()
                .flex_1()
                .min_w_0()
                .items_center()
                .gap(px(3.))
                .overflow_x_scroll()
                .track_scroll(&self.strip);
            for (i, tab) in self.tabs.iter().enumerate() {
                let selected = self.active == Some(i);
                let editor = tab.editor.read(cx);
                strip = strip.child(
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .rounded(px(4.))
                        .when(selected, |d| {
                            d.bg(rgb(0xffffff))
                                .text_color(rgb(0x16499b))
                                .font_weight(FontWeight::SEMIBOLD)
                        })
                        .child(
                            button(("tab", i), Command::Tab(i), cx)
                                .when(editor.buffer.doc.dirty(), |tab| {
                                    // A leading symbol can select a symbol font
                                    // for the entire Korean filename in DirectWrite.
                                    tab.child(
                                        div()
                                            .size(px(7.))
                                            .rounded_full()
                                            .bg(rgb(0x2163bc))
                                            .mr(px(5.)),
                                    )
                                })
                                .child(div().truncate().max_w(px(200.)).child(editor.tab_name())),
                        )
                        .child(button(("close", i), Command::Close(i), cx).child("×")),
                );
            }
            root = root.child(
                div()
                    .flex()
                    .flex_none()
                    .px(px(7.))
                    .items_center()
                    .gap(px(4.))
                    .h(px(37.))
                    .bg(rgb(0xdfeaf9))
                    .border_b_1()
                    .border_color(rgb(0xb6c9e4))
                    .child(
                        button("home-tab", Command::Home, cx)
                            .font_weight(FontWeight::BOLD)
                            .child("Folio"),
                    )
                    .child(strip)
                    .child(
                        button("new-tab", Command::New(Kind::Markdown), cx)
                            .text_size(px(19.))
                            .child("+"),
                    ),
            );
        }
        if let Some(editor) = self.current() {
            let e = editor.read(cx);
            let kind = e.buffer.doc.kind;
            let toolbar = div()
                .id("toolbar")
                .flex()
                .flex_none()
                .overflow_x_scroll()
                .items_center()
                .h(px(38.))
                .px(px(5.))
                .gap(px(2.))
                .border_b_1()
                .border_color(rgb(0xb6c9e4))
                .child(button("open", Command::Open, cx).child("열기…"))
                .child(button("save", Command::Save(false), cx).child("저장"))
                .child(button("save-as", Command::Save(true), cx).child("다른 이름으로…"))
                .child(button("undo", Command::History(false), cx).child("실행 취소"))
                .child(button("redo", Command::History(true), cx).child("다시 실행"))
                .child(button("find", Command::Find, cx).child("찾기"))
                .when(kind == Kind::Markdown, |b| {
                    b.child(
                        button("preview", Command::Preview, cx).child(if e.preview.is_some() {
                            "미리 보기 닫기"
                        } else {
                            "미리 보기"
                        }),
                    )
                    .child(
                        button("bold", Command::Format("**"), cx)
                            .font_weight(FontWeight::BOLD)
                            .child("굵게"),
                    )
                    .child(
                        button("italic", Command::Format("*"), cx)
                            .italic()
                            .child("기울임"),
                    )
                    .child(button("table", Command::Format("|"), cx).child("표 삽입"))
                })
                .when(matches!(kind, Kind::Hwp | Kind::Hwpx), |b| {
                    b.child(button("export-pdf", Command::Pdf, cx).child("PDF로 저장…"))
                })
                .child(button("layout", Command::FullEditor, cx).child("페이지 · 서식 편집기"))
                .child(div().flex_1())
                .child(button("smaller", Command::Zoom(-1), cx).child("−"))
                .child(button("reset-zoom", Command::Zoom(0), cx).child(format!("{}%", e.zoom)))
                .child(button("larger", Command::Zoom(1), cx).child("+"));
            root = root.child(toolbar);
            if let Some(query) = &self.query {
                root = root.child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .flex_none()
                        .h(px(43.))
                        .px(px(10.))
                        .bg(rgb(0xeaf1fc))
                        .border_b_1()
                        .border_color(rgb(0xb6c9e4))
                        .child("찾기")
                        .child(
                            div()
                                .flex()
                                .flex_1()
                                .min_w_0()
                                .max_w(px(480.))
                                .h(px(37.))
                                .border_1()
                                .border_color(rgb(0x7996b9))
                                .child(query.clone()),
                        )
                        .child(button("find-previous", Command::FindNext(false), cx).child("이전"))
                        .child(button("find-next", Command::FindNext(true), cx).child("다음"))
                        .child(button("hide-find", Command::HideFind, cx).child("닫기")),
                );
            }
            root = root.child(editor.clone());
        } else {
            root = root.child(home::render(&self.history, width, cx, Self::home_action));
        }
        if self.active.is_some() || !self.status.is_empty() {
            let summary = self
                .current()
                .map(|e| e.read(cx).summary())
                .unwrap_or_default();
            root = root.child(
                div()
                    .flex()
                    .items_center()
                    .h(px(26.))
                    .flex_none()
                    .px(px(11.))
                    .text_size(px(12.))
                    .text_color(rgb(0x375477))
                    .border_t_1()
                    .border_color(rgb(0xb6c9e4))
                    .child(div().flex_1().truncate().child(summary))
                    .child(div().truncate().child(self.status.clone())),
            );
        }
        root
    }
}

#[cfg(all(test, feature = "visual-tests"))]
mod tests;

//! GPUI desktop on macOS, Linux and Windows. Editors own their input focus, selection
//! and undo history for the whole lifetime of a tab.
mod buffer;
mod chooser;
mod menus;
#[cfg(feature = "visual-tests")]
pub(crate) mod qa;
mod studio;
use crate::studio::{
    self as engines,
    api::Event,
    worker::{Request, Save, Source},
};
pub(crate) use menus::install;
use studio::{Pane, Signal};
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
    legacy, recovery,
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

enum Content {
    Document(Entity<Editor>, recovery::Draft),
    Studio(Entity<Pane>),
}

struct Tab {
    content: Content,
    _subscription: Subscription,
}
impl Tab {
    fn editor(&self) -> Option<&Entity<Editor>> {
        if let Content::Document(e, _) = &self.content {
            Some(e)
        } else {
            None
        }
    }
    fn pane(&self) -> Option<&Entity<Pane>> {
        if let Content::Studio(p) = &self.content {
            Some(p)
        } else {
            None
        }
    }
    fn dirty(&self, cx: &gpui::App) -> bool {
        match &self.content {
            Content::Document(e, _) => e.read(cx).buffer.doc.dirty(),
            Content::Studio(p) => p.read(cx).dirty,
        }
    }
    fn path<'a>(&'a self, cx: &'a gpui::App) -> Option<&'a Path> {
        match &self.content {
            Content::Document(e, _) => e.read(cx).buffer.doc.source_path(),
            Content::Studio(p) => p.read(cx).file.as_deref(),
        }
    }
    fn title(&self, cx: &gpui::App) -> String {
        match &self.content {
            Content::Document(e, _) => e.read(cx).tab_name(),
            Content::Studio(p) => p.read(cx).title.clone(),
        }
    }
    fn pending(&self, cx: &gpui::App) -> bool {
        self.pane().is_some_and(|p| p.read(cx).pending())
    }
    fn clear(self, cx: &mut gpui::App) {
        match self.content {
            Content::Document(_, mut draft) => draft.clear(),
            Content::Studio(p) => p.update(cx, |p, _| p.discard()),
        }
    }
}

pub struct Portable {
    tabs: Vec<Tab>,
    active: Option<usize>,
    history: History,
    focus: FocusHandle,
    chooser: Option<chooser::Chooser>,
    waiting: Option<After>,
    project_save: Option<(After, bool)>,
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
        let desk = Self {
            tabs: vec![],
            active: None,
            history: History::load(),
            focus,
            chooser: None,
            waiting: None,
            project_save: None,
            strip: ScrollHandle::new(),
            query: None,
            status: String::new(),
            number: 1,
            busy: false,
            saving: false,
            after_save: None,
            queued: vec![],
        };
        if !paths.is_empty() {
            cx.on_next_frame(window, move |this, w, cx| this.load(paths, w, cx));
        }
        desk
    }

    fn current(&self) -> Option<&Entity<Editor>> {
        self.tabs.get(self.active?)?.editor()
    }

    fn pane(&self) -> Option<&Entity<Pane>> {
        self.tabs.get(self.active?)?.pane()
    }
    fn refresh(&self, w: &mut Window, cx: &mut Context<Self>) {
        let title = self.active.and_then(|i| self.tabs.get(i)).map(|t| {
            let name = match &t.content {
                Content::Document(e, _) => e.read(cx).title(),
                Content::Studio(p) => {
                    let p = p.read(cx);
                    if p.failed {
                        format!("{} · 열기 실패", p.title)
                    } else if !p.ready {
                        format!("{} · 준비 중", p.title)
                    } else if p.dirty {
                        format!("● {}", p.title)
                    } else {
                        p.title.clone()
                    }
                }
            };
            format!("{name} · Folio")
        });
        w.set_window_title(title.as_deref().unwrap_or("Folio"));
        w.set_window_edited(self.tabs.iter().any(|t| t.dirty(cx)));
        cx.notify();
    }

    fn switch(&mut self, index: Option<usize>, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(editor) = self.current() {
            editor.update(cx, |e, cx| e.commit_composition(w, cx));
        }
        if let Some(pane) = self.pane() {
            pane.update(cx, |p, cx| {
                p.commit(w, cx);
                if index != self.active {
                    p.set_visible(false, w, cx);
                }
            });
        }
        self.chooser = None;
        self.active = index.filter(|i| *i < self.tabs.len());
        self.query = None;
        self.status.clear();
        if let Some(i) = self.active {
            self.strip.scroll_to_item(i);
            let focus = match &self.tabs[i].content {
                Content::Document(e, _) => e.read(cx).focus.clone(),
                Content::Studio(p) => p.update(cx, |p, cx| {
                    p.set_visible(true, w, cx);
                    p.focus.clone()
                }),
            };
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
        if let Some(index) = self.tabs.iter().position(|tab| tab.path(cx) == Some(path)) {
            self.switch(Some(index), w, cx);
            return true;
        }
        false
    }

    fn add(&mut self, doc: Document, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        if let Some(path) = doc.source_path() {
            if self.select_open_file(path, w, cx) {
                return Ok(());
            }
            if doc.fields.is_empty()
                && let Some(id) = engines::for_path(path)
            {
                return self.mount(id, Source::File(path.to_owned()), false, w, cx);
            }
            self.history.record_opened(path.to_owned());
        }
        #[cfg(target_os = "macos")]
        let warnings = doc.import.as_ref().map(|import| import.warnings.join("\n"));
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
            content: Content::Document(editor, recovery::Draft::new(cx)),
            _subscription: subscription,
        });
        self.number += 1;
        self.switch(Some(self.tabs.len() - 1), w, cx);
        #[cfg(target_os = "macos")]
        if let Some(details) = warnings {
            drop(w.prompt(
                PromptLevel::Info,
                "변환한 문서를 확인하세요.",
                Some(&details),
                &["확인"],
                cx,
            ));
        }
        Ok(())
    }

    fn record_draft(&mut self, editor: &Entity<Editor>, cx: &gpui::App) {
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.editor() == Some(editor))
            && let Content::Document(_, draft) = &mut tab.content
        {
            draft.record(&editor.read(cx).buffer.doc);
        }
    }
    fn mount(
        &mut self,
        id: &'static str,
        source: Source,
        replace: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        ensure!(engines::is_tool(id), "도구를 찾을 수 없습니다.");
        let pane = Pane::open(id, source, self.number, w, cx)?;
        let subscription = cx.subscribe_in(&pane, w, |desk, pane, signal: &Signal, w, cx| {
            desk.on_pane(pane, signal, w, cx);
        });
        let tab = Tab {
            content: Content::Studio(pane),
            _subscription: subscription,
        };
        let index = if let Some(i) = self.active.filter(|_| replace) {
            std::mem::replace(&mut self.tabs[i], tab).clear(cx);
            i
        } else {
            self.tabs.push(tab);
            self.tabs.len() - 1
        };
        self.number += 1;
        self.switch(Some(index), w, cx);
        Ok(())
    }

    fn on_pane(
        &mut self,
        pane: &Entity<Pane>,
        signal: &Signal,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let current = self.pane() == Some(pane);
        match signal {
            Signal::Opened(Some(file)) => self.history.record_opened(file.clone()),
            Signal::CancelOpen if current && !self.busy && pane.read(cx).can_cancel_open() => {
                self.close(After::Close, w, cx);
            }
            Signal::Command(op) if current => self.run(*op, w, cx),
            Signal::Export(format, ext) if current && !self.busy => self.save_project(
                true,
                After::Stay,
                Some((format.clone(), ext.clone())),
                w,
                cx,
            ),
            Signal::Saved(result) if current => {
                let (after, export) = self.project_save.take().unwrap_or((After::Stay, false));
                self.busy = false;
                self.saving = false;
                let pending = self.after_save.take();
                self.status.clear();
                match result {
                    Ok(file) => {
                        if !export {
                            self.history.record_opened(file.clone());
                        }
                        self.status = if export {
                            "내보냈습니다."
                        } else {
                            "저장됨"
                        }
                        .into();
                        if matches!(pending, Some(Command::Quit)) {
                            self.close(After::Quit, w, cx);
                        } else if after != After::Stay {
                            self.close(after, w, cx);
                        } else if let Some(op) = pending {
                            self.run(op, w, cx);
                        }
                    }
                    Err(e) => self.issue(anyhow!(e.clone()), w, cx),
                }
                self.drain_files(w, cx);
            }
            Signal::Failed(error) => {
                if current && self.project_save.take().is_some() {
                    self.busy = false;
                    self.saving = false;
                    self.after_save = None;
                    self.issue(anyhow!(error.clone()), w, cx);
                }
                // The worker has released its lease. Offer failed restores again.
                recovery::discover(cx, |desk| &mut desk.history);
                self.drain_files(w, cx);
            }
            _ => {}
        }
        if current
            && !pane.read(cx).pending()
            && let Some(after) = self.waiting.take()
        {
            self.busy = false;
            self.close(after, w, cx);
        }
        self.refresh(w, cx);
    }

    fn save_project(
        &mut self,
        other: bool,
        after: After,
        export: Option<(String, String)>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pane) = self.pane().cloned() else {
            return;
        };
        pane.update(cx, |p, cx| p.commit(w, cx));
        let p = pane.read(cx);
        if !p.ready || p.failed {
            self.status = "작업을 연 다음 저장하세요.".into();
            cx.notify();
            return;
        }
        let exporting = export.is_some();
        let (format, extension) = export.unwrap_or_else(|| (String::new(), p.ext.into()));
        let original = p.target.clone().filter(|_| !other && !exporting);
        let prompt = original.is_none().then(|| {
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let parent = p.file.as_deref().and_then(Path::parent).unwrap_or(&home);
            let stem = Path::new(&p.title)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let suffix = if !exporting
                && p.file
                    .as_ref()
                    .and_then(|s| s.extension())
                    .is_some_and(|s| s.eq_ignore_ascii_case(&extension))
            {
                " 사본"
            } else {
                ""
            };
            cx.prompt_for_new_path(parent, Some(&format!("{stem}{suffix}.{extension}")))
        });
        self.busy = true;
        self.saving = true;
        self.project_save = Some((after, exporting));
        self.status = if exporting {
            "내보내는 중…"
        } else {
            "저장 중…"
        }
        .into();
        cx.notify();
        cx.spawn_in(w, async move |desk, cx| {
            let answer = match prompt {
                Some(answer) => answer.await.unwrap_or(Ok(None)),
                None => Ok(original),
            };
            let _ = desk.update_in(cx, |desk, w, cx| {
                let result = answer.and_then(|path| {
                    let Some(mut path) = path else {
                        return Ok(false);
                    };
                    if path.extension().is_none() {
                        path.set_extension(&extension);
                    }
                    pane.read(cx)
                        .send
                        .send(Request::Save(Save {
                            path,
                            format,
                            extension,
                        }))
                        .map_err(|_| anyhow!("도구를 종료해 저장할 수 없습니다."))?;
                    Ok(true)
                });
                if !matches!(result, Ok(true)) {
                    desk.project_save = None;
                    desk.after_save = None;
                    desk.busy = false;
                    desk.saving = false;
                    desk.status.clear();
                    if let Err(error) = result {
                        desk.issue(error, w, cx);
                    }
                    desk.drain_files(w, cx);
                    cx.notify();
                }
            });
        })
        .detach();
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
                                    if let Content::Document(editor, draft) = &mut tab.content {
                                        draft.attach(&editor.read(cx).buffer.doc, lease);
                                    }
                                    desk.history.drafts.remove(i);
                                }
                                Err(e) => desk.issue(e, w, cx),
                            },
                            Ok(recovery::Choice::Project(project)) => {
                                match desk.mount(
                                    project.id,
                                    Source::Recovery(project),
                                    false,
                                    w,
                                    cx,
                                ) {
                                    Ok(()) => {
                                        desk.history.drafts.remove(i);
                                    }
                                    Err(e) => desk.issue(e, w, cx),
                                }
                            }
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
            Action::Tool("templates") => self.show_chooser(true, w, cx),
            Action::Tool("chooser") => self.show_chooser(false, w, cx),
            Action::Tool(id) => {
                if let Err(e) = self.mount(id, Source::New, false, w, cx) {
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

    fn dropped(&mut self, paths: Vec<PathBuf>, w: &mut Window, cx: &mut Context<Self>) {
        if !self.busy
            && let Some(pane) = self.pane()
            && pane.read(cx).accepts_drop(&paths, w)
        {
            pane.update(cx, |p, cx| {
                p.commit(w, cx);
                p.input(Event::Files("drop".into(), paths), cx);
            });
        } else {
            self.load(paths, w, cx);
        }
    }

    pub(crate) fn load(&mut self, paths: Vec<PathBuf>, w: &mut Window, cx: &mut Context<Self>) {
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
        cx.spawn_in(w, async move |this, cx| {
            let mut errors = vec![];
            for path in paths {
                let name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                // Selecting an existing tab must not reread a workbook or
                // paginate an HWP again. Resolve relative paths off the UI
                // thread and keep the final identity check in add().
                let path = cx
                    .background_spawn(async move { path.canonicalize().unwrap_or(path) })
                    .await;
                if this
                    .update_in(cx, |this, w, cx| this.select_open_file(&path, w, cx))
                    .unwrap_or(true)
                {
                    continue;
                }
                let legacy = legacy::Format::from_path(&path);
                #[cfg(not(target_os = "macos"))]
                if let Some(format) = legacy {
                    let file = cx
                        .background_spawn(async move {
                            std::panic::catch_unwind(|| format.snapshot(&path))
                                .map_err(|_| anyhow!("문서 형식을 확인하세요."))?
                        })
                        .await;
                    if this
                        .update_in(cx, |desk, w, cx| {
                            if let Err(e) = file.and_then(|file| {
                                desk.mount("word", Source::Legacy(file), false, w, cx)
                            }) {
                                errors.push(format!("{name}  {e}"));
                            }
                        })
                        .is_err()
                    {
                        return;
                    }
                    continue;
                }
                if legacy.is_none() && !matches!(Kind::from_path(&path),Ok(kind) if kind!=Kind::Pdf)
                {
                    if this
                        .update_in(cx, |desk, w, cx| {
                            let result = engines::for_path(&path)
                                .context("지원하지 않는 파일 형식입니다.")
                                .and_then(|id| desk.mount(id, Source::File(path), false, w, cx));
                            if let Err(e) = result {
                                errors.push(format!("{name}  {e}"));
                            }
                        })
                        .is_err()
                    {
                        return;
                    }
                    continue;
                }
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
            self.save_project(other, after, None, w, cx);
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
        if let Some(pane) = self.pane() {
            pane.update(cx, |p, cx| p.commit(w, cx));
        }
        if after == After::Quit {
            if let Some(i) = self.tabs.iter().position(|t| t.dirty(cx) || t.pending(cx)) {
                self.switch(Some(i), w, cx);
            } else {
                self.queued.clear();
                w.remove_window();
                return;
            }
        }
        let Some(tab) = self.active.and_then(|i| self.tabs.get(i)) else {
            return;
        };
        if tab.pending(cx) {
            self.waiting = Some(after);
            self.busy = true;
            return;
        }
        if !tab.dirty(cx) {
            self.finish(after, w, cx);
            return;
        }
        let question = format!("‘{}’의 변경 사항을 저장할까요?", tab.title(cx));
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
            if let Some(path) = self
                .current()
                .and_then(|e| e.read(cx).buffer.doc.path.clone())
                && let Some(id) = engines::for_path(&path)
                && let Err(e) = self.mount(id, Source::File(path), true, w, cx)
            {
                self.issue(e, w, cx);
            }
        } else if matches!(after, After::Close | After::Quit)
            && let Some(i) = self.active.take()
        {
            self.tabs.remove(i).clear(cx);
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
                if let Some(pane) = self.pane() {
                    pane.update(cx, |p, cx| {
                        p.commit(w, cx);
                        p.input(if redo { Event::Redo } else { Event::Undo }, cx);
                    });
                }
                if let Some(editor) = self.current() {
                    editor.update(cx, |e, cx| e.history(redo, w, cx));
                }
            }
            Command::Zoom(delta) => {
                if let Some(pane) = self.pane() {
                    pane.update(cx, |p, cx| {
                        p.input(
                            Event::Key(engines::api::Key {
                                key: match delta {
                                    0 => "0",
                                    1 => "=",
                                    _ => "-",
                                }
                                .into(),
                                ctrl: true,
                                shift: false,
                                alt: false,
                            }),
                            cx,
                        )
                    });
                }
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
        if self.handle_chooser(event, w, cx) {
            return;
        }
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
            "p" if m.shift => {
                self.show_chooser(false, w, cx);
                cx.stop_propagation();
                return;
            }
            #[cfg(target_os = "macos")]
            "p" => {
                self.print(w, cx);
                cx.stop_propagation();
                return;
            }
            "h" if m.shift => Command::Home,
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
            .map(|root| crate::drop_files::listen(root, w, cx, Self::dropped));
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
                let title = tab.title(cx);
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
                                .when(tab.dirty(cx), |tab| {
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
                                .child(div().truncate().max_w(px(200.)).child(title)),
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
        if let Some(pane) = self.pane() {
            root = root.child(pane.clone());
        } else if let Some(chooser) = &self.chooser {
            root = root.child(chooser.render(cx));
        } else if let Some(editor) = self.current() {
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
                .when(
                    matches!(kind, Kind::Word | Kind::Sheet | Kind::Slides),
                    |b| {
                        b.child(
                            button("layout", Command::FullEditor, cx).child("페이지 · 서식 편집기"),
                        )
                    },
                )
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
                .or_else(|| self.pane().map(|p| p.read(cx).summary.clone()))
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

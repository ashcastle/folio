use crate::{
    actions::{self, Op},
    appkit::{Pdf, Text},
    document::{Document, Kind},
    hangul,
    history::History,
    home, markup, recovery, tools,
    workspace::Workspace,
};
use anyhow::{Result, anyhow, ensure};
use gpui::{
    Context, Focusable, PathPromptOptions, PromptLevel, ScrollHandle, ScrollStrategy, Task,
    UniformListScrollHandle, Window, prelude::*,
};
use objc2_foundation::NSRange;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::mpsc::UnboundedReceiver;

pub struct Tab {
    pub id: usize,
    pub doc: Document,
    draft: recovery::Draft,
    pub editor: Option<Text>,
    pub pdf: Option<Pdf>,
    pub preview: Option<Text>,
    preview_pending: bool,
    pub index: usize,
    pub zoom: i32,
    pub caret: NSRange,
    pub outline: bool,
    pub items: UniformListScrollHandle,
    pub lines: Vec<(usize, String)>,
    pub pdf_page: Option<(usize, usize)>,
    pub length: usize,
    revision: u64,
}
fn outline(text: &str) -> Vec<(usize, String)> {
    let mut offset = 0;
    let mut rows = vec![];
    let mut code = false;
    for line in text.split_inclusive('\n') {
        let mut s = line.trim();
        if s.starts_with("```") || s.starts_with("~~~") {
            code = !code;
        }
        let depth = s.chars().take_while(|c| *c == '#').count();
        if !code && (1..=6).contains(&depth) && s[depth..].starts_with(' ') {
            s = s[depth..].trim();
            rows.push((
                offset,
                format!(
                    "{}{}",
                    "  ".repeat(depth - 1),
                    s.chars().take(72).collect::<String>()
                ),
            ));
        }
        offset += line.encode_utf16().count();
    }
    rows
}

impl Tab {
    fn create(id: usize, doc: Document, w: &mut Window, cx: &mut Context<Desk>) -> Result<Self> {
        let editor = if !doc.fields.is_empty() {
            let text = Text::new(w, cx)?;
            actions::reserve(&text.view);
            Some(text)
        } else {
            None
        };
        let pdf = if doc.kind == Kind::Pdf {
            let page = Pdf::new(&doc.original, w, cx)?;
            actions::reserve(&page.view);
            Some(page)
        } else {
            None
        };
        let organized = !doc.kind.plain() && !doc.fields.is_empty();
        let mut tab = Self {
            draft: recovery::Draft::new(cx),
            id,
            doc,
            editor,
            pdf,
            preview: None,
            preview_pending: false,
            index: 0,
            zoom: 100,
            caret: NSRange::new(0, 0),
            outline: organized,
            items: UniformListScrollHandle::new(),
            lines: vec![],
            revision: 0,
            length: 0,
            pdf_page: None,
        };
        tab.select(0);
        if tab.doc.kind == Kind::Markdown {
            tab.outline = !tab.lines.is_empty();
            if w.viewport_size().width >= gpui::px(815.) {
                tab.toggle_markdown(w, cx)?;
            }
        }
        Ok(tab)
    }
    pub fn zoom_size(&self) -> f64 {
        self.zoom as f64 * 0.16
    }
    pub fn name(&self) -> String {
        let mut result = self.doc.title.replace(['\n', '\r', '\t'], " ");
        if self.doc.dirty() {
            result.push_str(" *");
        }
        result
    }
    pub fn mode(&self) -> bool {
        self.pdf.is_some() || self.preview.is_some()
    }
    fn select(&mut self, index: usize) {
        if let (Some(editor), Some(row)) = (&self.editor, self.doc.fields.get(index)) {
            self.index = index;
            editor.set_text(
                &row.value,
                self.zoom_size(),
                self.doc.kind.plain(),
                row.read_only,
            );
            self.caret = NSRange::new(0, 0);
            self.items.scroll_to_item(index, ScrollStrategy::Nearest);
            self.revision = editor.revision();
            self.edited(false);
        }
    }
    fn update_preview(&mut self) {
        self.preview_pending = false;
        if let (Some(preview), Some(field)) = (&self.preview, self.doc.fields.get(self.index)) {
            preview.layout(&markup::render(&field.value), self.zoom_size());
        }
    }
    fn edited(&mut self, typing: bool) {
        if let Some(field) = self.doc.fields.get(self.index) {
            self.length = field.value.chars().count();
            if self.doc.kind == Kind::Markdown {
                self.lines = outline(&field.value);
                // While typing into a long source, coalesce preview updates
                // until one quiet poll. Dirty state and recovery stay current.
                if typing && self.preview.is_some() && field.value.len() >= 64 * 1024 {
                    self.preview_pending = true;
                } else {
                    self.update_preview();
                }
            }
        }
    }
    fn toggle_markdown(&mut self, w: &mut Window, cx: &mut Context<Desk>) -> Result<()> {
        if self.preview.take().is_none() {
            let preview = Text::new(w, cx)?;
            actions::reserve(&preview.view);
            self.preview = Some(preview);
        }
        self.update_preview();
        Ok(())
    }
    fn sync(&mut self, force: bool) -> bool {
        let mut changed = false;
        if let Some(pdf) = &self.pdf {
            let page = pdf.page();
            if self.pdf_page != Some(page) {
                self.pdf_page = Some(page);
                changed = true;
            }
        }
        let Some(editor) = &self.editor else {
            return changed;
        };
        if force {
            editor.commit_composition();
        }
        if editor.marked() {
            return changed;
        }
        let caret = editor.selection();
        if self.caret != caret {
            self.caret = caret;
            changed = true;
        }
        if force || self.revision != editor.revision() {
            self.revision = editor.revision();
            let before = self.doc.fields[self.index].value.clone();
            self.doc.update(self.index, editor.value());
            if before != self.doc.fields[self.index].value {
                self.draft.record(&self.doc);
                if self.doc.kind != Kind::Pdf {
                    self.pdf = None;
                    self.pdf_page = None;
                }
                self.edited(!force);
                return true;
            }
        }
        if self.preview_pending {
            self.update_preview();
            changed = true;
        }
        changed
    }
    fn scale(&mut self, step: i8) {
        if let Some(pdf) = &mut self.pdf {
            pdf.zoom(step);
            return;
        }
        self.zoom = if step == 0 {
            100
        } else {
            (self.zoom + i32::from(step) * 10).clamp(60, 260)
        };
        if let Some(editor) = &self.editor {
            editor.set_font(self.zoom_size(), self.doc.kind.plain());
        }
        self.update_preview();
    }
    fn insert(&self, op: Op) {
        if self.doc.kind != Kind::Markdown {
            return;
        }
        let Some(editor) = &self.editor else {
            return;
        };
        let range = editor.selection();
        if let Op::Emphasis(bold) = op {
            let s = editor.value();
            let span = s
                .encode_utf16()
                .skip(range.location)
                .take(range.length)
                .collect::<Vec<_>>();
            let inner = if span.is_empty() {
                if bold {
                    "굵게".into()
                } else {
                    "기울임".into()
                }
            } else {
                String::from_utf16_lossy(&span)
            };
            let marker = if bold { "**" } else { "*" };
            editor.insert(&format!("{marker}{inner}{marker}"));
            editor.locate(NSRange::new(
                range.location + marker.len(),
                inner.encode_utf16().count(),
            ));
        } else if op == Op::Table {
            editor.insert("\n\n| 항목 | 내용 |\n| --- | --- |\n|  |  |\n");
        }
    }
}
#[derive(Clone, Copy)]
enum After {
    Stay,
    Close,
    Quit,
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Surface {
    Home,
    Document,
    Workspace,
}
pub struct Desk {
    pub surface: Surface,
    pub history: History,
    pub workspace: Option<Workspace>,
    quit_after_workspace: bool,
    failed_models: Vec<(tools::ModelExit, Option<PathBuf>)>,
    solid_fallback: bool,
    pub tabs: Vec<Tab>,
    pub active: usize,
    pub menu: Option<usize>,
    pub menu_focus: gpui::FocusHandle,
    pub menu_row: Option<usize>,
    pub hint: Option<&'static str>,
    pub status: String,
    pub busy: bool,
    saving: bool,
    #[cfg(feature = "visual-tests")]
    pub(crate) qa_accept_save_as: bool,
    after_save: Option<Op>,
    pub tab_scroll: ScrollHandle,
    pub strip_width: gpui::Pixels,
    pub menu_scroll: ScrollHandle,
    next: usize,
    queued: Vec<PathBuf>,
    _open_files: Task<()>,
    _poll: Task<()>,
}

impl Desk {
    pub fn new(
        paths: Vec<PathBuf>,
        mut incoming: UnboundedReceiver<Vec<PathBuf>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        recovery::discover(cx, |desk| &mut desk.history);
        let owner = cx.weak_entity();
        w.on_window_should_close(cx, move |w, cx| {
            owner
                .update(cx, |desk, cx| {
                    desk.run(Op::Quit, w, cx);
                    false
                })
                .unwrap_or(true)
        });
        if !paths.is_empty() {
            cx.on_next_frame(w, move |desk, w, cx| desk.load(paths, w, cx));
        }
        // Finder sends open events to an already running app. Wake the window
        // immediately, without waiting for the AppKit sync interval.
        let open_files = cx.spawn_in(w, async move |this, cx| {
            while let Some(mut paths) = incoming.recv().await {
                while let Ok(more) = incoming.try_recv() {
                    paths.extend(more);
                }
                if this
                    .update_in(cx, |desk, w, cx| desk.load(paths, w, cx))
                    .is_err()
                {
                    break;
                }
            }
        });
        let poll = cx.spawn_in(w, async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(180))
                    .await;
                if this
                    .update_in(cx, |desk, w, cx| {
                        if !desk.busy {
                            desk.check_models(w, cx);
                            desk.handle_workspace(w, cx);
                        }
                        if !desk.busy && !desk.queued.is_empty() {
                            let paths = std::mem::take(&mut desk.queued);
                            desk.load(paths, w, cx);
                        }
                        if !desk.busy && desk.current_mut().is_some_and(|tab| tab.sync(false)) {
                            desk.status.clear();
                            desk.changed(w, cx);
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        });
        let desk = Self {
            surface: Surface::Home,
            history: if cfg!(feature = "visual-tests") {
                History::default()
            } else {
                History::load()
            },
            workspace: None,
            quit_after_workspace: false,
            failed_models: Vec::new(),
            solid_fallback: false,
            tabs: vec![],
            active: 0,
            menu: None,
            menu_focus: cx.focus_handle(),
            menu_row: None,
            hint: None,
            status: String::new(),
            busy: false,
            saving: false,
            #[cfg(feature = "visual-tests")]
            qa_accept_save_as: false,
            after_save: None,
            tab_scroll: ScrollHandle::new(),
            strip_width: gpui::px(0.),
            menu_scroll: ScrollHandle::new(),
            next: 1,
            queued: Vec::new(),
            _open_files: open_files,
            _poll: poll,
        };
        w.focus(&desk.menu_focus, cx);
        desk.changed(w, cx);
        desk
    }
    pub fn current(&self) -> Option<&Tab> {
        if self.surface != Surface::Document {
            return None;
        }
        self.tabs.get(self.active)
    }
    fn current_mut(&mut self) -> Option<&mut Tab> {
        if self.surface != Surface::Document {
            return None;
        }
        self.tabs.get_mut(self.active)
    }
    fn changed(&self, w: &mut Window, cx: &mut Context<Self>) {
        w.set_window_title(
            &self
                .current()
                .map(|t| format!("{} - Folio", t.name()))
                .unwrap_or_else(|| {
                    if self.surface == Surface::Workspace {
                        "편집기 - Folio".into()
                    } else {
                        "Folio".into()
                    }
                }),
        );
        w.set_window_edited(self.tabs.iter().any(|tab| tab.doc.dirty()));
        cx.notify();
    }
    fn focus(&self, w: &mut Window, cx: &mut Context<Self>) {
        cx.on_next_frame(w, |desk, w, cx| {
            if desk.menu.is_none()
                && desk.surface == Surface::Workspace
                && let Some(workspace) = &desk.workspace
            {
                w.focus(&workspace.view.focus_handle(cx), cx);
            } else if desk.menu.is_none()
                && let Some(tab) = desk.current()
            {
                if let Some(pdf) = &tab.pdf {
                    if pdf.proof.is_some() {
                        w.focus(&desk.menu_focus, cx);
                    } else {
                        w.focus(&pdf.view.focus_handle(cx), cx);
                    }
                } else if let Some(t) = &tab.editor {
                    t.focus(w, cx);
                }
            }
        });
    }
    fn switch(&mut self, index: usize, w: &mut Window, cx: &mut Context<Self>) {
        if index >= self.tabs.len() {
            return;
        }
        if let Some(tab) = self.current_mut() {
            tab.sync(true);
        }
        self.surface = Surface::Document;
        self.active = index;
        self.menu = None;
        self.hint = None;
        self.tab_scroll.scroll_to_item(index);
        self.status.clear();
        self.focus(w, cx);
        self.changed(w, cx);
    }
    pub fn add(&mut self, doc: Document, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        if let Some(i) = self.tabs.iter().position(|tab| {
            doc.source_path().is_some() && tab.doc.source_path() == doc.source_path()
        }) {
            self.switch(i, w, cx);
            return Ok(());
        }
        let tab = Tab::create(self.next, doc, w, cx)?;
        self.next += 1;
        if let Some(path) = tab.doc.source_path() {
            self.history.record(path);
        }
        self.tabs.push(tab);
        self.switch(self.tabs.len() - 1, w, cx);
        Ok(())
    }
    fn blank(&mut self, kind: Kind, w: &mut Window, cx: &mut Context<Self>) {
        let doc = Document::blank(kind, self.next);
        if let Err(e) = doc.and_then(|doc| self.add(doc, w, cx)) {
            self.issue(e, w, cx);
        }
    }
    fn issue(&mut self, error: anyhow::Error, w: &mut Window, cx: &mut Context<Self>) {
        self.busy = false;
        self.saving = false;
        self.after_save = None;
        self.status = format!("{error}");
        drop(w.prompt(
            PromptLevel::Warning,
            "작업을 마치지 못했습니다.",
            Some(&self.status),
            &["확인"],
            cx,
        ));
        self.changed(w, cx);
    }
    fn pick(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("열기".into()),
        });
        self.busy = true;
        cx.spawn_in(w, async move |this, cx| {
            let answer = paths.await;
            let _ = this.update_in(cx, |desk, w, cx| {
                desk.busy = false;
                match answer {
                    Ok(Ok(Some(paths))) => desk.load(paths, w, cx),
                    Ok(Err(e)) => desk.issue(e, w, cx),
                    _ => {
                        desk.status.clear();
                        desk.changed(w, cx);
                    }
                }
            });
        })
        .detach();
    }
    pub fn load(&mut self, paths: Vec<PathBuf>, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            self.queued.extend(paths);
            return;
        }
        let mut docs = vec![];
        for path in paths {
            if Kind::from_path(&path).is_ok() || crate::legacy::Format::from_path(&path).is_some() {
                docs.push(path);
            } else {
                let id = if tools::solid_path(&path) {
                    "solid"
                } else {
                    "editor"
                };
                if let Err(e) = self.tool(id, Some(&path), w, cx) {
                    self.issue(e, w, cx);
                }
            }
        }
        if docs.is_empty() {
            return;
        }
        let paths = docs;
        self.busy = true;
        self.status = "문서를 여는 중…".into();
        self.changed(w, cx);
        cx.spawn_in(w, async move |this, cx| {
            let mut errors = Vec::new();
            let mut warnings = Vec::new();
            for path in paths {
                let name = path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                let exists = this
                    .update_in(cx, |desk, w, cx| {
                        if let Some(pos) = desk
                            .tabs
                            .iter()
                            .position(|t| t.doc.source_path() == Some(path.as_path()))
                        {
                            desk.switch(pos, w, cx);
                            return true;
                        }
                        false
                    })
                    .unwrap_or(true);
                if exists {
                    continue;
                }
                let doc = cx
                    .background_spawn(async move {
                        std::panic::catch_unwind(|| Document::open(&path))
                            .map_err(|_| anyhow!("문서 형식을 확인하세요."))?
                    })
                    .await;
                if this
                    .update_in(cx, |desk, w, cx| {
                        match doc.and_then(|d| desk.add(d, w, cx)) {
                            Ok(()) => {
                                if let Some(info) =
                                    desk.current().and_then(|tab| tab.doc.import.as_ref())
                                {
                                    warnings.extend(
                                        info.warnings
                                            .iter()
                                            .map(|message| format!("{name}\n{message}")),
                                    );
                                }
                            }
                            Err(e) => errors.push(format!("{name}  {e}")),
                        }
                    })
                    .is_err()
                {
                    return;
                }
            }
            let _ = this.update_in(cx, |desk, w, cx| {
                desk.busy = false;
                desk.status.clear();
                if desk.current().is_some_and(|tab| tab.doc.import.is_some()) {
                    desk.status =
                        "가져온 문서입니다. 원본을 유지하고 새 사본으로 저장합니다.".into();
                }
                if !errors.is_empty() {
                    errors.extend(warnings);
                    desk.issue(anyhow!("{}", errors.join("\n")), w, cx);
                } else if !warnings.is_empty() {
                    drop(w.prompt(
                        PromptLevel::Warning,
                        "가져온 문서의 서식을 확인하세요.",
                        Some(&warnings.join("\n\n")),
                        &["확인"],
                        cx,
                    ));
                }
                desk.changed(w, cx);
            });
        })
        .detach();
    }
    fn save(&mut self, other: bool, after: After, w: &mut Window, cx: &mut Context<Self>) {
        let Some(tab) = self.current_mut() else {
            return;
        };
        tab.sync(true);
        let id = tab.id;
        let doc = tab.doc.clone();
        let pick = other || doc.path.is_none() || doc.kind == Kind::Hwp;
        let (prompt, destination) = if pick {
            let fallback = std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/"));
            let folder = doc
                .source_path()
                .and_then(Path::parent)
                .unwrap_or(&fallback);
            let suggested = if other || (doc.kind == Kind::Hwp && doc.path.is_some()) {
                format!(
                    "{} 사본.{}",
                    Path::new(&doc.title)
                        .file_stem()
                        .unwrap_or_default()
                        .to_string_lossy(),
                    doc.kind.ext()
                )
            } else {
                doc.title.clone()
            };
            // Only the offscreen check can answer a single system file picker.
            // It still uses the suggested name and the normal save transaction.
            #[cfg(feature = "visual-tests")]
            let accept = std::mem::take(&mut self.qa_accept_save_as);
            #[cfg(not(feature = "visual-tests"))]
            let accept = false;
            if accept {
                (None, Some(folder.join(&suggested)))
            } else {
                (Some(cx.prompt_for_new_path(folder, Some(&suggested))), None)
            }
        } else {
            (None, doc.path.clone())
        };
        self.busy = true;
        self.saving = matches!(after, After::Stay);
        self.status = "저장 중…".into();
        self.changed(w, cx);
        cx.spawn_in(w, async move |this, cx| {
            let path = match prompt {
                Some(prompt) => match prompt.await {
                    Ok(Ok(chosen)) => chosen,
                    Ok(Err(e)) => {
                        let _ = this.update_in(cx, |desk, w, cx| desk.issue(e, w, cx));
                        return;
                    }
                    Err(_) => None,
                },
                None => destination,
            };
            let Some(mut path) = path else {
                let _ = this.update_in(cx, |desk, w, cx| {
                    desk.busy = false;
                    desk.saving = false;
                    desk.after_save = None;
                    desk.status.clear();
                    desk.changed(w, cx);
                });
                return;
            };
            if path.extension().is_none() {
                path.set_extension(doc.kind.ext());
            }
            let result = cx
                .background_spawn(async move {
                    std::panic::catch_unwind(|| doc.save(&path))
                        .map_err(|_| anyhow!("문서 저장 중 오류가 발생했습니다."))?
                })
                .await;
            let _ = this.update_in(cx, |desk, w, cx| {
                desk.busy = false;
                desk.saving = false;
                let pending = desk.after_save.take();
                let Some(tab) = desk.current_mut().filter(|t| t.id == id) else {
                    return;
                };
                match result {
                    Ok(mut saved) => {
                        // Do not lose a keystroke that arrived during serialization.
                        tab.sync(true);
                        let current = tab.index;
                        if let Some(field) = tab.doc.fields.get(current) {
                            saved.update(current, field.value.to_string());
                        }
                        let old_kind = tab.doc.kind;
                        tab.doc = saved;
                        tab.draft.record(&tab.doc);
                        if old_kind != tab.doc.kind {
                            tab.preview = None;
                            tab.outline = false;
                        }
                        // sync() already rendered the current Markdown, even
                        // if the user typed again while the save was running.
                        if old_kind != Kind::Markdown || tab.doc.kind != old_kind {
                            tab.edited(false);
                        }
                        if tab.doc.dirty() {
                            desk.status = "저장 후 추가로 입력한 내용이 있습니다.".into();
                        } else {
                            let path = tab.doc.path.clone();
                            if let Some(path) = path {
                                desk.history.record(&path);
                            }
                            desk.status = "저장됨".into();
                            if let Some(op) = pending {
                                desk.run(op, w, cx);
                                return;
                            }
                            desk.finish(after, w, cx);
                        }
                    }
                    Err(e) => desk.issue(e, w, cx),
                }
                desk.changed(w, cx);
            });
        })
        .detach();
    }
    fn finish(&mut self, after: After, w: &mut Window, cx: &mut Context<Self>) {
        if matches!(after, After::Stay) {
            return;
        }
        if !self.tabs.is_empty() {
            self.tabs.remove(self.active).draft.clear();
        }
        if self.tabs.is_empty() {
            self.active = 0;
            if matches!(after, After::Quit) {
                w.remove_window();
            } else {
                self.show(Surface::Home, w, cx);
            }
            return;
        }
        let next = self.active.min(self.tabs.len() - 1);
        self.switch(next, w, cx);
        if matches!(after, After::Quit) {
            self.close(after, w, cx);
        }
    }
    fn close(&mut self, after: After, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        if let Some(tab) = self.current_mut() {
            tab.sync(true);
        }
        if matches!(after, After::Quit) {
            if let Some(index) = self.tabs.iter().position(|t| t.doc.dirty()) {
                self.switch(index, w, cx);
            } else {
                w.remove_window();
                return;
            }
        }
        let Some(tab) = self.current() else {
            if !self.tabs.is_empty() {
                self.switch(self.active, w, cx);
            } else if self.workspace.is_some() {
                self.show(Surface::Workspace, w, cx);
            } else {
                w.remove_window();
            }
            return;
        };
        if !tab.doc.dirty() {
            self.finish(after, w, cx);
            return;
        }
        self.busy = true;
        let question = format!(
            "‘{}’의 변경 사항을 저장할까요?",
            self.tabs[self.active].doc.title
        );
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
        cx.spawn_in(w, async move |this, cx| {
            let answer = answer.await.unwrap_or(1);
            let _ = this.update_in(cx, |desk, w, cx| {
                desk.busy = false;
                match answer {
                    0 => desk.save(false, after, w, cx),
                    2 => desk.finish(after, w, cx),
                    _ => desk.focus(w, cx),
                }
                desk.changed(w, cx);
            });
        })
        .detach();
    }

    fn preview(&mut self, print: bool, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        let Some(tab) = self.current_mut() else {
            return Ok(());
        };
        tab.sync(true);
        if print {
            if let Some(pdf) = &tab.pdf {
                return pdf.print();
            }
            if tab.doc.kind.plain() {
                if let Some(view) = tab.preview.as_ref().or(tab.editor.as_ref()) {
                    view.print();
                }
                return Ok(());
            }
        }
        if tab.doc.kind == Kind::Markdown {
            tab.toggle_markdown(w, cx)?;
            self.focus(w, cx);
            return Ok(());
        }
        if !matches!(tab.doc.kind, Kind::Hwp | Kind::Hwpx) {
            if print {
                self.status =
                    "문서 전체 인쇄는 파일 메뉴에서 Folio 편집기로 열어 진행하세요.".into();
            }
            return Ok(());
        }
        if tab.pdf.take().is_some() {
            tab.pdf_page = None;
            self.focus(w, cx);
            return Ok(());
        }
        let id = tab.id;
        let doc = tab.doc.clone();
        self.busy = true;
        self.status = "인쇄할 페이지를 준비하는 중…".into();
        cx.spawn_in(w, async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    std::panic::catch_unwind(|| hangul::preview(&doc.bytes()?))
                        .map_err(|_| anyhow!("문서의 미리 보기를 만들 수 없습니다."))?
                })
                .await;
            let _ = this.update_in(cx, |desk, w, cx| {
                desk.busy = false;
                desk.status.clear();
                let Some(tab) = desk.current_mut().filter(|t| t.id == id) else {
                    return;
                };
                let revision = tab.revision;
                tab.sync(true);
                if revision != tab.revision {
                    desk.status = "입력한 내용을 반영하려면 미리 보기를 다시 여세요.".into();
                } else {
                    match result.and_then(|bytes| {
                        let mut pdf = Pdf::new(&bytes, w, cx)?;
                        pdf.render_page(0)?;
                        Ok(pdf)
                    }) {
                        Ok(view) => {
                            tab.pdf_page = Some(view.page());
                            tab.pdf = Some(view);
                            desk.focus(w, cx);
                            if print {
                                cx.on_next_frame(w, |desk, w, cx| {
                                    if let Some(tab) = desk.current()
                                        && let Some(pdf) = &tab.pdf
                                        && let Err(e) = pdf.print()
                                    {
                                        desk.issue(e, w, cx);
                                    }
                                });
                            }
                        }
                        Err(e) => desk.issue(e, w, cx),
                    }
                }
                desk.changed(w, cx);
            });
        })
        .detach();
        Ok(())
    }
    fn navigate(&mut self, index: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(tab) = self.current_mut() else {
            return;
        };
        if tab.pdf.is_some() {
            return;
        }
        tab.sync(true);
        if tab.doc.kind == Kind::Markdown {
            if let (Some((offset, _)), Some(editor)) = (tab.lines.get(index), tab.editor.as_ref()) {
                editor.locate(NSRange::new(*offset, 0));
                tab.items.scroll_to_item(index, ScrollStrategy::Nearest);
            }
        } else if index != tab.index {
            tab.select(index);
        }
        self.focus(w, cx);
    }
    fn show(&mut self, surface: Surface, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(tab) = self.current_mut() {
            tab.sync(true);
        }
        self.menu = None;
        self.hint = None;
        self.surface = surface;
        self.status.clear();
        if surface == Surface::Home {
            w.focus(&self.menu_focus, cx);
        } else {
            self.focus(w, cx);
        }
        self.changed(w, cx);
    }
    fn check_models(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        // A pending load/save owns the window. Process failures once it is free.
        for (exit, path) in std::mem::take(&mut self.failed_models) {
            match exit {
                tools::ModelExit::Closed => {}
                tools::ModelExit::InvalidInput => {
                    self.issue(anyhow!(tools::MODEL_INPUT_ERROR), w, cx)
                }
                tools::ModelExit::Failed => self.issue(anyhow!(tools::MODEL_FAILED), w, cx),
                tools::ModelExit::Retry => {
                    // An import failure can be specific to a single model.
                    self.solid_fallback |= path.is_none();
                    if let Err(error) = self.panel("solid", path.as_deref(), w, cx) {
                        self.issue(error, w, cx);
                    }
                }
            }
        }
    }
    pub(crate) fn tool(
        &mut self,
        id: &str,
        path: Option<&Path>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        if id == "solid" && !self.solid_fallback && tools::solid_helper().is_file() {
            let model = tools::open_model(path, cx, |desk, file| desk.history.record_opened(file));
            let path = path.map(Path::to_path_buf);
            cx.spawn_in(w, async move |this, cx| {
                let exit = model.await;
                let _ = this.update_in(cx, |desk, _, cx| {
                    if desk.status == tools::MODEL_STATUS {
                        desk.status.clear();
                        cx.notify();
                    }
                    if exit != tools::ModelExit::Closed {
                        desk.failed_models.push((exit, path));
                    }
                });
            })
            .detach();
            self.status = tools::MODEL_STATUS.into();
            self.changed(w, cx);
            return Ok(());
        }
        self.panel(id, path, w, cx)
    }
    pub(crate) fn panel(
        &mut self,
        id: &str,
        path: Option<&Path>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        if let Some(path) = path {
            let attr = path.metadata()?;
            ensure!(
                attr.is_file() && attr.len() <= 512 * 1024 * 1024,
                "512MB 이하의 일반 파일을 선택하세요."
            );
        }
        if self.workspace.is_none() {
            self.workspace = Some(Workspace::new(w, cx)?);
        }
        self.show(Surface::Workspace, w, cx);
        if let Some(workspace) = &self.workspace
            && id != "resume"
        {
            workspace.send(id, path);
        }
        Ok(())
    }
    pub fn home_action(&mut self, action: home::Action, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        match action {
            home::Action::New(kind) => self.run(Op::New(kind), w, cx),
            home::Action::Open => self.run(Op::Open, w, cx),
            home::Action::Tool(id) => self.run(Op::Tool(id), w, cx),
            home::Action::Recover(i) => {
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
                                    tab.draft.attach(&tab.doc, lease);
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

                        cx.notify();
                    });
                })
                .detach();
            }
            home::Action::Recent(i) => {
                let file = self.history.lookup(i, cx);
                cx.spawn_in(w, async move |this, cx| {
                    let path = file.await;
                    let _ = this.update_in(cx, |desk, w, cx| match path {
                        Some(path) => desk.load(vec![path], w, cx),
                        None => desk.issue(
                            anyhow!("파일이 이동되었거나 접근할 수 없습니다. 파일 열기로 다시 선택하세요."),
                            w,
                            cx,
                        ),
                    });
                }).detach();
            }
            home::Action::Forget(i) => {
                self.history.forget(i);
                cx.notify();
            }
            home::Action::Clear => {
                self.history.clear();
                cx.notify();
            }
        }
    }
    fn handle_workspace(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(workspace) = &self.workspace else {
            return;
        };
        match workspace.event() {
            1 => {
                self.workspace = None;
                if self.surface == Surface::Workspace {
                    self.show(Surface::Home, w, cx);
                }
                if std::mem::take(&mut self.quit_after_workspace) {
                    self.close(After::Quit, w, cx);
                }
            }
            2 => self.show(Surface::Home, w, cx),
            3 => self.run(Op::Tool("solid"), w, cx),
            4 => {
                self.workspace = None;
                self.quit_after_workspace = false;
                self.show(Surface::Home, w, cx);
                self.issue(anyhow!("편집기 프로세스가 종료됐습니다. 페이지 · 서식 편집기에서 복구 사본을 확인하세요."),w,cx);
            }
            _ => {}
        }
    }
    fn open_full(&mut self, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        let tab = self
            .current()
            .ok_or_else(|| anyhow!("먼저 문서를 여세요."))?;
        let path = tab
            .doc
            .path
            .clone()
            .ok_or_else(|| anyhow!("문서를 먼저 저장하세요."))?;
        ensure!(!tab.doc.dirty(), "변경 사항을 먼저 저장하세요.");
        self.tool("editor", Some(&path), w, cx)
    }
    pub fn run(&mut self, op: Op, w: &mut Window, cx: &mut Context<Self>) {
        let menu = self.menu.take();
        self.hint = None;
        if menu.is_some()
            && !matches!(
                op,
                Op::Dismiss | Op::ShowMenu(_) | Op::Close | Op::Quit | Op::Open
            )
        {
            self.focus(w, cx);
        }
        match op {
            Op::Maximize => w.zoom_window(),
            Op::Minimize => w.minimize_window(),
            Op::Dismiss => {
                if menu.is_some() {
                    self.focus(w, cx);
                }
            }
            Op::ShowMenu(i) => {
                if menu != Some(i) {
                    self.menu = Some(i);
                    self.menu_row = None;
                    self.menu_scroll = ScrollHandle::new();
                    w.focus(&self.menu_focus, cx);
                } else {
                    self.focus(w, cx);
                }
            }
            _ if self.busy => {
                if self.saving
                    && self.after_save != Some(Op::Quit)
                    && matches!(
                        op,
                        Op::Quit
                            | Op::Home
                            | Op::New(_)
                            | Op::Tool(_)
                            | Op::Tab(_)
                            | Op::Switch(_)
                            | Op::Drop(_)
                            | Op::Close
                    )
                {
                    self.after_save = Some(op);
                }
                cx.notify();
                return;
            }
            Op::Home => self.show(Surface::Home, w, cx),
            Op::Tool(id) => {
                if let Err(e) = self.tool(id, None, w, cx) {
                    self.issue(e, w, cx);
                }
            }
            Op::Quit | Op::DropWorkspace if self.workspace.is_some() => {
                // Review dirty, parked and pending Studio tabs first. Only a
                // successful close acknowledgement may continue native quit.
                self.quit_after_workspace = op == Op::Quit;
                self.show(Surface::Workspace, w, cx);
                if let Some(workspace) = &self.workspace {
                    workspace.send("quit", None);
                }
                return;
            }
            Op::DropWorkspace => {}
            Op::Save | Op::SaveAs | Op::Print | Op::Close | Op::Open
                if self.surface == Surface::Workspace =>
            {
                let action = match op {
                    Op::Save => "save",
                    Op::SaveAs => "save-as",
                    Op::Open => "open",
                    Op::Close => "home",
                    _ => "print",
                };
                if let Some(workspace) = &self.workspace {
                    workspace.send(action, None);
                }
            }
            Op::New(kind) => self.blank(kind, w, cx),
            Op::Open => self.pick(w, cx),
            Op::Save | Op::SaveAs => self.save(
                op == Op::SaveAs || self.current().is_some_and(|tab| tab.doc.kind == Kind::Pdf),
                After::Stay,
                w,
                cx,
            ),
            Op::Close | Op::Quit => {
                self.close(
                    if op == Op::Quit {
                        After::Quit
                    } else {
                        After::Close
                    },
                    w,
                    cx,
                );
                return;
            }
            Op::Drop(index) => {
                if index < self.tabs.len() {
                    self.switch(index, w, cx);
                    self.close(After::Close, w, cx);
                }
                return;
            }
            Op::Switch(offset) => {
                let count = self.tabs.len() + usize::from(self.workspace.is_some());
                if count > 0 {
                    let start = match self.surface {
                        Surface::Home if offset > 0 => -1,
                        Surface::Home => 0,
                        Surface::Workspace => self.tabs.len() as isize,
                        Surface::Document => self.active as isize,
                    };
                    let index = (start + offset).rem_euclid(count as isize) as usize;
                    if index == self.tabs.len() {
                        self.show(Surface::Workspace, w, cx);
                    } else {
                        self.switch(index, w, cx);
                    }
                }
            }
            Op::Tab(i) => self.switch(i, w, cx),
            Op::Row(i) => self.navigate(i, w, cx),
            Op::Step(direction) => {
                if let Some(tab) = self.current_mut() {
                    if let Some(pdf) = &mut tab.pdf {
                        let result = pdf.turn(direction > 0);
                        tab.pdf_page = Some(pdf.page());
                        if let Err(e) = result {
                            self.issue(e, w, cx);
                        }
                    } else {
                        let n = tab.items_count();
                        let i = tab
                            .selected()
                            .unwrap_or(0)
                            .saturating_add_signed(direction as isize);
                        if n != 0 {
                            self.navigate(i.min(n - 1), w, cx);
                        }
                    }
                }
            }
            Op::Outline => {
                if let Some(tab) = self.current_mut()
                    && tab.pdf.is_none()
                    && (!tab.doc.kind.plain() || tab.doc.kind == Kind::Markdown)
                {
                    tab.outline = !tab.outline;
                }
            }
            Op::Zoom(delta) => {
                if let Some(tab) = self.current_mut() {
                    tab.scale(delta);
                }
            }
            Op::Preview | Op::Print => {
                if let Err(e) = self.preview(op == Op::Print, w, cx) {
                    self.issue(e, w, cx);
                }
            }
            Op::Info => {
                drop(w.prompt(
                    PromptLevel::Info,
                    "Folio  ·  문서 편집기",
                    Some(concat!(
                        "Rust · GPUI · AppKit\n텍스트와 Markdown을 편집하고 한글, 워드, 스프레드시트, 슬라이드의 문단과 셀을 수정합니다. PDF는 읽기 전용입니다.\n\n",
                        "DOC·RTF·ODT는 DOCX 사본으로 가져옵니다. PPT·ODP를 PPTX 사본으로 가져오려면 LibreOffice가 필요합니다. 한글 HWP 문서는 사본으로 저장합니다.\n\n",
                        "전체 레이아웃 편집은 파일 메뉴의 페이지 · 서식 편집기를 사용하세요."
                    )),
                    &["확인"],
                    cx,
                ));
            }
            Op::Reveal => {
                if let Some(tab) = self.current()
                    && let Some(path) = &tab.doc.path
                {
                    cx.reveal_path(path);
                }
            }
            Op::Compatibility => {
                if let Some(tab) = self.current_mut() {
                    tab.sync(true);
                }
                if let Err(e) = self.open_full(w, cx) {
                    self.issue(e, w, cx);
                }
            }
            Op::Edit(edit) => {
                if let Some(tab) = self.current_mut() {
                    if let Some(pdf) = &tab.pdf {
                        pdf.command(edit);
                    } else if let Some(preview) = &tab.preview
                        && preview.focused()
                    {
                        preview.command(edit);
                    } else if let Some(editor) = &tab.editor {
                        editor.command(edit);
                    }
                    tab.sync(false);
                }
            }
            Op::Emphasis(_) | Op::Table => {
                if let Some(tab) = self.current_mut()
                    && tab.doc.kind == Kind::Markdown
                {
                    tab.sync(true);
                    tab.insert(op);
                    tab.sync(false);
                    self.focus(w, cx);
                }
            }
        }
        self.changed(w, cx);
    }
}
impl Tab {
    pub fn items_count(&self) -> usize {
        if self.doc.kind == Kind::Markdown {
            self.lines.len()
        } else if self.doc.kind.plain() {
            0
        } else {
            self.doc.fields.len()
        }
    }
    pub fn selected(&self) -> Option<usize> {
        if self.doc.kind == Kind::Markdown {
            self.lines
                .partition_point(|(off, _)| *off <= self.caret.location)
                .checked_sub(1)
        } else {
            Some(self.index)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn anchors_use_native_utf16_indices_and_skip_fenced_headings() {
        let source = "# 머리말\n👩‍🔧\n```md\n# 코드\n```\n### 다음\n";
        let rows = outline(source);
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[1].0,
            source.split("###").next().unwrap().encode_utf16().count()
        );
        assert_eq!(rows[1].1, "    다음");
    }
}

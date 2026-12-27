use crate::{
    actions::{self, Op},
    appkit::{Pdf, Text},
    document::{Document, Kind},
    hangul, markup,
};
use anyhow::{Result, anyhow, ensure};
use gpui::{
    Context, Focusable, PathPromptOptions, PromptLevel, ScrollHandle, ScrollStrategy, Task,
    UniformListScrollHandle, Window, prelude::*,
};
use objc2_foundation::NSRange;
use std::{
    path::{Path, PathBuf},
    sync::mpsc::Receiver,
    time::Duration,
};

pub struct Tab {
    pub id: usize,
    pub doc: Document,
    pub editor: Option<Text>,
    pub pdf: Option<Pdf>,
    pub preview: Option<Text>,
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
            id,
            doc,
            editor,
            pdf,
            preview: None,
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
            self.edited();
        }
    }
    fn edited(&mut self) {
        if let Some(field) = self.doc.fields.get(self.index) {
            self.length = field.value.chars().count();
            if self.doc.kind == Kind::Markdown {
                self.lines = outline(&field.value);
                if let Some(preview) = &self.preview {
                    preview.layout(&markup::render(&field.value), self.zoom_size());
                }
            }
        }
    }
    fn toggle_markdown(&mut self, w: &mut Window, cx: &mut Context<Desk>) -> Result<()> {
        if self.preview.take().is_none() {
            let preview = Text::new(w, cx)?;
            actions::reserve(&preview.view);
            self.preview = Some(preview);
            self.edited();
        }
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
                if self.doc.kind != Kind::Pdf {
                    self.pdf = None;
                    self.pdf_page = None;
                }
                self.edited();
                changed = true;
            }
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
        if self.preview.is_some() {
            self.edited();
        }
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
pub struct Desk {
    pub tabs: Vec<Tab>,
    pub active: usize,
    pub menu: Option<usize>,
    pub menu_focus: gpui::FocusHandle,
    pub menu_row: Option<usize>,
    pub hint: Option<&'static str>,
    pub status: String,
    pub busy: bool,
    pub tab_scroll: ScrollHandle,
    pub strip_width: gpui::Pixels,
    pub menu_scroll: ScrollHandle,
    next: usize,
    queued: Vec<PathBuf>,
    _poll: Task<()>,
}

impl Desk {
    pub fn new(
        paths: Vec<PathBuf>,
        incoming: Receiver<Vec<PathBuf>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let owner = cx.weak_entity();
        w.on_window_should_close(cx, move |w, cx| {
            owner
                .update(cx, |desk, cx| {
                    desk.run(Op::Quit, w, cx);
                    false
                })
                .unwrap_or(true)
        });
        let poll = cx.spawn_in(w, async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(180))
                    .await;
                if this
                    .update_in(cx, |desk, w, cx| {
                        for files in incoming.try_iter() {
                            desk.queued.extend(files);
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
        let mut desk = Self {
            tabs: vec![],
            active: 0,
            menu: None,
            menu_focus: cx.focus_handle(),
            menu_row: None,
            hint: None,
            status: String::new(),
            busy: false,
            tab_scroll: ScrollHandle::new(),
            strip_width: gpui::px(0.),
            menu_scroll: ScrollHandle::new(),
            next: 1,
            queued: paths,
            _poll: poll,
        };
        if desk.queued.is_empty() {
            desk.blank(Kind::Markdown, w, cx);
        }
        desk
    }
    pub fn current(&self) -> Option<&Tab> {
        self.tabs.get(self.active)
    }
    fn current_mut(&mut self) -> Option<&mut Tab> {
        self.tabs.get_mut(self.active)
    }
    fn changed(&self, w: &mut Window, cx: &mut Context<Self>) {
        w.set_window_title(
            &self
                .current()
                .map(|t| format!("{} - Folio", t.name()))
                .unwrap_or_else(|| "Folio".to_owned()),
        );
        w.set_window_edited(self.tabs.iter().any(|tab| tab.doc.dirty()));
        cx.notify();
    }
    fn focus(&self, w: &mut Window, cx: &mut Context<Self>) {
        cx.on_next_frame(w, |desk, w, cx| {
            if desk.menu.is_none()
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
        self.active = index;
        self.menu = None;
        self.hint = None;
        self.tab_scroll.scroll_to_item(index);
        self.status.clear();
        self.focus(w, cx);
        self.changed(w, cx);
    }
    pub fn add(&mut self, doc: Document, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        if let Some(i) = self
            .tabs
            .iter()
            .position(|tab| doc.path.is_some() && tab.doc.path == doc.path)
        {
            self.switch(i, w, cx);
            return Ok(());
        }
        let tab = Tab::create(self.next, doc, w, cx)?;
        self.next += 1;
        self.tabs.push(tab);
        self.switch(self.tabs.len() - 1, w, cx);
        Ok(())
    }
    fn blank(&mut self, kind: Kind, w: &mut Window, cx: &mut Context<Self>) {
        let doc = Document::blank(kind, self.next);
        if let Err(e) = self.add(doc, w, cx) {
            self.issue(e, w, cx);
        }
    }
    fn issue(&mut self, error: anyhow::Error, w: &mut Window, cx: &mut Context<Self>) {
        self.busy = false;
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
    fn load(&mut self, paths: Vec<PathBuf>, w: &mut Window, cx: &mut Context<Self>) {
        self.busy = true;
        self.status = "문서를 여는 중…".into();
        self.changed(w, cx);
        cx.spawn_in(w, async move |this, cx| {
            let mut errors = Vec::new();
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
                            .position(|t| t.doc.path.as_ref() == Some(&path))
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
                        if let Err(e) = doc.and_then(|d| desk.add(d, w, cx)) {
                            errors.push(format!("{name}  {e}"));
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
                if desk.tabs.is_empty() {
                    desk.blank(Kind::Text, w, cx);
                }
                if !errors.is_empty() {
                    desk.issue(anyhow!("{}", errors.join("\n")), w, cx);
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
        let prompt = if pick {
            let fallback = std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/"));
            let folder = doc
                .path
                .as_deref()
                .and_then(Path::parent)
                .unwrap_or(&fallback);
            let suggested = if other || doc.kind == Kind::Hwp {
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
            Some(cx.prompt_for_new_path(folder, Some(&suggested)))
        } else {
            None
        };
        self.busy = true;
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
                None => doc.path.clone(),
            };
            let Some(mut path) = path else {
                let _ = this.update_in(cx, |desk, w, cx| {
                    desk.busy = false;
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
                        if old_kind != tab.doc.kind {
                            tab.preview = None;
                            tab.outline = false;
                        }
                        tab.edited();
                        if tab.doc.dirty() {
                            desk.status = "저장 후 추가로 입력한 내용이 있습니다.".into();
                        } else {
                            desk.status = "저장됨".into();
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
            self.tabs.remove(self.active);
        }
        if self.tabs.is_empty() {
            w.remove_window();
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
            w.remove_window();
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
            &["저장", "취소", "저장 안 함"],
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
    fn open_full(&self) -> Result<()> {
        let tab = self
            .current()
            .ok_or_else(|| anyhow!("먼저 문서를 여세요."))?;
        let path = tab
            .doc
            .path
            .as_deref()
            .ok_or_else(|| anyhow!("문서를 먼저 저장하세요."))?;
        ensure!(!tab.doc.dirty(), "변경 사항을 먼저 저장하세요.");
        ensure!(
            std::process::Command::new("/usr/bin/open")
                .arg("-b")
                .arg("com.estimate.editor")
                .arg(path)
                .status()?
                .success(),
            "Folio 편집기를 열 수 없습니다."
        );
        Ok(())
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
                cx.notify();
                return;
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
                if !self.tabs.is_empty() {
                    let index =
                        (self.active as isize + offset).rem_euclid(self.tabs.len() as isize);
                    self.switch(index as usize, w, cx);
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
                drop(w.prompt(PromptLevel::Info,"Folio  ·  문서 편집기",
                    Some("Rust · GPUI · AppKit\n텍스트와 Markdown을 편집하고 한글, 워드, 스프레드시트, 슬라이드의 문단과 셀을 수정합니다. PDF는 읽기 전용입니다.\n\n한글 HWP 문서는 사본으로 저장합니다. 전체 레이아웃 편집은 파일 메뉴에서 Folio 편집기로 여세요."),
                    &["확인"],cx));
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
                if let Err(e) = self.open_full() {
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

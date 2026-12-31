//! Opt-in writing proposals. Only the two visible boxes are serialized. Views,
//! file names, other fields and undo journals never enter the request.
mod adapter;
mod captions;
mod provider;
mod settings;

use captions::caption;
use provider::{Connection, Service};
use settings::Settings;

use super::{
    buffer::{Buffer, utf16_range},
    pages::Pages,
    *,
};
use gpui::{App, ClipboardItem, EntityInputHandler};
use std::{
    ops::Range,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

const STALE: &str = "원문이나 선택 위치가 바뀌었습니다. 내용을 다시 선택하세요.";
const DRAFT: &str = "원문을 비워 두면 요청에 따라 새 글을 씁니다.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    Selection,
    Field,
    Caret,
}

struct Snapshot {
    field: usize,
    value: Arc<str>,
    selection: Range<usize>,
    range: Range<usize>,
    scope: Scope,
}

impl Snapshot {
    fn capture(b: &Buffer, scope: Scope) -> Result<Self> {
        ensure!(b.marked.is_none(), "글자 입력을 완료하세요.");
        let selection = b.selection.range();
        let range = match scope {
            Scope::Selection => {
                ensure!(
                    !selection.is_empty(),
                    "문서에서 원하는 부분을 먼저 선택하세요."
                );
                selection.clone()
            }
            Scope::Field => 0..b.text().len(),
            Scope::Caret => {
                ensure!(
                    selection.is_empty(),
                    "선택을 해제하고 글을 넣을 위치를 클릭하세요."
                );
                selection.clone()
            }
        };
        ensure!(
            range.len() <= adapter::LIMIT,
            "원문이 200 KB를 넘습니다. 더 짧은 부분을 선택하세요."
        );
        Ok(Self {
            field: b.index,
            value: b.doc.fields[b.index].value.clone(),
            selection,
            range,
            scope,
        })
    }

    fn text(&self) -> &str {
        &self.value[self.range.clone()]
    }

    fn check(&self, b: &Buffer) -> Result<()> {
        ensure!(
            b.index == self.field
                && b.selection.range() == self.selection
                && b.marked.is_none()
                && Arc::ptr_eq(&self.value, &b.doc.fields[b.index].value),
            "{STALE}"
        );
        Ok(())
    }

    // The editor expects UTF-16 ranges, though the document indexes UTF-8.
    fn replacement(&self, b: &Buffer, proposal: &str) -> Result<Range<usize>> {
        self.check(b)?;
        ensure!(
            !b.locked(),
            "읽기 전용 항목입니다. 제안을 복사해 사용하세요."
        );
        ensure!(proposal != self.text(), "제안이 원문과 같습니다.");
        if b.doc.kind.plain() {
            ensure!(
                b.text().len() - self.range.len() + proposal.len() <= 8 * 1024 * 1024,
                "텍스트 문서는 8 MB까지 편집할 수 있습니다."
            );
        }
        if matches!(b.doc.kind, Kind::Sheet | Kind::Csv | Kind::Tsv) {
            let mut cell = b.text().to_owned();
            cell.replace_range(self.range.clone(), proposal);
            // CSV and TSV are single plain-text fields, including delimiters.
            let formula = |s: &str| {
                s.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\u{feff}'))
                    .starts_with(['=', '+', '-', '@'])
            };
            let unsafe_value = if b.doc.kind == Kind::Sheet {
                formula(&cell)
            } else {
                cell.split([',', ';', '\n', '\t', '\r']).any(formula)
            };
            ensure!(
                !b.text().trim_start().starts_with('=') && !unsafe_value,
                "수식으로 해석될 수 있는 내용은 셀에 적용할 수 없습니다."
            );
        }
        Ok(utf16_range(b.text(), self.range.clone()))
    }
}

enum Destination {
    Text(Entity<Editor>, Snapshot),
    Studio(Entity<Pane>, u64),
}

enum Phase {
    Edit,
    Running(Arc<AtomicBool>),
    Review(String),
}

impl Phase {
    fn reset(&mut self) {
        if let Self::Running(cancel) = self {
            cancel.store(true, Ordering::Release);
        }
        *self = Self::Edit;
    }
    fn finish(&mut self, job: &Arc<AtomicBool>, result: Result<String>) -> Option<String> {
        if !matches!(self, Self::Running(token) if Arc::ptr_eq(token,job))
            || job.load(Ordering::Acquire)
        {
            return None;
        }
        match result {
            Ok(text) => {
                *self = Self::Review(text);
                Some(String::new())
            }
            Err(error) => {
                *self = Self::Edit;
                Some(error.to_string())
            }
        }
    }
}

pub(super) struct Panel {
    connection: Option<Connection>,
    settings: Option<Settings>,
    instruction: Entity<Editor>,
    snippet: Entity<Editor>,
    _watch: [Subscription; 2],
    captured: Option<(Entity<Editor>, Snapshot)>,
    phase: Phase,
    source_pages: Option<Pages>,
    result_pages: Option<Pages>,
    confirm: Option<Destination>,
    notice: String,
}

impl Drop for Panel {
    fn drop(&mut self) {
        self.phase.reset();
    }
}

impl Panel {
    fn new(w: &mut Window, cx: &mut Context<Portable>) -> Result<Self> {
        let mut field = || -> Result<_> {
            let doc = Document::blank(Kind::Text, 0)?;
            let entity = cx.new(|cx| {
                let mut editor = Editor::search_field(doc, cx);
                editor.zoom = 85;
                editor
            });
            let watch = cx.subscribe(&entity, |desk, _, _: &editor::Changed, cx| {
                if let Some(p) = &mut desk.writing {
                    p.notice.clear();
                }
                cx.notify();
            });
            Ok((entity, watch))
        };
        let (instruction, a) = field()?;
        let (snippet, b) = field()?;
        w.focus(&instruction.read(cx).focus.clone(), cx);
        Ok(Self {
            connection: Some(Connection::default()),
            settings: None,
            instruction,
            snippet,
            _watch: [a, b],
            captured: None,
            phase: Phase::Edit,
            source_pages: None,
            result_pages: None,
            confirm: None,
            notice: String::new(),
        })
    }

    fn source<'a>(&'a self, cx: &'a App) -> &'a str {
        self.captured
            .as_ref()
            .map_or_else(|| self.snippet.read(cx).buffer.text(), |(_, s)| s.text())
    }

    fn send(
        &mut self,
        current: Option<&Entity<Editor>>,
        w: &mut Window,
        cx: &mut Context<Portable>,
    ) -> Result<()> {
        ensure!(matches!(self.phase, Phase::Edit), "이미 요청한 내용입니다.");
        ensure!(self.settings.is_none(), "연결 설정을 마쳐 주세요.");
        let connection = self
            .connection
            .clone()
            .context("사용할 AI 연결을 설정하세요.")?;
        if let Some((entity, snapshot)) = &self.captured {
            ensure!(Some(entity) == current, "{STALE}");
            snapshot.check(&entity.read(cx).buffer)?;
        }
        let instruction = self.instruction.read(cx).buffer.text();
        let source = self.source(cx);
        adapter::validate(instruction, source)?;
        let (instruction, source) = (instruction.to_owned(), source.to_owned());
        let job = Arc::new(AtomicBool::new(false));
        if self.captured.is_none() {
            self.source_pages = pages(&source);
        }
        self.phase = Phase::Running(job.clone());
        cx.spawn_in(w, async move |desk, cx| {
            let token = job.clone();
            let result = cx
                .background_spawn(async move { connection.propose(&instruction, &source, &token) })
                .await;
            let _ = desk.update_in(cx, |desk, _, cx| {
                if let Some(p) = &mut desk.writing
                    && let Some(notice) = p.phase.finish(&job, result)
                {
                    if let Phase::Review(text) = &p.phase {
                        p.result_pages = pages(text);
                    }
                    p.notice = notice;
                    cx.notify();
                }
            });
        })
        .detach();
        Ok(())
    }
}

// Studio clipboard handlers can interpret text as formulas, rich objects or
// encoded pictures. Only offer insertion for known plain text workflows.
fn supports_text(id: &str) -> bool {
    matches!(id, "word" | "hwp" | "pdf" | "photo")
}
fn check_paste(id: &str, text: &str) -> Result<()> {
    ensure!(supports_text(id), "이 도구에서는 제안을 복사해 사용하세요.");
    ensure!(
        id != "word" || !text.trim_start().starts_with("data:image/"),
        "그림 데이터는 삽입할 수 없습니다."
    );
    ensure!(
        id != "photo" || text.len() <= 4096,
        "사진의 문자 레이어는 4 KB까지 지원합니다."
    );
    Ok(())
}

#[derive(Clone, Copy)]
enum Op {
    Close,
    Configure,
    Provider(Service),
    Models,
    ModelPage(usize),
    Connect,
    Disconnect,
    Dismiss,
    Preset(&'static str),
    Manual,
    Capture(Scope),
    Send,
    Cancel,
    Edit,
    Copy,
    Apply,
    Insert,
    Confirm,
    Back,
}

impl Portable {
    fn writing_focus(&self, w: &mut Window, cx: &mut Context<Self>) {
        let focus = self
            .current()
            .map(|e| &e.read(cx).focus)
            .or_else(|| self.pane().map(|p| &p.read(cx).focus))
            .unwrap_or(&self.focus)
            .clone();
        w.focus(&focus, cx);
    }

    pub(super) fn toggle_writing(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.writing.take().is_some() {
            self.writing_focus(w, cx);
        } else {
            if let Some(e) = self.current() {
                e.update(cx, |editor, cx| editor.commit_composition(w, cx));
            }
            match Panel::new(w, cx) {
                Ok(panel) => self.writing = Some(panel),
                Err(e) => self.status = e.to_string(),
            }
        }
        cx.notify();
    }

    pub(super) fn writing_input(&self, w: &Window, cx: &App) -> Option<&Entity<Editor>> {
        let p = self.writing.as_ref()?;
        if !matches!(p.phase, Phase::Edit) {
            return None;
        }
        if let Some(draft) = &p.settings {
            return draft.focused(w, cx);
        }
        if p.instruction.read(cx).focus.is_focused(w) {
            Some(&p.instruction)
        } else if p.captured.is_none() && p.snippet.read(cx).focus.is_focused(w) {
            Some(&p.snippet)
        } else {
            None
        }
    }

    fn writing_action(&mut self, op: Op, w: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        use Op::*;
        if matches!(op, Close) {
            if self.writing.is_some() {
                self.toggle_writing(w, cx);
            }
            return Ok(());
        }
        let current = self.current().cloned();
        let pane = self.pane().cloned();
        let Some(p) = &mut self.writing else {
            return Ok(());
        };
        p.notice.clear();
        if let Some(draft) = &mut p.settings {
            match op {
                Models => return draft.list(w, cx),
                ModelPage(offset) => {
                    draft.turn_page(offset);
                    return Ok(());
                }
                Provider(service) => {
                    if service != draft.service {
                        *draft = Settings::open(service, p.connection.as_ref(), w, cx)?;
                    }
                    return Ok(());
                }
                Connect => p.connection = Some(draft.apply(w, cx)?),
                Disconnect => p.connection = None,
                Dismiss => {}
                _ => return Ok(()),
            }
            p.settings = None;
            w.focus(&p.instruction.read(cx).focus.clone(), cx);
            return Ok(());
        }
        match (&p.phase, op) {
            (Phase::Edit, Configure) => {
                let service = p
                    .connection
                    .as_ref()
                    .map_or(Service::Codex, |c| c.service());
                p.settings = Some(Settings::open(service, p.connection.as_ref(), w, cx)?);
            }
            (Phase::Edit, Preset(text)) => p.instruction.update(cx, |e, cx| {
                e.commit_composition(w, cx);
                let (range, addition) = preset_edit(e.buffer.text(), text);
                e.replace_text_in_range(Some(range), &addition, w, cx);
                w.focus(&e.focus, cx);
            }),
            (Phase::Edit, Manual) => {
                p.captured = None;
                p.source_pages = None;
                w.focus(&p.snippet.read(cx).focus.clone(), cx);
            }
            (Phase::Edit, Capture(scope)) => {
                let entity = current.context(STALE)?;
                let snapshot = Snapshot::capture(&entity.read(cx).buffer, scope)?;
                p.source_pages = pages(snapshot.text());
                p.captured = Some((entity, snapshot));
                w.focus(&p.instruction.read(cx).focus.clone(), cx);
            }
            (Phase::Edit, Send) => {
                for field in [&p.instruction, &p.snippet] {
                    field.update(cx, |e, cx| e.commit_composition(w, cx));
                }
                p.send(current.as_ref(), w, cx)?;
                w.focus(&self.focus, cx);
            }
            (Phase::Running(_), Cancel) | (Phase::Review(_), Edit) => {
                if matches!(p.phase, Phase::Running(_)) {
                    p.notice =
                        "결과를 받지 않습니다. 이미 전송된 요청은 서버에서 처리될 수 있습니다."
                            .into();
                }
                p.phase.reset();
                p.result_pages = None;
                p.confirm = None;
                w.focus(&p.instruction.read(cx).focus.clone(), cx);
            }
            (Phase::Review(proposal), Copy) => {
                cx.write_to_clipboard(ClipboardItem::new_string(proposal.clone()));
                p.notice = "제안을 복사했습니다.".into();
            }
            (Phase::Review(_), Back) => p.confirm = None,
            (Phase::Review(proposal), Insert) if p.captured.is_none() => {
                p.confirm = Some(if let Some(e) = current {
                    let editor = e.read(cx);
                    ensure!(!editor.reading, "편집 모드로 전환하세요.");
                    let snapshot = Snapshot::capture(&editor.buffer, Scope::Caret)?;
                    snapshot.replacement(&editor.buffer, proposal)?;
                    Destination::Text(e, snapshot)
                } else {
                    let entity = pane.context(STALE)?;
                    let target = entity.read(cx);
                    check_paste(target.id, proposal)?;
                    let stamp = target
                        .writing_target()
                        .context("편집을 마친 뒤 삽입 위치를 선택하세요.")?;
                    Destination::Studio(entity, stamp)
                });
            }
            (Phase::Review(proposal), Apply | Confirm) => {
                ensure!(
                    !self.busy && !self.saving,
                    "저장이나 열기가 끝난 뒤 다시 시도하세요."
                );
                let confirm = p.confirm.take();
                let text = match (op, confirm.as_ref()) {
                    (Apply, None) => {
                        let (e, snapshot) = p.captured.as_ref().context(STALE)?;
                        Some((e, snapshot))
                    }
                    (Confirm, Some(Destination::Text(e, snapshot))) => Some((e, snapshot)),
                    (Confirm, Some(Destination::Studio(e, stamp))) => {
                        ensure!(
                            pane.as_ref() == Some(e) && e.read(cx).writing_target() == Some(*stamp),
                            "{STALE}"
                        );
                        check_paste(e.read(cx).id, proposal)?;
                        e.update(cx, |pane, cx| {
                            pane.input(Event::Value("clipboard.paste".into(), proposal.clone()), cx)
                        });
                        None
                    }
                    _ => return Err(anyhow!(STALE)),
                };
                if let Some((e, snapshot)) = text {
                    ensure!(current.as_ref() == Some(e), "{STALE}");
                    let editor = e.read(cx);
                    ensure!(!editor.reading, "편집 모드로 전환하세요.");
                    let range = snapshot.replacement(&editor.buffer, proposal)?;
                    e.update(cx, |editor, cx| {
                        editor.replace_text_in_range(Some(range), proposal, w, cx)
                    });
                    self.writing = None;
                } else {
                    // Keep the proposal available if the worker rejects a paste.
                    p.notice = "삽입을 요청했습니다. 문서에서 결과를 확인하세요.".into();
                }
                self.writing_focus(w, cx);
            }
            _ => {}
        }
        Ok(())
    }
}

fn row() -> Div {
    div()
        .flex()
        .flex_none()
        .flex_wrap()
        .items_center()
        .gap(px(5.))
}
// Only an explicit preset click inserts a translated template. The user's
// existing request is never looked up or replaced, even if it is selected.
fn preset_edit(current: &str, template: &'static str) -> (Range<usize>, String) {
    let end = current.encode_utf16().count();
    let newline = if current.is_empty() || current.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    (end..end, format!("{newline}{}", caption(template)))
}

fn label(text: &'static str) -> Div {
    detail(caption(text))
}
fn detail(text: impl Into<String>) -> Div {
    div()
        .flex_none()
        .text_size(px(12.))
        .text_color(rgb(0x486281))
        .child(text.into())
}
fn pages(text: &str) -> Option<Pages> {
    let mut pages = None;
    Pages::sync(&mut pages, &Arc::from(text), 85, None);
    pages
}
fn preview(id: &'static str, text: &str, height: f32, pages: Option<&Pages>) -> Stateful<Div> {
    let view = div()
        .id(id)
        .min_w_0()
        .max_h(px(height))
        .flex_none()
        .p(px(8.))
        .bg(rgb(0xffffff))
        .rounded(px(5.))
        .border_1()
        .border_color(rgb(0xd4e0f0));
    if let Some(pages) = pages {
        return view
            .h(px(height))
            .overflow_hidden()
            .child(pages.render(Arc::default(), None));
    }
    view.overflow_scroll().child(if text.is_empty() {
        caption("(비어 있음)").into()
    } else {
        text.to_owned()
    })
}
fn input(entity: &Entity<Editor>, height: f32) -> Div {
    div()
        .flex()
        .h(px(height))
        .flex_none()
        .min_w_0()
        .border_1()
        .border_color(rgb(0xabc1df))
        .rounded(px(5.))
        .overflow_hidden()
        .child(entity.clone())
}

impl Portable {
    fn writing_key(&mut self, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let Some(field) = self.writing_input(w, cx).cloned() else {
            return;
        };
        let k = &event.keystroke;
        if event.prefer_character_input
            || field.read(cx).buffer.marked.is_some()
            || k.modifiers.alt
            || k.modifiers.control
            || k.modifiers.platform
        {
            return;
        }
        if let Some(settings) = self.writing.as_ref().and_then(|p| p.settings.as_ref()) {
            match k.key.as_str() {
                "tab" => settings.advance(&field, k.modifiers.shift, w, cx),
                "enter" => {}
                _ => return,
            }
            cx.stop_propagation();
            return;
        }
        match k.key.as_str() {
            "enter" => field.update(cx, |e, cx| e.replace_text_in_range(None, "\n", w, cx)),
            "tab" => {
                if let Some(p) = &self.writing
                    && p.captured.is_none()
                {
                    let next = if field == p.instruction {
                        &p.snippet
                    } else {
                        &p.instruction
                    };
                    w.focus(&next.read(cx).focus.clone(), cx);
                }
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    #[cfg(feature = "visual-tests")]
    pub(super) fn writing_settings_open(&self) -> bool {
        self.writing.as_ref().is_some_and(|p| p.settings.is_some())
    }

    pub(super) fn writing_panel(&self, cx: &Context<Self>) -> Div {
        use Op::*;
        let Some(p) = &self.writing else { return div() };
        let button = |id: &'static str, title: &'static str, op: Op, primary: bool| {
            let b = div()
                .id(id)
                .debug_selector(move || id.into())
                .cursor_pointer()
                .rounded(px(5.))
                .px(px(9.))
                .py(px(5.))
                .flex_none()
                .when_else(
                    primary,
                    |b| {
                        b.bg(rgb(0x145cc3))
                            .text_color(rgb(0xffffff))
                            .hover(|b| b.bg(rgb(0x124b9b)))
                    },
                    |b| {
                        b.bg(rgb(0xe4edf9))
                            .text_color(rgb(0x1e497e))
                            .hover(|b| b.bg(rgb(0xd0e3fd)))
                    },
                )
                .child(caption(title))
                .on_click(cx.listener(move |desk, _: &ClickEvent, w, cx| {
                    cx.stop_propagation();
                    if let Err(err) = desk.writing_action(op, w, cx)
                        && let Some(p) = &mut desk.writing
                    {
                        p.notice = err.to_string();
                    }
                    cx.notify();
                }));
            #[cfg(feature = "visual-tests")]
            let b = crate::portable::qa::check_target(b, id);
            b
        };
        let head = row()
            .justify_between()
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(16.))
                    .child(language::tr("AI 글쓰기")),
            )
            .child(button("writing-close", "닫기", Close, false));
        let editing = matches!(p.phase, Phase::Edit);
        let instruction = p.instruction.read(cx).buffer.text();
        let source = p.source(cx);
        let scope = match p.captured.as_ref().map(|(_, snap)| snap.scope) {
            Some(Scope::Selection) => "선택한 텍스트",
            Some(Scope::Field)
                if self
                    .current()
                    .is_some_and(|e| e.read(cx).buffer.doc.kind.plain()) =>
            {
                "문서 전체"
            }
            Some(Scope::Field) => "현재 항목 전체",
            _ => "직접 입력",
        };
        let privacy = "전송을 누르면 아래 요청과 원문만 보냅니다. 제안은 검토 후 직접 적용하세요.";
        let mut body = div()
            .id("writing-content")
            .flex()
            .flex_col()
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .gap(px(8.))
            .child(label(privacy))
            .child(detail(format!(
                "{}  ·  {} / 12,000 {}",
                caption("요청"),
                instruction.len(),
                caption("바이트")
            )));
        if editing {
            let mut presets = row();
            for (id, title, text) in [
                (
                    "writing-polish",
                    "다듬기",
                    "뜻과 서식을 유지하면서 맞춤법을 고치고 문장을 자연스럽게 다듬어 주세요.",
                ),
                (
                    "writing-summary",
                    "요약",
                    "원문에 나온 사실만 사용해 핵심을 세 문장으로 요약해 주세요.",
                ),
                (
                    "writing-translate",
                    "영어로 번역",
                    "문단과 서식을 유지하며 자연스러운 영어로 번역해 주세요.",
                ),
            ] {
                presets = presets.child(button(id, title, Preset(text), false));
            }
            body = body.child(presets).child(input(&p.instruction, 92.));
            if let Some(e) = self.current() {
                let all = if e.read(cx).buffer.doc.kind.plain() {
                    "문서 전체"
                } else {
                    "현재 항목"
                };
                body = body.child(
                    row()
                        .child(button(
                            "writing-manual",
                            "직접 입력",
                            Manual,
                            p.captured.is_none(),
                        ))
                        .child(button(
                            "writing-selection",
                            "선택 영역",
                            Capture(Scope::Selection),
                            false,
                        ))
                        .child(button("writing-field", all, Capture(Scope::Field), false)),
                );
            }
        } else {
            body = body.child(preview("writing-request", instruction, 74., None));
        }
        body = body.child(detail(format!(
            "{}  ·  {}  ·  {} / 200,000 {}",
            caption("원문"),
            caption(scope),
            source.len(),
            caption("바이트")
        )));
        if editing && p.captured.is_none() {
            body = body
                .child(input(&p.snippet, 150.))
                .child(label("여기에 원문을 입력하거나 붙여넣으세요."))
                .child(label(DRAFT));
        } else {
            body = body.child(preview(
                "writing-origin",
                source,
                if editing { 230. } else { 116. },
                p.source_pages.as_ref(),
            ));
        }
        let mut actions = row();
        let mut confirmation = None;
        match &p.phase {
            Phase::Edit => {
                if let Some(draft) = &p.settings {
                    body = draft.controls(&button, cx);
                    actions = actions
                        .child(button("writing-connect", "설정 적용", Connect, true))
                        .child(button("writing-dismiss", "취소", Dismiss, false));
                    if p.connection.is_some() {
                        actions = actions.child(button(
                            "writing-disconnect",
                            "연결 해제",
                            Disconnect,
                            false,
                        ));
                    }
                } else {
                    actions = actions.child(button(
                        "writing-settings",
                        "AI 연결 설정",
                        Configure,
                        p.connection.is_none(),
                    ));
                    if let Some(connection) = &p.connection {
                        let title = if connection.service() == Service::Codex {
                            "Codex로 전송"
                        } else {
                            "요청 전송"
                        };
                        actions = actions.child(button("writing-send", title, Send, true));
                    }
                }
            }
            Phase::Running(_) => {
                body = body.child(label("제안 작성 중…  최대 2분"));
                actions = actions.child(button("writing-cancel", "요청 취소", Cancel, true));
            }
            Phase::Review(proposal) => {
                body = body
                    .child(detail(format!(
                        "{}  ·  {} {}",
                        caption("변경 제안"),
                        proposal.len(),
                        caption("바이트")
                    )))
                    .child(preview(
                        "writing-result",
                        proposal,
                        270.,
                        p.result_pages.as_ref(),
                    ));
                actions = actions.child(button("writing-copy", "제안 복사", Copy, false));
                if p.confirm.is_some() {
                    let hint = match self.pane().map(|e| e.read(cx).id) {
                        Some("pdf") => "현재 페이지에 텍스트를 추가할까요?",
                        Some("photo") => "새 문자 레이어를 추가할까요?",
                        Some(_) => "현재 위치에 붙여넣을까요? 선택한 내용은 바뀔 수 있습니다.",
                        None => "지정한 커서 위치에 제안을 삽입할까요?",
                    };
                    confirmation = Some(label(hint));
                    actions = actions
                        .child(button("writing-back", "돌아가기", Back, false))
                        .child(button("writing-confirm", "삽입 확인", Confirm, true));
                } else {
                    actions = actions.child(button("writing-edit", "다시 편집", Edit, false));
                    if let Some((_, snapshot)) = &p.captured {
                        let title = if snapshot.scope == Scope::Selection {
                            "선택 바꾸기"
                        } else {
                            "전체 바꾸기"
                        };
                        actions = actions.child(button("writing-apply", title, Apply, true));
                    } else if self.current().is_some()
                        || self.pane().is_some_and(|p| supports_text(p.read(cx).id))
                    {
                        actions =
                            actions.child(button("writing-insert", "문서에 삽입…", Insert, true));
                    }
                }
            }
        }
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(335.))
            .max_w(gpui::relative(0.5))
            .min_h_0()
            .h_full()
            .border_l_1()
            .border_color(rgb(0xc7d8ee))
            .p(px(12.))
            .bg(rgb(0xf6f9ff))
            .gap(px(10.))
            .text_size(px(13.))
            .line_height(px(19.))
            .on_key_down(cx.listener(Self::writing_key))
            .child(head)
            .when(p.settings.is_none(), |v| {
                v.child(detail(p.connection.as_ref().map_or_else(
                    || caption("AI 연결 해제됨").into(),
                    Connection::summary,
                )))
            })
            .child(body)
            .children(confirmation)
            .when(!p.notice.is_empty(), |v| {
                v.child(detail(captions::notice(&p.notice)).text_color(rgb(0x944b10)))
            })
            .child(actions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(kind: Kind, text: &str) -> Buffer {
        let mut doc = Document::blank(kind, 0).unwrap();
        doc.update(0, text.into());
        Buffer::new(doc)
    }

    #[test]
    fn english_captions_preserve_authored_text_and_localize_worker_notices() {
        let original = "AI 연결 설정 📝\n요약";
        let mut b = sample(Kind::Text, original);
        b.move_to(original.len(), true);
        let request = adapter::data("요약", "선택 영역").unwrap();
        let error = adapter::validate("", "").unwrap_err().to_string();
        language::in_english(|| {
            assert_eq!(caption("AI 연결 설정"), "AI connections");
            assert!(
                Connection::default()
                    .summary()
                    .contains("CLI default model")
            );
            assert!(captions::notice(&error).contains("nonblank"));
            assert!(
                captions::notice(
                    "AI 요청이 실패했습니다 (HTTP 429). 모델과 연결 설정을 확인하세요."
                )
                .contains("failed (HTTP 429)")
            );
            assert_eq!(adapter::data("요약", "선택 영역").unwrap(), request);
            assert_eq!(
                adapter::parse(r#"{"replacement":"다듬기"}"#.as_bytes()).unwrap(),
                "다듬기"
            );
            assert_eq!(b.text(), original);
            let (range, addition) = preset_edit(
                b.text(),
                "원문에 나온 사실만 사용해 핵심을 세 문장으로 요약해 주세요.",
            );
            b.replace(Some(range), &addition, false, None);
            assert!(b.text().starts_with(&format!("{original}\nSummarize")));
        });
    }

    #[test]
    fn selection_is_exact_and_unicode_replacement_is_one_undo() -> Result<()> {
        let original = "# 📝 반갑습니다!\n\n나머지";
        let mut b = sample(Kind::Markdown, original);
        let start = original.find("반갑").unwrap();
        let end = original.find('!').unwrap();
        b.move_to(end, false);
        b.move_to(start, true);
        let snap = Snapshot::capture(&b, Scope::Selection)?;
        assert_eq!(snap.text(), "반갑습니다");
        assert!(Snapshot::capture(&b, Scope::Caret).is_err());
        assert_eq!(Snapshot::capture(&b, Scope::Field)?.text(), original);
        assert!(!b.can_undo());
        let text = "안녕하세요";
        let range = snap.replacement(&b, text)?;
        assert_eq!(range.start, 5);
        b.replace(Some(range), text, false, None);
        assert_eq!(b.text(), "# 📝 안녕하세요!\n\n나머지");
        b.history(false);
        assert_eq!(b.text(), original);
        assert_eq!(b.selection.range(), start..end);
        assert!(!b.can_undo());
        b.history(true);
        assert_eq!(b.text(), "# 📝 안녕하세요!\n\n나머지");
        Ok(())
    }

    #[test]
    fn stale_edits_and_changed_positions_cannot_be_applied() -> Result<()> {
        let mut b = sample(Kind::Text, "before");
        assert!(Snapshot::capture(&b, Scope::Selection).is_err());
        b.move_to(2, false);
        let snap = Snapshot::capture(&b, Scope::Caret)?;
        assert_eq!(snap.text(), "");
        assert_eq!(snap.replacement(&b, "x")?, 2..2);
        b.move_to(3, false);
        assert!(snap.check(&b).is_err());
        b.move_to(2, false);
        b.marked = Some(2..3);
        assert!(snap.check(&b).is_err());
        assert!(Snapshot::capture(&b, Scope::Field).is_err());
        b.marked = None;
        b.doc.fields.push(b.doc.fields[0].clone());
        b.index = 1;
        assert!(snap.check(&b).is_err());
        b.index = 0;
        b.doc.fields[0].read_only = true;
        assert!(snap.replacement(&b, "x").is_err());
        b.doc.fields[0].read_only = false;
        b.doc.update(0, "edited".into());
        assert!(snap.replacement(&b, "x").is_err());
        assert_eq!(b.text(), "edited");
        assert!(!b.can_undo());
        Ok(())
    }

    #[test]
    fn large_documents_can_send_small_selections_only() -> Result<()> {
        let mut b = sample(Kind::Text, &"a".repeat(adapter::LIMIT + 1));
        assert!(Snapshot::capture(&b, Scope::Field).is_err());
        b.move_to(10, true);
        assert_eq!(
            Snapshot::capture(&b, Scope::Selection)?.text(),
            "aaaaaaaaaa"
        );
        Ok(())
    }

    #[test]
    fn cancelled_and_superseded_results_never_replace_the_review() {
        let old = Arc::new(AtomicBool::new(false));
        let mut state = Phase::Running(old.clone());
        state.reset();
        assert!(old.load(Ordering::Acquire));
        assert!(state.finish(&old, Ok("late".into())).is_none());
        let new = Arc::new(AtomicBool::new(false));
        state = Phase::Running(new.clone());
        assert!(state.finish(&old, Err(anyhow!("stale"))).is_none());
        assert_eq!(
            state.finish(&new, Ok("proposal".into())),
            Some(String::new())
        );
        assert!(state.finish(&new, Ok("duplicate".into())).is_none());
        assert!(matches!(state, Phase::Review(ref s) if s=="proposal"));
        state.reset();
        assert!(matches!(state, Phase::Edit));
    }

    #[test]
    fn proposals_cannot_trigger_special_paste_actions() -> Result<()> {
        let mut b = sample(Kind::Csv, "text");
        let snap = Snapshot::capture(&b, Scope::Field)?;
        for formula in [
            " =1+1", "\t@name", "-1", " +1", "x,\"=1\"", "x\t=5", "x; +1",
        ] {
            assert!(snap.replacement(&b, formula).is_err());
        }
        b.doc.update(0, "=A1".into());
        let formula = Snapshot::capture(&b, Scope::Field)?;
        assert!(formula.replacement(&b, "text").is_err());
        assert!(check_paste("word", " data:image/png;base64,AA==").is_err());
        assert!(check_paste("photo", &"a".repeat(4097)).is_err());
        assert!(check_paste("grid", "x\t=1").is_err());
        assert!(check_paste("deck", "Folio • 슬라이드 개체").is_err());
        for id in ["word", "hwp", "pdf", "photo"] {
            check_paste(id, "글자")?;
        }
        Ok(())
    }
}

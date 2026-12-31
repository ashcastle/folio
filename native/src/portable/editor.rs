//! A GPUI text surface backed by the live document. The same measured layout
//! drives caret placement, pointer selection, wrapping and IME candidate bounds.
use super::{
    buffer::{Buffer, Selection, utf8_range, utf16_range},
    grid::Grid,
    markdown::Preview,
    pages::{Measurements, Pages, Visible},
};
use crate::document::{Document, Kind};
use gpui::{
    Bounds, ClickEvent, ClipboardItem, Context, CursorStyle, Div, ElementInputHandler,
    EntityInputHandler, EventEmitter, FocusHandle, FontWeight, HighlightStyle, KeyDownEvent,
    MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, ScrollHandle,
    ScrollStrategy, SharedString, StyledText, Task, UTF16Selection, UnderlineStyle,
    UniformListScrollHandle, Window, canvas, div, fill, point, prelude::*, px, rgb, size,
    uniform_list,
};
use std::{ops::Range, time::Duration};
use unicode_segmentation::UnicodeSegmentation;
use zeroize::Zeroizing;

const MAX_SECRET_BYTES: usize = 16_384;

pub(super) struct Changed;

pub(super) struct Editor {
    pub buffer: Buffer,
    pub focus: FocusHandle,
    pub zoom: i32,
    pub grid: Option<Grid>,
    pub preview: Option<Preview>,
    pub reading: bool,
    preview_job: Option<Task<()>>,
    query: bool,
    // Password characters never enter a document, a text run, a system text
    // query, clipboard copy, undo stack, draft or tab title.
    secret: Option<Zeroizing<String>>,
    layout: Option<Visible>,
    pages: Option<Pages>,
    preview_pages: Option<Pages>,
    reveal: bool,
    dragging: bool,
    scroll: ScrollHandle,
    rows: UniformListScrollHandle,
}

impl EventEmitter<Changed> for Editor {}

impl Editor {
    pub fn new(doc: Document, wide: bool, cx: &mut Context<Self>) -> Self {
        let grid = Grid::new(&doc);
        let mut editor = Self {
            buffer: Buffer::new(doc),
            focus: cx.focus_handle(),
            zoom: 100,
            grid,
            preview: None,
            reading: false,
            preview_job: None,
            query: false,
            secret: None,
            layout: None,
            pages: None,
            preview_pages: None,
            reveal: true,
            dragging: false,
            scroll: ScrollHandle::new(),
            rows: UniformListScrollHandle::new(),
        };
        if wide && editor.buffer.doc.kind == Kind::Markdown {
            editor.toggle_preview(cx);
        }
        editor
    }

    pub fn search_field(doc: Document, cx: &mut Context<Self>) -> Self {
        let mut input = Self::new(doc, false, cx);
        input.query = true;
        input
    }

    pub fn mask(&mut self) {
        debug_assert!(self.query && self.buffer.text().is_empty());
        self.secret = Some(Zeroizing::default());
    }
    pub fn take_value(&mut self) -> String {
        match self.secret.as_mut() {
            Some(secret) => {
                let count = self.buffer.text().encode_utf16().count();
                self.buffer.replace(Some(0..count), "", false, None);
                std::mem::take(&mut **secret)
            }
            None => self.buffer.text().to_owned(),
        }
    }
    fn input_text(
        &mut self,
        explicit: Option<Range<usize>>,
        text: &str,
        composing: bool,
        selected: Option<Range<usize>>,
    ) {
        let Some(secret) = &mut self.secret else {
            self.buffer.replace(explicit, text, composing, selected);
            return;
        };
        if text.len() > MAX_SECRET_BYTES || text.contains(['\n', '\r', '\0']) {
            return;
        }
        // Use one bullet per Unicode scalar. Platform positions refer to the
        // masked buffer, so replacing a non-BMP character stays atomic.
        let range = explicit.clone().unwrap_or_else(|| {
            let bytes = self
                .buffer
                .marked
                .clone()
                .unwrap_or_else(|| self.buffer.selection.range());
            utf16_range(self.buffer.text(), bytes)
        });
        let offset = |i| {
            secret
                .char_indices()
                .nth(i)
                .map(|(i, _)| i)
                .unwrap_or(secret.len())
        };
        let from = offset(range.start);
        let to = offset(range.end).max(from);
        if secret.len() - (to - from) > MAX_SECRET_BYTES - text.len() {
            return;
        }
        // Keep one allocation while typing. Cancelling the input drops and
        // clears that allocation, including bytes left by shorter edits.
        if secret.capacity() < MAX_SECRET_BYTES {
            let extra = MAX_SECRET_BYTES - secret.len();
            secret.reserve_exact(extra);
        }
        secret.replace_range(from..to, text);
        let selected = selected.map(|units| {
            let bytes = utf8_range(text, units);
            text[..bytes.start].chars().count()..text[..bytes.end].chars().count()
        });
        self.buffer.replace(
            explicit,
            &"•".repeat(text.chars().count()),
            composing,
            selected,
        );
    }

    pub fn focus_query(&mut self, selected: Option<&str>, w: &mut Window, cx: &mut Context<Self>) {
        self.commit_composition(w, cx);
        self.layout = None;
        if let Some(text) = selected {
            self.buffer.selection = Selection {
                anchor: 0,
                head: self.buffer.text().len(),
            };
            self.buffer.replace(None, text, false, None);
        }
        self.buffer.selection = Selection {
            anchor: 0,
            head: self.buffer.text().len(),
        };
        w.focus(&self.focus, cx);
        self.selection_changed(w, cx);
    }

    pub fn find(
        &mut self,
        needle: &str,
        forward: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.buffer.find(needle, forward) {
            return false;
        }
        self.reveal_field(w);
        self.selection_changed(w, cx);
        true
    }

    pub fn can_undo(&self) -> bool {
        self.secret.is_none() && self.buffer.can_undo()
    }
    pub fn can_redo(&self) -> bool {
        self.secret.is_none() && self.buffer.can_redo()
    }
    pub fn replace_matches(
        &mut self,
        needle: &str,
        replacement: &str,
        all: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<usize> {
        if self.query || self.secret.is_some() {
            return Ok(0);
        }
        self.commit_composition(w, cx);
        let count = self.buffer.replace_matches(needle, replacement, all)?;
        if count > 0 {
            self.reveal_field(w);
            self.content_changed(w, cx);
        }
        Ok(count)
    }

    pub fn markdown_view(&self) -> super::MarkdownView {
        if self.reading {
            super::MarkdownView::Read
        } else if self.preview.is_some() {
            super::MarkdownView::Split
        } else {
            super::MarkdownView::Edit
        }
    }

    pub fn set_markdown_view(&mut self, mode: super::MarkdownView, cx: &mut Context<Self>) {
        if self.buffer.doc.kind != Kind::Markdown {
            return;
        }
        if self.preview.is_some() == (mode == super::MarkdownView::Edit) {
            self.toggle_preview(cx);
        }
        self.reading = mode == super::MarkdownView::Read;
        self.reveal = true;
        cx.notify();
    }

    pub fn toggle_preview(&mut self, cx: &mut Context<Self>) {
        if self.buffer.doc.kind != Kind::Markdown {
            return;
        }
        self.reading = false;
        if self.preview.take().is_some() {
            self.preview_job = None;
        } else {
            self.preview = Some(Preview::default());
            self.schedule_preview(cx);
        }
        self.reveal = true;
        cx.notify();
    }

    fn schedule_preview(&mut self, cx: &mut Context<Self>) {
        if self.preview.is_none() {
            return;
        }
        let text = self.buffer.doc.fields[0].value.clone();
        // Replacing the task cancels the previous render without blocking
        // keyboard handling. Coalesce bursts of typing for large sources.
        self.preview_job = Some(cx.spawn(async move |this, cx| {
            if text.len() > 32 * 1024 {
                cx.background_executor()
                    .timer(Duration::from_millis(120))
                    .await;
            }
            let preview = cx
                .background_spawn(async move { Preview::parse(&text) })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.preview = Some(preview);
                cx.notify();
            });
        }));
    }

    pub fn accept_save(&mut self, saved: Document, cx: &mut Context<Self>) {
        self.buffer.accept_save(saved);
        if self.buffer.doc.kind != Kind::Markdown {
            self.preview = None;
            self.preview_job = None;
        }
        cx.notify();
    }

    pub fn format(&mut self, marker: &str, w: &mut Window, cx: &mut Context<Self>) {
        if self.buffer.doc.kind != Kind::Markdown {
            return;
        }
        self.commit_composition(w, cx);
        self.reading = false;
        w.focus(&self.focus, cx);
        if self.buffer.locked() || !super::markdown::format(&mut self.buffer, marker) {
            return;
        }
        self.content_changed(w, cx);
    }

    pub fn tab_name(&self) -> String {
        self.buffer.doc.title.replace(['\n', '\t', '\r'], " ")
    }

    pub fn title(&self) -> String {
        let name = self.tab_name();
        if self.buffer.doc.dirty() {
            format!("● {name}")
        } else {
            name
        }
    }

    pub fn summary(&self) -> String {
        let b = &self.buffer;
        let label = &b.doc.fields[b.index].label;
        let state = if b.locked() {
            "읽기 전용"
        } else if b.doc.dirty() {
            "수정됨"
        } else if b.doc.path.is_none() {
            "새 문서"
        } else {
            "저장됨"
        };
        if super::language::english() {
            let count = b.text().chars().count();
            let field = match b.doc.kind {
                Kind::Text | Kind::Markdown if label == "본문" => "Body",
                _ => label,
            };
            return format!(
                "{}    ·    {field}    ·    {count} {}    ·    {}",
                super::tr(b.doc.kind.name()),
                if count == 1 {
                    "character"
                } else {
                    "characters"
                },
                super::tr(state),
            );
        }
        format!(
            "{}    ·    {label}    ·    {}자    ·    {state}",
            b.doc.kind.name(),
            b.text().chars().count()
        )
    }

    pub fn zoom(&mut self, step: i8, cx: &mut Context<Self>) {
        self.zoom = if step == 0 {
            100
        } else {
            (self.zoom + i32::from(step) * 10).clamp(60, 240)
        };
        self.layout = None;
        self.reveal = true;
        cx.notify();
    }

    pub fn commit_composition(&mut self, w: &Window, cx: &mut Context<Self>) {
        self.dragging = false;
        if let Some(marked) = self.buffer.marked.take() {
            // Some input methods select the entire pre-edit syllable. Once
            // the composition is committed, typing must append to it.
            let range = self.buffer.selection.range();
            if range.start >= marked.start && range.end <= marked.end {
                self.buffer.selection.collapse(marked.end);
            }
            self.reveal = true;
            w.notify_text_input_changed(&self.focus);
            cx.notify();
        }
    }

    fn content_changed(&mut self, w: &Window, cx: &mut Context<Self>) {
        self.layout = None;
        self.reveal = true;
        self.schedule_preview(cx);
        w.notify_text_input_changed(&self.focus);
        cx.emit(Changed);
        cx.notify();
    }

    fn selection_changed(&mut self, w: &Window, cx: &mut Context<Self>) {
        self.reveal = true;
        w.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn reveal_field(&mut self, w: &Window) {
        self.dragging = false;
        self.layout = None;
        self.scroll.set_offset(point(px(0.), px(0.)));
        if let Some(grid) = &mut self.grid {
            grid.reveal(self.buffer.index, w);
        } else {
            self.rows
                .scroll_to_item(self.buffer.index, ScrollStrategy::Nearest);
        }
    }

    fn show_field(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.reveal_field(w);
        w.focus(&self.focus, cx);
        self.content_changed(w, cx);
    }

    pub(super) fn pick(&mut self, index: usize, w: &mut Window, cx: &mut Context<Self>) {
        self.commit_composition(w, cx);
        self.buffer.select_field(index);
        if self.grid.is_some() {
            self.buffer.selection.head = self.buffer.text().len();
        }
        self.show_field(w, cx);
    }

    pub fn history(&mut self, redo: bool, w: &mut Window, cx: &mut Context<Self>) {
        self.buffer.history(redo);
        self.show_field(w, cx);
    }

    fn hit(&self, pos: Point<Pixels>) -> Option<usize> {
        let layout = self.layout.as_ref()?;
        let index = layout.index_for_position(pos);
        Some(
            self.buffer
                .text()
                .floor_char_boundary(index.min(self.buffer.text().len())),
        )
    }

    fn mouse_down(&mut self, event: &MouseDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        w.focus(&self.focus, cx);
        w.request_virtual_keyboard();
        if let Some(index) = self.hit(event.position) {
            self.dragging = true;
            self.buffer.move_to(index, event.modifiers.shift);
            if event.click_count >= 3 {
                let t = self.buffer.text();
                let anchor = t[..index].rfind('\n').map_or(0, |i| i + 1);
                let head = t[index..].find('\n').map_or(t.len(), |i| index + i);
                self.buffer.selection = Selection { anchor, head };
            } else if event.click_count == 2
                && let Some((anchor, len)) = self
                    .buffer
                    .text()
                    .split_word_bound_indices()
                    .find(|(i, s)| index < *i + s.len())
                    .map(|(i, s)| (i, s.len()))
            {
                self.buffer.selection = Selection {
                    anchor,
                    head: anchor + len,
                };
            }
            self.selection_changed(w, cx);
        }
    }

    fn mouse_move(&mut self, event: &MouseMoveEvent, w: &mut Window, cx: &mut Context<Self>) {
        if self.dragging
            && event.pressed_button == Some(MouseButton::Left)
            && let Some(index) = self.hit(event.position)
        {
            self.buffer.move_to(index, true);
            self.selection_changed(w, cx);
        }
    }

    fn mouse_up(&mut self, _: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>) {
        self.dragging = false;
    }

    fn vertical(&mut self, direction: f32, extend: bool) {
        let Some(layout) = self.layout.as_ref() else {
            return;
        };
        let Some(mut position) = layout.position_for_index(self.buffer.selection.head) else {
            return;
        };
        position.y += layout.line_height() * (direction + 0.5);
        if let Some(index) = self.hit(position) {
            self.buffer.move_to(index, extend);
        }
    }

    fn next_field(&mut self, forward: bool, w: &mut Window, cx: &mut Context<Self>) {
        let last = self.buffer.doc.fields.len() - 1;
        let index = if forward {
            (self.buffer.index + 1).min(last)
        } else {
            self.buffer.index.saturating_sub(1)
        };
        if index != self.buffer.index {
            self.pick(index, w, cx);
        }
    }

    pub(super) fn key(&mut self, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        if self.reading || event.prefer_character_input {
            return;
        }
        let k = &event.keystroke;
        let m = k.modifiers;
        let key = k.key.as_str();
        let command = m.control || m.secondary(cx);
        if self.secret.is_some() && command && matches!(key, "c" | "x" | "z" | "y") {
            cx.stop_propagation();
            return;
        }
        if self.query && matches!(key, "enter" | "tab") {
            return;
        }
        if command && !m.alt {
            match key {
                "z" | "y" if self.query => self.history(key == "y" || m.shift, w, cx),
                "a" => {
                    self.buffer.selection = Selection {
                        anchor: 0,
                        head: self.buffer.text().len(),
                    };
                    self.selection_changed(w, cx);
                }
                "c" | "x" => {
                    let range = self.buffer.selection.range();
                    if !range.is_empty() {
                        cx.write_to_clipboard(ClipboardItem::new_string(
                            self.buffer.text()[range].to_string(),
                        ));
                        if key == "x" {
                            self.replace_text_in_range(None, "", w, cx);
                        }
                    }
                }
                "v" if m.shift && self.buffer.doc.kind == Kind::Markdown => return,
                "v" => {
                    if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
                        self.replace_text_in_range(None, &text, w, cx);
                    }
                }
                "home" | "end" => {
                    self.buffer.move_to(
                        if key == "home" {
                            0
                        } else {
                            self.buffer.text().len()
                        },
                        m.shift,
                    );
                    self.selection_changed(w, cx);
                }
                "up" | "down" if self.buffer.doc.fields.len() > 1 => {
                    self.next_field(key == "down", w, cx)
                }
                "pageup" | "pagedown" if self.grid.is_some() => {
                    if let Some(i) = self
                        .grid
                        .as_ref()
                        .and_then(|g| g.adjacent_sheet(self.buffer.index, key == "pagedown"))
                    {
                        self.pick(i, w, cx);
                    }
                }
                _ => return,
            }
        } else if command || m.alt && key != "enter" || self.buffer.marked.is_some() {
            return;
        } else {
            match key {
                "backspace" | "delete" => {
                    if self.secret.is_some() {
                        if self.buffer.selection.range().is_empty() {
                            self.buffer.move_to(self.buffer.step(key == "delete"), true);
                        }
                        self.input_text(None, "", false, None);
                    } else {
                        self.buffer.delete(key == "delete");
                    }
                    self.content_changed(w, cx);
                }
                "tab" if !self.buffer.doc.kind.plain() => self.next_field(!m.shift, w, cx),
                "tab" => self.replace_text_in_range(None, "\t", w, cx),
                "enter" if !m.alt && self.grid.is_some() => {
                    if let Some(i) = self
                        .grid
                        .as_ref()
                        .and_then(|g| g.vertical(self.buffer.index, !m.shift))
                    {
                        self.pick(i, w, cx);
                    }
                }
                "enter" => self.replace_text_in_range(None, "\n", w, cx),
                "left" | "right" => {
                    self.buffer.horizontal(key == "right", m.shift);
                    self.selection_changed(w, cx);
                }
                "home" | "end" => {
                    let caret = self.buffer.selection.head;
                    let t = self.buffer.text();
                    let next = if key == "home" {
                        t[..caret].rfind('\n').map_or(0, |i| i + 1)
                    } else {
                        t[caret..].find('\n').map_or(t.len(), |i| caret + i)
                    };
                    self.buffer.move_to(next, m.shift);
                    self.selection_changed(w, cx);
                }
                "up" | "down" | "pageup" | "pagedown" => {
                    let direction = if matches!(key, "up" | "pageup") {
                        -1.
                    } else {
                        1.
                    };
                    let rows = if key.starts_with("page") {
                        self.layout.as_ref().map_or(1., |layout| {
                            (layout.viewport.size.height / layout.line_height())
                                .floor()
                                .max(1.)
                        })
                    } else {
                        1.
                    };
                    self.vertical(direction * rows, m.shift);
                    self.selection_changed(w, cx);
                }
                _ => return,
            }
        }
        cx.stop_propagation();
    }

    fn paragraph_list(&self, width: f32, cx: &mut Context<Self>) -> Div {
        let count = self.buffer.doc.fields.len();
        let title = match self.buffer.doc.kind {
            Kind::Sheet => "셀",
            Kind::Slides => "슬라이드 텍스트",
            _ => "문단",
        };
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(width))
            .h_full()
            .bg(rgb(0xffffff))
            .border_r_1()
            .border_color(rgb(0xb6c9e4))
            .child(
                div()
                    .h(px(31.))
                    .pt(px(5.))
                    .px(px(10.))
                    .font_weight(FontWeight::BOLD)
                    .bg(rgb(0xeaf1fc))
                    .child(format!("{title}  {count}")),
            )
            .child(
                uniform_list(
                    "document-fields",
                    count,
                    cx.processor(|this, range: Range<usize>, _, cx| {
                        range
                            .map(|i| {
                                let field = &this.buffer.doc.fields[i];
                                let snippet = field
                                    .value
                                    .chars()
                                    .take(60)
                                    .collect::<String>()
                                    .replace(['\n', '\r', '\t'], " ");
                                let label = if field.read_only {
                                    format!("{}  ·  읽기 전용", field.label)
                                } else {
                                    field.label.clone()
                                };
                                div()
                                    .id(("field", i))
                                    .flex()
                                    .flex_col()
                                    .justify_center()
                                    .h(px(46.))
                                    .w_full()
                                    .px(px(10.))
                                    .cursor_pointer()
                                    .border_b_1()
                                    .border_color(rgb(0xe6ecf5))
                                    .when(i == this.buffer.index, |s| {
                                        s.bg(rgb(0x245aa0)).text_color(rgb(0xffffff))
                                    })
                                    .when(i != this.buffer.index, |s| {
                                        s.hover(|s| s.bg(rgb(0xe8f1fe)))
                                    })
                                    .child(
                                        div()
                                            .truncate()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .child(label),
                                    )
                                    .child(div().truncate().text_size(px(12.)).child(snippet))
                                    .on_click(cx.listener(move |this, _: &ClickEvent, w, cx| {
                                        this.pick(i, w, cx)
                                    }))
                            })
                            .collect()
                    }),
                )
                .track_scroll(&self.rows)
                .w_full()
                .flex_1()
                .min_h_0(),
            )
    }

    fn text_surface(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let b = &self.buffer;
        let selection = b.selection.range();
        let color = if b.locked() { 0x46566e } else { 0x141f2c };
        let highlight = if !selection.is_empty() {
            Some((
                selection,
                HighlightStyle {
                    background_color: Some(rgb(0xbad9ff).into()),
                    ..Default::default()
                },
            ))
        } else {
            b.marked.clone().map(|range| {
                (
                    range,
                    HighlightStyle {
                        underline: Some(UnderlineStyle {
                            thickness: px(1.),
                            color: Some(rgb(0x1e5cad).into()),
                            wavy: false,
                        }),
                        ..Default::default()
                    },
                )
            })
        };
        let len = b.text().len();
        let (content, single, measured) = if let Some(pages) = &self.pages {
            let measurements = Measurements::default();
            let content = pages.render(highlight.into_iter().collect(), Some(measurements.clone()));
            (content.into_any_element(), None, Some(measurements))
        } else {
            let value = if len == 0 {
                SharedString::from("\u{200b}")
            } else {
                SharedString::from(&b.doc.fields[b.index].value)
            };
            let text = StyledText::new(value).with_highlights(highlight);
            let layout = text.layout().clone();
            (text.into_any_element(), Some(layout), None)
        };
        let target = cx.entity();
        let overlay = canvas(
            |_, _, _| (),
            move |bounds, _, w, cx| {
                let focus = target.read(cx).focus.clone();
                w.handle_input(&focus, ElementInputHandler::new(bounds, target.clone()), cx);
                target.update(cx, |this, cx| {
                    let layout = if let Some(layout) = single {
                        Visible::single(layout, len, this.scroll.bounds())
                    } else if let (Some(ms), Some(pages)) = (measured, this.pages.as_mut())
                        && let Some(visible) = ms.finish(pages, bounds)
                    {
                        visible
                    } else {
                        return;
                    };
                    if let Some(pos) = layout.position_for_index(this.buffer.selection.head) {
                        let height = layout.line_height();
                        if focus.is_focused(w)
                            && this.buffer.selection.range().is_empty()
                            && !this.buffer.locked()
                        {
                            w.paint_quad(fill(
                                Bounds::new(pos, size(px(1.5), height)),
                                rgb(0x14458f),
                            ));
                        }
                        if std::mem::take(&mut this.reveal) {
                            let viewport = layout.viewport;
                            let delta = if pos.y < viewport.top() {
                                viewport.top() - pos.y + px(4.)
                            } else if pos.y + height > viewport.bottom() {
                                viewport.bottom() - pos.y - height - px(4.)
                            } else {
                                px(0.)
                            };
                            if delta != px(0.) {
                                if let Some(pages) = &this.pages {
                                    pages.scroll(-delta);
                                } else {
                                    let mut offset = this.scroll.offset();
                                    offset.y += delta;
                                    this.scroll.set_offset(offset);
                                }
                                cx.notify();
                            }
                        }
                    }
                    this.layout = Some(layout);
                });
            },
        )
        .absolute()
        .top_0()
        .left_0()
        .size_full();
        let grid = self.grid.is_some() || self.query;
        let font = 16. * self.zoom as f32 / 100.;
        let surface = div()
            .id("document-text")
            .flex_1()
            .min_h_0()
            .min_w_0()
            .h_full()
            .bg(rgb(0xffffff))
            .cursor(CursorStyle::IBeam)
            .text_size(px(font))
            .line_height(px(font * 1.55))
            .text_color(rgb(color))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::mouse_down))
            .on_mouse_move(cx.listener(Self::mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::mouse_up));
        if self.pages.is_some() {
            return surface
                .relative()
                .overflow_hidden()
                .child(content)
                .child(overlay);
        }
        surface
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .child(
                div()
                    .w_full()
                    .min_h_full()
                    .relative()
                    .px(px(if grid { 10. } else { 32. }))
                    .py(px(if grid { 6. } else { 27. }))
                    .child(content)
                    .child(overlay),
            )
    }
}

impl Render for Editor {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        Pages::sync(
            &mut self.pages,
            &self.buffer.doc.fields[self.buffer.index].value,
            self.zoom,
            self.reveal.then_some(self.buffer.selection.head),
        );
        if let Some(preview) = &self.preview {
            Pages::sync(&mut self.preview_pages, &preview.text, self.zoom, None);
        } else {
            self.preview_pages = None;
        }
        let width = f32::from(w.viewport_size().width);
        let mut body = div()
            .flex()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .bg(rgb(0xd8e1ec))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key));
        let field = &self.buffer.doc.fields[self.buffer.index];
        if self.query {
            return body.h_full().child(self.text_surface(cx));
        }
        if let Some(grid) = &self.grid {
            let address = if field.read_only {
                format!("{} · 읽기 전용", field.label)
            } else {
                field.label.clone()
            };
            return body
                .flex_col()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .w_full()
                        .h(px(61.))
                        .flex_none()
                        .gap(px(10.))
                        .pl(px(9.))
                        .border_b_1()
                        .border_color(rgb(0xb6c9e4))
                        .bg(rgb(0xeaf1fc))
                        .child(
                            div()
                                .truncate()
                                .max_w(px(175.))
                                .font_weight(FontWeight::BOLD)
                                .child(address),
                        )
                        .child(self.text_surface(cx)),
                )
                .child(grid.render(&self.buffer, width, cx));
        }
        if self.buffer.doc.fields.len() > 1 {
            body = body.child(self.paragraph_list((width * 0.23).clamp(168., 270.), cx));
        }
        if let Some(preview) = &self.preview {
            let pane = |title: &'static str| {
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_h_0()
                    .min_w_0()
                    .overflow_hidden()
                    .bg(rgb(0xffffff))
                    .child(
                        div()
                            .px(px(12.))
                            .py(px(4.))
                            .bg(rgb(0xeaf1fc))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(title),
                    )
            };
            let font = 16. * self.zoom as f32 / 100.;
            return body
                .gap(px(2.))
                .when(width < 815., |s| s.flex_col())
                .when(!self.reading, |d| {
                    d.child(pane("Markdown 원문").child(self.text_surface(cx)))
                })
                .child(
                    pane("미리 보기").child(
                        div()
                            .id("markdown-preview")
                            .flex_1()
                            .min_h_0()
                            .min_w_0()
                            .text_size(px(font))
                            .line_height(px(font * 1.55))
                            .map(|pane| {
                                if let Some(pages) = &self.preview_pages {
                                    pane.overflow_hidden()
                                        .child(pages.render(preview.highlights.clone(), None))
                                } else {
                                    pane.overflow_y_scroll()
                                        .px(px(32.))
                                        .py(px(27.))
                                        .child(preview.styled())
                                }
                            }),
                    ),
                );
        }
        body.child(
            div()
                .flex()
                .flex_1()
                .min_w_0()
                .h_full()
                .p(px(14.))
                .justify_center()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .flex_1()
                        .max_w(px(920.))
                        .h_full()
                        .min_w_0()
                        .bg(rgb(0xffffff))
                        .border_1()
                        .border_color(rgb(0xacbace))
                        .shadow_sm()
                        .child(self.text_surface(cx)),
                ),
        )
    }
}

impl EntityInputHandler for Editor {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let text = self.buffer.text();
        let bytes = utf8_range(text, r);
        *actual = Some(utf16_range(text, bytes.clone()));
        Some(text[bytes].into())
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.buffer.text().encode_utf16().count())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        let s = self.buffer.selection;
        Some(UTF16Selection {
            range: utf16_range(self.buffer.text(), s.range()),
            reversed: s.head < s.anchor,
        })
    }
    fn set_selected_text_range(
        &mut self,
        range: Range<usize>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let r = utf8_range(self.buffer.text(), range);
        self.buffer.selection = Selection {
            anchor: r.start,
            head: r.end,
        };
        self.selection_changed(w, cx);
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.buffer
            .marked
            .clone()
            .map(|r| utf16_range(self.buffer.text(), r))
    }
    fn unmark_text(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.commit_composition(w, cx);
    }
    fn accepts_text_input(&self, _: &mut Window, _: &mut Context<Self>) -> bool {
        !self.reading && !self.buffer.locked()
    }
    fn replace_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        text: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.reading {
            return;
        }
        self.input_text(r, text, false, None);
        self.content_changed(w, cx);
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.reading {
            return;
        }
        self.input_text(r, text, true, selected);
        self.content_changed(w, cx);
    }
    fn bounds_for_range(
        &mut self,
        r: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let layout = self.layout.as_ref()?;
        let range = utf8_range(self.buffer.text(), r);
        let start = layout.position_for_index(range.start)?;
        let end = layout.position_for_index(range.end)?;
        Some(Bounds::new(
            start,
            size((end.x - start.x).max(px(1.)), layout.line_height()),
        ))
    }
    fn character_index_for_point(
        &mut self,
        p: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        Some(self.buffer.text()[..self.hit(p)?].encode_utf16().count())
    }
}

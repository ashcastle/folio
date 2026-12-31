//! Search the commands actually offered by the current engine. Keep a small
//! index of labels only while open. Never copy a model, field value or page.
use super::*;
use gpui::{MouseButton, ScrollStrategy, UniformListScrollHandle, uniform_list};
use std::ops::Range;

struct Entry {
    side: bool,
    index: usize,
    key: String,
    label: String,
    section: String,
    terms: String,
}

fn info(control: &Control) -> Option<(&str, &str)> {
    match control {
        Control::Button { id, label, .. }
        | Control::Export { id, label, .. }
        | Control::Files { id, label, .. }
        | Control::Field { id, label, .. } => Some((id, label)),
        _ => None,
    }
}

fn entries(view: &api::View) -> Vec<Entry> {
    let mut out = Vec::new();
    for (side, items) in [(false, &view.toolbar), (true, &view.side)] {
        let mut topic = if side { "속성" } else { "도구" };
        for (index, item) in items.iter().enumerate() {
            if let Control::Section(title) = item {
                topic = title;
            }
            if let Some((key, label)) = info(item) {
                out.push(Entry {
                    side,
                    index,
                    key: key.into(),
                    label: label.into(),
                    section: topic.into(),
                    terms: format!("{topic} {label} {key}").to_lowercase(),
                });
            }
        }
    }
    out
}

impl Entry {
    fn current<'a>(&self, view: &'a api::View) -> Option<&'a Control> {
        let list = if self.side { &view.side } else { &view.toolbar };
        // Edits on the worker can complete while typing. Never let an old
        // row execute another command that has moved into the same slot.
        list.get(self.index)
            .filter(|c| info(c) == Some((self.key.as_str(), self.label.as_str())))
    }
}

pub(super) struct Search {
    pub(super) input: Entity<Editor>,
    index: Vec<Entry>,
    hits: Vec<usize>,
    selected: usize,
    scroll: UniformListScrollHandle,
    _changed: Subscription,
}

impl Search {
    fn filter(&mut self, text: &str) {
        self.selected = 0;
        let query = text.to_lowercase();
        let terms = query.split_whitespace().collect::<Vec<_>>();
        self.hits = self
            .index
            .iter()
            .enumerate()
            .filter(|(_, entry)| terms.iter().all(|word| entry.terms.contains(word)))
            .map(|(i, _)| i)
            .collect();
        self.scroll.scroll_to_item(0, ScrollStrategy::Top);
    }
}

impl Pane {
    pub(crate) fn toggle_commands(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.commands.take().is_some() {
            w.focus(&self.focus, cx);
            cx.notify();
            return;
        }
        if !self.ready || self.failed {
            return;
        }
        self.commit(w, cx);
        let Some(frame) = &self.frame else { return };
        let index = entries(&frame.view);
        let Ok(doc) = Document::blank(Kind::Text, 0) else {
            return;
        };
        let input = cx.new(|cx| Editor::search_field(doc, cx));
        let changed = cx.subscribe(
            &input,
            |pane, input, _: &super::super::editor::Changed, cx| {
                if let Some(search) = &mut pane.commands {
                    search.filter(input.read(cx).buffer.text());
                    cx.notify();
                }
            },
        );
        w.focus(&input.read(cx).focus.clone(), cx);
        self.commands = Some(Search {
            input,
            hits: (0..index.len()).collect(),
            index,
            selected: 0,
            scroll: UniformListScrollHandle::default(),
            _changed: changed,
        });
        cx.notify();
    }

    fn apply_result(&mut self, row: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(search) = &self.commands else { return };
        let Some(&i) = search.hits.get(row) else {
            return;
        };
        let entry = &search.index[i];
        let current = self
            .frame
            .as_ref()
            .and_then(|f| entry.current(&f.view))
            .cloned();
        if entry.side && current.is_some() {
            self.inspector = true;
            self.properties.scroll_to_reveal_item(entry.index);
        }
        self.commands = None;
        if let Some(c) = current {
            self.activate(c, w, cx);
        } else {
            self.error = Some("선택한 작업이 변경되었습니다. 명령을 다시 찾아보세요.".into());
            w.focus(&self.focus, cx);
        }
        cx.notify();
    }

    pub(super) fn command_key(
        &mut self,
        event: &KeyDownEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(search) = self.commands.as_mut() else {
            return;
        };
        if event.prefer_character_input || search.input.read(cx).buffer.marked.is_some() {
            return;
        }
        let selected = search.selected;
        let count = search.hits.len();
        match event.keystroke.key.as_str() {
            "escape" => self.toggle_commands(w, cx),
            "enter" => self.apply_result(selected, w, cx),
            "up" | "down" if count > 0 => {
                search.selected = if event.keystroke.key == "down" {
                    (selected + 1) % count
                } else {
                    (selected + count - 1) % count
                };
                search
                    .scroll
                    .scroll_to_item(search.selected, ScrollStrategy::Nearest);
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }
    pub(super) fn command_view(&self, w: &Window, cx: &Context<Self>) -> Div {
        let search = self.commands.as_ref().unwrap();
        let count = search.hits.len();
        let rows = uniform_list(
            "command-list",
            count,
            cx.processor(|pane, range: Range<usize>, _, cx| {
                let Some(search) = pane.commands.as_ref() else {
                    return vec![];
                };
                range
                    .filter_map(|row| {
                        let entry = &search.index[*search.hits.get(row)?];
                        let icon = pane
                            .frame
                            .as_ref()
                            .and_then(|f| entry.current(&f.view))
                            .and_then(|c| icons::action(pane.id, c, 19.))
                            .unwrap_or_else(|| icons::app("commands", 17.));
                        Some(
                            div()
                                .id(("command", row))
                                .flex()
                                .items_center()
                                .rounded(px(4.))
                                .cursor_pointer()
                                .h(px(35.))
                                .gap(px(9.))
                                .px(px(11.))
                                .when(search.selected == row, |d| {
                                    d.bg(rgb(0xdcecff)).text_color(rgb(0x063b82))
                                })
                                .hover(|d| d.bg(rgb(0xe8f3ff)))
                                .child(icon)
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .child(entry.label.clone()),
                                )
                                .child(
                                    div()
                                        .text_size(px(12.))
                                        .text_color(rgb(0x4e698c))
                                        .max_w(px(150.))
                                        .truncate()
                                        .child(entry.section.clone()),
                                )
                                .on_click(
                                    cx.listener(move |p, _, w, cx| p.apply_result(row, w, cx)),
                                ),
                        )
                    })
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(&search.scroll)
        .w_full()
        .min_h_0()
        .flex_1();
        let height = (f32::from(w.viewport_size().height) - 178.).clamp(115., 414.);
        div()
            .absolute()
            .inset_0()
            .flex()
            .flex_col()
            .items_center()
            .pt(px(16.))
            .px(px(15.))
            .occlude()
            .bg(gpui::rgba(0x10264633))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|pane, _, w, cx| pane.toggle_commands(w, cx)),
            )
            .child(
                div()
                    .w_full()
                    .max_w(px(498.))
                    .h(px(height))
                    .flex()
                    .flex_col()
                    .p(px(6.))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .bg(rgb(0xffffff))
                    .rounded(px(8.))
                    .shadow_lg()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(9.))
                            .px(px(8.))
                            .h(px(43.))
                            .flex_none()
                            .border_b_1()
                            .border_color(rgb(0xb8cee9))
                            .child(icons::app("find", 16.))
                            .child("명령 찾기")
                            .child(
                                div()
                                    .h(px(35.))
                                    .min_w_0()
                                    .flex_1()
                                    .child(search.input.clone()),
                            )
                            .child(
                                chip("close-commands")
                                    .child(icons::app("close", 16.))
                                    .tooltip(icons::hint("닫기  Esc"))
                                    .on_click(
                                        cx.listener(|pane, _, w, cx| pane.toggle_commands(w, cx)),
                                    ),
                            ),
                    )
                    .when(count == 0, |d| {
                        d.child(div().p(px(15.)).child("일치하는 명령이 없습니다."))
                    })
                    .child(rows)
                    .child(
                        div()
                            .h(px(24.))
                            .pt(px(3.))
                            .pl(px(9.))
                            .text_size(px(12.))
                            .text_color(rgb(0x4e698c))
                            .child(format!(
                                "{count}개   ·   ↑ ↓ 이동    Enter 실행    Esc 닫기"
                            )),
                    ),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_live_controls_without_exposing_values_or_executing_stale_commands() {
        let mut view = api::View {
            toolbar: vec![Control::button("fit", "맞춤")],
            side: vec![
                Control::section("치수"),
                Control::field("length", "길이", "private-value"),
            ],
            ..Default::default()
        };
        let list = entries(&view);
        assert_eq!(list.len(), 2);
        assert!(list[1].terms.contains("치수 길이"));
        assert!(!list[1].terms.contains("private-value"));
        assert!(matches!(
            list[1].current(&view),
            Some(Control::Field { .. })
        ));
        view.side[1] = Control::button("delete", "삭제");
        assert!(list[1].current(&view).is_none());
    }
}

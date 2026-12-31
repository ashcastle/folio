//! Search the commands actually offered by the current engine. Keep a small
//! index of labels only while open. Never copy a model, field value or page.
use super::*;
use gpui::{MouseButton, ScrollStrategy, UniformListScrollHandle, uniform_list};
use std::ops::Range;

const ROW: f32 = 35.;
fn palette_height(viewport: f32) -> f32 {
    // The query, filters, hint and insets take 113 px. Leave room for
    // the tab strip, menus and status, then fit a whole number of rows.
    const FIXED: f32 = 113.;
    let rows = ((viewport - 126. - FIXED) / ROW).floor().clamp(1., 9.);
    FIXED + rows * ROW
}

struct Entry {
    kind: std::mem::Discriminant<Control>,
    side: bool,
    pinnable: bool,
    index: usize,
    key: String,
    label: String,
    section: String,
    terms: String,
}

pub(super) fn info(control: &Control) -> Option<(&str, &str)> {
    match control {
        Control::Button { id, label, .. }
        | Control::Export { id, label, .. }
        | Control::Files { id, label, .. }
        | Control::Field { id, label, .. } => Some((id, label)),
        _ => None,
    }
}

fn entries(tool: &str, view: &api::View) -> Vec<Entry> {
    let mut out = Vec::new();
    for (side, items) in [(false, &view.toolbar), (true, &view.side)] {
        let mut topic = tr(if side { "속성" } else { "도구" });
        for (index, item) in items.iter().enumerate() {
            if let Control::Section(title) = item {
                topic = language::section(tool, title, items.get(index + 1));
            }
            if let Some((key, label)) = info(item) {
                out.push(Entry {
                    kind: std::mem::discriminant(item),
                    side,
                    pinnable: matches!(item, Control::Button { .. }) && shortcuts::fixed(tool, key),
                    index,
                    key: key.into(),
                    label: label.into(),
                    section: topic.into(),
                    terms: crate::portable::search::terms(&format!(
                        "{topic} {label} {key} {}",
                        language::control(key, label)
                    )),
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
        list.get(self.index).filter(|c| {
            std::mem::discriminant(*c) == self.kind
                && info(c) == Some((self.key.as_str(), self.label.as_str()))
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Group {
    All,
    Favorites,
    Recent,
    Sequences,
    Name,
}

#[derive(Clone)]
enum Hit {
    Command(usize),
    Unavailable(String),
    Sequence(personal::Sequence),
}

pub(super) struct Search {
    pub(super) input: Entity<Editor>,
    index: Vec<Entry>,
    compact: bool,
    hits: Vec<Hit>,
    selected: usize,
    group: Group,
    confirm: Option<usize>,
    hint: Option<&'static str>,
    scroll: UniformListScrollHandle,
    _changed: Subscription,
}

impl Search {
    fn filter(&mut self, text: &str, prefs: &personal::Personal) {
        use crate::portable::search::{matches, query, terms};
        self.selected = 0;
        self.confirm = None;
        self.hint = None;
        let query = query(text);
        self.hits = match self.group {
            Group::All => self
                .index
                .iter()
                .enumerate()
                .filter(|(_, entry)| matches(&entry.terms, &query))
                .map(|(i, _)| Hit::Command(i))
                .collect(),
            Group::Favorites | Group::Recent => {
                let list = if self.group == Group::Favorites {
                    &prefs.favorites
                } else {
                    &prefs.recent
                };
                list.iter()
                    .filter_map(|key| {
                        if let Some((i, e)) = self
                            .index
                            .iter()
                            .enumerate()
                            .find(|(_, e)| e.pinnable && e.key == *key)
                        {
                            matches(&e.terms, &query).then_some(Hit::Command(i))
                        } else {
                            (self.group == Group::Favorites && matches(&terms(key), &query))
                                .then(|| Hit::Unavailable(key.clone()))
                        }
                    })
                    .collect()
            }
            Group::Sequences => prefs
                .sequences
                .iter()
                .filter(|seq| matches(&terms(&seq.title), &query))
                .cloned()
                .map(Hit::Sequence)
                .collect(),
            Group::Name => Vec::new(),
        };
        self.scroll.scroll_to_item(0, ScrollStrategy::Top);
    }
}

fn tab_action(id: &'static str, icon: &str, label: &'static str, compact: bool) -> Stateful<Div> {
    let label = tr(label);
    let hint = if id == "start-recording" {
        format!(
            "{label} · {}",
            tr("일반 편집 버튼을 32단계까지 기록합니다.")
        )
    } else {
        label.to_owned()
    };
    let b = chip(id)
        .role(gpui::Role::Button)
        .aria_label(label)
        .tooltip(icons::hint(hint))
        .gap(px(4.))
        .px(px(6.))
        .flex_none()
        .child(icons::app(icon, 16.))
        .when(!compact, |b| b.child(label));
    #[cfg(feature = "visual-tests")]
    let b = super::super::qa::interactions::target(b, id);
    b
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
        self.shortcuts.stop();
        self.commit(w, cx);
        let Some(frame) = &self.frame else { return };
        let index = entries(self.id, &frame.view);
        let Ok(doc) = Document::blank(Kind::Text, 0) else {
            return;
        };
        let input = cx.new(|cx| Editor::search_field(doc, cx));
        let changed = cx.subscribe(
            &input,
            |pane, input, _: &super::super::editor::Changed, cx| {
                if let Some(search) = &mut pane.commands {
                    search.filter(input.read(cx).buffer.text(), &pane.shortcuts.prefs.borrow());
                    cx.notify();
                }
            },
        );
        w.focus(&input.read(cx).focus.clone(), cx);
        self.commands = Some(Search {
            compact: self.toolbar_scroll.bounds().size.width < px(520.),
            input,
            hits: (0..index.len()).map(Hit::Command).collect(),
            index,
            selected: 0,
            group: Group::All,
            hint: None,
            confirm: None,
            scroll: UniformListScrollHandle::default(),
            _changed: changed,
        });
        cx.notify();
    }

    fn choose_group(&mut self, group: Group, w: &mut Window, cx: &mut Context<Self>) {
        let Some(s) = &mut self.commands else { return };
        s.group = group;
        let input = s.input.read(cx);
        s.filter(input.buffer.text(), &self.shortcuts.prefs.borrow());
        w.focus(&input.focus.clone(), cx);
        cx.notify();
    }

    fn pin(&mut self, key: &str, w: &mut Window, cx: &mut Context<Self>) {
        let Some(group) = self.commands.as_ref().map(|s| s.group) else {
            return;
        };
        if self.shortcuts.prefs.borrow_mut().toggle(key) {
            self.persist_commands();
            self.choose_group(group, w, cx);
        } else if let Some(s) = &mut self.commands {
            s.hint = Some("즐겨찾기는 28개까지 추가할 수 있습니다.");
            cx.notify();
        }
    }

    pub(super) fn end_recording(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.commands = None;
        self.toggle_commands(w, cx);
        self.choose_group(Group::Name, w, cx);
    }
    fn save_sequence(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let (Some(s), Some(steps)) = (&mut self.commands, &self.shortcuts.recording) else {
            return;
        };
        if self.shortcuts.waiting() {
            s.hint = Some("마지막 단계가 끝날 때까지 기다려 주세요.");
        } else if !self
            .shortcuts
            .prefs
            .borrow_mut()
            .add(s.input.read(cx).buffer.text(), steps)
        {
            s.hint = Some("이름은 1~60자입니다. 순서는 48개까지 저장할 수 있습니다.");
        } else {
            self.persist_commands();
            self.shortcuts.reset(false);
            self.commands = None;
            self.toggle_commands(w, cx);
            self.choose_group(Group::Sequences, w, cx);
        }
        cx.notify();
    }
    fn remove_sequence(&mut self, row: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(s) = &mut self.commands else { return };
        let Some(Hit::Sequence(seq)) = s.hits.get(row) else {
            return;
        };
        if s.confirm != Some(row) {
            s.confirm = Some(row);
            s.hint = Some("삭제를 한 번 더 누르면 기록한 순서가 지워집니다.");
            cx.notify();
            return;
        }
        {
            let mut prefs = self.shortcuts.prefs.borrow_mut();
            if let Some(i) = prefs
                .sequences
                .iter()
                .position(|p| p.steps == seq.steps && p.title == seq.title)
            {
                prefs.sequences.remove(i);
            }
        }
        self.persist_commands();
        self.choose_group(Group::Sequences, w, cx);
    }

    fn apply_result(&mut self, row: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(search) = &mut self.commands else {
            return;
        };
        if search.group == Group::Name {
            self.save_sequence(w, cx);
            return;
        }
        let Some(hit) = search.hits.get(row).cloned() else {
            return;
        };
        let i = match hit {
            Hit::Command(i) => i,
            Hit::Unavailable(_) => return,
            Hit::Sequence(seq) => {
                if self.shortcuts.recording.is_some() {
                    search.hint = Some("먼저 진행 중인 기록을 마쳐 주세요.");
                    cx.notify();
                    return;
                }
                self.commands = None;
                w.focus(&self.focus, cx);
                self.play_steps(seq.steps.into_iter(), cx);
                return;
            }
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
            self.error = Some(tr("선택한 작업이 변경되었습니다. 명령을 다시 찾아보세요.").into());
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
    fn command_row(&self, row: usize, cx: &Context<Self>) -> Option<Div> {
        let s = self.commands.as_ref()?;
        let hit = s.hits.get(row)?;
        let (icon, caption, section, pin) = match hit {
            Hit::Command(i) => {
                let entry = &s.index[*i];
                let control = self.frame.as_ref().and_then(|f| entry.current(&f.view));
                let icon = control
                    .and_then(|c| icons::action(self.id, c, 19.))
                    .unwrap_or_else(|| icons::app("commands", 17.));
                (
                    icon,
                    language::control(&entry.key, &entry.label).to_string(),
                    entry.section.clone(),
                    entry.pinnable.then_some(entry.key.clone()),
                )
            }
            Hit::Sequence(seq) => {
                let n = seq.steps.len();
                let count = if language::english() {
                    format!("{n} steps")
                } else {
                    format!("{n}단계")
                };
                (
                    icons::app("play-steps", 18.),
                    seq.title.clone(),
                    count,
                    None,
                )
            }
            Hit::Unavailable(key) => (
                icons::app("commands", 17.),
                key.clone(),
                tr("지금은 사용할 수 없음").into(),
                Some(key.clone()),
            ),
        };
        let mut item = div()
            .id(("command", row))
            .aria_label(caption.clone())
            .when(s.compact && !matches!(hit, Hit::Sequence(_)), |d| {
                d.tooltip(icons::hint(format!("{caption} · {section}")))
            })
            .flex()
            .items_center()
            .h(px(34.))
            .min_w_0()
            .flex_1()
            .gap(px(8.))
            .px(px(9.))
            .rounded(px(4.))
            .child(icon)
            .child(div().flex_1().min_w_0().truncate().child(caption))
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(0x4e698c))
                    .max_w(px(if s.compact { 82. } else { 142. }))
                    .truncate()
                    .child(section),
            );
        if let Hit::Sequence(seq) = hit {
            let tip = seq
                .steps
                .iter()
                .map(|id| {
                    s.index
                        .iter()
                        .find(|e| e.key == *id && e.pinnable)
                        .map_or(id.as_str(), |e| language::control(&e.key, &e.label))
                })
                .collect::<Vec<_>>()
                .join(" → ");
            item = item.tooltip(icons::hint(tip));
        }
        if !matches!(hit, Hit::Unavailable(_)) {
            item = item
                .role(gpui::Role::Button)
                .cursor_pointer()
                .hover(|d| d.bg(rgb(0xe8f3ff)))
                .on_click(cx.listener(move |p, _, w, cx| p.apply_result(row, w, cx)));
        }
        #[cfg(feature = "visual-tests")]
        let item = super::super::qa::interactions::target(item, &format!("command-{row}"));
        let mut result = div()
            .flex()
            .items_center()
            .h(px(ROW))
            .w_full()
            .rounded(px(4.))
            .when(s.selected == row, |r| {
                r.bg(rgb(0xdcecff)).text_color(rgb(0x063b82))
            })
            .child(item);
        if let Some(key) = pin {
            let active = self.shortcuts.prefs.borrow().favorites.contains(&key);
            let label = tr(if active {
                "즐겨찾기에서 제거"
            } else {
                "즐겨찾기에 추가"
            });
            let star = chip(("favorite", row))
                .role(gpui::Role::Button)
                .aria_label(label)
                .flex_none()
                .px(px(4.))
                .child(
                    div()
                        .p(px(4.))
                        .rounded(px(4.))
                        .when(active, |d| d.bg(rgb(0xffda76)))
                        .child(icons::app("favorite", 17.)),
                )
                .when(!active, |d| d.opacity(0.48))
                .tooltip(icons::hint(label));
            #[cfg(feature = "visual-tests")]
            let star = super::super::qa::interactions::target(star, &format!("favorite-{row}"));
            result =
                result.child(star.on_click(cx.listener(move |p, _, w, cx| p.pin(&key, w, cx))));
        } else if matches!(hit, Hit::Sequence(_)) {
            let delete = chip(("forget-sequence", row))
                .role(gpui::Role::Button)
                .aria_label(tr("작업 순서 삭제"))
                .flex_none()
                .child(icons::app("remove-sequence", 16.))
                .when(s.confirm == Some(row), |b| {
                    b.bg(rgb(0xffd3c9)).child(tr("삭제"))
                })
                .tooltip(icons::hint(tr("작업 순서 삭제")));
            #[cfg(feature = "visual-tests")]
            let delete =
                super::super::qa::interactions::target(delete, &format!("forget-sequence-{row}"));
            result = result.child(
                delete.on_click(cx.listener(move |p, _, w, cx| p.remove_sequence(row, w, cx))),
            );
        }
        Some(result)
    }

    fn command_tabs(&self, s: &Search, cx: &Context<Self>) -> Div {
        let compact = s.compact;
        let action = |id, icon, label| tab_action(id, icon, label, compact);
        let pane = cx.weak_entity();
        // Measure the tab row inside the actual palette, including side panels.
        let measure = gpui::canvas(
            |_, _, _| (),
            move |bounds, _, _, cx| {
                let small = bounds.size.width < px(490.);
                if small != compact {
                    cx.defer(move |cx| {
                        let _ = pane.update(cx, |p, cx| {
                            if let Some(s) = &mut p.commands {
                                s.compact = small;
                                cx.notify();
                            }
                        });
                    });
                }
            },
        );
        let mut top = div()
            .relative()
            .child(measure.absolute().inset_0())
            .flex()
            .gap(px(3.))
            .items_center()
            .flex_none()
            .h(px(36.))
            .text_size(px(12.));
        if s.group == Group::Name {
            return top
                .child(
                    action("save-sequence", "save", "저장")
                        .bg(rgb(0xdcecff))
                        .on_click(cx.listener(|p, _, w, cx| p.save_sequence(w, cx))),
                )
                .child(
                    action("resume-recording", "record-steps", "계속 기록")
                        .on_click(cx.listener(|p, _, w, cx| p.toggle_commands(w, cx))),
                )
                .child(
                    action("discard-recording", "remove-sequence", "기록 버리기").on_click(
                        cx.listener(|p, _, w, cx| {
                            p.shortcuts.reset(false);
                            p.toggle_commands(w, cx);
                        }),
                    ),
                );
        }
        for (id, icon, label, group) in [
            ("command-all", "menu", "전체", Group::All),
            (
                "command-favorites",
                "favorite",
                "즐겨찾기",
                Group::Favorites,
            ),
            ("command-recent", "recent", "최근 명령", Group::Recent),
            (
                "command-sequences",
                "numbers",
                "작업 순서",
                Group::Sequences,
            ),
        ] {
            top = top.child(
                action(id, icon, label)
                    .when(group == s.group, |b| {
                        b.aria_toggled(gpui::Toggled::True)
                            .bg(rgb(0xdcecff))
                            .text_color(rgb(0x063b82))
                    })
                    .on_click(cx.listener(move |p, _, w, cx| p.choose_group(group, w, cx))),
            );
        }
        top = top.child(div().flex_1());
        if let Some(steps) = &self.shortcuts.recording {
            top.child(
                action("end-recording", "end-steps", "기록 마치기")
                    .bg(rgb(0xffe9e3))
                    .child(steps.len().to_string())
                    .on_click(cx.listener(|p, _, w, cx| p.end_recording(w, cx))),
            )
        } else {
            top.child(
                action("start-recording", "record-steps", "작업 순서 기록").on_click(cx.listener(
                    |p, _, w, cx| {
                        p.shortcuts.reset(true);
                        p.toggle_commands(w, cx);
                    },
                )),
            )
        }
    }

    pub(super) fn command_view(&self, w: &Window, cx: &Context<Self>) -> Div {
        let s = self.commands.as_ref().unwrap();
        let count = s.hits.len();
        let naming = s.group == Group::Name;
        let rows = uniform_list(
            "command-list",
            count,
            cx.processor(|pane, range: Range<usize>, _, cx| {
                range
                    .filter_map(|row| pane.command_row(row, cx))
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(&s.scroll)
        .w_full()
        .min_h_0()
        .flex_1();
        let height = palette_height(f32::from(w.viewport_size().height));
        let hint = if let Some(label) = s.hint {
            tr(label).to_owned()
        } else if naming {
            tr("버튼만 기록합니다. 값 입력과 파일, 녹음은 제외됩니다.").to_owned()
        } else if language::english() {
            format!("{count}   ·   ↑ ↓ Move    Enter Run    Esc Close")
        } else {
            format!("{count}개   ·   ↑ ↓ 이동    Enter 실행    Esc 닫기")
        };
        let mut panel = div()
            .w_full()
            .max_w(px(526.))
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
                    .h(px(42.))
                    .flex_none()
                    .border_b_1()
                    .border_color(rgb(0xb8cee9))
                    .child(icons::app(if naming { "numbers" } else { "find" }, 16.))
                    .child(tr(if naming {
                        "작업 순서 이름"
                    } else {
                        "명령 찾기"
                    }))
                    .child(div().h(px(35.)).min_w_0().flex_1().child(s.input.clone()))
                    .child(
                        chip("close-commands")
                            .role(gpui::Role::Button)
                            .aria_label(tr("닫기  Esc"))
                            .child(icons::app("close", 16.))
                            .tooltip(icons::hint(tr("닫기  Esc")))
                            .on_click(cx.listener(|p, _, w, cx| p.toggle_commands(w, cx))),
                    ),
            )
            .child(self.command_tabs(s, cx));
        if naming {
            let mut steps = div()
                .id("recorded-steps")
                .overflow_y_scroll()
                .min_h_0()
                .flex_1()
                .pl(px(9.));
            if let Some(seq) = &self.shortcuts.recording {
                if seq.is_empty() {
                    steps = steps.child(tr("기록한 버튼이 없습니다. 계속 기록하거나 버리세요."));
                }
                for (i, key) in seq.iter().enumerate() {
                    let label = s
                        .index
                        .iter()
                        .find(|e| e.pinnable && e.key == *key)
                        .map_or(key.as_str(), |e| language::control(&e.key, &e.label));
                    steps = steps.child(div().child(format!("{}. {label}", i + 1)));
                }
            }
            panel = panel.child(steps);
        } else if count == 0 {
            let label = match s.group {
                Group::Favorites if s.input.read(cx).buffer.text().is_empty() => {
                    "명령 옆의 별을 눌러 즐겨찾기에 추가하세요."
                }
                Group::Recent if s.input.read(cx).buffer.text().is_empty() => {
                    "아직 사용한 명령이 없습니다."
                }
                Group::Sequences if s.input.read(cx).buffer.text().is_empty() => {
                    "작업 순서 기록을 누른 다음 편집 버튼을 선택하세요."
                }
                _ => "일치하는 명령이 없습니다.",
            };
            panel = panel.child(div().p(px(10.)).flex_1().child(tr(label)));
        } else {
            panel = panel.child(rows);
        }
        panel = panel.child(
            div()
                .h(px(23.))
                .flex_none()
                .pt(px(3.))
                .pl(px(8.))
                .text_size(px(12.))
                .text_color(rgb(if s.hint.is_some() { 0x9f3012 } else { 0x4e698c }))
                .truncate()
                .child(hint),
        );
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
                cx.listener(|p, _, w, cx| p.toggle_commands(w, cx)),
            )
            .child(panel)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palette_fits_complete_rows_even_at_minimum_window_size() {
        assert_eq!(palette_height(380.), 113. + 4. * ROW);
        assert_eq!(palette_height(784.), 113. + 9. * ROW);
        for height in 380..820 {
            let h = palette_height(height as f32);
            assert!(h <= height as f32 - 126.);
            assert_eq!((h - 113.) % ROW, 0.);
        }
    }
    #[test]
    fn english_commands_find_both_languages_and_validate_the_original_caption() {
        language::in_english(|| {
            let mut view = api::View {
                toolbar: vec![Control::button("quick-mask", "빠른 마스크")],
                side: vec![
                    Control::field("brush.radius", "반경 px", "저장"),
                    Control::button("asset-3", "복사"),
                ],
                ..Default::default()
            };
            let rows = entries("photo", &view);
            assert!(rows[0].terms.contains("quick mask") && rows[0].terms.contains("빠른 마스크"));
            assert!(rows[1].terms.contains("radius"));
            assert!(!rows[1].terms.contains("저장"));
            assert!(!rows[2].terms.contains("copy"));
            assert!(rows[0].current(&view).is_some());
            view.toolbar[0] = Control::button("quick-mask", "선택 적용");
            assert!(rows[0].current(&view).is_none());
        });
    }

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
        let list = entries("cad", &view);
        assert_eq!(list.len(), 2);
        assert!(list[1].terms.contains("치수 길이"));
        assert!(!list[1].terms.contains("private-value"));
        assert!(matches!(
            list[1].current(&view),
            Some(Control::Field { .. })
        ));
        view.side[1] = Control::files("length", "길이", false);
        assert!(list[1].current(&view).is_none());
        view.side[1] = Control::button("delete", "삭제");
        assert!(list[1].current(&view).is_none());
    }
}

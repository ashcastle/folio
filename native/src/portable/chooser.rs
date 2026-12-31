//! Search the native tools and original document templates by title or task.
use super::*;
use crate::package::templates::{self, FORMS};

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum List {
    Tools,
    Templates,
    Recent,
}

enum Choice {
    Tool(&'static str),
    Template(usize),
    File(PathBuf),
}

struct Row {
    choice: Choice,
    title: String,
    detail: String,
}
impl Row {
    fn icon(&self) -> gpui::Img {
        match &self.choice {
            Choice::Tool(id) => home::art(id),
            Choice::Template(_) => home::art("new-template"),
            Choice::File(path) => icons::path_icon(path, 32.),
        }
    }
}

pub(super) struct Chooser {
    list: List,
    selected: usize,
    scroll: gpui::ScrollHandle,
    previous: Option<usize>,
    search: Entity<Editor>,
    _subscription: Subscription,
}

impl Chooser {
    fn matches(&self, history: &History, cx: &gpui::App) -> Vec<Row> {
        let query = self.search.read(cx).buffer.text().to_lowercase();
        let matches = |text: String| {
            let text = text.to_lowercase();
            query.split_whitespace().all(|part| text.contains(part))
        };
        match self.list {
            List::Templates => FORMS
                .iter()
                .enumerate()
                .filter(|(_, (name, desc))| matches(format!("{name} {desc}")))
                .map(|(i, &(name, desc))| Row {
                    choice: Choice::Template(i),
                    title: name.into(),
                    detail: desc.into(),
                })
                .collect(),
            List::Tools => home::tools()
                .filter(|id| {
                    matches(format!(
                        "{id} {} {}",
                        home::title(id),
                        home::description(id)
                    ))
                })
                .map(|id| Row {
                    choice: Choice::Tool(id),
                    title: home::title(id).into(),
                    detail: home::description(id).into(),
                })
                .collect(),
            // Only use stored text on the UI thread. Resolving a network path
            // belongs to History::lookup, after the file has been chosen.
            List::Recent => history
                .entries
                .iter()
                .filter(|entry| matches(entry.path().to_string_lossy().into_owned()))
                .map(|entry| Row {
                    choice: Choice::File(entry.path().to_owned()),
                    title: entry.name.clone(),
                    detail: entry
                        .path()
                        .parent()
                        .unwrap_or(Path::new(""))
                        .display()
                        .to_string(),
                })
                .collect(),
        }
    }

    pub fn render(&self, history: &History, cx: &Context<Portable>) -> Div {
        let mut entries = div()
            .id("choice-list")
            .track_scroll(&self.scroll)
            .overflow_y_scroll()
            .flex_1()
            .min_h_0()
            .pb(px(18.));
        let items = self.matches(history, cx);
        if items.is_empty() {
            entries = entries.child(div().p(px(12.)).child(
                if self.list == List::Recent && history.entries.is_empty() {
                    "최근에 연 문서가 없습니다."
                } else {
                    "검색 결과가 없습니다."
                },
            ));
        }
        for (index, row) in items.into_iter().enumerate() {
            let icon = row.icon();
            let detail = if self.list == List::Recent {
                let folder = Path::new(&row.detail);
                if folder.components().count() > 3 {
                    let start = folder.ancestors().nth(2).unwrap_or(folder);
                    format!(
                        "…{}{}",
                        std::path::MAIN_SEPARATOR,
                        folder.strip_prefix(start).unwrap_or(folder).display()
                    )
                } else {
                    row.detail.clone()
                }
            } else {
                row.detail.clone()
            };
            entries = entries.child(
                div()
                    .id(("choice", index))
                    .flex()
                    .items_center()
                    .h(px(60.))
                    .gap(px(14.))
                    .cursor_pointer()
                    .px(px(12.))
                    .mb(px(4.))
                    .bg(rgb(0xffffff))
                    .rounded(px(5.))
                    .border_1()
                    .border_color(rgb(0xd4e1f2))
                    .hover(|d| d.bg(rgb(0xe8f1ff)).border_color(rgb(0x8badd6)))
                    .when(index == self.selected, |d| {
                        d.bg(rgb(0xe1efff)).border_color(rgb(0x3777bd))
                    })
                    .child(icon)
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .w(px(if self.list == List::Recent {
                                225.
                            } else {
                                145.
                            }))
                            .truncate()
                            .id(("choice-title", index))
                            .tooltip(icons::hint(row.title.clone()))
                            .child(row.title),
                    )
                    .child(
                        div()
                            .flex_1()
                            .truncate()
                            .text_color(rgb(0x536d8c))
                            .id(("choice-parent", index))
                            .tooltip(icons::hint(row.detail.clone()))
                            .child(detail),
                    )
                    .on_click(cx.listener(move |desk, _: &ClickEvent, w, cx| {
                        desk.choose(&row.choice, w, cx)
                    })),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .w_full()
            .max_w(px(810.))
            .mx_auto()
            .gap(px(13.))
            .px(px(30.))
            .pt(px(25.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_size(px(19.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(match self.list {
                                List::Templates => "양식으로 새 문서 만들기",
                                List::Tools => "작업 찾기",
                                List::Recent => "최근 문서 열기",
                            }),
                    )
                    .child(
                        button("back-home", Command::Home, cx)
                            .gap(px(5.))
                            .child(icons::app("home", 17.))
                            .child("시작 화면"),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
                    .child(icons::app("find", 18.))
                    .child("검색")
                    .child(
                        div()
                            .flex_1()
                            .h(px(38.))
                            .border_1()
                            .border_color(rgb(0x759ac8))
                            .child(self.search.clone()),
                    ),
            )
            .child(entries)
    }
    #[cfg(target_os = "macos")]
    pub fn input(&self) -> &Entity<Editor> {
        &self.search
    }
}
impl Portable {
    pub(super) fn show_chooser(&mut self, list: List, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let previous = self
            .active
            .or_else(|| self.chooser.as_ref().and_then(|s| s.previous));
        self.switch(None, w, cx);
        let doc = Document::blank(Kind::Text, 0).expect("빈 검색어");
        let search = cx.new(|cx| Editor::search_field(doc, cx));
        let subscription = cx.subscribe(&search, |desk, _, _: &editor::Changed, cx| {
            if let Some(chooser) = &mut desk.chooser {
                chooser.selected = 0;
                chooser.scroll.scroll_to_item(0);
            }
            cx.notify();
        });
        w.focus(&search.read(cx).focus.clone(), cx);
        self.chooser = Some(Chooser {
            list,
            selected: 0,
            previous,
            scroll: gpui::ScrollHandle::new(),
            search,
            _subscription: subscription,
        });
        cx.notify();
    }
    fn choose(&mut self, choice: &Choice, w: &mut Window, cx: &mut Context<Self>) {
        let result = match choice {
            Choice::Template(i) => templates::open(*i).and_then(|doc| self.add(doc, w, cx)),
            Choice::Tool(id) => self.mount(id, Source::New, false, w, cx),
            Choice::File(path) => {
                if let Some(i) = self.history.entries.iter().position(|e| e.path() == path) {
                    self.home_action(Action::Recent(i), w, cx);
                }
                return;
            }
        };
        if let Err(e) = result {
            self.issue(e, w, cx);
        }
    }
    pub(super) fn handle_chooser(
        &mut self,
        e: &KeyDownEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(chooser) = &mut self.chooser else {
            return false;
        };
        if e.prefer_character_input || chooser.search.read(cx).buffer.marked.is_some() {
            return false;
        }
        match e.keystroke.key.as_str() {
            "escape" => {
                let index = chooser.previous.filter(|i| *i < self.tabs.len());
                self.switch(index, w, cx);
            }
            "up" | "down" => {
                let count = chooser.matches(&self.history, cx).len();
                if count > 0 {
                    let delta = if e.keystroke.key == "up" {
                        count - 1
                    } else {
                        1
                    };
                    chooser.selected = (chooser.selected + delta) % count;
                    chooser.scroll.scroll_to_item(chooser.selected);
                    cx.notify();
                }
            }
            "enter" => {
                let items = chooser.matches(&self.history, cx);
                if let Some(row) = items.get(chooser.selected) {
                    self.choose(&row.choice, w, cx);
                }
            }
            _ => return false,
        }
        cx.stop_propagation();
        true
    }
}

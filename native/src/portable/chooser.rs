//! Search the native tools and original document templates by title or task.
use super::*;
use crate::package::templates::{self, FORMS};

pub(super) struct Chooser {
    templates: bool,
    search: Entity<Editor>,
    _subscription: Subscription,
}

impl Chooser {
    fn matches(&self, cx: &gpui::App) -> Vec<(&'static str, &'static str, &'static str)> {
        let target = self.search.read(cx).buffer.text().trim().to_lowercase();
        let contains = |s: &str| s.to_lowercase().contains(&target);
        if self.templates {
            FORMS
                .iter()
                .filter(|(name, desc)| contains(name) || contains(desc))
                .map(|&(n, d)| ("new-template", n, d))
                .collect()
        } else {
            home::tools()
                .filter(|&id| {
                    contains(id) || contains(home::title(id)) || contains(home::description(id))
                })
                .map(|id| (id, home::title(id), home::description(id)))
                .collect()
        }
    }

    pub fn render(&self, cx: &Context<Portable>) -> Div {
        let mut entries = div()
            .id("choice-list")
            .overflow_y_scroll()
            .flex_1()
            .min_h_0()
            .pb(px(18.));
        let items = self.matches(cx);
        if items.is_empty() {
            entries = entries.child(div().p(px(12.)).child("검색 결과가 없습니다."));
        }
        for (index, (id, title, detail)) in items.into_iter().enumerate() {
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
                    .child(home::art(id))
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .w(px(145.))
                            .child(title),
                    )
                    .child(
                        div()
                            .flex_1()
                            .truncate()
                            .text_color(rgb(0x536d8c))
                            .child(detail),
                    )
                    .on_click(cx.listener(move |desk, _: &ClickEvent, w, cx| {
                        desk.choose(id, title, w, cx)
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
                            .child(if self.templates {
                                "양식으로 새 문서 만들기"
                            } else {
                                "작업 찾기"
                            }),
                    )
                    .child(button("back-home", Command::Home, cx).child("시작 화면")),
            )
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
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
    pub(super) fn show_chooser(&mut self, templates: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.switch(None, w, cx);
        let doc = Document::blank(Kind::Text, 0).expect("빈 검색어");
        let search = cx.new(|cx| Editor::search_field(doc, cx));
        let subscription = cx.subscribe(&search, |_, _, _: &editor::Changed, cx| cx.notify());
        w.focus(&search.read(cx).focus.clone(), cx);
        self.chooser = Some(Chooser {
            templates,
            search,
            _subscription: subscription,
        });
        cx.notify();
    }
    fn choose(&mut self, id: &'static str, title: &str, w: &mut Window, cx: &mut Context<Self>) {
        let result = if id == "new-template" {
            FORMS
                .iter()
                .position(|&(name, _)| name == title)
                .context("양식을 찾을 수 없습니다.")
                .and_then(templates::open)
                .and_then(|doc| self.add(doc, w, cx))
        } else {
            self.mount(id, Source::New, false, w, cx)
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
        let Some(chooser) = &self.chooser else {
            return false;
        };
        if chooser.search.read(cx).buffer.marked.is_some() {
            return false;
        }
        match e.keystroke.key.as_str() {
            "escape" => self.switch(None, w, cx),
            "enter" => {
                if let Some(&(id, title, _)) = chooser.matches(cx).first() {
                    self.choose(id, title, w, cx);
                }
            }
            _ => return false,
        }
        cx.stop_propagation();
        true
    }
}

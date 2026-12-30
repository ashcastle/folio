//! Use the editor's text renderer for save and recovery prompts. This keeps
//! Korean font fallback and keyboard behavior consistent on Windows and Linux.
use gpui::{
    App, ClickEvent, Context, EventEmitter, FocusHandle, Focusable, FontWeight, KeyDownEvent,
    PromptButton, PromptResponse, Window, div, prelude::*, px, rgb, rgba,
};

pub(crate) fn install(cx: &mut App) {
    cx.set_prompt_builder(|_, message, detail, actions, handle, w, cx| {
        let view = cx.new(|cx| Dialog {
            focus: cx.focus_handle(),
            message: message.to_owned(),
            detail: detail.map(str::to_owned),
            actions: actions.to_vec(),
            selected: actions
                .iter()
                .position(|a| matches!(a, PromptButton::Ok(_)))
                .unwrap_or(0),
        });
        handle.with_view(view, w, cx)
    });
}

struct Dialog {
    focus: FocusHandle,
    message: String,
    detail: Option<String>,
    actions: Vec<PromptButton>,
    selected: usize,
}

impl EventEmitter<PromptResponse> for Dialog {}

impl Focusable for Dialog {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Dialog {
    fn key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        cx.stop_propagation();
        let len = self.actions.len();
        let key = &event.keystroke;
        let m = key.modifiers;
        if len == 0 || m.control || m.platform || m.alt || event.prefer_character_input {
            return;
        }
        match key.key.as_str() {
            "escape" => {
                // Never fall through to an arbitrary discard/delete action.
                if let Some(index) = self.actions.iter().position(PromptButton::is_cancel) {
                    cx.emit(PromptResponse(index));
                } else if len == 1 {
                    cx.emit(PromptResponse(0));
                }
            }
            "enter" | "space" if !event.is_held => cx.emit(PromptResponse(self.selected)),
            "tab" | "left" | "right" | "up" | "down" => {
                let previous =
                    matches!(key.key.as_str(), "left" | "up") || (key.key == "tab" && m.shift);
                self.selected = (self.selected + if previous { len - 1 } else { 1 }) % len;
                cx.notify();
            }
            _ => {}
        }
    }
}

impl Render for Dialog {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let size = w.viewport_size();
        let body = div()
            .id("prompt-message")
            .overflow_y_scroll()
            .max_h(size.height * 0.55)
            .child(
                div()
                    .font_weight(FontWeight::BOLD)
                    .text_size(px(16.))
                    .child(self.message.clone()),
            )
            .children(
                self.detail
                    .clone()
                    .map(|text| div().mt(px(10.)).text_color(rgb(0x465e79)).child(text)),
            );
        let mut row = div()
            .flex()
            .justify_end()
            .flex_wrap()
            .gap(px(8.))
            .mt(px(20.));
        for (i, action) in self.actions.iter().enumerate() {
            row = row.child(
                div()
                    .id(("prompt-action", i))
                    .cursor_pointer()
                    .rounded(px(5.))
                    .border_1()
                    .border_color(rgb(0xc6d4e6))
                    .px(px(15.))
                    .py(px(6.))
                    .when_else(
                        i == self.selected,
                        |d| {
                            d.bg(rgb(0x145cc3))
                                .border_color(rgb(0x145cc3))
                                .text_color(rgb(0xffffff))
                                .hover(|s| s.bg(rgb(0x124b9b)))
                        },
                        |d| d.hover(|s| s.bg(rgb(0xe6f0ff))),
                    )
                    .child(action.label().clone())
                    .on_click(cx.listener(move |_, _: &ClickEvent, _, cx| {
                        cx.stop_propagation();
                        cx.emit(PromptResponse(i));
                    })),
            );
        }
        div()
            .map(|overlay| super::fonts::apply(overlay, cx))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .occlude()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .bg(rgba(0x0d1e3655))
            .child(
                div()
                    .w(px(488.).min(size.width * 0.94))
                    .p(px(22.))
                    .rounded(px(9.))
                    .bg(rgb(0xffffff))
                    .shadow_lg()
                    .text_color(rgb(0x173253))
                    .text_size(px(14.))
                    .line_height(px(22.))
                    .child(body)
                    .child(row),
            )
    }
}

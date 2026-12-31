//! One clipped, scrollable tool row. The inspector uses the same action routing.
use super::*;

impl Pane {
    pub(super) fn tools(&self, frame: &Frame, width: f32, height: f32, cx: &Context<Self>) -> Div {
        let compact = height < 610. || width < 1120.;
        let scroll = self.toolbar_scroll.clone();
        let more = scroll.max_offset().x > px(0.);
        // With a single scroll axis GPUI routes both vertical wheels and
        // horizontal trackpad gestures to X. Never process a gesture twice.
        let mut tools = div()
            .id("studio-toolbar")
            .role(gpui::Role::Toolbar)
            .aria_label(tr("도구"))
            .flex()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex_nowrap()
            .whitespace_nowrap()
            .items_center()
            .gap(px(if compact { 1. } else { 2. }))
            .px(px(if compact { 5. } else { 8. }))
            .overflow_hidden()
            .overflow_x_scroll()
            .track_scroll(&scroll);
        for (index, control) in frame.view.toolbar.iter().enumerate() {
            tools = tools.child(self.action(control, false, index, compact, cx));
        }
        let mut strip = div()
            .relative()
            .w_full()
            .h(px(if compact { 38. } else { 42. }))
            .text_size(px(12.))
            .line_height(px(17.))
            .flex()
            .flex_none()
            .items_center()
            .bg(rgb(0xffffff))
            .border_b_1()
            .border_color(rgb(0xc3d3e9))
            .child(tools);
        if more {
            // Keep the arrows outside the viewport so they cannot cover or
            // intercept a visible action. Overlap pages by part of a group.
            let mut arrows = div()
                .flex_none()
                .flex()
                .gap(px(2.))
                .px(px(4.))
                .border_l_1()
                .border_color(rgb(0xdce5f2));
            for (id, qa, icon, ko, en, direction) in [
                (
                    "more-tools-up",
                    "tools-up",
                    "tools-prev",
                    "이전 도구 보기",
                    "Show previous tools",
                    1.,
                ),
                (
                    "more-tools-down",
                    "tools-down",
                    "tools-next",
                    "다음 도구 보기",
                    "Show more tools",
                    -1.,
                ),
            ] {
                let label = if language::english() { en } else { ko };
                let at_edge = if direction > 0. {
                    scroll.offset().x >= px(0.)
                } else {
                    scroll.offset().x <= -scroll.max_offset().x
                };
                let button = chip(id)
                    .role(gpui::Role::Button)
                    .debug_selector(move || qa.into())
                    .aria_label(label)
                    .px(px(4.))
                    .w(px(26.))
                    .h(px(29.))
                    .bg(rgb(0xeaf2fd))
                    .when(at_edge, |b| b.opacity(0.4).cursor_default())
                    .child(icons::app(icon, 16.))
                    .tooltip(icons::hint(label));
                #[cfg(feature = "visual-tests")]
                let button = crate::portable::qa::interactions::target(button, qa);
                arrows = arrows.child(button.on_click(cx.listener(move |p, _, _, cx| {
                    let scroll = &p.toolbar_scroll;
                    let page = (scroll.bounds().size.width * 0.78).max(px(1.));
                    let x = (scroll.offset().x + page * direction)
                        .clamp(-scroll.max_offset().x, px(0.));
                    scroll.set_offset(gpui::point(x, px(0.)));
                    cx.stop_propagation();
                    cx.notify();
                })));
            }
            strip = strip.child(arrows);
        }
        // Overflow is measured after layout, including localized labels.
        // Redraw only when the paging controls have to appear or disappear.
        let pane = cx.weak_entity();
        strip.child(
            gpui::canvas(
                |_, _, _| (),
                move |_, _, _, cx| {
                    if (scroll.max_offset().x > px(0.)) != more {
                        cx.defer(move |cx| {
                            let _ = pane.update(cx, |_, cx| cx.notify());
                        });
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
    }
    pub(super) fn action(
        &self,
        control: &Control,
        side: bool,
        index: usize,
        compact: bool,
        cx: &Context<Self>,
    ) -> Div {
        let tag = if side {
            "studio-property"
        } else {
            "studio-tool"
        };
        let mut row = div()
            .flex()
            .items_center()
            .flex_none()
            .min_w_0()
            .gap(px(if side { 6. } else { 4. }))
            .when(side, |d| d.w_full());
        // Panel buttons need a readable name even in a short window.
        // They use an inline icon and label, sharing the other buttons' row.
        let panel = matches!(control, Control::Button { panel: true, .. });
        let intent = control.clone();
        let activate =
            move |pane: &mut Pane, event: &ClickEvent, w: &mut Window, cx: &mut Context<Self>| {
                cx.stop_propagation();
                if !side
                    && !event.is_keyboard()
                    && !pane.toolbar_scroll.bounds().contains(&event.position())
                {
                    return;
                }
                #[cfg(feature = "visual-tests")]
                if crate::portable::qa::interactions::intercepted(side, index) {
                    return;
                }
                pane.activate(intent.clone(), w, cx);
            };
        let mut button = chip((tag, index))
            .role(gpui::Role::Button)
            .on_click(cx.listener(activate));
        #[cfg(feature = "visual-tests")]
        {
            button = crate::portable::qa::interactions::action_target(button, side, index);
        }
        match control {
            Control::Separator => {
                return if side {
                    row.my(px(5.)).h(px(1.)).bg(rgb(0xcddbec))
                } else {
                    row.mx(px(if compact { 2. } else { 4. }))
                        .h(px(18.))
                        .w(px(1.))
                        .bg(rgb(0xc0cfe2))
                };
            }
            Control::Section(title) => {
                return row
                    .when(side, |d| d.mt(px(8.)).mb(px(2.)))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(rgb(0x16499b))
                    .child(
                        language::section(
                            self.id,
                            title,
                            self.frame.as_ref().and_then(|f| f.view.side.get(index + 1)),
                        )
                        .to_owned(),
                    );
            }
            Control::Note(note) => {
                return row
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(rgb(0x486181))
                    .child(
                        div()
                            .min_w_0()
                            .when(side, |d| d.w_full().whitespace_normal())
                            .child(note.clone()),
                    );
            }
            Control::Field { id, label, value } => {
                let label = language::control(id, label);
                button = button
                    .aria_label(label.to_owned())
                    .tooltip(icons::hint(label));
                row = row.child(
                    div()
                        .max_w(px(112.))
                        .min_w_0()
                        .when(!side || !language::english(), |d| d.truncate())
                        .when(side && language::english(), |d| d.whitespace_normal())
                        .child(label.to_owned()),
                );
                let col = div()
                    .min_w_0()
                    .rounded(px(4.))
                    .bg(rgb(0xffffff))
                    .when(side, |d| d.flex_1())
                    .when(!side, |d| {
                        d.w(px(match id.as_str() {
                            "zoom" | "format:line-spacing" | "toolbar-size" | "font-size" => {
                                if compact {
                                    48.
                                } else {
                                    54.
                                }
                            }
                            "font-family" if !compact => 112.,
                            _ => 96.,
                        }))
                    });
                if let Some(field) = self.field.as_ref().filter(|f| &f.id == id) {
                    return row.child(
                        col.h(px(if side { 35. } else { 30. }))
                            .overflow_hidden()
                            .border_1()
                            .border_color(rgb(0x1e66c1))
                            .child(field.input.clone()),
                    );
                }
                return row.child(
                    col.child(
                        button
                            .w_full()
                            .justify_start()
                            .when(!side, |d| d.h(px(30.)).px(px(5.)))
                            .border_1()
                            .border_color(rgb(0xc6d5e9))
                            .child(div().min_w_0().truncate().child(if value.is_empty() {
                                tr("입력…").into()
                            } else {
                                value.clone()
                            })),
                    ),
                );
            }
            Control::Button { id, label, .. }
            | Control::Files { id, label, .. }
            | Control::Export { id, label, .. } => {
                let label = language::control(id, label);
                let active = matches!(control, Control::Button { active: true, .. });
                let dense = compact || self.id == "hwp";
                let icon = icons::action(
                    self.id,
                    control,
                    if side {
                        17.
                    } else if dense || panel {
                        18.
                    } else {
                        20.
                    },
                );
                let swatch = icons::swatch(control);
                let illustrated = icon.is_some() || swatch.is_some();
                let named = side
                    || panel
                    || !illustrated
                    || (!compact
                        && (matches!(control, Control::Files { .. } | Control::Export { .. })
                            || matches!(
                                id.as_str(),
                                "record"
                                    | "play"
                                    | "show.start"
                                    | "insert.table"
                                    | "find"
                                    | "apply"
                                    | "batch-run"
                                    | "batch-cancel"
                                    | "bake-cancel"
                            )));
                button = button
                    .gap(px(if side { 6. } else { 4. }))
                    .aria_label(label.to_owned())
                    .tooltip(icons::hint(label));
                if active {
                    button = button
                        .aria_toggled(gpui::Toggled::True)
                        .bg(rgb(0xd6e9ff))
                        .border_1()
                        .border_color(rgb(0x6597d8))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(rgb(0x063b82));
                } else if !matches!(control, Control::Button { .. }) {
                    button = button
                        .text_color(rgb(0x124d97))
                        .font_weight(FontWeight::SEMIBOLD);
                }
                if !side {
                    button = button.flex_none().h(px(if dense { 30. } else { 32. }));
                    button = if named {
                        button.px(px(if dense { 5. } else { 7. })).max_w(px(204.))
                    } else {
                        button.px(px(3.)).w(px(if dense { 29. } else { 32. }))
                    };
                }
                if let Some(color) = swatch {
                    button = button.child(
                        div()
                            .flex_none()
                            .size(px(if side || dense { 15. } else { 18. }))
                            .bg(rgb(color))
                            .border_1()
                            .border_color(rgb(0x8496b0))
                            .rounded(px(4.)),
                    );
                } else if let Some(icon) = icon {
                    button = button.child(icon);
                }
                if named {
                    button = button.child(div().min_w_0().truncate().child(label.to_owned()));
                }
            }
        }
        #[cfg(feature = "visual-tests")]
        if !side
            && let Control::Button { id, .. }
            | Control::Files { id, .. }
            | Control::Export { id, .. } = control
        {
            button = crate::portable::qa::interactions::target(button, id);
        }
        row.child(button.when(side, |d| {
            d.w_full().justify_start().when(
                !matches!(control, Control::Button { active: true, .. }),
                |d| d.border_1().border_color(rgb(0xccdbed)),
            )
        }))
    }
}

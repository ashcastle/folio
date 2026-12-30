//! Draw the engine's immutable scene directly into the tab's GPUI frame.
use super::*;
use api::{Button, Mark, Phase, Pointer};
use gpui::{
    Bounds, Modifiers, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathBuilder,
    Pixels, Point, ScrollEvent, TextAlign, canvas, fill, point, size,
};

fn paint(frame: &Frame, origin: Point<Pixels>, w: &mut Window, cx: &mut gpui::App) {
    let local = |[x, y]: api::Point| origin + point(px(x), px(y));
    let bounds =
        |[x, y, width, height]: api::Rect| Bounds::new(local([x, y]), size(px(width), px(height)));
    let mut images = frame.images.iter();
    for mark in &frame.view.scene.marks {
        match mark {
            Mark::Image(rect, _) => {
                let image = images.next().expect("one texture per raster");
                let b = bounds(*rect);
                let _ = w.paint_image(b, b, Default::default(), image.clone(), 0, false);
            }
            Mark::Tint(rect, color, opacity) => w.paint_quad(fill(
                bounds(*rect),
                gpui::rgba((color << 8) | ((opacity * 255.).round() as u32)),
            )),
            Mark::Rect(rect, color) => w.paint_quad(fill(bounds(*rect), rgb(*color))),
            Mark::Circle([x, y], r, color) => {
                let b = bounds([x - r, y - r, 2. * r, 2. * r]);
                w.paint_quad(fill(b, rgb(*color)).corner_radii(px(*r)));
            }
            Mark::Path(points, _, color) | Mark::Polygon(points, color) => {
                let Some((start, rest)) = points.split_first() else {
                    continue;
                };
                if rest.is_empty() || !points.iter().flatten().all(|x| x.is_finite()) {
                    continue;
                }
                let mut path = match mark {
                    Mark::Path(_, width, _) => PathBuilder::stroke(px(width.max(0.25))),
                    _ => PathBuilder::fill(),
                };
                path.move_to(local(*start));
                for p in rest {
                    path.line_to(local(*p));
                }
                if matches!(mark, Mark::Polygon(..)) || rest.last() == Some(start) {
                    path.close();
                }
                if let Ok(path) = path.build() {
                    w.paint_path(path, rgb(*color));
                }
            }
            Mark::Text(at, text, font, color) | Mark::StyledText(at, text, font, color, ..) => {
                let font = font.clamp(4., 512.);
                let mut style = w.text_style();
                style.color = rgb(*color).into();
                let height = px(font * 1.2);
                let mut origin = local(*at);
                let mask = if let Mark::StyledText(_, _, _, _, bold, italic, clip) = mark {
                    if *bold {
                        style.font_weight = FontWeight::BOLD;
                    }
                    if *italic {
                        style.font_style = gpui::FontStyle::Italic;
                    }
                    Some(gpui::ContentMask {
                        bounds: bounds(*clip),
                    })
                } else {
                    None
                };
                w.with_content_mask(mask, |w| {
                    for line in text.lines() {
                        let run = style.to_run(line.len());
                        let shaped = w.text_system().shape_line(
                            line.to_owned().into(),
                            px(font),
                            &[run],
                            None,
                        );
                        let _ = shaped.paint(origin, height, TextAlign::Left, None, w, cx);
                        origin.y += height;
                    }
                });
            }
        }
    }
}

fn button(button: MouseButton) -> Button {
    match button {
        MouseButton::Left => Button::Left,
        MouseButton::Right => Button::Right,
        MouseButton::Middle => Button::Middle,
        _ => Button::None,
    }
}
impl Pane {
    fn pointer(
        &mut self,
        phase: Phase,
        position: Point<Pixels>,
        m: Modifiers,
        clicks: usize,
        wheel: Option<api::Point>,
        cx: &mut Context<Self>,
    ) {
        let at = position - self.geometry.get().0.origin;
        let at = [f32::from(at.x), f32::from(at.y)];
        let delta = wheel
            .or_else(|| self.last.map(|p| [at[0] - p[0], at[1] - p[1]]))
            .unwrap_or_default();
        self.last = Some(at);
        self.input(
            Event::Pointer(Pointer {
                phase,
                at,
                delta,
                button: self.pressed,
                clicks,
                ctrl: m.control || m.secondary(cx),
                shift: m.shift,
                alt: m.alt,
            }),
            cx,
        );
    }
    fn down(&mut self, e: &MouseDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        self.commit(w, cx);
        w.focus(&self.focus, cx);
        self.pressed = button(e.button);
        self.last = None;
        self.pointer(
            Phase::Down,
            e.position,
            e.modifiers,
            e.click_count,
            None,
            cx,
        );
        cx.stop_propagation();
    }
    fn up(&mut self, e: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.pressed != button(e.button) {
            return;
        }
        self.pointer(Phase::Up, e.position, e.modifiers, e.click_count, None, cx);
        self.pressed = Button::None;
        self.last = None;
    }
    pub(super) fn moved(&mut self, e: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.pressed == Button::None
            && (!self.frame.as_ref().is_some_and(|frame| frame.hover)
                || !self.geometry.get().0.contains(&e.position))
        {
            return;
        }
        if self.pressed != Button::None && e.pressed_button.is_none() {
            self.pointer(Phase::Up, e.position, e.modifiers, 1, None, cx);
            self.pressed = Button::None;
            self.last = None;
            return;
        }
        self.pointer(Phase::Move, e.position, e.modifiers, 0, None, cx);
    }
    fn wheel(&mut self, e: &ScrollEvent, _: &mut Window, cx: &mut Context<Self>) {
        let d = e.delta.pixel_delta(px(24.));
        self.pointer(
            Phase::Wheel,
            e.position,
            e.modifiers,
            0,
            Some([d.x.into(), d.y.into()]),
            cx,
        );
        cx.stop_propagation();
    }

    pub(super) fn surface(
        &self,
        frame: Arc<Frame>,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let geometry = self.geometry.clone();
        let ready = self.ready;
        let send = self.send.clone();
        let mut body = div()
            .id("studio-canvas")
            .relative()
            .flex_1()
            .h_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .bg(rgb(frame.view.scene.background))
            .on_scroll(cx.listener(Self::wheel));
        for button in [MouseButton::Left, MouseButton::Right, MouseButton::Middle] {
            body = body
                .on_mouse_down(button, cx.listener(Self::down))
                .on_mouse_up(button, cx.listener(Self::up))
                .on_mouse_up_out(button, cx.listener(Self::up));
        }
        let target = cx.entity();
        body.child(
            canvas(
                move |bounds, w, _| {
                    // The transient thumbnail has no inspector or toolbar.
                    // Resizing to its width would render the first scene twice.
                    if !ready {
                        return;
                    }
                    let scale = w.scale_factor();
                    let (last, factor) = geometry.replace((bounds, scale));
                    if (last.size != bounds.size || scale != factor)
                        && bounds.size.width > px(1.)
                        && bounds.size.height > px(1.)
                    {
                        let _ = send.send(Request::Resize(api::Size {
                            w: bounds.size.width.into(),
                            h: bounds.size.height.into(),
                            scale,
                        }));
                    }
                },
                move |bounds, _, w, cx| {
                    // Previews occupy the whole tab, even if the editable
                    // view reserves space for an inspector.
                    if !ready && let [image] = frame.images.as_slice() {
                        if bounds.size.width > px(0.) && bounds.size.height > px(0.) {
                            let b = gpui::ObjectFit::ScaleDown.get_bounds(bounds, image.size(0));
                            let _ =
                                w.paint_image(b, b, Default::default(), image.clone(), 0, false);
                        }
                        return;
                    }
                    paint(&frame, bounds.origin, w, cx);
                    target.update(cx, |pane, cx| {
                        pane.paint_composition(bounds, target.clone(), w, cx)
                    });
                },
            )
            .absolute()
            .inset_0(),
        )
    }
}

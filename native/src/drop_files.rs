//! File drops belong to the entire window, including the home screen.
use gpui::{
    Context, Div, DragMoveEvent, ExternalPaths, MouseButton, MouseUpEvent, Stateful, Window,
    prelude::*,
};
use std::path::PathBuf;

pub fn listen<T: 'static>(
    root: Stateful<Div>,
    w: &mut Window,
    cx: &mut Context<T>,
    open: fn(&mut T, Vec<PathBuf>, &mut Window, &mut Context<T>),
) -> Stateful<Div> {
    // GPUI 0.3 translates FileDropEvent to pointer events after choosing
    // input modality. Right after a keystroke hitbox.is_hovered() remains
    // false, so on_drop alone misses files dragged in from another app.
    let pending = w.use_state(cx, |_, _| Vec::<PathBuf>::new());
    let incoming = pending.clone();
    root.on_drag_move(
        cx.listener(move |_, e: &DragMoveEvent<ExternalPaths>, w, cx| {
            if w.last_input_was_keyboard() && incoming.read(cx) != e.drag(cx).paths() {
                let files = e.drag(cx).paths().to_vec();
                incoming.update(cx, |v, _| *v = files);
            }
        }),
    )
    .on_mouse_up_out(
        MouseButton::Left,
        cx.listener(move |this, _: &MouseUpEvent, w, cx| {
            if w.last_input_was_keyboard() && !pending.read(cx).is_empty() && cx.stop_active_drag(w)
            {
                let files = pending.update(cx, |v, _| std::mem::take(v));
                open(this, files, w, cx);
            }
        }),
    )
    .on_drop(cx.listener(move |this, paths: &ExternalPaths, w, cx| {
        open(this, paths.paths().to_vec(), w, cx);
    }))
}

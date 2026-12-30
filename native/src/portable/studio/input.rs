//! Composition is local and synchronous. The rendering worker only receives
//! committed text, even if it is still laying out the preceding keystroke.
use super::*;
use crate::portable::buffer::{utf8_range, utf16_range};
use gpui::{
    App, ElementInputHandler, EntityInputHandler, Point, TextAlign, UTF16Selection, fill, point,
    size,
};
use std::ops::Range;

#[derive(Default)]
pub(super) struct Composition {
    text: String,
    selection: Range<usize>,
}

impl Composition {
    pub(super) fn active(&self) -> bool {
        !self.text.is_empty()
    }

    fn update(&mut self, range: Option<Range<usize>>, text: &str, selection: Option<Range<usize>>) {
        let replace = range
            .map(|r| utf8_range(&self.text, r))
            .unwrap_or(0..self.text.len());
        let start = self.text[..replace.start].encode_utf16().count();
        self.text.replace_range(replace, text);
        let end = start + text.encode_utf16().count();
        self.selection = selection
            .map(|s| start.saturating_add(s.start).min(end)..start.saturating_add(s.end).min(end))
            .unwrap_or(end..end);
    }
}

impl Pane {
    pub(super) fn commit_marked(&mut self, cx: &mut Context<Self>) {
        let marked = std::mem::take(&mut self.composition);
        if marked.active() {
            self.input(Event::Value("input".into(), marked.text), cx);
            cx.notify();
        }
    }

    fn insertion(&self) -> Option<Bounds<Pixels>> {
        let [x, y, w, h] = self.caret?;
        Some(Bounds::new(
            self.geometry.get().0.origin + point(px(x), px(y)),
            size(px(w.max(1.)), px(h.max(10.))),
        ))
    }

    pub(super) fn paint_composition(
        &self,
        bounds: Bounds<Pixels>,
        target: Entity<Pane>,
        w: &mut Window,
        cx: &mut App,
    ) {
        let Some(caret) = self.insertion() else {
            return;
        };
        if self.field.is_some() || !self.focus.is_focused(w) {
            return;
        }
        w.handle_input(&self.focus, ElementInputHandler::new(bounds, target), cx);
        if !self.composition.active() {
            return;
        }
        let mut style = w.text_style();
        style.color = rgb(0x123655).into();
        let text = &self.composition.text;
        let line = w.text_system().shape_line(
            text.clone().into(),
            caret.size.height * 0.8,
            &[style.to_run(text.len())],
            None,
        );
        let rect = Bounds::new(caret.origin, size(line.width + px(1.), caret.size.height));
        w.paint_quad(fill(rect, rgb(0xffffff)));
        let _ = line.paint(rect.origin, rect.size.height, TextAlign::Left, None, w, cx);
        w.paint_quad(fill(
            Bounds::new(
                point(rect.left(), rect.bottom() - px(1.)),
                size(rect.size.width, px(1.)),
            ),
            rgb(0x1262c4),
        ));
    }
}
impl EntityInputHandler for Pane {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let text = &self.composition.text;
        let bytes = utf8_range(text, r);
        *actual = Some(utf16_range(text, bytes.clone()));
        Some(text[bytes].into())
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.composition.text.encode_utf16().count())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.composition.selection.clone(),
            reversed: false,
        })
    }
    fn set_selected_text_range(
        &mut self,
        range: Range<usize>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let text = &self.composition.text;
        self.composition.selection = utf16_range(text, utf8_range(text, range));
        cx.notify();
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.composition
            .active()
            .then(|| 0..self.composition.text.encode_utf16().count())
    }
    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.commit_marked(cx);
    }
    fn accepts_text_input(&self, _: &mut Window, _: &mut Context<Self>) -> bool {
        self.visible && self.caret.is_some() && self.field.is_none() && !self.failed
    }
    fn replace_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        text: &str,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.composition.update(r, text, None);
        self.commit_marked(cx);
        cx.notify();
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.composition.update(r, text, selected);
        cx.notify();
    }
    fn bounds_for_range(
        &mut self,
        _: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        self.insertion()
    }
    fn character_index_for_point(
        &mut self,
        _: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        Some(self.composition.selection.end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn korean_composition_replaces_surrogate_ranges() {
        let mut text = Composition::default();
        text.update(None, "🏫ㅎ", None);
        text.update(Some(2..3), "하", Some(1..1));
        text.update(Some(2..3), "한", None);
        assert_eq!(text.text, "🏫한");
        assert_eq!(text.selection, 3..3);
        text.update(None, "", None);
        assert!(!text.active());
    }
}

//! Virtualize large text fields and previews without changing document offsets.
//! Each GPUI list item lays out a small run of paragraphs, including soft wraps.
use gpui::{
    Bounds, HighlightStyle, List, ListAlignment, ListOffset, ListState, Pixels, Point,
    SharedString, StyledText, TextLayout, canvas, div, list, prelude::*, px,
};
use std::{cell::RefCell, ops::Range, rc::Rc, sync::Arc};
use unicode_segmentation::GraphemeCursor;

const PAGE_BYTES: usize = 4096;
const PAGE_LINES: usize = 32;
const LARGE: usize = 64 * 1024;

fn split(source: &str) -> Vec<Range<usize>> {
    let mut rows = Vec::new();
    let mut start = 0;
    loop {
        let rest = &source[start..];
        let limit = rest.floor_char_boundary(rest.len().min(PAGE_BYTES));
        if let Some((offset, _)) = rest[..limit].match_indices('\n').take(PAGE_LINES).last() {
            // The gap is one hard newline. An empty last line still needs
            // its own caret, including when the file ends in a newline.
            rows.push(start..start + offset);
            start += offset + 1;
        } else if limit < rest.len() {
            // Also bound minified files. Never divide a combining sequence,
            // an emoji family or a Korean syllable between layout items.
            let boundary = start + limit;
            let mut cursor = GraphemeCursor::new(boundary, source.len(), true);
            let end = if cursor.is_boundary(source, 0).unwrap() {
                boundary
            } else {
                cursor
                    .next_boundary(source, 0)
                    .unwrap()
                    .unwrap_or(source.len())
            };
            rows.push(start..end);
            if end == source.len() {
                break;
            }
            start = end + usize::from(source.as_bytes()[end] == b'\n');
        } else {
            rows.push(start..source.len());
            break;
        }
    }
    rows
}

pub(super) type Styles = Arc<[(Range<usize>, HighlightStyle)]>;

fn styled(source: &str, span: Range<usize>, styles: &Styles) -> StyledText {
    let content = if span.is_empty() {
        SharedString::from("\u{200b}")
    } else {
        SharedString::from(source[span.clone()].to_owned())
    };
    let first = styles.partition_point(|(s, _)| s.end <= span.start);
    let local = styles[first..]
        .iter()
        .take_while(|(s, _)| s.start < span.end)
        .filter_map(|(s, style)| {
            let range = s.start.saturating_sub(span.start)..s.end.min(span.end) - span.start;
            (!range.is_empty()).then_some((range, *style))
        });
    StyledText::new(content).with_highlights(local)
}

pub(super) struct Pages {
    source: Arc<str>,
    spans: Rc<[Range<usize>]>,
    state: ListState,
    visible: Range<usize>,
    zoom: i32,
}

impl Pages {
    pub fn sync(slot: &mut Option<Self>, source: &Arc<str>, zoom: i32, caret: Option<usize>) {
        if source.len() < LARGE {
            *slot = None;
            return;
        }
        let pages = slot.get_or_insert_with(|| Self {
            source: Arc::default(),
            spans: Rc::default(),
            state: ListState::new(0, ListAlignment::Top, px(160.)),
            visible: 0..0,
            zoom,
        });
        if !Arc::ptr_eq(&pages.source, source) {
            let scroll = pages.state.logical_scroll_top();
            pages.source = source.clone();
            pages.spans = split(source).into();
            pages
                .state
                .reset_with_uniform_height(pages.spans.len(), px(24. * PAGE_LINES as f32));
            pages.state.scroll_to(scroll);
        } else if pages.zoom != zoom {
            pages.state.remeasure();
        }
        pages.zoom = zoom;
        if let Some(pos) = caret {
            let row = pages
                .spans
                .partition_point(|s| s.start <= pos)
                .saturating_sub(1);
            if !pages.visible.contains(&row) {
                pages.state.scroll_to(ListOffset {
                    item_ix: row,
                    offset_in_item: px(0.),
                });
            }
        }
    }

    pub fn render(&self, styles: Styles, measured: Option<Measurements>) -> List {
        let spans = self.spans.clone();
        let source = self.source.clone();
        list(self.state.clone(), move |i, _, _| {
            let span = spans[i].clone();
            let text = styled(&source, span.clone(), &styles);
            let layout = text.layout().clone();
            let mut row = div()
                .relative()
                .w_full()
                .px(px(32.))
                .when(i == 0, |d| d.pt(px(27.)))
                .when(i + 1 == spans.len(), |d| d.pb(px(27.)))
                .child(text);
            if let Some(measured) = measured.clone() {
                // Only painted items have a valid TextLayout. The parent
                // overlay consumes these measurements after the list paints.
                row = row.child(
                    canvas(
                        |_, _, _| (),
                        move |_, _, _, _| {
                            measured.0.borrow_mut().push(Fragment { i, span, layout });
                        },
                    )
                    .absolute()
                    .size_full(),
                );
            }
            row.into_any_element()
        })
        .size_full()
    }

    pub fn scroll(&self, delta: Pixels) {
        self.state.scroll_by(delta);
    }
}

struct Fragment {
    i: usize,
    span: Range<usize>,
    layout: TextLayout,
}

#[derive(Default, Clone)]
pub(super) struct Measurements(Rc<RefCell<Vec<Fragment>>>);

impl Measurements {
    pub fn finish(&self, pages: &mut Pages, viewport: Bounds<Pixels>) -> Option<Visible> {
        let fragments = std::mem::take(&mut *self.0.borrow_mut());
        pages.visible = fragments.first()?.i..fragments.last()?.i + 1;
        Some(Visible {
            fragments,
            viewport,
        })
    }
}

pub(super) struct Visible {
    fragments: Vec<Fragment>,
    pub viewport: Bounds<Pixels>,
}

impl Visible {
    pub fn single(layout: TextLayout, len: usize, viewport: Bounds<Pixels>) -> Self {
        Self {
            fragments: vec![Fragment {
                i: 0,
                span: 0..len,
                layout,
            }],
            viewport,
        }
    }

    pub fn line_height(&self) -> Pixels {
        self.fragments[0].layout.line_height()
    }

    pub fn position_for_index(&self, index: usize) -> Option<Point<Pixels>> {
        let item = self
            .fragments
            .iter()
            .rev()
            .find(|f| f.span.start <= index && index <= f.span.end)?;
        item.layout.position_for_index(index - item.span.start)
    }

    pub fn index_for_position(&self, pos: Point<Pixels>) -> usize {
        let first = &self.fragments[0];
        let last = self.fragments.last().unwrap();
        if pos.y < first.layout.bounds().top() {
            return first.span.start.saturating_sub(1);
        }
        let Some(f) = self
            .fragments
            .iter()
            .find(|f| pos.y < f.layout.bounds().bottom())
        else {
            return last.span.end + 1;
        };
        let offset = f.layout.index_for_position(pos).unwrap_or_else(|n| n);
        f.span.start + offset.min(f.span.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use unicode_segmentation::UnicodeSegmentation;

    #[test]
    fn layout_boundaries_cover_all_graphemes_and_keep_empty_lines() {
        for text in [
            String::new(),
            "\n".repeat(131),
            "한글 한\n\n".repeat(1234),
            "a".repeat(PAGE_BYTES - 1) + "e\u{301}👩‍👧\n",
            "가👨‍👩‍👧‍👦e\u{301}".repeat(3500),
            "9".repeat(PAGE_BYTES) + "\n",
        ] {
            let spans = split(&text);
            let mut reconstructed = String::new();
            let mut boundaries = text
                .grapheme_indices(true)
                .map(|(i, _)| i)
                .chain([text.len()])
                .peekable();
            for span in &spans {
                if span.start != reconstructed.len() {
                    reconstructed.push('\n');
                }
                assert_eq!(span.start, reconstructed.len());
                assert_eq!(boundaries.peek(), Some(&span.start));
                reconstructed.push_str(&text[span.clone()]);
                while boundaries.peek().is_some_and(|&i| i < span.end) {
                    boundaries.next();
                }
                assert_eq!(boundaries.peek(), Some(&span.end));
                if text.as_bytes().get(span.end) == Some(&b'\n') {
                    boundaries.next();
                }
            }
            assert_eq!(text, reconstructed);
            if text.ends_with('\n') {
                assert_eq!(spans.last().unwrap().start, text.len());
            }
        }
    }
}

//! Text offsets in the editor are UTF-8 byte indices. Platform input methods
//! communicate in UTF-16. Convert only at the boundary, including during IME.
use crate::document::Document;
use std::{collections::VecDeque, ops::Range, sync::Arc};
use unicode_segmentation::UnicodeSegmentation;

pub fn utf8_offset(text: &str, units: usize) -> usize {
    let mut n = 0;
    for (byte, ch) in text.char_indices() {
        if n >= units {
            return byte;
        }
        n += ch.len_utf16();
    }
    text.len()
}

pub fn utf8_range(text: &str, range: Range<usize>) -> Range<usize> {
    let start = utf8_offset(text, range.start);
    start..utf8_offset(text, range.end).max(start)
}

pub fn utf16_range(text: &str, range: Range<usize>) -> Range<usize> {
    let start = text[..range.start].encode_utf16().count();
    start..start + text[range].encode_utf16().count()
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Selection {
    pub anchor: usize,
    pub head: usize,
}

impl Selection {
    pub fn range(self) -> Range<usize> {
        self.anchor.min(self.head)..self.head.max(self.anchor)
    }
    pub fn collapse(&mut self, to: usize) {
        self.anchor = to;
        self.head = to;
    }
}

struct Snapshot {
    index: usize,
    text: Arc<str>,
    selection: Selection,
}

#[derive(Default)]
struct Stack {
    entries: VecDeque<Snapshot>,
    bytes: usize,
}

impl Stack {
    fn push(&mut self, state: Snapshot) {
        self.bytes += state.text.len();
        self.entries.push_back(state);
        while self.entries.len() > 256 || self.entries.len() > 1 && self.bytes > 16 * 1024 * 1024 {
            if let Some(first) = self.entries.pop_front() {
                self.bytes -= first.text.len();
            }
        }
    }
    fn pop(&mut self) -> Option<Snapshot> {
        let state = self.entries.pop_back()?;
        self.bytes -= state.text.len();
        Some(state)
    }
}

pub struct Buffer {
    pub doc: Document,
    pub index: usize,
    pub selection: Selection,
    pub marked: Option<Range<usize>>,
    undo: Stack,
    redo: Stack,
}

impl Buffer {
    pub fn new(doc: Document) -> Self {
        debug_assert!(!doc.fields.is_empty());
        Self {
            doc,
            index: 0,
            selection: Selection::default(),
            marked: None,
            undo: Stack::default(),
            redo: Stack::default(),
        }
    }
    pub fn text(&self) -> &str {
        &self.doc.fields[self.index].value
    }
    pub fn locked(&self) -> bool {
        self.doc.fields[self.index].read_only
    }
    pub fn select_field(&mut self, index: usize) {
        if index < self.doc.fields.len() {
            self.index = index;
            self.marked = None;
            self.selection.collapse(0);
        }
    }
    pub fn move_to(&mut self, byte: usize, extend: bool) {
        let byte = self.text().floor_char_boundary(byte.min(self.text().len()));
        self.marked = None;
        self.selection.head = byte;
        if !extend {
            self.selection.anchor = byte;
        }
    }
    pub fn step(&self, forward: bool) -> usize {
        let caret = self.selection.head;
        if forward {
            self.text()[caret..]
                .graphemes(true)
                .next()
                .map_or(caret, |grapheme| caret + grapheme.len())
        } else {
            self.text()[..caret]
                .grapheme_indices(true)
                .next_back()
                .map_or(0, |(index, _)| index)
        }
    }
    pub fn horizontal(&mut self, forward: bool, extend: bool) {
        let range = self.selection.range();
        let next = if extend || range.is_empty() {
            self.step(forward)
        } else if forward {
            range.end
        } else {
            range.start
        };
        self.move_to(next, extend);
    }

    pub fn find(&mut self, needle: &str, forward: bool) -> bool {
        if needle.is_empty() {
            return false;
        }
        let selected = self.selection.range();
        let count = self.doc.fields.len();
        // Search the remaining part of this field first, then wrap once.
        // There is no full-document string or list of every occurrence.
        for step in 0..=count {
            let index = if forward {
                (self.index + step) % count
            } else {
                (self.index + count - step) % count
            };
            let value = &self.doc.fields[index].value;
            let position = if forward {
                let start = if step == 0 { selected.end } else { 0 };
                value[start..].find(needle).map(|n| start + n)
            } else {
                let end = if step == 0 {
                    selected.start
                } else {
                    value.len()
                };
                value[..end].rfind(needle)
            };
            if let Some(anchor) = position {
                self.select_field(index);
                self.selection = Selection {
                    anchor,
                    head: anchor + needle.len(),
                };
                return true;
            }
        }
        false
    }
    pub fn delete(&mut self, forward: bool) {
        if self.locked() {
            return;
        }
        if self.selection.range().is_empty() {
            let next = self.step(forward);
            self.move_to(next, true);
        }
        self.replace(None, "", false, None);
    }
    fn snapshot(&self, index: usize) -> Snapshot {
        Snapshot {
            index,
            text: self.doc.fields[index].value.clone(),
            selection: if self.index == index {
                self.selection
            } else {
                Selection::default()
            },
        }
    }
    pub fn replace(
        &mut self,
        explicit: Option<Range<usize>>,
        insert: &str,
        composing: bool,
        selected: Option<Range<usize>>,
    ) {
        if self.locked() {
            return;
        }
        let range = explicit
            .map(|r| utf8_range(self.text(), r))
            .or_else(|| self.marked.clone())
            .unwrap_or_else(|| self.selection.range());
        let text = insert.replace("\r\n", "\n").replace('\r', "\n");
        let end = range.start + text.len();
        // All intermediate syllables in one composition share a single undo.
        if self.text()[range.clone()] != text {
            if self.marked.is_none() {
                self.undo.push(self.snapshot(self.index));
            }
            self.redo = Stack::default();
            // Allocate the final length once, including a growing selection.
            let old = self.text();
            let mut value = String::with_capacity(old.len() - range.len() + text.len());
            value.push_str(&old[..range.start]);
            value.push_str(&text);
            value.push_str(&old[range.end..]);
            self.doc.update(self.index, value);
        }
        self.marked = (composing && !text.is_empty()).then_some(range.start..end);
        self.selection.collapse(end);
        if composing && let Some(selected) = selected {
            let local = utf8_range(&text, selected);
            self.selection = Selection {
                anchor: range.start + local.start,
                head: range.start + local.end,
            };
        }
    }
    pub fn history(&mut self, redo: bool) {
        let state = if redo {
            self.redo.pop()
        } else {
            self.undo.pop()
        };
        if let Some(state) = state {
            let before = self.snapshot(state.index);
            if redo {
                self.undo.push(before)
            } else {
                self.redo.push(before)
            }
            self.select_field(state.index);
            self.doc.update(self.index, state.text.to_string());
            self.selection = state.selection;
        }
    }
    // The save task serializes a snapshot. Keep any typing and edits to
    // other fields that occurred while the picker or worker was active.
    pub fn accept_save(&mut self, mut saved: Document) {
        for (i, current) in self.doc.fields.iter().enumerate() {
            if saved.fields[i].value != current.value {
                saved.update(i, current.value.to_string());
            }
        }
        self.doc = saved;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Kind;
    use anyhow::Result;

    #[test]
    fn korean_ime_undo_and_supplementary_plane_ranges() -> Result<()> {
        let mut buf = Buffer::new(Document::blank(Kind::Markdown, 1)?);
        buf.replace(None, "👩‍💻", false, None);
        buf.replace(None, "ㅎ", true, Some(1..1));
        buf.replace(None, "하", true, Some(1..1));
        buf.replace(None, "한", false, None);
        assert_eq!(buf.text(), "👩‍💻한");
        assert_eq!(utf16_range(buf.text(), buf.selection.range()), 6..6);
        buf.history(false);
        assert_eq!(buf.text(), "👩‍💻");
        buf.history(true);
        buf.replace(Some(5..6), "글", false, None);
        assert_eq!(buf.text(), "👩‍💻글");
        buf.move_to(0, false);
        buf.delete(true);
        assert_eq!(buf.text(), "글");
        Ok(())
    }
    #[test]
    fn find_wraps_across_fields_without_mutating_them() -> Result<()> {
        let mut buf = Buffer::new(Document::blank(Kind::Slides, 1)?);
        buf.doc.update(0, "👋안녕 그리고 안녕".into());
        buf.doc.update(1, "마지막 안녕".into());
        for field in [0, 0, 1, 0] {
            assert!(buf.find("안녕", true));
            assert_eq!(buf.index, field);
            assert_eq!(&buf.text()[buf.selection.range()], "안녕");
        }
        assert!(buf.find("안녕", false));
        assert_eq!(buf.index, 1);
        assert!(!buf.find("없음", false));
        assert_eq!(buf.text(), "마지막 안녕");
        assert_eq!(&buf.text()[buf.selection.range()], "안녕");
        Ok(())
    }

    #[test]
    fn edits_to_other_cells_during_save_survive_and_undo_in_order() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut buf = Buffer::new(Document::blank(Kind::Sheet, 1)?);
        buf.replace(None, "처음", false, None);
        let snapshot = buf.doc.clone();
        buf.replace(None, "!", false, None);
        buf.select_field(1);
        buf.replace(None, "추가 입력", false, None);
        let path = dir.path().join("시트.xlsx");
        buf.accept_save(snapshot.save(&path)?);
        assert!(buf.doc.dirty());
        assert_eq!(buf.text(), "추가 입력");
        assert_eq!(buf.doc.fields[0].value.as_ref(), "처음!");
        assert_eq!(Document::open(&path)?.fields[0].value.as_ref(), "처음");
        buf.history(false);
        assert_eq!(buf.text(), "");
        buf.history(false);
        assert_eq!(buf.index, 0);
        assert_eq!(buf.text(), "처음");
        assert!(!buf.doc.dirty());
        Ok(())
    }
}

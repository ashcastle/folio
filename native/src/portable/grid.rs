//! Render worksheet rows lazily. Only cells backed by actual document fields
//! are editable. Irregular or very wide sheets retain the linear navigator.
use super::{buffer::Buffer, editor::Editor};
use crate::document::{Document, Kind};
use gpui::{
    ClickEvent, Context, Div, FontWeight, ScrollHandle, ScrollStrategy, UniformListScrollHandle,
    Window, div, prelude::*, px, rgb, uniform_list,
};
use std::ops::Range;

#[derive(Default)]
struct Sheet {
    name: String,
    rows: Vec<Row>,
    columns: usize,
    selected: usize,
}
struct Row {
    number: usize,
    cells: Vec<(usize, usize)>,
}
pub(super) struct Grid {
    sheets: Vec<Sheet>,
    positions: Vec<(usize, usize, usize)>,
    rows: UniformListScrollHandle,
    horizontal: ScrollHandle,
}

const ROW_LABEL: f32 = 48.;

fn column_index(name: &str) -> Option<usize> {
    if name.is_empty() || name.len() > 3 || !name.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    let column = name
        .bytes()
        .fold(0, |n, b| n * 26 + usize::from(b - b'A' + 1));
    // Rows are virtualized, but extremely wide sparse workbooks are better
    // served by the field list, which shows only cells actually in the file.
    (column <= 128).then_some(column - 1)
}

fn column_label(index: usize) -> String {
    let label = char::from(b'A' + (index % 26) as u8);
    if index < 26 {
        label.to_string()
    } else {
        format!("{}{label}", column_label(index / 26 - 1))
    }
}

impl Grid {
    pub fn new(doc: &Document) -> Option<Self> {
        if doc.kind != Kind::Sheet || doc.fields.is_empty() {
            return None;
        }
        let mut sheets: Vec<Sheet> = vec![];
        let mut positions = vec![];
        for (index, field) in doc.fields.iter().enumerate() {
            let (sheet, address) = field.label.rsplit_once(" · ")?;
            let (column, row) = address.split_at(address.find(|ch: char| ch.is_ascii_digit())?);
            let number = row.parse::<usize>().ok()?;
            let col = column_index(column)?;
            if number == 0 {
                return None;
            }
            if sheets.last().is_none_or(|s| s.name != sheet) {
                sheets.push(Sheet {
                    name: sheet.into(),
                    selected: index,
                    ..Default::default()
                });
            }
            let sheet_idx = sheets.len() - 1;
            let sheet = &mut sheets[sheet_idx];
            if sheet.rows.last().is_none_or(|r| r.number != number) {
                sheet.rows.push(Row {
                    number,
                    cells: vec![],
                });
            }
            let row = sheet.rows.last_mut()?;
            if row.cells.last().is_some_and(|(last, _)| *last >= col) {
                return None;
            }
            row.cells.push((col, index));
            sheet.columns = sheet.columns.max(col + 1);
            positions.push((sheet_idx, sheet.rows.len() - 1, col));
        }
        Some(Self {
            sheets,
            positions,
            rows: UniformListScrollHandle::new(),
            horizontal: ScrollHandle::new(),
        })
    }
    fn width(&self, sheet: usize, view: f32) -> f32 {
        ((view - ROW_LABEL) / self.sheets[sheet].columns as f32).clamp(85., 200.)
    }
    pub fn reveal(&mut self, index: usize, w: &Window) {
        let (sheet, row, col) = self.positions[index];
        self.sheets[sheet].selected = index;
        self.rows.scroll_to_item(row, ScrollStrategy::Nearest);
        let viewport = f32::from(w.viewport_size().width);
        let width = self.width(sheet, viewport);
        let mut offset = self.horizontal.offset();
        let x = ROW_LABEL + col as f32 * width;
        if x + f32::from(offset.x) < 0. {
            offset.x = px(-x);
        }
        if x + width + f32::from(offset.x) > viewport {
            offset.x = px(viewport - x - width);
        }
        if col == 0 {
            offset.x = px(0.);
        }
        self.horizontal.set_offset(offset);
    }
    pub fn adjacent_sheet(&self, index: usize, forward: bool) -> Option<usize> {
        let (sheet, _, _) = self.positions[index];
        let next = if forward {
            sheet + 1
        } else {
            sheet.checked_sub(1)?
        };
        self.sheets.get(next).map(|s| s.selected)
    }
    pub fn vertical(&self, index: usize, forward: bool) -> Option<usize> {
        let (sheet, row, col) = self.positions[index];
        let rows = &self.sheets[sheet].rows;
        let same_col = |r: &Row| r.cells.iter().find_map(|(c, i)| (*c == col).then_some(*i));
        if forward {
            rows[row + 1..].iter().find_map(same_col)
        } else {
            rows[..row].iter().rev().find_map(same_col)
        }
    }

    pub fn render(&self, buffer: &Buffer, width: f32, cx: &mut Context<Editor>) -> Div {
        let (active, _, selected_col) = self.positions[buffer.index];
        let sheet = &self.sheets[active];
        let cell = self.width(active, width);
        let mut header = div()
            .flex()
            .flex_none()
            .bg(rgb(0xeaf1fc))
            .h(px(26.))
            .child(div().w(px(ROW_LABEL)));
        for col in 0..sheet.columns {
            let label = column_label(col);
            header = header.child(
                div()
                    .flex()
                    .items_center()
                    .justify_center()
                    .w(px(cell))
                    .border_l_1()
                    .border_color(rgb(0xc0ccdf))
                    .when(col == selected_col, |d| {
                        d.bg(rgb(0xc5defb)).font_weight(FontWeight::BOLD)
                    })
                    .child(label),
            );
        }
        let rows = uniform_list(
            ("sheet-rows", active),
            sheet.rows.len(),
            cx.processor(move |editor, range: Range<usize>, _, cx| {
                let Some(grid) = &editor.grid else {
                    return vec![];
                };
                let sheet = &grid.sheets[active];
                let selected = editor.buffer.index;
                range
                    .map(|i| {
                        let row = &sheet.rows[i];
                        let mut strip = div()
                            .flex()
                            .w_full()
                            .h(px(29.))
                            .border_b_1()
                            .border_color(rgb(0xd3dce9))
                            .child(
                                div()
                                    .flex_none()
                                    .text_right()
                                    .bg(rgb(0xeaf1fc))
                                    .when(grid.positions[selected].1 == i, |s| {
                                        s.bg(rgb(0xc5defb)).font_weight(FontWeight::BOLD)
                                    })
                                    .w(px(ROW_LABEL))
                                    .px(px(6.))
                                    .py(px(4.))
                                    .child(row.number.to_string()),
                            );
                        let mut cells = row.cells.iter().copied().peekable();
                        for col in 0..sheet.columns {
                            let entry = div()
                                .w(px(cell))
                                .h_full()
                                .flex_none()
                                .border_l_1()
                                .border_color(rgb(0xd3dce9));
                            if let Some((_, index)) = cells.next_if(|(c, _)| *c == col) {
                                let field = &editor.buffer.doc.fields[index];
                                let value = field
                                    .value
                                    .chars()
                                    .take(100)
                                    .collect::<String>()
                                    .replace(['\r', '\n', '\t'], " ");
                                strip = strip.child(
                                    entry
                                        .id(("cell", index))
                                        .cursor_pointer()
                                        .px(px(5.))
                                        .py(px(3.))
                                        .truncate()
                                        .when(index == selected, |s| {
                                            s.border_2()
                                                .border_color(rgb(0x235faa))
                                                .bg(rgb(0xe7f2ff))
                                        })
                                        .when(index != selected, |s| {
                                            s.hover(|s| s.bg(rgb(0xf0f6fe)))
                                        })
                                        .when(field.read_only, |s| s.text_color(rgb(0x637797)))
                                        .when(value.parse::<f64>().is_ok(), |s| s.text_right())
                                        .child(value)
                                        .on_click(cx.listener(
                                            move |editor, _: &ClickEvent, w, cx| {
                                                editor.pick(index, w, cx)
                                            },
                                        )),
                                );
                            } else {
                                strip = strip.child(entry.bg(rgb(0xf4f6fa)));
                            }
                        }
                        strip
                    })
                    .collect()
            }),
        )
        .track_scroll(&self.rows)
        .flex_1()
        .min_h_0()
        .w_full();
        let mut labels = div()
            .id("sheet-choices")
            .h(px(31.))
            .flex()
            .items_center()
            .flex_none()
            .overflow_x_scroll()
            .border_t_1()
            .border_color(rgb(0xb6c9e4))
            .bg(rgb(0xeaf1fc));
        for (i, sheet) in self.sheets.iter().enumerate() {
            let index = sheet.selected;
            labels = labels.child(
                div()
                    .id(("sheet", i))
                    .flex_none()
                    .px(px(12.))
                    .py(px(4.))
                    .cursor_pointer()
                    .when(i == active, |s| {
                        s.bg(rgb(0xffffff)).font_weight(FontWeight::BOLD)
                    })
                    .hover(|s| s.bg(rgb(0xd5e8ff)))
                    .child(sheet.name.clone())
                    .on_click(
                        cx.listener(move |this, _: &ClickEvent, w, cx| this.pick(index, w, cx)),
                    ),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .bg(rgb(0xffffff))
            .child(
                div()
                    .id("sheet-viewport")
                    .flex_1()
                    .min_h_0()
                    .overflow_x_scroll()
                    .track_scroll(&self.horizontal)
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .w(px(ROW_LABEL + cell * sheet.columns as f32))
                            .h_full()
                            .child(header)
                            .child(rows),
                    ),
            )
            .child(labels)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spreadsheet_column_letters_wrap_after_z() {
        assert_eq!(column_index("AA"), Some(26));
        assert_eq!(column_index("AZ"), Some(51));
        assert_eq!(column_index("XFD"), None);
        for i in 0..128 {
            assert_eq!(column_index(&column_label(i)), Some(i));
        }
    }
    #[test]
    fn enter_advances_down_a_column_and_stays_inside_sheet() {
        let doc = Document::blank(Kind::Sheet, 1).unwrap();
        let grid = Grid::new(&doc).unwrap();
        assert_eq!(grid.vertical(2, true), Some(10));
        assert_eq!(grid.vertical(10, false), Some(2));
        assert_eq!(grid.vertical(2, false), None);
        assert_eq!(grid.vertical(255, true), None);
    }
}

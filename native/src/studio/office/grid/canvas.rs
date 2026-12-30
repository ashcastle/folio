//! LineIndex maps sparse, hidden and resized rows without materializing the
//! worksheet. Only the two visible panes of each axis are painted.
use super::*;
use model::{HAlign, LineIndex, VAlign, Visibility};

pub(super) const GREEN: Color = 0x08745c;
const INK: Color = 0x203347;
const MUTED: Color = 0x596d80;
const HEADER: Color = 0xf0f4f7;
const SELECTED: Color = 0xd2eee3;
const RULE: Color = 0xdfe5eb;
const BAR: f32 = 36.;
const TABS: f32 = 35.;

pub(super) fn inside([x, y, w, h]: Rect, [px, py]: Point) -> bool {
    px >= x && py >= y && px < x + w && py < y + h
}
pub(super) fn intersect([x, y, w, h]: Rect, [a, b, c, d]: Rect) -> Option<Rect> {
    let (left, top) = (x.max(a), y.max(b));
    let (w, h) = ((x + w).min(a + c) - left, (y + h).min(b + d) - top);
    (w > 0. && h > 0.).then_some([left, top, w, h])
}
pub(super) fn color([r, g, b]: [u8; 3]) -> Color {
    u32::from_be_bytes([0, r, g, b])
}
pub(super) fn resolved(wb: &Workbook, v: model::Color, fallback: Color) -> Color {
    v.resolve(&wb.theme).map(color).unwrap_or(fallback)
}

pub(super) fn width(s: &str, font: f32) -> f32 {
    s.chars()
        .map(|c| match c {
            ' ' | ',' | '.' | ':' | 'j' | 'l' | 'i' | '!' => 0.3,
            'W' | 'M' | '@' => 0.9,
            c if c.is_ascii() => 0.566,
            c if ('\u{300}'..='\u{36f}').contains(&c) => 0.,
            _ => 1.,
        })
        .sum::<f32>()
        * font
}

#[derive(Default)]
pub(super) struct Axis {
    index: LineIndex,
    max: u32,
    freeze: u32,
    pub head: f32,
    pub end: f32,
    pub fixed: f32,
    pub scale: f32,
    pub scroll: f64,
    pub visible: Vec<u32>,
}
impl Axis {
    fn set(
        &mut self,
        head: f32,
        end: f32,
        scale: f32,
        freeze: u32,
        scroll: f64,
        reveal: Option<u32>,
    ) {
        self.head = head;
        self.end = end.max(head + 1.);
        self.scale = scale;
        self.freeze = freeze.min(self.max.saturating_sub(1));
        if self.index.start(self.freeze) * f64::from(scale) > f64::from(self.end - head - 58.) {
            self.freeze = 0;
        }
        let frozen = self.index.start(self.freeze);
        self.fixed = head + frozen as f32 * scale;
        let page = f64::from((self.end - self.fixed) / scale);
        // Jumping to a frozen row/column via the address box or keyboard
        // should bring the adjoining scrollable region back into view too.
        let mut scroll = if reveal.is_some_and(|i| i < self.freeze) {
            0.
        } else {
            scroll
        };
        if let Some(i) = reveal.filter(|i| *i >= self.freeze) {
            let left = self.index.start(i) - frozen;
            let right = self.index.start(i + 1) - frozen;
            if left < scroll {
                scroll = left
            } else if right > scroll + page {
                scroll = (right - page).min(left)
            }
        }
        self.scroll = scroll.clamp(0., (self.index.start(self.max) - page - frozen).max(0.));
        let first = self.index.at(self.scroll + frozen).max(self.freeze);
        let last = self.index.at(self.scroll + frozen + page).min(self.max - 1);
        self.visible.clear();
        if self.freeze > 0 {
            self.visible
                .extend(self.index.visible(0, self.freeze - 1).take(400));
        }
        self.visible
            .extend(self.index.visible(first, last).take(640));
    }
    pub fn pos(&self, i: u32) -> f32 {
        let offset = if i < self.freeze { 0. } else { self.scroll };
        self.head + (self.index.start(i) - offset) as f32 * self.scale
    }
    pub fn at(&self, x: f32) -> u32 {
        let p = f64::from((x - self.head).max(0.) / self.scale);
        self.index
            .at(if x < self.fixed { p } else { p + self.scroll })
            .min(self.max - 1)
    }
    fn clip(&self, i: u32) -> f32 {
        if i >= self.freeze {
            self.fixed
        } else {
            self.head
        }
    }
    pub fn size(&self, i: u32) -> f32 {
        (self.index.start(i + 1) - self.index.start(i)) as f32 * self.scale
    }
    pub fn edge(&self, x: f32) -> Option<u32> {
        self.visible
            .iter()
            .copied()
            .find(|&i| (self.pos(i) + self.size(i) - x).abs() < 3.5)
    }
    pub fn span(&self, lo: u32, hi: u32) -> (f32, f32) {
        let start = self.pos(lo).max(self.clip(lo));
        let end = (self.pos(hi) + self.size(hi)).min(self.end);
        (start, (end - start).max(0.))
    }
}
#[derive(Default)]
pub(super) struct Layout {
    ready: bool,
    pub w: f32,
    pub h: f32,
    pub z: f32,
    pub cols: Axis,
    pub rows: Axis,
    pub tabs: Vec<(Rect, usize)>,
    pub objects: Vec<(Rect, Object)>,
    pub plus: Rect,
    pub prev: Rect,
    pub next: Rect,
    pub entry: Rect,
    pub fill: Option<Rect>,
}
impl Layout {
    pub fn invalidate(&mut self) {
        self.ready = false;
    }
    pub fn cell_at(&self, p: Point) -> CellRef {
        CellRef::new(self.rows.at(p[1]), self.cols.at(p[0]))
    }
    pub fn bounds(&self, r: RangeRef) -> Rect {
        let (x, w) = self.cols.span(r.start.col, r.end.col);
        let (y, h) = self.rows.span(r.start.row, r.end.row);
        [x, y, w, h]
    }
    pub fn clip(&self, c: CellRef) -> Rect {
        let (x, y) = (self.cols.clip(c.col), self.rows.clip(c.row));
        [
            x,
            y,
            (self.cols.end - x).max(0.),
            (self.rows.end - y).max(0.),
        ]
    }
}
impl Grid {
    pub(super) fn arrange(&mut self, size: Size) {
        let wb = self.doc().wb.clone();
        let sheet = &wb.sheets[self.doc().sheet_index()];
        let active = self.reveal.then_some(self.cell());
        let l = &mut self.layout;
        l.w = size.w.max(120.);
        l.h = size.h.max(120.);
        // GridCraft sizes rows, columns and drawing anchors in 96 dpi pixels.
        // Only font sizes use typographic points.
        l.z = self.zoom;
        if !l.ready {
            l.cols.index = LineIndex::new(&sheet.cols, sheet.default_col_width, MAX_COLS);
            l.rows.index = LineIndex::new(&sheet.rows, sheet.default_row_height, MAX_ROWS);
            l.cols.max = MAX_COLS;
            l.rows.max = MAX_ROWS;
            l.ready = true;
        }
        let (rows, cols) = sheet.freeze.unwrap_or_default();
        l.cols.set(
            if sheet.show_headings { 58. } else { 0. },
            l.w,
            l.z,
            cols,
            self.scroll[0],
            active.map(|c| c.col),
        );
        l.rows.set(
            BAR + if sheet.show_headings { 26. } else { 0. },
            l.h - TABS,
            l.z,
            rows,
            self.scroll[1],
            active.map(|c| c.row),
        );
        self.scroll = [l.cols.scroll, l.rows.scroll];
        self.reveal = false;
        l.entry = [122., 3., (l.w - 127.).max(1.), BAR - 6.];
        l.tabs.clear();
        l.objects.clear();
        l.fill = None;
        let top = l.h - TABS;
        l.prev = [4., top + 3., 24., TABS - 6.];
        l.next = [30., top + 3., 24., TABS - 6.];
        l.plus = [l.w - 38., top + 3., 34., TABS - 6.];
        let mut x = 60.;
        self.tab_offset = self.tab_offset.min(wb.sheets.len().saturating_sub(1));
        for (i, sheet) in wb
            .sheets
            .iter()
            .enumerate()
            .skip(self.tab_offset)
            .filter(|(_, s)| s.visibility == Visibility::Visible)
        {
            let w = (width(&sheet.name, 12.5) + 32.)
                .clamp(76., 175.)
                .min(l.w - 42. - x);
            if w < 32. {
                break;
            }
            l.tabs.push(([x, top, w, TABS], i));
            x += w + 2.;
        }
    }
    pub(super) fn reveal_cell(&mut self, c: CellRef) {
        let s = self.sheet();
        let [x, y] = [s.col_left(c.col), s.row_top(c.row)];
        let avail_w = f64::from(self.layout.w / self.layout.z.max(0.1)) * 0.5;
        let avail_h = f64::from(self.layout.h / self.layout.z.max(0.1)) * 0.5;
        self.scroll = [(x - avail_w).max(0.), (y - avail_h).max(0.)];
        self.reveal = false;
    }

    fn draw_cells(&mut self, scene: &mut Scene) {
        let wb = self.doc().wb.clone();
        let si = self.doc().sheet_index();
        let s = &wb.sheets[si];
        let l = &self.layout;
        let mut painted = std::collections::HashSet::new();
        let mut merged = std::collections::HashMap::new();
        if !s.merges.is_empty() {
            let row_last = l.rows.visible.last().copied().unwrap_or_default();
            let col_last = l.cols.visible.last().copied().unwrap_or_default();
            for r in &s.merges {
                if r.start.row > row_last || r.start.col > col_last {
                    continue;
                }
                for &row in l
                    .rows
                    .visible
                    .iter()
                    .filter(|&&v| v >= r.start.row && v <= r.end.row)
                {
                    for &col in l
                        .cols
                        .visible
                        .iter()
                        .filter(|&&v| v >= r.start.col && v <= r.end.col)
                    {
                        merged.insert(CellRef::new(row, col), *r);
                    }
                }
            }
        }
        for &row in &l.rows.visible {
            for &col in &l.cols.visible {
                let c = CellRef::new(row, col);
                let range = merged.get(&c).copied().unwrap_or_else(|| RangeRef::cell(c));
                if range.start != range.end && !painted.insert(range.start) {
                    continue;
                }
                let r = l.bounds(range);
                if r[2] < 0.5 || r[3] < 0.5 {
                    continue;
                }
                let cell = range.start;
                let look = self.format.look(&wb, si, cell);
                let table = s.table_at(cell).map(|t| {
                    let e = self.format.table_edges(s, t);
                    engine::tables::table_cell_shown_style(&wb, si, t, e, cell)
                });
                let style = look
                    .as_ref()
                    .and_then(|cf| cf.style.as_ref())
                    .or(table.as_ref())
                    .unwrap_or_else(|| wb.styles.get(s.style_id(cell)));
                let [x, y, w, h] = r;
                if let Some(fill) = look
                    .as_ref()
                    .and_then(|cf| cf.scale_fill)
                    .map(color)
                    .or_else(|| style.fill.fg.resolve(&wb.theme).map(color))
                {
                    scene.rect(r, fill);
                }
                if s.show_gridlines {
                    scene.line([x + w, y], [x + w, y + h], 1., RULE);
                    scene.line([x, y + h], [x + w, y + h], 1., RULE);
                }
                if let Some((pct, fill, _)) = look.as_ref().and_then(|cf| cf.bar) {
                    scene.tint(
                        [
                            x + 1.,
                            y + 1.,
                            (w - 2.).max(0.) * pct.clamp(0., 1.),
                            (h - 2.).max(0.),
                        ],
                        color(fill),
                        0.5,
                    );
                }
                let b = &style.borders;
                for (a, c, line) in [
                    ([x, y], [x, y + h], &b.left),
                    ([x + w, y], [x + w, y + h], &b.right),
                    ([x, y], [x + w, y], &b.top),
                    ([x, y + h], [x + w, y + h], &b.bottom),
                    ([x, y], [x + w, y + h], &b.diag_down),
                    ([x, y + h], [x + w, y], &b.diag_up),
                ] {
                    if !line.is_none() {
                        scene.line(
                            a,
                            c,
                            line.style.width().max(0.6) * self.zoom,
                            resolved(&wb, line.color, INK),
                        )
                    }
                }
                if s.comments.contains_key(&cell) {
                    scene.polygon(vec![[x + w - 7., y], [x + w, y], [x + w, y + 7.]], 0xe0793e)
                }
                let dropdown = s.has_filter_button(cell);
                if dropdown && w > 16. {
                    let y = y + h / 2.;
                    scene.rect([x + w - 16., y - 7., 14., 14.], 0xf0f4f7);
                    scene.polygon(
                        vec![
                            [x + w - 13., y - 2.],
                            [x + w - 5., y - 2.],
                            [x + w - 9., y + 3.],
                        ],
                        MUTED,
                    );
                }
                if look.as_ref().is_some_and(|cf| cf.hide_value)
                    || s.value_ref(cell).is_none() && s.cell(cell).is_none()
                {
                    continue;
                }
                let text = display::cell_text(&wb, s, cell);
                if text.is_empty() {
                    continue;
                }
                let value = s.value_ref(cell);
                let numeric = matches!(value, Some(engine::core::Value::Number(_)));
                let is_error = matches!(value, Some(engine::core::Value::Error(_)));
                let ink = resolved(&wb, style.font.color, if is_error { 0xbe372f } else { INK });
                let rect = [x, y, (w - if dropdown { 17. } else { 0. }).max(1.), h];
                draw_string(scene, rect, &text, style, l.z, ink, numeric);
            }
        }
    }
    fn headers(&self, scene: &mut Scene) {
        let l = &self.layout;
        let (x, y) = (l.cols.head, l.rows.head);
        let selected = self.range();
        if self.sheet().show_headings {
            scene.rect([0., BAR, l.w, y - BAR], HEADER);
            scene.rect([0., BAR, x, l.rows.end - BAR], HEADER);
            for &col in &l.cols.visible {
                let (a, w) = l.cols.span(col, col);
                if w < 1. {
                    continue;
                }
                let active = col >= selected.start.col && col <= selected.end.col;
                let r = [a, BAR, w, y - BAR];
                if active {
                    scene.rect(r, SELECTED)
                }
                let name = col_to_letters(col);
                scene.styled_text(
                    [a + (w - width(&name, 12.)) / 2., BAR + 5.],
                    name,
                    12.,
                    if active { GREEN } else { MUTED },
                    active,
                    false,
                    r,
                );
                scene.line([a + w, BAR], [a + w, y], 1., 0xcdd5de);
            }
            for &row in &l.rows.visible {
                let (a, h) = l.rows.span(row, row);
                if h < 1. {
                    continue;
                }
                let active = row >= selected.start.row && row <= selected.end.row;
                let r = [0., a, x, h];
                if active {
                    scene.rect(r, SELECTED)
                }
                let label = (row + 1).to_string();
                scene.styled_text(
                    [x - width(&label, 11.5) - 10., a + (h - 14.) * 0.5],
                    label,
                    11.5,
                    if active { GREEN } else { MUTED },
                    active,
                    false,
                    r,
                );
                scene.line([0., a + h], [x, a + h], 1., 0xcdd5de);
            }
            scene.line([x, BAR], [x, l.rows.end], 1., 0xc8d2dc);
            scene.line([0., y], [l.w, y], 1., 0xc8d2dc);
            scene.polygon(
                vec![[x - 17., y - 5.], [x - 5., y - 17.], [x - 5., y - 5.]],
                0x98a9b7,
            );
        }
        if l.cols.freeze > 0 {
            scene.line(
                [l.cols.fixed, BAR],
                [l.cols.fixed, l.rows.end],
                2.,
                0x8da7b8,
            )
        }
        if l.rows.freeze > 0 {
            scene.line([0., l.rows.fixed], [l.w, l.rows.fixed], 2., 0x8da7b8)
        }
    }
    fn bars(&self, scene: &mut Scene) {
        let l = &self.layout;
        let top = l.h - TABS;
        scene.rect([0., 0., l.w, BAR], 0xffffff);
        scene.rect([6., 5., 78., 26.], 0xeaf5f0);
        scene.styled_text(
            [12., 10.],
            self.cell().a1(),
            12.,
            GREEN,
            true,
            false,
            [6., 5., 78., 26.],
        );
        scene.styled_text([95., 8.], "fx", 15., MUTED, true, true, [92., 4., 28., 28.]);
        let value = self
            .draft
            .as_ref()
            .map(|d| d.text.clone())
            .unwrap_or_else(|| self.raw());
        scene.styled_text(
            [127., 9.],
            value.replace(['\r', '\n'], " "),
            13.,
            INK,
            false,
            false,
            l.entry,
        );
        scene.line([0., BAR], [l.w, BAR], 1., 0xc8d2dc);
        scene.rect([0., top, l.w, TABS], HEADER);
        scene.line([0., top], [l.w, top], 1., 0xc9d3da);
        for &(r, i) in &l.tabs {
            let [x, y, w, h] = r;
            let active = i == self.doc().sheet_index();
            let sheet = &self.book().sheets[i];
            if active {
                scene.rect([x, y + 1., w, h - 1.], 0xffffff);
            }
            let underline = sheet
                .tab_color
                .and_then(|c| c.resolve(&self.book().theme))
                .map(color);
            if active || underline.is_some() {
                scene.rect([x, y + h - 3., w, 3.], underline.unwrap_or(GREEN));
            }
            scene.styled_text(
                [x + 12., y + 9.],
                &sheet.name,
                12.5,
                if active { GREEN } else { MUTED },
                active,
                false,
                r,
            );
        }
        for (r, t) in [(l.prev, "‹"), (l.next, "›"), (l.plus, "+")] {
            scene.text([r[0] + 7., r[1] + 2.], t, 19., GREEN);
        }
    }
    fn selection_marks(&mut self, scene: &mut Scene) {
        self.caret = None;
        if self.object.is_some() {
            return;
        }
        // Offscreen selection after a wheel scroll still accepts IME input.
        // Anchor preedit at the formula bar until committed text reveals it.
        self.caret = Some([self.layout.entry[0] + 5., 8., 1., 18.]);
        for r in &self.selection().ranges {
            let rect = self.layout.bounds(*r);
            if rect[2] > 0. && rect[3] > 0. {
                if r.count() > 1 {
                    scene.tint(rect, GREEN, 0.09);
                }
                scene.outline(rect, 1.7, GREEN);
            }
        }
        let active = self.cell();
        let rect = self.layout.bounds(
            self.sheet()
                .merge_at(active)
                .unwrap_or_else(|| RangeRef::cell(active)),
        );
        let [x, y, w, h] = rect;
        if w > 0. && h > 0. {
            self.caret = Some([x + 4., y + 2., 1., (h - 4.).max(1.)]);
            if let Some(d) = &self.draft {
                let font = (13. * self.zoom).clamp(9., 29.);
                let text = d.text.replace(['\n', '\r'], " ");
                let space = (self.layout.w - x - 3.).max(1.);
                let left = width(&d.text[..d.cursor], font);
                let inner = (width(&text, font) + 20.).max(w).min(space);
                let r = [x, y, inner, h.max(font + 6.)];
                let begin = x + 4. - (left - inner + 14.).max(0.);
                let cursor = [begin + left, y + 3.];
                scene.rect(r, 0xffffff);
                scene.outline(r, 2., GREEN);
                scene.styled_text([begin, y + 2.], text, font, INK, false, false, r);
                scene.line(cursor, [cursor[0], cursor[1] + font + 2.], 1.3, GREEN);
                self.caret = Some([cursor[0], cursor[1], 1., font + 2.]);
            } else {
                scene.outline(rect, 1.5, GREEN);
                let [a, b, c, d] = self.layout.bounds(self.range());
                let handle = [a + c - 3.5, b + d - 3.5, 7., 7.];
                self.layout.fill = Some(handle);
                scene.rect(handle, GREEN);
            }
        }
        if let Some(d) = &self.drag {
            d.paint(&self.layout, scene)
        }
    }
    pub(super) fn paint(&mut self) -> Result<Scene> {
        let mut scene = Scene::new(0xffffff);
        self.draw_cells(&mut scene);
        self.selection_marks(&mut scene);
        self.draw_objects(&mut scene)?;
        self.headers(&mut scene);
        self.bars(&mut scene);
        Ok(scene)
    }
}

fn draw_string(
    scene: &mut Scene,
    r: Rect,
    text: &str,
    style: &model::Style,
    z: f32,
    color: Color,
    numeric: bool,
) {
    let [x, y, w, h] = r;
    let left = 3. + f32::from(style.align.indent) * z * 6.;
    let usable = w - left - 3.;
    if usable <= 1. {
        return;
    }
    let mut font = (style.font.size * (4. / 3.) * z).clamp(4., 144.);
    let text = text.replace('\r', "");
    let actual = width(&text, font);
    if style.align.shrink && actual > usable {
        font = (font * usable / actual).max(5.)
    }
    let line_height = font * 1.15;
    let max_lines = ((h / line_height).ceil() as usize).clamp(1, 48);
    let mut lines = vec![];
    for line in text.lines() {
        if style.align.wrap && width(line, font) > usable {
            let mut start = 0;
            let mut total = 0.;
            for (i, ch) in line.char_indices() {
                let advance = width(&line[i..i + ch.len_utf8()], font);
                if i > start && total + advance > usable {
                    lines.push(&line[start..i]);
                    start = i;
                    total = 0.;
                    if lines.len() >= max_lines {
                        break;
                    }
                }
                total += advance;
            }
            if lines.len() < max_lines {
                lines.push(&line[start..])
            }
        } else {
            lines.push(line);
        }
        if lines.len() >= max_lines {
            break;
        }
    }
    let spare = (h - line_height * lines.len() as f32).max(0.);
    let mut py = y + match style.align.v {
        VAlign::Top => 0.,
        VAlign::Bottom => spare,
        _ => spare / 2.,
    };
    for text in lines {
        let text_width = (width(text, font) * if style.font.bold { 1.046 } else { 1. }).min(usable);
        let px = x
            + left
            + match style.align.h {
                HAlign::Right => usable - text_width,
                HAlign::General if numeric => usable - text_width,
                HAlign::Center | HAlign::CenterAcross => (usable - text_width) / 2.,
                _ => 0.,
            };
        scene.styled_text(
            [px, py],
            text,
            font,
            color,
            style.font.bold,
            style.font.italic,
            r,
        );
        if style.font.underline != model::Underline::None {
            let u = (py + font * 1.08).min(y + h - 1.);
            scene.line([px, u], [px + text_width, u], 1., color);
        }
        if style.font.strike {
            scene.line(
                [px, py + font * 0.58],
                [px + text_width, py + font * 0.58],
                1.,
                color,
            );
        }
        py += line_height;
    }
}

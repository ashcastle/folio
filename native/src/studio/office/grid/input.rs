use super::*;
use canvas::{GREEN, inside};

#[derive(Clone, Copy)]
pub(super) enum Drag {
    Cells {
        anchor: CellRef,
        rows: bool,
        cols: bool,
    },
    Resize {
        column: bool,
        line: u32,
        to: f32,
    },
    Fill {
        range: RangeRef,
        to: RangeRef,
    },
    Reference {
        anchor: CellRef,
        range: RangeRef,
        start: usize,
    },
    Object {
        object: Object,
        origin: Point,
        old: Rect,
        rect: Rect,
        resize: bool,
    },
}
impl Drag {
    pub fn paint(&self, l: &Layout, s: &mut Scene) {
        match self {
            Self::Resize {
                column: true, to, ..
            } => s.line([*to, 36.], [*to, l.rows.end], 1.5, GREEN),
            Self::Resize {
                column: false, to, ..
            } => s.line([0., *to], [l.w, *to], 1.5, GREEN),
            Self::Fill { to, .. } => s.outline(l.bounds(*to), 2., GREEN),
            Self::Reference { range, .. } => {
                let r = l.bounds(*range);
                s.tint(r, 0x276aca, 0.10);
                s.outline(r, 2., 0x276aca);
            }
            _ => {}
        }
    }
}
impl Grid {
    pub(super) fn key(&mut self, k: Key) -> Result<()> {
        let key = k.key.to_ascii_lowercase();
        if key == "escape" {
            self.draft = None;
            self.drag = None;
            self.object = None;
            self.session.clipboard = None;
            return Ok(());
        }
        if key == "enter" || key == "return" || key == "tab" {
            if k.alt && key != "tab" {
                return self.type_text("\n");
            }
            self.commit()?;
            let horizontal = key == "tab";
            if self.selection().is_single_cell()
                || self.selection().is_one_merged_cell(self.sheet())
            {
                let direction = if k.shift { -1 } else { 1 };
                self.run("selection.move",json!({"dr":if horizontal{0}else{direction},"dc":if horizontal{direction}else{0}}))?;
            } else {
                self.run(
                    "selection.next",
                    json!({"forward":!k.shift,"byRow":horizontal}),
                )?;
            }
            self.object = None;
            self.reveal = true;
            return Ok(());
        }
        if let Some(d) = self.draft.as_mut() {
            if d.key(&key) {
                self.input_serial += 1;
                return Ok(());
            }
            if key == "up" || key == "down" {
                self.commit()?
            } else {
                return Ok(());
            }
        }
        if k.ctrl {
            let id = match key.as_str() {
                "a" => Some("edit.selectAll"),
                "b" => Some("home.bold"),
                "i" => Some("home.italic"),
                "u" => Some("home.underline"),
                "f" => Some("find"),
                "g" => Some("go"),
                "t" => Some("table"),
                "d" => Some("edit.fillDown"),
                "r" => Some("edit.fillRight"),
                "pageup" => Some("sheet.previous"),
                "pagedown" => Some("sheet.next"),
                "=" | "+" => Some("zoom+"),
                "-" => Some("zoom-"),
                "0" => Some("zoom-reset"),
                _ => None,
            };
            if let Some(id) = id {
                return self.action(id);
            }
        }
        match key.as_str() {
            "f2" => self.edit_cell(false)?,
            "f9" => {
                self.run("formulas.calculateNow", json!({}))?;
            }
            "backspace" | "delete" => self.action(if self.object.is_some() {
                "object-delete"
            } else {
                "edit.clearContents"
            })?,
            "left" | "right" | "up" | "down" | "pageup" | "pagedown" => {
                let n = (self.layout.rows.visible.len() as i32 - 1).max(1);
                let (dr, dc) = match key.as_str() {
                    "left" => (0, -1),
                    "right" => (0, 1),
                    "up" => (-1, 0),
                    "down" => (1, 0),
                    "pageup" => (-n, 0),
                    _ => (n, 0),
                };
                self.run(
                    "selection.move",
                    json!({"dr":dr,"dc":dc,"jump":k.ctrl,"extend":k.shift,"page":dr.abs()>1}),
                )?;
                self.object = None;
            }
            "home" | "end" => {
                let c = if key == "home" {
                    CellRef::new(if k.ctrl { 0 } else { self.cell().row }, 0)
                } else {
                    let end = self.sheet().used_range().map(|r| r.end).unwrap_or_default();
                    if k.ctrl {
                        end
                    } else {
                        CellRef::new(self.cell().row, end.col)
                    }
                };
                self.select(
                    if k.shift { self.selection().anchor } else { c },
                    c,
                    false,
                    false,
                    false,
                )?;
            }
            "space" if k.ctrl || k.shift => self.action(if k.ctrl {
                "selection.column"
            } else {
                "selection.row"
            })?,
            _ => {}
        }
        self.reveal = true;
        Ok(())
    }
    fn select(
        &mut self,
        anchor: CellRef,
        c: CellRef,
        rows: bool,
        cols: bool,
        extend: bool,
    ) -> Result<()> {
        let range = match (rows, cols) {
            (true, true) => RangeRef::all(),
            (true, false) => RangeRef::rows(anchor.row.min(c.row), anchor.row.max(c.row)),
            (false, true) => RangeRef::cols(anchor.col.min(c.col), anchor.col.max(c.col)),
            _ => RangeRef::new(anchor, c),
        };
        let range = if extend {
            format!("{},{}", self.selection().a1(), range.a1())
        } else {
            range.a1()
        };
        self.run("selection.set", json!({"range":range,"active":anchor.a1()}))?;
        self.object = None;
        Ok(())
    }
    fn down(&mut self, p: Pointer) -> Result<()> {
        self.drag = None;
        let [x, y] = p.at;
        if let Some(d) = self.draft.as_ref().filter(|d| d.expects_reference())
            && x >= self.layout.cols.head
            && y >= self.layout.rows.head
            && y < self.layout.rows.end
        {
            let start = d.cursor;
            let anchor = self.layout.cell_at(p.at);
            let range = RangeRef::cell(anchor);
            self.reference(start, range)?;
            self.drag = Some(Drag::Reference {
                anchor,
                range,
                start,
            });
            return Ok(());
        }
        self.commit()?;
        self.note.clear();
        let l = &self.layout;
        if y >= l.rows.end {
            if inside(l.plus, p.at) {
                return self.action("add-sheet");
            }
            if inside(l.prev, p.at) {
                self.tab_offset = self.tab_offset.saturating_sub(1);
                return Ok(());
            }
            if inside(l.next, p.at) {
                self.tab_offset =
                    (self.tab_offset + 1).min(self.book().sheets.len().saturating_sub(1));
                return Ok(());
            }
            if let Some((_, i)) = l.tabs.iter().find(|(r, _)| inside(*r, p.at)) {
                self.action(&format!("tab:{i}"))?;
                if p.clicks >= 2 {
                    self.panel = Panel::Sheet;
                    self.focus = Some("sheet-name".into())
                }
            }
            return Ok(());
        }
        if y < 36. {
            self.focus = Some(if x < 88. { "address" } else { "cell" }.into());
            return Ok(());
        }
        if let Some(&(r, o)) = l.objects.iter().rev().find(|(r, _)| inside(*r, p.at)) {
            let resize = x >= r[0] + r[2] - 12. && y >= r[1] + r[3] - 12.;
            self.object = Some(o);
            self.panel = Panel::Chart;
            self.drag = Some(Drag::Object {
                object: o,
                origin: p.at,
                old: r,
                rect: r,
                resize,
            });
            return Ok(());
        }
        if l.fill.is_some_and(|r| inside(r, p.at)) {
            self.drag = Some(Drag::Fill {
                range: self.range(),
                to: self.range(),
            });
            return Ok(());
        }
        let rows = x < l.cols.head;
        let cols = y < l.rows.head;
        if rows != cols {
            let axis = if cols { &l.cols } else { &l.rows };
            let at = if cols { x } else { y };
            if let Some(i) = axis.edge(at) {
                if p.clicks >= 2 {
                    let (cmd, args) = if cols {
                        let c = col_to_letters(i);
                        (
                            "home.autofitColumnWidth",
                            json!({"cols":format!("{c}:{c}")}),
                        )
                    } else {
                        (
                            "home.autofitRowHeight",
                            json!({"rows":format!("{}:{}",i+1,i+1)}),
                        )
                    };
                    self.run(cmd, args)?;
                } else {
                    self.drag = Some(Drag::Resize {
                        column: cols,
                        line: i,
                        to: at,
                    })
                }
                return Ok(());
            }
        }
        let mut c = l.cell_at(p.at);
        if rows {
            c.col = 0
        }
        if cols {
            c.row = 0
        }
        let anchor = if p.shift { self.selection().anchor } else { c };
        let filter = !rows
            && !cols
            && self.sheet().has_filter_button(c)
            && x > l.cols.pos(c.col) + l.cols.size(c.col) - 16.;
        self.select(anchor, c, rows, cols, p.ctrl)?;
        if filter {
            self.panel = Panel::Data;
            self.focus = Some("filter-value".into());
        } else if p.clicks >= 2 && !rows && !cols {
            self.edit_cell(false)?;
        } else if !p.ctrl {
            self.drag = Some(Drag::Cells { anchor, rows, cols });
        }
        Ok(())
    }
    pub(super) fn pointer(&mut self, p: Pointer) -> Result<()> {
        let l = &self.layout;
        match p.phase {
            Phase::Wheel => {
                if p.ctrl {
                    self.zoom =
                        (self.zoom * (p.delta[1] / 320.).clamp(-1., 1.).exp()).clamp(0.4, 3.);
                    self.reveal = true;
                } else {
                    let [dx, dy] = if p.shift { [p.delta[1], 0.] } else { p.delta };
                    self.scroll[0] -= f64::from(dx / l.z);
                    self.scroll[1] -= f64::from(dy / l.z);
                }
                return Ok(());
            }
            Phase::Down => {
                return if p.button == Button::Left {
                    self.down(p)
                } else {
                    Ok(())
                };
            }
            Phase::Move | Phase::Up => {}
        }
        let Some(mut drag) = self.drag.take() else {
            return Ok(());
        };
        let finish = p.phase == Phase::Up;
        let at = l.cell_at(p.at);
        match &mut drag {
            Drag::Cells { anchor, rows, cols } => {
                self.select(*anchor, at, *rows, *cols, false)?;
            }
            Drag::Reference {
                anchor,
                range,
                start,
            } => {
                *range = RangeRef::new(*anchor, at);
                self.reference(*start, *range)?;
            }
            Drag::Resize { column, line, to } => {
                let axis = if *column { &l.cols } else { &l.rows };
                *to = if *column { p.at[0] } else { p.at[1] };
                if finish {
                    let dimension = ((*to - axis.pos(*line)) / self.zoom).max(5.);
                    if *column {
                        let col = col_to_letters(*line);
                        self.run(
                            "home.columnWidth",
                            json!({"cols":format!("{col}:{col}"),"width":dimension.min(1800.)}),
                        )?;
                    } else {
                        let row = *line + 1;
                        self.run(
                            "home.rowHeight",
                            json!({"rows":format!("{row}:{row}"),"height":dimension.min(546.)}),
                        )?;
                    }
                }
            }
            Drag::Fill { range, to } => {
                let mut dest = at;
                if at.row.abs_diff(range.end.row) > at.col.abs_diff(range.end.col) {
                    dest.col = range.end.col
                } else {
                    dest.row = range.end.row
                }
                *to = range.union(&RangeRef::cell(dest));
                if finish && to != range {
                    self.run(
                        "edit.autoFill",
                        json!({"source":range.a1(),"target":to.a1()}),
                    )?;
                    self.run("selection.set", json!({"range":to.a1()}))?;
                }
            }
            Drag::Object {
                object,
                origin,
                old,
                rect,
                resize,
            } => {
                let (dx, dy) = (p.at[0] - origin[0], p.at[1] - origin[1]);
                if *resize {
                    rect[2] = (old[2] + dx).max(25.);
                    rect[3] = (old[3] + dy).max(25.);
                } else {
                    rect[0] = (old[0] + dx).max(l.cols.head);
                    rect[1] = (old[1] + dy).max(l.rows.head);
                }
                if finish && (dx.abs() > 1. || dy.abs() > 1.) {
                    let cell = l.cell_at([rect[0], rect[1]]);
                    let mut params = json!({"kind":object.kind,"id":object.id,"at":cell.a1(),
                        "dx":(rect[0]-l.cols.pos(cell.col))/l.z,"dy":(rect[1]-l.rows.pos(cell.row))/l.z});
                    if *resize {
                        params["width"] = json!(rect[2] / l.z);
                        params["height"] = json!(rect[3] / l.z);
                    }
                    self.run("object.move", params)?;
                }
            }
        }
        if !finish {
            self.drag = Some(drag)
        }
        Ok(())
    }
}

use super::*;
use rhwp::document_core::native_interaction::{
    NativeCellPathEntry, NativeTextPosition, NativeTextSelection, NativeVerticalDirection,
};

impl Cursor {
    pub(super) fn row(self) -> usize {
        self.cell.map_or(self.para, |(_, _, i)| i)
    }
    fn at(mut self, i: usize, offset: usize) -> Self {
        *self.line() = i;
        self.offset = offset;
        self
    }
    pub(super) fn container(self, core: &DocumentCore) -> Option<&[Paragraph]> {
        let body = &core.document().sections.get(self.section)?.paragraphs;
        let Some((a, b, _)) = self.cell else {
            return Some(body);
        };
        let Control::Table(t) = body.get(self.para)?.controls.get(a)? else {
            return None;
        };
        Some(&t.cells.get(b)?.paragraphs)
    }
    fn native(self) -> NativeTextPosition {
        NativeTextPosition {
            section: self.section as _,
            paragraph: self.para as _,
            scalar_offset: self.offset as _,
            cell_path: self
                .cell
                .into_iter()
                .map(|(a, b, c)| NativeCellPathEntry {
                    control: a as _,
                    cell: b as _,
                    paragraph: c as _,
                })
                .collect(),
        }
    }
    pub(super) fn snap(&mut self, text: &str) {
        let mut end = 0;
        for g in text.graphemes(true) {
            if end >= self.offset {
                break;
            }
            end += g.chars().count();
        }
        self.offset = end;
    }
}

impl Hancom {
    pub(super) fn selection(&self) -> Option<(Cursor, Cursor)> {
        let a = self.anchor?;
        let b = self.cursor;
        (self.selected && a != b).then_some((a.min(b), a.max(b)))
    }

    pub(super) fn highlight(&self, scene: &mut Scene) {
        let Some((a, b)) = self.selection() else {
            return;
        };
        let [x, y, ..] = self.paper;
        let z = self.zoom;
        if let Ok(rects) = self.core.native_selection_rects(&NativeTextSelection {
            anchor: a.native(),
            focus: b.native(),
        }) {
            for r in rects.into_iter().filter(|r| r.page == self.page) {
                let b = r.bounds;
                scene.tint(
                    [
                        x + b.x as f32 * z,
                        y + b.y as f32 * z,
                        b.width as f32 * z,
                        b.height as f32 * z,
                    ],
                    0x2675eb,
                    0.28,
                );
            }
        }
    }

    pub(super) fn extend(&mut self, old: Cursor, shift: bool) {
        if shift {
            if old.at(0, 0) != self.cursor.at(0, 0) {
                self.cursor = old;
                return;
            }
            let anchor = self.anchor.unwrap_or(old);
            self.anchor = (anchor != self.cursor).then_some(anchor);
        } else {
            self.anchor = None
        }
    }

    pub(super) fn navigate(&mut self, key: &str, shift: bool) -> Result<()> {
        let old = self.cursor;
        if !shift
            && matches!(key, "left" | "right")
            && let Some((a, b)) = self.selection()
        {
            self.cursor = if key == "left" { a } else { b };
        } else {
            match key {
                "left" | "right" => self.step(key == "left", false)?,
                "home" => self.cursor.offset = 0,
                "end" => self.cursor.offset = self.text()?.chars().count(),
                _ => {
                    let up = key == "up";
                    let dir = if up {
                        NativeVerticalDirection::Up
                    } else {
                        NativeVerticalDirection::Down
                    };
                    if let Ok(m) = self.core.native_move_vertical(&old.native(), dir, None) {
                        let p = m.position;
                        ensure!(p.cell_path.len() <= 1, "중첩 표는 지원하지 않습니다.");
                        let mut c = Cursor {
                            section: p.section as _,
                            para: p.paragraph as _,
                            cell: p
                                .cell_path
                                .first()
                                .map(|e| (e.control as _, e.cell as _, e.paragraph as _)),
                            offset: p.scalar_offset as _,
                        };
                        let text = &c.paragraph(&self.core).context("문단이 없습니다.")?.text;
                        c.snap(text);
                        self.cursor = c;
                    } else {
                        let (page, x, y, h) = self.position()?;
                        self.hit(page, x, y + if up { -h * 0.8 } else { h * 1.8 })?;
                    }
                }
            }
        }
        self.extend(old, shift);
        self.follow = true;
        Ok(())
    }

    fn paragraphs(&self) -> Result<&[Paragraph]> {
        self.cursor
            .container(&self.core)
            .context("문단을 찾을 수 없습니다.")
    }

    pub(super) fn select_all(&mut self) -> Result<()> {
        ensure!(self.selected, "본문 또는 표 안을 선택하세요.");
        let ps = self.paragraphs()?;
        let last = ps.last().context("빈 구역입니다.")?;
        ensure!(last.text.len() <= LIMIT, "문단이 너무 깁니다.");
        let end = self.cursor.at(ps.len() - 1, last.text.chars().count());
        self.anchor = (end != self.cursor.at(0, 0)).then_some(self.cursor.at(0, 0));
        self.cursor = end;
        self.follow = true;
        Ok(())
    }

    pub(super) fn selected_text(&self) -> Result<Option<String>> {
        let Some((a, b)) = self.selection() else {
            return Ok(None);
        };
        let ps = self.paragraphs()?;
        let mut out = String::new();
        ensure!(b.row() < ps.len(), "선택한 문단을 확인하세요.");
        for (i, paragraph) in ps.iter().enumerate().take(b.row() + 1).skip(a.row()) {
            if i != a.row() {
                out.push('\n')
            }
            let start = if i == a.row() { a.offset } else { 0 };
            let end = if i == b.row() { b.offset } else { usize::MAX };
            ensure!(paragraph.text.len() <= LIMIT, "문단이 너무 깁니다.");
            out.extend(paragraph.text.chars().skip(start).take(end - start));
            ensure!(out.len() <= LIMIT, "선택 영역이 너무 큽니다.");
        }
        Ok(Some(out))
    }

    pub(super) fn find(&mut self) -> Result<()> {
        let q = &self.query;
        ensure!(!q.is_empty(), "찾을 내용을 입력하세요.");
        let ps = self.paragraphs()?;
        let from = self.selection().map_or(self.cursor, |(_, b)| b);
        for n in 0..=ps.len() {
            let i = (from.row() + n) % ps.len();
            let t = &ps[i].text;
            if t.len() > LIMIT {
                continue;
            }
            let start = if n == 0 {
                t.char_indices()
                    .nth(from.offset)
                    .map_or(t.len(), |(i, _)| i)
            } else {
                0
            };
            let found = matches_in(t, q, start).next();
            if let Some(offset) = found {
                self.anchor = Some(from.at(i, offset));
                self.cursor = from.at(i, offset + q.chars().count());
                self.selected = true;
                self.follow = true;
                return Ok(());
            }
        }
        bail!("현재 구역 또는 셀에 일치하는 내용이 없습니다.")
    }

    pub(super) fn replace_all(&mut self) -> Result<()> {
        let q = &self.query;
        let value = &self.replacement;
        ensure!(
            !q.is_empty() && !value.contains(['\n', '\r', '\0']),
            "찾을 내용과 한 줄짜리 바꿀 내용을 확인하세요."
        );
        let mut hits = Vec::new();
        for (i, p) in self.paragraphs()?.iter().enumerate() {
            ensure!(p.text.len() <= LIMIT, "문단이 너무 깁니다.");
            let mut len = p.text.len();
            for offset in matches_in(&p.text, q, 0) {
                len = len - q.len() + value.len();
                ensure!(
                    len <= LIMIT && hits.len() < 4096 && (hits.len() + 1) * value.len() <= LIMIT,
                    "한 번에 바꿀 내용이 너무 많습니다."
                );
                hits.push(self.cursor.at(i, offset));
            }
        }
        ensure!(
            !hits.is_empty(),
            "현재 구역 또는 셀에 일치하는 내용이 없습니다."
        );
        if q == value {
            return Ok(());
        }
        let count = q.chars().count();
        let value = value.clone();
        // Reverse order keeps all original scalar offsets valid.
        self.batch_edit(true, |this| {
            for c in hits.into_iter().rev() {
                this.splice(c, c.offset, count, None, &value)?;
            }
            let mut cursor = this.cursor;
            cursor.snap(this.text()?);
            this.cursor = cursor;
            Ok(())
        })
    }

    pub(super) fn para_properties(&self) -> Result<Value> {
        let c = self.selection().map_or(self.cursor, |(a, _)| a);
        let raw = match c.cell {
            Some((a, b, d)) => self
                .core
                .get_cell_para_properties_at_native(c.section, c.para, a, b, d)?,
            None => self.core.get_para_properties_at_native(c.section, c.para)?,
        };
        Ok(serde_json::from_str(&raw)?)
    }

    pub(super) fn toggle_list(&mut self, bullet: bool) -> Result<()> {
        let kind = if bullet { "Bullet" } else { "Number" };
        let clear = self.para_properties()?["headType"] == kind;
        // Definition creation belongs to the same undo snapshot as paragraph edits.
        self.format_with(true, |core| {
            if clear {
                return Ok(json!({"headType":"None","numberingId":0,"paraLevel":0}));
            }
            let info = &core.document().doc_info;
            let id = if bullet {
                match info
                    .bullets
                    .iter()
                    .position(|b| b.bullet_char == '●' && b.image_bullet == 0)
                {
                    Some(i) => u16::try_from(i + 1)?,
                    None => core.create_bullet_native(r#"{"char":"●"}"#, None)?,
                }
            } else if let Some(i) = info
                .numberings
                .iter()
                .position(|n| n.level_formats[0] == "^1.")
            {
                u16::try_from(i + 1)?
            } else {
                let levels: Vec<_> = (1..=7)
                    .map(|i| {
                        json!({
                            "format":format!("^{i}."),"numberFormat":0,"start":1,
                            "align":0,"widthAdjust":0,"textOffset":50,
                            "autoIndent":true,"useInstWidth":true
                        })
                    })
                    .collect();
                core.set_numbering_native(0, &json!({"levels":levels}).to_string())?
            };
            Ok(json!({"headType":kind,"numberingId":id,"paraLevel":0}))
        })
    }

    pub(super) fn format(&mut self, props: Value) -> Result<()> {
        self.format_with(false, |_| Ok(props))
    }

    pub(super) fn paragraph_format(&mut self, props: Value) -> Result<()> {
        self.format_with(true, |_| Ok(props))
    }

    fn format_with(
        &mut self,
        para: bool,
        build: impl FnOnce(&mut DocumentCore) -> Result<Value>,
    ) -> Result<()> {
        let (a, b) = self.selection().unwrap_or((
            self.cursor.at(self.cursor.row(), 0),
            self.cursor
                .at(self.cursor.row(), self.text()?.chars().count()),
        ));
        ensure!(
            b.row() - a.row() <= 512,
            "한 번에 513문단까지 서식을 변경하세요."
        );
        self.batch_edit(a.row() != b.row(), |this| {
            let props = build(&mut this.core)?.to_string();
            for i in a.row()..=b.row() {
                let c = a.at(i, 0);
                let (s, p) = (c.section, c.para);
                let start = if i == a.row() { a.offset } else { 0 };
                let end = if i == b.row() {
                    b.offset
                } else {
                    c.paragraph(&this.core)
                        .context("문단이 없습니다.")?
                        .text
                        .chars()
                        .count()
                };
                if i != a.row() && i == b.row() && end == 0 {
                    break;
                }
                match (para, c.cell) {
                    (true, None) => this.core.apply_para_format_native(s, p, &props)?,
                    (true, Some((x, y, z))) => this
                        .core
                        .apply_para_format_in_cell_native(s, p, x, y, z, &props)?,
                    (false, None) => this
                        .core
                        .apply_char_format_native(s, p, start, end, &props)?,
                    (false, Some((x, y, z))) => this
                        .core
                        .apply_char_format_in_cell_native(s, p, x, y, z, start, end, &props)?,
                };
            }
            Ok(())
        })
    }
}

// RHWP uses scalar offsets. Advance from the preceding match, never slicing a cluster.
fn matches_in<'a>(text: &'a str, q: &'a str, start: usize) -> impl Iterator<Item = usize> + 'a {
    let boundary = move |i| {
        matches!(
            unicode_segmentation::GraphemeCursor::new(i, text.len(), true).is_boundary(text, 0),
            Ok(true)
        )
    };
    let mut prev = 0;
    let mut offset = 0;
    text[start..]
        .match_indices(q)
        .filter_map(move |(relative, _)| {
            let byte = start + relative;
            if !boundary(byte) || !boundary(byte + q.len()) {
                return None;
            }
            offset += text[prev..byte].chars().count();
            prev = byte;
            Some(offset)
        })
}

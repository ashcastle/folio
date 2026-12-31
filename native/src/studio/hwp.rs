//! RHWP stays on the Studio worker. PDF is a disposable page preview only.
use super::api::{Control as C, Editor, Event, Phase, Rect, Scene, Size, View};
use anyhow::{Context, Result, bail, ensure};
use pdfcraft_render::{PageRenderer, RenderRequest};
use rhwp::{
    DocumentCore,
    model::{control::Control, paragraph::Paragraph},
};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};
use unicode_segmentation::UnicodeSegmentation;

mod objects;
mod ranges;
mod review;

const BLANK: &[u8] = include_bytes!("../../.deps/rhwp/saved/blank2010.hwp");
const LIMIT: usize = 1 << 20;

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn super::api::Editor>> {
    let bytes = path
        .map(|p| crate::document::read(p, crate::MAX_DOCUMENT_BYTES))
        .transpose()?;
    Ok(Box::new(Hancom::load(bytes.as_deref().unwrap_or(BLANK))?))
}

#[derive(Clone, Copy, Default, PartialOrd, Ord, PartialEq, Eq)]
struct Cursor {
    section: usize,
    para: usize,
    cell: Option<(usize, usize, usize)>,
    offset: usize,
}

impl Cursor {
    fn paragraph(self, core: &DocumentCore) -> Option<&Paragraph> {
        self.container(core)?.get(self.row())
    }

    fn line(&mut self) -> &mut usize {
        match &mut self.cell {
            Some((_, _, n)) => n,
            None => &mut self.para,
        }
    }
}

#[derive(Clone, Copy)]
struct Snapshot {
    id: u32,
    cursor: Cursor,
    anchor: Option<Cursor>,
    revision: u64,
}

struct Hancom {
    core: DocumentCore,
    cursor: Cursor,
    anchor: Option<Cursor>,
    revision: u64,
    serial: u64,
    undo: Vec<Snapshot>,
    redo: Vec<Snapshot>,
    page: u32,
    image: Option<Arc<image::RgbaImage>>,
    paper: Rect,
    zoom: f32,
    scale: f32,
    pan: f32,
    dragging: bool,
    focus: Option<String>,
    query: String,
    replacement: String,
    scroll: f32,
    follow: bool,
    selected: bool,
    caret: Option<Rect>,
    review: review::Review,
}

fn index(v: &Value, key: &str) -> Result<usize> {
    Ok(usize::try_from(
        v[key].as_u64().context("잘못된 문서 위치입니다.")?,
    )?)
}

impl Hancom {
    fn load(bytes: &[u8]) -> Result<Self> {
        if bytes.starts_with(b"PK\x03\x04") {
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
            ensure!(zip.len() <= 16384, "HWPX 항목이 너무 많습니다.");
            let mut remaining = 384u64 << 20;
            for i in 0..zip.len() {
                let entry = zip.by_index_raw(i)?;
                ensure!(
                    entry.enclosed_name().is_some() && !entry.encrypted() && !entry.is_symlink(),
                    "잘못되거나 암호화된 HWPX입니다."
                );
                remaining = remaining
                    .checked_sub(entry.size())
                    .context("HWPX 문서가 너무 큽니다.")?;
            }
            ensure!(
                zip.by_name("Contents/section0.xml").is_ok(),
                "HWPX 본문이 없습니다."
            );
        } else {
            ensure!(
                bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"),
                "한글 문서 형식을 확인하세요."
            );
        }
        let core = DocumentCore::from_bytes(bytes)?;
        let doc = core.document();
        ensure!(
            !doc.header.encrypted && !doc.header.distribution && !doc.is_hwp3_variant,
            "암호 문서, 배포용 문서, 한글 3 문서는 수정할 수 없습니다."
        );
        let section = doc
            .sections
            .iter()
            .position(|s| !s.paragraphs.is_empty())
            .context("본문이 없습니다.")?;
        let editor = Self {
            core,
            cursor: Cursor {
                section,
                ..Default::default()
            },
            revision: 0,
            serial: 0,
            undo: vec![],
            redo: vec![],
            page: 0,
            image: None,
            paper: [0.; 4],
            zoom: 1.,
            scale: 1.,
            pan: 0.,
            anchor: None,
            dragging: false,
            focus: None,
            query: String::new(),
            replacement: String::new(),
            scroll: 0.,
            follow: false,
            selected: true,
            caret: None,
            review: review::Review::default(),
        };
        editor.text()?;
        Ok(editor)
    }

    fn text(&self) -> Result<&str> {
        let text = &self
            .cursor
            .paragraph(&self.core)
            .context("문단을 찾을 수 없습니다.")?
            .text;
        ensure!(
            (1..=10000).contains(&self.core.page_count())
                && text.len() <= LIMIT
                && self.cursor.offset <= text.chars().count(),
            "문서 크기 또는 문단 위치를 확인하세요."
        );
        Ok(text)
    }

    fn snapshot(&mut self) -> Snapshot {
        Snapshot {
            id: self.core.save_snapshot_native(),
            cursor: self.cursor,
            anchor: self.anchor,
            revision: self.revision,
        }
    }

    fn restore(&mut self, s: &Snapshot) -> Result<()> {
        self.core.restore_snapshot_native(s.id)?;
        self.core.discard_snapshot_native(s.id);
        self.revision = s.revision;
        self.cursor = s.cursor;
        self.anchor = s.anchor;
        self.dragging = false;
        self.selected = true;
        self.image = None;
        self.follow = true;
        Ok(())
    }

    fn history(&mut self, undo: bool) -> Result<()> {
        let stack = if undo { &self.undo } else { &self.redo };
        let Some(&target) = stack.last() else {
            return Ok(());
        };
        let current = self.snapshot();
        if let Err(e) = self.restore(&target) {
            self.core.discard_snapshot_native(current.id);
            return Err(e);
        }
        if undo {
            self.undo.pop();
            self.redo.push(current)
        } else {
            self.redo.pop();
            self.undo.push(current)
        }
        Ok(())
    }

    fn edit(&mut self, op: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        ensure!(self.selected, "편집할 본문 또는 표 안을 선택하세요.");
        if let Some((a, b, _)) = self.cursor.cell {
            ensure!(
                !self
                    .current_table(a)?
                    .cells
                    .get(b)
                    .context("셀이 없습니다.")?
                    .cell_protect(),
                "보호된 셀입니다."
            );
        }
        let next = self.serial.checked_add(1).context("편집 한도 초과")?;
        let before = self.snapshot();
        if let Err(e) = op(self).and_then(|_| self.text().map(|_| ())) {
            self.restore(&before)?;
            return Err(e);
        }
        for old in self.redo.drain(..) {
            self.core.discard_snapshot_native(old.id)
        }
        self.undo.push(before);
        if self.undo.len() > 32.min(DocumentCore::MAX_SNAPSHOTS - 1) {
            self.core.discard_snapshot_native(self.undo.remove(0).id);
        }
        self.serial = next;
        self.revision = next;
        self.image = None;
        self.follow = true;
        Ok(())
    }

    // Close RHWP's batch even on failure, before edit restores its snapshot.
    fn batch_edit(&mut self, batch: bool, op: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        if !batch {
            return self.edit(op);
        }
        self.edit(|this| {
            this.core.begin_batch_native()?;
            let result = op(this);
            this.core.end_batch_native()?;
            result
        })
    }

    fn replace(&mut self, start: usize, count: usize, value: &str) -> Result<()> {
        self.replace_to(self.cursor, start, count, None, value)
    }

    fn replace_to(
        &mut self,
        first: Cursor,
        start: usize,
        count: usize,
        last: Option<Cursor>,
        value: &str,
    ) -> Result<()> {
        let old = &first
            .paragraph(&self.core)
            .context("문단이 없습니다.")?
            .text;
        let len = old.chars().count();
        ensure!(
            start <= len && count <= len - start && value.len() <= LIMIT && !value.contains('\0'),
            "입력 범위를 확인하세요."
        );
        let value = value.replace("\r\n", "\n").replace('\r', "\n");
        ensure!(
            value.bytes().filter(|b| *b == b'\n').count() <= 512
                && old.len() - count + value.len() <= LIMIT,
            "문단이 너무 깁니다."
        );
        if last.is_none() && count == 0 && value.is_empty() {
            return Ok(());
        }
        self.batch_edit(
            value.contains('\n') || ((count > 0 || last.is_some()) && !value.is_empty()),
            |this| this.splice(first, start, count, last, &value),
        )
    }

    // Caller owns validation and the snapshot / batch.
    fn splice(
        &mut self,
        first: Cursor,
        start: usize,
        count: usize,
        last: Option<Cursor>,
        value: &str,
    ) -> Result<()> {
        self.cursor = first;
        self.anchor = None;
        let Cursor {
            section: s,
            para: p,
            cell,
            ..
        } = self.cursor;
        if let Some(end) = last {
            let ps = first.container(&self.core).context("문단이 없습니다.")?;
            ensure!(
                ps[first.row() + 1..=end.row()]
                    .iter()
                    .all(|p| p.controls.is_empty()),
                "개체가 있는 문단은 병합할 수 없습니다."
            );
            self.core.delete_range_native(
                s,
                first.row(),
                start,
                end.row(),
                end.offset,
                cell.map(|(a, b, _)| (p, a, b)),
            )?;
        } else if count > 0 {
            match cell {
                Some((a, b, c)) => self
                    .core
                    .delete_text_in_cell_native(s, p, a, b, c, start, count)?,
                None => self.core.delete_text_native(s, p, start, count)?,
            };
        }
        self.cursor.offset = start;
        for (i, line) in value.split('\n').enumerate() {
            let Cursor {
                para: p,
                cell,
                offset: o,
                ..
            } = self.cursor;
            if i > 0 {
                match cell {
                    Some((a, b, c)) => self
                        .core
                        .split_paragraph_in_cell_native(s, p, a, b, c, o, None)?,
                    None => self.core.split_paragraph_native(s, p, o, None)?,
                };
                *self.cursor.line() += 1;
                self.cursor.offset = 0;
            }
            if !line.is_empty() {
                let Cursor {
                    para: p,
                    cell,
                    offset: o,
                    ..
                } = self.cursor;
                match cell {
                    Some((a, b, c)) => self
                        .core
                        .insert_text_in_cell_native(s, p, a, b, c, o, line)?,
                    None => self.core.insert_text_native(s, p, o, line)?,
                };
                self.cursor.offset += line.chars().count();
            }
        }
        Ok(())
    }

    fn step(&mut self, back: bool, delete: bool) -> Result<()> {
        let text = self.text()?;
        let o = self.cursor.offset;
        let mut end = 0;
        for g in text.graphemes(true) {
            let start = end;
            end += g.chars().count();
            if (back && start < o && o <= end) || (!back && start <= o && o < end) {
                if delete {
                    return self.replace(start, end - start, "");
                }
                self.cursor.offset = if back { start } else { end };
                self.follow = true;
                return Ok(());
            }
        }
        let mut adjacent = self.cursor;
        let n = *adjacent.line();
        if back && n == 0 {
            return Ok(());
        }
        *adjacent.line() = if back { n - 1 } else { n + 1 };
        let Some(other) = adjacent.paragraph(&self.core) else {
            return Ok(());
        };
        ensure!(other.text.len() <= LIMIT, "문단이 너무 깁니다.");
        adjacent.offset = if back { other.text.chars().count() } else { 0 };
        if delete {
            let right = if back { self.cursor } else { adjacent };
            ensure!(
                right
                    .paragraph(&self.core)
                    .is_some_and(|p| p.controls.is_empty())
                    && other.text.len() + text.len() <= LIMIT,
                "개체가 있는 문단은 병합할 수 없습니다."
            );
            let Cursor {
                section: s,
                para: p,
                cell,
                ..
            } = right;
            return self.edit(|this| {
                match cell {
                    Some((a, b, c)) => this.core.merge_paragraph_in_cell_native(s, p, a, b, c)?,
                    None => this.core.merge_paragraph_native(s, p)?,
                };
                this.anchor = None;
                if back {
                    this.cursor = adjacent
                }
                Ok(())
            });
        }
        self.cursor = adjacent;
        self.follow = true;
        Ok(())
    }

    fn properties(&self) -> Result<Value> {
        let Cursor {
            section: s,
            para: p,
            cell,
            offset,
        } = self.selection().map_or(
            Cursor {
                offset: 0,
                ..self.cursor
            },
            |(a, _)| a,
        );
        let raw = match cell {
            Some((a, b, c)) => self
                .core
                .get_cell_char_properties_at_native(s, p, a, b, c, offset)?,
            None => self.core.get_char_properties_at_native(s, p, offset)?,
        };
        Ok(serde_json::from_str(&raw)?)
    }

    fn table(&mut self, rows: u16, cols: u16) -> Result<()> {
        ensure!(
            self.cursor.cell.is_none() && (1..=32).contains(&rows) && (1..=16).contains(&cols),
            "본문에서 1~32행, 1~16열을 지정하세요."
        );
        self.edit(|this| {
            let c = this.cursor;
            let result: Value = serde_json::from_str(
                &this
                    .core
                    .create_table_native(c.section, c.para, c.offset, rows, cols)?,
            )?;
            this.anchor = None;
            this.cursor = Cursor {
                section: c.section,
                para: index(&result, "paraIdx")?,
                cell: Some((index(&result, "controlIdx")?, 0, 0)),
                offset: 0,
            };
            Ok(())
        })
    }

    fn hit(&mut self, page: u32, x: f32, y: f32) -> Result<()> {
        let v: Value =
            serde_json::from_str(&self.core.hit_test_native(page, x.into(), y.into())?)?;
        let mut c = Cursor {
            section: index(&v, "sectionIndex")?,
            offset: index(&v, "charOffset")?,
            ..Default::default()
        };
        if !v["parentParaIndex"].is_null() {
            ensure!(
                v["cellPath"].as_array().is_none_or(|p| p.len() == 1),
                "중첩 표는 지원하지 않습니다."
            );
            c.para = index(&v, "parentParaIndex")?;
            c.cell = Some((
                index(&v, "controlIndex")?,
                index(&v, "cellIndex")?,
                index(&v, "cellParaIndex")?,
            ));
        } else {
            c.para = index(&v, "paragraphIndex")?;
        }
        let p = c
            .paragraph(&self.core)
            .context("본문 또는 표 안을 선택하세요.")?;
        ensure!(p.text.len() <= LIMIT, "문단이 너무 깁니다.");
        c.snap(&p.text);
        self.cursor = c;
        self.selected = true;
        Ok(())
    }

    fn position(&self) -> Result<(u32, f32, f32, f32)> {
        let Cursor {
            section: s,
            para: p,
            cell,
            offset: o,
        } = self.cursor;
        let raw = match cell {
            Some((a, b, c)) => self.core.get_cursor_rect_in_cell_native(s, p, a, b, c, o)?,
            None => self.core.get_cursor_rect_native(s, p, o)?,
        };
        let v: Value = serde_json::from_str(&raw)?;
        Ok((
            index(&v, "pageIndex")?.try_into()?,
            number(&v, "x")?,
            number(&v, "y")?,
            number(&v, "height")?,
        ))
    }

    fn show(&mut self, page: u32) {
        if self.page != page {
            self.page = page;
            self.scroll = 0.;
            self.image = None;
        }
    }

    fn turn(&mut self, page: u32) -> Result<()> {
        ensure!(page < self.core.page_count(), "쪽 번호를 확인하세요.");
        self.anchor = None;
        self.dragging = false;
        self.show(page);
        self.follow = false;
        // A page containing only graphics can still be viewed and exported.
        self.selected =
            self.hit(page, 1., 1.).is_ok() && self.position().is_ok_and(|p| p.0 == page);
        Ok(())
    }

    fn action(&mut self, id: &str) -> Result<()> {
        match id {
            _ if id.starts_with("running.") || id.starts_with("memo.") => self.review_action(id),
            "prev" => self.turn(self.page.saturating_sub(1)),
            "next" => self.turn((self.page + 1).min(self.core.page_count() - 1)),
            "select-all" | "edit:select-all" => self.select_all(),
            "search" | "edit:find" | "edit:find-replace" => {
                self.focus = Some("find".into());
                Ok(())
            }
            "insert.reference" => self.paste("※"),
            "insert.check" => self.paste("✓"),
            "insert.circle" => self.paste("○"),
            "insert:symbols" => {
                self.focus = Some("insert.character".into());
                Ok(())
            }
            "edit:find-again" => self.find(),
            "replace-all" | "edit:replace-all" => self.replace_all(),
            "format:toggle-bullet" | "format:toggle-numbering" => {
                self.toggle_list(id == "format:toggle-bullet")
            }
            "format:font-size-decrease" | "format:font-size-increase" => {
                let size = self.properties()?["fontSize"]
                    .as_i64()
                    .context("글자 크기를 확인하세요.")?;
                let delta = if id.ends_with("increase") { 100 } else { -100 };
                self.format(json!({"fontSize":size.saturating_add(delta).clamp(100,20000)}))
            }
            "format:line-spacing-increase" | "format:line-spacing-decrease" => {
                let para = self.para_properties()?;
                let current = if para["lineSpacingType"] == "Percent" {
                    para["lineSpacing"].as_f64().unwrap_or(160.)
                } else {
                    160.
                };
                let delta = if id.ends_with("increase") { 10. } else { -10. };
                let n = (current + delta).clamp(5., 500.).round() as i32;
                self.paragraph_format(json!({"lineSpacing":n,"lineSpacingType":"Percent"}))
            }
            "format:text-color" => {
                self.focus = Some("text-color".into());
                Ok(())
            }
            "format:red" | "format:blue" | "format:black" => {
                let color = match id {
                    "format:red" => "#cc0000",
                    "format:blue" => "#0055cc",
                    _ => "#000000",
                };
                self.format(json!({"textColor":color}))
            }
            "replace" => {
                if self.query.is_empty() || self.selected_text()?.as_ref() != Some(&self.query) {
                    return self.find();
                }
                self.paste(&self.replacement.clone())
            }
            "zoom-in" | "view:zoom-in" => {
                self.scale = (self.scale * 1.2).min(4.);
                self.follow = true;
                Ok(())
            }
            "zoom-out" | "view:zoom-out" => {
                self.scale = (self.scale / 1.2).max(0.25);
                self.follow = true;
                Ok(())
            }
            "zoom-reset" | "view:zoom-fit-width" => {
                self.scale = 1.;
                self.pan = 0.;
                Ok(())
            }
            "format:align-left"
            | "format:align-center"
            | "format:align-right"
            | "format:align-distribute"
            | "format:align-split"
            | "format:align-justify" => {
                self.paragraph_format(json!({"alignment":id.trim_start_matches("format:align-")}))
            }
            "table:cell-width-equal" => self.equalize(true),
            "table:cell-height-equal" => self.equalize(false),
            "row-add" | "table:insert-row-below" => self.resize_table(true, true, false),
            "col-add" | "table:insert-col-right" => self.resize_table(false, true, false),
            "table:insert-row-above" => self.resize_table(true, false, false),
            "table:insert-col-left" => self.resize_table(false, false, false),
            "row-delete" | "table:delete-row" => self.resize_table(true, false, true),
            "col-delete" | "table:delete-col" => self.resize_table(false, false, true),
            "table" | "table:create" | "insert.table" => self.table(3, 3),
            "format:bold"
            | "format:italic"
            | "format:underline"
            | "format:strikethrough"
            | "format.bold"
            | "format.italic"
            | "format.underline"
            | "format.strikethrough" => {
                let key = &id[7..];
                let active = self.properties()?[key].as_bool().unwrap_or(false);
                self.format(json!({(key):!active}))
            }
            _ => Ok(()),
        }
    }

    fn preview(&mut self, long_edge: f32) -> Result<Arc<image::RgbaImage>> {
        if let Some(image) = &self.image {
            return Ok(image.clone());
        }
        let pdf = self.core.render_page_pdf_native(self.page)?;
        ensure!(
            !pdf.is_empty() && pdf.len() <= crate::MAX_DOCUMENT_BYTES,
            "쪽 미리보기가 너무 큽니다."
        );
        let mut renderer = PageRenderer::new(Arc::new(pdf), Default::default());
        let pixels = renderer.render(RenderRequest {
            scale: (3600. / long_edge).min(2.),
            ..Default::default()
        });
        if let Some(e) = pixels.error {
            bail!("쪽 표시 오류 · {e}")
        }
        let image = Arc::new(
            image::RgbaImage::from_raw(pixels.width, pixels.height, pixels.rgba.to_vec())
                .context("쪽 표시 오류")?,
        );
        self.image = Some(image.clone());
        Ok(image)
    }
}

fn number(v: &Value, key: &str) -> Result<f32> {
    let n = v[key].as_f64().context("잘못된 쪽 좌표입니다.")? as f32;
    ensure!(n.is_finite(), "잘못된 쪽 좌표입니다.");
    Ok(n)
}

impl Editor for Hancom {
    fn extension(&self) -> &'static str {
        "hwpx"
    }
    fn can_replace_source(&self) -> bool {
        false
    }
    fn revision(&self) -> u64 {
        self.revision
    }
    fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn text_input(&self) -> Option<Rect> {
        self.caret
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        if let Some((a, b)) = self.selection() {
            if a.row() != b.row() {
                return self.replace_to(a, a.offset, 0, Some(b), text);
            }
            return self.replace(a.offset, b.offset - a.offset, text);
        }
        self.replace(self.cursor.offset, 0, text)
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        let value = self.selected_text()?;
        if cut && value.is_some() {
            self.paste("")?
        }
        Ok(value)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let ext = match format {
            "" | "hwpx" => "hwpx",
            "pdf" => "pdf",
            _ => bail!("지원하지 않는 저장 형식입니다."),
        };
        ensure!(
            path.extension()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case(ext)),
            "파일 확장자를 확인하세요."
        );
        let mut output = std::fs::OpenOptions::new();
        output.write(true);
        match path.symlink_metadata() {
            Ok(meta) => ensure!(meta.is_file() && meta.len() == 0, "새 파일에 저장하세요."),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                output.create_new(true);
            }
            Err(e) => return Err(e.into()),
        }
        let bytes = if ext == "hwpx" {
            self.core.export_hwpx_native()?
        } else {
            self.core.render_document_pdf_native()?
        };
        ensure!(
            !bytes.is_empty() && bytes.len() <= crate::MAX_DOCUMENT_BYTES,
            "저장할 문서 크기를 확인하세요."
        );
        std::io::Write::write_all(&mut output.open(path)?, &bytes)?;
        Ok(())
    }

    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Undo => self.history(true)?,
            Event::Redo => self.history(false)?,
            Event::Action(id) => self.action(&id)?,
            Event::Files(id, paths)
                if matches!(
                    id.as_str(),
                    "insert:image" | "insert.image" | "image" | "drop"
                ) =>
            {
                if let Some(path) = paths.first() {
                    self.picture(path)?
                }
            }
            Event::Value(id, value) => match id.as_str() {
                "running.header" | "running.footer" | "note.foot" | "note.end" | "memo.new" => {
                    self.review_text(&id, &value)?;
                }
                _ if id.starts_with("memo.edit:") => self.review_text(&id, &value)?,
                "find" => {
                    ensure!(value.len() <= 4096, "찾을 내용이 너무 깁니다.");
                    self.query = value;
                    if !self.query.is_empty() {
                        self.find()?
                    }
                }
                "replacement" => {
                    ensure!(value.len() <= LIMIT, "입력이 너무 깁니다.");
                    self.replacement = value
                }
                "insert.character" | "input" => self.paste(&value)?,
                "paragraph" => {
                    ensure!(value.len() <= LIMIT, "문단이 너무 깁니다.");
                    let (start, count, new) = crate::hangul::delta(self.text()?, &value);
                    self.replace(start, count, new)?;
                }
                "font-family" => {
                    let name = value.trim();
                    ensure!(
                        !name.is_empty()
                            && name.len() <= 128
                            && !name.contains(['"', '\\'])
                            && !name.chars().any(char::is_control),
                        "글꼴 이름을 확인하세요."
                    );
                    self.format(json!({"fontName":name}))?;
                }
                "text-color" => {
                    let rgb = value.trim().strip_prefix('#').unwrap_or(value.trim());
                    ensure!(
                        rgb.len() == 6 && rgb.bytes().all(|b| b.is_ascii_hexdigit()),
                        "#RRGGBB 형식으로 입력하세요."
                    );
                    self.format(json!({"textColor":format!("#{rgb}")}))?;
                }
                "indent" | "spacingBefore" | "spacingAfter" => {
                    let pt: f64 = value.trim().parse()?;
                    let indent = id == "indent";
                    let min = if indent { -200. } else { 0. };
                    ensure!((min..=200.).contains(&pt), "문단 간격을 확인하세요.");
                    // RHWP stores first-line indent in doubled HWPUNIT.
                    let raw = (pt * if indent { 200. } else { 100. }).round() as i32;
                    self.paragraph_format(json!({(id):raw}))?;
                }
                "format:line-spacing" => {
                    let n: u16 = value.trim().parse()?;
                    ensure!((5..=500).contains(&n), "5~500%를 입력하세요.");
                    self.paragraph_format(json!({"lineSpacing":n,"lineSpacingType":"Percent"}))?;
                }
                "size" | "toolbar-size" => {
                    let size: f32 = value.trim().parse()?;
                    ensure!((1.0..=200.).contains(&size), "1~200 pt 크기를 입력하세요.");
                    self.format(json!({"fontSize":(size*100.).round() as i32}))?;
                }
                "page" => self.turn(
                    value
                        .trim()
                        .parse::<u32>()?
                        .checked_sub(1)
                        .context("쪽 번호는 1부터 시작합니다.")?,
                )?,
                "insert.tableSize" => {
                    let (r, c) = value
                        .split_once(['x', 'X', '×'])
                        .context("행 × 열을 입력하세요.")?;
                    self.table(r.trim().parse()?, c.trim().parse()?)?;
                }
                _ => {}
            },
            Event::Pointer(p) => match p.phase {
                Phase::Wheel => {
                    self.scroll -= p.delta[1];
                    self.pan -= p.delta[0]
                }
                Phase::Down | Phase::Move | Phase::Up => {
                    let down = p.phase == Phase::Down;
                    let active = if down {
                        p.button == super::api::Button::Left
                    } else {
                        self.dragging
                    };
                    self.dragging = active && p.phase != Phase::Up;
                    let [x, y, w, h] = self.paper;
                    let [a, b] = p.at;
                    if active
                        && w > 0.
                        && (!down || ((x..=x + w).contains(&a) && (y..=y + h).contains(&b)))
                    {
                        let old = self.cursor;
                        let extend = !down || (p.shift && self.selected);
                        self.hit(
                            self.page,
                            (a - x).clamp(0., w) / self.zoom,
                            (b - y).clamp(0., h) / self.zoom,
                        )?;
                        self.extend(old, extend);
                    } else if down {
                        self.dragging = false
                    }
                }
            },
            Event::Key(k) => match k.key.as_str() {
                "a" if k.alt && k.shift && !k.ctrl => {
                    self.action("format:line-spacing-decrease")?
                }
                "z" if k.alt && k.shift && !k.ctrl => {
                    self.action("format:line-spacing-increase")?
                }
                "e" if k.alt && k.shift => self.action("format:font-size-increase")?,
                "r" if k.alt && k.shift => self.action("format:font-size-decrease")?,
                "a" if k.ctrl => self.select_all()?,
                "f" if k.ctrl => self.action("search")?,
                "f3" => self.find()?,
                "b" if k.ctrl => self.action("format.bold")?,
                "i" if k.ctrl => self.action("format.italic")?,
                "u" if k.ctrl => self.action("format.underline")?,
                "pageup" => self.action("prev")?,
                "pagedown" => self.action("next")?,
                "enter" => self.paste("\n")?,
                "delete" | "backspace" if self.selection().is_some() => self.paste("")?,
                "delete" | "backspace" => self.step(k.key == "backspace", true)?,
                "left" | "right" | "home" | "end" | "up" | "down" => {
                    self.navigate(&k.key, k.shift)?
                }
                _ => {}
            },
            _ => {}
        }
        Ok(())
    }

    fn view(&mut self, size: Size) -> Result<View> {
        let position = self.position().ok();
        let count = self.core.page_count();
        let page = position.filter(|_| self.follow).map_or(self.page, |p| p.0);
        self.show(page.min(count - 1));
        let info: Value = serde_json::from_str(&self.core.get_page_info_native(self.page)?)?;
        let (w, h) = (number(&info, "width")?, number(&info, "height")?);
        ensure!(
            (1.0..=20000.).contains(&w) && (1.0..=20000.).contains(&h),
            "쪽 크기를 확인하세요."
        );
        let z = ((size.w - 32.) / w).clamp(0.01, 1.5) * self.scale;
        self.zoom = z;
        let overflow = (w * z - size.w).max(0.);
        if self.follow
            && let Some((_, a, _, _)) = position
            && !(self.pan..=self.pan + size.w).contains(&(a * z))
        {
            self.pan = a * z - size.w * 0.5;
        }
        self.pan = self.pan.clamp(0., overflow);
        let x = ((size.w - w * z) * 0.5).max(0.) - self.pan;
        let visible = position.filter(|p| self.selected && p.0 == self.page);
        if self.follow
            && let Some((_, _, y, height)) = visible
        {
            let top = 16. + y * z;
            if top < self.scroll || top + height * z > self.scroll + size.h {
                self.scroll = top - size.h * 0.4;
            }
        }
        self.follow = false;
        self.scroll = self.scroll.clamp(0., (32. + h * z - size.h).max(0.));
        let y = 16. - self.scroll;
        self.paper = [x, y, w * z, h * z];
        let mut scene = Scene::new(0xe4e8ed);
        scene.rect(self.paper, 0xffffff);
        scene.image(self.paper, self.preview(w.max(h))?);
        self.highlight(&mut scene);
        self.caret = visible.map(|(_, a, b, h)| [x + a * z, y + b * z, 1.6, (h * z).max(5.)]);
        if let Some(rect) = self.caret {
            scene.rect(rect, 0x1363df)
        }
        let props = self.properties().unwrap_or_default();
        let choice =
            |id: &str, label: &str| C::choice(format!("format.{id}"), label, props[id] == true);
        let para = self.para_properties().unwrap_or_default();
        let align = |key: &str, label: &str| {
            C::choice(
                format!("format:align-{key}"),
                label,
                para["alignment"] == key,
            )
        };
        let mut toolbar = vec![
            C::button("prev", "이전 쪽"),
            C::button("next", "다음 쪽"),
            C::Separator,
            C::field(
                "font-family",
                "글꼴",
                props["fontFamily"].as_str().unwrap_or(""),
            ),
            C::button("format:font-size-decrease", "작게"),
            C::field(
                "toolbar-size",
                "크기",
                props["fontSize"].as_f64().unwrap_or(1000.) / 100.,
            ),
            C::button("format:font-size-increase", "크게"),
            choice("bold", "굵게"),
            choice("italic", "기울임"),
            choice("underline", "밑줄"),
            choice("strikethrough", "취소선"),
            C::panel("format:text-color", "글자색", false),
            C::Separator,
            align("left", "왼쪽 정렬"),
            align("center", "가운데 정렬"),
            align("right", "오른쪽 정렬"),
            align("justify", "양쪽 정렬"),
            align("distribute", "배분 정렬"),
            align("split", "나눔 정렬"),
            C::choice(
                "format:toggle-bullet",
                "글머리표",
                para["headType"] == "Bullet",
            ),
            C::choice(
                "format:toggle-numbering",
                "문단 번호",
                para["headType"] == "Number",
            ),
            C::button("format:line-spacing-decrease", "줄 간격 줄이기"),
            C::field(
                "format:line-spacing",
                "줄 간격 (%)",
                if para["lineSpacingType"] == "Percent" {
                    para["lineSpacing"]
                        .as_f64()
                        .map(|v| v.to_string())
                        .unwrap_or_default()
                } else {
                    String::new()
                },
            ),
            C::button("format:line-spacing-increase", "줄 간격 늘리기"),
            C::Separator,
            C::files("insert:image", "그림", false),
            C::panel("insert:symbols", "문자표", false),
        ];
        if self.cursor.cell.is_none() {
            toolbar.push(C::button("insert.table", "표 3 × 3"));
        }
        let table_actions = || {
            [
                C::button("table:insert-row-above", "위에 행 추가"),
                C::button("table:insert-row-below", "아래에 행 추가"),
                C::button("table:delete-row", "행 삭제"),
                C::button("table:insert-col-left", "왼쪽에 열 추가"),
                C::button("table:insert-col-right", "오른쪽에 열 추가"),
                C::button("table:delete-col", "열 삭제"),
                C::button("table:cell-width-equal", "표 전체 열 너비 같게"),
                C::button("table:cell-height-equal", "표 전체 행 높이 같게"),
            ]
        };
        let in_table = self.selected && self.cursor.cell.is_some();
        if in_table {
            toolbar.push(C::Separator);
            toolbar.extend(table_actions());
        }
        toolbar.extend([
            C::Separator,
            C::panel("edit:find", "찾기", false),
            C::button("edit:find-again", "다음 찾기"),
            C::panel("edit:find-replace", "찾아 바꾸기", false),
            C::Separator,
            C::button("view:zoom-out", "축소"),
            C::button(
                "view:zoom-fit-width",
                format!("너비 맞춤 ({:.0}%)", self.scale * 100.),
            ),
            C::button("view:zoom-in", "확대"),
            C::Separator,
            C::export("hwpx", "HWPX 사본", "hwpx"),
            C::export("pdf", "PDF 내보내기", "pdf"),
        ]);
        let mut view = View {
            toolbar,
            side: vec![
                C::field("page", "쪽", self.page + 1),
                C::button("zoom-out", "축소"),
                C::button(
                    "zoom-reset",
                    format!("너비 맞춤 ({:.0}%)", self.scale * 100.),
                ),
                C::button("zoom-in", "확대"),
                C::section(if self.cursor.cell.is_some() {
                    "표 셀 문단"
                } else {
                    "본문 문단"
                }),
                if self.selected {
                    C::field("paragraph", "내용", self.text()?)
                } else {
                    C::note("본문 또는 표 안을 선택하세요.")
                },
                C::note("선택한 글자 또는 현재 문단에 서식을 적용합니다."),
                C::button("format:align-left", "왼쪽 정렬"),
                C::button("format:align-center", "가운데 정렬"),
                C::button("format:align-right", "오른쪽 정렬"),
                C::button("format:align-justify", "양쪽 정렬"),
                C::field(
                    "size",
                    "크기 (pt)",
                    props["fontSize"].as_f64().unwrap_or(1000.) / 100.,
                ),
                C::field(
                    "text-color",
                    "글자색 (#RRGGBB)",
                    props["textColor"].as_str().unwrap_or(""),
                ),
                C::button("format:red", "빨강"),
                C::button("format:blue", "파랑"),
                C::button("format:black", "검정"),
                C::section("문단 모양"),
                C::field(
                    "indent",
                    "첫 줄 들여쓰기 (+) · 내어쓰기 (−) pt",
                    para["indentRaw"].as_f64().unwrap_or_default() / 200.,
                ),
                C::field(
                    "spacingBefore",
                    "문단 위 (pt)",
                    para["spacingBeforeRaw"].as_f64().unwrap_or_default() / 100.,
                ),
                C::field(
                    "spacingAfter",
                    "문단 아래 (pt)",
                    para["spacingAfterRaw"].as_f64().unwrap_or_default() / 100.,
                ),
                C::section("현재 구역 또는 셀에서 찾기"),
                C::field("find", "찾을 내용", &self.query),
                C::button("edit:find-again", "다음 찾기"),
                C::field("replacement", "바꿀 내용", &self.replacement),
                C::button("replace", "선택 일치 항목 바꾸기"),
                C::button("edit:replace-all", "모두 바꾸기"),
                C::section("삽입"),
                C::field("insert.character", "문자 · 기호", ""),
                C::button("insert.reference", "※"),
                C::button("insert.check", "✓"),
                C::button("insert.circle", "○"),
                C::files("insert:image", "그림 (PNG · JPEG)", false),
                C::field("insert.tableSize", "표 삽입 (행 × 열)", ""),
                C::note("원본을 유지하고 새 HWPX 파일로 저장합니다."),
            ],
            scene,
            status: format!(
                "{} / {}쪽 · {}구역 {}문단 · HWPX",
                self.page + 1,
                count,
                self.cursor.section + 1,
                self.cursor.para + 1
            ),
            ..Default::default()
        };
        if in_table {
            view.side.extend(table_actions());
        }
        if self.selected {
            self.review_controls(&mut view.side);
        }
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worker(run: fn() -> Result<()>) -> Result<()> {
        std::thread::Builder::new()
            .stack_size(16 << 20)
            .spawn(run)?
            .join()
            .unwrap()
    }

    #[test]
    fn hwp_running_text_and_numbering_roundtrip() -> Result<()> {
        worker(|| {
            let mut d = Hancom::load(BLANK)?;
            d.paste("보고서 본문")?;
            let header = |d: &Hancom, h, scope| -> Result<Value> {
                Ok(serde_json::from_str(
                    &d.core.get_header_footer_native(0, h, scope)?,
                )?)
            };
            d.event(Event::Value("running.header".into(), "초안".into()))?;
            d.event(Event::Value("running.header".into(), "서울 보고서".into()))?;
            d.event(Event::Undo)?;
            assert_eq!(header(&d, true, 0)?["text"], "초안");
            d.event(Event::Redo)?;
            d.action("running.odd")?;
            d.event(Event::Value("running.footer".into(), "홀수 쪽".into()))?;
            d.action("running.removeFooter")?;
            assert_eq!(header(&d, false, 2)?["exists"], false);
            d.event(Event::Undo)?;
            d.action("running.number:5")?;
            let saved = Hancom::load(&d.core.export_hwpx_native()?)?;
            assert_eq!(saved.text()?, "보고서 본문");
            assert_eq!(header(&saved, true, 0)?["text"], "서울 보고서");
            assert_eq!(header(&saved, false, 2)?["text"], "홀수 쪽");
            let number: Value =
                serde_json::from_str(&saved.core.get_page_number_position_native(0)?)?;
            assert_eq!(number["position"], 5);
            Ok(())
        })
    }

    #[test]
    fn hwp_notes_and_memos_roundtrip_and_undo() -> Result<()> {
        worker(|| {
            for (id, text) in [("note.foot", "출처"), ("note.end", "참고 자료")] {
                let mut d = Hancom::load(BLANK)?;
                d.paste("보고서")?;
                let rev = d.revision();
                d.event(Event::Value(id.into(), text.into()))?;
                d.event(Event::Undo)?;
                assert_eq!(rev, d.revision());
                d.event(Event::Redo)?;
                let saved = Hancom::load(&d.core.export_hwpx_native()?)?;
                let p = saved.cursor.paragraph(&saved.core).unwrap();
                assert!(
                    p.controls.iter().any(|c| match c {
                        Control::Footnote(f) if id == "note.foot" =>
                            f.paragraphs[0].text.contains(text),
                        Control::Endnote(f) if id == "note.end" =>
                            f.paragraphs[0].text.contains(text),
                        _ => false,
                    }),
                    "{id}"
                );
            }
            let mut d = Hancom::load(BLANK)?;
            d.paste("선택한 글")?;
            assert!(d.review_text("memo.new", "범위 없음").is_err());
            d.select_all()?;
            d.event(Event::Value("memo.new".into(), "질문".into()))?;
            let memos = |d: &Hancom| -> Result<Vec<Value>> {
                Ok(serde_json::from_str(&d.core.get_memo_list_json())?)
            };
            let key = format!("memo.edit:{}", memos(&d)?[0]["id"]);
            d.event(Event::Value(key, "검토 완료".into()))?;
            d.event(Event::Undo)?;
            assert_eq!(memos(&d)?[0]["text"], "질문");
            d.event(Event::Redo)?;
            let mut saved = Hancom::load(&d.core.export_hwpx_native()?)?;
            assert_eq!(saved.text()?, "선택한 글");
            assert_eq!(memos(&saved)?[0]["text"], "검토 완료");
            saved.action("memo.list")?;
            saved.action(&format!("memo.delete:{}", memos(&saved)?[0]["id"]))?;
            assert!(memos(&saved)?.is_empty());
            assert_eq!(saved.text()?, "선택한 글");
            saved.event(Event::Undo)?;
            assert_eq!(memos(&saved)?[0]["text"], "검토 완료");
            Ok(())
        })
    }

    #[test]
    fn korean_ime_history_hwpx_and_pdf() -> Result<()> {
        worker(|| {
            let mut doc = Hancom::load(BLANK)?;
            assert!(!doc.can_replace_source());
            doc.event(Event::Value("input".into(), "서울 보고서".into()))?;
            let typed = doc.revision();
            doc.action("format.bold")?;
            assert_eq!(doc.properties()?["bold"], true);
            doc.event(Event::Undo)?;
            assert_eq!(doc.revision(), typed);
            doc.event(Event::Redo)?;
            doc.event(Event::Value("size".into(), "16".into()))?;
            let dir = tempfile::tempdir()?;
            let path = dir.path().join("보고서.hwpx");
            doc.write(&path, "")?;
            let mut reopened = Hancom::load(&std::fs::read(&path)?)?;
            assert_eq!(reopened.text()?, "서울 보고서");
            assert_eq!(reopened.properties()?["bold"], true);
            assert_eq!(reopened.properties()?["fontSize"], 1600);
            reopened.view(Size {
                w: 820.,
                h: 540.,
                scale: 1.,
            })?;
            assert!(reopened.text_input().is_some());
            let pdf = dir.path().join("보고서.pdf");
            reopened.write(&pdf, "pdf")?;
            assert!(std::fs::read(pdf)?.starts_with(b"%PDF"));
            assert!(reopened.write(&path, "").is_err());
            Ok(())
        })
    }

    #[test]
    fn grapheme_paragraph_and_table_edits() -> Result<()> {
        worker(|| {
            let mut doc = Hancom::load(BLANK)?;
            doc.paste("한글\r\n한")?;
            doc.step(true, true)?;
            assert_eq!(doc.text()?, "");
            doc.step(true, true)?;
            assert_eq!(doc.text()?, "한글");
            let first = doc.revision();
            assert!(doc.table(0, 2).is_err());
            assert!(doc.turn(u32::MAX).is_err());
            assert_eq!(doc.revision(), first);
            doc.table(2, 2)?;
            doc.paste("첫째 칸")?;
            let mut reopened = Hancom::load(&doc.core.export_hwpx_native()?)?;
            reopened.cursor = doc.cursor;
            assert_eq!(reopened.text()?, "첫째 칸");
            doc.event(Event::Undo)?;
            doc.event(Event::Undo)?;
            assert_eq!(doc.revision(), first);
            doc.paste(" 문서")?;
            assert!(!doc.can_redo());
            Ok(())
        })
    }
    #[test]
    fn unicode_range_format_find_and_history() -> Result<()> {
        worker(|| {
            let mut d = Hancom::load(BLANK)?;
            d.paste("앞👩‍💻한끝")?;
            d.navigate("left", false)?;
            d.navigate("left", true)?;
            d.navigate("left", true)?;
            assert_eq!(d.copy(false)?.as_deref(), Some("👩‍💻한"));
            d.action("format.bold")?;
            d.action("format:align-center")?;
            let saved = Hancom::load(&d.core.export_hwpx_native()?)?;
            for i in 0..8 {
                let props: Value =
                    serde_json::from_str(&saved.core.get_char_properties_at_native(0, 0, i)?)?;
                assert_eq!(props["bold"], (1..7).contains(&i));
            }
            let para: Value =
                serde_json::from_str(&saved.core.get_para_properties_at_native(0, 0)?)?;
            assert_eq!(para["alignment"], "center");
            d.action("search")?;
            assert_eq!(d.take_focus().as_deref(), Some("find"));
            d.event(Event::Value("find".into(), "한".into()))?;
            d.event(Event::Value("replacement".into(), "한".into()))?;
            d.action("replace")?;
            assert_eq!(d.text()?, "앞👩‍💻한끝");
            d.history(true)?;
            assert_eq!(d.copy(false)?.as_deref(), Some("한"));
            d.history(false)?;
            assert_eq!(d.text()?, "앞👩‍💻한끝");
            Ok(())
        })
    }

    #[test]
    fn multiline_cut_body_and_cell() -> Result<()> {
        worker(|| {
            for cell in [false, true] {
                let mut d = Hancom::load(BLANK)?;
                if cell {
                    d.table(2, 2)?
                }
                d.paste("가\n나")?;
                d.event(Event::Key(crate::studio::api::Key {
                    key: "a".into(),
                    ctrl: true,
                    shift: false,
                    alt: false,
                }))?;
                assert_eq!(d.copy(true)?.as_deref(), Some("가\n나"));
                assert_eq!(d.text()?, "");
                d.history(true)?;
                assert_eq!(d.copy(false)?.as_deref(), Some("가\n나"));
                d.paste("새 문장")?;
                assert!(!d.can_redo());
                assert_eq!(d.text()?, "새 문장");
            }
            Ok(())
        })
    }

    #[test]
    fn pointer_selection_reuses_page() -> Result<()> {
        worker(|| {
            use crate::studio::api::{Button, Pointer};
            let mut d = Hancom::load(BLANK)?;
            d.paste("가나다라마")?;
            let size = Size {
                w: 850.,
                h: 620.,
                scale: 1.,
            };
            let _ = d.view(size)?;
            let image = d.image.clone().unwrap();
            let rev = d.revision();
            let mut positions = Vec::new();
            for i in [1, 4] {
                d.cursor.offset = i;
                let (_, x, y, h) = d.position()?;
                positions.push([d.paper[0] + x * d.zoom, d.paper[1] + (y + h * 0.5) * d.zoom]);
            }
            for (phase, at) in [
                (Phase::Down, positions[0]),
                (Phase::Move, positions[1]),
                (Phase::Up, positions[1]),
            ] {
                d.event(Event::Pointer(Pointer {
                    phase,
                    button: Button::Left,
                    at,
                    delta: [0.; 2],
                    clicks: 1,
                    ctrl: false,
                    shift: false,
                    alt: false,
                }))?;
            }
            assert_eq!(d.copy(false)?.as_deref(), Some("나다라"));
            d.action("zoom-in")?;
            let _ = d.view(size)?;
            assert!(Arc::ptr_eq(&image, d.image.as_ref().unwrap()));
            assert_eq!(rev, d.revision());
            Ok(())
        })
    }

    #[test]
    fn table_resize_and_picture_roundtrip() -> Result<()> {
        worker(|| {
            let dir = tempfile::tempdir()?;
            let path = dir.path().join("그림.png");
            image::RgbImage::new(24, 12).save(&path)?;
            for cell in [false, true] {
                let mut d = Hancom::load(BLANK)?;
                if cell {
                    d.table(2, 2)?;
                    d.action("row-add")?;
                    d.action("col-add")?;
                    d.event(Event::Value("insert.character".into(), "※".into()))?;
                    d.action("row-delete")?;
                    d.history(true)?;
                    assert_eq!(d.text()?, "※");
                }
                d.event(Event::Files("insert:image".into(), vec![path.clone()]))?;
                let has_picture = |core: &DocumentCore, c: Cursor| {
                    c.paragraph(core)
                        .unwrap()
                        .controls
                        .iter()
                        .any(|v| matches!(v, Control::Picture(_)))
                };
                assert!(has_picture(&d.core, d.cursor));
                d.history(true)?;
                assert!(!has_picture(&d.core, d.cursor));
                d.history(false)?;
                let saved = Hancom::load(&d.core.export_hwpx_native()?)?;
                assert!(has_picture(&saved.core, d.cursor));
                if cell {
                    assert_eq!(d.cursor.paragraph(&saved.core).unwrap().text, "※");
                    let body = Cursor {
                        cell: None,
                        ..d.cursor
                    }
                    .paragraph(&saved.core)
                    .unwrap();
                    let Control::Table(t) = &body.controls[d.cursor.cell.unwrap().0] else {
                        panic!()
                    };
                    assert_eq!((t.row_count, t.col_count), (3, 3));
                }
            }
            Ok(())
        })
    }

    #[test]
    fn contextual_toolbar_and_protected_cells() -> Result<()> {
        worker(|| {
            let mut d = Hancom::load(BLANK)?;
            let size = Size {
                w: 900.,
                h: 650.,
                scale: 1.,
            };
            for cell in [false, true] {
                if cell {
                    d.table(2, 2)?;
                }
                let v = d.view(size)?;
                let mut fields = std::collections::HashSet::new();
                for c in v.toolbar.iter().chain(&v.side) {
                    if let C::Field { id, .. } = c {
                        assert!(fields.insert(id), "duplicate field {id}");
                    }
                }
                let has = |key: &str| {
                    v.toolbar
                        .iter()
                        .any(|c| matches!(c,C::Button{id,..} if id==key))
                };
                assert_eq!(has("insert.table"), !cell);
                for id in [
                    "table:insert-row-above",
                    "table:insert-row-below",
                    "table:insert-col-left",
                    "table:insert-col-right",
                    "table:delete-row",
                    "table:delete-col",
                ] {
                    assert_eq!(has(id), cell);
                }
                assert!(
                    v.toolbar
                        .iter()
                        .any(|c| matches!(c,C::Export{id,ext,..} if id=="hwpx" && ext=="hwpx"))
                );
                for (id, target) in [
                    ("format:text-color", "text-color"),
                    ("insert:symbols", "insert.character"),
                    ("edit:find-replace", "find"),
                ] {
                    assert!(
                        v.toolbar
                            .iter()
                            .any(|c| matches!(c,C::Button{id:key,panel:true,..} if key==id))
                    );
                    d.action(id)?;
                    assert_eq!(d.take_focus().as_deref(), Some(target));
                }
            }
            d.paste("첫 칸")?;
            for id in ["table:insert-row-above", "table:insert-col-left"] {
                d.action(id)?;
                assert_eq!(d.text()?, "");
                d.history(true)?;
                assert_eq!(d.text()?, "첫 칸");
            }
            let c = d.cursor;
            let (a, b, _) = c.cell.unwrap();
            d.core.set_cell_properties_native(
                c.section,
                c.para,
                a,
                b,
                r#"{"cellProtect":true}"#,
            )?;
            let rev = d.revision();
            assert!(d.action("table:delete-row").is_err());
            assert!(d.action("table:cell-width-equal").is_err());
            assert!(d.paste("금지").is_err());
            assert_eq!(d.revision(), rev);
            Ok(())
        })
    }

    #[test]
    fn replace_all_clusters_scope_and_single_undo() -> Result<()> {
        worker(|| {
            for cell in [false, true] {
                let mut d = Hancom::load(BLANK)?;
                if cell {
                    d.table(2, 2)?;
                }
                d.paste("가👩‍💻가\n한가")?;
                let rev = d.revision();
                for query in ["", "👩", "ᄒ"] {
                    d.query = query.into();
                    assert!(d.action("edit:replace-all").is_err());
                }
                d.event(Event::Value("find".into(), "가".into()))?;
                d.replacement = "가\n나".into();
                assert!(d.action("edit:replace-all").is_err());
                assert_eq!(d.revision(), rev);
                d.replacement = "가을".into();
                d.action("edit:replace-all")?;
                d.select_all()?;
                assert_eq!(d.selected_text()?.as_deref(), Some("가을👩‍💻가을\n한가을"));
                d.history(true)?;
                assert_eq!(d.revision(), rev);
                assert_eq!(d.selected_text()?.as_deref(), Some("가"));
                d.history(false)?;
                d.select_all()?;
                assert_eq!(d.selected_text()?.as_deref(), Some("가을👩‍💻가을\n한가을"));
            }
            Ok(())
        })
    }

    #[test]
    fn toolbar_format_list_and_hwpx_copy() -> Result<()> {
        worker(|| {
            let mut d = Hancom::load(BLANK)?;
            d.paste("한글 목록")?;
            let value = |id: &str, text: &str| Event::Value(id.into(), text.into());
            let rev = d.revision();
            assert!(d.event(value("text-color", "#abc")).is_err());
            assert!(d.event(value("toolbar-size", "NaN")).is_err());
            assert!(d.event(value("format:line-spacing", "501")).is_err());
            assert_eq!(d.revision(), rev);
            d.event(value("font-family", "바탕"))?;
            d.event(value("toolbar-size", "13"))?;
            d.action("format:font-size-increase")?;
            d.event(value("text-color", "#123456"))?;
            d.event(value("format:line-spacing", "180"))?;
            d.action("format:line-spacing-increase")?;
            assert_eq!(d.para_properties()?["lineSpacing"], 190.0);
            d.action("format:line-spacing-decrease")?;
            d.event(value("indent", "-10"))?;
            assert_eq!(d.para_properties()?["indentRaw"], -2000);
            d.action("format:toggle-numbering")?;
            assert_eq!(d.para_properties()?["headType"], "Number");
            d.action("format:toggle-bullet")?;
            let dir = tempfile::tempdir()?;
            let path = dir.path().join("copy.hwpx");
            d.write(&path, "hwpx")?;
            assert!(d.write(&path, "hwpx").is_err());
            let mut saved = Hancom::load(&std::fs::read(path)?)?;
            let props = saved.properties()?;
            assert_eq!(props["fontSize"], 1400);
            assert_eq!(props["textColor"], "#123456");
            assert_eq!(saved.para_properties()?["lineSpacing"], 180.0);
            assert_eq!(saved.para_properties()?["headType"], "Bullet");
            saved.action("format:toggle-bullet")?;
            assert_eq!(saved.para_properties()?["headType"], "None");
            d.history(true)?;
            assert_eq!(d.para_properties()?["headType"], "Number");
            Ok(())
        })
    }
}

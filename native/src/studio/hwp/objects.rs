use super::*;
use rhwp::model::table::Table;

impl Hancom {
    pub(super) fn current_table(&self, control: usize) -> Result<&Table> {
        let c = self.cursor;
        let body = Cursor { cell: None, ..c }
            .paragraph(&self.core)
            .context("문단이 없습니다.")?;
        match body.controls.get(control) {
            Some(Control::Table(t)) => Ok(t),
            _ => bail!("표 안을 선택하세요."),
        }
    }

    pub(super) fn equalize(&mut self, width: bool) -> Result<()> {
        use rhwp::model::table::CellSizeAxis;
        let c = self.cursor;
        let (a, b, z) = c.cell.context("표 안을 선택하세요.")?;
        let t = self.current_table(a)?;
        ensure!(
            t.row_count > 0
                && t.col_count > 0
                && t.cells.len() <= 16384
                && !t.cells.iter().any(|cell| cell.cell_protect()),
            "표 크기와 셀 보호 설정을 확인하세요."
        );
        let block = (0, 0, t.row_count - 1, t.col_count - 1);
        let axis = if width {
            CellSizeAxis::Width
        } else {
            CellSizeAxis::Height
        };
        self.edit(|this| {
            let result: Value = serde_json::from_str(
                &this
                    .core
                    .equalize_table_cell_sizes_native(c.section, c.para, a, block, axis)?,
            )?;
            ensure!(result["changed"] == true, "이미 같은 크기입니다.");
            let new = usize::try_from(
                result["cellMap"][b]
                    .as_u64()
                    .context("변경된 셀을 찾을 수 없습니다.")?,
            )?;
            this.cursor.cell = Some((a, new, z));
            if let Some(anchor) = &mut this.anchor
                && let Some((_, cell, _)) = &mut anchor.cell
            {
                *cell = new;
            }
            Ok(())
        })
    }

    pub(super) fn resize_table(&mut self, row: bool, after: bool, delete: bool) -> Result<()> {
        let Cursor {
            section: s,
            para: p,
            cell,
            ..
        } = self.cursor;
        let (a, b, _) = cell.context("표 안을 선택하세요.")?;
        let t = self.current_table(a)?;
        let c = t.cells.get(b).context("셀이 없습니다.")?;
        let (mut r, mut col) = (c.row, c.col);
        let count = if row { t.row_count } else { t.col_count };
        ensure!(
            if delete {
                count > 1
            } else {
                count < 1024
                    && t.cells.len() + usize::from(if row { t.col_count } else { t.row_count })
                        <= 16384
            },
            "표 크기를 확인하세요."
        );
        let mut index = if row { r } else { col };
        if after {
            let span = if row { c.row_span } else { c.col_span };
            index = index
                .checked_add(span.saturating_sub(1))
                .context("표 범위를 확인하세요.")?;
        }
        ensure!(index < count, "표 범위를 확인하세요.");
        if delete {
            ensure!(
                !t.cells.iter().any(|cell| {
                    let (start, span) = if row {
                        (cell.row, cell.row_span)
                    } else {
                        (cell.col, cell.col_span)
                    };
                    cell.cell_protect() && start <= index && index - start < span
                }),
                "보호된 셀이 있습니다."
            );
        }
        self.edit(|this| {
            match (row, delete) {
                (true, true) => this.core.delete_table_row_native(s, p, a, index)?,
                (false, true) => this.core.delete_table_column_native(s, p, a, index)?,
                (true, false) => this.core.insert_table_row_native(s, p, a, index, after)?,
                (false, false) => this
                    .core
                    .insert_table_column_native(s, p, a, index, after)?,
            };
            let t = this.current_table(a)?;
            let target = if delete {
                index.min(count - 2)
            } else {
                index + u16::from(after)
            };
            if row {
                r = target
            } else {
                col = target
            }
            let cell = t
                .cells
                .iter()
                .position(|c| {
                    c.row <= r && r - c.row < c.row_span && c.col <= col && col - c.col < c.col_span
                })
                .context("변경된 셀을 찾을 수 없습니다.")?;
            this.cursor.cell = Some((a, cell, 0));
            this.cursor.offset = 0;
            this.anchor = None;
            Ok(())
        })
    }

    pub(super) fn picture(&mut self, path: &Path) -> Result<()> {
        let bytes = crate::document::read(path, 16 << 20)?;
        let format = image::guess_format(&bytes)?;
        let ext = match format {
            image::ImageFormat::Png => "png",
            image::ImageFormat::Jpeg => "jpg",
            _ => bail!("PNG 또는 JPEG 파일을 선택하세요."),
        };
        let reader = image::ImageReader::with_format(std::io::Cursor::new(&bytes), format);
        let (w, h) = reader.into_dimensions()?;
        ensure!(
            w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 16_000_000,
            "그림 크기를 확인하세요."
        );
        image::load_from_memory_with_format(&bytes, format)?;
        let c = self.cursor;
        // 7200 HWP units per inch at 96 dpi. Preserve aspect ratio.
        let max = if c.cell.is_some() { 9000. } else { 36000. };
        let scale = (max / w.max(h) as f64).min(75.);
        let width = (w as f64 * scale).round().max(1.) as u32;
        let height = (h as f64 * scale).round().max(1.) as u32;
        self.edit(|this| {
            let insert = if c.cell.is_some() {
                DocumentCore::insert_picture_in_cell_native
            } else {
                DocumentCore::insert_picture_native
            };
            insert(
                &mut this.core,
                c.section,
                c.para,
                c.offset,
                c.cell.as_slice(),
                &bytes,
                width,
                height,
                w,
                h,
                ext,
                "",
                None,
                None,
            )?;
            this.anchor = None;
            Ok(())
        })
    }
}

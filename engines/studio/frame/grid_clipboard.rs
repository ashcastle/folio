//! Clipboard checks for the embedded spreadsheet. The UI, range.move and
//! insert-copied-cells all pass through the same engine transaction.
use crate::{EngineError, Result, Session};
use gridcraft_core::RangeRef;
use gridcraft_model::{Sheet, Workbook};

/// Only a legacy array has a fixed extent. Dynamic arrays may legitimately
/// spill a different distance after a move. A blocked array has no displayed
/// children; allow moving the cell that blocks its expansion.
fn partial_array(sheet: &Sheet, area: RangeRef, moving: Option<RangeRef>) -> bool {
    let split = |anchor, bounds: RangeRef| {
        bounds.start == anchor
            && bounds.intersects(&area)
            && !area.contains_range(&bounds)
            && !moving.is_some_and(|whole| whole.contains_range(&bounds))
    };
    // Query the sparse store inside this cut. Do not scan a million-row sheet
    // for a single-cell operation. The anchor might lie outside the selection.
    if sheet.cells.iter_range(area).any(|(at, cell)| {
        cell.formula
            .as_ref()
            .and_then(|f| f.array)
            .is_some_and(|bounds| split(at, bounds))
    }) {
        return true;
    }
    sheet.spill_ranges.keys().any(|&at| {
        sheet
            .cell(at)
            .and_then(|c| c.formula.as_ref())
            .and_then(|f| f.array)
            .is_some_and(|bounds| split(at, bounds))
    })
}

pub(crate) fn check_move(
    wb: &Workbook,
    from: usize,
    source: RangeRef,
    destination: Option<(usize, RangeRef)>,
) -> Result<()> {
    let sheet = wb
        .sheet(from)
        .ok_or_else(|| EngineError::Other("잘라낸 시트를 찾을 수 없습니다.".into()))?;
    if partial_array(sheet, source, None) {
        return Err(EngineError::Other(
            "배열 수식은 전체 범위를 선택해야 이동할 수 있습니다.".into(),
        ));
    }
    if let Some((to, area)) = destination {
        let target = wb
            .sheet(to)
            .ok_or_else(|| EngineError::Other("붙여넣을 시트를 찾을 수 없습니다.".into()))?;
        // A complete array can overlap its own old location. In particular,
        // do not disturb unrelated empty cells used to clear an obstruction.
        if partial_array(target, area, (from == to).then_some(source))
            && (sheet.cells.iter_range(source).any(|(_, c)| c.has_content())
                || sheet.cell_pictures.keys().any(|p| source.contains(*p))
                || target
                    .cells
                    .iter_range(area)
                    .any(|(_, c)| c.formula.as_ref().is_some_and(|f| f.array.is_some())))
        {
            return Err(EngineError::Other(
                "배열 수식의 일부에 붙여넣을 수 없습니다. 다른 위치를 선택하세요.".into(),
            ));
        }
    }
    Ok(())
}

impl Session {
    /// Explicit Paste may use a snapshot after its source closed. Enter must
    /// simply move to the next cell in that case.
    pub fn folio_copy_active(&self) -> bool {
        self.clipboard
            .as_ref()
            .is_some_and(|c| self.document_index(c.doc_uid).is_some())
    }

    /// Stop advertising stale copied cells after an edit, undo or redo.
    /// Only inspect changed cells, and preserve copies of unrelated ranges.
    pub(crate) fn folio_check_copy(&mut self, uid: u64, before: &Workbook) {
        let Some(clip) = self.clipboard.as_ref().filter(|c| c.doc_uid == uid) else {
            return;
        };
        let Some(doc) = self.documents().iter().find(|d| d.uid == uid) else {
            return;
        };
        // Use the identity in the clipboard snapshot on both sides of the edit.
        let (Some(old), Some(current)) = (
            clip.live_sheet(before).and_then(|index| before.sheet(index)),
            clip.live_sheet(&doc.wb).and_then(|index| doc.wb.sheet(index)),
        )
        else {
            self.clipboard = None;
            return;
        };
        if std::ptr::eq(old, current) {
            return;
        }
        let covers = |at| {
            if clip.areas.is_empty() {
                clip.range.contains(at)
            } else {
                clip.areas.iter().any(|r| r.contains(at))
            }
        };
        // Replacing a cell picture can leave the cell value at #VALUE!. The same
        // applies to a note on a blank cell. Both live outside the cell store.
        let pictures_changed = || {
            old.cell_pictures.iter().any(|(at, picture)| {
                covers(*at)
                    && current.cell_pictures.get(at).is_none_or(|p| !std::sync::Arc::ptr_eq(picture, p))
            }) || current.cell_pictures.keys().any(|at| covers(*at) && !old.cell_pictures.contains_key(at))
        };
        let notes_changed = || {
            old.comments.iter().any(|(at, note)| covers(*at) && current.comments.get(at) != Some(note))
                || current.comments.keys().any(|at| covers(*at) && !old.comments.contains_key(at))
        };
        if old.cells.diff(&current.cells).into_iter().any(covers) || pictures_changed() || notes_changed() {
            self.clipboard = None;
        }
    }
}

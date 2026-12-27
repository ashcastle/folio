import * as XLSX from 'xlsx';
import { canonicalFormula, type Axis, type Rect, type SheetEdits, type WorkbookEdits } from './xlsx-coordinates';
import { invalid } from './xlsx-parts';

type Json = Record<string, any>;
export const stable = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
export const eq = (a: unknown, b: unknown) => a === b || stable(a) === stable(b);

function projectIndices(items: Json, grid: SheetEdits, axis: Axis) {
  if (!grid.steps(axis).length) return items;
  const result: Json = {};
  for (const [key, value] of Object.entries(items)) {
    const index = grid.index(axis, Number(key));
    if (index !== null) result[index] = value;
  }
  return result;
}

// Reindex the immutable import snapshot just like the original XML. Comparing
// the original and final cells at the same address would discard every moved
// cell's rich text, extension data and non-editable style components.
export function projectSheetBaseline(before: Json, grid: SheetEdits) {
  if (!grid.changed) return {...before,cells:{...before.cells}};
  const cells: Json = {};
  for (const [address, prior] of Object.entries(before.cells)) {
    const next = grid.cell(XLSX.utils.decode_cell(address));
    if (next) cells[XLSX.utils.encode_cell(next)] = prior;
  }
  return {cells, rows: projectIndices(before.rows, grid, 'row'), columns: projectIndices(before.columns, grid, 'col')};
}

function ranges(items: Rect[]) {
  return items.map(r => [r.startRow, r.startColumn, r.endRow, r.endColumn]).sort();
}
function projectRanges(items: Rect[], grid: SheetEdits) {
  return items.map(r => grid.rect(r)).filter((r): r is Rect => !!r);
}
function projectFreeze(before: Json, grid: SheetEdits) {
  const next = {...before};
  for (const edit of grid.edits) {
    const start = edit.axis === 'row' ? 'startRow' : 'startColumn', split = edit.axis === 'row' ? 'ySplit' : 'xSplit';
    if (edit.at >= next[start] || !next[split]) continue;
    const delta = edit.kind === 'insert' ? edit.count : -Math.min(edit.count,next[start]-edit.at);
    next[start] = Math.max(1,next[start]+delta);
    next[split] = Math.max(1,next[split]+delta);
  }
  return next;
}
export function checkStructure(before: Json, now: Json, changes?: WorkbookEdits) {
  if (changes) {
    const sheets = before.sheets.map((sheet: Json, i: number) => {
      const grid = changes.sheets.get(sheet.id)!, actual = now.sheets[i];
      if (!grid.changed || !actual) return sheet;
      const projected = {...sheet};
      for (const edit of grid.edits) projected[edit.axis === 'col' ? 'columnCount' : 'rowCount'] += edit.kind === 'insert' ? edit.count : -edit.count;
      // Only the UI plugin moves the freeze line. A headless workbook may
      // retain the original view. Neither path permits an unrelated setting.
      if (sheet.freeze && !eq(sheet.freeze,actual.freeze)) projected.freeze = projectFreeze(sheet.freeze,grid);
      const merges = projectRanges(sheet.mergeData, grid).filter(r => r.startRow !== r.endRow || r.startColumn !== r.endColumn);
      if (!eq(ranges(merges), ranges(actual.mergeData))) invalid('병합 범위를 확인하지 못했습니다.');
      projected.mergeData = actual.mergeData;
      return projected;
    });
    before = {...before, sheets};
  }
  if (!eq(now, before)) invalid('행·열·시트 구조, 병합 또는 문서 설정이 변경되었습니다.');
}

function formulaMatches(before: string, now: string, changes?: WorkbookEdits, grid?: SheetEdits) {
  if (before === now) return true;
  if (typeof before !== 'string' || typeof now !== 'string') return false;
  const final = canonicalFormula(now);
  return final === canonicalFormula(before) || (!!changes && final === canonicalFormula(changes.formula(before, grid)));
}

// Insert Above/Left can copy a neighbour's validation to the inserted band.
// Keep the original Excel rule attached to its source cells. Never accept
// extra positions that belonged to some other original row or column.
function inheritedEdges(expected: Rect[], actual: Rect[], grid: SheetEdits) {
  if (expected.length !== actual.length) return false;
  return expected.every((a, i) => {
    const b = actual[i];
    if (b.startRow > a.startRow || b.endRow < a.endRow || b.startColumn > a.startColumn || b.endColumn < a.endColumn) return false;
    for (let r=b.startRow; r<a.startRow; r++) if (!grid.inserted('row',r)) return false;
    for (let r=a.endRow+1; r<=b.endRow; r++) if (!grid.inserted('row',r)) return false;
    for (let c=b.startColumn; c<a.startColumn; c++) if (!grid.inserted('col',c)) return false;
    for (let c=a.endColumn+1; c<=b.endColumn; c++) if (!grid.inserted('col',c)) return false;
    return true;
  });
}
function ruleMatches(old: Json, now: Json, grid?: SheetEdits, changes?: WorkbookEdits) {
  const {ranges: a, formula1: f1 = '', formula2: f2 = '', ...prior} = old;
  const mapped = grid && old.uid && grid.growth.length
    ? a.map((rect:Rect)=>grid.extended(rect)).filter(Boolean)
    : grid ? projectRanges(a,grid) : a;
  if (!now) return !mapped.length;
  const {ranges: b, formula1: g1 = '', formula2: g2 = '', ...current} = now;
  if (!eq(ranges(a),ranges(b)) && !eq(ranges(mapped), ranges(b)) && !(grid && inheritedEdges(mapped,b,grid))) return false;
  if (!formulaMatches(f1, g1, changes, grid) || !formulaMatches(f2, g2, changes, grid)) return false;
  if (prior.rule?.subType === 'formula' && current.rule?.subType === 'formula' &&
      formulaMatches(prior.rule.value, current.rule.value, changes, grid)) prior.rule = {...prior.rule, value: current.rule.value};
  return eq(prior, current);
}

function filterMatches(old: Json, now: Json, grid?: SheetEdits) {
  if (eq(old,now)) return true;
  if (!old || !grid) return false;
  const ref = grid.rect(old.ref);
  if (!ref) return !now;
  if (!now) return grid.index('row',old.ref.startRow) === null;
  const filterColumns = old.filterColumns.flatMap((column: Json) => {
    const colId = grid.index('col',column.colId);
    return colId === null ? [] : [{...column, colId}];
  });
  return eq({...old, ref, filterColumns}, now);
}

// Some Univer services recompute refs (filter/validation), while others keep
// originals (e.g. conditional formatting). Only accept those two representations
// of the SAME rule. The source XML, including unsupported subtypes, is remapped
// once. A manual replacement of a rule must never be silently discarded.
export function checkResources(before: Json, now: Json, changes?: WorkbookEdits) {
  if (eq(before,now)) return;
  const fail = () => invalid('필터·이름 정의·유효성·조건부 서식 구조가 변경되었습니다.');
  for (const name of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const a = before[name] ?? {}, b = now[name] ?? {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (eq(a[id], b[id])) continue;
      const grid = changes?.sheets.get(id);
      if (name === 'SHEET_DEFINED_NAME_PLUGIN') {
        if (!a[id] || !b[id]) fail();
        const {formulaOrRefString: old, ...prior} = a[id], {formulaOrRefString: current, ...next} = b[id];
        if (!eq(prior, next) || !formulaMatches(old, current, changes, changes?.sheets.get(prior.localSheetId))) fail();
      } else if (name === 'SHEET_FILTER_PLUGIN') {
        if (!filterMatches(a[id], b[id], grid)) fail();
      } else if (name === 'SHEET_CONDITIONAL_FORMATTING_PLUGIN' || name === 'SHEET_DATA_VALIDATION_PLUGIN') {
        const key = name === 'SHEET_CONDITIONAL_FORMATTING_PLUGIN' ? 'cfId' : 'uid';
        const entries = new Map<string, Json>((b[id] ?? []).map((rule: Json) => [rule[key],rule]));
        for (const old of a[id] ?? []) {
          if (!ruleMatches(old, entries.get(old[key])!, grid, changes)) fail();
          entries.delete(old[key]);
        }
        if (entries.size) fail();
      } else fail();
    }
  }
}

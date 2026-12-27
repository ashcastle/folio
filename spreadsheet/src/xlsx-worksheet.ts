import * as XLSX from 'xlsx';
import { canonicalFormula, copyFormula, readRange, shiftBoundary, type SheetEdits, type WorkbookEdits } from './xlsx-coordinates';
import { child, children, descendants, invalid } from './xlsx-parts';

type Json = Record<string,any>;
const encode = (range: XLSX.Range) => XLSX.utils.encode_range(range);
const cellName = (p: XLSX.CellAddress) => XLSX.utils.encode_cell(p);

export function projectFilter(filter: Element, grid: SheetEdits) {
  const ref = filter.getAttribute('ref');
  if (!ref) return;
  const before = readRange(ref), after = grid.range(before);
  if (!after) { filter.remove(); return; }
  filter.setAttribute('ref', encode(after));
  for (const column of children(filter, 'filterColumn')) {
    const old = before.s.c + Number(column.getAttribute('colId')), index = grid.index('col', old);
    if (index === null) column.remove();
    else column.setAttribute('colId', String(index - after.s.c));
  }
}

export function projectSorts(root: Element, grid: SheetEdits) {
  for (const sort of descendants(root, 'sortState')) {
    for (const entry of [sort,...children(sort,'sortCondition')]) {
      const old = entry.getAttribute('ref');
      if (!old) continue;
      const ref = grid.ref(old);
      if (ref) entry.setAttribute('ref',ref);
      else entry.remove();
    }
    if (!children(sort, 'sortCondition').length) sort.remove();
  }
}

function projectColumns(root: Element, grid: SheetEdits) {
  if (!grid.cols.length) return;
  for (const cols of children(root,'cols')) {
    for (const col of children(cols,'col')) {
      // One XML record may style a whole band. Split it at inserted columns,
      // whose own width/style comes from the editor rather than a neighbour.
      const pieces = grid.survivors('col',Number(col.getAttribute('min'))-1,Number(col.getAttribute('max'))-1);
      for (const [start,end] of pieces) {
        if (start >= 16384) continue;
        const segment = col.cloneNode(true) as Element;
        segment.setAttribute('min',String(start+1));
        segment.setAttribute('max',String(Math.min(end+1,16384)));
        cols.insertBefore(segment,col);
      }
      col.remove();
    }
    if (!cols.children.length) cols.remove();
  }
}

export function updateFrozenPane(root: Element, freeze: Json) {
  const views = child(root,'sheetViews'), view = views && child(views,'sheetView');
  const pane = view && child(view,'pane');
  if (!pane || !['frozen','frozenSplit'].includes(pane.getAttribute('state') ?? '')) invalid('고정된 창의 위치를 확인하지 못했습니다.');
  const old = readRange(pane.getAttribute('topLeftCell') ?? 'A1').s;
  if (freeze.xSplit > 0) pane.setAttribute('xSplit',String(freeze.xSplit));
  if (freeze.ySplit > 0) pane.setAttribute('ySplit',String(freeze.ySplit));
  pane.setAttribute('topLeftCell',cellName({
    r: freeze.ySplit > 0 ? freeze.startRow : old.r,
    c: freeze.xSplit > 0 ? freeze.startColumn : old.c,
  }));
}

function projectSelections(root: Element, grid: SheetEdits) {
  for (const view of descendants(root,'sheetView')) {
    for (const selection of children(view, 'selection')) {
      const active = selection.getAttribute('activeCell');
      if (active) {
        const pos = readRange(active).s;
        for (const step of grid.rows) pos.r = shiftBoundary(pos.r,step);
        for (const step of grid.cols) pos.c = shiftBoundary(pos.c,step);
        selection.setAttribute('activeCell',cellName({r: Math.min(pos.r,1048575),c: Math.min(pos.c,16383)}));
      }
      const sqref = selection.getAttribute('sqref');
      if (!sqref) continue;
      const result = projectList(sqref,grid);
      selection.setAttribute('sqref',result || selection.getAttribute('activeCell') || 'A1');
      if (Number(selection.getAttribute('activeCellId')) >= result.split(/\s+/).length) selection.removeAttribute('activeCellId');
    }
  }
}

function projectList(value: string, grid: SheetEdits, validation=false) {
  return value.trim().split(/\s+/).filter(Boolean).map(ref => validation ? grid.validationRef(ref) : grid.ref(ref)).filter(Boolean).join(' ');
}
function countChildren(root: Element, name: string) {
  const count = children(root,name).length;
  if (!count) root.remove();
  else root.setAttribute('count', String(count));
}
function projectSheetRanges(root: Element, grid: SheetEdits) {
  const merges = child(root,'mergeCells');
  if (merges) {
    for (const merge of children(merges,'mergeCell')) {
      const ref = grid.ref(merge.getAttribute('ref') ?? '');
      if (ref?.includes(':')) merge.setAttribute('ref',ref);
      else merge.remove();
    }
    countChildren(merges, 'mergeCell');
  }
  for (const filter of descendants(root,'autoFilter')) projectFilter(filter,grid);
  projectSorts(root, grid);
  for (const tag of ['conditionalFormatting','dataValidation','protectedRange','ignoredError','smartTags','smartTag','cellWatch','hyperlink']) {
    for (const entry of descendants(root,tag)) {
      // The x14 extension stores sqref in a child instead of an attribute.
      const sqref = child(entry,'sqref'), key = entry.hasAttribute('sqref') ? 'sqref' : (tag === 'cellWatch' ? 'r' : 'ref');
      const old = sqref?.textContent ?? entry.getAttribute(key);
      if (!old) continue;
      const value = projectList(old,grid,tag==='dataValidation');
      if (!value) entry.remove();
      else if (sqref) sqref.textContent = value;
      else entry.setAttribute(key,value);
    }
  }
  for (const entry of descendants(root,'dataValidations')) countChildren(entry,'dataValidation');
  for (const tag of ['hyperlinks','protectedRanges','ignoredErrors','cellWatches','conditionalFormattings']) {
    for (const entry of descendants(root,tag)) if (!entry.children.length) entry.remove();
  }
  for (const tag of ['rowBreaks','colBreaks']) {
    for (const group of descendants(root,tag)) {
      for (const brk of children(group,'brk')) {
        const id = Number(brk.getAttribute('id'));
        if (!id) continue;
        const index = grid.index(tag === 'rowBreaks' ? 'row' : 'col',id-1);
        if (index === null) brk.remove();
        else brk.setAttribute('id',String(index+1));
      }
      countChildren(group,'brk');
      group.setAttribute('manualBreakCount',String(children(group,'brk').filter(b => b.getAttribute('man')==='1').length));
    }
  }
  projectSelections(root,grid);
  projectColumns(root,grid);
}

type Master = {base: XLSX.CellAddress; formula: string};
function sharedMasters(data: Element, grid: SheetEdits) {
  const masters = new Map<string, Master>();
  for (const formula of descendants(data, 'f')) {
    if (grid.changed && ['array','dataTable'].includes(formula.getAttribute('t') ?? '') && formula.hasAttribute('ref')) {
      // Inspect the original block before deleting its master cell or row.
      const range = readRange(formula.getAttribute('ref')!), result = grid.range(range);
      if (result && !grid.intact(range,result)) invalid('배열 수식의 일부만 이동할 수 없습니다.');
    }
    if (formula.getAttribute('t') !== 'shared' || !formula.textContent) continue;
    const base = readRange(formula.parentElement?.getAttribute('r') ?? '').s;
    masters.set(formula.getAttribute('si') ?? '', {base,formula: formula.textContent});
  }
  return masters;
}
function projectCellFormula(formula: Element, old: XLSX.CellAddress, grid: SheetEdits, changes: WorkbookEdits, masters: Map<string,Master>) {
  const type = formula.getAttribute('t');
  let source = formula.textContent ?? '';
  if (type === 'shared') {
    // The shared master can be in a deleted row. Materialise surviving members
    // from its *original* coordinates before applying the edit sequence.
    const master = masters.get(formula.getAttribute('si') ?? '');
    if (!master) invalid('공유 수식의 원본을 찾지 못했습니다.');
    source = copyFormula(master.formula, old.r - master.base.r, old.c - master.base.c);
    for (const key of ['t','si','ref']) formula.removeAttribute(key);
  } else if (formula.hasAttribute('ref')) {
    const range = grid.ref(formula.getAttribute('ref')!);
    if (!range) invalid('배열 수식 범위를 확인하지 못했습니다.');
    formula.setAttribute('ref', range);
  }
  for (const key of ['r1','r2']) {
    const input = formula.getAttribute(key);
    if (!input) continue;
    const next = grid.ref(input);
    if (!next) invalid('데이터 표의 입력 셀이 삭제되었습니다.');
    formula.setAttribute(key,next);
  }
  const updated = changes.formula(source, grid, old);
  if (source !== updated || type === 'shared') formula.textContent = updated;
  return source !== updated || type === 'shared';
}

// Reconcile the engine's automatic rewrite with the XML's original formula.
// Limit this normalization to unchanged or exactly projected formulas. A new
// formula typed after the edit already uses final coordinates.
function reconcileFormula(formula: Element, prior: Json, now: Json) {
  if (!prior?.value.f || !now?.value.f) return;
  const mapped = '=' + (formula.textContent ?? '');
  const auto = prior.value.f === now.value.f || canonicalFormula(mapped) === canonicalFormula(now.value.f);
  if (!auto) return;
  const ref = formula.getAttribute('ref');
  if (mapped.includes('#REF!') && prior.value.f.includes('[') && !prior.value.f.includes('#REF!')) {
    // A deleted table operand must never keep a number from the old column
    // (or from a neighbouring one). Excel will recalculate the new formula.
    const cell = formula.parentElement!;
    child(cell,'v')?.remove();
    cell.removeAttribute('t');
    now.value = {...prior.value};
  }
  // Some loaded formula types (structured references and external links) do
  // not calculate in Univer. Don't replace Excel's value with its engine error.
  if ((/\[|_xlfn\./i.test(mapped) && /^#(?:NAME\?|VALUE!|REF!|N\/A|ERROR!|CALC!)/.test(String(now.value.v))) ||
      formula.getAttribute('t') === 'array' || formula.getAttribute('t') === 'dataTable') {
    now.value = {...prior.value};
  }
  prior.value = {...prior.value, f: mapped, ...(ref ? {ref} : {})};
  now.value = {...now.value, f: mapped, ...(ref ? {ref} : {})};
}

export function projectWorksheet(root: Element, data: Element, grid: SheetEdits, changes: WorkbookEdits, baseline: Json, current: Json) {
  let changed = grid.changed;
  const masters = sharedMasters(data,grid);
  if (grid.changed) projectSheetRanges(root,grid);
  else if (grid.growth.some(g=>g.validation.length)) {
    for (const rule of descendants(root,'dataValidation')) {
      const ref=rule.getAttribute('sqref');
      if (ref) rule.setAttribute('sqref',projectList(ref,grid,true));
    }
    changed=true;
  }
  for (const row of children(data,'row')) {
    const index = Number(row.getAttribute('r')) - 1;
    if (!Number.isInteger(index) || index < 0) invalid('원본 행 번호를 확인하지 못했습니다.');
    const next = grid.index('row', index);
    if (next === null) { row.remove(); continue; }
    if (grid.changed) {
      row.setAttribute('r',String(next+1));
      if (grid.cols.length) row.removeAttribute('spans');
    }
    for (const cell of children(row,'c')) {
      const old = readRange(cell.getAttribute('r') ?? '').s, pos = grid.cell(old);
      if (!pos) { cell.remove(); continue; }
      const name = cellName(pos);
      if (grid.changed) cell.setAttribute('r',name);
      const formula = child(cell,'f');
      if (!formula) continue;
      if (projectCellFormula(formula,old,grid,changes,masters)) changed = true;
      if (baseline.cells[name]) {
        // Copy just the entries that need reconciliation, never mutate the
        // persisted baseline used for Undo or the next Save.
        const prior = {...baseline.cells[name]};
        baseline.cells[name] = prior;
        reconcileFormula(formula,prior,current.cells[name]);
      }
    }
  }
  for (const tag of ['formula','formula1','formula2','f']) for (const formula of descendants(root,tag)) {
    if (tag === 'f' && formula.parentElement?.localName === 'c') continue;
    if (!formula.childElementCount && formula.textContent) {
      const value = changes.formula(formula.textContent, grid);
      if (value !== formula.textContent) { formula.textContent = value; changed = true; }
    }
  }
  // projectPackageLinks checks the associated relationship before
  // moving a location. External workbooks can use the same sheet name.
  return changed;
}

import * as XLSX from 'xlsx';
import { inRange, type SheetEdits, type WorkbookEdits } from './xlsx-coordinates';
import { child, children, descendants } from './xlsx-parts';

type Json = Record<string,any>;
const width = (range: XLSX.Range) => range.e.c - range.s.c + 1;
const length = (range: XLSX.Range) => width(range) * (range.e.r - range.s.r + 1);
const at = (range: XLSX.Range, i: number) => ({r:range.s.r+Math.floor(i/width(range)), c:range.s.c+i%width(range)});
const create = (parent: Element, name: string) =>
  parent.ownerDocument.createElementNS(parent.namespaceURI,parent.prefix ? parent.prefix + ':' + name : name);

function pointMap(before: XLSX.Range, after: XLSX.Range, grid: SheetEdits, i: number) {
  const p = grid.cell(at(before,i));
  return p && inRange(p,after) ? (p.r-after.s.r)*width(after) + p.c-after.s.c : null;
}
function refreshCache(cache: Element, before: XLSX.Range, after: XLSX.Range, grid: SheetEdits, cells: Json, previous: Json) {
  // Empty points are gaps; ptCount includes them, while c:pt indices remain
  // sparse. Re-use surviving pt elements (including per-point format codes).
  const size = length(after), numeric = cache.localName === 'numCache';
  const points = new Map<number, Element>();
  let modified = length(before) !== size;
  for (const point of children(cache,'pt')) {
    const old = Number(point.getAttribute('idx')), index = pointMap(before,after,grid,old);
    if (index !== old) modified = true;
    if (index !== null) points.set(index,point);
  }
  for (let i=0; !modified && i<size; i++) {
    const old = previous[XLSX.utils.encode_cell(at(before,i))]?.value;
    const next = cells[XLSX.utils.encode_cell(at(after,i))]?.value;
    modified = old?.v !== next?.v || pointMap(before,after,grid,i) !== i;
  }
  if (!modified) return false;
  for (const point of children(cache,'pt')) point.remove();
  const ext = child(cache,'extLst') ?? null, count = child(cache,'ptCount') ?? create(cache,'ptCount');
  count.setAttribute('val',String(size));
  if (!count.parentNode) cache.insertBefore(count,ext);
  for (let i=0; i<size; i++) {
    const pos = at(after,i);
    const entry = cells[XLSX.utils.encode_cell(pos)]?.value;
    let value = entry?.v;
    const existing = points.get(i);
    // A date or a formatted number in a string cache is often *not* its raw
    // cell value. Keep the original label and its format if it merely moved.
    if (existing && !numeric) {
      const old = at(before,Number(existing.getAttribute('idx')));
      if (value === previous[XLSX.utils.encode_cell(old)]?.value?.v) {
        existing.setAttribute('idx',String(i));
        cache.insertBefore(existing,ext);
        continue;
      }
    }
    if (entry?.f && existing && (value == null || /^#/.test(String(value)))) value = child(existing,'v')?.textContent;
    if (value == null || value === '') continue;
    if (numeric) {
      if (!Number.isFinite(Number(value))) continue;
      value = Number(value);
    }
    const point = existing ?? create(cache,'pt'), v = child(point,'v') ?? create(point,'v');
    point.setAttribute('idx',String(i));
    v.textContent = String(value);
    if (!v.parentNode) point.insertBefore(v,point.firstChild);
    cache.insertBefore(point,ext);
  }
  return true;
}

function emptySeries(source: Element) {
  // A whole data column can be deliberately deleted. Retain the chart and
  // series formatting without a stale external link, #REF! or old cached data.
  if (source.parentElement?.localName === 'tx') {
    const v = create(source,'v');
    v.textContent = '';
    source.replaceWith(v);
    return;
  }
  const tag = source.localName === 'numRef' ? 'numLit' : 'strLit';
  const literal = create(source,tag), count = create(source, 'ptCount');
  const format = child(child(source,'numCache') ?? source,'formatCode');
  if (format) literal.appendChild(format.cloneNode(true));
  count.setAttribute('val','0');
  literal.appendChild(count);
  source.replaceWith(literal);
}
function mapPointStyles(series: Element, before: XLSX.Range, after: XLSX.Range | null, grid: SheetEdits) {
  let changed = false;
  for (const item of [...children(series,'dPt'), ...descendants(series,'dLbl')]) {
    const idx = child(item,'idx');
    if (!idx) continue;
    const old = Number(idx.getAttribute('val'));
    const next = after && pointMap(before,after,grid,old);
    if (old === next) continue;
    changed = true;
    if (next === null) item.remove();
    else idx.setAttribute('val',String(next));
  }
  return changed;
}

export function projectChart(root: Element, local: SheetEdits | undefined, changes: WorkbookEdits, sheets: Json, previous: Json) {
  let changed = false;
  for (const f of descendants(root,'f')) {
    const parent = f.parentElement, old = f.textContent;
    if (!parent || !old) continue;
    const source = changes.simpleSource(old,local);
    const value = changes.formula(old,local);
    if (value === '#REF!' && old.includes('[') && ['numRef','strRef','multiLvlStrRef'].includes(parent.localName)) {
      emptySeries(parent);
      changed = true;
      continue;
    }
    if (source && ['numRef','strRef','multiLvlStrRef'].includes(parent.localName)) {
      const {range: before, grid} = source, after = grid.range(before);
      const dimension = parent.parentElement, series = dimension?.parentElement;
      if (series?.localName === 'ser' && (dimension?.localName === 'val' || dimension?.localName === 'yVal')) {
        if (mapPointStyles(series,before,after,grid)) changed = true;
      }
      if (!after) { emptySeries(parent); changed = true; continue; }
      const cache = child(parent,'numCache') ?? child(parent,'strCache');
      if (cache && length(after) <= 250000 && (width(after) === 1 || after.s.r === after.e.r)) {
        if (refreshCache(cache,before,after,grid,sheets[grid.id].cells,previous[grid.id].cells)) changed = true;
      } else if (length(before) !== length(after)) {
        // Multi-level / large source ranges must be recalculated by Excel.
        // Their caches are optional, incorrect point indices are not useful.
        (cache ?? child(parent,'multiLvlStrCache'))?.remove();
        changed = true;
      }
    }
    if (value !== old) { f.textContent = value; changed = true; }
  }
  return changed;
}

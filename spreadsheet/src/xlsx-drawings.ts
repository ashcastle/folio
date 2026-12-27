import { limit, shiftBoundary, type Axis, type SheetEdits, type WorkbookEdits } from './xlsx-coordinates';
import { child, descendants, invalid } from './xlsx-parts';

export function markers(grid: SheetEdits, axis: Axis, start: number, end: number | undefined, resize: boolean) {
  const max = limit[axis] - 1;
  let from = start, to = end;
  for (const edit of grid.steps(axis)) {
    const old = from;
    from = Math.min(max, shiftBoundary(from,edit));
    if (to === undefined) continue;
    const span = to - old;
    to = resize ? shiftBoundary(to,edit) : from + span;
    // Never collapse a picture/chart into a zero-size anchor if every row or
    // column it was sitting on was deleted. Preserve its size at the boundary.
    if (span > 0 && to <= from) to = from + span;
    if (to > max) { from = Math.max(0,from - (to - max)); to = max; }
  }
  return {from, to};
}

export function projectDrawing(root: Element, grid: SheetEdits, changes: WorkbookEdits) {
  let changed = false;
  for (const tag of ['oneCellAnchor','twoCellAnchor']) {
    for (const anchor of descendants(root,tag)) {
      const mode = anchor.getAttribute('editAs') ?? 'twoCell';
      if (mode === 'absolute' || !grid.changed) continue;
      const from = child(anchor,'from'), to = child(anchor,'to');
      if (!from || (tag === 'twoCellAnchor' && !to)) invalid('그림의 위치를 확인하지 못했습니다.');
      for (const axis of ['row','col'] as const) {
        if (!grid.steps(axis).length) continue;
        const first = child(from,axis), last = to && child(to,axis);
        if (!first || (to && !last)) invalid('그림의 기준 셀을 확인하지 못했습니다.');
        const start = Number(first.textContent), end = last ? Number(last.textContent) : undefined;
        if (!Number.isInteger(start) || (last && !Number.isInteger(end))) invalid('그림의 기준 셀이 올바르지 않습니다.');
        const next = markers(grid,axis,start,end,mode === 'twoCell');
        if (next.from !== start) { first.textContent = String(next.from); changed = true; }
        if (last && next.to !== end) { last.textContent = String(next.to); changed = true; }
      }
    }
  }
  // Linked text boxes and camera pictures can refer to cells on other sheets.
  for (const shape of [...descendants(root,'sp'), ...descendants(root,'pic')]) {
    const source = shape.getAttribute('textlink') ?? shape.getAttribute('fmla');
    if (!source) continue;
    const next = changes.formula(source,grid);
    if (next !== source) { shape.setAttribute(shape.hasAttribute('textlink') ? 'textlink' : 'fmla',next); changed = true; }
  }
  return changed;
}

export function projectComments(root: Element, grid: SheetEdits) {
  let changed = false;
  for (const name of ['comment','ThreadedComment','threadedComment']) {
    for (const comment of descendants(root,name)) {
      const old = comment.getAttribute('ref');
      if (!old) continue;
      const ref = grid.ref(old);
      if (!ref) { comment.remove(); changed = true; }
      else if (ref !== old) { comment.setAttribute('ref',ref); changed = true; }
    }
  }
  return changed;
}

export function projectVml(root: Element, grid: SheetEdits) {
  let changed = false;
  for (const data of descendants(root,'ClientData')) {
    if (data.getAttribute('ObjectType') === 'Note') {
      const row = child(data,'Row'), col = child(data,'Column');
      if (row && col) {
        const next = grid.cell({r:Number(row.textContent),c:Number(col.textContent)});
        if (!next) { data.parentElement?.remove(); changed = true; continue; }
        if (next.r !== Number(row.textContent) || next.c !== Number(col.textContent)) {
          row.textContent = String(next.r);
          col.textContent = String(next.c);
          changed = true;
        }
      }
    }
    const anchor = child(data,'Anchor');
    if (!anchor?.textContent) continue;
    const values = anchor.textContent.split(',').map(Number);
    if (values.length !== 8 || !values.every(Number.isFinite)) continue;
    for (const [axis, i] of [['col',0],['row',2]] as const) {
      const next = markers(grid,axis,values[i],values[i+4],!!child(data,'SizeWithCells'));
      if (next.from === values[i] && next.to === values[i+4]) continue;
      values[i] = next.from;
      values[i+4] = next.to!;
      anchor.textContent = values.join(', ');
      changed = true;
    }
  }
  return changed;
}

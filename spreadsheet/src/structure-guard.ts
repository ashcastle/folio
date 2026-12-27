import type { FWorkbook } from '@univerjs/sheets/facade';
import type { IUndoRedoService } from '@univerjs/core';
import type { AxisEdit } from './xlsx-coordinates';

const operations = new Map<string, Pick<AxisEdit, 'axis' | 'kind'>>([
  ['sheet.mutation.insert-row', {axis: 'row', kind: 'insert'}],
  ['sheet.mutation.insert-col', {axis: 'col', kind: 'insert'}],
  ['sheet.mutation.remove-rows', {axis: 'row', kind: 'delete'}],
  ['sheet.mutation.remove-col', {axis: 'col', kind: 'delete'}],
]);
const unsupported = new Set([
  'move-range','move-rows','move-columns','move-cols','reorder-range',
  'insert-sheet','remove-sheet','set-worksheet-name','set-worksheet-order','set-worksheet-row-count','set-worksheet-column-count',
].map(name => `sheet.mutation.${name}`));

// Keep the same compact, serializable journal through normal saves and recovery.
// A manual delete followed by an insert is NOT equivalent to Undo: the removed
// column, its style and the table field it used to hold must stay removed.
const historyKeys = new WeakMap<object, {id: string; marker: object; index?: number}>();
type MetadataBook = Pick<FWorkbook, 'getCustomMetadata' | 'setCustomMetadata'>;

export function markPreservationStructureChange(book: MetadataBook, mutationId: string, params?: unknown) {
  const op = operations.get(mutationId);
  if (!op && !unsupported.has(mutationId)) return;
  const metadata = book.getCustomMetadata(), officer=metadata?.officer;
  // Drawings and internal links can also exist without a preserved
  // package. Share their axis journal without imposing package guards.
  const key=officer?.preservation?'preservation':'drawingJournal';
  if(key==='drawingJournal'&&(!op||(!officer?.drawings?.length&&!officer?.linkSheets)))return;
  const preservation = officer?.[key]??{};
  if (preservation.invalidReason) return;
  const {subUnitId, range} = (params ?? {}) as {subUnitId?: string; range?: Record<string, number>};
  const start = range?.[op?.axis === 'row' ? 'startRow' : 'startColumn'];
  const end = range?.[op?.axis === 'row' ? 'endRow' : 'endColumn'];
  const edits: AxisEdit[] = preservation.edits ?? [];
  let next;
  if (op && subUnitId && (key==='drawingJournal'||preservation.paths?.[subUnitId]) && start !== undefined && end !== undefined &&
      Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start) {
    const edit: AxisEdit = {...op, sheetId: subUnitId, at: start, count: end - start + 1};
    next = {...preservation, edits: [...edits, edit]};
    if (params && typeof params === 'object') historyKeys.set(params, {id: mutationId, marker: edit, index: edits.length});
  } else {
    next = {...preservation, invalidReason: 'structure'};
    if (params && typeof params === 'object') historyKeys.set(params, {id: mutationId, marker: next});
  }
  book.setCustomMetadata({...metadata, officer: {...officer, [key]: next}});
  return true;
}

// Univer also emits the inverse mutations during Undo. Only after the command
// succeeds is its exact redo item available. Roll back to the journal prefix at
// its first mutation, including for grouped actions. Redo records fresh edits.
export function restoreAfterStructureUndo(book: MetadataBook & Pick<FWorkbook, 'getId'>, history: Pick<IUndoRedoService, 'pitchTopRedoElement'>) {
  const item = history.pitchTopRedoElement();
  if (!item || item.unitID !== book.getId()) return;
  const metadata = book.getCustomMetadata(), field=metadata?.officer?.preservation?'preservation':'drawingJournal';
  const preservation = metadata?.officer?.[field];
  if (!preservation) return;
  for (const mutation of item.redoMutations) {
    const key = historyKeys.get(mutation.params);
    if (!key || key.id !== mutation.id) continue;
    if (key.marker !== (key.index === undefined ? preservation : preservation.edits?.[key.index])) continue;
    historyKeys.delete(mutation.params);
    const restored = {...preservation};
    delete restored.invalidReason;
    if (key.index !== undefined) {
      if (key.index) restored.edits = preservation.edits.slice(0, key.index);
      else delete restored.edits;
    }
    book.setCustomMetadata({...metadata, officer: {...metadata?.officer, [field]: restored}});
    return true;
  }
}

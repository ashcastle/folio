import { afterEach, expect, it, vi } from 'vitest';
import { CommandType, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, IUndoRedoService, IUniverInstanceService } from '@univerjs/core';
import { IEditorBridgeService } from '@univerjs/sheets-ui';

const rig = vi.hoisted(() => ({ factory: () => ({} as unknown) }));
vi.mock('@univerjs/presets', async original => ({ ...await original<object>(), createUniver: () => rig.factory() }));
vi.mock('./codec', () => ({ importSpreadsheet: vi.fn(), exportSpreadsheet: vi.fn(async () => new Uint8Array([80, 75, 3, 4])) }));
afterEach(() => { document.body.replaceChildren(); window.history.replaceState(null, '', '/'); vi.unstubAllGlobals(); });

it('the entry bridge tracks pending edits, cancels cleanly, and refuses to mark newer input saved', async () => {
  window.history.replaceState(null, '', '/spreadsheet/?defer-document=1');
  vi.stubGlobal('Path2D', class {});
  document.body.innerHTML = '<main id="sheet-shell"><div id="sheet-formatting"></div><div id="sheet-app"></div></main>';
  let visible = false, editorDirty = false;
  type CommandEvent = { id: string; type: CommandType; params?: unknown };
  let onCommand = (_event: CommandEvent) => {};
  const emit = (id: string, type = CommandType.OPERATION, params?: unknown) => onCommand({ id, type, params });
  const sheet = { getZoom: () => 1, getSheetName: () => '시트1', getActiveRange: () => null };
  const book = { getId: () => 'book', isCellEditing: () => visible, getActiveSheet: () => sheet, getSheets: () => [sheet], save: () => ({ id: 'book' }), getCustomMetadata: () => undefined };
  const editor = { isVisible: () => ({ visible }), getEditorDirty: () => editorDirty, getEditCellState: () => ({ unitId: 'book' }) };
  const executeCommand = vi.fn(async () => {
    visible = false;
    if (editorDirty) { editorDirty = false; emit('sheet.mutation.set-range-values', CommandType.MUTATION); }
    emit('sheet.operation.set-cell-edit-visible');
    return true;
  });
  rig.factory = () => ({
    univer: { __getInjector: () => ({ get: (token: unknown) => {
      if (token === IUndoRedoService) return { getUndoRedoStatus: () => ({ undos: 0, redos: 0 }), undoRedoStatus$: { subscribe() {} } };
      if (token === IUniverInstanceService) return { focusUnit() {} };
      if (token === IEditorBridgeService) return editor;
      throw new Error('Unexpected service');
    } }) },
    univerAPI: {
      getActiveWorkbook: () => book, getFormula: () => ({ onCalculationResultApplied: async () => {} }), executeCommand,
      Event: { CommandExecuted: 'command', ActiveSheetChanged: 'sheet' },
      addEvent: (type: string, listener: typeof onCommand) => { if (type === 'command') onCommand = listener; },
    },
  });
  await import('./main');
  const bridge = (window as unknown as { officerSheets: {
    ready: Promise<void>; context(): { dirty: boolean; revision: number };
    export(options?: { recovery: true }): Promise<{ revision: number } | null>;
    notifySaved(revision: number): boolean; command(id: string): Promise<unknown>;
  } }).officerSheets;
  await bridge.ready;
  const states: { dirty: boolean; revision: number }[] = [];
  (bridge as unknown as { subscribe(listener: (type: string, state: { dirty: boolean; revision: number }) => void): void }).subscribe((type, state) => { if (type === 'state') states.push(state); });
  const start = () => { visible = true; editorDirty = false; emit('sheet.operation.set-cell-edit-visible'); };
  const type = () => { editorDirty = true; emit('doc.mutation.rich-text-editing', CommandType.MUTATION, { unitId: DOCS_NORMAL_EDITOR_UNIT_ID_KEY }); };
  const cancel = () => { visible = false; editorDirty = false; emit('sheet.operation.set-cell-edit-visible'); };

  const initial = bridge.context();
  start(); await Promise.resolve();
  expect(bridge.context()).toMatchObject({ dirty: false, revision: initial.revision });
  type(); await Promise.resolve();
  expect(states.at(-1)).toMatchObject({ dirty: true, revision: initial.revision + 1 });
  expect(await bridge.export({ recovery: true })).toBeNull();
  expect(visible).toBe(true); expect(executeCommand).not.toHaveBeenCalled();
  cancel(); await Promise.resolve();
  expect(states.at(-1)?.dirty).toBe(false);

  start(); type();
  const saved = (await bridge.export())!;
  expect(visible).toBe(false);
  expect(bridge.notifySaved(saved.revision)).toBe(true);
  expect(bridge.context().dirty).toBe(false);

  const previous = (await bridge.export())!;
  start(); type(); await Promise.resolve();
  expect(bridge.notifySaved(previous.revision)).toBe(false);
  expect(bridge.context().dirty).toBe(true);
  cancel();
  expect(bridge.notifySaved(previous.revision)).toBe(false);

  const latest = (await bridge.export())!;
  start();
  expect(bridge.notifySaved(latest.revision)).toBe(true);
  document.dispatchEvent(new CompositionEvent('compositionstart'));
  expect(bridge.notifySaved(latest.revision)).toBe(false);
  await expect(bridge.command('center')).rejects.toThrow('한글 입력을 완료');
  await expect(bridge.export()).rejects.toThrow('한글 입력을 완료');
  expect(visible).toBe(true);
  document.dispatchEvent(new CompositionEvent('compositionend'));
});

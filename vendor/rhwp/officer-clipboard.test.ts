import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import init, { HwpDocument } from './core/rhwp.js';
import { EventBus } from './studio/src/core/event-bus';
import { WasmBridge } from './studio/src/core/wasm-bridge';
import { InputHandler } from './studio/src/engine/input-handler';
import { CursorState } from './studio/src/engine/cursor';
import { SnapshotCommand, type EditCommand, type OperationDescriptor } from './studio/src/engine/command';
import { onPaste, onCut, pasteImageFile } from './studio/src/engine/input-handler-keyboard';

vi.mock('@/view/canvaskit-wasm-url', () => ({ default: 'canvaskit.wasm' }));
vi.mock('@/ui/toast', () => ({showToast: vi.fn()}));
beforeAll(async () => { await init({module_or_path: readFileSync('vendor/rhwp/core/rhwp_bg.wasm')}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function clip(plain = '', html = '') {
  const data = new Map([['text/plain', plain], ['text/html', html]]);
  return {
    preventDefault: vi.fn(),
    clipboardData: {getData: (key: string) => data.get(key) ?? '', setData: (key: string, value: string) => data.set(key, value)},
  } as unknown as ClipboardEvent;
}

function selection(mode: 'text' | 'table' | 'image' | 'header' | 'cell' = 'text') {
  const start = {sectionIndex: 0, paragraphIndex: 0, charOffset: 1, ...(mode === 'cell'
    ? {controlIndex: 2, cellIndex: 0, parentParaIndex: 0, cellParaIndex: 0} : {})};
  const end = {...start, charOffset: 3};
  const picture = {sec: 0, ppi: 0, ci: 1, type: 'image'};
  const table = {sec: 0, ppi: 0, ci: 2};
  const copy = vi.fn(() => '{"ok":true,"text":"나다"}');
  const api = Object.create(InputHandler.prototype);
  Object.assign(api, {
    active: true, isComposing: false, editMode: 'edit', eventBus: new EventBus(), history: {peekUndoTop: () => null},
    cursor: {
      isInPictureObjectSelection: () => mode === 'image', isInTableObjectSelection: () => mode === 'table',
      isInHeaderFooter: () => mode === 'header', isInCell: () => mode === 'cell',
      getSelectedPictureRef: () => picture, getSelectedTableRef: () => table,
      moveOutOfSelectedPicture: vi.fn(), moveOutOfSelectedTable: vi.fn(), exitTableObjectSelection: vi.fn(),
      hasSelection: () => true, getSelectionOrdered: () => ({start, end}), getPosition: () => end,
      getSelection: () => ({anchor: start, focus: end}), blockSelectionPhase: () => null,
    },
    deleteSelection: vi.fn(), getNonEmptyHeaderFooterSelection: () => ({start, end}),
    wasm: {
      copySelection: copy, copySelectionInCell: copy, copyControl: copy,
      copySelectionInHeaderFooter: () => JSON.parse(copy()), exportControlHtml: () => '<span>나다</span>',
      getClipboardText: () => '나다', exportSelectionHtml: () => '<p>나다</p>', hasInternalClipboard: () => false,
      deletePictureControl: vi.fn(() => ({ok: true})), deleteTableControl: vi.fn(() => ({ok: true})),
      getControlImageData: () => new Uint8Array([1]), getControlImageMime: () => 'image/png',
      documentGeneration: 1, borrowDocumentHandle: () => 1,
    },
  });
  api.executeOperation = vi.fn(({operation}) => { operation(api.wasm); });
  return {api, copy, table, picture};
}

describe('잘라내기 보존 (#7901)', () => {
  for (const mode of ['header', 'cell', 'text', 'image', 'table'] as const) {
    it.each(['ignored', 'html-blocked', 'throw'])('동기 클립보드 실패 · '+mode+' · %s', reason => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const {api} = selection(mode);
      api.rhwpClipboardToken = 'previous';
      const e = clip();
      const put = e.clipboardData!.setData;
      e.clipboardData!.setData = (kind, value) => {
        if (reason === 'throw') throw Error('쓰기 실패');
        if (reason === 'html-blocked' && kind === 'text/plain') put(kind, value);
      };
      onCut.call(api, e);
      expect(api.deleteSelection).not.toHaveBeenCalled();
      expect(api.executeOperation).not.toHaveBeenCalled();
      expect(api.rhwpClipboardToken).toBeFalsy();
    });
  }

  for (const mode of ['header', 'cell', 'text'] as const) {
    it.each(['missing', 'denied', 'invalid', 'false', 'notBoolean', 'ok'])('%s · '+mode, reason => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const {api, copy} = selection(mode);
      const e = clip();
      if (reason === 'missing') Object.defineProperty(e, 'clipboardData', {value: null});
      if (reason === 'denied') e.clipboardData!.setData = () => { throw Error('쓰기 거부'); };
      if (reason === 'invalid') copy.mockReturnValue('no data');
      if (reason === 'false') copy.mockReturnValue('{"ok":false}');
      if (reason === 'notBoolean') copy.mockReturnValue('{"ok":"true","text":"나다"}');
      onCut.call(api, e);
      expect(api.deleteSelection).toHaveBeenCalledTimes(reason === 'ok' ? 1 : 0);
      if (reason === 'ok') {
        expect(e.clipboardData!.getData('text/plain')).toBe('나다');
        expect(e.clipboardData!.getData('text/html')).toContain('rhwp-studio-clipboard:');
      }
    });
  }

  for (const mode of ['table', 'image'] as const) {
    it.each(['pending', 'denied', 'selection', 'history', 'mutation', 'generation', 'form', 'ok'])('%s · '+mode, async reason => {
      const {api, table, picture} = selection(mode);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const {promise, resolve, reject} = Promise.withResolvers<void>();
      const write = vi.fn(() => promise);
      vi.stubGlobal('navigator', {clipboard: {write, writeText: vi.fn(async () => {})}});
      vi.stubGlobal('ClipboardItem', class {});
      api.performCut();
      await new Promise(r => setTimeout(r, 0));
      expect(write).toHaveBeenCalledTimes(1);
      expect(api.executeOperation).not.toHaveBeenCalled();
      expect(api.rhwpClipboardToken).toBeFalsy();
      if (reason === 'pending') api.performCut();
      if (reason === 'selection') { picture.ci++; table.ppi++; }
      if (reason === 'history') api.history.peekUndoTop = () => ({});
      if (reason === 'mutation') api.eventBus.emit('document-mutated');
      if (reason === 'generation') api.wasm.documentGeneration++;
      if (reason === 'form') api.editMode = 'form';
      if (reason === 'denied') reject(Error('쓰기 거부')); else resolve();
      await new Promise(r => setTimeout(r, 0));
      expect(write).toHaveBeenCalledTimes(1);
      const deletions = reason === 'ok' || reason === 'pending' ? 1 : 0;
      expect(!!api.rhwpClipboardToken).toBe(!!deletions);
      expect(api.executeOperation).toHaveBeenCalledTimes(deletions);
      expect(mode === 'table' ? api.wasm.deleteTableControl : api.wasm.deletePictureControl).toHaveBeenCalledTimes(deletions);
    });
  }
});


function pasteFixture(inCell = false) {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  const wasm = new WasmBridge();
  wasm['doc'] = doc;
  const position = {sectionIndex: 0, paragraphIndex: 0, charOffset: 1};
  if (inCell) {
    const ci = JSON.parse(doc.createTable(0, 0, 0, 1, 1)).controlIdx;
    doc.insertTextInCell(0, 0, ci, 0, 0, 0, '가나다라');
    Object.assign(position, {parentParaIndex: 0, controlIndex: ci, cellIndex: 0, cellParaIndex: 0,
      cellPath: [{controlIndex: ci, cellIndex: 0, cellParaIndex: 0}]});
  } else doc.insertText(0, 0, 0, '가나다라');
  const cursor = new CursorState(wasm);
  cursor.moveTo(position);
  cursor.setAnchor();
  cursor.moveTo({...position, charOffset: 3});
  const api = Object.create(InputHandler.prototype);
  const ops: EditCommand[] = [];
  const executeOperation = vi.fn((desc: OperationDescriptor) => {
    const before = cursor.getPosition();
    if (desc.kind !== 'snapshot' && desc.kind !== 'command') throw Error('unexpected operation');
    const action = desc.kind === 'command' ? desc.command
      : new SnapshotCommand(desc.operationType, before, before, desc.operation, desc.selectionBefore);
    cursor.moveTo(action.execute(wasm));
    if (!action.isNoOp?.()) ops.push(action);
  });
  Object.assign(api, {active: true, isComposing: false, editMode: 'edit', cursor, wasm, executeOperation,
    getNonEmptyHeaderFooterSelection: () => null, eventBus: new EventBus()});
  return {api, ops, executeOperation, wasm, cursor, doc, text: () => JSON.parse(doc.getTextFileUnicode()).replace(/\s/g, '')};
}

describe('선택 내용을 대체하는 붙여넣기', () => {
  for (const inCell of [false, true]) {
    it('빈 클립보드는 선택 글자를 지우지 않는다 · '+inCell, () => {
      const {api, doc, ops, text, cursor} = pasteFixture(inCell);
      try {
        onPaste.call(api, clip());
        expect(text()).toContain('가나다라');
        expect(cursor.hasSelection()).toBe(true);
        expect(ops).toHaveLength(0);
      } finally { doc.free(); }
    });

    it('여러 줄 대체가 실행 취소 한 번으로 복원된다 · '+inCell, () => {
      const {api, doc, ops, text, wasm, cursor} = pasteFixture(inCell);
      try {
        onPaste.call(api, clip('수정\r\n완료'));
        expect(text()).toContain('가수정완료라');
        expect(ops).toHaveLength(1);
        cursor.moveTo(ops[0].undo(wasm));
        expect(text()).toContain('가나다라');
        cursor.moveTo(ops[0].execute(wasm));
        expect(text()).toContain('가수정완료라');
        ops[0].discard?.(wasm);
      } finally { doc.free(); }
    });

    it('HTML·문서 모델 실패 시 원문을 복원하고 일반 텍스트로 한 번만 대체한다 · '+inCell, () => {
      const {api, doc, ops, text, wasm, cursor, executeOperation} = pasteFixture(inCell);
      try {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const model = vi.spyOn(wasm, 'pasteHwpJson').mockReturnValue('{"ok":false}');
        vi.spyOn(wasm, 'pasteHtml').mockReturnValue('{"ok":false}');
        vi.spyOn(wasm, 'pasteHtmlInCell').mockReturnValue('{"ok":false}');
        onPaste.call(api, clip('대체', '<p>대체</p><!--[data-hwpjson]{"model":1}-->'));
        if (inCell) {
          expect(model).not.toHaveBeenCalled();
          expect(executeOperation.mock.calls.some(([op]) => op.kind === 'snapshot' && op.operationType === 'pasteHwpJson')).toBe(false);
        }
        expect(text()).toContain('가대체라');
        expect(ops).toHaveLength(1);
        cursor.moveTo(ops[0].undo(wasm));
        expect(text()).toContain('가나다라');
        ops[0].discard?.(wasm);
      } finally { doc.free(); }
    });
  }
});


describe('개체 잘라내기와 이미지 붙여넣기', () => {
  it('쓰기를 거부한 표와 동일한 글자를 붙여넣어도 이전 표가 삽입되지 않는다', () => {
    const {api, doc, wasm, ops, cursor} = pasteFixture(true);
    try {
      cursor.clearSelection();
      expect(cursor.enterTableObjectSelection()).toBe(true);
      const e = clip();
      e.clipboardData!.setData = () => { throw Error('거부'); };
      onCut.call(api, e);
      expect(ops).toHaveLength(0);
      cursor.moveOutOfSelectedTable();
      cursor.moveTo({sectionIndex: 0, paragraphIndex: 0, charOffset: 0});
      expect(wasm.clipboardHasControl()).toBe(true);
      const text = wasm.getClipboardText();
      expect(text).toBeTruthy();
      const internal = vi.spyOn(wasm, 'pasteControl');
      onPaste.call(api, clip(text));
      expect(internal).not.toHaveBeenCalled();
      expect(ops).toHaveLength(1);
      ops[0].discard?.(wasm);
    } finally { doc.free(); }
  });
  it('표를 잘라낸 뒤 실행을 취소하면 표와 셀 내용이 복원된다', () => {
    const {api, doc, text, wasm, ops, cursor} = pasteFixture(true);
    try {
      cursor.clearSelection();
      expect(cursor.enterTableObjectSelection()).toBe(true);
      const e = clip();
      onCut.call(api, e);
      expect(e.clipboardData!.getData('text/html')).toContain('rhwp-studio-clipboard:');
      expect(text()).not.toContain('가나다라');
      expect(ops).toHaveLength(1);
      cursor.moveTo(ops[0].undo(wasm));
      expect(text()).toContain('가나다라');
      ops[0].discard?.(wasm);
    } finally { doc.free(); }
  });
  it.each(['moved', 'failed', 'ok'])('그림 디코딩과 선택 치환 · %s', async state => {
    vi.stubGlobal('Image', class {
      naturalWidth = 1; naturalHeight = 1;
      async decode() {}
    });
    vi.stubGlobal('URL', {createObjectURL: () => 'blob:local', revokeObjectURL: () => {}});
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWBQAAAAASUVORK5CYII=', 'base64');
    const file = {type: 'image/png', arrayBuffer: async () => png} as unknown as File;
    const {api, doc, ops, text, wasm, cursor} = pasteFixture();
    try {
      if (state === 'failed') vi.spyOn(wasm, 'insertPicture').mockReturnValue({ok: false, controlIdx: 0, paraIdx: 0});
      const result = pasteImageFile.call(api, file, true);
      if (state === 'moved') { cursor.clearSelection(); cursor.moveTo({...cursor.getPosition(), charOffset: 0}); }
      expect(await result).toBe(state === 'ok');
      if (state === 'ok') {
        expect(ops).toHaveLength(1);
        expect(doc.renderPageSvg(0)).toContain('data:image/png;base64,');
        cursor.moveTo(ops[0].undo(wasm));
        ops[0].discard?.(wasm);
      } else expect(ops).toHaveLength(0);
      expect(text()).toContain('가나다라');
      if (state === 'failed') expect(cursor.hasSelection()).toBe(true);
    } finally { doc.free(); }
  });
});


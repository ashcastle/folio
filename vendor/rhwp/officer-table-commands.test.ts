import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import init, { HwpDocument } from './core/rhwp.js';
import { tableCommands } from './studio/src/command/commands/table';
import { CellSplitDialog } from './studio/src/ui/cell-split-dialog';
import type { CommandServices } from './studio/src/command/types';
import type { WasmBridge } from './studio/src/core/wasm-bridge';
import type { DocumentPosition } from './studio/src/core/types';
import { SnapshotCommand } from './studio/src/engine/command';
import { CommandHistory } from './studio/src/engine/history';
import { consumeWasmDocumentExport } from './studio/src/core/export-content-loss';
import JSZip from 'jszip';
import { InputHandler } from './studio/src/engine/input-handler';
import { deleteTableControlAt } from './studio/src/engine/delete-table-control';

beforeAll(async () => { await init({ module_or_path: readFileSync('vendor/rhwp/core/rhwp_bg.wasm') }); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

type Range = { startRow: number; startCol: number; endRow: number; endCol: number };
function fixture(rows = 4, cols = 3, row = rows - 1, col = cols - 1) {
  const doc = HwpDocument.createEmpty(); doc.createBlankDocument();
  const table = JSON.parse(doc.createTable(0, 0, 0, rows, cols));
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    doc.insertTextInCell(0, table.paraIdx, table.controlIdx, r * cols + c, 0, 0, `값 ${r},${c}`);
  }
  let pos: DocumentPosition = { sectionIndex: 0, paragraphIndex: table.paraIdx, parentParaIndex: table.paraIdx,
    controlIndex: table.controlIdx, cellIndex: row * cols + col, cellParaIndex: 0, charOffset: 2,
    cellPath: [{ controlIndex: table.controlIdx, cellIndex: row * cols + col, cellParaIndex: 0 }] };
  let selected: Range | null = null, excluded = false;
  const history = new CommandHistory();
  // Same parsed return contract as WasmBridge, backed by the real pinned WASM.
  const wasm = new Proxy({}, { get: (target, key) => key in target ? Reflect.get(target, key) : (...args: unknown[]) => {
    const result = (doc as unknown as Record<PropertyKey, (...args: unknown[]) => unknown>)[key](...args);
    return typeof result === 'string' ? JSON.parse(result) : result;
  } }) as WasmBridge;
  const executeOperation = vi.fn((desc: { operationType: string; operation: (wasm: WasmBridge) => DocumentPosition }) => {
    pos = history.execute(new SnapshotCommand(desc.operationType, pos, pos, desc.operation), wasm);
  });
  const input = {
    getCursorPosition: () => pos,
    isInCellSelectionMode: () => selected !== null,
    hasExcludedCellSelection: () => excluded,
    getSelectedCellRange: () => selected,
    getCellTableContext: () => ({ sec: 0, ppi: table.paraIdx, ci: table.controlIdx }),
    exitCellSelectionMode: () => { selected = null; },
    executeOperation,
    textarea: document.createElement('textarea'),
  };
  const services = { wasm, getInputHandler: () => input } as unknown as CommandServices;
  return {
    doc, table, wasm, history, executeOperation,
    pos: () => pos,
    setPos: (value: DocumentPosition) => { pos = value; },
    select: (range: Range, hasExcluded = false) => { selected = range; excluded = hasExcluded; },
    selection: () => selected,
    run: (id: string) => tableCommands.find(command => command.id === `table:${id}`)!.execute(services),
    dims: () => wasm.getTableDimensions(0, table.paraIdx, table.controlIdx),
    cell: () => wasm.getCellInfo(0, table.paraIdx, table.controlIdx, pos.cellIndex!),
    text: () => doc.getTextInCell(0, table.paraIdx, table.controlIdx, pos.cellIndex!, pos.cellParaIndex!, 0, 100),
    undo: () => { pos = history.undo(wasm)!; },
    redo: () => { pos = history.redo(wasm)!; },
    free: () => doc.free(),
  };
}

describe('Officer 표 명령: 실제 엔진·되돌리기·저장', () => {
  it.each(['insert-row-above', 'insert-row-below', 'insert-col-left', 'insert-col-right'])('%s 뒤에도 원래 입력 셀과 경로를 유지한다', command => {
    const f = fixture();
    try {
      f.run(command);
      expect(f.text()).toBe('값 3,2');
      expect(f.pos().charOffset).toBe(2);
      expect(f.pos().cellPath?.[0].cellIndex).toBe(f.pos().cellIndex);
      expect(f.dims()).toMatchObject(command.includes('row') ? { rowCount: 5, colCount: 3 } : { rowCount: 4, colCount: 4 });
      f.undo(); expect(f.dims()).toMatchObject({ rowCount: 4, colCount: 3 }); expect(f.text()).toBe('값 3,2');
      f.redo(); expect(f.text()).toBe('값 3,2');
    } finally { f.free(); }
  });

  it.each(['delete-row', 'delete-col'])('%s로 마지막 행·열을 삭제한 뒤 실제 남은 셀로 이동한다', command => {
    const f = fixture();
    try {
      f.run(command);
      expect(f.pos().cellPath?.[0].cellIndex).toBe(f.pos().cellIndex);
      expect(f.pos().charOffset).toBe(0);
      expect(f.cell()).toMatchObject(command === 'delete-row' ? { row: 2, col: 2 } : { row: 3, col: 1 });
      expect(f.text()).toBe(command === 'delete-row' ? '값 2,2' : '값 3,1');
      f.undo(); expect(f.text()).toBe('값 3,2');
    } finally { f.free(); }
  });

  it.each(['delete-row', 'delete-col'])('%s는 여러 선택 행·열을 한 번에 삭제하고 한 번에 되돌린다', command => {
    const f = fixture(4, 4, 1, 1);
    try {
      f.select({ startRow: 1, endRow: 2, startCol: 1, endCol: 2 });
      f.run(command);
      expect(f.executeOperation).toHaveBeenCalledTimes(1);
      expect(f.dims()).toMatchObject(command === 'delete-row' ? { rowCount: 2, colCount: 4 } : { rowCount: 4, colCount: 2 });
      expect(f.text()).toBe(command === 'delete-row' ? '값 3,1' : '값 1,3');
      expect(f.selection()).toBeNull();
      f.undo(); expect(f.dims()).toMatchObject({ rowCount: 4, colCount: 4 }); expect(f.text()).toBe('값 1,1');
      f.redo(); expect(f.text()).toBe(command === 'delete-row' ? '값 3,1' : '값 1,3');
    } finally { f.free(); }
  });

  it.each(['delete-row', 'delete-col'])('%s가 표의 마지막 행·열이면 표를 삭제하고 본문으로 돌아온다', command => {
    const f = fixture(command === 'delete-row' ? 1 : 3, command === 'delete-col' ? 1 : 3);
    try {
      f.run(command);
      expect(JSON.parse(f.doc.getControls()).some((control: { ctrlId: string }) => control.ctrlId === 'tbl')).toBe(false);
      expect(f.pos().cellIndex).toBeUndefined(); expect(f.pos().cellPath).toBeUndefined();
      f.undo(); expect(f.text()).toContain('값');
    } finally { f.free(); }
  });

  it('선택한 범위 아래로 행을 추가하며 기존 셀의 텍스트 위치를 유지한다', () => {
    const f = fixture(4, 3, 1, 1);
    try {
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 2 });
      f.run('insert-row-below');
      const cells = JSON.parse(f.doc.getTableCellBboxes(0, f.table.paraIdx, f.table.controlIdx));
      const newCell = cells.find((cell: { row: number; col: number }) => cell.row === 3 && cell.col === 1);
      expect(f.doc.getCellParagraphLength(0, f.table.paraIdx, f.table.controlIdx, newCell.cellIdx, 0)).toBe(0);
      expect(f.text()).toBe('값 1,1'); expect(f.selection()).toBeNull();
    } finally { f.free(); }
  });

  it('중첩 표와 불연속 선택의 행 삭제가 바깥 표나 제외한 셀을 변경하지 않는다', () => {
    const f = fixture();
    try {
      f.setPos({ ...f.pos(), cellPath: [...f.pos().cellPath!, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }] });
      f.run('delete-row'); expect(f.executeOperation).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('중첩 표');
      f.setPos({ ...f.pos(), cellPath: f.pos().cellPath!.slice(0, 1) });
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 2 }, true);
      f.run('delete-row'); expect(f.executeOperation).not.toHaveBeenCalled();
      expect(f.dims()).toMatchObject({ rowCount: 4, colCount: 3 });
      expect(document.body.textContent).toContain('끊기지 않은 셀 범위');
    } finally { f.free(); }
  });

  it('여러 셀을 병합한 뒤 제거된 셀 번호 대신 병합 셀로 이동한다', () => {
    const f = fixture(3, 3, 2, 2);
    try {
      f.select({ startRow: 1, endRow: 2, startCol: 1, endCol: 2 }); f.run('cell-merge');
      expect(f.cell()).toMatchObject({ row: 1, col: 1, rowSpan: 2, colSpan: 2 });
      expect(f.pos().cellPath?.[0].cellIndex).toBe(f.pos().cellIndex);
      expect(f.selection()).toBeNull();
      f.undo(); expect(f.text()).toBe('값 2,2'); expect(f.dims().cellCount).toBe(9);
      f.redo(); expect(f.cell()).toMatchObject({ rowSpan: 2, colSpan: 2 });
    } finally { f.free(); }
  });

  it('셀 나누기 대화상자의 실제 적용 후에도 커서 경로와 되돌리기가 유효하다', () => {
    const f = fixture(3, 3, 2, 2);
    try {
      vi.spyOn(CellSplitDialog.prototype, 'show').mockImplementation(function () { this.onApply?.(2, 2, true, false); });
      f.run('cell-split');
      expect(f.cell()).toMatchObject({ row: 2, col: 2, rowSpan: 1, colSpan: 1 });
      expect(f.pos().cellPath?.[0].cellIndex).toBe(f.pos().cellIndex);
      expect(f.text()).toBe('값 2,2');
      f.undo(); expect(f.dims().cellCount).toBe(9); expect(f.text()).toBe('값 2,2');
    } finally { f.free(); }
  });

  it.each(['cell-merge', 'cell-split'])('%s는 불연속 선택과 중첩 표에서 바깥 셀을 수정하지 않는다', command => {
    const f = fixture();
    try {
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 2 }, true); f.run(command);
      expect(f.executeOperation).not.toHaveBeenCalled();
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 2 });
      f.setPos({ ...f.pos(), cellPath: [...f.pos().cellPath!, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }] }); f.run(command);
      expect(f.executeOperation).not.toHaveBeenCalled(); expect(f.dims().cellCount).toBe(12);
    } finally { f.free(); }
  });

  it('병합 셀이 있는 행 삭제 후에도 실제 셀로 이동하고 병합을 보존한다', () => {
    const f = fixture(3, 3, 1, 2);
    try {
      f.doc.mergeTableCells(0, f.table.paraIdx, f.table.controlIdx, 0, 0, 1, 0);
      const cell = f.wasm.getTableCellBboxes(0, f.table.paraIdx, f.table.controlIdx).find(cell => cell.row === 1 && cell.col === 2)!;
      f.setPos({ ...f.pos(), cellIndex: cell.cellIdx, cellPath: [{ ...f.pos().cellPath![0], cellIndex: cell.cellIdx }] });
      f.run('delete-row');
      expect(f.text()).toBe('값 2,2'); expect(f.cell()).toMatchObject({ row: 1, col: 2 });
      expect(f.wasm.getCellInfo(0, f.table.paraIdx, f.table.controlIdx, 0)).toMatchObject({ rowSpan: 1, colSpan: 1 });
      f.undo(); expect(f.text()).toBe('값 1,2');
      expect(f.wasm.getCellInfo(0, f.table.paraIdx, f.table.controlIdx, 0)).toMatchObject({ rowSpan: 2 });
    } finally { f.free(); }
  });

  it('여러 행 삭제 중 엔진 오류가 나면 첫 삭제까지 원자적으로 복구한다', () => {
    const f = fixture(4, 3, 1, 1);
    try {
      const remove = f.wasm.deleteTableRow;
      let call = 0;
      Object.defineProperty(f.wasm, 'deleteTableRow', { value: (...args: Parameters<typeof remove>) => {
        if (++call === 2) throw new Error('fixture engine failure');
        return remove(...args);
      } });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 2 });
      f.run('delete-row');
      expect(call).toBe(2); expect(f.history.canUndo()).toBe(false);
      expect(f.dims()).toMatchObject({ rowCount: 4, colCount: 3 }); expect(f.text()).toBe('값 1,1');
      expect(f.selection()).not.toBeNull();
      expect(JSON.parse(f.doc.getTextFileUnicode())).toContain('값 2,2');
    } finally { f.free(); }
  });

  it.each(['hwp', 'hwpx'] as const)('%s 저장·재열기에서도 추가/다중 삭제 결과와 남은 텍스트가 유지된다', format => {
    const f = fixture(4, 3, 1, 1);
    try {
      f.run('insert-col-left');
      f.select({ startRow: 1, endRow: 2, startCol: 0, endCol: 3 }); f.run('delete-row');
      const exported = consumeWasmDocumentExport(format === 'hwp' ? f.doc.exportHwpWithReport() : f.doc.exportHwpxWithReport());
      expect(exported.contentLoss.count).toBe(0);
      const reopened = new HwpDocument(exported.bytes);
      try {
        const control = JSON.parse(reopened.getControls()).find((control: { ctrlId: string }) => control.ctrlId === 'tbl');
        expect(JSON.parse(reopened.getTableDimensions(0, control.para, control.controlIndex))).toMatchObject({ rowCount: 2, colCount: 4 });
        const text = JSON.parse(reopened.getTextFileUnicode());
        expect(text).toContain('값 3,2'); expect(text).toContain('값 0,0'); expect(text).not.toContain('값 1,1'); expect(text).not.toContain('값 2,2');
      } finally { reopened.free(); }
    } finally { f.free(); }
  });
});

// Build our own nested fixture; no customer document is copied into the tests.
async function nestedTableFixture(depth: number) {
  const seed = HwpDocument.createEmpty(); seed.createBlankDocument();
  try {
    const table = JSON.parse(seed.createTable(0, 0, 0, 1, 2));
    seed.insertTextInCell(0, 0, table.controlIdx, 0, 0, 0, '바깥 앞뒤');
    seed.insertTextInCell(0, 0, table.controlIdx, 1, 0, 0, '옆 셀');
    const zip = await JSZip.loadAsync(consumeWasmDocumentExport(seed.exportHwpxWithReport()).bytes);
    const xml = new DOMParser().parseFromString(await zip.file('Contents/section0.xml')!.async('string'), 'text/xml');
    const outer = xml.getElementsByTagNameNS('*', 'tbl')[0], template = outer.cloneNode(true) as Element;
    let owner = outer;
    for (let level = 1; level < depth; level++) {
      const inner = template.cloneNode(true) as Element; inner.setAttribute('id', String(900 + level));
      for (const text of Array.from(inner.getElementsByTagNameNS('*', 't'))) text.textContent = level === depth - 1 ? '삭제 대상' : '중간 표';
      const run = owner.getElementsByTagNameNS('*', 'tc')[0].getElementsByTagNameNS('*', 'run')[0];
      run.insertBefore(inner, run.firstChild); owner = inner;
    }
    zip.file('Contents/section0.xml', new XMLSerializer().serializeToString(xml));
    const doc = new HwpDocument(await zip.generateAsync({ type: 'uint8array' }));
    const path = Array.from({ length: depth }, (_, i) => ({ controlIndex: i === 0 ? table.controlIdx : 0, cellIndex: 0, cellParaIndex: 0 }));
    const ref = { sec: 0, ppi: 0, ci: table.controlIdx, cellPath: path };
    let pos: DocumentPosition = { sectionIndex: 0, paragraphIndex: 0, parentParaIndex: 0, controlIndex: table.controlIdx, cellIndex: 0, cellParaIndex: 0, charOffset: 0, cellPath: path };
    let selected = true;
    const history = new CommandHistory();
    const wasm = new Proxy({
      deleteCellTableControlByPath: (sec: number, ppi: number, ownerPath: unknown, ci: number) => JSON.parse(doc.deleteCellTableControlByPath(sec, ppi, JSON.stringify(ownerPath), ci)),
    }, { get(target, key) {
      if (key in target) return Reflect.get(target, key);
      return (...args: unknown[]) => { const result = (doc as any)[key](...args); return typeof result === 'string' ? JSON.parse(result) : result; };
    } }) as unknown as WasmBridge;
    const input: any = {
      editMode: 'edit', cursor: { getPosition: () => pos, getSelectedTableRef: () => selected ? ref : null,
        isInPictureObjectSelection: () => false, isInTableObjectSelection: () => selected,
        exitTableObjectSelection: () => { selected = false; }, exitCellSelectionMode: vi.fn() },
      executeOperation: (desc: any) => { pos = history.execute(new SnapshotCommand(desc.operationType, pos, pos, desc.operation), wasm); },
      eventBus: { emit: vi.fn() }, updateCaret: vi.fn(), getCursorPosition: () => pos,
      deleteCurrentTable: () => InputHandler.prototype.deleteCurrentTable.call(input),
    };
    return { doc, wasm, ref, history, input, pos: () => pos, select: (value: boolean) => { selected = value; },
      run: (route: string) => route === 'delete-key' ? InputHandler.prototype.performDelete.call(input) : tableCommands.find(c => c.id === 'table:delete')!.execute({ getInputHandler: () => input } as any),
      undo: () => { pos = history.undo(wasm)!; }, redo: () => { pos = history.redo(wasm)!; } };
  } finally { seed.free(); }
}

describe('중첩 표 삭제: 실제 WASM과 명령 경로', () => {
  it('본문 표도 기존 주소로 삭제하고 한 번의 Undo로 복원한다', () => {
    const f = fixture();
    try {
      const before = f.doc.getTextFileUnicode();
      f.executeOperation({ operationType: 'deleteTable', operation: wasm => deleteTableControlAt(wasm, { sec: 0, ppi: f.table.paraIdx, ci: f.table.controlIdx }, f.pos()) });
      expect(f.doc.getTextFileUnicode()).not.toContain('값 0,0');
      f.undo(); expect(f.doc.getTextFileUnicode()).toBe(before);
    } finally { f.free(); }
  });
  it.each([2, 3])('깊이 %i의 Delete·표 삭제는 안쪽 표만 지우고 Undo/Redo·저장 재열기를 보존한다', async depth => {
    for (const route of ['delete-key', 'menu-object', 'menu-cell']) {
      const f = await nestedTableFixture(depth);
      try {
        if (route === 'menu-cell') f.select(false);
        const before = f.doc.getTextFileUnicode();
        expect(before).toContain('삭제 대상');
        f.run(route);
        const after = f.doc.getTextFileUnicode();
        expect(after).not.toContain('삭제 대상'); expect(after).toContain('바깥 앞뒤'); expect(after).toContain('옆 셀');
        if (depth === 3) expect(after).toContain('중간 표');
        expect(f.pos().cellPath).toEqual(f.ref.cellPath.slice(0, -1));
        expect(JSON.parse(f.doc.getTableDimensions(0, 0, f.ref.ci))).toMatchObject({ rowCount: 1, colCount: 2 });
        f.undo(); expect(f.doc.getTextFileUnicode()).toBe(before);
        f.redo(); expect(f.doc.getTextFileUnicode()).toBe(after);
        for (const format of ['hwp', 'hwpx']) {
          const artifact = consumeWasmDocumentExport(format === 'hwp' ? f.doc.exportHwpWithReport() : f.doc.exportHwpxWithReport());
          expect(artifact.contentLoss.count).toBe(0);
          const reopened = new HwpDocument(artifact.bytes);
          try { expect(reopened.getTextFileUnicode()).toBe(after); } finally { reopened.free(); }
        }
      } finally { f.doc.free(); }
    }
  });
  it('잘못된 안쪽 표 주소를 바깥 표 삭제로 대체하지 않는다', async () => {
    const f = await nestedTableFixture(2);
    try {
      const before = f.doc.getTextFileUnicode();
      const path = f.ref.cellPath.map(e => ({ ...e })); path[1].controlIndex = 999;
      expect(() => deleteTableControlAt(f.wasm, { ...f.ref, cellPath: path }, f.pos())).toThrow();
      expect(f.doc.getTextFileUnicode()).toBe(before);
    } finally { f.doc.free(); }
  });
});

it('shades nested or repeated table boxes just once on the same page while preserving separate tables',()=>{
  const boxes = [
    {pageIndex:4,x:18,y:64,w:90,h:20}, // the preceding table's apparent continuation
    {pageIndex:4,x:12,y:60,w:100,h:38},
    {pageIndex:4,x:12,y:60,w:100,h:38},
    {pageIndex:4,x:12,y:120,w:100,h:20},
    {pageIndex:5,x:18,y:64,w:90,h:20},
    {pageIndex:4,x:97,y:90,w:40,h:17}, // partially covered, extends beyond the outer table
  ];
  const subject={
    bodyTableAnchors:()=>boxes.map((_,ci)=>({sec:0,para:0,ci,off:ci})),
    firstPageOfParagraph:()=>4,
    tableCellBboxesInSpan:({ci}:{ci:number})=>[boxes[ci]],
  };
  const point=(charOffset:number)=>({sectionIndex:0,paragraphIndex:0,charOffset});
  const method=(InputHandler.prototype as any).bodyTableRectsInRange;
  const rects=method.call(subject,point(0),point(boxes.length),{from:4,to:5});
  expect(rects).toEqual([1,3,4,5].map(i=>{
    const {pageIndex,x,y,w:width,h:height}=boxes[i];return {pageIndex,x,y,width,height};
  }));
  expect(method.call(subject,point(0),point(1),{from:4,to:5})).toHaveLength(1);
});

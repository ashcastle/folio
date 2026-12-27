import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import init, { HwpDocument } from './core/rhwp.js';
import { EventBus } from './studio/src/core/event-bus';
import { WasmBridge } from './studio/src/core/wasm-bridge';
import type { SetCellBorderFillCommand } from './studio/src/engine/command';
import { CellBorderBgDialog } from './studio/src/ui/cell-border-bg-dialog';
import { TableCellPropsDialog } from './studio/src/ui/table-cell-props-dialog';
import { ParaShapeDialog } from './studio/src/ui/para-shape-dialog';

vi.mock('@/view/canvaskit-wasm-url', () => ({ default: 'canvaskit.wasm' }));
beforeAll(async () => { await init({ module_or_path: readFileSync('vendor/rhwp/core/rhwp_bg.wasm') }); });
afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); });

function fixture() {
  vi.useFakeTimers();
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  const wasm = new WasmBridge();
  wasm['doc'] = doc;
  return {doc, wasm};
}

function tableIndex(doc: HwpDocument) {
  const controls: {ctrlId: string; controlIndex: number}[] = JSON.parse(doc.getControls());
  const table = controls.find(item => item.ctrlId === 'tbl');
  if (!table) throw new Error('첫 문단의 표가 없습니다.');
  return table.controlIndex;
}

function roundTrips(doc: HwpDocument, check: (saved: HwpDocument) => void) {
  check(doc);
  for (const bytes of [doc.exportHwp(), doc.exportHwpx()]) {
    const saved = new HwpDocument(bytes);
    try { check(saved); } finally { saved.free(); }
  }
}

describe('한글 대화상자 → 문서 엔진 → 저장 → 다시 열기', () => {
  it('문단 탭 40pt는 실제 텍스트를 40pt 옮긴다 (#7670)', () => {
    const {doc, wasm} = fixture();
    try {
      doc.insertText(0, 0, 0, '\t가');
      const dialog = new ParaShapeDialog(wasm, new EventBus());
      dialog.show(JSON.parse(doc.getParaPropertiesAt(0, 0)));
      const input = dialog['tabResult'].tabPositionInput;
      input.value = '40';
      input.parentElement!.querySelector('button')!.click();
      const mods = dialog['collectMods']();
      dialog.hide();
      expect(mods.tabStops?.[0].position).toBe(8000);
      doc.applyParaFormat(0, 0, JSON.stringify(mods));
      roundTrips(doc, d => {
        expect(JSON.parse(d.getParaPropertiesAt(0, 0)).tabStops[0].position).toBe(8000);
        const x = (pos: number) => JSON.parse(d.getCursorRect(0, 0, pos)).x;
        expect(Math.abs(x(1) - x(0) - 40 * 96 / 72)).toBeLessThan(0.11);
      });
    } finally { doc.free(); }
  });

  it.each(['바깥쪽', '안쪽', '모두'])('서로 다른 셀의 %s만 바꾸고 취소·재실행해도 바탕색은 유지된다', preset => {
    const {doc, wasm} = fixture();
    try {
      doc.createTable(0, 0, 0, 2, 2);
      const ci = tableIndex(doc);
      const colors = ['#f01122', '#ffa801', '#0355b4', '#ab1001'];
      colors.forEach((fillColor, i) => wasm.setCellProperties(0, 0, ci, i, {fillType: 'solid', fillColor, patternType: i - 1}));
      const props = (d: HwpDocument, index: number) => JSON.parse(d.getCellOwnProperties(0, 0, tableIndex(d), index));
      const before = colors.map((_, i) => props(doc, i));
      const commands: SetCellBorderFillCommand[] = [];
      const input = {
        getCursorPosition: () => ({sectionIdx: 0, paraIdx: 0, charOffset: 0}),
        executeOperation: ({command}: {command: SetCellBorderFillCommand}) => {
          commands.push(command);
          return command.execute(wasm);
        },
      };
      const dialog = new CellBorderBgDialog(wasm, new EventBus(), {sec: 0, ppi: 0, ci}, 0,
        'each', {startRow: 0, startCol: 0, endRow: 1, endCol: 1}, {getInputHandler: () => input} as never);
      dialog.show();
      dialog['borderWidthSelect'].value = '15';
      dialog['borderColorInput'].value = '#114466';
      Array.from(document.querySelectorAll('button')).find(button => button.textContent === preset)!.click();
      dialog['onConfirm']();
      dialog.hide();
      expect(commands).toHaveLength(1);
      const check = (d: HwpDocument) => {
        colors.forEach((fillColor, i) => {
          const cell = props(d, i);
          expect(cell).toMatchObject({fillColor, patternType: i - 1});
          const outside = [i % 2 === 0, i % 2 === 1, i < 2, i >= 2];
          ['borderLeft', 'borderRight', 'borderTop', 'borderBottom'].forEach((key, side) => {
            const changed = preset === '모두' || (preset === '바깥쪽') === outside[side];
            expect(cell[key], `${i} ${key}`).toEqual(changed
              ? {type: 1, width: 15, color: '#114466'} : before[i][key]);
          });
        });
      };
      check(doc);
      commands[0].undo(wasm);
      expect(colors.map((_, i) => props(doc, i))).toEqual(before);
      commands[0].execute(wasm);
      roundTrips(doc, check);
      const size = new TableCellPropsDialog(wasm, new EventBus(), {sec: 0, ppi: 0, ci}, 0, 'table');
      size.show();
      size['onConfirm']();
      size.hide();
      roundTrips(doc, check);
    } finally { doc.free(); }
  });
});


import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import init, { HwpDocument } from './core/rhwp.js';
import { EventBus } from './studio/src/core/event-bus';
import { WasmBridge } from './studio/src/core/wasm-bridge';
import { ApplyCharFormatCommand, type InsertTextInHeaderFooterCommand, type InsertTextInFootnoteCommand } from './studio/src/engine/command';
import { onInput } from './studio/src/engine/input-handler-text';
import { routeEmbedRequest, type EmbedRpcHandlers } from './studio/src/embed/rpc-router';
import { Ruler } from './studio/src/view/ruler';

vi.mock('@/view/canvaskit-wasm-url', () => ({ default: 'canvaskit.wasm' }));
beforeAll(async () => { await init({module_or_path: readFileSync('vendor/rhwp/core/rhwp_bg.wasm')}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('한글 입력·서식·스크롤', () => {
  it.each(['header', 'footer', 'footnote'])('%s에 옛한자·이모지를 입력하고 취소·재실행할 때 커서를 문자 단위로 옮긴다 (#7978)', mode => {
    const cursorMoved = vi.fn();
    const insert = vi.fn();
    const remove = vi.fn();
    const wasm = {insertTextInHeaderFooter: insert, insertTextInFootnote: insert,
      deleteTextInHeaderFooter: remove, deleteTextInFootnote: remove} as unknown as WasmBridge;
    const record = vi.fn();
    const api = {active: true, wasm, cursor: {
      isInHeaderFooter: () => mode !== 'footnote', headerFooterMode: mode, isInFootnote: () => mode === 'footnote',
      hfSectionIdx: 0, hfParaIdx: 1, hfCharOffset: 2, hfPreviewPage: 0, hfApplyTo: 0, fnSectionIdx: 0, fnParaIdx: 0,
      fnControlIdx: 0, fnFootnoteIndex: 0, fnPageNum: 0, fnInnerParaIdx: 1, fnCharOffset: 2,
      setHfCursorPosition: cursorMoved, setFnCursorPosition: cursorMoved,
    }, getNonEmptyHeaderFooterSelection: () => null, afterEdit: vi.fn(), textarea: {value: '가𠀀😀나'}, executeOperation: record};
    onInput.call(api);
    expect(cursorMoved).toHaveBeenCalledWith(1, 6);
    const command: InsertTextInHeaderFooterCommand | InsertTextInFootnoteCommand = record.mock.calls[0][0].command;
    expect(command.editContext()).toMatchObject({charOffset: 6});
    command.undo(wasm);
    expect(remove.mock.calls[0].at(-1)).toBe(4);
    expect(command.editContext()).toMatchObject({charOffset: 2});
    command.execute(wasm);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(command.editContext()).toMatchObject({charOffset: 6});
  });

  it('본문 세 문단의 굵게·실행 취소·다시 실행은 각각 한 번만 묶어서 조판한다 (#10606)', () => {
    const doc = HwpDocument.createEmpty();
    const wasm = new WasmBridge();
    wasm['doc'] = doc;
    try {
      doc.createBlankDocument();
      for (let i = 0; i < 3; ++i) {
        if (i) doc.splitParagraph(0, i - 1, 2);
        doc.insertText(0, i, 0, '한글');
      }
      const start = {sectionIndex: 0, paragraphIndex: 0, charOffset: 0};
      const cmd = new ApplyCharFormatCommand(start, {...start, paragraphIndex: 2, charOffset: 2}, {bold: true});
      const batch = vi.spyOn(wasm, 'runInBatch');
      const bold = () => [0, 1, 2].map(i => wasm.getCharPropertiesAt(0, i, 0).bold);
      cmd.execute(wasm);
      expect(bold()).toEqual([true, true, true]);
      cmd.undo(wasm);
      expect(bold()).toEqual([false, false, false]);
      cmd.execute(wasm);
      expect(bold()).toEqual([true, true, true]);
      expect(batch).toHaveBeenCalledTimes(3);
    } finally { doc.free(); }
  });

  it('두 번째 문단에서 실패하면 이미 바꾼 문단의 서식을 모두 복원한다', () => {
    const doc = HwpDocument.createEmpty();
    const wasm = new WasmBridge();
    wasm['doc'] = doc;
    try {
      doc.createBlankDocument();
      doc.insertText(0, 0, 0, '가나다라');
      doc.splitParagraph(0, 0, 2);
      const start = {sectionIndex: 0, paragraphIndex: 0, charOffset: 0};
      const cmd = new ApplyCharFormatCommand(start, {...start, paragraphIndex: 1, charOffset: 2}, {bold: true});
      const batch = vi.spyOn(wasm, 'runInBatch');
      const apply = wasm.applyCharFormat.bind(wasm);
      const fail = vi.spyOn(wasm, 'applyCharFormat').mockImplementationOnce(apply)
        .mockImplementationOnce((...args) => {
          apply(...args);
          throw new Error('두 번째 문단');
        });
      const bold = () => [0, 1].map(i => wasm.getCharPropertiesAt(0, i, 0).bold);
      expect(() => cmd.execute(wasm)).toThrow('글자 서식을 적용하지 못했습니다.');
      expect(fail).toHaveBeenCalledTimes(2);
      expect(batch).toHaveBeenCalledTimes(2);
      expect(bold()).toEqual([false, false]);
      fail.mockRestore();
      const single = new ApplyCharFormatCommand(start, {...start, charOffset: 2}, {bold: true});
      single.execute(wasm);
      expect(bold()).toEqual([true, false]);
      single.undo(wasm);
      expect(bold()).toEqual([false, false]);
      expect(batch).toHaveBeenCalledTimes(2);
    } finally { doc.free(); }
  });

  it('SVG 내보내기는 화면에서만 보이는 누름틀 안내와 인쇄할 본문을 구분한다 (#7715)', async () => {
    const doc = HwpDocument.createEmpty();
    try {
      doc.createBlankDocument();
      doc.insertText(0, 0, 0, '한글');
      doc.insertClickHereField(0, 0, 2, '안내문', '', '작성자', true);
      const render = vi.fn(async (page: number, profile?: string) => profile === undefined
        ? doc.renderPageSvg(page) : doc.renderPageSvgWithProfile(page, profile));
      const route = (params: unknown) => routeEmbedRequest('getPageSvg', params, {getPageSvg: render} as unknown as EmbedRpcHandlers);
      const text = (svg: unknown) => [...String(svg).matchAll(/>([^<>\n]+)<\/text>/g)].map(m => m[1]).join('');
      expect(await route({})).toBe(doc.renderPageSvg(0));
      for (const profile of ['screen', 'fastPreview']) {
        expect(text(await route({profile}))).toBe('한글안내문');
      }
      for (const profile of ['print', 'highQuality']) {
        expect(text(await route({page: 0, profile}))).toBe('한글');
      }
      for (const profile of ['PRINT', '', 0, null, {}]) {
        await expect(route({profile})).rejects.toThrow();
      }
      expect(render).toHaveBeenCalledTimes(5);
    } finally { doc.free(); }
  });

  it('눈금자는 스크롤과 같은 프레임에 두 축을 한 번만 그린다 (#9266)', () => {
    const scheduled = new Map<number, FrameRequestCallback>();
    let next = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { scheduled.set(++next, callback); return next; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => scheduled.delete(id));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const bus = new EventBus();
    let x = 6;
    const view = {getScrollX: () => x, getScrollY: () => 12};
    const ruler = new Ruler(document.createElement('canvas'), document.createElement('canvas'), document.createElement('div'),
      bus, {} as never, {} as never, view as never);
    const paint = vi.spyOn(ruler, 'update');
    try {
      bus.emit('viewport-scroll', 12, x);
      expect(paint).toHaveBeenCalledTimes(1);
      expect(scheduled.size).toBe(0);
      bus.emit('viewport-scroll', 12, x);
      expect(paint).toHaveBeenCalledTimes(1);
      bus.emit('zoom-changed', 1.25);
      bus.emit('viewport-scroll', 12, x);
      expect(paint).toHaveBeenCalledTimes(2);
      x = 20;
      bus.emit('viewport-scroll', 12, x);
      expect(paint).toHaveBeenCalledTimes(3);
    } finally { ruler.dispose(); }
    bus.emit('viewport-scroll', 12, 40);
    expect(scheduled.size).toBe(0);
    expect(paint).toHaveBeenCalledTimes(3);
  });
});


import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfDocumentModel, PdfEdits, PdfPageInfo } from './pdf-types';
import { PdfEditor } from './pdf-editor';

const mocks = vi.hoisted(() => ({ open: vi.fn(), export: vi.fn(), getDocument: vi.fn(), render: vi.fn(), text: vi.fn() }));
vi.mock('./pdf-codec', () => ({ openPdf: mocks.open, exportPdf: mocks.export }));
vi.mock('./pdf-stamp-dialog', () => ({ stampLibrary(dialog: HTMLDialogElement, place: (asset: unknown) => void) {
  dialog.innerHTML = '<button data-test-stamp>테스트 인감</button><button data-close>닫기</button>';
  dialog.querySelector('[data-test-stamp]')!.addEventListener('click', () => place({ data: 'data:image/png;base64,iVBORw0KGgo=', width: 200, height: 100 }));
} }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: mocks.getDocument, TextLayer: class {
  textDivs: HTMLElement[] = [];
  constructor(private options: {textContentSource:{items:{str:string}[]};container:HTMLElement}) {}
  async render() { this.textDivs=this.options.textContentSource.items.map(item=>{const span=document.createElement('span');span.textContent=item.str;this.options.container.append(span);return span;}); }
  cancel() {}
} }));

function deferred<T>() { let resolve!: (value: T) => void, reject!: (reason: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const page = (sourceIndex = 0): PdfPageInfo => ({ sourceIndex, x: 20, y: 30, width: 300, height: 400, rotation: 0 });
const model = (id = 1): PdfDocumentModel => ({ source: new Uint8Array([id, 2, 3]), renderBytes: new Uint8Array([id]), pages: [page(), page(1)], marks: [], warnings: [], readOnly: false });
function viewport(info: PdfPageInfo, scale: number, rotation: number) {
  const { x, y, width: w, height: h } = info;
  const transform = rotation === 90 ? [0, scale, scale, 0, -y * scale, -x * scale]
    : rotation === 180 ? [-scale, 0, 0, scale, (x + w) * scale, -y * scale]
      : rotation === 270 ? [0, -scale, -scale, 0, (y + h) * scale, (x + w) * scale] : [scale, 0, 0, -scale, -x * scale, (y + h) * scale];
  const [a, b, c, d, e, f] = transform;
  return { scale, rotation, transform, width: (rotation % 180 ? h : w) * scale, height: (rotation % 180 ? w : h) * scale,
    convertToPdfPoint: (px: number, py: number) => [(d * (px - e) - c * (py - f)) / (a * d - b * c), (-b * (px - e) + a * (py - f)) / (a * d - b * c)],
    convertToViewportPoint: (px: number, py: number) => [a * px + c * py + e, b * px + d * py + f],
  };
}
let host: HTMLElement, editor: PdfEditor, models: Map<number, PdfDocumentModel>, tasks: { destroy: ReturnType<typeof vi.fn>; getPage: ReturnType<typeof vi.fn> }[];
beforeEach(() => {
  vi.clearAllMocks(); models = new Map([[1, model()], [2, model(2)]]); tasks = [];
  host = document.createElement('div'); document.body.append(host);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: (text: string) => ({ width: [...text].length * 7 }), font: '' } as unknown as CanvasRenderingContext2D);
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([0, 1, 0, 0, 4]))));
  mocks.open.mockImplementation(async (bytes: Uint8Array) => { const value = models.get(bytes[0]); if (!value) throw new Error('손상된 PDF'); return value; });
  mocks.export.mockImplementation(async () => new Uint8Array([37, 80, 68, 70]));
  mocks.render.mockImplementation(() => Promise.resolve());
  mocks.text.mockImplementation(async () => ({items:[],styles:{}}));
  mocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => {
    const source = models.get(data[0])!;
    const getPage = vi.fn(async (number: number) => ({ getViewport: ({ scale, rotation }: { scale: number; rotation: number }) => viewport(source.pages[number - 1], scale, rotation),
      render: (params: unknown) => ({ promise: mocks.render(params), cancel: vi.fn() }), getTextContent: () => mocks.text(source.source[0],number), cleanup: vi.fn() }));
    const task = { promise: Promise.resolve({ numPages: source.pages.length, getPage }), destroy: vi.fn(async () => {}), getPage }; tasks.push(task); return task;
  });
  editor = new PdfEditor(host);
});
afterEach(() => { editor?.destroy(); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const load = () => editor.load(models.get(1)!.source, 'sample.pdf');
const action = (id: string) => host.querySelector<HTMLButtonElement>(`[data-pdf-action="${id}"]`)!;
function pointer(target: Element, type: string, x: number, y: number, buttons=type==='pointerup'?0:1) { const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: x, clientY: y }); Object.defineProperty(event, 'pointerId', { value: 1 }); target.dispatchEvent(event); }
async function highlight() { await editor.command('highlight'); const surface = host.querySelector('.pdf-page')!; pointer(surface, 'pointerdown', 40, 40); pointer(surface, 'pointermove', 120, 65); pointer(surface, 'pointerup', 120, 65); }
async function chooseStamp() { await editor.command('stamps'); host.querySelector<HTMLButtonElement>('[data-test-stamp]')!.click(); }
async function marks() { await editor.export(); return (mocks.export.mock.lastCall![1] as PdfEdits).marks; }

describe('PDF editor transactions and rendered coordinates', () => {
  it('opens each page at the top and keeps page keys out of fields and inactive editors', async()=>{
    await load();
    const view=host.querySelector<HTMLElement>('.pdf-scroll')!;
    const press=(el:HTMLElement,key:string)=>el.dispatchEvent(new KeyboardEvent('keydown',{key,cancelable:true,bubbles:true}));
    view.scrollTop=387;view.scrollLeft=90;
    expect(press(host.querySelector('.pdf-page-number')!,'PageDown')).toBe(true);
    host.hidden=true;
    expect(press(document.body,'End')).toBe(true);
    host.hidden=false;
    expect(press(view,'PageDown')).toBe(false);
    await vi.waitFor(()=>expect(editor.context().currentPage).toBe(2));
    expect([view.scrollTop,view.scrollLeft]).toEqual([0,0]);
    expect(press(document.body,'Home')).toBe(false);
    await vi.waitFor(()=>expect(editor.context().currentPage).toBe(1));
    expect(editor.context().dirty).toBe(false);
  });
  it('fits mixed orientations, keeps marks selected on zoom and respects a manual zoom',async()=>{
    models.get(1)!.pages[1].rotation=90;
    await load();
    const view=host.querySelector<HTMLElement>('.pdf-scroll')!;
    Object.defineProperties(view,{clientWidth:{value:402},clientHeight:{value:270}});
    const paper=()=>host.querySelector<HTMLElement>('.pdf-page')!;
    await editor.command('page-fit');
    expect(parseFloat(paper().style.height)).toBeLessThanOrEqual(270);
    expect(action('page-fit').getAttribute('aria-pressed')).toBe('true');
    await editor.command('next');
    expect(parseFloat(paper().style.width)).toBeGreaterThan(parseFloat(paper().style.height));
    expect(parseFloat(paper().style.height)).toBeLessThanOrEqual(270);
    await editor.command('width');
    expect(parseFloat(paper().style.width)).toBeCloseTo(400);
    expect(editor.context().dirty).toBe(false);
    await chooseStamp();pointer(paper(),'pointerdown',85,100);
    await editor.setZoom(1.4);
    expect(host.querySelector('[data-mark]')?.getAttribute('aria-selected')).toBe('true');
    expect(action('width').getAttribute('aria-pressed')).toBe('false');
    await editor.command('previous');
    expect(editor.context().zoom).toBe(1.4);
    expect(action('delete').disabled).toBe(true);
  });
  it('resets an invalid page number without losing the visible page',async()=>{
    await load();
    const input=host.querySelector<HTMLInputElement>('.pdf-page-number')!;
    input.value='12';input.dispatchEvent(new Event('change'));
    expect(input.value).toBe('1');
    expect(host.querySelector('.pdf-notice')!.textContent).toContain('1~2');
    await editor.command('next');
    const notice=host.querySelector('.pdf-notice')!;
    expect(notice.textContent).not.toContain('1~2');
    await editor.command('ink');
    expect(notice.textContent).toContain('펜 색상');
    await editor.command('highlight');
    expect(notice.textContent).toContain('강조할 영역');
    await editor.command('select');
    expect(notice.textContent).not.toContain('강조할 영역');
    expect(editor.context().dirty).toBe(false);
  });
  it('keeps startup lazy, renders only the current page, and caps canvas memory', async () => {
    await editor.ready; expect(mocks.open).not.toHaveBeenCalled(); expect(mocks.getDocument).not.toHaveBeenCalled();
    models.get(1)!.pages[0] = { ...page(), width: 10000, height: 10000 };
    await load(); expect(tasks[0].getPage.mock.calls).toEqual([[1]]);
    const canvas = host.querySelector('canvas')!; expect(canvas.width * canvas.height).toBeLessThanOrEqual(8_000_000);
    await editor.command('next'); expect(tasks[0].getPage.mock.calls).toEqual([[1], [2]]); expect(editor.context().currentPage).toBe(2);
    expect(mocks.getDocument).toHaveBeenCalledWith(expect.objectContaining({ cMapPacked: true, cMapUrl: expect.stringContaining('/pdfjs/cmaps/'), wasmUrl: expect.stringContaining('/pdfjs/wasm/') }));
    expect(models.get(1)!.source).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('preserves the prior view and dirty edits when parsing or staged rendering fails', async () => {
    await load(); await highlight(); const before = editor.context(), surface = host.querySelector('.pdf-page');
    await expect(editor.load(new Uint8Array([9]), 'broken.pdf')).rejects.toThrow('손상');
    expect(editor.context()).toEqual(before); expect(host.querySelector('.pdf-page')).toBe(surface);
    mocks.render.mockRejectedValueOnce(new Error('render failure'));
    await expect(editor.load(new Uint8Array([2]), 'bad-render.pdf')).rejects.toThrow('render failure');
    expect(editor.context()).toEqual(before); expect(host.querySelector('.pdf-page')).toBe(surface); expect(tasks[0].destroy).not.toHaveBeenCalled(); expect(tasks[1].destroy).toHaveBeenCalled();
  });

  it('applies highlights in cropped PDF coordinates and supports undo, redo, rotation and deletion', async () => {
    await load(); await highlight(); await editor.export();
    const edits = mocks.export.mock.lastCall![1] as PdfEdits;
    expect(edits.marks[0]).toMatchObject({ kind: 'highlight' });
    for (const [key, expected] of Object.entries({ x: 50, y: 381.25, width: 60, height: 18.75 })) expect(edits.marks[0][key as 'x']).toBeCloseTo(expected);
    expect(models.get(1)!.marks).toEqual([]); expect(editor.context()).toMatchObject({ dirty: true, canUndo: true });
    await editor.command('undo'); expect(host.querySelector('[data-mark]')).toBeNull(); expect(editor.context().dirty).toBe(false);
    await editor.command('redo'); expect(host.querySelector('[data-mark]')).not.toBeNull();
    await editor.command('rotate');
    const transform=host.querySelector<HTMLElement>('[data-mark]')!.style.transform;
    const matrix=transform.match(/^matrix\(([^)]+)\)$/)?.[1].split(',').map(Number);
    expect(matrix).toHaveLength(6);
    // Verify rotation, scale and translation independently of CSS whitespace/rounding.
    for (const [i,n] of [0,4/3,-4/3,0,1480/3,40].entries()) expect(matrix![i]).toBeCloseTo(n,i<4?5:3);
    await editor.command('undo'); const mark = host.querySelector<HTMLElement>('[data-mark]')!; mark.focus(); await editor.command('delete'); expect(host.querySelector('[data-mark]')).toBeNull();
  });

  it('does not mark newer edits saved and rejects an export from a replaced document', async () => {
    await load(); await highlight(); const pending = deferred<Uint8Array>(); mocks.export.mockReturnValueOnce(pending.promise);
    const saving = editor.export(); await vi.waitFor(() => expect(mocks.export).toHaveBeenCalledOnce());
    await editor.command('rotate'); pending.resolve(new Uint8Array([7])); const result = await saving;
    expect(editor.notifySaved(result.revision)).toBe(false); expect(editor.context().dirty).toBe(true);
    const current = await editor.export(); expect(editor.notifySaved(current.revision)).toBe(true); expect(editor.context().dirty).toBe(false);
    const stale = deferred<Uint8Array>(); mocks.export.mockReturnValueOnce(stale.promise); const exporting = editor.export(), rejected = expect(exporting).rejects.toThrow('저장 중 PDF');
    await vi.waitFor(() => expect(mocks.export).toHaveBeenCalledTimes(3)); await editor.load(new Uint8Array([2]), 'second.pdf'); stale.resolve(new Uint8Array([8])); await rejected;
  });

  it('compares undo and redo with the PDF actually written while edits continued',async()=>{
    await load();await highlight();
    const pending=deferred<Uint8Array>();mocks.export.mockReturnValueOnce(pending.promise);
    const saving=editor.export();
    await vi.waitFor(()=>expect(mocks.export).toHaveBeenCalledOnce());
    await editor.command('undo');expect(editor.context().dirty).toBe(false);
    await editor.export({recovery:true});
    pending.resolve(new Uint8Array([7]));const saved=await saving;
    expect(editor.notifySaved(saved.revision)).toBe(false);
    expect(editor.context().dirty).toBe(true);
    await editor.command('redo');expect(editor.context().dirty).toBe(false);
    await editor.command('undo');expect(editor.context().dirty).toBe(true);
    const next=await editor.export();expect(editor.notifySaved(next.revision)).toBe(true);
    expect(editor.context().dirty).toBe(false);
  });

  it('protects dialog input and Korean composition, embeds the local TTF, and cancels without changes', async () => {
    await load(); await editor.command('text'); pointer(host.querySelector('.pdf-page')!, 'pointerdown', 60, 80);
    const dialog = host.querySelector('dialog')!, text = dialog.querySelector('textarea')!;
    expect(editor.context().dirty).toBe(false); text.value = '한글 메모'; text.dispatchEvent(new Event('input', { bubbles: true }));
    expect(editor.context().dirty).toBe(true); dialog.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    expect(await editor.export({ recovery: true })).toBeNull(); await expect(editor.export()).rejects.toThrow('표시 편집');
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); expect(host.querySelector('dialog')).toBe(dialog);
    dialog.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector('dialog')).toBeNull());
    const saved = await editor.export(); expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/pdfjs/fonts/FolioSans-Regular.ttf' }));
    expect(mocks.export.mock.lastCall![2]).toEqual(new Uint8Array([0, 1, 0, 0, 4])); expect(mocks.export.mock.lastCall![1].marks[0]).toMatchObject({ text: '한글 메모', height: 12 * 1.448 + 4 });
    expect(editor.notifySaved(saved.revision)).toBe(true);
    host.querySelector<HTMLElement>('[data-mark]')!.focus(); await editor.command('edit'); const edit = host.querySelector('dialog')!; const area = edit.querySelector('textarea')!; area.value = '취소'; area.dispatchEvent(new Event('input', { bubbles: true })); edit.querySelector<HTMLButtonElement>('[data-cancel]')!.click();
    expect(editor.context().dirty).toBe(false); expect(host.querySelector('[data-mark]')!.textContent).toBe('한글 메모');
  });

  it('uses isolated toolbar actions and prevents duplicate keyboard undo', async () => {
    await load(); await highlight(); expect(host.querySelector('[data-action]')).toBeNull();
    const global = vi.fn(); document.addEventListener('keydown', global);
    host.querySelector<HTMLElement>('[data-mark]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(editor.context().canUndo).toBe(false)); expect(global).not.toHaveBeenCalled(); document.removeEventListener('keydown', global);
    action('redo').click(); await vi.waitFor(() => expect(editor.context().canUndo).toBe(true));
  });

  it('clears the selection outline on a blank click and restores it on keyboard focus', async () => {
    await load(); await highlight(); await editor.command('select');
    const mark = host.querySelector<HTMLElement>('[data-mark]')!;
    expect(mark.getAttribute('aria-selected')).toBe('true');
    pointer(host.querySelector('.pdf-page')!, 'pointerdown', 300, 300);
    expect(mark.getAttribute('aria-selected')).toBe('false'); expect(action('delete').disabled).toBe(true);
    mark.focus(); expect(document.activeElement).toBe(mark);
    expect(mark.getAttribute('aria-selected')).toBe('true'); expect(action('delete').disabled).toBe(false);
  });

  it('keeps read-only PDFs viewable while refusing edits and preserves their source save', async () => {
    models.get(1)!.readOnly = true; await load(); expect(action('text').disabled).toBe(true); expect(action('rotate').disabled).toBe(true);
    await expect(editor.command('highlight')).rejects.toThrow('읽기 전용'); await editor.command('next'); expect(editor.context().currentPage).toBe(2);
    await editor.export(); expect(fetch).not.toHaveBeenCalled(); expect(mocks.export.mock.lastCall![0]).toBe(models.get(1));
  });

  it('ignores a superseded load and an old page render without leaving the new document busy', async () => {
    await load(); const pending = deferred<PdfDocumentModel>(); mocks.open.mockReturnValueOnce(pending.promise);
    const stale = editor.load(new Uint8Array([1]), 'old.pdf'), rejected = expect(stale).rejects.toThrow('다른 PDF');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2)); const newer = await editor.load(new Uint8Array([2]), 'new.pdf');
    pending.resolve(model()); await rejected; expect(editor.context()).toEqual(newer);
    const painting = deferred<void>(); mocks.render.mockReturnValueOnce(painting.promise);
    const zooming = editor.setZoom(2); await vi.waitFor(() => expect(host.querySelector('.pdf-editor')!.getAttribute('aria-busy')).toBe('true'));
    await vi.waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(3));
    await editor.load(new Uint8Array([1]), 'last.pdf'); const scene = host.querySelector('.pdf-page'); painting.resolve(); await zooming;
    expect(host.querySelector('.pdf-page')).toBe(scene); expect(editor.context().zoom).toBe(1); expect(host.querySelector('.pdf-editor')!.getAttribute('aria-busy')).toBe('false');
    editor.destroy(); await expect(editor.export()).rejects.toThrow('닫혔습니다'); expect(host.children).toHaveLength(0);
  });
});

const findInput=()=>host.querySelector<HTMLInputElement>('.pdf-find input')!;
const findStatus=()=>host.querySelector('.pdf-find-status')!.textContent;
function search(value:string){findInput().value=value;findInput().dispatchEvent(new Event('input',{bubbles:true}));}
function findKey(key:string,shiftKey=false,isComposing=false){findInput().dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,isComposing,bubbles:true,cancelable:true}));}

describe('PDF whole-document search',()=>{
  it('finds Korean on every page, wraps navigation and preserves copy text and saved state',async()=>{
    mocks.text.mockImplementation(async (_doc:number,page:number)=>({items:page===1?[{str:'한글 '},{str:'확인 한글',hasEOL:true}]:[{str:'둘째 쪽 한글'}],styles:{}}));
    await load();const before=editor.context(),original=host.querySelector('.pdf-text-layer')!.textContent;
    await editor.command('search');search('한글');await vi.waitFor(()=>expect(findStatus()).toBe('1 / 3개'));
    expect(host.querySelector('.pdf-text-layer')!.textContent).toBe(original);
    findKey('Enter');await vi.waitFor(()=>expect(findStatus()).toBe('2 / 3개'));
    findKey('Enter');await vi.waitFor(()=>expect(editor.context().currentPage).toBe(2));expect(findStatus()).toBe('3 / 3개');
    findKey('Enter');await vi.waitFor(()=>expect(editor.context().currentPage).toBe(1));expect(findStatus()).toBe('1 / 3개');
    findKey('Enter',true);await vi.waitFor(()=>expect(editor.context().currentPage).toBe(2));
    expect(editor.context()).toMatchObject({dirty:false,revision:before.revision,canUndo:false});
    findKey('Escape');expect(host.querySelector<HTMLElement>('.pdf-find')!.hidden).toBe(true);expect(host.querySelector('.pdf-find-layer')).toBeNull();
    await editor.command('search');await vi.waitFor(()=>expect(findStatus()).toBe('3 / 3개'));
  });
  it('defers Korean composition and permits searching read-only PDFs',async()=>{
    models.get(1)!.readOnly=true;mocks.text.mockResolvedValue({items:[{str:'한글 한글'}],styles:{}});
    await load();await editor.command('search');findInput().dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));search('한글');
    await new Promise(resolve=>setTimeout(resolve,180));expect(mocks.text).toHaveBeenCalledTimes(1);
    findKey('Enter',false,true);expect(editor.context().currentPage).toBe(1);
    findInput().dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));await vi.waitFor(()=>expect(findStatus()).toBe('1 / 4개'));
    expect(action('search').disabled).toBe(false);expect(editor.context().dirty).toBe(false);
  });
  it('discards stale results after changing the query or replacing the PDF',async()=>{
    const pending=deferred<{items:{str:string}[];styles:object}>();
    mocks.text.mockImplementation(async (doc:number,page:number)=>doc===1&&page===2?pending.promise:{items:[{str:doc===1?'이전 새 검색':'다른 문서'}],styles:{}});
    await load();await editor.command('search');search('이전');await vi.waitFor(()=>expect(mocks.text).toHaveBeenCalledWith(1,2));
    search('새 검색');pending.resolve({items:[{str:'이전'}],styles:{}});await vi.waitFor(()=>expect(findStatus()).toBe('1 / 1개'));expect(editor.context().currentPage).toBe(1);
    search('이전');await editor.load(new Uint8Array([2]),'new.pdf');await new Promise(resolve=>setTimeout(resolve,180));
    expect(host.querySelector<HTMLElement>('.pdf-find')!.hidden).toBe(true);expect(findInput().value).toBe('');expect(editor.context()).toMatchObject({currentPage:1,dirty:false});
  });
  it('includes Folio text annotations and returns no results for an absent phrase',async()=>{
    models.get(1)!.marks=[{id:'note',kind:'text',sourceIndex:1,x:30,y:40,width:100,height:40,text:'추가한 한글 메모',fontSize:12,color:'#111111'}];
    await load();await editor.command('search');search('한글');await vi.waitFor(()=>expect(editor.context().currentPage).toBe(2));expect(findStatus()).toBe('1 / 1개');
    search('없는 문구');await vi.waitFor(()=>expect(findStatus()).toBe('결과 없음'));expect(host.querySelector<HTMLButtonElement>('[data-find=next]')!.disabled).toBe(true);
  });
  it('does not display a pending search page after the finder closes',async()=>{
    mocks.text.mockImplementation(async (_doc:number,page:number)=>({items:[{str:page===2?'찾을 문구':'첫 쪽'}],styles:{}}));
    await load();const before=host.querySelector('.pdf-page'),pending=deferred<void>();mocks.render.mockReturnValueOnce(pending.promise);
    await editor.command('search');search('찾을 문구');await vi.waitFor(()=>expect(mocks.render).toHaveBeenCalledTimes(2));
    findKey('Escape');pending.resolve();await vi.waitFor(()=>expect(action('next').disabled).toBe(false));
    expect(editor.context().currentPage).toBe(1);expect(host.querySelector('.pdf-page')).toBe(before);expect(host.querySelector('.pdf-find-layer')).toBeNull();
  });
  it('reports failed text extraction and allows retry without cached failure',async()=>{
    mocks.text.mockImplementation(async (_doc:number,page:number)=>{if(page===2)throw new Error('text unavailable');return {items:[{str:'첫 쪽'}],styles:{}};});
    await load();await editor.command('search');search('문구');await vi.waitFor(()=>expect(findStatus()).toContain('text unavailable'));
    expect(editor.context().currentPage).toBe(1);mocks.text.mockResolvedValue({items:[{str:'문구'}],styles:{}});
    search('문구');await vi.waitFor(()=>expect(findStatus()).toBe('1 / 1개'));expect(editor.context().currentPage).toBe(2);
  });
});

describe('PDF photos and pen',()=>{
 it('draws editable vector strokes and dots, defers recovery while drawing, and undoes without touching the original',async()=>{
  await load();await editor.command('ink');const page=host.querySelector('.pdf-page')!;
  pointer(page,'pointerdown',50,70);expect(await editor.export({recovery:true})).toBeNull();pointer(page,'pointermove',100,95);pointer(page,'pointermove',140,70);pointer(page,'pointerup',140,70);
  expect(host.querySelector('svg path')?.getAttribute('stroke')).toBe('#cc0000');await editor.export();
  const edits=mocks.export.mock.lastCall![1] as PdfEdits;expect(edits.marks[0]).toMatchObject({kind:'ink',lineWidth:2});expect(edits.marks[0].points!.length).toBeGreaterThan(2);
  await editor.command('undo');expect(host.querySelector('[data-mark]')).toBeNull();expect(editor.context().dirty).toBe(false);await editor.command('redo');expect(host.querySelector('svg path')).not.toBeNull();
  pointer(page,'pointerdown',200,180);pointer(page,'pointerup',200,180);await editor.export();expect(mocks.export.mock.lastCall![1].marks).toHaveLength(2);
  expect(models.get(1)!.marks).toEqual([]);
 });
 it.each([0,90,180,270])('moves and proportionally resizes inserted images at %i degrees with one undo per drag',async(rotation)=>{
  models.get(1)!.pages[0].rotation=rotation as 0|90|180|270;
  models.get(1)!.marks=[{id:'photo',sourceIndex:0,kind:'image',x:80,y:120,width:80,height:60,text:'',fontSize:12,color:'#000000',imageData:'data:image/png;base64,iVBORw0KGgo='}];
  await load();const image=host.querySelector<HTMLElement>('[data-mark]')!;image.focus();const handle=host.querySelector('[data-resize]')!;expect(handle).not.toBeNull();
  pointer(image,'pointerdown',120,220);pointer(host.querySelector('.pdf-page')!,'pointermove',140,210);pointer(host.querySelector('.pdf-page')!,'pointerup',140,210);
  await editor.export();const moved=mocks.export.mock.lastCall![1].marks[0];expect([moved.x,moved.y]).not.toEqual([80,120]);expect(moved.width).toBe(80);
  await editor.command('undo');expect(editor.context().dirty).toBe(false);
  host.querySelector<HTMLElement>('[data-mark]')!.focus();
  // The image rotates with the page. Drag along the visible handle diagonal.
  const [dx,dy]=rotation===90?[-30,40]:rotation===180?[-40,-30]:rotation===270?[30,-40]:[40,30];
  const surface=host.querySelector('.pdf-page')!;
  const dragHandle=(mx:number,my:number)=>{
    pointer(host.querySelector('[data-resize]')!,'pointerdown',120,220);
    pointer(surface,'pointermove',120+mx,220+my);
    pointer(surface,'pointerup',120+mx,220+my);
  };
  dragHandle(-dy,dx);
  expect(editor.context()).toMatchObject({dirty:false,canUndo:false,canRedo:true});
  expect((await marks())[0].width).toBe(80);
  dragHandle(dx,dy);
  const resized=(await marks())[0];expect(resized.width).toBeGreaterThan(80);expect(resized.width/resized.height).toBeCloseTo(4/3);await editor.command('undo');expect(editor.context().dirty).toBe(false);
 });
 it('disables photos, pen and stamps for signed PDFs',async()=>{
  models.get(1)!.readOnly=true;await load();for(const id of ['image','ink','stamps']){expect(action(id).disabled).toBe(true);await expect(editor.command(id)).rejects.toThrow('읽기 전용');}
 });
 it('selects, moves and resizes an existing stamp while stamping, without adding another copy',async()=>{
  await load(); await chooseStamp(); const surface=host.querySelector('.pdf-page')!;
  expect(action('stamps').getAttribute('aria-pressed')).toBe('true');
  pointer(surface,'pointerdown',100,120);pointer(surface,'pointerup',100,120);
  const original=(await marks())[0];expect(original).toMatchObject({kind:'image',width:80,height:40});
  const stamp=host.querySelector<HTMLElement>('[data-mark]')!;
  pointer(stamp,'pointerdown',100,120);pointer(surface,'pointermove',125,140);pointer(surface,'pointerup',125,140);
  const moved=(await marks())[0];expect(await marks()).toHaveLength(1);expect(moved.x).not.toBe(original.x);expect(action('select').getAttribute('aria-pressed')).toBe('true');
  const handle=host.querySelector('[data-resize]')!;
  pointer(handle,'pointerdown',140,140);pointer(surface,'pointermove',170,170);pointer(surface,'pointerup',170,170);
  const resized=(await marks())[0];expect(await marks()).toHaveLength(1);expect(resized.width).toBeGreaterThan(moved.width);expect(resized.width/resized.height).toBeCloseTo(2);
  await editor.command('undo');expect((await marks())[0]).toEqual(moved);
  await editor.command('undo');expect((await marks())[0]).toEqual(original);
  expect(host.contains(document.activeElement)).toBe(true);
 });
 it('ignores Control-click and secondary touch while placing a stamp',async()=>{
  await load();await chooseStamp();const page=host.querySelector('.pdf-page')!;
  for (const ctrlKey of [true,false]) {
    const event=new MouseEvent('pointerdown',{bubbles:true,button:0,buttons:1,ctrlKey,clientX:80,clientY:100});
    Object.defineProperty(event,'isPrimary',{value:ctrlKey});page.dispatchEvent(event);
  }
  expect(await marks()).toHaveLength(0);expect(editor.context().dirty).toBe(false);
 });
 it('keeps repeated stamping on blank space and exits with Escape even when focus has left the PDF',async()=>{
  await load();await chooseStamp();const surface=host.querySelector('.pdf-page')!;
  pointer(surface,'pointerdown',80,100);pointer(surface,'pointerup',80,100);
  pointer(surface,'pointerdown',200,200);pointer(surface,'pointerup',200,200);
  expect(await marks()).toHaveLength(2);
  document.body.tabIndex=-1;document.body.focus();
  const escape=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});document.body.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);expect(action('select').getAttribute('aria-pressed')).toBe('true');expect(action('stamps').getAttribute('aria-pressed')).toBe('false');
  pointer(surface,'pointerdown',260,250);pointer(surface,'pointerup',260,250);expect(await marks()).toHaveLength(2);
 });
 it('handles Escape from a PDF number field but leaves hidden PDFs and other modal dialogs alone',async()=>{
  await load();await chooseStamp();host.hidden=true;
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));expect(action('stamps').getAttribute('aria-pressed')).toBe('true');
  host.hidden=false;const dialog=document.createElement('dialog');dialog.open=true;document.body.append(dialog);
  const escape=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});dialog.dispatchEvent(escape);expect(escape.defaultPrevented).toBe(false);expect(action('stamps').getAttribute('aria-pressed')).toBe('true');dialog.remove();
  const input=host.querySelector<HTMLInputElement>('.pdf-page-number')!;input.focus();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));expect(action('select').getAttribute('aria-pressed')).toBe('true');
 });
 it('cancels a resize preview with Escape and releases capture without committing or blocking export',async()=>{
  models.get(1)!.marks=[{id:'stamp',sourceIndex:0,kind:'image',x:80,y:120,width:80,height:40,text:'',fontSize:12,color:'#000000',imageData:'data:image/png;base64,iVBORw0KGgo='}];
  await load();host.querySelector<HTMLElement>('[data-mark]')!.focus();
  const surface=host.querySelector<HTMLElement>('.pdf-page')!;
  Object.defineProperty(surface,'setPointerCapture',{configurable:true,value:vi.fn()});Object.defineProperty(surface,'hasPointerCapture',{configurable:true,value:()=>true});const release=vi.fn();Object.defineProperty(surface,'releasePointerCapture',{configurable:true,value:release});
  pointer(host.querySelector('[data-resize]')!,'pointerdown',120,220);pointer(surface,'pointermove',160,250);
  expect(await editor.export({recovery:true})).toBeNull();
  document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  expect(release).toHaveBeenCalledWith(1);expect((await marks())[0]).toMatchObject({width:80,height:40});expect(editor.context().dirty).toBe(false);expect(editor.context().canUndo).toBe(false);
 });
 it('treats a small click wobble as selection and never follows the pointer after release',async()=>{
  models.get(1)!.marks=[{id:'stamp',sourceIndex:0,kind:'image',x:80,y:120,width:80,height:40,text:'',fontSize:12,color:'#000000',imageData:'data:image/png;base64,iVBORw0KGgo='}];
  await load();const mark=host.querySelector<HTMLElement>('[data-mark]')!,surface=host.querySelector('.pdf-page')!;
  pointer(mark,'pointerdown',120,220);expect(mark.isConnected).toBe(true);
  pointer(surface,'pointermove',123,220);pointer(surface,'pointerup',123,220);
  expect(mark.isConnected).toBe(true);pointer(surface,'pointermove',200,260,0);
  expect(editor.context().dirty).toBe(false);expect(editor.context().canUndo).toBe(false);
  expect((await marks())[0]).toMatchObject({x:80,y:120,width:80,height:40});
 });
 it('ends a drag when pointerup happens outside the page and cancels a missing release or window blur',async()=>{
  models.get(1)!.marks=[{id:'stamp',sourceIndex:0,kind:'image',x:80,y:120,width:80,height:40,text:'',fontSize:12,color:'#000000',imageData:'data:image/png;base64,iVBORw0KGgo='}];
  await load();const surface=host.querySelector('.pdf-page')!;
  pointer(host.querySelector('[data-mark]')!,'pointerdown',120,220);pointer(surface,'pointermove',150,240);pointer(document.body,'pointerup',150,240);
  const moved=(await marks())[0];pointer(surface,'pointermove',190,290,0);expect((await marks())[0]).toEqual(moved);
  pointer(host.querySelector('[data-mark]')!,'pointerdown',150,240);pointer(surface,'pointermove',180,270);pointer(surface,'pointermove',200,290,0);expect((await marks())[0]).toEqual(moved);
  pointer(host.querySelector('[data-mark]')!,'pointerdown',150,240);pointer(surface,'pointermove',180,270);window.dispatchEvent(new Event('blur'));expect((await marks())[0]).toEqual(moved);
  await editor.command('undo');expect(editor.context().dirty).toBe(false);
 });
});

describe('PDF 포인터 마지막 좌표',()=>{
  it('keeps both endpoints when a quick pen drag is delivered only as down and up',async()=>{
    await load();await editor.command('ink');
    const page=host.querySelector('.pdf-page')!;
    pointer(page,'pointerdown',40,80);pointer(page,'pointerup',130,160);
    const [stroke]=await marks();
    expect(stroke.kind).toBe('ink');expect(stroke.points).toHaveLength(2);
    expect(stroke.width).toBeGreaterThan(60);expect(stroke.height).toBeGreaterThan(60);
    await editor.command('undo');expect(editor.context().dirty).toBe(false);
  });
  it('keeps the release endpoint without duplicating a previous point',async()=>{
    await load();await editor.command('ink');
    const page=host.querySelector('.pdf-page')!;
    pointer(page,'pointerdown',40,80);pointer(page,'pointermove',54,100);pointer(page,'pointerup',130,160);
    expect((await marks())[0].points).toHaveLength(3);
    pointer(page,'pointerdown',65,85);pointer(page,'pointermove',150,130);pointer(page,'pointerup',150,130);
    expect((await marks())[1].points).toHaveLength(2);
  });
  it('leaves unpressed movement, secondary clicks and cancelled strokes out of history',async()=>{
    await load();await editor.command('ink');
    const page=host.querySelector('.pdf-page')!;
    for(const cancel of ['pointercancel','lostpointercapture','pointermove']){
      pointer(page,'pointerdown',40,70);pointer(page,'pointermove',80,80);
      pointer(page,cancel,150,170,0);pointer(page,'pointerup',150,170);
    }
    pointer(page,'pointerdown',40,80,0);pointer(page,'pointermove',170,90,0);pointer(page,'pointerup',170,90);
    pointer(page,'pointermove',245,330,0);
    expect(editor.context().canUndo).toBe(false);
    expect(editor.context().dirty).toBe(false);
  });
});
describe('인감 이동 중 입력 중단',()=>{
  it.each(['menu','chord','bad-release','jitter-return','release-at-origin'])('does not commit interrupted stamp coordinates on %s',async ending=>{
    await load();await chooseStamp();
    const surface=host.querySelector('.pdf-page')!;
    pointer(surface,'pointerdown',100,120);pointer(surface,'pointerup',100,120);
    const initial=await marks();
    pointer(host.querySelector('[data-mark]')!,'pointerdown',100,120);
    pointer(surface,'pointermove',140,155);
    if(ending==='menu')surface.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,buttons:2}));
    if(ending==='chord')pointer(surface,'pointermove',152,180,3);
    if(ending==='jitter-return')pointer(surface,'pointermove',101,119);
    const back=ending==='jitter-return'||ending==='release-at-origin';
    pointer(surface,'pointerup',back?101:152,back?119:180,ending==='bad-release'?2:0);
    expect(await marks()).toEqual(initial);
    await editor.command('undo');expect(host.querySelectorAll('[data-mark]')).toHaveLength(0);
  });
});

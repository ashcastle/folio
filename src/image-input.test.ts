// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Slice } from '@tiptap/pm/model';
import { EditorState, Plugin } from '@tiptap/pm/state';
import { DocumentImage } from './objects';
import { createImageInput, hasPendingImageInput, insertImageFiles } from './image-input';

// jsdom does not decode raster images. FileReader, ProseMirror, transactions, history and
// real PNG bytes are real; only the native image decoder completion is controlled here.
class DecoderImage {
  static pending: DecoderImage[] = [];
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  naturalWidth = 32;
  naturalHeight = 32;
  value = '';
  set src(value: string) { this.value = value; if (value) DecoderImage.pending.push(this); }
  get src() { return this.value; }
  complete(width = 32, height = 32) { this.naturalWidth = width; this.naturalHeight = height; this.onload?.(new Event('load')); }
  fail() { this.onerror?.(new Event('error')); }
}

const png = new Uint8Array(readFileSync(`${process.cwd()}/public/document-icon-32.png`));
const file = (name = 'image.png', type = 'image/png') => new File([png], name, { type });
const editors: Editor[] = [];
const paragraph = (text: string): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
function create(content = paragraph('abcd')) {
  const onError = vi.fn<(message: string) => void>();
  const editor = new Editor({ element: document.body.appendChild(document.createElement('div')), content, extensions: [StarterKit, TableKit, DocumentImage, createImageInput({ onError })] });
  editors.push(editor);
  return { editor, onError };
}
const images = (editor: Editor) => { const found: JSONContent[] = []; editor.state.doc.descendants(node => { if (node.type.name === 'image') found.push(node.toJSON()); }); return found; };
const decodeReady = async (count = 1) => { await vi.waitFor(() => expect(DecoderImage.pending).toHaveLength(count), { timeout: 1500, interval: 5 }); return DecoderImage.pending; };
function transfer(files: File[] = [], html = ''): DataTransfer {
  return { files, items: [], getData: vi.fn((type: string) => type === 'text/html' ? html : ''), types: files.length ? ['Files'] : ['text/html'] } as unknown as DataTransfer;
}
function paste(editor: Editor, clipboardData: DataTransfer) {
  const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  let handled = false;
  editor.view.someProp('handlePaste', handler => { const result = handler(editor.view, event, Slice.empty); handled ||= !!result; return result; });
  return { event, handled };
}
function drop(editor: Editor, dataTransfer: DataTransfer, moved = false) {
  const event = new Event('drop', { cancelable: true }) as DragEvent;
  Object.defineProperties(event, { dataTransfer: { value: dataTransfer }, clientX: { value: 30 }, clientY: { value: 40 } });
  let handled = false;
  editor.view.someProp('handleDrop', handler => { const result = handler(editor.view, event, Slice.empty, moved); handled ||= !!result; return result; });
  return { event, handled };
}

beforeEach(() => { DecoderImage.pending = []; vi.stubGlobal('Image', DecoderImage); });
afterEach(() => { for (const editor of editors.splice(0)) if (!editor.isDestroyed) editor.destroy(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('로컬 이미지 입력', () => {
  it.each([1,3])('창작 도구에서 가져온 그림을 독립 문단에 삽입하고 한 번에 취소한다 (%i)', async pos => {
    const phrase = '한글 닭값 꽃잎 읽기';
    const { editor } = create(paragraph(phrase));
    const pending = insertImageFiles(editor, [file('초대장.png')], pos, 'paragraph');
    const [image] = await decodeReady();
    image.complete(960, 360);
    expect(await pending).toBe(1);
    const doc = editor.state.doc;
    expect(doc.childCount).toBe(2);
    expect(doc.child(pos === 1 ? 0 : 1).firstChild?.type.name).toBe('image');
    expect(doc.child(pos === 1 ? 1 : 0).textContent).toBe(phrase);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.textContent).toBe(phrase);
    expect(images(editor)).toHaveLength(0);
  });

  it('여러 파일이 다른 순서로 읽혀도 원래 순서로 삽입하고 한 번에 취소한다', async () => {
    const { editor, onError } = create();
    const pending = insertImageFiles(editor, [file('first.png'), file('second.png')], 3);
    const [first, second] = await decodeReady(2);
    second.complete(1200, 600); first.complete();
    expect(await pending).toBe(2);
    expect(images(editor).map(node => node.attrs?.alt)).toEqual(['first.png', 'second.png']);
    expect(images(editor)[0].attrs).toMatchObject({ width: 32, height: 32, src: expect.stringMatching(/^data:image\/png;base64,/) });
    expect(images(editor)[1].attrs).toMatchObject({ width: 600, height: 300 });
    expect(editor.state.doc.textContent).toBe('abcd');
    expect(onError).not.toHaveBeenCalled();
    expect(editor.commands.undo()).toBe(true);
    expect(images(editor)).toHaveLength(0);
    expect(editor.state.doc.textContent).toBe('abcd');
    expect(editor.commands.redo()).toBe(true);
    expect(images(editor)).toHaveLength(2);
  });

  it('드롭한 문서 위치에 넣고 디코딩 중 앞에서 입력한 텍스트만큼 위치를 보정한다', async () => {
    const { editor } = create();
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 3, inside: 0 });
    const result = drop(editor, transfer([file('drop.png')]));
    expect(result.handled).toBe(true); expect(result.event.defaultPrevented).toBe(true);
    const [image] = await decodeReady();
    editor.commands.insertContentAt(1, 'X');
    image.complete();
    await vi.waitFor(() => expect(images(editor)).toHaveLength(1));
    expect(editor.getJSON().content?.[0].content?.map(node => node.type === 'image' ? '[image]' : (node as JSONContent).text)).toEqual(['Xab', '[image]', 'cd']);
  });

  it('클립보드 이미지를 같은 문단의 선택한 텍스트와 교체한다', async () => {
    const { editor } = create();
    editor.commands.setTextSelection({ from: 2, to: 4 });
    const result = paste(editor, transfer([file('clipboard.png')]));
    expect(result.handled).toBe(true); expect(result.event.defaultPrevented).toBe(true);
    (await decodeReady())[0].complete();
    await vi.waitFor(() => expect(images(editor)).toHaveLength(1));
    expect(editor.getJSON().content?.[0].content?.map(node => node.type === 'image' ? '[image]' : (node as JSONContent).text)).toEqual(['a', '[image]', 'd']);
  });

  it('clipboard files가 비어 있어도 파일형 clipboard item을 읽는다', async () => {
    const { editor } = create();
    const data = transfer();
    Object.defineProperty(data, 'items', { value: [{ kind: 'file', type: 'image/png', getAsFile: () => file('item.png') }] });
    expect(paste(editor, data).handled).toBe(true);
    (await decodeReady())[0].complete();
    await vi.waitFor(() => expect(images(editor)[0]?.attrs?.alt).toBe('item.png'));
  });

  it('표 안의 셀에서도 inline 이미지로 삽입하여 표 구조를 보존한다', async () => {
    const { editor } = create();
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
    const before = editor.state.doc;
    let rows = 0; before.descendants(node => { if (node.type.name === 'tableRow') rows++; });
    expect(paste(editor, transfer([file()])).handled).toBe(true);
    (await decodeReady())[0].complete();
    await vi.waitFor(() => expect(images(editor)).toHaveLength(1));
    let afterRows = 0; editor.state.doc.descendants(node => { if (node.type.name === 'tableRow') afterRows++; });
    expect(afterRows).toBe(rows);
    expect(editor.state.selection.$from.depth).toBeGreaterThan(1);
  });

  it('내부 표/노드 이동은 기본 drop 동작에 맡긴다', () => {
    const { editor } = create();
    editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false });
    const before = editor.getJSON();
    const result = drop(editor, transfer([file()]), true);
    expect(result.handled).toBe(false); expect(result.event.defaultPrevented).toBe(false);
    expect(editor.getJSON()).toEqual(before);
    expect(DecoderImage.pending).toHaveLength(0);
  });

  it('10MB 초과·잘못된 형식은 알리고 같은 묶음의 유효한 이미지는 삽입한다', async () => {
    const { editor, onError } = create();
    const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' });
    const invalid = new File(['not an image'], 'fake.png', { type: 'image/png' });
    const pending = insertImageFiles(editor, [oversized, invalid, file('valid.png')]);
    (await decodeReady())[0].complete();
    expect(await pending).toBe(1);
    expect(images(editor)[0].attrs?.alt).toBe('valid.png');
    expect(onError.mock.calls.map(([message]) => message)).toEqual(expect.arrayContaining([expect.stringContaining('10MB'), expect.stringContaining('파일 형식')]));
  });

  it('SVG 및 GIF는 외부 참조를 해석하거나 디코딩하지 않고 거부한다', async () => {
    const { editor, onError } = create();
    expect(await insertImageFiles(editor, [new File(['<svg/>'], 'shape.svg', { type: 'image/svg+xml' }), new File(['GIF89a'], 'animation.gif', { type: 'image/gif' })])).toBe(0);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(DecoderImage.pending).toHaveLength(0);
    expect(editor.state.doc.textContent).toBe('abcd');
  });

  it('실제 파일 시그니처로 data URL 형식을 정하고 빈 MIME 파일도 읽는다', async () => {
    const { editor } = create();
    const pending = insertImageFiles(editor, [file('native-drag.png', ''), file('wrong-type.jpg', 'image/jpeg')]);
    for (const image of await decodeReady(2)) image.complete();
    expect(await pending).toBe(2);
    expect(images(editor).every(node => node.attrs?.src.startsWith('data:image/png;base64,'))).toBe(true);
  });

  it('브라우저 이미지 디코딩 실패를 보고하고 본문을 유지한다', async () => {
    const { editor, onError } = create(), before = editor.getJSON();
    const pending = insertImageFiles(editor, [file()]);
    (await decodeReady())[0].fail();
    expect(await pending).toBe(0);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('손상되었거나'));
    expect(editor.getJSON()).toEqual(before);
  });

  it('HTML의 외부 이미지를 내려받거나 파일 입력으로 처리하지 않는다', () => {
    const { editor } = create();
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const data = transfer([], '<img src="https://example.com/private-image.png">');
    expect(paste(editor, data).handled).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(DecoderImage.pending).toHaveLength(0);
  });
});

describe('비동기 이미지 삽입 취소', () => {
  it('동시에 시작한 작업은 마지막 이미지가 완료되거나 실패할 때까지 해당 편집기에서만 대기한다',async()=>{
    const {editor}=create(),other=create().editor;
    const first=insertImageFiles(editor,[file('먼저.png')]);
    const [image]=await decodeReady();
    const second=insertImageFiles(editor,[file('나중.png')]);
    const [,next]=await decodeReady(2);
    expect(hasPendingImageInput(editor)).toBe(true);
    expect(hasPendingImageInput(other)).toBe(false);
    image.complete();expect(await first).toBe(1);
    expect(hasPendingImageInput(editor)).toBe(true);
    next.fail();expect(await second).toBe(0);
    expect(hasPendingImageInput(editor)).toBe(false);
  });

  it('문서 전체를 교체하면 이전 문서에서 시작한 삽입을 취소한다', async () => {
    const { editor, onError } = create();
    const pending = insertImageFiles(editor, [file()], 3);
    const [image] = await decodeReady();
    editor.commands.setContent(paragraph('새 문서'));
    image.complete();
    expect(await pending).toBe(0);
    expect(editor.state.doc.textContent).toBe('새 문서');
    expect(images(editor)).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('EditorState로 문서 이력을 초기화해도 대기 중인 삽입을 취소한다', async () => {
    const { editor } = create();
    const pending = insertImageFiles(editor, [file()], 3);
    const [image] = await decodeReady();
    editor.view.updateState(EditorState.create({ doc: editor.state.doc, schema: editor.schema, plugins: editor.state.plugins }));
    image.complete();
    expect(await pending).toBe(0);
    expect(images(editor)).toHaveLength(0);
  });

  it('새 문서를 열고 플러그인 뷰를 다시 만든 뒤에도 이미지를 삽입한다', async () => {
    const { editor } = create();
    editor.commands.setContent(paragraph('새 문서'));
    editor.view.updateState(EditorState.create({ doc: editor.state.doc, schema: editor.schema, plugins: editor.state.plugins }));
    editor.registerPlugin(new Plugin({}));
    const pending = insertImageFiles(editor, [file('new-document.png')], 2);
    (await decodeReady())[0].complete();
    expect(await pending).toBe(1);
    expect(images(editor)[0].attrs?.alt).toBe('new-document.png');
    expect(editor.state.doc.textContent).toBe('새 문서');
  });

  it('변경 추적 플러그인이 삽입을 거부하면 성공 개수를 반환하지 않는다', async () => {
    const { editor } = create();
    editor.registerPlugin(new Plugin({ filterTransaction: transaction => !transaction.docChanged }));
    const before = editor.getJSON();
    const pending = insertImageFiles(editor, [file()]);
    (await decodeReady())[0].complete();
    expect(await pending).toBe(0);
    expect(images(editor)).toHaveLength(0);
    expect(editor.getJSON()).toEqual(before);
  });

  it('선택 영역을 사용자가 먼저 수정하면 새로 입력한 텍스트를 덮어쓰지 않는다', async () => {
    const { editor } = create();
    editor.commands.setTextSelection({ from: 2, to: 4 });
    const pending = insertImageFiles(editor, [file()]);
    const [image] = await decodeReady();
    editor.commands.insertContentAt({ from: 2, to: 4 }, 'new');
    expect(hasPendingImageInput(editor)).toBe(false);
    image.complete();
    expect(await pending).toBe(0);
    expect(editor.state.doc.textContent).toBe('anewd');
    expect(images(editor)).toHaveLength(0);
  });

  it('편집기를 파괴하면 디코딩 중인 이미지와 이후 삽입을 취소한다', async () => {
    const { editor, onError } = create();
    const pending = insertImageFiles(editor, [file()]);
    const [image] = await decodeReady();
    editor.destroy(); image.complete();
    expect(hasPendingImageInput(editor)).toBe(false);
    expect(await pending).toBe(0);
    expect(onError).not.toHaveBeenCalled();
    expect(await insertImageFiles(editor, [file()])).toBe(0);
  });
});

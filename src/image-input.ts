import { Extension, type Editor } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';

const LIMIT = 10 * 1024 * 1024;
type Pending = { from: number; to: number };
type Operation = { add?: { id: object; range: Pending }; remove?: object };
type Runtime = { onError?: (message: string) => void; batches: Map<object, AbortController> };
const pendingKey = new PluginKey<Map<object, Pending>>('documentImageInput');
const runtimes = new WeakMap<Editor, Runtime>();
const aborted = () => new DOMException('이미지 삽입이 취소되었습니다.', 'AbortError');
const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** Reading and decoding precede the first document-changing transaction. */
export function hasPendingImageInput(editor: Editor): boolean {
  const runtime = runtimes.get(editor);
  if (runtime) for (const controller of runtime.batches.values()) {
    if (!controller.signal.aborted) return true;
  }
  return false;
}

function replacedDocument(tr: Transaction): boolean {
  return tr.mapping.maps.some((map, index) => {
    let replaced = false;
    map.forEach((from, to) => { if (from === 0 && to >= tr.docs[index].content.size) replaced = true; });
    return replaced;
  });
}
function mapPending(tr: Transaction, pending: Pending): Pending | undefined {
  let { from, to } = pending;
  const collapsed = from === to;
  for (const map of tr.mapping.maps) {
    let editedSelection = false;
    if (!collapsed) map.forEach((start, end) => { if (start < to && end > from || start === end && start > from && start < to) editedSelection = true; });
    if (editedSelection) return;
    const start = map.mapResult(from, 1), end = collapsed ? start : map.mapResult(to, -1);
    if (start.deletedAcross || end.deletedAcross || start.pos > end.pos) return;
    from = start.pos; to = end.pos;
  }
  return { from, to };
}
function filesFrom(transfer: DataTransfer | null): File[] {
  if (!transfer) return [];
  const files = Array.from(transfer.files ?? []);
  return files.length ? files : Array.from(transfer.items ?? []).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => !!file);
}
function readFile(file: File, signal: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(aborted()); return; }
    const reader = new FileReader();
    const cancel = () => { reader.abort(); reject(aborted()); };
    const clear = () => signal.removeEventListener('abort', cancel);
    reader.onload = () => { clear(); resolve(reader.result as ArrayBuffer); };
    reader.onerror = () => { clear(); reject(new Error('파일을 읽지 못했습니다.')); };
    reader.onabort = () => { clear(); reject(aborted()); };
    signal.addEventListener('abort', cancel, { once: true });
    reader.readAsArrayBuffer(file);
  });
}
function dataUrl(bytes: Uint8Array, mime: string): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return `data:${mime};base64,${btoa(chunks.join(''))}`;
}
function dimensions(src: string, signal: AbortSignal): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(aborted()); return; }
    const image = new Image();
    const clear = () => { image.onload = null; image.onerror = null; signal.removeEventListener('abort', cancel); };
    const cancel = () => { clear(); image.src = ''; reject(aborted()); };
    image.onload = () => {
      const width = image.naturalWidth, height = image.naturalHeight;
      clear();
      if (!width || !height) { reject(new Error('이미지 크기를 읽지 못했습니다.')); return; }
      resolve({ width, height });
    };
    image.onerror = () => { clear(); reject(new Error('손상되었거나 지원하지 않는 이미지입니다.')); };
    signal.addEventListener('abort', cancel, { once: true });
    image.src = src;
  });
}
async function decode(file: File, signal: AbortSignal) {
  if (file.size > LIMIT) throw new Error('이미지는 한 장당 10MB 이하여야 합니다.');
  if (file.type && !['image/png', 'image/jpeg', 'application/octet-stream'].includes(file.type.toLowerCase())) throw new Error('PNG 또는 JPEG 이미지만 넣을 수 있습니다.');
  const bytes = new Uint8Array(await readFile(file, signal));
  if (signal.aborted) throw aborted();
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!png && !jpeg) throw new Error('PNG 또는 JPEG 파일 형식이 아닙니다.');
  const src = dataUrl(bytes, png ? 'image/png' : 'image/jpeg');
  const size = await dimensions(src, signal), width = Math.min(600, size.width), height = Math.max(1, Math.round(size.height * width / size.width));
  return { src, width, height, alt: file.name || '이미지' };
}

/** Insert local files at the captured position, mapping it through edits while decoding. */
export async function insertImageFiles(editor: Editor, files: Iterable<File> | ArrayLike<File>, position?: number, layout:'inline'|'paragraph'='inline'): Promise<number> {
  if (editor.isDestroyed) return 0;
  const runtime = runtimes.get(editor);
  if (!runtime || !pendingKey.getState(editor.state)) throw new Error('이미지 입력 확장이 준비되지 않았습니다.');
  if (!editor.isEditable) return 0;
  const list = Array.from(files);
  if (!list.length) return 0;
  const selection = editor.state.selection;
  let from = position ?? selection.from, to = position ?? selection.to;
  if (!Number.isInteger(from) || from < 0 || from > editor.state.doc.content.size) throw new Error('이미지를 넣을 위치가 올바르지 않습니다.');
  if (position === undefined && (!(selection instanceof TextSelection) || !selection.$from.sameParent(selection.$to))) to = from;
  const id = {}, controller = new AbortController();
  runtime.batches.set(id, controller);
  try {
    editor.view.dispatch(editor.state.tr.setMeta(pendingKey, { add: { id, range: { from, to } } } satisfies Operation).setMeta('addToHistory', false));
    const decoded = await Promise.all(list.map(async file => {
      try { return await decode(file, controller.signal); }
      catch (error) {
        if (!isAbort(error) && !controller.signal.aborted) runtime.onError?.(`${file.name || '이미지'}: ${error instanceof Error ? error.message : '이미지를 불러오지 못했습니다.'}`);
        return null;
      }
    }));
    if (editor.isDestroyed || controller.signal.aborted || !editor.isEditable) return 0;
    const range = pendingKey.getState(editor.state)?.get(id);
    if (!range) return 0;
    const imageType = editor.schema.nodes.image;
    if (!imageType) throw new Error('문서 이미지 노드가 준비되지 않았습니다.');
    const nodes = decoded.filter((item): item is NonNullable<typeof item> => item !== null).map(attrs => imageType.create(attrs));
    if (!nodes.length) return 0;
    const tr = closeHistory(editor.state.tr);
    // A full-size studio graphic should leave its neighbouring text together.
    const pos = tr.doc.resolve(range.to), paragraph = editor.schema.nodes.paragraph;
    const at = pos.depth && pos.parentOffset === 0 ? pos.before() : pos.depth ? pos.after() : pos.pos;
    const block = tr.doc.resolve(at);
    if (layout === 'paragraph' && pos.parent.isTextblock && pos.parent.content.size && paragraph &&
        block.parent.canReplaceWith(block.index(),block.index(),paragraph)) {
      tr.insert(at,paragraph.create(null,nodes));
    } else {
      tr.replaceRange(range.from,range.to,new Slice(Fragment.fromArray(nodes),0,0));
    }
    if (!tr.docChanged) return 0;
    const previous = editor.state.doc;
    editor.view.dispatch(tr.setMeta(pendingKey, { remove: id } satisfies Operation));
    return editor.state.doc.eq(previous) ? 0 : nodes.length;
  } catch (error) {
    if (!isAbort(error) && !controller.signal.aborted) runtime.onError?.(error instanceof Error ? error.message : '이미지를 넣지 못했습니다.');
    return 0;
  } finally {
    runtime.batches.delete(id);
    if (!editor.isDestroyed && pendingKey.getState(editor.state)?.has(id)) editor.view.dispatch(editor.state.tr.setMeta(pendingKey, { remove: id } satisfies Operation).setMeta('addToHistory', false));
  }
}

/** Handles local clipboard/drop files only; HTML images and internal drags use normal editor behavior. */
export function createImageInput(options: { onError?: (message: string) => void } = {}) {
  return Extension.create({
    name: 'documentImageInput', priority: 1000,
    addProseMirrorPlugins() {
      const editor = this.editor, runtime: Runtime = { onError: options.onError, batches: new Map() };
      runtimes.set(editor, runtime);
      return [new Plugin<Map<object, Pending>>({
        key: pendingKey,
        state: {
          init: () => new Map(),
          apply(tr, previous) {
            const next = new Map<object, Pending>();
            if (!replacedDocument(tr)) for (const [id, range] of previous) { const mapped = mapPending(tr, range); if (mapped) next.set(id, mapped); }
            const operation = tr.getMeta(pendingKey) as Operation | undefined;
            if (operation?.add) next.set(operation.add.id, operation.add.range);
            if (operation?.remove) next.delete(operation.remove);
            return next;
          },
        },
        view: () => {
          runtimes.set(editor, runtime);
          return {
            update(view) { for (const [id, controller] of runtime.batches) if (!pendingKey.getState(view.state)?.has(id)) controller.abort(); },
            destroy() { for (const controller of runtime.batches.values()) controller.abort(); runtime.batches.clear(); runtimes.delete(editor); },
          };
        },
        props: {
          handleDrop(view, event, _slice, moved) {
            if (moved || !editor.isEditable) return false;
            const files = filesFrom(event.dataTransfer);
            if (!files.length) return false;
            event.preventDefault();
            const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
            void insertImageFiles(editor, files, position);
            return true;
          },
          handlePaste(_view, event) {
            if (!editor.isEditable) return false;
            const files = filesFrom(event.clipboardData);
            if (!files.length) return false;
            event.preventDefault();
            void insertImageFiles(editor, files);
            return true;
          },
        },
      })];
    },
  });
}

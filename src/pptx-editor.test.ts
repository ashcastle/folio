import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PptxEditor } from './pptx-editor';
import type { PptxShortcut } from './pptx-types';

const mocks = vi.hoisted(() => ({ mount: vi.fn(), inspect: vi.fn() }));
vi.mock('@officer/pptx-editor', () => ({ mountEditor: mocks.mount }));
vi.mock('./pptx-codec', () => ({ inspectPptx: mocks.inspect }));
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function fake(stage: HTMLElement, options: Record<string, any>) {
  const state = { version: 1, dirty: false, pending: false, composing: false, liveEditing: false, dialog: false, pageCount: 2, currentPage: 1, canUndo: false, canRedo: false, zoom: 1 };
  const listeners = new Set<() => void>(), watch = new Set<() => void>();
  const element = document.createElement('office-kit-pptx-editor');
  const shadow = element.attachShadow({ mode: 'open' });
  const input = document.createElement('div'); input.contentEditable = 'true'; input.setAttribute('contenteditable', 'true'); shadow.append(input); stage.append(element);
  const change = () => { state.version++; state.dirty = true; state.canUndo = true; for (const f of listeners) f(); };
  return {
    ready: Promise.resolve(), state, options, input, shadow, change,
    snapshot: vi.fn(async (): Promise<Uint8Array> => new Uint8Array([8, state.version])), destroy: vi.fn(),
    on: (_: string, listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    officerState: () => ({ ...state }),
    officerWatch: (listener: () => void) => { watch.add(listener); return () => { watch.delete(listener); }; },
    officerCommit: vi.fn(async () => { if (state.composing) throw new Error('조합 중'); if (state.pending) { state.pending = false; change(); } }),
    officerMarkSaved: vi.fn((version: number) => { if (version !== state.version || state.pending) return false; state.dirty = false; return true; }),
    officerCommand: vi.fn(async (id: string, value: unknown) => { if (id === 'zoom') state.zoom = value as number; else { change(); state.canRedo = id === 'undo'; } }),
  };
}
type Fake = ReturnType<typeof fake>;
let host: HTMLElement, editor: PptxEditor, handles: Fake[], shortcuts: ReturnType<typeof vi.fn<(action: PptxShortcut) => void>>;
beforeEach(() => {
  vi.clearAllMocks(); handles = []; shortcuts = vi.fn();
  host = document.createElement('div'); document.body.append(host);
  mocks.inspect.mockResolvedValue({ presentation: { parsed: true }, warnings: ['보존 안내'], slideCount: 2 });
  mocks.mount.mockImplementation((stage, options) => { const handle = fake(stage, options); handles.push(handle); return handle; });
  editor = new PptxEditor(host, { onShortcut: shortcuts });
});
afterEach(() => { editor.destroy(); host.remove(); vi.unstubAllGlobals(); });
const load = () => editor.load(new Uint8Array([1, 2, 3]), 'source.pptx');
function input(handle: Fake) { handle.state.pending = true; handle.input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: '한' })); }

describe('PPTX host transactions', () => {
  it('honors a remembered interface language and an explicit host override', async () => {
    vi.stubGlobal('localStorage', { getItem: () => 'en' });
    await load(); expect(handles[0].options.locale).toBe('en');
    editor.destroy(); editor = new PptxEditor(host, { locale: 'ja' });
    await load(); expect(handles[1].options.locale).toBe('ja');
  });

  it('loads lazily, uses the inspected model and preserves untouched source bytes', async () => {
    await editor.ready; expect(mocks.mount).not.toHaveBeenCalled();
    const bytes = new Uint8Array([1, 2, 3]); await editor.load(bytes, 'source.pptx'); bytes[0] = 99;
    expect(handles[0].options.presentation).toEqual({ parsed: true });
    expect(handles[0].options).toMatchObject({ autoSave: false, isolate: true, compact: true, locale: 'ko' });
    const result = await editor.export(); expect(result.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(handles[0].snapshot).not.toHaveBeenCalled(); expect(editor.notifySaved(result.revision)).toBe(true);
  });

  it('retains the prior dirty document on parse or staged mount failure', async () => {
    await load(); handles[0].change(); const before = editor.context();
    mocks.inspect.mockRejectedValueOnce(new Error('broken zip'));
    await expect(load()).rejects.toThrow('broken zip'); expect(editor.context()).toEqual(before);
    mocks.mount.mockImplementationOnce((stage, options) => { const handle = fake(stage, options); handle.ready = Promise.reject(new Error('render failure')); handles.push(handle); return handle; });
    await expect(load()).rejects.toThrow('render failure'); expect(editor.context()).toEqual(before);
    expect(handles[0].destroy).not.toHaveBeenCalled(); expect(handles[1].destroy).toHaveBeenCalled();
  });

  it('tracks uncommitted Korean input without allowing recovery to end composition', async () => {
    await load(); const handle = handles[0], before = editor.context().revision;
    handle.input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, composed: true }));
    input(handle); await Promise.resolve();
    expect(editor.context()).toMatchObject({ dirty: true }); expect(editor.context().revision).toBeGreaterThan(before);
    expect(await editor.export({ recovery: true })).toBeNull(); expect(handle.officerCommit).not.toHaveBeenCalled();
    await expect(editor.export()).rejects.toThrow('입력');
    handle.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true }));
    expect(await editor.export({ recovery: true })).toBeNull();
    const saved = await editor.export(); expect(handle.state.pending).toBe(false); expect(handle.officerCommit).toHaveBeenCalledTimes(1);
    expect(editor.notifySaved(saved.revision, 'saved.pptx')).toBe(true); expect(editor.context().dirty).toBe(false);
  });

  it('does not acknowledge input that arrives while an older ZIP is being saved', async () => {
    await load(); const handle = handles[0]; handle.change();
    const zip = deferred<Uint8Array>(); handle.snapshot.mockReturnValueOnce(zip.promise);
    const saving = editor.export(); await Promise.resolve(); await Promise.resolve();
    input(handle); zip.resolve(new Uint8Array([7]));
    const saved = await saving; expect(editor.notifySaved(saved.revision)).toBe(false); expect(editor.context().dirty).toBe(true);
  });

  it('closes from the focused slide once, skipping IME, dialogs, Shift and key repeat', async () => {
    await load(); const {input} = handles[0];
    const close = (options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {key: 'ㅈ', code: 'KeyW', metaKey: true, bubbles: true, composed: true, cancelable: true, ...options});
      input.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(close({isComposing:true})).toBe(false);
    expect(close({shiftKey:true})).toBe(false);
    input.setAttribute('role','dialog');
    expect(close()).toBe(false);
    input.removeAttribute('role');
    expect(shortcuts).not.toHaveBeenCalled();
    expect(close()).toBe(true);
    expect(close({repeat:true})).toBe(true);
    expect(shortcuts).toHaveBeenCalledExactlyOnceWith('home');
  });

  it('handles the print shortcut once on a Korean keyboard outside composition', async () => {
    await load();
    const key = new KeyboardEvent('keydown', { key: 'ㅔ', code: 'KeyP', metaKey: true, bubbles: true, composed: true, cancelable: true });
    handles[0].input.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(shortcuts).toHaveBeenCalledExactlyOnceWith('print');
  });

  it('delegates file shortcuts once and blocks hidden or IME actions and anchor navigation', async () => {
    await load(); const handle = handles[0];
    const save = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, composed: true, cancelable: true });
    handle.input.dispatchEvent(save); expect(save.defaultPrevented).toBe(true); expect(shortcuts).toHaveBeenCalledExactlyOnceWith('save');
    const ime = new KeyboardEvent('keydown', { key: 's', metaKey: true, isComposing: true, bubbles: true, composed: true });
    handle.input.dispatchEvent(ime); expect(shortcuts).toHaveBeenCalledTimes(1);
    host.hidden = true; expect(handle.options.officerHost.active()).toBe(false); handle.options.officerHost.action('open'); expect(shortcuts).toHaveBeenCalledTimes(1);
    host.hidden = false;
    const link = document.createElement('a'); link.href = 'https://example.com'; handle.shadow.append(link);
    const click = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }); link.dispatchEvent(click); expect(click.defaultPrevented).toBe(true);
  });

  it('protects edits added while a replacement loads and rejects stale exports after replacement', async () => {
    await load(); const original = handles[0], inspection = deferred<any>(); mocks.inspect.mockReturnValueOnce(inspection.promise);
    const opening = load(); original.change(); inspection.resolve({ presentation: {}, warnings: [] });
    await expect(opening).rejects.toThrow('입력이 추가'); expect(original.destroy).not.toHaveBeenCalled();
    const zip = deferred<Uint8Array>(); original.snapshot.mockReturnValueOnce(zip.promise);
    const saving = editor.export(); await Promise.resolve(); await Promise.resolve();
    await load(); zip.resolve(new Uint8Array([7])); await expect(saving).rejects.toThrow('전환');
  });

  it('routes undo/redo and zoom through the engine and creates a new deck', async () => {
    await editor.newDocument(); expect(mocks.inspect).not.toHaveBeenCalled(); expect(handles[0].options.source).toBeUndefined();
    await editor.command('pptx-add-slide'); await editor.command('undo'); expect(editor.context().canRedo).toBe(true);
    await editor.command('redo'); expect(handles[0].officerCommand.mock.calls.map(args => args[0])).toEqual(['pptx-add-slide', 'undo', 'redo']);
    await editor.setZoom(1.5); expect(editor.context().zoom).toBe(1.5);
  });

  it('uses the bounded inspector for clipboard decks and validates edited exports', async () => {
    await load(); const handle = handles[0];
    const bad = new Uint8Array([99]); mocks.inspect.mockRejectedValueOnce(new Error('ZIP 한도 초과'));
    await expect(handle.options.officerHost.inspect(bad)).rejects.toThrow('ZIP 한도');
    handle.change(); mocks.inspect.mockRejectedValueOnce(new Error('재열기 검증 실패'));
    await expect(editor.export()).rejects.toThrow('재열기 검증'); expect(editor.context().dirty).toBe(true);
    expect(handle.officerMarkSaved).not.toHaveBeenCalled();
    const count = mocks.inspect.mock.calls.length;
    expect(await editor.export({ recovery: true })).not.toBeNull(); expect(mocks.inspect.mock.calls.length).toBe(count);
  });

  it('retains failed input after the engine rolls back and refuses an old save acknowledgement', async () => {
    await load(); const handle = handles[0], saved = await editor.export();
    handle.options.officerHost.failedDraft({ text: '반드시 보관할 글', message: 'transaction failure' });
    // A rollback can destroy the inline component and clear engine draft flags.
    handle.state.pending = false; handle.state.dirty = false;
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="보관된 입력"]')!.value).toBe('반드시 보관할 글');
    expect(editor.context().dirty).toBe(true); expect(editor.notifySaved(saved.revision)).toBe(false);
    expect(await editor.export({ recovery: true })).toBeNull(); await expect(editor.export()).rejects.toThrow('입력 확정에 실패');
  });

  it('rejects saves beyond its own slide and byte limits while leaving undo available', async () => {
    await load(); const handle = handles[0]; handle.change(); handle.state.pageCount = 201;
    await expect(editor.export()).rejects.toThrow('200장'); expect(await editor.export({ recovery: true })).toBeNull();
    expect(editor.context()).toMatchObject({ dirty: true, canUndo: true }); expect(handle.snapshot).not.toHaveBeenCalled();
    await editor.command('undo'); handle.state.pageCount = 200;
    handle.snapshot.mockResolvedValue(new Uint8Array(32 * 1024 * 1024 + 1));
    await expect(editor.export()).rejects.toThrow('32MB'); expect(await editor.export({ recovery: true })).toBeNull();
    expect(editor.context().dirty).toBe(true);
  });
});

import {language} from './ui-language';
import './pptx-editor.css';
import type { PresentationData } from '@office-kit/pptx';
import type { SlideShowMode, SlideTiming } from './pptx-show';
import {mountSlideMenus} from './embedded-chrome';
import mobileChrome from './pptx-mobile.css?inline';
import { isAndroid } from './platform';
import type { PptxEditorOptions, PptxExport, PptxShortcut, PptxState } from './pptx-types';
export type { PptxEditorOptions, PptxExport, PptxState } from './pptx-types';

interface BridgeState {
  snapshotVersion?: number;
  version: number; dirty: boolean; pending: boolean; composing: boolean; liveEditing: boolean; dialog: boolean;
  pageCount: number; currentPage: number; canUndo: boolean; canRedo: boolean; zoom: number;
}
interface Handle {
  ready: Promise<void>; snapshot(): Promise<Uint8Array>; destroy(): void;
  on(type: 'change', listener: () => void): () => void;
  officerState(): BridgeState;
  officerCommit(): Promise<void>;
  officerPresentation(): PresentationData;
  officerRehearsal(timings: SlideTiming[]): void;
  officerMarkSaved(version: number, name?: string): boolean;
  officerCommand(id: string, value?: unknown): Promise<unknown>;
  officerWatch(listener: () => void): () => void;
}
interface Session {
  handle: Handle; stage: HTMLElement; source?: Uint8Array; initialVersion: number; warnings: string[];
  composing: boolean; formDirty: boolean; disposers: (() => void)[];
  presenting?: boolean; cancelShow?: () => void;
  failures: { text: string; message: string }[];
}
function validXmlText(text: string): boolean {
  return [...text].every(char => { const c = char.codePointAt(0)!; return c === 9 || c === 10 || c === 13 || c >= 32 && c <= 0xd7ff || c >= 0xe000 && c <= 0xfffd || c >= 0x10000 && c <= 0x10ffff; });
}
function preferredLocale(): 'ko' | 'en' | 'ja' {
  try { const stored = localStorage.getItem('ok-editor-locale'); if (stored === 'ko' || stored === 'en' || stored === 'ja') return stored; } catch { /* Storage is optional. */ }
  return language();
}

/** Owns host file actions and input transactions; the embedded editor owns slide layout. */
export class PptxEditor {
  readonly ready = Promise.resolve();
  private readonly root: HTMLDivElement;
  private session?: Session;
  private revision = 0;
  private epoch = 0;
  private destroyed = false;
  private exports = new Map<number, { session: Session; version: number }>();

  constructor(private readonly host: HTMLElement, private readonly options: PptxEditorOptions = {}) {
    this.root = document.createElement('div'); this.root.className = 'pptx-editor';
    host.append(this.root);
  }

  context(): PptxState {
    const session = this.session, state = session?.handle.officerState();
    if (session && !state?.dialog && !session.stage.querySelector('office-kit-pptx-editor')?.shadowRoot?.querySelector('dialog[open], [role="dialog"]')) session.formDirty = false;
    return {
      dirty: !!state && (state.dirty || state.pending || !!session?.formDirty || !!session?.failures.length), revision: this.revision,
      pageCount: state?.pageCount ?? 0, currentPage: state?.currentPage ?? 0,
      canUndo: state?.canUndo ?? false, canRedo: state?.canRedo ?? false, zoom: state?.zoom ?? 1,
      warnings: [...(session?.warnings ?? [])], readOnly: false,
    };
  }

  private emit() { if (!this.destroyed) this.options.onState?.(this.context()); }
  private active(session: Session) {
    return this.session === session && !this.destroyed && this.host.isConnected && !this.host.closest('[hidden]') && getComputedStyle(this.host).display !== 'none';
  }
  private assertCurrent(session: Session) {
    if (this.destroyed || this.session !== session) throw new Error('다른 프레젠테이션으로 전환되어 작업을 취소했습니다.');
  }
  async load(bytes: Uint8Array, name: string): Promise<PptxState> { return this.replace(bytes.slice(), name); }
  async newDocument(): Promise<PptxState> { return this.replace(undefined, '프레젠테이션1.pptx'); }

  private async replace(source: Uint8Array | undefined, name: string): Promise<PptxState> {
    if (this.destroyed) throw new Error('편집기가 닫혔습니다.');
    const token = ++this.epoch, priorSession = this.session, priorRevision = this.revision;
    const [{ mountEditor }, inspection] = await Promise.all([
      import('@officer/pptx-editor'),
      source ? import('./pptx-codec').then(({ inspectPptx }) => inspectPptx(source)) : Promise.resolve(undefined),
    ]);
    if (token !== this.epoch || this.destroyed) throw new Error('다른 프레젠테이션을 여는 중입니다.');
    const stage = document.createElement('div'); stage.className = 'pptx-editor-stage'; stage.dataset.staging = '';
    this.root.append(stage);
    let session!: Session;
    const handle = mountEditor(stage, {
      source, presentation: inspection?.presentation, fileName: name, locale: this.options.locale ?? preferredLocale(), autoSave: false, compact: true, isolate: true,
      onSave: () => { this.shortcut(session, 'save'); return false; },
      officerHost: {
        active: () => !!session && this.active(session) && !session.presenting,
        present: (mode: SlideShowMode) => this.present(session, mode),
        action: (action: PptxShortcut) => this.shortcut(session, action),
        inspect: (bytes: Uint8Array) => import('./pptx-codec').then(({ inspectPptx }) => inspectPptx(bytes)),
        failedDraft: (failure: { text: string; message: string }) => this.preserveFailure(session, failure),
      },
    }) as Handle;
    session = { handle, stage, source, initialVersion: 0, warnings: inspection?.warnings ?? [], composing: false, formDirty: false, disposers: [], failures: [] };
    try {
      await handle.ready;
      const slideRoot=stage.querySelector('office-kit-pptx-editor')?.shadowRoot;
      if(slideRoot){
        const prompts=document.createElement('style');
        prompts.textContent=`@media screen {
          .topbar.compact .filename { display:none }
          .topbar.compact .right { margin-left:auto }
          :host(:not([data-officer-mobile])) .statusbar { container:officer-status / inline-size }
          @container officer-status (max-width:870px) {
            .statusbar .language { display:none }
            .statusbar .labelled { white-space:nowrap; padding-inline:4px }
            .statusbar .zoom input { width:76px }
          }
          .notes-pane .inline-edit:not(:focus) { outline:none }
          .notes-pane .inline-edit:focus { outline:1px solid #678aba }
          dialog[data-officer-find] { width:min(500px,calc(100% - 28px));max-height:calc(100% - 28px);overflow:auto }
          dialog[data-officer-find] button:not(:disabled):hover { background:#e9eff9 }
          .hit[data-officer-prompt]::before {
            content:attr(data-officer-prompt);position:absolute;inset:0;display:grid;place-items:center;
            padding:0 6px;overflow:hidden;border:1px dashed #788da27d;color:#667688;
            font:400 clamp(13px,2.1vw,29px)/1.3 system-ui,sans-serif;text-align:center;
            pointer-events:none;user-select:none
          }
        }`;
        slideRoot.append(prompts);
        if(this.options.chrome){
          const unmount=mountSlideMenus(slideRoot,this.options.chrome);
          if(unmount)session.disposers.push(unmount);
        }
      }
      if (isAndroid()) {
        // The editor is isolated in a shadow root; host CSS cannot reach its ribbon.
        const element = stage.querySelector('office-kit-pptx-editor');
        if (element?.shadowRoot) {
          element.setAttribute('data-officer-mobile', '');
          const style = document.createElement('style');
          style.textContent = mobileChrome;
          element.shadowRoot.append(style);
          const shadow=element.shadowRoot;
          let frame=0;
          const place=()=>{
            if(frame)return;
            frame=requestAnimationFrame(()=>{
              frame=0;
              const menu=shadow.querySelector<HTMLElement>('.topbar .more-menu');
              const anchor=menu?.previousElementSibling?.getBoundingClientRect();
              if(!menu||!anchor)return;
              menu.style.left=`${Math.max(4,Math.min(anchor.left,innerWidth-menu.offsetWidth-4))}px`;
              menu.style.top=`${Math.max(4,Math.min(anchor.bottom+2,innerHeight-menu.offsetHeight-4))}px`;
            });
          };
          shadow.addEventListener('click',place,true);
          shadow.addEventListener('scroll',place,true);
          window.addEventListener('resize',place);
          session.disposers.push(()=>{cancelAnimationFrame(frame);shadow.removeEventListener('click',place,true);shadow.removeEventListener('scroll',place,true);window.removeEventListener('resize',place);});
        }
      }
      // Svelte mounts draft hooks after the initial flush.
      await Promise.resolve();
      if (token !== this.epoch || this.destroyed) throw new Error('다른 프레젠테이션을 여는 중입니다.');
      if (this.session !== priorSession || this.revision !== priorRevision) throw new Error('파일을 여는 동안 입력이 추가되었습니다. 현재 문서를 저장한 뒤 다시 열어 주세요.');
      session.initialVersion = handle.officerState().version;
      this.bind(session);
      const prior = this.session;
      this.session = session; this.revision++; this.exports.clear();
      delete stage.dataset.staging;
      if (prior) this.dispose(prior);
      this.emit(); return this.context();
    } catch (error) { this.dispose(session); throw error; }
  }

  private async present(session: Session, mode: SlideShowMode) {
    if (!session || !this.active(session) || session.presenting || session.composing ||
        session.handle.officerState().dialog || document.querySelector('dialog[open]')) return;
    session.presenting = true;
    const done = (timings?: SlideTiming[]) => {
      session.presenting = false;
      session.cancelShow = undefined;
      if (timings?.length && this.active(session)) session.handle.officerRehearsal(timings);
    };
    const failed = (error: unknown) => {
      done();
      if (this.active(session)) this.options.onError?.(error instanceof Error ? error.message : '슬라이드 쇼를 시작하지 못했습니다.');
    };
    try {
      const [{ openSlideShow }] = await Promise.all([import('./pptx-show'), session.handle.officerCommit()]);
      if (!this.active(session) || session.composing || document.querySelector('dialog[open]')) return done();
      const state = session.handle.officerState();
      if (state.dialog || state.liveEditing || state.pending || state.composing) return done();
      const cancel = openSlideShow(session.handle.officerPresentation(), mode, state.currentPage - 1, done, failed);
      if (session.presenting) session.cancelShow = cancel;
    } catch (error) { failed(error); }
  }

  private bind(session: Session) {
    const { handle, stage } = session;
    const listen = (type: string, listener: EventListener, capture = false) => {
      stage.addEventListener(type, listener, capture);
      session.disposers.push(() => stage.removeEventListener(type, listener, capture));
    };
    const changed = () => {
      if (this.session !== session) return;
      this.revision++; this.exports.clear(); this.emit();
    };
    session.disposers.push(handle.on('change', changed), handle.officerWatch(() => { if (this.session === session) this.emit(); }));
    listen('compositionstart', () => { session.composing = true; }, true);
    listen('compositionend', () => { session.composing = false; queueMicrotask(() => this.emit()); }, true);
    const rejectInvalidInput = (event: Event, text: string | null | undefined) => {
      if (!text || validXmlText(text)) return;
      event.preventDefault(); event.stopPropagation();
      this.options.onError?.('PPTX에서 지원하지 않는 제어 문자가 포함되어 입력하지 않았습니다.');
    };
    listen('beforeinput', event => rejectInvalidInput(event, (event as InputEvent).data), true);
    listen('paste', event => rejectInvalidInput(event, (event as ClipboardEvent).clipboardData?.getData('text/plain')), true);
    listen('click', (event) => {
      const target = event.composedPath()[0];
      if (target instanceof Element && target.closest('a[href]')) event.preventDefault();
      queueMicrotask(() => { if (this.session === session) this.emit(); });
    }, true);
    listen('input', (event) => {
      if (this.session !== session) return;
      const target = event.composedPath()[0];
      if (!(target instanceof HTMLElement) || !(target.isContentEditable || target.matches('input,textarea,select,[contenteditable]'))) return;
      // Search and replacement drafts do not change the deck. Actual
      // replacements still go through the engine's change notification.
      if (target.closest('[data-officer-find]')) return;
      const rawText = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : target.textContent ?? '';
      if (!validXmlText(rawText)) this.preserveFailure(session, { text: rawText, message: '지원하지 않는 XML 제어 문자' });
      // Increment immediately: an input arriving during asynchronous ZIP export
      // must invalidate notifySaved even before the engine commits its draft.
      this.revision++; this.exports.clear();
      if (target.closest('dialog,[role="dialog"]')) session.formDirty = true;
      queueMicrotask(() => this.emit());
    }, true);
    // Function keys may arrive on the host body immediately after opening
    // a document. Keep the editor's own keymap for text and modal controls.
    const startShow = (e: KeyboardEvent) => {
      if (e.key !== 'F5' && e.key !== 'Enter') return;
      if (!this.active(session) || session.presenting || session.composing || e.isComposing || e.keyCode === 229 ||
          e.defaultPrevented || e.repeat || document.querySelector('dialog[open]') ||
          e.composedPath().some(node => node instanceof Element && node.matches('dialog,[role="dialog"],[role="alertdialog"]'))) return;
      let mode: SlideShowMode;
      if (e.key === 'F5' && !e.ctrlKey && !e.altKey && !e.metaKey) mode = e.shiftKey ? 'current' : 'start';
      else if (e.key === 'Enter' && !e.composedPath().some(node => node instanceof HTMLElement &&
          (node.isContentEditable || node.matches('input, textarea, select')))) {
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) mode = 'presenter';
        else if ((e.metaKey || e.ctrlKey) && !e.altKey) mode = e.shiftKey ? 'start' : 'current';
        else return;
      } else return;
      e.preventDefault(); e.stopImmediatePropagation();
      void this.present(session, mode);
    };
    window.addEventListener('keydown', startShow, true);
    session.disposers.push(() => window.removeEventListener('keydown', startShow, true));
    listen('keydown', (event) => {
      const key = event as KeyboardEvent;
      if (!this.active(session)) return;
      if (session.composing || key.isComposing || key.keyCode === 229) { key.stopPropagation(); return; }
      if (!(key.metaKey || key.ctrlKey) || key.altKey) return;
      const letter = /^[ㄱ-ㅎㅏ-ㅣ가-힣]$/.test(key.key) && /^Key[A-Z]$/.test(key.code)
        ? key.code.slice(3).toLowerCase() : key.key.toLowerCase();
      // The outer file keymap deliberately skips the editor shadow tree.
      if (key.shiftKey && letter !== 's') return;
      if (letter === 'w' && (key.composedPath().some(node =>
        node instanceof Element && node.matches('dialog, [role="dialog"], [role="alertdialog"]')))) return;
      const action = ({ n: 'new-pptx', o: 'open', s: key.shiftKey ? 'save-as' : 'save', p: 'print', w: 'home' } as Record<string, PptxShortcut>)[letter];
      if (!action) return;
      key.preventDefault(); key.stopPropagation();
      if (!key.repeat) this.shortcut(session, action);
    }, true);
  }

  private preserveFailure(session: Session, failure: { text: string; message: string }) {
    session.failures.push(failure);
    const message = language()==='en'
      ? 'Folio could not apply your last input. Saving has stopped. Copy the text below before reopening the presentation.'
      : '입력 확정에 실패했습니다. 아래 입력을 복사해 보관한 뒤 문서를 다시 열어 주세요. 저장은 중단되었습니다.';
    let panel = session.stage.querySelector<HTMLElement>('.pptx-failed-input');
    if (!panel) {
      panel = document.createElement('section'); panel.className = 'pptx-failed-input'; panel.setAttribute('role', 'alert');
      const title = document.createElement('p'); title.textContent = message;
      const text = document.createElement('textarea'); text.readOnly = true; text.setAttribute('aria-label', language()==='en'?'Recovered text':'보관된 입력');
      panel.append(title, text); session.stage.append(panel);
    }
    panel.querySelector('textarea')!.value = session.failures.map(item => item.text).join('\n\n');
    if (this.session === session) { this.revision++; this.exports.clear(); this.emit(); this.options.onError?.(message); }
  }

  private shortcut(session: Session | undefined, action: PptxShortcut) {
    if (!session || !this.active(session)) return;
    if (session.composing || session.handle.officerState().composing) return;
    this.options.onShortcut?.(action);
  }

  async export(): Promise<PptxExport>;
  async export(options: { recovery: true }): Promise<PptxExport | null>;
  async export(options?: { recovery: true }): Promise<PptxExport | null> {
    const session = this.session;
    if (!session) throw new Error('열린 프레젠테이션이 없습니다.');
    const before = session.handle.officerState();
    if (before.pageCount > 200) {
      if (options?.recovery) return null;
      throw new Error('200장이 넘는 프레젠테이션은 저장할 수 없습니다. 실행 취소 또는 슬라이드 삭제 후 저장해 주세요.');
    }
    if (session.failures.length) {
      if (options?.recovery) return null;
      throw new Error(language()==='en'
        ? 'Copy the recovered text before reopening the presentation. Folio could not apply your last input.'
        : '입력 확정에 실패했습니다. 보관된 입력을 복사한 뒤 문서를 다시 열어 주세요.');
    }
    const dialog = before.dialog || !!session.stage.querySelector('office-kit-pptx-editor')?.shadowRoot?.querySelector('dialog[open], [role="dialog"]');
    if (session.composing || before.composing || before.liveEditing || dialog || (options?.recovery && before.pending)) {
      if (options?.recovery) return null;
      throw new Error('입력이나 대화상자를 마친 뒤 저장해 주세요.');
    }
    if (!options?.recovery) await session.handle.officerCommit();
    this.assertCurrent(session);
    const state = session.handle.officerState(), revision = this.revision;
    const original = (state.snapshotVersion ?? state.version) === session.initialVersion ? session.source : undefined;
    const bytes = original ? original.slice() : await session.handle.snapshot();
    if (bytes.byteLength > 32 * 1024 * 1024) {
      if (options?.recovery) return null;
      throw new Error('32MB가 넘는 프레젠테이션은 저장할 수 없습니다. 실행 취소 또는 큰 그림 삭제 후 저장해 주세요.');
    }
    if (!options?.recovery && !original) {
      // Reopen edited packages before writing them: a successful ZIP operation
      // alone does not guarantee the result stays within the reader's limits.
      const { inspectPptx } = await import('./pptx-codec'); await inspectPptx(bytes);
    }
    this.assertCurrent(session);
    // A concurrent draft must never be acknowledged by this older snapshot.
    if (this.revision === revision) this.exports.set(revision, { session, version: state.version });
    return { bytes, revision };
  }

  notifySaved(revision: number, name?: string): boolean {
    const saved = this.exports.get(revision), session = this.session;
    if (!saved || !session || saved.session !== session || revision !== this.revision || session.composing) return false;
    const state = session.handle.officerState();
    if (state.pending || state.composing || state.liveEditing || session.formDirty || session.failures.length) return false;
    if (!session.handle.officerMarkSaved(saved.version, name)) return false;
    this.emit(); return true;
  }

  async command(id: string, params?: unknown): Promise<unknown> {
    const session = this.session;
    if (!session) return;
    if (session.composing || session.handle.officerState().composing) return false;
    await session.handle.officerCommit(); this.assertCurrent(session);
    const result = await session.handle.officerCommand(id, params);
    this.assertCurrent(session); this.emit(); return result;
  }
  async insertStudioImage(file:File):Promise<number>{
    const session=this.session;
    if(!session || !['image/png','image/jpeg'].includes(file.type)||!file.size||file.size>10*1024*1024)return 0;
    const url=URL.createObjectURL(file),image=new Image();
    try{
      image.src=url;
      const [bytes]=await Promise.all([file.arrayBuffer(),image.decode()]);
      this.assertCurrent(session);
      if(image.naturalWidth*image.naturalHeight>40_000_000)throw Error('슬라이드에는 4천만 화소 이하 이미지를 넣을 수 있습니다.');
      return (await this.command('studio-image',{bytes:new Uint8Array(bytes),name:file.name,width:image.naturalWidth,height:image.naturalHeight}))===true?1:0;
    }finally{URL.revokeObjectURL(url);}
  }

  async setZoom(ratio: number): Promise<void> {
    if (!Number.isFinite(ratio)) return;
    const session = this.session;
    if (session) { await session.handle.officerCommand('zoom', Math.max(0.1, Math.min(4, ratio))); this.assertCurrent(session); this.emit(); }
  }
  private dispose(session: Session) {
    session.cancelShow?.();
    for (const dispose of session.disposers) dispose();
    session.handle.destroy(); session.stage.remove();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true; this.epoch++; this.exports.clear();
    if (this.session) this.dispose(this.session);
    this.session = undefined; this.root.remove();
  }
}

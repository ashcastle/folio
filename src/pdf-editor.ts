import {notice as uiNotice,label as uiLabel,language,localizeControls} from './ui-language';
import { markMatrix, pdfBox, resizedMark, scaleFromCorner, viewBox, viewSize } from './pdf-geometry';
import { composeHangul } from './hangul-display';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/page_viewport';
import type { PdfDocumentModel, PdfEdits, PdfEditorOptions, PdfExport, PdfMark, PdfPageInfo, PdfRotation, PdfState } from './pdf-types';
import { findPdfText, pdfSearchQuery, type PdfTextFragment, type PdfTextMatch } from './pdf-search';
import './pdf-editor.css';
import {readPdfImage,type PdfImageAsset} from './pdf-image';
import {stampLibrary} from './pdf-stamp-dialog';
import {loadPdfRuntime} from './pdf-runtime';

type ViewMode = 'manual' | 'auto' | 'width' | 'page';
type Tool = 'select' | 'text' | 'highlight' | 'ink' | 'stamp';
type Scene = { element: HTMLElement; overlay: HTMLElement; viewport: PageViewport; textDivs: HTMLElement[]; dispose(): void };
type SearchHit = PdfTextMatch & { page: number; markId?: string };
type Dependencies = { pdf: Awaited<ReturnType<typeof loadPdfRuntime>>; codec: typeof import('./pdf-codec') };
const copyEdits = (edits: PdfEdits): PdfEdits => ({ pages: edits.pages.map(page => ({ ...page })), marks: edits.marks.map(mark => ({ ...mark,...(mark.points?{points:mark.points.map(p=>[...p] as [number,number])}:{}) })) });
const keyOf = (edits: PdfEdits) => JSON.stringify(edits);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const message = (error: unknown) => uiNotice(error instanceof Error ? error.message : String(error));
const MAX_PIXELS = 8_000_000;
// The bundled Folio Sans has ascent 1160, descent -288, and 1000 units/em.
const FONT_HEIGHT = 1.448;

/** Page rendering is staged; history contains only page settings and Folio marks. */
export class PdfEditor {
  readonly ready = Promise.resolve();
  private dependencies?: Promise<Dependencies>;
  private fontBytes?: Promise<Uint8Array>;
  private measure?: CanvasRenderingContext2D;
  private model?: PdfDocumentModel;
  private pdf?: PDFDocumentProxy;
  private activeTask?: PDFDocumentLoadingTask;
  private edits: PdfEdits = { pages: [], marks: [] };
  private history: PdfEdits[] = [];
  private historyIndex = 0;
  private savedKey = '';
  private lastExport?: { revision: number; edits: PdfEdits };
  private revision = 0;
  private documentEpoch = 0;
  private loadOperation = 0;
  private viewOperation = 0;
  private loading = false;
  private rendering = false;
  private destroyed = false;
  private currentPage = 0;
  private zoom = 1;
  private viewMode: ViewMode = 'manual';
  private resizeObserver?: ResizeObserver;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private name = '';
  private tool: Tool = 'select';
  private selected?: string;
  private stamp?: PdfImageAsset;
  private imageInput:HTMLInputElement;
  private scene?: Scene;
  private tasks = new Set<PDFDocumentLoadingTask>();
  private renderTasks = new Set<RenderTask>();
  private dialog?: HTMLDialogElement;
  private readonly escapeKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229
      || this.destroyed || this.loading || this.rendering || !this.model || !this.root.isConnected
      || this.root.closest('[hidden],[inert]') || document.querySelector('dialog[open]')) return;
    event.preventDefault(); event.stopPropagation();
    this.cancelDrag(); this.tool = 'select';
    if (!this.findBar.hidden) this.closeFind();
    this.updateToolNotice();
    this.drawMarks(); this.sync(); this.focusSelection();
  };
  private formChanged = false;
  private composing = false;
  private drag?: { pointerId: number; start: number[]; clientStart: number[]; mark?: PdfMark; preview?: PdfMark; moved: boolean; resize?:boolean; points?:number[][]; deferred: boolean };
  private readonly endPointer = (event: PointerEvent) => { if (this.drag?.pointerId === event.pointerId) this.pointerUp(event); };
  private readonly cancelPointer = () => this.cancelDrag();
  private readonly interruptPointer = (event: PointerEvent) => {
    if (this.drag?.pointerId !== event.pointerId) return;
    if (event.type === 'pointerdown' || !this.acceptsMove(event)) this.cancelDrag();
  };
  private acceptsMove(event: PointerEvent): boolean {
    // Some macOS input clients deliver a trusted down/drag/up stream with
    // no button mask, even on down. Never reinterpret loss of a real button
    // as this case. Keep such motion private until a matching left release.
    if (!this.drag?.deferred) return event.buttons === 1;
    return event.isTrusted && event.isPrimary && event.pointerType === 'mouse'
      && event.button === -1 && event.buttons === 0
      && !!this.scene?.element.hasPointerCapture(event.pointerId);
  }
  private readonly visibilityChanged = () => { if (document.hidden) this.cancelDrag(); };
  private root: HTMLElement;
  private toolbar: HTMLElement;
  private viewportHost: HTMLElement;
  private notice: HTMLElement;
  private pageInput: HTMLInputElement;
  private findBar: HTMLElement;
  private findInput: HTMLInputElement;
  private findStatus: HTMLElement;
  private findTimer?: ReturnType<typeof setTimeout>;
  private findOperation = 0;
  private findComposing = false;
  private findBusy = false;
  private findTruncated = false;
  private findError = '';
  private findHits: SearchHit[] = [];
  private findIndex = -1;
  private textCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<PdfTextFragment[]>>>();

  constructor(private host: HTMLElement, private options: PdfEditorOptions = {}) {
    this.root = document.createElement('section'); this.root.className = 'pdf-editor'; this.root.tabIndex = -1; this.root.setAttribute('aria-label', uiLabel('PDF 편집기'));
    this.root.innerHTML = '<div class="pdf-toolbar" role="toolbar" aria-label="PDF 도구">'
      + '<button type="button" data-pdf-action="previous" aria-label="이전 쪽" title="이전 쪽 (Page Up)">◀</button><input class="pdf-page-number" type="number" min="1" value="1" aria-label="현재 쪽"><span class="pdf-page-total">/ 0</span><button type="button" data-pdf-action="next" aria-label="다음 쪽" title="다음 쪽 (Page Down)">▶</button>'
      + '<button type="button" data-pdf-action="width" title="창 너비에 맞추기">쪽 너비</button><button type="button" data-pdf-action="page-fit" title="한 쪽 전체 보기">한 쪽</button>'
      + '<span class="pdf-divider"></span><button type="button" data-pdf-action="search" title="문서에서 찾기 · ⌘/Ctrl+F">찾기</button><button type="button" data-pdf-action="select">선택</button><button type="button" data-pdf-action="text">텍스트</button><button type="button" data-pdf-action="highlight">강조</button>'
      + '<button type="button" data-pdf-action="image">사진 넣기</button><button type="button" data-pdf-action="ink">그리기</button><input type="color" class="pdf-pen-color" aria-label="펜 색상" value="#cc0000"><input type="number" class="pdf-pen-width" aria-label="펜 두께" min="0.5" max="24" step="0.5" value="2"><button type="button" data-pdf-action="stamps">인감</button>'
      + '<button type="button" data-pdf-action="edit">표시 편집</button><button type="button" data-pdf-action="delete">삭제</button><span class="pdf-divider"></span><button type="button" data-pdf-action="rotate">90° 회전</button><button type="button" data-pdf-action="undo" aria-label="실행 취소">↶</button><button type="button" data-pdf-action="redo" aria-label="다시 실행">↷</button>'
      + '</div><div class="pdf-find" role="search" hidden><input type="search" aria-label="PDF에서 찾기" placeholder="문서에서 찾기" maxlength="256"><span class="pdf-find-status" aria-live="polite"></span><button type="button" data-find="previous" aria-label="이전 검색 결과">↑</button><button type="button" data-find="next" aria-label="다음 검색 결과">↓</button><button type="button" data-find="close" aria-label="찾기 닫기">×</button></div><p class="pdf-notice" role="status">PDF를 열어 주세요.</p><div class="pdf-scroll"><div class="pdf-empty">PDF</div></div>';
    this.host.append(this.root);
    this.imageInput=document.createElement('input');this.imageInput.type='file';this.imageInput.accept='image/png,image/jpeg,image/webp';this.imageInput.hidden=true;this.imageInput.setAttribute('aria-label','PDF에 넣을 사진');this.root.append(this.imageInput);
    this.imageInput.addEventListener('change',()=>{const file=this.imageInput.files?.[0],epoch=this.documentEpoch;this.imageInput.value='';if(file)this.perform(async()=>{const asset=await readPdfImage(file);if(this.destroyed||epoch!==this.documentEpoch)return;this.assertAvailable(true);this.placeImage(asset);});});
    this.toolbar = this.root.querySelector('.pdf-toolbar')!; this.viewportHost = this.root.querySelector('.pdf-scroll')!;
    localizeControls(this.root);
    this.notice = this.root.querySelector('.pdf-notice')!; this.pageInput = this.root.querySelector('input')!;
    this.findBar = this.root.querySelector('.pdf-find')!; this.findInput = this.findBar.querySelector('input')!; this.findStatus = this.findBar.querySelector('.pdf-find-status')!;
    this.findInput.addEventListener('compositionstart', () => { this.findComposing = true; this.cancelFind(); this.syncFind(); });
    this.findInput.addEventListener('compositionend', () => { this.findComposing = false; this.scheduleFind(); });
    this.findInput.addEventListener('input', event => { if (!this.findComposing && !(event as InputEvent).isComposing) this.scheduleFind(); });
    this.findInput.addEventListener('keydown', event => {
      if (event.isComposing || this.findComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeFind(); }
      else if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (!this.findBusy) this.perform(() => this.moveFind(event.shiftKey ? -1 : 1)); }
    });
    this.findBar.addEventListener('click', event => { const action = (event.target as Element).closest<HTMLElement>('[data-find]')?.dataset.find; if (action === 'close') this.closeFind(); else if (action) this.perform(() => this.moveFind(action === 'next' ? 1 : -1)); });
    this.toolbar.addEventListener('click', event => { const id = (event.target as Element).closest<HTMLElement>('[data-pdf-action]')?.dataset.pdfAction; if (id) this.perform(() => this.command(id)); });
    this.pageInput.addEventListener('change', () => {
      const value = Number(this.pageInput.value);
      if (!Number.isInteger(value) || value < 1 || value > this.edits.pages.length) {
        this.pageInput.value = String(this.currentPage + 1);
        // Keep validation next to the page field. A global error also leaves
        // an unrelated toast and a stale message in the document status bar.
        this.notice.textContent = language()==='en'?`Enter a page number from 1 to ${this.edits.pages.length}.`:`1~${this.edits.pages.length} 사이의 쪽 번호를 입력하세요.`;
        this.notice.scrollLeft = 0;
      } else {
        this.updateToolNotice();
        if (value !== this.currentPage + 1) this.perform(() => this.command('page', { value }));
      }
    });
    this.pageInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        this.pageInput.blur();
        this.viewportHost.focus({ preventScroll: true });
      }
    });
    this.viewportHost.tabIndex = 0;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
      this.resizeObserver.observe(this.viewportHost);
    }
    document.addEventListener('keydown', this.pageKeydown);
    this.root.addEventListener('keydown', event => this.keydown(event));
    document.addEventListener('keydown', this.escapeKeydown, true);
    window.addEventListener('pointerup', this.endPointer, true);
    window.addEventListener('pointerdown', this.interruptPointer, true);
    window.addEventListener('pointermove', this.interruptPointer, true);
    window.addEventListener('contextmenu', this.cancelPointer, true);
    document.addEventListener('visibilitychange', this.visibilityChanged);
    window.addEventListener('blur', this.cancelPointer);
    this.sync();
  }

  private modules() {
    return this.dependencies ??= Promise.all([loadPdfRuntime(), import('./pdf-codec')]).then(([pdf, codec]) => ({ pdf, codec })).catch(error => {
      this.dependencies = undefined; throw error;
    });
  }
  private assertAvailable(edit = false) {
    if (this.destroyed) throw new Error('PDF 편집기가 닫혔습니다.');
    if (this.loading) throw new Error('PDF를 여는 중입니다.');
    if (!this.model) throw new Error('열린 PDF가 없습니다.');
    if (edit && this.model.readOnly) throw new Error('이 PDF는 읽기 전용입니다.');
  }
  private perform(action: () => unknown | Promise<unknown>) { Promise.resolve().then(action).catch(error => this.report(error)); }
  private report(error: unknown) { if (this.destroyed) return; this.notice.textContent = message(error); const field = this.dialog?.querySelector('.pdf-form-error'); if (field) field.textContent = message(error); this.options.onError?.(message(error)); }

  context(): PdfState {
    return { dirty: !!this.model && (this.formChanged || !!this.drag?.moved || keyOf(this.edits) !== this.savedKey), revision: this.revision,
      pageCount: this.edits.pages.length, currentPage: this.currentPage + 1, canUndo: this.historyIndex > 0,
      canRedo: this.historyIndex + 1 < this.history.length, zoom: this.zoom, warnings: [...(this.model?.warnings ?? [])], readOnly: this.model?.readOnly ?? true };
  }
  private updateToolNotice() {
    if (!this.model) return;
    const help: Record<Tool, string> = {
      select: '표시를 끌어 옮기거나 모서리로 크기를 조절하세요. Page Up과 Page Down으로 쪽을 넘깁니다.',
      text: '글을 넣을 위치를 누르세요. Esc를 누르면 선택 도구로 돌아갑니다.',
      highlight: '강조할 영역을 드래그하세요. Esc를 누르면 선택 도구로 돌아갑니다.',
      ink: '펜 색상과 두께를 고른 뒤 그리세요. Esc를 누르면 선택 도구로 돌아갑니다.',
      stamp: '빈 곳을 누르면 인감을 찍습니다. 찍은 인감을 누르면 이동하거나 크기를 조절할 수 있습니다.',
    };
    const hint = this.model.readOnly ? '읽기 전용 PDF입니다. 원본 내용은 직접 수정할 수 없습니다.' : help[this.tool];
    this.notice.textContent = [uiLabel(hint), ...this.model.warnings.map(uiLabel)].join(' · ');
  }
  private sync() {
    const state = this.context(), busy = this.loading || this.rendering, noDocument = !this.model;
    for (const mark of this.scene?.overlay.querySelectorAll<HTMLElement>('[data-mark]') ?? []) {
      const selected=mark.dataset.mark===this.selected;mark.setAttribute('aria-selected',String(selected));
      const handle=mark.querySelector('.pdf-resize');
      if(selected&&!state.readOnly&&!handle){const grip=document.createElement('span');grip.className='pdf-resize';grip.dataset.resize='true';grip.setAttribute('aria-label',uiLabel('모서리를 드래그해 크기 조절'));mark.append(grip);}else if(!selected||state.readOnly)handle?.remove();
    }
    for (const button of this.toolbar.querySelectorAll<HTMLButtonElement>('button')) {
      const id = button.dataset.pdfAction!;
      button.disabled = busy || noDocument || (['text', 'highlight', 'image','ink','stamps','edit', 'delete', 'rotate', 'undo', 'redo'].includes(id) && state.readOnly)
        || (['edit', 'delete'].includes(id) && !this.selected) || (id === 'previous' && this.currentPage === 0)
        || (id === 'next' && this.currentPage >= state.pageCount - 1) || (id === 'undo' && !state.canUndo) || (id === 'redo' && !state.canRedo);
      if (id === 'width' || id === 'page-fit') button.setAttribute('aria-pressed', String(this.viewMode === (id === 'width' ? 'width' : 'page')));
      if (['select', 'text', 'highlight','ink','stamps'].includes(id)) button.setAttribute('aria-pressed', String(this.tool === (id === 'stamps' ? 'stamp' : id)));
    }
    for(const input of this.toolbar.querySelectorAll<HTMLInputElement>('.pdf-pen-color,.pdf-pen-width'))input.disabled=busy||noDocument||state.readOnly;
    this.pageInput.disabled = busy || noDocument;
    this.pageInput.max = String(state.pageCount);
    if (busy || document.activeElement !== this.pageInput) this.pageInput.value = String(state.currentPage);
    this.root.querySelector('.pdf-page-total')!.textContent = `/ ${state.pageCount}`;
    if (this.root.dataset.tool !== this.tool) this.updateToolNotice();
    this.root.dataset.tool = this.tool; this.root.setAttribute('aria-busy', String(busy));
    this.syncFind();
    this.options.onState?.(state);
    return state;
  }

  async load(bytes: Uint8Array, name: string): Promise<PdfState> {
    if (this.destroyed) throw new Error('PDF 편집기가 닫혔습니다.');
    const operation = ++this.loadOperation; this.loading = true; this.viewOperation++; this.rendering = false; this.cancelRenders(); this.cancelFind();
    for (const pending of this.tasks) void pending.destroy().catch(() => {});
    this.sync();
    let candidate: PDFDocumentProxy | undefined, task: PDFDocumentLoadingTask | undefined, scene: Scene | undefined;
    try {
      this.options.onProgress?.('PDF 도구 불러오는 중…');
      const { pdf, codec } = await this.modules();
      this.options.onProgress?.('PDF 파일 읽는 중…');
      const model = await codec.openPdf(bytes, () => this.loadFont());
      if (!model.pages.length || model.pages.length > 200) throw new Error('PDF는 1~200쪽까지 열 수 있습니다.');
      this.checkLoad(operation);
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}pdfjs/${path}/`, document.baseURI).href;
      task = pdf.getDocument({ data: model.renderBytes.slice(), enableXfa: false, stopAtErrors: true, cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm') }); this.tasks.add(task);
      this.options.onProgress?.('PDF 화면 엔진 준비 중…');
      candidate = await task.promise; this.checkLoad(operation);
      this.options.onProgress?.('PDF 페이지 그리는 중…');
      if (candidate.numPages !== model.pages.length) throw new Error('PDF 페이지 정보를 확인할 수 없습니다.');
      scene = await this.draw(candidate, model.pages[0], this.zoom,model.marks.some(mark=>mark.kind==='text')); this.checkLoad(operation);
      this.closeForm(); this.drag = undefined; this.cancelRenders(); const old = this.activeTask;
      this.scene?.dispose(); this.scene = scene; scene = undefined;
      this.model = model; this.pdf = candidate; this.activeTask = task; candidate = undefined; this.name = name; this.edits = copyEdits(model);
      this.closeFind(); this.findInput.value = '';
      this.history = [copyEdits(this.edits)]; this.historyIndex = 0; this.savedKey = keyOf(this.edits); this.currentPage = 0; this.selected = undefined; this.stamp=undefined;this.tool='select';
      this.lastExport = undefined;
      this.revision++; this.documentEpoch++; this.viewOperation++; this.viewportHost.replaceChildren(this.scene.element);
      this.viewMode = 'manual';
      this.viewportHost.scrollTop = this.viewportHost.scrollLeft = 0;
      this.drawMarks();
      this.updateToolNotice();
      if (old) void old.destroy().catch(() => {});
      return this.context();
    } catch (error) {
      scene?.dispose(); if (task && task !== this.activeTask) await task.destroy().catch(() => {});
      throw error;
    } finally { if (task) this.tasks.delete(task); if (operation === this.loadOperation && !this.destroyed) { this.loading = false; if (!this.findBar.hidden) this.scheduleFind(); this.sync(); } }
  }
  private checkLoad(operation: number) { if (this.destroyed || operation !== this.loadOperation) throw new Error('다른 PDF 열기가 시작되어 취소되었습니다.'); }
  private cancelRenders() { for (const task of this.renderTasks) task.cancel(); this.renderTasks.clear(); }

  private async draw(pdf: PDFDocumentProxy, info: PdfPageInfo, zoom: number,needsFont=this.edits.marks.some(mark=>mark.kind==='text')): Promise<Scene> {
    const { pdf: library } = await this.modules(), page = await pdf.getPage(info.sourceIndex + 1);
    this.options.onProgress?.('PDF 글꼴 준비 중…');
    if(needsFont)await this.textFont(12);
    this.options.onProgress?.('PDF 원본 그리는 중…');
    const viewport = page.getViewport({ scale: zoom * 96 / 72, rotation: info.rotation });
    if (![viewport.width, viewport.height].every(value => Number.isFinite(value) && value > 0 && value <= 30000)) throw new Error('PDF 페이지 크기를 표시할 수 없습니다.');
    const element = document.createElement('div'); element.className = 'pdf-page'; element.setAttribute('aria-label', language()==='en'?`Page ${info.sourceIndex + 1}`:`${info.sourceIndex + 1}쪽`);
    element.style.width = `${viewport.width}px`; element.style.height = `${viewport.height}px`; element.style.setProperty('--total-scale-factor', String(viewport.scale));
    const canvas = document.createElement('canvas'); canvas.setAttribute('aria-label', uiLabel('PDF 원본 페이지'));
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)), 8192 / Math.max(viewport.width, viewport.height));
    canvas.width = Math.max(1, Math.floor(viewport.width * ratio)); canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
    canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
    const context = canvas.getContext('2d'); if (!context) throw new Error('PDF 화면을 준비할 수 없습니다.');
    const text = document.createElement('div'); text.className = 'textLayer pdf-text-layer';
    const overlay = document.createElement('div'); overlay.className = 'pdf-marks'; element.append(canvas, text, overlay);
    const task = page.render({ canvas, canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }); this.renderTasks.add(task);
    let textLayer: InstanceType<typeof library.TextLayer> | undefined;
    try {
      await task.promise;
      this.options.onProgress?.('PDF 텍스트 준비 중…');
      try { const content = await page.getTextContent(); this.cacheText(pdf, info.sourceIndex, content.items); textLayer = new library.TextLayer({ textContentSource: content, container: text, viewport }); await textLayer.render(); }
      catch { text.replaceChildren(); }
      element.addEventListener('pointerdown', event => this.pointerDown(event));
      element.addEventListener('pointermove', event => this.pointerMove(event));
      element.addEventListener('pointerup', event => this.pointerUp(event));
      element.addEventListener('pointercancel', event => { if (this.drag?.pointerId === event.pointerId) this.cancelDrag(); });
      element.addEventListener('lostpointercapture', event => { if (this.drag?.pointerId === event.pointerId) this.cancelDrag(); });
      element.addEventListener('dblclick', event => { const id = (event.target as Element).closest<HTMLElement>('[data-mark]')?.dataset.mark; if (id && this.tool==='select' && !this.model?.readOnly) { this.selected = id; this.openForm(this.edits.marks.find(mark => mark.id === id)!); } });
      return { element, overlay, viewport, textDivs: textLayer?.textDivs ?? [], dispose: () => { textLayer?.cancel(); page.cleanup(); } };
    } catch (error) { textLayer?.cancel(); page.cleanup(); throw error; }
    finally { this.renderTasks.delete(task); }
  }

  private fitZoom(info: PdfPageInfo, mode: ViewMode, manual = this.zoom) {
    const host = this.viewportHost;
    if (mode === 'manual' || !host.clientWidth || !host.clientHeight) return manual;
    const style = getComputedStyle(host);
    const available = (size: number, a: string, b: string) => size - (parseFloat(a) || 0) - (parseFloat(b) || 0) - 2;
    const w = available(host.clientWidth, style.paddingLeft, style.paddingRight);
    const h = available(host.clientHeight, style.paddingTop, style.paddingBottom);
    const sideways = info.rotation % 180 !== 0;
    const width = (sideways ? info.height : info.width) * 96 / 72;
    const height = (sideways ? info.width : info.height) * 96 / 72;
    const fit = Math.min(w / width, mode === 'page' ? h / height : mode === 'auto' ? .9 : 4);
    return clamp(Math.floor(fit * 100) / 100, .1, 4);
  }
  private scheduleFit() {
    clearTimeout(this.resizeTimer);
    if (this.viewMode === 'manual' || this.destroyed) return;
    this.resizeTimer = setTimeout(() => {
      if (!this.model || this.destroyed || this.loading || this.viewMode === 'manual' || !this.viewportHost.clientWidth) return;
      if (this.rendering || this.drag) { this.scheduleFit(); return; }
      if (this.fitZoom(this.edits.pages[this.currentPage], this.viewMode) !== this.zoom)
        this.perform(() => this.showPage(this.currentPage));
    }, 110);
  }
  private async showPage(index: number, zoom = this.zoom, findOperation?: number, mode = this.viewMode) {
    this.assertAvailable(); if (!Number.isInteger(index) || index < 0 || index >= this.edits.pages.length) throw new Error('쪽 번호를 확인하세요.');
    if (this.drag) throw new Error('표시 편집을 마친 뒤 쪽을 이동하세요.');
    zoom = this.fitZoom(this.edits.pages[index], mode, zoom);
    const operation = ++this.viewOperation, epoch = this.documentEpoch; this.cancelRenders(); this.rendering = true; this.sync();
    let scene: Scene | undefined;
    try {
      scene = await this.draw(this.pdf!, this.edits.pages[index], zoom);
      if (this.destroyed || operation !== this.viewOperation || epoch !== this.documentEpoch || this.loading || findOperation !== undefined && findOperation !== this.findOperation) { scene.dispose(); return; }
      const host = this.viewportHost;
      const samePage = index === this.currentPage;
      const preserve = samePage && this.scene?.viewport.rotation === scene.viewport.rotation;
      const [left,top] = [host.scrollLeft, host.scrollTop], ratio = zoom / this.zoom;
      this.scene?.dispose(); this.scene = scene; scene = undefined;
      this.currentPage = index; this.zoom = zoom; this.viewMode = mode;
      if (!samePage) { this.selected = undefined; this.updateToolNotice(); }
      host.replaceChildren(this.scene.element); this.drawMarks(); this.drawFind();
      // Each page opens at its beginning. When magnifying the current page,
      // keep the reading position and selected annotation on screen.
      host.scrollTop = preserve && top ? (top + host.clientHeight / 2) * ratio - host.clientHeight / 2 : 0;
      host.scrollLeft = preserve && left ? (left + host.clientWidth / 2) * ratio - host.clientWidth / 2 : 0;
      if (this.selected) this.scene.overlay.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' });
    } catch (error) { scene?.dispose(); if (operation === this.viewOperation && !this.destroyed && (error as Error)?.name !== 'RenderingCancelledException') throw error; }
    finally { if (operation === this.viewOperation && !this.destroyed) { this.rendering = false; this.sync(); } }
  }
  async setZoom(value: number, initial = false) {
    if (!Number.isFinite(value)) throw new Error('확대 비율을 확인하세요.');
    await this.showPage(this.currentPage, clamp(value, .25, 4), undefined, initial ? 'auto' : 'manual');
  }

  private fragments(items: readonly unknown[]): PdfTextFragment[] {
    return items.filter((item): item is PdfTextFragment => !!item && typeof item === 'object' && 'str' in item && typeof item.str === 'string').map(item => ({ str: item.str, hasEOL: item.hasEOL }));
  }
  private cacheText(pdf: PDFDocumentProxy, index: number, items: readonly unknown[]) {
    let cache = this.textCache.get(pdf); if (!cache) { cache = new Map(); this.textCache.set(pdf, cache); }
    cache.set(index, Promise.resolve(this.fragments(items)));
  }
  private pageText(pdf: PDFDocumentProxy, index: number): Promise<PdfTextFragment[]> {
    let cache = this.textCache.get(pdf); if (!cache) { cache = new Map(); this.textCache.set(pdf, cache); }
    const cached = cache.get(index); if (cached) return cached;
    const pending: Promise<PdfTextFragment[]> = pdf.getPage(index + 1).then(page => page.getTextContent()).then(content => this.fragments(content.items)).catch(error => { if (cache!.get(index) === pending) cache!.delete(index); throw error; });
    cache.set(index, pending); return pending;
  }
  private cancelFind() { clearTimeout(this.findTimer); this.findTimer = undefined; this.findOperation++; this.findBusy = false; }
  private closeFind() {
    this.cancelFind(); this.findHits = []; this.findIndex = -1; this.findError = ''; this.findTruncated = false; this.findBar.hidden = true; this.drawFind();
    if (this.findBar.contains(document.activeElement)) { this.viewportHost.tabIndex = 0; this.viewportHost.focus({ preventScroll: true }); }
  }
  private syncFind() {
    this.findInput.disabled = this.loading || !this.pdf;
    const total=this.findHits.length.toLocaleString(),en=language()==='en';
    const count=en?total+(this.findTruncated?'+':''):total+'개'+(this.findTruncated?' 이상':'');
    this.findStatus.textContent = this.findBusy ? uiLabel('찾는 중…') : this.findError ||
      (!pdfSearchQuery(this.findInput.value) ? '' : this.findHits.length ? `${this.findIndex + 1} / ${count}` : uiLabel('결과 없음'));
    for (const button of this.findBar.querySelectorAll<HTMLButtonElement>('[data-find=previous],[data-find=next]')) button.disabled = this.loading || this.rendering || this.findBusy || !this.findHits.length;
  }
  private scheduleFind() {
    this.cancelFind(); this.findHits = []; this.findIndex = -1; this.findError = ''; this.findTruncated = false; this.drawFind();
    const query = this.findInput.value, operation = this.findOperation;
    if (this.findBar.hidden || !pdfSearchQuery(query) || this.loading || !this.pdf) { this.syncFind(); return; }
    this.findBusy = true; this.syncFind();
    this.findTimer = setTimeout(() => { this.findTimer = undefined; void this.find(query, operation); }, 150);
  }
  private async find(query: string, operation: number) {
    const pdf = this.pdf!, epoch = this.documentEpoch, hits: SearchHit[] = [], marks = this.edits.marks.filter(mark => mark.kind === 'text');
    const current = () => !this.destroyed && !this.loading && operation === this.findOperation && epoch === this.documentEpoch;
    try {
      let sliceStart = performance.now();
      for (let page = 0; page < pdf.numPages; page++) {
        const items = await this.pageText(pdf, page); if (!current()) return;
        hits.push(...findPdfText(items, query, 10_001 - hits.length).map(match => ({ ...match, page })));
        for (const mark of marks.filter(mark => mark.sourceIndex === page)) hits.push(...findPdfText([{ str: mark.text }], query, 10_001 - hits.length).map(match => ({ ...match, page, markId: mark.id })));
        if (hits.length > 10_000) break;
        // Cached pages resolve in microtasks; give typing/cancellation a turn too.
        if (performance.now() - sliceStart >= 12) {
          await new Promise<void>(resolve => setTimeout(resolve, 0)); if (!current()) return;
          sliceStart = performance.now();
        }
      }
      if (!current()) return;
      this.findTruncated = hits.length > 10_000; this.findHits = hits.slice(0, 10_000); this.findBusy = false;
      if (this.findHits.length) {
        const index = this.findHits.findIndex(hit => hit.page >= this.currentPage);
        await this.showFind(index < 0 ? 0 : index, operation);
      } else this.drawFind();
    } catch (error) { if (current()) { this.findError = language()==='en'?`Search failed. ${message(error)}`:`검색하지 못했습니다: ${message(error)}`; this.findBusy = false; } }
    finally { if (current()) this.syncFind(); }
  }
  private async moveFind(step: number) {
    if (this.findBusy || !this.findHits.length || this.loading || this.rendering) return;
    await this.showFind((this.findIndex + step + this.findHits.length) % this.findHits.length, this.findOperation);
  }
  private async showFind(index: number, operation: number) {
    const hit = this.findHits[index]; if (!hit || operation !== this.findOperation) return;
    this.findIndex = index; this.syncFind();
    if (hit.page !== this.currentPage) await this.showPage(hit.page, this.zoom, operation);
    if (operation !== this.findOperation || hit.page !== this.currentPage) return;
    this.drawFind(); this.syncFind();
    this.scene?.element.querySelector<HTMLElement>('.pdf-find-hit.is-current')?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }
  private drawFind() {
    const scene = this.scene; if (!scene) return;
    scene.element.querySelector('.pdf-find-layer')?.remove(); if (this.findBar.hidden) return;
    const layer = document.createElement('div'); layer.className = 'pdf-find-layer'; layer.setAttribute('aria-hidden', 'true');
    const bounds = scene.element.getBoundingClientRect(); let count = 0;
    for (const [index, hit] of this.findHits.entries()) {
      if (hit.page !== this.currentPage || count >= 2000 && index !== this.findIndex) continue;
      const rects: DOMRect[] = [];
      if (hit.markId) {
        const mark = Array.from(scene.overlay.querySelectorAll<HTMLElement>('[data-mark]')).find(element => element.dataset.mark === hit.markId);
        if (mark) rects.push(mark.getBoundingClientRect());
      } else for (const segment of hit.segments) {
        const node = scene.textDivs[segment.item]?.firstChild; if (node?.nodeType !== 3) continue;
        const range = document.createRange(); range.setStart(node, Math.min(segment.from, node.textContent!.length)); range.setEnd(node, Math.min(segment.to, node.textContent!.length));
        if (range.getClientRects) rects.push(...Array.from(range.getClientRects()));
      }
      for (const rect of rects) {
        if (!rect.width || !rect.height) continue;
        const highlight = document.createElement('div'); highlight.className = 'pdf-find-hit' + (index === this.findIndex ? ' is-current' : '');
        highlight.style.cssText = `left:${rect.left - bounds.left}px;top:${rect.top - bounds.top}px;width:${rect.width}px;height:${rect.height}px;`;
        layer.append(highlight); count++;
      }
    }
    scene.element.append(layer);
  }

  private change(next: PdfEdits) {
    this.assertAvailable(true); if (keyOf(next) === keyOf(this.edits)) return;
    this.edits = copyEdits(next); this.history.splice(this.historyIndex + 1); this.history.push(copyEdits(next));
    if (this.history.length > 100) this.history.shift(); this.historyIndex = this.history.length - 1;
    this.revision++; this.drawMarks(); this.sync();
    if (!this.findBar.hidden) this.scheduleFind();
  }
  async command(id: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.assertAvailable(); if (this.dialog?.open) throw new Error('표시 편집을 적용하거나 취소한 뒤 다시 시도하세요.');
    if (id === 'search') { const wasHidden = this.findBar.hidden; this.findBar.hidden = false; this.findInput.focus(); this.findInput.select(); if (wasHidden && pdfSearchQuery(this.findInput.value)) this.scheduleFind(); this.syncFind(); return this.context(); }
    if(id==='image'){this.assertAvailable(true);this.imageInput.click();return this.context();}
    if(id==='stamps'){
      this.assertAvailable(true);const epoch=this.documentEpoch,dialog=document.createElement('dialog');dialog.className='pdf-mark-dialog';
      this.dialog=dialog;this.root.append(dialog);dialog.showModal();
      stampLibrary(dialog,asset=>{if(epoch!==this.documentEpoch||!dialog.open)return;this.assertAvailable(true);this.stamp=asset;this.tool='stamp';this.closeForm();this.root.focus({preventScroll:true});});
      dialog.querySelector('[data-close]')!.addEventListener('click',()=>this.closeForm());dialog.addEventListener('cancel',event=>{event.preventDefault();this.closeForm();});dialog.addEventListener('keydown',event=>event.stopPropagation());return this.context();
    }
    if (['select', 'text', 'highlight','ink'].includes(id)) { if (id !== 'select') this.assertAvailable(true); this.cancelDrag(); this.tool = id as Tool; this.sync(); this.root.focus({preventScroll:true}); return this.context(); }
    if (id === 'width' || id === 'page-fit') {
      const mode = id === 'width' ? 'width' : 'page';
      await this.showPage(this.currentPage, this.zoom, undefined, this.viewMode === mode ? 'auto' : mode);
      return this.context();
    }
    if (id === 'previous' || id === 'next' || id === 'page') { await this.showPage(id === 'page' ? Number(params.value) - 1 : this.currentPage + (id === 'next' ? 1 : -1)); return this.context(); }
    this.assertAvailable(true);
    if (id === 'undo' || id === 'redo') {
      const index = this.historyIndex + (id === 'undo' ? -1 : 1); if (index < 0 || index >= this.history.length) return this.context();
      const oldRotation = this.edits.pages[this.currentPage].rotation; this.historyIndex = index; this.edits = copyEdits(this.history[index]); this.revision++; this.selected = undefined;
      if (oldRotation !== this.edits.pages[this.currentPage].rotation) await this.showPage(this.currentPage); else { this.drawMarks(); this.sync(); }
      if (!this.findBar.hidden) this.scheduleFind();
      this.focusSelection();
    } else if (id === 'rotate') {
      const next = copyEdits(this.edits); next.pages[this.currentPage].rotation = ((next.pages[this.currentPage].rotation + 90) % 360) as PdfRotation;
      this.change(next); await this.showPage(this.currentPage);
    } else if (id === 'delete' || id === 'clear-contents') { if (this.selected) { this.change({ ...this.edits, marks: this.edits.marks.filter(mark => mark.id !== this.selected) }); this.selected = undefined; this.sync(); } }
    else if (id === 'edit') { const mark = this.edits.marks.find(mark => mark.id === this.selected); if (mark) this.openForm(mark); }
    else throw new Error('지원하지 않는 PDF 명령입니다.');
    return this.context();
  }

  export(): Promise<PdfExport>;
  export(options: { androidPrint: boolean }): Promise<PdfExport>;
  export(options: { recovery: true }): Promise<PdfExport | null>;
  async export(options?: { recovery?: true; androidPrint?: boolean }): Promise<PdfExport | null> {
    if (options?.recovery && (this.loading || this.dialog?.open || this.composing || this.drag)) return null;
    this.assertAvailable(); if (this.dialog?.open || this.composing || this.drag) throw new Error('표시 편집을 적용하거나 취소한 뒤 저장하세요.');
    const epoch = this.documentEpoch, model = this.model!, edits = copyEdits(this.edits), revision = this.revision;
    // A background recovery or print must never replace the snapshot being saved.
    if (!options) this.lastExport = { revision, edits };
    const { codec } = await this.modules();
    const forPrint = options?.androidPrint !== undefined;
    const needsFont = edits.marks.some(mark => mark.kind === 'text') && keyOf(edits) !== keyOf(copyEdits(model));
    const font = needsFont || (forPrint && model.generatedFields) ? await this.loadFont() : undefined;
    const bytes = await codec.exportPdf(model, edits, font, options?.androidPrint, forPrint);
    if (this.destroyed || epoch !== this.documentEpoch) throw new Error('저장 중 PDF가 바뀌었습니다.');
    const first = edits.pages[0];
    return { bytes, revision, paper: { ...viewSize(first, first.rotation), pages: edits.pages.length } };
  }
  notifySaved(revision: number, name?: string): boolean {
    if (this.destroyed || this.lastExport?.revision !== revision) return false;
    // The written marks are the new undo/redo baseline even after a newer edit.
    this.savedKey = keyOf(this.lastExport.edits);
    this.lastExport = undefined;
    if (name) this.name = name;
    const state = this.sync();
    return !state.dirty && !this.composing && !this.drag;
  }

  private loadFont(): Promise<Uint8Array> {
    return this.fontBytes ??= fetch(new URL(`${import.meta.env.BASE_URL}pdfjs/fonts/FolioSans-Regular.ttf`, document.baseURI)).then(async response => {
      if (!response.ok) throw new Error('PDF 텍스트 저장에 필요한 글꼴을 불러오지 못했습니다.');
      const bytes = new Uint8Array(await response.arrayBuffer()); if (!bytes.length || bytes.length > 16 * 1024 * 1024) throw new Error('PDF 글꼴 파일을 확인할 수 없습니다.'); return bytes;
    }).catch(error => { this.fontBytes = undefined; throw error; });
  }
  private async textFont(size:number){
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([document.fonts?.load(`${size}px "FolioSans"`),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('PDF 글꼴을 불러오지 못했습니다. 다시 열어 주세요.')),15000);})]);}finally{clearTimeout(timer);}
  }
  private textLines(text: string, size: number, width: number): string[] {
    this.measure ??= document.createElement('canvas').getContext('2d') ?? undefined;
    if (!this.measure) throw new Error('텍스트 크기를 계산할 수 없습니다.');
    this.measure.font = `${size}px "FolioSans"`;
    const lines: string[] = [];
    for (const paragraph of composeHangul(text).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
      let line = '', used = 0;
      for (const character of paragraph) {
        const advance = this.measure.measureText(character).width;
        if (advance > width + .01) throw new Error('글상자가 너무 좁습니다. 너비를 늘리거나 글자 크기를 줄여 주세요.');
        if (line && used + advance > width) { lines.push(line); line = ''; used = 0; }
        line += character; used += advance;
      }
      lines.push(line);
    }
    return lines;
  }

  async insertStudioImage(file:File):Promise<number>{
    this.assertAvailable(true);
    const epoch=this.documentEpoch,page=this.currentPage;
    const asset=await readPdfImage(file);
    if(this.destroyed||epoch!==this.documentEpoch||page!==this.currentPage)throw Error('그림을 넣을 페이지가 바뀌었습니다.');
    this.cancelDrag();
    this.placeImage(asset);
    return 1;
  }

  private placeImage(asset:PdfImageAsset,at?:number[]){
    this.assertAvailable(true);
    const page=this.edits.pages[this.currentPage],size=viewSize(page,page.rotation);
    const width=Math.min(at?80:240,size.width*.7,size.height*.7*asset.width/asset.height),height=width*asset.height/asset.width;
    const center=at?viewBox(page,{x:at[0],y:at[1],width:0,height:0}):{x:size.width/2,y:size.height/2};
    const box=pdfBox(page,{x:center.x-width/2,y:center.y-height/2,width,height});
    const mark=this.fit({id:crypto.randomUUID(),sourceIndex:page.sourceIndex,kind:'image',...box,...(page.rotation?{counterRotation:page.rotation}:{}),text:'',fontSize:12,color:'#000000',imageData:asset.data});
    this.selected=mark.id;if(!at)this.tool='select';this.change({...this.edits,marks:[...this.edits.marks,mark]});this.focusSelection();
  }
  private drawMarks(preview?: PdfMark) {
    if (!this.scene) return; const { overlay, viewport } = this.scene, page = this.edits.pages[this.currentPage];
    const marks = this.edits.marks.filter(mark => mark.sourceIndex === page?.sourceIndex).map(mark => preview?.id === mark.id ? preview : mark);
    if (preview && !marks.some(mark => mark.id === preview.id)) marks.push(preview);
    overlay.replaceChildren(...marks.map(mark => {
      const element = document.createElement('div'); element.className = `pdf-mark pdf-mark-${mark.kind}`; element.dataset.mark = mark.id; element.tabIndex = 0;
      element.setAttribute('role', 'button'); element.setAttribute('aria-label', mark.kind === 'text' ? `${uiLabel('텍스트')}: ${mark.text}` : uiLabel(mark.kind==='image'?'사진 / 인감':mark.kind==='ink'?'그리기':'강조 표시')); element.setAttribute('aria-selected', String(mark.id === this.selected));
      const [a,b,c,d]=viewport.transform, [r,s,t,u,ox,oy]=markMatrix(mark);
      const content=viewSize(mark,mark.counterRotation??0);
      const [x,y]=viewport.convertToViewportPoint(mark.x+ox+t*content.height,mark.y+oy+u*content.height);
      const css=[a*r+c*s,b*r+d*s,-a*t-c*u,-b*t-d*u,x,y].join(',');
      element.style.cssText=`width:${content.width}px;height:${content.height}px;transform:matrix(${css});`;
      if (mark.kind === 'text') {
        const padding = Math.min(2, mark.width / 20, mark.height / 20);
        element.style.fontSize = `${mark.fontSize}px`; element.style.color = mark.color;
        let lines: string[]; try { lines = this.textLines(mark.text, mark.fontSize, content.width - padding * 2); } catch { lines = mark.text.split('\n'); }
        for (const [index, line] of lines.entries()) {
          const row = document.createElement('span'); row.textContent = line;
          row.style.cssText = `position:absolute;left:${padding}px;top:${padding + index * mark.fontSize * 1.2}px;line-height:${FONT_HEIGHT};white-space:pre;`; element.append(row);
        }
      }
      else if(mark.kind==='image'){const image=document.createElement('img');image.src=mark.imageData!;image.alt='';image.draggable=false;image.style.cssText='width:100%;height:100%;display:block;pointer-events:none';element.append(image);}
      else if(mark.kind==='ink'){
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS(svg.namespaceURI,'path');svg.setAttribute('viewBox',`0 0 ${mark.width} ${mark.height}`);svg.setAttribute('width','100%');svg.setAttribute('height','100%');
        const pts=mark.points!;path.setAttribute('d',pts.map((p,i)=>`${i?'L':'M'}${p[0]*mark.width} ${(1-p[1])*mark.height}`).join(' ')+(pts.length===1?` l0.001 0`:''));path.setAttribute('fill','none');path.setAttribute('stroke',mark.color);path.setAttribute('stroke-width',String(mark.lineWidth));path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);svg.style.pointerEvents='none';element.append(svg);
      }else element.style.backgroundColor = mark.color;
      if(mark.id===this.selected&&!this.model?.readOnly){const handle=document.createElement('span');handle.className='pdf-resize';handle.dataset.resize='true';handle.setAttribute('aria-label',uiLabel('모서리를 드래그해 크기 조절'));element.append(handle);}
      element.addEventListener('focus', () => { this.selected = mark.id; this.sync(); });
      return element;
    }));
  }
  private point(event: PointerEvent) {
    const rect = this.scene!.element.getBoundingClientRect(), viewport = this.scene!.viewport;
    const point = viewport.convertToPdfPoint((event.clientX - rect.left) * viewport.width / (rect.width || viewport.width), (event.clientY - rect.top) * viewport.height / (rect.height || viewport.height));
    const page = this.edits.pages[this.currentPage]; return [clamp(point[0], page.x, page.x + page.width), clamp(point[1], page.y, page.y + page.height)];
  }
  private fit(mark: PdfMark): PdfMark {
    const page = this.edits.pages[this.currentPage]; return { ...mark, width: Math.min(mark.width, page.width), height: Math.min(mark.height, page.height),
      x: clamp(mark.x, page.x, page.x + page.width - Math.min(mark.width, page.width)), y: clamp(mark.y, page.y, page.y + page.height - Math.min(mark.height, page.height)) };
  }
  private pointerDown(event: PointerEvent) {
    if (event.button !== 0 || event.buttons > 1 || event.ctrlKey || event.isPrimary === false || this.drag || this.loading || this.rendering || this.dialog?.open || !this.scene) return;
    const id = this.tool==='ink'?undefined:(event.target as Element).closest<HTMLElement>('[data-mark]')?.dataset.mark, mark = this.edits.marks.find(item => item.id === id);
    const resize=!!(event.target as Element).closest('[data-resize]');
    if (mark) { if (this.tool === 'stamp') this.tool = 'select'; this.selected = mark.id; this.sync(); }
    else { this.selected = undefined; this.sync(); }
    if (this.model?.readOnly || this.tool === 'select' && !mark) return;
    event.preventDefault(); this.root.focus({preventScroll:true}); const start = this.point(event);
    if(this.tool==='stamp'&&this.stamp){this.placeImage(this.stamp,start);return;}
    if(this.tool==='text'&&!mark){
      const page=this.edits.pages[this.currentPage],size=viewSize(page,page.rotation);
      const at=viewBox(page,{x:start[0],y:start[1],width:0,height:0});
      const box=pdfBox(page,{...at,width:Math.min(240,size.width),height:18});
      this.openForm(this.fit({id:crypto.randomUUID(),sourceIndex:page.sourceIndex,kind:'text',...box,...(page.rotation?{counterRotation:page.rotation}:{}),text:'',fontSize:12,color:'#000000'}),true);return;
    }
    const deferred = event.buttons === 0 && event.pointerType === 'mouse' && event.isPrimary && event.isTrusted;
    this.drag = { pointerId: event.pointerId, deferred, start, clientStart:[event.clientX,event.clientY], mark: mark ? { ...mark } : undefined, moved: false,resize,points:this.tool==='ink'?[start]:undefined };
    if(this.drag.points){this.drag.preview=this.inkMark(this.drag.points);this.drawMarks(this.drag.preview);}
    try { this.scene.element.setPointerCapture?.(event.pointerId); } catch { /* Synthetic events have no active pointer to capture. */ }
  }
  private inkMark(points:number[][]):PdfMark{
    const page=this.edits.pages[this.currentPage],lineWidth=clamp(Number(this.toolbar.querySelector<HTMLInputElement>('.pdf-pen-width')!.value)||2,.5,24),pad=lineWidth/2+.5;
    const left=Math.max(page.x,Math.min(...points.map(p=>p[0]))-pad),bottom=Math.max(page.y,Math.min(...points.map(p=>p[1]))-pad),right=Math.min(page.x+page.width,Math.max(...points.map(p=>p[0]))+pad),top=Math.min(page.y+page.height,Math.max(...points.map(p=>p[1]))+pad);
    const width=Math.max(.5,right-left),height=Math.max(.5,top-bottom);
    return{id:this.drag?.preview?.id??crypto.randomUUID(),sourceIndex:page.sourceIndex,kind:'ink',x:left,y:bottom,width,height,text:'',fontSize:12,color:this.toolbar.querySelector<HTMLInputElement>('.pdf-pen-color')!.value,lineWidth,points:points.map(p=>[clamp((p[0]-left)/width,0,1),clamp((p[1]-bottom)/height,0,1)])};
  }
  private pointerMove(event: PointerEvent) {
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    if (!this.acceptsMove(event)) { this.cancelDrag(); return; }
    if (this.drag.deferred) {
      if (this.drag.points && (this.drag.points.length > 1 ||
        Math.hypot(event.clientX-this.drag.clientStart[0],event.clientY-this.drag.clientStart[1]) >= 4))
        this.appendInkPoint(this.drag.points, this.point(event));
      return;
    }
    this.previewDrag(event);
  }
  private appendInkPoint(points: number[][], point: number[]) {
    const last = points[points.length-1];
    if (last[0] === point[0] && last[1] === point[1]) return;
    // Keep the end of very long strokes when the sample budget is full.
    if (points.length < 5000) points.push(point);
    else points[points.length-1] = point;
  }
  private previewDrag(event: PointerEvent) {
    if (!this.drag) return;
    const point = this.point(event), dx = point[0] - this.drag.start[0], dy = point[1] - this.drag.start[1];
    if (Math.hypot(event.clientX-this.drag.clientStart[0],event.clientY-this.drag.clientStart[1]) < 4) {
      // Returning to the starting point cancels a move or a resize. A pen
      // stroke may deliberately form a closed path, so keep its points.
      if (!this.drag.moved) return;
      if (!this.drag.points) {
        this.drag.preview=undefined; this.drag.moved=false; this.drawMarks(); this.sync();
        return;
      }
    }
    const firstMove = !this.drag.moved; this.drag.moved = true; if (firstMove) this.revision++;
    if(this.drag.points){this.appendInkPoint(this.drag.points,point);this.drag.preview=this.inkMark(this.drag.points);this.drawMarks(this.drag.preview);if(firstMove)this.sync();return;}
    if(this.drag.resize&&this.drag.mark){
      this.drag.preview=scaleFromCorner(this.drag.mark,this.edits.pages[this.currentPage],dx,dy);
      this.drawMarks(this.drag.preview);if(firstMove)this.sync();return;
    }
    this.drag.preview = this.drag.mark ? this.fit({ ...this.drag.mark, x: this.drag.mark.x + dx, y: this.drag.mark.y + dy })
      : this.fit({ id: this.drag.preview?.id ?? crypto.randomUUID(), sourceIndex: this.edits.pages[this.currentPage].sourceIndex, kind: 'highlight', x: Math.min(point[0], this.drag.start[0]), y: Math.min(point[1], this.drag.start[1]), width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)), text: '', fontSize: 12, color: '#ffff00' });
    this.drawMarks(this.drag.preview); if (firstMove) this.sync();
  }
  private pointerUp(event: PointerEvent) {
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    if (event.button !== 0 || event.buttons !== 0 || event.isPrimary === false ||
      (this.drag.deferred && (!event.isTrusted || event.pointerType !== 'mouse'
        || !this.scene?.element.hasPointerCapture(event.pointerId)))) {
      this.cancelDrag(); return;
    }
    // A fast gesture can reach its endpoint without an intervening move.
    // For a closed pen stroke retain all samples even when it ends at its start.
    if (this.drag.points && this.drag.points.length > 1) {
      this.appendInkPoint(this.drag.points,this.point(event));
      this.drag.preview = this.inkMark(this.drag.points);
    } else this.previewDrag(event);
    const drag = this.drag; this.drag = undefined;
    if (drag.preview && (drag.moved||drag.points)) { const exists=this.edits.marks.some(mark=>mark.id===drag.preview!.id),marks=this.edits.marks.map(mark=>mark.id===drag.preview!.id?drag.preview!:mark);if(!exists)marks.push(drag.preview); this.selected = drag.preview.id; this.change({ ...this.edits, marks }); }
    else this.sync();
    this.releasePointer(event.pointerId); this.focusSelection();
  }
  private releasePointer(pointerId: number) {
    const element = this.scene?.element;
    try { if (element && (!element.hasPointerCapture || element.hasPointerCapture(pointerId))) element.releasePointerCapture?.(pointerId); } catch { /* The browser may already have released a cancelled pointer. */ }
  }
  private cancelDrag() {
    const drag = this.drag; this.drag = undefined;
    if (drag) { this.releasePointer(drag.pointerId); if(drag.preview)this.drawMarks(); this.sync(); }
  }
  private focusSelection() {
    const selected = this.scene?.overlay.querySelector<HTMLElement>('[aria-selected=true]');
    (selected ?? this.root).focus({preventScroll:true});
  }

  private openForm(mark: PdfMark, fresh = false) {
    this.assertAvailable(true); if (this.dialog) return;
    if(mark.kind==='image'||mark.kind==='ink'){this.openVisualForm(mark);return;}
    const epoch = this.documentEpoch;
    const dialog = document.createElement('dialog'); dialog.className = 'pdf-mark-dialog';
    dialog.innerHTML = '<form><h3></h3><label class="pdf-text-field">텍스트<textarea rows="5" maxlength="4000" required></textarea></label><div class="pdf-mark-fields"><label class="pdf-size-field">글자 크기<input name="size" type="number" min="6" max="144" step="1" required></label><label class="pdf-width-field">너비 (pt)<input name="width" type="number" min="12" step="1" required></label><label>색상<input name="color" type="color"></label></div><p class="pdf-form-error" role="alert"></p><div class="pdf-form-actions"><button type="button" data-cancel>취소</button><button type="submit">적용</button></div></form>';
    dialog.querySelector('h3')!.textContent = mark.kind === 'text' ? fresh ? '텍스트 추가' : '텍스트 편집' : '강조 표시 편집';
    const text = dialog.querySelector('textarea')!, size = dialog.querySelector<HTMLInputElement>('[name="size"]')!, width = dialog.querySelector<HTMLInputElement>('[name="width"]')!, color = dialog.querySelector<HTMLInputElement>('[name="color"]')!;
    const page=this.edits.pages[this.currentPage],rotation=mark.counterRotation??0,bounds=viewSize(page,rotation);
    text.value = mark.text; size.value = String(mark.fontSize); width.value = String(viewSize(mark,rotation).width); width.max = String(bounds.width); color.value = mark.color;
    width.step='any';size.step='any';
    if (mark.kind === 'highlight') { for (const element of dialog.querySelectorAll<HTMLElement>('.pdf-text-field,.pdf-size-field,.pdf-width-field')) element.hidden = true; text.required = false; }
    const formKey = () => JSON.stringify([text.value, size.value, width.value, color.value]), initial = formKey();
    dialog.addEventListener('input', () => { this.formChanged = formKey() !== initial; this.revision++; this.sync(); });
    dialog.addEventListener('compositionstart', () => { this.composing = true; }); dialog.addEventListener('compositionend', () => { this.composing = false; });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { event.preventDefault(); this.closeForm(); });
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.closeForm());
    dialog.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault(); if (this.composing) return;
      this.perform(async () => {
        this.assertAvailable(true);
        let next = { ...mark, color: color.value };
        if (mark.kind === 'text') {
          const fontSize = Number(size.value), boxWidth = Number(width.value), value = text.value.trim();
          if (!value || !Number.isFinite(fontSize) || fontSize < 6 || fontSize > 144 || !Number.isFinite(boxWidth) || boxWidth < 12) throw new Error('텍스트, 글자 크기와 너비를 확인하세요.');
          await this.textFont(fontSize);
          if (this.dialog !== dialog || epoch !== this.documentEpoch) return; this.assertAvailable(true);
          const padding = Math.min(2, boxWidth / 20), lines = this.textLines(value, fontSize, boxWidth - padding * 2);
          const height = fontSize * FONT_HEIGHT + (lines.length - 1) * fontSize * 1.2 + padding * 2;
          if (height > bounds.height || boxWidth > bounds.width) throw new Error('텍스트가 한 쪽을 넘습니다. 글을 줄이거나 너비를 늘려 주세요.');
          next = this.fit(resizedMark({...next,text:value,fontSize},page,boxWidth,height));
        }
        if (this.dialog !== dialog || epoch !== this.documentEpoch) return;
        const marks = this.edits.marks.filter(item => item.id !== next.id); marks.push(next); this.closeForm(); this.selected = next.id; this.change({ ...this.edits, marks });
      });
    });
    localizeControls(dialog);
    this.dialog = dialog; this.root.append(dialog); dialog.showModal(); (mark.kind === 'text' ? text : color).focus();
  }
  private openVisualForm(mark:PdfMark){
    const dialog=document.createElement('dialog');dialog.className='pdf-mark-dialog';dialog.innerHTML='<h3>표시 크기 / 서식</h3><form><label>너비 (pt)<input name="width" type="number" min="1" step="0.1" required></label><p>가로세로 비율을 유지합니다.</p><div class="pdf-mark-fields"><label class="ink-only">펜 색상<input name="color" type="color"></label><label class="ink-only">펜 두께<input name="line" type="number" min="0.5" max="24" step="0.5"></label></div><p class="pdf-form-error" role="alert"></p><div class="pdf-form-actions"><button type="button" data-cancel>취소</button><button type="submit">적용</button></div></form>';
    const width=dialog.querySelector<HTMLInputElement>('[name=width]')!,color=dialog.querySelector<HTMLInputElement>('[name=color]')!,line=dialog.querySelector<HTMLInputElement>('[name=line]')!;const rect=viewSize(mark,mark.counterRotation??0);width.step='any';width.value=String(rect.width);color.value=mark.color;line.value=String(mark.lineWidth??2);dialog.querySelectorAll<HTMLElement>('.ink-only').forEach(el=>el.hidden=mark.kind!=='ink');
    dialog.addEventListener('input',()=>{this.formChanged=true;this.revision++;this.sync();});dialog.addEventListener('keydown',e=>e.stopPropagation());dialog.addEventListener('cancel',e=>{e.preventDefault();this.closeForm();});dialog.querySelector('[data-cancel]')!.addEventListener('click',()=>this.closeForm());
    dialog.querySelector('form')!.addEventListener('submit',e=>{e.preventDefault();this.perform(()=>{this.assertAvailable(true);const value=Number(width.value),stroke=Number(line.value),page=this.edits.pages[this.currentPage],bounds=viewSize(page,mark.counterRotation??0);if(!Number.isFinite(value)||value<1||value>bounds.width||value*rect.height/rect.width>bounds.height||!Number.isFinite(stroke)||stroke<.5||stroke>24)throw new Error('용지 안에 들어가는 크기와 펜 두께를 입력하세요.');const next=this.fit(resizedMark({...mark,...(mark.kind==='ink'?{color:color.value,lineWidth:stroke}:{})},page,value,value*rect.height/rect.width));this.closeForm();this.change({...this.edits,marks:this.edits.marks.map(m=>m.id===mark.id?next:m)});});});
    localizeControls(dialog);
    this.dialog=dialog;this.root.append(dialog);dialog.showModal();width.focus();
  }
  private closeForm() { if (this.dialog) { this.dialog.close(); this.dialog.remove(); this.dialog = undefined; } this.formChanged = false; this.composing = false; if (!this.destroyed) this.sync(); }
  private readonly pageKeydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || event.isComposing || event.keyCode === 229 || !this.model || this.loading || this.rendering || this.drag
      || !this.root.isConnected || this.root.closest('[hidden],[inert]') || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target instanceof Element && target !== document.body && target !== document.documentElement
      && (!this.root.contains(target) || target.closest('input,textarea,select,[contenteditable],.pdf-find'))) return;
    const last = this.edits.pages.length - 1;
    const index = ({ PageUp:this.currentPage-1, PageDown:this.currentPage+1, Home:0, End:last } as Record<string,number>)[event.key];
    if (!Number.isInteger(index)) return;
    event.preventDefault();
    if (index >= 0 && index <= last && index !== this.currentPage) this.perform(() => this.showPage(index));
    else if (event.key === 'Home') this.viewportHost.scrollTop = 0;
    else if (event.key === 'End') this.viewportHost.scrollTop = this.viewportHost.scrollHeight;
  };
  private keydown(event: KeyboardEvent) {
    if (this.dialog?.open || event.isComposing || event.keyCode === 229 || (event.target as Element).matches('input,textarea')) return;
    const key = event.key.toLowerCase();
    if(this.selected&&['arrowleft','arrowright','arrowup','arrowdown'].includes(key)&&!this.model?.readOnly){event.preventDefault();event.stopPropagation();const mark=this.edits.marks.find(m=>m.id===this.selected)!;const step=event.shiftKey?10:1;
      const page=this.edits.pages[this.currentPage],box=viewBox(page,mark);
      box.x+=key==='arrowleft'?-step:key==='arrowright'?step:0;
      box.y+=key==='arrowup'?-step:key==='arrowdown'?step:0;
      this.change({...this.edits,marks:this.edits.marks.map(m=>m.id===mark.id?this.fit({...mark,...pdfBox(page,box)}):m)});this.scene?.overlay.querySelector<HTMLElement>('[aria-selected=true]')?.focus({preventScroll:true});return;}
    if ((event.ctrlKey || event.metaKey) && key === 'f') { event.preventDefault(); event.stopPropagation(); this.perform(() => this.command('search')); }
    else if ((event.ctrlKey || event.metaKey) && key === 'z') { event.preventDefault(); event.stopPropagation(); this.perform(() => this.command(event.shiftKey ? 'redo' : 'undo')); }
    else if ((key === 'delete' || key === 'backspace') && this.selected) { event.preventDefault(); this.perform(() => this.command('delete')); }
    else if (key === 'enter' && this.selected) { event.preventDefault(); this.perform(() => this.command('edit')); }
  }
  destroy() {
    if (this.destroyed) return; this.destroyed = true; this.loadOperation++; this.viewOperation++; this.cancelRenders(); this.cancelFind(); this.closeForm(); this.scene?.dispose();
    clearTimeout(this.resizeTimer); this.resizeObserver?.disconnect();
    document.removeEventListener('keydown', this.pageKeydown);
    document.removeEventListener('keydown', this.escapeKeydown, true);
    window.removeEventListener('pointerup', this.endPointer, true);
    window.removeEventListener('pointerdown', this.interruptPointer, true);
    window.removeEventListener('pointermove', this.interruptPointer, true);
    window.removeEventListener('contextmenu', this.cancelPointer, true);
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    window.removeEventListener('blur', this.cancelPointer);
    for (const task of this.tasks) void task.destroy().catch(() => {}); this.tasks.clear(); if (this.activeTask) void this.activeTask.destroy().catch(() => {}); this.root.remove();
  }
}

import {label as uiLabel, language} from './ui-language';
import { mountHangulMenus, type EmbeddedChrome } from './embedded-chrome';
import type { HwpAiDocument } from './hwp-tools';
import type { ToolCall } from './ai-tool-types';
import { isAndroid, useDesktopCtrlQuit } from './platform';
import type { PrintPreviewDocument } from './print-preview';
export type HwpFormat = 'hwp' | 'hwpx';
export type HwpShortcut = import('./document-frame-shortcuts').DocumentFrameShortcut;
export interface HwpState {
  dirty: boolean; revision: number; pageCount: number; sourceFormat: HwpFormat;
  canUndo: boolean; canRedo: boolean; hasSelection: boolean; inTable: boolean; zoom: number;
  charFormat?: Record<string, unknown>; paraFormat?: Record<string, unknown>;
  page?: { width: number; height: number };
}
export interface HwpExport { bytes: Uint8Array; revision: number; format: HwpFormat }
export interface HwpEditorOptions {
  chrome?:EmbeddedChrome;
  onState?: (state: HwpState) => void;
  onShortcut?: (action: HwpShortcut) => void;
  onError?: (message: string) => void;
}
interface Bridge {
  version: number; atomicLoad?: boolean; ready: Promise<void>;
  subscribe(listener: (type: string, payload: unknown) => void): () => void;
  load(bytes: Uint8Array, name: string): Promise<HwpState>;
  newDocument(format: HwpFormat): Promise<HwpState>;
  export(format: HwpFormat, options?: {recovery?: boolean}): Promise<HwpExport | null>;
  notifySaved(revision: number, name?: string): Promise<boolean>;
  context(): Promise<HwpState>;
  studioText():Promise<string>;
  insertStudioImage(file:File):Promise<number>;
  command(id: string, params?: Record<string, unknown>): Promise<unknown>;
  focusInput(): void;
  setZoom(value: number): Promise<void>;
  formatChar(value: Record<string, unknown>): Promise<void>;
  printHtml(): Promise<string>;
  printDocument(): Promise<PrintPreviewDocument>;
  print(): Promise<void>;
  capture(): Promise<{document:HwpAiDocument;state:HwpState}>;
  setAiReviewActive(active:boolean):Promise<void>;
  focusAiChange(call:ToolCall,expectedRevision:number):Promise<void>;
  applyTools(calls:ToolCall[],expectedRevision:number):Promise<{state:HwpState;changes:string[]}>;
}
interface Surface { frame: HTMLIFrameElement; epoch: number; api?: Bridge; releaseChrome?:()=>void; ready: Promise<Bridge>; unsubscribe?: () => void; cancel: () => void }
const REVISION_STRIDE = 1_000_000_000;
let nextEpoch = 0;

/** Reuse the pristine HWP engine once; stage subsequent loads to preserve the old document. */
export class HwpEditor {
  readonly ready: Promise<void>;
  private active: Surface;
  private surfaces = new Set<Surface>();
  private operation = 0;
  private destroyed = false;
  private initialUnused = true;
  private replacing = false;
  private using = 0;
  constructor(private readonly host: HTMLElement, private readonly options: HwpEditorOptions = {}) {
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    this.active = this.createSurface();
    this.active.frame.style.visibility = 'visible';
    this.ready = this.active.ready.then(() => undefined);
    this.ready.catch(error => this.options.onError?.(error instanceof Error ? error.message : 'HWP 초기화 실패'));
  }
  private encode(surface: Surface, revision: number) { return surface.epoch * REVISION_STRIDE + revision; }
  private state(surface: Surface, state: HwpState): HwpState { return { ...state, revision: this.encode(surface, state.revision) }; }
  private createSurface(): Surface {
    const started=performance.now();
    const frame = document.createElement('iframe');
    frame.title = uiLabel('한글 문서 편집기'); frame.className = 'hwp-editor-frame';
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;visibility:hidden;background:#808080';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-modals');
    frame.setAttribute('allow', 'clipboard-read; clipboard-write');
    const surface = { frame, epoch: ++nextEpoch, cancel: () => {} } as Surface;
    surface.ready = new Promise<Bridge>((resolve, reject) => {
      let finished = false;
      const finish = (error?: Error, api?: Bridge) => {
        if (finished) return; finished = true; clearTimeout(timer);
        frame.removeEventListener('load', loaded); frame.removeEventListener('error', failed);
        if (error) reject(error); else resolve(api!);
      };
      const failed = () => finish(new Error('로컬 HWP 편집기를 불러오지 못했습니다.'));
      const loaded = async () => {
        try {
          const api = (frame.contentWindow as (Window & { officerHwp?: Bridge }) | null)?.officerHwp;
          if (!api || api.version !== 1) throw new Error('한글 편집기를 시작하지 못했습니다.');
          await api.ready;
          if (this.destroyed || !frame.isConnected) throw new Error('HWP 편집기가 닫혔습니다.');
          surface.api = api;
          const doc=frame.contentDocument;
          // RHWP creates one IME input during startup, a contenteditable div on iOS.
          // Only its accessible name belongs to Folio. Leave its live text alone.
          doc?.querySelector('#editor-area > :is(textarea,div[contenteditable])[aria-label="문서 편집 입력"]')
            ?.setAttribute('aria-label',uiLabel('문서 편집 입력'));
          if(this.options.chrome&&doc)surface.releaseChrome=mountHangulMenus(doc,this.options.chrome);
          surface.unsubscribe = api.subscribe((type, payload) => {
            if (this.destroyed || this.active !== surface || this.replacing) return;
            if (type === 'state') this.options.onState?.(this.state(surface, payload as HwpState));
            else if (type === 'shortcut') this.options.onShortcut?.(payload as HwpShortcut);
            else if (type === 'error') this.options.onError?.(String(payload));
          });
          frame.dataset.officerReadyMs=String(Math.round(performance.now()-started));
          finish(undefined, api);
        } catch (error) { finish(error instanceof Error ? error : new Error('HWP 초기화 실패')); }
      };
      const timer = setTimeout(() => finish(new Error('HWP 편집기 초기화 시간이 초과되었습니다.')), 60000);
      surface.cancel = () => finish(new Error('HWP 편집기 초기화가 취소되었습니다.'));
      frame.addEventListener('load', loaded); frame.addEventListener('error', failed);
      frame.src = new URL(`${import.meta.env.BASE_URL}rhwp/index.html?chrome=embed&renderer=canvas2d&lang=${language()}${isAndroid()?'&layout=mobile':useDesktopCtrlQuit()?'&ctrl-quit':''}`, document.baseURI).href;
      this.host.append(frame);
    });
    // A canceled staging surface may finish before its caller reaches the await.
    surface.ready.catch(() => {});
    this.surfaces.add(surface); return surface;
  }
  private remove(surface: Surface) { surface.unsubscribe?.(); surface.releaseChrome?.(); surface.cancel(); surface.frame.remove(); this.surfaces.delete(surface); }
  private async replace(load: (api: Bridge) => Promise<HwpState>): Promise<HwpState> {
    const started=performance.now();
    await this.ready;
    if (this.destroyed) throw new Error('HWP 편집기가 닫혔습니다.');
    if(this.replacing)throw new Error('다른 문서를 여는 중입니다.');
    this.replacing=true;
    const operation=++this.operation, previous=this.active, first=this.initialUnused;
    this.initialUnused=false;
    // Reuse the pristine engine; the HWP renderer cannot roll back a failed
    // replacement after parsing, so later loads still need a staged surface.
    const reuse=first,candidate=reuse?previous:this.createSurface();
    if(previous.frame.contentDocument?.body)previous.frame.contentDocument.body.inert=true;
    try{
      const api=await candidate.ready,state=await load(api);
      if(this.destroyed||operation!==this.operation)throw new Error('다른 문서 열기가 시작되어 취소되었습니다.');
      if(reuse)candidate.epoch=++nextEpoch;
      this.active=candidate;candidate.frame.style.visibility='visible';
      if(!reuse)this.remove(previous);
      candidate.frame.contentWindow?.dispatchEvent(new Event('resize'));
      this.host.dataset.officerLoadMs=String(Math.round(performance.now()-started));
      this.host.dataset.officerLoadKind=first?'first':reuse?'reused':'staged';
      const result=this.state(candidate,state);this.options.onState?.(result);return result;
    }catch(error){
      if(!reuse)this.remove(candidate);
      else if(first&&!this.destroyed){
        // A failed first open has no previous document to restore. Do not retain
        // a partially initialized engine for the next attempt.
        this.remove(candidate);this.active=this.createSurface();this.active.frame.style.visibility='visible';this.initialUnused=true;
      }
      throw error;
    }finally{
      this.replacing=false;
      if(this.active.frame.contentDocument?.body)this.active.frame.contentDocument.body.inert=false;
    }
  }
  private async use<T>(action:(api:Bridge,surface:Surface,epoch:number)=>Promise<T>|T):Promise<T>{
    await this.ready;
    if(this.destroyed)throw new Error('HWP 편집기가 닫혔습니다.');
    if(this.replacing)throw new Error('문서를 여는 중입니다.');
    const surface=this.active,api=await surface.ready;
    if(this.destroyed||this.active!==surface||this.replacing)throw new Error('문서가 바뀌었습니다. 다시 시도하세요.');
    this.initialUnused=false;this.using++;
    try{return await action(api,surface,surface.epoch);}finally{this.using--;}
  }
  load(bytes: Uint8Array, name: string): Promise<HwpState> { return this.replace(api => api.load(bytes.slice(), name)); }
  newDocument(format: HwpFormat = 'hwpx'): Promise<HwpState> { return this.replace(api => api.newDocument(format)); }
  export(format:HwpFormat):Promise<HwpExport>;
  export(format:HwpFormat,options:{recovery:true}):Promise<HwpExport|null>;
  async export(format:HwpFormat,options?:{recovery:true}):Promise<HwpExport|null>{return this.use(async(api,surface,epoch)=>{
    const result=await api.export(format,options);
    if(this.active!==surface||surface.epoch!==epoch)throw new Error('저장 중 문서가 바뀌었습니다.');
    if(!result&&options?.recovery)return null;
    if(!result)throw new Error('문서를 저장하지 못했습니다.');
    return {...result,bytes:new Uint8Array(result.bytes),revision:this.encode(surface,result.revision)};
  });}
  async notifySaved(revision:number,name?:string):Promise<boolean>{return this.use((api,surface)=>{
    if(Math.floor(revision/REVISION_STRIDE)!==surface.epoch)return false;
    return api.notifySaved(revision-surface.epoch*REVISION_STRIDE,name);
  });}
  async context():Promise<HwpState>{return this.use(async(api,surface)=>this.state(surface,await api.context()));}
  async studioText(){return this.use(api=>api.studioText());}
  async insertStudioImage(file:File){return this.use(api=>api.insertStudioImage(file));}
  async command(id:string,params?:Record<string,unknown>):Promise<unknown>{return this.use(api=>api.command(id,params));}
  focusAfterOpen() {
    if (this.destroyed || this.host.closest('[hidden],[inert]') || isAndroid() || document.querySelector('dialog[open]')) return;
    if (document.activeElement === document.body || document.activeElement === this.active.frame)
      this.active.api?.focusInput();
  }
  async setZoom(value:number):Promise<void>{return this.use(api=>api.setZoom(value));}
  async formatChar(value:Record<string,unknown>):Promise<void>{return this.use(api=>api.formatChar(value));}
  async printHtml():Promise<string>{return this.use(api=>api.printHtml());}
  async printDocument():Promise<PrintPreviewDocument>{return this.use(api=>api.printDocument());}
  async print():Promise<void>{return this.use(api=>api.print());}
  async capture(){return this.use(async(api,surface,epoch)=>{
    const result=await api.capture();if(this.active!==surface||surface.epoch!==epoch)throw new Error('AI 요청 중 한글 문서가 바뀌었습니다.');
    return {...result,state:this.state(surface,result.state)};
  });}
  async setAiReviewActive(active:boolean):Promise<void>{return this.use(api=>api.setAiReviewActive(active));}
  async focusAiChange(call:ToolCall,expectedRevision:number):Promise<void>{return this.use(async(api,surface,epoch)=>{
    if(Math.floor(expectedRevision/REVISION_STRIDE)!==epoch)throw new Error('변경안 이후 한글 문서가 바뀌었습니다.');
    await api.focusAiChange(call,expectedRevision-epoch*REVISION_STRIDE);
    if(this.active!==surface||surface.epoch!==epoch)throw new Error('변경 위치를 확인하는 동안 문서가 바뀌었습니다.');
  });}
  async applyTools(calls:ToolCall[],expectedRevision:number){return this.use(async(api,surface,epoch)=>{
    if(Math.floor(expectedRevision/REVISION_STRIDE)!==epoch)throw new Error('변경안 이후 한글 문서가 바뀌었습니다.');
    const result=await api.applyTools(calls,expectedRevision-epoch*REVISION_STRIDE);
    if(this.active!==surface||surface.epoch!==epoch)throw new Error('AI 적용 중 한글 문서가 바뀌었습니다.');
    return {...result,state:this.state(surface,result.state)};
  });}
  destroy() { if (this.destroyed) return; this.destroyed = true; this.operation++; for (const surface of [...this.surfaces]) this.remove(surface); }
}

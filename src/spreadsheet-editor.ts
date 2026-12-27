import {label as uiLabel, language} from './ui-language';
export interface SpreadsheetPrintOptions { scope?:'all'|'active'|'selection'; orientation?:'portrait'|'landscape'; gridlines?:boolean; sheetNames?:boolean }
import type { IWorkbookData } from '@univerjs/core';
import { isAndroid, useDesktopCtrlQuit } from './platform';
import type { ToolCall } from './ai-tool-types';
export type SpreadsheetShortcut = import('./document-frame-shortcuts').DocumentFrameShortcut;
export interface SpreadsheetState {
  dirty: boolean; revision: number; zoom: number; sheetCount: number; activeSheetName: string;
  canUndo: boolean; canRedo: boolean; requiresCopy?: boolean;
  /** Compatibility with older embedded engines. Used only for the save policy. */
  warnings?: string[];
}
export interface SpreadsheetExport { bytes: Uint8Array; revision: number }
export interface SpreadsheetEditorOptions {
  onState?: (state: SpreadsheetState) => void;
  onShortcut?: (action: SpreadsheetShortcut) => void;
  onImported?: () => void;
  onError?: (message: string) => void;
}
interface Bridge {
  version: number; atomicLoad?: boolean; ready: Promise<void>;
  subscribe(listener: (type: string, payload: unknown) => void): () => void;
  load(bytes: Uint8Array, name: string, onImported?: () => void): Promise<SpreadsheetState>;
  newDocument(): Promise<SpreadsheetState>;
  export(options?: { recovery?: boolean }): Promise<SpreadsheetExport | null>;
  notifySaved(revision: number, name?: string): Promise<boolean>;
  context(): Promise<SpreadsheetState>;
  command(id: string, params?: Record<string, unknown>): Promise<unknown>;
  setZoom(value: number): Promise<void>;
  refreshLayout?(): boolean | void;
  printHtml(options?: SpreadsheetPrintOptions): Promise<string>;
  capture(): Promise<{workbook:IWorkbookData;state:SpreadsheetState}>;
  setAiReviewActive(active:boolean):Promise<void>;
  focusAiChange(call:ToolCall,expectedRevision:number):Promise<void>;
  applyTools(calls:ToolCall[],expectedRevision:number):Promise<{state:SpreadsheetState;changes:string[]}>;
}
interface Surface { frame: HTMLIFrameElement; epoch: number; api?: Bridge; ready: Promise<Bridge>; unsubscribe?: () => void; cancel: () => void }
const REVISION_STRIDE = 1_000_000_000;
let nextEpoch = 0;

/** Reuse transactional engines; stage replacements while another operation is in flight. */
export class SpreadsheetEditor {
  readonly ready: Promise<void>;
  private active: Surface;
  private surfaces = new Set<Surface>();
  private operation = 0;
  private destroyed = false;
  private initialUnused = true;
  private replacing = false;
  private using = 0;
  private layoutFrame?: number;
  private layoutRetry?: number;
  private sizeObserver?: ResizeObserver;
  constructor(private readonly host: HTMLElement, private readonly options: SpreadsheetEditorOptions = {}) {
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    this.active = this.createSurface();
    if(typeof ResizeObserver !== 'undefined'){
      this.sizeObserver = new ResizeObserver(() => this.refreshLayout());
      this.sizeObserver.observe(host);
    }
    this.active.frame.style.visibility = 'visible';
    this.ready = this.active.ready.then(() => undefined);
    this.ready.catch(error => this.options.onError?.(error instanceof Error ? error.message : '스프레드시트 초기화 실패'));
  }
  private encode(surface: Surface, revision: number) { return surface.epoch * REVISION_STRIDE + revision; }
  private state(surface: Surface, state: SpreadsheetState): SpreadsheetState { return { ...state, revision: this.encode(surface, state.revision) }; }
  private createSurface(): Surface {
    const started=performance.now();
    const frame = document.createElement('iframe');
    frame.title = uiLabel('스프레드시트 편집기'); frame.className = 'spreadsheet-editor-frame';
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
      const failed = () => finish(new Error('로컬 스프레드시트 편집기를 불러오지 못했습니다.'));
      const loaded = async () => {
        try {
          const api = (frame.contentWindow as (Window & { officerSheets?: Bridge }) | null)?.officerSheets;
          if (!api || api.version !== 1) throw new Error('스프레드시트 편집기를 시작하지 못했습니다.');
          await api.ready;
          if (this.destroyed || !frame.isConnected) throw new Error('스프레드시트 편집기가 닫혔습니다.');
          surface.api = api;
          surface.unsubscribe = api.subscribe((type, payload) => {
            if (this.destroyed || this.active !== surface || this.replacing) return;
            if (type === 'state') this.options.onState?.(this.state(surface, payload as SpreadsheetState));
            else if (type === 'shortcut') this.options.onShortcut?.(payload as SpreadsheetShortcut);
            else if (type === 'error') this.options.onError?.(String(payload));
          });
          frame.dataset.officerReadyMs=String(Math.round(performance.now()-started));
          finish(undefined, api);
        } catch (error) { finish(error instanceof Error ? error : new Error('스프레드시트 초기화 실패')); }
      };
      const timer = setTimeout(() => finish(new Error('스프레드시트 편집기 초기화 시간이 초과되었습니다.')), 60000);
      surface.cancel = () => finish(new Error('스프레드시트 편집기 초기화가 취소되었습니다.'));
      frame.addEventListener('load', loaded); frame.addEventListener('error', failed);
      frame.src = new URL(`${import.meta.env.BASE_URL}spreadsheet/index.html?defer-document=1&lang=${language()}${isAndroid()?'&layout=mobile':useDesktopCtrlQuit()?'&ctrl-quit':''}`, document.baseURI).href;
      this.host.append(frame);
    });
    // A canceled staging surface may finish before its caller reaches the await.
    surface.ready.catch(() => {});
    this.surfaces.add(surface); return surface;
  }
  private remove(surface: Surface) { surface.unsubscribe?.(); surface.cancel(); surface.frame.remove(); this.surfaces.delete(surface); }
  private async replace(load: (api: Bridge) => Promise<SpreadsheetState>): Promise<SpreadsheetState> {
    const started=performance.now();
    await this.ready;
    if (this.destroyed) throw new Error('스프레드시트 편집기가 닫혔습니다.');
    if(this.replacing)throw new Error('다른 문서를 여는 중입니다.');
    this.replacing=true;
    const operation=++this.operation, previous=this.active, first=this.initialUnused;
    this.initialUnused=false;
    // Reuse a pristine engine on first open. Only a bridge with transactional
    // replacement may reuse an engine that already contains a document.
    const reuse=first||(previous.api?.atomicLoad === true && this.using === 0),candidate=reuse?previous:this.createSurface();
    if(previous.frame.contentDocument?.body)previous.frame.contentDocument.body.inert=true;
    try{
      const api=await candidate.ready,state=await load(api);
      if(this.destroyed||operation!==this.operation)throw new Error('다른 문서 열기가 시작되어 취소되었습니다.');
      if(reuse)candidate.epoch=++nextEpoch;
      this.active=candidate;candidate.frame.style.visibility='visible';
      if(!reuse)this.remove(previous);
      if(!this.host.classList.contains('sheet-loading'))this.refreshLayout();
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
    if(this.destroyed)throw new Error('스프레드시트 편집기가 닫혔습니다.');
    if(this.replacing)throw new Error('문서를 여는 중입니다.');
    const surface=this.active,api=await surface.ready;
    if(this.destroyed||this.active!==surface||this.replacing)throw new Error('문서가 바뀌었습니다. 다시 시도하세요.');
    this.initialUnused=false;this.using++;
    try{return await action(api,surface,surface.epoch);}finally{this.using--;}
  }
  load(bytes: Uint8Array, name: string): Promise<SpreadsheetState> {
    const {onImported}=this.options;
    return this.replace(api => onImported
      ? api.load(bytes.slice(), name, ()=>{if(!this.destroyed)onImported();})
      : api.load(bytes.slice(), name));
  }
  newDocument(): Promise<SpreadsheetState> { return this.replace(api => api.newDocument()); }
  export():Promise<SpreadsheetExport>;
  export(options:{recovery:true}):Promise<SpreadsheetExport|null>;
  async export(options?:{recovery:true}):Promise<SpreadsheetExport|null>{return this.use(async(api,surface,epoch)=>{
    const result=await api.export(options);if(this.active!==surface||surface.epoch!==epoch)throw new Error('저장 중 문서가 바뀌었습니다.');
    if(result===null){if(options?.recovery)return null;throw new Error('셀 입력을 완료한 뒤 다시 저장하세요.');}
    return {...result,bytes:new Uint8Array(result.bytes),revision:this.encode(surface,result.revision)};
  });}
  async notifySaved(revision:number,name?:string):Promise<boolean>{return this.use((api,surface)=>{
    if(Math.floor(revision/REVISION_STRIDE)!==surface.epoch)return false;
    return api.notifySaved(revision-surface.epoch*REVISION_STRIDE,name);
  });}
  async context():Promise<SpreadsheetState>{return this.use(async(api,surface)=>this.state(surface,await api.context()));}
  async command(id:string,params?:Record<string,unknown>):Promise<unknown>{return this.use(api=>api.command(id,params));}
  async setZoom(value:number):Promise<void>{return this.use(api=>api.setZoom(value));}
  async printHtml(options?:SpreadsheetPrintOptions):Promise<string>{return this.use(api=>api.printHtml(options));}
  async capture(){return this.use(async(api,surface,epoch)=>{
    const result=await api.capture();if(this.active!==surface||surface.epoch!==epoch)throw new Error('AI 요청 중 통합 문서가 바뀌었습니다.');
    return {...result,state:this.state(surface,result.state)};
  });}
  async setAiReviewActive(active:boolean):Promise<void>{return this.use(api=>api.setAiReviewActive(active));}
  async focusAiChange(call:ToolCall,expectedRevision:number):Promise<void>{return this.use(async(api,surface,epoch)=>{
    if(Math.floor(expectedRevision/REVISION_STRIDE)!==epoch)throw new Error('변경안 이후 시트 문서가 바뀌었습니다.');
    await api.focusAiChange(call,expectedRevision-epoch*REVISION_STRIDE);
    if(this.active!==surface||surface.epoch!==epoch)throw new Error('변경 위치를 확인하는 동안 문서가 바뀌었습니다.');
  });}
  async applyTools(calls:ToolCall[],expectedRevision:number){return this.use(async(api,surface,epoch)=>{
    if(Math.floor(expectedRevision/REVISION_STRIDE)!==epoch)throw new Error('변경안 이후 통합 문서가 바뀌었습니다.');
    const result=await api.applyTools(calls,expectedRevision-epoch*REVISION_STRIDE);
    if(this.active!==surface||surface.epoch!==epoch)throw new Error('AI 적용 중 통합 문서가 바뀌었습니다.');
    return {...result,state:this.state(surface,result.state)};
  });}
  /** Refresh only the live workbook after its host becomes visible. Never recreate its model. */
  refreshLayout() {
    if(this.layoutRetry !== undefined){
      window.clearTimeout(this.layoutRetry);
      this.layoutRetry = undefined;
    }
    this.scheduleLayout(0);
  }
  private scheduleLayout(attempt: number) {
    if(this.destroyed || this.layoutFrame !== undefined || !this.active.api)return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = undefined;
      const { frame, api } = this.active;
      if(this.destroyed || !frame.isConnected || this.host.hidden || this.host.classList.contains('sheet-loading'))return;
      if(!api?.refreshLayout){
        frame.contentWindow?.dispatchEvent(new Event('resize'));
        return;
      }
      // The host can already have its final size while the workbook's own
      // canvas is still missing. No new host resize will notify us in that case.
      const delays = [32, 80, 160, 320, 640, 1280];
      if(api.refreshLayout() === false && attempt < delays.length){
        this.layoutRetry = window.setTimeout(() => {
          this.layoutRetry = undefined;
          if(!this.destroyed && frame === this.active.frame)this.scheduleLayout(attempt + 1);
        }, delays[attempt]);
      }
    });
  }
  destroy() {
    if(this.destroyed)return;
    this.destroyed = true;
    this.operation++;
    this.sizeObserver?.disconnect();
    if(this.layoutRetry !== undefined)window.clearTimeout(this.layoutRetry);
    if(this.layoutFrame !== undefined)cancelAnimationFrame(this.layoutFrame);
    for(const surface of [...this.surfaces])this.remove(surface);
  }
}

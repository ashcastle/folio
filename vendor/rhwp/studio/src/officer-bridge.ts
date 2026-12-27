import { forwardDocumentFrameShortcut } from '../../../../src/document-frame-shortcuts';
import { cancelObjectDrag, hasObjectDrag } from './engine/selection-drag-lifecycle';
import type { WasmBridge } from './core/wasm-bridge';
import type { InputHandler } from './engine/input-handler';
import type { EventBus } from './core/event-bus';
import type { AutomationHost } from './automation/host';
import type { EditorContext } from './command/types';
import type { ViewportManager } from './view/viewport-manager';
import { pasteImageFile } from './engine/input-handler-keyboard';
import { assertEditableHwp } from './officer-protection';
import { createPrintPage, appendPrintStyle, appendSvgPage, pxToPrintMm } from './command/print-pages';
import { FONT_RULE_WEBFONT_ENTRIES } from './core/font-rule-runtime';
import { captureHwpDocument, applyHwpTools, focusHwpAiChange } from './officer-ai';
import type { HwpAiDocument } from '../../../../src/hwp-tools';
import type { ToolCall } from '../../../../src/ai-tool-types';
import { recordOfficerTiming } from './core/load-progress';

export function installOfficerBridge(host: {
  ready: Promise<void>; wasm: WasmBridge; eventBus: EventBus; automation: AutomationHost;
  getContext(): EditorContext; input(): InputHandler | null; viewport(): ViewportManager | undefined;
  load(data: Uint8Array, name: string): Promise<void>;
  create(): Promise<void>;
  saved(name?: string): Promise<unknown>;
  refreshDocumentStatus(): void;
}) {
  let revision = 0, exporting = false, composing = false, applying = false, aiReviewActive = false;
  let initialView = false;
  let blankSourceFormat: 'hwp'|'hwpx'|undefined;
  let aiSnapshot: {revision:number;document:HwpAiDocument}|undefined;
  const started=performance.now();
  document.addEventListener('compositionstart',()=>{composing=true;},true);
  document.addEventListener('compositionend',()=>{composing=false;},true);
  const fonts = [ ['Noto Sans KR','NotoSansKR-Regular.woff2',400], ['Noto Sans KR','NotoSansKR-Bold.woff2',700], ['Noto Serif KR','NotoSerifKR-Regular.woff2',400], ['Noto Serif KR','NotoSerifKR-Bold.woff2',700] ] as const;
  const ready = Promise.all([host.ready, ...fonts.map(([family,,weight]) => document.fonts?.load(`${weight} 12px "${family}"`) ?? Promise.resolve())]).then(() => {recordOfficerTiming('ready',performance.now()-started);});
  let printFonts: Promise<string> | undefined;
  const embeddedPrintFonts = () => printFonts ??= Promise.all(fonts.map(async ([family,file,weight]) => {
    const response = await fetch(new URL(`fonts/${file}`,document.baseURI));
    if (!response.ok) throw new Error('인쇄용 로컬 글꼴을 읽지 못했습니다.');
    const bytes = new Uint8Array(await response.arrayBuffer()), chunks:string[]=[];
    for(let at=0;at<bytes.length;at+=32768)chunks.push(String.fromCharCode(...bytes.subarray(at,at+32768)));
    return `@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/woff2;base64,${btoa(chunks.join(''))}) format("woff2")}`;
  })).then(css=>css.join('\n')).catch(error=>{printFonts=undefined;throw error;});
  const listeners = new Set<(type: string, payload: unknown) => void>();
  const emit = (type: string, payload: unknown) => { for (const listener of listeners) { try { listener(type, payload); } catch {} } };
  const context = () => {
    const ctx = host.getContext(), input = host.input(), page = host.wasm.pageCount ? host.wasm.getPageInfo(0) : null;
    return { dirty: ctx.isDirty, revision, pageCount: host.wasm.pageCount, sourceFormat: blankSourceFormat ?? (host.wasm.pageCount ? host.wasm.getSourceFormat() : 'hwp'),
      canUndo: ctx.canUndo, canRedo: ctx.canRedo, hasSelection: ctx.hasSelection, inTable: ctx.inTable, zoom: ctx.zoom,
      charFormat: input?.getCharProperties(), paraFormat: input?.getParaProperties(),
      ...(page ? {page:{width:pxToPrintMm(page.width),height:pxToPrintMm(page.height)}} : {}) };
  };
  let scheduled = false;
  const stateChanged = () => { if (scheduled) return; scheduled = true; queueMicrotask(() => { scheduled = false; try { emit('state', context()); } catch {} }); };
  host.eventBus.on('document-changed', () => { revision++; aiReviewActive=false; stateChanged(); });
  host.eventBus.on('document-swapped', () => {
    revision++;
    composing = false;
    aiSnapshot = undefined;
    aiReviewActive = false;
    stateChanged();
  });
  for (const event of ['document-dirty-changed','cursor-format-changed','cursor-para-changed','command-state-changed','zoom-changed']) host.eventBus.on(event, stateChanged);
  // Embedded RHWP prevents browser save/print at document capture even
  // for shifted keys. Route the host shortcuts before that guard runs.
  window.addEventListener('keydown', event => {
    // Keep Save As and the studio picker available even inside a table.
    // Use physical S/P because Option can change the character on macOS.
    if (event.altKey && (event.metaKey || event.ctrlKey) && !event.shiftKey &&
        !event.defaultPrevented && !event.isComposing && !composing && event.keyCode !== 229 &&
        (event.metaKey || !event.getModifierState('AltGraph')) &&
        !document.querySelector('dialog[open],[role="dialog"]:not([aria-hidden="true"]),.modal-overlay')) {
      const calc = event.code === 'KeyS' ? 'table:block-sum' : event.code === 'KeyP' ? 'table:block-product' : null;
      if (calc && (event.repeat || host.automation.execute(calc).ok)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    forwardDocumentFrameShortcut(event, action => emit('shortcut', action), composing, aiReviewActive, document);
  }, true);
  // The bundled app never follows document hyperlinks or navigates to remote sites.
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (target) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('drop', event => {
    if (Array.from(event.dataTransfer?.files ?? []).some(file => /\.(?:hwp|hwpx|hml|docx)$/i.test(file.name))) {
      event.preventDefault(); event.stopImmediatePropagation(); emit('error','문서는 파일 > 열기로 여세요.');
    }
  }, true);
  const flush = () => {
    const input = host.input();
    if (input) cancelObjectDrag(input);
    input?.flushDeferredPaginationIfNeeded('officer-output');
    if (input?.hasDeferredPaginationPending()) throw new Error('출력 전 페이지 계산을 완료하지 못했습니다.');
  };
  const printDocument = async () => {
    await ready; flush();
    const doc = document.implementation.createHTMLDocument(host.wasm.fileName || 'HWP');
    doc.documentElement.lang = document.documentElement.lang || 'ko';
    const meta = doc.createElement('meta'); meta.setAttribute('charset','utf-8'); doc.head.prepend(meta);
    const policy = doc.createElement('meta'); policy.httpEquiv='Content-Security-Policy'; policy.content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"; doc.head.append(policy);
    const pages = host.wasm.withPortableMetrics(() => Array.from({length:host.wasm.pageCount}, (_,i) => createPrintPage(host.wasm.renderPageSvgWithProfile(i,'print'), host.wasm.getPageInfo(i), i)));
    if (!pages.length) throw new Error('인쇄할 쪽이 없습니다.');
    appendPrintStyle(doc,pages); pages.forEach(page => appendSvgPage(doc,doc.body,page));
    // Officer adds its own screen surround. Native mixed-page capture needs
    // consecutive, unpadded rectangles starting at (0, 0).
    for (const node of doc.body.children) node.classList.add('officer-print-page');
    const screenStyle = doc.createElement('style');
    screenStyle.textContent = '@media screen {body {display:block;padding:0;background:white} .page {box-shadow:none}}';
    doc.head.append(screenStyle);
    const fontStyle = doc.createElement('style'); fontStyle.textContent = await embeddedPrintFonts(); doc.head.append(fontStyle);
    const aliases = new Map(FONT_RULE_WEBFONT_ENTRIES.flatMap(entry => {
      const local = fonts.find(([,file]) => entry.file === `fonts/${file}`);
      return local ? [[entry.name,local[0]] as const] : [];
    }));
    // Use the same bundled stand-ins in standalone output without duplicating font bytes for every alias.
    for (const element of Array.from(doc.body.querySelectorAll('[font-family],[style]'))) {
      const family = element.getAttribute('font-family');
      if (family) element.setAttribute('font-family',family.split(',').map(name=>aliases.get(name.trim().replace(/^['"]|['"]$/g,'')) ?? name).join(','));
      const style = (element as HTMLElement).style;
      if (style?.fontFamily) style.fontFamily = style.fontFamily.split(',').map(name=>aliases.get(name.trim().replace(/^['"]|['"]$/g,'')) ?? name).join(',');
    }
    doc.querySelectorAll('script,foreignObject,iframe,object,embed').forEach(node=>node.remove());
    for (const element of Array.from(doc.body.querySelectorAll('*'))) for (const attribute of Array.from(element.attributes)) {
      if (/^on/i.test(attribute.name) || /^(?:href|xlink:href)$/i.test(attribute.name) && !/^(?:#|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(attribute.value)) element.removeAttribute(attribute.name);
      if (attribute.name==='style' && /(?:https?:|javascript:|@import)/i.test(attribute.value)) element.removeAttribute(attribute.name);
    }
    const sizes = pages.map(p => ({ width:p.widthMm, height:p.heightMm }));
    const first = sizes[0];
    const mixed = sizes.some(p => p.width !== first.width || p.height !== first.height);
    return { html:'<!DOCTYPE html>' + doc.documentElement.outerHTML, page:first, pageCount:sizes.length, ...(mixed ? {pages:sizes} : {}) };
  };
  const printHtml = async () => (await printDocument()).html;
  const bridge = {
    version: 1,
    ready,
    subscribe(listener: (type: string,payload:unknown)=>void) { listeners.add(listener); return () => listeners.delete(listener); },
    async load(bytes: Uint8Array, name: string) {
      const start=performance.now();await host.ready;
      const protectionStart=performance.now();await assertEditableHwp(bytes,name);
      const parseStart=performance.now();await host.load(bytes,name);
      if (host.wasm.requiresPasswordForSave || host.wasm.getDocumentInfo().encrypted) throw new Error('보호된 문서를 편집할 수 없습니다.');
      blankSourceFormat=undefined;initialView=true;
      host.refreshDocumentStatus();
      recordOfficerTiming('load',performance.now()-start,{protectionMs:parseStart-protectionStart,parseRenderMs:performance.now()-parseStart});
      stateChanged(); return context();
    },
    async newDocument(format: 'hwp'|'hwpx') {
      const start=performance.now();
      await host.ready;
      if (!['hwp','hwpx'].includes(format)) throw new Error('지원하지 않는 문서 형식입니다.');
      await host.create();
      if (!host.wasm.pageCount) throw new Error('새 한글 문서를 만들지 못했습니다.');
      // A blank IR can export to either format. Re-exporting and reopening it here
      // used to repeat parsing, font preparation, pagination and view activation.
      initialView=true;
      blankSourceFormat=format;host.wasm.fileName=`${document.documentElement.lang==="en"?"Document":"문서"}1.${format}`;
      host.refreshDocumentStatus();
      recordOfficerTiming('load',performance.now()-start,{createMs:performance.now()-start});
      stateChanged();return context();
    },
    async export(format: 'hwp' | 'hwpx', options?: {recovery?:boolean}) {
      await host.ready;
      // The host retries a deferred recovery after idle. A background save
      // must neither cancel the gesture nor serialize an unfinished IME run.
      const input = host.input();
      if (options?.recovery && (composing || applying || exporting || !input || hasObjectDrag(input))) return null;
      if (composing) throw new Error('글자 입력을 마친 뒤 저장해 주세요.');
      if (exporting) throw new Error('이미 저장 중입니다.');
      exporting=true;
      try {
        if (!['hwp','hwpx'].includes(format)) throw new Error('지원하지 않는 저장 형식입니다.');
        if (host.wasm.requiresPasswordForSave || host.wasm.getDocumentInfo().encrypted) throw new Error('보호된 문서의 평문 저장을 허용하지 않습니다.');
        flush(); const atRevision = revision;
        const artifact = format === 'hwpx' ? host.wasm.exportHwpxWithReport() : host.wasm.exportHwpWithReport();
        if (artifact.contentLoss.count || artifact.contentLoss.losses.length) throw new Error(`문서 내용 ${artifact.contentLoss.count}건을 보존하지 못해 저장을 중단했습니다. 원본 파일은 유지됩니다.`);
        return {bytes:artifact.bytes,revision:atRevision,format};
      } finally { exporting=false; }
    },
    async notifySaved(expected: number,name?:string) { await host.ready; if (revision !== expected) return false; await host.saved(name); host.refreshDocumentStatus(); stateChanged(); return revision === expected; },
    async context() { await host.ready; return context(); },
    async capture() {
      await ready;
      if(composing)throw new Error('글자 입력을 완료한 뒤 AI에 요청하세요.');
      flush();const expected=revision,document=await captureHwpDocument(host.wasm);
      if(revision!==expected)throw new Error('AI 요청 중 한글 문서가 바뀌었습니다. 다시 요청해 주세요.');
      aiSnapshot={revision:expected,document};
      return{document,state:context()};
    },
    async setAiReviewActive(active:boolean) { await ready; aiReviewActive=active; },
    async focusAiChange(call:ToolCall,expectedRevision:number) {
      await ready;
      if(applying||exporting)throw new Error('다른 문서 작업을 마친 뒤 다시 확인하세요.');
      if(composing)throw new Error('글자 입력을 완료한 뒤 변경 위치를 확인하세요.');
      if(revision!==expectedRevision)throw new Error('변경안 이후 한글 문서가 바뀌었습니다. 다시 요청해 주세요.');
      if(aiSnapshot?.revision!==revision)await bridge.capture();
      if(revision!==expectedRevision||aiSnapshot?.revision!==revision)throw new Error('변경안 이후 한글 문서가 바뀌었습니다. 다시 요청해 주세요.');
      const input=host.input();if(!input)throw new Error('한글 편집기가 준비되지 않았습니다.');
      focusHwpAiChange(host.wasm,input,aiSnapshot.document,call);
      stateChanged();
    },
    async applyTools(calls:ToolCall[],expectedRevision:number) {
      await ready;
      if(applying||exporting)throw new Error('다른 문서 작업을 마친 뒤 다시 적용하세요.');
      if(composing)throw new Error('글자 입력을 완료한 뒤 변경안을 적용하세요.');
      if(revision!==expectedRevision)throw new Error('변경안 이후 한글 문서가 바뀌었습니다. 다시 요청해 주세요.');
      applying=true;
      try{
        const captured=await bridge.capture();
        if(revision!==expectedRevision)throw new Error('변경안 이후 한글 문서가 바뀌었습니다. 다시 요청해 주세요.');
        const input=host.input();if(!input)throw new Error('한글 편집기가 준비되지 않았습니다.');
        const result=applyHwpTools(host.wasm,input,captured.document,calls);stateChanged();
        return{...result,state:context()};
      }finally{applying=false;}
    },
    async studioText() {
      await host.ready;
      if (composing || exporting || applying) throw new Error('현재 입력과 저장을 마친 뒤 다시 시도하세요.');
      if (host.wasm.requiresPasswordForSave || host.wasm.getDocumentInfo().encrypted)
        throw new Error('보호된 문서는 일반 텍스트로 보낼 수 없습니다.');
      flush();
      return host.wasm.officerPlainText();
    },
    async insertStudioImage(file:File) {
      await ready;
      if(applying||exporting||composing||document.querySelector('.modal-overlay,dialog[open]'))throw Error('한글 문서의 편집을 마친 뒤 다시 시도하세요.');
      const input=host.input(),at=revision;
      if(!input||!file.size||file.size>10*1024*1024||!['image/png','image/jpeg'].includes(file.type))return 0;
      applying=true;
      try{
        flush();
        const ok=await pasteImageFile.call(input,file,false,()=>revision===at&&!composing&&input===host.input(),true);
        stateChanged();return ok?1:0;
      }finally{applying=false;}
    },
    async command(id:string,params?:Record<string,unknown>) { await ready; const result = host.automation.execute(id,params,{allowDialog:true}); if (!result.ok) throw new Error(result.message || result.reason || '이 명령을 실행할 수 없습니다.'); stateChanged(); return result; },
    focusInput() {
      const input=host.input();
      if(input?.isActive() && document.activeElement===document.body) input.focus();
    },
    async setZoom(value:number) {
      await host.ready;
      const viewport=host.viewport();
      if (!viewport || !Number.isFinite(value)) return;
      const zoom=Math.min(5,Math.max(.1,value));
      if (initialView) {
        // A narrow frame first fits the paper to its temporary width. Anchoring
        // the host zoom to its centre can put the first line above the viewport.
        initialView=false;
        const width=document.getElementById('scroll-container')?.clientWidth ?? 0;
        const paper=host.wasm.getPageInfo(0).width;
        const fit=width>20 && paper>0 ? Math.max(.1,(width-20)/paper) : zoom;
        viewport.setZoom(Math.min(zoom,fit),{x:.5,y:0});
        viewport.setScrollTop(0);
      } else viewport.setZoom(zoom);
      stateChanged();
    },
    async formatChar(value:Record<string,unknown>) { await host.ready; host.input()?.applyCharFormat(value); stateChanged(); },
    printHtml, printDocument,
    async print() {
      const html=await printHtml(), frame=document.createElement('iframe'); frame.style.cssText='position:fixed;width:1px;height:1px;left:-10000px;top:0';
      const loaded=new Promise<void>(resolve=>frame.onload=()=>resolve());frame.srcdoc=html;document.body.append(frame);await loaded;await frame.contentDocument?.fonts.ready;
      frame.contentWindow?.addEventListener('afterprint',()=>frame.remove(),{once:true});frame.contentWindow?.focus();frame.contentWindow?.print();
    },
  };
  Object.defineProperty(window,'officerHwp',{value:bridge,configurable:false});
  host.ready.then(stateChanged).catch(error=>emit('error',error instanceof Error?error.message:'HWP 초기화 오류'));
  return bridge;
}

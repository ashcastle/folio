// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import type { Editor } from '@tiptap/core';
import JSZip from 'jszip';
import { importDocx, exportDocx } from './docx';
import type { Draft } from './storage';

const mocks = vi.hoisted(() => ({
  native: true, invoke: vi.fn(),
  hwpLoad: vi.fn(), hwpExport: vi.fn(), hwpNotifySaved: vi.fn(), hwpCommand: vi.fn(), hwpZoom: vi.fn(), hwpNew: vi.fn(),
  hwpCapture: vi.fn(), hwpApply: vi.fn(), hwpFocus: vi.fn(), hwpFocusAfterOpen:vi.fn(), hwpReview: vi.fn(),
  hwpShortcut: undefined as undefined | ((action:any)=>void),
  hwpState: { dirty:false, revision:0, pageCount:1, sourceFormat:'hwp', canUndo:false, canRedo:false, hasSelection:false, inTable:false, zoom:1 },
  hwpCallback: undefined as undefined | ((state:any)=>void),
  sheetRefresh: vi.fn(), sheetLoad: vi.fn(), sheetExport: vi.fn(), sheetNotifySaved: vi.fn(), sheetCommand: vi.fn(), sheetZoom: vi.fn(), sheetNew: vi.fn(), sheetCapture: vi.fn(), sheetApply: vi.fn(), sheetFocus: vi.fn(), sheetReview: vi.fn(),
  sheetShortcut: undefined as undefined | ((action:any)=>void),
  sheetPrint: vi.fn(async (_options:unknown)=>'<html><body><section>시트 인쇄</section></body></html>'),
  sheetState: { dirty:false, revision:1000000007, zoom:1, sheetCount:1, activeSheetName:'작업', canUndo:false, canRedo:false },
  sheetCallback: undefined as undefined | ((state:any)=>void),
  pdfLoad:vi.fn(),pdfExport:vi.fn(),pdfNotifySaved:vi.fn(),pdfCommand:vi.fn(),pdfZoom:vi.fn(),
  pdfState:{dirty:false,revision:1,pageCount:2,currentPage:1,canUndo:false,canRedo:false,zoom:1,warnings:[],readOnly:false},
  pdfCallback:undefined as undefined|((state:any)=>void),
  pptxLoad:vi.fn(),pptxNew:vi.fn(),pptxExport:vi.fn(),pptxNotifySaved:vi.fn(),pptxCommand:vi.fn(),pptxZoom:vi.fn(),
  pptxState:{dirty:false,revision:1,pageCount:2,currentPage:1,canUndo:false,canRedo:false,zoom:1,warnings:[],readOnly:false},
  pptxCallback:undefined as undefined|((state:any)=>void),
  aiPlan: vi.fn(),
  agentMemories:new Map<string,any>(),agentRuns:new Map<string,any>(),
  loadDraft: vi.fn(async ():Promise<Draft|undefined> => undefined),
  saveDraft: vi.fn(async () => {}),
  clearDraft: vi.fn(async (_slot?:string) => {}),
  nativeOpen: vi.fn(async (_options: unknown) => () => {}),
  window: {
    onCloseRequested: vi.fn(async (_handler:(event:{preventDefault():void})=>Promise<void>) => () => {}),
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
    destroy: vi.fn(async () => {}),
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => mocks.native, invoke: mocks.invoke, Channel: class {onmessage?: (event:unknown)=>void} }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => mocks.window }));
vi.mock('./native-open', () => ({ listenForOpenedDocuments: mocks.nativeOpen }));
// IndexedDB is exercised in native WebKit. Keep the real workspace/harness in
// these jsdom document-flow tests and substitute only the persistence adapter.
vi.mock('./ai-agent-store',async importOriginal=>{
 const actual=await importOriginal<typeof import('./ai-agent-store')>();
 return {...actual,AgentWorkspace:class extends actual.AgentWorkspace{
  constructor(changed:()=>void){super(changed,{
   memories:async key=>structuredClone([...mocks.agentMemories.values()].filter(m=>m.documentKey===key||m.documentKey==='*')),
   adoptDraft:async(from,to)=>{for(const m of mocks.agentMemories.values())if(m.documentKey===from)m.documentKey=to;},
   putMemory:async m=>{mocks.agentMemories.set(m.id,structuredClone(m));},deleteMemory:async id=>{mocks.agentMemories.delete(id);},
   runs:async key=>structuredClone([...mocks.agentRuns.values()].filter(r=>r.documentKey===key)),putRun:async r=>{mocks.agentRuns.set(r.id,structuredClone(r));},
  });}
 }};
});
vi.mock('./hwp-editor', () => ({ HwpEditor: class {
  ready=Promise.resolve();
  constructor(_host:HTMLElement,options:any){mocks.hwpCallback=options.onState;mocks.hwpShortcut=options.onShortcut;}
  load=mocks.hwpLoad; export=mocks.hwpExport; notifySaved=mocks.hwpNotifySaved; command=mocks.hwpCommand; setZoom=mocks.hwpZoom; newDocument=mocks.hwpNew;
  capture=mocks.hwpCapture; applyTools=mocks.hwpApply; focusAiChange=mocks.hwpFocus; focusAfterOpen=mocks.hwpFocusAfterOpen; setAiReviewActive=mocks.hwpReview;
  context=async()=>({...mocks.hwpState,page:{width:210,height:297}});
  destroy(){}
  printDocument=async()=>({html:'<html><body>한글 인쇄</body></html>',page:{width:210,height:297},pages:[{width:210,height:297},{width:297,height:210}],pageCount:2});
} }));
vi.mock('./pdf-editor',()=>({PdfEditor:class {
  ready=Promise.resolve();
  constructor(_host:HTMLElement,options:any){mocks.pdfCallback=options.onState;}
  load=mocks.pdfLoad;export=mocks.pdfExport;notifySaved=mocks.pdfNotifySaved;command=mocks.pdfCommand;setZoom=mocks.pdfZoom;
  context=()=>({...mocks.pdfState});destroy(){}
}}));
vi.mock('./pptx-editor',()=>({PptxEditor:class {
  ready=Promise.resolve();
  constructor(_host:HTMLElement,options:any){mocks.pptxCallback=options.onState;}
  load=mocks.pptxLoad;newDocument=mocks.pptxNew;export=mocks.pptxExport;notifySaved=mocks.pptxNotifySaved;command=mocks.pptxCommand;setZoom=mocks.pptxZoom;
  context=()=>({...mocks.pptxState});destroy(){}
}}));
vi.mock('./storage', () => ({ loadDraft: mocks.loadDraft, saveDraft: mocks.saveDraft, clearDraft: mocks.clearDraft }));
vi.mock('./ai', () => ({ requestAiPlan: mocks.aiPlan }));
vi.mock('./spreadsheet-editor', () => ({ SpreadsheetEditor: class {
  ready=Promise.resolve();
  constructor(_host:HTMLElement,options:any){mocks.sheetCallback=options.onState;mocks.sheetShortcut=options.onShortcut;}
  refreshLayout=mocks.sheetRefresh;
  load=mocks.sheetLoad; export=mocks.sheetExport; notifySaved=mocks.sheetNotifySaved; command=mocks.sheetCommand; setZoom=mocks.sheetZoom; newDocument=mocks.sheetNew;
  capture=mocks.sheetCapture; applyTools=mocks.sheetApply; focusAiChange=mocks.sheetFocus; setAiReviewActive=mocks.sheetReview;
  context=async()=>({...mocks.sheetState});
  printHtml=mocks.sheetPrint;
  destroy(){}
} }));

type SaveRequest = { bytes: number[]; path: string | null; suggestedName: string };
const template = await exportDocx({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'일반 문서'}]}]});
const workbook = { id:'test',name:'통합 문서',appVersion:'1.0.4',locale:'koKR',sheetOrder:['sheet1'],sheets:{sheet1:{id:'sheet1',name:'작업',rowCount:100,columnCount:26,cellData:{0:{0:{v:'기존 내용'}}}}},styles:{} };
const sheetCalls = [{name:'set_cells',arguments:{sheet:'작업',startCell:'B2',values:[['변경할 내용']]}}];
const hwpDocument = {kind:'hwp',paragraphs:[{id:'s0:p0',kind:'paragraph',text:'',editable:true,section:0,paragraph:0}],tables:[],warnings:[]};
let editor: Editor | undefined;
let fetchTemplate: ReturnType<typeof vi.fn>;
let removeListeners: (() => void)[];
let restoreDom: (() => void)[];

function shim(target: object, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  restoreDom.push(() => descriptor ? Object.defineProperty(target, key, descriptor) : Reflect.deleteProperty(target, key));
}
function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
}
function click(action: string) { element<HTMLButtonElement>(`[data-action="${action}"]`).click(); }
function shortcut(key: string, shiftKey = false) {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, shiftKey, bubbles: true, cancelable: true }));
}
function saves(): SaveRequest[] {
  return mocks.invoke.mock.calls.filter(([command]) => command === 'save_document').map(([, args]) => args as SaveRequest);
}
function delayNativeSave() {
  let complete!: (value: {name:string;path:string}|null) => void;
  const result = new Promise<{name:string;path:string}|null>(resolve => { complete = resolve; });
  mocks.invoke.mockImplementationOnce(() => result);
  return complete;
}
async function delayDocxImage() {
  // Real FileReader, editor transactions and PNG. Only native decode completion is delayed.
  const png=new Uint8Array(readFileSync('public/document-icon-32.png'));
  const image=document.createElement('img');
  Object.defineProperties(image,{naturalWidth:{value:32},naturalHeight:{value:32}});
  vi.stubGlobal('Image',function(){return image;});
  const {insertImageFiles}=await import('./image-input');
  const pending=insertImageFiles(editor!,[new File([png],'첨부.png',{type:'image/png'})]);
  await vi.waitFor(()=>expect(image.src).toMatch(/^data:image\/png;base64,/));
  return {png,pending,finish:(event:'load'|'error'='load')=>{image.dispatchEvent(new Event(event));return pending;}};
}
async function saved(count: number) {
  await vi.waitFor(() => {
    expect(saves()).toHaveLength(count);
    expect(element('#save-state').textContent).toBe('저장됨');
  }, { timeout: 5000 });
  return saves()[count - 1];
}
async function boot() {
  // Record app listeners so importing the entry point in another test cannot
  // leave old keyboard handlers handling the new test's document.
  for (const target of [document, window]) {
    const original = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
      original(type, listener, options);
      removeListeners.push(() => target.removeEventListener(type, listener, options));
    });
  }
  const main=await import('./main');
  await main.editorReady;
  if(!(await import('./startup-session')).startupSession.recoveryId)expect(element('#status-message').textContent).toBe('새 문서');
  editor = (element('.tiptap') as HTMLElement & { editor: Editor }).editor;
  expect(editor).toBeDefined();
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.native=true;mocks.agentMemories.clear();mocks.agentRuns.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  removeListeners = [];
  restoreDom = [];
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() });
  document.body.innerHTML = '<div id="app"></div>';
  shim(HTMLDialogElement.prototype, 'showModal', function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
  shim(HTMLDialogElement.prototype, 'close', function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); });
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  shim(Range.prototype, 'getBoundingClientRect', () => rect);
  shim(Range.prototype, 'getClientRects', () => []);
  fetchTemplate = vi.fn(async () => ({ ok: true, arrayBuffer: async () => template.slice().buffer }));
  vi.stubGlobal('fetch', fetchTemplate);
  mocks.hwpCallback=undefined; mocks.hwpFocus.mockResolvedValue(undefined); mocks.hwpReview.mockResolvedValue(undefined);
  mocks.hwpLoad.mockResolvedValue({...mocks.hwpState});
  mocks.hwpNew.mockResolvedValue({...mocks.hwpState});
  mocks.hwpExport.mockResolvedValue({bytes:new Uint8Array([1,2,3,4]),revision:1,format:'hwp'});
  mocks.hwpNotifySaved.mockResolvedValue(true);
  mocks.hwpZoom.mockResolvedValue(undefined);
  mocks.hwpCapture.mockResolvedValue({document:structuredClone(hwpDocument),state:{...mocks.hwpState}});
  mocks.hwpApply.mockResolvedValue({state:{...mocks.hwpState,dirty:true,revision:1},changes:['문단 변경']});
  mocks.sheetCallback=undefined; mocks.sheetFocus.mockResolvedValue(undefined); mocks.sheetReview.mockResolvedValue(undefined);
  mocks.sheetLoad.mockResolvedValue({...mocks.sheetState});
  mocks.sheetNew.mockResolvedValue({...mocks.sheetState});
  mocks.sheetExport.mockResolvedValue({bytes:new Uint8Array([80,75,3,4,9]),revision:mocks.sheetState.revision});
  mocks.sheetNotifySaved.mockResolvedValue(true);
  mocks.sheetZoom.mockResolvedValue(undefined);
  mocks.sheetCapture.mockResolvedValue({workbook:structuredClone(workbook),state:{...mocks.sheetState}});
  mocks.sheetApply.mockResolvedValue({state:{...mocks.sheetState,dirty:true,revision:mocks.sheetState.revision+1},changes:['셀 변경']});
  mocks.pdfCallback=undefined;mocks.pdfLoad.mockResolvedValue({...mocks.pdfState});
  mocks.pdfExport.mockResolvedValue({bytes:new Uint8Array([37,80,68,70,45,49]),revision:2});
  mocks.pdfNotifySaved.mockResolvedValue(true);mocks.pdfZoom.mockResolvedValue(undefined);
  mocks.pptxCallback=undefined;mocks.pptxLoad.mockResolvedValue({...mocks.pptxState});
  mocks.pptxNew.mockResolvedValue({...mocks.pptxState});
  mocks.pptxExport.mockResolvedValue({bytes:new Uint8Array([37,80,68,70,45,49]),revision:2});
  mocks.pptxNotifySaved.mockResolvedValue(true);mocks.pptxZoom.mockResolvedValue(undefined);
  mocks.aiPlan.mockResolvedValue({calls:sheetCalls});
  let selected = 0;
  mocks.invoke.mockImplementation(async (command: string, args?: SaveRequest) => {
    if(command==='ai_store_credential')return {id:'X'.repeat(43),kind:'session'};
    if(command==='ai_forget_credential')return;
    if (command === 'save_document' && args) {
      const extension = args.suggestedName.split('.').at(-1);
      const path = args.path ?? `/documents/선택한 문서 ${++selected}.${extension}`;
      return { path, name: path.split('/').at(-1)! };
    }
    if (command === 'print_document'||command==='print_pdf_document') return false;
    if (command === 'open_document') return { path: '/documents/열었던 문서.docx', name: '열었던 문서.docx', bytes: Array.from(template) };
    throw new Error(`Unexpected native command: ${command}`);
  });
});
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  for (const remove of removeListeners) remove();
  for (const restore of restoreDom.reverse()) restore();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe.each(['MacIntel','Win32','Linux x86_64'])('%s 단축키 표시',platform=>{
  const mac=platform==='MacIntel',enter=mac?'⌘Enter':'Ctrl+Enter';
  it('Markdown과 PDF의 단축키 이름과 키를 현재 언어로 표시한다',async()=>{
    shim(navigator,'platform',platform);await boot();
    const main=await import('./main'),{setLanguage}=await import('./ui-language');
    await main.runStartupAction('new-md');
    await main.runStartupAction('shortcuts');
    const dialog=element<HTMLDialogElement>('dialog[open]');
    const entries=()=>Object.fromEntries([...dialog.querySelectorAll('dt')].map(dt=>[dt.textContent,dt.nextElementSibling?.textContent?.replaceAll(' ','')]));
    const heading=()=>[dialog.getAttribute('aria-label'),dialog.querySelector('.dialog-title')?.textContent,dialog.querySelector('button')?.textContent];
    expect(heading()).toEqual(['단축키','단축키','닫기']);
    expect(entries()['선택 영역으로 AI 열기']).toBe(mac?'⌘K':'Ctrl+K');
    expect(entries()['AI 요청 전송 또는 변경 적용']).toBe(enter);
    setLanguage('en',false);
    expect(heading()).toEqual(['Shortcuts','Shortcuts','Close']);
    expect(dialog.textContent).not.toMatch(/[가-힣]/);
    expect(entries()['Open recent']).toBe(mac?'⌘⇧O':'Ctrl+Shift+O');
    expect(entries()['Ask AI about selection']).toBe(mac?'⌘K':'Ctrl+K');
    expect(entries()['Send an AI request or apply changes']).toBe(enter);
    dialog.close();expect(dialog.isConnected).toBe(false);
    await main.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'검토.pdf',path:'/documents/검토.pdf'});
    await main.runStartupAction('shortcuts');
    const pdf=element<HTMLDialogElement>('dialog[open]');
    expect(pdf.textContent).not.toMatch(/[가-힣]/);
    expect(pdf.textContent).toContain('Return to the selection tool');
    expect(pdf.textContent).toContain('Delete selected annotation');
    expect(pdf.textContent).not.toContain('AI');
    setLanguage('ko',false);expect(pdf.textContent).toContain('선택한 표시 삭제');
    pdf.close();
  });
  it('AI 검토 버튼과 적용 안내에 플랫폼 키를 표시하며 언어 전환 시 원문과 선택을 유지한다',async()=>{
    shim(navigator,'platform',platform);await boot();
    const {setLanguage}=await import('./ui-language');
    editor!.commands.setContent('<p>원문 ⌘Enter</p><p>두 번째 원문</p>');
    const original=editor!.getJSON();
    mocks.aiPlan.mockResolvedValue({calls:[
      {name:'update_paragraph',arguments:{id:'block_1',text:'수정문'}},
      {name:'update_paragraph',arguments:{id:'block_2',text:'두 번째 수정문'}},
    ]});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    setLanguage('en',false);
    const pressEnter=(target:EventTarget)=>target.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:mac,ctrlKey:!mac,bubbles:true,cancelable:true}));
    const prompt=element<HTMLTextAreaElement>('#ai-prompt');prompt.value='두 문장 다듬기';pressEnter(prompt);
    await vi.waitFor(()=>expect(element('#ai-progress').classList.contains('complete')).toBe(true));
    for(const selector of ['#toast span','#ai-preview-note','#ai-apply','#ai-review-commit']){
      expect(element(selector).textContent).toContain(enter);
      expect(element(selector).textContent).not.toMatch(/[가-힣]/);
    }
    expect(element('#ai-apply').textContent).toBe('Apply 2 selected changes · '+enter);
    element<HTMLInputElement>('#ai-changes [data-ai-review-toggle="0"]').click();
    expect(element('#ai-apply').textContent).toBe('Apply 1 selected change · '+enter);
    setLanguage('ko',false);
    expect(element('#ai-apply').textContent).toBe('선택한 1개 변경 적용 · '+enter);
    expect(element('#ai-review-commit').textContent).toBe('선택 적용 · '+enter);
    expect(element('#ai-preview-note').textContent).toContain(enter+'로 선택한 변경을 적용합니다.');
    expect(element('#ai-selection-count').textContent).toBe('1 / 2 선택');
    expect(editor!.getJSON()).toEqual(original);
    pressEnter(document);
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(true));
    expect(editor!.getText()).toContain('원문 ⌘Enter');
    expect(editor!.getText()).toContain('두 번째 수정문');
    expect(mocks.aiPlan).toHaveBeenCalledOnce();
  });
});

describe('Android 문서 뒤로가기',()=>{
  const view={name:'저장 · 문서.md',path:'content://provider/doc/1',bytes:[65]};
  afterEach(()=>{
    document.documentElement.classList.remove('android');
    document.documentElement.style.removeProperty('--viewport-height');
  });
  async function start(){
    shim(navigator,'userAgent','Mozilla/5.0 (Linux; Android 14)');
    const {startupSession}=await import('./startup-session');
    const home=vi.fn();startupSession.home=home;
    const invoke=mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async(command:string,args?:SaveRequest)=>{
      if(command==='leave_android_editor')return;
      return invoke(command,args);
    });
    await boot();
    const queue=mocks.nativeOpen.mock.calls[0][0] as {open(file:typeof view):Promise<void>};
    return {home,queue,main:await import('./main')};
  }
  function back(staleExternalFlag=false){
    // Old Android shells signalled an external launch as soon as it was queued.
    const event=new CustomEvent('officer:android-back',{cancelable:true,detail:staleExternalFlag?{external:true}:undefined});
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  it('키보드가 닫히면서 화면 높이가 바뀌어도 열린 메뉴와 스크롤을 유지한다',async()=>{
    const viewport=Object.assign(new EventTarget(),{height:410});
    shim(window,'visualViewport',viewport);
    await start();
    const anchor=element('.menubar [data-menu=file]');
    let bottom=72;
    shim(anchor,'getBoundingClientRect',()=>({left:8,bottom}));
    anchor.click();
    const popup=element('#menu-popup');
    expect(popup.hidden).toBe(false);
    const save=element('#menu-popup [data-action=save]');
    popup.scrollTop=32;
    bottom=78;
    viewport.height=740;
    window.dispatchEvent(new Event('resize'));
    expect(popup.hidden).toBe(false);
    expect(anchor.getAttribute('aria-expanded')).toBe('true');
    expect(element('#menu-popup [data-action=save]')).toBe(save);
    expect(popup.scrollTop).toBe(32);
    expect(popup.style.top).toBe('78px');
    expect(popup.style.maxHeight).toBe('657px');
    viewport.height=520;
    viewport.dispatchEvent(new Event('resize'));
    expect(popup.style.maxHeight).toBe('437px');
    anchor.click();
    expect(popup.hidden).toBe(true);
    window.dispatchEvent(new Event('resize'));
    expect(popup.hidden).toBe(true);
  });
  it('다른 화면으로 바뀌어 기준 버튼이 사라지면 이전 메뉴를 닫는다',async()=>{
    await start();
    const anchor=element('.menubar [data-menu=file]');
    anchor.click();
    expect(element('#menu-popup').hidden).toBe(false);
    anchor.remove();
    window.dispatchEvent(new Event('resize'));
    expect(element('#menu-popup').hidden).toBe(true);
  });
  it('수정 중 외부 파일 열기를 뒤로 취소하면 원문과 앱 홈 복귀 경로를 유지한다',async()=>{
    const {home,queue}=await start();
    editor!.commands.setContent('<p>저장 전 문서</p>');
    const opening=queue.open(view);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    shim(element('#confirm-dialog'),'getClientRects',()=>[{}]);
    back(true);
    await opening;
    expect(editor!.getText()).toBe('저장 전 문서');
    expect(home).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    back(true);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-yes').click();
    await vi.waitFor(()=>expect(home).toHaveBeenCalledOnce());
    expect(mocks.invoke).not.toHaveBeenCalledWith('leave_android_editor');
  });
  it('외부 파일을 읽지 못해도 앱 안에서 연 문서의 홈 복귀를 가로채지 않는다',async()=>{
    const {home,queue}=await start();
    mocks.sheetLoad.mockRejectedValueOnce(new Error('invalid workbook'));
    await expect(queue.open({...view,name:'실패.xlsx',bytes:[80,75]})).rejects.toThrow('invalid workbook');
    back(true);
    await vi.waitFor(()=>expect(home).toHaveBeenCalledOnce());
    expect(mocks.invoke).not.toHaveBeenCalledWith('leave_android_editor');
  });
  it.each([view.path,''])('외부 문서가 열리면 파일 선택 취소 뒤에도 호출 앱으로 돌아간다 (%s)',async path=>{
    const {home,queue,main}=await start();
    await queue.open({...view,path});
    mocks.invoke.mockResolvedValueOnce(null);
    await main.runStartupAction('open');
    back();
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('leave_android_editor'));
    expect(home).not.toHaveBeenCalled();
  });
  it('시작 화면에서 공유 사본을 받아 연 뒤 다른 문서가 실패하면 원래 호출 앱으로 돌아간다',async()=>{
    const {home,main}=await start();
    await main.openStartupDocument({...view,path:'',bytes:new Uint8Array(view.bytes)},true);
    mocks.sheetLoad.mockRejectedValueOnce(new Error('invalid workbook'));
    await expect(main.openStartupDocument({...view,name:'실패.xlsx',bytes:new Uint8Array([80,75])})).rejects.toThrow('invalid workbook');
    back();
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('leave_android_editor'));
    expect(home).not.toHaveBeenCalled();
  });
  it.each(['open','new-docx','new-md','new-xlsx','new-hwpx','new-pptx'])('외부 문서에서 %s 성공 뒤에는 홈으로 돌아간다',async action=>{
    const {home,queue,main}=await start();
    await queue.open({...view,path:''});
    if(action==='open')mocks.invoke.mockResolvedValueOnce(view);
    await main.runStartupAction(action);
    back(true);
    await vi.waitFor(()=>expect(home).toHaveBeenCalledOnce());
    expect(mocks.invoke).not.toHaveBeenCalledWith('leave_android_editor');
  });
});

describe('문서 시작·열기·저장 흐름', () => {
  it.each([
    ['hwpx','file',{'hwp-setup':'Page setup…','hwp-about':'About the Hangul editor'}],
    ['pptx','file',{'pptx-compress':'Compress pictures…','pptx-setup':'Page setup…','pptx-properties':'Presentation properties…'}],
    ['pptx','insert',{'pptx-add-slide':'Add slide'}],
    ['xlsx','data',{'sort-custom':'Sort…'}],
    ['docx','insert',{equation:'Equation…'}],
  ] as const)('%s 문서의 %s 메뉴는 영어로 동작에 맞는 이름을 표시한다',async(format,menu,expected)=>{
    await boot();
    if(format!=='docx'){
      const name='검토.'+format;
      await (await import('./main')).openStartupDocument({bytes:new Uint8Array([80,75,1]),name,path:'/documents/'+name});
    }
    (await import('./ui-language')).setLanguage('en',false);
    element(`.menubar [data-menu="${menu}"]`).click();
    const popup=element('#menu-popup');
    expect(popup.hidden).toBe(false);
    expect(popup.textContent).not.toMatch(/[가-힣]/);
    for(const [action,title] of Object.entries(expected)){
      const item=element(`#menu-popup [data-action="${action}"]`);
      // Only the visible label, excluding the icon and the keyboard shortcut.
      const text=Array.from(item.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join('').trim();
      expect(text).toBe(title);
    }
  });
  it('영어 표 삽입 대화상자에서 행과 열을 구분하고 본문은 그대로 둔다',async()=>{
    await boot();
    editor!.commands.setContent('<p>행 · 열 · 저장 ⌘S</p>');
    const before=editor!.getJSON();
    (await import('./ui-language')).setLanguage('en',false);
    await (await import('./main')).runStartupAction('table');
    const dialog=element<HTMLDialogElement>('dialog[open]');
    expect(dialog.querySelector('.dialog-title')!.textContent).toBe('Insert table');
    expect(Array.from(dialog.querySelectorAll('label,button'),node=>node.textContent)).toEqual(['Rows','Columns','Cancel','Insert']);
    dialog.querySelector<HTMLButtonElement>('button[type=button]')!.click();
    expect(editor!.getJSON()).toEqual(before);
  });
  it('영어 시트 이름·크기 대화상자는 입력한 이름과 실제 명령을 보존한다',async()=>{
    await boot();
    const main=await import('./main'),name='저장 · 검색 · 열';
    (await import('./ui-language')).setLanguage('en',false);
    mocks.sheetLoad.mockResolvedValueOnce({...mocks.sheetState,activeSheetName:name});
    mocks.sheetCommand.mockResolvedValue(true);
    await main.openStartupDocument({name:'검색.xlsx',path:'/docs/검색.xlsx',bytes:new Uint8Array([80,75,3,4])});
    for(const [action,title] of [['row-height','Row height'],['col-width','Column width'],['sheet-rename','Rename sheet']]){
      await main.runStartupAction(action);
      const dialog=element<HTMLDialogElement>('dialog[open]');
      expect(dialog.getAttribute('aria-label')).toBe(title);
      expect(dialog.querySelector('.dialog-title')!.textContent).toBe(title);
      expect(dialog.querySelector('label')!.textContent).toBe(action==='sheet-rename'?'Sheet name':'Size (px)');
      expect(Array.from(dialog.querySelectorAll('button'),node=>node.textContent)).toEqual(['Cancel','OK']);
      if(action==='sheet-rename'){
        const input=element<HTMLInputElement>('#sheet-property-value');
        expect(input.value).toBe(name);input.value='행 · 저장';
        dialog.querySelector<HTMLButtonElement>('button.primary')!.click();
        await vi.waitFor(()=>expect(mocks.sheetCommand).toHaveBeenCalledExactlyOnceWith('sheet-rename',{name:'행 · 저장'}));
      }else dialog.querySelector<HTMLButtonElement>('button[type=button]')!.click();
    }
  });
  it('영어 복구 오류는 기존 사본 보존을 알리고 진단의 파일명은 번역하지 않는다',async()=>{
    (await import('./ui-language')).setLanguage('en',false);
    (await import('./startup-session')).startupSession.recoveryId='current';
    mocks.loadDraft.mockRejectedValueOnce(new Error('Missing: 문서 · 저장 · 검색.docx'));
    await boot();
    expect(element('#toast span').textContent).toBe('Recovery failed. Your recovery copy is unchanged. Missing: 문서 · 저장 · 검색.docx');
    expect(mocks.clearDraft).not.toHaveBeenCalled();
  });
  it('AI 변경 검토와 적용 결과의 영어 안내는 원문·선택·제안을 보존한다',async()=>{
    await boot();
    const {setLanguage}=await import('./ui-language');
    const original='행 · 저장 · 검색 ⌘S',suggestion='삽입 · 미리보기 · 열';
    editor!.commands.setContent('<p>'+original+'</p>');
    mocks.aiPlan.mockResolvedValue({calls:[{name:'update_paragraph',arguments:{id:'block_1',text:suggestion}}]});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    setLanguage('en',false);
    const prompt=element<HTMLTextAreaElement>('#ai-prompt');prompt.value='다듬기';
    click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-progress').classList.contains('complete')).toBe(true));
    expect(element('#ai-sent-scope div').textContent).toContain('Previous turns');
    expect(element('#ai-sent-scope div').textContent).toContain(original);
    expect(element('.ai-detail-before strong').textContent).toBe('Original');
    expect(element('.ai-detail-before div').textContent).toBe(original);
    expect(element('.ai-detail-after div').textContent).toBe(suggestion);
    expect(element('.ai-detail-toggle').textContent).toBe('Exclude this change');
    element('.ai-detail-toggle').click();
    expect(element('.ai-detail-toggle').textContent).toBe('Include this change');
    expect(element('.ai-detail-title').textContent).toContain('Excluded');
    setLanguage('ko',false);
    expect(element('.ai-detail-toggle').textContent).toBe('이 변경 다시 포함');
    expect(element('#ai-sent-scope div').textContent).toContain('이전 대화');
    expect(element('#ai-sent-scope div').textContent).toContain(original);
    setLanguage('en',false);
    expect(element('#ai-sent-scope div').textContent).toContain('Previous turns');
    expect(element<HTMLInputElement>('[data-ai-review-toggle="0"]').checked).toBe(false);
    expect(editor!.getText()).toBe(original);
    element('.ai-detail-toggle').click();
    await (await import('./main')).runStartupAction('ai-apply');
    expect(element('#ai-progress-state').textContent).toBe('Applied 1 selected change');
    expect(element('#toast span').textContent).toContain('Undo');
    expect(editor!.getText()).toBe(suggestion);
    await (await import('./main')).runStartupAction('undo');
    expect(editor!.getText()).toBe(original);
    expect(mocks.aiPlan).toHaveBeenCalledOnce();
  });
  it.each(['new-xlsx','new-hwpx','new-pptx'])('%s 준비 실패 후 늦게 도착한 Markdown 입력도 종료 전에 확인한다',async action=>{
    await boot();const main=await import('./main');
    await main.runStartupAction('new-md');
    const input=element<HTMLTextAreaElement>('.md-source');
    const start=action==='new-xlsx'?mocks.sheetNew:action==='new-pptx'?mocks.pptxNew:mocks.hwpNew;
    let fail!:(error:Error)=>void;
    start.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
    const opening=main.runStartupAction(action);
    const failed=expect(opening).rejects.toThrow('준비 실패');
    await vi.waitFor(()=>expect(start).toHaveBeenCalledOnce());
    // An input event can already be queued when the old editor becomes inert.
    input.value='전환 중 끝난 입력';input.dispatchEvent(new Event('input',{bubbles:true}));
    fail(new Error('준비 실패'));await failed;
    const closing=main.quitEditor();
    await vi.advanceTimersByTimeAsync(100);
    const asked=element<HTMLDialogElement>('#confirm-dialog').open;
    if(asked)element('#confirm-no').click();
    await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(asked).toBe(true);
    expect(input.value).toBe('전환 중 끝난 입력');
    expect(element('#save-state').textContent).toBe('수정됨');
    await vi.advanceTimersByTimeAsync(1800);
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      format:'md',dirty:true,markdownBytes:new TextEncoder().encode(input.value),
    }));
  });

  it('기존 Word 문서를 열고 본문을 따로 누르지 않아도 키보드로 편집할 수 있다',async()=>{
    await boot();
    const main=await import('./main');
    editor!.view.dom.blur();
    await main.openStartupDocument({bytes:new Uint8Array(template),name:'열기.docx',path:'/documents/열기.docx'});
    expect(editor!.getText()).toBe('일반 문서');
    expect(editor!.view.hasFocus()).toBe(true);
    expect(editor!.state.selection.from).toBe(1);
    expect(editor!.can().undo()).toBe(false);
  });
  it('WebKit이 이전 본문의 포커스를 유지해도 새 문서로 입력을 다시 연결한다',async()=>{
    await boot();
    editor!.view.focus();
    const body=editor!.view.dom;
    const blur=vi.spyOn(body,'blur');
    await (await import('./main')).openStartupDocument({bytes:new Uint8Array(template),name:'열기.docx',path:null});
    expect(blur).toHaveBeenCalledOnce();
    expect(editor!.view.hasFocus()).toBe(true);
    expect(editor!.state.selection.from).toBe(1);
  });
  it('Android의 기존 Word 문서를 열 때 키보드를 자동으로 띄우지 않는다',async()=>{
    shim(navigator,'userAgent','Mozilla/5.0 (Linux; Android 14)');
    try{
      await boot();
      editor!.view.dom.blur();
      const focus=vi.spyOn(editor!.view,'focus');
      await (await import('./main')).openStartupDocument({bytes:new Uint8Array(template),name:'열기.docx',path:null});
      expect(focus).not.toHaveBeenCalled();
    }finally{
      document.documentElement.classList.remove('android');
      document.documentElement.style.removeProperty('--viewport-height');
    }
  });
  it('문서 전환 뒤 숨은 Word 선택이나 늦은 입력이 Markdown 수정 상태를 바꾸지 않는다',async()=>{
    await boot();
    const main=await import('./main'), body=editor!.view.dom;
    body.focus();
    const selection=document.getSelection()!;
    selection.collapse(body.querySelector('p')!,0);
    expect(body.contains(selection.anchorNode)).toBe(true);
    await main.openStartupDocument({bytes:new TextEncoder().encode('한글 확인 27'),name:'읽기.md',path:'/documents/읽기.md'});
    expect(body.contains(selection.anchorNode)).toBe(false);
    expect(body.closest('[inert]')).not.toBeNull();
    expect(document.activeElement).not.toBe(body);
    expect(element('#markdown-host').dataset.view).toBe('read');
    const title=element('#window-title').textContent;
    // A transaction queued by WebKit's previous input context cannot dirty the visible file.
    editor!.commands.insertContent('!');
    expect(element('#window-title').textContent).toBe(title);
    expect(element<HTMLTextAreaElement>('.md-source').value).toBe('한글 확인 27');
    await main.runStartupAction('new-docx');
    expect(body.closest('[inert]')).toBeNull();
    editor!.commands.insertContent('새 입력');
    expect(editor!.getText()).toBe('새 입력');
    expect(element('#save-state').textContent).toBe('수정됨');
  });
  it('Word를 숨길 때 다른 입력란의 선택은 해제하지 않는다',async()=>{
    await boot();
    const foreign=document.createElement('div');foreign.textContent='다른 선택';document.body.append(foreign);
    const selection=document.getSelection()!,range=document.createRange();
    range.selectNodeContents(foreign);selection.removeAllRanges();selection.addRange(range);
    await (await import('./main')).openStartupDocument({bytes:new TextEncoder().encode('표시'),name:'현재.md',path:null});
    expect(selection.toString()).toBe('다른 선택');
  });
  it('문서를 여는 도중 사용자가 옮긴 포커스를 Word가 다시 가져가지 않는다',async()=>{
    await boot();
    const main=await import('./main');
    const field=document.createElement('input');
    document.body.append(field);
    document.addEventListener('document-loaded',()=>field.focus(),{once:true});
    await main.openStartupDocument({bytes:new Uint8Array(template),name:'열기.docx',path:'/documents/열기.docx'});
    expect(document.activeElement).toBe(field);
  });

  it('새 문서 준비 중 편집과 단축키를 막고 실패하면 포커스와 편집을 복원한다',async()=>{
    await boot();const main=await import('./main');
    await main.runStartupAction('new-md');
    const input=element<HTMLTextAreaElement>('.md-source');
    input.focus();
    let fail!:(error:Error)=>void;
    mocks.sheetNew.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
    const opening=main.runStartupAction('new-xlsx');
    const failed=expect(opening).rejects.toThrow('준비 실패');
    await vi.waitFor(()=>expect(mocks.sheetNew).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(250);
    expect(element('#markdown-host').inert).toBe(true);
    expect(element('.format-toolbar').inert).toBe(true);
    expect(element('.document-opening').textContent).toBe('편집기를 준비하는 중…');
    expect(editor!.isEditable).toBe(false);
    input.blur(); // jsdom does not blur a focused descendant of an inert element.
    shortcut('s');shortcut('n');shortcut('w');await main.quitEditor();
    expect(saves()).toHaveLength(0);expect(mocks.window.destroy).not.toHaveBeenCalled();
    fail(new Error('준비 실패'));await failed;
    expect(document.activeElement).toBe(input);
    expect(element('#markdown-host').inert).toBe(false);
    expect(element('.format-toolbar').inert).toBe(false);
    expect(editor!.isEditable).toBe(true);
    expect(document.querySelector('.document-opening')).toBeNull();
    input.value='정상 복귀';input.dispatchEvent(new Event('input',{bubbles:true}));
    shortcut('s');await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    expect(saves()[0].bytes).toEqual(Array.from(new TextEncoder().encode(input.value)));
  });

  it('새 문서 준비가 성공해도 이전 본문이 바뀌었다면 전환을 중단한다',async()=>{
    await boot();const main=await import('./main');
    let finish!:(value:typeof mocks.sheetState)=>void;
    mocks.sheetNew.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const opening=main.runStartupAction('new-xlsx');
    await vi.waitFor(()=>expect(mocks.sheetNew).toHaveBeenCalledOnce());
    editor!.commands.insertContent('늦은 변경');
    finish({...mocks.sheetState});
    await expect(opening).rejects.toThrow('문서가 바뀌었습니다.');
    expect(element('.window').classList.contains('docx-mode')).toBe(true);
    expect(editor!.isEditable).toBe(true);
    expect(editor!.getText()).toContain('늦은 변경');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(document.querySelector('.document-opening')).toBeNull();
    await main.runStartupAction('save');
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[0].bytes))).content)).toContain('늦은 변경');
    await main.runStartupAction('new-xlsx');
    expect(element('#spreadsheet-host').hidden).toBe(false);
    expect(element('#spreadsheet-host').inert).toBe(false);
    expect(element('#spreadsheet-host').classList.contains('sheet-loading')).toBe(false);
  });

  it('파일을 여는 동안 이전 문서의 서식 변경이 들어오면 원래 내용과 경로를 지킨다',async()=>{
    await boot();const main=await import('./main');
    const path='/documents/원본.docx';
    await main.openStartupDocument({bytes:new Uint8Array(template),name:'원본.docx',path});
    editor!.commands.setTextSelection({from:1,to:3});
    let finish!:(state:typeof mocks.sheetState)=>void;
    mocks.sheetLoad.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const opening=main.openStartupDocument({bytes:new Uint8Array([80,75]),name:'다른 파일.xlsx',path:'/documents/다른 파일.xlsx'});
    await vi.waitFor(()=>expect(mocks.sheetLoad).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(250);
    const size=element<HTMLInputElement>('#toolbar-size');
    expect.soft(element('.format-toolbar').inert).toBe(true);
    expect.soft(element('.inspector').inert).toBe(true);
    // Simulate a final change already queued by the font-size field on blur.
    size.value='36';size.dispatchEvent(new Event('change',{bubbles:true}));
    expect(JSON.stringify(editor!.getJSON())).toContain('36pt');
    finish({...mocks.sheetState});
    await expect(opening).rejects.toThrow('문서가 바뀌었습니다.');
    expect(element('.window').classList.contains('docx-mode')).toBe(true);
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('.format-toolbar').inert).toBe(false);
    expect(element('.inspector').inert).toBe(false);
    await main.runStartupAction('save');
    expect(saves()[0].path).toBe(path);
  });

  it.each(['drop','input','open'])('%s 파일 전환 중에도 기존 Markdown의 늦은 입력이 사라지지 않는다',async action=>{
    await boot();const main=await import('./main');await main.runStartupAction('new-md');
    const bytes=new Uint8Array([80,75,3]);
    const file=new File([bytes],'다음.xlsx');
    Object.defineProperty(file,'arrayBuffer',{value:async()=>bytes.buffer});
    let finish!:(state:typeof mocks.sheetState)=>void;
    mocks.sheetLoad.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    if(action==='drop'){
      const event=new Event('drop',{bubbles:true,cancelable:true});
      Object.defineProperty(event,'dataTransfer',{value:{files:[file]}});
      document.dispatchEvent(event);
    }else if(action==='input'){
      const field=element<HTMLInputElement>('#file-input');
      Object.defineProperty(field,'files',{value:[file]});
      field.dispatchEvent(new Event('change',{bubbles:true}));
    }else{
      mocks.invoke.mockResolvedValueOnce({path:'/documents/다음.xlsx',name:file.name,bytes:Array.from(bytes)});
      shortcut('o');
    }
    await vi.waitFor(()=>expect(mocks.sheetLoad).toHaveBeenCalledOnce());
    const input=element<HTMLTextAreaElement>('.md-source');
    input.value='전환 중 입력';input.dispatchEvent(new Event('input',{bubbles:true}));
    finish({...mocks.sheetState});
    await vi.waitFor(()=>expect(main.editorIsBusy()).toBe(false));
    expect(element('#markdown-host').hidden).toBe(false);
    expect(element('#markdown-host').inert).toBe(false);
    expect(element('#save-state').textContent).toBe('수정됨');
    await main.runStartupAction('save');
    expect(saves()[0].bytes).toEqual(Array.from(new TextEncoder().encode(input.value)));
  });

  it('다음 DOCX를 열기 전에 현재 문서를 저장하고 변경 내용을 실제 저장 바이트에 포함한다', async () => {
    await boot();
    editor!.commands.setContent('<p>전환 전에 저장할 한글</p>');
    const module = await import('./main');
    const next = await exportDocx({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '다음 문서' }] }] });
    const opening = module.openStartupDocument({ bytes: next, name: '다음.docx', path: '/documents/다음.docx' });
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    expect(element('#confirm-save').hidden).toBe(false);
    element<HTMLButtonElement>('#confirm-save').click();
    await opening;
    expect(saves()).toHaveLength(1);
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[0].bytes))).content)).toContain('전환 전에 저장할 한글');
    expect(editor!.getText()).toBe('다음 문서');
    expect(element('#save-state').title).toBe('/documents/다음.docx');
  });

  it('엑셀 로딩 표시가 사라지고 문서로 복귀할 때 표시 영역을 다시 계산한다',async()=>{
    await boot();
    const main=await import('./main');
    const states:boolean[]=[];
    const host=element('#spreadsheet-host');
    mocks.sheetRefresh.mockImplementation(()=>states.push(host.inert||host.hidden||host.classList.contains('sheet-loading')||!!document.querySelector('.document-opening')));
    let finish!:(state:typeof mocks.sheetState)=>void;
    mocks.sheetLoad.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const opening=main.openStartupDocument({bytes:new Uint8Array([80,75,1]),name:'표.xlsx',path:'/private/tmp/folio-session/표.xlsx'});
    await vi.waitFor(()=>expect(mocks.sheetLoad).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(250);
    expect(host.hidden).toBe(false);
    expect(host.classList.contains('sheet-loading')).toBe(true);
    expect(element('.document-opening').parentElement).toBe(host.parentElement);
    expect(states).toHaveLength(0);
    finish({...mocks.sheetState});await opening;
    expect(states).toEqual([false]);
    expect(element('#save-state').title).toBe('임시 폴더');
    window.dispatchEvent(new Event('folio:document-visible'));
    expect(states).toEqual([false,false]);
    await main.runStartupAction('new-docx');
    window.dispatchEvent(new Event('folio:document-visible'));
    expect(states).toEqual([false,false]);
    mocks.sheetRefresh.mockReset();
  });

  it('최근 목록 기록이 늦어도 한글 문서의 첫 포커스 전에 입력 잠금을 해제한다',async()=>{
    await boot();const main=await import('./main');
    const {startupSession}=await import('./startup-session');
    // Run the first paint explicitly. Prior tests may have left jsdom with
    // an animation frame waiting on a timer that was already cleared.
    const frames:FrameRequestCallback[]=[];
    vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>frames.push(callback));
    let finish!:()=>void;
    startupSession.remember=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const host=element('#hwp-host'),states:boolean[]=[];
    mocks.hwpFocusAfterOpen.mockImplementationOnce(()=>states.push(host.inert||host.hidden||host.classList.contains('hwp-loading')||!!document.querySelector('.document-opening')));
    const opening=main.openStartupDocument({bytes:new Uint8Array([80,75,1]),name:'문서.hwpx',path:'/documents/문서.hwpx'});
    await vi.waitFor(()=>expect(startupSession.remember).toHaveBeenCalledOnce());
    frames.splice(0).forEach(callback=>callback(performance.now()));
    expect(states).toEqual([false]);
    finish();await opening;
    startupSession.remember=undefined;
  });

  it.each([false,true])('전환 중 열린 보조창과 파일 경로를 함께 보호한다 (같은 엔진 %s)',async same=>{
    await boot();const main=await import('./main');
    const first=same?'이전.xlsx':'이전.docx';
    await main.openStartupDocument({bytes:same?new Uint8Array([80,75]):new Uint8Array(template),name:first,path:'/documents/'+first});
    const dialog=document.createElement('dialog'),field=document.createElement('input');
    dialog.append(field);document.body.append(dialog);
    const next={bytes:new Uint8Array([80,75,1]),name:'다음.xlsx',path:'/documents/다음.xlsx'};
    // A sheet already open must block the request entirely.
    dialog.showModal();await main.openStartupDocument(next);dialog.close();
    expect(mocks.sheetLoad.mock.calls.length).toBe(same?1:0);
    let finish!:(state:typeof mocks.sheetState)=>void;
    mocks.sheetLoad.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const opening=main.openStartupDocument(next);
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    dialog.showModal();field.value='입력 중';field.focus();
    finish({...mocks.sheetState,revision:mocks.sheetState.revision+1});
    if(same)await opening;else await expect(opening).rejects.toThrow('문서가 바뀌었습니다.');
    expect(dialog.open).toBe(true);expect(document.activeElement).toBe(field);expect(field.value).toBe('입력 중');
    // A staged same-engine load has already committed when load() returns.
    // Keep its new path. In a different engine the old file remains active.
    const expected=same?next.path:'/documents/'+first;
    expect(element('#save-state').title).toBe(expected);
    dialog.close();
    await main.runStartupAction('save');
    expect(saves()[0].path).toBe(expected);
  });

  it.each(['hwp', 'hwpx', 'xlsx', 'pdf', 'pptx'] as const)('%s도 저장한 뒤 새 문서로 전환한다', async format => {
    await boot();
    const module = await import('./main');
    await module.openStartupDocument({ bytes: new Uint8Array([80, 75, 1]), name: `작업.${format}`, path: `/documents/작업.${format}` });
    const state = format === 'xlsx' ? mocks.sheetState : format === 'pdf' ? mocks.pdfState : format === 'pptx' ? mocks.pptxState : mocks.hwpState;
    const callback = format === 'xlsx' ? mocks.sheetCallback : format === 'pdf' ? mocks.pdfCallback : format === 'pptx' ? mocks.pptxCallback : mocks.hwpCallback;
    callback!({ ...state, revision: state.revision + 1, dirty: true });
    const creating = module.runStartupAction('new-docx');
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click();
    await creating;
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ path: `/documents/작업.${format}`, suggestedName: `작업.${format}` });
    expect(element('#window-title').textContent).toBe('문서1 - Folio');
    expect(editor!.getText()).toBe('');
  });

  it.each(['cancel', 'failure'] as const)('전환 전 저장이 %s이면 문서와 실행 취소 기록을 유지한다', async outcome => {
    await boot();
    editor!.commands.insertContent('유지할 내용');
    if (outcome === 'cancel') mocks.invoke.mockResolvedValueOnce(null);
    else mocks.invoke.mockRejectedValueOnce(new Error('디스크에 쓸 수 없습니다.'));
    const module = await import('./main'), before = editor!.getJSON();
    const creating = module.runStartupAction('new-docx');
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click();
    await creating;
    expect(editor!.getJSON()).toEqual(before);
    expect(editor!.can().undo()).toBe(true);
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    if (outcome === 'failure') expect(element('#toast').textContent).toContain('디스크에 쓸 수 없습니다.');
  });

  it('전환 전 저장을 기다리는 동안 추가 입력이 생기면 새 문서로 넘어가지 않는다', async () => {
    await boot();
    editor!.commands.insertContent('먼저 저장할 내용');
    let finish!: (value: unknown) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const creating = (await import('./main')).runStartupAction('new-docx');
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click();
    await vi.waitFor(() => expect(saves()).toHaveLength(1));
    editor!.commands.insertContent(' 추가 입력');
    finish({ path: '/documents/저장한.docx', name: '저장한.docx' });
    await creating;
    expect(editor!.getText()).toContain('추가 입력');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#save-state').title).toBe('/documents/저장한.docx');
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[0].bytes))).content)).not.toContain('추가 입력');
  });

  it('종료 전에 저장이 성공한 경우에만 복구 사본을 지우고 창을 닫는다', async () => {
    await boot(); editor!.commands.insertContent('종료 전에 저장');
    const preventDefault = vi.fn(), closing = mocks.window.onCloseRequested.mock.calls.at(-1)![0]({ preventDefault });
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    expect(preventDefault).toHaveBeenCalledOnce();
    element<HTMLButtonElement>('#confirm-save').click();
    await closing;
    expect(saves()).toHaveLength(1);
    expect(mocks.clearDraft).toHaveBeenCalledOnce();
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
    expect(mocks.clearDraft.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.invoke.mock.invocationCallOrder.at(-1)!);
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[0].bytes))).content)).toContain('종료 전에 저장');
  });

  it.each(['quit','home','open','save','save-as','new-docx','download-copy','import-file'])('DOCX 이미지 삽입 중 %s 요청은 보류하고 완료 후 원본 그림을 저장한다',async action=>{
    await boot();const main=await import('./main'),{startupSession}=await import('./startup-session');
    startupSession.home=vi.fn();
    const {setLanguage}=await import('./ui-language');
    if(action==='save-as')setLanguage('en',false);
    const image=await delayDocxImage();
    if(action==='quit')await main.quitEditor();else await main.runStartupAction(action);
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(startupSession.home).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(mocks.invoke.mock.calls.some(([command])=>command==='open_document')).toBe(false);
    expect(saves()).toHaveLength(0);
    expect(element('#toast').textContent).toContain(action==='save-as'?'image':'이미지');
    setLanguage('ko',false);
    const native=mocks.nativeOpen.mock.calls[0][0] as {busy:()=>boolean};
    expect(main.editorIsBusy()).toBe(true);expect(native.busy()).toBe(true);
    expect(await image.finish()).toBe(1);
    expect(main.editorIsBusy()).toBe(false);expect(native.busy()).toBe(false);
    await main.runStartupAction('save');
    const zip=await JSZip.loadAsync(new Uint8Array(saves()[0].bytes));
    const media=zip.file(/^word\/media\/.*\.png$/);
    expect(media).toHaveLength(1);expect(await media[0].async('uint8array')).toEqual(image.png);
    await main.quitEditor();expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });

  it('DOCX 이미지 디코딩 실패 후 다른 문서를 정상적으로 열고 닫는다',async()=>{
    await boot();const main=await import('./main'),image=await delayDocxImage();
    expect(window.dispatchEvent(new Event('beforeunload',{cancelable:true}))).toBe(false);
    const next={bytes:template,name:'다음.docx',path:'/documents/다음.docx'};
    await main.openStartupDocument(next);
    expect(editor!.getText()).toBe('');
    expect(await image.finish('error')).toBe(0);
    expect(main.editorIsBusy()).toBe(false);
    expect(window.dispatchEvent(new Event('beforeunload',{cancelable:true}))).toBe(true);
    await main.openStartupDocument(next);expect(editor!.getText()).toBe('일반 문서');
    await main.quitEditor();expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });

  it('DOCX 이미지 삽입을 취소한 뒤 새로 입력한 본문을 저장하고 닫는다',async()=>{
    await boot();const main=await import('./main');
    editor!.commands.insertContent('선택');editor!.commands.setTextSelection({from:1,to:3});
    const image=await delayDocxImage();
    expect(main.editorIsBusy()).toBe(true);
    editor!.commands.insertContent('새 내용');expect(await image.pending).toBe(0);
    expect(main.editorIsBusy()).toBe(false);
    await main.runStartupAction('save');
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[0].bytes))).content)).toContain('새 내용');
    await main.quitEditor();expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });

  it.each(['저장','복구 정리'])('DOCX 이미지 삽입이 종료 전 %s 도중 시작돼도 창을 유지한다',async phase=>{
    await boot();const main=await import('./main');
    let finish!:()=>void;
    if(phase==='저장'){
      editor!.commands.insertContent('먼저 저장');
      const complete=delayNativeSave();finish=()=>complete({name:'초안.docx',path:'/documents/초안.docx'});
    }else mocks.clearDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const closing=main.quitEditor();
    if(phase==='저장'){
      await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
      element('#confirm-save').click();await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    }else await vi.waitFor(()=>expect(mocks.clearDraft).toHaveBeenCalledOnce());
    const image=await delayDocxImage();finish();await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(await image.finish()).toBe(1);
    expect(element('#save-state').textContent).toBe('수정됨');
    const retry=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await retry;
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
    const zip=await JSZip.loadAsync(new Uint8Array(saves().at(-1)!.bytes));
    expect(zip.file(/^word\/media\/.*\.png$/)).toHaveLength(1);
  });

  it.each(['yes','save'])('DOCX 이미지 삽입이 닫기 확인 중 시작되면 기존 %s 승인을 보류한다',async choice=>{
    await boot();const main=await import('./main');
    editor!.commands.insertContent('기존 본문');
    const closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    const image=await delayDocxImage();element('#confirm-'+choice).click();await closing;
    expect(saves()).toHaveLength(0);
    expect(mocks.window.destroy).not.toHaveBeenCalled();expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(await image.finish()).toBe(1);expect(editor!.getText()).toContain('기존 본문');
  });

  it('종료 전 DOCX 저장 중 열린 메모의 입력을 보존하고 적용 뒤 다시 저장한다',async()=>{
    await boot();const main=await import('./main');
    editor!.commands.insertContent('메모를 붙일 본문');
    editor!.commands.setTextSelection({from:1,to:3});
    element('[data-tab="review"]').click();
    const finish=delayNativeSave(),closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();
    await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    element('[data-advanced="comment"]').click();
    const memo=element<HTMLTextAreaElement>('.advanced-dialog[open] textarea');
    memo.value='저장 중에 작성한 메모';memo.dispatchEvent(new Event('input',{bubbles:true}));
    finish({name:'검토.docx',path:'/documents/검토.docx'});
    await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(element<HTMLTextAreaElement>('.advanced-dialog[open] textarea').value).toBe('저장 중에 작성한 메모');
    element('.advanced-dialog .primary').click();
    expect(element('#save-state').textContent).toBe('수정됨');
    const retry=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await retry;
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
    const zip=await JSZip.loadAsync(new Uint8Array(saves()[1].bytes));
    expect(await zip.file('word/comments.xml')!.async('string')).toContain('저장 중에 작성한 메모');
  });

  it('복구 사본 정리 중 뒤늦게 열린 보조창도 종료 전에 다시 확인한다',async()=>{
    await boot();const main=await import('./main');
    let finish!:()=>void;
    mocks.clearDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const closing=main.quitEditor();
    await vi.waitFor(()=>expect(mocks.clearDraft).toHaveBeenCalledOnce());
    const dialog=document.createElement('dialog');document.body.append(dialog);dialog.showModal();
    finish();await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    expect(element('#app').inert).toBe(false);
    dialog.close();await main.quitEditor();
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });

  it.each(['저장 완료','뒤늦은 편집','새 리비전'] as const)('HWPX가 저장됨으로 바뀐 직후 종료 요청을 한 번만 처리한다 (%s)', async phase=>{
    await boot();
    const main=await import('./main');
    await main.openStartupDocument({bytes:new Uint8Array([1,2,3]),name:'작업.hwpx',path:'/documents/작업.hwpx'});
    const state={...mocks.hwpState,revision:1,canUndo:true};
    mocks.hwpCallback!({...state,dirty:true});
    let finish!:()=>void;
    mocks.hwpNotifySaved.mockImplementationOnce(async()=>{mocks.hwpCallback!(state);return true;});
    // The title has lost its asterisk, but the recovery store is still writing.
    mocks.saveDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const saving=main.runStartupAction('save');
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    expect(element('#save-state').textContent).toBe('저장 중…');
    expect(document.title).not.toContain('*');
    mocks.hwpShortcut!('close');
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    if(phase==='뒤늦은 편집')mocks.hwpCallback!({...state,dirty:true});
    if(phase==='새 리비전')mocks.hwpCallback!({...state,revision:2});
    finish();await saving;
    if(phase==='저장 완료'){
      await vi.waitFor(()=>expect(mocks.window.destroy).toHaveBeenCalledOnce());
    }else{
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.window.destroy).not.toHaveBeenCalled();
      expect(mocks.clearDraft).not.toHaveBeenCalled();
      expect(element('#app').inert).not.toBe(true);
    }
  });

  it('HWP 종료 대기 중 최초 확인 직후 같은 revision의 수정이 도착하면 삭제 전에 멈춘다',async()=>{
    await boot();
    const main=await import('./main');
    await main.openStartupDocument({bytes:new Uint8Array([1,2,3]),name:'작업.hwp',path:'/documents/작업.hwp'});
    const state={...mocks.hwpState,revision:1,canUndo:true};
    mocks.hwpCallback!(state);
    const closing=main.quitEditor();
    // The host has just accepted a clean document and has not yet locked it.
    mocks.hwpCallback!({...state,dirty:true});
    await closing;
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#app').inert).toBe(false);
    // A fresh, explicit discard with no further changes still closes normally.
    const retry=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-yes').click();
    await vi.waitFor(()=>expect(mocks.window.destroy).toHaveBeenCalledOnce());
    await retry;
    expect(mocks.clearDraft).toHaveBeenCalledOnce();
  });

  it('HWP 종료 대기 중 같은 revision으로 수정 상태가 뒤늦게 도착하면 복구 사본을 되살린다',async()=>{
    await boot();
    const main=await import('./main');
    await main.openStartupDocument({bytes:new Uint8Array([1,2,3]),name:'작업.hwp',path:'/documents/작업.hwp'});
    const state={...mocks.hwpState,revision:1,canUndo:true};
    mocks.hwpCallback!(state);
    let finish!:()=>void;
    mocks.clearDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const closing=main.quitEditor();
    await vi.waitFor(()=>expect(mocks.clearDraft).toHaveBeenCalledOnce());
    mocks.hwpCallback!({...state,dirty:true});
    finish();await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(element('#app').inert).toBe(false);
    expect(element('#save-state').textContent).toBe('수정됨');
    await vi.waitFor(()=>expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({
      id:mocks.clearDraft.mock.calls[0][0],format:'hwp',dirty:true,hwpBytes:new Uint8Array([1,2,3,4]),
    })));
  });

  it.each(['xlsx','pptx'] as const)('%s 종료 대기 중 추가 편집이 확정되면 닫지 않고 최신 바이트를 복원한다',async format=>{
    await boot();
    const main=await import('./main');
    await main.openStartupDocument({bytes:new Uint8Array([80,75,1]),name:`작업.${format}`,path:`/documents/작업.${format}`});
    const state=format==='xlsx'?mocks.sheetState:mocks.pptxState;
    const publish=format==='xlsx'?mocks.sheetCallback!:mocks.pptxCallback!;
    publish({...state,dirty:true,revision:state.revision+1});
    let finish!:()=>void;
    mocks.clearDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-yes').click();
    await vi.waitFor(()=>expect(mocks.clearDraft).toHaveBeenCalledOnce());
    const bytes=new Uint8Array([80,75,2,3,4]),revision=state.revision+2;
    (format==='xlsx'?mocks.sheetExport:mocks.pptxExport).mockResolvedValueOnce({bytes,revision});
    publish({...state,dirty:true,revision});
    finish();await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(element('#app').inert).toBe(false);
    expect(element('#save-state').textContent).toBe('수정됨');
    await vi.waitFor(()=>expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({
      id:mocks.clearDraft.mock.calls[0][0],format,dirty:true,[format==='xlsx'?'spreadsheetBytes':'pptxBytes']:bytes,
    })));
  });

  it('DOCX 종료 확인 중 새 편집이 도착하면 처음 표시된 변경 버리기를 적용하지 않는다',async()=>{
    await boot();
    editor!.commands.insertContent('먼저 입력한 내용');
    const closing=(await import('./main')).quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    editor!.commands.insertContent(' 추가 입력');
    element<HTMLButtonElement>('#confirm-yes').click();
    await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(editor!.getText()).toBe('먼저 입력한 내용 추가 입력');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#toast').textContent).toContain('확인하는 동안 문서가 바뀌었습니다');
  });

  it('Studio 종료 승인 뒤 다른 탭이 바뀌면 복구 사본 삭제를 마쳐도 창을 유지한다',async()=>{
    await boot();
    const main=await import('./main');
    editor!.commands.insertContent('종료 취소 후 남아야 할 작업');
    let valid=true,finish!:()=>void;
    const approved=vi.fn(()=>valid);
    mocks.clearDraft.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const closing=main.quitEditor(approved);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-yes').click();
    await vi.waitFor(()=>expect(mocks.clearDraft).toHaveBeenCalledOnce());
    expect(approved).toHaveReturnedWith(true);
    valid=false;
    finish();await closing;
    expect(approved).toHaveLastReturnedWith(false);
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(main.editorIsBusy()).toBe(false);
    expect(element('#app').inert).toBe(false);
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#toast').textContent).toContain('열어 둔 작업이 바뀌었습니다');
    await vi.waitFor(()=>expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({
      id:mocks.clearDraft.mock.calls[0][0],format:'docx',dirty:true,content:editor!.getJSON(),
    })));
  });

  it('수정 표시가 없는 문서도 저장 중에는 네이티브 창 종료를 막는다', async () => {
    await boot();
    let finish!: (value: unknown) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    shortcut('s'); await vi.waitFor(() => expect(saves()).toHaveLength(1));
    const preventDefault = vi.fn();
    await mocks.window.onCloseRequested.mock.calls.at(-1)![0]({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    finish({ path: '/documents/빈.docx', name: '빈.docx' });
    await saved(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
  });

  it('원본 개체가 있는 Excel의 사본 저장을 취소하면 전환도 취소하고 저장 버튼을 일반 확인창에서 숨긴다', async () => {
    await boot(); mocks.sheetLoad.mockResolvedValueOnce({ ...mocks.sheetState, requiresCopy: true });
    const module = await import('./main');
    await module.openStartupDocument({ bytes: new Uint8Array([80, 75, 1]), name: '개체.xlsx', path: '/documents/개체.xlsx' });
    mocks.sheetCallback!({ ...mocks.sheetState, requiresCopy: true, revision: mocks.sheetState.revision + 1, dirty: true });
    const creating = module.runStartupAction('new-docx');
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click();
    await vi.waitFor(() => expect(element('#confirm-yes').textContent).toBe('사본 저장'));
    expect(element('#confirm-save').hidden).toBe(true);
    expect(element('#confirm-yes').classList.contains('primary')).toBe(true);
    element<HTMLButtonElement>('#confirm-no').click();
    await creating;
    expect(saves()).toHaveLength(0);
    expect(element('#window-title').textContent).toBe('개체 * - Folio');
    expect(element('#save-state').textContent).toBe('수정됨');
  });

  it('종료 전 저장창을 취소하면 창과 복구 사본을 유지하고 다시 저장할 수 있다', async () => {
    await boot(); editor!.commands.insertContent('종료 취소 후 계속 작업');
    mocks.invoke.mockResolvedValueOnce(null);
    const close = mocks.window.onCloseRequested.mock.calls.at(-1)![0];
    const closing = close({ preventDefault: vi.fn() });
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click(); await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(editor!.getText()).toBe('종료 취소 후 계속 작업');
    editor!.commands.insertContent(' 추가');
    shortcut('s'); await saved(2);
    expect(JSON.stringify((await importDocx(new Uint8Array(saves()[1].bytes))).content)).toContain('추가');
  });

  it('브라우저에서 전환 전 사본 다운로드만 한 경우 현재 문서와 수정 상태를 유지한다', async () => {
    mocks.native = false; await boot(); vi.stubGlobal('showSaveFilePicker', undefined);
    shim(URL, 'createObjectURL', () => 'blob:transition-copy'); shim(URL, 'revokeObjectURL', () => {});
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    editor!.commands.insertContent('다운로드 후에도 유지');
    const creating = (await import('./main')).runStartupAction('new-docx');
    await vi.waitFor(() => expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-save').click(); await creating;
    expect(download).toHaveBeenCalledOnce();
    expect(editor!.getText()).toBe('다운로드 후에도 유지');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(saves()).toHaveLength(0);
  });

  it('본문을 선택한 채 다른 이름으로 저장해도 편집기의 취소선 단축키가 실행되지 않는다', async () => {
    await boot();
    editor!.commands.setContent('<p>서식이 바뀌면 안 되는 본문</p>');
    editor!.commands.selectAll();
    const before=editor!.getJSON();
    const key=new KeyboardEvent('keydown',{key:'S',code:'KeyS',keyCode:83,metaKey:true,shiftKey:true,bubbles:true,cancelable:true});
    editor!.view.dom.dispatchEvent(key);
    const request=await saved(1);
    expect(key.defaultPrevented).toBe(true);
    expect(editor!.getJSON()).toEqual(before);
    const reopened=await importDocx(new Uint8Array(request.bytes));
    expect(JSON.stringify(reopened.content)).not.toContain('"type":"strike"');
    expect(request.path).toBeNull();
  });
  it('기존 편집기로 DOCX를 열 때 마지막 구역의 첫 페이지·쪽 번호 설정도 불러온다', async () => {
    await boot();
    const sectionXml='<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:titlePg/><w:pgNumType w:start="7"/></w:sectPr>';
    const bytes=await exportDocx({type:'doc',attrs:{sectionXml},content:[{type:'paragraph',content:[{type:'text',text:'마지막 구역'}]}]});
    const imported=await importDocx(bytes),module=await import('./main');
    await module.openStartupDocument({bytes,name:'마지막 구역.docx',path:'/documents/마지막 구역.docx'});
    expect(editor!.state.doc.attrs.sectionXml).toBe(imported.content.attrs!.sectionXml);
    expect(editor!.state.doc.attrs.sectionXml).toContain('titlePg');
    expect(editor!.state.doc.attrs.sectionXml).toContain('start="7"');
  });
  const sectionPage={width:240,height:180,marginTop:0,marginBottom:15,marginLeft:12,marginRight:18};
  async function openMixedSections(){
    const sectionXml='<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:bottom="1134" w:left="1134" w:right="1134"/><w:cols w:num="1"/></w:sectPr>';
    const bytes=await exportDocx({type:'doc',content:[
      {type:'paragraph',content:[{type:'text',text:'첫 구역'}]},
      {type:'sectionBreak',attrs:{xml:sectionXml}},
      {type:'paragraph',content:[{type:'text',text:'둘째 구역'}]},
      {type:'table',content:[{type:'tableRow',content:[{type:'tableCell',content:[{type:'paragraph',content:[{type:'text',text:'표 내용'}]}]},{type:'tableCell',content:[{type:'paragraph'}]}]}]},
    ]},{page:sectionPage});
    const module=await import('./main');
    await module.openStartupDocument({bytes,name:'혼합 구역.docx',path:'/documents/혼합 구역.docx'});
    let second=0,table=0,separator=0;
    editor!.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&node.textContent==='둘째 구역')second=pos+1;if(node.type.name==='table')table=pos;if(node.type.name==='sectionBreak')separator=pos;});
    return {second,table,separator};
  }
  function changePageField(selector:string,value:string){const input=element<HTMLInputElement|HTMLSelectElement>(selector);input.value=value;input.dispatchEvent(new Event('change',{bubbles:true}));}
  it('혼합 구역의 커서 이동은 용지 표시만 바꾸고 첫 구역 편집·실행 취소는 마지막 구역을 보존한다',async()=>{
    await boot();const {second,separator}=await openMixedSections();const before=editor!.getJSON();
    editor!.commands.setTextSelection(second);
    expect(element<HTMLSelectElement>('#paper').value).toBe('custom');
    expect(element<HTMLSelectElement>('#orientation').value).toBe('landscape');
    expect(element<HTMLInputElement>('#margin-top').value).toBe('0');
    expect(parseFloat(element('.ruler').style.width)).toBeCloseTo(240,1);
    editor!.commands.setNodeSelection(separator);
    expect(element<HTMLSelectElement>('#paper').value).toBe('a4');
    expect(element('#page-setting-scope').textContent).toContain('구역 1');
    changePageField('#paper','custom');expect(element<HTMLSelectElement>('#paper').value).toBe('a4');
    expect(editor!.getJSON()).toEqual(before);expect(element('#save-state').textContent).toBe('저장됨');
    changePageField('#orientation','landscape');
    expect(element<HTMLSelectElement>('#orientation').value).toBe('landscape');
    editor!.commands.undo();expect(element<HTMLSelectElement>('#orientation').value).toBe('portrait');
    editor!.commands.redo();expect(element<HTMLSelectElement>('#orientation').value).toBe('landscape');
    shortcut('s');const reopened=await importDocx(new Uint8Array((await saved(1)).bytes));
    expect(reopened.page.width).toBeCloseTo(240,1);expect(reopened.page.height).toBeCloseTo(180,1);
    const changed=reopened.content.content!.find(node=>node.type==='sectionBreak')!;
    expect(String(changed.attrs!.xml)).toContain('landscape');expect(String(changed.attrs!.xml)).toContain('cols');
  });
  it('마지막 구역의 여백 변경은 사용자 지정 크기·복구를 보존하고 실행 취소된다',async()=>{
    await boot();const {second}=await openMixedSections();editor!.commands.setTextSelection(second);
    changePageField('#margin-left','25');
    expect(element<HTMLSelectElement>('#paper').value).toBe('custom');
    expect(element<HTMLInputElement>('#margin-top').value).toBe('0');
    expect(editor!.state.doc.attrs.sectionPage).toMatchObject({width:expect.any(Number),height:expect.any(Number),marginLeft:25});
    mocks.saveDraft.mockClear();await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({content:expect.objectContaining({attrs:expect.objectContaining({sectionPage:expect.objectContaining({marginLeft:25})})})}));
    editor!.commands.undo();expect(Number(element<HTMLInputElement>('#margin-left').value)).toBeCloseTo(12,1);
    editor!.commands.redo();shortcut('s');const reopened=await importDocx(new Uint8Array((await saved(1)).bytes));
    expect(reopened.page.width).toBeCloseTo(240,1);expect(reopened.page.height).toBeCloseTo(180,1);expect(reopened.page.marginLeft).toBeCloseTo(25,1);
    expect(reopened.content.content!.find(node=>node.type==='sectionBreak')!.attrs!.xml).not.toContain('landscape');
  });
  it('표 본문 맞춤은 커서가 있는 구역의 실제 본문 폭을 사용한다',async()=>{
    await boot();const {table}=await openMixedSections();editor!.commands.setTextSelection(table+4);
    element('.tiptap td').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    const fit=Array.from(document.querySelectorAll<HTMLButtonElement>('.editor-context-menu button')).find(button=>button.textContent==='표 너비를 본문에 맞춤');
    expect(fit).toBeDefined();fit!.click();
    expect(editor!.state.doc.nodeAt(table)!.attrs.width).toBe(Math.round((240-12-18)*96/25.4));
  });

  it.each(['tsv','csv'])('빈 %s를 시트로 열고 새 XLSX 경로에 저장한다',async extension=>{
    await boot();const module=await import('./main');
    await module.openStartupDocument({bytes:new Uint8Array(),name:`빈 시트.${extension}`,path:`/documents/빈 시트.${extension}`});
    expect(mocks.sheetLoad).toHaveBeenCalledWith(new Uint8Array(),`빈 시트.${extension}`);
    expect(element('#page-caption').textContent).toBe('빈 시트.xlsx · XLSX');
    shortcut('s');expect(await saved(1)).toMatchObject({path:null,suggestedName:'빈 시트.xlsx'});
  });
  it('PDF는 별도 편집기로 열고 원래 PDF 경로에 저장한다',async()=>{
    await boot();const module=await import('./main');const bytes=new Uint8Array([37,80,68,70,45]);
    await module.openStartupDocument({bytes,name:'검토.pdf',path:'/documents/검토.pdf'});
    expect(mocks.pdfLoad).toHaveBeenCalledWith(bytes,'검토.pdf');expect(element('.window').classList.contains('pdf-mode')).toBe(true);
    expect(element('#pdf-host').hidden).toBe(false);expect(element('#word-count').textContent).toBe('1 / 2쪽');
    mocks.pdfCallback!({...mocks.pdfState,dirty:true,revision:2,canUndo:true});
    shortcut('s');const result=await saved(1);expect(result.path).toBe('/documents/검토.pdf');expect(result.bytes).toEqual([37,80,68,70,45,49]);
    expect(mocks.pdfNotifySaved).toHaveBeenCalledWith(2,'검토.pdf');
    await module.runStartupAction('new-docx');expect(element('#pdf-host').hidden).toBe(true);expect(element('.window').classList.contains('pdf-mode')).toBe(false);
  });
  it('PDF 작업은 숨겨진 DOCX에 적용되지 않고 인쇄도 PDF bytes를 전달한다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pdf',path:'/documents/문서.pdf'});
    const before=editor!.getJSON();await module.runStartupAction('table');await module.runStartupAction('ai-generate');
    expect(editor!.getJSON()).toEqual(before);expect(mocks.aiPlan).not.toHaveBeenCalled();
    shortcut('z');await vi.waitFor(()=>expect(mocks.pdfCommand).toHaveBeenCalledWith('undo'));
    shortcut('z',true);await vi.waitFor(()=>expect(mocks.pdfCommand).toHaveBeenCalledWith('redo'));
    shortcut('f');await vi.waitFor(()=>expect(mocks.pdfCommand).toHaveBeenCalledWith('search'));
    expect(document.querySelector<HTMLDialogElement>('#search-dialog')!.open).toBe(false);
    const input=document.createElement('input');element('#pdf-host').append(input);mocks.pdfCommand.mockClear();
    const undo=new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true});input.dispatchEvent(undo);
    expect(undo.defaultPrevented).toBe(false);expect(mocks.pdfCommand).not.toHaveBeenCalled();input.remove();
    shortcut('p');await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('print_pdf_document',{bytes:[37,80,68,70,45,49],title:'문서.pdf'}));
    expect(mocks.invoke.mock.calls.some(([command])=>command==='print_document')).toBe(false);
  });
  it('PDF 저장 중 새 변경은 수정 상태와 복구 사본에 남긴다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pdf',path:'/documents/문서.pdf'});
    mocks.pdfCallback!({...mocks.pdfState,dirty:true,revision:2});
    let finish!:(value:unknown)=>void;
    mocks.invoke.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    shortcut('s');await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    mocks.pdfCallback!({...mocks.pdfState,dirty:true,revision:3});mocks.pdfNotifySaved.mockResolvedValueOnce(false);
    mocks.pdfExport.mockResolvedValue({bytes:new Uint8Array([37,80,68,70,45,50]),revision:3});
    finish({name:'문서.pdf',path:'/documents/문서.pdf'});
    await vi.waitFor(()=>expect(element('#save-state').textContent).toBe('수정됨'));
    await vi.waitFor(()=>expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'pdf',dirty:true,pdfBytes:new Uint8Array([37,80,68,70,45,50])})));
  });
  it('종료 전 PDF 저장 중 실행 취소가 이전 저장 상태로 돌아가도 새 저장본과 다른 편집을 지킨다',async()=>{
    await boot();const main=await import('./main'),name='원본.pdf',path='/documents/원본.pdf';
    const original=new Uint8Array([37,80,68,70,45,48]);
    await main.openStartupDocument({bytes:original,name,path});
    mocks.pdfCallback!({...mocks.pdfState,dirty:true,revision:2});
    const finish=delayNativeSave(),closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    mocks.pdfCallback!({...mocks.pdfState,dirty:false,revision:3});
    mocks.pdfExport.mockResolvedValue({bytes:original,revision:3});
    mocks.pdfNotifySaved.mockResolvedValueOnce(false);
    finish({name,path});await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({format:'pdf',dirty:true,pdfBytes:original}));
    const retry=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await retry;
    expect(saves()[1].bytes).toEqual(Array.from(original));
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });
  it('PDF 입력 중 복구를 보류하고 조합이 끝난 다음 내용을 보관한다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pdf',path:null});
    mocks.saveDraft.mockClear();mocks.pdfCallback!({...mocks.pdfState,dirty:true,revision:2});mocks.pdfExport.mockResolvedValueOnce(null);
    await vi.advanceTimersByTimeAsync(1500);expect(mocks.pdfExport).toHaveBeenCalledWith({recovery:true});expect(mocks.saveDraft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'pdf',dirty:true,pdfBytes:expect.any(Uint8Array)}));
  });
  it('잘못된 PDF 열기는 현재 문서를 그대로 유지한다',async()=>{
    await boot();const module=await import('./main');const before=editor!.getJSON();mocks.pdfLoad.mockRejectedValueOnce(new Error('손상된 PDF'));
    await expect(module.openStartupDocument({bytes:new Uint8Array([1]),name:'손상.pdf',path:null})).rejects.toThrow('손상된 PDF');
    expect(editor!.getJSON()).toEqual(before);expect(element('.window').classList.contains('pdf-mode')).toBe(false);expect(element('#pdf-host').hidden).toBe(true);
  });
  it('PPTX는 별도 편집기로 열고 원래 PPTX 경로에 저장한다',async()=>{
    await boot();const module=await import('./main');const bytes=new Uint8Array([37,80,68,70,45]);
    await module.openStartupDocument({bytes,name:'검토.pptx',path:'/documents/검토.pptx'});
    expect(mocks.pptxLoad).toHaveBeenCalledWith(bytes,'검토.pptx');expect(element('.window').classList.contains('pptx-mode')).toBe(true);
    expect(element('#pptx-host').hidden).toBe(false);expect(element('#word-count').textContent).toBe('1 / 2장');
    mocks.pptxCallback!({...mocks.pptxState,dirty:true,revision:2,canUndo:true});
    shortcut('s');const result=await saved(1);expect(result.path).toBe('/documents/검토.pptx');expect(result.bytes).toEqual([37,80,68,70,45,49]);
    expect(mocks.pptxNotifySaved).toHaveBeenCalledWith(2,'검토.pptx');
    await module.runStartupAction('new-docx');expect(element('#pptx-host').hidden).toBe(true);expect(element('.window').classList.contains('pptx-mode')).toBe(false);
  });
  it('PPTX 작업은 숨겨진 DOCX에 적용되지 않고 서식과 AI가 문서를 바꾸지 않는다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pptx',path:'/documents/문서.pptx'});
    const before=editor!.getJSON();await module.runStartupAction('table');await module.runStartupAction('ai-generate');
    expect(editor!.getJSON()).toEqual(before);expect(mocks.aiPlan).not.toHaveBeenCalled();
    shortcut('z');await vi.waitFor(()=>expect(mocks.pptxCommand).toHaveBeenCalledWith('undo'));
    shortcut('z',true);await vi.waitFor(()=>expect(mocks.pptxCommand).toHaveBeenCalledWith('redo'));

  });
  it.each(['ppt','odp'] as const)('%s 원본은 PPTX 사본으로 열고 저장 경로와 복구 상태를 분리한다',async format=>{
    await boot();const module=await import('./main');const original=new Uint8Array([1,2,3]),converted=new Uint8Array([80,75,3,4,6]);
    mocks.invoke.mockResolvedValueOnce(Array.from(converted));
    await module.openStartupDocument({bytes:original,name:`발표.${format}`,path:`/documents/발표.${format}`});
    expect(mocks.invoke).toHaveBeenCalledWith('convert_presentation_import',{bytes:Array.from(original),format});
    expect(mocks.pptxLoad).toHaveBeenCalledWith(converted,'발표.pptx');
    expect(element('#page-caption').textContent).toBe('발표.pptx · PPTX');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#save-state').title).toBe('아직 저장 위치를 지정하지 않았습니다.');
    expect(element('#status-message').textContent).toContain('포함 데이터');
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'pptx',dirty:true,name:'발표.pptx',pptxBytes:expect.any(Uint8Array)}));
    shortcut('s');expect(await saved(1)).toMatchObject({path:null,suggestedName:'발표.pptx'});
    shortcut('s');expect((await saved(2)).path).toBe('/documents/선택한 문서 1.pptx');
    expect(saves().every(request=>!request.path?.endsWith(`.${format}`))).toBe(true);
  });
  it('프레젠테이션 변환 실패 시 현재 문서를 유지한다',async()=>{
    await boot();const module=await import('./main');const before=editor!.getJSON();
    mocks.invoke.mockRejectedValueOnce(new Error('LibreOffice를 설치한 뒤 다시 열어 주세요.'));
    await expect(module.openStartupDocument({bytes:new Uint8Array([1]),name:'원본.ppt',path:'/documents/원본.ppt'})).rejects.toThrow('LibreOffice');
    expect(editor!.getJSON()).toEqual(before);expect(mocks.pptxLoad).not.toHaveBeenCalled();expect(element('#pptx-host').hidden).toBe(true);
  });
  it.each(['ppt','doc'])('긴 %s 변환 실패 후 기존 변경의 자동 복구를 다시 예약한다',async format=>{
    await boot();const module=await import('./main');
    editor!.commands.insertContentAt(1,'변환 실패 전 보관할 변경');
    let fail!:(reason:Error)=>void;
    mocks.invoke.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
    const opening=module.openStartupDocument({bytes:new Uint8Array([1]),name:`원본.${format}`,path:`/documents/원본.${format}`});
    const rejected=expect(opening).rejects.toThrow('변환 실패');
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-yes').click();
    await vi.waitFor(()=>expect(fail).toBeTypeOf('function'));
    await vi.advanceTimersByTimeAsync(2000);expect(mocks.saveDraft).not.toHaveBeenCalled();
    fail(new Error('변환 실패'));await rejected;
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'docx',dirty:true}));
    expect(JSON.stringify(mocks.saveDraft.mock.calls.at(-1))).toContain('변환 실패 전 보관할 변경');
  });
  it('브라우저에서 PPT·ODP를 열면 필요한 데스크톱 환경을 안내하고 원본을 유지한다',async()=>{
    mocks.native=false;await boot();const module=await import('./main');const before=editor!.getJSON();
    await expect(module.openStartupDocument({bytes:new Uint8Array([1]),name:'원본.odp',path:null})).rejects.toThrow('LibreOffice가 설치된 macOS');
    expect(mocks.invoke).not.toHaveBeenCalledWith('convert_presentation_import',expect.anything());
    expect(editor!.getJSON()).toEqual(before);expect(mocks.pptxLoad).not.toHaveBeenCalled();
  });
  it('PPTX 저장 중 새 변경은 수정 상태와 복구 사본에 남긴다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pptx',path:'/documents/문서.pptx'});
    mocks.pptxCallback!({...mocks.pptxState,dirty:true,revision:2});
    let finish!:(value:unknown)=>void;
    mocks.invoke.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    shortcut('s');await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    mocks.pptxCallback!({...mocks.pptxState,dirty:true,revision:3});mocks.pptxNotifySaved.mockResolvedValueOnce(false);
    mocks.pptxExport.mockResolvedValue({bytes:new Uint8Array([37,80,68,70,45,50]),revision:3});
    finish({name:'문서.pptx',path:'/documents/문서.pptx'});
    await vi.waitFor(()=>expect(element('#save-state').textContent).toBe('수정됨'));
    await vi.waitFor(()=>expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'pptx',dirty:true,pptxBytes:new Uint8Array([37,80,68,70,45,50])})));
  });
  it('PPTX 입력 중 복구를 보류하고 조합이 끝난 다음 내용을 보관한다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'문서.pptx',path:null});
    mocks.saveDraft.mockClear();mocks.pptxCallback!({...mocks.pptxState,dirty:true,revision:2});mocks.pptxExport.mockResolvedValueOnce(null);
    await vi.advanceTimersByTimeAsync(1500);expect(mocks.pptxExport).toHaveBeenCalledWith({recovery:true});expect(mocks.saveDraft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'pptx',dirty:true,pptxBytes:expect.any(Uint8Array)}));
  });
  it('잘못된 PPTX 열기는 현재 문서를 그대로 유지한다',async()=>{
    await boot();const module=await import('./main');const before=editor!.getJSON();mocks.pptxLoad.mockRejectedValueOnce(new Error('손상된 PPTX'));
    await expect(module.openStartupDocument({bytes:new Uint8Array([1]),name:'손상.pptx',path:null})).rejects.toThrow('손상된 PPTX');
    expect(editor!.getJSON()).toEqual(before);expect(element('.window').classList.contains('pptx-mode')).toBe(false);expect(element('#pptx-host').hidden).toBe(true);
  });

  const pptxRecoveryDraft=():Draft=>({content:{type:'doc',content:[{type:'paragraph'}]},page:{width:210,height:297,marginTop:20,marginBottom:20,marginLeft:20,marginRight:20},name:'미저장 발표.pptx',time:Date.UTC(2026,9,28),dirty:true,format:'pptx',pptxBytes:new Uint8Array([80,75,3,4,7])});
  async function bootPptxRecovery(failed=true){
    const previous=pptxRecoveryDraft();mocks.loadDraft.mockResolvedValueOnce(previous);
    (await import('./startup-session')).startupSession.recoveryId='current';
    if(failed)mocks.pptxLoad.mockRejectedValueOnce(new Error('PPTX 복구 모듈을 불러오지 못했습니다.'));
    await boot();
    expect(mocks.loadDraft).toHaveBeenCalledWith('current');
    return {module:await import('./main'),previous};
  }

  it('복구 실패 뒤에는 별도 사본으로 자동 저장하고 원래 복구 슬롯을 덮어쓰지 않는다',async()=>{
    const {module,previous}=await bootPptxRecovery();
    expect(mocks.pptxLoad).toHaveBeenCalledWith(previous.pptxBytes,previous.name);
    expect(element('#status-message').textContent).toContain('사본은 그대로 보관');
    editor!.commands.insertContentAt(1,'복구 실패 후 입력');await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({dirty:true,id:expect.not.stringMatching(/^current$/)}));
    await module.runStartupAction('save');
    expect((await saved(1)).path).toBeNull();
    expect(mocks.saveDraft).not.toHaveBeenCalledWith(expect.objectContaining({id:'current'}));
    expect(mocks.clearDraft).not.toHaveBeenCalledWith('current');
  });

  it('복구 실패 사본을 폐기하지 않아도 다른 파일을 열 수 있다',async()=>{
    const {module}=await bootPptxRecovery();
    const incoming={bytes:new Uint8Array([80,75,3,4,8]),name:'다른 발표.pptx',path:'/documents/다른 발표.pptx'};
    await module.openStartupDocument(incoming);
    expect(mocks.pptxLoad).toHaveBeenCalledTimes(2);expect(element('#save-state').title).toBe(incoming.path);
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).not.toHaveBeenCalledWith(expect.objectContaining({id:'current'}));
    expect(mocks.clearDraft).not.toHaveBeenCalledWith('current');
  });

  it('복구 실패 후 네이티브 창 닫기는 새 문서의 복구 슬롯만 정리한다',async()=>{
    await bootPptxRecovery();
    await mocks.window.onCloseRequested.mock.calls[0][0]({preventDefault:vi.fn()});
    expect(mocks.clearDraft).not.toHaveBeenCalledWith('current');
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });

  it('성공한 PPTX 복구는 선택한 슬롯에서 자동 저장하고 원본을 덮어쓰지 않는다',async()=>{
    const {module,previous}=await bootPptxRecovery(false);
    expect(element('#save-state').textContent).toBe('수정됨');
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({id:'current',format:'pptx',dirty:true}));
    await module.runStartupAction('save');const result=await saved(1);
    expect(result.path).toBeNull();expect(result.suggestedName).toBe(previous.name);
  });

  it('새 작업은 다른 복구 내용을 자동으로 열지 않는다',async()=>{
    await boot();expect(mocks.loadDraft).not.toHaveBeenCalled();expect(mocks.clearDraft).not.toHaveBeenCalled();
  });

  it('시작 화면으로 돌아갈 때 취소하면 편집 내용을 보존하고 저장을 누르면 현재 문서만 닫는다',async()=>{
    const session=(await import('./startup-session')).startupSession;
    session.home=vi.fn();
    await boot();editor!.commands.insertContent('작업 유지');
    shortcut('w');await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-no').click();
    expect(session.home).not.toHaveBeenCalled();expect(editor!.getText()).toContain('작업 유지');
    const home=(await import('./main')).runStartupAction('home');
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await home;
    expect(saves()).toHaveLength(1);expect(session.home).toHaveBeenCalledOnce();
    expect(mocks.window.destroy).not.toHaveBeenCalled();
  });

  it('디스크 변경 시 취소하면 편집 상태를 유지하고 사본을 선택하면 새 파일 버전으로 계속 저장한다',async()=>{
    await boot();
    const module=await import('./main'),session=(await import('./startup-session')).startupSession;
    session.remember=vi.fn(async()=>{});
    await module.openStartupDocument({bytes:new TextEncoder().encode('기존'),name:'요약.md',path:'/업무/요약.md',version:'v1'});
    const input=element<HTMLTextAreaElement>('.md-source');input.value='작업 내용';input.dispatchEvent(new Event('input'));
    for(const answer of ['no','yes']){
      mocks.invoke.mockRejectedValueOnce('OFFICER_DOCUMENT_CHANGED');
      if(answer==='yes')mocks.invoke.mockResolvedValueOnce({path:'/업무/요약 (사본).md',name:'요약 (사본).md',version:'v2'});
      const saving=module.runStartupAction('save');
      await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
      expect(element('#confirm-text').textContent).toContain('다른 이름');
      expect(saves().at(-1)).toMatchObject({expectedVersion:'v1',path:'/업무/요약.md'});
      element('#confirm-'+answer).click();await saving;
      if(answer==='no'){
        expect(element('#save-state').textContent).toBe('수정됨');expect(input.value).toBe('작업 내용');
        expect(session.remember).toHaveBeenCalledTimes(1);
      }
    }
    expect(saves()[2]).toMatchObject({path:null,suggestedName:'요약 (사본).md'});
    expect(new TextDecoder().decode(new Uint8Array(saves()[2].bytes))).toBe('작업 내용');
    expect(session.remember).toHaveBeenLastCalledWith('/업무/요약 (사본).md');
    await module.runStartupAction('save');
    expect(saves()[3]).toMatchObject({expectedVersion:'v2',path:'/업무/요약 (사본).md'});
  });

  it('시작 화면에서 선택한 양식은 빈 문서로 되돌아가지 않고 이름과 내용을 함께 저장한다',async()=>{
    await boot();const module=await import('./main');
    await module.runStartupAction('new-template','minutes');
    expect(element('#window-title').textContent).toContain('회의록 *');
    await module.runStartupAction('undo');
    expect(editor!.getText()).toContain('결정 및 후속 작업');
    await module.runStartupAction('save');
    expect((await saved(1)).suggestedName).toBe('회의록.docx');
  });
  it('새 Markdown은 편집 모드로 시작한다',async()=>{
    await boot();await (await import('./main')).runStartupAction('new-md');
    expect(element('#markdown-host').dataset.view).toBe('edit');
    expect(document.activeElement).toBe(element('#markdown-host textarea'));
    element('.menubar [data-menu=edit]').click();
    expect(document.querySelector('#menu-popup [data-action=superscript]')).toBeNull();
    element('.menubar [data-menu=view]').click();element('#menu-popup [data-action=md-split]').click();
    expect(element('#markdown-host').dataset.view).toBe('split');
  });

  it('최근 문서 선택 취소와 저장 확인 취소 모두 원래 편집 내용을 지킨다',async()=>{
    await boot();
    editor!.commands.insertContent('작성 중인 내용');
    const item={path:'/a/작업.md',name:'작업.md',time:1000};
    mocks.invoke.mockResolvedValueOnce([item]).mockResolvedValueOnce([item]);
    shortcut('o',true);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('.recent-dialog').open).toBe(true));
    element('.recent-footer button').click();
    await vi.waitFor(()=>expect(document.querySelector('.recent-dialog')).toBeNull());
    expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    shortcut('o',true);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('.recent-dialog').open).toBe(true));
    element('.recent-dialog .startup-file-row button').click();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-no').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.invoke.mock.calls.some(([name])=>name==='open_recent_document')).toBe(false);
    expect(editor!.getText()).toContain('작성 중인 내용');
    expect(element('#save-state').textContent).toBe('수정됨');
  });

  it('Word 찾기에서 한글 조합 중 Enter를 무시하고 이전·다음 및 한 번에 바꾸기와 실행 취소를 지원한다',async()=>{
    await boot();
    editor!.commands.setContent('<p>인<strong>수</strong>인계</p><p>인수인계 문서</p>');
    editor!.commands.setTextSelection(1);
    shortcut('f');
    const field=element<HTMLInputElement>('#find-input');
    field.value='인수';field.dispatchEvent(new Event('input'));
    const enter=(shiftKey=false,isComposing=false)=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey,isComposing,bubbles:true,cancelable:true}));
    enter(false,true);
    expect(editor!.state.selection.empty).toBe(true);
    enter();
    expect(element('#find-status').textContent).toBe('1 / 2개');
    enter(true);
    expect(element('#find-status').textContent).toBe('2 / 2개');
    element<HTMLInputElement>('#replace-input').value='자료';
    click('replace-all');
    expect(editor!.getText().match(/자료인계/g)).toHaveLength(2);
    element<HTMLDialogElement>('#search-dialog').close();
    editor!.commands.undo();
    expect(editor!.getText().match(/인수인계/g)).toHaveLength(2);
    expect(element('.word-match-layer').childElementCount).toBe(0);
  });

  it('새 문서를 만들어도 Word의 선택 배율과 실제 쪽 배율이 일치한다',async()=>{
    await boot();
    const zoom=element<HTMLSelectElement>('#zoom');
    zoom.value='1.25';zoom.dispatchEvent(new Event('change'));
    await (await import('./main')).runStartupAction('new-docx');
    expect(zoom.value).toBe('1.25');
    expect(element('.document-wrap').style.getPropertyValue('--page-zoom')).toBe(zoom.value);
    expect(element('.ruler').style.zoom).toBe(zoom.value);
  });

  it('메뉴를 다시 누르거나 Escape를 누르면 닫히고 파일 메뉴에서 시작 화면으로 돌아간다',async()=>{
    const session=(await import('./startup-session')).startupSession;
    session.home=vi.fn();await boot();
    const file=element('.menubar [data-menu=file]');
    file.click();file.click();
    expect(element('#menu-popup').hidden).toBe(true);
    file.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    expect(document.activeElement).toBe(element('#menu-popup button'));
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    expect(document.activeElement).toBe(file);expect(file.getAttribute('aria-expanded')).toBe('false');
    file.click();element('#menu-popup [data-action=home]').click();
    await vi.waitFor(()=>expect(session.home).toHaveBeenCalledOnce());
  });

  it('PDF 삽입 메뉴의 사진, 그리기, 인감은 각각 해당 PDF 명령을 실행한다',async()=>{
    await boot();await (await import('./main')).openStartupDocument({bytes:new Uint8Array([37,80,68,70]),name:'열기.pdf',path:null});
    for(const [action,command] of [['image','image'],['pdf-ink','ink'],['pdf-stamps','stamps']]){
      element('.menubar [data-menu=insert]').click();element(`#menu-popup [data-action=${action}]`).click();
      expect(mocks.pdfCommand).toHaveBeenLastCalledWith(command);
    }
  });

  it('한글 자판의 파일 단축키는 조합이 끝난 뒤에만 적용한다',async()=>{
    await boot();
    const press=(isComposing:boolean)=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'ㄴ',code:'KeyS',metaKey:true,isComposing,bubbles:true,cancelable:true}));
    press(true);expect(saves()).toHaveLength(0);press(false);await saved(1);
  });

  it('내장 PPTX 편집기가 처리한 단축키는 전역 명령으로 중복 적용하지 않는다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'발표.pptx',path:null});
    const host=document.createElement('office-kit-pptx-editor');element('#pptx-host').append(host);
    const event=new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,composed:true,cancelable:true});
    host.dispatchEvent(event);await Promise.resolve();expect(mocks.pptxCommand).not.toHaveBeenCalled();
    shortcut('z');await vi.waitFor(()=>expect(mocks.pptxCommand).toHaveBeenCalledExactlyOnceWith('undo'));
  });
  it('텍스트 파일은 원문을 유지하고 편집 가능한 새 DOCX로 저장한다', async () => {
    await boot();
    const module=await import('./main');
    await module.openStartupDocument({bytes:new TextEncoder().encode('한글 첫 줄\n\n둘째 줄'),name:'업무.txt',path:'/documents/업무.txt'});
    expect(editor!.getText()).toContain('한글 첫 줄');
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#page-caption').textContent).toContain('업무.docx');
    shortcut('s');const result=await saved(1);
    expect(result.path).toBeNull();expect(result.suggestedName).toBe('업무.docx');
    const reopened=await importDocx(new Uint8Array(result.bytes));
    expect(JSON.stringify(reopened.content)).toContain('둘째 줄');
  });

  it('변환 실패가 현재 문서와 저장 경로를 바꾸지 않는다', async () => {
    await boot();click('open');
    await vi.waitFor(()=>expect(element('#page-caption').textContent).toContain('열었던 문서.docx'));
    const before=editor!.getJSON(),caption=element('#page-caption').textContent;
    const original=mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async(command,args)=>{if(command==='convert_document_import')throw new Error('변환 실패');return original(command,args);});
    const module=await import('./main');
    await expect(module.openStartupDocument({bytes:new Uint8Array([1,2,3]),name:'기존.doc',path:'/documents/기존.doc'})).rejects.toThrow('변환 실패');
    expect(editor!.getJSON()).toEqual(before);expect(element('#page-caption').textContent).toBe(caption);
    shortcut('s');expect((await saved(1)).path).toBe('/documents/열었던 문서.docx');
  });

  it.each(['doc','rtf','odt'])('%s 변환 결과와 실제 변환기 경고를 전달하고 새 DOCX에만 저장한다',async format=>{
    await boot();const module=await import('./main');
    const bytes=await exportDocx({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'변환한 한글 문서'}]}]});
    const warning='기본 변환기를 사용했습니다. 표·그림·머리말이 빠질 수 있으므로 원본과 비교해 주세요.';
    mocks.invoke.mockResolvedValueOnce({bytes:Array.from(bytes),warnings:[warning]});
    await module.openStartupDocument({bytes:new Uint8Array([1,2,3]),name:`업무.${format}`,path:`/documents/업무.${format}`});
    expect(mocks.invoke).toHaveBeenCalledWith('convert_document_import',{bytes:[1,2,3],format});
    expect(editor!.getText()).toContain('변환한 한글 문서');
    expect(element('#status-message').textContent).toContain(warning);
    expect(element('#save-state').textContent).toBe('수정됨');
    shortcut('s');expect(await saved(1)).toMatchObject({path:null,suggestedName:'업무.docx'});
  });

  it('브라우저 다운로드는 원본 저장 완료로 표시하거나 수정 상태를 지우지 않는다', async () => {
    mocks.native=false;await boot();vi.stubGlobal('showSaveFilePicker',undefined);
    shim(URL,'createObjectURL',()=> 'blob:copy');shim(URL,'revokeObjectURL',()=>{});
    const downloads=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    editor!.commands.insertContent('다운로드 사본의 내용');
    shortcut('s');await vi.waitFor(()=>expect(downloads).toHaveBeenCalledOnce());
    await vi.waitFor(()=>expect(element('#save-state').textContent).toBe('수정됨'));
    expect(element('#status-message').textContent).toContain('사본을 다운로드');
  });

  it('브라우저의 경고 있는 XLSX는 수정 전 저장도 원본 핸들 대신 사본 선택기를 사용한다', async () => {
    mocks.native=false;await boot();
    const originalWrite=vi.fn(),copyWrite=vi.fn(async()=>{}),close=vi.fn(async()=>{});
    const originalHandle={name:'원본.xlsx',getFile:vi.fn(),createWritable:originalWrite};
    const copyHandle={name:'원본 - 편집 사본.xlsx',getFile:vi.fn(),createWritable:vi.fn(async()=>({write:copyWrite,close,abort:vi.fn()}))};
    const picker=vi.fn(async()=>copyHandle);vi.stubGlobal('showSaveFilePicker',picker);
    mocks.sheetLoad.mockResolvedValue({...mocks.sheetState,warnings:['일부 서식은 완전히 표시되지 않습니다.']});
    await (await import('./main')).openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'원본.xlsx',path:null,handle:originalHandle});
    expect(document.body.textContent).not.toContain('일부 서식은 완전히 표시되지 않습니다.');
    shortcut('s');await vi.waitFor(()=>expect(element('#confirm-dialog').hasAttribute('open')).toBe(true));
    expect(element('#confirm-dialog').textContent).toContain('편집한 내용을 사본으로 저장할까요?');
    element<HTMLButtonElement>('#confirm-yes').click();
    await vi.waitFor(()=>expect(copyWrite).toHaveBeenCalledOnce());
    expect(originalWrite).not.toHaveBeenCalled();expect(close).toHaveBeenCalledOnce();
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({suggestedName:'원본 - 편집 사본.xlsx'}));
  });

  it('시트 프레임에서 저장이 거절되면 짧은 안내만 표시하고 원본과 미저장 상태를 유지한다', async () => {
    await boot();
    await (await import('./main')).openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'작업.xlsx',path:'/documents/작업.xlsx'});
    mocks.sheetCallback!({...mocks.sheetState,dirty:true,revision:mocks.sheetState.revision+1});
    const message='저장하지 못했습니다. 원본은 그대로입니다.';
    mocks.sheetExport.mockRejectedValueOnce(runInNewContext('new Error(message)',{message}));
    shortcut('s');
    await vi.waitFor(()=>expect(element('#status-message').textContent).toBe(message));
    expect(element('#toast [role=status]').textContent).toBe(message);
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(mocks.sheetNotifySaved).not.toHaveBeenCalled();
    expect(saves()).toHaveLength(0);
  });

  it('저장하면서 셀 입력을 확정한 revision은 엔진에 확인하여 저장 완료 처리한다', async () => {
    await boot();
    await (await import('./main')).openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'업무.xlsx',path:'/documents/업무.xlsx'});
    const next=mocks.sheetState.revision+1;
    mocks.sheetExport.mockImplementation(async()=>{mocks.sheetCallback?.({...mocks.sheetState,dirty:true,revision:next});return {bytes:new Uint8Array([80,75,3,4]),revision:next};});
    shortcut('s');await saved(1);
    expect(mocks.sheetNotifySaved).toHaveBeenCalledWith(next,'업무.xlsx');
  });

  it('저장 선택기 없는 브라우저에서 사본 다운로드를 반복해도 원본 XLSX 보호를 유지한다', async () => {
    mocks.native=false;await boot();
    const originalWrite=vi.fn(),originalHandle={name:'원본.xlsx',getFile:vi.fn(),createWritable:originalWrite};
    vi.stubGlobal('showSaveFilePicker',undefined);
    shim(URL,'createObjectURL',()=> 'blob:copy');shim(URL,'revokeObjectURL',()=>{});
    const downloads=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    mocks.sheetLoad.mockResolvedValue({...mocks.sheetState,requiresCopy:true});
    await (await import('./main')).openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'원본.xlsx',path:null,handle:originalHandle});
    for(let count=1;count<=2;count++){
      shortcut('s');await vi.waitFor(()=>expect(element('#confirm-dialog').hasAttribute('open')).toBe(true));
      element<HTMLButtonElement>('#confirm-yes').click();
      await vi.waitFor(()=>expect(downloads).toHaveBeenCalledTimes(count));
      await vi.waitFor(()=>expect(element('#save-state').textContent).not.toBe('저장 중…'));
    }
    expect(originalWrite).not.toHaveBeenCalled();
  });
  it('Codex 로그인으로 모델과 Thinking을 선택·저장하고 실제 요청까지 전달한다',async()=>{
    const catalog=[{model:'model-a',displayName:'Model A',description:'',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low',description:''},{reasoningEffort:'high',description:''}]}];
    mocks.invoke.mockImplementation(async(command:string)=>{
      if(command==='codex_status')return {installed:true,loggedIn:true,message:'로그인됨'};
      if(command==='codex_models')return catalog;
      throw new Error(command);
    });
    await boot();click('ai-settings');
    const provider=element<HTMLSelectElement>('#ai-provider');provider.value='codex';provider.dispatchEvent(new Event('change'));
    await vi.waitFor(()=>expect(element<HTMLSelectElement>('#codex-model').disabled).toBe(false));
    const model=element<HTMLSelectElement>('#codex-model');model.value='model-a';model.dispatchEvent(new Event('change'));
    const effort=element<HTMLSelectElement>('#codex-effort');effort.value='high';effort.dispatchEvent(new Event('change'));
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    expect(JSON.parse(vi.mocked(localStorage.setItem).mock.calls.find(([key])=>key==='estimate-ai-settings')![1])).toMatchObject({provider:'codex',codexModel:'model-a',codexReasoningEffort:'high'});
    mocks.aiPlan.mockResolvedValue({calls:[],message:'확인'});element<HTMLTextAreaElement>('#ai-prompt').value='제목을 추가해 줘';click('ai-generate');
    await vi.waitFor(()=>expect(mocks.aiPlan).toHaveBeenCalled());
    expect(mocks.aiPlan.mock.calls[0][0]).toMatchObject({provider:'codex',model:'model-a',reasoningEffort:'high'});
    click('ai-settings');await vi.waitFor(()=>expect(model.disabled).toBe(false));
    expect(model.value).toBe('model-a');expect(effort.value).toBe('high');
  });

  it('모델 조회 실패를 로그아웃으로 표시하지 않고 상태 확인으로 재시도한다',async()=>{
    let attempts=0;
    mocks.invoke.mockImplementation(async(command:string)=>{
      if(command==='codex_status')return {installed:true,loggedIn:true,message:'로그인됨'};
      if(command==='codex_models'){if(!attempts++)throw new Error('일시적인 목록 오류');return [{model:'retry-model',displayName:'Retry',description:'',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low',description:''}]}];}
      throw new Error(command);
    });
    await boot();click('ai-settings');
    const provider=element<HTMLSelectElement>('#ai-provider');provider.value='codex';provider.dispatchEvent(new Event('change'));
    await vi.waitFor(()=>expect(element('#codex-model-note').textContent).toBe('일시적인 목록 오류'));
    expect(element('#codex-status').textContent).toBe('로그인됨');
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    expect(element<HTMLDialogElement>('#ai-settings-dialog').open).toBe(true);
    expect(localStorage.setItem).not.toHaveBeenCalledWith('estimate-ai-settings',expect.anything());
    click('codex-status');await vi.waitFor(()=>expect(element<HTMLSelectElement>('#codex-model').disabled).toBe(false));
    expect(element<HTMLSelectElement>('#codex-model').options[1].value).toBe('retry-model');
  });

  it('빈 문서에서 첫 저장만 위치를 선택하고 이후 ⌘S는 같은 파일, 다른 이름 저장은 새 위치를 사용한다', async () => {
    await boot();
    expect(editor!.getText()).toBe('');
    expect(editor!.getJSON().content).toHaveLength(1);
    expect(element('#save-state').textContent).toBe('새 문서');
    expect(fetchTemplate).not.toHaveBeenCalled();

    editor!.commands.insertContentAt(1, '첫 번째 내용');
    shortcut('s');
    const first = await saved(1);
    expect(first.path).toBeNull();
    expect(first.suggestedName).toBe('문서1.docx');
    expect(JSON.stringify((await importDocx(new Uint8Array(first.bytes))).content)).toContain('첫 번째 내용');

    editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, ' 이어 쓴 내용');
    shortcut('s');
    const second = await saved(2);
    expect(second.path).toBe('/documents/선택한 문서 1.docx');
    expect(JSON.stringify((await importDocx(new Uint8Array(second.bytes))).content)).toContain('이어 쓴 내용');

    shortcut('S', true);
    expect((await saved(3)).path).toBeNull();
    shortcut('s');
    expect((await saved(4)).path).toBe('/documents/선택한 문서 2.docx');
    expect(fetchTemplate).not.toHaveBeenCalled();
  });

  it('열었던 DOCX를 같은 경로에 저장하며 새 문서는 경로와 부속 파일을 초기화한다', async () => {
    await boot();
    click('open');
    await vi.waitFor(() => expect(element('#save-state').title).toBe('/documents/열었던 문서.docx'));
    expect(editor!.getText()).toContain('일반 문서');
    editor!.commands.insertContentAt(1, '수정 ');
    shortcut('s');
    expect((await saved(1)).path).toBe('/documents/열었던 문서.docx');
    shortcut('s');
    expect((await saved(2)).path).toBe('/documents/열었던 문서.docx');

    click('new');
    await vi.waitFor(() => expect(element('#save-state').textContent).toBe('새 문서'));
    expect(editor!.getText()).toBe('');
    expect(editor!.can().undo()).toBe(false);
    expect(element('#panel-format').hidden).toBe(false);
    expect(fetchTemplate).not.toHaveBeenCalled();
    shortcut('s');
    const blank = await saved(3);
    expect(blank.path).toBeNull();
    expect(blank.suggestedName).toBe('문서1.docx');
    const zip = await JSZip.loadAsync(new Uint8Array(blank.bytes));
    expect(zip.file('word/header1.xml')).toBeNull();
    expect(zip.file('word/footer1.xml')).toBeNull();
    expect(await zip.file('word/document.xml')!.async('string')).not.toContain('ESTIMATE');


  });
  it('한글 인쇄는 각 쪽의 크기와 한글 파일명을 함께 전달한다',async()=>{
    await boot();
    const module=await import('./main');
    await module.openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'가로와 세로.hwpx',path:null});
    mocks.hwpShortcut!('print');
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('print_document',expect.objectContaining({
      title:'가로와 세로.hwpx',html:expect.stringContaining('한글 인쇄'),pages:[{width:210,height:297},{width:297,height:210}]
    })));
  });

  it('엑셀 인쇄는 현재 시트를 먼저 보여 주고 미리본 선택 범위와 설정만 전달한다',async()=>{
    await boot();
    const app=await import('./main');
    await app.openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'지출.xlsx',path:null});
    expect(document.title).toBe('지출 - Folio');
    mocks.sheetShortcut!('print');
    await vi.waitFor(()=>expect(mocks.sheetPrint).toHaveBeenCalledWith({scope:'active',orientation:'landscape',gridlines:true,sheetNames:true}));
    expect(mocks.invoke.mock.calls.some(([cmd])=>cmd==='print_document')).toBe(false);
    const dialog=element<HTMLDialogElement>('.print-preview-dialog');
    expect(dialog.open).toBe(true);
    element<HTMLSelectElement>('[data-scope]').value='selection';
    element<HTMLSelectElement>('[data-orientation]').value='portrait';
    element<HTMLInputElement>('[data-grid]').checked=false;
    element<HTMLInputElement>('[data-names]').click();
    expect(mocks.sheetPrint).toHaveBeenLastCalledWith({scope:'selection',orientation:'portrait',gridlines:false,sheetNames:false});
    await vi.waitFor(()=>expect(element<HTMLButtonElement>('[data-print]').disabled).toBe(false));
    element('[data-print]').click();
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('print_document',{
      title:'지출.xlsx',html:'<html><body><section>시트 인쇄</section></body></html>',page:{width:210,height:297}
    }));
    expect(dialog.open).toBe(true);
    expect(saves()).toHaveLength(0);
    dialog.close();
  });

  it('엑셀 인쇄 설정 변경 중 늦게 도착한 미리보기를 무시하고 실패한 범위를 다시 준비한다', async () => {
    await boot();
    const app=await import('./main');
    await app.openStartupDocument({bytes:new Uint8Array([80,75,3,4]),name:'일정.xlsx',path:null});
    let finish!:(html:string)=>void;
    mocks.sheetPrint.mockImplementationOnce(()=>new Promise<string>(resolve=>{finish=resolve;}))
      .mockRejectedValueOnce(new Error('셀 범위를 확인하세요.'));
    mocks.sheetShortcut!('print');
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    const select=element<HTMLSelectElement>('[data-scope]');
    select.value='selection';
    select.dispatchEvent(new Event('change',{bubbles:true}));
    const retry=element<HTMLButtonElement>('[data-retry]');
    await vi.waitFor(()=>expect(retry.hidden).toBe(false));
    expect(element('.print-message span').textContent).toBe('셀 범위를 확인하세요.');
    expect(element<HTMLButtonElement>('[data-print]').disabled).toBe(true);
    retry.click();
    await vi.waitFor(()=>expect(element<HTMLButtonElement>('[data-print]').disabled).toBe(false));
    expect(mocks.sheetPrint).toHaveBeenLastCalledWith(expect.objectContaining({scope:'selection'}));
    finish('<html><body><section>처음 요청한 범위</section></body></html>');
    await vi.advanceTimersByTimeAsync(0);
    const frame=element<HTMLIFrameElement>('.print-preview-dialog iframe');
    expect(frame.srcdoc).toContain('시트 인쇄');
    expect(frame.srcdoc).not.toContain('처음 요청한 범위');
    element<HTMLDialogElement>('.print-preview-dialog').close();
  });

  it('확대 단축키가 선택 상자와 문서 배율을 함께 바꾸며 인쇄는 네이티브 명령으로 전달한다', async () => {
    await boot();
    const zoom=element<HTMLSelectElement>('#zoom');
    shortcut('=');expect(zoom.value).toBe('1');
    shortcut('+',true);expect(zoom.value).toBe('1.25');
    shortcut('-');expect(zoom.value).toBe('1');
    shortcut('0');expect(element('.document-wrap').style.getPropertyValue('--page-zoom')).toBe('1');
    expect(element('.document-wrap').style.zoom).toBe('');
    editor!.commands.insertContentAt(1,'실제 인쇄할 문장');
    shortcut('p');
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('print_document',expect.objectContaining({html:expect.stringContaining('실제 인쇄할 문장'),page:expect.objectContaining({width:210,height:297})})));
    expect(saves()).toHaveLength(0);
    expect(element('#save-state').textContent).toBe('수정됨');
  });

  it('HWP를 별도 편집기로 열고 저장은 열었던 같은 경로를 사용한다', async () => {
    await boot();
    mocks.invoke.mockImplementation(async(command:string,args?:SaveRequest)=>{
      if(command==='open_document')return {path:'/documents/한글문서.hwp',name:'한글문서.hwp',bytes:[1,2,3]};
      if(command==='save_document')return {path:args!.path,name:'한글문서.hwp'};
    });
    click('open');
    await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/한글문서.hwp'));
    expect(mocks.hwpLoad).toHaveBeenCalledWith(new Uint8Array([1,2,3]),'한글문서.hwp');
    expect(element('.window').classList.contains('hwp-mode')).toBe(true);
    mocks.hwpCallback!({...mocks.hwpState,dirty:false,revision:1,canUndo:true});
    // rhwp can publish dirty-changed after document-changed at the same revision.
    mocks.hwpCallback!({...mocks.hwpState,dirty:true,revision:1,canUndo:true});
    expect(element('#save-state').textContent).toBe('수정됨');
    shortcut('s');
    const savedHwp=await saved(1);
    expect(savedHwp.path).toBe('/documents/한글문서.hwp');
    expect(savedHwp.suggestedName).toBe('한글문서.hwp');
    expect(savedHwp.bytes).toEqual([1,2,3,4]);
    expect(mocks.hwpNotifySaved).toHaveBeenCalledWith(1,'한글문서.hwp');
    shortcut('+');expect(mocks.hwpZoom).toHaveBeenLastCalledWith(1.25);
    click('undo');expect(mocks.hwpCommand).toHaveBeenCalledWith('edit:undo');
  });

  it('HWP 열기 오류가 기존 DOCX 내용과 모드를 교체하지 않는다', async()=>{
    await boot();
    editor!.commands.insertContentAt(1,'유지할 내용');
    mocks.hwpLoad.mockRejectedValue(new Error('지원하지 않는 보호 문서'));
    mocks.invoke.mockResolvedValue({path:'/documents/보호.hwp',name:'보호.hwp',bytes:[1,2,3]});
    click('open');
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element<HTMLButtonElement>('#confirm-yes').click();
    await vi.waitFor(()=>expect(element('#toast').textContent).toContain('보호 문서'));
    expect(editor!.getText()).toBe('유지할 내용');
    expect(element('.window').classList.contains('hwp-mode')).toBe(false);
    expect(element('#window-title').textContent).toBe('문서1 * - Folio');
  });

  it('HWP 저장 중 추가 입력은 수정 상태로 남고 이미 만든 저장본만 기록한다',async()=>{
    await boot();
    let finishSave!: (value:{path:string;name:string})=>void;
    mocks.invoke.mockImplementation(async(command:string)=>{
      if(command==='open_document')return {path:'/documents/동시편집.hwp',name:'동시편집.hwp',bytes:[1,2,3]};
      if(command==='save_document')return new Promise(resolve=>finishSave=resolve);
    });
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/동시편집.hwp'));
    mocks.hwpCallback!({...mocks.hwpState,dirty:true,revision:1});
    shortcut('s');await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    mocks.hwpCallback!({...mocks.hwpState,dirty:true,revision:2});
    finishSave({path:'/documents/동시편집.hwp',name:'동시편집.hwp'});
    await vi.waitFor(()=>expect(element('#save-state').textContent).toBe('수정됨'));
    expect(mocks.hwpNotifySaved).not.toHaveBeenCalled();
    expect(element('#window-title').textContent).toBe('동시편집 * - Folio');
  });

  it('파일 선택기가 열려 있는 동안 중복 열기와 저장을 실행하지 않는다',async()=>{
    await boot();
    let finishOpen!:(value:null)=>void;
    mocks.invoke.mockImplementation(async(command:string)=>command==='open_document'?new Promise(resolve=>finishOpen=resolve):undefined);
    shortcut('o');await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledTimes(1));
    shortcut('s');shortcut('o');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(editor!.isEditable).toBe(false);
    finishOpen(null);
    await vi.waitFor(()=>expect(editor!.isEditable).toBe(true));
  });

  it('XLSX를 열고 편집한 뒤 ⌘S는 원래 경로, 다른 이름 저장 후에는 새 경로를 사용한다',async()=>{
    await boot();
    mocks.invoke.mockResolvedValueOnce({path:'/documents/업무.xlsx',name:'업무.xlsx',bytes:[80,75,3,4]});
    click('open');
    await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/업무.xlsx'));
    expect(mocks.sheetLoad).toHaveBeenCalledWith(new Uint8Array([80,75,3,4]),'업무.xlsx');
    expect(element('.window').classList.contains('spreadsheet-mode')).toBe(true);
    expect(element('#panel-ai').hidden).toBe(false);
    mocks.sheetCallback!({...mocks.sheetState,dirty:true,canUndo:true});
    shortcut('s');
    expect(await saved(1)).toEqual({path:'/documents/업무.xlsx',suggestedName:'업무.xlsx',bytes:[80,75,3,4,9]});
    expect(mocks.sheetNotifySaved).toHaveBeenCalledWith(mocks.sheetState.revision,'업무.xlsx');
    shortcut('S',true);
    expect((await saved(2)).path).toBeNull();
    shortcut('s');
    expect((await saved(3)).path).toBe('/documents/선택한 문서 1.xlsx');
  });

  it.each(['xls','csv','ods','tsv'])('%s 원본을 열면 XLSX로 승격하고 원본 경로를 덮어쓰지 않는다',async extension=>{
    await boot();
    mocks.invoke.mockResolvedValueOnce({path:`/documents/가져온 자료.${extension}`,name:`가져온 자료.${extension}`,bytes:[1,2,3]});
    click('open');
    await vi.waitFor(()=>expect(element('#page-caption').textContent).toBe('가져온 자료.xlsx · XLSX'));
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#save-state').title).toBe('아직 저장 위치를 지정하지 않았습니다.');
    expect(mocks.sheetLoad).toHaveBeenCalledWith(new Uint8Array([1,2,3]),`가져온 자료.${extension}`);
    shortcut('s');
    expect(await saved(1)).toEqual({path:null,suggestedName:'가져온 자료.xlsx',bytes:[80,75,3,4,9]});
    shortcut('s');
    expect((await saved(2)).path).toBe('/documents/선택한 문서 1.xlsx');
    expect(saves().every(request=>!request.path?.endsWith(`.${extension}`))).toBe(true);
  });

  it('시작 화면에서 인계한 파일도 기존 편집 내용을 보호하고 OS 큐를 중복 구독하지 않는다',async()=>{
    const {startupSession}=await import('./startup-session');startupSession.ownsNativeOpen=true;
    await boot();
    const app=await import('./main');await app.editorReady;
    expect(mocks.nativeOpen).not.toHaveBeenCalled();
    editor!.commands.insertContentAt(1,'복구한 작업 유지');
    const incoming={path:'/documents/시작 화면.xlsx',name:'시작 화면.xlsx',bytes:new Uint8Array([80,75,3,4])};
    const canceled=app.openStartupDocument(incoming);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    expect(app.editorIsBusy()).toBe(true);element('#confirm-no').click();await canceled;
    expect(editor!.getText()).toBe('복구한 작업 유지');expect(mocks.sheetLoad).not.toHaveBeenCalled();
    const accepted=app.openStartupDocument(incoming);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-yes').click();await accepted;
    expect(element('#save-state').title).toBe(incoming.path);
    shortcut('s');expect((await saved(1)).path).toBe(incoming.path);
  });

  it('운영체제 열기 요청을 취소하면 편집 내용이 유지되고 수락한 파일은 원래 경로에 저장한다',async()=>{
    await boot();
    await vi.waitFor(()=>expect(mocks.nativeOpen).toHaveBeenCalledTimes(1));
    const native=mocks.nativeOpen.mock.calls[0][0] as {busy():boolean;open(file:{path:string;name:string;bytes:number[]}):Promise<void>};
    const incoming={path:'/documents/Finder에서 연 파일.xlsx',name:'Finder에서 연 파일.xlsx',bytes:[80,75,3,4]};
    editor!.commands.insertContentAt(1,'버리면 안 되는 문서');
    const canceled=native.open(incoming);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    expect(native.busy()).toBe(true);
    element('#confirm-no').click();await canceled;
    expect(editor!.getText()).toBe('버리면 안 되는 문서');
    expect(element('#window-title').textContent).toBe('문서1 * - Folio');
    expect(mocks.sheetLoad).not.toHaveBeenCalled();
    expect(native.busy()).toBe(false);

    const accepted=native.open(incoming);
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-yes').click();await accepted;
    expect(element('#save-state').title).toBe(incoming.path);
    expect(native.busy()).toBe(false);
    shortcut('s');expect((await saved(1)).path).toBe(incoming.path);
  });

  it('셀을 수정한 뒤에는 이전 AI 변경안을 적용하지 않고 새 변경안만 캡처된 시트 버전으로 적용한다',async()=>{
    await boot();
    mocks.invoke.mockResolvedValueOnce({path:'/documents/AI 작업.xlsx',name:'AI 작업.xlsx',bytes:[80,75,3,4]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/AI 작업.xlsx'));
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='B2 내용을 변경해 줘';
    click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(false));
    expect(mocks.sheetCapture).toHaveBeenCalledTimes(1);
    expect(mocks.aiPlan).toHaveBeenCalledWith(expect.objectContaining({mode:'spreadsheet',context:expect.stringContaining('기존 내용')}),expect.objectContaining({signal:expect.any(AbortSignal)}));
    const newer={...mocks.sheetState,dirty:true,revision:mocks.sheetState.revision+1};
    mocks.sheetCallback!(newer);
    expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(true);shortcut('Enter');
    await vi.waitFor(()=>expect(element('#toast').textContent).toContain('제안 이후 문서가 바뀌었습니다'));
    expect(mocks.sheetApply).not.toHaveBeenCalled();

    mocks.sheetCapture.mockResolvedValue({workbook:structuredClone(workbook),state:newer});
    click('ai-generate');
    await vi.waitFor(()=>expect(mocks.aiPlan).toHaveBeenCalledTimes(2));
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(false));
    expect(element<HTMLInputElement>('#ai-select-all').disabled).toBe(false);
    click('ai-apply');
    await vi.waitFor(()=>expect(mocks.sheetApply).toHaveBeenCalledExactlyOnceWith(sheetCalls,newer.revision));
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(true));
  });

  it('일반 문서 AI는 내용 미리보기 후 적용하고 직전 수동 편집을 유지한 채 한 번에 실행 취소한다',async()=>{
    await boot();
    editor!.commands.insertContentAt(1,'수동 작성한 문장');
    const before=editor!.getJSON();
    mocks.aiPlan.mockResolvedValue({calls:[{name:'update_paragraph',arguments:{id:'block_1',text:'다듬은 문장'}},{name:'insert_table',arguments:{id:'tasks',afterId:'block_1',rows:[['담당자','기한'],['담당 미정','미정']]}}]});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='문장을 다듬고 담당자와 기한 표를 만들어 줘';
    click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(false));
    expect(mocks.aiPlan).toHaveBeenCalledWith(expect.objectContaining({mode:'document'}),expect.objectContaining({signal:expect.any(AbortSignal)}));
    expect(editor!.getJSON()).toEqual(before);
    expect(element('#ai-changes').textContent).toContain('다듬은 문장');
    click('ai-apply');
    await vi.waitFor(()=>expect(editor!.getText()).toContain('다듬은 문장'));
    expect(editor!.getJSON().content?.some(node=>node.type==='table')).toBe(true);
    click('undo');
    expect(editor!.getJSON()).toEqual(before);
    click('redo');expect(editor!.getText()).toContain('다듬은 문장');
  });

  it('문서 안 비교와 목록 선택이 동기화되고 Cmd+Enter는 선택한 문단만 한 번에 적용한다',async()=>{
    await boot();
    editor!.commands.setContent('<p>첫 번째 원문</p><p>두 번째 원문</p>');
    const before=editor!.getJSON(), html=editor!.getHTML();
    mocks.aiPlan.mockResolvedValue({calls:[
      {name:'update_paragraph',arguments:{id:'block_1',text:'첫 번째 수정문'}},
      {name:'update_paragraph',arguments:{id:'block_2',text:'두 번째 수정문'}},
    ]});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='두 문장을 다듬어 줘';click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-selection-count').textContent).toBe('2 / 2 선택'));
    expect(element<HTMLInputElement>('#ai-select-all').checked).toBe(true);
    expect(document.querySelectorAll('.tiptap .ai-inline-preview')).toHaveLength(2);
    expect(element('.tiptap .ai-inline-preview').textContent).toContain('첫 번째 수정문');expect(document.querySelector('.tiptap .ai-inline-preview del')).toBeNull();
    element<HTMLButtonElement>('[data-ai-view="original"]').click();expect(element('.tiptap .ai-inline-preview').textContent).toContain('첫 번째 원문');
    element<HTMLButtonElement>('[data-ai-view="diff"]').click();expect(element('.tiptap .ai-inline-preview del').textContent).toContain('원');
    expect(element('.tiptap .ai-inline-preview ins').textContent).toContain('수정');
    element<HTMLButtonElement>('[data-ai-view="result"]').click();expect(element<HTMLDetailsElement>('#ai-request-details').open).toBe(false);expect(element('#ai-change-detail').textContent).toContain('첫 번째 원문');expect(element('#ai-change-detail').textContent).toContain('첫 번째 수정문');
    expect(element<HTMLDetailsElement>('#ai-progress-log').open).toBe(false);
    element<HTMLButtonElement>('#ai-review-next').click();expect(element('#ai-change-detail').textContent).toContain('두 번째 수정문');
    element<HTMLButtonElement>('#ai-review-prev').click();expect(element('#ai-change-detail').textContent).toContain('첫 번째 수정문');
    expect(editor!.getJSON()).toEqual(before);expect(editor!.getHTML()).toBe(html);
    // In-document control updates the sidebar, and the whole-selection indicator.
    element('.tiptap [data-ai-review-ids="0"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    expect(element('#ai-selection-count').textContent).toBe('1 / 2 선택');
    expect(element<HTMLInputElement>('#ai-select-all').indeterminate).toBe(true);
    expect(element<HTMLInputElement>('#ai-changes [data-ai-review-toggle="0"]').checked).toBe(false);
    expect(element('.tiptap [data-ai-review-ids="0"]').classList.contains('is-excluded')).toBe(true);
    expect(element('#ai-change-detail').textContent).toContain('다시 포함하면');expect(element('#ai-change-detail').textContent).toContain('첫 번째 수정문');
    // Preview decorations never leak into a saved DOCX.
    shortcut('s');const previewSave=await saved(1);const zip=await JSZip.loadAsync(new Uint8Array(previewSave.bytes));
    const xml=await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('첫 번째 원문');expect(xml).not.toContain('수정문');expect(xml).not.toContain('변경 전');
    editor!.commands.focus();editor!.view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true,cancelable:true}));
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(true));
    expect(editor!.getText()).toContain('첫 번째 원문');expect(editor!.getText()).toContain('두 번째 수정문');
    expect(editor!.getText()).not.toContain('첫 번째 수정문');expect(document.querySelector('.ai-review-card')).toBeNull();
    click('undo');expect(editor!.getJSON()).toEqual(before);
  });

  it('수신한 변경을 순차 표시하고 생성 중 제외한 항목을 유지하며 확정 전 저장 내용은 바꾸지 않는다',async()=>{
    await boot();editor!.commands.setContent('<p>첫 원문</p><p>둘째 원문</p>');const original=editor!.getJSON();
    let options:any,done!:(value:any)=>void;
    mocks.aiPlan.mockImplementationOnce((_request,opts)=>{options=opts;return new Promise(resolve=>done=resolve);});
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='순서대로 수정';click('ai-generate');await vi.waitFor(()=>expect(options).toBeDefined());
    const calls=[{name:'update_paragraph',arguments:{id:'block_1',text:'첫 수정'}},{name:'update_paragraph',arguments:{id:'block_2',text:'둘째 수정'}}];
    options.onProgress({phase:'tool',calls:calls.slice(0,1),receivedBytes:80});
    expect(document.querySelectorAll('.ai-inline-preview')).toHaveLength(1);expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(true);shortcut('Enter');expect(editor!.getJSON()).toEqual(original);
    element('.tiptap [data-ai-review-ids="0"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    options.onProgress({phase:'tool',calls,receivedBytes:160});expect(element('#ai-selection-count').textContent).toBe('1 / 2 선택');
    done({calls});await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(false));
    expect(element('#ai-selection-count').textContent).toBe('1 / 2 선택');expect(editor!.getJSON()).toEqual(original);shortcut('Enter');
    expect(editor!.getText()).toBe('첫 원문\n\n둘째 수정');
  });

  it('중지하면 미리보기를 지우고 늦은 진행 이벤트를 무시하며 오류 상태에서 재시도할 수 있다',async()=>{
    await boot();editor!.commands.setContent('<p>원문</p>');let options:any;
    mocks.aiPlan.mockImplementationOnce((_request,opts)=>{options=opts;return new Promise((_resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(new Error('AI 요청을 취소했습니다.'))));});
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='수정';click('ai-generate');await vi.waitFor(()=>expect(options).toBeDefined());
    const calls=[{name:'update_paragraph',arguments:{id:'block_1',text:'수정문'}}];options.onProgress({phase:'tool',calls});
    element<HTMLButtonElement>('#ai-stop').click();await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));
    options.onProgress({phase:'tool',calls});expect(document.querySelector('.ai-inline-preview')).toBeNull();expect(editor!.getText()).toBe('원문');
    expect(element('#ai-progress-state').textContent).toContain('취소');expect(element('#ai-retry').hidden).toBe(false);
    mocks.aiPlan.mockResolvedValueOnce({calls});element<HTMLButtonElement>('#ai-retry').click();await vi.waitFor(()=>expect(element('#ai-selection-count').textContent).toBe('1 / 1 선택'));await vi.waitFor(()=>expect(element('#ai-progress').classList.contains('complete')).toBe(true));
  });

  it('HWP 캡처가 지연되어도 중지는 즉시 완료하고 늦은 캡처로 AI를 호출하지 않는다',async()=>{
    await boot();element<HTMLButtonElement>('[data-menu="file"]').click();click('new-hwpx');await vi.waitFor(()=>expect(mocks.hwpNew).toHaveBeenCalled());
    let done!:(value:any)=>void;mocks.hwpCapture.mockImplementationOnce(()=>new Promise(resolve=>done=resolve));
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='수정';click('ai-generate');await vi.waitFor(()=>expect(done).toBeDefined());
    element<HTMLButtonElement>('#ai-stop').click();await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));
    expect(element('#ai-progress-state').textContent).toContain('취소');done({document:hwpDocument,state:mocks.hwpState});await Promise.resolve();expect(mocks.aiPlan).not.toHaveBeenCalled();
  });

  it('생성 중 닫기는 요청을 취소해서 늦은 변경안이 다시 나타나지 않는다',async()=>{
    await boot();editor!.commands.setContent('<p>원문</p>');let options:any;
    mocks.aiPlan.mockImplementationOnce((_request,opts)=>{options=opts;return new Promise((_resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(new Error('취소'))));});
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='수정';click('ai-generate');await vi.waitFor(()=>expect(options).toBeDefined());
    const calls=[{name:'update_paragraph',arguments:{id:'block_1',text:'수정문'}}];options.onProgress({phase:'tool',calls});click('ai-dismiss');
    expect(options.signal.aborted).toBe(true);await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));options.onProgress({phase:'tool',calls});expect(element('#ai-result-section').hidden).toBe(true);expect(document.querySelector('.ai-inline-preview')).toBeNull();
  });

  it('AI 첨부 파일은 현재 문서를 열지 않고 참고 내용으로 요청에 포함하고 제거할 수 있다',async()=>{
    await boot();editor!.commands.setContent('<p>편집 대상</p>');const original=editor!.getJSON();
    const input=element<HTMLInputElement>('#ai-attachment-input');Object.defineProperty(input,'files',{configurable:true,value:[new File(['참고 가격 12000원'], '가격.txt',{type:'text/plain'})]});input.dispatchEvent(new Event('change',{bubbles:true}));
    await vi.waitFor(()=>expect(element('#ai-attachments').textContent).toContain('가격.txt'));
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    mocks.aiPlan.mockResolvedValueOnce({calls:[],message:'자료 확인'});element<HTMLTextAreaElement>('#ai-prompt').value='참고해';click('ai-generate');await vi.waitFor(()=>expect(mocks.aiPlan).toHaveBeenCalled());
    const context=JSON.parse(mocks.aiPlan.mock.calls[0][0].context);expect(context.referenceAttachments[0]).toMatchObject({name:'가격.txt',text:'참고 가격 12000원'});expect(context.blocks[0].text).toBe('편집 대상');expect(editor!.getJSON()).toEqual(original);
    await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-attach').disabled).toBe(false));element<HTMLButtonElement>('#ai-attachments button').click();expect(element('#ai-attachments').children).toHaveLength(0);
  });

  it('전체 선택 해제·다시 선택과 IME·대화상자 단축키를 처리하고 수동 편집 뒤 미리보기를 지운다',async()=>{
    await boot();editor!.commands.insertContentAt(1,'원문');
    mocks.aiPlan.mockResolvedValue({calls:[{name:'update_paragraph',arguments:{id:'block_1',text:'수정문'}}]});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='수정';click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-selection-count').textContent).toBe('1 / 1 선택'));
    element<HTMLInputElement>('#ai-select-all').click();
    expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(true);shortcut('Enter');expect(editor!.getText()).toBe('원문');
    element<HTMLInputElement>('#ai-select-all').click();
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,isComposing:true,bubbles:true,cancelable:true}));
    expect(editor!.getText()).toBe('원문');
    click('ai-settings');shortcut('Enter');expect(editor!.getText()).toBe('원문');element<HTMLDialogElement>('#ai-settings-dialog').close();
    editor!.commands.insertContentAt(1,'직접 ');
    expect(document.querySelector('.tiptap .ai-review-card')).toBeNull();expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(true);
    shortcut('Enter');expect(editor!.getText()).toBe('직접 원문');
  });

  it('시트에서 일부 선택 후 iframe 단축키가 선택한 작업만 전달하고 중복 적용하지 않는다',async()=>{
    await boot();mocks.invoke.mockResolvedValueOnce({path:'/documents/선택.xlsx',name:'선택.xlsx',bytes:[80,75,3,4]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/선택.xlsx'));
    const calls=[...sheetCalls,{name:'set_cells',arguments:{sheet:'작업',startCell:'D4',values:[['다른 변경']]}}];
    mocks.aiPlan.mockResolvedValue({calls});element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='셀 수정';click('ai-generate');
    await vi.waitFor(()=>expect(mocks.sheetFocus).toHaveBeenCalled());
    expect(mocks.sheetReview).toHaveBeenCalledWith(true);expect(element('#ai-document-overlay ins').textContent).toBeTruthy();
    element<HTMLInputElement>('#ai-changes [data-ai-review-toggle="0"]').click();
    let done!:(value:any)=>void;mocks.sheetApply.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve;}));
    mocks.sheetShortcut!('aiApply');mocks.sheetShortcut!('aiApply');
    await vi.waitFor(()=>expect(mocks.sheetApply).toHaveBeenCalledExactlyOnceWith([calls[1]],mocks.sheetState.revision));
    done({state:{...mocks.sheetState,dirty:true},changes:['완료']});
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(true));expect(mocks.sheetReview).toHaveBeenLastCalledWith(false);
  });

  it('새 HWPX에서 AI 제목·문단·표 변경안만 먼저 보여 주고 적용 버튼에서 캡처한 HWP 버전을 전달한다',async()=>{
    await boot();
    const state={...mocks.hwpState,sourceFormat:'hwpx',revision:3000000012};
    const calls=[
      {name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'주간 회의록'}},
      {name:'hwp_insert_paragraph',arguments:{afterId:'s0:p0',id:'discussion',text:'진행 상황과 다음 작업을 논의합니다.'}},
      {name:'hwp_insert_table',arguments:{afterId:'discussion',id:'tasks',rows:[['작업','담당'],['내용 정리','미정']]}},
    ];
    mocks.hwpNew.mockResolvedValue(state);
    mocks.hwpCapture.mockResolvedValue({document:structuredClone(hwpDocument),state});
    mocks.aiPlan.mockResolvedValue({calls});
    mocks.hwpApply.mockImplementation(async()=>{const next={...state,dirty:true,revision:state.revision+1,canUndo:true};mocks.hwpCallback!(next);return{state:next,changes:['한글 변경 완료']};});
    element('[data-menu=file]').click();click('new-hwpx');
    await vi.waitFor(()=>expect(element('#status-message').textContent).toBe('새 한글 문서'));
    expect(mocks.hwpNew).toHaveBeenCalledWith('hwpx');
    expect(element('#ai-heading').textContent).toBe('AI 한글 에이전트');
    expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false);
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='주간 회의록 제목과 소개 문단, 작업·담당 표를 만들어 줘';
    click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(false));
    expect(mocks.hwpCapture).toHaveBeenCalledOnce();
    expect(mocks.aiPlan).toHaveBeenCalledWith(expect.objectContaining({mode:'hwp'}),expect.objectContaining({signal:expect.any(AbortSignal)}));
    const context=JSON.parse(mocks.aiPlan.mock.calls[0][0].context);
    expect(context).toMatchObject({kind:'hwp',paragraphs:[{id:'s0:p0',editable:true}]});
    expect(context.paragraphs[0]).not.toHaveProperty('section');
    expect(element('#ai-changes').children).toHaveLength(3);
    expect(element('#ai-changes').textContent).toContain('주간 회의록');
    expect(element('#ai-changes').textContent).toContain('작업 | 담당');
    expect(mocks.hwpApply).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('새 문서');
    expect(editor!.getText()).toBe('');
    click('ai-apply');
    await vi.waitFor(()=>expect(mocks.hwpApply).toHaveBeenCalledExactlyOnceWith(calls,state.revision));
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(true));
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#window-title').textContent).toBe('문서1 * - Folio');
    expect(mocks.sheetApply).not.toHaveBeenCalled();expect(saves()).toHaveLength(0);
  });

  it('HWP AI 미리보기 뒤 수동 편집이 발생하면 이전 변경안이 한글 엔진에 전달되지 않는다',async()=>{
    await boot();
    const state={...mocks.hwpState,revision:4000000020};
    mocks.hwpLoad.mockResolvedValue(state);
    mocks.hwpCapture.mockResolvedValue({document:{...structuredClone(hwpDocument),paragraphs:[{...hwpDocument.paragraphs[0],text:'원래 제목'}]},state});
    mocks.aiPlan.mockResolvedValue({calls:[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'AI가 제안한 제목'}}]});
    mocks.invoke.mockResolvedValueOnce({path:'/documents/수동 편집.hwp',name:'수동 편집.hwp',bytes:[1,2,3]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/수동 편집.hwp'));
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='제목을 다듬어 줘';click('ai-generate');
    await vi.waitFor(()=>expect(element('#ai-result-section').hidden).toBe(false));
    expect(element('#ai-changes').textContent).toContain('AI가 제안한 제목');
    mocks.hwpCallback!({...state,revision:state.revision+1,dirty:true,canUndo:true});
    expect(element<HTMLButtonElement>('#ai-apply').disabled).toBe(true);shortcut('Enter');
    await vi.waitFor(()=>expect(element('#toast').textContent).toContain('제안 이후 문서가 바뀌었습니다'));
    expect(mocks.hwpApply).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(element('#save-state').title).toBe('/documents/수동 편집.hwp');
    expect(mocks.hwpLoad).toHaveBeenCalledOnce();expect(saves()).toHaveLength(0);
  });

  it('HWP 다음에 DOCX를 열면 AI 제목·요약·요청 문맥이 새 Word 문서로 갱신된다',async()=>{
    await boot();
    mocks.invoke.mockResolvedValueOnce({path:'/documents/먼저 연 한글.hwp',name:'먼저 연 한글.hwp',bytes:[1,2,3]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/먼저 연 한글.hwp'));
    expect(element('#ai-heading').textContent).toBe('AI 한글 에이전트');
    expect(element('#ai-document-summary').textContent).toBe('HWP · 1쪽');
    const bytes=await exportDocx({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'새 Word 문서의 진행 상황'}]}]});
    mocks.invoke.mockResolvedValueOnce({path:'/documents/이어서 연 문서.docx',name:'이어서 연 문서.docx',bytes:Array.from(bytes)});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/이어서 연 문서.docx'));
    expect(element('#ai-heading').textContent).toBe('AI 문서 에이전트');
    expect(element('#ai-document-summary').textContent).toContain('개 문단·표');
    expect(element('#ai-document-summary').textContent).not.toContain('HWP');
    expect(element<HTMLTextAreaElement>('#ai-prompt').placeholder).toContain('회의 내용을 정리');
    expect(element('.window').classList.contains('hwp-mode')).toBe(false);
    expect(editor!.getText()).toBe('새 Word 문서의 진행 상황');
    mocks.aiPlan.mockResolvedValue({calls:[],message:'내용을 확인했습니다.'});
    element<HTMLInputElement>('#api-key').value='test-key';
    element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    element<HTMLTextAreaElement>('#ai-prompt').value='현재 문서를 확인해 줘';click('ai-generate');
    await vi.waitFor(()=>expect(mocks.aiPlan).toHaveBeenCalledOnce());
    expect(mocks.aiPlan).toHaveBeenCalledWith(expect.objectContaining({mode:'document'}),expect.objectContaining({signal:expect.any(AbortSignal)}));
    const context=JSON.parse(mocks.aiPlan.mock.calls[0][0].context);
    expect(context.blocks).toEqual([expect.objectContaining({id:'block_1',type:'paragraph',text:'새 Word 문서의 진행 상황'})]);
    expect(context).not.toHaveProperty('kind','hwp');expect(mocks.hwpCapture).not.toHaveBeenCalled();
  });

  it('스프레드시트의 복사·시트 복제·사용자 정렬·내용 지우기 메뉴가 엔진 명령으로 전달된다',async()=>{
    await boot();mocks.sheetCommand.mockResolvedValue(true);
    mocks.invoke.mockResolvedValueOnce({path:'/documents/메뉴 확인.xlsx',name:'메뉴 확인.xlsx',bytes:[80,75,3,4]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/메뉴 확인.xlsx'));
    const actions=[['edit','copy'],['format','sheet-duplicate'],['data','sort-custom'],['edit','clear-contents'],['insert','sheet-picture'],['insert','sheet-chart']] as const;
    for(const [index,[menu,action]] of actions.entries()){
      element(`[data-menu=${menu}]`).click();
      expect(element('#menu-popup').hidden).toBe(false);
      element<HTMLButtonElement>(`#menu-popup [data-action="${action}"]`).click();
      await vi.waitFor(()=>expect(mocks.sheetCommand).toHaveBeenNthCalledWith(index+1,action));
      expect(element('#menu-popup').hidden).toBe(true);
    }
    expect(mocks.sheetCommand).toHaveBeenCalledTimes(actions.length);
    expect(mocks.hwpCommand).not.toHaveBeenCalled();expect(saves()).toHaveLength(0);
  });

  it('행 높이 메뉴의 입력은 확인 후 숫자 인자로 전달되고 취소하면 시트가 바뀌지 않는다',async()=>{
    await boot();mocks.sheetCommand.mockResolvedValue(true);
    mocks.invoke.mockResolvedValueOnce({path:'/documents/행 높이.xlsx',name:'행 높이.xlsx',bytes:[80,75,3,4]});
    click('open');await vi.waitFor(()=>expect(element('#save-state').title).toBe('/documents/행 높이.xlsx'));
    element('[data-menu=format]').click();element('#menu-popup [data-action=row-height]').click();
    let dialog=element<HTMLDialogElement>('dialog[aria-label="행 높이"]');
    expect(dialog.open).toBe(true);expect(mocks.sheetCommand).not.toHaveBeenCalled();
    const input=element<HTMLInputElement>('#sheet-property-value');expect(input.type).toBe('number');input.value='37';
    dialog.querySelector<HTMLButtonElement>('button.primary')!.click();
    await vi.waitFor(()=>expect(mocks.sheetCommand).toHaveBeenCalledExactlyOnceWith('row-height',{value:37}));
    await vi.waitFor(()=>expect(document.querySelector('dialog[aria-label="행 높이"]')).toBeNull());
    element('[data-menu=format]').click();element('#menu-popup [data-action=row-height]').click();
    dialog=element<HTMLDialogElement>('dialog[aria-label="행 높이"]');element<HTMLInputElement>('#sheet-property-value').value='99';
    dialog.querySelector<HTMLButtonElement>('button[type=button]')!.click();
    expect(document.querySelector('dialog[aria-label="행 높이"]')).toBeNull();
    expect(mocks.sheetCommand).toHaveBeenCalledOnce();
  });

});

describe('Markdown 원문 저장과 AI 작업 흐름',()=>{
  const mdBytes=(text:string)=>new TextEncoder().encode(text);
  it('저장 전 원문으로 돌아간 뒤 저장 선택기를 취소해도 종료하지 않는다',async()=>{
    await boot();const main=await import('./main');await main.runStartupAction('new-md');
    const input=element<HTMLTextAreaElement>('.md-source');
    input.value='작성 중';input.dispatchEvent(new Event('input',{bubbles:true}));
    const finish=delayNativeSave(),closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
    expect(input.value).toBe('');
    finish(null);await closing;
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('새 문서');
    await main.runStartupAction('redo');expect(input.value).toBe('작성 중');
    expect(element('#save-state').textContent).toBe('수정됨');
  });
  it('종료 전 Markdown 저장 중 실행 취소한 본문은 종료 취소와 다음 정상 저장까지 유지한다',async()=>{
    await boot();const main=await import('./main'),name='기록.md',path='/documents/기록.md';
    await main.openStartupDocument({bytes:mdBytes('원문'),name,path});
    await main.runStartupAction('md-edit');
    const input=element<HTMLTextAreaElement>('.md-source');
    input.value='저장 요청한 본문';input.dispatchEvent(new Event('input',{bubbles:true}));
    const finish=delayNativeSave(),closing=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await vi.waitFor(()=>expect(saves()).toHaveLength(1));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true,cancelable:true}));
    expect(input.value).toBe('원문');
    finish({name,path});await closing;
    expect(saves()[0].bytes).toEqual(Array.from(mdBytes('저장 요청한 본문')));
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.clearDraft).not.toHaveBeenCalled();
    expect(element('#save-state').textContent).toBe('수정됨');
    expect(mocks.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({format:'md',dirty:true,markdownBytes:mdBytes('원문')}));
    const cancel=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-no').click();await cancel;
    expect(mocks.window.destroy).not.toHaveBeenCalled();expect(input.value).toBe('원문');
    await main.runStartupAction('redo');expect(element('#save-state').textContent).toBe('저장됨');
    await main.runStartupAction('undo');expect(element('#save-state').textContent).toBe('수정됨');
    const retry=main.quitEditor();
    await vi.waitFor(()=>expect(element<HTMLDialogElement>('#confirm-dialog').open).toBe(true));
    element('#confirm-save').click();await retry;
    expect(saves()[1].bytes).toEqual(Array.from(mdBytes('원문')));
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
  });
  it('MD를 DOCX로 변환하지 않고 원본 경로에 저장하고 변경 복구에 원문을 포함한다',async()=>{
    await boot();const module=await import('./main'),original='# Markdown\n\n**원문**  \n';
    await module.openStartupDocument({bytes:mdBytes(original),name:'기록.md',path:'/documents/기록.md'});
    const hiddenBefore=editor!.getJSON();await module.runStartupAction('shape');expect(editor!.getJSON()).toEqual(hiddenBefore);expect(document.querySelector('dialog[open]')).toBeNull();
    expect(element('.window').classList.contains('markdown-mode')).toBe(true);expect(element('#markdown-host').hidden).toBe(false);expect(element('#ai-document-summary').textContent).toContain('Markdown');
    const input=element<HTMLTextAreaElement>('.md-source');input.value=original+'한글 편집';input.dispatchEvent(new Event('input'));
    shortcut('s');const result=await saved(1);expect(result.path).toBe('/documents/기록.md');expect(new TextDecoder().decode(new Uint8Array(result.bytes))).toBe(original+'한글 편집');
    input.value+=' 추가';input.dispatchEvent(new Event('input'));await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.saveDraft).toHaveBeenCalledWith(expect.objectContaining({format:'md',dirty:true,markdownBytes:mdBytes(input.value)}));
  });
  it('선택한 부분만 AI에 보내고 변경 검토·적용·실행 취소를 연결한다',async()=>{
    await boot();const module=await import('./main'),original='비공개 앞\n다듬을 문장\n비공개 뒤';await module.openStartupDocument({bytes:mdBytes(original),name:'검토.md',path:'/documents/검토.md'});
    const input=element<HTMLTextAreaElement>('.md-source'),from=original.indexOf('다듬을'),to=original.indexOf('\n비공개 뒤');input.setSelectionRange(from,to);
    element<HTMLSelectElement>('#ai-scope').value='selection';element<HTMLTextAreaElement>('#ai-prompt').value='자연스럽게 다듬어 줘';mocks.aiPlan.mockResolvedValueOnce({calls:[{name:'replace_markdown',arguments:{from,to,expected:'다듬을 문장',text:'다듬은 문장'}}]});
    element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await module.runStartupAction('ai-generate');const request=mocks.aiPlan.mock.calls[0][0];expect(JSON.parse(request.context).text).toBe('다듬을 문장');expect(request.context).not.toContain('비공개');expect(request.mode).toBe('markdown');expect(input.value).toBe(original);
    await module.runStartupAction('ai-apply');expect(input.value).toBe(original.replace('다듬을 문장','다듬은 문장'));await module.runStartupAction('undo');expect(input.value).toBe(original);
  });
  it('질문 모드는 답변만 표시하고 문서나 수정 상태를 바꾸지 않는다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:mdBytes('# 내용'),name:'읽기.md',path:'/documents/읽기.md'});
    element<HTMLSelectElement>('#ai-intent').value='ask';element<HTMLTextAreaElement>('#ai-prompt').value='설명해 줘';mocks.aiPlan.mockResolvedValueOnce({calls:[],message:'문서의 설명입니다.'});element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await module.runStartupAction('ai-generate');
    expect(mocks.aiPlan.mock.calls[0][0].instruction).toContain('calls는 빈 배열');expect(element('#ai-message').textContent).toBe('문서의 설명입니다.');expect(element<HTMLTextAreaElement>('.md-source').value).toBe('# 내용');expect(element('#save-state').textContent).toBe('저장됨');expect(element('#ai-apply').hidden).toBe(true);
  });
  it('한글 조합 중 저장 오류가 나도 다음 저장을 계속 할 수 있다',async()=>{
    await boot();const module=await import('./main');await module.openStartupDocument({bytes:mdBytes('한'),name:'입력.md',path:'/documents/입력.md'});const input=element<HTMLTextAreaElement>('.md-source');input.dispatchEvent(new CompositionEvent('compositionstart'));input.value='한글';input.dispatchEvent(new Event('input'));expect(element('#save-state').textContent).toBe('수정됨');
    await expect(module.runStartupAction('save')).rejects.toThrow('입력');input.dispatchEvent(new CompositionEvent('compositionend'));await module.runStartupAction('save');expect(new TextDecoder().decode(new Uint8Array((await saved(1)).bytes))).toBe('한글');
  });
});

describe('AI 대화 이어가기',()=>{
  async function prepare(){await boot();const module=await import('./main');await module.openStartupDocument({bytes:new TextEncoder().encode('# 제목\n\n처음 문장'),name:'대화.md',path:'/documents/대화.md'});await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return module;}
  it('피드백을 직접 저장하면 다음 에이전트 조회에 포함하며 기억 입력 중 단축키로 문서를 적용하지 않는다',async()=>{
    const module=await prepare();mocks.aiPlan.mockResolvedValueOnce({calls:[{name:'replace_markdown',arguments:{expected:'처음 문장',text:'새 문장'}}]});element<HTMLTextAreaElement>('#ai-prompt').value='문장을 다듬어 줘';await module.runStartupAction('ai-generate');
    element<HTMLButtonElement>('.ai-chat-feedback').click();const input=element<HTMLTextAreaElement>('#ai-memory-text');input.value='금액과 목록 구조는 유지하세요.';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true,cancelable:true}));expect(element<HTMLTextAreaElement>('.md-source').value).toContain('처음 문장');expect(mocks.agentMemories.size).toBe(0);
    element<HTMLButtonElement>('.ai-memory-actions button').click();await vi.waitFor(()=>expect(mocks.agentMemories.size).toBe(1));await vi.waitFor(()=>expect(input.value).toBe(''));
    const memory=[...mocks.agentMemories.values()][0];expect(memory).toMatchObject({documentKey:'native:/documents/대화.md',text:'금액과 목록 구조는 유지하세요.',source:'user'});expect(memory.sourceTurnId).toBeTruthy();
    mocks.aiPlan.mockResolvedValueOnce({calls:[{name:'read_document',arguments:{path:'/text'}}]}).mockResolvedValueOnce({calls:[],message:'확인했습니다.'});element<HTMLSelectElement>('#ai-intent').value='ask';element<HTMLTextAreaElement>('#ai-prompt').value='내가 지적한 대로 확인해 줘';await module.runStartupAction('ai-generate');
    expect(mocks.aiPlan).toHaveBeenCalledTimes(3);const context=JSON.parse(mocks.aiPlan.mock.calls[2][0].context);expect(context.agentSession.memory[0].text).toBe(memory.text);expect(context.agentSession.observations[0].result.text).toContain('처음 문장');expect(element<HTMLTextAreaElement>('.md-source').value).toContain('처음 문장');
    const remove=[...document.querySelectorAll<HTMLButtonElement>('.ai-memory-list button')].find(b=>b.textContent==='삭제')!;remove.click();await vi.waitFor(()=>expect(mocks.agentMemories.size).toBe(0));
  });
  it('첫 답변을 참조한 후속 요청에 이전 대화와 최신 문서가 모두 들어간다',async()=>{
    const module=await prepare();mocks.aiPlan.mockResolvedValueOnce({calls:[],message:'제안한 제목은 봄 소식입니다.'});element<HTMLSelectElement>('#ai-intent').value='ask';element<HTMLTextAreaElement>('#ai-prompt').value='제목을 추천해 줘';await module.runStartupAction('ai-generate');
    expect(element('#ai-conversations').textContent).toContain('봄 소식');expect(element<HTMLTextAreaElement>('#ai-prompt').value).toBe('');
    mocks.aiPlan.mockResolvedValueOnce({calls:[{name:'replace_markdown',arguments:{expected:'# 제목',text:'# 봄 소식'}}]});element<HTMLSelectElement>('#ai-intent').value='edit';element<HTMLTextAreaElement>('#ai-prompt').value='방금 제안한 제목으로 바꿔 줘';await module.runStartupAction('ai-generate');
    const c=JSON.parse(mocks.aiPlan.mock.calls[1][0].context);expect(c.text).toBe('# 제목\n\n처음 문장');expect(c.conversationHistory.turns[0]).toMatchObject({request:'제목을 추천해 줘',answer:'제안한 제목은 봄 소식입니다.',status:'answer'});
    await module.runStartupAction('ai-apply');expect(element<HTMLTextAreaElement>('.md-source').value).toBe('# 봄 소식\n\n처음 문장');expect(element('#ai-conversations').textContent).toContain('적용 완료');
    mocks.aiPlan.mockResolvedValueOnce({calls:[],message:'다음 문장은 유지하겠습니다.'});element<HTMLTextAreaElement>('#ai-prompt').value='다음 문장은 그대로 둬';await module.runStartupAction('ai-generate');const next=JSON.parse(mocks.aiPlan.mock.calls[2][0].context);expect(next.text).toContain('# 봄 소식');expect(next.conversationHistory.turns[1].status).toBe('applied');
  });
  it('새 대화와 다른 문서에서 이전 첨부와 남은 요청을 보내지 않는다',async()=>{
    const module=await prepare();
    const attach=async()=>{
      const input=element<HTMLInputElement>('#ai-attachment-input');
      Object.defineProperty(input,'files',{configurable:true,value:[new File(['이전 자료 내용'],'이전 자료.txt')]});
      input.dispatchEvent(new Event('change'));
      await vi.waitFor(()=>expect(element('#ai-attachments').textContent).toContain('이전 자료.txt'));
      element<HTMLTextAreaElement>('#ai-prompt').value='이전 문서에 대한 요청';
    };
    await attach();element<HTMLButtonElement>('[aria-label="새 AI 대화"]').click();
    expect(element('#ai-attachments').textContent).toBe('');
    await attach();
    await module.openStartupDocument({bytes:new TextEncoder().encode('새 자료'),name:'새 문서.md',path:'/other/새 문서.md'});
    expect(element('#ai-attachments').textContent).toBe('');
    expect(element<HTMLTextAreaElement>('#ai-prompt').value).toBe('');
    await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));
    mocks.aiPlan.mockResolvedValue({calls:[],message:'답변'});
    element<HTMLTextAreaElement>('#ai-prompt').value='내용 요약';await module.runStartupAction('ai-generate');
    expect(mocks.aiPlan.mock.calls[0][0].context).not.toContain('이전 자료');
  });
  it('새 대화와 다른 문서로 전환할 때 이전 문맥을 분리한다',async()=>{
    const module=await prepare();mocks.aiPlan.mockResolvedValue({calls:[],message:'첫 대화 답변'});element<HTMLTextAreaElement>('#ai-prompt').value='첫 대화';await module.runStartupAction('ai-generate');element<HTMLButtonElement>('[aria-label="새 AI 대화"]').click();element<HTMLTextAreaElement>('#ai-prompt').value='새 대화 요청';await module.runStartupAction('ai-generate');expect(JSON.parse(mocks.aiPlan.mock.calls[1][0].context).conversationHistory).toBeUndefined();
    await module.openStartupDocument({bytes:new TextEncoder().encode('다른 문서'),name:'대화.md',path:'/other/대화.md'});await vi.waitFor(()=>expect(element<HTMLButtonElement>('#ai-submit').disabled).toBe(false));element<HTMLTextAreaElement>('#ai-prompt').value='이 문서 확인';await module.runStartupAction('ai-generate');expect(mocks.aiPlan.mock.calls[2][0].context).not.toContain('첫 대화');
  });
  it('변경안을 닫은 뒤 이어지는 요청에서 미적용 상태를 알린다',async()=>{
    const module=await prepare();mocks.aiPlan.mockResolvedValueOnce({calls:[{name:'replace_markdown',arguments:{expected:'처음 문장',text:'제안 문장'}}]});element<HTMLTextAreaElement>('#ai-prompt').value='문장을 다듬어 줘';await module.runStartupAction('ai-generate');await module.runStartupAction('ai-dismiss');mocks.aiPlan.mockResolvedValueOnce({calls:[],message:'아직 원문이 유지됩니다.'});element<HTMLTextAreaElement>('#ai-prompt').value='지금 상태가 어때';await module.runStartupAction('ai-generate');const c=JSON.parse(mocks.aiPlan.mock.calls[1][0].context);expect(c.text).toContain('처음 문장');expect(c.conversationHistory.turns[0].status).toBe('dismissed');
  });
});
it('AI 입력창의 Cmd+Enter는 후속 요청을 보내며 한글 조합 중에는 보내지 않는다',async()=>{
 await boot();element<HTMLInputElement>('#api-key').value='test-key';element<HTMLFormElement>('#ai-settings-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));mocks.aiPlan.mockResolvedValue({calls:[],message:'답변'});const input=element<HTMLTextAreaElement>('#ai-prompt');input.value='문서에 대해 설명해 줘';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,isComposing:true,bubbles:true,cancelable:true}));expect(mocks.aiPlan).not.toHaveBeenCalled();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true,cancelable:true}));await vi.waitFor(()=>expect(mocks.aiPlan).toHaveBeenCalledOnce());
});

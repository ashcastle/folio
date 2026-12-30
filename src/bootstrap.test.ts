// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  native: false, imported: vi.fn(), open: vi.fn(), quit:vi.fn(), run: vi.fn(), error: vi.fn(), busy: vi.fn(() => false),
  invoke: vi.fn(), browserOpen: vi.fn(), picker: true,
  draft: vi.fn(), saveDraft: vi.fn(), nativeListen: vi.fn(), nativeStop: vi.fn(),
  ready: Promise.resolve(),
  window: { hide:vi.fn(async()=>{}),onCloseRequested:vi.fn(async(_handler:(e:{preventDefault():void})=>void)=>()=>{}),setTitle: vi.fn(async (_title:string) => {}), emit: vi.fn(async () => {}), listen: vi.fn(async (_event:string, _callback:(event:{payload:string})=>void) => () => {}), minimize: vi.fn(), destroy: vi.fn(), toggleMaximize: vi.fn(), isMaximized: vi.fn(async () => false), onResized: vi.fn(async () => () => {}) },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => mocks.native, invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => mocks.window }));
vi.mock('./browser-files', () => ({ openBrowserFile: mocks.browserOpen, supportsOpenFilePicker: () => mocks.picker }));
vi.mock('./storage', () => ({ listDrafts: mocks.draft, clearDraft: vi.fn(), saveDraft: mocks.saveDraft }));
vi.mock('./native-open', () => ({ listenForOpenedDocuments: mocks.nativeListen }));
vi.mock('./main', () => {
  return { get editorReady() { mocks.imported(); return mocks.ready; }, openStartupDocument: mocks.open, quitEditor:mocks.quit, runStartupAction: mocks.run, reportStartupError: mocks.error, editorIsBusy: mocks.busy };
});

let dispose: (() => void) | undefined;
const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
async function boot() { const module = await import('./bootstrap'); dispose = module.disposeStartup; }
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  mocks.native = false; mocks.picker = true; mocks.ready = Promise.resolve();
  mocks.open.mockResolvedValue(undefined); mocks.run.mockResolvedValue(undefined);
  mocks.draft.mockResolvedValue([]); mocks.invoke.mockResolvedValue([]); mocks.browserOpen.mockResolvedValue(null);
  mocks.nativeListen.mockResolvedValue(mocks.nativeStop);
  document.body.innerHTML = '<div id="app"></div>';
});
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); localStorage.removeItem('folio.ui.language'); });

describe('lightweight first screen', () => {
  it.each(['DOC','rtf','odt'])('opens a GPUI-validated %s copy with offline WordCraft',async extension=>{
    const name='문서 사본.'+extension;
    const url='/_file/a2f1d5bb-eef3-4123-88cf-00dde02bb790';
    const request=new URLSearchParams({folio:'word',url,name});
    const openStudio=vi.fn();
    const source=new Blob(['approved snapshot']);
    const fetch=vi.fn(async()=>({ok:true,blob:async()=>source}));
    vi.doMock('./studio/workspace',()=>({openStudio}));
    vi.stubGlobal('location',new URL('http://127.0.0.1:3445/#'+request));
    vi.stubGlobal('fetch',fetch);
    try{
      await boot();
      await vi.waitFor(()=>expect(openStudio).toHaveBeenCalledWith('word',expect.any(File)));
      expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
      expect(openStudio.mock.calls[0][1]).toMatchObject({name,size:source.size});
      expect(mocks.imported).not.toHaveBeenCalled();
      expect(mocks.invoke).not.toHaveBeenCalled();
    }finally{
      vi.doUnmock('./studio/workspace');
      vi.unstubAllGlobals();
    }
  });

  it('폴더와 한글 파일명을 함께 찾고 키보드로 최근 문서를 열 수 있다',async()=>{
    mocks.native=true;
    const name='회의록.md'.normalize('NFD');
    const list=['올해','작년'].map(folder=>({path:'/'+folder+'/'+name,name,time:100}));
    mocks.invoke.mockResolvedValueOnce(list).mockResolvedValueOnce({...list[1],bytes:[65]});
    await boot();
    await vi.waitFor(()=>expect(document.querySelectorAll('#startup-history button')).toHaveLength(4));
    document.dispatchEvent(new KeyboardEvent('keydown',{metaKey:true,key:'ㄹ',code:'KeyF'}));
    const field=document.querySelector<HTMLInputElement>('.recent-search input')!;
    expect(document.activeElement).toBe(field);
    field.value='회의 작년 MD';field.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('#startup-history .startup-file-row')).toHaveLength(1);
    field.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true}));
    expect(mocks.imported).not.toHaveBeenCalled();
    field.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowDown'}));
    expect(document.activeElement).toBe(document.querySelector('#startup-history button'));
    (document.activeElement as HTMLButtonElement).click();
    await vi.waitFor(()=>expect(mocks.open).toHaveBeenCalledWith({...list[1],bytes:new Uint8Array([65])}));
  });

  it.each(['xlsx', 'pptx'])('shows actions without loading an editor or writing over %s recovery data', async format => {
    mocks.draft.mockResolvedValue([{ id: 'old', format, name: `<업무>.${format}`, time: Date.UTC(2026, 9, 25) }]);
    await boot();
    await vi.waitFor(() => expect(document.querySelector('#startup-recovery')!.hasAttribute('hidden')).toBe(false));
    expect(document.querySelector('#startup-drafts strong')!.textContent).toContain(`<업무>.${format}`);
    expect(document.querySelector('#startup-drafts strong')!.children).toHaveLength(0);
    expect(document.querySelectorAll('.startup-choices [data-startup-action]')).toHaveLength(6);
    expect(mocks.imported).not.toHaveBeenCalled();
    expect(mocks.saveDraft).not.toHaveBeenCalled();
  });

  it('opens a PPTX with its original handle and creates PPTX only on request', async () => {
    const file = { bytes: new Uint8Array([80, 75, 3, 4]), name: '발표.pptx', handle: { name: '발표.pptx' } };
    mocks.browserOpen.mockResolvedValue(file);
    await boot();
    expect(document.querySelector<HTMLInputElement>('#startup-file')!.accept.split(',')).toContain('.pptx');
    click('#startup-open');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ ...file, path: null }));
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#startup-open')!.disabled).toBe(false));
    click('[data-startup-action="new-pptx"]');
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledWith('new-pptx'));
    expect(mocks.imported).toHaveBeenCalledOnce();
  });

  it('opens the picker before loading the editor and keeps cancellation on the first screen', async () => {
    await boot(); click('#startup-open');
    expect(mocks.browserOpen).toHaveBeenCalledOnce();
    expect(mocks.imported).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#startup-open')!.disabled).toBe(false));
    expect(mocks.imported).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('passes the selected browser handle through for saving back to that file', async () => {
    const file = { bytes: new Uint8Array([80, 75, 3, 4]), name: '업무.xlsx', handle: { name: '업무.xlsx' } };
    mocks.browserOpen.mockResolvedValue(file);
    await boot(); click('#startup-open');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ ...file, path: null }));
    expect(mocks.imported).toHaveBeenCalledOnce();
  });

  it('opens an empty TSV from the first screen as a blank spreadsheet', async () => {
    const file = { bytes: new Uint8Array(), name: '빈 시트.tsv', handle: { name: '빈 시트.tsv' } };
    mocks.browserOpen.mockResolvedValue(file);
    await boot(); click('#startup-open');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ ...file, path: null }));
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it.each([['ko','스프레드시트 준비 중…'],['en','Preparing Spreadsheet…']])(
    'waits for recovery/init to finish and prevents duplicate startup actions in %s', async (code,loading) => {
    localStorage.setItem('folio.ui.language',code);
    let finish!: () => void;
    mocks.ready = new Promise<void>(resolve => { finish = resolve; });
    await boot(); click('[data-startup-action="new-xlsx"]'); click('[data-startup-action="new-docx"]');
    await vi.waitFor(() => expect(mocks.imported).toHaveBeenCalledOnce());
    expect(document.querySelector('.startup-handoff')?.textContent).toBe(loading);
    expect(mocks.run).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledExactlyOnceWith('new-xlsx'));
    expect(document.querySelector('.startup-handoff')).toBeNull();
  });

  it('keeps About usable when its button moves into the editor during startup and back to the launcher',async()=>{
    let finish!:()=>void;
    mocks.ready=new Promise<void>(resolve=>{finish=resolve;});
    await boot();
    const {installLegalNotices}=await import('./legal-notices');
    const {startupSession}=await import('./startup-session');
    const launcher=document.querySelector<HTMLElement>('#officer-startup')!;
    const button=document.querySelector<HTMLButtonElement>('#officer-legal-button')!;
    const disabled=document.createElement('button');
    disabled.disabled=true;
    launcher.querySelector('.startup-main')!.append(disabled);
    click('[data-startup-action="new-docx"]');
    await vi.waitFor(()=>expect(mocks.imported).toHaveBeenCalledOnce());
    document.querySelector('#app')!.innerHTML='<nav><div class="menubar-right"></div></nav>';
    installLegalNotices();
    expect(document.querySelector('.menubar-right #officer-legal-button')).toBe(button);
    finish();
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalledOnce());
    expect(button.disabled).toBe(false);
    startupSession.home!();
    await Promise.resolve();
    expect(launcher.querySelector('.startup-menu #officer-legal-button')).toBe(button);
    const dialog=document.querySelector<HTMLDialogElement>('#officer-legal-dialog')!;
    dialog.showModal=vi.fn();
    button.click();
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(disabled.disabled).toBe(true);
  });

  it('removes the loading screen on an editor error', async () => {
    mocks.run.mockRejectedValueOnce(new Error('초기화 실패'));
    await boot(); click('[data-startup-action="new-hwpx"]');
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(document.querySelector('.startup-handoff')).toBeNull();
  });

  it.each([
    ['ko','빈 파일은 열 수 없습니다. 다시 시도해 주세요.'],
    ['en','This file is empty and can’t be opened. Please try again.'],
  ])('shows an invalid file error in %s and allows a later successful open', async (code,message) => {
    localStorage.setItem('folio.ui.language',code);
    mocks.browserOpen.mockResolvedValueOnce({ bytes: new Uint8Array(), name: '빈.xlsx' });
    await boot(); click('#startup-open');
    await vi.waitFor(() => expect(document.querySelector('#startup-status')!.textContent).toBe(message));
    expect(mocks.imported).not.toHaveBeenCalled();
    mocks.browserOpen.mockResolvedValueOnce({ bytes: new Uint8Array([80, 75]), name: '자료.xlsx' });
    click('#startup-open');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledOnce());
  });

  it('loads recovery on request without issuing a new-document action', async () => {
    mocks.draft.mockResolvedValue([{id:'first',name:'예전.md',time:100},{id:'next',name:'계속.md',time:20}]);
    let ready!:()=>void;
    mocks.ready=new Promise(resolve=>{ready=resolve;});
    await boot();
    await vi.waitFor(()=>expect(document.querySelectorAll('#startup-drafts strong')).toHaveLength(2));
    click('#startup-drafts .startup-file-row:nth-child(2) [data-startup-action="recover"]');
    expect((await import('./startup-session')).startupSession.recoveryId).toBe('next');
    ready();
    await vi.waitFor(() => expect(mocks.imported).toHaveBeenCalledOnce());
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('keeps template cancel on the launcher and opens only the chosen layout',async({onTestFinished})=>{
    // jsdom has a dialog element but no modal API.
    const prototype=HTMLDialogElement.prototype;
    for(const name of ['showModal','close'] as const){
      if(typeof prototype[name]==='function')continue;
      Object.defineProperty(prototype,name,{configurable:true,value:function(this:HTMLDialogElement,result=''){
        this.open=name==='showModal';
        if(!this.open){this.returnValue=result;this.dispatchEvent(new Event('close'));}
      }});
      onTestFinished(()=>{Reflect.deleteProperty(prototype,name);});
    }
    await boot();
    const choose=()=>click('[data-startup-action="new-template"]');
    choose();click('.template-list + .dialog-actions button');
    await vi.waitFor(()=>expect(document.querySelector('.template-list')).toBeNull());
    expect(mocks.imported).not.toHaveBeenCalled();
    choose();click('.template-choice');
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalledExactlyOnceWith('new-template','minutes'));
  });

  it('starts Markdown without claiming any existing draft', async()=>{
    mocks.draft.mockResolvedValue([{id:'current',name:'이전.md',time:100}]);
    await boot();click('[data-startup-action="new-md"]');
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalledExactlyOnceWith('new-md'));
    expect((await import('./startup-session')).startupSession.recoveryId).toBeUndefined();
  });

  it('reopens current bytes for a recent file, escapes its name and stays on the launcher on failure',async()=>{
    mocks.native=true;
    const item={name:'<업무>.md',path:'/폴더/<업무>.md',time:100};
    mocks.invoke.mockResolvedValueOnce([item]).mockRejectedValueOnce(new Error('파일 이동')).mockResolvedValueOnce({...item,bytes:[65]});
    await boot();await vi.waitFor(()=>expect(document.querySelector('#startup-history strong')?.textContent).toBe(item.name));
    expect(document.querySelector('#startup-history strong')!.children).toHaveLength(0);
    click('#startup-history button');
    await vi.waitFor(()=>expect(document.querySelector('#startup-status')?.textContent).toContain('파일 이동'));
    expect(mocks.imported).not.toHaveBeenCalled();click('#startup-history button');
    await vi.waitFor(()=>expect(mocks.open).toHaveBeenCalledExactlyOnceWith({...item,bytes:new Uint8Array([65])}));
    expect(mocks.invoke).toHaveBeenLastCalledWith('open_recent_document',{path:item.path});
  });

  it('keeps filename and error details intact when they contain translated commands',async()=>{
    mocks.native=true;
    localStorage.setItem('folio.ui.language','en');
    const name='회의 · 저장 · 검색 · 보고서.md',path='/docs/'+name;
    let reject!:(error:Error)=>void;
    const pending=new Promise<never>((_,fail)=>{reject=fail;});
    mocks.invoke.mockResolvedValueOnce([{path,name,time:100}]).mockReturnValueOnce(pending);
    await boot();
    await vi.waitFor(()=>expect(document.querySelector('#startup-history strong')?.textContent).toBe(name));
    click('#startup-history button');
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('open_recent_document',{path}));
    const status=document.querySelector('#startup-status')!;
    await Promise.resolve();
    const opening=status.textContent;
    reject(new Error('Cannot open '+name));
    await vi.waitFor(()=>expect(status.classList.contains('error')).toBe(true));
    expect(opening).toBe('Opening '+name+'…');
    expect(status.textContent).toContain('Cannot open '+name);
    const selector=document.querySelector<HTMLSelectElement>('#folio-language')!;
    selector.value='ko';selector.dispatchEvent(new Event('change'));
    expect(status.textContent).toBe('Cannot open '+name+' 다시 시도해 주세요.');
  });

  it('hides legacy internal paths while opening a recent file and keeps the original handle',async()=>{
    mocks.native=true;
    const path='/private/tmp/internal-8000/report.xlsx';
    let finish!:(v:null)=>void;
    const pending=new Promise<null>(resolve=>{finish=resolve;});
    mocks.invoke.mockResolvedValueOnce([{path,name:path,time:100}]).mockReturnValueOnce(pending);
    await boot();await vi.waitFor(()=>expect(document.querySelector('#startup-history strong')?.textContent).toBe('report.xlsx'));
    click('#startup-history button');
    await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('open_recent_document',{path}));
    expect(document.querySelector('#startup-status')?.textContent).toContain('report.xlsx');
    expect(document.querySelector('#officer-startup')?.outerHTML).not.toContain('internal-8000');
    finish(null);await pending;
  });

  it('routes macOS file menu actions to the editor after handoff',async()=>{
    mocks.native=true;await boot();const listener=mocks.window.listen.mock.calls[0][1];
    listener({payload:'new'});
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalledExactlyOnceWith('new-docx'));
    listener({payload:'home'});expect(mocks.run).toHaveBeenLastCalledWith('home');
    expect(mocks.window.destroy).not.toHaveBeenCalled();
  });

  it.each([
    ['ko-KR','en','ko'], ['en-US','ko','en'],
  ])('keeps Android native dialogs in the selected language on %s, including restart',async(device,chosen,changed)=>{
    const ua=vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 16)');
    const locale=vi.spyOn(navigator,'language','get').mockReturnValue(device);
    try{
      mocks.native=true;
      localStorage.setItem('folio.ui.language',chosen);
      await boot();
      expect(mocks.window.emit).toHaveBeenCalledWith('folio:language',chosen);
      expect(mocks.window.emit.mock.invocationCallOrder[0]).toBeLessThan(mocks.nativeListen.mock.invocationCallOrder[0]);
      const error='공유한 파일은 Folio에서 열 수 있는 문서 형식이 아닙니다.';
      const shown=(lang:string)=>lang==='en'?'Folio can’t open this type of shared file.':error;
      mocks.nativeListen.mock.calls[0][0].error(error);
      expect(document.querySelector('#startup-status')!.textContent).toContain(shown(chosen));
      const selector=document.querySelector<HTMLSelectElement>('#folio-language')!;
      selector.value=changed;selector.dispatchEvent(new Event('change'));
      expect(mocks.window.emit).toHaveBeenLastCalledWith('folio:language',changed);
      expect(document.querySelector('#startup-status')!.textContent).toContain(shown(changed));
      expect(localStorage.getItem('folio.ui.language')).toBe(changed);

      dispose?.();vi.resetModules();mocks.window.emit.mockClear();
      document.body.innerHTML='<div id="app"></div>';
      locale.mockReturnValue(chosen);
      await boot();
      expect(mocks.window.emit).toHaveBeenCalledWith('folio:language',changed);
      expect(mocks.window.onCloseRequested).not.toHaveBeenCalled();
    }finally{
      ua.mockRestore();locale.mockRestore();
      document.documentElement.classList.remove('android');
      document.documentElement.style.removeProperty('--viewport-height');
    }
  });

  it('distinguishes an Android picker selection from incoming VIEW and SEND documents',async()=>{
    const ua=vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 14)');
    try{
      mocks.native=true;
      const file={name:'저장 · 문서.md',path:'content://provider/doc/1',bytes:[65]};
      mocks.invoke.mockResolvedValueOnce(file);
      await boot();
      click('#startup-open');
      await vi.waitFor(()=>expect(mocks.open).toHaveBeenCalledOnce());
      expect(mocks.open.mock.calls[0][1]).not.toBe(true);
      const queue=mocks.nativeListen.mock.calls[0][0];
      await queue.open(file);
      await queue.open({...file,path:''});
      expect(mocks.open.mock.calls.slice(1).map(([doc,external])=>[doc.path,external])).toEqual([[file.path,true],['',true]]);
    }finally{
      ua.mockRestore();
      document.documentElement.classList.remove('android');
      document.documentElement.style.removeProperty('--viewport-height');
    }
  });

  it('handles cold and subsequent Finder requests with one native queue owner', async () => {
    mocks.native = true;
    await boot();
    const queue = mocks.nativeListen.mock.calls[0][0];
    expect((await import('./startup-session')).startupSession.ownsNativeOpen).toBe(true);
    expect(mocks.imported).not.toHaveBeenCalled();
    await queue.open({ name: '첫.xlsx', path: '/documents/첫.xlsx', bytes: [80, 75] });
    await queue.open({ name: '다음.docx', path: '/documents/다음.docx', bytes: [80, 75] });
    expect(mocks.imported).toHaveBeenCalledOnce();
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(mocks.open.mock.calls[0][0]).toMatchObject({ path: '/documents/첫.xlsx', bytes: new Uint8Array([80, 75]) });
    mocks.busy.mockReturnValueOnce(true);
    expect(queue.busy()).toBe(true);
    dispose?.(); dispose = undefined;
    expect(mocks.nativeStop).toHaveBeenCalledOnce();
  });
});

it('Linux Ctrl+Q uses the existing quit flow once and respects modal dialogs and composition',async()=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('Linux aarch64');
  try{
    mocks.native=true;
    await boot();
    const {startupSession}=await import('./startup-session');
    const quit=vi.fn(async()=>{});
    startupSession.requestQuit=quit;
    const send=(extra:KeyboardEventInit={})=>document.dispatchEvent(new KeyboardEvent('keydown',{
      bubbles:true,cancelable:true,ctrlKey:true,key:'ㅂ',code:'KeyQ',...extra,
    }));
    expect(send({isComposing:true})).toBe(true);
    expect(send({shiftKey:true})).toBe(true);
    const modal=document.createElement('dialog');modal.open=true;document.body.append(modal);
    expect(send()).toBe(true);
    modal.remove();
    expect(send()).toBe(false);
    expect(send({repeat:true})).toBe(false);
    expect(send({key:'a'})).toBe(true); // AZERTY Ctrl+A is select all
    platform.mockReturnValue('MacIntel');
    expect(send()).toBe(true);
    expect(quit).toHaveBeenCalledOnce();
  }finally{platform.mockRestore();}
});

it('resumes parked projects through the current document when quitting, before asking for decisions',async()=>{
  mocks.native=true;
  await boot();
  click('[data-startup-action="new-docx"]');
  await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalled());
  const {startupSession}=await import('./startup-session');
  const parked=document.createElement('dialog');
  parked.id='studio';document.body.append(parked);
  const close=vi.fn();parked.addEventListener('studio-command',close);
  await startupSession.requestQuit!();
  expect(mocks.run).toHaveBeenLastCalledWith('studio');
  expect(close).not.toHaveBeenCalled();
  mocks.run.mockImplementationOnce(async()=>{parked.open=true;});
  await startupSession.requestQuit!();
  expect(close).toHaveBeenCalledOnce();
  expect(close.mock.calls[0][0].detail).toBe('quit');
});

it('on Mac, closing the last document returns home and closing home hides the window until explicit Quit',async()=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
  try{
    mocks.native=true;await boot();
    const {startupSession}=await import('./startup-session');
    const nativeClose=mocks.window.onCloseRequested.mock.calls[0][0];
    const event={preventDefault:vi.fn()};
    click('[data-startup-action=new-docx]');
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalled());
    nativeClose(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(mocks.run).toHaveBeenLastCalledWith('home');
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    expect(mocks.window.hide).not.toHaveBeenCalled();
    startupSession.home!();
    nativeClose(event);
    expect(mocks.window.hide).toHaveBeenCalledOnce();
    click('#startup-close');
    expect(mocks.window.hide).toHaveBeenCalledTimes(2);
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    await startupSession.requestQuit!();
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
  }finally{platform.mockRestore();}
});
it('does not dismiss suspended projects on Mac window close, but reviews them on Quit',async()=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
  try{
    mocks.native=true;await boot();
    const parked=document.createElement('dialog');parked.id='studio';document.body.append(parked);
    const action=vi.fn();parked.addEventListener('studio-command',action);
    const close=mocks.window.onCloseRequested.mock.calls[0][0];
    close({preventDefault:vi.fn()});
    expect(mocks.window.hide).toHaveBeenCalledOnce();
    expect(action).not.toHaveBeenCalled();
    parked.open=true;
    close({preventDefault:vi.fn()});
    expect(action.mock.calls[0][0].detail).toBe('home');
    await (await import('./startup-session')).startupSession.requestQuit!();
    expect(action.mock.calls[1][0].detail).toBe('quit');
    expect(mocks.window.destroy).not.toHaveBeenCalled();
  }finally{platform.mockRestore();}
});
it('does not destroy the launcher when a hidden project changed during quit',async()=>{
  mocks.native=true;await boot();
  const {startupSession}=await import('./startup-session');
  const studio=document.createElement('dialog');studio.id='studio';document.body.append(studio);
  const approved=vi.fn(()=>false);
  await startupSession.requestQuit!(approved);
  expect(approved).toHaveBeenCalled();
  expect(mocks.window.destroy).not.toHaveBeenCalled();
  approved.mockReturnValue(true);
  await startupSession.requestQuit!(approved);
  expect(mocks.window.destroy).toHaveBeenCalledOnce();
});

it('lets the active document check the same project decisions after a save prompt',async()=>{
  mocks.native=true;await boot();
  click('[data-startup-action=new-docx]');
  await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalled());
  const {startupSession}=await import('./startup-session');
  const approved=vi.fn(()=>true);
  await startupSession.requestQuit!(approved);
  expect(mocks.quit).toHaveBeenCalledExactlyOnceWith(approved);
  expect(mocks.window.destroy).not.toHaveBeenCalled();
});

it.each(['pdf-mark-dialog','advanced-dialog'])('Mac Quit preserves unapplied input in %s until the user finishes the dialog',async kind=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('MacIntel');
  try{
    mocks.native=true;await boot();
    click('[data-startup-action=new-docx]');
    await vi.waitFor(()=>expect(mocks.run).toHaveBeenCalled());
    const modal=document.createElement('dialog'),field=document.createElement('textarea');
    modal.className=kind;
    modal.append(field);document.body.append(modal);modal.open=true;
    field.value='아직 적용하지 않은 한글';field.focus();field.setSelectionRange(3,6);
    // PDF's cancel handler discards the form and clears its dirty bit.
    const cancel=vi.fn((event:Event)=>{
      event.preventDefault();field.value='';modal.open=false;modal.remove();
    });
    modal.addEventListener('cancel',cancel);
    const nativeMenu=mocks.window.listen.mock.calls[0][1];
    nativeMenu({payload:'quit'});
    nativeMenu({payload:'quit'});
    expect(cancel).not.toHaveBeenCalled();
    expect(modal.open).toBe(true);
    expect(field.value).toBe('아직 적용하지 않은 한글');
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart,field.selectionEnd]).toEqual([3,6]);
    expect(mocks.quit).not.toHaveBeenCalled();
    expect(mocks.window.destroy).not.toHaveBeenCalled();
    modal.remove();
    nativeMenu({payload:'quit'});
    expect(mocks.quit).toHaveBeenCalledOnce();
  }finally{platform.mockRestore();}
});

it('waits for a nested Studio dialog before beginning the exit review',async()=>{
  mocks.native=true;await boot();
  const {startupSession}=await import('./startup-session');
  const studio=document.createElement('dialog'),sheet=document.createElement('dialog');
  studio.id='studio';studio.append(sheet);document.body.append(studio);
  studio.open=true;sheet.open=true;
  const action=vi.fn();studio.addEventListener('studio-command',action);
  await startupSession.requestQuit!();
  expect(sheet.open).toBe(true);
  expect(action).not.toHaveBeenCalled();
  expect(mocks.window.destroy).not.toHaveBeenCalled();
  sheet.open=false;
  await startupSession.requestQuit!();
  expect(action).toHaveBeenCalledOnce();
  expect(action.mock.calls[0][0].detail).toBe('quit');
});

it('keeps desktop close behavior on Linux',async()=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue('Linux aarch64');
  try{
    mocks.native=true;await boot();
    mocks.window.onCloseRequested.mock.calls[0][0]({preventDefault:vi.fn()});
    expect(mocks.window.destroy).toHaveBeenCalledOnce();
    expect(mocks.window.hide).not.toHaveBeenCalled();
  }finally{platform.mockRestore();}
});


it.each(['Linux aarch64','Win32','MacIntel'])('starts in English on %s without a saved language',async name=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue(name);
  const locale=vi.spyOn(navigator,'language','get').mockReturnValue('en-US');
  try{
    mocks.native=true;
    localStorage.removeItem('folio.ui.language');
    await boot();
    expect(mocks.window.emit).toHaveBeenCalledWith('folio:language','en');
    const selector=document.querySelector<HTMLSelectElement>('#folio-language')!;
    expect(selector.value).toBe('en');
    expect(selector.closest('[hidden],[inert]')).toBeNull();
    expect(selector.getAttribute('aria-label')).toBe('Language');
    const labels=[...document.querySelectorAll<HTMLElement>('#officer-startup button, #officer-startup input')].flatMap(
      el=>[el.textContent,el.title,el.getAttribute('aria-label'),el.getAttribute('placeholder')]);
    expect(labels.filter(value=>value&&/[가-힣]/.test(value))).toEqual([]);
    for(const menu of document.querySelectorAll<HTMLButtonElement>('.menubar [data-accelerator]')){
      menu.click();
      expect(document.querySelector('.explorer-popup')!.textContent).not.toMatch(/[가-힣]/);
    }
  }finally{platform.mockRestore();locale.mockRestore();}
});

it.each(['Linux aarch64','Win32','MacIntel'])('sends the initial and changed language to native dialogs on %s',async name=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue(name);
  try{
    mocks.native=true;localStorage.setItem('folio.ui.language','en');
    await boot();
    expect(mocks.window.emit).toHaveBeenCalledWith('folio:language','en');
    const search=document.querySelector<HTMLButtonElement>('button[data-go="search"]')!;
    const key=name==='MacIntel'?'⌘F':'Ctrl+F';
    expect(search.title).toBe(`Search (${key})`);
    const selector=document.querySelector<HTMLSelectElement>('#folio-language')!;
    selector.value='ko';selector.dispatchEvent(new Event('change'));
    expect(mocks.window.emit).toHaveBeenCalledWith('folio:language','ko');
    expect(search.title).toBe(`검색 (${key})`);
  }finally{platform.mockRestore();}
});
it.each([false,true])('only advertises image drops when the photo editor is installed (%s)',async packed=>{
  vi.doMock('./platform',async importOriginal=>({
    ...await importOriginal<typeof import('./platform')>(),hasStudio:()=>packed,
  }));
  try{
    localStorage.setItem('folio.ui.language','ko');
    await boot();
    const hint=()=>document.querySelector('.xp-details p')?.textContent;
    expect(Boolean(document.querySelector('.startup-studio'))).toBe(packed);
    expect(hint()).toBe(packed?'문서와 그림 파일을 이 창에 끌어 놓아 열 수 있습니다.':'문서를 이 창에 끌어 놓아 열 수 있습니다.');
    const select=document.querySelector<HTMLSelectElement>('#folio-language')!;
    select.value='en';select.dispatchEvent(new Event('change',{bubbles:true}));
    expect(hint()).toBe(packed?'Drop a document or image here to open it.':'Drop a document here to open it.');
  }finally{
    vi.doUnmock('./platform');
  }
});

it.each([false,true])('refreshes the details of the last focused or hovered item after a language switch (Studio %s)',async packed=>{
  vi.doMock('./platform',async importOriginal=>({
    ...await importOriginal<typeof import('./platform')>(),hasStudio:()=>packed,
  }));
  try{
    localStorage.setItem('folio.ui.language','en');
    await boot();
    const select=document.querySelector<HTMLSelectElement>('#folio-language')!;
    const details=()=>Array.from(document.querySelectorAll('.xp-details strong,.xp-details p'),el=>el.textContent);
    const choice=document.querySelector<HTMLButtonElement>(packed?'[data-studio="photo"]':'[data-startup-action="new-docx"]')!;
    if(packed)choice.dispatchEvent(new MouseEvent('mouseenter'));
    else choice.focus();
    const english=packed?['Photo editor','Layers · Retouch',expect.stringContaining('Brush')]:['Word document','DOCX'];
    expect(details()).toEqual(english);
    select.focus();
    select.value='ko';select.dispatchEvent(new Event('change'));
    expect(details()).toEqual(packed?['사진 편집','레이어 · 보정',expect.stringContaining('브러시')]:['Word 문서','DOCX']);
    select.value='en';select.dispatchEvent(new Event('change'));
    expect(details()).toEqual(english);
    expect(document.activeElement).toBe(select);
  }finally{vi.doUnmock('./platform');}
});

it.each(['Linux aarch64','Win32','MacIntel'])('uses the platform modifier in newly opened launcher menus in either language on %s',async name=>{
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue(name);
  try{
    localStorage.setItem('folio.ui.language','ko');
    await boot();
    const select=document.querySelector<HTMLSelectElement>('#folio-language')!;
    const modifier=name==='MacIntel'?'⌘':'Ctrl+';
    const keys=(accelerator:string)=>{
      click('.menubar [data-accelerator="'+accelerator+'"]');
      return Array.from(document.querySelectorAll('.explorer-popup kbd'),el=>el.textContent).filter(Boolean);
    };
    for(const language of ['ko','en','ko']){
      if(select.value!==language){select.value=language;select.dispatchEvent(new Event('change'));}
      expect(keys('F')).toEqual(['N','O','W'].map(key=>modifier+key));
      expect(keys('V')).toEqual([modifier+'F']);
      if(document.querySelector('.menubar [data-accelerator="T"]'))expect(keys('T')).toEqual([modifier+'K']);
    }
  }finally{platform.mockRestore();}
});

it.each([['ko','시트 편집기 시작 중…','통합 문서 읽는 중…','셀을 표시하는 중…'],
         ['en','Starting the spreadsheet editor…','Reading the workbook…','Displaying cells…']])(
  'shows real spreadsheet opening stages and retires the status after a failed open in %s',async(code,...labels)=>{
    localStorage.setItem('folio.ui.language',code);
    const filename='급여 <a>정산.xlsx';
    mocks.browserOpen.mockResolvedValueOnce({bytes:new Uint8Array([80,75]),name:filename});
    let stop!:(e:Error)=>void;
    mocks.open.mockImplementationOnce(()=>new Promise<void>((_,reject)=>{stop=reject;}));
    await boot();click('#startup-open');
    await vi.waitFor(()=>expect(mocks.open).toHaveBeenCalledOnce());
    const {startupSession}=await import('./startup-session');
    const banner=document.querySelector('.startup-handoff')!;
    expect(banner.textContent).toContain(filename);
    expect(banner.querySelector('a')).toBeNull();
    const progress=startupSession.sheetProgress!;
    for(const [i,step] of (['engine','read','render'] as const).entries()){
      progress(step);
      expect(banner.textContent).toContain(filename);
      expect(banner.querySelector('small')?.textContent).toBe(labels[i]);
    }
    stop(Error('bad workbook'));
    await vi.waitFor(()=>expect(banner.isConnected).toBe(false));
    expect(startupSession.sheetProgress).toBeUndefined();
    progress('render');
    expect(document.querySelector('.startup-handoff')).toBeNull();
  });


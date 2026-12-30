import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {openStudio,preferences} from './workspace';
import {loadPack,writeFile} from './files';
import * as shelf from './shelf';
import {language,setLanguage} from '../ui-language';

vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>false}));
const desktop=vi.hoisted(()=>({gpui:false}));
vi.mock('../gpui',()=>({get inGpui(){return desktop.gpui;}}));
vi.mock('./files',async importOriginal=>({
  ...await importOriginal<typeof import('./files')>(),
  loadPack:vi.fn(async()=>({packed:new ArrayBuffer(16),files:{}})),
  writeFile:vi.fn()
}));
const q=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!;
class Port {
  onmessage?: (event:{data:unknown})=>void|Promise<void>;
  postMessage=vi.fn();
  close=vi.fn();
  receive(data:unknown){return this.onmessage?.({data});}
}
let current:Port;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.mocked(writeFile).mockReset();
  vi.stubGlobal('MessageChannel',class {port1=current=new Port();port2=new Port();});
  HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  HTMLDialogElement.prototype.close=function(value){this.returnValue=value??'';this.open=false;this.dispatchEvent(new Event('close'));};
});
afterEach(()=>{
  q<HTMLDialogElement>('#studio-confirm')?.close('leave');
  q('#studio')?.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  q<HTMLDialogElement>('#studio-confirm')?.close('leave');
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('counts only visible time while waiting for a drawing surface in WebKit',async()=>{
  vi.useFakeTimers();
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const visibility=(value:boolean)=>{
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
  };
  try{
    openStudio('photo');
    const retry=q<HTMLButtonElement>('#studio-progress button');
    await vi.advanceTimersByTimeAsync(10000);
    visibility(true);
    await vi.advanceTimersByTimeAsync(70000);
    expect(retry.hidden).toBe(true);
    visibility(false);
    await vi.advanceTimersByTimeAsync(49999);
    expect(retry.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(retry.hidden).toBe(false);
    expect(q('#studio-progress').classList.contains('failed')).toBe(false);
    expect(q('#studio-progress span').textContent).toContain('준비 중');
    await current.receive({type:'ready'});
    expect(q('#studio-progress').hidden).toBe(true);
  }finally{hidden.mockRestore();vi.useRealTimers();}
});

it('keeps a slow 3D startup live and distinguishes it from a real engine error',async()=>{
  vi.useFakeTimers();
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const original=language();
  try{
    setLanguage('en',false);
    openStudio('solid');
    const stage=q('#studio-progress'), text=q('#studio-progress span');
    const retry=q<HTMLButtonElement>('#studio-progress button');
    expect(text.textContent).toContain('Loading');
    await current.receive({type:'connected'});
    expect(text.textContent).toContain('Starting');
    await vi.advanceTimersByTimeAsync(60001);
    expect(stage.classList.contains('failed')).toBe(false);
    expect(text.textContent).toContain('still');
    expect(retry.hidden).toBe(false);
    expect(loadPack).toHaveBeenCalledOnce();
    await current.receive({type:'failed',message:'boot'});
    expect(stage.classList.contains('failed')).toBe(true);
    expect(text.textContent).not.toMatch(/still|[가-힣]/);
    retry.click();
    expect(stage.classList.contains('failed')).toBe(false);
    expect(retry.hidden).toBe(true);
    expect(loadPack).toHaveBeenCalledTimes(2);
    await current.receive({type:'ready'});
    expect(stage.hidden).toBe(true);
  }finally{setLanguage(original,false);hidden.mockRestore();vi.useRealTimers();}
});

it('retries a failed Solid renderer on WebGL2 and sends the requested file only to the live frame',async()=>{
  const file=new File(['model'],'기어.sc');
  openStudio('solid',file);
  const first=current,oldFrame=q<HTMLIFrameElement>('#studio iframe');
  await first.receive({type:'connected'});
  await first.receive({type:'failed',message:'Script error.'});
  const fallback=current,frame=q<HTMLIFrameElement>('#studio iframe');
  expect(fallback).not.toBe(first);
  expect(first.close).toHaveBeenCalledOnce();
  expect(oldFrame.isConnected).toBe(false);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(new URL(frame.src).searchParams.has('webgl')).toBe(true);
  await first.receive({type:'ready'});
  expect(q('#studio-progress').hidden).toBe(false);
  const sent=()=>fallback.postMessage.mock.calls.map(([data])=>data).filter(data=>data.op==='open');
  await fallback.receive({type:'connected'});
  await fallback.receive({type:'ready'});
  await vi.waitFor(()=>expect(sent()).toHaveLength(1));
  expect(sent()[0].file).toBe(file);
  await fallback.receive({type:'reply',seq:sent()[0].seq,value:{confirmed:true}});
  await vi.waitFor(()=>expect(q('#studio-filename').textContent).toBe(file.name));
  expect(first.postMessage.mock.calls.some(([data])=>data.op==='open')).toBe(false);
  // A later launch can skip the failed probe. If this device subsequently
  // rejects WebGL as well, the next attempt should use automatic selection.
  const launch=()=>{
    q('#studio-new-tab').click();
    q('#studio-choose [data-studio=solid]').click();
    return new URL(q<HTMLIFrameElement>('#studio iframe:not([hidden])').src).searchParams;
  };
  expect(launch().has('webgl')).toBe(true);
  await current.receive({type:'connected'});
  await current.receive({type:'failed',message:'WebGL2 unavailable'});
  expect(launch().has('webgl')).toBe(false);
});

it('stops after one Solid renderer retry and never replaces an initialized or dirty session',async()=>{
  openStudio('solid');
  const failed={type:'failed',message:'WebGPU device unavailable'};
  await current.receive({type:'connected'});
  await current.receive(failed);
  await current.receive({type:'connected'});
  await current.receive(failed);
  expect(loadPack).toHaveBeenCalledTimes(2);
  expect(q('#studio-progress').classList.contains('failed')).toBe(true);
  q('#studio-progress button').click();
  const live=current;
  await live.receive({type:'connected'});
  await live.receive({type:'ready'});
  await live.receive({type:'dirty',dirty:true});
  await live.receive(failed);
  expect(current).toBe(live);
  expect(live.close).not.toHaveBeenCalled();
  expect(q('#studio-progress').classList.contains('failed')).toBe(true);
});

it('keeps a parked Solid bootstrap failure isolated from the current tab',async()=>{
  openStudio('solid');
  const parked=current,surface=q<HTMLIFrameElement>('#studio iframe');
  await parked.receive({type:'connected'});
  q('#studio-new-tab').click();
  await parked.receive({type:'failed',message:'Script error.'});
  expect(loadPack).toHaveBeenCalledOnce();
  expect(surface.hidden&&surface.isConnected&&surface.inert).toBe(true);
  q('[role=tab][data-tool=solid]').click();
  q('#studio-progress button').click();
  expect(loadPack).toHaveBeenCalledTimes(2);
  expect(new URL(q<HTMLIFrameElement>('#studio iframe').src).searchParams.has('webgl')).toBe(true);
});

it.each([
  ['cad','Script error.',false],
  ['solid','Invalid WebAssembly payload',false],
  ['solid','WebGPU device unavailable',true],
] as const)('leaves %s in place after %s when a renderer retry is unsafe or irrelevant',async(id,message,pending)=>{
  openStudio(id);
  const first=current;
  await first.receive({type:'connected'});
  if(pending)await first.receive({type:'input-pending'});
  await first.receive({type:'failed',message});
  expect(current).toBe(first);
  expect(loadPack).toHaveBeenCalledOnce();
  expect(q('#studio-progress').classList.contains('failed')).toBe(true);
  if(pending){
    q('#studio-progress button').click();
    expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(true);
    expect(first.close).not.toHaveBeenCalled();
  }
});

it('can leave a failed tab if a download stopped before producing bytes',async()=>{
  openStudio('photo');
  const engine=current;
  await engine.receive({type:'ready'});
  const surface=q<HTMLIFrameElement>('#studio iframe');
  await engine.receive({type:'saving'});
  q('#studio-new-tab').click();
  expect(surface.hidden).toBe(false);
  await engine.receive({type:'failed',message:'내보내기 실패'});
  await engine.receive({type:'saving'});
  expect(q('#studio-progress').classList.contains('failed')).toBe(true);
  q('#studio-new-tab').click();
  expect(surface.hidden&&surface.isConnected&&surface.inert).toBe(true);
  expect(engine.close).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
});

it('lets the user review a failed bake without retrying or silently discarding it',async()=>{
  openStudio('texture');
  const engine=current;
  await engine.receive({type:'connected'});
  await engine.receive({type:'ready'});
  await engine.receive({type:'dirty',dirty:true,baking:true,settled:true});
  q('.studio-tab-x').click();
  await engine.receive({type:'failed',message:'작업 중단'});
  expect(q('#studio-progress').classList.contains('failed')).toBe(true);
  // A late event from the stopped engine must not reinstate its busy state.
  await engine.receive({type:'dirty',dirty:false,baking:true,settled:true});
  q('#studio-progress button').click();
  const confirm=q<HTMLDialogElement>('#studio-confirm');
  expect(confirm.open).toBe(true);
  expect(q('#studio-retain').hidden).toBe(true);
  confirm.close('stay');
  expect(engine.close).not.toHaveBeenCalled();
  expect(current).toBe(engine);
  q('.studio-tab-x').click();
  expect(confirm.open).toBe(true);
  confirm.close('leave');
  expect(engine.close).toHaveBeenCalledOnce();
  expect(writeFile).not.toHaveBeenCalled();
});

it.each([true,false])('keeps a running bake open through mouse-up, then respects the final edit state %s',async dirty=>{
  const initial=language();
  setLanguage('ko',false);
  openStudio('texture');
  const engine=current,close=()=>q('.studio-tab-x').click();
  try{
    await engine.receive({type:'connected'});
    await engine.receive({type:'ready'});
    await engine.receive({type:'input-pending'});
    await engine.receive({type:'dirty',dirty:false,baking:true,settled:true});
    expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(true);
    close();
    expect(engine.close).not.toHaveBeenCalled();
    expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(false);
    expect(q('#studio-status').textContent).toContain('베이크');
    setLanguage('en',false);
    expect(q('#studio-status').title).toContain('cancel baking');
    // No second click, hover, or key is necessary to publish the finished job.
    await engine.receive({type:'dirty',dirty,baking:false,settled:true});
    expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(false);
    expect(q('#studio-status').textContent).toBe('Ready');
    close();
    if(dirty){
      expect(engine.close).not.toHaveBeenCalled();
      expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(true);
      q<HTMLDialogElement>('#studio-confirm').close('leave');
    }
    expect(engine.close).toHaveBeenCalledOnce();
    expect(writeFile).not.toHaveBeenCalled();
  }finally{
    await engine.receive({type:'dirty',dirty:false,baking:false,settled:true});
    setLanguage(initial,false);
  }
});

it.each([['photo','Photo editor'],['solid','3D modeling'],['cad','CAD drafting']] as const)(
  'updates a live %s frame without replacing it or sending language changes to an old port',async (tool,title)=>{
    const original=language();
    try{
      setLanguage('ko',false);
      openStudio(tool);
      const engine=current, frame=q<HTMLIFrameElement>('#studio iframe');
      const src=frame.src;
      const changes=()=>engine.postMessage.mock.calls.map(([value])=>value).filter(value=>value.type==='language');
      setLanguage('en',false);
      expect(q('#studio-progress span').textContent).toBe('Loading '+title+'…');
      expect(changes()).toEqual([]);
      await engine.receive({type:'connected'});
      await engine.receive({type:'ready'});
      expect(changes()).toEqual([{type:'language',value:'en',editorTitle:title}]);
      await engine.receive({type:'dirty',dirty:true,settled:true});
      setLanguage('ko',false);
      expect(changes()[1]).toMatchObject({value:'ko'});
      expect(q('#studio-status').textContent).toBe('준비됨');
      expect(q('#studio-status').title).toBe('준비됨');
      expect(frame.title).toMatch(/[가-힣]/);
      expect(frame.src).toBe(src);
      expect(q('#studio iframe')).toBe(frame);
      expect(loadPack).toHaveBeenCalledTimes(1);
      expect(engine.close).not.toHaveBeenCalled();
      q('#studio').dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
      q<HTMLDialogElement>('#studio-confirm').close('leave');
      expect(engine.close).toHaveBeenCalledOnce();
      setLanguage('en',false);
      expect(changes()).toHaveLength(2);
    }finally{setLanguage(original,false);}
  });

it('does not restart a stale loading timer after a tool switch or background completion',async()=>{
  vi.useFakeTimers();
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
  try{
    openStudio('photo');
    const picker=q<HTMLSelectElement>('#studio-switch');
    picker.value='vector';picker.dispatchEvent(new Event('change'));
    await current.receive({type:'ready'});
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(65000);
    expect(q('#studio-progress').hidden).toBe(true);
    expect(q<HTMLButtonElement>('#studio-palette-toggle').disabled).toBe(false);
  }finally{hidden.mockRestore();vi.useRealTimers();}
});

it('preserves rapid shortcuts while WebKit hands focus back to the canvas',async()=>{
  openStudio('photo');
  await current.receive({type:'ready'});
  const popup=q<HTMLDialogElement>('#studio-palette');
  const shortcut=(options:KeyboardEventInit={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{
    key:'P',code:'KeyP',shiftKey:true,metaKey:true,bubbles:true,cancelable:true,...options
  }));
  expect(shortcut({isComposing:true})).toBe(true);
  expect(popup.open).toBe(false);
  expect(shortcut()).toBe(false);
  expect(popup.open).toBe(true);
  expect(shortcut({code:'KeyW',key:'w',shiftKey:false})).toBe(true);
  popup.close();
  expect(shortcut()).toBe(false);
  popup.dispatchEvent(new Event('close'));
  expect(popup.open).toBe(true);
  popup.close();
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(shortcut()).toBe(true);
});

it('loads only one selected editor and ignores delayed messages from the previous instance',async()=>{
  openStudio();
  expect(loadPack).not.toHaveBeenCalled();
  q('[data-studio="photo"]').click();
  expect(loadPack).toHaveBeenCalledOnce();
  expect(q('iframe').getAttribute('sandbox')).toEqual('allow-scripts');
  const previous=current;
  await previous.receive({type:'connected'});
  await previous.receive({type:'ready'});
  const chooser=q<HTMLSelectElement>('#studio-switch');
  chooser.value='solid';chooser.dispatchEvent(new Event('change'));
  expect(previous.close).toHaveBeenCalledOnce();
  expect(loadPack).toHaveBeenCalledTimes(2);
  await previous.receive({type:'save',name:'old.png',bytes:new ArrayBuffer(20)});
  expect(writeFile).not.toHaveBeenCalled();
  expect(q('iframe').getAttribute('src')).toContain('engine=solid');
});
it('does not open another close prompt while a queued cancel is still in transit',async()=>{
  openStudio('cad');
  await current.receive({type:'ready'});
  await current.receive({type:'dirty',dirty:true});
  const request=()=>q('#studio').dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  request();
  const prompt=q<HTMLDialogElement>('#studio-confirm');
  expect(prompt.open).toBe(true);
  // Native dialog.close() clears open immediately and queues a close event.
  prompt.returnValue='stay';
  prompt.open=false;
  request();
  expect(prompt.open).toBe(false);
  prompt.dispatchEvent(new Event('close'));
  expect(q('#studio')).not.toBeNull();
  request();
  expect(prompt.open).toBe(true);
  prompt.close('leave');
  expect(q('#studio')).toBeNull();
});

it.each([
  ['ko',true,'저장됨'],['ko',false,'다운로드 요청됨'],
  ['en',true,'saved'],['en',false,'download requested'],
] as const)('reports the completed Studio file action in %s (GPUI %s)',async(lang,gpui,expected)=>{
  const original=language();
  desktop.gpui=gpui;
  try{
    setLanguage(lang,false);
    vi.mocked(writeFile).mockResolvedValueOnce('model.obj');
    openStudio('solid');
    await current.receive({type:'ready'});
    await current.receive({type:'save',name:'model.obj',bytes:new ArrayBuffer(16)});
    await vi.waitFor(()=>expect(q('#studio-status').textContent).toContain(expected));
  }finally{desktop.gpui=false;setLanguage(original,false);}
});

it('keeps cancelled bytes for retry after the engine has cleared its dirty flag',async()=>{
  vi.mocked(writeFile).mockResolvedValueOnce(null).mockResolvedValueOnce('도면.dxf');
  openStudio('cad');
  await current.receive({type:'ready'});
  const bytes=new ArrayBuffer(80);
  await current.receive({type:'save',name:'도면.dxf',bytes});
  await current.receive({type:'dirty',dirty:false});
  await vi.waitFor(()=>expect(q('#studio-retry').hidden).toBe(false));
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(true);
  expect(q('#studio-retain').hidden).toBe(true);
  expect(q('#studio-warning').textContent).toContain('저장을 마치지 않았습니다.');
  q<HTMLDialogElement>('#studio-confirm').close('stay');
  q('#studio-retry').click();
  await vi.waitFor(()=>expect(q('#studio-retry').hidden).toBe(true));
  expect(vi.mocked(writeFile).mock.calls[1][0].bytes).toBe(bytes);
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));expect(q('#studio')).toBeNull();
});
it('only offers supported document images after a successful export',async()=>{
  const insert=vi.fn().mockResolvedValue(1);
  vi.mocked(writeFile).mockResolvedValueOnce('cover.psd').mockResolvedValueOnce('표지.png');
  openStudio('photo',undefined,'docx',insert);
  await current.receive({type:'ready'});
  await current.receive({type:'save',name:'cover.psd',bytes:new ArrayBuffer(20)});
  expect(q('#studio-place').hidden).toBe(true);
  await current.receive({type:'save',name:'표지.png',bytes:new ArrayBuffer(20)});
  await vi.waitFor(()=>expect(q('#studio-place').hidden).toBe(false));
  q('#studio-place').click();await vi.waitFor(()=>expect(q('#studio-place').hidden).toBe(true));
  expect(insert).toHaveBeenCalledOnce();
  expect(insert.mock.calls[0][0].type).toBe('image/png');
});
it.each([true,false])('파일 열기 응답이 도착해야 파일명을 바꾼다 (성공 %s)',async success=>{
  const file=new File(['document'],'봄 전시.docx');
  openStudio('word',file);
  await current.receive({type:'ready'});
  const sent=()=>current.postMessage.mock.calls.map(c=>c[0]).find(data=>data.op==='open');
  await vi.waitFor(()=>expect(sent()).toBeDefined());
  const {seq}=sent();
  expect(q('#studio-status').textContent).toContain('여는 중');
  await current.receive({type:'reply',seq:seq+1,value:{confirmed:true}});
  expect(q('#studio-filename').textContent).toBe('');
  expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(true);
  await current.receive({type:'reply',seq,...(success?{value:{confirmed:true}}:{error:'문서 열기 오류'})});
  await vi.waitFor(()=>expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(false));
  expect(q('#studio-status').textContent).toContain(success?'열었습니다':'문서 열기 오류');
  expect(q('#studio-filename').textContent).toBe(success?file.name:'');
  expect(q('#studio-status').classList.contains('warning')).toBe(!success);
});
it('admits brush preferences but excludes projects and recent documents',()=>{
  const brush=['photocraft.preferences','x'.repeat(132590)];
  expect(preferences([['photo.preferences','{"recentFiles":["name.psd"],"theme":"dark"}']])).toEqual([['photo.preferences','{"theme":"dark"}']]);
  expect(preferences([brush,['session.sc','private'],['lastFileSetting','private'],['recentPref','private'],['locale',true],['theme','x'.repeat(300000)]])).toEqual([brush]);
});

it('편집기 내부 파일을 Folio의 한 줄 탭으로 선택하고 닫는다',async()=>{
  openStudio('word');
  const engine=current;
  let active=42;
  const docs=[7,42].map(id=>({id,name:'같은 문서',dirty:id===42,revision:1}));
  const events:string[]=[];
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    const {action,documentId,seq}=data;
    if(action)events.push(action+' '+documentId);
    if(action==='select')active=documentId;
    if(action==='close'){
      docs.splice(docs.findIndex(t=>t.id===documentId),1);active=docs[0].id;
    }
    void engine.receive({type:'reply',seq,value:{
      active:true,count:docs.length,tabs:structuredClone(docs),documentId:active,
      workspace:{id:active,items:structuredClone(docs)}
    }});
  });
  await engine.receive({type:'ready'});
  await engine.receive({type:'activity'});
  const tabs=()=>Array.from(document.querySelectorAll<HTMLButtonElement>('#studio [role=tab]'));
  await vi.waitFor(()=>expect(tabs()).toHaveLength(2));
  expect(q('#studio [aria-selected=true] .studio-tab-name').textContent).toBe('같은 문서.docx *');
  expect(q('#studio .studio-caption-text').textContent).toContain('문서 교정');
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q('#studio-close-title').textContent).toContain('문서 교정 · 문서 2개');
  expect(q('#studio-retain').textContent).toBe('2개 보관하고 닫기');
  q<HTMLDialogElement>('#studio-confirm').close('stay');
  expect(tabs()).toHaveLength(2);
  tabs()[0].click();
  await vi.waitFor(()=>expect(tabs()[0].getAttribute('aria-selected')).toBe('true'));
  expect(q('#studio-filename').textContent).toBe('같은 문서.docx');
  expect(q('#studio').querySelectorAll('iframe')).toHaveLength(1);
  q('#studio .menubar button').click();q('#studio [data-command=files]').click();
  await vi.waitFor(()=>expect(events).toContain('files 7'));
  q('#studio .menubar button').click();q('#studio .menubar button').click();
  expect(q('#studio .studio-popup').hidden).toBe(true);
  tabs()[1].querySelector<HTMLElement>('.studio-tab-x')!.click();
  await vi.waitFor(()=>expect(tabs()).toHaveLength(1));
  expect(events).toEqual(['select 7','files 7','close 42']);
  expect(engine.close).not.toHaveBeenCalled();
});
it('새 작업을 열어도 기존 편집기 상태를 유지하고 단축키로 돌아간다',async()=>{
  openStudio('solid');
  const engine=current;
  await engine.receive({type:'ready'});
  const surface=q<HTMLIFrameElement>('#studio iframe');
  q('#studio-new-tab').click();
  expect(surface.hidden&&surface.isConnected&&surface.inert).toBe(true);
  expect(engine.postMessage).toHaveBeenCalledWith({type:'surface-active',value:false});
  q('#studio-choose [data-kind=office]').click();
  expect(q('#studio-choose [data-group=art]').hidden).toBe(true);
  q('#studio-list').click();
  expect(q('#studio-choose').dataset.view).toBe('list');
  q('#studio-choose [data-studio=grid]').click();
  await current.receive({type:'ready'});
  document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',code:'Tab',ctrlKey:true,bubbles:true,cancelable:true}));
  expect(q('#studio [aria-selected=true]').dataset.tool).toBe('solid');
  expect(surface.isConnected&&!surface.hidden&&!surface.inert).toBe(true);
  const changes=()=>engine.postMessage.mock.calls.map(([message])=>message)
    .filter(message=>message.type==='surface-active').map(message=>message.value);
  expect(changes()).toEqual([false,true]);
  expect(document.activeElement).toBe(surface);
  const first=q('#studio [aria-selected=true]');
  first.focus();
  first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
  expect(q('#studio [aria-selected=true]').dataset.tool).toBe('grid');
  expect(document.activeElement).toBe(q('#studio [aria-selected=true]'));
  expect(surface.inert).toBe(true);
  expect(changes()).toEqual([false,true,false]);
  // Reproduce WebKit delivering an earlier editor focus after ArrowRight.
  surface.focus();
  await engine.receive({type:'surface-inactive'});
  expect(document.activeElement).toBe(q('#studio [aria-selected=true]'));
  const add=q('#studio-new-tab');
  add.focus();
  await engine.receive({type:'surface-inactive'});
  expect(document.activeElement).toBe(add);
  q('#studio [aria-selected=true]').focus();
  await engine.receive({type:'palette'});
  await engine.receive({type:'next-tab'});
  expect(q('#studio [aria-selected=true]').dataset.tool).toBe('grid');
  expect(document.activeElement).toBe(q('#studio [aria-selected=true]'));
  expect(q('#studio').textContent).not.toMatch(/SolidCraft|CADCraft/i);
  expect(engine.close).not.toHaveBeenCalled();
});

it('같은 도구에서 새 창마다 붙이는 제목 없음 번호를 통합하고 탭을 닫아도 유지한다',async()=>{
  openStudio('solid');
  const newFile=async()=>{
    const engine=current;
    engine.postMessage.mockImplementation(data=>{
      if(data.op==='state')void engine.receive({type:'reply',seq:data.seq,value:{active:true,workspace:{id:1,items:[{id:1,name:'Untitled-1',dirty:false}]}}});
    });
    await engine.receive({type:'ready'});
    await engine.receive({type:'activity'});
  };
  const add=()=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',metaKey:true,bubbles:true,cancelable:true}));
  const tabs=()=>Array.from(document.querySelectorAll('#studio .studio-tab-name'),el=>el.textContent);
  await newFile();add();await newFile();
  await vi.waitFor(()=>expect(tabs()).toEqual(['3D 설계 1','3D 설계 2']));
  q('#studio [role=tab] .studio-tab-x').click();
  expect(tabs()).toEqual(['3D 설계 2']);
  add();await newFile();
  await vi.waitFor(()=>expect(tabs()).toEqual(['3D 설계 2','3D 설계 3']));
});

it('상단은 활성 도구의 명령을 사용하고 접힌 세부 메뉴는 명시적으로 전환한다',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({'layer.demo':'레이어 시험'})})));
  openStudio('photo');
  const engine=current,visible:boolean[]=[],ran:string[]=[];
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    let value:unknown={active:true};
    if(data.op==='menus')visible.push(data.visible);
    if(data.op==='catalog')value=Array.from({length:25},(_,i)=>({
      id:'layer.'+(i||'demo'),enabled:true,label:'Layer '+i,params:'{}',aliases:[],menu:['Layer'],
      restricted:i===24?'금지':'',shortcut:'',inMenu:true,menuEnabled:true
    }));
    if(data.op==='execute'){ran.push(data.steps[0].id);value={done:1};}
    void engine.receive({type:'reply',value,seq:data.seq});
  });
  await engine.receive({type:'ready'});
  const menu=(text:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('#studio .menubar button'))
    .find(b=>b.textContent?.startsWith(text));
  expect(visible).toHaveLength(0);
  expect(menu('필터')).toBeTruthy();expect(menu('개체')).toBeUndefined();
  menu('레이어')!.click();
  const rows=()=>document.querySelectorAll<HTMLButtonElement>('.studio-popup [data-tool-action]');
  await vi.waitFor(()=>expect(rows()).toHaveLength(24));
  expect(rows()[0].textContent).toContain('레이어 시험');
  const input=q<HTMLInputElement>('.studio-popup input');
  input.value='시험';input.dispatchEvent(new Event('input'));
  expect(rows()).toHaveLength(1);
  rows()[0].click();await vi.waitFor(()=>expect(ran).toEqual(['layer.demo']));
  menu('보기')!.click();
  expect(document.querySelector('.studio-popup [data-command=toggle-menus]')).toBeNull();
  expect(visible).toEqual([]); // No command can materialise a second menubar.
  q('#studio-new-tab').click();
  q('#studio-choose [data-studio=vector]').click();
  await current.receive({type:'ready'});
  expect(menu('개체')).toBeTruthy();expect(menu('필터')).toBeUndefined();
  await new Promise(resolve=>setTimeout(resolve,100));
  expect(rows()).toHaveLength(0);
});

it('스프레드시트의 문서, 리본, 보기와 도움말을 하나의 상단 메뉴로 전환한다',async()=>{
  openStudio('grid');
  const engine=current,events:string[]=[];
  let active='Home',collapsed=false;
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.op==='ribbon'){
      events.push(data.action);
      collapsed=data.action==='@hide';
      if(!data.action.startsWith('@'))active=data.action;
    }
    const ribbon={tabs:['File','Home','View','Page Layout','Insert','Help','Chart Design','Insert'],active,collapsed,status:true};
    void engine.receive({type:'reply',seq:data.seq,value:{active:true,ribbon}});
  });
  await engine.receive({type:'ready'});await engine.receive({type:'activity'});
  const labels=()=>Array.from(document.querySelectorAll('#studio .menubar>button'),n=>n.firstChild!.textContent);
  const trigger=(label:string)=>document.querySelectorAll<HTMLButtonElement>('#studio .menubar>button')[labels().indexOf(label)].click();
  await vi.waitFor(()=>expect(labels()).toContain('삽입'));
  expect(new Set(labels()).size).toBe(labels().length);
  expect(labels().filter(l=>l==='파일')).toHaveLength(1);
  expect(document.querySelectorAll('#studio [role=tablist]')).toHaveLength(1);
  expect(q('#studio').classList.contains('inner-status')).toBe(true);
  trigger('보기');
  q('.studio-popup [data-command="group:View"]').click();
  await vi.waitFor(()=>expect(q('.current-group').textContent).toMatch(/^보기/));
  trigger('삽입');
  await vi.waitFor(()=>expect(q('.current-group').dataset.group).toBe('Insert'));
  q('#studio-fold').click();
  await vi.waitFor(()=>expect(q('#studio-fold').getAttribute('aria-expanded')).toBe('false'));
  await engine.receive({type:'toggle-band'});
  await vi.waitFor(()=>expect(q('#studio-fold').getAttribute('aria-expanded')).toBe('true'));
  expect(events).toEqual(['View','Insert','@hide','@show']);
  await engine.receive({type:'file-menu'});
  expect(q('.studio-popup').hidden).toBe(false);
  q('#studio-more').click();
  expect(q('.studio-popup').hidden).toBe(true);
  expect(q('#studio-more').getAttribute('aria-expanded')).toBe('true');
  document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  expect(q('#studio-more').getAttribute('aria-expanded')).toBe('false');
  expect(q('#studio')).toBeTruthy();
});

it.each(['film','pdf'] as const)('%s 작업 모드는 탭을 더 만들지 않고 같은 편집기에 전달한다',async id=>{
  openStudio(id);
  const engine=current,done:string[]=[];
  let mode=id==='pdf'?'all':'edit';
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.op==='mode'){mode=data.action;done.push(mode);}
    void engine.receive({type:'reply',seq:data.seq,value:{active:true,mode}});
  });
  await engine.receive({type:'ready'});await engine.receive({type:'activity'});
  const picker=q<HTMLSelectElement>('#studio-mode');
  await vi.waitFor(()=>expect(picker.hidden).toBe(false));
  const to=id==='pdf'?'sign':'export';
  picker.value=to;picker.dispatchEvent(new Event('change',{bubbles:true}));
  await vi.waitFor(()=>expect(done).toEqual([to]));
  expect(document.querySelectorAll('#studio .studio-tab')).toHaveLength(1);
  expect(picker.closest('.studio-navigation')).toBeTruthy();
  expect(engine.close).not.toHaveBeenCalled();
});

it('새로 연 프로젝트의 파일명은 그 탭에서만 유지하고 편집기에서 이름을 바꾸면 갱신한다',async()=>{
  openStudio('fig',new File(['board'],'포스터 수정본.figcraft'));
  const engine=current;
  const items=[{id:1,name:'봄 행사',dirty:false},{id:8,name:'Untitled',dirty:false}];
  let id=8;
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.action==='select')id=data.documentId;
    const value=data.op==='open'?{confirmed:true,opened:{id,name:'Untitled'}}:
      {active:true,workspace:{id,items:structuredClone(items)}};
    void engine.receive({type:'reply',seq:data.seq,value});
  });
  await engine.receive({type:'ready'});
  const file=()=>q('#studio-filename').textContent;
  await vi.waitFor(()=>expect(file()).toBe('포스터 수정본.figcraft'));
  const tab=(n:number)=>document.querySelectorAll<HTMLButtonElement>('.studio-tab')[n];
  await vi.waitFor(()=>expect(tab(1)?.title).toContain('포스터 수정본'));
  expect(tab(1).querySelector('.studio-tab-name')?.textContent).toBe('포스터 수정본');
  expect(document.title).not.toMatch(/figcraft/i);
  expect(file()).toBe('포스터 수정본.figcraft');
  tab(0).click();await vi.waitFor(()=>expect(file()).toBe('봄 행사'));
  tab(1).click();await vi.waitFor(()=>expect(file()).toBe('포스터 수정본.figcraft'));
  items[1].name='여름 행사';
  await engine.receive({type:'activity'});
  await vi.waitFor(()=>expect(file()).toBe('여름 행사'));
  expect(tab(1).title).toContain('여름 행사');
});

it('빠른 저장이나 문서 탭에 포커스가 남아도 명령 찾기 단축키를 처리한다',async()=>{
  openStudio('film');
  await current.receive({type:'ready'});
  for(const el of [q('[data-short=save]'),q('.studio-tab')]){
    el.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyP',key:'P',shiftKey:true,metaKey:true,bubbles:true,cancelable:true}));
    const palette=q<HTMLDialogElement>('#studio-palette');
    expect(palette.open).toBe(true);palette.close();
  }
});

it('guards an input that has not reached the engine yet without showing a false dirty title',async()=>{
  openStudio('pdf');
  const engine=current;
  await engine.receive({type:'ready'});
  await engine.receive({type:'input-pending'});
  expect(q('.studio-caption-text').textContent).not.toContain('*');
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(true);
  q<HTMLDialogElement>('#studio-confirm').close('stay');
  await engine.receive({type:'dirty',dirty:false,settled:true});
  expect(q('#studio-engine').textContent).not.toContain('수정됨');
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q('#studio')).toBeNull();
});
it('keeps a real edit protected after the following non-editing event',async()=>{
  openStudio('word');
  const engine=current;
  await engine.receive({type:'ready'});
  await engine.receive({type:'input-pending'});
  await engine.receive({type:'dirty',dirty:true,settled:true});
  await engine.receive({type:'input-pending'});
  expect(q('.studio-caption-text').textContent).toContain('*');
  await engine.receive({type:'dirty',dirty:true,settled:true});
  q('#studio')!.dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q<HTMLDialogElement>('#studio-confirm').open).toBe(true);
});


it('routes the same checkpoint to the active enabled button from the canvas and the workspace',async()=>{
  openStudio('grid');
  await current.receive({type:'ready'});
  const button=q<HTMLButtonElement>('#studio-store');
  const store=vi.fn();button.onclick=store;
  const send=(code:string,overrides:KeyboardEventInit={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{
    key:code.slice(3).toLowerCase(),code,metaKey:true,bubbles:true,cancelable:true,...overrides
  }));
  expect(send('KeyS',{ctrlKey:true})).toBe(false);
  expect(store).toHaveBeenCalledTimes(1);
  await current.receive({type:'checkpoint'});
  expect(store).toHaveBeenCalledTimes(2);
  expect(send('KeyS',{ctrlKey:true,repeat:true})).toBe(false);
  button.disabled=true;
  await current.receive({type:'checkpoint'});
  expect(store).toHaveBeenCalledTimes(2);
  expect(send('KeyO',{shiftKey:true})).toBe(true);
  expect(send('KeyW',{shiftKey:true})).toBe(true);
  expect(send('KeyT',{shiftKey:true})).toBe(true);
  expect(send('KeyW',{ctrlKey:true})).toBe(true);
  expect(q('#studio[open]')).toBeTruthy();
});

it('parks modified creative work without closing any tab, and resumes the same browsing contexts',async()=>{
  openStudio('cad',undefined,'docx');
  await current.receive({type:'ready'});
  const drawing=current,first=q('#studio iframe');
  q('#studio-new-tab').click();
  q('#studio [data-studio="solid"]').click();
  await current.receive({type:'ready'});
  const model=current;
  q('#studio-new-tab').click();
  q('#studio [data-studio="photo"]').click();
  await current.receive({type:'ready'});
  const photo=current;
  await photo.receive({type:'dirty',dirty:true});
  const frames=Array.from(document.querySelectorAll('#studio iframe'));
  expect(frames).toHaveLength(3);
  q('#studio-back').click();
  expect(q('#studio[open]')).toBeNull();
  expect(q('#studio-confirm[open]')).toBeNull();
  expect(first.isConnected).toBe(true);
  expect(photo.postMessage).toHaveBeenCalledWith({type:'surface-active',value:false});
  openStudio(undefined,undefined,'docx');
  expect(Array.from(document.querySelectorAll('#studio[open] iframe'))).toEqual(frames);
  expect(photo.postMessage).toHaveBeenCalledWith({type:'surface-active',value:true});
  q('#studio-back').click();
  openStudio('cad');
  expect(q('#studio iframe:not([hidden])')).toBe(first);
  q('#studio').dispatchEvent(new CustomEvent('studio-command',{detail:'close-all'}));
  expect(q('#studio-confirm[open]')).toBeTruthy();
  q<HTMLDialogElement>('#studio-confirm').close('stay');
  for(const tab of [photo,model,drawing])expect(tab.close).not.toHaveBeenCalled();
  expect(Array.from(document.querySelectorAll('#studio iframe'))).toEqual(frames);
});


it('forgets a closed host document and binds copies only to the current one',async()=>{
  const copy=vi.fn(async()=>new File(['one'],'old.docx'));
  const second=vi.fn(async()=>new File(['two'],'new.xlsx'));
  openStudio(undefined,undefined,'docx',undefined,false,undefined,undefined,{id:'word',name:'old.docx',textOnly:false,copy});
  expect(q('#studio-active-document').textContent).toContain('old.docx');
  q('#studio-back').click();
  expect(q('#studio-active-document').textContent).toBe('');
  expect(q<HTMLButtonElement>('#studio-active-document').onclick).toBeNull();
  openStudio(undefined,undefined,'sheet',undefined,false,undefined,undefined,{id:'grid',name:'new.xlsx',textOnly:false,copy:second});
  expect(q('#studio-active-document').textContent).toContain('new.xlsx');
  q('#studio-active-document').click();
  await vi.waitFor(()=>expect(second).toHaveBeenCalledOnce());
  expect(copy).not.toHaveBeenCalled();
});

it('문서에서 사진으로 복귀한 뒤 비활성 CAD 닫기를 취소하고 다시 닫아도 사진을 저장한다',async()=>{
  const dirty=async()=>{
    const port=current;
    port.postMessage.mockImplementation(data=>{
      if(data.type!=='rpc')return;
      const value=data.op==='capture'?{bytes:new ArrayBuffer(10),sources:[]}:{active:true,dirty:true,name:'프로젝트'};
      void port.receive({type:'reply',seq:data.seq,value});
    });
    await port.receive({type:'ready'});
    await port.receive({type:'dirty',dirty:true});
    return port;
  };
  openStudio('photo',undefined,'docx');
  const photo=await dirty();
  q('#studio-new-tab').click();q('#studio [data-studio=cad]').click();
  const cad=await dirty();
  q('#studio-new-tab').click();q('#studio [data-studio=solid]').click();
  const solid=await dirty();
  q('#studio-back').click();openStudio('photo',undefined,'docx');
  const selected=()=>q('.studio-tab[aria-selected=true]').dataset.tool;
  for(const choice of ['stay','leave']){
    q('.studio-tab[data-tool=cad] .studio-tab-x').click();
    q<HTMLDialogElement>('#studio-confirm[open]').close(choice);
    expect(selected()).toBe('photo');
  }
  expect(cad.close).toHaveBeenCalledOnce();
  let finish!:(name:string)=>void;
  vi.mocked(writeFile).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  q('#studio-save').click();
  await vi.waitFor(()=>expect(writeFile).toHaveBeenCalledOnce());
  expect(vi.mocked(writeFile).mock.calls[0][0].name).toBe('프로젝트.pcraft');
  expect(photo.postMessage).toHaveBeenCalledWith(expect.objectContaining({op:'capture',format:'pcraft'}));
  expect(solid.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({op:'capture'}));
  q('.studio-tab[data-tool=solid]').click();
  expect(selected()).toBe('photo');
  finish('프로젝트.pcraft');
  await vi.waitFor(()=>expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(false));
  expect(q('.studio-caption-text').textContent).toContain('*');
  const bytes=Uint8Array.of(24).buffer;
  vi.mocked(writeFile).mockResolvedValueOnce(null).mockResolvedValueOnce('사진.png');
  await photo.receive({type:'save',name:'사진.png',bytes});
  await vi.waitFor(()=>expect(q('#studio-retry').hidden).toBe(false));
  q('.studio-tab[data-tool=solid]').click();
  await photo.receive({type:'dirty',dirty:false});
  expect(selected()).toBe('solid');
  expect(q('#studio-retry').hidden).toBe(true);
  expect(q('.studio-caption-text').textContent).toContain('*');
  q('.studio-tab[data-tool=photo]').click();
  q('#studio-retry').click();
  await vi.waitFor(()=>expect(q('#studio-retry').hidden).toBe(true));
  expect(vi.mocked(writeFile).mock.calls[2][0].bytes).toBe(bytes);
  q('.studio-tab[data-tool=solid]').click();
  expect(q('.studio-caption-text').textContent).toContain('*');
});

it.each(['solid','cad'] as const)('마지막 %s 탭에 닫은 탭의 저장 이름을 남기지 않는다',async id=>{
  openStudio(id);
  const engine=current;
  const items=[{id:0,name:'첫 초안',dirty:true},{id:1,name:'둘째 설계',dirty:false}];
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.action==='close')items.pop();
    const active=items.at(-1)!;
    const value=data.op==='capture'?{bytes:new ArrayBuffer(10),sources:[]}:
      {active:true,dirty:true,name:active.name,workspace:{id:active.id,items:structuredClone(items)}};
    void engine.receive({type:'reply',seq:data.seq,value});
  });
  await engine.receive({type:'ready'});await engine.receive({type:'activity'});
  await vi.waitFor(()=>expect(q('#studio-filename').textContent).toBe('둘째 설계'));
  q('#studio-new-tab').click();q('#studio [data-studio=photo]').click();
  await current.receive({type:'ready'});
  q('.studio-tab[title^="둘째 설계"] .studio-tab-x').click();
  await vi.waitFor(()=>expect(document.querySelectorAll('.studio-tab')).toHaveLength(2));
  expect(q('.studio-tab[aria-selected=true]').dataset.tool).toBe('photo');
  q('.studio-tab[data-tool='+id+']').click();
  expect(q('#studio-filename').textContent).toBe('첫 초안');
  const name='첫 초안.'+(id==='cad'?'dxf':'sc');
  vi.mocked(writeFile).mockResolvedValueOnce(name);
  q('#studio-save').click();
  await vi.waitFor(()=>expect(writeFile).toHaveBeenCalledOnce());
  expect(vi.mocked(writeFile).mock.calls[0][0].name).toBe(name);
});

// The image encoder reads the active tab. Encode its ID as the first byte so
// a stale filename or recovery slot cannot conceal the wrong picture.
async function photoPair(){
  openStudio('photo');
  const engine=current;
  const items=[{id:7,name:'원본',dirty:true},{id:8,name:'다른 사진',dirty:true}];
  const editor={active:items[0],onCapture:()=>{},pause:false,resume:undefined as (()=>void)|undefined};
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.action==='select')editor.active=items.find(t=>t.id===data.documentId)!;
    if(data.op==='capture')editor.onCapture();
    const active=editor.active;
    const value=data.op==='capture'?{bytes:Uint8Array.of(active.id).buffer,sources:[]}:
      {active:{...active,width:1,height:1,revision:2},dirty:true,workspace:{id:active.id,items}};
    const reply=()=>void engine.receive({type:'reply',seq:data.seq,value});
    if(data.op==='state'&&editor.pause){editor.pause=false;editor.resume=reply;}
    else reply();
  });
  await engine.receive({type:'ready'});await engine.receive({type:'activity'});
  return {editor,second:items[1]};
}

it.each(['keep','replace'] as const)('다른 탭을 저장할 때 이전 재시도 사본을 묻지 않고 교체하지 않는다 (%s)',async choice=>{
  const {editor,second}=await photoPair();
  await vi.waitFor(()=>expect(document.querySelectorAll('.studio-tab')).toHaveLength(2));
  vi.mocked(writeFile).mockResolvedValueOnce(null).mockResolvedValueOnce('내보내기.png');
  const first=Uint8Array.of(7,42).buffer;
  await current.receive({type:'save',name:'원본.png',bytes:first});
  const retry=q<HTMLButtonElement>('#studio-retry');
  await vi.waitFor(()=>expect(retry.hidden).toBe(false));
  expect(retry.title).toContain('원본.png');
  expect(retry.textContent).toContain('이전 사본');
  q('.studio-tab[aria-selected=false]').click();
  await vi.waitFor(()=>expect(editor.active).toBe(second));
  const save=q<HTMLButtonElement>('#studio-save');
  await vi.waitFor(()=>expect(save.disabled).toBe(false));
  save.click();
  const question=q<HTMLDialogElement>('#studio-replace-retry');
  await vi.waitFor(()=>expect(question.open).toBe(true));
  expect(question.textContent).toContain('원본.png');
  expect(question.textContent).toContain('다른 사진');
  expect(vi.mocked(writeFile)).toHaveBeenCalledTimes(1);
  question.close(choice);
  await vi.waitFor(()=>expect(save.disabled).toBe(false));
  if(choice==='keep'){
    expect(vi.mocked(writeFile)).toHaveBeenCalledTimes(1);
    expect(retry.hidden).toBe(false);
    retry.click();
    await vi.waitFor(()=>expect(retry.hidden).toBe(true));
    expect(vi.mocked(writeFile).mock.calls[1][0].bytes).toBe(first);
    expect(q('#studio-status').textContent).toContain('이전 사본');
  }else{
    expect(retry.hidden).toBe(true);
    expect(Array.from(new Uint8Array(vi.mocked(writeFile).mock.calls[1][0].bytes))).toEqual([8]);
  }
  expect(editor.active).toBe(second);
  expect(q('.studio-tab[aria-selected=true]').title).toContain('다른 사진');
  expect(vi.mocked(writeFile)).toHaveBeenCalledTimes(2);
});

it('복구용 조회 중 사진을 바꾸면 새 사진을 이전 사진 복구본에 쓰지 않는다',async()=>{
  vi.useFakeTimers();
  const store=vi.spyOn(shelf,'putEntry').mockResolvedValue({key:'auto',kind:'auto',tool:'photo',name:'',time:0,size:1});
  try{
    const {editor}=await photoPair();
    await vi.advanceTimersByTimeAsync(300);
    editor.pause=true;
    await vi.advanceTimersByTimeAsync(11700);
    expect(editor.resume).toBeDefined();
    q('.studio-tab[aria-selected=false]').click();
    editor.resume!();
    await vi.advanceTimersByTimeAsync(12001);
    const entries=store.mock.calls.map(([,kind,out,slot])=>[kind,out.name,new Uint8Array(out.bytes)[0],slot?.split('-').at(-1)]);
    expect(entries).toEqual([['auto','다른 사진.pcraft',8,'8']]);
  }finally{store.mockRestore();vi.useRealTimers();}
});

it.each(['save','send'])('사진 %s 중 프레임 내부에서 다른 사진이 열리면 이전 이름으로 저장하지 않는다',async action=>{
  const {editor,second}=await photoPair();
  await vi.waitFor(()=>expect(document.querySelectorAll('.studio-tab')).toHaveLength(2));
  if(action==='save')editor.onCapture=()=>{editor.active=second;};
  q('#studio-'+action).click();
  if(action==='send'){
    await vi.waitFor(()=>expect(q<HTMLDialogElement>('#studio-delivery').open).toBe(true));
    editor.active=second;
    q('#studio-delivery .studio-form-actions button:last-child').click();
  }
  await vi.waitFor(()=>expect(q<HTMLButtonElement>('#studio-save').disabled).toBe(false));
  expect(writeFile).not.toHaveBeenCalled();
  if(action==='send')q<HTMLDialogElement>('#studio-delivery').close();
  vi.mocked(writeFile).mockResolvedValueOnce('다른 사진.pcraft');
  q('#studio-save').click();
  await vi.waitFor(()=>expect(writeFile).toHaveBeenCalledOnce());
  expect(vi.mocked(writeFile).mock.calls[0][0]).toEqual({name:'다른 사진.pcraft',bytes:Uint8Array.of(8).buffer});
});

it.each(['Win32','Linux x86_64','MacIntel'])('shows only available photo shortcuts on %s',async name=>{
  const original=language();
  const platform=vi.spyOn(navigator,'platform','get').mockReturnValue(name);
  try{
    setLanguage('ko',false);
    openStudio('photo');
    await current.receive({type:'connected'});
    await current.receive({type:'ready'});
    for(const lang of ['ko','en'] as const){
      setLanguage(lang,false);
      const hint=q('#studio-tip').textContent;
      expect(hint).toContain(lang==='ko'?'편집 → 자유 변형':'Edit → Free transform');
      expect(hint).not.toMatch(/⌘T|Ctrl\+T/);
      expect(q('#studio-info').textContent).toContain(name==='MacIntel'?'⇧⌘P':'Ctrl+Shift+P');
    }
  }finally{platform.mockRestore();setLanguage(original,false);}
});

it.each([true,false])('사진을 전달할 때 첫 화면은 읽기 결과가 오기 전까지 가린다 (성공 %s)',async success=>{
  openStudio('photo',new File(['pixels'],'작업 사진.png'));
  const engine=current;
  let seq:number|undefined;
  engine.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.op==='open'){seq=data.seq;return;}
    void engine.receive({type:'reply',seq:data.seq,value:{}});
  });
  await engine.receive({type:'ready'});
  await vi.waitFor(()=>expect(seq).toBeDefined());
  const progress=q('#studio-progress');
  expect(progress.hidden).toBe(false);
  expect(progress.textContent).toContain('작업 사진.png');
  expect(q<HTMLButtonElement>('#studio-send').disabled).toBe(true);
  await engine.receive({type:'reply',seq,...(success
    ?{value:{confirmed:true,opened:{id:1,name:'작업 사진.png'}}}
    :{error:'사진을 열지 못했습니다.'})});
  await vi.waitFor(()=>expect(progress.hidden).toBe(true));
  expect(q('#studio-status').classList.contains('warning')).toBe(!success);
  expect(q('#studio-filename').textContent).toBe(success?'작업 사진.png':'');
});

it.each(['clean','discard','cancel','blocked','save-picker-cancel'] as const)(
  'closes a sibling by ID, respects a pending prompt and preserves the original selection (%s)',async outcome=>{
    openStudio('word');
    const engine=current;
    let active=31,prompt=false;
    const docs=[31,8,79].map(id=>({id,name:'이름이 같은 문서',dirty:id===79&&outcome!=='clean',revision:1}));
    const events:string[]=[];
    const remove=()=>{docs.pop();active=8;};
    engine.postMessage.mockImplementation(data=>{
      if(data.type!=='rpc')return;
      const {action,documentId,seq}=data;
      if(action)events.push(action+' '+documentId);
      if(action==='select')active=documentId;
      if(action==='close'){
        active=documentId;
        if(outcome==='clean')remove();
        else if(outcome!=='blocked')prompt=true;
      }
      void engine.receive({type:'reply',seq,value:{
        active:true,count:docs.length,tabs:structuredClone(docs),documentId:active,
        workspace:{id:active,items:structuredClone(docs)},closePending:prompt
      }});
    });
    await engine.receive({type:'ready'});
    await engine.receive({type:'activity'});
    const tabs=()=>Array.from(document.querySelectorAll<HTMLButtonElement>('#studio [role=tab]'));
    const busy=()=>q<HTMLButtonElement>('#studio-save').disabled;
    await vi.waitFor(()=>expect(tabs()).toHaveLength(3));
    const first=tabs()[0],last=tabs()[2];
    last.focus();
    last.querySelector<HTMLElement>('.studio-tab-x')!.click();
    await vi.waitFor(()=>expect(events[0]).toBe('close 79'));
    if(prompt){
      await vi.waitFor(()=>expect(last.getAttribute('aria-selected')).toBe('true'));
      expect(busy()).toBe(true);
      expect(document.activeElement).toBe(q('#studio iframe'));
      expect(events).toEqual(['close 79']);
      if(outcome==='discard')remove();
      if(outcome==='save-picker-cancel'){
        vi.mocked(writeFile).mockResolvedValueOnce(null);
        await engine.receive({type:'saving'});
        await engine.receive({type:'save',name:'copy.docx',bytes:new ArrayBuffer(4)});
      }
      prompt=false;
    }
    await vi.waitFor(()=>expect(busy()).toBe(false),{timeout:2500});
    if(outcome==='blocked'||outcome==='save-picker-cancel'){
      expect(events).toEqual(['close 79']);
      expect(last.getAttribute('aria-selected')).toBe('true');
      if(outcome==='save-picker-cancel')expect(q('#studio-status').textContent).toContain('취소');
      return;
    }
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(tabs()).toHaveLength(outcome==='cancel'?3:2);
    expect(events).toEqual(['close 79','select 31']);
    if(outcome==='cancel')expect(last.isConnected).toBe(true);
  });


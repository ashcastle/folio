import {readFileSync} from 'node:fs';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {startupSession} from '../startup-session';
import {language,setLanguage} from '../ui-language';
import {openStudio} from './workspace';

vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>false}));
vi.mock('./files',async original=>({
  ...await original<typeof import('./files')>(),
  loadPack:vi.fn(async()=>({packed:new ArrayBuffer(16),files:{}})),
}));

class Port {
  onmessage?: (event:{data:unknown})=>Promise<void>|void;
  postMessage=vi.fn();
  close=vi.fn();
  send(data:unknown){return this.onmessage?.({data});}
}
let current:Port;
const q=<T extends HTMLElement=HTMLElement>(selector:string)=>document.querySelector<T>(selector)!;
const studio=()=>q<HTMLDialogElement>('#studio');
const prompt=()=>q<HTMLDialogElement>('#studio-confirm');
const command=(detail:string)=>studio().dispatchEvent(new CustomEvent('studio-command',{detail}));
const tabs=()=>Array.from(document.querySelectorAll<HTMLButtonElement>('#studio [role=tab]'));
const frames=()=>Array.from(document.querySelectorAll('#studio iframe'));

beforeEach(()=>{
  vi.stubGlobal('MessageChannel',class {port1=current=new Port();port2=new Port();});
  HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  HTMLDialogElement.prototype.close=function(value){
    if(!this.open)return;
    if(value!==undefined)this.returnValue=value;
    this.open=false;
    this.dispatchEvent(new Event('close'));
  };
  startupSession.requestQuit=vi.fn(async()=>{});
});
afterEach(()=>{
  if(studio()&&!studio().open)openStudio();
  if(prompt()?.open)prompt().close('stay');
  if(studio())command('close-all');
  for(let i=0;i<5&&prompt()?.open;i++)prompt().close('leave');
  startupSession.requestQuit=undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function threeTabs(){
  openStudio('cad');
  const cad=current;
  await cad.send({type:'ready'});
  command('new-tab');q('#studio [data-studio=solid]').click();
  const solid=current;
  await solid.send({type:'ready'});
  command('new-tab');q('#studio [data-studio=photo]').click();
  const photo=current;
  await photo.send({type:'ready'});
  await photo.send({type:'dirty',dirty:true});
  tabs()[0].click();
  return {cad,solid,photo};
}

it.each(['close-all','quit'])('%s 검토 도중 앞 탭의 늦은 변경만 다시 확인하고 취소하면 모두 남긴다',async mode=>{
  const {cad,solid,photo}=await threeTabs();
  const original=frames();
  command(mode);
  expect(prompt().open).toBe(true);
  expect(q('[aria-selected=true].studio-tab').dataset.tool).toBe('photo');
  await cad.send({type:'dirty',dirty:true,settled:true});
  prompt().close('leave');
  expect(startupSession.requestQuit).not.toHaveBeenCalled();
  expect(prompt()?.open).toBe(true);
  expect(q('[aria-selected=true].studio-tab').dataset.tool).toBe('cad');
  prompt().close('stay');
  expect(frames()).toEqual(original);
  for(const port of [cad,solid,photo])expect(port.close).not.toHaveBeenCalled();

  command(mode);
  prompt().close('leave');
  expect(q('[aria-selected=true].studio-tab').dataset.tool).toBe('photo');
  prompt().close('leave');
  if(mode==='quit'){
    expect(startupSession.requestQuit).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    const approved=vi.mocked(startupSession.requestQuit!).mock.calls[0][0]!;
    expect(approved()).toBe(true);
    expect(studio().open).toBe(false);
    expect(frames()).toEqual(original);
    await solid.send({type:'dirty',dirty:true});
    expect(approved()).toBe(false);
  }else{
    expect(studio()).toBeNull();
    for(const port of [cad,solid,photo])expect(port.close).toHaveBeenCalledOnce();
  }
});

it('검토 뒤 처음 도착한 입력을 수정 표시가 생기기 전에도 보호한다',async()=>{
  const {solid}=await threeTabs();
  command('close-all');
  await solid.send({type:'input-pending'});
  prompt().close('leave');
  expect(prompt()?.open).toBe(true);
  expect(q('[aria-selected=true].studio-tab').dataset.tool).toBe('solid');
  expect(document.title).not.toContain('*');
  prompt().close('leave');
  expect(studio()).toBeNull();
});

it('native 닫기는 명령 찾기만 닫고 다음 요청에서 활성 탭을 닫는다',async()=>{
  const {cad}=await threeTabs();
  const palette=q<HTMLDialogElement>('#studio-palette');
  palette.showModal();
  command('quit');
  expect(palette.open).toBe(true);
  expect(startupSession.requestQuit).not.toHaveBeenCalled();
  command('home');
  expect(palette.open).toBe(false);
  expect(cad.close).not.toHaveBeenCalled();
  expect(tabs()).toHaveLength(3);
  command('home');
  expect(cad.close).toHaveBeenCalledOnce();
  expect(tabs()).toHaveLength(2);
});

it('Studio를 다시 방문하면 이전 종료 승인이 더 이상 유효하지 않다',async()=>{
  await threeTabs();
  command('quit');
  prompt().close('leave');
  const approved=vi.mocked(startupSession.requestQuit!).mock.calls[0][0]!;
  expect(approved()).toBe(true);
  openStudio();
  expect(approved()).toBe(false);
  command('return');
  expect(approved()).toBe(false);
  expect(frames()).toHaveLength(3);
});

it('확인창이 닫힌 뒤 close 이벤트가 지연돼도 새 요청이 이전 결정을 가져가지 않는다',async()=>{
  await threeTabs();
  command('close-all');
  const original=prompt();
  original.returnValue='stay';
  original.open=false;
  command('quit');
  expect(prompt().open).toBe(false);
  original.dispatchEvent(new Event('close'));
  expect(tabs()).toHaveLength(3);
  expect(startupSession.requestQuit).not.toHaveBeenCalled();
  command('home');
  prompt().close('leave');
  expect(tabs()).toHaveLength(2);
  expect(startupSession.requestQuit).not.toHaveBeenCalled();
});

it('다른 탭의 닫기 버튼이 현재 편집기를 바꾸지 않고 Delete 후에도 키보드로 탭을 이동한다',async()=>{
  const {cad,solid}=await threeTabs();
  tabs()[1].querySelector<HTMLElement>('.studio-tab-x')!.click();
  expect(solid.close).toHaveBeenCalledOnce();
  expect(q('[aria-selected=true].studio-tab').dataset.tool).toBe('cad');
  const selected=tabs()[0];
  selected.focus();
  selected.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
  expect(cad.close).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(tabs()[0]);
});

it('Studio 접근성 이름이 기존 편집기를 유지한 채 언어 전환을 따라간다',()=>{
  const initial=language();
  try{
    setLanguage('en',false);
    openStudio('photo');
    const root=studio(),frame=frames()[0];
    expect(root.getAttribute('aria-label')).toBe('Folio Studio');
    command('return');
    setLanguage('ko',false);
    openStudio();
    expect(studio()).toBe(root);
    expect(frames()[0]).toBe(frame);
    expect(root.getAttribute('aria-label')).toBe('Folio 창작 도구');
    command('home');
    setLanguage('en',false);
    expect(root.getAttribute('aria-label')).toBe('Folio 창작 도구');
  }finally{setLanguage(initial,false);}
});

it.each(['MacIntel','Win32','Linux x86_64'])('%s에서 탭 이름과 창 메뉴의 파일명은 보존하고 닫기 단축키와 접근성 이름만 바꾼다',async platform=>{
  const initial=language(),mock=vi.spyOn(navigator,'platform','get').mockReturnValue(platform);
  try{
    setLanguage('ko',false);openStudio('photo');
    const photo=current,doc={id:1,name:'저장 ⌘W.psd',dirty:false};
    photo.postMessage.mockImplementation(data=>{
      if(data.op==='state')void photo.send({type:'reply',seq:data.seq,value:{
        active:{...doc,revision:1,width:20,height:30},workspace:{id:1,items:[doc]}
      }});
    });
    await photo.send({type:'ready'});await photo.send({type:'activity'});
    await vi.waitFor(()=>expect(tabs()[0].title).toContain(doc.name));
    const tab=tabs()[0],shortcut=platform==='MacIntel'?'⌘W':'Ctrl+W';
    for(const locale of ['ko','en','ko'] as const){
      setLanguage(locale,false);
      expect(q('.studio-tabs').getAttribute('aria-label')).toBe(locale==='en'?'Open projects':'열린 작업');
      expect(q('.studio-tab-x').title).toBe((locale==='en'?'Close tab':'탭 닫기')+' ('+shortcut+')');
      expect(tabs()[0]).toBe(tab);
      expect(q('.studio-tab-name').textContent).toBe(doc.name);
      q('[data-menu-key=W]').click();await Promise.resolve();
      expect(q('.studio-popup [data-command=tab-0]').textContent).toContain(doc.name);
      q('[data-menu-key=W]').click();
    }
  }finally{mock.mockRestore();setLanguage(initial,false);}
});

it('사진 레이어 메뉴의 명령 검색창은 입력한 검색어를 유지하고 표시 언어만 바꾼다',async()=>{
  const initial=language();
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({})})));
  try{
    setLanguage('en',false);openStudio('photo');
    const photo=current;
    photo.postMessage.mockImplementation(data=>{
      if(data.type!=='rpc')return;
      const value=data.op==='catalog'?Array.from({length:17},(_,i)=>({
        id:'layer.item'+i,enabled:true,label:'Layer '+i,params:'{}',aliases:[],menu:['Layer'],shortcut:''
      })):{active:true};
      void photo.send({type:'reply',seq:data.seq,value});
    });
    await photo.send({type:'ready'});q('[data-menu-key=L]').click();
    await vi.waitFor(()=>expect(q('.studio-popup input')).toBeTruthy());
    const input=q<HTMLInputElement>('.studio-popup input');
    input.value='저장 ⌘W';input.dispatchEvent(new Event('input'));
    for(const locale of ['en','ko','en'] as const){
      setLanguage(locale,false);await Promise.resolve();
      expect(input.isConnected).toBe(true);
      expect(input.placeholder).toBe(locale==='en'?'Search Layer commands':'레이어 명령 찾기');
      expect(input.getAttribute('aria-label')).toBe(input.placeholder);
      expect(input.value).toBe('저장 ⌘W');
    }
  }finally{setLanguage(initial,false);}
});

it('늦은 첫 버전과 초점 이동은 재확인하지 않고 이후 같은 사진의 변경은 종료를 막는다',async()=>{
  openStudio('photo');
  const photo=current;
  await photo.send({type:'ready'});
  await photo.send({type:'dirty',dirty:true});
  command('quit');
  expect(prompt().open).toBe(true);
  let revision=7;
  const doc={id:9,name:'행사.psd',dirty:true};
  photo.postMessage.mockImplementation(data=>{
    if(data.op==='state')void photo.send({type:'reply',seq:data.seq,value:{
      active:{...doc,revision,width:20,height:30},
      workspace:{id:doc.id,items:[doc],paintTarget:revision===7?null:'alpha'}
    }});
  });
  await photo.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()[0].title).toContain(doc.name));
  prompt().close('leave');
  expect(startupSession.requestQuit).toHaveBeenCalledOnce();
  const approved=vi.mocked(startupSession.requestQuit!).mock.calls[0][0]!;
  await photo.send({type:'surface-inactive'});
  await photo.send({type:'dirty',dirty:true,settled:true});
  expect(approved()).toBe(true);
  revision++;
  await photo.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()[0].title).toContain('알파 채널'));
  expect(approved()).toBe(false);
});

it('여러 내부 탭의 순서가 바뀌어도 이전 닫기 버튼이 같은 위치의 다른 문서를 닫지 않는다',async()=>{
  openStudio('word');
  const word=current;
  const docs=[17,23,26].map(id=>({id,name:'보고서',dirty:true,revision:8}));
  const close=vi.fn();
  word.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.action==='close')close(data.documentId);
    void word.send({type:'reply',seq:data.seq,value:{
      active:true,count:docs.length,tabs:structuredClone(docs),documentId:26,
      workspace:{id:26,items:structuredClone(docs)}
    }});
  });
  await word.send({type:'ready'});
  await word.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()).toHaveLength(3));
  const old=tabs()[0].querySelector<HTMLElement>('.studio-tab-x')!;
  docs.shift();
  await word.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()).toHaveLength(2));
  old.click();
  await Promise.resolve();
  expect(close).not.toHaveBeenCalled();
  tabs()[0].querySelector<HTMLElement>('.studio-tab-x')!.click();
  await vi.waitFor(()=>expect(close).toHaveBeenCalledExactlyOnceWith(23));
});

it('780px에서 3개 탭을 유지해도 빠른 작업에서 열기와 저장을 쓸 수 있다',async()=>{
  await threeTabs();
  q('#studio-more').click();
  // jsdom exposes media rules, but does not evaluate viewport widths.
  const style=document.createElement('style');style.textContent=readFileSync('src/studio/chrome.css','utf8');document.head.append(style);
  try{
    const hide=Array.from(style.sheet!.cssRules).flatMap(rule=>{
      if(!(rule instanceof CSSMediaRule))return [];
      const m=rule.conditionText.replace(/\s/g,'').match(/^\((min|max)-width:(\d+)px\)$/);
      if(!m||(m[1]==='min'?780<Number(m[2]):780>Number(m[2])))return [];
      return Array.from(rule.cssRules).filter((r):r is CSSStyleRule=>r instanceof CSSStyleRule&&r.style.display==='none');
    });
    const hidden=(element:HTMLElement)=>hide.some(rule=>element.matches(rule.selectorText));
    expect(hidden(q('.studio-quick-file'))).toBe(true);
    expect(hidden(q('#studio-open'))).toBe(false);
    expect(hidden(q('#studio-save'))).toBe(false);
  }finally{style.remove();}
});

it('팝업을 열기 전 좌우 방향키로 잘린 메뉴에 접근하고 아래 키로 연다',async()=>{
  await threeTabs();
  const menus=Array.from(document.querySelectorAll<HTMLButtonElement>('#studio .menubar>button'));
  const move=(key:string)=>document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  const last=menus.at(-1)!;
  last.scrollIntoView=vi.fn();
  menus[0].focus();move('ArrowLeft');
  expect(document.activeElement).toBe(last);
  expect(last.scrollIntoView).toHaveBeenCalled();
  move('ArrowRight');expect(document.activeElement).toBe(menus[0]);
  move('ArrowDown');expect(q('.studio-popup').contains(document.activeElement)).toBe(true);
});

it('창 메뉴를 열어둔 채 탭 순서가 바뀌어도 선택한 문서로 이동한다',async()=>{
  openStudio('word');
  const port=current;
  const docs=[17,23,26].map(id=>({id,name:'보고서'+id,dirty:false,revision:1}));
  const select=vi.fn();
  port.postMessage.mockImplementation(data=>{
    if(data.type!=='rpc')return;
    if(data.action==='select')select(data.documentId);
    void port.send({type:'reply',seq:data.seq,value:{active:true,count:docs.length,tabs:structuredClone(docs),documentId:26,workspace:{id:26,items:structuredClone(docs)}}});
  });
  await port.send({type:'ready'});await port.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()).toHaveLength(3));
  q('.menubar [data-menu-key=W]').click();
  const first=q('.studio-popup [data-command=tab-0]');
  expect(first.textContent).toContain('보고서17');
  [docs[0],docs[1]]=[docs[1],docs[0]];
  await port.send({type:'activity'});
  await vi.waitFor(()=>expect(tabs()[0].title).toContain('보고서23'));
  first.click();
  await vi.waitFor(()=>expect(select).toHaveBeenCalledOnce());
  expect(select).toHaveBeenCalledWith(17);
});

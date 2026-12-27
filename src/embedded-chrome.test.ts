import {afterEach,expect,it,vi} from 'vitest';
import {mountHangulMenus,mountSlideMenus,type EmbeddedChrome} from './embedded-chrome';
import {setLanguage} from './ui-language';

function controls(){
  let trigger:HTMLButtonElement|undefined;
  const host:EmbeddedChrome={
    file:vi.fn((button:HTMLButtonElement)=>{
      trigger=button;button.setAttribute('aria-expanded','true');
    }),
    close:vi.fn(()=>trigger?.setAttribute('aria-expanded','false')),
    command:vi.fn(),
  };
  return host;
}
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
afterEach(()=>{
  setLanguage('ko',false);
  document.body.replaceChildren();
  document.head.querySelectorAll('style').forEach(s=>s.remove());
  for(const key of ['toolboxFormat','toolboxBasic','folioTools'])delete document.documentElement.dataset[key];
});
it.each(['ko','en'] as const)('한글 메뉴와 도구의 %s 툴팁과 접근성 이름을 일치시킨다',lang=>{
  setLanguage(lang,false);
  const {file,picker,host,clear}=hangul();
  const tools=Array.from(document.querySelectorAll<HTMLElement>('.folio-commands [title]'));
  const expected=lang==='en'?['Open','Save','Choose editing tools','AI assistant','Collapse tools']
    :['열기','저장','편집 도구 선택','AI 작업창','도구 접기'];
  expect(file.textContent).toBe(lang==='en'?'File':'파일');
  expect(tools.map(t=>t.title)).toEqual(expected);
  expect(tools.map(t=>t.getAttribute('aria-label'))).toEqual(expected);
  expect(Array.from(picker.options,o=>[o.value,o.text])).toEqual([
    ['format',lang==='en'?'Formatting tools':'서식 도구'],['basic',lang==='en'?'Basic tools':'기본 도구'],
  ]);
  tools[0].click();tools[1].click();tools[3].click();
  expect(vi.mocked(host.command).mock.calls).toEqual([['open'],['save'],['sidebar']]);
  clear();
});
it.each(['ko','en'] as const)('한글 표 도구의 %s 이름과 명령을 분리한다',async lang=>{
  setLanguage(lang,false);
  // Load the same Folio adapter as the standalone RHWP bundle via its Vite alias.
  const {installOfficerTableToolbar}=await vi.importActual<{
    installOfficerTableToolbar:(after:HTMLElement,services:object,dispatcher:object)=>()=>void
  }>('@/officer-table-toolbar');
  const dispatchWithResult=vi.fn(()=>({ok:true}));
  const clear=installOfficerTableToolbar(document.body.appendChild(document.createElement('div')),{
    getContext:()=>({hasDocument:true,inTable:true}),
    getInputHandler:()=>({getSelectedTableRef:()=>({sec:0,ppi:0,ci:0})}),
    wasm:{getTableDimensions:()=>({rowCount:3,colCount:2}),getTableProperties:()=>({treatAsChar:false})},
    eventBus:{on:()=>()=>{}},
  },{isEnabled:()=>true,dispatchWithResult});
  const bar=document.querySelector<HTMLElement>('#officer-table-toolbar')!;
  const buttons=Array.from(bar.querySelectorAll('button'));
  expect(bar.getAttribute('aria-label')).toBe(lang==='en'?'Edit table':'표 편집');
  expect(bar.querySelector('.officer-table-status')!.textContent).toBe(lang==='en'?'Table 3 × 2':'표 3행 × 2열');
  expect(buttons).toHaveLength(14);
  for(const b of buttons){
    expect(b.title).toBe(b.textContent);expect(b.getAttribute('aria-label')).toBe(b.title);
    expect(/[가-힣]/.test(b.title)).toBe(lang==='ko');
  }
  buttons[0].click();
  expect(dispatchWithResult).toHaveBeenCalledWith('officer:select-row',undefined);
  clear();
});
it('PPT 도구 선택과 접기, 댓글의 기본 이름에 영문 설정을 적용하고 탭 키를 보존한다',async()=>{
  setLanguage('en',false);
  const root=document.body.appendChild(document.createElement('section')).attachShadow({mode:'open'});
  root.innerHTML=`<div class="topbar"><div class="menubar"><div class="top"></div></div></div>
    <div class="ribbon"><div class="tabs"><button id="home" class="tab active">Home</button></div>
    <button class="ribbon-toggle"></button><div class="actions"><button class="comments"></button></div>
    <div id="ribbon-panel"></div></div>`;
  const clear=mountSlideMenus(root,controls())!;
  const picker=root.querySelector<HTMLSelectElement>('.folio-tools')!;
  expect(picker.title).toBe('Choose editing tools');
  expect(picker.getAttribute('aria-label')).toBe(picker.title);
  expect([picker.value,picker.options[0].text]).toEqual(['home','Home']);
  const comments=root.querySelector<HTMLButtonElement>('.folio-comments')!;
  expect(comments.textContent).toBe('Comments');
  expect(comments.title).toBe('Comments');
  expect(comments.getAttribute('aria-label')).toBe('Comments');
  expect(comments.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  const source=root.querySelector<HTMLButtonElement>('.actions .comments')!;
  const toggle=vi.fn();source.onclick=toggle;
  comments.click();expect(toggle).toHaveBeenCalledOnce();
  source.textContent='댓글';source.setAttribute('aria-pressed','true');await flush();
  expect(comments.getAttribute('aria-pressed')).toBe('true');
  expect(comments.getAttribute('aria-label')).toBe('댓글');
  expect(comments.title).toBe('댓글');
  const fold=root.querySelector<HTMLButtonElement>('.folio-commands button:last-child')!;
  expect(fold.title).toBe('Collapse tools');
  root.getElementById('ribbon-panel')!.remove();await flush();
  expect(fold.getAttribute('aria-label')).toBe('Expand tools');
  clear();
});
function hangul(){
  const host=controls();
  document.body.innerHTML=`<nav id="menu-bar">
    <div class="menu-item" data-menu="file"><span class="menu-title">파일</span></div>
    <div class="menu-item open" data-menu="edit"><span class="menu-title">편집</span><div class="menu-dropdown"></div></div>
    </nav><div id="style-bar"></div><div id="icon-toolbar"></div><div id="officer-table-toolbar" hidden></div>`;
  const clear=mountHangulMenus(document,host)!;
  return {host,clear,root:document.documentElement,picker:document.querySelector<HTMLSelectElement>('.folio-tools')!,
    file:document.querySelector<HTMLButtonElement>('.folio-file')!};
}
it('한글에서 열린 편집 메뉴를 닫고 파일 메뉴를 한 번만 열며, 두 번째 클릭 도중 포커스를 잃어도 닫힌다',()=>{
  const {file,host,clear}=hangul();
  const edit=document.querySelector<HTMLElement>('.menu-item.open')!;
  edit.querySelector('.menu-title')!.addEventListener('mousedown',()=>edit.classList.remove('open'));
  file.click();
  expect(edit.classList.contains('open')).toBe(false);
  expect(file.getAttribute('aria-expanded')).toBe('true');
  file.dispatchEvent(new Event('pointerdown',{bubbles:true}));host.close();
  file.dispatchEvent(new MouseEvent('click',{detail:1}));
  expect(host.file).toHaveBeenCalledOnce();
  expect(file.getAttribute('aria-expanded')).toBe('false');
  file.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
  expect(host.file).toHaveBeenLastCalledWith(file,true);
  expect(document.querySelector('.folio-file-source')).toBeTruthy();
  clear();
  expect(document.querySelector('.folio-file,.folio-file-source,.folio-commands')).toBeNull();
});
it('한글에서 서식·기본·표 도구를 한 자리에서 전환하고 표를 벗어나면 원래 도구로 돌아간다',async()=>{
  const {root,picker,clear}=hangul();
  const table=document.getElementById('officer-table-toolbar')!;
  const pick=(value:string)=>{picker.value=value;picker.dispatchEvent(new Event('change'));};
  expect(root.dataset.folioTools).toBe('format');
  pick('basic');table.hidden=false;await flush();
  expect(root.dataset.folioTools).toBe('basic');
  expect(picker.options).toHaveLength(3);
  pick('table');expect(root.dataset.folioTools).toBe('table');
  table.hidden=true;await flush();expect(root.dataset.folioTools).toBe('basic');
  const fold=document.querySelector<HTMLButtonElement>('.folio-commands button:last-child')!;
  fold.click();expect(root.dataset.folioTools).toBe('none');
  fold.click();expect(root.dataset.folioTools).toBe('basic');
  root.dataset.toolboxBasic='hidden';await flush();
  expect(root.dataset.folioTools).toBe('format');
  root.dataset.toolboxFormat='hidden';await flush();
  expect(root.dataset.folioTools).toBe('none');
  expect(picker.hidden).toBe(true);
  clear();
});
it('PPT에서 파일을 누르면 다른 메뉴를 닫고, 선택 개체에 따라 도구 선택지를 갱신한다',async()=>{
  const root=document.body.appendChild(document.createElement('section')).attachShadow({mode:'open'});
  root.innerHTML=`<div class="topbar"><div class="menubar"><div class="top"></div>
    <div class="top"><button class="title" aria-expanded="true">편집</button></div></div></div>
    <div class="ribbon"><div class="tab-row"><div class="tabs"><button id="home" class="tab active">홈</button></div>
    <button class="ribbon-toggle"></button><div class="actions"><button class="comments">댓글</button></div></div>
    <div id="ribbon-panel"></div></div>`;
  const host=controls(),clear=mountSlideMenus(root,host)!;
  const title=root.querySelector<HTMLButtonElement>('.title')!;
  title.onclick=()=>title.setAttribute('aria-expanded','false');
  root.querySelector<HTMLButtonElement>('.folio-file')!.click();
  expect(title.getAttribute('aria-expanded')).toBe('false');
  root.querySelector('.menubar')!.dispatchEvent(new Event('scroll'));
  expect(host.close).toHaveBeenCalledOnce();
  const picker=root.querySelector<HTMLSelectElement>('.folio-tools')!;
  expect(picker.value).toBe('home');
  const extra=document.createElement('button');extra.id='picture';extra.className='tab';extra.textContent='그림';
  const select=vi.fn();extra.onclick=select;root.querySelector('.tabs')!.append(extra);
  await flush();picker.value='picture';picker.dispatchEvent(new Event('change'));
  expect(select).toHaveBeenCalledOnce();
  extra.remove();await flush();
  expect(picker.options).toHaveLength(1);
  clear();expect(root.querySelector('.folio-ribbon,.folio-file,.folio-commands')).toBeNull();
});

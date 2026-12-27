import {bindControls,bindRegionNames,label as uiLabel,language} from '../ui-language';
import {groupLayout,ribbonLabel,hasBand,type Ribbon} from './ribbon';
import {isTauri} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {startupSession,showStudioResume} from '../startup-session';
import {installWindowTitlebar} from '../window-titlebar';
import {icon} from '../xp-icons';
import {projectLabel, tools, type Tool} from './catalog';
import type {WorkspaceTabs,TabAction} from './bridge';
import {menuCategories,matchingActions,hasAdditionalMenus} from './tool-menus';
import {formatShortcut} from './shortcuts';
import {photoTabPrefix} from './tabs';
import {plain,initials,type Action} from './actions';
import './chrome.css';

export interface StudioPage {
  body:HTMLElement;
  frame:()=>HTMLIFrameElement|undefined;
  setSurfaceActive:(value:boolean)=>void;
  tool:()=>Tool|undefined;
  focus:()=>void;
  command:(action:string)=>void;
  actions:()=>Promise<Action[]>;
  execute:(a:Action)=>void;
  groups:()=>Ribbon|undefined;
  mode:()=>string|undefined;
  selectGroup:(key:string,modeChange?:boolean)=>Promise<void>;
  document:(action:TabAction,id:number)=>Promise<void|'dismissed'>;
  canSwitch:()=>boolean;
  guarded:()=>boolean;
  revision:()=>number|undefined;
  requestClose:(done:()=>void,scope:{name:string;more:boolean},cancel?:()=>void)=>void;
  release:()=>void;
  report:(text:string,warn?:boolean)=>void;
}
type Entry={page:StudioPage;untitled:Map<number,number>;buttons:HTMLButtonElement[];workspace?:WorkspaceTabs;tool?:Tool;title:string;name:string;modified:boolean};
type Item=[action:string,label:string,key?:string,image?:string];
type Menu=[string,string,(Item|null)[],string?];
const baseMenus:Menu[]=[
  ['파일','F',[
    ['new','새 문서','⌘N','file-new'],['new-tab','새 작업 탭','⌘T'],['templates','서식 파일에서 만들기…'],['open','열기…','⌘O','folder-open'],['layer','레이어로 열기…'],null,
    ['save','저장','⌘S','save'],['retry','저장 재시도…'],['save-as','다른 이름으로 저장…','⇧⌘S'],['send','내보내기…'],['properties','문서 정보…'],['files','인쇄 설정 및 미리보기…','⌘P','printer'],null,
    ['store','이 기기에 보관','⌃⌘S'],['shelf','작업 보관함…'],null,['home','현재 탭 닫기','⌘W'],['return','탭을 유지하고 돌아가기'],['close-all','모든 작업 탭 닫기'],['quit','Folio 종료','⌘Q'],
  ]],
  ['편집','E',[['undo','실행 취소','⌘Z','undo-2'],['redo','다시 실행','⇧⌘Z','redo-2'],null,['studio-palette','편집 명령 찾기…','⇧⌘P','search']]],
  ['보기','V',[['toggle-bar','빠른 작업…'],['toggle-status','상태 표시줄'],null,['maximize','최대화 / 이전 크기']]],
  ['도구','T',[['studio-palette','명령 찾기…','⇧⌘P','search'],['settings','환경 설정…'],['batch-open','사진 일괄 처리…'],['cards-open','표로 시안 만들기…'],['place','문서에 삽입'],null,['shelf','작업 보관함…']]],
  ['창','W',[['new-tab','새 작업 탭','⌘T','file-new'],['next-tab','다음 탭','Ctrl+Tab'],['prev-tab','이전 탭','Ctrl+Shift+Tab'],null]],
  ['도움말','H',[['help','현재 도구 사용법','F1'],['notices','오픈 소스 고지…']]],
];

const iconFor=(id?:Tool)=>{
  if(!id)return icon('file-new');
  const {color,symbol}=tools[id];
  return '<svg width="16" height="16" viewBox="0 0 24 24" fill="#fffffa" stroke="'+color+'" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="'+symbol+'"/></svg>';
};

/** Keep each live canvas in its original browsing context. Only the controls of
 * the active page are in the DOM, so their IDs, dialogs and shortcuts stay local. */
export function createStudioWindow(previous:string,add:(tool?:Tool)=>void,onPark:()=>void) {
  const desktop=isTauri()&&!document.documentElement.classList.contains('android');
  const nativeWindow=desktop?getCurrentWindow():undefined;
  let previousTitle=document.title;
  const root=document.createElement('dialog');
  root.id='studio';
  root.setAttribute('aria-label','Folio 창작 도구');
  root.innerHTML=`<header class="titlebar" ${desktop?'data-tauri-drag-region="deep"':''}>
    <span class="appmark" aria-hidden="true"></span><span class="studio-caption-text"></span>
    <div class="window-buttons" data-tauri-drag-region="false">
      <button type="button" id="studio-minimize" title="최소화" aria-label="최소화" ${desktop?'':'hidden'}>${icon('minus')}</button>
      <button type="button" id="studio-maximize" title="최대화" aria-label="최대화">${icon('square')}</button>
      <button type="button" id="studio-close-window" aria-label="닫기" title="닫기" class="close-window">${icon('x')}</button>
    </div></header>
    <div class="studio-navigation">
      <nav class="menubar" aria-label="창작 도구 메뉴" role="menubar"></nav>
      <select id="studio-mode" aria-label="작업 모드" title="작업 모드" hidden></select>
      <div class="studio-quick-file" hidden>
        <button type="button" data-short="open" aria-label="열기" title="열기 (⌘O)">${icon('folder-open')}</button>
        <button type="button" data-short="save" aria-label="저장" title="저장 (⌘S)">${icon('save')}</button>
        <button type="button" data-short="undo" aria-label="실행 취소" title="실행 취소 (⌘Z)">${icon('undo-2')}</button>
        <button type="button" data-short="redo" aria-label="다시 실행" title="다시 실행 (⇧⌘Z)">${icon('redo-2')}</button>
      </div>
      <button type="button" id="studio-more" title="빠른 작업" aria-controls="studio-bar" aria-label="빠른 작업" aria-expanded="false" hidden>»</button>
      <div class="studio-tabs" data-user-content role="tablist" aria-label="열린 작업"></div>
      <button type="button" id="studio-fold" hidden></button>
      <button id="studio-new-tab" aria-label="새 작업 탭" title="새 작업 탭 (⌘T)">+</button>
      <button id="studio-back" aria-label="${previous==='home'?'시작 화면으로 돌아가기':'문서로 돌아가기'}" title="${previous==='home'?'시작 화면으로 돌아가기':'문서로 돌아가기'}">${icon('return-home')}</button>
    </div>
    <div class="studio-popup" role="menu" hidden></div>
    <div class="studio-frames"></div>`;
  const q=<T extends HTMLElement=HTMLElement>(sel:string)=>root.querySelector<T>(sel)!;
  const releaseLabels=bindControls(q('.studio-navigation'),q('.window-buttons'),q('.studio-popup'));
  const pages:Entry[]=[];
  let active:Entry|undefined;
  let visit=0;
  // The legal notice is a sibling of Studio, while editor sheets are children.
  const childDialog=()=>document.querySelector<HTMLDialogElement>('dialog[open]:not(#studio)');
  const serial=new Map<Tool,number>();
  // Engines independently count their own blank files. Use a stable Folio
  // number even if two instances both report Untitled-1, or a sibling closes.
  function nextUntitled(entry:Entry,tool:Tool,id=-1) {
    let n=entry.untitled.get(id);
    if(!n&&id!==-1&&entry.untitled.has(-1)){
      n=entry.untitled.get(-1);
      entry.untitled.delete(-1);
    }
    if(!n){n=(serial.get(tool)??0)+1;serial.set(tool,n);}
    entry.untitled.set(id,n);
    return n;
  }
  const tabs=q('.studio-tabs'),frames=q('.studio-frames'),menuBar=q('.menubar'),popup=q('.studio-popup');
  const releaseName=bindRegionNames(root,tabs);
  const report=(error:unknown)=>active?.page.report(error instanceof Error?error.message:String(error),true);
  const titlebar=installWindowTitlebar({titlebar:q('header'),maximizeButton:q<HTMLButtonElement>('#studio-maximize'),fullscreenTarget:root,nativeWindow,onError:report});
  const listeners=new AbortController();
  let showing=-1;
  function setTitle(text:string) {
    if(document.title!==text){document.title=text;startupSession.setTitle?.(text);}
  }
  const visibleName=(value:string)=>value.normalize('NFC').split(/[/\\]/).at(-1)?.trim()
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'').slice(0,256)||'';
  function allTabs(){
    return pages.flatMap(entry=>entry.buttons.map((button,i)=>({entry,button,doc:entry.workspace?.items[i]})));
  }
  function selected(){return allTabs().find(t=>t.entry===active&&t.doc?.id===active?.workspace?.id);}
  let focusTab=false;
  // WebKit may finish focusing the old inner document after arrow-key
  // navigation has already moved focus to the tab strip. Only intervene
  // when the active element is one of our hidden frames.
  function recoverFocus() {
    const stuck=document.activeElement;
    if(!root.open||!active||!(stuck instanceof HTMLIFrameElement)||!frames.contains(stuck)||
      !stuck.hidden||!stuck.inert||childDialog())return;
    const frame=active.page.frame();
    if(focusTab||!frame)selected()?.button.focus({preventScroll:true});
    else{
      frame.focus({preventScroll:true});
      active.page.focus();
    }
  }
  window.addEventListener('blur',()=>queueMicrotask(recoverFocus),{signal:listeners.signal});
  frames.addEventListener('focusin',()=>queueMicrotask(recoverFocus),{signal:listeners.signal});
  function moveTo(index:number,keyboard=false,remove=false){
    const target=allTabs()[index];
    if(!target||childDialog())return;
    const {entry,doc,button}=target;
    if(active&&active!==entry&&!active.page.canSwitch())return;
    const returnTo=remove&&active!==entry?active:undefined;
    reveal(entry,!keyboard);
    if(doc&&entry.buttons.length>1&&(remove||doc.id!==entry.workspace?.id)){
      const count=entry.buttons.length,start=visit;
      void entry.page.document(remove?'close':'select',doc.id).then(answer=>{
        if(entry!==active||!root.open||start!==visit||childDialog())return;
        // The editor has either removed this document or dismissed a known
        // prompt. Leave it visible on refusal, errors and unconfirmed writes.
        if(returnTo&&(entry.buttons.length<count||answer==='dismissed')&&pages.includes(returnTo)&&entry.page.canSwitch())reveal(returnTo,!keyboard);
        if(keyboard)selected()?.button.focus();
      }).catch(report);
    }else if(remove)close('one',returnTo,keyboard);
    else if(keyboard)button.focus();
  }
  // An orphaned × at the left edge is easy to hit by accident. A clipped
  // tab should bring that document into view before offering to close it.
  const edges=typeof IntersectionObserver==='undefined'?undefined:new IntersectionObserver(changes=>{
    for(const {target,boundingClientRect,rootBounds,intersectionRatio} of changes){
      target.classList.toggle('cut-start',!!rootBounds&&intersectionRatio<.88&&
        boundingClientRect.left<rootBounds.left);
    }
  },{root:tabs,threshold:[0,.88]});
  listeners.signal.addEventListener('abort',()=>edges?.disconnect(),{once:true});
  function removeTab(button:HTMLButtonElement){
    edges?.unobserve(button);button.remove();
  }
  const documentIds=new WeakMap<HTMLButtonElement,number>();
  const tabCloseTitle=()=>uiLabel('탭 닫기')+' ('+formatShortcut('Mod+W')+')';
  function makeTab(entry:Entry,id?:number){
    const tab=document.createElement('button');
    tab.className='studio-tab';tab.type='button';tab.setAttribute('role','tab');
    tab.innerHTML='<span class="studio-tab-icon"></span><span class="studio-tab-name"></span><span class="studio-tab-x" aria-hidden="true">×</span>';
    tab.querySelector<HTMLElement>('.studio-tab-x')!.title=tabCloseTitle();
    const index=()=>allTabs().findIndex(t=>t.button===tab);
    tab.onclick=e=>moveTo(index(),false,!!(e.target as Element).closest('.studio-tab-x'));
    tab.onauxclick=e=>{if(e.button===1)moveTo(index(),false,true);};
    tab.onkeydown=e=>{
      if(['ArrowLeft','ArrowRight','Home','End','Delete'].includes(e.key)){
        e.stopPropagation();e.preventDefault();
        if(e.key==='Delete')moveTo(index(),true,true);
        else if(e.key==='Home'||e.key==='End')moveTo(e.key==='End'?allTabs().length-1:0,true);
        else step(e.key==='ArrowLeft'?-1:1,true);
      }
    };
    if(id!==undefined)documentIds.set(tab,id);
    edges?.observe(tab);
    return tab;
  }
  function render(entry:Entry){
    if(root.open&&entry===active)arrangeMenus(entry.tool);
    const {workspace,tool}=entry,title=uiLabel(entry.title),count=workspace?.items.length||1;
    let realign=entry.buttons.length!==count||entry.buttons.some((tab,i)=>documentIds.get(tab)!==workspace?.items[i]?.id);
    const refocus=realign&&entry.buttons.includes(document.activeElement as HTMLButtonElement);
    if(realign){
      // An engine can close or reorder documents between pointer-down and
      // click, or while a parked project link is waiting to resume Studio.
      // Never recycle that button for the document now occupying its slot.
      const old=new Map(entry.buttons.map(tab=>[documentIds.get(tab),tab]));
      entry.buttons=Array.from({length:count},(_,i)=>{
        const id=workspace?.items[i]?.id;
        const tab=old.get(id)??makeTab(entry,id);
        old.delete(id);
        return tab;
      });
      old.forEach(removeTab);
      let next:HTMLButtonElement|null=pages[pages.indexOf(entry)+1]?.buttons[0]??null;
      for(let i=entry.buttons.length-1;i>=0;i--){
        const tab=entry.buttons[i];
        if(!tab.isConnected||tab.nextElementSibling!==next)tabs.insertBefore(tab,next);
        next=tab;
      }
    }
    entry.buttons.forEach((tab,i)=>{
      const doc=workspace?.items[i],current=doc?.id===workspace?.id,isActive=entry===active&&current;
      let name=doc?visibleName(doc.name):entry.name;
      if(count===1&&entry.name)name=entry.name;
      const modified=doc?.dirty||current&&entry.modified&&count===1;
      const blank=doc?.generated||/^(?:제목 ?없음|untitled)(?:[ _-]?\d+)?$/i.test(name);
      // Only shorten the label. Keep the source name, including the native
      // project suffix, for saving, exporting, and switching tabs.
      const display=projectLabel(name);
      const prefix=current?photoTabPrefix(tool,workspace?.paintTarget):'';
      const label=prefix+(tool&&(blank||!name)?title+' '+nextUntitled(entry,tool,doc?.id):display||title)+(modified?' *':'');
      const caption=label+(name&&!blank?' - '+title:'')+' - Folio';
      if(tab.title!==caption||tab.dataset.tool!==(tool||'')){
        realign=true;
        tab.dataset.tool=tool||'';tab.title=caption;
        tab.querySelector('.studio-tab-name')!.textContent=label;
        tab.querySelector('.studio-tab-icon')!.innerHTML=iconFor(tool);
        tab.setAttribute('aria-label',caption);
      }
      const was=tab.getAttribute('aria-selected')==='true';
      tab.setAttribute('aria-selected',String(isActive));tab.tabIndex=isActive?0:-1;
      if(!isActive)return;
      if(!was)realign=true;
      if(q('.studio-caption-text').textContent!==caption){
        q('.studio-caption-text').textContent=caption;
        q('.appmark').innerHTML=tool?iconFor(tool):'<img src="/document-icon-32.png" alt="">';
        if(root.open)setTitle(caption);
      }
    });
    // A title change can move siblings on either side of the selection.
    if(realign){
      if(root.hidden)showStudioResume(places());
      else revealSelectedTab();
    }
    if(refocus&&entry===active&&root.open&&!childDialog())selected()?.button.focus({preventScroll:true});
  }
  function update(page:StudioPage,title:string,name:string,modified:boolean,workspace?:WorkspaceTabs) {
    const entry=pages.find(t=>t.page===page);
    if(!entry)return;
    if(entry.tool!==page.tool())entry.untitled.clear();
    if(workspace)for(const id of entry.untitled.keys()){
      if(id!==-1&&!workspace.items.some(doc=>doc.id===id))entry.untitled.delete(id);
    }
    entry.tool=page.tool();entry.title=title;entry.name=visibleName(name);
    entry.modified=modified;entry.workspace=workspace;
    render(entry);
  }
  function reveal(entry:Entry,focusEditor=true) {
    hideMenu();
    focusTab=!focusEditor;
    if(active!==entry){
      const before=active;
      if(before){
        const frame=before.page.frame();
        if(frame){
          // WebKit can keep sending keys to a hidden canvas input. Move focus
          // out before hiding the surface and ignore late focus requests.
          before.page.setSurfaceActive(false);
          if(document.activeElement===frame){
            frame.blur();
            before.buttons.find(b=>b.tabIndex===0)?.focus({preventScroll:true});
          }
          frame.inert=true;
          frame.hidden=true;
        }
        before.page.body.remove();
      }
      active=entry;
      if(before)render(before);
      root.append(entry.page.body);
      const frame=entry.page.frame();
      if(frame){
        frame.hidden=false;
        frame.inert=false;
        entry.page.setSurfaceActive(true);
      }
      render(entry);
    }
    if(focusEditor){
      // Clicking another document in the same frame can leave focus on the
      // tab even though the inner document still considers its canvas focused.
      entry.page.frame()?.focus({preventScroll:true});
      entry.page.focus();
    }
  }
  function step(offset:number,keyboard=false) {
    const all=allTabs(),at=all.findIndex(t=>t.button.getAttribute('aria-selected')==='true');
    if(all.length>1)moveTo((at+offset+all.length)%all.length,keyboard);
  }
  function mount(page:StudioPage) {
    const entry:Entry={page,untitled:new Map(),buttons:[],title:'작업 찾기',name:'',modified:false};
    pages.push(entry);reveal(entry);
  }
  function restoreHost() {
    startupSession.menuMode?.(previous);
    const title=previous==='home'?previousTitle:document.getElementById('window-title')?.textContent||previousTitle;
    document.title=title;
    startupSession.setTitle?.(previous==='home'?'Folio':title);
    window.dispatchEvent(new Event('folio:document-visible'));
  }
  function places(){return allTabs().length||pages.length;}
  function suspend() {
    if(!root.open||!active||childDialog()||!active.page.canSwitch())return;
    hideMenu();closeQuick();
    // Removing an iframe destroys its WebKit browsing context. Only take
    // the dialog out of the top layer. Keep every live document in place.
    active.page.setSurfaceActive(false);
    active.page.frame()?.blur();
    root.close();root.inert=true;root.hidden=true;
    onPark();
    showStudioResume(places());
    restoreHost();
  }
  function syncBack(mode:string){
    const back=q<HTMLButtonElement>('#studio-back');
    const home=mode==='home';
    const title=uiLabel(home?'시작 화면으로 돌아가기':'문서로 돌아가기');
    const name=home?'':visibleName(document.querySelector('#app #window-title')?.textContent?.replace(/ - Folio$/,'')||'');
    back.classList.toggle('back-document',!home);
    back.title=name?title+' · '+name:title;
    back.setAttribute('aria-label',back.title);
    back.setAttribute('data-user-content','');
    back.innerHTML=icon(home?'return-home':'file-text');
    if(home)tabs.parentElement!.append(back);
    else{
      const text=document.createElement('span');
      text.textContent=name||title;
      back.append(text);
      tabs.before(back);
    }
  }
  function resume(mode:string){
    if(root.open||!active||!root.isConnected)return;
    visit++;
    previous=mode;
    previousTitle=document.title;
    syncBack(mode);
    root.hidden=false;root.inert=false;root.showModal();
    showStudioResume(0);
    lastLayout='';render(active);
    setTitle(q('.studio-caption-text').textContent||'Folio');
    active.page.setSurfaceActive(true);
    active.page.frame()?.focus({preventScroll:true});active.page.focus();
    revealSelectedTab();
  }
  function removePage(entry:Entry){
    pages.splice(pages.indexOf(entry),1);
    entry.page.release();entry.buttons.forEach(removeTab);entry.page.body.remove();
    if(active===entry)active=undefined;
  }
  function finish(){
    releaseName();releaseLabels();titlebar.destroy();listeners.abort();
    root.close();root.remove();showStudioResume(0);restoreHost();
  }
  // Hidden editors can finish an edit or load another document while the
  // user is deciding about a different page. An approval covers this set of
  // documents only. Ignore focus, ribbon updates and other display changes.
  function closeState(entry:Entry){
    if(!entry.page.guarded())return;
    return {tool:entry.tool,modified:entry.modified,workspace:entry.workspace,revision:entry.page.revision()};
  }
  type Decision=ReturnType<typeof closeState>;
  function needsReview(before:Decision,after:Decision){
    if(!after)return false;
    if(!before||before.tool!==after.tool||!before.modified&&after.modified)return true;
    // Initial metadata can arrive after a dirty notification. A first known
    // revision is a baseline, not a second edit. Revisions are per document.
    const prior=before.workspace,current=after.workspace;
    const newer=(a:unknown,b:unknown)=>typeof a==='number'&&typeof b==='number'&&a!==b;
    if(prior?.id===current?.id&&newer(before.revision,after.revision))return true;
    if(!prior||!current)return (current?.items.length??0)>1;
    return current.items.some(doc=>{
      const old=prior.items.find(item=>item.id===doc.id);
      return !old||!old.dirty&&doc.dirty||'revision' in old&&'revision' in doc&&newer(old.revision,doc.revision);
    });
  }
  function close(mode:'one'|'all'|'quit',returnTo?:Entry,keyboard=false) {
    hideMenu();
    if(!root.open&&mode==='quit')resume(startupSession.atLauncher?'home':previous);
    const current=active;
    if(!current||!root.open)return;
    const nested=childDialog();
    if(nested){
      if(mode==='quit')return;
      if(nested.id==='studio-confirm'||nested.id==='studio-batch'){nested.focus();return;}
      if(nested.dispatchEvent(new Event('cancel',{cancelable:true}))&&nested.open)nested.close();
      // A native Close event bypasses the DOM keyboard handler. Consume it
      // here so it never also closes the tab underneath the dismissed sheet.
      if(mode==='one'||nested.open||childDialog())return;
    }
    if(mode==='one'&&current.workspace&&current.workspace.items.length>1){
      void current.page.document('close',current.workspace.id).catch(report);return;
    }
    // Ask for all decisions first. Cancelling on the last dirty tab must
    // leave even earlier, clean CAD and 3D documents open.
    const queue=mode==='one'?[current]:[current,...pages.filter(p=>p!==current)];
    if(queue.some(e=>!e.page.canSwitch()))return;
    const start=visit;
    const reviewed=new Map<Entry,Decision>();
    function changed(entry:Entry){
      const state=closeState(entry);
      if(needsReview(reviewed.get(entry),state))return true;
      reviewed.set(entry,state);
      return false;
    }
    function restore(entry:Entry){
      reveal(entry,!keyboard);
      if(keyboard)selected()?.button.focus();
    }
    function review(remaining:Entry[]){
      const entry=remaining.shift();
      if(!entry){
        if(queue.some(e=>!e.page.canSwitch()))return;
        if(mode==='one'&&current?.workspace&&current.workspace.items.length>1)return;
        const again=queue.filter(changed);
        if(again.length){review(again);return;}
        if(mode==='quit'&&startupSession.requestQuit){
          suspend();
          // Word and other host documents have their own save prompt. Do not
          // let that prompt approve edits received after the last Studio check.
          const approved=()=>root.isConnected&&!root.open&&start===visit&&queue.length===pages.length&&
            queue.every(e=>e.page.canSwitch()&&!changed(e));
          if(!root.open)void startupSession.requestQuit(approved).catch(report);
          return;
        }
        const at=pages.indexOf(queue[0]);
        queue.forEach(removePage);
        if(pages.length){
          const next=returnTo&&pages.includes(returnTo)?returnTo:pages[Math.min(at,pages.length-1)];
          restore(next);
        }else finish();
        return;
      }
      if(active!==entry)reveal(entry);
      const state=closeState(entry);
      const reviewing=()=>active===entry&&root.open&&start===visit&&pages.includes(entry)&&!childDialog();
      entry.page.requestClose(()=>{
        if(!reviewing())return;
        reviewed.set(entry,state);
        review(remaining);
      },{name:selected()?.button.querySelector('.studio-tab-name')?.textContent?.replace(/ \*$/,'')||entry.title,
        more:remaining.some(p=>p.page.guarded())},returnTo?()=>{
        // An inactive tab was revealed only to show its close prompt.
        if(reviewing()&&pages.includes(returnTo)&&entry.page.canSwitch())restore(returnTo);
      }:undefined);
    }
    review(queue.slice());
  }
  function invoke(action:string) {
    hideMenu();
    if(!active)return;
    if(action==='quit'){close('quit');return;}
    if(action==='home'){close('one');return;}
    if(action==='return'){suspend();return;}
    if(action==='close-all'){close('all');return;}
    if(childDialog())return;
    if(action==='file-menu'){showMenu(0,true);return;}
    if(action.startsWith('mode:')){
      void active.page.selectGroup(action.slice(5),true).catch(report);return;
    }
    if(action.startsWith('group:')){
      void active.page.selectGroup(action.slice(6)).catch(report);return;
    }
    if(action==='toggle-band'){
      if(!active.page.groups())return;
      const show=!hasBand(active.page.groups());
      void active.page.selectGroup(show?'@show':'@hide').catch(report);return;
    }
    if(action==='recent')action='shelf';
    if(action==='print'||action==='print-preview')action='files';
    if(active.tool==='pdf'&&action==='files'){invoke('mode:print.dialog');return;}
    if(action==='settings'||action==='files'||action==='properties'||action==='templates'){void active.page.document(action,active.workspace?.id??0).catch(report);return;}
    if(action==='new'&&active.page.tool()){if(active.page.canSwitch())add(active.page.tool());return;}
    if(action==='new-tab'||action==='new'){
      if(!active.page.tool()){active.page.command('studio');return;}
      if(active.page.canSwitch())add();
    }else if(action==='next-tab'||action==='prev-tab')step(action==='next-tab'?1:-1);
    else if(action.startsWith('tab-'))moveTo(Number(action.slice(4)));
    else if(action==='maximize')void titlebar.toggle().catch(report);
    else if(action==='notices')document.querySelector<HTMLButtonElement>('#officer-legal-button')?.click();
    else if(action==='toggle-status')root.classList.toggle('no-status');
    else if(action==='toggle-bar')toggleQuick(true);
    else if(['layer','send','store','shelf','batch-open','cards-open','place','retry','recording'].includes(action)){
      active.page.body.querySelector<HTMLButtonElement>('#studio-'+(action==='shelf'&&!active.page.tool()?'home-shelf':action))?.click();
    }else active.page.command(action);
  }
  let menus:Menu[]=[],menuButtons:HTMLButtonElement[]=[],lastLayout='';
  let menuRequest=0;
  const fold=q<HTMLButtonElement>('#studio-fold'),quick=q('.studio-quick-file');
  const more=q<HTMLButtonElement>('#studio-more'),modes=q<HTMLSelectElement>('#studio-mode');
  const modeNames:Partial<Record<Tool,Record<string,string>>>={
    film:{import:'가져오기',edit:'영상 편집',export:'내보내기'},
    pdf:{all:'모든 도구',edit:'PDF 편집',convert:'변환',sign:'전자 서명',read:'읽기'}
  };
  modes.onchange=()=>invoke('mode:'+modes.value);
  function syncMode(id?:Tool){
    const names=id?modeNames[id]:undefined,value=active?.page.mode();
    modes.hidden=!names||!value||!Object.hasOwn(names,value);
    if(modes.hidden||!names||!id||!value)return;
    if(modes.dataset.tool!==id){
      modes.replaceChildren(...Object.entries(names).map(([v,label])=>new Option(label,v)));
      modes.dataset.tool=id;
    }
    if(modes.value!==value)modes.value=value;
  }
  function closeQuick(){
    root.classList.remove('show-quick');
    more.setAttribute('aria-expanded','false');
  }
  function toggleQuick(keyboard=false){
    const bar=active?.page.body.querySelector<HTMLElement>('#studio-bar');
    if(!bar||bar.hidden)return;
    const show=!root.classList.contains('show-quick');
    hideMenu();if(!show)return;
    root.classList.add('show-quick');more.setAttribute('aria-expanded','true');
    const r=more.getBoundingClientRect(),bounds=root.getBoundingClientRect();
    bar.style.left=Math.max(0,Math.min(r.left-bounds.left,root.clientWidth-bar.offsetWidth-4))+'px';
    bar.style.top=r.bottom-bounds.top-1+'px';bar.scrollTop=0;
    if(keyboard)bar.querySelector<HTMLElement>('select:enabled,button:enabled')?.focus();
  }
  more.onclick=event=>toggleQuick(!event.detail);
  fold.onclick=()=>invoke('toggle-band');
  for(const b of quick.querySelectorAll<HTMLButtonElement>('button')){
    b.onclick=()=>invoke(b.dataset.short!);
  }
  function arrangeMenus(id?:Tool){
    const groups=active?.page.groups(),expanded=hasBand(groups);
    const compact=!!id&&!active?.page.body.querySelector<HTMLElement>('#studio-bar')?.hidden;
    syncMode(id);
    root.classList.toggle('has-command-band',compact);
    more.hidden=!compact;
    const ownStatus=!!groups?.status&&!groups.backstage||
      !!id&&['ani','cad','design','material','photo','sound','texture','vector'].includes(id);
    root.classList.toggle('inner-status',ownStatus);
    quick.hidden=!compact;
    fold.hidden=!groups||groups.backstage;
    fold.title=expanded?'도구 접기 (Ctrl+F1)':'도구 펼치기 (Ctrl+F1)';
    fold.setAttribute('aria-label',fold.title);
    fold.setAttribute('aria-expanded',String(expanded));
    fold.textContent=expanded?'⌃':'⌄';
    for(const b of quick.querySelectorAll<HTMLButtonElement>('button')){
      b.disabled=!!active?.page.body.querySelector<HTMLButtonElement>('#studio-'+b.dataset.short)?.disabled;
    }
    const layout=id&&groups?groupLayout(id,groups,root.clientWidth||window.innerWidth):undefined;
    const identity=JSON.stringify([id,layout,groups?.active,expanded,groups?.backstage,groups?.standardViews,groups?.fullModel,language(),ownStatus]);
    if(identity===lastLayout)return;
    lastLayout=identity;hideMenu();menuBar.replaceChildren();
    startupSession.menuMode?.(!id?'studio-home':['word','deck','grid','pdf'].includes(id)?'studio-document':'studio');
    menus=baseMenus.map(([name,key,items])=>[name,key,items.slice()]);
    const list=(access:string)=>menus.find(row=>row[1]===access)![2];
    if(ownStatus){
      const view=list('V');
      view.splice(view.findIndex(item=>item?.[0]==='toggle-status'),1);
    }
    if(id==='fig'){
      const file=list('F');
      file.splice(1,0,['mode:board','새 보드'],['mode:templates','디자인 양식…']);
      file.splice(file.findIndex(item=>item?.[0]==='store'),0,
        ['mode:copy','디자인 복제'],['mode:color','색상 프로필…'],
        ['mode:version','버전 저장…'],['mode:history','버전 기록…'],['mode:branch','분기 만들기…'],null);
      list('T').unshift(['mode:search','디자인 명령 찾기…'],['mode:export','선택한 항목 내보내기…'],
        ['mode:frames','프레임을 PDF로…'],['mode:prototype','프로토타입을 HTML로…'],
        ['mode:markdown','문서를 Markdown으로…'],['mode:gif','애니메이션을 GIF로…'],null);
      list('W').unshift(['mode:reopen','닫은 디자인 다시 열기']);
    }
    if(id==='pdf'){
      const file=list('F');
      file.splice(file.findIndex(item=>item?.[0]==='store'),0,['mode:file.properties','PDF 속성…'],['mode:print.dialog','인쇄 설정…','⌘P'],null);
      list('T').unshift(['mode:view.palette','PDF 도구 검색…']);
    }
    if(groups&&layout){
      const row=(key:string,label=ribbonLabel(key)+(language()==='en'?' tools':' 도구')):Item=>['group:'+key,label];
      if(layout.help)list('H').unshift(row('Help','도움말 도구'));
      const view=list('V');
      view.unshift(['toggle-band','편집 도구 모음','Ctrl+F1']);
      if(layout.view)view.unshift(row(layout.view));
      if(id==='solid'&&groups.fullModel)view.unshift(row('MODEL','기본 모델 도구'));
      if(id==='solid'&&groups.standardViews){
        view.unshift(row('@view-iso','등각 보기'),row('@view-front','정면 보기'),
          row('@view-right','오른쪽 보기'),row('@view-top','위에서 보기'),null);
      }
      if(id==='word')view.unshift(row('@comments','메모 창'));
      const tools=list('T');
      if(id==='word')tools.push(null,row('@track','변경 내용 추적'),row('@edit','바로 편집'));
      if(id==='solid')tools.push(null,row('@search','모델링 명령 찾기…'),row('@configure','도구 모음 구성…'));
      if(layout.rest.length)tools.push(null,...layout.rest.map(tab=>row(tab)));
      const used=new Set(menus.map(m=>m[1]));
      const chooseKey=(tab:string)=>{
        const options=({Home:'O',Insert:'I',Formulas:'U',Data:'D',Review:'R',Draw:'D',Layout:'L'} as Record<string,string>)[tab]||'';
        const k=[...(options+tab.toUpperCase()+'ABCDEFGHIJKLMNOPQRSTUVWXYZ')].find(v=>/[A-Z]/.test(v)&&!used.has(v))||'';
        used.add(k);return k;
      };
      menus.splice(3,0,...layout.direct.map((tab):Menu=>[ribbonLabel(tab),chooseKey(tab),[row(tab),['toggle-band',expanded?'도구 접기':'도구 펼치기','Ctrl+F1']],tab]));
    }else{
      menus.splice(2,0,...menuCategories(id).map(([label,key]):Menu=>[label,key,[]]));
    }
    menuButtons=menus.map(([label,key,,group],index)=>{
      const b=document.createElement('button');
      b.type='button';b.setAttribute('role','menuitem');
      b.setAttribute('aria-haspopup','menu');b.setAttribute('aria-expanded','false');
      b.textContent=uiLabel(label);b.dataset.menuKey=key;
      const access=document.createElement('span');access.textContent=key;
      const hint=document.createElement('small');hint.append('(',access,')');b.append(hint);
      const compact=id==='solid'&&group==='MODEL'&&groups?.fullModel;
      if(group){
        b.dataset.group=group;
        b.title=compact?uiLabel('기본 모델 도구'):uiLabel(label)+(language()==='en'?' tools':' 도구');
      }
      if(expanded&&groups&&(group===groups.active||key==='V'&&layout?.view===groups.active||
         key==='T'&&layout?.rest.includes(groups.active)||key==='H'&&groups.active==='Help'))b.classList.add('current-group');
      b.onclick=()=>group?invoke(group===groups?.active&&expanded&&!compact?'group:@hide':'group:'+group):showing===index?hideMenu():showMenu(index);
      b.onmouseenter=()=>{if(showing!==-1&&showing!==index)showMenu(index);};
      menuBar.append(b);return b;
    });
    revealSelectedTab();
  }
  function revealSelectedTab(){
    const selected=tabs.querySelector<HTMLElement>('[aria-selected=true]');
    selected?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  // The PDF and film mode pickers arrive after the first paint. Tab space
  // also changes when a document adds contextual groups, without a resize.
  if(typeof ResizeObserver!=='undefined'){
    const observer=new ResizeObserver(revealSelectedTab);
    observer.observe(tabs);
    listeners.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  }
  function hideMenu(){
    closeQuick();
    if(showing===-1)return;
    menuButtons[showing].setAttribute('aria-expanded','false');showing=-1;
    menuRequest++;popup.hidden=true;popup.replaceChildren();
  }
  function labelCommandSearch(input:HTMLInputElement,label:string){
    input.placeholder=language()==='en'?'Search '+uiLabel(label)+' commands':label+' 명령 찾기';
    input.setAttribute('aria-label',input.placeholder);
  }
  window.addEventListener('folio:language',()=>{
    // Tab names and typed commands belong to the user, including literal shortcuts.
    for(const close of tabs.querySelectorAll<HTMLElement>('.studio-tab-x'))close.title=tabCloseTitle();
    const search=popup.querySelector<HTMLInputElement>('.studio-tool-actions input');
    if(search&&menus[showing])labelCommandSearch(search,menus[showing][0]);
  },{signal:listeners.signal});
  function showMenu(index:number,keyboard=false) {
    if(!active)return;
    hideMenu();showing=index;
    const menuButton=menuButtons[index];
    menuButton.scrollIntoView?.({block:'nearest',inline:'nearest'});
    menuButton.setAttribute('aria-expanded','true');
    const items=menus[index][2].slice();
    const recording=active.page.body.querySelector<HTMLButtonElement>('#studio-recording');
    if(menus[index][1]==='T'&&recording&&!recording.hidden)items.unshift(['recording','작업 기록 마치기…']);
    const windowTabs=menus[index][1]==='W'?allTabs():[];
    windowTabs.forEach(({button},i)=>items.push(['tab-'+i,(i+1)+'  '+button.querySelector('.studio-tab-name')!.textContent]));
    for(const item of items) {
      if(!item){if(popup.lastElementChild?.tagName==='BUTTON')popup.append(document.createElement('hr'));continue;}
      const [action,label,key,image]=item;
      if(['files','templates','properties'].includes(action)&&!['word','deck','grid'].includes(active.tool||''))continue;
      if(action==='settings'&&!['solid','cad'].includes(active.tool||''))continue;
      // Group keys come from the document engine and may include punctuation and spaces.
      const source=action.includes(':')?null:active.page.body.querySelector<HTMLButtonElement>('#studio-'+action);
      if(!active.tool&&['store','send','help','toggle-bar','layer','settings'].includes(action))continue;
      if(source?.hidden||(!desktop&&action==='quit')||(action==='retry'&&!source))continue;
      const btn=document.createElement('button');btn.type='button';btn.dataset.command=action;btn.setAttribute('role','menuitem');
      const checked=(action==='toggle-band'&&hasBand(active.page.groups()))||(action.startsWith('group:')&&hasBand(active.page.groups())&&action.slice(6)===active.page.groups()?.active)||(action==='tab-'+allTabs().findIndex(t=>t.button.getAttribute('aria-selected')==='true'))||(action==='toggle-status'&&!root.classList.contains('no-status'));
      btn.innerHTML='<span>'+(checked?'✓':image?icon(image):'')+'</span><span></span><kbd></kbd>';
      const tab=action.startsWith('tab-')?windowTabs[Number(action.slice(4))]?.button:undefined;
      if(tab){btn.setAttribute('data-user-content','');btn.title=label;}
      if(action==='retry'&&source){
        btn.setAttribute('data-user-content','');btn.title=source.title;
      }
      btn.children[1].textContent=action==='retry'&&source?.dataset.copy
        ?source.textContent+'  ·  '+source.dataset.copy:label;
      btn.children[2].textContent=formatShortcut(key||'');
      btn.disabled=!!source?.disabled||(!active.page.tool()&&!!source&&!['shelf','open'].includes(action))||(action==='save-as'&&!active.page.tool())||((action==='next-tab'||action==='prev-tab')&&allTabs().length===1);
      // An engine can reorder or remove a document while the Window menu is open.
      btn.onclick=()=>{
        if(!tab){invoke(action);return;}
        hideMenu();moveTo(allTabs().findIndex(t=>t.button===tab));
      };
      popup.append(btn);
    }
    if(popup.lastElementChild?.tagName==='HR')popup.lastElementChild.remove();
    popup.hidden=false;
    const position=()=>{
      const r=menuButton.getBoundingClientRect(),bounds=root.getBoundingClientRect();
      popup.style.left=Math.max(0,Math.min(r.left-bounds.left,root.clientWidth-popup.offsetWidth-4))+'px';
      popup.style.top=r.bottom-bounds.top-1+'px';
    };
    const [label,key]=menus[index];
    const {tool,page}=active;
    if(tool&&hasAdditionalMenus(tool)&&(!items.length||key==='E'||key==='V')){
      const request=++menuRequest,area=document.createElement('div');
      area.className='studio-tool-actions';area.setAttribute('aria-busy','true');
      area.textContent='명령 불러오는 중…';popup.append(area);
      const loading=()=>request===menuRequest&&active?.page===page&&tool===active.tool&&showing===index;
      const openAll=()=>{
        if(items.length){area.remove();return;}
        area.removeAttribute('aria-busy');area.replaceChildren();
        const more=document.createElement('button');
        more.innerHTML='<span></span><span>모든 편집 명령 찾기…</span><kbd>⇧⌘P</kbd>';
        more.setAttribute('role','menuitem');more.onclick=()=>invoke('studio-palette');
        area.append(more);position();if(keyboard)more.focus();
      };
      // Hovering across several menus should not queue an RPC per button.
      window.setTimeout(()=>{
        if(!loading())return;
        void page.actions().then(rows=>{
          if(!loading())return;
          const actions=matchingActions(tool,key,rows);
          if(!actions.length){openAll();return;}
          area.removeAttribute('aria-busy');area.replaceChildren();
          const list=document.createElement('div');
          const draw=(value='')=>{
            list.replaceChildren();
            const search=plain(value);
            for(const action of actions){
              if(search&&!(action.tags.includes(search)||initials(action.title).includes(search)))continue;
              const button=document.createElement('button');
              button.type='button';button.dataset.toolAction=action.id;button.setAttribute('role','menuitem');
              button.innerHTML='<span></span><span></span><kbd></kbd>';
              button.children[1].textContent=action.title;
              button.children[2].textContent=action.shortcut??'';
              button.disabled=!action.enabled;
              button.title=action.enabled?action.title:action.reason&&/[가-힣]/.test(action.reason)?action.reason:'현재 선택에서는 사용할 수 없습니다.';
              button.onclick=()=>{if(loading()){hideMenu();page.execute(action);}};
              list.append(button);
            }
            if(!list.childElementCount){const empty=document.createElement('div');empty.className='studio-menu-empty';empty.textContent='일치하는 명령이 없습니다.';list.append(empty);}
          };
          if(items.length)area.append(document.createElement('hr'));
          if(actions.length>16){
            const input=document.createElement('input');
            input.type='search';labelCommandSearch(input,label);
            input.oninput=()=>{draw(input.value);popup.scrollTop=0;};
            input.onkeydown=e=>{
              if(e.isComposing||e.keyCode===229)return;
              if(e.key==='Enter'){e.preventDefault();list.querySelector<HTMLButtonElement>('button:enabled')?.click();}
            };
            area.append(input);
          }
          area.append(list);draw();position();
          if(keyboard&&!items.length)area.querySelector<HTMLElement>('input,button:enabled')?.focus();
        }).catch(()=>{if(loading())openAll();});
      },keyboard?0:55);
    }
    position();popup.scrollTop=0;
    if(keyboard)popup.querySelector<HTMLElement>('button:enabled')?.focus();
  }
  function onKey(e:KeyboardEvent) {
    if(!root.open||!active||e.defaultPrevented||e.isComposing||e.keyCode===229||childDialog())return;
    if(root.classList.contains('show-quick')&&e.key==='Escape'){
      e.preventDefault();e.stopPropagation();closeQuick();more.focus();return;
    }
    const mod=e.metaKey||e.ctrlKey;
    const plainMod=e.metaKey!==e.ctrlKey&&!e.shiftKey&&!e.altKey;
    let action='';
    if(plainMod&&e.code==='KeyN')action='new';
    if(plainMod&&e.code==='KeyW')action='home';
    if(plainMod&&e.code==='KeyO')action='open';
    if(mod&&!e.altKey&&e.code==='KeyS')action=e.metaKey&&e.ctrlKey?'store':e.shiftKey?'save-as':'save';
    if(plainMod&&e.code==='KeyT')action='new-tab';
    if(mod&&!e.altKey&&e.shiftKey&&e.code==='KeyP')action='studio-palette';
    if(mod&&!e.altKey&&active.tool&&e.code==='KeyZ'&&!(e.target as HTMLElement)?.closest?.('input,textarea,[contenteditable]'))action=e.shiftKey?'redo':'undo';
    if(mod&&!e.altKey&&!e.shiftKey&&e.code==='KeyP'&&['word','deck','grid','pdf'].includes(active.tool||''))action='files';
    if(e.ctrlKey&&e.code==='Tab')action=e.shiftKey?'prev-tab':'next-tab';
    if(plainMod&&e.metaKey&&e.code==='KeyQ'&&desktop)action='quit';
    if(e.key==='F1')action=e.ctrlKey&&active.page.groups()?'toggle-band':'help';
    if(action){e.preventDefault();e.stopPropagation();if(!e.repeat)invoke(action);return;}
    if(e.altKey&&!mod&&e.code==='KeyS'&&!active.tool){e.preventDefault();active.page.command('studio');return;}
    const select=e.key==='F10'?0:e.altKey&&!mod?menus.findIndex(([,key])=>e.code==='Key'+key):-1;
    if(select>=0){e.preventDefault();showMenu(select,true);return;}
    if(showing<0){
      const at=menuButtons.indexOf(e.target as HTMLButtonElement);
      if(at<0||mod||e.altKey||e.shiftKey)return;
      if(e.key==='ArrowDown'){e.preventDefault();showMenu(at,true);}
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();
        const next=menuButtons[(at+menuButtons.length+(e.key==='ArrowLeft'?-1:1))%menuButtons.length];
        next.scrollIntoView?.({block:'nearest',inline:'nearest'});
        next.focus({preventScroll:true});
      }
      return;
    }
    if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();e.stopPropagation();hideMenu();active.page.focus();return;}
    if(e.target instanceof HTMLInputElement&&['ArrowLeft','ArrowRight'].includes(e.key))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      e.preventDefault();showMenu((showing+menus.length+(e.key==='ArrowLeft'?-1:1))%menus.length,true);
    }else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      const buttons=Array.from(popup.querySelectorAll<HTMLButtonElement>('button:enabled'));
      if(!buttons.length)return;
      const old=buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[old<0?(e.key==='ArrowUp'?buttons.length-1:0):(old+buttons.length+(e.key==='ArrowDown'?1:-1))%buttons.length]?.focus();
    }
  }
  root.addEventListener('pointerdown',e=>{
    if(!(e.target as Element).closest('.studio-popup,.menubar,#studio-bar,#studio-more'))hideMenu();
  },true);
  root.addEventListener('click',e=>{
    if((e.target as Element).closest('#studio-bar button'))closeQuick();
  });
  root.addEventListener('change',e=>{if((e.target as Element).id==='studio-switch')closeQuick();});
  root.addEventListener('focusin',e=>{
    if(!(e.target as Element).closest('#studio-bar,#studio-more'))closeQuick();
  });
  window.addEventListener('blur',hideMenu,{signal:listeners.signal});
  window.addEventListener('resize',()=>{if(!root.open)return;hideMenu();arrangeMenus(active?.tool);revealSelectedTab();},{signal:listeners.signal});
  document.addEventListener('keydown',onKey,{capture:true,signal:listeners.signal});
  root.addEventListener('studio-command',event=>invoke((event as CustomEvent<string>).detail));
  root.addEventListener('cancel',e=>{if(e.target===root){e.preventDefault();if(showing>=0||root.classList.contains('show-quick'))hideMenu();else close('one');}});
  q('#studio-back').onclick=suspend;
  q('#studio-new-tab').onclick=()=>invoke('new-tab');
  q('#studio-maximize').onclick=()=>invoke('maximize');
  q('#studio-minimize').onclick=()=>void nativeWindow?.minimize().catch(report);
  q('#studio-close-window').onclick=()=>close('one');
  syncBack(previous);
  document.body.append(root);root.showModal();
  return {root,frames,mount,update,invoke,recoverFocus,resume,
    hasTool:(id:Tool)=>pages.some(entry=>entry.tool===id),
    showTool:(id:Tool)=>{const entry=pages.find(p=>p.tool===id);if(entry&&active?.page.canSwitch())reveal(entry);},
    active:(page:StudioPage)=>root.open&&active?.page===page};
}

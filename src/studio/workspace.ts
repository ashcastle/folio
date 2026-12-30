import {language,label as uiLabel,bindControls} from '../ui-language';
import {formatShortcut} from './shortcuts';
import {toolHelp} from './help';
import {studioMessage} from './feedback';
import {ribbonState,type Ribbon} from './ribbon';
import {isTauri} from "@tauri-apps/api/core";
import {inGpui} from '../gpui';
import {useDesktopCtrlQuit} from "../platform";
import {icon} from '../xp-icons';
import {illustrateChoices,xpPicture} from '../xp-art';
import {createStudioWindow,type StudioPage} from './chrome';
import {projectLabel, extension, ids, studioChoices, tools, toolFor, type Tool} from './catalog';
import {fileName, limit, loadModule, loadPack, packProject, unpackProject, writeFile, type Output} from './files';
import {StudioBridge,projectFormats,workspaceTabs,type WorkspaceTabs,type State,type Step} from './bridge';
import {canStoreTabs,tabName,blankNumber,tabAfterClose,vectorCloseName} from './tabs';
import {installChooser,type ActiveDocument} from './chooser';
import {installPalette} from './palette';
import {installCollection,type Link} from './collection';
import '../startup-explorer.css';
import './workspace.css';

const message=(error:unknown)=>studioMessage(error,'작업을 마치지 못했습니다. 파일과 편집 상태를 확인하세요.');

// WebKit suspends animation frames while the window is hidden. The embedded
// editors announce readiness after drawing, so only count visible time.
function watchStartup(signal:AbortSignal, expired:()=>void){
  let remaining=60000, started=0, timer:number|undefined;
  const pause=()=>{
    if(timer===undefined)return;
    clearTimeout(timer);
    timer=undefined;
    remaining=Math.max(0,remaining-(performance.now()-started));
  };
  const stop=()=>{
    pause();
    document.removeEventListener('visibilitychange',sync);
    signal.removeEventListener('abort',stop);
  };
  const sync=()=>{
    if(document.hidden){pause();return;}
    if(timer!==undefined)return;
    started=performance.now();
    timer=window.setTimeout(()=>{
      if(document.hidden){pause();return;}
      stop();
      expired();
    },remaining);
  };
  signal.addEventListener('abort',stop,{once:true});
  document.addEventListener('visibilitychange',sync);
  sync();
  return stop;
}

type Preferences=[string,string][];
function safeSettings(raw:string){
  if(!/^[{[]/.test(raw.trimStart()))return raw;
  try{
    const obj=JSON.parse(raw,(key,value)=>/recent|historyFiles|recovery|projectPath|filePath|lastFolder|thumbnail/i.test(key)?undefined:value);
    return JSON.stringify(obj);
  }catch{return raw;}
}
export function preferences(entries:unknown):Preferences {
  if(!Array.isArray(entries))return [];
  let length=0;
  return entries.slice(0,64).filter((pair):pair is [string,string]=>{
    if(!Array.isArray(pair)||pair.length!==2)return false;
    const [key,value]=pair;
    return typeof key==='string'&&typeof value==='string'&&key.length<=128
      &&/pref|setting|theme|language|locale|shortcut/i.test(key)&&!/recent|project|recovery|file|path/i.test(key)
      &&(length+=value.length)<=262144;
  }).map(([key,value])=>[key,safeSettings(value)]);
}

// Keep a proven renderer choice only for the lifetime of this WebView.
// A fresh launch should probe the current driver again.
let preferSolidWebGL=false;
// A single modal owns the live canvases. Going back parks the modal in
// place so the browser never unloads a document or loses its undo history.
let studioSession:{root:HTMLDialogElement;resume:(...args:Parameters<typeof openStudio>)=>void}|undefined;
export function openStudio(initial?:Tool,file?:File,previous='home',insert?:(file:File)=>Promise<number>,showShelf=false,initialBatch?:File[],table?:import('./table').TableReader,current?:ActiveDocument):void{
  if(document.querySelector('dialog[open]'))return;
  if(studioSession?.root.isConnected){
    studioSession.resume(initial,file,previous,insert,showShelf,initialBatch,table,current);return;
  }
  const binders=new Set<()=>void>();
  const host=createStudioWindow(previous,id=>mount(id),()=>{
    // A hidden project can outlive the original document. Release its
    // editor callbacks and name while leaving every project frame in place.
    insert=undefined;table=undefined;current=undefined;
    for(const bind of binders)bind();
  });
  studioSession={root:host.root,resume:(id,file,back='home',place,shelf,batch,reader,source)=>{
    // A new document can have been opened while the workspace was parked.
    // Resolve paste and copy targets afresh instead of retaining the old tab.
    insert=place;table=reader;current=source;
    for(const bind of binders)bind();
    host.resume(back);
    if(id||file||shelf||batch?.length){
      if(id&&!file&&!shelf&&!batch?.length&&host.hasTool(id))host.showTool(id);
      else mount(id,file,shelf,batch);
    }
  }};
  mount(initial,file,showShelf,initialBatch);
  function mount(initial?:Tool,file?:File,showShelf=false,initialBatch?:File[]){
    const dialog=document.createElement('section');
    dialog.className='studio-page';
    dialog.innerHTML=`<span hidden id="studio-name"></span><span hidden id="studio-filename"></span>
      <div id="studio-bar" role="toolbar" aria-label="빠른 작업">
        <span class="studio-grip"></span><select id="studio-switch" aria-label="다른 편집 도구 열기" title="다른 편집 도구 열기">${ids.map(id=>`<option value="${id}">${tools[id].title}</option>`).join('')}</select>
        <button id="studio-open" class="studio-icon" title="열기 (⌘O)" aria-label="열기">${icon('folder-open')}</button><button id="studio-layer" title="다른 사진을 현재 작업에 레이어로 넣기" hidden>레이어로 열기…</button><input id="studio-input" type="file" hidden>
        <button id="studio-save" class="studio-icon" title="편집 원본 저장 (⌘S)" aria-label="편집 원본 저장">${icon('save')}</button>
        <button id="studio-cards-open" hidden>표로 시안 만들기…</button>
        <button id="studio-batch-open" hidden>일괄 처리…</button>
        <span class="studio-split"></span><button id="studio-store" title="편집 가능한 버전을 이 기기에 보관">보관</button>
        <button id="studio-send">내보내기…</button>
        <button id="studio-shelf">보관함</button>
        <label id="studio-include" hidden><input type="checkbox" checked> 소스 포함</label>
        <span class="studio-split"></span><button id="studio-undo" class="studio-icon" title="실행 취소 (⌘Z)" aria-label="실행 취소">${icon('undo-2')}</button>
        <button id="studio-redo" class="studio-icon" title="다시 실행 (⇧⌘Z)" aria-label="다시 실행">${icon('redo-2')}</button>
        <button id="studio-palette-toggle" class="studio-icon" title="명령 찾기 (⇧⌘P)" aria-label="명령 찾기">${icon('search')}</button>
        <button id="studio-recording" hidden></button>
        <div id="studio-quick" aria-label="빠른 작업"></div>
        <button id="studio-retry" data-user-content hidden>이전 사본 저장…</button>
        <button id="studio-place" hidden>문서에 삽입</button>
        <button id="studio-help" aria-expanded="false" aria-controls="studio-info">사용법</button>
      </div>
      <aside id="studio-info" hidden></aside>
      <div id="studio-stage">
        <section id="studio-choose" class="xp-explorer" data-view="icons">
        <div class="studio-choose-title"><label for="studio-search">${icon('search')} 찾기(<u>S</u>)</label>
        <input id="studio-search" type="search" autocomplete="off" spellcheck="false" aria-label="도구와 빠른 작업 검색" placeholder="도구, 작업, 확장자 검색" role="combobox" aria-autocomplete="list" aria-controls="studio-results" aria-expanded="false">
        <button type="button" id="studio-choose-open">${icon('folder-open')} 열기…</button>
        <button type="button" id="studio-home-shelf">작업 보관함…</button>
        <button type="button" id="studio-list" aria-pressed="false" title="간단히 보기">목록</button></div>
        <div class="studio-browser">
          <aside class="xp-task-pane" aria-label="작업 선택">
            <section><h2><button class="xp-fold" aria-expanded="true" aria-controls="studio-locations">작업 종류<i></i></button></h2>
              <div class="xp-links" id="studio-locations">
                <button data-kind="all" aria-current="true">${icon('return-home')}<span>모든 도구</span></button>
                <button data-kind="art">${xpPicture('photo')}<span>창작 도구</span></button>
                <button data-kind="office">${xpPicture('word')}<span>문서 도구</span></button>
              </div>
            </section>
            <section><h2><button class="xp-fold" aria-expanded="true" aria-controls="studio-details">자세히<i></i></button></h2>
              <div class="xp-links xp-details" id="studio-details"><div>${xpPicture('batch')}</div><b>Folio</b><p>파일을 끌어 놓거나 도구를 선택하세요.</p></div>
            </section>
          </aside>
          <div class="xp-files">
            <button type="button" hidden data-user-content id="studio-active-document"></button>
            <div id="studio-results" role="listbox" aria-label="검색 결과" hidden></div>
            <section data-group="art"><h2>창작 도구</h2><div class="studio-choices">${studioChoices()}</div></section>
            <section data-group="office"><h2>문서 도구</h2><div class="studio-choices studio-docs">${studioChoices(true)}</div></section>
          </div>
        </div></section>
        <div id="studio-progress" hidden><span role="status"></span><button hidden>다시 열기</button></div>
      </div>
      <footer><span role="status" id="studio-status"></span><span id="studio-tip"></span><span id="studio-auto"></span><span id="studio-engine"></span></footer>
      <dialog id="studio-palette" class="studio-modal" aria-label="명령 찾기"></dialog>
      <dialog id="studio-collection" class="studio-modal" aria-label="작업 보관함"></dialog>
      <dialog id="studio-delivery" class="studio-modal" aria-label="내보내기"></dialog>
      <dialog id="studio-replace-retry" class="studio-modal" aria-labelledby="studio-retry-title" aria-describedby="studio-retry-description">
        <div class="dialog-title" id="studio-retry-title"></div><form method="dialog" class="dialog-content">
          <p id="studio-retry-description" data-user-content></p>
          <div class="dialog-actions"><button value="keep" autofocus></button><button value="replace"></button></div>
        </form>
      </dialog>
      <dialog id="studio-confirm" aria-labelledby="studio-close-title" aria-describedby="studio-warning">
        <div class="dialog-title" id="studio-close-title">작업 닫기</div><form method="dialog" class="dialog-content">
          <p id="studio-warning"></p><div class="dialog-actions"><button value="stay" autofocus>계속 편집</button><button id="studio-retain" type="button">보관하고 닫기</button><button value="leave">저장하지 않고 닫기</button></div>
        </form>
      </dialog>`;
    illustrateChoices(dialog);
    const el=<T extends HTMLElement=HTMLElement>(selector:string)=>dialog.querySelector<T>(selector)!;
    const button=(id:string)=>el<HTMLButtonElement>('#studio-'+id);
    const progress=el('#studio-progress'),status=el('#studio-status');
    const input=el<HTMLInputElement>('#studio-input'), select=el<HTMLSelectElement>('#studio-switch');
    const confirm=el<HTMLDialogElement>('#studio-confirm'),include=el<HTMLInputElement>('#studio-include input');
    const unbind=bindControls(el('#studio-bar'),el('#studio-auto'),el('#studio-choose'),el('#studio-collection'),el('#studio-delivery'),el('#studio-progress button'),el('#studio-confirm .dialog-actions'));
    let tool:Tool|undefined,port:MessagePort|undefined,session:AbortController|undefined;
    let frame:HTMLIFrameElement|undefined,ready=false,dirty=false,inputPending=false,saving=false,importing=false;
    let pending:Output|undefined;
    let exported:File|undefined,link:Link|undefined,palette:ReturnType<typeof installPalette>|undefined;
    let working=false,layer=false,changingTab=false,writes=0;
    let requested=false, issue=false, baking=false;
    const waitForBake=()=>language()==='en'?'Finish or cancel baking before saving or closing.':'베이크가 끝나거나 취소한 뒤 저장하거나 닫으세요.';
    let preview:{seq:number;label:string}|undefined;
    let feedbackTimer:number|undefined;
    let statusKind:'ready'|'bake'|undefined;
    const report=(text:string,warn=false)=>{
      preview=undefined;
      const filename=text===projectLabel(el('#studio-filename').textContent||'');
      // Only the idle label belongs to the interface. Do not translate
      // user-provided filenames or replay a transient message on resume.
      statusKind=filename||warn?undefined:text==='준비됨'?'ready':baking&&text===waitForBake()?'bake':undefined;
      const shown=filename?text:uiLabel(text);
      status.textContent=shown;status.title=shown;status.classList.toggle('warning',warn);
      const footer=status.closest('footer');
      window.clearTimeout(feedbackTimer);
      const transient=!!text&&!warn&&text!=='준비됨'&&!text.startsWith('Opened ')&&text!==projectLabel(el('#studio-filename').textContent||'')&&!/ 파일을 열었습니다\.$/.test(text);
      footer?.classList.toggle('transient',transient);
      if(transient)feedbackTimer=window.setTimeout(()=>footer?.classList.remove('transient'),2300);
    };
    function focus(){if(host.active(page)&&!dialog.querySelector('dialog[open]'))port?.postMessage({type:'focus'});}
    function refreshTitle(){
      const title=el('#studio-name').textContent||'작업 찾기';
      const name=el('#studio-filename').textContent||'';
      host.update(page,title,name,dirty||!!pending||issue,workspace);
      const format=tool?projectFormats[tool].toUpperCase():'';
      const statusText=saving?'저장 중':dirty||pending?'수정됨':name?'열림':'새 작업';
      el('#studio-engine').textContent=tool?uiLabel(statusText)+(format&&!/craft/i.test(format)?'  |  '+format:''):'';
    }
    let titleRequest=0,workspace:WorkspaceTabs|undefined,activeRevision:number|undefined;
    // Display the source filename until the editor renames or closes that tab.
    // Never use a display alias as a path or as an identifier for a save.
    const sourceNames=new Map<number,{internal:string;filename:string}>();
    let closingVector:number|undefined;
    function applyState(source:Link,state:State){
      groups=ribbonState(state.ribbon);mode=typeof state.mode==='string'?state.mode:undefined;
      const tabs=workspaceTabs(state);
      const wasMultiple=(workspace?.items.length??0)>1;
      workspace=tabs;
      // Some editors report the current revision on the active image,
      // others on the document, independently of the modified flag.
      activeRevision=typeof state.active==='object'?state.active?.revision??state.revision:state.revision;
      if(state.tabs){
        const tab=state.tabs.find(t=>t.id===state.documentId);
        el('#studio-filename').textContent=tab?tabName(source.id,tab):'';
        if(tabs)workspace={id:tabs.id,items:state.tabs.map(t=>({...t,name:tabName(source.id,t),generated:!!blankNumber(source.id,t)}))};
      }else if(tabs){
        const live=new Set(tabs.items.map(t=>t.id));
        for(const id of sourceNames.keys())if(!live.has(id))sourceNames.delete(id);
        workspace={...tabs,items:tabs.items.map(doc=>{
          const sourceName=sourceNames.get(doc.id);
          if(!sourceName)return doc;
          if(sourceName.internal===doc.name)return {...doc,name:sourceName.filename};
          sourceNames.delete(doc.id);return doc;
        })};
        const current=workspace.items.find(doc=>doc.id===tabs.id);
        // Keep the filename of a single imported CAD/3D file, but never the
        // title of a closed sibling when a multi-document session shrinks.
        if(current&&(!['solid','cad'].includes(source.id)||wasMultiple||tabs.items.length>1||!el('#studio-filename').textContent)){
          el('#studio-filename').textContent=current.name.split(/[/\\]/).at(-1)||'';
        }
      }
      refreshTitle();
    }
    async function syncTab(){
      const source=link;
      if(!source||importing||changingTab||!ready)return;
      const request=++titleRequest;
      try{
        const state=await source.api.state();
        if(source!==link||request!==titleRequest||importing)return;
        applyState(source,state);
      }catch{/* A transient title query must not interrupt an edit. */}
    }
    function guard(){
      return baking||!!dialog.querySelector('#studio-batch[open]')||!!workspace?.items.some(doc=>doc.dirty)||dirty||inputPending||!!pending||requested||saving||importing||working||issue||!!palette?.recording();
    }
    function beforeUnload(event:BeforeUnloadEvent){
      if(guard()){event.preventDefault();event.returnValue='';}
    }
    // The browser clears dialog.open before dispatching the queued close event.
    // Do not reuse its returnValue or resolve another close request in that gap.
    let decision:symbol|undefined;
    function check(then:()=>void,scope?:{name:string;more:boolean},cancel=focus){
      if(decision||confirm.open||dialog.querySelector('#studio-batch[open]'))return;
      if(saving||working){report('현재 작업을 마친 뒤 다시 시도하세요.');return;}
      if(baking){report(waitForBake());return;}
      if(!guard()){then();return;}
      // A checkpoint belongs to this engine. Other workspaces, even ones of
      // the same type, have their own save decision in the close loop.
      const retainAll=!!link&&canStoreTabs(link.id);
      const count=workspace?.items.length||1;
      const multi=count>1;
      const title=uiLabel(el('#studio-name').textContent||'현재 작업');
      const en=language()==='en';
      const label=multi?title+(en?' · '+count+' documents':' · 문서 '+count+'개'):scope?.name||title;
      el('#studio-close-title').textContent=en?'Close '+label+'?':label+' 닫기';
      const hidden=!link||!ready||!!pending||!!palette?.recording()||importing||multi&&!retainAll;
      button('retain').hidden=hidden;
      button('retain').textContent=en?(multi?'Keep '+count+' drafts and close':'Keep a draft and close')
        :multi?count+'개 보관하고 닫기':'보관하고 닫기';
      const message=pending?'저장을 마치지 않았습니다. 지금 닫으면 저장하지 않은 내용이 사라집니다.'
        :palette?.recording()?'저장하지 않은 작업 순서가 있습니다. 계속 편집을 눌러 기록을 마치세요.'
        :hidden?'저장하지 않은 변경 사항이 사라집니다. 내용을 유지하려면 계속 편집을 눌러 저장하세요.'
        :(multi?'이 문서 '+count+'개를':'이 작업을')+' 기기의 작업 보관함에 남길까요? 원본 파일은 변경되지 않습니다.';
      const english=pending?'A copy has not been saved. Closing now will discard unsaved changes.'
        :palette?.recording()?'A recording is in progress. Choose Keep editing to finish recording.'
        :hidden?'Your changes will be lost. Choose Keep editing to save them first.'
        :`Keep ${multi?'these '+count+' documents':'a draft'} on this device? The original files will remain unchanged.`;
      el('#studio-warning').textContent=en?english+(scope?.more?' Other tabs will be reviewed separately.':'')
        :message+(scope?.more?' 다른 탭의 변경 사항은 따로 확인합니다.':'');
      const token=Symbol();
      button('retain').onclick=async()=>{
        const choices=Array.from(confirm.querySelectorAll('button'));
        choices.forEach(b=>{b.disabled=true;});
        try{
          const stored=await collection.checkpoint(retainAll);
          if(decision!==token||!confirm.open)return;
          if(stored)confirm.close('leave');
          else el('#studio-warning').textContent=status.textContent;
        }finally{choices.forEach(b=>{b.disabled=false;});}
      };
      confirm.returnValue='stay';
      confirm.showModal();
      decision=token;
      confirm.addEventListener('close',()=>{
        decision=undefined;
        if(confirm.returnValue==='leave')then();else cancel();
      },{once:true});
    }
    function dispose(){
      window.clearTimeout(feedbackTimer);status.closest('footer')?.classList.remove('transient');
      collection.stop();session?.abort();port?.close();frame?.remove();
      palette=undefined;link=undefined;working=layer=changingTab=false;
      baking=ready=dirty=inputPending=saving=importing=requested=issue=false;
      exported=undefined;button('place').hidden=true;
      groups=undefined;mode=undefined;activeRevision=closingVector=undefined;sourceNames.clear();
      port=undefined;frame=undefined;pending=undefined;button('retry').hidden=true;
    }
    function close(){if(host.active(page))host.invoke('home');}
    let groups:Ribbon|undefined,mode:string|undefined;
    const page:StudioPage={
      body:dialog,tool:()=>tool,frame:()=>frame,focus,report,command,
      setSurfaceActive:value=>port?.postMessage({type:'surface-active',value}),
      actions:()=>palette?.menuActions()??Promise.resolve([]),
      execute:a=>palette?.menuAction(a),
      groups:()=>groups,mode:()=>mode,
      async selectGroup(action,modeChange=false){
        const source=link;
        if(!source||!ready||!page.canSwitch())return;
        const request=++titleRequest;
        try{
          const state=await (modeChange?source.api.mode(action):source.api.ribbon(action));
          if(source===link&&request===titleRequest)applyState(source,state);
        }finally{
          if(source===link){
            focus();
            window.setTimeout(()=>{if(source===link)void syncTab();},230);
          }
        }
      },
      async document(action,id){
        const source=link;
        if(!source||!ready||working||saving||importing||requested)return;
        // A cancelled export is a detached snapshot. It must survive a
        // tab switch, but it must not hold the whole editor hostage.
        const before=workspace,outputCount=writes;
        const live=()=>source===link&&ready&&!source.signal.aborted;
        closingVector=source.id==='vector'&&action==='close'?id:undefined;
        working=changingTab=true;update();
        try{
          ++titleRequest;
          let state=await source.api.tab(action,id);
          if(!live())return;
          if(action!=='close'){
            applyState(source,state);
            if(action==='select')report(projectLabel(el('#studio-filename').textContent||'준비됨'));
            collection.schedule();return;
          }
          const prompted=state.closePending===true;
          if(prompted){
            applyState(source,state);
            // Keyboard navigation normally keeps focus in the tab strip. A
            // question drawn inside the frame must receive Esc and Enter.
            if(host.active(page)){frame?.focus({preventScroll:true});focus();}
          }
          // Let the user take as long as they need. State is read-only and
          // serialized by this page's bridge. Never re-send a close command.
          while(state.closePending===true||saving||requested){
            await new Promise<void>(resolve=>window.setTimeout(resolve,180));
            if(!live())return;
            if(saving||requested)continue;
            state=await source.api.state();
            if(!live())return;
          }
          const decision=tabAfterClose(source.id,before,workspaceTabs(state),id,prompted&&writes===outputCount);
          if(decision.restore!==undefined&&writes===outputCount){
            try{state=await source.api.tab('select',decision.restore);}
            finally{if(live())applyState(source,state);}
          }else applyState(source,state);
          if(!live())return;
          if(decision.closed&&writes===outputCount)report('탭을 닫았습니다.');
          window.setTimeout(()=>{if(live())void syncTab();},300);
          collection.schedule();
          if(decision.dismissed)return 'dismissed' as const;
        }finally{if(source===link){closingVector=undefined;working=changingTab=false;update();focus();}}
      },
      canSwitch:()=>{
        if(saving||working||importing||requested){report('현재 작업을 마친 뒤 전환하세요.');return false;}
        return true;
      },
      guarded:guard,revision:()=>activeRevision,requestClose:check,
      release:()=>{
        binders.delete(bind);
        if(!binders.size&&studioSession?.root===host.root)studioSession=undefined;
        unbind();dispose();window.removeEventListener('beforeunload',beforeUnload);
        document.removeEventListener('keydown',onShortcut);
        dialog.dispatchEvent(new Event('close'));
      }
    };
    function update(){
      for(const id of ['open','save','undo','redo','store','send','palette-toggle','shelf','recording','layer','batch-open','cards-open'])button(id).disabled=!ready||saving||importing||working;
      if(baking)for(const id of ['save','store','send'])button(id).disabled=true;
      el('#studio-quick').inert=working||saving||importing||!ready;
      button('retry').disabled=saving||working||importing;
      refreshTitle();
      button('place').disabled=saving||importing||working;
      select.disabled=saving||importing||working;
      include.disabled=saving||importing||working;
    }
    function copyLabel(file:Output) {
      // Never use this abbreviated label for a write, only for display.
      return projectLabel(file.name.normalize('NFC').split(/[/\\:]/).at(-1)||uiLabel('문서'));
    }
    function labelRetry(){
      const retry=button('retry'),en=language()==='en';
      retry.hidden=!pending;
      if(!pending){retry.removeAttribute('title');delete retry.dataset.copy;return;}
      retry.dataset.copy=copyLabel(pending);
      retry.textContent=extension(pending.name)==='fcproj'
        ?en?'Save previous edits only…':'이전 편집 정보만 저장…'
        :en?'Save previous copy…':'이전 사본 저장…';
      retry.title=copyLabel(pending)+(en?' · Does not include later edits':' · 이후 수정한 내용은 포함되지 않습니다');
    }
    function replaceRetry(previous:Output,next:Output):Promise<boolean>{
      if(!host.active(page)||confirm.open||decision)return Promise.resolve(false);
      const prompt=el<HTMLDialogElement>('#studio-replace-retry'),en=language()==='en';
      const oldName=copyLabel(previous),newName=copyLabel(next);
      el('#studio-retry-title').textContent=en?'Save a new copy?':'새 사본을 저장할까요?';
      el('#studio-retry-description').textContent=en
        ?`If you save “${newName}” now, you can no longer retry the earlier copy of “${oldName}”. Your open documents will stay open.`
        :`지금 ‘${newName}’ 저장을 시작하면 ‘${oldName}’의 이전 사본은 다시 저장할 수 없습니다. 열어 둔 문서는 그대로 유지됩니다.`;
      el('#studio-replace-retry [value=keep]').textContent=en?'Cancel':'취소';
      el('#studio-replace-retry [value=replace]').textContent=en?'Continue saving':'저장 계속';
      prompt.returnValue='keep';
      prompt.showModal();
      return new Promise(resolve=>prompt.addEventListener('close',()=>{
        resolve(host.active(page)&&prompt.returnValue==='replace'&&previous===pending);
      },{once:true}));
    }
    async function write(output:Output,sources?:File[],warning?:string){
      if(saving){report('저장 중입니다. 끝난 뒤 다시 내보내세요.',true);issue=true;return;}
      const retry=pending===output;
      ++writes;saving=true;requested=false;update();
      try{
        if(pending&&!retry&&!await replaceRetry(pending,output)){
          report(language()==='en'?'New save canceled. The previous copy is still available.':'새 저장을 취소했습니다. 이전 사본은 그대로 남아 있습니다.',true);
          return;
        }
        pending=output;report('저장 준비 중…');
        if(warning)throw Error(warning+' 저장 재시도 시 편집 정보만 저장됩니다.');
        if(sources?.length){
          try{pending=await packProject(tool==='effect'?'effect':'film',output,sources);}
          catch(error){throw Error(message(error)+' 저장 재시도 시 편집 정보만 저장됩니다.');}
        }
        const name=await writeFile(pending);
        if(!name){
          report(language()==='en'?'Save canceled. Use File to retry this copy or Save for the latest edits.':'저장을 취소했습니다. 파일 메뉴에서 이전 사본을 저장하거나 저장 버튼으로 최신 내용을 저장하세요.',true);
          return;
        }
        const en=language()==='en';
        const detail=retry?(en?' · Previous copy, without later edits':' · 이후 수정을 제외한 이전 사본')
          :changingTab?(en?' · The tab is still open':' · 편집 탭은 열려 있습니다'):'';
        const native=inGpui||isTauri();
        report(projectLabel(name)+(en?(native?' saved':' download requested'):(native?' 저장됨':' 다운로드 요청됨'))+detail);
        if(insert&&/\.(png|jpe?g)$/i.test(name)&&pending.bytes.byteLength<=10*1024*1024){
          exported=new File([pending.bytes],name,{type:extension(name)==='png'?'image/png':'image/jpeg'});
          button('place').hidden=false;button('place').title=language()==='en'?'Insert '+name+' at the cursor':name+'을 문서의 커서 위치에 삽입';
        }
        pending=undefined;
      }catch(error){report(message(error),true);}
      finally{saving=false;labelRetry();update();}
    }
    // Toolbar buttons use the editor's command API. Dispatching a synthetic
    // keydown to an unfocused canvas can be ignored or land in a text field.
    async function perform(action:'save'|'save-as'|'undo'|'redo'){
      const active=link;
      if(!active||!ready||importing||saving||working)return;
      if(baking&&(action==='save'||action==='save-as')){report(waitForBake());return;}
      working=true;update();
      try{
        if(action==='save'||action==='save-as'){
          report('편집 원본을 준비하고 있습니다…');
          const data=await collection.output(active,projectFormats[active.id],undefined,include.checked);
          if(active===link)await write(data);
        }else{
          await active.api.history(action);
          if(active!==link)return;
          report(action==='undo'?'실행 취소':'다시 실행');
          collection.schedule();
        }
      }catch(error){if(active===link)report(message(error),true);}
      finally{if(active===link){working=false;update();focus();void syncTab();}}
    }
    async function read(files:File[],openingPhoto=false){
      if(!tool||!ready||!port||!link||!files.length||importing||saving||working)return;
      const place=layer;layer=false;
      const active=port,api=link.api;
      titleRequest++;
      importing=true;update();
      try{
        for(const item of files){
          const name=fileName(item.name);
          if(tool==='cad'&&/\.(dwg|dwt|dws)$/i.test(item.name)&&item.size>16*1024*1024)throw Error('16MB 이하 DWG 또는 DXF 도면을 선택하세요.');
          if(!item.size||item.size>limit)throw Error('비어 있지 않은 512MB 이하 파일을 선택하세요.');
          if(!tools[tool].formats.split(' ').includes(extension(name)))throw Error('이 편집기에서 지원하는 파일을 선택하세요.');
          const opening=language()==='en'?'Opening '+projectLabel(name)+'…':projectLabel(name)+' 여는 중…';
          if(openingPhoto)el('#studio-progress span').textContent=opening;
          report(opening);
          const portable=tool==='film'&&extension(name)==='fcpkg'||tool==='effect'&&extension(name)==='ecpkg';
          const bundle=portable?await unpackProject(tool==='film'?'film':'effect',item):undefined;
          if(active!==port)return;
          const result=await api.open(name===item.name?item:new File([item],name,{type:item.type}),place,bundle);
          if(active!==port)return;
          if(!place){
            const tab=result.opened;
            if(result.confirmed&&tab&&Number.isSafeInteger(tab.id)&&tab.id>=0&&typeof tab.name==='string'){
              sourceNames.set(tab.id,{internal:tab.name,filename:name});
            }
            el('#studio-filename').textContent=name;refreshTitle();
          }
          if(bundle&&tool==='film'&&result.preview){
            const label='프로젝트와 소스 '+result.count+'개';
            report(label+' 연결됨 · 영상 미리보기 준비 중…');
            preview={seq:result.preview,label};
            continue;
          }
          report(bundle?'프로젝트와 소스 '+result.count+'개를 열었습니다.':
            tool==='film'&&extension(name)==='fcproj'?'원본 미디어가 별도로 필요할 수 있습니다.':
            !result.confirmed?'편집기에 파일을 전달했습니다.':place?'새 레이어에 넣었습니다.':language()==='en'?'Opened '+projectLabel(name)+'.':projectLabel(name)+' 파일을 열었습니다.');
        }
        focus();
      }catch(error){if(active===port)report(message(error),true);}
      finally{
        if(active===port){
          if(openingPhoto&&ready)el('#studio-progress').hidden=true;
          importing=false;update();void syncTab();
        }
      }
    }
    function pick(files:File[]){
      if(!files.length)return;
      if(!tool){
        const file=files[0];
        if(files.length!==1){report('먼저 한 파일을 선택하세요.',true);return;}
        const target=toolFor(file.name)??ids.find(id=>tools[id].formats.split(' ').includes(extension(file.name)));
        if(!target){report('이 파일을 열 수 있는 도구가 없습니다.',true);return;}
        start(target,file);return;
      }
      const id=tool;
      const replace=id==='cad'||id==='material'||id==='light'&&files.some(f=>/\.olight$/i.test(f.name))||
        id==='ani'&&files.some(f=>/\.(?:anicraft|xfl|fla)$/i.test(f.name))||(id==='film'||id==='effect')&&files.some(f=>/\.(?:fc|ec)(?:proj|pkg)$/i.test(f.name))||
        id==='solid'||id==='texture'&&files.some(f=>/\.(tcraft|obj|glb|gltf|fbx|stl|usd[acz]?|abc|ply|dae)$/i.test(f.name))||id==='sound'&&files.some(f=>/\.scraftz?$/i.test(f.name));
      if(replace&&files.length!==1){report('프로젝트는 한 번에 하나씩 열어 주세요.',true);return;}
      if(replace&&(guard()||el('#studio-filename').textContent)&&page.canSwitch())mount(id,files[0]);
      else void read(files);
    }
    function refreshHelp(id:Tool){
      const info=toolHelp(id), paletteKey=formatShortcut('Shift+Mod+P');
      el('#studio-tip').textContent=info.tip;
      if(frame)frame.title=info.title;
      el('#studio-info').textContent=language()==='en'
        ?info.info+' Find a command ('+paletteKey+') to run it or record a sequence. Choose Keep to save a draft on this device.'+(insert?' Export a PNG or JPEG up to 10 MB to insert it in your document.':'')
        :info.info+' 명령 찾기('+paletteKey+')에서 작업을 실행하거나 순서대로 기록할 수 있습니다. 열려 있는 작업 하나를 보관하려면 보관을 누르세요.'+(insert?' 내보내기에서 PNG 또는 JPEG로 10MB 이하의 그림을 넣을 수 있습니다.':'');
    }
    function start(id:Tool,first?:File,shortcut?:string,webgl=id==='solid'&&preferSolidWebGL){
      dispose();
      workspace=undefined;groups=undefined;tool=id;select.value=id;
      const channel=new MessageChannel(),active=channel.port1;
      const ctrlQuit=useDesktopCtrlQuit();
      let info=toolHelp(id),frameLanguage=language(),starting=false;
      const controller=new AbortController();
      session=controller;port=active;
      const api=new StudioBridge(active,controller.signal);
      collection.reset();
      el('#studio-choose').hidden=true;
      el('#studio-bar').hidden=false;
      el('#studio-name').textContent=tools[id].title;
      el('#studio-info').hidden=true;button('help').setAttribute('aria-expanded','false');
      refreshHelp(id);
      el('#studio-filename').textContent='';
      el('#studio-include').hidden=!['film','effect'].includes(id);
      el('#studio-layer').hidden=id!=='photo';
      button('batch-open').hidden=id!=='photo';
      button('cards-open').hidden=id!=='fig';
      include.checked=true;
      input.accept=info.formats.split(' ').map(f=>'.'+f).join(',');
      input.multiple=['film','sound','effect','light','grid','deck','word','pdf','photo','vector','design','fig'].includes(id);
      report('');update();
      const view=document.createElement('iframe');
      frame=view;view.title=info.title;view.setAttribute('sandbox','allow-scripts');
      view.setAttribute('referrerpolicy','no-referrer');
      progress.hidden=false;progress.classList.remove('failed');
      const stage=el('#studio-progress span'),retry=el('#studio-progress button');
      retry.hidden=true;
      function progressText(){
        const en=language()==='en';
        if(!retry.hidden)return en?info.title+' is still loading. You can wait or reopen it.'
          :info.title+' 준비 중입니다. 조금 더 기다리거나 다시 여세요.';
        if(starting)return en?'Starting '+info.title+'…':info.title+' 시작 중…';
        return en?'Loading '+info.title+'…':info.title+' 불러오는 중…';
      }
      stage.textContent=progressText();
      // A parked frame owns its unsaved project and undo stack. Retain the
      // same port, even if the user changes languages during startup.
      const syncLanguage=()=>{
        if(active!==port||!ready||frameLanguage===language())return;
        frameLanguage=language();
        active.postMessage({type:'language',value:frameLanguage,editorTitle:info.title});
      };
      window.addEventListener('folio:language',()=>{
        if(active!==port)return;
        info=toolHelp(id);
        labelRetry();refreshHelp(id);
        if(statusKind)status.textContent=status.title=statusKind==='ready'?uiLabel('준비됨'):waitForBake();
        if(!ready&&!progress.classList.contains('failed'))stage.textContent=progressText();
        syncLanguage();
      },{signal:controller.signal});
      const key='officer.studio.preferences.'+id;
      const fail=(error:unknown)=>{
        if(active!==port)return;
        if(webgl&&starting&&!link)preferSolidWebGL=false;
        // A crashed renderer cannot announce the end of a running bake.
        // Retain the discard decision, but let the user close or retry it.
        stopWaiting();issue=ready||issue||baking;
        // A failed download cannot deliver its promised bytes. Keep an
        // actual file write locked until its own finally block completes.
        ready=baking=requested=false;
        if(statusKind==='bake')report(studioMessage(error,'편집기를 다시 열어 주세요.'),true);
        update();
        progress.hidden=false;progress.classList.add('failed');
        stage.textContent=studioMessage(error,'편집기를 시작할 수 없습니다. 다시 열어 주세요.');
        retry.hidden=false;
      };
      // A cold WebAssembly compile can take over a minute. Keep listening for
      // the same instance and offer a retry without reporting a crash.
      const stopWaiting=watchStartup(controller.signal,()=>{
        if(active!==port||ready)return;
        retry.hidden=false;
        stage.textContent=progressText();
      });
      let retryWebGL=false;
      retry.onclick=()=>check(()=>start(id,first,shortcut,retryWebGL));
      const batchOnly=initialBatch!==undefined&&id==='photo';
      const pack=loadPack(id,controller.signal,batchOnly);
      void pack.catch(fail);
      active.onmessage=async({data})=>{
        if(active!==port)return;
        try{
          switch(data.type){
            case 'connected':{
              const {packed,files}=await pack;
              if(active!==port)return;
              starting=true;stage.textContent=progressText();
              let settings:Preferences=[];
              try{settings=preferences(JSON.parse(localStorage.getItem(key)||'[]'));}catch{/* use defaults */}
              active.postMessage({type:'init',editorTitle:info.title,packed,files,settings,visible:host.active(page)},[packed,...Object.values(files)]);
              break;
            }
            case 'batch-module':{
              if(!batchOnly||!ready||!working)break;
              try{
                const packed=await loadModule('photo',controller.signal);
                if(active===port)active.postMessage({type:'batch-module',seq:data.seq,packed},[packed]);
              }catch(e){if(active===port)active.postMessage({type:'batch-module',seq:data.seq,message:message(e)});}
              break;
            }
            case 'prefs':try{localStorage.setItem(key,JSON.stringify(preferences(data.entries)));}catch{/* optional */}break;
            case 'ready':
              if(webgl)preferSolidWebGL=true;
              stopWaiting();ready=true;progress.hidden=!(id==='photo'&&first&&!batchOnly);retry.hidden=true;syncLanguage();
              link={id,api,signal:controller.signal};
              if(batchOnly){
                el('#studio-bar').hidden=true;
                el('#studio-name').textContent='사진 일괄 처리';
                const {openBatch}=await import('./batch');
                if(active!==port)return;
                openBatch({api,signal:controller.signal,root:dialog,focus:close,report,busy:v=>{working=v;update();}},initialBatch);
                initialBatch=undefined;
                break;
              }
              palette=installPalette({dialog,tool:id,api,signal:controller.signal,focus,report,
                run:async(steps:Step[],title:string)=>{
                  if(working||saving||importing||active!==port)throw Error('현재 작업을 마친 뒤 다시 시도하세요.');
                  working=true;update();report(title+' 실행 중…');
                  try{
                    const result=await api.execute(steps);
                    if(active===port){collection.schedule();void syncTab();}
                    return result;
                  }finally{if(active===port){working=false;update();}}
                }});
              update();
              report('준비됨');focus();
              if(first)void read([first],id==='photo');
              else if(shortcut)void palette?.show(shortcut);
              else window.setTimeout(()=>{if(active===port)void syncTab();},150);
              break;
            case 'input-pending':inputPending=true;break;
            case 'dirty':
              if(data.settled)inputPending=false;
              dirty=!!data.dirty;
              if(ready&&id==='texture'&&typeof data.baking==='boolean'&&data.baking!==baking){
                baking=data.baking;
                if(!baking&&statusKind==='bake')report('준비됨');
                update();
              }else refreshTitle();
              if(dirty&&!baking)collection.schedule();
              break;
            case 'reply':api.reply(data);break;
            case 'surface-inactive':host.recoverFocus();break;
            case 'palette':if(host.active(page)&&!working&&!saving)palette?.show();break;
            case 'checkpoint':if(host.active(page))command('store');break;
            case 'save-project':if(host.active(page))command('save');break;
            case 'activity':collection.schedule();void syncTab();break;
            case 'saving':
              if(ready){requested=true;report('저장 데이터 준비 중…');}
              break;
            case 'save':
              if(data.bytes instanceof ArrayBuffer&&typeof data.name==='string'){
                const name=id==='vector'&&closingVector!==undefined
                  ?vectorCloseName(data.name,sourceNames.get(closingVector)?.filename):data.name;
                void write({...data,name},data.sources,data.warning);
              }
              break;
            case 'pick':if(host.active(page))command('open');break;
            case 'drop':if(ready&&Array.isArray(data.files))pick(data.files);break;
            case 'file-menu':case 'toggle-band':case 'undo':case 'redo':
            case 'new':case 'new-tab':case 'next-tab':case 'prev-tab':case 'files':case 'save-as':
              if(host.active(page))host.invoke(data.type);
              break;
            case 'quit':
              if(ctrlQuit&&host.active(page)&&!document.querySelector('dialog[open]:not(#studio)'))host.invoke('quit');
              break;
            case 'close':close();break;
            case 'failed':
              // WebKit may only report "Script error." when WebGPU fails in
              // the opaque frame. Try Solid's WebGL2 backend once, before any
              // project is delivered. A parked tab can retry when selected.
              if(id==='solid'&&starting&&!link&&!webgl&&!guard()&&typeof data.message==='string'&&
                /^(?:Script error\.?)$|\b(?:WebGPU|GPUDevice|GPUAdapter|GPUCanvasContext)\b/i.test(data.message)){
                retryWebGL=true;
                if(host.active(page)){start(id,first,shortcut,true);break;}
              }
              fail(data.message);break;
            case 'film-preview':
              if(preview&&preview.seq===data.seq){
                const suffix=data.result==='ready'?'미리보기 준비됨':data.result==='waiting'?'미리보기가 지연됩니다. 재생 위치를 확인하세요.':'재생 위치를 선택하세요.';
                report(preview.label+' 연결됨 · '+suffix);
              }
              break;
            case 'problem':requested=false;report(message(data.message),true);break;
          }
        }catch(error){fail(error);}
      };
      view.addEventListener('load',()=>view.contentWindow?.postMessage('officer:connect','*',[channel.port2]),{once:true});
      view.src='/studio/frame.html?engine='+id+'&empty&lang='+frameLanguage+(webgl?'&webgl':'')+(ctrlQuit?'&ctrl-quit':'')+(id==='light'?'&store=memory&workers=0':id==='deck'||(id==='cad'||id==='texture')&&!first?'&blank':batchOnly?'&batch':'');
      host.frames.prepend(view);
    }
    function command(id:string){
      if(dialog.querySelector('dialog[open]'))return;
      switch(id){
        case 'home':close();break;
        case 'store':if(tool)button('store').click();break;
        case 'studio':case 'studio-palette':if(!tool)search();else if(!working&&!saving&&!importing)palette?.show();break;
        case 'save':case 'save-as':case 'undo':case 'redo':void perform(id);break;
        case 'open':if(ready||!tool){layer=false;input.click();}break;
        case 'shortcuts':case 'help':{
          const help=el('#studio-info');help.hidden=!help.hidden;
          button('help').setAttribute('aria-expanded',String(!help.hidden));break;
        }
      }
    }
    // WebKit briefly targets the body between closing a modal and focusing
    // the sandboxed editor. Keep shortcuts scoped to this workspace during it.
    function onShortcut(e:KeyboardEvent){
      if(!host.active(page)||e.defaultPrevented||e.altKey)return;
      if(e.target!==document.body&&e.target!==document&&e.target!==document.documentElement&&!dialog.contains(e.target as Node))return;
      if(e.isComposing||dialog.querySelector('dialog[open]')||e.keyCode===229||(!e.metaKey&&!e.ctrlKey))return;
      if(e.shiftKey&&e.code==='KeyP'){e.preventDefault();e.stopPropagation();if(!e.repeat)palette?.show();return;}
      if((e.shiftKey||e.ctrlKey&&e.metaKey)&&/^Key[OW]$/.test(e.code))return;
      const action=({s:e.ctrlKey&&e.metaKey?'store':e.shiftKey?'save-as':'save',o:'open',w:'home',z:e.shiftKey?'redo':'undo'} as Record<string,string>)[/^Key[A-Z]$/.test(e.code)?e.code.slice(3).toLowerCase():e.key.toLowerCase()];
      if(action){e.preventDefault();e.stopPropagation();if(!e.repeat)command(action);}
    }
    document.addEventListener('keydown',onShortcut);
    for(const kind of ['dragover','drop'] as const)dialog.addEventListener(kind,e=>{
      e.stopPropagation();e.preventDefault();
      if(kind==='drop'&&!dialog.querySelector('dialog[open]'))pick(Array.from(e.dataTransfer?.files??[]));
    });
    button('place').onclick=async()=>{
      if(!insert||!exported||saving||importing)return;
      const picture=exported;
      saving=true;update();
      try{
        if(await insert(picture)){
          report('문서에 그림을 삽입했습니다. '+picture.name);
          exported=undefined;button('place').hidden=true;
        }else report('그림을 넣지 못했습니다. 문서의 커서 위치와 그림 형식을 확인하세요.',true);
      }catch(error){report(message(error),true);}
      finally{saving=false;update();}
    };
    const collection=installCollection({root:dialog,link:()=>link,file:()=>el('#studio-filename').textContent||'',
      alias:(id,internal)=>{
        const known=sourceNames.get(id);
        return known?.internal===internal?known.filename:undefined;
      },
      canWork:()=>ready&&!working&&!saving&&!importing,onBusy:v=>{working=v;update();},
      onOpen:(target,source)=>{
        if(tool===target&&ready)pick([source]);
        else if(tool&&page.canSwitch())mount(target,source);
        else if(!tool)start(target,source);
      },
      get onPlace(){return insert;},onSave:out=>write(out),report,focus});
    button('choose-open').onclick=()=>command('open');
    input.accept=[...new Set(ids.flatMap(id=>tools[id].formats.split(' ')))].map(f=>'.'+f).join(',');
    button('shelf').onclick=button('home-shelf').onclick=()=>void collection.shelf();
    button('cards-open').onclick=async()=>{
      const active=link;
      if(!active||active.id!=='fig'||working||saving||importing||dialog.querySelector('dialog[open]'))return;
      button('cards-open').disabled=true;
      try{
        const {openCards}=await import('./data-cards');
        if(active===link&&!working&&!saving&&!importing)await openCards({
          api:active.api,root:dialog,signal:active.signal,focus,report,current:table,
          busy:v=>{if(active===link){working=v;update();}},
          create:()=>palette?.show('fig.cover'),changed:()=>collection.schedule()
        });
      }catch(e){report(message(e),true);}
      finally{update();}
    };
    button('batch-open').onclick=async()=>{
      const active=link;
      if(!active||active.id!=='photo'||working||saving||importing||dialog.querySelector('dialog[open]'))return;
      button('batch-open').disabled=true;
      try{
        const {openBatch}=await import('./batch');
        if(active===link&&!working&&!saving&&!importing)openBatch({api:active.api,signal:active.signal,root:dialog,focus,report,
          busy:value=>{if(active===link){working=value;update();}}});
      }catch(e){report(message(e),true);}
      finally{update();}
    };
    button('store').onclick=()=>void collection.checkpoint();
    button('send').onclick=()=>void collection.deliver();
    button('layer').onclick=()=>{if(ready&&!working){layer=true;input.click();}};
    input.oncancel=()=>{layer=false;};
    for(const name of ['open','save','undo','redo','help'])button(name).onclick=()=>command(name);
    button('retry').onclick=()=>{if(pending)void write(pending);};
    select.onchange=()=>{
      const next=select.value as Tool;
      if(tool)select.value=tool;
      if(next===tool||!page.canSwitch())return;
      if(guard()||el('#studio-filename').textContent||workspace?.items.length)mount(next);
      else start(next);
    };
    input.onchange=()=>{const files=Array.from(input.files??[]);input.value='';pick(files);};
    include.onchange=()=>{port?.postMessage({type:'portable',value:include.checked});focus();};
    dialog.querySelectorAll<HTMLButtonElement>('[data-studio]').forEach(b=>b.onclick=()=>start(b.dataset.studio as Tool));
    el('#studio-bar').hidden=true;
    const search=installChooser(el('#studio-choose'),start,current,value=>{working=value;update();},report);
    el('#studio-name').textContent='작업 찾기';
    const bind=()=>{
      search.setDocument(tool?undefined:current);
      if(tool)refreshHelp(tool);
      refreshTitle();
      button('place').hidden=!insert||!exported;
    };
    binders.add(bind);
    host.mount(page);
    window.addEventListener('beforeunload',beforeUnload);
    if(initial)start(initial,file);
    if(showShelf)void collection.shelf();
    else if(!initial)search();
  }
}

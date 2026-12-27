// This frame has an opaque origin, no Tauri API, no network and no top navigation.
// One MessagePort per instance. A new editor never receives a previous editor's bytes.
(() => {
  'use strict';
  const id = new URLSearchParams(location.search).get('engine');
  self.folioLanguage = new URLSearchParams(location.search).get('lang')==='en'?'en':'ko';
  if (!['cad','film','photo','sound','effect','texture','solid','vector','light','ani','design','fig','material','grid','deck','word','pdf'].includes(id)) return;
  // Tauri attaches a style nonce to this page. Reuse it for the editors'
  // dynamic styles (including file chooser overlays) within this opaque frame.
  const nonce=document.querySelector('style[nonce]')?.nonce;
  if(nonce){
    const element=document.createElement.bind(document);
    document.createElement=(tag,options)=>{
      const node=element(tag,options);
      if(node.localName==='style')node.nonce=nonce;
      return node;
    };
  }
  const prefix = id+'craft';
  const canvas = document.querySelector('canvas');
  function frameLabels(lang,title) {
    const en=lang==='en';
    document.documentElement.lang=lang;
    document.title=en?'Folio Studio':'Folio 창작 도구';
    canvas.setAttribute('aria-label',(title?title+' ':'')+(en?(title?'workspace':'Workspace'):'작업 영역'));
    const help=document.querySelector('#canvas-help');
    if(help)help.textContent=en?'Press F10 to open the File menu.':'F10 키를 누르면 파일 메뉴가 열립니다.';
  }
  frameLabels(self.folioLanguage);
  const bufferedUI=['word','deck','grid','fig','film','photo'].includes(id);
  let languageRetry,paintHandle,resizeTimer,passes=0;
  function refreshSurface(){
    if(!surfaceActive||!passes||paintHandle!==undefined)return;
    paintHandle=requestAnimationFrame(()=>{
      paintHandle=undefined;
      if(!surfaceActive||!passes||!ready||failed)return;
      // A parked WebGPU surface can retain earlier render targets. Request
      // three visible frames without touching the selection or undo stack.
      // The photo editor exposes repaint, the others renew the UI locale.
      --passes;
      if(canvas.clientWidth&&canvas.clientHeight){
        try{
          if(id==='photo')OfficerEngine.officerRepaint?.();
          else OfficerEngine.officerSetLanguage(self.folioLanguage==='en');
        }catch{/* The engine may still be drawing. Try the next frame. */}
      }
      refreshSurface();
    });
  }
  function schedulePaint(){
    passes=3;
    refreshSurface();
  }
  // WebKit can also present the last frame at its old aspect ratio after
  // a live resize. Wait for the final size instead of drawing on every tick.
  if(bufferedUI)window.addEventListener('resize',()=>{
    clearTimeout(resizeTimer);
    if(!ready||failed)return;
    resizeTimer=setTimeout(schedulePaint,120);
  });
  function setLanguage(lang,title,attempt=0) {
    if(lang!=='ko'&&lang!=='en')return;
    clearTimeout(languageRetry);
    self.folioLanguage=lang;
    frameLabels(lang,title);
    if(batchOnly||typeof OfficerEngine.officerSetLanguage!=='function')return;
    try{
      OfficerEngine.officerSetLanguage(lang==='en');
      if(bufferedUI)schedulePaint();
    }catch{
      // eframe can still be drawing when a parked document becomes visible.
      // Do not restart the instance or steal focus to change a label.
      if(attempt<4)languageRetry=setTimeout(()=>setLanguage(lang,title,attempt+1),50*(attempt+1));
      else send('problem',{message:lang==='en'?'The editor could not change languages.':'편집기의 언어를 변경하지 못했습니다.'});
    }
  }
  canvas.id = id==='pdf'?prefix:prefix+'_canvas';
  const hosted = id==='film'||id==='cad';
  if (hosted) canvas.dataset.host='page';
  let port, ready=false, dirty=false, failed=false, objectUrls=new Map();

  const send = (type, detail={}, transfer=[])=>port?.postMessage({type,...detail},transfer);
  function fail(error) {
    if (failed) return;
    failed=true;
    const message=String(error?.message||error).slice(0,320);
    console.error(message);
    send('failed',{message});
  }
  window.addEventListener('unhandledrejection',event=>{
    if (!ready || event.reason instanceof WebAssembly.RuntimeError) fail(event.reason);
  });
  window.addEventListener('error',event=>{
    if (event.error instanceof WebAssembly.RuntimeError || (!ready && event.message)) fail(event.message);
  });
  // Native downloads are delivered to Folio's Save panel. Keep the blob alive
  // even if an editor revokes the URL immediately after synthesizing a click.
  const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = value=>{
    const url=create(value);
    if(value instanceof Blob)objectUrls.set(url,value);
    return url;
  };
  URL.revokeObjectURL = url=>{objectUrls.delete(url);revoke(url);};
  let portable=true,commands,activityTimer;
  function changed(){
    clearTimeout(activityTimer);
    activityTimer=setTimeout(()=>{
      checkEdits();
      if(id==='photo')schedulePaint();
      send('activity');
    },480);
  }
  for(const name of ['pointerup','keyup','paste','drop','input'])window.addEventListener(name,e=>{
    if(ready&&e.isTrusted&&!e.isComposing&&(!e.key||!['Meta','Control','Shift','Alt'].includes(e.key)))changed();
  },true);
  async function save(name,data){
    send('saving');
    const bytes=data instanceof ArrayBuffer?data:data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);
    if(portable && ((id==='film'&&/\.fcproj$/i.test(name))||(id==='effect'&&/\.ecproj$/i.test(name)))) {
      try {
        const sources=await commands.sources(bytes);
        send('save',{name,bytes,sources},[bytes]);
      }catch(error){send('save',{name,bytes,warning:String(error)},[bytes]);}
    }else send('save',{name,bytes},[bytes]);
  }
  function download(link) {
    const blob = objectUrls.get(link.href);
    if(!blob)return false;
    send('saving');
    blob.arrayBuffer().then(bytes=>save(link.download,bytes)).catch(fail);
    return true;
  }
  const click=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    if(!download(this)) click.call(this);
  };
  window.addEventListener('click', e=>{
    const link=e.target.closest?.('a');
    if(link){e.preventDefault();download(link);}
  },true);
  // A pointer press may start an edit, but selection, opening a panel and
  // scrolling are not document changes. Guard the close path until the engine
  // consumes the event. Don't mark a clean document edited based on a click.
  const reportsEdits=!hosted&&!['effect','light'].includes(id);
  let inputPending=false,settling=false,pendingBitmaps=0;
  function mark(value){
    if(value!==dirty){dirty=value;send('dirty',{dirty});}
  }
  // Painting can compute maps over many frames after mouse-up. Poll only
  // for the duration of a running bake and report the final dirty flag with
  // the end of the job. The host must never save a partially applied set.
  let baking=false,bakeTimer;
  function readEdits(){
    if(!reportsEdits)return;
    try{
      const s=OfficerEngine.officerState?.()??OfficerEngine.officerCall?.('state','','{}');
      if(id==='texture'&&typeof s?.baking==='boolean')baking=s.baking;
      if(typeof s?.dirty==='boolean')return s.dirty||!!s.tabs?.some(t=>t.dirty)||!!s.workspace?.items?.some(t=>t.dirty);
    }catch{/* Leave a conservative guard if the engine is busy. */}
  }
  function checkEdits(){
    if(settling||!reportsEdits||!ready)return;
    settling=true;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      settling=false;
      if(!ready||failed||pendingBitmaps)return;
      const edited=readEdits();
      if(id==='texture'){
        clearTimeout(bakeTimer);
        if(baking)bakeTimer=setTimeout(checkEdits,180);
      }
      if(edited===undefined&&!inputPending)return;
      dirty=edited??true;
      inputPending=false;
      send('dirty',{dirty,settled:true,...(id==='texture'?{baking}:{})});
    }));
  }
  function potentialEdit(){
    if(!reportsEdits){mark(true);return;}
    if(!inputPending){inputPending=true;send('input-pending');}
    checkEdits();
  }
  for(const kind of ['pointerdown','keydown','paste','drop','input','compositionend']){
    document.addEventListener(kind,event=>{
      if(ready&&!hosted&&(event.isTrusted||kind==='drop'))potentialEdit();
    },true);
  }
  // The web runner consumes only text. A file on a paste event is already
  // supplied by the user. Keep its bytes in this iframe and never poll the OS.
  if(id==='pdf'){
    let sequence=0;
    const supersede=()=>{sequence++;};
    for(const event of ['copy','cut','pagehide'])window.addEventListener(event,supersede,true);
    window.addEventListener('paste',async event=>{
      const action=++sequence,data=event.clipboardData;
      if(!ready||failed||!data||!OfficerEngine.folioPdfPasteTarget)return;
      const file=data.files[0];
      if(!file||!/^image\/(png|jpe?g|webp)$/i.test(file.type))return;
      let target;
      try{target=OfficerEngine.folioPdfPasteTarget();}catch{return;}
      if(!target)return; // A text field, form, or dialog owns the event.
      event.preventDefault();
      event.stopImmediatePropagation();
      if(!file.size||file.size>64*1024*1024){
        send('problem',{message:'그림 파일은 64MB까지 붙여넣을 수 있습니다.'});
        return;
      }
      pendingBitmaps++;
      potentialEdit();
      try{
        const bytes=await file.arrayBuffer();
        if(action!==sequence||failed||!ready)return;
        OfficerEngine.folioPdfPasteImage(target,new Uint8Array(bytes));
        changed();
      }catch(error){
        if(action===sequence&&!failed)send('problem',{message:typeof error==='string'?error.slice(0,140):'그림을 붙여넣지 못했습니다.'});
      }finally{
        pendingBitmaps--;
        checkEdits();
      }
    },true);
  }

  // A brush stroke (and many shape operations) commit on release. Check a
  // second time after coalesced input and asynchronous commits have settled.
  for(const kind of ['pointerup','pointercancel','keyup','blur']){
    window.addEventListener(kind,event=>{
      if(ready&&reportsEdits&&event.isTrusted){
        if(kind==='pointerup')potentialEdit();
        else checkEdits();
      }
    },true);
  }
  window.addEventListener('drop',event=>{
    if(!ready||!event.isTrusted||!event.dataTransfer?.files.length)return;
    const files=Array.from(event.dataTransfer.files);
    // Let the parent confirm replacement before unloading a project.
    if(['cad','material','light','ani','solid','texture','design','fig','vector','grid','deck','word','pdf'].includes(id)||
      (['film','effect','sound'].includes(id)&&files.some(file=>/\.(?:fcproj|fcpkg|ecproj|ecpkg|scraftz?)$/i.test(file.name)))){
      event.preventDefault();event.stopImmediatePropagation();send('drop',{files});
    }
  },true);
  // The parent iframe's inert flag does not propagate to a nested document.
  // An editor can try to focus its IME field on a late animation frame.
  let surfaceActive=true;
  if(id==='texture'){
    // Even an automatic bake can begin after pointer-up. Only schedule
    // the read here. Wasm is still borrowing the current session.
    self.folioTextureChanged=()=>{if(ready&&!failed)checkEdits();};
    // A remapped shortcut can bypass the toolbar. Keep the host as the
    // single owner of save, close and file selection for this project.
    self.folioTextureFile=action=>{
      if(!port||!ready||failed||!surfaceActive||
        !['pick','close','save-project','save-as'].includes(action))return false;
      send(action);
      return true;
    };
  }
  function setSurfaceActive(value){
    surfaceActive=value;
    if(!value&&document.activeElement instanceof HTMLElement)document.activeElement.blur();
    document.documentElement.inert=!value;
    if(!value)send('surface-inactive');
    else{
      if(id==='texture')checkEdits();
      if(id==='photo')schedulePaint();
      else refreshSurface();
    }
  }
  window.addEventListener('focus',()=>{if(!surfaceActive)send('surface-inactive');});
  function focus(){if(surfaceActive)canvas.focus({preventScroll:true});}
  // A release without its press leaves some editors holding Ctrl or Shift.
  // Own both halves of a host shortcut, leaving modifier events untouched.
  const ctrlQuit=new URLSearchParams(location.search).has('ctrl-quit');
  const hostKeys=new Set();
  function takeShortcut(e){
    if(e.code)hostKeys.add(e.code);
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener('keyup',e=>{
    if(e.isTrusted&&hostKeys.delete(e.code)){
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },true);
  window.addEventListener('blur',()=>hostKeys.clear());
  window.addEventListener('keydown',e=>{
    if(e.isTrusted&&!e.repeat)hostKeys.delete(e.code);
    if (e.defaultPrevented||e.isComposing||e.keyCode===229||!e.isTrusted||e.altKey) return;
    if(!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&e.key==='F10'){
      takeShortcut(e);if(!e.repeat)send('file-menu');return;
    }
    if(!e.shiftKey&&!e.metaKey&&e.ctrlKey&&e.key==='F1'&&['grid','deck','word','solid'].includes(id)){
      takeShortcut(e);if(!e.repeat)send('toggle-band');return;
    }
    if(!(e.ctrlKey||e.metaKey))return;
    const k=/^Key[A-Z]$/.test(e.code)?e.code.slice(3).toLowerCase():e.key.toLowerCase();
    const plainMod=e.metaKey!==e.ctrlKey&&!e.shiftKey;
    // When WebKit focuses the outer frame after closing a sheet it can
    // leave the embedded body's focus between the canvas and its IME field.
    // Let the editor own real field/canvas events, including custom bindings.
    if(k==='z'&&surfaceActive&&e.metaKey!==e.ctrlKey&&e.target&&
      (e.target===document.body||e.target===document.documentElement)&&
      !e.target.isContentEditable&&document.designMode!=='on'){
      takeShortcut(e);if(!e.repeat)send(e.shiftKey?'redo':'undo');return;
    }
    if(ctrlQuit&&plainMod&&e.ctrlKey&&(/^[a-z]$/i.test(e.key)?e.key.toLowerCase():k)==='q'){
      takeShortcut(e);if(!e.repeat)send('quit');return;
    }
    if(k==='n'&&plainMod){
      takeShortcut(e);if(!e.repeat)send('new');return;
    }
    if((k==='t'&&plainMod)||(e.ctrlKey&&e.code==='Tab')){
      takeShortcut(e);
      if(!e.repeat)send(e.code==='Tab'?(e.shiftKey?'prev-tab':'next-tab'):'new-tab');
      return;
    }
    if(e.shiftKey&&(e.code==='KeyP'||k==='p'||k==='ㅔ')){
      takeShortcut(e);if(!e.repeat)send('palette');return;
    }
    if(k==='s'&&e.metaKey&&e.ctrlKey){
      takeShortcut(e);if(!e.repeat)send('checkpoint');return;
    }
    if(k==='p'&&!e.shiftKey&&ready&&['word','grid','deck','pdf'].includes(id)){
      takeShortcut(e);if(!e.repeat)send('files');return;
    }
    if(k==='s'&&ready){
      takeShortcut(e);if(!e.repeat)send(e.shiftKey?'save-as':'save-project');return;
    }
    if((k==='w'||k==='o')&&plainMod){
      takeShortcut(e);
      if(!e.repeat)send(k==='w'?'close':'pick');
    }
  },true);

  if(id==='cad'){
    // The web build always interprets a wheel as zoom. Change the view centre
    // directly, coalescing trackpad ticks without synthesizing a held button.
    // A burst may cross a panel boundary before uiInspect resolves. Convert
    // each tick to relative coordinates and clip before combining its delta.
    const pending=[];
    let working=false;
    async function pan(){
      working=true;
      try{
        while(pending.length){
          const {canvasRect,view,window:size}=await window.cadcraft.uiInspect();
          const ticks=pending.splice(0);
          if(!view||!canvasRect||!size)continue;
          const [left,top,width,height]=canvasRect;
          if(!width||!height)continue;
          let dx=0,dy=0;
          for(const tick of ticks){
            const x=tick.x*size[0],y=tick.y*size[1];
            if(x<left||x>=left+width||y<top||y>=top+height)continue;
            dx+=tick.dx;dy+=tick.dy;
          }
          if(!dx&&!dy)continue;
          const scale=view.height/height;
          const center=[view.center[0]+dx*size[0]*scale,view.center[1]-dy*size[1]*scale];
          await window.cadcraft.execute('view.set',{center,height:view.height});
        }
      }catch(error){pending.length=0;send('problem',{message:'도면 이동을 완료하지 못했습니다. '+String(error).slice(0,100)});}
      finally{working=false;}
    }
    window.addEventListener('wheel',event=>{
      if(event.target!==canvas||!ready||!event.shiftKey||event.ctrlKey||event.metaKey||event.buttons||event.altKey)return;
      const scale=event.deltaMode===1?16:event.deltaMode===2?innerHeight:1;
      event.preventDefault();event.stopImmediatePropagation();
      if(!innerWidth||!innerHeight)return;
      pending.push({x:event.clientX/innerWidth,y:event.clientY/innerHeight,dx:event.deltaX*scale/innerWidth,dy:event.deltaY*scale/innerHeight});
      if(!working)void pan();
    },{passive:false,capture:true});
  }
  async function openBundle({project,sources}){
    if(id==='effect'){
      for(const f of sources)OfficerEngine.officerSupply(f.name,new Uint8Array(await f.arrayBuffer()));
      const path=OfficerEngine.officerSupply(project.name,new Uint8Array(await project.arrayBuffer()));
      const execute=(command,params)=>OfficerEngine.request('engine.execute',{command,params});
      await execute('file.open',{path});
      const check=await execute('footage.check',{wait:true});
      if(check.missing)throw Error('다시 연결해야 하는 소스가 '+check.missing+'개 있습니다.');
      mark(true);changed();
    }else if(id==='film'){
      if(sources.length)await importFilm(sources);
      await window.filmcraft.openProject(project);
    }else throw Error('프로젝트 묶음 형식을 확인하세요.');
    return {confirmed:true,count:sources.length};
  }
  async function importFilm(files){
    const result=await window.filmcraft.importFiles(files);
    if(result?.errors?.length)throw Error(result.errors.join(', '));
  }
  async function openFile({file,place,bundle}){
    if(bundle)return openBundle(bundle);
    const {name}=file;
    if(id==='film'){
      if(/\.fcproj$/i.test(name))await window.filmcraft.openProject(file);
      else await importFilm([file]);
      return {confirmed:true};
    }
    if(typeof OfficerEngine.officerOpen==='function'){
      const readState=()=>OfficerEngine.officerCall('state','','{}');
      const queuedTab=id==='design'||id==='fig';
      const queued=queuedTab||id==='photo';
      const bytes=new Uint8Array(await file.arrayBuffer());
      const before=queued?readState():null;
      OfficerEngine.officerOpen(name,bytes,!!place);
      // These editors queue their import for a later paint. Keep Save locked
      // until we can identify the receiving tab. Reading the previous active
      // tab here would label an unrelated document and hide import failures.
      let state;
      if(queued){
        const prior=new Set(before.workspace?.items?.map(t=>t.id));
        const end=performance.now()+30000;
        while(true){
          await new Promise(r=>requestAnimationFrame(r));
          state=readState();
          if(queuedTab){
            const target=state.workspace?.id;
            if(!state.opening&&Number.isSafeInteger(target)&&!prior.has(target)&&
              state.workspace.items.some(t=>t.id===target))break;
            if(state.opening===false||performance.now()>end)
              throw Error('문서를 열지 못했습니다. 형식과 파일 상태를 확인하세요.');
          }else{
            const after=state.active;
            if(after&&(after.id!==before.active?.id||after.revision!==before.active?.revision)){
              // With a cold GPU surface WebKit can present the empty artboard
              // again after the new ID is active. Refresh only on the first
              // import and keep the loader up while the buffers turn over.
              if(!before.active&&OfficerEngine.officerRepaint){
                for(let frame=0;frame<4;frame++){
                  OfficerEngine.officerRepaint();
                  await new Promise(r=>requestAnimationFrame(r));
                }
              }
              break;
            }
            if(performance.now()>end)throw Error('사진을 열지 못했습니다. 형식과 파일 상태를 확인하세요.');
          }
        }
      }else if(OfficerEngine.officerWorkspace)state=OfficerEngine.officerCall?.('state','','{}');
      // Opening a saved document can also leave edited siblings open.
      mark(readEdits()??(place||!state?.workspace&&!state?.tabs||!!state.dirty));changed();
      // A project may reopen with its internal title (e.g. "Untitled").
      // Identify the tab that actually received the file before the next open.
      const tab=!place&&state?.workspace?.items?.find(t=>t.id===state.workspace.id);
      return tab?{confirmed:true,opened:{id:tab.id,name:tab.name}}:{confirmed:true};
    }
    if(id==='effect'){
      OfficerEngine.addFile(name,new Uint8Array(await file.arrayBuffer()));mark(true);changed();
    }else if(hosted){
      canvas.dispatchEvent(new CustomEvent(prefix+':open',{detail:{name,bytes:await file.arrayBuffer()}}));
      await window.cadcraft?.uiInspect();
    }else{
      const transfer=new DataTransfer();
      transfer.items.add(file);
      const opts={dataTransfer:transfer,bubbles:true,cancelable:true,clientX:innerWidth/2,clientY:innerHeight/2};
      for(const kind of ['dragenter','dragover','drop'])canvas.dispatchEvent(new DragEvent(kind,opts));
    }
    return {confirmed:false};
  }
  let openError,opening=0;
  // A restored timeline can accept edits before the Program monitor has
  // decoded anything. Observe the monitor briefly without blocking editing.
  async function filmPreview(seq){
    const until=performance.now()+12000;
    let result='waiting';
    try{
      while(seq===opening&&performance.now()<until){
        await new Promise(r=>setTimeout(r,140));
        if(seq!==opening)return;
        const {monitor}=await window.filmcraft.execute('perf.stats',{});
        if(!monitor||monitor.playheadFrame==null){result='inactive';break;}
        if(monitor.frame!=null&&monitor.frame===monitor.playheadFrame){
          result='ready';break;
        }
      }
    }catch{result='inactive';}
    if(seq===opening)send('film-preview',{seq,result});
  }
  async function confirmOpen(request){
    opening=request.seq;
    openError='';
    try{
      const value=await openFile(request);
      if(openError)throw Error(openError);
      if(id==='film'&&request.bundle?.sources.some(f=>/\.(mp4|mov|avi|webm|m4v|mkv)$/i.test(f.name))){
        value.preview=request.seq;
        void filmPreview(request.seq);
      }
      focus();send('reply',{seq:request.seq,value});
    }catch(error){
      send('reply',{seq:request.seq,error:String(error?.message||error).slice(0,300)});
    }finally{openError=undefined;}
  }
  function usable(){
    if(ready||failed)return;
    // The painting controls require a project. Never install an example
    // over an imported model, a dropped file or a restored project.
    if(id==='texture'&&new URLSearchParams(location.search).has('blank')){
      try{OfficerEngine.officerStart();}
      catch(error){fail(error);return;}
    }
    commands=officerCommands({id,engine:OfficerEngine,send,mark:v=>{
      mark(v);
      if(v)checkEdits();
      if(id==='photo')schedulePaint();
    },focus});
    ready=true;focus();send('ready');
    if(id==='texture')checkEdits();
  }
  canvas.addEventListener(prefix+':save',e=>save(e.detail.name,e.detail.bytes));
  canvas.addEventListener(prefix+':failed',e=>{
    if(!ready)fail(e.detail?.message||'load');
    else if(openError!==undefined)openError=String(e.detail?.message||'파일을 열 수 없습니다.').slice(0,300);
    else send('problem',{message:String(e.detail?.message||'파일을 열 수 없습니다.').slice(0,300)});
  });
  canvas.addEventListener(prefix+':dirty',e=>mark(!!e.detail?.dirty));
  canvas.addEventListener(prefix+':ready',()=>requestAnimationFrame(usable));

  // Provide only embedded, known assets to the engine. No requests for user
  // media or scripts are passed through to external hosts.
  function assets(files){
    if(id==='effect'&&files['effect-worker.js']){
      const url=create(new Blob([files['effect-worker.js']],{type:'text/javascript'}));
      const NativeWorker=window.Worker;
      window.Worker=class extends NativeWorker{
        constructor(script,options){
          if(!String(script).split('?')[0].endsWith('worker.js'))throw Error('등록되지 않은 작업입니다.');
          super(url,{...options,type:'classic'});
        }
        postMessage(message,...args){
          super.postMessage(message?.type==='init'?{...message,officerFont:files['FolioSans-Regular.ttf']??files['NotoSansKR-Regular.ttf']}:message,...args);
        }
      };
    }
    self.fetch=async request=>{
      const url=new URL(typeof request==='string'?request:request.url||String(request),location.href);
      const filename=url.pathname.split('/').pop();
      if(Object.prototype.hasOwnProperty.call(files,filename))return new Response(files[filename]);
      if(objectUrls.has(url.href))return new Response(objectUrls.get(url.href));
      return new Response(null,{status:404});
    };
  }
  // The opaque frame cannot fetch worklets. Use the same stereo queue and clock.
  function mixer(){
    if(!window.installProcessor)return;
    const worklets={addModule:async url=>{if(!String(url).endsWith('audio-worklet.js'))throw Error('지원하지 않는 오디오 모듈입니다.');}};
    const NativeAudio=AudioContext;
    window.AudioContext=class extends NativeAudio{get audioWorklet(){return worklets;}};
    window.AudioWorkletNode=function(context,name){
      const channel=new MessageChannel();
      let mixer;
      window.installProcessor(context,class {port=channel.port2;},(processor,Type)=>{
        if(processor===name)mixer=new Type();
      });
      if(!mixer)throw Error('오디오 처리기를 찾을 수 없습니다.');
      const node=context.createScriptProcessor(1024,0,2);
      node.port=channel.port1;
      node.onaudioprocess=e=>{
        const out=e.outputBuffer;
        if(!mixer.process([],[[out.getChannelData(0),out.getChannelData(1)]])){
          node.onaudioprocess=null;
          node.disconnect();
          channel.port1.close();channel.port2.close();
        }
      };
      return node;
    };
  }
  function audio(){
    const contexts=new Set(),Base=window.AudioContext||window.webkitAudioContext;
    if(!Base)return;
    window.AudioContext=class extends Base{constructor(options){super(options);contexts.add(this);}};
    for(const type of ['pointerdown','touchstart','keydown'])window.addEventListener(type,()=>{
      for(const ctx of contexts)if(ctx.state==='suspended')void ctx.resume().catch(()=>{});
    },true);
  }
  // Sandbox storage is private to this editor. The owner persists only its
  // small preference namespace, never arbitrary host localStorage keys.
  function preferences(entries) {
    const values=new Map(entries||[]);
    const notify=()=>{
      let size=0;
      const entries=[];
      for(const [key,value] of values){
        if(!/pref|setting|theme|language|locale|shortcut/i.test(key)||/recent|project|recovery|file|path/i.test(key))continue;
        if(value.length+size>262144)continue;
        entries.push([key,value]);size+=value.length;
      }
      send('prefs',{entries});
    };
    const store={
      get length(){return values.size;},key(i){return [...values.keys()][i]??null;},
      getItem(k){return values.get(String(k))??null;},
      setItem(k,v){
        const key=String(k),value=String(v);
        // SolidCraft stores its design under a virtual filename on WebKit.
        // Forward explicit saves to disk. Recovery snapshots stay private to this frame.
        if(id==='solid'&&key.startsWith('solidcraft.file.')){
          const name=key.slice('solidcraft.file.'.length);
          if(/\.sc$/i.test(name)&&name!=='recovery.sc'){
            if(value.startsWith('t'))void save(name,new TextEncoder().encode(value.slice(1)));
            else if(value.startsWith('x')&&value.length%2){
              const bytes=new Uint8Array((value.length-1)/2);
              for(let i=0;i<bytes.length;i++)bytes[i]=parseInt(value.slice(1+2*i,3+2*i),16);
              void save(name,bytes);
            }
          }
          if(value.length<8388608&&values.size<64)values.set(key,value);
          return;
        }
        if(values.get(key)===value)return;
        if(key.length>512||value.length>1048576||(!values.has(key)&&values.size>=64))
          throw new DOMException('저장 공간이 부족합니다.','QuotaExceededError');
        values.set(key,value);notify();
      },
      removeItem(k){if(values.delete(String(k)))notify();},
      clear(){values.clear();notify();}
    };
    Object.defineProperty(window,'localStorage',{configurable:true,value:store});
    // WebKit exposes the Web Locks object here, then rejects its requests.
    // Each sandbox has its own ephemeral store, so no other tab can share it.
    if(id==='ani'||id==='solid')Object.defineProperty(navigator,'locks',{value:undefined});
  }
  const batchOnly=id==='photo'&&new URLSearchParams(location.search).has('batch');
  let compiledPhoto,photoJobUrl,job,jobSeq,jobTimeout,deferred;
  function compile(packed){
    const data=new Uint8Array(packed);
    if(data[0]===0&&data[1]===97&&data[2]===115&&data[3]===109)return WebAssembly.compile(packed);
    // The ArrayBuffer was transferred, so it already belongs to the frame.
    // Stream its view without taking a second snapshot of the compressed file.
    const stream=new ReadableStream({start(writer){writer.enqueue(data);writer.close();}})
      .pipeThrough(new DecompressionStream('gzip'));
    return WebAssembly.compileStreaming(new Response(stream,{headers:{'Content-Type':'application/wasm'}}));
  }
  async function resumeJob({seq,packed,message}){
    if(!job||jobSeq!==seq||!deferred)return;
    try{
      if(message)throw Error(message);
      const module=await compile(packed);
      if(!job||jobSeq!==seq||!deferred)return;
      compiledPhoto=module;
      job.postMessage({...deferred,module,slow:true});
      deferred=undefined;
    }catch(e){if(seq===jobSeq)stopJob(String(e));}
  }
  function stopJob(reason){
    clearTimeout(jobTimeout);job?.terminate();job=undefined;
    if(reason&&jobSeq!=null)send('reply',{seq:jobSeq,error:reason});
    jobSeq=undefined;deferred=undefined;
  }
  function runJob({file,seq,options}){
    if(id!=='photo'||!photoJobUrl||(!batchOnly&&!compiledPhoto)||jobSeq!=null||!(file instanceof File)||file.size>128*1024*1024){
      send('reply',{seq,error:'사진 파일과 진행 중인 작업을 확인하세요.'});return;
    }
    jobSeq=seq;
    if(!compiledPhoto)deferred={file,seq,options};
    try{
      const module=job?undefined:compiledPhoto;
      if(!job){
        const active=job=new Worker(photoJobUrl,{name:'officer-photo'});
        active.onerror=event=>{
          event.preventDefault();
          if(job===active)stopJob('일괄 처리 오류 · '+(event.message||'처리할 수 없는 사진입니다.'));
        };
        active.onmessage=({data})=>{
          if(job!==active||data.seq!==jobSeq)return;
          if(data.needModule&&batchOnly&&!compiledPhoto&&deferred){send('batch-module',{seq:jobSeq});return;}
          clearTimeout(jobTimeout);jobSeq=undefined;deferred=undefined;
          send('reply',data,data.value?.map(item=>item.bytes)??[]);
          if(data.restart)stopJob();
        };
      }
      jobTimeout=setTimeout(()=>stopJob('처리 시간이 초과되었습니다.'),110000);
      job.postMessage({module,file,options,seq});
    }catch(e){stopJob('일괄 처리를 준비하지 못했습니다. '+String(e));}
  }
  async function boot({packed,files,settings}) {
    preferences(settings);
    assets(files);
    if(id==='photo'&&files['photo.js']&&files['photo-job.js']){
      photoJobUrl=create(new Blob([files['photo.js'],'\n;',files['photo-job.js']],{type:'text/javascript'}));
    }
    if(batchOnly){ready=true;send('ready');return;}
    if(['sound','effect','film'].includes(id))audio();
    const glue=document.createElement('script');
    const loaded=new Promise((resolve,reject)=>{glue.onload=resolve;glue.onerror=()=>reject(new Error('모듈을 불러올 수 없습니다.'));});
    glue.src='./'+id+'.js';

    // Stream compilation while unpacking the engine. Do not materialize the
    // decoded .wasm as an intermediate ArrayBuffer on the main page.
    const audioScript=['film','effect'].includes(id)?new Promise((resolve,reject)=>{
      const source=document.createElement('script');
      source.onload=resolve;source.onerror=reject;source.src='./'+id+'-audio.js';document.body.append(source);
    }):Promise.resolve();
    const compiling=compile(packed);
    await audioScript;
    mixer();
    document.body.append(glue);
    const [compiled]=await Promise.all([compiling,loaded]);
    if(id==='effect')window.effectcraftModule=compiled;
    if(id==='photo')compiledPhoto=compiled;
    const font=files['FolioSans-Regular.ttf']??files['NotoSansKR-Regular.ttf'];
    if(font)self.officerFont=new Uint8Array(font);
    await OfficerEngine.default({module_or_path:compiled});
    if(id==='effect'&&!OfficerEngine.officerLoadFont(self.officerFont))throw Error('한글 글꼴을 불러오지 못했습니다.');
    if(id==='film'||id==='effect')await OfficerEngine.start(canvas.id);
    if(id==='light')await OfficerEngine.start(self.officerFont);
    if(!hosted){
      const check=()=>{
        if(failed)return;
        // A canvas can resize before WebGL initialization completes. Texture's
        // web runner reports both outcomes even when its native splash is absent.
        const state=id==='texture'?document.documentElement.dataset.folioRenderer:'ready';
        if(state==='failed'){fail(new Error('WebGL initialization failed'));return;}
        if(state==='ready'&&canvas.width>300&&canvas.height>150)requestAnimationFrame(usable);
        else requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    }
  }
  function connect(e) {
    if(e.source!==parent||e.data!=='officer:connect'||!e.ports[0]||port)return;
    window.removeEventListener('message',connect);
    port=e.ports[0];
    let started=false;
    port.onmessage=({data})=>{
      if(data.type==='surface-active')setSurfaceActive(data.value===true);
      else if(data.type==='init'&&!started){
        started=true;
        frameLabels(self.folioLanguage,data.editorTitle);
        setSurfaceActive(data.visible!==false);
        boot(data).catch(fail);
      }
      else if(ready&&data.type==='language')setLanguage(data.value,data.editorTitle);
      else if(ready&&!batchOnly&&data.type==='rpc'&&data.op==='open')void confirmOpen(data);
      else if(['film','effect'].includes(id)&&data.type==='portable')portable=!!data.value;
      else if(ready&&data.type==='rpc'&&data.op==='batch')runJob(data);
      else if(ready&&data.type==='stop-job')stopJob('작업을 중단했습니다.');
      else if(ready&&batchOnly){if(data.type==='batch-module')void resumeJob(data);}
      else if(ready&&data.type==='rpc')void commands.respond(data);
      else if(ready&&data.type==='focus')focus();
    };
    send('connected');
  }
  window.addEventListener('message',connect);
})();

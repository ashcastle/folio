// One instance per opaque editor, driven only by the owning MessagePort.
// The outer app never sends code, a native path, a URL or a control protocol method.
function officerCommands({id, engine, send, mark, focus}) {
  const web=window[id+'craft'], hooked=typeof engine.officerCall==='function';
  const maxBytes=512*1024*1024;
  const call=(method,command='',args={})=>engine.officerCall(method,command,JSON.stringify(args));
  const run=(command,params={},menu=false)=>{
    if(id==='solid'&&command==='file.new'){
      if(typeof engine.officerNewDesign!=='function')throw Error('새 작업 탭에서 3D 설계를 여세요.');
      return engine.officerNewDesign(typeof params.name==='string'&&params.name.trim()?params.name:'새 설계');
    }
    return engine.officerCad?engine.officerCad(command,JSON.stringify(params)):hooked?call(menu?'menu':'run',command,params)
    :id==='effect'?engine.request('engine.execute',{command,params}):web.execute(command,params);
  };
  // Only suppress these confirmed queries. Other commands, including a later
  // step in the same sequence, must still protect any changes on close.
  const queries=new Set(({
    cad:['list','count','status','area','dist','properties','layer'],deck:['format.state'],word:['format.state','outline.state','review.comments','document.text','document.selection','document.paragraph',
      'review.changes','review.wordCount','references.notes','caret.set','select.range','select.text','select.collapse'],
    effect:['editor.state','item.metadata','learn.state','prop.get','keys.select','keys.deselectAll'],fig:['vector.edit.state','vector.edit.bounds'],
    film:['perf.stats'],grid:['selection.stats','sheet.read','cell.get','data.validationList','formulas.evaluate','formulas.evaluateFormula'],pdf:['a11y.report'],
    light:['catalog.stats','catalog.query','develop.get','develop.controls','photo.allMetadata','map.state','library.selectAll'],
    solid:['component.metadata','document.metadata','motion.plot'],
    vector:['select.savedList','view.saved.list'],texture:['tool.state','ui.mode.bake']
  })[id]||[]);
  const message=e=>String(e?.message||e||'작업에 실패했습니다.').replace(/^Error: /,'').slice(0,450);
  const names={word:['docx','pdf','odt','md','rtf','txt','png'],grid:['xlsx','csv','tsv','json'],
    deck:['pptx','pdf','deckcraft','ppsx','potx','rtf','txt','gif'],pdf:['pdf'],
    photo:['pcraft','png','jpg','webp','psd','ora','tiff'],texture:['tcraft','png','zip','glb','obj'],cad:['dxf','dwg','png','svg','pdf'],
    solid:['sc','obj','stl','step','3mf'],film:['fcproj'],sound:['scraftz'],effect:['ecproj'],
    light:['olight','jpg','png','webp','tiff','psd','xmp'],vector:['vectorcraft','svg','png','pdf','eps','ai','dxf','jpg'],
    fig:['figcraft','png','svg','pdf','jpg','fig'],design:['designcraft','pdf','epub','pptx'],
    ani:['anicraft','png','svg','gif','webp','apng','lottie'],material:['mcraft','mcmat','png','zip']};
  const label=s=>typeof s==='string'?s.slice(0,200):'';
  let busy=false;
  // Names such as "path" and "dir" are also used for document geometry.
  // Match the exact operation, location and value type, never a file name.
  const wordPositions={
    'caret.set':['pos'],'select.range':['anchor','focus'],'select.dragUnit':['start','end','pos'],
    'select.line':['pos'],'select.column':['anchor','focus'],'layout.manualHyphenation':['from'],
    'review.suggestions':['pos'],'arrange.bounds':['to'],'arrange.copyTo':['to'],
    'select.addObject':['pos'],'shape.link':['target'],'shape.connect':['start','end']
  };
  const directions={
    word:{'equation.move':['left','right','up','down','home','end','next','prev'],
      'shape.textDirection':['horz','vert','vert270','wordArtVert']},
    deck:{'text.delete':['backward','forward','wordBackward','wordForward'],
      'format.direction':['horizontal','rotate90','rotate270','stacked'],
      'arrange.distribute':['horizontal','vertical']},
    design:{'text.move':['left','right','up','down','lineStart','lineEnd','storyStart','storyEnd'],
      'place.cycle':[1,-1]}
  };
  const index=n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff;
  const indices=v=>Array.isArray(v)&&v.length>0&&v.length<=64&&v.every(index);
  const pair=(v,valid)=>Array.isArray(v)&&v.length===2&&v.every(valid);
  // Composition properties are internal IDs. Only the listed properties
  // in the property slot (or a direct keys[] entry) can contain a slash.
  const compositionProperties=new Set([
    'text/sourceText','transform/anchor','transform/opacity','transform/orientation',
    'transform/poi','transform/position','transform/positionX','transform/positionY',
    'transform/positionZ','transform/rotation','transform/rotationX','transform/rotationY',
    'transform/scale','transform/scaleWidth','transform/scaleHeight'
  ]);
  const propertyCommands=new Set(['prop.get','prop.set','prop.toggleAnimation','prop.addKey',
    'prop.toggleKey','prop.reset','prop.select','prop.deselect','prop.separateDimensions']);
  function geometric(command,key,value,level,parent,collection){
    if(key==='dir'){
      if(level===0)return directions[id]?.[command]?.includes?.(value)===true;
      return id==='deck'&&command==='shape.effects'&&level===1
        &&['shadow','shadowProps'].includes(parent)&&Number.isFinite(value);
    }
    if(key!=='path')return false;
    if(id==='effect'&&compositionProperties.has(value)){
      if(level===0)return propertyCommands.has(command);
      return level===2&&collection==='keys'&&(command==='keys.select'||command==='keys.info');
    }
    if(id==='word'){
      if(level===0)return command==='document.paragraph'&&indices(value);
      if(level!==1)return false;
      if(command==='equation.edit'&&parent==='pos'){
        return Array.isArray(value)&&value.length<=64&&value.every(p=>pair(p,index));
      }
      return wordPositions[command]?.includes?.(parent)===true&&indices(value);
    }
    if(level!==0)return false;
    if(id==='vector'){
      if(['text.createInPath','object.maskImage','object.objectsOnPath.attach'].includes(command))return index(value);
      return ['symbol.instance.setAppearance','symbol.instance.selectPart'].includes(command)&&indices(value);
    }
    if(id==='ani'&&command==='text.attach_path')return index(value);
    if(id==='deck'&&/^shape\.(movePoint|addPoint|pointType|moveHandle|deletePoint|deleteSegment|segmentType|openPath|closePath)$/.test(command))return index(value);
    if((id==='deck'&&/^animation\.(add|set|options)$/.test(command))||(id==='film'&&/^masks\.(add|set)$/.test(command))){
      return Array.isArray(value)&&value.length>0&&value.every(p=>pair(p,Number.isFinite));
    }
    return false;
  }
  function safe(x,command,level=0,parent='',collection=''){
    if(level>10)return false;
    if(typeof x==='string')return !/(?:https?|javascript|file|data|tauri):|[\x00-\x08]/i.test(x);
    if(x===null||typeof x==='boolean')return true;
    if(typeof x==='number')return Number.isFinite(x)&&Math.abs(x)<=Number.MAX_SAFE_INTEGER;
    if(typeof x!=='object')return false;
    if(!Array.isArray(x)&&Object.getPrototypeOf(x)!==Object.prototype)return false;
    return Object.entries(x).every(([k,v])=>{
      if(/^(?:__proto__|constructor|prototype|url|program|env|script|cmd|args|command|directory|path|file|dir|consent|overwrite|replaceFile|code)$/i.test(k)&&!geometric(command,k,v,level,parent,collection))return false;
      return safe(v,command,level+1,k,Array.isArray(x)?parent:'');
    });
  }
  // Sending a raw file, script, app, automation, debug or shell command is
  // never a palette operation. File IO goes through Folio's separate ports.
  // Exact, per-editor exceptions for operations on the current document.
  // "Send to back" reorders a layer, "connect" links two nodes, and
  // "print area" edits sheet settings. No paths or external IO are needed.
  const localNames={
    photo:'layer.arrange.sendToBack select.saveSelection select.loadSelection select.loadLuminosity channel.load.slot3 channel.load.slot4 channel.load.slot5 channel.load.slot6 channel.load.slot7 channel.load.slot8 channel.load.slot9 channel.load.slot10 channel.load.slot11',
    light:'version.restore history.restore',
    vector:'object.arrange.sendToBack object.arrange.sendToCurrentLayer path.close select.save select.savedList view.saved.new view.saved.edit view.saved.list',
    fig:'vector.edit.connect board.connector tool.connector proto.closePreview object.restoreThumbnail component.restoreMain',
    design:'object.sendToBack path.close',
    film:'sequence.closeGap graphics.sendToBack clip.restoreCaptionsFromSource',
    cad:'layerstate.save layerstate.restore',
    solid:'body.print_face motion.plot',
    material:'graph.connect',
    texture:'effect.filter.restoreDefaults',
    word:'outline.close view.printLayout insert.closeHeader shape.connect',
    grid:'formulas.evaluate formulas.evaluateFormula pageLayout.printArea pageLayout.printTitles pageLayout.printGridlines pageLayout.printHeadings',
    deck:'arrange.sendToBack shape.connect shape.closePath view.closeMaster',
  };
  const documentCommands=new Set((localNames[id]||'').split(' ').filter(Boolean));
  function restricted(key) {
    if(documentCommands.has(key))return '';
    // Only select the photos visible inside the current in-memory library.
    if(id==='light'&&key==='library.selectAll')return '';
    // SolidCraft's browser is the component tree. Only this command toggles
    // drawing visibility. Never grant the rest of the browser namespace.
    if(id==='solid'&&key==='browser.visibility')return '';
    if(id==='texture'&&key==='file.new')return '기본 모델을 고르거나 파일 열기에서 모델을 선택하세요.';
    if(['session.open','doc.open','book.open'].includes(key))return '파일 열기에서 문서를 선택하세요.';
    if(key==='command.batch')return '여러 단계의 작업은 작업 순서 기록을 이용하세요.';
    if(!/^[\w.:-]{1,150}$/.test(key))return '편집기 메뉴에서 선택하세요.';
    if(/^(?:file\.new(?:Sequence|SequenceFromClip|Bin|BinFromSelection|AdjustmentLayer|BarsAndTone|BlackVideo|ColorMatte|TransparentVideo)?|document.new|project.inspect)$/.test(key))return '';
    if(/^(file|help|app|agent|ai|mcp|external|agentTools|cloud|hardware|plugin|plugins|history.purge|journal|actions|script|scripting|scriptui|library|libraries|automation|macro|settings|preferences|prefs|shortcut|shortcuts|debug|jobs|system|window|mediaBrowser|network|extensions?|preset|installer|setup|recovery|benchmark)(\.|$)/i.test(key)
      ||/(?:^|\.)(?:load|openFile|download|install|uninstall|save|close|quit|revert|discard|restore|resetAll|sendTo|launch|upload|export|import|openUrl|newProject|newSession|replaceProject|playScript|execute|runScript|eval|exec|plugins?|helpers?|system|write|purge|credential|password|fonts?\.add|pathPrompt|resetUi|publish|connect|print|plot|share|record|recording|network|agent|slicer|deleteAll|clearAll|removeAll)/i.test(key)
      ||/^(?:open|recover|closeall|new|qnew|qsave|saveas|saveall|shell|openurl|arx|netload|startapp|lisp|plot|pagesetup|aliasedit|options|cui|quit|exit|publish|script|vbarun|vbaide|scriptcall|system|setvar|sysvar|xattach|attach|etransmit|browser|hyperlink|xref|securityoptions|security|archive|eTransmit|sync|sample|session\.new|project\.(new|sample)|document\.(open|close)|ui\.|keymap\.)/i.test(key))return '이 항목은 전문 편집기 메뉴나 Folio 파일 도구를 이용하세요.';
    return '';
  }
  function list(source,menus){
    const map=new Map();
    for(const item of source){
      const key=label(item.id);
      if(!key||map.has(key))continue;
      const raw=item.menu||item.location;
      const path=Array.isArray(raw)?raw.filter(s=>typeof s==='string'):typeof raw==='string'?raw.split(/\s*[>›/]\s*/):[item.tab,item.panel].filter(Boolean);
      map.set(key,{id:key,label:label(item.label||item.name)||key,menu:path,shortcut:label(item.shortcut),
        params:typeof item.params==='string'?item.params.slice(0,6000):JSON.stringify(item.params??{}).slice(0,6000),
        aliases:Array.isArray(item.aliases)?item.aliases.slice(0,24).map(label):[],
        enabled:item.enabled!==false,reason:label(item.disabled_reason||item.disabledReason||item.why),restricted:restricted(key)});
    }
    for(const item of menus){
      const key=label(item.id);
      if(!key||item.implemented===false)continue;
      const row=map.get(key)??{id:key,label:label(item.label)||key,shortcut:'',aliases:[],params:'',enabled:false,menu:[],restricted:restricted(key)};
      if(label(item.label)&&/[가-힣]/.test(item.label))row.local=label(item.label);
      if(!row.menu.length)row.menu=Array.isArray(item.menu)?item.menu:[item.menu,item.submenu].filter(Boolean);
      if(!row.shortcut)row.shortcut=label(item.shortcut);
      row.inMenu=true;
      row.menuEnabled=!!item.enabled||row.menuEnabled===true;
      if(!map.has(key))row.menuOnly=true;
      map.set(key,row);
    }
    // The engine's automation catalog includes desktop-only operations its
    // web menus omit. Filter the merged list so stale macros cannot run them
    // either. Image copies use Folio's in-memory transfer, never a file watcher.
    if(id==='solid')for(const key of ['diagnostics.report_issue','diagnostics.report_issue_status',
      'diagnostics.crash_reports','diagnostics.crash_report','diagnostics.crash_reports.clear','diagnostics.crash_test'])map.delete(key);
    // Vector can edit a linked document in its own tab. Neither sandbox
    // can reveal an OS path or launch an external application for a link.
    if(id==='design'||id==='vector')map.delete('links.reveal');
    if(id==='design')map.delete('links.editOriginal');
    if(id==='fig')for(const key of ['image.editInPhotoCraft','image.syncEdits','collab.registerLinks','vector.generate'])map.delete(key);
    if(id==='light')for(const key of ['photo.editExternal','photo.editInPhotoCraft','photo.editInExternal','photo.openOriginalInExternal'])map.delete(key);
    if(id==='texture'){
      // F8 opens the bake controls. Keep synchronous bake.run separate.
      const mode=map.get('ui.mode.bake');
      if(mode?.menuOnly)mode.restricted='';
    }
    return [...map.values()];
  }
  async function catalog(){
    const source=engine.officerCad?engine.officerCad('','{}'):hooked?call('commands'):id==='effect'?await engine.request('engine.commands',{}):await web.commands();
    const menus=hooked?call('menus'):[];
    if(!Array.isArray(source)||!Array.isArray(menus))throw Error('편집 명령을 읽지 못했습니다.');
    return list(source,menus);
  }
  async function state(){
    const snapshot=await documentState();
    if(typeof engine.folioRibbonState==='function')snapshot.ribbon=engine.folioRibbonState();
    if(typeof engine.folioMode==='function')snapshot.mode=await engine.folioMode('');
    return snapshot;
  }
  async function documentState(){
    if(hooked){
      const current=call('state');
      if(current.tabs?.some(tab=>tab.id===current.documentId)&&engine.officerWorkspace){
        current.workspace={id:current.documentId,items:current.tabs};
      }
      return current;
    }
    if(engine.officerState)return engine.officerState();
    if(id==='cad'){
      try{const doc=await run('drawing.inspect',{entities:false});return {active:true,name:doc.title,dirty:doc.dirty,count:doc.entityCount};}
      catch{return {active:false,dirty:false};}
    }
    if(id==='film'){
      const doc=await run('project.inspect');
      return {active:true,name:doc.name,dirty:doc.dirty,revision:doc.revision,sequence:doc.activeSequence};
    }
    if(id==='effect'){
      const doc=await run('project.summary');
      return {active:true,name:doc.name,dirty:doc.dirty,revision:doc.revision};
    }
    return {active:true};
  }
  function decode(s){
    if(!s||typeof s!=='string'||s.length>maxBytes*4/3+4)throw Error('결과 파일 크기를 확인하세요.');
    if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(s);
    const out=new Uint8Array(Math.floor(s.length*3/4));let p=0;
    for(let i=0;i<s.length;i+=32768){
      const part=atob(s.slice(i,i+32768));
      for(let j=0;j<part.length;j++)out[p++]=part.charCodeAt(j);
    }
    return out.subarray(0,p);
  }
  function buffer(value) {
    if(!value?.byteLength||value.byteLength>maxBytes)throw Error('파일을 만들지 못했거나 용량이 512MB를 넘었습니다.');
    if(value instanceof ArrayBuffer)return value;
    return value.buffer.byteLength===value.byteLength?value.buffer:value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength);
  }
  async function capture(format,documentId,recovery){
    if(!names[id].includes(format))throw Error('이 도구에서 내보낼 수 없는 형식입니다.');
    if(documentId!==undefined){
      if(!Number.isSafeInteger(documentId)||documentId<0||format!==({word:'docx',deck:'pptx',grid:'xlsx',pdf:'pdf'})[id])
        throw Error('열린 문서의 편집용 형식을 확인하세요.');
      const prefix=recovery&&id==='pdf'?'recovery:':'tab:';
      return buffer(engine.officerExport(prefix+documentId));
    }
    if(id==='cad'){
      const drawing=await run('export',{format});
      if(format==='dwg'&&drawing.notSaved&&Object.keys(drawing.notSaved).length){
        throw Error('DWG에서 누락되는 개체가 있어 저장을 중단했습니다. DXF로 내보내세요.');
      }
      const bytes=buffer(decode(drawing.data));
      if(format==='dwg'&&bytes.byteLength>16*1024*1024)throw Error('DWG가 16MB를 넘습니다. DXF로 내보내세요.');
      return bytes;
    }
    if(id==='texture'&&format==='png'){
      // wgpu needs the event loop to deliver mapping completion on WebKit.
      const next=()=>new Promise(r=>requestAnimationFrame(r));
      await next();await next();
      engine.officerPreview(true);
      const until=performance.now()+12000;
      while(performance.now()<until){
        await next();
        const png=engine.officerPreview(false);
        if(png.length)return buffer(png);
      }
      throw Error('3D 그림을 읽지 못했습니다. 모델이 보일 때 다시 시도하세요.');
    }
    if(id==='effect'||id==='film')return buffer(await engine.officerSnapshot());
    return buffer(engine.officerExport(format));
  }
  async function sources(bytes) {
    const film=id==='film';
    if(!film&&id!=='effect')return [];
    const api=film?web:engine;
    let size=bytes.byteLength;
    const files=[];
    // Only package real media references. VFS also contains previous projects,
    // deleted clips, render previews and names typed into titles or comments.
    const doc=JSON.parse(new TextDecoder().decode(bytes));
    const references=new Set();
    const take=path=>{if(typeof path==='string'&&(film?/^\/files\/[^/]+$/:/^\/[^/]+$/).test(path))references.add(path);};
    for(const item of Object.values((film?doc?.project:doc)?.items??{})){
      const kind=item?.kind;
      if(film){
        const media=kind?.Media;
        if(!media||media.offline)continue;
        take(media.media?.File?.path);take(media.proxy?.File?.path);
      }else if(kind?.type==='Footage'){
        for(const footage of [kind,kind.proxy,item.proxy?.footage]){
          take(footage?.path);
          if(Array.isArray(footage?.sequence))footage.sequence.forEach(take);
        }
      }
    }
    for(const item of api.files()){
      const {path}=item;
      if(!references.has(path)||film&&item.kind!=='blob'||/\.(?:fc|ec)(?:projx?|pkg)$/i.test(path))continue;
      references.delete(path);
      if(!item.size||!Number.isSafeInteger(item.size)||item.size<0||(size+=item.size)>maxBytes||files.length>=256)throw Error('소스 포함 용량 또는 파일 수 제한을 넘었습니다.');
      const name=path.slice(film?7:1),src=await api.readFile(path);
      if(!name||src?.byteLength!==item.size)throw Error('참조한 원본을 읽을 수 없습니다.');
      files.push(new File([src],name));
    }
    if(references.size)throw Error('연결할 수 없는 원본 '+references.size+'개가 있습니다. 원본을 다시 연결하거나 ‘소스 포함’을 해제하세요.');
    return files;
  }
  async function fromClips(){
    const project=await run('project.inspect'),items=[];
    function walk(entry){
      for(const item of entry.children||[]){
        if(item.children)walk(item);
        else if(Number.isSafeInteger(item.item)&&/^(Movie|Audio|Still|Image|Video|Still\s*Image)$/i.test(item.type))items.push(item.item);
      }
    }
    walk(project.root||{});
    if(!items.length)throw Error('영상, 사진 또는 오디오를 먼저 가져오세요.');
    if(items.length>256)throw Error('한 번에 256개까지 편집할 수 있습니다.');
    return run('file.newSequenceFromClip',{items});
  }
  function builtIn(name){
    return ({film:['officer.sequence'],cad:['officer.drawing'],texture:['officer.mesh'],
      design:['officer.story'],ani:['officer.rise']}[id]||[]).includes(name);
  }
  let previousCopies=new Set();
  async function copies(template,rows){
    const live=engine.officerTemplate();
    if(!live||live.id!==template?.id||live.revision!==template?.revision||!Array.isArray(rows)||!rows.length||rows.length>200)throw Error('선택한 프레임과 데이터 행을 확인하세요.');
    const allowed=new Map();
    for(const field of live.fields){
      if(!field.name||['name','__proto__','constructor','prototype'].includes(field.name))continue;
      const oneLine=field.fit&&!field.multiline;
      allowed.set(field.name,oneLine&&allowed.get(field.name)!==false);
    }
    if(JSON.stringify(rows).length>2*1024*1024)throw Error('데이터가 너무 큽니다. 표를 나누어 넣어 주세요.');
    const items=rows.map(row=>{
      if(typeof row?.name!=='string'||!row.name||row.name.length>120||!Array.isArray(row.fields)||!row.fields.length||row.fields.length>200)throw Error('표 이름과 열을 확인하세요.');
      const values={name:row.name};
      for(const [key,text] of row.fields){
        if(typeof key!=='string'||!allowed.has(key)||typeof text!=='string'||text.length>4000||Object.hasOwn(values,key))throw Error('연결할 레이어와 셀 내용을 확인하세요.');
        values[key]=allowed.get(key)?{text,fit:{maxLines:1,minSize:8}}:{text};
      }
      return values;
    });
    const result=await run('data.fill',{id:live.id,rows:items,gap:80});
    mark(true);
    if(!Array.isArray(result?.ids)||result.ids.length!==rows.length||result.ids.some(id=>!Number.isSafeInteger(id))||result.missing?.length)throw Error('일부 복사본을 확인하지 못했습니다. 프레임을 확인하세요.');
    previousCopies=new Set(result.ids);
    return result.ids;
  }
  async function linkedGraphic(steps){
    // Trusted, validated shape steps only. Fig's transaction rolls back the
    // whole design on failure and creates a single undo entry.
    const group=steps.slice(0,-1).map((step,i)=>{
      const params={...step.params};
      if(params.parent==='@frame')params.parent={$ref:'frame'};
      if(params.ids?.[0]==='@frame')params.ids=[{$ref:'frame'}];
      return {command:step.id,params,...(i===0?{as:'frame'}:{})};
    });
    await run('command.batch',{commands:group,label:'홍보 카드 만들기'});
    mark(true);
    await run('view.zoomSelection');
    return {done:steps.length};
  }
  async function execute(steps){
    if(!Array.isArray(steps)||!steps.length||steps.length>32)throw Error('1~32단계까지 실행할 수 있습니다.');
    const current=new Map((await catalog()).map(r=>[r.id,r]));
    if(id==='solid'&&steps[0]?.id==='solid.box'&&steps.some(s=>s.id==='solid.cylinder'&&s.params?.operation==='cut')){
      if((await run('document.inspect')).bodies?.length)throw Error('기존 부품을 보호하려면 빈 설계에서 장착판을 만드세요.');
    }
    for(const step of steps){
      const cmd=current.get(step?.id);
      if((!cmd||cmd.restricted||(!cmd.inMenu&&step.menu)||(cmd.menuOnly&&!step.menu))&&!builtIn(step?.id))throw Error('허용되지 않은 명령입니다.');
      if(!step.params||Array.isArray(step.params)||!safe(step.params,step.id)||JSON.stringify(step.params).length>65536){
        // The catalog accepts two names for this predicate. Only one is
        // unambiguous on the document bridge, which never accepts file URLs.
        const query=step.params?.filter?.text;
        if(id==='light'&&step.id==='catalog.query'&&typeof query==='string'&&/(^|\s)file:/i.test(query)){
          throw Error('파일명은 name:바다처럼 검색하세요. 파일 경로와 주소는 입력할 수 없습니다.');
        }
        throw Error('입력값 또는 형식을 확인하세요.');
      }
    }
    // Reject a saved sequence before any earlier edit can be applied.
    if(id==='texture'&&steps.some(s=>s.id==='bake.run')&&(await state()).baking)
      throw Error('a bake is already running');
    if(id==='fig'&&steps[0].id==='frame.create'&&steps.at(-1).id==='view.zoomSelection'
      &&steps.some(s=>s.params.parent==='@frame')
      &&steps.every(s=>!s.menu&&['frame.create','shape.rectangle','shape.ellipse','text.create','select.set','view.zoomSelection'].includes(s.id))){
      return linkedGraphic(steps);
    }
    let result,done=0,frameId;
    for(const original of steps){
      try{
        let step=original;
        if(id==='fig'&&(step.params.parent==='@frame'||step.params.ids?.[0]==='@frame')){
          if(!Number.isSafeInteger(frameId))throw Error('새 프레임을 먼저 만드세요.');
          const ref=step.params.parent==='@frame'?{parent:frameId}:{ids:[frameId]};
          step={...step,params:{...step.params,...ref}};
        }
        if(id==='film'&&step.id==='graphics.newText'&&step.params.newClip&&!step.params.position){
          // Film uses a left baseline anchor at the centre of the image by
          // default. Size from this sequence, including portrait and SD media.
          const {width:w,height:h}=(await run('sequence.settings',{})).settings;
          const lines=String(step.params.text).split(/\r\n?|\n/);
          const units=Math.max(1,...lines.map(line=>Array.from(line).reduce((n,c)=>n+(/^[ -~]$/.test(c)?.65:1),0)));
          const size=Math.floor(Math.min(step.params.size||64,w*.84/units,h*.8/(lines.length*1.35)));
          if(!Number.isFinite(size)||size<4)throw Error('화면에 맞게 제목을 줄이거나 줄바꿈하세요.');
          const position=[Math.round((w-units*size)/2),Math.round(h/2+.35*size-(lines.length-1)*size*.675)];
          step={...step,params:{...step.params,position,size}};
        }
        if(step.id==='officer.story'){
          if(result?.story==null||typeof step.params.text!=='string')throw Error('새 글상자에 글을 먼저 넣으세요.');
          // The publishing engine addresses story ranges in UTF-8 bytes.
          const length=new TextEncoder().encode(step.params.text).byteLength;
          result=await run('text.select',{story:result.story,anchor:0,focus:length});
        }else if(step.id==='officer.rise'){
          const {distance,end}=step.params;
          const y=(await run('motion.info',{frame:0}))?.values?.y;
          if(!Number.isFinite(y)||!Number.isFinite(distance)||!Number.isInteger(end)||end<=0||end>600)throw Error('키프레임과 이동 거리를 확인하세요.');
          await run('motion.set_key',{property:'y',value:y+distance,frame:0});
          result=await run('motion.set_key',{property:'y',value:y,frame:end});
        }else if(step.id==='officer.mesh'){
          const painting=await state();
          if(painting.active&&(!painting.starter||painting.dirty))throw Error('모델이 열려 있습니다. 새 탭에서 기본 모델을 고르세요.');
          if(![512,1024,2048].includes(step.params.resolution))throw Error('해상도를 확인하세요.');
          result=await run('project.new',step.params);
        }else result=step.id==='officer.sequence'?await fromClips():step.id==='officer.drawing'?await run('new',{metric:true}):await run(step.id,step.params,step.menu);
        const unchanged=id==='light'&&['develop.sync','develop.matchExposure'].includes(step.id)&&result?.changed===0;
        const boundsQuery=id==='word'&&step.id==='arrange.bounds'&&!Object.keys(step.params).length;
        if(!unchanged&&!boundsQuery&&!queries.has(step.id)&&!/^(?:view\.|zoom\.|preflight\.run$|.*\.(?:inspect|info|list|summary|status)$|transport\.|playhead\.)/.test(step.id))mark(true);
        if(id==='fig'&&step.id==='frame.create')frameId=result?.id;
        done++;
      }catch(e){
        throw Error((steps.length>1?(done+1)+'단계에서 중단했습니다. '+done+'개 단계가 적용됐습니다. ':'')+message(e));
      }
    }
    const serialized=JSON.stringify(result??null);
    return {done,result:serialized.length<=48000?result:undefined};
  }
  async function respond({seq,op,action,steps,format,include,template,rows,copy,documentId,recovery}){
    const reply=(data,transfer=[])=>send('reply',{seq,...data},transfer);
    if(busy){reply({error:'이전 명령을 처리하고 있습니다.'});return;}
    busy=true;
    try{
      if(op==='catalog')reply({value:await catalog()});
      else if(op==='state')reply({value:await state()});
      else if(op==='mode'){
        if(id==='fig'){
          if(typeof engine.folioDesign!=='function'||!['board','templates','version','history','branch','copy','color','reopen','search','export','frames','prototype','markdown','gif'].includes(action))throw Error('디자인 명령을 확인하세요.');
          engine.folioDesign(action);
          const after=await state();mark(!!after.dirty);reply({value:after});focus();return;
        }
        const choices=id==='pdf'?['all','edit','convert','sign','read','file.properties','print.dialog','view.palette']:
          id==='film'?['import','edit','export']:[];
        if(typeof engine.folioMode!=='function'||!choices.includes(action))throw Error('편집 모드를 확인하세요.');
        await engine.folioMode(action);
        reply({value:await state()});focus();
      }
      else if(op==='ribbon'){
        if(typeof engine.folioRibbon!=='function'||typeof action!=='string'||action.length>180)throw Error('편집 도구를 확인할 수 없습니다.');
        const {tabs,standardViews}=engine.folioRibbonState();
        const allowed=['@hide','@show',...(id==='word'?['@edit','@track','@comments']:id==='solid'?
          ['@search','@configure',...(standardViews===true?['@view-iso','@view-front','@view-right','@view-top']:[])]:[])];
        if(action.startsWith('@')?!allowed.includes(action):!tabs.includes(action))throw Error('현재 문서에서 사용할 수 없는 도구입니다.');
        engine.folioRibbon(action);
        const after=await state();
        reply({value:after});focus();
      }
      else if(op==='workspace'){
        if(!engine.officerWorkspace||!['select','close','settings','files','properties','templates'].includes(action)||
           !Number.isSafeInteger(documentId)||documentId<0)throw Error('작업 탭을 확인하세요.');
        const before=await state();
        if((action==='close'||action==='select')&&(!before.workspace?.items?.some(t=>t.id===documentId)||
            (action==='close'&&before.workspace.items.length<=1)))throw Error('열린 작업이 바뀌었습니다. 다시 선택하세요.');
        engine.officerWorkspace(action,documentId);
        const after=await state();mark(!!after.dirty);reply({value:after});focus();
      }
      else if(op==='undo'||op==='redo'){
        await run(id==='cad'?(op==='undo'?'u':'redo'):'edit.'+op,{});
        mark(true);reply({});
      }
      else if(op==='execute')reply({value:await execute(steps)});
      else if(id==='fig'&&op==='template')reply({value:engine.officerTemplate()});
      else if(id==='fig'&&op==='copies')reply({value:await copies(template,rows)});
      else if(id==='fig'&&op==='copy'&&previousCopies.has(copy)){
        const bytes=buffer(engine.officerCopyExport(copy,format));
        reply({value:bytes},[bytes]);
      }
      else if(op==='capture'){
        const bytes=await capture(format,documentId,recovery);
        const files=include?await sources(bytes):[];
        reply({value:{bytes,sources:files}},[bytes]);
      }else throw Error('지원하지 않는 작업입니다.');
    }catch(e){reply({error:message(e)});}
    finally{busy=false;}
  }
  return {respond,sources};
}

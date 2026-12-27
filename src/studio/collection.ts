import {language,label as uiLabel} from '../ui-language';
import {studioMessage} from './feedback';
import {tabArchive} from './archive';
import {projectLabel, tools,extension,type Tool} from './catalog';
import {canStoreTabs,hasDocumentTabs,snapshotWorkspace,pendingRecovery,snapshotTabs,suggestedName,tabName,tabOutput} from './tabs';
import {baseName,projectFormats,outputFormats,type StudioBridge,type State} from './bridge';
import {packProject,writeFile,type Output} from './files';
import {listShelf,loadEntry,removeEntry,destinations,displaySize,putEntry,putVersions,automaticLimit,type Entry} from './shelf';
import {control,element,type Report} from './palette';

const titleFor=(id:Tool)=>uiLabel(tools[id].title);
const locale=()=>language()==='en'?'en-US':'ko-KR';
const autoKey='officer.studio.autosave';
const error=(e:unknown)=>uiLabel(studioMessage(e,'작업에 필요한 파일과 저장 공간을 확인하세요.'));
function automatic(){
  try{return localStorage.getItem(autoKey)!=='off';}catch{return false;}
}
function names(tool:Tool){
  return [projectFormats[tool],...outputFormats[tool]];
}
function isImage(format:string){return /^(?:png|jpg|jpeg)$/.test(format);}
export function imageFile(out:Output){
  const format=extension(out.name);
  if(!isImage(format)||out.bytes.byteLength>10*1024*1024)throw Error('10MB 이하의 PNG 또는 JPEG를 선택하세요.');
  return new File([out.bytes],out.name,{type:format==='png'?'image/png':'image/jpeg'});
}
export type Link={id:Tool;api:StudioBridge;signal:AbortSignal};
export interface CollectionHost{
  root:HTMLElement;
  link:()=>Link|undefined;
  file:()=>string;
  alias?:(id:number,internal:string)=>string|undefined;
  canWork:()=>boolean;
  onBusy:(value:boolean)=>void;
  onOpen:(tool:Tool,input:File)=>void;
  onPlace?: (file:File)=>Promise<number>;
  onSave: (file:Output)=>Promise<void>;
  report:Report;focus:()=>void;
}
export function installCollection(host:CollectionHost){
  const {root,link,report}=host;
  const sheet=root.querySelector<HTMLDialogElement>('#studio-collection')!;
  const delivery=root.querySelector<HTMLDialogElement>('#studio-delivery')!;
  const mark=root.querySelector<HTMLElement>('#studio-auto')!;
  const recovered=new Map<number,number>();
  let tick=0,session='',sequence=0,autoJob=false,last='',activity=0;
  let view:'all'|'asset'|'auto'|'version'='all';
  const fileTarget=(entry:Entry,tool:Tool)=>entry.tool===tool&&entry.kind!=='asset'?'이어서 편집':language()==='en'?'Open in '+titleFor(tool):titleFor(tool)+'에서 열기';
  const count=(rows:Entry[])=>displaySize(rows.reduce((sum,row)=>sum+row.size,0));
  const hide=()=>{if(sheet.open)sheet.close();if(delivery.open)delivery.close();};
  function status(s:string,bad=false){
    mark.textContent=s;mark.title=s;mark.classList.toggle('warning',bad);
  }
  function reset(){
    hide();recovered.clear();sequence++;activity=0;last='';clearTimeout(tick);
    session=crypto.randomUUID();
    status(automatic()?'자동 복구 켜짐':'자동 복구 꺼짐');
  }
  function current(context:Link){
    if(context.signal.aborted||context.api!==link()?.api)throw Error('편집기가 바뀌었습니다.');
  }
  async function output(context:Link,format:string,state?:State,include=true):Promise<Output>{
    const {id,api}=context;
    const project=projectFormats[id]===format;
    const view=state??await api.state();
    current(context);
    if(view.active===false||view.active===null)throw Error('먼저 편집할 파일을 열거나 새 작업을 시작하세요.');
    const picture=typeof view.active==='object'?view.active:undefined;
    if(picture&&picture.width*picture.height>100_000_000)throw Error('사진 크기를 1억 픽셀 이하로 줄인 뒤 내보내세요.');
    const tab=view.tabs?.find(t=>t.id===view.documentId);
    if(tab&&project){
      const out=await tabOutput(id,api,tab);
      current(context);
      return out;
    }
    const {bytes,sources}=await api.capture(format,project&&include);
    current(context);
    // These encoders read whichever tab is active. A dropped file can
    // finish opening inside the frame while the host is saving.
    const before=view.workspace;
    if(before){
      const after=(await api.state()).workspace;
      current(context);
      if(!after||before.id!==after.id||before.items.length!==after.items.length||
        before.items.find(t=>t.id===before.id)?.name!==after.items.find(t=>t.id===after.id)?.name)
        throw Error('문서가 바뀌었습니다. 다시 선택하세요.');
    }
    const suggested=suggestedName(view,host.file(),titleFor(id),host.alias);
    const raw={bytes,name:baseName(tab?tabName(id,tab):suggested,format)};
    if(project&&(id==='film'||id==='effect')&&sources.length)return packProject(id,raw,sources);
    return raw;
  }
  function schedule(delay=12000){
    if(!automatic())return;
    ++activity;clearTimeout(tick);tick=window.setTimeout(()=>void autosave(),delay);
  }
  async function autosave(){
    const context=link();if(!context||!automatic())return;
    if(autoJob||!host.canWork()||root.querySelector('dialog[open]')){schedule(5000);return;}
    autoJob=true;
    const generation=sequence,at=activity;
    try{
      const state=await context.api.state();
      if(generation!==sequence||at!==activity||!automatic()||state.active===false||state.active===null||state.dirty===false&&context.id!=='effect')return;
      const jobs=pendingRecovery(state,recovered);
      if(jobs){
        if(!jobs.length)return;
        let saved=0,skipped=jobs.length>10;
        for(const tab of jobs.slice(0,10)){
          if(generation!==sequence||at!==activity||!automatic())return;
          const out=await tabOutput(context.id,context.api,tab,true);
          if(generation!==sequence||at!==activity||!automatic())return;
          if(out.bytes.byteLength>automaticLimit){skipped=true;continue;}
          await putEntry(context.id,'auto',out,session+'-tab-'+tab.id,
            state.tabs!.length>1?state.tabs!.findIndex(t=>t.id===tab.id)+1:undefined);
          if(generation!==sequence)return;
          recovered.set(tab.id,tab.revision!);
          saved++;
        }
        if(skipped)status('복구 한도 초과 · 직접 보관하세요',true);
        else if(saved)status(uiLabel('복구본')+' '+saved+(language()==='en'?' · ':'개 · ')+new Date().toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit'}));
        return;
      }
      const photo=typeof state.active==='object'?state.active:undefined;
      const activeId=state.workspace?.id??photo?.id;
      const token=photo?photo.id+'-'+photo.revision:state.revision!=null?(activeId??'')+'-'+state.revision:'';
      if(token&&token===last)return;
      if(photo&&photo.width*photo.height>16000000){
        status('큰 사진 · 직접 보관하세요',true);return;
      }
      const out=await output(context,projectFormats[context.id],state);
      // A tab switch can be queued between state() and capture(). The next
      // scheduled recovery owns that tab's bytes and its own storage slot.
      if(generation!==sequence||at!==activity||!automatic())return;
      if(out.bytes.byteLength>automaticLimit){status('64MB 초과 · 직접 보관하세요',true);return;}
      await putEntry(context.id,'auto',out,session+(activeId!=null?'-'+activeId:''));
      if(generation!==sequence)return;
      last=token;status(uiLabel('복구본')+' '+new Date().toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit'}));
    }catch(e){
      if(generation===sequence&&at===activity)status(uiLabel('자동 복구 실패')+' · '+error(e),true);
    }finally{autoJob=false;}
  }
  async function checkpoint(all=false){
    const context=link();
    if(!context||!host.canWork())return false;
    host.onBusy(true);
    try{
      report('현재 작업을 보관하는 중…');
      const s=await context.api.state();
      current(context);
      if(all&&(s.tabs?.length||s.workspace?.items.length)){
        const files=s.tabs?.length
          ?await snapshotTabs(context.id,context.api,s,()=>current(context))
          :await snapshotWorkspace(context.id,context.api,s,()=>current(context),host.alias);
        await putVersions(context.id,files);
        report((language()==='en'?'Files stored: '+files.length+' · ':'문서 '+files.length+'개 보관 완료 · ')+displaySize(files.reduce((total,f)=>total+f.bytes.byteLength,0)));
        status('열린 문서 보관됨');
        return true;
      }
      if(((s.workspace?.items.length??0)>1||['photo','vector','fig','design','material','grid','deck','word','pdf'].includes(context.id)&&(s.count||0)>1)&&root.querySelector('#studio-confirm[open]'))throw Error('열린 작업이 여러 개입니다. 각각 보관한 뒤 전환하세요.');
      const data=await output(context,projectFormats[context.id],s);
      current(context);
      const saved=await putEntry(context.id,'version',data);
      report(projectLabel(saved.name)+(language()==='en'?' stored · ':' 보관 완료 · ')+displaySize(saved.size));status('현재 작업 보관됨');
      return true;
    }catch(e){report(error(e),true);return false;}
    finally{host.onBusy(false);}
  }
  function heading(title:string,close:()=>void){
    const node=element('div','','dialog-title'),b=control('×',close);
    b.setAttribute('aria-label','닫기');node.append(element('strong',title),b);return node;
  }
  async function shelf(){
    if(!sheet.open){
      if(root.querySelector('dialog[open]'))return;
      sheet.showModal();
    }
    const request=++shelfVersion;
    sheet.replaceChildren(heading('작업 보관함',()=>sheet.close()));
    const actions=element('div','','studio-section-actions');
    const content=element('div','','studio-shelf-rows');
    const note=element('p','이 기기에만 보관합니다. 자동 복구는 작업을 멈춘 뒤 최대 64MB씩 최근 10개까지 남깁니다. 공간이 부족하면 오래된 자동 복구본부터 지웁니다. 중요한 작업은 파일로 저장하세요.','studio-shelf-help');
    const toggle=element('input');toggle.type='checkbox';toggle.checked=automatic();toggle.id='studio-auto-toggle';
    const label=element('label','자동 복구');label.prepend(toggle);
    toggle.onchange=()=>{
      try{
        localStorage.setItem(autoKey,toggle.checked?'on':'off');
        status(toggle.checked?'자동 복구 켜짐':'자동 복구 꺼짐');
        if(toggle.checked)schedule();else clearTimeout(tick);
      }catch{toggle.checked=!toggle.checked;note.textContent='설정을 저장하지 못했습니다.';}
    };
    for(const [k,v] of Object.entries({all:'전체',version:'직접 보관',auto:'자동 복구',asset:'내보낸 파일'})){
      const b=control(v,()=>{view=k as typeof view;void shelf();});
      b.setAttribute('aria-pressed',String(view===k));actions.append(b);
    }
    const active=link();
    if(active&&canStoreTabs(active.id)){
      const storeAll=control('열린 문서 모두 보관',async()=>{
        if(!host.canWork()||link()!==active)return;
        storeAll.disabled=true;
        try{
          if(await checkpoint(true)){
            view='version';
            if(sheet.open&&request===shelfVersion)await shelf();
          }else note.textContent=root.querySelector('#studio-status')?.textContent||'보관하지 못했습니다.';
        }finally{storeAll.disabled=false;}
      });
      storeAll.id='studio-store-all';
      actions.append(storeAll);
    }
    actions.append(label);
    sheet.append(actions,content,note);
    content.append(element('p','목록을 읽는 중…','studio-empty'));
    try{
      const entries=await listShelf();
      if(!sheet.open||request!==shelfVersion)return;
      content.replaceChildren();
      actions.insertBefore(element('small',count(entries)+' / 512 MB'),label);
      for(const entry of entries.filter(item=>view==='all'||view===item.kind)){
        const item=element('div','','studio-shelf-item');item.dataset.kind=entry.kind;
        const display=projectLabel(entry.name);
        const preview=element('div',display===entry.name?extension(entry.name).toUpperCase():'원본','studio-preview');
        if(entry.thumb?.startsWith('data:image/png;base64,')){
          const image=element('img');image.src=entry.thumb;image.alt='';preview.replaceChildren(image);
        }
        const details=element('div','','studio-shelf-detail');
        const date=new Date(entry.time).toLocaleString(locale(),{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
        const badge={version:'직접 보관',auto:'자동 복구',asset:'내보낸 파일'}[entry.kind];
        const name=element('strong',display);name.dataset.userContent='';name.title=display;
        details.append(name,element('small',uiLabel(badge)+' · '+titleFor(entry.tool)+(entry.tab?(language()==='en'?' · Tab ':' · 탭 ')+entry.tab:'')+' · '+date+' · '+displaySize(entry.size)));
        const ops=element('div','','studio-row-buttons');item.append(preview,details,ops);
        content.append(item);
        async function action(fn:(f:File)=>Promise<void>){
          item.inert=true;
          try{const file=await loadEntry(entry);if(!sheet.open||request!==shelfVersion)return;await fn(file);}
          catch(e){note.textContent=error(e);note.classList.add('studio-error');}
          finally{item.inert=false;}
        }
        const targets=entry.kind==='asset'?destinations(entry.name):[entry.tool];
        if(targets.length){
          const select=element('select');select.setAttribute('aria-label',language()==='en'?'Open '+display:display+' 열기');
          for(const id of targets)select.add(new Option(titleFor(id),id));
          if(targets.length>1)ops.append(select);
          ops.append(control(targets.length>1?'열기':fileTarget(entry,targets[0]),()=>action(async file=>{
            sheet.close();host.onOpen(select.value as Tool,file);
          }),'studio-primary'));
        }
        if(host.onPlace&&isImage(extension(entry.name)))ops.append(control('문서에 삽입',()=>action(async file=>{
          if(!await host.onPlace!(imageFile({name:entry.name,bytes:await file.arrayBuffer()})))throw Error('문서에 그림을 넣을 수 없습니다.');
          sheet.close();report('문서에 그림을 넣었습니다.');
        })));
        ops.append(control('파일로 저장',()=>action(async file=>{
          const name=await writeFile({name:entry.name,bytes:await file.arrayBuffer()});
          note.textContent=name?projectLabel(name)+(language()==='en'?' · Save requested.':' 저장 요청을 마쳤습니다.'):'저장을 취소했습니다.';
        })));
        const remove=control('삭제',()=>{
          ops.replaceChildren(control('취소',()=>void shelf()),control('보관함에서 삭제',async()=>{
            try{await removeEntry(entry);await shelf();}catch(e){note.textContent=error(e);}
          },'studio-remove'));
        });
        ops.append(remove);
      }
      if(!content.children.length)content.append(element('p',entries.length?'이 분류에 보관된 작업이 없습니다.':'아직 보관한 작업이 없습니다. 편집할 때 ‘보관’을 누르면 나중에 여기서 이어갈 수 있습니다.','studio-empty'));
    }catch(e){content.replaceChildren(element('p',error(e),'studio-error'));}
  }
  let shelfVersion=0;
  async function deliver(){
    const context=link();if(!context||!host.canWork()||root.querySelector('dialog[open]'))return;
    const {id}=context;
    let suggestion=host.file()||titleFor(id);
    let opened:State|undefined,selected:State|undefined;
    if(canStoreTabs(id)){
      host.onBusy(true);
      try{
        const state=await context.api.state();
        current(context);
        selected=state;
        const tab=state.tabs?.find(d=>d.id===state.documentId);
        if(hasDocumentTabs(id)&&(state.tabs?.length??0)>1)opened=state;
        suggestion=tab?tabName(id,tab):suggestedName(state,host.file(),titleFor(id),host.alias);
        if(root.querySelector('dialog[open]'))return;
      }catch(e){report(error(e),true);return;}
      finally{host.onBusy(false);}
    }
    delivery.replaceChildren(heading('내보내기와 도구 간 이동',()=>delivery.close()));
    const row=element('div','','studio-format-row'),options=element('div','','studio-transfer-targets'),body=element('div','','studio-delivery-body');
    const hint=element('p'),info=element('span','','studio-delivery-notice');
    info.setAttribute('role','status');
    const select=element('select');select.id='studio-format';select.setAttribute('aria-label','내보낼 형식');
    const name=element('input');name.id='studio-output-name';name.setAttribute('aria-label','파일 이름');
    name.value=baseName(suggestion,'png').slice(0,-4);
    for(const format of names(id)){
      const project=projectFormats[id]===format;
      const prefix=project?'편집용':id==='texture'&&format==='zip'?'재질 맵':id==='texture'&&format==='png'?'3D 뷰':'';
      const label=format==='deckcraft'||(project&&/craft/i.test(format))
        ?titleFor(id)+(language()==='en'?' project':' 원본')
        :(prefix?uiLabel(prefix)+' ':'')+format.toUpperCase();
      select.add(new Option(label,format));
    }
    if(opened)select.add(new Option(language()==='en'?'Open files ('+opened.count+') · ZIP':'열린 문서 '+opened.count+'개 · ZIP','zip'));
    select.value=outputFormats[id][0]||projectFormats[id];
    row.append(name,select);
    const controls=element('div','','studio-form-actions'),about=element('strong','다른 도구로 보내기');
    const include=root.querySelector<HTMLInputElement>('#studio-include input')!;
    const refresh=()=>{
      const format=select.value,project=format===projectFormats[id];
      const place=host.onPlace&&isImage(format);
      const archive=format==='zip'&&opened;
      hint.textContent=archive
        ?(language()==='en'?'Bundle '+archive.count+' files in tab order. Numbers keep files with the same name separate.':'열린 문서 '+archive.count+'개를 탭 순서대로 묶습니다. 이름이 같아도 앞에 번호가 붙어 각각 보관됩니다.')
        :project?(id==='film'||id==='effect'?include.checked?'프로젝트가 사용하는 원본도 가능한 경우 함께 묶습니다.':'편집 정보만 저장합니다. 원본 파일도 보관하세요.':'현재 작업을 다시 편집할 수 있는 형식입니다.'):
        {photo:'표시 중인 레이어를 원본 해상도로 내보냅니다. 레이어를 유지하려면 PSD나 편집 원본을 선택하세요.',
          cad:format==='dwg'?'다른 CAD 프로그램에서 만든 전용 개체와 글꼴은 표시가 달라질 수 있습니다. 원본도 보관하세요.':'도면 내용을 선택한 형식으로 변환합니다.',texture:format==='png'?'현재 3D 뷰를 그림으로 내보냅니다.':format==='zip'?'모든 텍스처 세트에 기본 프리셋을 적용해 PNG 재질 맵을 한 파일로 묶습니다.':format==='glb'?'모델에 재질을 적용해 GLB 파일에 넣습니다.':'메시를 OBJ로 내보냅니다.',
          solid:'현재 입체 모델을 선택한 형식으로 변환합니다.'}[id as 'photo'|'cad'|'texture'|'solid']||'';
      const go=async(action:Tool|'asset'|'place'|'save')=>{
        if(!host.canWork())return;
        body.inert=true;host.onBusy(true);info.textContent='결과를 만드는 중…';
        try{
          const target=archive
            ?await tabArchive(await snapshotTabs(id,context.api,archive,()=>current(context)),context.signal)
            :await output(context,format,selected,include.checked);
          current(context);
          target.name=baseName(name.value.trim()+'.ext',extension(target.name));
          if(action==='asset'){
            await putEntry(id,project?'version':'asset',target);info.textContent=(language()==='en'?'Added to library. ':'보관함에 추가했습니다. ')+displaySize(target.bytes.byteLength);
          }else if(action==='place'){
            if(!await host.onPlace?.(imageFile(target)))throw Error('문서의 삽입 위치를 확인하세요.');
            delivery.close();report('문서에 그림을 넣었습니다. 왼쪽 위에서 문서로 돌아가세요.');
          }else if(action==='save'){
            delivery.close();host.onBusy(false);await host.onSave(target);
          }else{
            // Keep a file in memory while the user decides whether to retain the source.
            delivery.close();host.onBusy(false);host.onOpen(action,new File([target.bytes],target.name));
          }
        }catch(e){info.textContent=error(e);info.classList.add('studio-error');}
        finally{body.inert=false;host.onBusy(false);}
      };
      controls.replaceChildren();
      if(!archive)controls.append(control('보관함에 추가',()=>go('asset')));
      if(place){
        const b=control('문서에 바로 삽입',()=>go('place'),'studio-primary');b.id='studio-direct-place';controls.append(b);
      }
      controls.append(control('파일로 저장…',()=>go('save'),'studio-primary'));
      options.replaceChildren();
      for(const target of destinations('x.'+format).filter(dest=>dest!==id)){
        const b=control(titleFor(target)+' →',()=>go(target));b.dataset.transfer=target;options.append(b);
      }
      about.hidden=!options.children.length;options.hidden=about.hidden;
    };
    const originalName=name.value,folder=titleFor(id)+(language()==='en'?' files':' 문서 모음');
    select.onchange=()=>{
      if(opened&&select.value==='zip'&&name.value===originalName)name.value=folder;
      else if(opened&&select.value!=='zip'&&name.value===folder)name.value=originalName;
      info.textContent='';info.classList.remove('studio-error');
      refresh();
    };refresh();
    body.append(row,hint,about,options,info,controls);
    delivery.append(body);delivery.showModal();select.focus();
  }
  sheet.onclose=()=>{shelfVersion++;host.focus();};delivery.onclose=host.focus;
  root.addEventListener('close',()=>{clearTimeout(tick);sequence++;},{once:true});
  return {reset,checkpoint,shelf,deliver,output,schedule,stop:()=>{sequence++;clearTimeout(tick);hide();}};
}

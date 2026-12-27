import {recipeLabel} from './recipe-labels';
import {label,language,localizeControls} from '../ui-language';
import {studioMessage} from './feedback';
import {baseName,type StudioBridge,type BatchOptions,type Step} from './bridge';
import {archiveBytes} from './archive';
import {tools,extension} from './catalog';
import {control,element,type Report} from './palette';
import {settingsFor} from './actions';
import {recipes,valuesOf} from './recipes';
import {writeFile,type Output} from './files';
import {displaySize} from './shelf';
import './batch.css';

const formats=tools.photo.formats.split(' ').filter(s=>!['abr','grd','asl','aco','act','ase'].includes(s));
const safeSteps=new Set([
  'image.imageSize','image.crop','image.trim','image.imageRotation.90cw','image.imageRotation.90ccw','image.imageRotation.180',
  'image.imageRotation.flipCanvasHorizontal','image.imageRotation.flipCanvasVertical','image.autoTone','image.autoContrast','image.autoColor',
  'image.adjustments.invert','layer.removeBackground','layer.duplicate','layer.newAdjustmentLayer.hueSaturation',
  'layer.newAdjustmentLayer.brightnessContrast','layer.newAdjustmentLayer.exposure','layer.newAdjustmentLayer.blackWhite',
  'filter.blur.gaussianBlur','filter.sharpen.unsharpMask','layer.renameLayer','tools.setColors'
]);
export function canBatch(steps:Step[]){
  return steps.length<=32&&steps.every(s=>safeSteps.has(s.id)&&!s.menu)&&JSON.stringify(steps).length<48000;
}
export function sizesFor(text:string){
  // Accept either token after a language switch without editing the input.
  const labels=text.trim().split(/[\s,，]+/).map(x=>x==='원본'||/^original$/i.test(x)?'0':x);
  const values=[...new Set(labels.map(Number))];
  if(values.length>4||labels.some(x=>!/^\d+$/.test(x)||Number(x)>16384||Number(x)>0&&Number(x)<8)){
    throw Error('긴 변에 원본 또는 8~16,384 사이의 숫자를 최대 네 개 입력하세요.');
  }
  return values;
}
export function resultPath(seen:Set<string>,name:string,ext:string,prefix:string,edge?:number,locale=language()){
  const stem=baseName(prefix.trim()+name,ext).slice(0,-ext.length-1);
  // This directory is part of the ZIP path contract in archiveBytes.
  const folder=edge==null?'':(edge===0?(locale==='en'?'Original':'원본'):edge+'px')+'/';
  let n=1;
  for(;;){
    const path=folder+stem+(n===1?'':' ('+n+')')+'.'+ext,key=path.normalize('NFC').toLowerCase();
    if(!seen.has(key)){seen.add(key);return path;}
    n++;
  }
}
type Caption=string|(()=>string);
const caption=(value:Caption)=>typeof value==='string'?label(value):value();
const originalSize=()=>language()==='en'?'Original':'원본';
const countLabel=(n:number,unit:string)=>n+' '+unit+(n===1?'':'s');
type Task={file:File;status:Caption;failed?:boolean;warning?:string};
interface Host {
  api:StudioBridge;root:HTMLElement;signal:AbortSignal;focus:()=>void;
  busy:(value:boolean)=>void;report:Report;
}
function reason(e:unknown){
  const msg=(e instanceof Error?e.message:String(e)).replace(/^Error:\s*/,'');
  const step=msg.match(/^(\d+)단계 \(([\w.:-]+)\) · /);
  if(step&&language()==='en')return 'Step '+step[1]+' ('+step[2]+') · '+describeFailure(msg.slice(step[0].length));
  return describeFailure(msg);
}
function describeFailure(msg:string){
  const start='일괄 처리를 준비하지 못했습니다.';
  if(msg.startsWith(start))return label(start)+msg.slice(start.length);
  if(/unrecognized image format|invalid image|unknown image|unexpected eof|invalid signature/i.test(msg))return label('사진을 읽지 못했습니다. 형식이나 손상을 확인하세요.');
  if(/out of memory|allocation failed/i.test(msg))return label('사용 가능한 메모리가 부족합니다.');
  return studioMessage(msg,'사진을 처리하지 못했습니다. 원본 파일과 출력 설정을 확인하세요.');
}
// JPEG, PNG and similar formats intentionally merge visible layers. That
// property is explained next to the format, not a failure of every file.
export function batchWarning(warning:string,format:string){
  if(!warning)return '';
  const flat=['png','jpg','webp','tiff'].includes(format);
  return warning.split(' · ').filter(s=>!flat||!/^\d+ layer\(s\) flattened; layers, masks and blend modes are not kept$/.test(s)).join(' · ');
}
const limit=256*1024*1024;
export function openBatch(host:Host,initial:File[]=[]){
  const {api,root,signal,report}=host;
  if(signal.aborted||root.querySelector('dialog[open]'))return;
  const modal=element('dialog','','studio-modal');modal.id='studio-batch';
  modal.setAttribute('aria-label','사진 일괄 처리');
  modal.innerHTML=`<div class="dialog-title"><strong>사진 일괄 처리</strong><button type="button" id="batch-close" aria-label="일괄 처리 닫기">×</button></div>
  <form id="batch-body">
    <div class="batch-files">
      <div class="batch-line">
        <button type="button" id="batch-pick">사진 추가…</button><input type="file" multiple hidden id="batch-input">
        <button type="button" id="batch-clear">목록 비우기</button><span id="batch-count"></span>
      </div>
      <div id="batch-list" aria-label="처리할 사진"></div>
    </div>
    <div id="batch-options">
      <label>적용할 작업 순서<select id="batch-preset" data-user-content></select></label>
      <small id="batch-explain"></small>
      <label>긴 변 (px)<input id="batch-sizes" type="text" value="원본" placeholder="원본, 1920, 640" required></label>
      <div id="batch-suggestions" class="batch-line"></div>
      <small>크기를 쉼표로 구분하세요. 원본보다 확대하지 않습니다.</small>
      <div class="batch-line">
        <label>출력 형식<select id="batch-format"></select></label>
        <label>품질 (%)<input type="number" id="batch-quality" min="1" max="100" step="1" value="90" required></label>
      </div>
      <label>파일 이름 앞에 붙이기<input id="batch-prefix" type="text" maxlength="22" placeholder="예) 봄_"></label>
      <label id="batch-private"><input type="checkbox" id="batch-strip" checked> EXIF와 XMP 제외</label>
      <label id="batch-speed"><input type="checkbox" id="batch-fast" checked> JPEG 크기 변경 가속</label>
      <small id="batch-hint"></small>
    </div>
  </form>
  <div class="batch-footer">
    <progress id="batch-progress" value="0" max="1" hidden></progress>
    <div class="batch-line">
      <span id="batch-status" role="status" data-user-content></span>
      <button type="button" id="batch-cancel" hidden>중단</button>
      <button type="button" id="batch-reset" hidden>다시 설정</button>
      <button type="submit" class="studio-primary" id="batch-run" form="batch-body">일괄 처리</button>
      <button type="button" class="studio-primary" id="batch-save" hidden>ZIP으로 저장…</button>
    </div>
  </div>`;
  const get=<T extends HTMLElement>(selector:string)=>modal.querySelector<T>(selector)!;
  const button=(id:string)=>get<HTMLButtonElement>('#batch-'+id);
  const preset=get<HTMLSelectElement>('#batch-preset'),format=get<HTMLSelectElement>('#batch-format');
  const size=get<HTMLInputElement>('#batch-sizes'),prefix=get<HTMLInputElement>('#batch-prefix'),quality=get<HTMLInputElement>('#batch-quality');
  const list=get('#batch-list'),form=get<HTMLFormElement>('#batch-body'),status=get('#batch-status');
  const picker=get<HTMLInputElement>('#batch-input'),strip=get<HTMLInputElement>('#batch-strip');
  const progress=get<HTMLProgressElement>('#batch-progress');
  const tasks:Task[]=[];
  let running=false,writing=false,cancel=false,dirty=false,decision='',output:Output|undefined;
  const actions=new Map<string,Step[]>([['none',[]]]);
  const optionTitles=new Map<HTMLOptionElement,()=>string>();
  function addPreset(id:string,title:()=>string){
    const option=new Option('',id);
    optionTitles.set(option,title);preset.add(option);
  }
  addPreset('none',()=>label('형식과 크기만 변경'));
  for(const r of recipes.photo.filter(r=>['photo.pop','image.autoColor','layer.newAdjustmentLayer.blackWhite','image.imageRotation.90cw','image.trim','layer.removeBackground'].includes(r.id))){
    const steps=r.steps(valuesOf(r.fields));if(!canBatch(steps))continue;
    actions.set(r.id,steps);addPreset(r.id,()=>recipeLabel(r.title));
  }
  let excluded=0;
  for(const m of settingsFor('photo').sequences){
    if(!canBatch(m.steps)){excluded++;continue;}
    actions.set(m.id,m.steps);addPreset(m.id,()=>label('내 순서')+' · '+m.title);
  }
  for(const id of ['jpg','png','webp','psd','pcraft','tiff','ora']){
    const option=new Option(id.toUpperCase(),id);
    if(id==='pcraft')optionTitles.set(option,()=>language()==='en'?'Photo project':'사진 편집 원본');
    format.add(option);
  }
  const original=control('',()=>{size.value=originalSize();size.focus();});
  get('#batch-suggestions').append(original);
  for(const [name,v] of [['웹','1920, 960'],['대표·목록·썸네일','1600, 800, 320']]){
    get('#batch-suggestions').append(control(name,()=>{size.value=v;size.focus();}));
  }
  let message:Caption='';
  const showNotice=()=>{status.textContent=status.title=caption(message);};
  const notice=(s:Caption,warn=false)=>{message=s;showNotice();status.classList.toggle('warning',warn);};
  const updateOptions=()=>{
    const ids=actions.get(preset.value)||[];
    const text=ids.map(s=>recipeLabel(recipes.photo.find(r=>r.id===s.id)?.title||'')||s.id).join(' → ');
    const skipped=!excluded?'':language()==='en'?' Skipped '+countLabel(excluded,'incompatible workflow')+'.':' 일괄 처리할 수 없는 순서 '+excluded+'개는 제외했습니다.';
    get('#batch-explain').textContent=text||label('명령 찾기에서 보정 순서를 기록하면 이 목록에 나타납니다.')+skipped;
    quality.disabled=!['jpg','webp'].includes(format.value);
    strip.disabled=['psd','pcraft','ora'].includes(format.value);
    get('#batch-private').hidden=strip.disabled;
    get('#batch-speed').hidden=ids.length>0||!strip.checked||!['png','jpg'].includes(format.value);
    get('#batch-hint').textContent=label(strip.disabled?'편집용 파일에는 레이어와 문서 정보가 남을 수 있습니다.':
      format.value==='jpg'?'JPEG는 투명도를 지원하지 않습니다. 배경을 없앴다면 PNG를 선택하세요.':'평면 이미지로 내보냅니다. 레이어는 편집용 파일에서 유지됩니다.');
  };
  strip.onchange=preset.onchange=format.onchange=updateOptions;
  picker.accept=formats.map(s=>'.'+s).join(',');
  function update(){
    const locked=running||writing||!!output;
    get('#batch-options').inert=locked;get('.batch-files .batch-line').inert=locked;
    list.classList.toggle('batch-locked',locked);
    button('clear').disabled=!tasks.length;
    button('run').hidden=locked;button('run').disabled=!tasks.length;
    button('save').hidden=!output;button('save').disabled=writing;
    button('reset').hidden=!output;button('reset').disabled=writing;
    button('cancel').hidden=!running;
    progress.hidden=!running;
    const count=language()==='en'?countLabel(tasks.length,'photo'):tasks.length+'장';
    get('#batch-count').textContent=count+' · '+displaySize(tasks.reduce((n,t)=>n+t.file.size,0));
    host.busy(running||writing);
  }
  function line(task:Task){
    const row=element('div','','batch-file');
    row.dataset.userContent='';
    const state=caption(task.status)+(task.warning?' · '+label('확인 필요'):'');
    const title=element('span',task.file.name),note=element('small',state);
    title.title=task.file.name;note.title=task.warning?label(task.warning):state;
    if(task.failed||task.warning)note.className='warning';
    const remove=control('×',()=>{if(!running&&!output){tasks.splice(tasks.indexOf(task),1);render();}});
    remove.setAttribute('aria-label',language()==='en'?'Remove '+task.file.name+' from list':task.file.name+' 목록에서 빼기');
    row.append(title,note,remove);return row;
  }
  function render(){
    list.replaceChildren(...tasks.map(line));
    if(!tasks.length)list.append(element('p',label('여기에 사진을 놓거나 사진 추가를 누르세요.'),'studio-empty'));
    update();
  }
  function add(files:File[]){
    if(running||output)return;
    const before=tasks.length;
    for(const file of files){
      if(!file.size||file.size>128*1024*1024||file.name.length>240||!formats.includes(extension(file.name))||tasks.length>=500)continue;
      tasks.push({file,status:displaySize(file.size)});
    }
    const missed=files.length-(tasks.length-before);
    notice(missed?()=>language()==='en'?'Skipped '+countLabel(missed,'file')+'. Add up to 500 supported photos, each 128 MB or smaller.':
      missed+'개를 제외했습니다. 지원하는 사진은 한 장당 128MB, 한 번에 500장까지 가능합니다.':'원본은 그대로 두고 새 파일을 만듭니다. ZIP은 최대 256MB입니다.',!!missed);
    render();
  }
  button('pick').onclick=()=>picker.click();
  picker.onchange=()=>{add(Array.from(picker.files??[]));picker.value='';};
  button('clear').onclick=()=>{tasks.length=0;render();};
  modal.ondragover=e=>{e.preventDefault();e.stopPropagation();};
  modal.ondrop=e=>{e.preventDefault();e.stopPropagation();add(Array.from(e.dataTransfer?.files||[]));};
  function confirmLost(action:string){
    if(!dirty||decision===action)return true;
    decision=action;notice('아직 저장하지 않았습니다. 결과를 버리려면 같은 버튼을 한 번 더 누르세요.',true);return false;
  }
  const close=()=>{if(!running&&!writing&&confirmLost('close'))modal.close();};
  button('close').onclick=close;
  modal.oncancel=e=>{e.preventDefault();close();};
  function refreshLanguage(){
    localizeControls(modal);
    // defaultValue follows the host only until the input has been edited.
    size.defaultValue=originalSize();
    original.textContent=originalSize();
    for(const [option,title] of optionTitles)option.text=title();
    updateOptions();showNotice();render();
  }
  const dispose=()=>{
    window.removeEventListener('folio:language',refreshLanguage);
    signal.removeEventListener('abort',abort);
    modal.remove();
  };
  const abort=()=>{cancel=true;dispose();};
  modal.onclose=()=>{api.stopBatch();dispose();host.focus();};
  signal.addEventListener('abort',abort,{once:true});
  window.addEventListener('folio:language',refreshLanguage);
  button('reset').onclick=()=>{
    if(!confirmLost('reset'))return;
    output=undefined;decision='';dirty=false;
    for(const item of tasks){item.status=displaySize(item.file.size);item.failed=false;item.warning='';}
    notice('크기와 편집 순서를 선택하세요.');render();
  };
  button('cancel').onclick=()=>{
    cancel=true;api.stopBatch();notice('지금까지 처리한 파일을 정리합니다.');
  };
  button('save').onclick=async()=>{
    if(!output||writing)return;
    decision='';writing=true;update();
    try{
      const name=await writeFile(output);
      if(name){
        dirty=false;
        const saved=()=>language()==='en'?'Save requested · '+name:'저장 요청을 마쳤습니다. '+name;
        notice(saved);report(language()==='en'?saved():name+' 저장 요청을 마쳤습니다.');
      }
      else notice('저장을 취소했습니다. 결과를 다시 저장할 수 있습니다.');
    }catch(e){notice(()=>reason(e),true);}
    finally{writing=false;update();}
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(running||writing||output||!tasks.length)return;
    const steps=actions.get(preset.value);
    if(!steps||!canBatch(steps)){notice('다른 작업 순서를 선택하세요.',true);return;}
    let sizes:number[];
    try{sizes=sizesFor(size.value);}catch(e){notice(()=>reason(e),true);size.focus();return;}
    const options:BatchOptions={format:format.value,steps,sizes,quality:Number(quality.value),strip:strip.checked&&!strip.disabled,fast:get<HTMLInputElement>('#batch-fast').checked};
    const start=performance.now(),outputLanguage=language();
    running=true;cancel=false;progress.max=tasks.length;progress.value=0;update();
    let count=0,completed=0,total=0,failed=0,accelerated=0;
    const names=new Set<string>(),entries:Output[]=[];
    const mark=(i:number)=>{
      const row=line(tasks[i]);list.children[i]?.replaceWith(row);
      row.scrollIntoView({block:'nearest'});
    };
    try{
      for(const [i,task]of tasks.entries()){
        if(cancel||signal.aborted)break;
        task.failed=false;task.status='처리 중…';task.warning='';mark(i);
        notice(()=>(i+1)+' / '+tasks.length+' · '+task.file.name);
        try{
          const results=await api.batch(task.file,options);
          if(cancel){task.status='중단됨';mark(i);break;}
          const next=total+results.reduce((n,r)=>n+r.bytes.byteLength+512,0);
          if(next>limit)throw Error('ZIP 용량 제한을 넘었습니다. 더 작은 크기나 다른 묶음을 사용하세요.');
          total=next;
          results.forEach((img,j)=>{
            const key=resultPath(names,task.file.name,options.format,prefix.value,sizes.length>1?sizes[j]:undefined,outputLanguage);
            entries.push({name:key,bytes:img.bytes});count++;
          });
          completed++;
          if(results.every(r=>r.fast===true))accelerated++;
          task.status=results.map(img=>img.width+'×'+img.height).join(' · ');
          task.warning=results.map(x=>batchWarning(x.warning,options.format)).find(Boolean);
        }catch(e){
          task.status=cancel?'중단됨':()=>reason(e);task.failed=true;
          if(!cancel)failed++;
        }
        mark(i);progress.value=i+1;
      }
      if(signal.aborted)return;
      if(count){
        notice('결과를 한 파일로 묶고 있습니다.');
        button('cancel').hidden=true;
        const bytes=await archiveBytes(entries,signal,limit);
        output={name:baseName(prefix.value.trim()||label('사진 일괄 처리'),'zip'),bytes};
        dirty=true;decision='';
      }
      const elapsed=((performance.now()-start)/1000).toFixed(1);
      const info=()=>{
        const en=language()==='en';
        return [cancel?label('중단됨'):'',
          en?countLabel(completed,'photo')+' → '+countLabel(count,'file'):completed+'장 → '+count+'개',
          failed?failed+(en?' failed':'장 실패'):'',
          accelerated?accelerated+(en?' accelerated':'장 가속'):'',
          displaySize(output?.bytes.byteLength??total),elapsed+(en?' s':'초')].filter(Boolean).join(' · ');
      };
      notice(info,!!failed||cancel);report(info(),!!failed||cancel);
    }catch(e){notice(()=>reason(e),true);}
    finally{api.stopBatch();running=false;update();}
  };
  notice('원본은 그대로 두고 새 파일을 만듭니다. ZIP은 최대 256MB입니다.');
  refreshLanguage();root.append(modal);modal.showModal();
  if(initial.length)add(initial);
}

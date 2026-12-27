import {recipeLabel} from './recipe-labels';
import {disabledReason,resultSummary,studioDescription,studioMessage} from './feedback';
import type {Tool} from './catalog';
import {toolHelp} from './help';
import {bindRegionNames,label as uiLabel,language,localizeControls} from '../ui-language';
import type {Command,Step,StudioBridge,Returned} from './bridge';
import {buildActions,inSearchScope,filterActions,settingsFor,savePersonal,stepsFor,describeField,shorthand,type Action,type Macro} from './actions';
import {recipes,valuesOf,type Field,type Values} from './recipes';

export const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',className='')=>{
  const node=document.createElement(tag);
  node.textContent=text;node.className=className;
  return node;
};
export function control(title:string,click:()=>unknown,className=''){
  const b=element('button',title,className);b.type='button';b.onclick=()=>void click();return b;
}
export type Report=(message:string,warn?:boolean)=>void;
const failure=(e:unknown)=>studioMessage(e);
// Keep IDs, error details and parameter schemas accessible to experienced
// users without making them the first line of every editing command.
function commandInfo(a:Action){
  const c=a.cmd;
  if(!c)return;
  const info=element('details','','studio-command-info');
  info.append(element('summary',uiLabel('명령 원문과 식별자')));
  const original=studioDescription(c.label);
  const source=[studioDescription(c.menu.join(' › ')),original!==a.title?original:'',c.id].filter(Boolean);
  info.append(element('small',source.join(' · '),'studio-original'));
  const reason=disabledReason(c.id,c.reason);
  if(!a.enabled&&reason&&!/[가-힣]/.test(reason)&&reason===c.reason)info.append(element('small',reason,'studio-original'));
  if(!a.enabled&&!c.restricted&&c.params&&c.params!=='{}')info.append(element('pre',studioDescription(c.params)));
  return info;
}
function explain(tool:Tool,a:Action){
  const reason=a.reason||'';
  if(reason&&(/[가-힣]/.test(reason)||a.id==='image.detectFaces'))return uiLabel(reason);
  if(tool==='fig'&&/this is for boards|new board/i.test(reason))return studioMessage(reason,uiLabel('파일 메뉴에서 새 보드를 여세요.'));
  if(/sketch/i.test(reason))return uiLabel('먼저 스케치를 만들거나 편집하세요.');
  if(/no (open )?(document|drawing|project)|active document/i.test(reason))return uiLabel('먼저 파일을 열거나 새 작업을 시작하세요.');
  if(tool==='photo'&&/^(image\.auto(Tone|Color|Contrast)|layer\.removeBackground)$/.test(a.id))
    return uiLabel('편집할 사진이 있는 픽셀 레이어를 선택하세요. 잠겨 있다면 잠금을 먼저 해제하세요.');
  if(tool==='design'&&['object.opacity','object.cornerOptions'].includes(a.id))
    return uiLabel('글자 편집을 마치고 바꿀 프레임을 선택하세요.');
  if(tool==='material'&&['edit.duplicate','edit.duplicateWithoutLinks'].includes(a.id))
    return uiLabel('그래프에서 복제할 노드를 선택하세요.');
  if(tool==='deck'&&a.id==='animation.set')return uiLabel('애니메이션을 적용할 슬라이드의 개체를 선택하세요.');
  if(tool==='sound'&&a.id==='edit.separate')return uiLabel('자르려는 클립 안에 커서를 놓거나 범위를 선택하세요.');
  if(/sequence/i.test(reason))return uiLabel('시퀀스를 먼저 만드세요.');
  if(/composition/i.test(reason))return uiLabel('컴포지션을 먼저 만드세요.');
  if(/selected|selection|select |no tracks/i.test(reason))return uiLabel('이 명령에 필요한 대상을 선택하세요.');
  return uiLabel('지금은 사용할 수 없습니다. 문서와 선택 상태를 확인하세요.');
}
function fieldControl(f:Field,values:Values){
  const label=element('label',describeField(f)),box=f.options?element('select'):f.multiline?element('textarea'):element('input');
  if(box instanceof HTMLSelectElement) for(const [value,text] of f.options!)box.add(new Option(recipeLabel(text),value));
  else if(box instanceof HTMLInputElement){
    box.type=f.color?'color':typeof f.value==='number'?'number':typeof f.value==='boolean'?'checkbox':'text';
    if(f.min!==undefined)box.min=String(f.min);
    if(f.max!==undefined)box.max=String(f.max);
    if(f.step)box.step=String(f.step);
    if(box.type==='checkbox')box.checked=!!values[f.key];
    else box.required=true;
  }else {box.required=true;box.rows=2;}
  box.name=f.key;
  box.value=String(values[f.key]??'');
  box.oninput=()=>{values[f.key]=box instanceof HTMLInputElement&&box.type==='checkbox'?box.checked:box.value;};
  label.append(box);
  if(f.multiline)label.classList.add('studio-wide');
  return label;
}
function formulaResult(value:unknown):string{
  if(value==null)return uiLabel('빈 값');
  if(typeof value==='number'){
    return value.toLocaleString('ko-KR',{maximumSignificantDigits:15});
  }
  if(typeof value==='boolean')return value?uiLabel('참'):uiLabel('거짓');
  if(typeof value==='string')return value||uiLabel('빈 문자열');
  if(Array.isArray(value)){
    const cells=value.slice(0,6).map(v=>Array.isArray(v)
      ?v.slice(0,8).map(formulaResult).join('  ')+(v.length>8?' …':''):formulaResult(v));
    return cells.join(' / ')+(value.length>6?' …':'');
  }
  const code=(value as {error?:unknown}).error;
  return typeof code==='string'?uiLabel('수식 오류 ')+code:uiLabel('표시할 값이 없습니다.');
}
function effectProperty(output:Record<string,unknown>){
  const {match,value,time,keys}=output;
  const format=(n:number)=>n.toLocaleString('ko-KR',{maximumFractionDigits:4});
  const label=new Map([['opacity',uiLabel('불투명도')],['position',uiLabel('위치')],['rotation',uiLabel('회전')],['scale',uiLabel('크기 비율')],['sourceText',uiLabel('텍스트')]]).get(String(match));
  if(!label)return resultSummary(output);
  const unit=match==='rotation'?'°':match==='position'?' px':match==='sourceText'?'':'%';
  const shown=typeof value==='string'?value:typeof value==='number'?format(value):
    Array.isArray(value)&&value.every(Number.isFinite)?value.map(format).join(' × '):null;
  if(shown===null)return resultSummary(output);
  return [label+' '+shown+unit,[typeof time==='number'?format(time)+recipeLabel('초'):'',
    Array.isArray(keys)?(language()==='en'?'Keyframes '+keys.length:uiLabel('키프레임 ')+keys.length+'개'):''].filter(Boolean).join(' · ')].filter(Boolean);
}
function summary(tool:Tool,key:string,value:unknown){
  if(tool==='grid'&&key==='formulas.evaluate')return uiLabel('결과 ')+formulaResult(value).slice(0,120);
  if(!value||typeof value!=='object')return '';
  const obj=value as Record<string,unknown>;
  if(tool==='cad'){
    if(key==='chprop'&&typeof obj.changed==='number'&&typeof obj.locked==='number'){
      if(language()==='en')return obj.changed+' changed'+(obj.locked?' · '+obj.locked+' on locked layers skipped':'');
      return obj.changed+'개 변경'+(obj.locked?' · 잠긴 도면층의 개체 '+obj.locked+'개 제외':'');
    }
    if(key==='dist'||key==='area')return resultSummary(obj).slice(0,2).join(' · ');
  }
  if(tool==='light'){
    if(key==='library.selectAll'&&typeof obj.selected==='number')return obj.selected+(language()==='en'?' selected':'장 선택');
    if(['develop.sync','develop.matchExposure'].includes(key)&&typeof obj.changed==='number'){
      const skipped=Array.isArray(obj.skipped)?obj.skipped.length:0;
      if(language()==='en')return obj.changed+' adjusted'+(skipped?' · '+skipped+' skipped due to missing camera data':'');
      const count=obj.changed?obj.changed+'장 보정':uiLabel('변경 없음');
      return skipped?count+' · 촬영 정보가 없어 '+skipped+'장 제외':obj.changed?count:'변경 없음 · 두 장 이상 선택했는지, 보정값이 이미 같은지 확인하세요.';
    }
  }
  if(typeof obj.cuts==='number')return language()==='en'?'Tracks split '+obj.cuts:'분할한 트랙 '+obj.cuts+'개';
  if(Array.isArray(obj.clips))return language()==='en'?'Clips '+obj.clips.length:uiLabel('클립 ')+obj.clips.length+'개';
  if(Array.isArray(obj.tracks))return language()==='en'?'Tracks '+obj.tracks.length:uiLabel('트랙 ')+obj.tracks.length+'개';
  if(typeof obj.width==='number'&&typeof obj.height==='number')return [obj.width,obj.height].map(n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:2})).join(' × ');
  return '';
}
export interface PaletteHost{
  dialog:HTMLElement; tool:Tool; api:StudioBridge; signal:AbortSignal;
  run:(steps:Step[],title:string)=>Promise<Returned>;
  focus:()=>void;report:Report;
}
export function installPalette({dialog,tool,api,signal,run,focus,report}:PaletteHost){
  const popup=dialog.querySelector<HTMLDialogElement>('#studio-palette')!;
  const quick=dialog.querySelector<HTMLElement>('#studio-quick')!;
  const shortcut=dialog.querySelector<HTMLButtonElement>('#studio-palette-toggle')!;
  const recording=dialog.querySelector<HTMLButtonElement>('#studio-recording')!;
  popup.innerHTML=`<div class="dialog-title"><strong>명령 찾기</strong><button type="button" aria-label="명령 닫기">×</button></div>
    <div class="studio-search-row"><input type="search" id="studio-query" autocomplete="off" spellcheck="false"
      placeholder="한글, 초성, 영문 명령으로 찾기" aria-label="명령 검색" role="combobox" aria-autocomplete="list" aria-controls="studio-hits" aria-expanded="true" autofocus>
      <select id="studio-filter" aria-label="명령 범위"></select></div>
    <div class="studio-columns"><div id="studio-hits" role="listbox" aria-label="검색 결과"></div>
      <form id="studio-detail"></form></div>
    <div class="studio-caption"><span role="status" id="studio-count"></span><button type="button" id="studio-record">작업 순서 기록</button></div>`;
  const q=<T extends HTMLElement>(selector:string)=>popup.querySelector<T>(selector)!;
  localizeControls(popup);
  q('.dialog-title strong').textContent=toolHelp(tool).title+' · '+uiLabel('명령 찾기');
  const search=q<HTMLInputElement>('#studio-query'),list=q('#studio-hits'),form=q<HTMLFormElement>('#studio-detail');
  const releaseNames=bindRegionNames(popup,q('.dialog-title button'),list);
  const filter=q<HTMLSelectElement>('#studio-filter'),footer=q('#studio-count'),record=q<HTMLButtonElement>('#studio-record');
  const preset=settingsFor(tool);
  let recordSteps:Step[]|undefined,rows:Command[]=[],actions:Action[]=[],matches:Action[]=[],index=0;
  let running=false,revision=0,shown=0,words:Record<string,string>={};
  let renderAt:(position:number)=>void=()=>{};
  let prefill:Values|undefined,loadWords:Promise<void>|undefined;
  const caption=(id:string)=>actions.find(a=>a.id===id)?.title||preset.sequences.find(s=>s.id===id)?.title||
    recipeLabel(recipes[tool].find(r=>r.id===id)?.title||'')||(language()==='ko'&&Object.hasOwn(words,id)?words[id]:undefined);
  const title=(id:string)=>caption(id)||id;
  function remember(){
    try{savePersonal(tool,preset);return true;}
    catch(e){report(uiLabel('설정을 저장하지 못했습니다. ')+failure(e),true);return false;}
  }
  function recordBar(){
    recording.hidden=!recordSteps;
    recording.textContent=language()==='en'?'● Recording · '+(recordSteps?.length??0):'● 기록 중 '+(recordSteps?.length??0)+'단계';
    record.textContent=recordSteps?uiLabel('기록 마치기'):uiLabel('작업 순서 기록');
  }
  function quickBar(){
    quick.replaceChildren();
    const defaults=recipes[tool].slice(0,5).map(r=>r.id);
    const keys=[...new Set([...preset.favorites,...defaults])].slice(0,7);
    for(const [i,id] of keys.entries()){
      const label=caption(id)||uiLabel('즐겨찾기 ')+(i+1);
      const b=control(label,()=>void activate(id));b.dataset.quick=id;b.title=label;
      quick.append(b);
    }
    recordBar();
  }
  function explainResult(a:Action,result:Returned){
    const output=result.result as Record<string,unknown>|null;
    if(a.id==='preflight.run'){
      const list=Array.isArray(output)?output:output?.issues;
      if(!Array.isArray(list))return false;
      form.replaceChildren(element('h3',list.length?uiLabel('인쇄 전 확인할 항목 ')+list.length+'개':uiLabel('인쇄 전 점검을 통과했습니다.')));
      for(const row of list.slice(0,300))form.append(element('p',[row.page!=null?(Number(row.page)+1)+uiLabel('쪽'):'',studioMessage(row.message||row.kind,'인쇄 설정과 개체를 확인하세요.')].filter(Boolean).join(' · ')));
      form.append(control(uiLabel('목록으로'),()=>renderAt(index)));
      form.onsubmit=e=>e.preventDefault();
      return true;
    }
    const evaluation=tool==='grid'&&(a.id==='formulas.evaluate'||a.id==='formulas.evaluateFormula');
    if(!evaluation&&(!output||typeof output!=='object'))return false;
    const showQuery=evaluation||(tool==='cad'&&['area','dist','properties','layer'].includes(a.id))
      ||(tool==='word'&&['document.text','document.selection','document.paragraph','review.changes','review.comments','review.wordCount','references.notes'].includes(a.id))
      ||(tool==='grid'&&['data.validationList','sheet.read'].includes(a.id));
    if(!showQuery&&!/(?:^|\.)(inspect|info|list|summary|status|get|revision|metadata|history|stats|state|bounds|count)$/.test(a.id))return false;
    form.replaceChildren(element('h3',a.title));
    if(evaluation){
      const detail=a.id==='formulas.evaluateFormula';
      const value=detail?output?.result:output;
      form.append(element('p',uiLabel('결과 ')+formulaResult(value),'studio-metrics'));
      if(detail&&Array.isArray(output?.steps)){
        for(const step of output.steps.slice(0,80)){
          if(typeof step?.expression==='string')form.append(element('p',step.expression+' → '+formulaResult(step.value),'studio-metrics'));
        }
        if(output.steps.length>80)form.append(element('p',uiLabel('전체 단계는 상세 결과에서 확인하세요.')));
      }
    }else if(!output)return false;
    else if(a.id==='document.inspect'&&Array.isArray(output.bodies)){
      const show=(n:unknown)=>typeof n==='number'?n.toLocaleString('ko-KR',{maximumFractionDigits:3}):'—';
      for(const b of output.bodies){
        const bounds=b.bbox as {min:number[],max:number[]}|undefined;
        const size=bounds?.max.map((n,i)=>show(n-bounds.min[i])).join(' × ');
        form.append(element('strong',b.name||uiLabel('부품')),element('p',(size?size+' mm\n':'')+'부피 '+show(b.volume_mm3)+' mm³\n면적 '+show(b.area_mm2)+' mm²','studio-metrics'));
      }
      if(!output.bodies.length)form.append(element('p',uiLabel('아직 측정할 입체가 없습니다.')));
    }else{
      const paragraph=output.paragraph as {text?:unknown}|undefined;
      const lines=tool==='effect'&&a.id==='prop.get'?effectProperty(output)
        :a.id==='document.paragraph'&&typeof paragraph?.text==='string'
        ?[paragraph.text.replaceAll('\ufffc','')||uiLabel('빈 문단입니다.')]
        :a.id==='data.validationList'&&Array.isArray(output.items)?resultSummary(output.items)
        :a.id==='sheet.read'&&Array.isArray(output.values)
          ?output.values.slice(0,12).map(row=>Array.isArray(row)?row.slice(0,12).join('\t'):'')
          :resultSummary(output);
      for(const line of lines)form.append(element('p',line,'studio-metrics'));
    }
    const details=element('details'),pre=element('pre',JSON.stringify(output,null,2));
    details.append(element('summary',uiLabel('상세 결과')),pre);
    form.append(details,control(uiLabel('목록으로'),()=>renderAt(index)));
    form.onsubmit=e=>e.preventDefault();
    return true;
  }
  async function execute(a:Action,steps:Step[]){
    if(running||signal.aborted)return;
    const immediate=!popup.open;
    running=true;form.inert=true;
    footer.textContent=uiLabel('실행 중…');
    try{
      const ret=await run(steps,a.title);
      if(signal.aborted)return;
      preset.recent=[a.id,...preset.recent.filter(id=>id!==a.id)].slice(0,12);remember();
      let notice='';
      if(recordSteps){
        if(steps.some(s=>s.menu))notice=uiLabel('대화상자를 여는 명령은 기록에서 제외했습니다.');
        else if(steps.length+recordSteps.length>32)notice=uiLabel('기록 한도 32단계를 넘은 명령은 제외했습니다.');
        else recordSteps.push(...steps);
        recordBar();
      }
      const msg=[a.title,a.id==='sound.podcast'?uiLabel('트랙 3개'):summary(tool,a.id,ret.result),ret.done>1?ret.done+(language()==='en'?' steps completed':'단계 완료'):'',notice].filter(Boolean).join(' · ');
      const partial=tool==='cad'&&a.id==='chprop'&&Number((ret.result as {locked?:number}|null)?.locked)>0;
      report(msg,!!notice||partial);
      if(popup.open&&explainResult(a,ret)){footer.textContent=msg;return;}
      if(popup.open)popup.close();
      focus();
    }catch(e){
      const text=failure(e),original=e instanceof Error?e.message:String(e);
      report(text,true);footer.textContent=text;
      if(!immediate){
        const warning=q('.studio-error');
        if(warning){
          warning.textContent=text;
          if(original!==text){
            const details=element('details');
            details.append(element('summary',uiLabel('오류 원문')),element('pre',original));
            warning.append(details);
          }
          warning.scrollIntoView({block:'nearest'});
        }
      }
    }finally{running=false;form.inert=false;}
  }
  function activate(id:string){
    if(running||signal.aborted)return;
    const recipe=recipes[tool].find(r=>r.id===id);
    if(recipe&&!recipe.fields.length&&recipe.anchor!=='document.inspect'){
      void execute({id,title:recipeLabel(recipe.title),recipe,group:'',tags:'',enabled:true},recipe.steps({}));return;
    }
    const s=preset.sequences.find(s=>s.id===id);
    if(s){void execute({id,title:s.title,sequence:s,group:'',tags:'',enabled:true},s.steps);return;}
    void show(id);
  }
  function rebuild(){
    actions=buildActions(tool,rows,words,preset);
    const selected=filter.value;
    filter.replaceChildren();
    for(const [value,text]of [['quick','자주 쓰는 도구'],['favorites','즐겨찾기'],['recorded','내 작업 순서'],['all','모든 명령']])filter.add(new Option(uiLabel(text),value));
    for(const group of [...new Set(actions.map(a=>a.group))].sort((a,b)=>uiLabel(a).localeCompare(uiLabel(b),language())))filter.add(new Option(uiLabel(group),'group-'+group));
    if(selected&&[...filter.options].some(o=>o.value===selected))filter.value=selected;
    quickBar();
  }
  function favorite(id:string){
    const pos=preset.favorites.indexOf(id);
    if(pos!==-1)preset.favorites.splice(pos,1);
    else{
      if(preset.favorites.length>=28){footer.textContent=uiLabel('즐겨찾기는 28개까지 가능합니다.');return;}
      preset.favorites.unshift(id);
    }
    remember();quickBar();draw(id);
  }
  function stepList(steps:Step[],edit?:(result:Step[])=>void){
    const ol=element('ol','','studio-step-list');
    steps.forEach((s,i)=>{
      const li=element('li'),detail=element('details');
      detail.append(element('summary',title(s.id)),element('pre',JSON.stringify(s.params,null,2)));li.append(detail);
      if(edit){
        const up=control('↑',()=>{const n=steps.slice();n.splice(i-1,0,...n.splice(i,1));edit(n);});
        up.disabled=!i;up.title=uiLabel('앞으로 이동');
        const del=control('×',()=>edit(steps.filter((_,j)=>j!==i)));del.title=uiLabel('단계 빼기');li.append(up,del);
      }
      ol.append(li);
    });return ol;
  }
  function detail(a:Action){
    const star=control(preset.favorites.includes(a.id)?'★':'☆',()=>favorite(a.id),'studio-star');
    star.setAttribute('aria-label',preset.favorites.includes(a.id)?uiLabel('즐겨찾기 해제'):uiLabel('즐겨찾기 추가'));star.title=star.getAttribute('aria-label')!;
    const head=element('div','','studio-heading');head.append(element('h3',a.title),star);form.append(head);
    const c=a.cmd,r=a.recipe;
    const info=commandInfo(a);
    if(c)form.append(element('div',[uiLabel(a.group),a.shortcut].filter(Boolean).join(' · '),'studio-path'));
    if(r?.description)form.append(element('p',recipeLabel(r.description)));
    if(tool==='texture'&&a.id==='bake.run'){
      const mode=actions.find(item=>item.id==='ui.mode.bake'&&item.enabled&&item.cmd?.menuOnly);
      form.append(element('p',language()==='en'
        ?'The default command bakes the active texture set and pauses editing. In Bake Mode, you can choose sets and cancel while baking.'
        :'기본 명령은 현재 텍스처 세트만 처리하며 그동안 편집이 멈춥니다. 베이크 모드에서는 세트를 고르고 작업 중에 취소할 수 있습니다.'));
      if(mode)form.append(control(mode.title,()=>void execute(mode,stepsFor(mode,{},'menu'))));
    }
    if(a.sequence){
      form.append(stepList(a.sequence.steps));
      const remove=control(uiLabel('목록에서 삭제'),()=>{
        remove.textContent=uiLabel('삭제 확인');remove.onclick=()=>{
          preset.sequences=preset.sequences.filter(s=>s.id!==a.id);
          preset.favorites=preset.favorites.filter(s=>s!==a.id);
          remember();rebuild();draw();
        };
      });form.append(remove);
    }
    if(!a.enabled){
      form.append(element('p',explain(tool,a),'studio-disabled'));
      if(info)form.append(info);
      return;
    }
    const values=prefill??valuesOf(r?.fields||[]);
    const fields=element('div','','studio-fields');form.append(fields);
    for(const field of r?.fields||[])fields.append(fieldControl(field,values));
    const expert=element('details','','studio-params'),raw=element('textarea');
    let mode:'form'|'menu'|'json'='form';
    if(c&&!c.menuOnly&&c.enabled&&c.params&&!/^(\{\}|no parameters|→)/i.test(c.params)){
      expert.append(element('summary',uiLabel('세부 매개변수')));
      const schema=element('details','','studio-schema');
      schema.append(element('summary',uiLabel('입력 형식 보기')),element('pre',studioDescription(c.params)));
      expert.append(schema);
      raw.spellcheck=false;raw.setAttribute('aria-label',uiLabel('JSON 입력값'));raw.rows=5;raw.value='{}';
      if(r&&r.id===c.id)try{raw.value=JSON.stringify(r.steps(values)[0].params,null,2);}catch{/* let the form validate */}
      expert.append(raw);form.append(expert);raw.oninput=()=>{
        mode='json';fields.hidden=true;
        // Hidden required controls would otherwise intercept a valid JSON submission.
        for(const field of fields.querySelectorAll<HTMLInputElement>('input,select,textarea'))field.disabled=true;
      };
      expert.ontoggle=()=>{
        if(!expert.open&&(r||c.menuEnabled)){
          mode=r?'form':'menu';fields.hidden=false;
          for(const field of fields.querySelectorAll<HTMLInputElement>('input,select,textarea'))field.disabled=false;
        }
      };
      if(!r&&!c.menuEnabled){expert.open=true;mode='json';}
    }
    const warn=element('div','','studio-error');warn.setAttribute('role','alert');form.append(warn);
    const buttons=element('div','','studio-form-actions'),submit=element('button',uiLabel(a.sequence?'순서대로 실행':'실행'),'studio-primary');
    submit.type='submit';buttons.append(submit);
    if(!r&&c?.menuEnabled)mode='menu';
    if(c?.menuEnabled&&!c.menuOnly&&r)buttons.prepend(control(uiLabel('편집기 메뉴로 열기'),()=>void execute(a,stepsFor(a,{},'menu'))));
    if(a.sequence||r&&!r.anchor&&r.fields.length)buttons.prepend(element('small',a.sequence?a.sequence.steps.length+(language()==='en'?' steps':'단계'):''));
    form.append(buttons);
    if(info)form.append(info);
    form.onsubmit=e=>{
      e.preventDefault();
      try{void execute(a,stepsFor(a,values,mode,raw.value));}
      catch(e){warn.textContent=failure(e);}
    };
  }
  function confirmRecording(){
    if(!recordSteps)return;
    if(!popup.open)popup.showModal();
    form.replaceChildren();form.onsubmit=e=>e.preventDefault();
    const input=element('input');input.placeholder=uiLabel('작업 순서 이름');input.maxLength=60;input.required=true;
    input.setAttribute('aria-label',uiLabel('작업 순서 이름'));input.value=uiLabel('내 작업 ')+(preset.sequences.length+1);
    const body=element('div'),save=element('button',uiLabel('저장'),'studio-primary');
    const refresh=(steps:Step[])=>{
      recordSteps=steps;body.replaceChildren(steps.length?stepList(steps,refresh):element('p',uiLabel('먼저 명령 찾기나 도구 모음에서 필요한 명령을 실행하세요.')));
      save.disabled=!steps.length;recordBar();
    };
    refresh(recordSteps);
    const cancel=control(uiLabel('기록 버리기'),()=>{recordSteps=undefined;recordBar();popup.close();});
    form.append(element('h3',uiLabel('작업 순서 저장')),element('p',uiLabel('명령 찾기와 위쪽 도구 모음에서 실행한 내용만 기록합니다. 입력한 문구와 숫자도 이 기기에 저장됩니다.')),input,body,cancel,save);
    form.onsubmit=e=>{
      e.preventDefault();const name=input.value.trim();
      if(!name||!recordSteps?.length)return;
      if(preset.sequences.length>=48){footer.textContent=uiLabel('기존 순서를 정리한 뒤 저장하세요.');return;}
      const seq:Macro={id:'my-'+crypto.randomUUID(),title:name,steps:recordSteps};
      preset.sequences.unshift(seq);
      if(preset.favorites.length<28)preset.favorites.unshift(seq.id);
      if(!remember()){preset.sequences.shift();preset.favorites=preset.favorites.filter(id=>id!==seq.id);footer.textContent=uiLabel('저장 공간이 부족합니다.');return;}
      recordSteps=undefined;rebuild();popup.close();report(name+uiLabel(' 순서를 도구 모음에 저장했습니다.'));
    };
    input.focus();input.select();
  }
  function more(){
    const fragment=document.createDocumentFragment();
    for(const end=Math.min(matches.length,shown+80);shown<end;shown++){
      const i=shown,a=matches[i],item=element('button','','studio-hit');
      item.id='studio-hit-'+i;item.type='button';item.role='option';item.tabIndex=-1;item.dataset.command=a.id;
      item.classList.toggle('unavailable',!a.enabled);
      item.append(element('span',(preset.favorites.includes(a.id)?'★ ':'')+a.title),element('small',a.sequence?uiLabel('내 작업 순서'):a.shortcut||uiLabel(a.group)));
      item.title=[a.title,a.shortcut].filter(Boolean).join(' · ');
      item.onclick=()=>renderAt(i);
      item.ondblclick=()=>{if(a.enabled)form.requestSubmit();};
      fragment.append(item);
    }
    list.append(fragment);
  }
  list.onscroll=()=>{if(list.scrollHeight-list.scrollTop-list.clientHeight<60&&shown<matches.length)more();};
  function draw(selected?:string){
    if(filter.disabled)return;
    const scope=filter.value||'quick';
    const shortcut=shorthand(search.value,actions);
    const parsed=shortcut&&inSearchScope(shortcut.command,scope,new Set(preset.favorites))?shortcut:undefined;
    prefill=parsed?.values;
    matches=parsed?[parsed.command]:filterActions(actions,search.value,preset,scope);
    form.replaceChildren();form.onsubmit=e=>e.preventDefault();
    list.replaceChildren();shown=0;more();
    footer.textContent=matches.length.toLocaleString(language())+(language()==='en'
      ?' · ↑↓ Navigate · Enter Run · Esc Close':'개 · ↑↓ 이동 · Enter 실행 · Esc 닫기');
    if(!matches.length){
      search.removeAttribute('aria-activedescendant');
      const empty=filter.value==='favorites'?uiLabel('명령 옆의 별표로 도구 모음에 추가하세요.'):filter.value==='recorded'?uiLabel('작업 순서 기록을 누른 뒤 필요한 명령을 실행하세요.'):uiLabel('검색 결과가 없습니다. 다른 이름이나 짧은 단어로 찾아보세요.');
      list.append(element('p',empty,'studio-empty'));return;
    }
    renderAt(nextIndex(selected));
  }
  function nextIndex(selected?:string){return Math.max(0,matches.findIndex(a=>a.id===selected));}
  renderAt=position=>{
    if(!matches.length)return;
    list.children[index]?.setAttribute('aria-selected','false');
    index=Math.min(Math.max(position,0),matches.length-1);
    while(index>=shown)more();
    const btn=list.children[index] as HTMLButtonElement;
    btn.setAttribute('aria-selected','true');btn.scrollIntoView({block:'nearest'});
    search.setAttribute('aria-activedescendant',btn.id);
    form.replaceChildren();form.onsubmit=e=>e.preventDefault();
    detail(matches[index]);form.scrollTop=0;
  };
  function labels(){
    return loadWords??=fetch('/studio/ko/'+tool+'.json',{signal}).then(r=>{
      if(!r.ok)throw Error('labels');
      return r.json();
    }).then(data=>{words=data;}).catch(()=>{loadWords=undefined;});
  }
  function loadCatalog(){
    return Promise.all([api.catalog(),labels()]);
  }
  function refresh(target?:string){
    const request=++revision;
    // Text can still be typed while the current document answers. Neither the
    // old list nor the old form is a safe fallback in that interval.
    filter.disabled=true;
    actions=[];rows=[];matches=[];
    search.removeAttribute('aria-activedescendant');
    form.onsubmit=e=>e.preventDefault();
    list.replaceChildren(element('p',uiLabel('현재 작업에서 쓸 수 있는 명령을 확인하고 있습니다.'),'studio-empty'));
    form.replaceChildren();footer.textContent='';
    void loadCatalog().then(([all])=>{
      if(request!==revision||signal.aborted||!popup.open)return;
      rows=all;rebuild();filter.disabled=false;
      filter.value=target&&!recipes[tool].some(r=>r.id===target)?'all':'quick';
      if(target&&!search.value&&!actions.some(a=>a.id===target)){
        footer.textContent=uiLabel('0개 · Esc 닫기');
        list.replaceChildren(element('p',uiLabel('이 문서에서 사용할 수 없는 명령입니다. 다른 명령을 검색하세요.'),'studio-empty'));
        if(preset.favorites.includes(target)){
          list.append(control(uiLabel('즐겨찾기에서 삭제'),()=>{favorite(target);search.focus();}));
        }
        return;
      }
      draw(search.value?undefined:target);
      if(target&&!search.value&&matches[index]?.id===target){
        const field=form.querySelector<HTMLInputElement>('input:not([type=checkbox])');field?.focus();field?.select();
      }
    }).catch(e=>{
      if(signal.aborted||request!==revision)return;
      list.replaceChildren(element('p',failure(e),'studio-error'),control(uiLabel('다시 불러오기'),()=>refresh(target)));
    });
  }
  function show(target?:string){
    if(running||signal.aborted)return;
    if(popup.open){search.focus();search.select();return;}
    if(dialog.querySelector('dialog[open]'))return;
    search.value='';popup.showModal();search.focus();refresh(target);
  }
  filter.onchange=()=>{search.value='';draw();search.focus();};
  search.oninput=()=>draw();
  popup.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229||running)return;
    if(e.key==='Escape'&&search.value){e.preventDefault();search.value='';draw();search.focus();return;}
    if(!matches.length||(!(e.target===search||list.contains(e.target as Node))))return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();renderAt(index+(e.key==='ArrowDown'?1:-1));
    }else if(e.key==='Enter'){
      e.preventDefault();if(matches[index]?.enabled&&!e.repeat)form.requestSubmit();
    }else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='d'){
      e.preventDefault();favorite(matches[index].id);
    }
  };
  // A queued close event can arrive after the next shortcut reopens us.
  popup.onclose=()=>{if(!popup.open&&!signal.aborted){revision++;focus();}};
  q<HTMLButtonElement>('.dialog-title button').onclick=()=>popup.close();
  shortcut.onclick=()=>show();
  record.onclick=()=>{
    if(recordSteps)confirmRecording();
    else{recordSteps=[];recordBar();footer.textContent=uiLabel('도구 모음과 명령 찾기에서 실행한 명령을 기록합니다.');}
  };
  recording.onclick=confirmRecording;
  window.addEventListener('folio:language',()=>{
    localizeControls(q('.studio-search-row'));
    q('.dialog-title strong').textContent=toolHelp(tool).title+' · '+uiLabel('명령 찾기');
    recordBar();
    rebuild();
  },{signal});
  signal.addEventListener('abort',()=>{releaseNames();revision++;if(popup.open)popup.close();quick.replaceChildren();recording.hidden=true;},{once:true});
  quickBar();
  if(preset.favorites.slice(0,7).some(id=>!caption(id))){
    // Restore the quick bar without waiting for a document or opening the palette.
    void labels().then(()=>{if(!signal.aborted)quickBar();});
  }
  return {show,recording:()=>!!recordSteps?.length,
    async menuActions(){
      const [current]=await loadCatalog();
      return signal.aborted?[]:buildActions(tool,current,words,preset);
    },
    menuAction(a:Action){
      if(signal.aborted||!a.enabled||a.cmd?.restricted)return;
      if(a.recipe){activate(a.id);return;}
      if(a.cmd?.inMenu&&a.cmd.menuEnabled){void execute(a,stepsFor(a,{},'menu'));return;}
      // Use the existing form for parameters, confirmations and inspection
      // results. Both routes share the same validation and undo history.
      if(a.cmd?.enabled&&(!a.cmd.params||a.cmd.params==='{}'||a.cmd.params==='no parameters')
        &&!/(?:^|\.)(inspect|info|list|summary|status|get|revision|metadata|history|stats|state|bounds|count)$/.test(a.id)){
        void execute(a,stepsFor(a,{}));return;
      }
      show(a.id);
    }
  };
}

import { asNumber, cartesianAxes, chartFromRange, chartValues, isRound, legends, numberValue, projectedChart, sliceColor, types, validColor, vectorValues, type Chart, type DataRange } from './drawing-data';
import { anchorBox, escapeMarkup as esc, marked, positioned, projectedAnchor, type Drawing, type GridSizes, type Placement, type Sources } from './drawing-model';
import { chartSvg, pictureHtml } from './drawing-render';
import { sheetControlText, sheetLabel, type SheetLabel } from './sheet-labels';

type DialogOptions={
  item:Drawing; insert:boolean; grid:GridSizes; sources:Sources; edits:Parameters<typeof projectedChart>[1];
  apply:(item:Drawing)=>void; cancel:()=>void; chooseRange:(done:(data?:DataRange)=>void)=>void;
  focusSource?:boolean;
};
const check=(id:string,name:SheetLabel,value:boolean)=>'<label><input type="checkbox" name="'+id+'"'+(value?' checked':'')+'>'+sheetLabel(name)+'</label>';
const options=(map:Record<string,string>,v:string)=>Object.entries(map).map(([key,label])=>'<option value="'+esc(key)+'"'+(key===v?' selected':'')+'>'+esc(label)+'</option>').join('');
const choose=(id:string,name:SheetLabel,map:Record<string,string>,v:string)=>'<label>'+sheetLabel(name)+'<select name="'+id+'">'+options(map,v)+'</select></label>';
const input=(name:string,title:SheetLabel,value:string,max=255)=>'<label>'+sheetLabel(title)+'<input type="text" name="'+name+'" maxlength="'+max+'" value="'+esc(value)+'"></label>';
const numeric=(name:string,title:SheetLabel,val:number,min=0,max=16384)=>'<label>'+sheetLabel(title)+'<input type="number" name="'+name+'" value="'+Number(val.toFixed(2))+'" step="any" required min="'+min+'" max="'+Math.max(max,val)+'"></label>';
const action=(key:string,text:SheetLabel)=>'<button type="button" data-dialog-action="'+key+'">'+sheetLabel(text)+'</button>';
// Localize fixed menu captions only. Worksheet names are document data.
const choices=(map:Record<string,string>)=>Object.fromEntries(Object.entries(map).map(([id,name])=>[id,sheetControlText(name)]));
const placement={oneCell:'셀과 함께 이동',twoCell:'셀과 함께 이동 및 크기 조절',absolute:'위치와 크기 고정'};
function chartControls(chart:Chart,sources:Sources,item:Drawing){
  const data=chart.data;
  const sheets=Object.fromEntries(Array.from(sources,([id,s])=>[id,s.name]));
  const grouped=chart.group??'normal';
  const title=chartValues(chart,sources).title;
  return '<fieldset><legend>'+sheetLabel('차트')+'</legend>'+input('title','제목',title,512)+
    '<div class="od-flex">'+choose('type','종류',choices(chart.special?{keep:chart.special,...types}:types),chart.special?'keep':chart.kind)+
    choose('legend','범례',choices(legends),chart.legend)+'</div><div class="od-flex">'+
    choose('group','배치',choices({normal:'기본',stacked:'누적',percentStacked:'100% 누적'}),grouped)+check('labels','데이터 레이블',chart.labels)+'</div>'+
    '<div class="od-grid od-axes">'+input('xTitle','가로축',chart.xTitle??'')+input('yTitle','세로축',chart.yTitle??'')+'</div>'+
    '<div class="od-colors"></div></fieldset>'+
    '<fieldset><legend>'+sheetLabel('데이터')+'</legend>'+choose('sheet','시트',sheets,data?.sheetId??item.sheetId)+
    '<div class="od-flex od-range">'+input('range','범위',data?.address??'',32)+action('range','셀 선택')+'</div>'+
    '<div class="od-flex">'+choose('direction','계열',choices({columns:'열 기준',rows:'행 기준'}),data?.rows?'rows':'columns')+'</div>'+
    '<div class="od-flex">'+check('header','첫 행은 제목',data?.header??true)+check('categories','첫 열은 항목',data?.labels??true)+'</div></fieldset>';
}
function pictureControls(item:Extract<Drawing,{kind:'picture'}>){
  const pic=item.picture;
  return '<fieldset><legend>'+sheetLabel('그림')+'</legend><div class="od-flex">'+numeric('angle','회전 (°)',pic.angle,-3600,3600)+numeric('opacity','불투명도 (%)',pic.opacity,0,100)+'</div>'+
    '<div class="od-flex">'+check('flipH','좌우 뒤집기',pic.flipH)+check('flipV','상하 뒤집기',pic.flipV)+'</div></fieldset>'+
    '<fieldset><legend>'+sheetLabel('자르기 (%)')+'</legend><div class="od-grid">'+(['왼쪽','위쪽','오른쪽','아래쪽'] as const).map((s,i)=>numeric('crop'+i,s,pic.crop[i],Math.min(0,pic.crop[i]),99.99)).join('')+
    '</div><div class="od-flex">'+action('reset','원래 그림으로')+'</div></fieldset>'+
    '<fieldset><legend>'+sheetLabel('설명')+'</legend>'+input('description','대체 텍스트',item.description,1024)+'</fieldset>';
}
export function openDrawingDialog({item,grid,sources,edits,insert,apply,cancel,chooseRange,focusSource}:DialogOptions){
  const chart=item.kind==='chart'?projectedChart(item.chart,edits):undefined;
  const anchor=projectedAnchor(item,edits),box=anchorBox(anchor,grid);
  const initialTitle=chart&&chartValues(chart,sources).title;
  const dialog=document.createElement('dialog');
  dialog.className='od-dialog';
  const caption=sheetLabel(insert?'차트 삽입':chart?'차트 편집':'그림 편집');
  dialog.setAttribute('aria-label',caption);
  dialog.innerHTML='<form><div class="od-caption"><strong>'+caption+'</strong>'+action('cancel','닫기')+'</div>'+
    '<div class="od-body"><div class="od-fields">'+(item.kind==='picture'?pictureControls(item):chartControls(chart!,sources,item))+
    '</div><div class="od-fields od-secondary"><div class="od-preview"></div><fieldset><legend>'+sheetLabel('위치와 크기 (px)')+'</legend>'+
    '<div class="od-grid">'+numeric('width','너비',box.w,1)+numeric('height','높이',box.h,1)+
    numeric('x','가로 위치',box.x,Math.min(0,box.x),grid.x.at(grid.x.count))+numeric('y','세로 위치',box.y,Math.min(0,box.y),grid.y.at(grid.y.count))+
    '</div>'+check('locked','가로세로 비율 고정',item.locked)+choose('placement','배치',choices(placement),anchor.mode)+
    input('name','이름',item.name)+'</fieldset></div></div>'+
    '<div class="od-bottom"><output role="alert"></output><button type="submit" class="od-primary">' +sheetLabel(insert?'삽입':'적용')+'</button>'+action('cancel','취소')+'</div></form>';
  document.body.appendChild(dialog);
  const form=dialog.querySelector('form')!,warning=dialog.querySelector('output')!,preview=dialog.querySelector<HTMLElement>('.od-preview')!;
  const control=(key:string)=>form.elements.namedItem(key) as HTMLInputElement;
  const value=(key:string)=>control(key).value;
  const number=(key:string)=>Number(value(key));
  const checked=(key:string)=>control(key).checked;
  const touched=new Set<string>();
  let ratio=box.w/box.h,closed=false,picking=false;
  const colors=new Map<number,string>();
  const points=new Map<number,Map<number,string>>();
  if(chart&&!chart.data)control('range').placeholder=sheetLabel(insert?'예) A1:B5':'기존 계열 유지');
  function colorTools(model:Chart){
    const host=dialog.querySelector<HTMLElement>('.od-colors')!;
    const entries:{id:string;name:string;color:string}[]=[];
    if(isRound(model.kind)){
      chartValues(model,sources).series.slice(0,model.kind==='pie'?1:16).forEach((s,i)=>{
        for(const [j,category] of s.categories.entries()){
          const index=s.indices[j],color=sliceColor(model,s.style,index);
          const name=(model.series.length>1?(s.label||sheetLabel('계열')+' '+(i+1))+' · ':'')+String(category??j+1);
          entries.push({id:'point'+i+'_'+index,name,color});
          if(entries.length>=256)break;
        }
      });
    }else model.series.forEach((s,i)=>{
      const name=String(vectorValues(s.label,sources,1)[0]||sheetLabel('계열')+' '+(i+1));
      entries.push({id:'color'+i,name,color:validColor(colors.get(i)??s.color)??'#4472c4'});
    });
    const signature=JSON.stringify(entries.map(e=>[e.id,e.name]));
    if(host.dataset.series===signature)return;
    host.dataset.series=signature;
    host.innerHTML=entries.map(({id,name,color})=>
      '<label title="'+esc(name)+'"><input name="'+id+'" type="color" value="'+color+'"><span>'+esc(name)+'</span></label>'
    ).join('');
  }
  function changed(key:string){return touched.has(key);}
  function result():Drawing {
    const name=value('name').trim();
    if(!name)throw Error('이름을 입력하세요.');
    let next:Drawing=item;
    if(name!==item.name)next=marked({...next,name},'name');
    if(checked('locked')!==item.locked)next=marked({...next,locked:checked('locked')},'ratio');
    if(['width','height','x','y','placement'].some(changed)){
      next=positioned(next,{x:number('x'),y:number('y'),w:number('width'),h:number('height')},grid,edits.length,value('placement') as Placement);
    }
    if(next.kind==='picture'){
      if(value('description')!==item.description)next=marked({...next,description:value('description')},'name');
      if(['angle','opacity','flipH','flipV','crop0','crop1','crop2','crop3'].some(changed)){
        const l=number('crop0'),t=number('crop1'),r=number('crop2'),b=number('crop3');
        if(l+r>=100||t+b>=100)throw Error('자르고 남은 너비와 높이가 있어야 합니다.');
        next=marked({...next,picture:{...next.picture,crop:[l,t,r,b],angle:number('angle'),opacity:number('opacity'),flipH:checked('flipH'),flipV:checked('flipV')}},'picture');
      }
      return next;
    }
    const initial=chart!;
    // Retain original refs and point styles unless the data selection changes.
    const useRange=insert||['range','sheet','header','categories','direction'].some(changed);
    let model=next.chart;
    if(useRange){
      if(!value('range').trim())throw Error('데이터 범위를 선택하세요.');
      model=chartFromRange({sheetId:value('sheet'),address:value('range'),header:checked('header'),labels:checked('categories'),rows:value('direction')==='rows'},sources,edits.length,initial);
      if(initial.special&&value('type')==='keep'){
        if(model.series.length!==initial.series.length)throw Error('계열 개수를 바꾸려면 새 차트 종류를 선택하세요.');
        model.special=initial.special;
      }
      // A source change with the same number of series should keep the
      // workbook's own axes, trendlines, combination types and styling.
      next=marked(next,model.series.length===initial.series.length?'source':'plot');
    }
    if(value('title')!==initialTitle){
      model={...model,title:value('title'),titleRef:undefined};
      next=marked(next,'title');
    }
    if(value('legend')!==initial.legend){
      model={...model,legend:value('legend') as Chart['legend']};
      next=marked(next,'legend');
    }
    if(checked('labels')!==initial.labels){
      model={...model,labels:checked('labels')};
      next=marked(next,'labels');
    }
    const kind=value('type')==='keep'?initial.kind:value('type') as Chart['kind'];
    if(cartesianAxes(kind))for(const axis of ['xTitle','yTitle'] as const){
      if(value(axis)===(initial[axis]??''))continue;
      model={...model,[axis]:value(axis)};
      next=marked(next,axis);
    }
    const grouped=['bar','column','line','area'].includes(kind)&&value('group')!=='normal'?value('group') as Chart['group']:undefined;
    if((value('type')!=='keep'&&(kind!==initial.kind||initial.special))||changed('group')&&grouped!==initial.group){
      model={...model,kind,group:grouped,special:undefined,series:model.series.map(s=>({...s,kind:undefined}))};
      next=marked(next,'plot');
    }
    if(useRange||next.changes?.plot){
      if(kind==='pie'&&model.series.length>1)throw Error('원형 차트는 한 계열만 선택하세요. 여러 계열은 도넛을 선택하세요.');
      if(kind==='scatter'&&model.series.some(s=>vectorValues(asNumber(s.categories),sources).some(x=>x!=null&&numberValue(x)==null)))
        throw Error('분산형 차트의 가로축에는 숫자를 선택하세요.');
    }
    if(isRound(kind)&&points.size){
      model=projectedChart(model,edits);
      model={...model,series:model.series.map((s,i)=>{
        const edits=points.get(i);if(!edits)return s;
        const length=vectorValues(s.values,sources).length;
        const entries=[...edits].filter(([idx])=>idx<length);
        return {...s,points:{...s.points,...Object.fromEntries(entries)},pointsEdited:[...new Set([...(s.pointsEdited??[]),...entries.map(([idx])=>idx)])]};
      })};
      next=marked(next,'colors');
    }else if(!isRound(kind)&&colors.size){
      model={...model,series:model.series.map((s,i)=>{
        const color=colors.get(i);if(!color)return s;
        return {...s,color,colorEdited:true};
      })};
      next=marked(next,'colors');
    }
    if(!insert&&model===next.chart)return next;
    return {...next,chart:model};
  }
  function draw(){
    if(closed||picking)return;
    if(chart){
      const byRows=value('direction')==='rows';
      control('header').nextSibling!.textContent=sheetLabel(byRows?'첫 열은 제목':'첫 행은 제목');
      control('categories').nextSibling!.textContent=sheetLabel(byRows?'첫 행은 항목':'첫 열은 항목');
      control('group').disabled=!['column','bar','line','area'].includes(value('type'));
      dialog.querySelector<HTMLElement>('.od-axes')!.hidden=!cartesianAxes(value('type')==='keep'?chart.kind:value('type') as Chart['kind']);
    }
    try{
      const d=result(),w=number('width'),h=number('height');
      if(!(w>0&&h>0))throw Error('너비와 높이는 0보다 커야 합니다.');
      const scale=Math.min(280/w,165/h);
      const art=document.createElement('div');
      art.style.cssText='width:'+w*scale+'px;height:'+h*scale+'px;flex:none';
      if(d.kind==='chart'){
        const current=projectedChart(d.chart,edits);
        colorTools(current);
        art.innerHTML=chartSvg(current,sources,Math.min(520,w),Math.min(310,h));
      }else art.innerHTML=pictureHtml(d.picture,d.description);
      preview.replaceChildren(art);warning.textContent='';
    }catch(e){warning.textContent=sheetControlText((e as Error).message);preview.replaceChildren();}
  }
  function finish(){
    if(closed)return;
    closed=true;if(dialog.open)dialog.close();
    dialog.remove();
  }
  function abort(){if(!closed){finish();cancel();}}
  dialog.addEventListener('cancel',e=>{e.preventDefault();abort();});
  dialog.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();abort();}
  });
  dialog.addEventListener('pointerdown',e=>e.stopPropagation());
  dialog.addEventListener('click',e=>{
    const a=(e.target as Element).closest<HTMLElement>('[data-dialog-action]')?.dataset.dialogAction;
    if(a==='cancel')abort();
    if(a==='reset'){
      for(const key of ['crop0','crop1','crop2','crop3','angle','opacity','flipH','flipV']){
        touched.add(key);control(key).value=key==='opacity'?'100':'0';control(key).checked=false;
      }
      draw();
    }
    if(a==='range'){
      picking=true;dialog.close();
      chooseRange(data=>{
        if(closed)return;
        picking=false;
        if(data){
          control('sheet').value=data.sheetId;control('range').value=data.address;
          control('header').checked=data.header;control('categories').checked=data.labels;
          control('direction').value=data.rows?'rows':'columns';touched.add('range');
        }
        dialog.showModal();draw();
      });
    }
  });
  const update=(e:Event)=>{
    const el=e.target as HTMLInputElement;
    if(!el.name)return;
    touched.add(el.name);
    if(el.name==='locked')ratio=number('width')/number('height');
    if(checked('locked')&&Number.isFinite(ratio)&&ratio>0){
      if(el.name==='width')control('height').value=String(Number((number('width')/ratio).toFixed(2)));
      else if(el.name==='height')control('width').value=String(Number((number('height')*ratio).toFixed(2)));
    }
    if(el.name.startsWith('color'))colors.set(Number(el.name.slice(5)),el.value);
    if(el.name.startsWith('point')){
      const [s,i]=el.name.slice(5).split('_').map(Number);
      if(!points.has(s))points.set(s,new Map());
      points.get(s)!.set(i,el.value);
    }
    draw();
  };
  form.addEventListener('input',update);
  form.addEventListener('change',update);
  form.addEventListener('submit',e=>{
    e.preventDefault();
    try{const updated=result();apply(updated);finish();}
    catch(error){warning.textContent=sheetControlText((error as Error).message);}
  });
  dialog.showModal();
  draw();
  const first=control(chart?focusSource?'range':'title':'angle');
  first.focus();first.select();
  return finish;
}

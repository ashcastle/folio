// Shared report contract. Amounts are added in integer minor units so a
// corrected value has the same effect on the worksheet, memo and slides.
import {composeHangul} from '../../src/hangul-display';

export const themes={
  teal:{base:'12314A',accent:'007969',pale:'E3F3EF',compare:'8097AD',danger:'A33721'},
  blue:{base:'172E50',accent:'1959B4',pale:'E7F0FE',compare:'8CA1B9',danger:'A33721'},
  plum:{base:'352641',accent:'79407D',pale:'F6ECF6',compare:'958DA8',danger:'A33721'}
};
export const font='Malgun Gothic';
export const maxRows=60;
export const maxAmount=999999999;
export const outline=['구분','목표','실적'];
export const taskHeader=['실행 과제','담당','기한'];
export const check=(test,message)=>{if(!test)throw Error(message);};
const forbidden=/[\x00-\x1f\ufffe\uffff\uD800-\uDFFF]/u;
export function line(value,max,name){
  check(typeof value==='string'&&!forbidden.test(value),name+'에 줄바꿈이나 제어 문자를 넣을 수 없습니다.');
  const s=composeHangul(value.trim());
  check(s&&s.length<=max,name+'은 앞뒤 공백을 뺀 한 줄로 '+max+'자 이내로 입력하세요.');
  return s;
}
export const key=s=>s.trim().normalize('NFC').toLowerCase();
export function amount(value){
  if(typeof value==='string'){
    const raw=value.trim();
    check(/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(raw),'금액은 빈칸, 기호, 수식 없이 숫자로 입력하세요.');
    value=Number(raw.replace(/,/g,''));
  }
  // Accept binary rounding noise from a client calculation, never silently
  // round away a third decimal place in source data.
  const fixed=Math.round(value*100)/100;
  check(Number.isFinite(value)&&Math.abs(value)<=maxAmount&&Math.abs(fixed-value)<=2*Number.EPSILON*Math.abs(value),
    '각 수치는 절댓값 999,999,999 이하, 소수점 둘째 자리까지 입력하세요.');
  return fixed||0;
}
export function fromTable(table){
  check(table.headers.length===3,'열 제목을 포함해 구분, 목표, 실적 순서로 세 열을 지정하세요.');
  return {labels:table.headers,rows:table.rows.map(([label,target,actual])=>({label,target:amount(target),actual:amount(actual)}))};
}
export const integer=v=>Math.round(v*100);
export function calculated(label,target,actual){
  return {label,target,actual,gap:(integer(actual)-integer(target))/100,rate:target?integer(actual)/integer(target):null};
}
export const sum=rows=>calculated('합계',...['target','actual'].map(k=>rows.reduce((s,row)=>s+integer(row[k]),0)/100));
export const matrixRow=r=>[r.label,r.target,r.actual,r.gap,r.rate];
export const themeOf=m=>themes[m.theme];
export const headers=m=>[...m.labels,'차이','달성률'];
export const group=s=>s.replace(/\B(?=(\d{3})+(?!\d))/g,',');
export function number(value,places=0){
  const [n,d]=Math.abs(value).toFixed(places).split('.');
  return (value<0?'-':'')+group(n)+(d?'.'+d:'');
}
export const rate=value=>value==null?'—':number(Math.sign(value)*Math.round(Math.abs(value)*1000*(1+Number.EPSILON))/10,1)+'%';
export const signed=(n,places)=>(n>0?'+':'')+number(n,places);
export const formatted=(r,m)=>[r.label,number(r.target,m.places),number(r.actual,m.places),signed(r.gap,m.places),rate(r.rate)];
export const gapText=(r,m)=>r.target===0?'목표 0'+m.unit:r.gap===0?'목표와 일치':number(Math.abs(r.gap),m.places)+m.unit+(r.gap>0?' 초과':' 미달');
export function comparison(m){
  const [_,target,actual]=m.labels;
  const last=target.charCodeAt(target.length-1)-0xac00;
  const join=last>=0&&last<11172?(last%28?'과 ':'와 '):' · ';
  return target+join+actual+' 비교';
}
export const headline=m=>m.total.rate==null?'목표 합계가 0이어서 달성률을 계산하지 않았습니다.':
  '전체 달성률은 '+rate(m.total.rate)+'입니다. '+(m.total.gap===0?'목표와 실적이 같습니다.':
  '목표보다 '+number(Math.abs(m.total.gap),m.places)+m.unit+(m.total.gap>0?' 많습니다.':' 적습니다.'));
export const actionRows=m=>[taskHeader,...m.actions.map(t=>[t.task,t.owner,t.due])];
export const sourceText=m=>m.source?'자료  '+m.source:'';
export const unitText=m=>'단위  '+m.unit;
export const batchSize=8;
export function chunks(m){
  // Distribute the last few records evenly instead of a one-row last page.
  const n=Math.ceil(m.rows.length/batchSize),k=Math.ceil(m.rows.length/n);
  return Array.from({length:n},(_,i)=>m.rows.slice(i*k,(i+1)*k));
}
export function insight(m,rows){
  const focus=rows.reduce((a,b)=>Math.abs(a.gap)>=Math.abs(b.gap)?a:b);
  if(!focus.target)return focus.label+' · '+m.labels[2]+' '+number(focus.actual,m.places)+m.unit;
  if(!focus.gap)return '모든 항목이 목표와 일치합니다';
  return focus.label+' · '+gapText(focus,m);
}
export function model(input){
  const {rows,labels=outline,actions=[],theme='teal'}=input;
  check(rows?.length>=1&&rows.length<=maxRows,'데이터는 1~'+maxRows+'행으로 지정하세요.');
  const chart=input.chart??(rows.some(r=>typeof r.label==='string'&&composeHangul(r.label.trim()).length>10)?'bar':'column');
  check(actions.length<=3,'실행 과제는 최대 세 개까지 입력하세요.');
  check(Object.prototype.hasOwnProperty.call(themes,theme)&&['column','bar','line'].includes(chart),'보고서의 서식과 차트 유형을 확인하세요.');
  const result={
    title:line(input.title,38,'제목'),period:line(input.period,32,'기간'),unit:line(input.unit,10,'단위'),
    comment:input.comment?line(input.comment,84,'설명'):'',source:input.source?line(input.source,56,'자료 출처'):'',
    labels:labels.map(v=>line(v,8,'열 제목')),theme,chart,places:0,
    actions:actions.map(t=>({task:line(t.task,32,'실행 과제'),owner:line(t.owner,10,'담당'),due:line(t.due,12,'기한')}))
  };
  check(labels.length===3&&new Set(headers(result).map(key)).size===5,'열 제목 세 개를 서로 다르게 지정하세요. 차이와 달성률은 계산 열입니다.');
  const seen=new Set();
  result.rows=rows.map(r=>{
    const label=line(r.label,18,'항목 이름'),k=key(label);
    check(!seen.has(k)&&k!=='합계','항목 이름이 겹치거나 합계 행이 들어 있습니다. 원자료만 지정하세요.');
    seen.add(k);
    const target=amount(r.target),actual=amount(r.actual);
    check(target>=0,'목표에 음수를 사용할 수 없습니다.');
    for(const n of [actual,target])result.places=Math.max(result.places,integer(n)%10?2:integer(n)%100?1:0);
    return calculated(label,target,actual);
  });
  result.total=sum(result.rows);
  return result;
}
export function revise(before,args){
  const updated={...before};
  for(const name of ['title','period','unit','source','comment','labels','chart','theme','actions']){
    if(args[name]!==undefined)updated[name]=args[name];
  }
  const edits=new Map();
  for(const {label,...patch} of args.changes??[]){
    const k=key(label);
    check(!edits.has(k),'같은 항목을 여러 번 수정할 수 없습니다.');
    check(['target','actual','newLabel'].some(p=>patch[p]!==undefined),'수정할 목표, 실적, 새 이름 중 한 가지를 입력하세요.');
    edits.set(k,patch);
  }
  for(const {label,...patch} of args.removeRows??[]){
    const k=key(label);
    check(!edits.has(k),'제외할 항목을 여러 번 지정하거나 동시에 수정할 수 없습니다.');
    edits.set(k,{...patch,remove:true});
  }
  updated.rows=[];
  for(const r of before.rows){
    const k=key(r.label),e=edits.get(k);
    if(!e){updated.rows.push(r);continue;}
    edits.delete(k);
    for(const [field,expected] of [['target',e.expectedTarget],['actual',e.expectedActual]]){
      check(expected===undefined||amount(expected)===r[field],r.label+'의 기존 값이 예상과 달라 저장하지 않았습니다.');
    }
    if(!e.remove)updated.rows.push({label:e.newLabel??r.label,target:e.target??r.target,actual:e.actual??r.actual});
  }
  check(edits.size===0,'수정할 항목이 원본에 없습니다. officer_read로 항목 이름을 확인하세요.');
  updated.rows.push(...(args.addRows??[]));
  const result=model(updated);
  if(args.order){
    const byName=new Map(result.rows.map(r=>[key(r.label),r]));
    const order=args.order.map(key);
    check(order.length===byName.size&&new Set(order).size===byName.size&&order.every(k=>byName.has(k)),
      '수정이 끝난 뒤의 모든 항목 이름을 한 번씩 지정하세요.');
    result.rows=order.map(k=>byName.get(k));
  }
  return result;
}

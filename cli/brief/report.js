import {openPackage,matches,rosterSheet,selectSheet,sheetTexts} from '../package.js';
import {parseTable,tableOf} from '../../src/studio/table';
import {contentObjects} from '../office-objects.js';
import {amount,batchSize,check,fromTable,model,revise} from './model.js';
import {layout,marker,pack} from './opc.js';
import {positions,spreadsheet} from './workbook.js';
import {documentParts} from './word.js';
import {slides} from './slides.js';

const builders={xlsx:spreadsheet,docx:documentParts,pptx:slides};
const protect='문서가 보고서 양식과 다릅니다. 원본의 추가 내용과 서식을 보호하기 위해 중단했습니다.';
const same=(a,b)=>a===b||!!a&&!!b&&a.length===b.length&&a.every((n,i)=>n===b[i]);

// Read back the visible data, not a saved JSON command. All calculated fields
// and any embedded Office workbooks must agree before we allow a revision.
function fromSheet(parts,{count,tasks}){
  const tab=selectSheet(parts,'실적'),cells=new Map();
  sheetTexts(parts,[tab],(a,v)=>cells.set(a,v));
  const get=a=>cells.get(a)??'';
  const k=positions(count);
  return {title:get('B2'),period:get('B3'),unit:get('F3'),comment:get('B4'),source:get('C'+k.source),
    labels:['B6','C6','D6'].map(get),
    rows:Array.from({length:count},(_,i)=>({label:get('B'+(i+7)),target:amount(get('C'+(i+7))),actual:amount(get('D'+(i+7)))})),
    actions:Array.from({length:tasks},(_,i)=>({task:get('B'+(k.tasks+1+i)),owner:get('E'+(k.tasks+1+i)),due:get('F'+(k.tasks+1+i))}))};
}
function fromDocument(parts,ext,{count,tasks}){
  const {fields,tables}=contentObjects(parts,ext);
  const text=k=>fields.get('Officer'+k)??'';
  const result=tables.filter(t=>/^OfficerResults\d+$/.test(t.name));
  const rows=[],actions=[];
  check(result.length===Math.ceil(count/batchSize),protect);
  for(const [i,t] of result.entries()){
    for(const [label,target,actual] of t.rows.slice(1,i===result.length-1?-1:undefined))rows.push({label,target:amount(target),actual:amount(actual)});
  }
  const plan=tables.find(t=>t.name==='OfficerTasks');
  if(plan)for(const [task,owner,due] of plan.rows.slice(1))actions.push({task,owner,due});
  check(rows.length===count&&actions.length===tasks,protect);
  return {title:text('Title'),period:text('Period'),comment:text('Comment'),source:text('Source').replace(/^자료  /,''),
    unit:text('Unit').replace(/^단위  /,'').replace(/    \d+ \/ \d+$/,''),
    labels:result[0].rows[0].slice(0,3),rows,actions};
}
export function readBrief(parts,ext){
  const spec=layout(parts);
  if(!spec)return null;
  const m=model({...spec,...(ext==='xlsx'?fromSheet(parts,spec):fromDocument(parts,ext,spec))});
  const expected=builders[ext](m,parts);
  // Unrecognized XML, an independently changed chart, an extra sheet or
  // a comment must never disappear silently when regenerating a document.
  check(Object.keys(expected).length===Object.keys(parts).length&&
    Object.keys(expected).every(k=>same(expected[k],parts[k])),protect);
  return m;
}
export function briefInfo(parts,ext){
  if(!parts[marker]||!layout(parts))return {};
  try{
    const m=readBrief(parts,ext);
    return {brief:{...stats(m),editable:true}};
  }catch{return {brief:{editable:false,reason:protect}};}
}
const stats=m=>({rows:m.rows.length,chart:m.chart,theme:m.theme,unit:m.unit,
  target:m.total.target,actual:m.total.actual,gap:m.total.gap,rate:m.total.rate});
function saveModel(m,ext,original){
  const parts=builders[ext](m,original);
  // Retain unchanged native parts verbatim. A re-open is also a check that
  // fields, table lengths, embedded data and number formats round-trip.
  if(original)for(const [k,bytes] of Object.entries(original))if(same(bytes,parts[k]))parts[k]=bytes;
  const bytes=pack(parts);
  const checkParts=openPackage(bytes,ext);
  const result=readBrief(checkParts,ext);
  check(result&&JSON.stringify(m)===JSON.stringify(result),'저장한 표와 입력한 수치가 일치하지 않습니다.');
  const filenames=Object.keys(parts);
  const charts=filenames.filter(k=>/\/charts\/chart\d+\.xml$/.test(k)).length;
  const slides=filenames.filter(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).length;
  return {bytes,...stats(m),charts,...(slides?{slides}:{}),...(ext==='xlsx'?{sheet:'실적',dataRange:'B6:D'+(6+m.rows.length)}:{})};
}
export function createBrief(args,ext,tableExt){
  const {table,rows,range,sheet}=args;
  check(!!table!==!!rows,'rows 또는 table 중 한 가지만 지정하세요.');
  check(tableExt==='xlsx'||range===undefined&&sheet===undefined,'sheet와 range는 XLSX 명단에서만 지정하세요.');
  let source={rows};
  if(table){
    const bytes=_read(table);
    if(tableExt==='xlsx')source=fromTable(tableOf(rosterSheet(openPackage(bytes,'xlsx'),sheet,range)));
    else{
      const {data,warning}=parseTable(bytes,tableExt==='tsv');
      check(!warning,'원본 표의 인코딩 또는 구분자를 확인하세요. '+warning);
      source=fromTable(data);
    }
  }
  return saveModel(model({...args,...source,labels:args.labels??source.labels}),ext);
}
export function reviseBrief(args,from,to){
  const parts=openPackage(_read(args.path),from),before=readBrief(parts,from);
  check(before,'officer_brief로 만든 보고서만 연동 수정할 수 있습니다.');
  const after=revise(before,args);
  check(from!==to||JSON.stringify(before)!==JSON.stringify(after),'변경된 내용이 없습니다.');
  return {...saveModel(after,to,from===to?parts:null),previous:stats(before)};
}
// Change a source field once, even when it is repeated in slide headers or
// the category labels of multiple chart series. Numeric edits use revise.
export function replaceReport(parts,ext,change){
  if(!parts[marker])return null;
  const m=readBrief(parts,ext);
  if(!m)return null;
  let count=0;
  function replace(text){
    let result='',pos=0;
    for(const {index,find,replace} of matches(text,change)){
      result+=text.slice(pos,index)+replace;
      pos=index+find.length;
      count++;
    }
    return result+text.slice(pos);
  }
  const args={...m,rows:m.rows.map(r=>({...r,label:replace(r.label)})),labels:m.labels.map(replace),
    actions:m.actions.map(t=>({task:replace(t.task),owner:replace(t.owner),due:replace(t.due)}))};
  for(const k of ['title','period','unit','comment','source'])args[k]=replace(m[k]);
  check(count,'보고서의 원문 항목에 해당 문구가 없습니다. 수치는 officer_revise로 수정하세요.');
  return {...saveModel(model(args),ext,parts),count};
}
export function updateReportSheet(parts,plan){
  if(!parts[marker])return null;
  const m=readBrief(parts,'xlsx');
  if(!m)return null;
  const next=m.rows.map(r=>({...r}));
  for(const b of plan.blocks){
    check(b.first>=7&&b.last<=m.rows.length+6&&b.left>=2&&b.right<=4,
      '보고서 시트는 B7:D'+(m.rows.length+6)+' 원자료만 입력할 수 있습니다. 제목, 서식 등은 officer_revise를 쓰세요.');
    for(const [i,values] of b.values.entries())for(const [j,v] of values.entries()){
      const k=['label','target','actual'][b.left+j-2];
      check(typeof v===(k==='label'?'string':'number'),'항목은 문자, 목표와 실적은 숫자로 지정하세요.');
      next[b.first+i-7][k]=v;
    }
  }
  return saveModel(model({...m,rows:next}),'xlsx',parts);
}

// Native Word and PowerPoint tables have one header per page. Map visible
// rows back to the report once, then synchronize any dependent objects.
export function updateReportCells(parts,ext,m,tables,cells){
  const seen=new Set();
  const data=m.rows.map(r=>({...r})),actions=m.actions.map(t=>({...t}));
  for(const c of cells){
    const index=c.table-1;
    const task=tables[index].name==='OfficerTasks';
    const k=(task?['task','owner','due']:['label','target','actual'])[c.column-1];
    const row=c.row-2+(task?0:tables.slice(0,index).reduce((n,t)=>n+t.rows.length-1,0));
    const record=(task?actions:data)[row],id=k+'/'+row;
    check(k&&record&&!seen.has(id)&&c.row>1,'열 제목, 합계, 차이와 달성률은 원자료에서 계산합니다. 다른 셀을 선택하세요.');
    seen.add(id);
    record[k]=!task&&k!=='label'?amount(c.value):c.value;
  }
  return {...saveModel(model({...m,rows:data,actions}),ext,parts),cells:cells.length};
}

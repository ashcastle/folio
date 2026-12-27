// Refresh only direct ranges on internal worksheets. Formulas, chart
// formatting, axes and the rest of each drawing stay byte-for-byte intact.
import {strToU8} from 'fflate';
import {coordinates,parse,readXML,sheetTexts} from './package.js';
import {cache} from './brief/chart.js';

function direct(formula,book){
  const hit=/^=?(?:'((?:[^']|'')+)'|([^!'[\]]+))!(\$?[a-z]{1,3}\$?\d+)(?::(\$?[a-z]{1,3}\$?\d+))?$/i.exec(formula.trim());
  if(!hit)return null;
  const title=(hit[1]||hit[2]).replaceAll("''","'").toLowerCase();
  const tab=book.items.find(t=>t.title.toLowerCase()===title);
  if(!tab||/[\[\]]/.test(title))return null;
  const start=coordinates(hit[3]),end=coordinates(hit[4]??hit[3]);
  if(start.row>end.row||start.col>end.col||start.row!==end.row&&start.col!==end.col)return null;
  return {tab,start,end};
}
function scan(xml){
  const stack=[],refs=[];
  let active,pivot=false,unsupported=false;
  parse(xml,{
    open(t,a,pos,self,name){
      const node={t,self,start:xml.lastIndexOf('<',pos-1),after:pos,name};
      const parent=stack[stack.length-1];
      stack.push(node);
      if(t==='pivotSource')pivot=true;
      if(t==='multiLvlStrRef')unsupported=true;
      if(t==='numRef'||t==='strRef'){
        if(active)throw Error('차트 참조가 중첩되어 있습니다.');
        active={node,type:t.slice(0,3),formula:'',format:'',prefix:name.slice(0,-t.length)};
      }else if(active){
        if(t==='f'&&parent===active.node)active.f=node;
        if(t===active.type+'Cache'&&parent===active.node)active.body=node;
        if(t==='formatCode'&&parent===active.body)active.fmt=node;
        if(parent===active.body&&!['pt','ptCount','formatCode'].includes(t))active.skip=true;
      }
    },
    text(s){
      if(!active)return;
      const last=stack[stack.length-1];
      if(last===active.f)active.formula+=s;
      if(last===active.fmt)active.format+=s;
    },
    close(_,end){
      const node=stack.pop();
      node.end=end;
      if(node===active?.node){refs.push(active);active=null;}
    }
  });
  return {refs,pivot,unsupported};
}
function patch(xml,refs,lookup){
  const edits=[];
  for(const r of refs){
    const values=lookup(r);
    if(!values)continue;
    const name=r.prefix+r.type+'Cache';
    const body='<'+name+'>'+cache(values,r.prefix,r.type,r.format||'General')+'</'+name+'>';
    const start=r.body?.start??r.f.end,end=r.body?.end??r.f.end;
    if(xml.slice(start,end)!==body)edits.push({start,end,body});
  }
  if(!edits.length)return null;
  const items=[];
  let pos=0;
  for(const {start,end,body} of edits){
    if(start<pos)throw Error('차트 참조가 겹칩니다.');
    items.push(xml.slice(pos,start),body);pos=end;
  }
  items.push(xml.slice(pos));
  const next=items.join('');
  parse(next,{});
  return strToU8(next);
}
export function refreshCharts(parts,{book,blocks},formulas,columnLabel){
  let pending=false,chartsUpdated=0,budget=30000,chars=2000000;
  const grids=new Map();
  function lookup(r){
    const range=direct(r.formula,book);
    if(!r.f||!range||r.skip){pending=true;return;}
    const {tab,start,end}=range;
    const touched=blocks.some(b=>tab.name===b.tab.name&&b.first<=end.row&&start.row<=b.last&&b.left<=end.col&&start.col<=b.right);
    if(!touched&&!formulas.has(tab.name))return;
    const n=end.col-start.col+end.row-start.row+1;
    if((budget-=n)<0){pending=true;return;}
    if(!grids.has(tab.name)){
      const map=new Map();
      sheetTexts(parts,[tab],(addr,v,formula,type)=>map.set(addr,{v,type,formula}));
      grids.set(tab.name,map);
    }
    const grid=grids.get(tab.name),values=[];
    let derived=false;
    for(let i=0;i<n;i++){
      const col=start.col+(end.col===start.col?0:i),row=start.row+(end.row===start.row?0:i);
      const item=grid.get(columnLabel(col)+row);
      if(item?.formula)derived=true;
      const v=item?.v;
      if(v==null||v===''){values.push(null);continue;}
      if((chars-=v.length)<0||item.type==='e'||(r.type==='num'&&(!Number.isFinite(Number(v))||!['n',undefined].includes(item.type)))){
        pending=true;return;
      }
      values.push(v);
    }
    return touched||derived?values:null;
  }
  const names=Object.keys(parts);
  const pivot=names.some(k=>/^xl\/pivotTables\/pivotTable\d+\.xml$/.test(k));
  for(const k of names.filter(n=>/^xl\/charts\/chart\d+\.xml$/.test(n))){
    try{
      const xml=readXML(parts[k]);
      const info=scan(xml);
      if(info.unsupported||info.pivot)pending=true;
      if(info.pivot)continue;
      const next=patch(xml,info.refs,lookup);
      if(next){parts[k]=next;chartsUpdated++;}
    }catch{pending=true;}
  }
  const warnings=[];
  if(pivot)warnings.push('원본 피벗의 배치와 캐시를 보존했습니다. 피벗 집계와 피벗 차트는 Excel에서 새로 고침하세요.');
  if(pending&&!pivot)warnings.push('일부 차트의 참조를 직접 계산할 수 없어 기존 데이터를 유지했습니다. Excel에서 확인하세요.');
  return {chartsUpdated,warnings};
}

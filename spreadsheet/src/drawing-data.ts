import * as XLSX from 'xlsx';
import type { ICellData } from '@univerjs/core';
import { SheetEdits, readRange, type AxisEdit } from './xlsx-coordinates';
import type { Sources, SheetSource } from './drawing-model';

export const palette=['#4472C4','#ED7D31','#70AD47','#A05A9C','#5B9BD5','#FFC000','#255E91','#B14542','#308C86','#495579'];
export const types={column:'세로 막대',bar:'가로 막대',line:'꺾은선',area:'영역',pie:'원형',doughnut:'도넛',scatter:'분산형',radar:'방사형'};
export type ChartType=keyof typeof types;
export const legends={none:'숨기기',b:'아래쪽',r:'오른쪽',t:'위쪽',l:'왼쪽'};
export type Legend=keyof typeof legends;
export type V=string|number|null;
export type Vector={
  ref?:{sheetId:string;range:XLSX.Range}; formula?:string;
  cached?:V[]; numeric?:boolean; pattern?:string;
};
export type Series={label:Vector;categories:Vector;values:Vector;color:string;points?:Record<number,string>;kind?:ChartType;colorEdited?:boolean;pointsEdited?:number[]};
export type DataRange={sheetId:string;address:string;header:boolean;labels:boolean;rows:boolean};
export type Chart={
  title:string; titleRef?:Vector; kind:ChartType; legend:Legend; labels:boolean; series:Series[];
  group?:'stacked'|'percentStacked'; visibleOnly?:boolean; at:number; data?:DataRange;
  special?:string; palette?:string[];
  xTitle?:string;yTitle?:string;
};
export type ChartValues={title:string;series:{label:string;categories:V[];values:(number|null)[];indices:number[];style:Series}[]};
export const validColor=(value?:string)=>value&&/^#[0-9a-f]{6}$/i.test(value)?value:undefined;
export const numberValue=(v:V)=>v===null||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
export const isRound=(kind:ChartType)=>kind==='pie'||kind==='doughnut';
export function sliceColor(chart:Chart,series:Series,index:number){
  return validColor(series.points?.[index])??(index===0?validColor(series.color):validColor(chart.palette?.[index%(chart.palette.length||1)]))??palette[index%palette.length];
}
export const cartesianAxes=(kind:ChartType)=>!isRound(kind)&&kind!=='radar';
export const asNumber=(v:Vector)=>v.numeric?v:{...v,numeric:true};
export const cellValue=(cell?:ICellData):V=>{
  const value=cell?.p?.body?.dataStream?.replace(/\r?\n$/,'')??cell?.v;
  return value==null?null:typeof value==='number'?value:String(value);
};
export const vectorSize=({s,e}:XLSX.Range)=>(e.r-s.r+1)*(e.c-s.c+1);
export const vectorCell=({s,e}:XLSX.Range,i:number)=>({r:s.r+Math.floor(i/(e.c-s.c+1)),c:s.c+i%(e.c-s.c+1)});
const reference=(sheetId:string,range:XLSX.Range,numeric=false):Vector=>({ref:{sheetId,range},numeric});
export function absoluteRef(vector:Vector,sources:Sources) {
  if(!vector.ref)return vector.formula;
  const {sheetId,range:{s,e}}=vector.ref,sheet=sources.get(sheetId);
  if(!sheet)return;
  const cell=(pos:XLSX.CellAddress)=>'$'+XLSX.utils.encode_col(pos.c)+'$'+(pos.r+1);
  return "'"+sheet.name.replaceAll("'","''")+"'!"+cell(s)+(s.r!==e.r||s.c!==e.c?':'+cell(e):'');
}

export function vectorValues(v:Vector,sources:Sources,max=5000,includeHidden=true):V[]{
  if(!v.ref)return v.cached?.slice(0,max)??[];
  const sheet=sources.get(v.ref.sheetId);
  if(!sheet)return [];
  const range=v.ref.range,count=Math.min(vectorSize(range),max);
  const values:V[]=[];
  for(let i=0;i<count;i++){
    const {r,c}=vectorCell(range,i);
    if(!includeHidden&&sheet.hidden(r,c)){values.push(null);continue;}
    const cell=sheet.cell(r,c);
    let value=cellValue(cell);
    if(cell?.f && (value===null||/^#/.test(String(value))) && v.cached?.[i]!=null)value=v.cached[i];
    if(typeof value==='number'&&!v.numeric){
      const pattern=v.pattern??sheet.pattern?.(r,c);
      if(pattern&&pattern!=='General')try{value=XLSX.SSF.format(pattern,value,{date1904:sheet.date1904});}catch{/* retain the cell value */}
    }
    values.push(value);
  }
  return values;
}

export function chartValues(chart:Chart,sources:Sources,printing=false):ChartValues {
  const title=chart.titleRef?String(vectorValues(chart.titleRef,sources,1,!printing)[0]??''):chart.title;
  const visible=printing||chart.visibleOnly!==false;
  const series=chart.series.slice(0,64).map(style=>{
    const label=String(vectorValues(style.label,sources,1,!printing)[0]??'');
    const x=vectorValues((style.kind??chart.kind)==='scatter'?asNumber(style.categories):style.categories,sources),y=vectorValues(style.values,sources);
    const categories:V[]=[],values:(number|null)[]=[],indices:number[]=[];
    const hidden=(vec:Vector,i:number)=>{
      if(!vec.ref)return false;
      const {r,c}=vectorCell(vec.ref.range,i);
      return sources.get(vec.ref.sheetId)?.hidden(r,c);
    };
    for(let i=0;i<y.length;i++){
      if(visible&&(hidden(style.categories,i)||hidden(style.values,i)))continue;
      indices.push(i);categories.push(x[i]??String(i+1));values.push(numberValue(y[i]));
    }
    return {label,categories,values,indices,style};
  });
  return {title,series};
}

// A manual chart data edit refers to cells as they are *now*. Only replay
// structural edits that happened after the last choice of data range.
export function projectedChart(chart:Chart,edits:AxisEdit[]):Chart {
  if(chart.at>=edits.length)return chart;
  const grids=new Map<string,SheetEdits>();
  const grid=(id:string)=>{
    if(!grids.has(id))grids.set(id,new SheetEdits(id,'',edits.slice(chart.at).filter(e=>e.sheetId===id)));
    return grids.get(id)!;
  };
  const map=(v:Vector):Vector=>{
    if(!v.ref)return v;
    const g=grid(v.ref.sheetId);
    if(!g.changed)return v;
    const range=g.range(v.ref.range);
    if(!range)return {numeric:v.numeric};
    return {...v,ref:{sheetId:g.id,range},cached:undefined};
  };
  const series=chart.series.map(s=>{
    let points=s.points,pointsEdited=s.pointsEdited;
    const old=s.values.ref,values=map(s.values);
    if(points&&old&&grid(old.sheetId).changed){
      points={};pointsEdited=[];
      const range=values.ref?.range;
      if(range)for(const [i,color] of Object.entries(s.points!)){
        const pos=grid(old.sheetId).cell(vectorCell(old.range,+i));
        if(pos&&pos.r>=range.s.r&&pos.r<=range.e.r&&pos.c>=range.s.c&&pos.c<=range.e.c){
          const key=(pos.r-range.s.r)*(range.e.c-range.s.c+1)+pos.c-range.s.c;
          points[key]=color;
          if(s.pointsEdited?.includes(+i))pointsEdited.push(key);
        }
      }
    }
    return {...s,values,points,pointsEdited,label:map(s.label),categories:map(s.categories)};
  });
  const next:Chart={...chart,series,titleRef:chart.titleRef&&map(chart.titleRef),at:edits.length};
  next.data=inferRange(series);
  return next;
}

// Offer an editable rectangle only if it round-trips every linked series.
// Irregular and mixed-source charts keep their individual references.
export function inferRange(series:Series[]):DataRange|undefined{
  const v=series[0]?.values.ref;
  if(!v)return;
  const {s,e}=v.range,header=!!series[0].label.ref,labels=!!series[0].categories.ref;
  if(s.r!==e.r&&s.c!==e.c)return;
  if(!header&&series.some((s,i)=>s.label.formula||s.label.cached?.length&&
    (s.label.cached.length!==1||s.label.cached[0]!=='계열 '+(i+1))))return;
  if(!labels&&series.some(i=>i.categories.formula||i.categories.cached?.length))return;
  for(const rows of [false,true]){
    const start={r:s.r-Number(rows?labels:header),c:s.c-Number(rows?header:labels)};
    if(start.r<0||start.c<0)continue;
    const end={r:e.r+(rows?series.length-1:0),c:e.c+(rows?0:series.length-1)};
    const data={sheetId:v.sheetId,address:XLSX.utils.encode_range({s:start,e:end}),header,labels,rows};
    const expected=buildSeries(data,{s:start,e:end});
    if(expected.length===series.length && expected.every((item,i)=>(['label','values','categories'] as const).every(k=>{
      const a=item[k].ref,b=series[i][k].ref;
      return !a&&!b || a&&b&&a.sheetId===b.sheetId&&XLSX.utils.encode_range(a.range)===XLSX.utils.encode_range(b.range);
    })))return data;
  }
}

function buildSeries(data:DataRange,range:XLSX.Range):Series[]{
  const {sheetId,rows,header,labels}=data,{s,e}=range;
  const first=(rows?s.r:s.c)+Number(labels),last=rows?e.r:e.c;
  const start=(rows?s.c:s.r)+Number(header),end=rows?e.c:e.r;
  const at=(index:number,pos:number)=>rows?{r:index,c:pos}:{r:pos,c:index};
  const vector=(index:number,a:number,b:number,numeric=false)=>reference(sheetId,{s:at(index,a),e:at(index,b)},numeric);
  const series:Series[]=[];
  if(start>end||last-first>=64)return series;
  for(let i=first;i<=last;i++){
    const label=header?vector(i,start-1,start-1):{cached:['계열 '+(i-first+1)]};
    const categories=labels?vector(first-1,start,end):{};
    series.push({label,categories,values:vector(i,start,end,true),color:palette[(i-first)%palette.length]});
  }
  return series;
}
export function defaultData(sheet:SheetSource,range:XLSX.Range):DataRange{
  const {s,e}=range,rows=s.r===e.r&&e.c>s.c;
  const first=cellValue(sheet.cell(s.r,s.c));
  const header=(rows||e.r>s.r)&&(first==null||typeof first==='string')&&
    (rows||s.c===e.c||typeof cellValue(sheet.cell(s.r,s.c+1))!=='number');
  return {sheetId:sheet.id,address:XLSX.utils.encode_range(range),rows,header,labels:!rows&&s.c<e.c};
}
export function chartFromRange(input:DataRange,sources:Sources,at:number,previous?:Chart):Chart{
  const sheet=sources.get(input.sheetId);
  if(!sheet)throw Error('데이터 시트를 선택하세요.');
  const range=readRange(input.address.trim());
  if(range.e.r>=sheet.rows||range.e.c>=sheet.cols)throw Error('데이터 범위가 시트를 벗어납니다.');
  const data={...input,address:XLSX.utils.encode_range(range)};
  const count=(data.rows?range.e.r-range.s.r:range.e.c-range.s.c)+1-Number(data.labels);
  const length=(data.rows?range.e.c-range.s.c:range.e.r-range.s.r)+1-Number(data.header);
  if(count<1||length<1)throw Error('제목과 항목을 제외한 숫자 셀이 필요합니다.');
  if(count>32||length>5000||count*length>50000)throw Error('계열 32개, 항목 5,000개, 숫자 셀 50,000개 이내로 선택하세요.');
  const series=buildSeries(data,range);
  if(!series.some(s=>vectorValues(s.values,sources).some(v=>numberValue(v)!==null)))throw Error('선택한 범위에 숫자가 없습니다.');
  series.forEach((s,i)=>{
    const previousStyle=previous?.series[i];
    if(previousStyle){
      s.color=previousStyle.color;s.colorEdited=previousStyle.colorEdited;
      s.kind=previousStyle.kind;
      s.pointsEdited=previousStyle.pointsEdited?.filter(i=>i<length);
      if(previousStyle.points)s.points=Object.fromEntries(Object.entries(previousStyle.points).filter(([key])=>+key<length));
    }
    const {r,c}=s.values.ref!.range.s;
    s.values.pattern=sheet.pattern?.(r,c);
  });
  return {title:'',kind:'column',labels:false,legend:series.length>1?'b':'none',...previous,series,at,data,special:undefined};
}

import {composeHangul} from '../hangul-display';
import {delimitedRows} from '../../spreadsheet/src/delimited';
import type {Template,CopyRow} from './bridge';

export const maxData=1024*1024;
export type Table={headers:string[];rows:string[][]};
export type TableReader=()=>Promise<unknown>;

function normal(s:string){return s.trim().normalize('NFC').toLowerCase().replace(/[\s_-]/g,'');}
export function tableOf(input:unknown):Table{
  if(!Array.isArray(input)||!input.length||input.length>5001)throw Error('열 제목과 데이터가 있는 표를 넣으세요.');
  if(!input.every(row=>Array.isArray(row)&&row.length<=100&&row.every(x=>typeof x==='string'&&x.length<=4000)))
    throw Error('한 셀의 글은 4,000자, 한 행은 100열까지 가능합니다.');
  const [top,...rows]=(input as string[][]).filter(row=>row.some(s=>s.trim()));
  if(!top||!rows.length||rows.length>200)throw Error('첫 줄에 열 제목을 넣고 아래에 1~200행을 넣으세요.');
  const headers=top.map(s=>s.trim().normalize('NFC'));
  if(headers.some(s=>!s||s.length>120)||new Set(headers.map(normal)).size!==headers.length)
    throw Error('첫 줄에 비어 있거나 긴 제목, 중복된 열 이름이 있습니다.');
  if(rows.some(row=>row.length>headers.length&&row.slice(headers.length).some(cell=>cell.trim())))throw Error('첫 줄의 제목 수보다 데이터 열이 더 많습니다.');
  if(JSON.stringify(input).length>maxData)throw Error('표가 너무 큽니다. 필요한 열만 넣어 주세요.');
  return {headers,rows:rows.map(row=>headers.map((_,i)=>row[i]??''))};
}
export function parseTable(bytes:Uint8Array,tsv=false){
  if(bytes.length>maxData)throw Error('텍스트 표는 1MB 이하로 나누어 넣어 주세요.');
  const warnings=new Set<string>();
  const data=tableOf(delimitedRows(bytes,warnings,tsv?'TSV':'CSV'));
  return {data,warning:[...warnings].join(' ')};
}
export function fieldList(t:Template){
  const seen=new Map<string,typeof t.fields[number]>();
  for(const f of t.fields){
    if(!f.name.trim()||['name','__proto__','constructor','prototype'].includes(f.name))continue;
    seen.set(f.name,f);
  }
  return [...seen.values()];
}
export function autoMap(fields:Template['fields'],headers:string[]){
  return fields.map(f=>headers.findIndex(key=>normal(f.name)===normal(key)));
}
export function copiesFor(table:Table,t:Template,mapping:number[],names:number):CopyRow[]{
  const layers=fieldList(t);
  if(mapping.length!==layers.length||!mapping.some(i=>i>=0))throw Error('텍스트 레이어와 표의 열을 한 개 이상 연결하세요.');
  if([...mapping,names].some(i=>!Number.isInteger(i)||i< -1||i>=table.headers.length))throw Error('표 열을 다시 선택하세요.');
  // Avoid materializing many MB of repeated values when a column is used on
  // hundreds of layers. Frame names never become file paths.
  let units=0;
  return table.rows.map((row,i)=>{
    const title=names<0?'':row[names].replace(/[\x00-\x1f]/g,' ').trim();
    const name=Array.from(composeHangul(title||t.name||'시안')).slice(0,44).join('');
    const fields:[string,string][]=[];
    for(const [n,k] of mapping.entries())if(k>=0){
      const key=layers[n].name;
      units+=key.length+row[k].length+10;
      if(units>maxData)throw Error('시안에 들어갈 글이 너무 많습니다. 표를 나누어 넣어 주세요.');
      fields.push([key,composeHangul(row[k])]);
    }
    return {name:String(i+1).padStart(3,'0')+' '+name,fields};
  });
}

export type SheetData={name:string;cells:string[][];error?:string};
export async function sheetsFromFile(file:File,signal:AbortSignal){
  if(signal.aborted)throw Error('파일 열기가 취소됐습니다.');
  if(!file.size||file.size>12*1024*1024)throw Error('12MB 이하의 XLSX를 선택하세요.');
  const worker=new Worker(new URL('./table-worker.ts',import.meta.url),{type:'module'});
  return new Promise<SheetData[]>((resolve,reject)=>{
    const stop=()=>{worker.terminate();clearTimeout(timer);signal.removeEventListener('abort',cancel);};
    const cancel=()=>{stop();reject(Error('통합 문서 읽기를 중단했습니다.'))};
    const timer=window.setTimeout(cancel,25000);
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage=e=>{
      stop();
      if(e.data?.error)reject(Error(e.data.error));
      else resolve(e.data.sheets);
    };
    worker.onerror=()=>{stop();reject(Error('XLSX를 읽지 못했습니다. 사용할 범위를 복사해서 붙여 넣으세요.'));};
    worker.postMessage(file);
  });
}

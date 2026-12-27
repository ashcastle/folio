import type { ToolCall } from './ai-tool-types';

export interface HwpAiParagraph {
  id:string; kind:'paragraph'|'cell'; text:string; editable:boolean; reason?:string;
  section:number; paragraph:number;
  cell?:{controlIndex:number;cellIndex:number;cellParagraph:number};
  format?:{bold?:boolean;italic?:boolean;underline?:boolean;fontSize?:number;color?:string;alignment?:string};
}
export interface HwpAiTable {
  id:string; section:number; paragraph:number; controlIndex:number; rows:number; columns:number;
  cells:{row:number;column:number;rowSpan:number;colSpan:number;paragraphs:HwpAiParagraph[]}[];
}
export interface HwpAiDocument {kind:'hwp'; paragraphs:HwpAiParagraph[]; tables:HwpAiTable[]; warnings:string[]}
const fields:Record<string,string[]>={
  hwp_replace_paragraph:['id','text'],hwp_set_cell_text:['id','text'],
  hwp_insert_paragraph:['afterId','id','text'],hwp_insert_table:['afterId','id','rows'],
  hwp_format_paragraph:['id','bold','italic','underline','fontSize','color','alignment'],
};
function fail(message:string):never {throw new Error(message);}
function string(value:unknown,label:string,max=8000){if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b-\u001f\u007f\r\n]/.test(value))return fail(`${label}: 줄 바꿈 없는 ${max}자 이하 텍스트가 필요합니다.`);return value;}
function id(value:unknown){const result=string(value,'ID',100);if(!/^[\w:.-]+$/.test(result))fail('문서 ID가 올바르지 않습니다.');return result;}
export function hwpParagraphs(document:HwpAiDocument){return [...document.paragraphs,...document.tables.flatMap(table=>table.cells.flatMap(cell=>cell.paragraphs))];}
/** Only ids and editable capabilities from a captured document may be targeted. */
export function validateHwpTools(document:HwpAiDocument,calls:ToolCall[]):{calls:ToolCall[];changes:string[]}{
  if(!Array.isArray(calls)||calls.length<1||calls.length>40)fail('한글 AI 작업은 1~40개여야 합니다.');
  const nodes=new Map(hwpParagraphs(document).map(node=>[node.id,{...node}]));
  const used=new Set([...nodes.keys(),...document.tables.map(table=>table.id)]),changes:string[]=[];let addedChars=0;
  for(const call of calls){
    if(!call||!Object.hasOwn(fields,call.name)||!call.arguments||typeof call.arguments!=='object'||Array.isArray(call.arguments))fail('허용하지 않은 한글 AI 도구입니다.');
    const a=call.arguments;for(const key of Object.keys(a))if(!fields[call.name].includes(key))fail(`허용하지 않은 인자: ${key}`);
    const targetId=id(a.afterId??a.id),target=nodes.get(targetId);if(!target)fail(`문단 ID를 찾지 못했습니다: ${targetId}`);
    if(!target.editable)fail(`${targetId}: ${target.reason??'개체가 포함된 문단은 자동으로 변경할 수 없습니다.'}`);
    if(call.name==='hwp_insert_paragraph'||call.name==='hwp_insert_table'){
      if(target.kind!=='paragraph')fail('새 문단·표는 본문 문단 다음에만 추가할 수 있습니다.');
      const nextId=id(a.id);if(used.has(nextId))fail(`이미 있는 ID입니다: ${nextId}`);used.add(nextId);
      if(call.name==='hwp_insert_paragraph'){
        const text=string(a.text,'새 문단');addedChars+=text.length;nodes.set(nextId,{...target,id:nextId,text});changes.push(`${targetId} 다음에 문단 추가: ${text.slice(0,60)}`);
      }else{
        const rows=a.rows;if(!Array.isArray(rows)||rows.length<1||rows.length>30)fail('표는 1~30행이어야 합니다.');
        let columns=0;for(const row of rows){if(!Array.isArray(row)||!row.length||row.length>12||columns&&row.length!==columns)fail('표의 각 행은 같은 수의 열(1~12개)을 가져야 합니다.');columns=row.length;for(const value of row)addedChars+=string(value,'셀 내용',2000).length;}
        changes.push(`${targetId} 다음에 ${rows.length}행 × ${columns}열 표 추가`);
      }
    }else if(call.name==='hwp_format_paragraph'){
      const keys=Object.keys(a).filter(key=>key!=='id');if(!keys.length)fail('바꿀 서식을 지정하세요.');
      for(const key of ['bold','italic','underline'])if(a[key]!==undefined&&typeof a[key]!=='boolean')fail('글자 서식은 참/거짓이어야 합니다.');
      if(a.fontSize!==undefined&&(typeof a.fontSize!=='number'||!Number.isFinite(a.fontSize)||a.fontSize<6||a.fontSize>72))fail('글자 크기는 6~72pt여야 합니다.');
      if(a.color!==undefined&&(typeof a.color!=='string'||!/^#[\da-f]{6}$/i.test(a.color)))fail('색상은 #RRGGBB 형식이어야 합니다.');
      if(a.alignment!==undefined&&!['left','center','right','justify'].includes(String(a.alignment)))fail('문단 정렬이 올바르지 않습니다.');
      changes.push(`${targetId} 문단 서식 변경 (${keys.join(', ')})`);
    }else{
      if(target.kind!==(call.name==='hwp_set_cell_text'?'cell':'paragraph'))fail('본문 문단과 표 셀 도구를 구분해 주세요.');
      const text=string(a.text,'변경할 내용');addedChars+=text.length;target.text=text;changes.push(`${targetId} 내용 변경: ${text.slice(0,60)}`);
    }
    if(addedChars>50000)fail('한 변경안은 50,000자까지 추가할 수 있습니다.');
  }
  return{calls:structuredClone(calls),changes};
}
/** Strip engine addresses while retaining explicit protected-region explanations. */
export function readHwpContext(document:HwpAiDocument){
  const paragraph=({id,kind,text,editable,reason,format}:HwpAiParagraph)=>({id,kind,text,editable,...(reason?{reason}:{}),format});
  return {kind:document.kind,paragraphs:document.paragraphs.map(paragraph),tables:document.tables.map(table=>({id:table.id,rows:table.rows,columns:table.columns,cells:table.cells.map(cell=>({row:cell.row,column:cell.column,rowSpan:cell.rowSpan,colSpan:cell.colSpan,paragraphs:cell.paragraphs.map(paragraph)}))})),warnings:document.warnings};
}

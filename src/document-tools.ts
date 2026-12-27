import type { JSONContent } from '@tiptap/core';
import type { ToolCall } from './ai-tool-types';
import { assertAutomaticEditSafe, hasProtectedContent } from './edit-safety';
import { tableGrid } from './table-grid';
import definitions from './document-ai-tools.json';

const clone = <T>(value:T):T => JSON.parse(JSON.stringify(value));
const fail = (message:string):never => { throw new Error(message); };
const plain = (node:JSONContent):string => node.type === 'hardBreak' ? '\n' : node.text ?? (node.content ?? []).map(plain).join(['table','tableRow'].includes(node.type ?? '') ? '\t' : '');
const text = (value:unknown):string => typeof value === 'string' && value.length <= 12000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ? value : fail('텍스트는 제어 문자가 없는 12,000자 이하 문자열이어야 합니다.');
const preview = (value:string):string => value.length>160?value.slice(0,160)+'…':value;
const id = (value:unknown):string => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) ? value : fail('올바른 블록 ID를 지정하세요.');
const integer = (value:unknown,min:number,max:number):number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fail(`위치는 ${min}~${max} 사이의 정수여야 합니다.`);
const paragraph = (value:string,level = 0):JSONContent => ({type:level ? 'heading' : 'paragraph', ...(level ? {attrs:{level}} : {}), content:inlines(value)});
function inlines(value:string,marks?:JSONContent['marks']):JSONContent[] { return value.split('\n').flatMap((line,index) => [...(index ? [{type:'hardBreak'}] : []), ...(line ? [{type:'text',text:line,...(marks?.length ? {marks:clone(marks)} : {})}] : [])]); }
function replace(node:JSONContent,value:string) {
  assertAutomaticEditSafe(node);
  if (!['paragraph','heading'].includes(node.type ?? '')) fail('일반 문단 또는 제목만 수정할 수 있습니다.');
  if ((node.content ?? []).some(run => !['text','hardBreak'].includes(run.type ?? ''))) fail('특수 문단 개체가 있어 텍스트를 교체하지 않았습니다.');
  // Keep original paragraph properties and the existing text run style.
  const previous = node.content ?? [], nodes:JSONContent[] = []; let cursor = 0;
  for (const run of previous) {
    if (cursor >= value.length) break;
    const length = run.type === 'hardBreak' ? 1 : (run.text?.length ?? 0);
    nodes.push(...inlines(value.slice(cursor,cursor+length),run.marks)); cursor += length;
  }
  if (cursor < value.length) nodes.push(...inlines(value.slice(cursor),previous.find(run=>run.type==='text')?.marks));
  node.content = nodes;
}
function inspect(doc:JSONContent) { if (doc.type !== 'doc' || !Array.isArray(doc.content) || doc.content.length > 5000) fail('5,000블록 이하의 문서가 필요합니다.'); return doc.content!; }
/** IDs refer to this request snapshot; they stay stable throughout one tool batch. */
export function readDocument(doc:JSONContent) {
  return {blocks:inspect(doc).map((node,index)=>({id:`block_${index+1}`,type:node.type,text:plain(node),editable:!hasProtectedContent(node),...(node.type==='heading'?{level:node.attrs?.level}:{}),...(node.type==='table'?{rows:tableGrid(node).map(row=>row.map(cell=>cell ? plain(cell) : ''))}: {})}))};
}
/** Pure preview: validates every operation against a clone; failure leaves the input unchanged. */
export function applyDocumentTools(snapshot:JSONContent,calls:ToolCall[]):{document:JSONContent;changes:string[]} {
  inspect(snapshot);
  if (!Array.isArray(calls) || calls.length > 40 || JSON.stringify(calls).length > 128*1024) fail('한 번에 최대 40개의 문서 도구와 128 KB의 변경만 지원합니다.');
  const document = clone(snapshot), blocks = document.content!, ids = new Map(blocks.map((node,index)=>[`block_${index+1}`,node])), reserved = new Set(ids.keys()), changes:string[]=[];
  const get = (value:unknown) => { const key=id(value), node=ids.get(key); if(!node || !blocks.includes(node)) fail(`블록 ${key}를 찾을 수 없습니다.`);return node!; };
  const add = (args:Record<string,unknown>,node:JSONContent) => { const key=id(args.id); if(reserved.has(key))fail('이미 사용된 블록 ID입니다.');const at = args.afterId===undefined ? blocks.length : blocks.indexOf(get(args.afterId))+1;blocks.splice(at,0,node);ids.set(key,node);reserved.add(key); };
  const table = (value:unknown) => {const node=get(value);if(node.type!=='table')fail('표 블록을 지정하세요.');return node;};
  const rectangular = (node:JSONContent) => {const rows=node.content??[]; const width=rows[0]?.content?.length??0;if(!width || rows.some(row=>row.content?.length!==width || row.content.some(cell=>(cell.attrs?.colspan??1)!==1 || (cell.attrs?.rowspan??1)!==1)))fail('행 추가·삭제는 병합되지 않은 직사각형 표에서 사용할 수 있습니다.');return {rows,width};};
  for (const [index,call] of calls.entries()) {
    try {
      if(!call || typeof call!=='object' || Object.keys(call).some(k=>!['name','arguments'].includes(k)))fail('올바른 문서 도구 호출이 아닙니다.');
      const spec=definitions.find(tool=>tool.function.name===call.name)?.function.parameters;
      if(!spec)fail('허용되지 않은 문서 도구입니다.');
      const args=call.arguments;
      if(!args || Array.isArray(args) || typeof args!=='object' || Object.keys(args).some(key=>!Object.hasOwn(spec!.properties,key)) || spec!.required.some(key=>!Object.hasOwn(args,key)))fail('문서 도구의 필수 값 또는 허용 속성을 확인하세요.');
      switch(call.name) {
        case 'insert_paragraph': add(args,paragraph(text(args.text),args.level===undefined?0:integer(args.level,0,3)));changes.push(`문단 추가: ${preview(text(args.text))}`);break;
        case 'update_paragraph': replace(get(args.id),text(args.text));changes.push(`문단 수정: ${id(args.id)} → ${preview(text(args.text))}`);break;
        case 'delete_block': {const node=get(args.id);assertAutomaticEditSafe(node);if(!['paragraph','heading','table'].includes(node.type??''))fail('일반 문단·제목·표만 삭제할 수 있습니다.');blocks.splice(blocks.indexOf(node),1);changes.push(`블록 삭제: ${id(args.id)} · ${preview(plain(node))}`);break;}
        case 'format_paragraph': {
          const node=get(args.id);assertAutomaticEditSafe(node);if(!['paragraph','heading'].includes(node.type??''))fail('문단이나 제목을 지정하세요.');if(Object.keys(args).length<2)fail('변경할 서식을 지정하세요.');
          if(args.level!==undefined){const level=integer(args.level,0,3);node.type=level?'heading':'paragraph';node.attrs={...node.attrs,level:level||null};}
          if(args.alignment!==undefined){if(!['left','center','right','justify'].includes(String(args.alignment)))fail('문단 정렬 값이 올바르지 않습니다.');node.attrs={...node.attrs,textAlign:args.alignment};}
          for(const name of ['bold','italic'] as const)if(args[name]!==undefined){if(typeof args[name]!=='boolean')fail('글자 서식은 참/거짓이어야 합니다.');for(const run of node.content??[])if(run.type==='text'){run.marks=(run.marks??[]).filter(mark=>mark.type!==name);if(args[name])run.marks.push({type:name});}}
          changes.push(`문단 서식: ${id(args.id)}`);break;
        }
        case 'insert_table': {
          if(!Array.isArray(args.rows) || args.rows.length<1 || args.rows.length>100)fail('표는 1~100행이어야 합니다.');const values=args.rows as unknown[][];const width=Array.isArray(values[0])?values[0].length:0;
          if(width<1 || width>20 || values.some(row=>!Array.isArray(row)||row.length!==width))fail('표는 동일한 1~20개 열로 구성되어야 합니다.');
          add(args,{type:'table',content:values.map(row=>({type:'tableRow',content:(row as unknown[]).map(value=>({type:'tableCell',attrs:{colspan:1,rowspan:1,colwidth:[Math.floor(680/width)]},content:[paragraph(text(value))]}))}))});changes.push(`표 추가: ${values.length}행 × ${width}열 · ${preview(values.map(row=>row.join(' / ')).join(' | '))}`);break;
        }
        case 'set_table_cell': {
          const node=table(args.id), grid=tableGrid(node), row=integer(args.row,1,grid.length), column=integer(args.column,1,grid[row-1]?.length??0), cell=grid[row-1][column-1];if(!cell)fail('셀을 찾을 수 없습니다.');assertAutomaticEditSafe(cell!);
          if((cell!.content??[]).some(child=>!['paragraph','heading'].includes(child.type??'')))fail('중첩 개체가 있는 셀은 교체할 수 없습니다.');
          const value=text(args.text), source=cell!.content?.[0]??paragraph('');const replacement=clone(source);replace(replacement,value);cell!.content=[replacement];changes.push(`표 셀 수정: ${row}행 ${column}열 → ${preview(value)}`);break;
        }
        case 'insert_table_row': {const node=table(args.id), {rows,width}=rectangular(node), at=integer(args.index,1,rows.length+1);if(rows.length>=1000 || !Array.isArray(args.values) || args.values.length!==width)fail('행 값의 개수가 표 열과 다릅니다.');rows.splice(at-1,0,{type:'tableRow',content:(args.values as unknown[]).map((value,column)=>({type:'tableCell',attrs:{colspan:1,rowspan:1,colwidth:clone(rows[0].content![column].attrs?.colwidth??null)},content:[paragraph(text(value))]}))});changes.push(`표 ${at}행 추가: ${preview((args.values as string[]).join(' / '))}`);break;}
        case 'delete_table_row': {const {rows}=rectangular(table(args.id)),at=integer(args.index,1,rows.length);if(rows.length===1)fail('마지막 행은 삭제할 수 없습니다. 표 삭제를 사용하세요.');assertAutomaticEditSafe(rows[at-1]);rows.splice(at-1,1);changes.push(`표 ${at}행 삭제`);break;}
      }
      if(blocks.length>5000)fail('문서의 블록 수가 5,000개를 넘었습니다.');
    } catch(error){throw new Error(`${index+1}번째 문서 작업: ${error instanceof Error?error.message:'유효하지 않은 요청입니다.'}`);}
  }
  if(!blocks.length)blocks.push(paragraph(''));
  return {document,changes};
}

import JSZip from 'jszip';
import type { WasmBridge } from './core/wasm-bridge';
import type { InputHandler } from './engine/input-handler';
import type { DocumentPosition } from './core/types';
import { hwpParagraphs, validateHwpTools, type HwpAiDocument, type HwpAiParagraph } from '../../../../src/hwp-tools';
import type { ToolCall } from '../../../../src/ai-tool-types';

const children=(node:Element,name:string)=>Array.from(node.children).filter(child=>child.localName===name);
const single=(node:Element,name:string)=>children(node,name)[0];
function safeTextParagraph(node:Element){
  return Array.from(node.children).every(child=>child.localName==='linesegarray'||child.localName==='run'&&Array.from(child.children).every(part=>
    part.localName==='t'&&!part.children.length||part.localName==='secPr'||part.localName==='ctrl'&&Array.from(part.children).every(control=>control.localName==='colPr')));
}
function xmlText(node:Element){return children(node,'run').flatMap(run=>children(run,'t').map(text=>text.textContent??'')).join('');}
function parsed<T>(value:T|string):T {return typeof value==='string'?JSON.parse(value) as T:value;}
function checked(value:unknown){const result=typeof value==='string'?JSON.parse(value):value;if(!result||typeof result!=='object'||!('ok' in result)||result.ok!==true)throw new Error('한글 엔진이 변경을 완료하지 못했습니다.');return result as Record<string,unknown>;}
function format(wasm:WasmBridge,node:HwpAiParagraph){
  const cell=node.cell,chars=cell?wasm.getCellCharPropertiesAt(node.section,node.paragraph,cell.controlIndex,cell.cellIndex,cell.cellParagraph,0):wasm.getCharPropertiesAt(node.section,node.paragraph,0);
  const para=cell?wasm.getCellParaPropertiesAt(node.section,node.paragraph,cell.controlIndex,cell.cellIndex,cell.cellParagraph):wasm.getParaPropertiesAt(node.section,node.paragraph);
  return {bold:chars.bold,italic:chars.italic,underline:chars.underline,fontSize:(chars.fontSize??1000)/100,color:chars.textColor,alignment:para.alignment};
}
/** Read the engine's loss-checked HWPX structural view, without replacing its original IR.
 * XML is used only to identify control-bearing/protected paragraphs; mutations use
 * the original WASM document, so images, fields, headers and unrelated runs survive.
 */
export async function captureHwpDocument(wasm:WasmBridge):Promise<HwpAiDocument>{
  if(wasm.requiresPasswordForSave||wasm.getDocumentInfo().encrypted)throw new Error('보호된 문서는 AI로 변경할 수 없습니다.');
  const output=wasm.exportHwpxWithReport();
  if(output.contentLoss.count||output.contentLoss.losses.length)throw new Error('문서의 일부 개체 구조를 안전하게 확인할 수 없어 AI 편집을 중단했습니다.');
  const zip=await JSZip.loadAsync(output.bytes),result:HwpAiDocument={kind:'hwp',paragraphs:[],tables:[],warnings:[]};
  let total=0,chars=0;
  const add=(node:Element,entry:HwpAiParagraph,protectedCell=false)=>{
    if(++total>2000)throw new Error('AI 한글 편집은 한 번에 2,000개 문단까지 지원합니다.');
    const c=entry.cell,len=c?wasm.getCellParagraphLength(entry.section,entry.paragraph,c.controlIndex,c.cellIndex,c.cellParagraph):wasm.getParagraphLength(entry.section,entry.paragraph);
    if(len>10000)throw new Error('AI 편집은 문단당 10,000자까지 지원합니다.');
    entry.text=c?wasm.getTextInCell(entry.section,entry.paragraph,c.controlIndex,c.cellIndex,c.cellParagraph,0,len):wasm.getTextRange(entry.section,entry.paragraph,0,len);
    chars+=entry.text.length;if(chars>100000)throw new Error('AI로 읽을 한글 문서가 너무 큽니다.');
    entry.editable=!protectedCell&&safeTextParagraph(node)&&xmlText(node)===entry.text;
    if(!entry.editable)entry.reason=protectedCell?'보호된 셀입니다.':'개체·필드·중첩 표 또는 특수 텍스트를 포함하여 직접 편집이 필요합니다.';
    entry.format=format(wasm,entry);return entry;
  };
  const sections=wasm.getDocumentInfo().sectionCount;
  for(let sec=0;sec<sections;sec++){
    const file=zip.file(`Contents/section${sec}.xml`);if(!file)throw new Error('한글 구역 구조를 확인할 수 없습니다.');
    const xml=await file.async('string');if(xml.length>16*1024*1024)throw new Error('한글 구역 구조가 너무 큽니다.');
    const doc=new DOMParser().parseFromString(xml,'application/xml');if(doc.querySelector('parsererror'))throw new Error('한글 구역 구조가 올바르지 않습니다.');
    const paragraphs=children(doc.documentElement,'p');if(paragraphs.length!==wasm.getParagraphCount(sec))throw new Error('한글 문단 구조가 변경되었습니다. 다시 요청해 주세요.');
    for(const [para,node]of paragraphs.entries()){
      result.paragraphs.push(add(node,{id:`s${sec}:p${para}`,kind:'paragraph',text:'',editable:false,section:sec,paragraph:para}));
      let control=0;
      for(const run of children(node,'run'))for(const part of Array.from(run.children)){
        if(part.localName==='t')continue;
        if(part.localName==='tbl'){
          const ci=control,dimensions=wasm.getTableDimensions(sec,para,ci);
          const rows=children(part,'tr'),xmlCells=rows.flatMap(row=>children(row,'tc'));
          if(dimensions.cellCount!==xmlCells.length)throw new Error('표의 셀 구조를 안전하게 확인할 수 없습니다.');
          const table={id:`s${sec}:p${para}:t${ci}`,section:sec,paragraph:para,controlIndex:ci,rows:dimensions.rowCount,columns:dimensions.colCount,cells:[] as HwpAiDocument['tables'][number]['cells']};
          for(const [cellIndex,cell]of xmlCells.entries()){
            const info=wasm.getCellInfo(sec,para,ci,cellIndex),address=single(cell,'cellAddr'),span=single(cell,'cellSpan'),sub=single(cell,'subList');
            if(!sub||Number(address?.getAttribute('rowAddr'))!==info.row||Number(address?.getAttribute('colAddr'))!==info.col||Number(span?.getAttribute('rowSpan'))!==info.rowSpan||Number(span?.getAttribute('colSpan'))!==info.colSpan)throw new Error('표 셀의 위치를 안전하게 확인할 수 없습니다.');
            const content=children(sub,'p');if(content.length!==wasm.getCellParagraphCount(sec,para,ci,cellIndex))throw new Error('표 셀의 문단 구조가 일치하지 않습니다.');
            const protectedCell=cell.getAttribute('protect')==='1'||part.getAttribute('lock')==='1';
            table.cells.push({row:info.row+1,column:info.col+1,rowSpan:info.rowSpan,colSpan:info.colSpan,paragraphs:content.map((p,cp)=>add(p,{id:`${table.id}:c${cellIndex}:p${cp}`,kind:'cell',text:'',editable:false,section:sec,paragraph:para,cell:{controlIndex:ci,cellIndex,cellParagraph:cp}},protectedCell))});
          }
          result.tables.push(table);
        }
        control+=part.localName==='ctrl'?Math.max(1,part.children.length):1;
      }
    }
  }
  if(hwpParagraphs(result).some(p=>!p.editable))result.warnings.push('개체·필드·중첩 표·보호 셀은 유지하며 AI 텍스트 변경에서 제외합니다.');
  return result;
}

/** Navigate only within the captured document; never execute an edit operation. */
export function focusHwpAiChange(wasm:WasmBridge,input:InputHandler,document:HwpAiDocument,call:ToolCall):void {
  if(!['hwp_replace_paragraph','hwp_set_cell_text','hwp_insert_paragraph','hwp_insert_table','hwp_format_paragraph'].includes(call.name))throw new Error('허용하지 않은 한글 AI 도구입니다.');
  const id=call.arguments.afterId??call.arguments.id;
  const node=hwpParagraphs(document).find(node=>node.id===id);
  if(!node)throw new Error('변경할 문단 위치를 찾지 못했습니다.');
  const c=node.cell;
  const length=c?wasm.getCellParagraphLength(node.section,node.paragraph,c.controlIndex,c.cellIndex,c.cellParagraph):wasm.getParagraphLength(node.section,node.paragraph);
  const focused=c
    ?input.focusCellParagraph(node.section,node.paragraph,c.controlIndex,c.cellIndex,c.cellParagraph,length)
    :input.focusBodyParagraph(node.section,node.paragraph,length);
  if(!focused)throw new Error('변경할 문단 위치를 화면에 표시하지 못했습니다.');
}

/** One snapshot command owns the whole batch; any thrown mutation rolls it all back. */
export function applyHwpTools(wasm:WasmBridge,input:InputHandler,document:HwpAiDocument,calls:ToolCall[]){
  const proposal=validateHwpTools(document,calls),nodes=new Map(hwpParagraphs(document).map(node=>[node.id,structuredClone(node)]));
  let executed=false;
  input.executeOperation({kind:'snapshot',operationType:'officer-ai',operation:engine=>{
    executed=true;let cursor:DocumentPosition={sectionIndex:0,paragraphIndex:0,charOffset:0};
    const shift=(sec:number,after:number,delta:number)=>{for(const item of nodes.values())if(item.section===sec&&item.paragraph>after)item.paragraph+=delta;};
    for(const call of proposal.calls){
      const a=call.arguments,node=nodes.get(String(a.afterId??a.id))!;const s=node.section,p=node.paragraph,c=node.cell;
      const length=()=>c?engine.getCellParagraphLength(s,p,c.controlIndex,c.cellIndex,c.cellParagraph):engine.getParagraphLength(s,p);
      cursor=c?{sectionIndex:s,paragraphIndex:p,parentParaIndex:p,controlIndex:c.controlIndex,cellIndex:c.cellIndex,cellParaIndex:c.cellParagraph,charOffset:0,cellPath:[{controlIndex:c.controlIndex,cellIndex:c.cellIndex,cellParaIndex:c.cellParagraph}]}:{sectionIndex:s,paragraphIndex:p,charOffset:0};
      if(call.name==='hwp_replace_paragraph'||call.name==='hwp_set_cell_text'){
        const size=length(),text=String(a.text);
        if(size)checked(c?engine.deleteTextInCell(s,p,c.controlIndex,c.cellIndex,c.cellParagraph,0,size):engine.deleteText(s,p,0,size));
        if(text)checked(c?engine.insertTextInCell(s,p,c.controlIndex,c.cellIndex,c.cellParagraph,0,text):engine.insertText(s,p,0,text));
        node.text=text;cursor.charOffset=Array.from(text).length;
      }else if(call.name==='hwp_insert_paragraph'){
        const oldCount=engine.getParagraphCount(s);checked(engine.splitParagraph(s,p,length()));
        if(engine.getParagraphCount(s)!==oldCount+1)throw new Error('새 문단을 올바르게 추가하지 못했습니다.');
        shift(s,p,1);const text=String(a.text);if(text)checked(engine.insertText(s,p+1,0,text));
        nodes.set(String(a.id),{...node,id:String(a.id),paragraph:p+1,text,cell:undefined});cursor={sectionIndex:s,paragraphIndex:p+1,charOffset:Array.from(text).length};
      }else if(call.name==='hwp_insert_table'){
        const rows=a.rows as string[][],oldCount=engine.getParagraphCount(s);
        const created=parsed<{ok:boolean;paraIdx:number;controlIdx:number}>(engine.createTable(s,p,length(),rows.length,rows[0].length));
        if(!created.ok||created.paraIdx<=p)throw new Error('새 표를 올바르게 추가하지 못했습니다.');
        const delta=engine.getParagraphCount(s)-oldCount;if(delta<1)throw new Error('새 표의 문단 구조가 올바르지 않습니다.');shift(s,p,delta);
        for(let r=0;r<rows.length;r++)for(let col=0;col<rows[0].length;col++)if(rows[r][col])checked(engine.insertTextInCell(s,created.paraIdx,created.controlIdx,r*rows[0].length+col,0,0,rows[r][col]));
        cursor={sectionIndex:s,paragraphIndex:created.paraIdx,parentParaIndex:created.paraIdx,controlIndex:created.controlIdx,cellIndex:0,cellParaIndex:0,charOffset:0,cellPath:[{controlIndex:created.controlIdx,cellIndex:0,cellParaIndex:0}]};
      }else{
        const char:Record<string,unknown>={};for(const key of ['bold','italic','underline'])if(a[key]!==undefined)char[key]=a[key];
        if(a.fontSize!==undefined)char.fontSize=Math.round(Number(a.fontSize)*100);if(a.color!==undefined)char.textColor=a.color;
        if(Object.keys(char).length)checked(c?engine.applyCharFormatInCell(s,p,c.controlIndex,c.cellIndex,c.cellParagraph,0,length(),JSON.stringify(char)):engine.applyCharFormat(s,p,0,length(),JSON.stringify(char)));
        if(a.alignment!==undefined){const props=JSON.stringify({alignment:a.alignment});checked(c?engine.applyParaFormatInCell(s,p,c.controlIndex,c.cellIndex,c.cellParagraph,props):engine.applyParaFormat(s,p,props));}
      }
    }
    return cursor;
  }});
  if(!executed)throw new Error('현재 한글 편집 모드에서는 AI 변경을 적용할 수 없습니다.');
  input.exitCellSelectionMode();return{changes:proposal.changes};
}

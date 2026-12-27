import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { orderEditedFont } from './font-order';
import { parseSpreadsheetXml } from './xml-compat';
import { NS, child, children, invalid, relativePart, serialize } from './xlsx-parts';
export { SpreadsheetPreservationError } from './xlsx-parts';
import { WorkbookEdits, type AxisEdit, type TableGrowth, inRange } from './xlsx-coordinates';
import { checkResources, checkStructure, eq, projectSheetBaseline, stable } from './xlsx-baseline';
import { projectObjects } from './xlsx-objects';
import { writeDrawings } from './drawing-export';
import { drawingData } from './drawing-model';
import { projectChart } from './xlsx-charts';
import { readPart } from './xlsx-parts';
import { packageRuleRange } from './xlsx-rule-ranges';
import { projectPackageLinks } from './xlsx-links';
import { projectWorksheet, updateFrozenPane } from './xlsx-worksheet';
import { type TableDefinition, writeTableCells } from './xlsx-tables';
import type { IWorkbookData, ICellData, IStyleData } from '@univerjs/core';

type Json = Record<string, any>;
const MAX_BYTES = 32 * 1024 * 1024;
const RESOURCE_NAMES = new Set(['SHEET_FILTER_PLUGIN','SHEET_DATA_VALIDATION_PLUGIN','SHEET_CONDITIONAL_FORMATTING_PLUGIN','SHEET_DEFINED_NAME_PLUGIN']);
const ACTIVE_PARTS = /(?:vbaProject\.bin$|^xl\/(?:activeX|ctrlProps|embeddings)\/)/i;
const ORDINARY_PARTS = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|calcChain\.xml|theme\/theme\d+\.xml|worksheets\/sheet\d+\.xml|worksheets\/_rels\/sheet\d+\.xml\.rels|comments\d+\.xml|drawings\/vmlDrawing\d+\.vml))$/;
const parse = (source:string|Uint8Array,part:string):Document => parseSpreadsheetXml(source, part);
const clone = <T>(value:T):T => value===undefined?value:JSON.parse(JSON.stringify(value));
const style = (book:IWorkbookData,value:unknown):IStyleData => (typeof value==='string'?book.styles[value]:value) as IStyleData || {};
const cellStyle = (book:IWorkbookData,sheet:Json,r:number,c:number,cell:ICellData) => ({...style(book,book.defaultStyle),...style(book,sheet.defaultStyle),...style(book,sheet.columnData?.[c]?.s),...style(book,sheet.rowData?.[r]?.s),...style(book,cell.s)});
function cellValue(cell:ICellData) {
  // Rich text paragraph IDs are session-local. Only visible content/style matter.
  const body=cell.p?.body;
  return {v:cell.v??null,t:cell.t??null,f:cell.f??null,ft:cell.ft??null,ref:cell.ref??null,...(body?{rich:{text:body.dataStream,runs:body.textRuns,paragraphs:body.paragraphs?.map(({paragraphId:_,...rest})=>rest)}}:{})};
}
function resourceSnapshot(book:IWorkbookData):Json {
  const result:Json={};
  for(const resource of book.resources??[]){
    if(!RESOURCE_NAMES.has(resource.name)||!resource.data)continue;
    const data=JSON.parse(resource.data) as Json;
    for(const [key,value] of Object.entries(data)){
      if((resource.name==='SHEET_DATA_VALIDATION_PLUGIN'||resource.name==='SHEET_CONDITIONAL_FORMATTING_PLUGIN')&&Array.isArray(value)){
        for(const rule of value)if(Array.isArray(rule?.ranges))rule.ranges=rule.ranges.map(packageRuleRange);
      }
      if(resource.name==='SHEET_FILTER_PLUGIN'&&value&&typeof value==='object')delete value.cachedFilteredOut;
      if(value&&typeof value==='object'&&!Object.keys(value).length)delete data[key];
    }
    if(Object.keys(data).length)result[resource.name]=data;
  }
  return result;
}
function snapshot(book:IWorkbookData):Json {
  return clone({
    structure:{order:book.sheetOrder,dateSystem:book.dateSystem,sheets:book.sheetOrder.map(id=>{const s=book.sheets[id];return{id,name:s.name,rowCount:s.rowCount,columnCount:s.columnCount,mergeData:s.mergeData??[],hidden:s.hidden??0,tabColor:s.tabColor??'',freeze:s.freeze,showGridlines:s.showGridlines,rightToLeft:s.rightToLeft,defaultColumnWidth:s.defaultColumnWidth,defaultRowHeight:s.defaultRowHeight,custom:s.custom?.officer};})},
    resources:resourceSnapshot(book),
    sheets:Object.fromEntries(book.sheetOrder.map(id=>{const s=book.sheets[id];return[id,{
      cells:Object.fromEntries(Object.entries(s.cellData??{}).flatMap(([r,row])=>Object.entries(row??{}).filter(([,cell])=>cell).map(([c,cell])=>[XLSX.utils.encode_cell({r:Number(r),c:Number(c)}),{value:cellValue(cell!),style:cellStyle(book,s,Number(r),Number(c),cell!),extra:(cell as ICellData).custom?.officer??{}}]))),
      rows:Object.fromEntries(Object.entries(s.rowData??{}).filter(([,value])=>value).map(([key,value])=>[key,{h:value!.h,ah:value!.ah,ia:value!.ia,hd:value!.hd??0,style:style(book,value!.s),outline:value!.custom?.officer?.outlineLevel??0}])),
      columns:Object.fromEntries(Object.entries(s.columnData??{}).filter(([,value])=>value).map(([key,value])=>[key,{w:value!.w,hd:value!.hd??0,style:style(book,value!.s),outline:value!.custom?.officer?.outlineLevel??0}])),
    }];})),
  });
}
export type SpreadsheetPreservation = {version:1;archiveBase64:string;paths:Record<string,string>;baseline:Json;edits?:AxisEdit[];tables?:TableDefinition[];growth?:TableGrowth[];invalidReason?:string};
/** Only books whose opaque parts would otherwise be lost enter the strict path. */
export function needsSpreadsheetPreservation(zip:JSZip):boolean {
  const files=Object.values(zip.files).filter(file=>!file.dir);
  // Macro/control conversions keep their existing explicit copy-and-loss warning.
  if(files.some(file=>ACTIVE_PARTS.test(file.name)))return false;
  return files.some(file=>!ORDINARY_PARTS.test(file.name));
}
export function attachSpreadsheetPreservation(book:IWorkbookData,bytes:Uint8Array,paths:string[],tables?:TableDefinition[]):void {
  if(bytes.length>MAX_BYTES)throw new Error('원본 Excel 파일은 32MB 이하여야 합니다.');
  let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
  const data:SpreadsheetPreservation={version:1,archiveBase64:btoa(binary),paths:Object.fromEntries(book.sheetOrder.map((id,index)=>[id,paths[index]])),baseline:snapshot(book)};
  if(tables?.length)data.tables=tables;
  book.custom={...book.custom,officer:{...book.custom?.officer,preservation:data}};
}
export function hasSpreadsheetPreservation(book:IWorkbookData):boolean {return !!book.custom?.officer?.preservation;}
function replaceChild(root:Element,name:string,replacement:Element|undefined){const previous=child(root,name);if(previous){if(replacement)previous.replaceWith(root.ownerDocument.importNode(replacement,true));else previous.remove();}else if(replacement){root.appendChild(root.ownerDocument.importNode(replacement,true));}}
function setAttributes(target:Element,source:Element|undefined,names:string[]){for(const name of names){const value=source?.getAttribute(name);if(value!==undefined&&value!==null)target.setAttribute(name,value);else target.removeAttribute(name);}}
function ensureStyleCollection(root:Element,name:string):Element {
  const found=child(root,name);if(found)return found;
  const order=['numFmts','fonts','fills','borders','cellStyleXfs','cellXfs','cellStyles','dxfs','tableStyles','colors','extLst'];
  const node=root.ownerDocument.createElementNS(NS,name),before=Array.from(root.children).find(entry=>order.indexOf(entry.localName)>order.indexOf(name));root.insertBefore(node,before??null);return node;
}
/** Append generated resources instead of replacing indexes used by opaque parts. */
function appendStyles(original:Document,generated:Document):Map<number,number> {
  const root=original.documentElement,from=generated.documentElement,maps:Record<string,Map<number,number>>={};
  const numberFormats=ensureStyleCollection(root,'numFmts'),used=new Set(children(numberFormats,'numFmt').map(node=>Number(node.getAttribute('numFmtId'))));
  let next=Math.max(164,...Array.from(used).map(value=>value+1));const formats=new Map<number,number>();
  for(const source of children(child(from,'numFmts')??from,'numFmt')){const node=original.importNode(source,true);const old=Number(source.getAttribute('numFmtId'));while(used.has(next))next++;node.setAttribute('numFmtId',String(next));formats.set(old,next);used.add(next++);numberFormats.appendChild(node);}
  numberFormats.setAttribute('count',String(numberFormats.children.length));
  for(const [collection,item] of [['fonts','font'],['fills','fill'],['borders','border']] as const){const target=ensureStyleCollection(root,collection),map=new Map<number,number>();children(child(from,collection)??from,item).forEach((source,index)=>{map.set(index,target.children.length);target.appendChild(original.importNode(source,true));});target.setAttribute('count',String(target.children.length));maps[collection]=map;}
  for(const collection of ['cellStyleXfs','cellXfs']){const target=ensureStyleCollection(root,collection),map=new Map<number,number>();children(child(from,collection)??from,'xf').forEach((source,index)=>{const node=original.importNode(source,true);for(const [key,lookup] of [['fontId',maps.fonts],['fillId',maps.fills],['borderId',maps.borders],['numFmtId',formats],['xfId',maps.cellStyleXfs]] as const){if(!lookup||!node.hasAttribute(key))continue;const value=Number(node.getAttribute(key)),mapped=lookup.get(value);if(mapped!==undefined)node.setAttribute(key,String(mapped));else if(key!=='numFmtId')invalid('새 셀 서식의 참조를 확인하지 못했습니다.');}map.set(index,target.children.length);target.appendChild(node);});target.setAttribute('count',String(target.children.length));maps[collection]=map;}
  return maps.cellXfs;
}
/** Keep unsupported components of an existing style unless that component was edited. */
function mergedStyle(document:Document,originalIndex:number,generatedIndex:number,before:Json,after:Json):number {
  const root=document.documentElement,xfs=ensureStyleCollection(root,'cellXfs'),original=xfs.children[originalIndex],generated=xfs.children[generatedIndex];
  if(!original||!generated)invalid('기존 셀 서식의 참조를 확인하지 못했습니다.');
  const target=original.cloneNode(true) as Element;
  const changed=(key:string)=>!eq(before[key],after[key]);
  const fontKeys:Record<string,string>={ff:'name',fs:'sz',bl:'b',it:'i',st:'strike',ul:'u',cl:'color',va:'vertAlign'};
  if(Object.keys(fontKeys).some(changed)){
    const fonts=ensureStyleCollection(root,'fonts'),oldFont=fonts.children[Number(original.getAttribute('fontId')??0)],newFont=fonts.children[Number(generated.getAttribute('fontId')??0)];
    if(!oldFont||!newFont)invalid('기존 글꼴 참조를 확인하지 못했습니다.');
    const font=oldFont.cloneNode(true) as Element;
    for(const [key,tag] of Object.entries(fontKeys))if(changed(key))replaceChild(font,tag,child(newFont,tag));
    if(changed('ff'))child(font,'scheme')?.remove();
    orderEditedFont(font);
    target.setAttribute('fontId',String(fonts.children.length));fonts.appendChild(font);fonts.setAttribute('count',String(fonts.children.length));setAttributes(target,generated,['applyFont']);
  }
  for(const [key,attribute,apply] of [['bg','fillId','applyFill'],['bd','borderId','applyBorder'],['n','numFmtId','applyNumberFormat']])if(changed(key))setAttributes(target,generated,[attribute,apply]);
  const alignmentKeys:Record<string,string[]>={ht:['horizontal'],vt:['vertical'],tb:['wrapText'],stf:['shrinkToFit'],tr:['textRotation'],td:['readingOrder'],pd:['indent']};
  if(Object.keys(alignmentKeys).some(changed)){
    const alignment=child(target,'alignment')??document.createElementNS(NS,'alignment'),source=child(generated,'alignment');
    for(const [key,attributes] of Object.entries(alignmentKeys))if(changed(key))setAttributes(alignment,source,attributes);
    replaceChild(target,'alignment',alignment);target.setAttribute('applyAlignment','1');
  }
  const index=xfs.children.length;xfs.appendChild(target);xfs.setAttribute('count',String(xfs.children.length));return index;
}
function inlineGeneratedCell(generated:Element,strings:Element[],target:Document):Element {
  const node=target.importNode(generated,true);
  if(node.getAttribute('t')==='s'){
    const index=Number(child(node,'v')?.textContent),source=strings[index];if(!source)invalid('새 문자열 참조를 확인하지 못했습니다.');
    for(const entry of Array.from(node.children))if(['v','is'].includes(entry.localName))entry.remove();
    const inline=target.createElementNS(NS,'is');for(const entry of Array.from(source.children))inline.appendChild(target.importNode(entry,true));node.setAttribute('t','inlineStr');node.appendChild(inline);
  }
  return node;
}
// An inserted formatted column can touch every row. Index the worksheet once
// instead of rebuilding and scanning the full row list for each changed cell.
function sheetWriter(data:Element, cells:Map<string,Element>) {
  const doc=data.ownerDocument, rows=new Map<number,Element>();
  const indices=children(data,'row').map(row=>{
    const index=Number(row.getAttribute('r'));
    rows.set(index,row);
    return index;
  });
  function row(index:number) {
    const found=rows.get(index);
    if(found)return found;
    const element=doc.createElementNS(NS,'row');
    element.setAttribute('r',String(index));
    let start=0,end=indices.length;
    while(start<end) {
      const mid=(start+end)>>>1;
      if(indices[mid]<index)start=mid+1;else end=mid;
    }
    data.insertBefore(element,rows.get(indices[start])??null);
    indices.splice(start,0,index);
    rows.set(index,element);
    return element;
  }
  function cell(address:string) {
    const found=cells.get(address);
    if(found)return found;
    const p=XLSX.utils.decode_cell(address), parent=row(p.r+1);
    const element=doc.createElementNS(NS,'c');
    element.setAttribute('r',address);
    const next=children(parent,'c').find(c=>XLSX.utils.decode_cell(c.getAttribute('r')!).c>p.c);
    parent.insertBefore(element,next??child(parent,'extLst')??null);
    cells.set(address,element);
    return element;
  }
  return {row,cell};
}

function updateDimension(root:Element,next:Element,cells:Map<string,Element>) {
  const saved=child(root,'dimension');
  // An absent dimension is permitted. If present it must also cover inferred
  // table headings/columns and the merged or extension cells kept from source.
  if(!saved)return;
  const ref=child(next,'dimension')?.getAttribute('ref');
  let range=ref?XLSX.utils.decode_range(ref):undefined;
  for(const name of cells.keys()) {
    const p=XLSX.utils.decode_cell(name);
    if(!range)range={s:{...p},e:{...p}};
    else if(!inRange(p,range)) {
      range.s.r=Math.min(range.s.r,p.r);range.e.r=Math.max(range.e.r,p.r);
      range.s.c=Math.min(range.s.c,p.c);range.e.c=Math.max(range.e.c,p.c);
    }
  }
  saved.setAttribute('ref',range?XLSX.utils.encode_range(range):'A1');
}
function columnAt(cols:Element|undefined,index:number):Element|undefined {return cols?children(cols,'col').find(col=>Number(col.getAttribute('min'))<=index&&Number(col.getAttribute('max'))>=index):undefined;}
function ensureColumn(document:Document,cols:Element,index:number):Element {
  const previous=columnAt(cols,index),node=previous?previous.cloneNode(true) as Element:document.createElementNS(NS,'col');node.setAttribute('min',String(index));node.setAttribute('max',String(index));
  if(previous){const min=Number(previous.getAttribute('min')),max=Number(previous.getAttribute('max'));if(min<index){const before=previous.cloneNode(true) as Element;before.setAttribute('max',String(index-1));cols.insertBefore(before,previous);}cols.insertBefore(node,previous);if(max>index){const after=previous.cloneNode(true) as Element;after.setAttribute('min',String(index+1));cols.insertBefore(after,previous);}previous.remove();}
  else cols.insertBefore(node,children(cols,'col').find(col=>Number(col.getAttribute('min'))>index)??null);
  return node;
}
async function protectedObjectRanges(zip:JSZip,sheetPath:string):Promise<{range:XLSX.Range;formulaOnly?:boolean;protectFormulaResult?:boolean;reason:string}[]> {
  const result:{range:XLSX.Range;formulaOnly?:boolean;protectFormulaResult?:boolean;reason:string}[]=[],rels=zip.file(sheetPath.replace(/([^/]+)$/,'_rels/$1.rels'));
  if(!rels)return result;
  for(const rel of Array.from(parse(await rels.async('uint8array'),rels.name).documentElement.children)){
    const type=rel.getAttribute('Type')??'';if(!type.endsWith('/table')&&!type.endsWith('/pivotTable'))continue;
    const part=zip.file(relativePart(sheetPath,rel.getAttribute('Target')??''));if(!part)invalid('원본 표·피벗 연결을 확인하지 못했습니다.');
    const root=parse(await part!.async('uint8array'),part!.name).documentElement;
    if(type.endsWith('/pivotTable')){const ref=child(root,'location')?.getAttribute('ref');if(ref)result.push({range:XLSX.utils.decode_range(ref),reason:'피벗 결과 영역'});continue;}
    const ref=root.getAttribute('ref');if(!ref)invalid('원본 Excel 표 범위를 확인하지 못했습니다.');
    const range=XLSX.utils.decode_range(ref!),header=Number(root.getAttribute('headerRowCount')??1),totals=Number(root.getAttribute('totalsRowCount')??0);
    if(header>0)result.push({range:{s:range.s,e:{r:range.s.r+header-1,c:range.e.c}},reason:'Excel 표의 제목 행'});
    if(totals>0)result.push({range:{s:{r:range.e.r-totals+1,c:range.s.c},e:range.e},protectFormulaResult:true,reason:'Excel 표의 요약 행'});
    children(child(root,'tableColumns')??root,'tableColumn').forEach((column,index)=>{if(child(column,'calculatedColumnFormula'))result.push({range:{s:{r:range.s.r+header,c:range.s.c+index},e:{r:range.e.r-totals,c:range.s.c+index}},formulaOnly:true,reason:'Excel 표의 계산 열 수식'});});
  }
  return result;
}
async function invalidateCalculationCache(zip:JSZip):Promise<void> {
  const workbook=parse(await zip.file('xl/workbook.xml')!.async('uint8array'),'xl/workbook.xml'),root=workbook.documentElement;
  let calc=child(root,'calcPr');if(!calc){calc=workbook.createElementNS(NS,'calcPr');const after=['oleSize','customWorkbookViews','pivotCaches','smartTagPr','smartTagTypes','webPublishing','fileRecoveryPr','webPublishObjects','extLst'];root.insertBefore(calc,Array.from(root.children).find(node=>after.includes(node.localName))??null);}
  calc.setAttribute('fullCalcOnLoad','1');calc.setAttribute('forceFullCalc','1');calc.setAttribute('calcMode','auto');zip.file('xl/workbook.xml',serialize(workbook));
  const rels=parse(await zip.file('xl/_rels/workbook.xml.rels')!.async('uint8array'),'xl/_rels/workbook.xml.rels'),removed:string[]=[];
  for(const rel of Array.from(rels.documentElement.children))if(rel.getAttribute('Type')?.endsWith('/calcChain')){const target=relativePart('xl/workbook.xml',rel.getAttribute('Target')??'');removed.push('/'+target);zip.remove(target);rel.remove();}
  if(removed.length){zip.file('xl/_rels/workbook.xml.rels',serialize(rels));const types=parse(await zip.file('[Content_Types].xml')!.async('uint8array'),'[Content_Types].xml');for(const entry of Array.from(types.documentElement.children))if(removed.includes(entry.getAttribute('PartName')??''))entry.remove();zip.file('[Content_Types].xml',serialize(types));}
  // Caches stay intact, but Excel is asked to refresh them from the edited cells.
  for(const file of Object.values(zip.files))if(/^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/.test(file.name)){const doc=parse(await file.async('uint8array'),file.name);doc.documentElement.setAttribute('refreshOnLoad','1');zip.file(file.name,serialize(doc));}
}

/** Overlay supported edits onto original OOXML; do not merge opaque references into a rebuilt book. */
export async function preserveSpreadsheet(workbook:IWorkbookData,generated:JSZip):Promise<Uint8Array|undefined> {
  const data=workbook.custom?.officer?.preservation as SpreadsheetPreservation|undefined;if(!data)return;
  if(data.version!==1||typeof data.archiveBase64!=='string'||data.archiveBase64.length>Math.ceil(MAX_BYTES/3)*4||!data.baseline||!data.paths)invalid('보존 정보가 올바르지 않습니다.');
  if(data.invalidReason)invalid('시트 구조 변경');
  const current=snapshot(workbook),before=data.baseline;
  const changes=data.edits?.length || data.growth?.length ? new WorkbookEdits(before.structure.sheets,data.edits ?? [],data.tables,data.growth) : undefined;
  checkStructure(before.structure,current.structure,changes);
  checkResources(before.resources,current.resources,changes);
  let binary:string;try{binary=atob(data.archiveBase64);}catch{invalid('원본 보존 데이터를 읽지 못했습니다.');}
  const bytes=Uint8Array.from(binary!,char=>char.charCodeAt(0));if(bytes.length>MAX_BYTES)invalid('원본 파일이 32MB를 넘었습니다.');
  const zip=await JSZip.loadAsync(bytes);
  const files=Object.values(zip.files);if(files.length>10000||files.reduce((sum,file)=>sum+Number((file as unknown as Json)._data?.uncompressedSize??0),0)>160*1024*1024)invalid('압축을 푼 원본 파일이 너무 큽니다.');
  const stylesSource=await zip.file('xl/styles.xml')?.async('uint8array'),stylesGenerated=await generated.file('xl/styles.xml')?.async('uint8array');
  let mappedStyles:Map<number,number>|undefined,styleDoc:Document|undefined;
  const mergedStyles=new Map<string,string>();
  const mapStyle=(index:number,originalIndex:number,prior:Json,value:Json)=>{
    if(!mappedStyles) {
      if(!stylesSource||!stylesGenerated)invalid('원본 서식 파트를 확인하지 못했습니다.');
      styleDoc=parse(stylesSource,'xl/styles.xml');
      mappedStyles=appendStyles(styleDoc,parse(stylesGenerated,'generated/xl/styles.xml'));
    }
    const mapped=mappedStyles.get(index);
    if(mapped===undefined)invalid('새 셀 서식 번호를 확인하지 못했습니다.');
    const key=stable([originalIndex,index,prior,value]);
    let result=mergedStyles.get(key);
    if(result===undefined){
      result=String(mergedStyle(styleDoc!,originalIndex,mapped,prior,value));
      mergedStyles.set(key,result);
    }
    return result;
  };
  const stringsXml=await generated.file('xl/sharedStrings.xml')?.async('uint8array'),strings=stringsXml?children(parse(stringsXml,'generated/xl/sharedStrings.xml').documentElement,'si'):[];
  const plans=changes ? await projectObjects(zip,data.paths,changes,current.sheets,before.sheets) : undefined;
  let changed=!!changes;
  for(const [index,id] of workbook.sheetOrder.entries()){
    const path=data.paths[id],originalFile=zip.file(path),newFile=generated.file(`xl/worksheets/sheet${index+1}.xml`);if(!originalFile||!newFile)invalid('원본 시트 연결을 확인하지 못했습니다.');
    const original=parse(await originalFile!.async('uint8array'),path),next=parse(await newFile!.async('uint8array'),newFile!.name),root=original.documentElement,sheetData=child(root,'sheetData');if(!sheetData)invalid('원본 셀 데이터를 찾지 못했습니다.');
    const grid=changes?.sheets.get(id),plan=plans?.get(id);
    const baseline=grid?projectSheetBaseline(before.sheets[id],grid):before.sheets[id],now=current.sheets[id];if(!baseline||!now)invalid('기준 시트 데이터를 찾지 못했습니다.');
    let sheetChanged=!!(grid && changes && projectWorksheet(root,sheetData,grid,changes,baseline,now));
    if(grid && changes && await projectPackageLinks(zip,path,root,grid,changes))sheetChanged=true;
    if(grid?.changed&&!eq(before.structure.sheets[index].freeze,current.structure.sheets[index].freeze)){
      updateFrozenPane(root,current.structure.sheets[index].freeze);
    }
    const oldCells=new Map(Array.from(original.getElementsByTagNameNS('*','c')).map(cell=>[cell.getAttribute('r')!,cell])),newCells=new Map(Array.from(next.getElementsByTagNameNS('*','c')).map(cell=>[cell.getAttribute('r')!,cell]));
    const writer=sheetWriter(sheetData,oldCells);
    const generatedRows=new Map(Array.from(next.getElementsByTagNameNS('*','row')).map(row=>[Number(row.getAttribute('r')),row]));
    const protectedObjects=await protectedObjectRanges(zip,path);
    const addresses=new Set([...Object.keys(baseline.cells),...Object.keys(now.cells)]),sharedGroups=new Set<string>();
    const blockedRanges=Array.from(oldCells.values()).flatMap(cell=>{const formula=child(cell,'f');return formula&&['array','dataTable'].includes(formula.getAttribute('t')??'')?[XLSX.utils.decode_range(formula.getAttribute('ref')??cell.getAttribute('r')!)]:[];});
    for(const address of addresses){const formula=child(oldCells.get(address)??root,'f');if(formula?.getAttribute('t')==='shared'&&!eq(baseline.cells[address]?.value,now.cells[address]?.value))sharedGroups.add(formula.getAttribute('si')??'');}
    for(const address of addresses){
      const prior=baseline.cells[address]??{value:{v:null,t:null,f:null,ft:null,ref:null},style:{},extra:{}},value=now.cells[address]??{value:{v:null,t:null,f:null,ft:null,ref:null},style:{},extra:{}};
      const old=oldCells.get(address),newCell=newCells.get(address),sharedFormula=child(old??root,'f'),shared=sharedFormula?.getAttribute('t')==='shared'&&sharedGroups.has(sharedFormula.getAttribute('si')??'');
      const formulaResult=!!sharedFormula && !!prior.value.f && prior.value.f===value.value.f;
      // If the formula engine cannot evaluate a structured or external reference,
      // preserve the original formula and Excel cache until the next recalculation.
      const unsupportedResult=formulaResult && /\[|_xlfn\./i.test(prior.value.f) &&
        /^#(?:NAME\?|VALUE!|REF!|N\/A|ERROR!|CALC!)/.test(String(value.value.v));
      const valueChanged=!unsupportedResult&&!eq(prior.value,value.value),styleChanged=!eq(prior.style,value.style);
      if(!eq(prior.extra,value.extra))invalid(`${address}의 메모·하이퍼링크·보호 정보를 변경했습니다.`);
      if(!valueChanged&&!styleChanged&&!shared)continue;
      if(valueChanged&&(old?.hasAttribute('cm')||old?.hasAttribute('vm')))invalid(`${address}에 연결된 확장 셀 데이터는 수정할 수 없습니다.`);
      const position=XLSX.utils.decode_cell(address);if(valueChanged&&blockedRanges.some(range=>inRange(position,range)))invalid(`${address}는 배열·데이터 표 수식 범위에 있어 수정할 수 없습니다.`);
      if(valueChanged&&!plan?.headers.has(address))for(const object of protectedObjects){
        if(!inRange(position,object.range))continue;
        if(object.protectFormulaResult&&formulaResult)continue;
        if(object.formulaOnly&&(prior.value.f===value.value.f || grid?.inserted('row',position.r) ||
          plan?.appended?.some(rect=>inRange(position,rect))))continue;
        invalid(`${address}는 ${object.reason}이므로 내용을 변경할 수 없습니다.`);
      }
      const target=writer.cell(address);
      if(valueChanged||shared) {
        const converted=newCell?inlineGeneratedCell(newCell,strings,original):undefined;
        setAttributes(target,converted,['t']);
        // A recalculated result does not replace the source formula or its
        // attributes. A newly typed formula, however, is already in final coordinates.
        const retain=!!(formulaResult&&!shared), tags=retain?['v','is']:['f','v','is'];
        if(value.value.f && /^#(?:DIV\/0!|REF!|NAME\?|N\/A|NULL!|NUM!|VALUE!)$/.test(String(value.value.v))) target.setAttribute('t','e');
        for(const entry of Array.from(target.children))if(tags.includes(entry.localName))entry.remove();
        for(const entry of Array.from(converted?.children??[]))if(tags.includes(entry.localName))target.insertBefore(original.importNode(entry,true),child(target,'extLst')??null);
      }
      if(styleChanged)target.setAttribute('s',mapStyle(Number(newCell?.getAttribute('s')??0),Number(old?.getAttribute('s')??target.parentElement?.getAttribute('s')??columnAt(child(root,'cols'),position.c+1)?.getAttribute('style')??0),prior.style,value.style));
      sheetChanged=true;
    }
    for(const key of new Set([...Object.keys(baseline.rows),...Object.keys(now.rows)])){
      const prior=baseline.rows[key],value=now.rows[key];if(eq(prior,value))continue;const rowIndex=Number(key)+1,target=writer.row(rowIndex),source=generatedRows.get(rowIndex);
      setAttributes(target,source,['ht','customHeight','hidden','outlineLevel','collapsed']);if(!eq(prior?.style??{},value?.style??{})){target.setAttribute('s',mapStyle(Number(source?.getAttribute('s')??0),Number(target.getAttribute('s')??0),prior?.style??{},value?.style??{}));target.setAttribute('customFormat','1');}sheetChanged=true;
    }
    for(const key of new Set([...Object.keys(baseline.columns),...Object.keys(now.columns)])){
      const prior=baseline.columns[key],value=now.columns[key];if(eq(prior,value))continue;let cols=child(root,'cols');if(!cols){cols=original.createElementNS(NS,'cols');root.insertBefore(cols,sheetData!);}const target=ensureColumn(original,cols,Number(key)+1),source=columnAt(child(next.documentElement,'cols'),Number(key)+1);
      setAttributes(target,source,['width','customWidth','hidden','outlineLevel','collapsed','bestFit']);if(!eq(prior?.style??{},value?.style??{}))target.setAttribute('style',mapStyle(Number(source?.getAttribute('style')??0),Number(target.getAttribute('style')??0),prior?.style??{},value?.style??{}));sheetChanged=true;
    }
    if(plan)writeTableCells(plan,writer.cell);
    if(sheetChanged){
      updateDimension(root,next.documentElement,oldCells);
      zip.file(path,serialize(original));changed=true;
    }
  }
  // Source values can change without an insertion. Refresh linked chart
  // caches, even when the chart lives on another, unedited worksheet.
  if(!changes&&changed){
    const seen=new Set<string>(),staticGrid=new WorkbookEdits(before.structure.sheets,[]);
    for(const drawing of drawingData(workbook.custom).items){
      const part=drawing.origin?.part;
      if(drawing.kind!=='chart'||!part||drawing.deleted||seen.has(part))continue;
      seen.add(part);
      const doc=await readPart(zip,part);
      if(projectChart(doc.documentElement,staticGrid.sheets.get(drawing.sheetId),staticGrid,current.sheets,before.sheets))
        zip.file(part,serialize(doc));
    }
  }
  if(await writeDrawings(zip,workbook,data.paths))changed=true;
  if(!changed)return bytes;
  if(styleDoc)zip.file('xl/styles.xml',serialize(styleDoc));
  await invalidateCalculationCache(zip);
  const result=await zip.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:6}});if(result.length>MAX_BYTES)throw new Error('저장할 Excel 파일이 32MB를 초과했습니다.');return result;
}

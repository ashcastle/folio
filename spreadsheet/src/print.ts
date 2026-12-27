import type { IWorkbookData, IStyleData, ICellData, IRange } from '@univerjs/core';
import { SSF } from 'xlsx';
import { anchorBox, drawingData, locate, projectedAnchor, sheetSizes, sourcesFor } from './drawing-model';
import { chartSvg, pictureHtml } from './drawing-render';
import { projectedChart } from './drawing-data';

const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
const color=(value:unknown)=>typeof value==='string'&&/^(?:#[0-9a-f]{3,8}|rgba?\([\d.,%\s]+\))$/i.test(value)?value:undefined;
const styleOf=(book:IWorkbookData,value:ICellData['s']):IStyleData=>typeof value==='string'?book.styles[value]??{}:value??{};
function css(style:IStyleData){
  const result:string[]=[];
  if(style.bl)result.push('font-weight:bold');if(style.it)result.push('font-style:italic');
  if(style.ul?.s||style.st?.s)result.push(`text-decoration:${[style.ul?.s?'underline':'',style.st?.s?'line-through':''].filter(Boolean).join(' ')}`);
  if(style.fs&&Number.isFinite(style.fs))result.push(`font-size:${Math.min(96,Math.max(6,style.fs))}pt`);
  if(style.ff&&/^[\p{L}\p{N} _-]{1,80}$/u.test(style.ff))result.push(`font-family:'${style.ff}',sans-serif`);
  if(color(style.bg?.rgb))result.push(`background:${color(style.bg?.rgb)}`);
  if(color(style.cl?.rgb))result.push(`color:${color(style.cl?.rgb)}`);
  if(style.ht)result.push(`text-align:${({1:'left',2:'center',3:'right',4:'justify',5:'justify',6:'justify'} as Record<number,string>)[style.ht]??'left'}`);
  if(style.vt)result.push(`vertical-align:${({1:'top',2:'middle',3:'bottom'} as Record<number,string>)[style.vt]??'middle'}`);
  for(const [key,name]of [['t','top'],['r','right'],['b','bottom'],['l','left']]as const){const border=style.bd?.[key];if(border){const width=border.s===7?3:[8,9,10,11,12].includes(border.s)?2:border.s===13?3:1,pattern=border.s===7?'double':border.s===3?'dotted':[4,5,6,9,10,11,12].includes(border.s)?'dashed':'solid';result.push(`border-${name}:${width}px ${pattern} ${color(border.cl?.rgb)??'#333'}`);}}
  return result.join(';');
}
function text(cell:ICellData|undefined,style:IStyleData,book:IWorkbookData){
  if(!cell)return '';
  if(cell.p?.body?.dataStream)return cell.p.body.dataStream.replace(/\r?\n$/,'');
  if(typeof cell.v==='number'&&style.n?.pattern){try{return SSF.format(style.n.pattern,cell.v,{date1904:book.dateSystem==='date1904'});}catch{}}
  return cell.v??cell.f??'';
}
/** Standalone, script-free print output. Limit sparse ranges before creating an HTML table. */
export interface SpreadsheetPrintOptions {
  scope?: 'all'|'active'|'selection';
  orientation?: 'portrait'|'landscape';
  gridlines?: boolean;
  sheetNames?: boolean;
  activeSheetId?: string;
  selection?: IRange;
}
export function spreadsheetPrintHtml(book:IWorkbookData,options:SpreadsheetPrintOptions={}){
  const scope=options.scope??'all';
  if(scope!=='all'&&!options.activeSheetId)throw new Error('인쇄할 시트를 선택하세요.');
  if(scope==='selection'&&!options.selection)throw new Error('인쇄할 셀 범위를 선택하세요.');
  const sections:string[]=[];
  const {items,edits}=drawingData(book.custom),sources=sourcesFor(book);
  for(const id of book.sheetOrder){
    const sheet=book.sheets[id];if(!sheet||sheet.hidden||(scope!=='all'&&id!==options.activeSheetId))continue;
    let endRow=0,endColumn=0;
    for(const [r,row]of Object.entries(sheet.cellData??{}))for(const c of Object.keys(row)){endRow=Math.max(endRow,Number(r));endColumn=Math.max(endColumn,Number(c));}
    for(const merge of sheet.mergeData??[]){endRow=Math.max(endRow,merge.endRow);endColumn=Math.max(endColumn,merge.endColumn);}
    const selected=scope==='selection'?options.selection:undefined;
    const startRow=selected?.startRow??0,startColumn=selected?.startColumn??0;
    const grid=sheetSizes(sheet);
    const objects=items.filter(i=>!i.deleted&&i.sheetId===id).map(item=>({item,box:anchorBox(projectedAnchor(item,edits),grid)}));
    // A picture/chart can be the only content in a sheet, or extend beyond
    // the last filled cell. Do not expand a user-specified print selection.
    if(!selected)for(const {box} of objects){
      endColumn=Math.max(endColumn,locate(grid.x,box.x+box.w-.01));
      endRow=Math.max(endRow,locate(grid.y,box.y+box.h-.01));
    }
    if(selected){endRow=selected.endRow;endColumn=selected.endColumn;}
    if(![startRow,startColumn,endRow,endColumn].every(Number.isInteger)||startRow<0||startColumn<0||endRow<startRow||endColumn<startColumn)throw new Error('인쇄 범위가 올바르지 않습니다.');
    if(!Number.isFinite(endRow)||!Number.isFinite(endColumn)||(endRow-startRow+1)*(endColumn-startColumn+1)>50000)throw new Error('인쇄 범위가 너무 큽니다. 사용하지 않는 먼 셀을 지우고 다시 인쇄하세요.');
    const rows=Array.from({length:endRow-startRow+1},(_,i)=>i+startRow).filter(i=>!sheet.rowData?.[i]?.hd);
    const cols=Array.from({length:endColumn-startColumn+1},(_,i)=>i+startColumn).filter(i=>!sheet.columnData?.[i]?.hd);
    const covered=new Set<string>(),merges=new Map<string,{rows:number;cols:number}>();
    for(const merge of sheet.mergeData??[]){
      const mr=rows.filter(r=>r>=merge.startRow&&r<=merge.endRow),mc=cols.filter(c=>c>=merge.startColumn&&c<=merge.endColumn);if(!mr.length||!mc.length)continue;
      merges.set(`${mr[0]}:${mc[0]}`,{rows:mr.length,cols:mc.length});
      for(const r of mr)for(const c of mc)if(r!==mr[0]||c!==mc[0])covered.add(`${r}:${c}`);
    }
    const widths=cols.map(c=>Math.max(10,Math.min(2000,sheet.columnData?.[c]?.w??sheet.defaultColumnWidth??88))),total=widths.reduce((a,b)=>a+b,0);
    const body=rows.map(r=>`<tr style="height:${Math.max(1,Math.min(2000,sheet.rowData?.[r]?.h??sheet.defaultRowHeight??20))}px">${cols.map(c=>{
      const key=`${r}:${c}`;if(covered.has(key))return '';
      const cell=sheet.cellData?.[r]?.[c],merge=merges.get(key);
      const style={...styleOf(book,book.defaultStyle),...styleOf(book,sheet.defaultStyle),...styleOf(book,sheet.columnData?.[c]?.s),...styleOf(book,sheet.rowData?.[r]?.s),...styleOf(book,cell?.s)};
      if(!style.ht&&typeof cell?.v==='number')style.ht=3;
      return `<td${merge?` rowspan="${merge.rows}" colspan="${merge.cols}"`:''} style="${escape(css(style))}">${escape(text(cell,style,book))}</td>`;
    }).join('')}</tr>`).join('');
    const heading=options.sheetNames===false?'':`<h1>${escape(sheet.name??id)}</h1>`;
    const table=`<table><colgroup>${widths.map(w=>`<col style="width:${w/total*100}%">`).join('')}</colgroup><tbody>${body}</tbody></table>`;
    const left=grid.x.at(startColumn),top=grid.y.at(startRow);
    const right=grid.x.at(endColumn+1),bottom=grid.y.at(endRow+1);
    let art='',boxWidth=total,boxHeight=bottom-top;
    for(const {box:{x,y,w,h},item} of objects){
      if(w<=0||h<=0||selected&&(x+w<=left||x>=right||y+h<=top||y>=bottom))continue;
      const html=item.kind==='picture'?pictureHtml(item.picture,item.description):chartSvg(projectedChart(item.chart,edits),sources,w,h,true);
      if(!selected){boxWidth=Math.max(boxWidth,x+w);boxHeight=Math.max(boxHeight,y+h);}
      art+='<div class="sheet-object" style="position:absolute;left:'+(x-left)+'px;top:'+(y-top)+'px;width:'+w+'px;height:'+h+'px">'+html+'</div>';
      if(art.length>60000000)throw Error('인쇄할 개체가 너무 많습니다. 인쇄 범위를 줄여 주세요.');
    }
    const scale=Math.min(1,(options.orientation==='portrait'?186:273)*96/25.4/Math.max(1,boxWidth));
    const style='position:relative;width:'+total+'px;min-height:'+boxHeight+'px;zoom:'+scale+(selected?';overflow:hidden':'');
    sections.push('<section>'+heading+(art?'<div class="sheet-layout" style="'+style+'">'+table+art+'</div>':table)+'</section>');
  }
  if(!sections.length)throw new Error('인쇄할 수 있는 시트가 없습니다.');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"><title>${escape(book.name)}</title><style>@page{size:A4 ${options.orientation==='portrait'?'portrait':'landscape'};margin:12mm}body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact;font:10pt Arial,'Apple SD Gothic Neo',sans-serif;color:#111}section{break-before:page}section:first-child{break-before:auto}h1{font-size:13pt;margin:0 0 6mm}table{border-collapse:collapse;table-layout:fixed;width:100%}td{padding:3px 4px;border:1px solid ${options.gridlines===false?'transparent':'#bbb'};white-space:pre-wrap;overflow-wrap:anywhere;vertical-align:middle}tr{break-inside:avoid}.sheet-layout td{padding:0 3px;line-height:1.15}.sheet-object{break-inside:avoid}</style></head><body>${sections.join('')}</body></html>`;
}

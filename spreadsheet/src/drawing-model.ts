import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { SheetEdits, type AxisEdit } from './xlsx-coordinates';
import { markers } from './xlsx-drawings';
import type { Chart } from './drawing-data';

// Offsets and measurements in editor pixels at 100%. Keep the two-cell
// relationship to the grid, even if a later edit changes row or column sizes.
export const EMU = 9525;
export type Marker = { col:number; row:number; x:number; y:number };
export type Box = { x:number; y:number; w:number; h:number };
export type Placement = 'twoCell' | 'oneCell' | 'absolute';
export type Anchor = { from:Marker; to?:Marker; w:number; h:number; mode:Placement; at:number };
export type Picture = {
  src:string; crop:[number,number,number,number]; opacity:number;
  angle:number; flipH:boolean; flipV:boolean;
};
export type Change = 'position'|'picture'|'replace'|'labels'|'colors'|'legend'|'title'|'xTitle'|'yTitle'|'source'|'plot'|'order'|'name'|'ratio';
export type Drawing = {
  id:string; sheetId:string; name:string; description:string; locked:boolean; anchor:Anchor;
  // XML sibling index, not cNvPr/@id (some producers repeat IDs).
  origin?:{ drawing:string; index:number; part?:string; relation?:string };
  // A copy gets its own anchor and an independent native chart. Keep the
  // original chart part as a template so styles and combo series survive.
  template?:string;
  changes?:Partial<Record<Change,true>>; deleted?:boolean;
} & ({kind:'picture';picture:Picture}|{kind:'chart';chart:Chart});
export type DrawingData = { items:Drawing[]; edits:AxisEdit[] };
export type SheetSource = {
  id:string; name:string; rows:number; cols:number;
  cell:(row:number,col:number)=>ICellData|undefined;
  pattern?:(row:number,col:number)=>string|undefined;
  date1904?:boolean;
  hidden:(row:number,col:number)=>boolean;
};
export type Sources = Map<string,SheetSource>;
export function drawingData(metadata:IWorkbookData['custom']):DrawingData {
  const data=metadata?.officer;
  return {items:data?.drawings??[],edits:data?.preservation?.edits??data?.drawingJournal?.edits??[]};
}
export function sourcesFor(book:IWorkbookData):Sources {
  const sources:Sources=new Map();
  for(const id of book.sheetOrder){
    const sheet=book.sheets[id];if(!sheet)continue;
    sources.set(id,{id,name:sheet.name??id,rows:sheet.rowCount??1000,cols:sheet.columnCount??26,date1904:book.dateSystem==='date1904',
      pattern:(r,c)=>{
        for(const style of [sheet.cellData?.[r]?.[c]?.s,sheet.rowData?.[r]?.s,sheet.columnData?.[c]?.s,sheet.defaultStyle,book.defaultStyle]){
          const fmt=(typeof style==='string'?book.styles?.[style]:style)?.n?.pattern;
          if(fmt)return fmt;
        }
      },
      cell:(r,c)=>sheet.cellData?.[r]?.[c]??undefined,
      hidden:(r,c)=>!!(sheet.rowData?.[r]?.hd||sheet.columnData?.[c]?.hd)});
  }
  return sources;
}
export const clamp=(v:number,min:number,max:number)=>Math.min(Math.max(Number.isFinite(v)?v:min,min),max);
export function marked<T extends Drawing>(item:T,...fields:Change[]):T {
  const changes={...item.changes};
  for (const field of fields)changes[field]=true;
  return {...item,changes};
}

export function projectedAnchor(item:Drawing,edits:AxisEdit[]):Anchor {
  const a=item.anchor;
  if (a.mode==='absolute'||a.at>=edits.length) return a;
  const grid=new SheetEdits(item.sheetId,'',edits.slice(a.at).filter(edit=>edit.sheetId===item.sheetId));
  if(!grid.changed)return a;
  const row=markers(grid,'row',a.from.row,a.to?.row,a.mode==='twoCell');
  const col=markers(grid,'col',a.from.col,a.to?.col,a.mode==='twoCell');
  return {...a,at:edits.length,from:{...a.from,row:row.from,col:col.from},
    to:a.to&&{...a.to,row:row.to!,col:col.to!}};
}

// The renderer already provides cumulative sizes (including hidden cells).
// For export and print use sparse overrides to avoid expanding distant rows.
export interface AxisSizes { at:(index:number)=>number; count:number }
export interface GridSizes { x:AxisSizes; y:AxisSizes }
export function renderSizes(edges:number[],fallback:number):AxisSizes {
  return {count:edges.length,at(i){return i<=0?0:i<=edges.length?edges[i-1]:(edges.at(-1)??0)+(i-edges.length)*fallback;}};
}
function sparseSizes(count:number,base:number,entries:[number,number][]):AxisSizes {
  const keys:number[]=[], sums:number[]=[0];
  for(const [index,size] of entries.sort((a,b)=>a[0]-b[0])){
    if(size===base||!Number.isFinite(size))continue;
    keys.push(index);sums.push(sums.at(-1)!+size-base);
  }
  return {count,at(i){
    let lo=0,hi=keys.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(keys[mid]<i)lo=mid+1;else hi=mid;}
    return i*base+sums[lo];
  }};
}
export function sheetSizes(sheet:Partial<IWorksheetData>):GridSizes{
  const w=sheet.defaultColumnWidth||64,h=sheet.defaultRowHeight||20;
  return {
    x:sparseSizes(sheet.columnCount??26,w,Object.entries(sheet.columnData??{}).map(([k,v])=>[+k,v?.hd?0:v?.w??w])),
    y:sparseSizes(sheet.rowCount??1000,h,Object.entries(sheet.rowData??{}).map(([k,v])=>[+k,v?.hd?0:v?.ia&&v.ah?v.ah:v?.h??h])),
  };
}
export function locate(axis:AxisSizes,px:number) {
  let lo=0,hi=Math.max(1,axis.count);
  while(lo+1<hi){const mid=(lo+hi)>>>1;if(axis.at(mid)<=px)lo=mid;else hi=mid;}
  return lo;
}
export function markerAt(sizes:GridSizes,x:number,y:number):Marker {
  const col=locate(sizes.x,x),row=locate(sizes.y,y);
  return {col,row,x:x-sizes.x.at(col),y:y-sizes.y.at(row)};
}
export function anchorBox(a:Anchor,grid:GridSizes):Box {
  if(a.mode==='absolute'&&!a.to)return {x:a.from.x,y:a.from.y,w:a.w,h:a.h};
  const x=grid.x.at(a.from.col)+a.from.x,y=grid.y.at(a.from.row)+a.from.y;
  const w=a.to?grid.x.at(a.to.col)+a.to.x-x:a.w;
  const h=a.to?grid.y.at(a.to.row)+a.to.y-y:a.h;
  return {x,y,w:Math.max(0,w),h:Math.max(0,h)};
}
export function anchorAt(box:Box,grid:GridSizes,mode:Placement,at:number):Anchor {
  const {x,y,w,h}=box;
  const from=mode==='absolute'?{row:0,col:0,x,y}:markerAt(grid,x,y);
  const to=mode==='twoCell'?markerAt(grid,x+w,y+h):undefined;
  return {from,to,w,h,mode,at};
}
export function positioned(item:Drawing,box:Box,grid:GridSizes,at:number,mode=item.anchor.mode):Drawing {
  return marked({...item,anchor:anchorAt(box,grid,mode,at)},'position');
}
export function moveBox(box:Box,dx:number,dy:number,grid:GridSizes):Box {
  return {...box,x:clamp(box.x+dx,0,Math.max(0,grid.x.at(grid.x.count)-12)),
    y:clamp(box.y+dy,0,Math.max(0,grid.y.at(grid.y.count)-12))};
}
export function resizeBox(box:Box,edge:string,dx:number,dy:number,lock:boolean):Box {
  const left=edge.includes('w'),top=edge.includes('n'),horizontal=left||edge.includes('e'),vertical=top||edge.includes('s');
  const maxW=left?box.x+box.w:16384,maxH=top?box.y+box.h:16384;
  let w=horizontal?clamp(box.w+(left?-dx:dx),12,maxW):box.w;
  let h=vertical?clamp(box.h+(top?-dy:dy),12,maxH):box.h;
  if(lock&&box.w>0&&box.h>0){
    const ratio=!vertical||horizontal&&Math.abs(w/box.w-1)>Math.abs(h/box.h-1)?w/box.w:h/box.h;
    const scale=clamp(ratio,12/Math.min(box.h,box.w),Math.min(maxW/box.w,maxH/box.h));
    w=box.w*scale;h=box.h*scale;
  }
  return {x:left?box.x+box.w-w:box.x,y:top?box.y+box.h-h:box.y,w,h};
}
export const blankPicture=(src:string):Picture=>({src,crop:[0,0,0,0],opacity:100,angle:0,flipH:false,flipV:false});
export const pictureSource=(src:string)=>/^data:image\/(?:png|jpeg|gif|bmp|webp);base64,[a-zA-Z0-9+/]+=*$/.test(src)?src:'';
export const escapeMarkup=(s:unknown)=>String(s??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/[<>&"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));

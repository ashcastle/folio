import { CommandType, type ICommandService, type IUndoRedoService, type IUniverInstanceService, type Workbook } from '@univerjs/core';
import type { FWorkbook } from '@univerjs/sheets/facade';
import { expandToContinuousRange } from '@univerjs/sheets';
import { dataUrl } from './drawing-import';
import { defaultData } from './drawing-data';
import { anchorAt, blankPicture, clamp, drawingData, type Box, type Drawing, type GridSizes, type Sources } from './drawing-model';

export const changeDrawingsId='sheet.mutation.officer-drawings';
type Change={unitId:string;subUnitId:string;items:Drawing[]};

// Share the engine's undo stack. Only replace the drawing list; in particular
// Undo must never restore an older copy of cell metadata or the edit journal.
export function installDrawingHistory(commands:ICommandService,history:IUndoRedoService,instances:IUniverInstanceService) {
  commands.registerCommand({
    id:changeDrawingsId,type:CommandType.MUTATION,
    handler(_accessor,params){
      const {unitId,items}=params as Change;
      const book=instances.getUnit<Workbook>(unitId);if(!book)return false;
      const meta=book.getCustomMetadata();
      book.setCustomMetadata({...meta,officer:{...meta?.officer,drawings:items}});
      return true;
    },
  });
  return (book:FWorkbook,items:Drawing[])=>{
    const unitId=book.getId(),subUnitId=book.getActiveSheet().getSheetId();
    const previous=drawingData(book.getCustomMetadata()).items;
    const action=(list:Drawing[])=>({id:changeDrawingsId,params:{unitId,subUnitId,items:list}});
    instances.focusUnit(unitId);
    const change=action(items);
    if(!commands.syncExecuteCommand(change.id,change.params))throw Error('개체 변경을 적용하지 못했습니다.');
    history.pushUndoRedo({unitID:unitId,undoMutations:[action(previous)],redoMutations:[change]});
  };
}
export function liveSources(book:FWorkbook):Sources {
  const sources:Sources=new Map();
  for(const s of book.getSheets()){
    const model=s.getSheet(),id=s.getSheetId();
    sources.set(id,{id,name:s.getSheetName(),rows:s.getMaxRows(),cols:s.getMaxColumns(),date1904:book.getWorkbook().getDateSystem()==='date1904',
      pattern:(r,c)=>model.getCellStyle(r,c)?.n?.pattern,
      cell:(r,c)=>model.getCellRaw(r,c)??undefined,
      hidden:(r,c)=>!model.getRowVisible(r)||model.isRowFiltered(r)||!model.getColVisible(c)});
  }
  return sources;
}
export function suggestedRange(book:FWorkbook,sources:Sources){
  const sheet=book.getActiveSheet(),s=sources.get(sheet.getSheetId())!;
  let rect=(sheet.getActiveRange()??sheet.getRange('A1')).getRange();
  if(rect.startRow===rect.endRow&&rect.startColumn===rect.endColumn)
    rect=expandToContinuousRange(rect,{left:true,up:true,right:true,down:true},sheet.getSheet());
  return defaultData(s,{s:{r:rect.startRow,c:rect.startColumn},e:{r:rect.endRow,c:rect.endColumn}});
}
export function objectName(items:Drawing[],sheetId:string,kind:Drawing['kind']){
  const names=new Set(items.filter(i=>i.sheetId===sheetId&&!i.deleted).map(i=>i.name));
  const base=kind==='picture'?'그림 ':'차트 ';
  let n=1;while(names.has(base+n))n++;
  return base+n;
}
export function newItem(book:FWorkbook,box:Box,grid:GridSizes,kind:Drawing['kind']) {
  const {items,edits}=drawingData(book.getCustomMetadata()),sheetId=book.getActiveSheet().getSheetId();
  return {id:crypto.randomUUID(),sheetId,anchor:anchorAt(box,grid,kind==='picture'?'oneCell':'twoCell',edits.length),
    name:objectName(items,sheetId,kind),description:'',locked:kind==='picture'};
}
export async function localImage(file:File) {
  if(!file.size||file.size>16*1024*1024)throw Error('16MB 이하의 이미지 파일을 선택하세요.');
  const src=dataUrl(new Uint8Array(await file.arrayBuffer()));
  if(!src)throw Error('PNG, JPEG, GIF, BMP, WebP 그림을 선택하세요.');
  const image=new Image();
  image.src=src;
  try{await image.decode();}catch{throw Error('그림 파일을 읽을 수 없습니다.');}
  const w=image.naturalWidth,h=image.naturalHeight;
  if(!w||!h||w*h>48000000)throw Error('4,800만 화소 이하의 그림을 선택하세요.');
  const scale=Math.min(1,540/w,360/h);
  let picture=blankPicture(src);
  // Older Excel versions have no WebP/BMP support. Keep the original PNG,
  // JPEG and GIF bytes; losslessly transcode the other decoded formats.
  if(/^data:image\/(webp|bmp);/.test(src)){
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');if(!ctx)throw Error('그림을 변환하지 못했습니다.');
    ctx.drawImage(image,0,0);
    const png=canvas.toDataURL('image/png');canvas.width=0;
    if(!png.startsWith('data:image/png;')||png.length>22*1024*1024)throw Error('저장할 그림이 너무 큽니다.');
    picture=blankPicture(png);
  }
  return {picture,w:clamp(Math.round(w*scale),8,540),h:clamp(Math.round(h*scale),8,360)};
}

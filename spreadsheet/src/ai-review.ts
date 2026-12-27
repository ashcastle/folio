import { forwardDocumentFrameShortcut } from '../../src/document-frame-shortcuts';
import type { FWorkbook } from '@univerjs/sheets/facade';
import type { ToolCall } from '../../src/ai-tool-types';
import { spreadsheetCell } from '../../src/spreadsheet-tools';
import type { SpreadsheetShortcut } from '../../src/spreadsheet-editor';
import type {} from '@univerjs/sheets-ui/facade';

const allowed=new Set(['create_sheet','rename_sheet','set_cells','format_cells','insert_rows','delete_rows','insert_columns','delete_columns','merge_cells','unmerge_cells','set_column_width','set_row_height','freeze_panes']);

/** Selection/scroll are view operations; do not commit an in-progress cell edit. */
export function focusSpreadsheetAiChange(book:FWorkbook,call:ToolCall):void {
  if(!allowed.has(call.name))throw new Error('허용하지 않은 스프레드시트 도구입니다.');
  const a=call.arguments;
  // A new sheet exists only in the proposal until the selected changes apply.
  if(call.name==='create_sheet')return;
  const sheet=book.getSheets().find(sheet=>sheet.getSheetName().toLocaleLowerCase()===String(a.sheet).toLocaleLowerCase());
  if(!sheet)return;
  const rows=sheet.getMaxRows(),columns=sheet.getMaxColumns();
  let row=0,column=0,height=1,width=1;
  if(call.name==='set_cells'){
    const start=spreadsheetCell(a.startCell),values=a.values as unknown[][];
    if(!Array.isArray(values)||!values.length||!Array.isArray(values[0])||!values[0].length)throw new Error('변경할 셀 범위를 찾지 못했습니다.');
    row=start.row-1;column=start.column-1;height=values.length;width=values[0].length;
  }else if(['format_cells','merge_cells','unmerge_cells'].includes(call.name)){
    const parts=String(a.range).split(':');
    if(parts.length>2)throw new Error('변경할 셀 범위를 찾지 못했습니다.');
    const start=spreadsheetCell(parts[0]),end=spreadsheetCell(parts[1]??parts[0]);
    row=start.row-1;column=start.column-1;height=end.row-start.row+1;width=end.column-start.column+1;
  }else if(/rows|row_height/.test(call.name)){
    row=Number(a.start)-1;height=Number(a.count);width=columns;
  }else if(/columns|column_width/.test(call.name)){
    column=Number(a.start)-1;width=Number(a.count);height=rows;
  }else if(call.name==='freeze_panes'){
    height=Math.max(1,Number(a.rows));width=Math.max(1,Number(a.columns));
  }
  if([row,column,height,width].some(value=>!Number.isSafeInteger(value))||row<0||column<0||height<1||width<1)throw new Error('변경할 셀 범위를 찾지 못했습니다.');
  // Insertions can point just beyond the current sheet; show the last existing
  // cell as the insertion anchor without expanding rows or columns.
  row=Math.min(row,rows-1);column=Math.min(column,columns-1);
  height=Math.min(height,rows-row);width=Math.min(width,columns-column);
  sheet.activate();
  sheet.setActiveSelection(sheet.getRange(row,column,height,width));
  sheet.scrollToCell(row,column,0);
}

export function forwardSpreadsheetShortcut(event:KeyboardEvent,emit:(action:SpreadsheetShortcut)=>void,composing=false,reviewActive=false,root:Document=document):void {
  forwardDocumentFrameShortcut(event,emit,composing,reviewActive,root);
}

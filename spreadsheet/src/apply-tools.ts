import { CellValueType, covertCellValue, type IUndoRedoService } from '@univerjs/core';
import type { FWorkbook } from '@univerjs/sheets/facade';
import type { ToolCall } from '../../src/ai-tool-types';
import { validateSpreadsheetTools, spreadsheetCell } from '../../src/spreadsheet-tools';
import '@univerjs/sheets-numfmt/facade';

function apply(book:FWorkbook,call:ToolCall){
  const a=call.arguments;
  if(call.name==='create_sheet'){book.insertSheet(String(a.name),{sheet:{rowCount:Number(a.rows),columnCount:Number(a.columns),defaultColumnWidth:88,defaultRowHeight:24}});return;}
  const sheet=book.getSheets().find(sheet=>sheet.getSheetName().toLocaleLowerCase()===String(a.sheet).toLocaleLowerCase());
  if(!sheet)throw new Error(`시트를 찾을 수 없습니다: ${a.sheet}`);
  const start=Number(a.start)-1,count=Number(a.count);
  switch(call.name){
    case 'rename_sheet':sheet.setName(String(a.name));break;
    case 'set_cells':{
      const position=spreadsheetCell(a.startCell),values=a.values as (string|number|boolean|null)[][];
      // Tool arguments already distinguish strings from numbers. Passing a
      // product code to the interactive parser can silently turn it into a date.
      sheet.getRange(position.row-1,position.column-1,values.length,values[0].length).setValues(values.map(row=>row.map(value=>{
        if(value===null)return {v:null,f:null,p:null,si:null};
        if(typeof value==='string'&&!value.startsWith('='))return {v:value,t:CellValueType.STRING,f:null,p:null,si:null};
        return covertCellValue(value);
      })));
      break;
    }
    case 'format_cells':{
      const range=sheet.getRange(String(a.range));
      if(a.bold!==undefined)range.setFontWeight(a.bold?'bold':'normal');
      if(a.italic!==undefined)range.setFontStyle(a.italic?'italic':'normal');
      if(a.fontSize!==undefined)range.setFontSize(Number(a.fontSize));
      if(a.color!==undefined)range.setFontColor(String(a.color));
      if(a.background!==undefined)range.setBackgroundColor(String(a.background));
      if(a.alignment!==undefined)range.setHorizontalAlignment(a.alignment==='right'?'normal':a.alignment as 'left'|'center');
      if(a.numberFormat!==undefined)range.setNumberFormat(String(a.numberFormat));break;
    }
    case 'insert_rows':if(start===sheet.getMaxRows())sheet.insertRowsAfter(start-1,count);else sheet.insertRows(start,count);break;
    case 'delete_rows':sheet.deleteRows(start,count);break;
    case 'insert_columns':if(start===sheet.getMaxColumns())sheet.insertColumnsAfter(start-1,count);else sheet.insertColumns(start,count);break;
    case 'delete_columns':sheet.deleteColumns(start,count);break;
    case 'merge_cells':sheet.getRange(String(a.range)).merge();break;
    case 'unmerge_cells':sheet.getRange(String(a.range)).breakApart();break;
    case 'set_column_width':sheet.setColumnWidths(start,count,Number(a.width));break;
    case 'set_row_height':sheet.setRowHeightsForced(start,count,Number(a.height));break;
    case 'freeze_panes':sheet.setFreeze({startRow:Number(a.rows)||-1,startColumn:Number(a.columns)||-1,ySplit:Number(a.rows),xSplit:Number(a.columns)});break;
    default:throw new Error('허용하지 않은 스프레드시트 도구입니다.');
  }
}

/** A validated batch is a single history item, including structural changes. */
export function applySpreadsheetTools(book:FWorkbook,history:IUndoRedoService,calls:ToolCall[]){
  const valid=validateSpreadsheetTools(book.save(),calls);
  const metadata=book.getCustomMetadata();
  const id=`officer-ai-${crypto.randomUUID()}`,before=history.pitchTopUndoElement();
  const group=history.beginUndoRedoGroup(book.getId(),id,'append');
  try{
    for(const call of valid.calls)apply(book,call);
    group.dispose();
    return valid.changes;
  }catch(error){
    group.dispose();
    const changed=history.pitchTopUndoElement();
    if(changed&&changed!==before&&changed.unitID===book.getId()){
      // rollback removes the failed group, rather than leaving it in Redo.
      changed.id=id;history.rollback(id,book.getId());
      // rollback applies inverse mutations without firing the Undo facade event.
      if(metadata?.officer?.preservation||metadata?.officer?.drawings)book.setCustomMetadata(metadata);
    }
    throw error;
  }
}

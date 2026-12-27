import type { FUniver } from '@univerjs/core/facade';
import { Rectangle } from '@univerjs/core';
import { expandToContinuousRange } from '@univerjs/sheets';
import type {} from '@univerjs/sheets-ui/facade';
import type {} from '@univerjs/sheets-sort/facade';
import type {} from '@univerjs/sheets-filter/facade';
import type {} from '@univerjs/sheets-numfmt/facade';

export const CLIPBOARD_COMMANDS={cut:'univer.command.cut',copy:'univer.command.copy',paste:'univer.command.paste','paste-values':'sheet.command.paste-value'} as const;
const dimension=(value:unknown)=>{const number=Number(value);if(!Number.isFinite(number)||number<4||number>1000)throw new Error('크기는 4~1000px 사이로 입력하세요.');return number;};

export async function executeSpreadsheetCommand(univerAPI:FUniver,id:string,params:Record<string,unknown>={}){
  const book=univerAPI.getActiveWorkbook();if(!book)throw new Error('열린 스프레드시트가 없습니다.');
  const sheet=book.getActiveSheet(),range=sheet.getActiveRange()??sheet.getRange('A1'),rect=range.getRange();
  const rows=rect.endRow-rect.startRow+1,cols=rect.endColumn-rect.startColumn+1;
  const dataRegion=()=>{const bounds=expandToContinuousRange(rect,{left:true,right:true,up:true,down:true},sheet.getSheet());return sheet.getRange(bounds.startRow,bounds.startColumn,bounds.endRow-bounds.startRow+1,bounds.endColumn-bounds.startColumn+1);};
  if(id==='studio-table'){
    const source=rows===1&&cols===1?dataRegion():range;
    const {startRow,startColumn,endRow,endColumn}=source.getRange(),model=sheet.getSheet();
    if(endRow-startRow>=5000||endColumn-startColumn>=256)throw Error('제목과 필요한 셀만 선택하세요.');
    const visibleRows:number[]=[],visibleCols:number[]=[];
    for(let r=startRow;r<=endRow;r++)if(model.getRowVisible(r)&&!model.isRowFiltered(r))visibleRows.push(r);
    for(let c=startColumn;c<=endColumn;c++)if(model.getColVisible(c))visibleCols.push(c);
    if(visibleRows.length<2||!visibleCols.length)throw Error('표 제목과 한 줄 이상의 데이터를 선택하세요.');
    if(visibleRows.length>201||visibleCols.length>100)throw Error('제목과 데이터 200행, 100열까지 선택하세요.');
    const visible=visibleRows.map(r=>{
      const cells=sheet.getRange(r,startColumn,1,endColumn-startColumn+1).getDisplayValues()[0];
      return visibleCols.map(c=>String(cells[c-startColumn]??''));
    });
    if(JSON.stringify(visible).length>1024*1024)throw Error('필요한 셀만 선택해서 다시 시도하세요.');
    return visible;
  }
  const style=range.getCellStyleData();
  if(Object.hasOwn(CLIPBOARD_COMMANDS,id)){
    const command=CLIPBOARD_COMMANDS[id as keyof typeof CLIPBOARD_COMMANDS];
    try{if(!await univerAPI.executeCommand(command))throw new Error('선택한 셀이나 클립보드 내용이 없습니다.');}
    catch(error){throw new Error(`클립보드 작업을 완료하지 못했습니다. 셀을 선택한 뒤 ${id==='cut'?'Cmd/Ctrl+X':id==='copy'?'Cmd/Ctrl+C':'Cmd/Ctrl+V'}도 사용할 수 있습니다. ${error instanceof Error?error.message:''}`);}
    return;
  }
  switch(id){
    case 'undo':case 'edit:undo':book.undo();break;
    case 'redo':case 'edit:redo':book.redo();break;
    case 'search':case 'edit:find-replace':await univerAPI.executeCommand('ui.operation.open-find-dialog');break;
    case 'replace':await univerAPI.executeCommand('ui.operation.open-replace-dialog');break;
    case 'row-add':sheet.insertRowsAfter(rect.endRow,rows);break;
    case 'row-before':sheet.insertRowsBefore(rect.startRow,rows);break;
    case 'row-delete':if(rows>=sheet.getMaxRows())throw new Error('시트에는 행이 하나 이상 있어야 합니다.');sheet.deleteRows(rect.startRow,rows);break;
    case 'col-add':sheet.insertColumnsAfter(rect.endColumn,cols);break;
    case 'col-before':sheet.insertColumnsBefore(rect.startColumn,cols);break;
    case 'col-delete':if(cols>=sheet.getMaxColumns())throw new Error('시트에는 열이 하나 이상 있어야 합니다.');sheet.deleteColumns(rect.startColumn,cols);break;
    case 'row-height':sheet.setRowHeightsForced(rect.startRow,rows,dimension(params.value));break;
    case 'col-width':sheet.setColumnWidths(rect.startColumn,cols,dimension(params.value));break;
    case 'row-auto-height':sheet.setRowAutoHeight(rect.startRow,rows);break;
    case 'col-auto-width':if(!await univerAPI.executeCommand('sheet.command.set-col-auto-width',{unitId:book.getId(),subUnitId:sheet.getSheetId(),ranges:[rect]}))throw new Error('선택한 열의 너비를 자동으로 맞출 수 없습니다.');break;
    case 'clear-contents':range.clearContent();break;
    case 'cell-merge':{
      if(rows*cols<2)throw new Error('병합할 셀을 두 개 이상 선택하세요.');
      if(sheet.getMergedRanges().some(merged=>Rectangle.intersects(rect,merged.getRange())))throw new Error('기존 병합 셀을 먼저 병합 해제한 뒤 선택 영역을 병합하세요.');
      // Await the confirmation before reporting completion; FRange.merge() drops
      // this promise, so a rejected confirmation service would escape our UI.
      await univerAPI.executeCommand('sheet.command.add-worksheet-merge',{unitId:book.getId(),subUnitId:sheet.getSheetId(),selections:[rect],defaultMerge:false});break;
    }
    case 'cell-split':range.breakApart();break;
    case 'sheet-add':book.setActiveSheet(book.insertSheet(undefined,{sheet:{rowCount:1000,columnCount:26,defaultColumnWidth:64,defaultRowHeight:20}}));break;
    case 'sheet-duplicate':book.setActiveSheet(book.duplicateSheet(sheet));break;
    case 'sheet-delete':if(book.getSheets().length<2)throw new Error('시트는 하나 이상 있어야 합니다.');if(!book.deleteSheet(sheet))throw new Error('시트를 삭제할 수 없습니다.');break;
    case 'sheet-rename':{const name=typeof params.name==='string'?params.name.trim():'';if(!name||name.length>31||/[\\/?*\[\]:]/.test(name))throw new Error('시트 이름은 31자 이내로 입력하세요. \\ / ? * [ ] : 문자는 사용할 수 없습니다.');if(book.getSheets().some(other=>other.getSheetId()!==sheet.getSheetId()&&other.getSheetName().toLocaleLowerCase()===name.toLocaleLowerCase()))throw new Error('이미 있는 시트 이름입니다.');sheet.setName(name);break;}
    case 'freeze':if(!rect.startRow&&!rect.startColumn)sheet.setFrozenRows(1);else{sheet.setFrozenRows(rect.startRow);sheet.setFrozenColumns(rect.startColumn);}break;
    case 'unfreeze':sheet.cancelFreeze();break;
    case 'sort-asc':case 'sort-desc':{
      let area=rows*cols===1?dataRegion():range;
      const bounds=area.getRange(),filter=sheet.getFilter()?.getRange().getRange();
      const column=sheet.getSelection()?.getCurrentCell()?.actualColumn??rect.startColumn;
      // An existing filter defines a header unambiguously; custom sort provides an explicit header choice.
      if(params.header===true||filter&&bounds.startRow===filter.startRow&&bounds.startColumn>=filter.startColumn&&bounds.endColumn<=filter.endColumn){if(bounds.endRow===bounds.startRow)throw new Error('정렬할 데이터 행이 없습니다.');area=sheet.getRange(bounds.startRow+1,bounds.startColumn,bounds.endRow-bounds.startRow,bounds.endColumn-bounds.startColumn+1);}
      if(area.getRange().startRow===area.getRange().endRow)throw new Error('정렬할 데이터가 두 행 이상 필요합니다.');
      area.sort({column:Math.max(0,Math.min(column-bounds.startColumn,bounds.endColumn-bounds.startColumn)),ascending:id==='sort-asc'});break;
    }
    case 'sort-custom':await univerAPI.executeCommand('sheet.command.sort-range-custom');break;
    case 'filter':{const filter=sheet.getFilter();if(filter)filter.remove();else{const area=rows*cols===1?dataRegion():range;if(area.getRange().startRow===area.getRange().endRow)throw new Error('제목 행과 데이터 행을 함께 선택하세요.');if(!area.createFilter())throw new Error('선택 영역에 필터를 만들 수 없습니다.');}break;}
    case 'select-all':case 'edit:select-all':sheet.setActiveRange(sheet.getRange(0,0,sheet.getMaxRows(),sheet.getMaxColumns()));break;
    case 'recalculate':univerAPI.getFormula().executeCalculation();await univerAPI.getFormula().onCalculationResultApplied(15000);break;
    case 'bold':range.setFontWeight(style?.bl?'normal':'bold');break;
    case 'italic':range.setFontStyle(style?.it?'normal':'italic');break;
    case 'underline':range.setFontLine(style?.ul?.s?'none':'underline');break;
    case 'left':case 'center':case 'right':range.setHorizontalAlignment(id==='right'?'normal':id);break;
    case 'font-family':if(typeof params.value!=='string'||!params.value.trim()||params.value.length>=100)throw new Error('글꼴 이름이 올바르지 않습니다.');range.setFontFamily(params.value);break;
    case 'font-size':{const value=Number(params.value);if(!Number.isFinite(value)||value<6||value>96)throw new Error('글자 크기는 6~96pt 사이로 입력하세요.');range.setFontSize(value);break;}
    case 'font-color':case 'fill-color':{if(typeof params.value!=='string'||!/^#[a-f0-9]{6}$/i.test(params.value))throw new Error('색상이 올바르지 않습니다.');if(id==='font-color')range.setFontColor(params.value);else range.setBackgroundColor(params.value);break;}
    case 'wrap-text':
      // Reuse the resolved top-left style instead of scanning a large
      // selection again just to choose the toggle direction.
      range.setWrap(style?.tb!==univerAPI.Enum.WrapStrategy.WRAP);break;
    case 'clear-format':range.clearFormat();break;
    case 'borders':range.setBorder(univerAPI.Enum.BorderType.ALL,univerAPI.Enum.BorderStyleTypes.THIN,'#000000');break;
    case 'percent':range.setNumberFormat('0%');break;
    case 'comma':range.setNumberFormat('#,##0.00');break;
    case 'format-cells':case 'number-format':if(params.pattern!==undefined){if(typeof params.pattern!=='string'||!params.pattern.length||params.pattern.length>200)throw new Error('표시 형식이 올바르지 않습니다.');range.setNumberFormat(params.pattern);}else await univerAPI.executeCommand('sheet.operation.open.numfmt.panel');break;
    case 'data-validation':await univerAPI.executeCommand('data-validation.operation.open-validation-panel',{});break;
    case 'conditional-formatting':await univerAPI.executeCommand('sheet.operation.open.conditional.formatting.panel',{value:2});break;
    default:throw new Error('지원하지 않는 스프레드시트 명령입니다.');
  }

}

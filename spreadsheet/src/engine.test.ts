import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Univer, LocaleType, IUndoRedoService, IUniverInstanceService } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverDocsPlugin } from '@univerjs/docs';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import { applySpreadsheetTools } from './apply-tools';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import ExcelJS from 'exceljs';
import { exportSpreadsheet } from './codec';

let univer:Univer,api:FUniver;
beforeEach(()=>{
  univer=new Univer({locale:LocaleType.KO_KR,locales:{[LocaleType.KO_KR]:coreLocale}});
  univer.registerPlugin(UniverRenderEnginePlugin);
  univer.registerPlugin(UniverFormulaEnginePlugin);
  univer.registerPlugin(UniverDocsPlugin);
  univer.registerPlugin(UniverSheetsPlugin);
  univer.registerPlugin(UniverSheetsFormulaPlugin);
  univer.registerPlugin(UniverSheetsNumfmtPlugin);
  api=FUniver.newAPI(univer);
  api.createWorkbook({id:'officer-test',name:'검증',sheetOrder:['one'],sheets:{one:{id:'one',name:'시트1',rowCount:30,columnCount:10,cellData:{}}}});
  univer.__getInjector().get(IUniverInstanceService).focusUnit('officer-test');
});
afterEach(()=>{univer.dispose();vi.restoreAllMocks();});
const book=()=>api.getActiveWorkbook()!;
const history=()=>univer.__getInjector().get(IUndoRedoService);
const calculate=()=>api.getFormula().onCalculationResultApplied(5000);
describe('bundled Univer spreadsheet engine',()=>{
  it('recalculates formulas and dependent cells without a server',async()=>{
    book().getActiveSheet().getRange('A1:C2').setValues([[100,3,'=A1*B1'],[200,2,'=SUM(C1,A2*B2)']]);
    await calculate();
    expect(book().getActiveSheet().getRange('C1:C2').getValues()).toEqual([[300],[700]]);
    book().getActiveSheet().getRange('B1').setValue(4);await calculate();
    expect(book().getActiveSheet().getRange('C1:C2').getValues()).toEqual([[400],[800]]);
  },10000);
  it('preserves typed AI strings that resemble dates, numbers, and percentages',async()=>{
    const ids=['10-2','0012','34%','8/7','25,000','2026-12-03'];
    const sheet=book().getActiveSheet();
    sheet.getRange('A1').setValue('=1+1');
    applySpreadsheetTools(book(),history(),[
      {name:'set_cells',arguments:{sheet:'시트1',startCell:'A1',values:[[...ids,34,'=G1+2']]}},
    ]);
    await calculate();
    expect(sheet.getRange('A1:H1').getValues()).toEqual([[...ids,34,36]]);
    expect(sheet.getRange('A1').getFormula()).toBe('');
    await api.undo();
    expect(sheet.getRange('A1').getFormula()).toBe('=1+1');
  });

  it('groups AI cell, style, row, column, merge, freeze and sheet changes into one undo',async()=>{
    const baseline=history().getUndoRedoStatus(book().getId()).undos;
    applySpreadsheetTools(book(),history(),[
      {name:'set_cells',arguments:{sheet:'시트1',startCell:'A1',values:[['합계',10,'=B1*2']]}},
      {name:'format_cells',arguments:{sheet:'시트1',range:'A1:C1',bold:true,alignment:'right',numberFormat:'#,##0'}},
      {name:'insert_rows',arguments:{sheet:'시트1',start:2,count:2}},
      {name:'insert_columns',arguments:{sheet:'시트1',start:4,count:2}},
      {name:'set_row_height',arguments:{sheet:'시트1',start:1,count:1,height:40}},
      {name:'set_column_width',arguments:{sheet:'시트1',start:1,count:1,width:150}},
      {name:'merge_cells',arguments:{sheet:'시트1',range:'A2:B2'}},
      {name:'freeze_panes',arguments:{sheet:'시트1',rows:1,columns:1}},
      {name:'create_sheet',arguments:{name:'요약',rows:20,columns:8}},
      {name:'rename_sheet',arguments:{sheet:'요약',name:'결과'}},
      {name:'set_cells',arguments:{sheet:'결과',startCell:'A1',values:[['=시트1!C1']]}},
    ]);
    await calculate();
    expect(history().getUndoRedoStatus(book().getId()).undos).toBe(baseline+1);
    expect(book().getSheetByName('결과')!.getRange('A1').getRawValue()).toBe(20);
    expect(book().getSheetByName('시트1')!.getFrozenRows()).toBe(1);
    expect(book().getSheetByName('시트1')!.getMaxRows()).toBe(32);
    book().undo();await calculate();
    expect(book().getSheets()).toHaveLength(1);
    expect(book().getActiveSheet().getRange('A1').getValue()).toBeNull();
    expect(book().getActiveSheet().getMaxRows()).toBe(30);
    expect(book().getActiveSheet().getMaxColumns()).toBe(10);
    expect(book().getActiveSheet().getFrozenRows()).toBe(0);
    expect(book().getActiveSheet().getRange('A2:B2').isMerged()).toBe(false);
    book().redo();await calculate();
    expect(book().getSheetByName('결과')!.getRange('A1').getRawValue()).toBe(20);
  },10000);
  it('rolls back earlier writes if an engine operation fails halfway through a batch',async()=>{
    const current=book();
    current.getActiveSheet().getRange('A1').setValue('기존 내용');
    const baseline=history().getUndoRedoStatus(current.getId()).undos;
    vi.spyOn(current,'insertSheet').mockImplementation(()=>{throw new Error('engine failure');});
    expect(()=>applySpreadsheetTools(current,history(),[
      {name:'set_cells',arguments:{sheet:'시트1',startCell:'A1',values:[['바뀐 내용']]}},
      {name:'create_sheet',arguments:{name:'새 시트',rows:10,columns:5}},
    ])).toThrow('engine failure');
    await calculate();
    expect(current.getActiveSheet().getRange('A1').getValue()).toBe('기존 내용');
    expect(history().getUndoRedoStatus(current.getId()).undos).toBe(baseline);
  },10000);
  it('removes a newly created sheet when a later operation fails and does not leave a redo entry',async()=>{
    const current=book(),insert=current.insertSheet.bind(current),baseline=history().getUndoRedoStatus(current.getId());
    let created=false;
    vi.spyOn(current,'insertSheet').mockImplementation((...args)=>{if(created)throw new Error('later failure');created=true;return insert(...args);});
    expect(()=>applySpreadsheetTools(current,history(),[
      {name:'create_sheet',arguments:{name:'임시',rows:10,columns:5}},
      {name:'set_cells',arguments:{sheet:'임시',startCell:'A1',values:[[123]]}},
      {name:'create_sheet',arguments:{name:'오류',rows:10,columns:5}},
    ])).toThrow('later failure');
    await calculate();
    expect(current.getSheets().map(sheet=>sheet.getSheetName())).toEqual(['시트1']);
    expect(history().getUndoRedoStatus(current.getId())).toEqual(baseline);
  });
  it('restores deleted rows, columns, merged cells and cleared formula values with one undo',async()=>{
    const current=book(),sheet=current.getActiveSheet();
    sheet.getRange('A1:D3').setValues([[1,2,'=A1+B1',4],[5,6,7,8],[9,10,11,12]]);
    sheet.getRange('A5:B5').merge();
    await calculate();
    applySpreadsheetTools(current,history(),[
      {name:'unmerge_cells',arguments:{sheet:'시트1',range:'A5:B5'}},
      {name:'set_cells',arguments:{sheet:'시트1',startCell:'C1',values:[[null]]}},
      {name:'delete_rows',arguments:{sheet:'시트1',start:2,count:1}},
      {name:'delete_columns',arguments:{sheet:'시트1',start:2,count:1}},
    ]);
    await calculate();
    expect(sheet.getRange('B1').getRawValue()??null).toBeNull();
    expect(sheet.getRange('A2').getRawValue()).toBe(9);
    expect(sheet.getRange('A4:B4').isMerged()).toBe(false);
    current.undo();await calculate();
    expect(sheet.getRange('C1').getRawValue()).toBe(3);
    expect(sheet.getRange('C1').getFormulas()).toEqual([['=A1+B1']]);
    expect(sheet.getRange('A2').getRawValue()).toBe(5);
    expect(sheet.getRange('A5:B5').isMerged()).toBe(true);
  });
  it('exports live recalculated formulas and edited style as an Excel-readable XLSX',async()=>{
    applySpreadsheetTools(book(),history(),[
      {name:'set_cells',arguments:{sheet:'시트1',startCell:'A1',values:[[100,3,'=A1*B1']]}},
      {name:'format_cells',arguments:{sheet:'시트1',range:'C1',bold:true,numberFormat:'#,##0',background:'#FFFF00'}},
    ]);
    await calculate();
    const bytes=await exportSpreadsheet(book().save()),saved=new ExcelJS.Workbook();
    await saved.xlsx.load(bytes as never);
    const cell=saved.getWorksheet('시트1')!.getCell('C1');
    expect(cell.value).toEqual({formula:'A1*B1',result:300});
    expect(cell.font.bold).toBe(true);
    expect(cell.numFmt).toBe('#,##0');
    expect(cell.fill).toMatchObject({type:'pattern',fgColor:{argb:'FFFFFF00'}});
  });
});

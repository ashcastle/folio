import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Univer, LocaleType, IUndoRedoService, IUniverInstanceService, CommandType, IConfirmService, TestConfirmService } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverDocsPlugin } from '@univerjs/docs';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import { UniverSheetsNumfmtPlugin } from '@univerjs/sheets-numfmt';
import { UniverSheetsFilterPlugin } from '@univerjs/sheets-filter';
import { UniverSheetsSortPlugin } from '@univerjs/sheets-sort';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import '@univerjs/sheets-filter/facade';
import '@univerjs/sheets-sort/facade';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import { executeSpreadsheetCommand } from './commands';
import { markPreservationStructureChange, restoreAfterStructureUndo } from './structure-guard';

let univer:Univer,api:FUniver;
beforeEach(()=>{
  univer=new Univer({locale:LocaleType.KO_KR,locales:{[LocaleType.KO_KR]:coreLocale}});
  for(const plugin of [UniverRenderEnginePlugin,UniverFormulaEnginePlugin,UniverDocsPlugin,UniverSheetsPlugin,UniverSheetsFormulaPlugin,UniverSheetsNumfmtPlugin,UniverSheetsFilterPlugin,UniverSheetsSortPlugin])univer.registerPlugin(plugin);
  api=FUniver.newAPI(univer);
  api.createWorkbook({id:'commands-test',name:'검증',sheetOrder:['one'],sheets:{one:{id:'one',name:'시트1',rowCount:30,columnCount:10,defaultColumnWidth:64,defaultRowHeight:20,cellData:{}}}});
  univer.__getInjector().get(IUniverInstanceService).focusUnit('commands-test');
});
afterEach(()=>{univer.dispose();vi.restoreAllMocks();});
const book=()=>api.getActiveWorkbook()!;
const sheet=()=>book().getActiveSheet();
const select=(address:string)=>sheet().setActiveRange(sheet().getRange(address));
const run=(id:string,params:Record<string,unknown>={})=>executeSpreadsheetCommand(api,id,params);
const calculate=()=>api.getFormula().onCalculationResultApplied(5000);

describe('classic spreadsheet editing commands with the real engine',()=>{
  it('toggles wrapping without flattening manual breaks or changing the selected cell',async()=>{
    select('D2');
    const cell=sheet().getRange('D2');
    cell.setValue('수정 확인\n지출 증빙');
    for(const enabled of [true,false]){
      await run('wrap-text');
      expect(cell.getCellStyleData()?.tb===api.Enum.WrapStrategy.WRAP).toBe(enabled);
      expect(cell.getValue()).toBe('수정 확인\n지출 증빙');
      expect(sheet().getActiveRange()?.getRange()).toMatchObject({startRow:1,startColumn:3});
    }
  });
  it('resizes selected rows and columns and restores their dimensions with undo',async()=>{
    select('B2:C3');await run('row-height',{value:36});await run('col-width',{value:120});
    expect([sheet().getRowHeight(1),sheet().getRowHeight(2)]).toEqual([36,36]);
    expect([sheet().getColumnWidth(1),sheet().getColumnWidth(2)]).toEqual([120,120]);
    await run('undo');expect(sheet().getColumnWidth(1)).toBe(64);
    await run('row-auto-height');expect(book().save().sheets.one.rowData?.[1]?.ia).toBe(1);
    await run('undo');expect(book().save().sheets.one.rowData?.[1]?.ia).toBe(0);
    await run('undo');expect(sheet().getRowHeight(1)).toBe(20);
    await expect(run('row-height',{value:0})).rejects.toThrow('4~1000px');
  });
  it('merges and splits a range without losing its anchor, and undo restores the merge',async()=>{
    sheet().getRange('B2').setValue('제목');select('B2:D2');
    await run('cell-merge');expect(sheet().getRange('B2:D2').isMerged()).toBe(true);
    expect(sheet().getRange('B2').getValue()).toBe('제목');
    await run('cell-split');expect(sheet().getRange('B2:D2').isMerged()).toBe(false);
    await run('undo');expect(sheet().getRange('B2:D2').isMerged()).toBe(true);
    select('A1');await expect(run('cell-merge')).rejects.toThrow('두 개');
  });
  it('waits for confirmation before a merge that would discard neighboring values',async()=>{
    const service=new TestConfirmService();univer.__getInjector().add([IConfirmService,{useValue:service}]);
    sheet().getRange('A1:B1').setValues([['유지','다른 내용']]);select('A1:B1');
    vi.spyOn(service,'confirm').mockResolvedValue(false);await run('cell-merge');
    expect(sheet().getRange('A1:B1').getValues()).toEqual([['유지','다른 내용']]);expect(sheet().getRange('A1:B1').isMerged()).toBe(false);
    vi.spyOn(service,'confirm').mockResolvedValue(true);await run('cell-merge');
    expect(sheet().getRange('A1:B1').isMerged()).toBe(true);
    await run('undo');expect(sheet().getRange('A1:B1').getValues()).toEqual([['유지','다른 내용']]);
  });
  it('expands a single-cell filter and sorts by the selected price column while preserving its header',async()=>{
    sheet().getRange('C3:D6').setValues([['품목','가격'],['A',30],['B',10],['C',20]]);
    select('D4');await run('filter');
    expect(sheet().getFilter()!.getRange().getRange()).toMatchObject({startRow:2,endRow:5,startColumn:2,endColumn:3});
    await run('sort-asc');
    expect(sheet().getRange('C3:D6').getValues()).toEqual([['품목','가격'],['B',10],['C',20],['A',30]]);
    await run('undo');expect(sheet().getRange('C4:D4').getValues()).toEqual([['A',30]]);
    await run('filter');expect(sheet().getFilter()).toBeNull();
  });
  it('sorts an explicitly selected block without changing neighboring cells',async()=>{
    sheet().getRange('B2:C4').setValues([[3,'C'],[1,'A'],[2,'B']]);sheet().getRange('D2').setValue('고정');
    select('B2:C4');await run('sort-asc');
    expect(sheet().getRange('B2:C4').getValues()).toEqual([[1,'A'],[2,'B'],[3,'C']]);
    expect(sheet().getRange('D2').getValue()).toBe('고정');
  });
  it('rejects empty filters instead of silently making a useless header-only filter',async()=>{
    select('A1');await expect(run('filter')).rejects.toThrow('제목 행과 데이터 행');
    expect(sheet().getFilter()).toBeNull();
  });
  it('keeps formula values numeric through number formatting and recalculates after clear and undo',async()=>{
    sheet().getRange('A1:B1').setValues([[1234.5,'=A1*2']]);select('B1');await calculate();
    await run('number-format',{pattern:'#,##0.00'});
    expect(sheet().getRange('B1').getRawValue()).toBe(2469);
    expect(sheet().getRange('B1').getNumberFormat()).toBe('#,##0.00');
    await run('clear-contents');await calculate();
    expect(sheet().getRange('B1').getRawValue()??null).toBeNull();
    expect(sheet().getRange('B1').getNumberFormat()).toBe('#,##0.00');
    await run('undo');await calculate();
    expect(sheet().getRange('B1').getFormulas()).toEqual([['=A1*2']]);
    expect(sheet().getRange('B1').getRawValue()).toBe(2469);
    sheet().getRange('A1').setValue(10);await calculate();expect(sheet().getRange('B1').getRawValue()).toBe(20);
  });
  it('creates, renames, duplicates and deletes sheets while keeping data and undo',async()=>{
    await run('sheet-add');expect(book().getSheets()).toHaveLength(2);
    expect(sheet().getColumnWidth(0)).toBe(64);expect(sheet().getRowHeight(0)).toBe(20);
    await run('sheet-rename',{name:'요약'});sheet().getRange('A1').setValue('보존');
    await run('sheet-duplicate');expect(book().getSheets()).toHaveLength(3);expect(sheet().getRange('A1').getValue()).toBe('보존');
    await expect(run('sheet-rename',{name:'요약'})).rejects.toThrow('이미 있는');
    await expect(run('sheet-rename',{name:'잘못/이름'})).rejects.toThrow('사용할 수 없습니다');
    await run('sheet-delete');expect(book().getSheets()).toHaveLength(2);
    await run('undo');expect(book().getSheets()).toHaveLength(3);
  });
  it('refuses to remove the final sheet or all rows and columns',async()=>{
    await expect(run('sheet-delete')).rejects.toThrow('하나 이상');
    await run('select-all');await expect(run('row-delete')).rejects.toThrow('하나 이상');await expect(run('col-delete')).rejects.toThrow('하나 이상');
  });
  it('routes clipboard commands to the official implementation and reports denied or unavailable clipboard access',async()=>{
    const dispatch=vi.spyOn(api,'executeCommand').mockResolvedValue(true);
    for(const id of ['cut','copy','paste','paste-values'])await run(id);
    expect(dispatch.mock.calls.map(([id])=>id)).toEqual(['univer.command.cut','univer.command.copy','univer.command.paste','sheet.command.paste-value']);
    dispatch.mockResolvedValue(false);await expect(run('copy')).rejects.toThrow('Cmd/Ctrl+C');
    dispatch.mockRejectedValue(new Error('permission denied'));await expect(run('paste')).rejects.toThrow('permission denied');
  });
});

describe('opaque workbook structure guard',()=>{
  it('leaves regular workbooks and safe cell/style/dimension edits unrestricted',async()=>{
    expect(markPreservationStructureChange(book(),'sheet.mutation.insert-row')).toBeUndefined();
    const metadata={other:'keep',officer:{preservation:{version:1,archiveBase64:'fixture',baseline:{saved:true}}}};
    book().setCustomMetadata(metadata);
    for(const id of ['set-range-values','set-range-style','set-worksheet-col-width','set-worksheet-row-height'])expect(markPreservationStructureChange(book(),`sheet.mutation.${id}`)).toBeUndefined();
    expect(book().getCustomMetadata()).toEqual(metadata);
  });
  it('keeps the archive and releases only the exact structural history boundary on undo',async()=>{
    const metadata={other:'keep',officer:{another:true,preservation:{version:1,archiveBase64:'fixture',baseline:{saved:true}}}};
    book().setCustomMetadata(metadata);
    const history=univer.__getInjector().get(IUndoRedoService);
    api.addEvent(api.Event.CommandExecuted,event=>{
      if(event.type===CommandType.MUTATION)markPreservationStructureChange(book(),event.id,event.params);
    });
    api.addEvent(api.Event.Undo,()=>restoreAfterStructureUndo(book(),history));
    select('A2');await run('row-before');
    expect(book().getCustomMetadata()).toMatchObject({...metadata,officer:{...metadata.officer,preservation:{...metadata.officer.preservation,invalidReason:'structure'}}});
    select('A3');await run('row-before');
    sheet().getRange('J9').setValue('나중에 입력');
    await run('undo');
    expect(book().getCustomMetadata()?.officer.preservation.invalidReason).toBe('structure');
    await run('undo');expect(sheet().getMaxRows()).toBe(31);
    expect(book().getCustomMetadata()?.officer.preservation.invalidReason).toBeTruthy();
    await run('undo');expect(sheet().getMaxRows()).toBe(30);
    expect(book().getCustomMetadata()).toEqual(metadata);
    await run('redo');
    expect(book().getCustomMetadata()?.officer.preservation.invalidReason).toBe('structure');
    await run('undo');
    expect(book().getCustomMetadata()).toEqual(metadata);
    expect(history.getUndoRedoStatus(book().getId()).redos).toBe(3);
  });
});

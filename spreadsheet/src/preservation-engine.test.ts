import { installDeletionAxes } from './visible-row-deletion';
import {afterEach,expect,it,vi} from 'vitest';
import {Univer,LocaleType,IUniverInstanceService,IUndoRedoService,ICommandService} from '@univerjs/core';
import {FUniver} from '@univerjs/core/facade';
import {UniverRenderEnginePlugin} from '@univerjs/engine-render';
import {ISuperTableService,UniverFormulaEnginePlugin} from '@univerjs/engine-formula';
import {UniverDocsPlugin} from '@univerjs/docs';
import {SheetInterceptorService,UniverSheetsPlugin,SetRangeValuesCommand,VALIDATE_CELL} from '@univerjs/sheets';
import {UniverSheetsFormulaPlugin} from '@univerjs/sheets-formula';
import {UniverSheetsNumfmtPlugin} from '@univerjs/sheets-numfmt';
import {UniverSheetsFilterPlugin} from '@univerjs/sheets-filter';
import {UniverDataValidationPlugin} from '@univerjs/data-validation';
import {UniverSheetsDataValidationPlugin} from '@univerjs/sheets-data-validation';
import {UniverSheetsConditionalFormattingPlugin} from '@univerjs/sheets-conditional-formatting';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import '@univerjs/sheets-numfmt/facade';
import '@univerjs/sheets-filter/facade';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {readFile} from 'node:fs/promises';
import {importSpreadsheet,exportSpreadsheet} from './codec';
import {packageFixture, IMAGE, C} from './test-support/object-book';
import {isSheetContentMutation} from './cell-editing';
import {markPreservationStructureChange, restoreAfterStructureUndo} from './structure-guard';
import {installTableGrowth} from './table-expand';
import {installTableCalculations} from './table-engine';
import {applySpreadsheetTools} from './apply-tools';
import {readPart, descendants} from './xlsx-parts';
import {queryTableFixture} from './test-support/query-table';
vi.mock('exceljs',async()=>{const {createRequire}=await import('node:module');return{default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};});
let univer:Univer;
afterEach(()=>univer?.dispose());
function createEngine(data:Parameters<FUniver['createWorkbook']>[0]){
 univer=new Univer({locale:LocaleType.KO_KR,locales:{[LocaleType.KO_KR]:coreLocale}});
 for(const plugin of [UniverRenderEnginePlugin,UniverFormulaEnginePlugin,UniverDocsPlugin,UniverSheetsPlugin,UniverSheetsFormulaPlugin,UniverSheetsNumfmtPlugin,UniverSheetsFilterPlugin,UniverDataValidationPlugin,UniverSheetsDataValidationPlugin,UniverSheetsConditionalFormattingPlugin])univer.registerPlugin(plugin);
 const api=FUniver.newAPI(univer),book=api.createWorkbook(data);univer.__getInjector().get(IUniverInstanceService).focusUnit(book.getId());
 const history=univer.__getInjector().get(IUndoRedoService);
 const injector=univer.__getInjector();
 installDeletionAxes(univer.__getInjector().get(SheetInterceptorService));
 const sync=installTableCalculations(injector.get(ISuperTableService),injector.get(SheetInterceptorService),injector.get(IUniverInstanceService));
 sync(book);
 installTableGrowth(injector,()=>book,sync);
 api.addEvent(api.Event.CommandExecuted,e=>{if(isSheetContentMutation(e,book.getId())&&markPreservationStructureChange(book,e.id,e.params))sync(book);});
 api.addEvent(api.Event.Undo,()=>{if(restoreAfterStructureUndo(book,history))sync(book);});
 const save=async()=>{
   await api.getFormula().onCalculationResultApplied(5000);
   return exportSpreadsheet(structuredClone(book.save()));
 };
 return {api,book,history,save};
}
it('retains opaque archive metadata through real engine edits, calculation and save',async()=>{
 const original=new ExcelJS.Workbook(),source=original.addWorksheet('Data');
 source.getCell('A1').value='금액';source.getCell('A2').value=5;source.getCell('B2').value={formula:'A2*2',result:10};source.autoFilter='A1:B2';source.getCell('A2').dataValidation={type:'whole',operator:'greaterThan',formulae:[0],showErrorMessage:true};source.addConditionalFormatting({ref:'A2',rules:[{type:'cellIs',operator:'greaterThan',formulae:['10'],priority:1,style:{font:{bold:true}}}]});
 const image=original.addImage({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3eoAAAAASUVORK5CYII=',extension:'png'});source.addImage(image,{tl:{col:3,row:3},ext:{width:16,height:16}});
 const bytes=new Uint8Array(await original.xlsx.writeBuffer()),imported=await importSpreadsheet(bytes,'engine.xlsx');
 const {api,book}=createEngine(imported.workbook);
 await api.getFormula().onCalculationResultApplied(5000);
 book.getActiveSheet().getRange('A2').setValue(30);book.getActiveSheet().getRange('A1').setFontWeight('bold');
 await api.getFormula().onCalculationResultApplied(5000);
 const snapshot=book.save();expect(snapshot.custom?.officer?.preservation.archiveBase64).toBe(imported.workbook.custom?.officer?.preservation.archiveBase64);
 const result=await exportSpreadsheet(snapshot),savedZip=await JSZip.loadAsync(result),sourceZip=await JSZip.loadAsync(bytes);
 const readFonts=async(zip:JSZip)=>{
  const styles=new DOMParser().parseFromString(await zip.file('xl/styles.xml')!.async('string'),'application/xml');
  return Array.from(styles.getElementsByTagName('fonts')[0].children,font=>Array.from(font.children,n=>n.localName));
 };
 const existing=await readFonts(sourceZip), current=await readFonts(savedZip);
 expect(current.slice(0,existing.length)).toEqual(existing);
 expect(current.at(-1)?.[0]).toBe('b');
 expect(current.at(-1)?.at(-1)).toBe('scheme');
 expect(await savedZip.file('xl/drawings/drawing1.xml')!.async('string')).toBe(await sourceZip.file('xl/drawings/drawing1.xml')!.async('string'));
 const saved=new ExcelJS.Workbook();await saved.xlsx.load(result as never);expect(saved.worksheets[0].getCell('A2').value).toBe(30);expect(saved.worksheets[0].getCell('B2').value).toEqual({formula:'A2*2',result:60});expect(saved.worksheets[0].getCell('A1').font.bold).toBe(true);expect(saved.worksheets[0].getImages()).toHaveLength(1);
},10000);

it.each([
 {xSplit:0,ySplit:7,topLeftCell:'A8',startColumn:-1,startRow:7},
 {xSplit:3,ySplit:0,topLeftCell:'D1',startColumn:3,startRow:-1},
 {xSplit:2,ySplit:4,topLeftCell:'C5',startColumn:2,startRow:4},
 {xSplit:0,ySplit:1,topLeftCell:'A8',startColumn:-1,startRow:7},
 {xSplit:1,ySplit:0,topLeftCell:'D1',startColumn:3,startRow:-1},
])('preserves frozen panes through engine creation, edits and reload: $topLeftCell ($xSplit,$ySplit)',async pane=>{
 const original=new ExcelJS.Workbook(),source=original.addWorksheet('고정');
 source.getCell('A1').value='제목';source.getCell('A2').value='원래 내용';
 source.views=[{state:'frozen',xSplit:pane.xSplit,ySplit:pane.ySplit,topLeftCell:pane.topLeftCell}];
 const picture=original.addImage({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3eoAAAAASUVORK5CYII=',extension:'png'});
 source.addImage(picture,{tl:{col:3,row:3},ext:{width:16,height:16}});
 const bytes=new Uint8Array(await original.xlsx.writeBuffer()),imported=await importSpreadsheet(bytes,'frozen.xlsx');
 const expected={xSplit:pane.xSplit,ySplit:pane.ySplit,startColumn:pane.startColumn,startRow:pane.startRow};
 expect(imported.workbook.sheets[imported.workbook.sheetOrder[0]].freeze).toEqual(expected);
 const {api,book}=createEngine(imported.workbook);
 await api.getFormula().onCalculationResultApplied(5000);
 expect(book.save().sheets[book.getActiveSheet().getSheetId()].freeze).toEqual(expected);
 expect(await exportSpreadsheet(book.save())).toEqual(bytes);
 book.getActiveSheet().getRange('A2').setValue('한글 수정');
 const saved=await exportSpreadsheet(book.save()),reopened=await importSpreadsheet(saved,'saved.xlsx');
 expect(reopened.workbook.sheets[reopened.workbook.sheetOrder[0]].cellData![1][0].v).toBe('한글 수정');
 expect(reopened.workbook.sheets[reopened.workbook.sheetOrder[0]].freeze).toEqual(expected);
 const originalZip=await JSZip.loadAsync(bytes),savedZip=await JSZip.loadAsync(saved);
 expect(await savedZip.file('xl/drawings/drawing1.xml')!.async('uint8array')).toEqual(await originalZip.file('xl/drawings/drawing1.xml')!.async('uint8array'));
 const changed=book.save();changed.sheets[changed.sheetOrder[0]].freeze!.ySplit++;
 await expect(exportSpreadsheet(changed)).rejects.toThrow('문서 설정이 변경되었습니다');
},10000);

it('keeps sheet order, numeric formats, line breaks and formulas in an ordinary workbook',async()=>{
 const source=new ExcelJS.Workbook(),data=source.addWorksheet('분기 보고'),notes=source.addWorksheet('한글');
 data.getCell('B2').value=1200;
 data.getCell('B2').numFmt='#,##0';
 data.getCell('C2').value={formula:'B2*2',result:2400};
 notes.getCell('A2').value='둘째\n줄';
 notes.getCell('A2').alignment={wrapText:true};
 const original=new Uint8Array(await source.xlsx.writeBuffer());
 const {workbook}=await importSpreadsheet(original,'plain.xlsx');
 const {save,book}=createEngine(workbook);
 for(const edited of [false,true]){
   if(edited)book.getActiveSheet().getRange('A1').setValue('매출');
   const reopened=new ExcelJS.Workbook();
   await reopened.xlsx.load(await save() as never);
   expect(reopened.worksheets.map(w=>w.name)).toEqual(['분기 보고','한글']);
   const [first,second]=reopened.worksheets;
   expect(first.getCell('B2').value).toBe(1200);
   expect(first.getCell('B2').numFmt).toBe('#,##0');
   expect(first.getCell('C2').formula).toBe('B2*2');
   expect(second.getCell('A2').value).toBe('둘째\n줄');
   expect(second.getCell('A2').alignment.wrapText).toBe(true);
   if(edited)expect(first.getCell('A1').value).toBe('매출');
 }
},10000);

// Supply an XLSX with a table, chart or image so this exercises the original-package path.
it.skipIf(!process.env.OFFICER_XLSX_FIXTURE)('saves the supplied workbook after real engine initialization and a cell edit',async()=>{
 const bytes=new Uint8Array(await readFile(process.env.OFFICER_XLSX_FIXTURE!));
 const imported=await importSpreadsheet(bytes,'regression.xlsx');
 expect(imported.workbook.custom?.officer?.preservation,'Use a fixture containing a chart, an image or a table').toBeTruthy();
 const {api,book}=createEngine(imported.workbook);
 await api.getFormula().onCalculationResultApplied(5000);
 expect(await exportSpreadsheet(book.save())).toEqual(bytes);
 book.getActiveSheet().getRange('Z900').setValue('엔진 저장 검증');
 const reopened=await importSpreadsheet(await exportSpreadsheet(book.save()),'saved.xlsx');
 expect(reopened.workbook.sheets[reopened.workbook.sheetOrder[0]].cellData![899][25].v).toBe('엔진 저장 검증');
 expect(new Uint8Array(await readFile(process.env.OFFICER_XLSX_FIXTURE!))).toEqual(bytes);
},10000);

it('moves graphics, pivot result and source, chart data and opaque styles exactly once through repeated saves',async()=>{
 const zip=await packageFixture();
 const original=await zip.generateAsync({type:'uint8array'}),{workbook}=await importSpreadsheet(original,'영업.xlsx');
 const {book,api,save}=createEngine(workbook),s=book.getActiveSheet();
 const baseline=JSON.stringify(book.getCustomMetadata()!.officer.preservation.baseline);
 s.insertRowsBefore(0,2);
 s.insertColumnsBefore(0,1);
 s.getRange('C4').setValue(37);
 const check=async()=>{
   const output=await save(),z=await JSZip.loadAsync(output);
   for(const name of ['xl/media/image1.png','xl/drawings/_rels/drawing1.xml.rels','customXml/item1.xml','xl/pivotCache/pivotCacheRecords1.xml']) {
     expect(await z.file(name)!.async('uint8array'), name).toEqual(await zip.file(name)!.async('uint8array'));
   }
   const drawing=await readPart(z,'xl/drawings/drawing1.xml'), chart=await readPart(z,'xl/charts/chart1.xml');
   expect(descendants(drawing,'from').map(node=>[descendants(node,'col')[0].textContent,descendants(node,'row')[0].textContent])).toEqual([['5','3'],['5','7']]);
   expect(descendants(chart,'f')[0].textContent).toBe('Data!$C$4');
   expect(descendants(chart,'pt')[0].textContent).toBe('37');
   const table=await readPart(z,'xl/pivotTables/pivotTable1.xml'), cache=await readPart(z,'xl/pivotCache/pivotCacheDefinition1.xml');
   expect(descendants(table,'location')[0].getAttribute('ref')).toBe('B12:C13');
   expect(descendants(cache,'worksheetSource')[0].getAttribute('ref')).toBe('B3:C4');
   expect(cache.documentElement.getAttribute('refreshOnLoad')).toBe('1');
   expect(z.file('xl/calcChain.xml')).toBeNull();
   const saved=new ExcelJS.Workbook();await saved.xlsx.load(output as never);
   const sheet=saved.worksheets[0];
   expect(sheet.getCell('B4').value).toBe('기존');
   expect(sheet.getCell('C4').value).toBe(37);
   expect(sheet.getCell('C4').fill).toMatchObject({type:'pattern',pattern:'darkVertical'});
   expect(sheet.getCell('D4').value).toEqual({formula:'C4*2',result:74});
   expect(sheet.getColumn(3).width).toBe(14);
   expect(sheet.getRow(4).height).toBe(24);
   expect(JSON.stringify(book.getCustomMetadata()!.officer.preservation.baseline)).toBe(baseline);
 };
 await check();await check();
 s.deleteRows(11,1);
 await expect(save()).rejects.toThrow('피벗 결과 영역');
 await api.undo();await check();
 s.deleteRows(0,2);s.deleteColumns(0,1);
 const back=await JSZip.loadAsync(await save());
 expect(descendants(await readPart(back,'xl/charts/chart1.xml'),'f')[0].textContent).toBe('Data!$B$2');
 expect(descendants(await readPart(back,'xl/pivotTables/pivotTable1.xml'),'location')[0].getAttribute('ref')).toBe('A10:B11');
},20000);

it('preserves Excel table identity, fills newly inserted titles, and distinguishes undo from deleting and replacing a field',async()=>{
 const source=new ExcelJS.Workbook(),s=source.addWorksheet('주문 내역');
 s.mergeCells('B1:E1');s.getCell('B1').value='집계';
 s.addTable({name:'SalesItems',ref:'B3',style:{theme:'TableStyleMedium2',showRowStripes:true},
    columns:[{name:'항목'},{name:'분류'},{name:'금액'},{name:'정산'}],rows:[['가','A',20,40],['나','B',30,60],['다','C',35,70]]});
 s.getCell('D4').note='원본 메모';
 s.getCell('D9').value={formula:'SUM(D4:D6)',result:85};
 s.getCell('D10').value={text:'참고',hyperlink:'https://example.org/'};
 s.getCell('D4').dataValidation={type:'whole',operator:'greaterThan',formulae:[0]};
 s.addConditionalFormatting({ref:'D4:D6',rules:[{type:'expression',formulae:['D4>10'],priority:1,style:{font:{bold:true}}}]});
 source.addWorksheet('리포트').getCell('A1').value={formula:"SUM('주문 내역'!$D$4:$D$6)",result:85};
 const zip=await JSZip.loadAsync(await source.xlsx.writeBuffer());
 const tablePath='xl/tables/table1.xml',table=await readPart(zip,tablePath);
 const formula=table.createElementNS(table.documentElement.namespaceURI,'calculatedColumnFormula');
 formula.textContent='SalesItems[[#This Row],[금액]]*2';descendants(table,'tableColumn')[3].appendChild(formula);
 zip.file(tablePath,new XMLSerializer().serializeToString(table));
 const literal="'주문 내역'!$D$4:$D$6";
 zip.file('xl/charts/chart1.xml',`<c:chartSpace xmlns:c="${C}"><c:ser><c:val><c:numRef><c:f>${literal}</c:f><c:numCache><c:ptCount val="3"/></c:numCache></c:numRef></c:val></c:ser></c:chartSpace>`);
 const bytes=await zip.generateAsync({type:'uint8array'}),{workbook}=await importSpreadsheet(bytes,'표.xlsx');
 const {book,api,save}=createEngine(workbook),sheet=book.getActiveSheet();
 sheet.insertRowsAfter(3,1);
 sheet.insertColumnsBefore(3,2);
 sheet.getRange('D3').setValue('단위');
 sheet.getRange('B5:F5').setValues([['추가','D','개','확인',15]]);
 const inserted=await save(),expanded=await JSZip.loadAsync(inserted);
 const fields=async(z:JSZip)=>descendants(await readPart(z,tablePath),'tableColumn').map(node=>[node.getAttribute('id'),node.getAttribute('name')]);
 expect(await fields(expanded)).toEqual([['1','항목'],['2','분류'],['5','단위'],['6','열1'],['3','금액'],['4','정산']]);
 const chart=await readPart(expanded,'xl/charts/chart1.xml');
 expect(descendants(chart,'f')[0].textContent).toBe("'주문 내역'!$F$4:$F$7");
 expect(descendants(chart,'pt').map(p=>p.textContent)).toEqual(['20','15','30','35']);
 const tableAfter=await readPart(expanded,tablePath);
 expect(tableAfter.documentElement.getAttribute('ref')).toBe('B3:G7');
 expect(descendants(tableAfter,'autoFilter')[0].getAttribute('ref')).toBe('B3:G7');
 expect(descendants(tableAfter,'tableStyleInfo')[0].getAttribute('name')).toBe('TableStyleMedium2');
 const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(inserted as never);
 const result=reopened.worksheets[0];
 expect(result.getCell('E3').value).toBe('열1');expect(result.getCell('F4').note).toBe('원본 메모');
 expect(result.getCell('F11').hyperlink).toBe('https://example.org/');
 expect(result.getCell('G5').formula).toBe(formula.textContent);
 expect(result.getCell('F10').formula).toBe('SUM(F4:F7)');
 expect(reopened.worksheets[1].getCell('A1').formula).toBe("SUM('주문 내역'!$F$4:$F$7)");
 expect(result.getCell('F4').dataValidation.type).toBe('whole');
 expect(result.getCell('G1').master.address).toBe('B1');
 const rule=descendants(await readPart(expanded,'xl/worksheets/sheet1.xml'),'conditionalFormatting')[0];
 expect(rule.getAttribute('sqref')).toBe('F4:F7');expect(rule.textContent).toBe('F4>10');
 sheet.deleteColumns(2,1);
 sheet.insertColumnsBefore(2,1);
 const replaced=await fields(await JSZip.loadAsync(await save()));
 expect(replaced[1][1]).toBe('열2');expect(replaced.map(c=>c[0])).not.toContain('2');
 await api.undo();await api.undo();
 expect(await fields(await JSZip.loadAsync(await save()))).toEqual(await fields(expanded));
 await api.redo();await api.redo();
 expect(await fields(await JSZip.loadAsync(await save()))).toEqual(replaced);
 sheet.deleteColumns(1,6);
 await expect(save()).rejects.toThrow('표 전체');
 await api.undo();
 expect(await fields(await JSZip.loadAsync(await save()))).toEqual(replaced);
},20000);

it('recalculates structured references and subtotals in newly inserted rows and preserves Excel syntax',async()=>{
 const original=new ExcelJS.Workbook(),ws=original.addWorksheet('판매');
 ws.getCell('A3').value=9999; // outside the table, must not become a substitute for a deleted column
 ws.addTable({name:'Sales',ref:'B2',totalsRow:true,
    columns:[{name:'상품'},{name:'단가'},{name:'금액',totalsRowFunction:'sum'}],
    rows:[['가',10,20],['나',20,40],['다',30,60]]});
 for(let r=3;r<=5;r++)ws.getCell('D'+r).value={formula:'[@단가]*2',result:0};
 ws.getCell('D6').value={formula:'SUBTOTAL(109,[금액])',result:0};
 const zip=await JSZip.loadAsync(await original.xlsx.writeBuffer());
 const path='xl/tables/table1.xml',table=await readPart(zip,path);
 const calculation=table.createElementNS(table.documentElement.namespaceURI,'calculatedColumnFormula');
 calculation.textContent='[@단가]*2';
 descendants(table,'tableColumn')[2].appendChild(calculation);
 zip.file(path,new XMLSerializer().serializeToString(table));
 const {workbook}=await importSpreadsheet(await zip.generateAsync({type:'uint8array'}),'판매.xlsx');
 const {api,book,save}=createEngine(workbook),sheet=book.getActiveSheet();
 sheet.insertColumnsBefore(2,1);sheet.insertRowsBefore(3,1);
 sheet.getRange('D4').setValue(75);
 const check=async(values:number[])=>{
   const bytes=await save(),z=await JSZip.loadAsync(bytes),doc=await readPart(z,'xl/worksheets/sheet1.xml');
   const cells=descendants(doc,'c').filter(c=>/^E\d+$/.test(c.getAttribute('r')!)&&descendants(c,'f').length);
   expect(cells.map(c=>Number(descendants(c,'v')[0].textContent))).toEqual(values);
   expect(cells.map(c=>descendants(c,'f')[0].textContent)).toEqual([...Array(values.length-1).fill('[@단가]*2'),'SUBTOTAL(109,[금액])']);
   expect(descendants(await readPart(z,path),'calculatedColumnFormula')[0].textContent).toBe('[@단가]*2');
   const next=(await importSpreadsheet(bytes,'저장본.xlsx')).workbook;
   expect(next.sheets[next.sheetOrder[0]].cellData![values.length+1][4].v).toBe(values.at(-1));
 };
 await check([20,150,40,60,270]);
 sheet.deleteRows(4,1);await check([20,150,60,230]);
 await api.undo();await check([20,150,40,60,270]);
 await api.redo();await check([20,150,60,230]);
 sheet.deleteColumns(3,1);
 const removed=await JSZip.loadAsync(await save());
 const data=await readPart(removed,'xl/worksheets/sheet1.xml');
 const first=descendants(data,'c').find(c=>c.getAttribute('r')==='D3')!;
 expect(descendants(first,'f')[0].textContent).toBe('#REF!*2');
 expect(descendants(first,'v')).toHaveLength(0);
 expect(descendants(await readPart(removed,path),'calculatedColumnFormula')[0].textContent).toBe('#REF!*2');
 expect(book.save().sheets[sheet.getSheetId()].cellData![2][3].v).not.toBe(19998);
 await api.undo();await check([20,150,60,230]);
},15000);

it('rolls a grouped structural edit and its history back on failure, undo and redo',async()=>{
 const source=new ExcelJS.Workbook(),sheet=source.addWorksheet('데이터');
 sheet.getCell('B2').value=123;
 const image=source.addImage({base64:IMAGE,extension:'png'});
 sheet.addImage(image,{tl:{col:2,row:3},ext:{width:30,height:15}});
 const input=new Uint8Array(await source.xlsx.writeBuffer());
 const {workbook}=await importSpreadsheet(input,'그룹.xlsx');
 const {book,api,save,history}=createEngine(workbook);
 const rows={name:'insert_rows',arguments:{sheet:'데이터',start:1,count:3}};
 const cols={name:'insert_columns',arguments:{sheet:'데이터',start:1,count:2}};
 const spy=vi.spyOn(book,'insertSheet').mockImplementation(()=>{throw new Error('test rollback');});
 expect(()=>applySpreadsheetTools(book,history,[rows,cols,{name:'create_sheet',arguments:{name:'롤백',rows:10,columns:5}}])).toThrow('test rollback');
 spy.mockRestore();
 expect(book.getCustomMetadata()!.officer.preservation.edits).toBeUndefined();
 expect(await save()).toEqual(input);
 applySpreadsheetTools(book,history,[rows,cols]);
 expect(book.getActiveSheet().getRange('D5').getValue()).toBe(123);
 const anchor=async()=>descendants(await readPart(await JSZip.loadAsync(await save()),'xl/drawings/drawing1.xml'),'from')[0];
 expect(descendants(await anchor(),'row')[0].textContent).toBe('6');
 await api.undo();
 expect(book.getCustomMetadata()!.officer.preservation.edits).toBeUndefined();
 expect(book.getActiveSheet().getRange('B2').getValue()).toBe(123);
 await api.redo();
 expect(descendants(await anchor(),'col')[0].textContent).toBe('4');
},15000);

it('keeps filtered-out rows, their rules and the picture alignment during one discontiguous deletion and its undo',async()=>{
 const source=new ExcelJS.Workbook(), ws=source.addWorksheet('필터');
 ws.addRows([['종류','수량'],['삭제',2],['유지',3],['삭제',4],['유지',5],['삭제',6]]);
 ws.getCell('B9').value={formula:'SUM(B2:B6)',result:20};
 ws.autoFilter='A1:B6';
 for (let r=2;r<=6;r++) ws.getCell('B'+r).dataValidation={type:'whole',operator:'greaterThan',formulae:[0]};
 const image=source.addImage({base64:IMAGE,extension:'png'});
 ws.addImage(image,{tl:{col:2,row:8},ext:{width:30,height:15}});
 const zip=await JSZip.loadAsync(await source.xlsx.writeBuffer());
 const path='xl/worksheets/sheet1.xml';
 zip.file(path,(await zip.file(path)!.async('string')).replace(/<autoFilter[^>]*\/>/,
   '<autoFilter ref="A1:B6"><filterColumn colId="0"><filters><filter val="삭제"/></filters></filterColumn></autoFilter>'));
 const input=await zip.generateAsync({type:'uint8array'});
 const {workbook}=await importSpreadsheet(input,'필터.xlsx');
 const {book,api,save,history}=createEngine(workbook),sheet=book.getActiveSheet();
 await api.getFormula().onCalculationResultApplied(5000);
 expect(sheet.getFilter()!.getFilteredOutRows()).toEqual([2,4]);
 const before=history.getUndoRedoStatus(book.getId()).undos;
 sheet.deleteRows(2,1); // no visible rows
 expect(history.getUndoRedoStatus(book.getId()).undos).toBe(before);
 sheet.deleteRows(1,5);
 expect(history.getUndoRedoStatus(book.getId()).undos).toBe(before+1);
 const verify=async()=>{
   const result=await JSZip.loadAsync(await save());
   const sheetDoc=await readPart(result,path);
   expect(descendants(sheetDoc,'autoFilter')[0].getAttribute('ref')).toBe('A1:B3');
   expect(descendants(sheetDoc,'dataValidation')[0].getAttribute('sqref')).toBe('B2:B3');
   expect(descendants(sheetDoc,'f')[0].textContent).toBe('SUM(B2:B3)');
   expect(descendants(await readPart(result,'xl/drawings/drawing1.xml'),'row')[0].textContent).toBe('5');
   expect(sheet.getRange('B2:B3').getValues()).toEqual([[3],[5]]);
 };
 await verify();
 await api.undo();
 expect(sheet.getRange('B2:B6').getValues()).toEqual([[2],[3],[4],[5],[6]]);
 expect(book.getCustomMetadata()!.officer.preservation.edits).toBeUndefined();
 await save();
 await api.redo();await verify();
},15000);

it.each([false,true])('keeps cross-sheet validation, highlighting and internal links on their own sheets (drawing %s)',async opaque=>{
 const x=new ExcelJS.Workbook(),source=x.addWorksheet('기준 자료'),rules=x.addWorksheet('입력');
 source.getCell('B2').value=10;source.getCell('B3').value=60;source.getCell('B4').value=80;
 rules.getCell('D4').value=30;
 rules.getCell('D4').dataValidation={type:'custom',formulae:["D4>'기준 자료'!$B$2"]};
 rules.addConditionalFormatting({ref:'D4:D6',rules:[{type:'expression',formulae:["D4>'기준 자료'!$B$3"],priority:1,style:{font:{bold:true}}}]});
 rules.getCell('A1').value={text:'원본 값',hyperlink:"#'기준 자료'!B4"};
 rules.getCell('A2').value={text:'외부',hyperlink:'https://example.org/doc#B4'};
 rules.getCell('C7').value={formula:"'기준 자료'!B4",result:80};
 if(opaque)source.addImage(x.addImage({base64:IMAGE,extension:'png'}),{tl:{col:5,row:1},ext:{width:25,height:16}});
 const bytes=new Uint8Array(await x.xlsx.writeBuffer()),{workbook}=await importSpreadsheet(bytes,'기준.xlsx');
 const {book,save,api}=createEngine(workbook),sheet=book.getActiveSheet();
 expect(sheet.getSheetName()).toBe('기준 자료');
 const check=async(col:string,row:number)=>{
   const zip=await JSZip.loadAsync(await save()),root=await readPart(zip,'xl/worksheets/sheet2.xml');
   const dv=descendants(root,'dataValidation')[0],cf=descendants(root,'conditionalFormatting')[0];
   expect.soft(dv?.getAttribute('sqref')).toBe('D4');
   expect.soft(cf?.getAttribute('sqref')).toBe('D4:D6');
   expect.soft(descendants(root,'formula1')[0]?.textContent).toBe(`D4>'기준 자료'!$${col}$${row}`);
   expect.soft(descendants(root,'formula')[0]?.textContent).toBe(`D4>'기준 자료'!$${col}$${row+1}`);
   expect.soft(descendants(root,'f')[0]?.textContent).toBe(`'기준 자료'!${col}${row+2}`);
   const links=descendants(root,'hyperlink');
   const refs=descendants(await readPart(zip,'xl/worksheets/_rels/sheet2.xml.rels'),'Relationship').map(x=>x.getAttribute('Target'));
   const internal=links.find(x=>x.getAttribute('ref')==='A1')?.getAttribute('location');
   expect.soft(links.map(n=>n.getAttribute('ref'))).toEqual(['A1','A2']);
   expect.soft(refs).toContain('https://example.org/doc#B4');
   const target=`'기준 자료'!${col}${row+2}`;
   expect.soft((internal||refs.find(s=>s?.startsWith('#')))?.replace(/^#/,'')).toBe(target);
   for(const ref of refs)if(ref?.startsWith('#'))expect.soft(ref).toBe('#'+target);
   if(opaque)expect(zip.file('xl/media/image1.png')).not.toBeNull();
 };
 await check('B',2);
 sheet.insertRowsBefore(1,2);sheet.insertColumnsBefore(1,1);
 await check('C',4);
 await api.undo();await api.undo();await check('B',2);
 await api.redo();await api.redo();await check('C',4);
 sheet.deleteRows(0,1);sheet.deleteColumns(0,1);await check('B',3);
},20000);


it.each([false,true])('keeps whole-column and row rules compact and addressable after edits (drawing %s)',async opaque=>{
 const x=new ExcelJS.Workbook(),s=x.addWorksheet('범위');
 s.getCell('A2').value=14;
 s.getCell('F9').value={formula:'SUM(A:A)',result:14};
 s.getCell('G9').value={formula:'SUM(2:2)',result:14};
 s.getCell('C3').dataValidation={type:'whole',operator:'between',formulae:[1,99]};
 s.addConditionalFormatting({ref:'A5:XFD5',rules:[{type:'cellIs',operator:'greaterThan',formulae:[20],priority:1,style:{font:{bold:true}}}]});
 if(opaque)s.addImage(x.addImage({base64:IMAGE,extension:'png'}),{tl:{col:5,row:1},ext:{width:25,height:16}});
 const original=await JSZip.loadAsync(await x.xlsx.writeBuffer()),path='xl/worksheets/sheet1.xml';
 original.file(path,(await original.file(path)!.async('string')).replace('sqref="C3"','sqref="C1:C1048576"'));
 const bytes=await original.generateAsync({type:'uint8array'});
 const {workbook}=await importSpreadsheet(bytes,'범위.xlsx');
 const {book,api,save}=createEngine(workbook),sheet=book.getActiveSheet();
 const check=async(col:string,row:number,wholeCol:string,wholeRow:number)=>{
   const data=await save();
   const zip=await JSZip.loadAsync(data),root=await readPart(zip,path);
   expect.soft(descendants(root,'dataValidation').map(n=>n.getAttribute('sqref'))).toEqual([`${col}1:${col}1048576`]);
   expect.soft(descendants(root,'conditionalFormatting').map(n=>n.getAttribute('sqref'))).toEqual([`A${row}:XFD${row}`]);
   expect.soft(descendants(root,'f').map(n=>n.textContent)).toEqual([`SUM(${wholeCol}:${wholeCol})`,`SUM(${wholeRow}:${wholeRow})`]);
   expect.soft(descendants(root,'c').length).toBeLessThan(20);
   if(opaque)expect(zip.file('xl/media/image1.png')).not.toBeNull();
 };
 await check('C',5,'A',2);
 sheet.insertRowsBefore(0,2);sheet.insertColumnsBefore(0,1);
 await check('D',7,'B',4);
 await api.undo();await api.undo();await check('C',5,'A',2);
 await api.redo();await api.redo();await check('D',7,'B',4);
 sheet.deleteRows(0,1);sheet.deleteColumns(0,1);await check('C',6,'A',3);
},25000);


it.each([false,true])('does not parse an external workbook sub-address as a local hyperlink (drawing %s)',async opaque=>{
 const x=new ExcelJS.Workbook(),s=x.addWorksheet("대표' 자료"),links=x.addWorksheet('찾기');
 s.getCell('B2').value='확인';
 links.getCell('A1').value='시트 이동';
 links.getCell('B2').value={text:'외부 문서로',hyperlink:'https://example.org/doc.xlsx'};
 links.getCell('C2').value='이름';
 if(opaque)s.addImage(x.addImage({base64:IMAGE,extension:'png'}),{tl:{col:5,row:1},ext:{width:25,height:16}});
 const original=await JSZip.loadAsync(await x.xlsx.writeBuffer()),path='xl/worksheets/sheet2.xml';
 const dest="'대표'' 자료'!$B$2";
 original.file(path,(await original.file(path)!.async('string')).replace('<hyperlinks>',
   `<hyperlinks><hyperlink ref="A1" location="${dest}" tooltip="시트 안에서 이동"/><hyperlink ref="C2" location="정산범위"/>`)
   .replace('ref="B2" r:id=',`ref="B2" location="${dest}" r:id=`));
 const {workbook}=await importSpreadsheet(await original.generateAsync({type:'uint8array'}),'링크.xlsx');
 const {book,api,save}=createEngine(workbook),sheet=book.getActiveSheet();
 const check=async(target:string)=>{
   const data=await save(),zip=await JSZip.loadAsync(data),xml=await readPart(zip,path);
   const nodes=new Map(descendants(xml,'hyperlink').map(el=>[el.getAttribute('ref'),el]));
   expect.soft(nodes.get('A1')?.getAttribute('location')).toBe(target);
   expect.soft(nodes.get('A1')?.getAttribute('tooltip')).toBe('시트 안에서 이동');
   expect.soft(nodes.get('C2')?.getAttribute('location')).toBe('정산범위');
   expect.soft(nodes.get('B2')?.getAttribute('location')).toBe(dest);
   const rels=await readPart(zip,'xl/worksheets/_rels/sheet2.xml.rels');
   expect.soft(descendants(rels,'Relationship').map(n=>n.getAttribute('Target'))).toContain('https://example.org/doc.xlsx');
   const {workbook:saved}=await importSpreadsheet(data,'다시 읽기.xlsx');
   const cell=saved.sheets[saved.sheetOrder[1]].cellData![0][0];
   expect.soft(cell.v).toBe('시트 이동');
   expect.soft(cell.custom?.officer.hyperlink).toBe('#'+target);
 };
 await check(dest);
 sheet.insertRowsBefore(0,2);sheet.insertColumnsBefore(0,1);
 await check("'대표'' 자료'!$C$4");
 if(!opaque){sheet.setName('합계');await check("'합계'!$C$4");await api.undo();}
 sheet.deleteRows(3,1);await check('#REF!');
 await api.undo();await check("'대표'' 자료'!$C$4");
},20000);


it('keeps query table field bindings across value edits, column insert, delete, reopen and undo', async()=>{
 const bytes=await queryTableFixture(),{workbook}=await importSpreadsheet(bytes,'재고.xlsx');
 const {book,api,save}=createEngine(workbook),sheet=book.getActiveSheet();
 const query='xl/queryTables/queryTable3.xml';
 const check=async(wanted:string[])=>{
  const saved=await save(),archive=await JSZip.loadAsync(saved);
  const table=await readPart(archive,'xl/tables/table1.xml');
  const data=await readPart(archive,query);
  expect(descendants(table,'tableColumn').map(c=>c.getAttribute('queryTableFieldId')).filter(Boolean)).toEqual(wanted);
  expect(table.documentElement.getAttribute('connectionId')).toBe('2');
  expect(descendants(data,'queryTableFields')[0].getAttribute('count')).toBe(String(wanted.length));
  expect(descendants(data,'queryTableField').map(f=>[f.getAttribute('id'),f.getAttribute('tableColumnId')]))
    .toEqual(wanted.map(id=>[id,String(Number(id)-30)]));
  expect(await archive.file('xl/connections.xml')!.async('string')).toContain('name="StockData"');
  const reopened=await importSpreadsheet(saved,'다시 연 재고.xlsx');
  expect(reopened.workbook.sheets[reopened.workbook.sheetOrder[0]].cellData?.[1]?.[0]?.v).toBe('색연필');
 };
 sheet.getRange('A2').setValue('색연필');
 await check(['40','41','42']);
 sheet.insertColumnsBefore(1,1);
 await check(['40','41','42']);
 sheet.deleteColumns(2,1);
 await check(['40','42']);
 await api.undo();
 await check(['40','41','42']);
});

async function expansionFixture(customize?:(sheet:ExcelJS.Worksheet)=>void, template?:string) {
 const original=new ExcelJS.Workbook(),s=original.addWorksheet('주문');
 s.addTable({name:'Orders',ref:'B2',columns:[{name:'상품'},{name:'수량'},{name:'금액'}],
   rows:[['귤',2,4],['사과',3,6]]});
 for (const row of [3,4]){
   s.getCell('D'+row).value={formula:'C'+row+'*2',result:(row-1)*2};
   s.getCell('C'+row).numFmt='#,##0';s.getCell('D'+row).numFmt='#,##0.00';
 }
 for (const cell of ['C3','C4']) s.getCell(cell).dataValidation={type:'whole',operator:'between',formulae:[1,100]};
 customize?.(s);
 let bytes:Uint8Array=new Uint8Array(await original.xlsx.writeBuffer());
 if (template) {
   const zip=await JSZip.loadAsync(bytes), path='xl/tables/table1.xml';
   const xml=await zip.file(path)!.async('string');
   zip.file(path,xml.replace(/(<tableColumn [^>]*name="금액"[^>]*)\/>/,
     '$1><calculatedColumnFormula>'+template+'</calculatedColumnFormula></tableColumn>'));
   bytes=await zip.generateAsync({type:'uint8array'});
 }
 return createEngine((await importSpreadsheet(bytes,'주문.xlsx')).workbook);
}

it('table expansion inherits a repeated formula, format and validation without moving sheet rows',async()=>{
 const {api,book,save,history}=await expansionFixture(s=>{s.getCell('G5').value='유지';});
 const sheet=book.getActiveSheet();
 const check=async(expanded:boolean,value:string|null)=>{
   const bytes=await save(), z=await JSZip.loadAsync(bytes);
   expect(sheet.getRange('D5').getFormula()).toBe(expanded?'=C5*2':'');
   expect(sheet.getRange('B5').getValue()).toBe(value);
   const t=await readPart(z,'xl/tables/table1.xml');
   expect(t.documentElement.getAttribute('ref')).toBe(expanded?'B2:D5':'B2:D4');
   expect(descendants(t,'autoFilter')[0].getAttribute('ref')).toBe(expanded?'B2:D5':'B2:D4');
   expect(descendants(await readPart(z,'xl/worksheets/sheet1.xml'),'dataValidation')[0].getAttribute('sqref')).toBe(expanded?'C3:C5':'C3:C4');
   expect(sheet.getRange('G5').getValue()).toBe('유지');
   const roundTrip=new ExcelJS.Workbook();
   await roundTrip.xlsx.load(bytes as never);
   const row=roundTrip.worksheets[0];
   for (const col of ['C','D']) {
     expect(row.getCell(col+'5').numFmt).toBe(expanded?row.getCell(col+'4').numFmt:undefined);
   }
 };
 await api.getFormula().onCalculationResultApplied(5000);
 sheet.getRange('B5').setValue('배');
 expect(history.getUndoRedoStatus(book.getId()).undos).toBe(2);
 await check(true,'배');
 await api.undo();await check(false,'배');
 await api.undo();await check(false,null);
 await api.redo();await check(false,'배');
 await api.redo();await check(true,'배');
 sheet.getRange('C5').setValue(8);
 await check(true,'배');
 expect(sheet.getRange('D5').getValue()).toBe(16);
},15000);

it('table expansion preserves a typed price, existing target formats, and a separate validation',async()=>{
 const {book,save}=await expansionFixture(s=>{
   s.getCell('C5').numFmt='0%';
   s.getCell('C5').dataValidation={type:'whole',operator:'equal',formulae:[3]};
 });
 const sheet=book.getActiveSheet();
 sheet.getRange('D5').setValue(44);
 const result=await save(), output=await JSZip.loadAsync(result);
 expect(sheet.getRange('D5').getValue()).toBe(44);
 expect(sheet.getRange('D5').getFormula()).toBe('');
 const read=new ExcelJS.Workbook();
 await read.xlsx.load(result as never);
 expect(read.worksheets[0].getCell('C5').numFmt).toBe('0%');
 expect(read.worksheets[0].getCell('C5').dataValidation.formulae).toEqual([3]);
 expect((await readPart(output,'xl/tables/table1.xml')).documentElement.getAttribute('ref')).toBe('B2:D5');
});

it('table expansion ignores inconsistent patterns and partial column validation',async()=>{
 const {book,save}=await expansionFixture(s=>{
   s.getCell('C3').dataValidation=undefined as never;
   s.getCell('C4').numFmt='0%';
   s.getCell('D4').value={formula:'C4*3',result:9};
 });
 const sheet=book.getActiveSheet();
 sheet.getRange('B5').setValue('배');
 const read=new ExcelJS.Workbook();
 await read.xlsx.load(await save() as never);
 const row=read.worksheets[0];
 expect(row.getCell('D5').formula).toBeUndefined();
 expect(row.getCell('C5').dataValidation).toBeUndefined();
 expect(row.getCell('C5').numFmt).toBeUndefined();
});

it('table expansion follows later row and column edits, including removal of just the appended row',async()=>{
 const {api,book,save}=await expansionFixture();
 const sheet=book.getActiveSheet();
 const range=async()=> (await readPart(await JSZip.loadAsync(await save()),'xl/tables/table1.xml')).documentElement.getAttribute('ref');
 sheet.getRange('B5').setValue('배');
 sheet.getRange('B6').setValue('자두');
 expect(await range()).toBe('B2:D6');
 sheet.insertRowsBefore(0,1);
 sheet.insertColumnsBefore(0,1);
 expect(await range()).toBe('C3:E7');
 expect(sheet.getRange('E7').getFormula()).toBe('=D7*2');
 sheet.deleteRows(6,1);
 expect(await range()).toBe('C3:E6');
 await api.undo();expect(await range()).toBe('C3:E7');
 await api.undo();await api.undo();expect(await range()).toBe('B2:D6');
 await api.undo();expect(await range()).toBe('B2:D5');
 await api.undo();await api.undo();expect(await range()).toBe('B2:D4');
},15000);

it('table expansion supports declared calculation templates but keeps source formulas protected',async()=>{
 const {api,book,save}=await expansionFixture(undefined,'C3*2');
 const sheet=book.getActiveSheet();
 sheet.getRange('B5').setValue('오렌지');
 sheet.getRange('C5').setValue(11);
 sheet.getRange('D6').setValue(101);
 const out=await save(),zip=await JSZip.loadAsync(out);
 const table=await readPart(zip,'xl/tables/table1.xml');
 expect(table.documentElement.getAttribute('ref')).toBe('B2:D6');
 expect(descendants(table,'calculatedColumnFormula')[0].textContent).toBe('C3*2');
 const file=new ExcelJS.Workbook();
 await file.xlsx.load(out as never);
 expect(file.worksheets[0].getCell('D5').value).toMatchObject({formula:'C5*2',result:22});
 expect(file.worksheets[0].getCell('D6').value).toBe(101);
 sheet.getRange('D3').setValue(10);
 await expect(save()).rejects.toThrow(/D3.*계산 열/);
 await api.undo();
 await save();
});

it.each([false,true])('table expansion waits for keyboard input validation (accepted %s)',async accepted=>{
 const {book,save,history}=await expansionFixture();
 const sheet=book.getActiveSheet(),inject=univer.__getInjector();
 const hooks=inject.get(SheetInterceptorService);
 hooks.writeCellInterceptor.intercept(VALIDATE_CELL,{priority:100,handler:(prior,_context,next)=>next(Promise.resolve(prior).then(valid=>!!valid && accepted))});
 const key='new-item',unitId=book.getId();
 const result=inject.get(ICommandService).syncExecuteCommand(SetRangeValuesCommand.id,{
   unitId,subUnitId:sheet.getSheetId(),redoUndoId:key,range:sheet.getRange('B5').getRange(),value:{v:'자두'}
 });
 expect(result).toBe(true);
 const validating=hooks.onValidateCell(book.getWorkbook(),sheet.getSheet(),4,1,key);
 expect(history.pitchTopUndoElement()?.id).toBe(key);
 expect(sheet.getRange('D5').getFormula()).toBe('');
 expect(await validating).toBe(accepted);
 if (!accepted) history.rollback(key,unitId);
 expect(sheet.getRange('B5').getValue()).toBe(accepted?'자두':null);
 expect(sheet.getRange('D5').getFormula()).toBe(accepted?'=C5*2':'');
 const xml=await readPart(await JSZip.loadAsync(await save()),'xl/tables/table1.xml');
 expect(xml.documentElement.getAttribute('ref')).toBe(accepted?'B2:D5':'B2:D4');
});

it('table expansion updates dependent totals and preserves Excel structured references on save and undo',async()=>{
 const {api,book,save}=await expansionFixture(s=>{
   for (const r of [3,4]) s.getCell('D'+r).value={formula:'[@수량]*2',result:(r-1)*2};
   s.getCell('G3').value={formula:'SUM(Orders[금액])',result:10};
 },'[@수량]*2');
 const sheet=book.getActiveSheet();
 await api.getFormula().onCalculationResultApplied(5000);
 sheet.getRange('C5').setValue(7);
 const bytes=await save();
 expect(sheet.getRange('D5').getValue()).toBe(14);
 expect(sheet.getRange('G3').getValue()).toBe(24);
 const xml=await readPart(await JSZip.loadAsync(bytes),'xl/worksheets/sheet1.xml');
 expect(xml.querySelector('c[r="D5"] f')?.textContent).toBe('[@수량]*2');
 await api.undo();
 await api.getFormula().onCalculationResultApplied(5000);
 expect(sheet.getRange('G3').getValue()).toBe(10);
 expect(sheet.getRange('C5').getValue()).toBe(7);
 await api.redo();
 await api.getFormula().onCalculationResultApplied(5000);
 expect(sheet.getRange('G3').getValue()).toBe(24);
});

it.each(['protected','merged','overlap','occupied'])('table expansion respects %s rows',async mode=>{
 const {book,save}=await expansionFixture(s=>{
   if(mode==='protected') (s as any).sheetProtection={sheet:true};
   if(mode==='merged') s.mergeCells('D5:E5');
   if(mode==='occupied') s.getCell('D5').value='유지';
   if(mode==='overlap') s.addTable({name:'Taxes',ref:'D5',columns:[{name:'세율'}],rows:[[0.1]]});
 });
 const sheet=book.getActiveSheet();
 sheet.getRange('B5').setValue('자두');
 expect(sheet.getRange('D5').getFormula()).toBe('');
 if(mode==='occupied') expect(sheet.getRange('D5').getValue()).toBe('유지');
 const table=await readPart(await JSZip.loadAsync(await save()),'xl/tables/table1.xml');
 expect(table.documentElement.getAttribute('ref')).toBe(mode==='occupied'?'B2:D5':'B2:D4');
});

it.each(['SEQUENCE(3)','[외부.xlsx]자료!B3','FOO1(C3)','A3:A4','XFE2'])(
 'table expansion does not propagate spills, other workbooks or unknown names (%s)',async template=>{
 const {book,save}=await expansionFixture(undefined,template);
 const sheet=book.getActiveSheet();
 sheet.getRange('B5').setValue('딸기');
 expect(sheet.getRange('D5').getFormula()).toBe('');
 const xml=await readPart(await JSZip.loadAsync(await save()),'xl/worksheets/sheet1.xml');
 expect(xml.querySelector('c[r="D5"] f')).toBeNull();
});

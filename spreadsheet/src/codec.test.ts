import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { runInNewContext } from 'node:vm';
import { importSpreadsheet, exportSpreadsheet } from './codec';
import { hasSpreadsheetPreservation } from './preservation';
import type { IWorkbookData } from '@univerjs/core';

// Match Vite's browser entry: it bundles a different JSZip than ExcelJS's Node entry.
vi.mock('exceljs', async () => {
  const {createRequire}=await import('node:module');
  return {default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};
});

const bytes = async (book: ExcelJS.Workbook) => new Uint8Array(await book.xlsx.writeBuffer());
const load = async (data: Uint8Array) => { const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(data as never); return workbook; };
function first(book: IWorkbookData) { return book.sheets[book.sheetOrder[0]]; }
function resource(book: IWorkbookData, name: string) { return JSON.parse(book.resources!.find(item => item.name === name)!.data); }
async function fixture() {
  const book = new ExcelJS.Workbook(); book.creator = 'Folio tests';
  const sheet = book.addWorksheet('개발 견적');
  sheet.getCell('A1').value = '항목'; sheet.getCell('B1').value = '금액';
  sheet.getCell('A2').value = '설계'; sheet.getCell('B2').value = 120000;
  sheet.getCell('A3').value = '구현'; sheet.getCell('B3').value = 230000;
  sheet.getCell('B4').value = { formula: 'SUM(B2:B3)', result: 350000 };
  sheet.getCell('A6').value = '병합'; sheet.mergeCells('A6:C6');
  sheet.getCell('A1').style = { font: { name: 'Gulim', size: 10, bold: true, italic: true, color: { argb: 'FF123456' }, underline: 'double' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCCDDEE' } }, alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }, border: { bottom: { style: 'double', color: { argb: 'FF223344' } } } };
  sheet.getCell('B2').numFmt = '#,##0"원"'; sheet.getCell('F8').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } };
  sheet.getRow(2).height = 30; sheet.getRow(9).height = 25; sheet.getRow(9).hidden = true;
  sheet.getColumn(1).width = 25; sheet.getColumn(5).hidden = true;
  sheet.views = [{ state: 'frozen', xSplit: 1, ySplit: 1, topLeftCell: 'B2', zoomScale: 125, showGridLines: false }];
  sheet.getCell('C2').value = true;
  sheet.getCell('D2').value = new Date('2026-10-13T00:00:00Z'); sheet.getCell('D2').numFmt = 'yyyy-mm-dd';
  sheet.getCell('A10').value = { richText: [{ text: '굵게', font: { bold: true } }, { text: ' 보통', font: { color: { argb: 'FF00AA00' } } }] };
  sheet.getCell('A11').value = { text: 'OpenAI', hyperlink: 'https://openai.com', tooltip: '링크' };
  sheet.getCell('A12').value = { error: '#DIV/0!' }; sheet.getCell('A12').note = '테스트 메모';
  sheet.autoFilter = 'A1:B4'; sheet.getCell('C3').dataValidation = { type: 'list', formulae: ['"진행,완료"'], allowBlank: true, showErrorMessage: true, error: '목록에서 선택' };
  sheet.addConditionalFormatting({ ref: 'B2:B3', rules: [{ type: 'cellIs', operator: 'greaterThan', formulae: ['200000'], priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00FF00' } } } }] });
  book.addWorksheet('숨김', { state: 'veryHidden' }).getCell('A1').value = '비공개';
  book.definedNames.add("'개발 견적'!$B$2:$B$3", 'Costs');
  return book;
}

describe('Office Excel codec binary roundtrip', () => {
  it('keeps themed quote text visible, gray headings and intentional white text through XLSX save', async () => {
    const source = new ExcelJS.Workbook(), sheet = source.addWorksheet('견적서');
    // ExcelJS reads/writes these SpreadsheetML fields but omits them from Color's typings.
    const indexed = (index: number) => ({ indexed: index } as unknown as Partial<ExcelJS.Color>);
    sheet.getCell('B14').value = '품목 및 규격';
    sheet.getCell('B14').style = { font: { bold: true, color: { theme: 1 } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { theme: 0, tint: -0.14999847407452621 } as Partial<ExcelJS.Color> } };
    sheet.getCell('G16').value = 50000;
    sheet.getCell('G16').style = { font: { color: { theme: 1 } }, numFmt: '#,##0', fill: { type: 'pattern', pattern: 'solid', fgColor: indexed(65) } };
    sheet.mergeCells('G16:H16');
    sheet.getCell('B11').value = { richText: [{ text: '합계 금액', font: { color: { theme: 1 } } }] };
    sheet.getCell('A1').value = '흰 글씨';
    sheet.getCell('A1').style = { font: { color: { theme: 0 } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { theme: 1 } } };
    sheet.getCell('A2').value = '지정한 흰 글씨';
    sheet.getCell('A2').style = { font: { color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: indexed(0) } };
    const { workbook } = await importSpreadsheet(await bytes(source), '공개 견적서.xlsx'), imported = first(workbook);
    expect(imported.cellData![13][1].s).toMatchObject({ cl: { rgb: '#000000' }, bg: { rgb: '#D9D9D9' } });
    expect(imported.cellData![15][6]).toMatchObject({ v: 50000, s: { cl: { rgb: '#000000' }, bg: { rgb: '#FFFFFF' } } });
    expect(imported.cellData![10][1].p!.body!.textRuns![0].ts).toMatchObject({ cl: { rgb: '#000000' } });
    for (const row of [0, 1]) expect(imported.cellData![row][0].s).toMatchObject({ cl: { rgb: '#FFFFFF' }, bg: { rgb: '#000000' } });
    const saved = (await load(await exportSpreadsheet(workbook))).worksheets[0];
    expect(saved.getCell('G16').value).toBe(50000);
    expect(saved.getCell('G16').font.color).toEqual({ argb: 'FF000000' });
    expect(saved.getCell('B14').fill).toMatchObject({ fgColor: { argb: 'FFD9D9D9' } });
    expect(saved.getCell('A1').font.color).toEqual({ argb: 'FFFFFFFF' });
    expect(saved.model.merges).toContain('G16:H16');
  });
  it('다른 iframe realm에서 건네받은 Uint8Array로 XLSX를 연다', async () => {
    const original=await bytes(await fixture());
    const foreign=runInNewContext('Uint8Array.from(bytes)',{bytes:Array.from(original)}) as Uint8Array;
    expect(foreign instanceof Uint8Array).toBe(false);
    const {workbook}=await importSpreadsheet(foreign,'다른 창.xlsx');
    expect(first(workbook).cellData![3][1]).toMatchObject({f:'=SUM(B2:B3)',v:350000});
    expect(Array.from(foreign)).toEqual(Array.from(original));
    const saved=await load(await exportSpreadsheet(workbook));
    expect(saved.getWorksheet('개발 견적')!.getCell('B4').result).toBe(350000);
  });
  it('XLSX 텍스트·수식·서식·병합·날짜·숨김·틀 고정을 실제 저장 후 유지한다', async () => {
    const { workbook, warnings } = await importSpreadsheet(await bytes(await fixture()), '개발 견적.xlsx');
    expect(warnings).toEqual([]);
    const sheet = first(workbook);
    expect(sheet.cellData![3][1]).toMatchObject({ f: '=SUM(B2:B3)', v: 350000, t: 2 });
    expect(sheet.freeze).toMatchObject({ xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 });
    expect(sheet.cellData![7][5].s).toMatchObject({ bg: { rgb: '#FF0000' } });
    expect(sheet.rowData![8]).toMatchObject({ hd: 1, h: 25 * 96 / 72 });
    expect(sheet.cellData![9][0].p?.body?.textRuns).toHaveLength(2);
    sheet.cellData![1][1].v = 150000; sheet.cellData![3][1].v = 380000;
    const reloaded = await load(await exportSpreadsheet(workbook)), result = reloaded.getWorksheet('개발 견적')!;
    expect(result.getCell('B2').value).toBe(150000); expect(result.getCell('B4').formula).toBe('SUM(B2:B3)');
    expect(result.getCell('B4').result).toBe(380000); expect(result.getCell('B2').numFmt).toBe('#,##0"원"');
    expect(result.getCell('A1').font).toMatchObject({ name: 'Gulim', size: 10, bold: true, italic: true, underline: 'double', color: { argb: 'FF123456' } });
    expect(result.getCell('A1').alignment).toMatchObject({ horizontal: 'center', vertical: 'middle', wrapText: true });
    expect(result.getCell('A1').border.bottom).toMatchObject({ style: 'double', color: { argb: 'FF223344' } });
    expect(result.getCell('F8').fill).toMatchObject({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } });
    expect(result.model.merges).toContain('A6:C6'); expect(result.getCell('A6').value).toBe('병합');
    expect(result.getRow(2).height).toBe(30); expect(result.getColumn(1).width).toBe(25); expect(result.getColumn(5).hidden).toBe(true);
    expect(result.views[0]).toMatchObject({ state: 'frozen', xSplit: 1, ySplit: 1, topLeftCell: 'B2', zoomScale: 125, showGridLines: false });
    expect(result.getCell('D2').value).toEqual(new Date('2026-10-13T00:00:00Z'));
    expect(result.getCell('C2').value).toBe(true);
    expect(reloaded.getWorksheet('숨김')!.state).toBe('veryHidden');
    expect(reloaded.definedNames.model).toContainEqual({ name: 'Costs', ranges: ["'개발 견적'!$B$2:$B$3"] });
    expect(result.getCell('A10').value).toMatchObject({ richText: [{ text: '굵게', font: { bold: true } }, { text: ' 보통', font: { color: { argb: 'FF00AA00' } } }] });
    expect(result.getCell('A11').value).toMatchObject({ text: 'OpenAI', hyperlink: 'https://openai.com' });
    expect(result.getCell('A12').value).toEqual({ error: '#DIV/0!' }); expect(result.getCell('A12').note).toBeTruthy();
  });

  it('필터 조건·목록 유효성·조건부 서식을 엔진 resource와 XLSX XML 양쪽으로 저장한다', async () => {
    const { workbook } = await importSpreadsheet(await bytes(await fixture()), 'rules.xlsx');
    const id = workbook.sheetOrder[0], filters = resource(workbook, 'SHEET_FILTER_PLUGIN');
    filters[id].filterColumns = [{ colId: 1, customFilters: { and: 1, customFilters: [{ operator: 'greaterThan', val: 100000 }, { operator: 'lessThan', val: 300000 }] } }];
    workbook.resources!.find(item => item.name === 'SHEET_FILTER_PLUGIN')!.data = JSON.stringify(filters);
    const output = await exportSpreadsheet(workbook), reopened = await importSpreadsheet(output, 'rules.xlsx');
    expect(resource(reopened.workbook, 'SHEET_FILTER_PLUGIN')[id].filterColumns[0]).toMatchObject({ colId: 1, customFilters: { and: 1, customFilters: [{ operator: 'greaterThan', val: '100000' }, { operator: 'lessThan', val: '300000' }] } });
    const validations = resource(reopened.workbook, 'SHEET_DATA_VALIDATION_PLUGIN')[id];
    expect(validations[0]).toMatchObject({ type: 'list', formula1: '진행,완료', ranges: [{ startRow: 2, endRow: 2, startColumn: 2, endColumn: 2 }], allowBlank: true, error: '목록에서 선택' });
    expect(resource(reopened.workbook, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN')[id][0]).toMatchObject({ rule: { type: 'highlightCell', subType: 'number', operator: 'greaterThan', value: 200000, style: { bg: { rgb: '#00FF00' } } } });
    const excel = await load(output); expect(excel.worksheets[0].getCell('C3').dataValidation).toMatchObject({ type: 'list', formulae: ['"진행,완료"'] });
    const zip = await JSZip.loadAsync(output), xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(xml).toContain('<customFilter operator="greaterThan" val="100000"/>');
  });

  it('1904 날짜 체계와 Excel 호환 날짜 일련번호 60을 그대로 보존한다', async () => {
    const book = new ExcelJS.Workbook(); book.properties.date1904 = true;
    const sheet = book.addWorksheet('Dates'); sheet.getCell('A1').value = new Date('2026-10-13T00:00:00Z'); sheet.getCell('A1').numFmt = 'yyyy-mm-dd';
    const { workbook } = await importSpreadsheet(await bytes(book), 'date.xlsx');
    expect(workbook.dateSystem).toBe('date1904'); const reopened = await load(await exportSpreadsheet(workbook));
    expect(reopened.properties.date1904).toBe(true); expect(reopened.worksheets[0].getCell('A1').value).toEqual(new Date('2026-10-13T00:00:00Z'));
    const old = new ExcelJS.Workbook(); old.addWorksheet('1900').getCell('A1').value = 60; old.worksheets[0].getCell('A1').numFmt = 'yyyy-mm-dd';
    expect(first((await importSpreadsheet(await bytes(old), '1900.xlsx')).workbook).cellData![0][0].v).toBe(60);
  });

  it('공유 수식은 각 셀의 실제 참조 수식으로 풀어 보존한다', async () => {
    const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('Shared');
    sheet.getCell('A1').value = 3; sheet.getCell('A2').value = 7;
    sheet.fillFormula('B1:B2', 'A1*2', [6, 14]);
    const { workbook } = await importSpreadsheet(await bytes(book), 'shared.xlsx');
    expect(first(workbook).cellData![1][1].f).toBe('=A2*2');
    const result = await load(await exportSpreadsheet(workbook)); expect(result.worksheets[0].getCell('B2').formula).toBe('A2*2');
  });

  it('XLS를 실제 바이너리에서 읽고 XLSX로 저장한다', async () => {
    const legacy = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet([['항목', '가격'], ['개발', 100], ['합계', 0]]);
    sheet.B3 = { t: 'n', v: 100, f: 'SUM(B2:B2)' }; sheet['!merges'] = [XLSX.utils.decode_range('A5:B5')];
    XLSX.utils.book_append_sheet(legacy, sheet, '기존 견적');
    const input = new Uint8Array(XLSX.write(legacy, { type: 'array', bookType: 'biff8' }));
    const { workbook, warnings } = await importSpreadsheet(input, '기존.xls');
    expect(warnings.some(warning => warning.includes('XLSX로 저장'))).toBe(true);
    expect(hasSpreadsheetPreservation(workbook)).toBe(false);
    const output = await load(await exportSpreadsheet(workbook));
    expect(output.worksheets[0].getCell('A2').value).toBe('개발'); expect(output.worksheets[0].getCell('B3').value).toBe(100);
    expect(output.worksheets[0].model.merges).toContain('A5:B5');
  });

  it('HTML 표와 Excel 2003 XML로 만든 XLS를 한글 그대로 연다',async()=>{
    const html='<html><head><meta charset="utf-8"></head><body><table><tr><td>한글 견적</td><td>금액</td></tr><tr><td>개발</td><td>100</td></tr></table></body></html>';
    const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['한글 견적','금액'],['개발',100]]),'기존 문서');
    const xml=XLSX.write(book,{type:'string',bookType:'xlml'});
    for(const text of [html,xml]){const {workbook}=await importSpreadsheet(new TextEncoder().encode(text),'기존.xls');expect(first(workbook).cellData![0][0].v).toBe('한글 견적');expect(first(workbook).cellData![1][0].v).toBe('개발');expect((await load(await exportSpreadsheet(workbook))).worksheets[0].getCell('B2').value).toBe(100);}
  });

  it('UTF-16 및 EUC-KR HTML XLS와 UTF-16 SpreadsheetML XLS를 읽는다',async()=>{
    const prefix='<html><meta charset="euc-kr"><table><tr><td>',suffix='</td></tr></table></html>';
    const euc=new Uint8Array([...new TextEncoder().encode(prefix),0xc7,0xd1,0xb1,0xdb,...new TextEncoder().encode(suffix)]);
    expect(first((await importSpreadsheet(euc,'다운로드.xls')).workbook).cellData![0][0].v).toBe('한글');
    const source=XLSX.utils.book_new();XLSX.utils.book_append_sheet(source,XLSX.utils.aoa_to_sheet([['한글']]),'문서');
    for(const text of [prefix.replace('euc-kr','utf-16')+'한글'+suffix,XLSX.write(source,{type:'string',bookType:'xlml'})]){
      const bytes=new Uint8Array(2+text.length*2);bytes[0]=255;bytes[1]=254;for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);bytes[i*2+2]=c&255;bytes[i*2+3]=c>>8;}
      expect(first((await importSpreadsheet(bytes,'다운로드.xls')).workbook).cellData![0][0].v).toBe('한글');
    }
  });

  it('확장자만 XLS인 XLSX도 열고 XLSX 사본으로 저장한다',async()=>{
    const original=await bytes(await fixture()),{workbook,warnings}=await importSpreadsheet(original,'확장자만.xls');
    expect(first(workbook).cellData![1][0].v).toBe('설계');expect(first(workbook).cellData![3][1].f).toBe('=SUM(B2:B3)');
    expect(warnings.some(warning=>warning.includes('XLSX로 저장'))).toBe(true);
    expect((await load(await exportSpreadsheet(workbook))).worksheets[0].getCell('B4').result).toBe(350000);
  });

  it('한글 CSV와 따옴표·쉼표·줄바꿈을 보존하고 = 문장을 수식으로 실행하지 않는다', async () => {
    const data = new TextEncoder().encode('항목,설명,코드\r\n개발,"쉼표, 포함\n두 줄",0012\r\n=1+1,일반 텍스트,0');
    const { workbook } = await importSpreadsheet(data, '목록.csv');
    expect(first(workbook).cellData![1][1].v).toBe('쉼표, 포함\n두 줄');
    expect(first(workbook).cellData![1][2].v).toBe('0012');
    expect(first(workbook).cellData![2][0]).toMatchObject({ v: '=1+1' }); expect(first(workbook).cellData![2][0].f).toBeUndefined();
    const result = await load(await exportSpreadsheet(workbook)); expect(result.worksheets[0].getCell('A3').value).toBe('=1+1');
  });

  it('지원하지 않는 그림·피벗·매크로는 구체적인 경고로 알려준다', async () => {
    const zip = await JSZip.loadAsync(await bytes(await fixture()));
    zip.file('xl/media/unsupported.png', new Uint8Array([1])); zip.file('xl/pivotTables/pivotTable1.xml', '<pivotTableDefinition/>'); zip.file('xl/vbaProject.bin', new Uint8Array([1]));
    const { warnings } = await importSpreadsheet(await zip.generateAsync({ type: 'uint8array' }), 'unsupported.xlsx');
    expect(warnings.some(warning => warning.includes('그림·차트·도형'))).toBe(true); expect(warnings.some(warning => warning.includes('피벗'))).toBe(true); expect(warnings.some(warning => warning.includes('VBA'))).toBe(true);
  });

  it('지원하지 않는 새 부가 기능을 저장할 때 조용히 버리지 않는다', async () => {
    const { workbook } = await importSpreadsheet(await bytes(await fixture()), 'rules.xlsx');
    const rules = resource(workbook, 'SHEET_DATA_VALIDATION_PLUGIN'); rules[workbook.sheetOrder[0]][0].type = 'checkbox';
    workbook.resources!.find(item => item.name === 'SHEET_DATA_VALIDATION_PLUGIN')!.data = JSON.stringify(rules);
    await expect(exportSpreadsheet(workbook)).rejects.toThrow('체크박스');
  });

  it('A열 이외에서 시작하는 필터와 편집기로 만든 JSON 목록을 Excel 형식으로 변환한다', async () => {
    const { workbook } = await importSpreadsheet(await bytes(await fixture()), 'offset.xlsx');
    const id = workbook.sheetOrder[0], filters = resource(workbook, 'SHEET_FILTER_PLUGIN');
    filters[id] = { ref: { startRow: 0, endRow: 4, startColumn: 2, endColumn: 4 }, filterColumns: [{ colId: 3, filters: { filters: ['완료'], blank: true } }] };
    workbook.resources!.find(item => item.name === 'SHEET_FILTER_PLUGIN')!.data = JSON.stringify(filters);
    const validations = resource(workbook, 'SHEET_DATA_VALIDATION_PLUGIN'); validations[id][0].formula1 = JSON.stringify(['대기', '완료']);
    workbook.resources!.find(item => item.name === 'SHEET_DATA_VALIDATION_PLUGIN')!.data = JSON.stringify(validations);
    const data = await exportSpreadsheet(workbook), zip = await JSZip.loadAsync(data), xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(xml).toContain('<autoFilter ref="C1:E5"><filterColumn colId="1">');
    const roundtrip = await importSpreadsheet(data, 'offset.xlsx'); expect(resource(roundtrip.workbook, 'SHEET_FILTER_PLUGIN')[id].filterColumns[0].colId).toBe(3);
    expect((await load(data)).worksheets[0].getCell('C3').dataValidation.formulae).toEqual(['"대기,완료"']);
  });

  it('병합 셀 오른쪽 테두리와 빈 서식 셀을 보존한다', async () => {
    const source = new ExcelJS.Workbook(), sheet = source.addWorksheet('Merged');
    sheet.getCell('A1').value = '병합'; sheet.mergeCellsWithoutStyle('A1:C2');
    sheet.getCell('C2').border = { right: { style: 'thick', color: { argb: 'FFFF0000' } }, bottom: { style: 'double', color: { argb: 'FF0000FF' } } };
    const { workbook } = await importSpreadsheet(await bytes(source), 'merged.xlsx');
    const output = await load(await exportSpreadsheet(workbook));
    expect(output.worksheets[0].getCell('C2').border).toMatchObject({ right: { style: 'thick', color: { argb: 'FFFF0000' } }, bottom: { style: 'double', color: { argb: 'FF0000FF' } } });
    expect(output.worksheets[0].getCell('A1').value).toBe('병합');
  });

  it('이름 정의를 계산 엔진에 전달하고 수정한 참조로 저장한다', async () => {
    const { workbook } = await importSpreadsheet(await bytes(await fixture()), 'names.xlsx');
    const names = resource(workbook, 'SHEET_DEFINED_NAME_PLUGIN'), entry = Object.values(names)[0] as { name: string; formulaOrRefString: string };
    expect(entry.name).toBe('Costs'); expect(entry.formulaOrRefString).toContain('$B$2:$B$3');
    entry.formulaOrRefString = "'개발 견적'!$B$2:$B$4";
    workbook.resources!.find(item => item.name === 'SHEET_DEFINED_NAME_PLUGIN')!.data = JSON.stringify(names);
    expect((await load(await exportSpreadsheet(workbook))).definedNames.model).toContainEqual({ name: 'Costs', ranges: ["'개발 견적'!$B$2:$B$4"] });
  });

  it('서명된 파일·잘못된 파일·빈 통합 문서는 명시적으로 거부한다', async () => {
    await expect(importSpreadsheet(new Uint8Array([1, 2, 3]), 'bad.xlsx')).rejects.toThrow();
    await expect(importSpreadsheet(new Uint8Array(), 'empty.xlsx')).rejects.toThrow('32MB');
    const zip = await JSZip.loadAsync(await bytes(await fixture())); zip.file('_xmlsignatures/sig1.xml', '<Signature/>');
    await expect(importSpreadsheet(await zip.generateAsync({ type: 'uint8array' }), 'signed.xlsx')).rejects.toThrow('서명');
    await expect(exportSpreadsheet({ sheetOrder: [] } as unknown as IWorkbookData)).rejects.toThrow('시트');
  });
});

it('imports manual line breaks as editable paragraphs and exports LF including trailing blank lines',async()=>{
 const source=new ExcelJS.Workbook(),sheet=source.addWorksheet('줄바꿈');
 sheet.getCell('A1').value='10/27\n4. 전자세금계산서 - 미제출\n6. 부가세 - 미제출\n';sheet.getCell('A1').alignment={wrapText:true,vertical:'middle'};
 sheet.getCell('B1').value={richText:[{text:'첫 줄\n',font:{bold:true}},{text:'두 번째\n마지막',font:{italic:true}}]};sheet.getCell('B1').alignment={wrapText:true};
 const imported=await importSpreadsheet(await bytes(source),'breaks.xlsx'),a=first(imported.workbook).cellData![0][0]!,b=first(imported.workbook).cellData![0][1]!;
 expect(a.p?.body?.dataStream).toBe('10/27\r4. 전자세금계산서 - 미제출\r6. 부가세 - 미제출\r\r\n');expect(a.p?.body?.paragraphs).toHaveLength(4);
 expect(b.p?.body?.dataStream).toBe('첫 줄\r두 번째\r마지막\r\n');expect(b.p?.body?.paragraphs).toHaveLength(3);
 expect(b.p?.body?.textRuns?.map(r=>[r.st,r.ed])).toEqual([[0,4],[4,12]]);
 const saved=await load(await exportSpreadsheet(imported.workbook));expect(saved.getWorksheet('줄바꿈')!.getCell('A1').text).toBe(sheet.getCell('A1').text);expect(saved.getWorksheet('줄바꿈')!.getCell('B1').text).toBe('첫 줄\n두 번째\n마지막');expect(saved.getWorksheet('줄바꿈')!.getCell('A1').alignment.wrapText).toBe(true);
});

it('writes schema-ordered cell and rich-text fonts without rewriting literal XML in cells', async()=>{
  const source=new ExcelJS.Workbook(), sheet=source.addWorksheet('서식');
  const font={name:'Folio Sans',size:13,color:{argb:'FF1055AA'},italic:true,bold:true,underline:true,strike:true};
  sheet.getCell('A1').value='첫 격자';
  sheet.getCell('A1').font=font;
  sheet.getCell('A2').value={richText:[{text:'굵게',font},{text:' 보통'}]};
  sheet.getCell('A3').value='<font><color theme="1"/><b/></font>\r\n<rPr><sz val="7"/><b/></rPr>';
  // Encode CR before the first read. XML parsers normalize a raw CRLF to LF.
  const input=await JSZip.loadAsync(await bytes(source));
  const part=input.file('xl/sharedStrings.xml')!;
  input.file(part.name,(await part.async('string')).replace(/\r/g,'&#13;'));
  const {workbook}=await importSpreadsheet(await input.generateAsync({type:'uint8array'}),'서식.xlsx');
  const data=await exportSpreadsheet(workbook), zip=await JSZip.loadAsync(data);
  const order='b i strike condense extend outline shadow u vertAlign sz color name rFont family charset scheme'.split(' ');
  for(const [file,tag] of [['styles','font'],['sharedStrings','rPr']]){
    const doc=new DOMParser().parseFromString(await zip.file('xl/'+file+'.xml')!.async('string'),'application/xml');
    const items=Array.from(doc.getElementsByTagName(tag));
    expect(items.length).toBeGreaterThan(0);
    for(const item of items){
      const keys=Array.from(item.children,e=>e.localName);
      expect(keys).toEqual([...keys].sort((a,b)=>order.indexOf(a)-order.indexOf(b)));
    }
  }
  const copy=(await load(data)).worksheets[0];
  expect(copy.getCell('A1').font).toMatchObject({name:font.name,size:13,bold:true,italic:true});
  expect(copy.getCell('A2').text).toBe('굵게 보통');
  expect(copy.getCell('A3').value).toEqual(sheet.getCell('A3').value);
});

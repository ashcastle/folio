import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { importSpreadsheet, exportSpreadsheet } from './codec';
import type { ICellData, IWorkbookData } from '@univerjs/core';

vi.mock('exceljs', async () => {
  const { createRequire } = await import('node:module');
  return { default: createRequire(import.meta.url)('exceljs/dist/exceljs.min.js') };
});
const odsFixtures = process.env.OFFICER_ODS_ROOT || join(process.cwd(), 'output');
const utf8 = (text: string) => new TextEncoder().encode(text);
const first = (book: IWorkbookData) => book.sheets[book.sheetOrder[0]];
const reopen = async (book: IWorkbookData) => { const saved = new ExcelJS.Workbook(); await saved.xlsx.load(await exportSpreadsheet(book) as never); return saved.worksheets[0]; };
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
const styles = '<number:number-style style:name="N2"><number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style><style:style style:name="money" style:family="table-cell" style:data-style-name="N2"><style:text-properties fo:font-weight="bold" fo:color="#123456"/><style:table-cell-properties fo:background-color="#CCDDEE" fo:wrap-option="wrap"/><style:paragraph-properties fo:text-align="right"/></style:style>';
async function ods(rows: string, extra: Record<string, string | Uint8Array> = {}, automaticStyles = styles): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.spreadsheet');
  zip.file('META-INF/manifest.xml', '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>');
  zip.file('content.xml', `<office:document-content ${ns} office:version="1.3"><office:automatic-styles>${automaticStyles}</office:automatic-styles><office:body><office:spreadsheet><table:table table:name="자료">${rows}</table:table></office:spreadsheet></office:body></office:document-content>`);
  for (const [name, value] of Object.entries(extra)) zip.file(name, value);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
const stringCell = (value: string) => `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`;
const simpleRows = `<table:table-row>${stringCell('한글')}</table:table-row>`;

describe('TSV 문자 보존', () => {
  it('한글·탭·쉼표·따옴표·줄바꿈과 빈 값을 XLSX 저장 후에도 문자열로 유지한다', async () => {
    const data = utf8('\ufeff항목\t설명\t코드\t날짜\t빈칸\r\n개발\t"탭\t쉼표,\n따옴표 ""유지"""\t0012\t2026-10-28\t\r\n=1+1\t+SUM(A1:A2)\t-01\tFALSE\t');
    const { workbook, warnings } = await importSpreadsheet(data, '자료.tsv'), sheet = first(workbook);
    expect(sheet.cellData![1][1].v).toBe('탭\t쉼표,\n따옴표 "유지"');
    expect(sheet.cellData![1][2]).toMatchObject({ v: '0012', t: 1 });
    expect(sheet.cellData![1][3].v).toBe('2026-10-28');
    expect(sheet.cellData![1][4].v).toBe('');
    expect(sheet.cellData![2][0].f).toBeUndefined();
    expect(warnings.join(' ')).toContain('XLSX 사본');
    const saved = await reopen(workbook);
    for (const [address, value] of Object.entries({ B2: '탭\t쉼표,\n따옴표 "유지"', C2: '0012', D2: '2026-10-28', E2: '', A3: '=1+1', B3: '+SUM(A1:A2)', C3: '-01', D3: 'FALSE' })) {
      expect(saved.getCell(address).value).toBe(value); expect(saved.getCell(address).numFmt).toBe('@');
    }
  });
  it('빈 파일·빈 줄·마지막 빈 필드를 유지한다', async () => {
    expect(first((await importSpreadsheet(new Uint8Array(), 'empty.tsv')).workbook).cellData![0][0].v).toBe('');
    const saved = await reopen((await importSpreadsheet(utf8('a\t\n\n\t끝\t'), 'blank.tsv')).workbook);
    expect(saved.getCell('B1').value).toBe(''); expect(saved.getCell('A2').value).toBe(''); expect(saved.getCell('B3').value).toBe('끝'); expect(saved.getCell('C3').value).toBe('');
  });
  it('CP949·BOM UTF16을 읽으며 손상 인코딩·잘린 따옴표를 조용히 치환하지 않는다', async () => {
    const imported = await importSpreadsheet(new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb, 9, 0x30, 0x31]), '한국.tsv');
    expect(first(imported.workbook).cellData![0][0].v).toBe('한글'); expect(imported.warnings.join(' ')).toContain('CP949');
    for (const big of [false, true]) {
      const raw = [big ? 0xfe : 0xff, big ? 0xff : 0xfe];
      for (const char of '한글\t0012') { const unit = char.charCodeAt(0); raw.push(...(big ? [unit >> 8, unit & 255] : [unit & 255, unit >> 8])); }
      expect(first((await importSpreadsheet(new Uint8Array(raw), '한글.tsv')).workbook).cellData![0][1].v).toBe('0012');
    }
    await expect(importSpreadsheet(new Uint8Array([0xff]), 'bad.tsv')).rejects.toThrow('인코딩');
    await expect(importSpreadsheet(utf8('"닫히지 않음'), 'bad.tsv')).rejects.toThrow('따옴표');
    await expect(importSpreadsheet(utf8('가\0나'), 'bad.tsv')).rejects.toThrow('제어');
    await expect(importSpreadsheet(utf8('x'.repeat(32768)), 'bad.tsv')).rejects.toThrow('32,767');
  });
});

describe('ODS 값·수식·서식 변환', () => {
  it('형식 있는 숫자·날짜·문자·수식·병합·기본 셀 서식을 XLSX로 왕복한다', async () => {
    const data = await ods(`<table:table-row>${stringCell('0012')}<table:table-cell table:style-name="money" office:value-type="float" office:value="1234.5"><text:p>1,234.50</text:p></table:table-cell><table:table-cell office:value-type="date" office:date-value="2026-10-28"><text:p>2026-10-28</text:p></table:table-cell><table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell table:formula="of:=SUM([.B1];2)" office:value-type="float" office:value="1236.5"><text:p>1236.5</text:p></table:table-cell>${stringCell('=1+1')}<table:table-cell table:style-name="money"/></table:table-row><table:table-row><table:table-cell office:value-type="string" table:number-columns-spanned="2"><text:p>병합</text:p></table:table-cell><table:covered-table-cell/></table:table-row>`);
    const { workbook, warnings } = await importSpreadsheet(data, '서식.ods'), sheet = first(workbook);
    expect(sheet.cellData![0][0].v).toBe('0012'); expect(sheet.cellData![0][1].v).toBe(1234.5); expect(sheet.cellData![1][0].f).toBe('=SUM(B1,2)'); expect(sheet.cellData![1][1].f).toBeUndefined();
    expect(warnings.join(' ')).toContain('원본 ODS는 변경하지');
    sheet.cellData![0][1].v = 2000.25;
    const saved = await reopen(workbook);
    expect(saved.getCell('A1').value).toBe('0012'); expect(saved.getCell('B1').value).toBe(2000.25); expect(saved.getCell('B1').numFmt).toBe('#,##0.00');
    expect(saved.getCell('B1').font).toMatchObject({ bold: true, color: { argb: 'FF123456' } });
    expect(saved.getCell('B1').fill).toMatchObject({ type: 'pattern', fgColor: { argb: 'FFCCDDEE' } });
    expect(saved.getCell('B1').alignment).toMatchObject({ horizontal: 'right', wrapText: true });
    expect(saved.getCell('C2').numFmt).toBe('#,##0.00'); expect(saved.getCell('C2').font.bold).toBe(true);
    expect(saved.getCell('C1').value).toBeInstanceOf(Date); expect(saved.getCell('D1').value).toBe(true); expect(saved.getCell('A2').formula).toBe('SUM(B1,2)'); expect(saved.getCell('B2').value).toBe('=1+1');
    expect(saved.getCell('B3').master.address).toBe('A3');
  });
  it('LibreOffice식 최대 빈 반복은 물질화하지 않고 작은 값 반복은 모두 보존한다', async () => {
    const data = await ods('<table:table-column table:number-columns-repeated="16384"/><table:table-row table:number-rows-repeated="3"><table:table-cell table:number-columns-repeated="4" office:value-type="float" office:value="7"><text:p>7</text:p></table:table-cell><table:table-cell table:style-name="Default" table:number-columns-repeated="16380"/></table:table-row><table:table-row table:number-rows-repeated="1048573"><table:table-cell table:style-name="Default" table:number-columns-repeated="16384"/></table:table-row>');
    const { workbook } = await importSpreadsheet(data, '반복.ods'), sheet = first(workbook);
    expect(Object.values(sheet.cellData!).flatMap(row => Object.values(row) as ICellData[]).filter(cell => cell?.v === 7)).toHaveLength(12);
    expect(sheet.rowCount).toBe(1000); expect(sheet.columnCount).toBe(26);
    const saved = await reopen(workbook); expect(saved.getCell('D3').value).toBe(7); expect(saved.actualRowCount).toBe(3);
  });
  it('자기 닫힘 빈 행의 위치와 반복된 숫자·문자 셀을 보존한다', async () => {
    const data = await ods('<table:table-row table:number-rows-repeated="2"/><table:table-row><table:table-cell office:value-type="float" office:value="12" table:number-columns-repeated="2"/><table:table-cell office:value-type="string" office:string-value="한글" table:number-columns-repeated="2"/></table:table-row><table:table-row><table:table-cell table:number-columns-spanned="2"/><table:covered-table-cell/></table:table-row>');
    const saved = await reopen((await importSpreadsheet(data, '자기닫힘.ods')).workbook);
    expect(saved.getCell('A3').value).toBe(12); expect(saved.getCell('B3').value).toBe(12);
    expect(saved.getCell('C3').value).toBe('한글'); expect(saved.getCell('D3').value).toBe('한글');
    expect(saved.getCell('B4').master.address).toBe('A4');
  });
  it('열·행 기본 서식을 상속하며 명시적 셀 서식을 우선한다', async () => {
    const overrides = '<style:style style:name="plain" style:family="table-cell"><style:text-properties fo:color="#ABCDEF"/></style:style>';
    const bytes = await ods('<table:table-column table:default-cell-style-name="money"/><table:table-column table:default-cell-style-name="plain"/><table:table-row><table:table-cell office:value-type="float" office:value="12.5" table:number-columns-repeated="2"/></table:table-row><table:table-row table:default-cell-style-name="money"><table:table-cell table:style-name="plain" office:value-type="float" office:value="1"/><table:table-cell office:value-type="float" office:value="2"/></table:table-row>', {}, styles + overrides);
    const saved = await reopen((await importSpreadsheet(bytes, '열기본서식.ods')).workbook);
    expect(saved.getCell('A1').numFmt).toBe('#,##0.00'); expect(saved.getCell('B1').font.color).toEqual({ argb: 'FFABCDEF' });
    expect(saved.getCell('A2').font.color).toEqual({ argb: 'FFABCDEF' }); expect(saved.getCell('B2').numFmt).toBe('#,##0.00');
    expect(saved.getColumn(1).numFmt).toBe('#,##0.00');
  });
  it('상속한 열 너비·최소 행 높이·반복 숨김 상태를 XLSX 왕복으로 보존한다', async () => {
    const dimensions = '<style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="1in"/></style:style><style:style style:name="wideChild" style:family="table-column" style:parent-style-name="wide"/><style:style style:name="tall" style:family="table-row"><style:table-row-properties style:row-height="18pt"/></style:style><style:style style:name="minimum" style:family="table-row" style:parent-style-name="tall"><style:table-row-properties style:min-row-height="32px"/></style:style>';
    const data = await ods('<table:table-column table:style-name="wideChild" table:default-cell-style-name="money" table:number-columns-repeated="2" table:visibility="collapse"/><table:table-row table:style-name="minimum" table:number-rows-repeated="2" table:visibility="filter"><table:table-cell office:value-type="float" office:value="12.5"/></table:table-row><table:table-row table:style-name="tall">' + stringCell('표시') + '</table:table-row>', {}, styles + dimensions);
    const { workbook } = await importSpreadsheet(data, '치수.ods'), sheet = first(workbook);
    expect(sheet.columnData![0]).toMatchObject({ w: 96, hd: 1 }); expect(sheet.columnData![1]).toMatchObject({ w: 96, hd: 1 });
    expect(sheet.rowData![0]).toMatchObject({ h: 32, hd: 1 }); expect(sheet.rowData![1]).toMatchObject({ h: 32, hd: 1 }); expect(sheet.rowData![2].h).toBe(24);
    const saved = await reopen(workbook);
    expect(saved.getColumn(1).width).toBeCloseTo(13); expect(saved.getColumn(2).hidden).toBe(true); expect(saved.getRow(2).height).toBeCloseTo(24); expect(saved.getRow(2).hidden).toBe(true); expect(saved.getRow(3).hidden).toBe(false);
    expect(saved.getCell('A1').numFmt).toBe('#,##0.00'); expect(saved.getCell('A2').value).toBe(12.5);
  });
  it('전체 격자의 반복 치수는 기본값으로 압축하고 이전 행의 크기는 유지한다', async () => {
    const dimensions = '<style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="2.54cm"/></style:style><style:style style:name="normal" style:family="table-row"><style:table-row-properties style:row-height="12pt"/></style:style><style:style style:name="tail" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>';
    const data = await ods('<table:table-column table:style-name="wide" table:number-columns-repeated="16384"/><table:table-row table:style-name="normal">' + stringCell('한글') + '</table:table-row><table:table-row table:style-name="tail" table:number-rows-repeated="1048575"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>', {}, dimensions);
    const { workbook } = await importSpreadsheet(data, '반복치수.ods'), sheet = first(workbook);
    expect(sheet.defaultColumnWidth).toBeCloseTo(96); expect(sheet.defaultRowHeight).toBeCloseTo(40); expect(sheet.rowData![0].h).toBeCloseTo(16);
    expect(Object.keys(sheet.rowData!)).toHaveLength(1); expect(Object.keys(sheet.columnData!)).toHaveLength(0); expect(sheet.rowCount).toBe(1000); expect(sheet.columnCount).toBe(26);
    const saved = await reopen(workbook); expect(saved.properties.defaultRowHeight).toBeCloseTo(30); expect(saved.properties.defaultColWidth).toBeCloseTo(13); expect(saved.getRow(1).height).toBeCloseTo(12);
  });
  it('좁은 간격 열과 큰 행 높이는 경고와 함께 근사하고 내용은 계속 편집한다', async () => {
    const dimensions = '<style:style style:name="spacer" style:family="table-column"><style:table-column-properties style:column-width="1mm"/></style:style><style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="1000000cm"/></style:style><style:style style:name="tall" style:family="table-row"><style:table-row-properties style:row-height="100cm"/></style:style>';
    const bytes = await ods('<table:table-column table:style-name="spacer"/><table:table-column table:style-name="wide"/><table:table-row table:style-name="tall">' + stringCell('좁은 간격') + stringCell('큰 행에서도 편집') + '</table:table-row>', {}, dimensions), original = bytes.slice();
    const { workbook, warnings } = await importSpreadsheet(bytes, '간격.ods'), sheet = first(workbook);
    expect(warnings.join(' ')).toContain('근사'); expect(warnings.join(' ')).toContain('원본 ODS는 변경하지'); expect(bytes).toEqual(original);
    expect(sheet.columnData![0].w).toBe(5 + 7 / 256); expect(sheet.columnData![1].w).toBe(1790); expect(sheet.rowData![0].h).toBe(546);
    sheet.cellData![0][1].v = '편집 후 저장';
    const saved = await reopen(workbook);
    expect(saved.getColumn(1).width).toBe(1 / 256); expect(saved.getColumn(2).width).toBe(255); expect(saved.getRow(1).height).toBe(409.5);
    expect(saved.getCell('A1').value).toBe('좁은 간격'); expect(saved.getCell('B1').value).toBe('편집 후 저장');
    const reopened = first((await importSpreadsheet(await exportSpreadsheet(workbook), '간격.xlsx')).workbook);
    expect(reopened.columnData![0].w).toBe(5 + 7 / 256); expect(reopened.rowData![0].h).toBe(546);
  });
  it('캐시 값이 없는 수식과 상대 파일 참조의 저장된 결과를 보존한다', async () => {
    const data = await ods('<table:table-row><table:table-cell table:formula="of:=1+1"/><table:table-cell table:formula="of:=[\'../private.ods\'#$Sheet1.A1]" office:value-type="float" office:value="42"/></table:table-row>');
    const { workbook, warnings } = await importSpreadsheet(data, '수식.ods'), saved = await reopen(workbook);
    expect(saved.getCell('A1').formula).toBe('1+1'); expect(saved.getCell('A1').result).toBeUndefined();
    expect(saved.getCell('B1').value).toBe(42); expect(saved.getCell('B1').formula).toBeUndefined(); expect(warnings.join(' ')).toContain('외부 파일');
  });
  it('그림·차트·폼·외부 연결을 경고하고 외부 수식을 캐시 값으로 변환한다', async () => {
    const input = await ods('<table:table-row><table:table-cell table:formula="of:=WEBSERVICE(&quot;https://example.invalid&quot;)" office:value-type="string"><text:p>캐시 값</text:p><draw:frame><draw:image xlink:href="https://example.invalid/pixel.png"/></draw:frame></table:table-cell></table:table-row><office:forms><form xmlns="urn:test"/></office:forms><table:table-source xlink:href="file:///private/data.ods"/>');
    const { workbook, warnings } = await importSpreadsheet(input, '외부.ods');
    expect(first(workbook).cellData![0][0]).toMatchObject({ v: '캐시 값' }); expect(first(workbook).cellData![0][0].f).toBeUndefined();
    expect(warnings.join(' ')).toContain('외부 파일'); expect(warnings.join(' ')).toContain('그림·차트');
    expect((await reopen(workbook)).getCell('A1').value).toBe('캐시 값');
  });
  it.skipIf(!existsSync(join(odsFixtures, 'ods/source.ods')))('독립 LibreOffice ODS를 편집하고 XLSX 사본으로 저장한다', async () => {
    const data = new Uint8Array(readFileSync(join(odsFixtures, 'ods/source.ods'))), { workbook } = await importSpreadsheet(data, 'LibreOffice.ods');
    const cells = first(workbook).cellData!; expect(cells[1][0].v).toBe('한글'); expect(cells[1][1].v).toBe(1234.5); expect(cells[1][2].v).toBe('0012');
    cells[1][1].v = 9876.5;
    const saved = await reopen(workbook); expect(saved.getCell('B2').value).toBe(9876.5); expect(saved.getCell('B2').numFmt).toBe('#,##0.00'); expect(saved.getCell('C2').value).toBe('0012');
    mkdirSync(join(odsFixtures, 'formats'), { recursive: true });
    writeFileSync(join(odsFixtures, 'formats/ods-edited-copy.xlsx'), await exportSpreadsheet(workbook));
  });
  it.skipIf(!existsSync(join(odsFixtures, 'formats/한국어_ODS_편집검증.ods')))('실제 LibreOffice의 수식·색상·날짜·병합·빈 서식 셀을 왕복한다', async () => {
    const bytes = new Uint8Array(readFileSync(join(odsFixtures, 'formats/한국어_ODS_편집검증.ods')));
    const { workbook } = await importSpreadsheet(bytes, '한국어_ODS_편집검증.ods'), sheet = await reopen(workbook), imported = first(workbook);
    expect(imported.columnData![3].w).toBeCloseTo(3.524 * 96 / 2.54); expect(imported.columnData![4].w).toBeCloseTo(7.049 * 96 / 2.54); expect(imported.rowData![2].h).toBeCloseTo(0.947 * 96 / 2.54);
    expect(sheet.getColumn(4).width! * 7 + 5).toBeCloseTo(3.524 * 96 / 2.54); expect(sheet.getRow(3).height).toBeCloseTo(0.947 * 72 / 2.54);
    expect(sheet.getCell('B2').value).toBe(1234.5); expect(sheet.getCell('B4').formula).toBe('SUM(B2:B3)'); expect(sheet.getCell('C2').value).toBe('0012'); expect(sheet.getCell('C4').value).toBe('=1+1');
    expect(sheet.getCell('B2').numFmt).toBe('#,##0.00'); expect(sheet.getCell('C2').numFmt).toBe('@'); expect(sheet.getCell('D2').numFmt).toContain('yyyy');
    expect(sheet.getCell('D2').value).toBeInstanceOf(Date); expect(sheet.getCell('D4').numFmt).toContain('%');
    expect(sheet.getCell('A1').font.bold).toBe(true); expect(sheet.getCell('A1').fill).toMatchObject({ fgColor: { argb: 'FF215E85' } });
    expect(sheet.getCell('D4').fill).toMatchObject({ fgColor: { argb: 'FFFFFF00' } }); expect(sheet.getCell('E6').master.address).toBe('A6');
    expect(sheet.getCell('E3').value).toBe('두 줄\n자동 줄 바꿈'); expect(sheet.getCell('E3').alignment.wrapText).toBe(true);
  });
});

describe('ODS 입력 한도', () => {
  it('매크로·서명·암호화 문서를 변환 전에 거부한다', async () => {
    await expect(importSpreadsheet(await ods(simpleRows, { 'Basic/script.xml': '<x/>' }), 'macro.ods')).rejects.toThrow('매크로');
    await expect(importSpreadsheet(await ods(simpleRows, { 'META-INF/documentsignatures.xml': '<x/>' }), 'signed.ods')).rejects.toThrow('서명');
    await expect(importSpreadsheet(await ods(simpleRows, { 'META-INF/manifest.xml': '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:encryption-data/></manifest:manifest>' }), 'locked.ods')).rejects.toThrow('암호화');
    await expect(importSpreadsheet(await ods(simpleRows, { 'content.xml': new Uint8Array([255, 0, 128]), 'META-INF/manifest.xml': '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:encryption-data/></manifest:manifest>' }), 'opaque-encrypted.ods')).rejects.toThrow('암호화');
  });
  it('값/서식 반복·병합·공백 반복·깊은 XML을 물질화 전에 거부한다', async () => {
    for (const rows of [
      '<table:table-row table:number-rows-repeated="1000"><table:table-cell table:number-columns-repeated="1000" office:value-type="float" office:value="7"><text:p>7</text:p></table:table-cell></table:table-row>',
      '<table:table-row table:number-rows-repeated="1048576"><table:table-cell table:style-name="money"/></table:table-row>',
      '<table:table-row><table:table-cell table:number-columns-spanned="1000" table:number-rows-spanned="1000"/></table:table-row>',
      '<table:table-row><table:table-cell office:value-type="string"><text:p><text:s text:c="1000000000"/></text:p></table:table-cell></table:table-row>',
      '<x>'.repeat(130) + '</x>'.repeat(130),
    ]) await expect(importSpreadsheet(await ods(rows), 'huge.ods')).rejects.toThrow(/250,000|범위|중첩|한도|서식/);
  });
  it('ZIP 크기 선언·잘못된 MIME·DTD를 검사한다', async () => {
    await expect(importSpreadsheet(await ods(simpleRows, { mimetype: 'application/vnd.oasis.opendocument.text' }), 'wrong.ods')).rejects.toThrow('스프레드시트');
    await expect(importSpreadsheet(await ods(simpleRows, { 'styles.xml': '<!DOCTYPE x [<!ENTITY a "x">]><x>&a;</x>' }), 'dtd.ods')).rejects.toThrow('DTD');
    const data = await ods(simpleRows), view = new DataView(data.buffer), end = data.length - 22, central = view.getUint32(end + 16, true);
    view.setUint32(central + 24, 129 * 1024 * 1024, true);
    await expect(importSpreadsheet(data, 'bomb.ods')).rejects.toThrow('128MB');
  });
  it('숫자·논리 값의 누락 또는 손상을 조용히 0이나 false로 바꾸지 않는다', async () => {
    for (const attributes of ['office:value-type="float"', 'office:value-type="float" office:value="NaN"', 'office:value-type="boolean" office:boolean-value="bad"'])
      await expect(importSpreadsheet(await ods(`<table:table-row><table:table-cell ${attributes}/></table:table-row>`), 'invalid.ods')).rejects.toThrow('값이 올바르지');
  });
  it('분수 서식 반복과 대량 배열 영역을 엔진 호출 전에 거부한다', async () => {
    await expect(importSpreadsheet(await ods(simpleRows, {}, '<number:number-style style:name="bad"><number:fraction number:min-numerator-digits="1000000000"/></number:number-style>'), 'fraction.ods')).rejects.toThrow('자릿수');
    const row = '<table:table-row><table:table-cell table:number-matrix-rows-spanned="1" table:number-matrix-columns-spanned="1" table:formula="of:=1" office:value-type="float" office:value="1"/></table:table-row>';
    await expect(importSpreadsheet(await ods(row.repeat(1001)), 'arrays.ods')).rejects.toThrow('1,000개');
  });
  it('과도한 개별 치수·숨김 반복과 잘못된 길이를 물질화 전에 거부한다', async () => {
    const tall = '<style:style style:name="tall" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>';
    await expect(importSpreadsheet(await ods('<table:table-row table:visibility="collapse" table:number-rows-repeated="250001"/>'), 'hidden.ods')).rejects.toThrow('250,000');
    await expect(importSpreadsheet(await ods('<table:table-row table:style-name="tall" table:number-rows-repeated="250001"/>', {}, tall), 'heights.ods')).rejects.toThrow('250,000');
    for (const width of ['-1cm', '50%', 'NaNpx', 'Infinitypx', '9'.repeat(400) + 'cm']) {
      const style = `<style:style style:name="bad" style:family="table-column"><style:table-column-properties style:column-width="${width}"/></style:style>`;
      await expect(importSpreadsheet(await ods('<table:table-column table:style-name="bad"/>' + simpleRows, {}, style), 'invalid-width.ods')).rejects.toThrow(/길이|범위/);
    }
  });
});

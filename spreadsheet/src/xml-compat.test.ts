import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { importSpreadsheet, exportSpreadsheet } from './codec';
import { normalizeSpreadsheetXml, parseSpreadsheetXml } from './xml-compat';

vi.mock('exceljs', async () => {
  const { createRequire } = await import('node:module');
  return { default: createRequire(import.meta.url)('exceljs/dist/exceljs.min.js') };
});

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
async function prefixedFixture() {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet('마감일순');
  sheet.getCell('A1').value = '공모전 <x:제목> & 일정'; sheet.mergeCells('A1:C1');
  sheet.getCell('A1').font = { bold: true, color: { argb: 'FF123456' } };
  sheet.getCell('A2').value = '마감'; sheet.getCell('B2').value = 46320; sheet.getCell('B2').numFmt = 'yyyy-mm-dd';
  sheet.getCell('C2').value = { formula: 'B2+1', result: 46321 };
  sheet.getCell('A3').value = { text: '공식 페이지', hyperlink: 'https://example.com/event?a=1&b=2' };
  sheet.getColumn(1).width = 30; sheet.getRow(2).height = 32;
  sheet.views = [{ state: 'frozen', ySplit: 1, topLeftCell: 'A2' }];
  sheet.autoFilter = 'A2:C3';
  sheet.getCell('D2').dataValidation = { type: 'list', formulae: ['"접수,마감"'] };
  source.addWorksheet('상세').getCell('A1').value = '두 번째 시트';
  const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
  for (const file of Object.values(zip.files)) {
    if (!file.name.endsWith('.xml')) continue;
    let text = await file.async('string');
    if (!text.includes(`xmlns="${NS}"`)) continue;
    text = text.replace(`xmlns="${NS}"`, `xmlns:sheet="${NS}"`).replace(/(<\/?)([A-Za-z][\w]*)(?=[\s/>])/g, '$1sheet:$2');
    // Relationship prefixes are arbitrary too; ExcelJS expects the spelling r:id.
    text = text.replace(/xmlns:r=/g, 'xmlns:link=').replace(/\br:id=/g, 'link:id=');
    text = text.replace(/<sheet:dimension\b[^>]*\/>/, '');
    zip.file(file.name, text);
  }
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('namespace-aware XLSX compatibility', () => {
  it('opens openpyxl note parts and preserves the real part names and plain text on save',async()=>{
    const source=new ExcelJS.Workbook(), sheet=source.addWorksheet('판매');
    sheet.addTable({name:'Items',ref:'B2',columns:[{name:'항목'},{name:'단가'}],rows:[['연필',500]]});
    sheet.getCell('B3').note='원본 메모';
    const zip=await JSZip.loadAsync(await source.xlsx.writeBuffer());
    const rel='xl/worksheets/_rels/sheet1.xml.rels', types='[Content_Types].xml';
    for (const [before,after] of [
      ['comments1.xml','comments/comment1.xml'],['drawings/vmlDrawing1.vml','drawings/commentsDrawing1.vml'],
    ]) {
      const text=await zip.file('xl/'+before)!.async('string');
      zip.remove('xl/'+before);
      zip.file('xl/'+after,text.replace(/<text>.*?<\/text>/s,'<text><t>원본 메모</t></text>'));
      zip.file(rel,(await zip.file(rel)!.async('string')).replace('../'+before,'/xl/'+after));
      zip.file(types,(await zip.file(types)!.async('string')).replace('/xl/'+before,'/xl/'+after));
    }
    const {workbook}=await importSpreadsheet(await zip.generateAsync({type:'uint8array'}),'메모.xlsx');
    const cells=workbook.sheets[workbook.sheetOrder[0]].cellData!;
    expect(JSON.stringify(cells[2][1].custom?.officer.note)).toContain('원본 메모');
    cells[2][2].v=700;
    const saved=await JSZip.loadAsync(await exportSpreadsheet(workbook));
    for (const path of [rel,'xl/comments/comment1.xml','xl/drawings/commentsDrawing1.vml']) {
      expect(await saved.file(path)!.async('uint8array')).toEqual(await zip.file(path)!.async('uint8array'));
    }
    expect(saved.file('xl/comments1.xml')).toBeNull();
    expect(saved.file('xl/drawings/vmlDrawing1.vml')).toBeNull();
  });

  it('resolves absolute and dotted table/comment paths without changing original relationships', async () => {
    const source = new ExcelJS.Workbook(), sheet = source.addWorksheet('관계');
    sheet.addTable({ name: 'Table1', ref: 'A1', headerRow: true, columns: [{ name: '항목' }, { name: '금액' }], rows: [['한글', 12]] });
    sheet.getCell('A2').note = '원본 메모';
    sheet.getCell('D1').value = { text: '링크', hyperlink: 'https://example.com/xl/tables/table1.xml' };
    const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
    const path = 'xl/worksheets/_rels/sheet1.xml.rels';
    zip.file(path, (await zip.file(path)!.async('string')).replace('Target="../tables/table1.xml"', 'Target="/xl/tables/table1.xml"').replace('Target="../comments1.xml"', 'Target=".././comments1.xml"').replace('Target="../drawings/vmlDrawing1.vml"', 'Target="/xl/drawings/vmlDrawing1.vml"'));
    const input = await zip.generateAsync({ type: 'uint8array' });
    const { workbook } = await importSpreadsheet(input, '절대 경로.xlsx');
    const imported = workbook.sheets[workbook.sheetOrder[0]];
    expect(imported.cellData![1][0].custom?.officer.note).toBeTruthy();
    expect(imported.cellData![0][3].custom?.officer.hyperlink).toBe('https://example.com/xl/tables/table1.xml');
    imported.cellData![1][0].v = '수정한 한글';
    const output = await exportSpreadsheet(workbook), saved = await JSZip.loadAsync(output);
    expect(await saved.file(path)!.async('uint8array')).toEqual(await zip.file(path)!.async('uint8array'));
    const reopened = (await importSpreadsheet(output, '수정.xlsx')).workbook;
    expect(reopened.sheets[reopened.sheetOrder[0]].cellData![1][0].v).toBe('수정한 한글');
  });

  it.each(['utf16le', 'utf16be', 'mixed'] as const)('opens and saves %s XML while retaining Unicode, formulas and styles', async encoding => {
    const zip = await JSZip.loadAsync(await prefixedFixture());
    zip.file('xl/sharedStrings.xml', (await zip.file('xl/sharedStrings.xml')!.async('string')).replace('공모전', '한글\uFEFF🙂 � 공모전'));
    let index = 0;
    for (const file of Object.values(zip.files)) {
      if (!/\.(?:xml|rels)$/.test(file.name)) continue;
      const kind = encoding === 'mixed' ? (['utf8', 'utf16le', 'utf16be'] as const)[index++ % 3] : encoding;
      const source = (await file.async('string')).replace(/encoding="UTF-8"/i, `encoding="${kind === 'utf8' ? 'UTF-8' : 'UTF-16'}"`);
      const bytes = Buffer.from('\uFEFF' + source, kind === 'utf16be' ? 'utf16le' : kind);
      zip.file(file.name, kind === 'utf16be' ? bytes.swap16() : bytes);
    }
    const input = await zip.generateAsync({ type: 'uint8array' }), copy = input.slice();
    const { workbook } = await importSpreadsheet(input, `${encoding}.xlsx`);
    const sheet = workbook.sheets[workbook.sheetOrder[0]];
    expect(sheet.cellData![0][0]).toMatchObject({ v: '한글\uFEFF🙂 � 공모전 <x:제목> & 일정', s: { bl: 1, cl: { rgb: '#123456' } } });
    expect(sheet.cellData![1][2]).toMatchObject({ f: '=B2+1', v: 46321 });
    sheet.cellData![0][0].v += ' · 수정';
    const reopened = (await importSpreadsheet(await exportSpreadsheet(workbook), '저장 사본.xlsx')).workbook;
    expect(reopened.sheets[reopened.sheetOrder[0]].cellData![0][0].v).toBe(sheet.cellData![0][0].v);
    expect(reopened.sheets[reopened.sheetOrder[1]].cellData![0][0].v).toBe('두 번째 시트');
    expect(input).toEqual(copy);
  });

  it('rejects invalid UTF-8 bytes with the affected part instead of silently replacing text', async () => {
    const zip = await JSZip.loadAsync(await prefixedFixture());
    const source = await zip.file('xl/sharedStrings.xml')!.async('string');
    zip.file('xl/sharedStrings.xml', Buffer.concat([Buffer.from(source.slice(0, source.indexOf('공모전'))), Buffer.from([0xc0, 0xaf]), Buffer.from(source.slice(source.indexOf('공모전') + 3))]));
    await expect(importSpreadsheet(await zip.generateAsync({ type: 'uint8array' }), '손상.xlsx')).rejects.toThrow(/xl\/sharedStrings.xml.*인코딩/);
  });

  it('removes only the XML file BOM and keeps U+FEFF inside cell text', () => {
    const source = `<?xml version="1.0"?><worksheet xmlns="${NS}"><sheetData><row><c><is><t>앞\uFEFF뒤</t></is></c></row></sheetData></worksheet>`;
    expect(normalizeSpreadsheetXml(`\uFEFF${source}`)).toBe(source);
    expect(parseSpreadsheetXml(`\uFEFF${source}`, 'sheet.xml').querySelector('t')?.textContent).toBe('앞\uFEFF뒤');
    expect(() => parseSpreadsheetXml('<worksheet>', 'sheet.xml')).toThrow('sheet.xml');
  });

  it('opens and preserves BOM-marked XML using WebKit-style strict XML declaration parsing', async () => {
    const original = await JSZip.loadAsync(await prefixedFixture());
    original.file('customXml/item1.xml', '<custom xmlns="urn:application">원본 개체</custom>');
    for (const file of Object.values(original.files)) {
      if (file.name.endsWith('.xml') || file.name.endsWith('.rels')) original.file(file.name, `\uFEFF${await file.async('string')}`);
    }
    const input = await original.generateAsync({ type: 'uint8array' });
    const parse = DOMParser.prototype.parseFromString;
    const strict = vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(function(this: DOMParser, source, type) {
      if (type === 'application/xml' && source.startsWith('\uFEFF<?xml')) return parse.call(this, '<parsererror>XML declaration allowed only at the start of the document</parsererror>', type);
      return parse.call(this, source, type);
    });
    try {
      const { workbook } = await importSpreadsheet(input, 'BOM.xlsx');
      workbook.sheets[workbook.sheetOrder[0]].cellData![0][0].v = '수정한 제목';
      const saved = await exportSpreadsheet(workbook), zip = await JSZip.loadAsync(saved);
      expect(await zip.file('customXml/item1.xml')!.async('string')).toBe(await original.file('customXml/item1.xml')!.async('string'));
      const { workbook: reopened } = await importSpreadsheet(saved, 'BOM 사본.xlsx');
      expect(reopened.sheets[reopened.sheetOrder[0]].cellData![0][0].v).toBe('수정한 제목');
    } finally { strict.mockRestore(); }
  });

  it('leaves ordinary Excel XML byte-for-byte and normalizes package relationship prefixes', () => {
    const ordinary = `<worksheet xmlns="${NS}"><sheetData/></worksheet>`;
    expect(normalizeSpreadsheetXml(ordinary)).toBe(ordinary);
    const rels = '<pkg:Relationships xmlns:pkg="http://schemas.openxmlformats.org/package/2006/relationships"><pkg:Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/></pkg:Relationships>';
    const doc = new DOMParser().parseFromString(normalizeSpreadsheetXml(rels), 'application/xml');
    expect(doc.documentElement.tagName).toBe('Relationships');
    expect(doc.querySelector('Relationship')?.getAttribute('Target')).toBe('/xl/worksheets/sheet1.xml');
  });
  it('preserves cell text, namespaces outside SpreadsheetML, and rebound prefixes', () => {
    const text = `<x:worksheet xmlns:x="${NS}" xmlns:foreign="urn:extension"><x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>&lt;x:keep&gt;</x:t></x:is></x:c></x:row></x:sheetData><foreign:data xmlns:x="urn:foreign"><x:c>keep</x:c></foreign:data></x:worksheet>`;
    const doc = new DOMParser().parseFromString(normalizeSpreadsheetXml(text), 'application/xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.tagName).toBe('worksheet');
    expect(doc.querySelector('t')?.textContent).toBe('<x:keep>');
    expect(doc.getElementsByTagNameNS('urn:foreign', 'c')[0].tagName).toBe('x:c');
    expect(doc.getElementsByTagNameNS('urn:extension', 'data')).toHaveLength(1);
  });

  it('opens prefixed workbook/styles/strings/sheets without dimensions and roundtrips edits', async () => {
    const bytes = await prefixedFixture(), unchanged = bytes.slice();
    const { workbook } = await importSpreadsheet(bytes, '다른 생성기.xlsx');
    expect(workbook.sheetOrder.map(id => workbook.sheets[id].name)).toEqual(['마감일순', '상세']);
    const sheet = workbook.sheets[workbook.sheetOrder[0]];
    expect(sheet.cellData![0][0]).toMatchObject({ v: '공모전 <x:제목> & 일정', s: { bl: 1, cl: { rgb: '#123456' } } });
    expect(sheet.cellData![1][1]).toMatchObject({ v: 46320, s: { n: { pattern: 'yyyy-mm-dd' } } });
    expect(sheet.cellData![1][2]).toMatchObject({ f: '=B2+1', v: 46321 });
    expect(sheet.cellData![2][0].custom?.officer.hyperlink).toBe('https://example.com/event?a=1&b=2');
    expect(sheet.freeze?.ySplit).toBe(1); expect(sheet.mergeData).toHaveLength(1);
    expect(workbook.resources?.map(item => item.name)).toEqual(expect.arrayContaining(['SHEET_FILTER_PLUGIN', 'SHEET_DATA_VALIDATION_PLUGIN']));
    sheet.cellData![0][0].v = '수정된 제목';
    const output = new ExcelJS.Workbook(); await output.xlsx.load(await exportSpreadsheet(workbook) as never);
    expect(output.worksheets[0].getCell('A1').value).toBe('수정된 제목');
    expect(output.worksheets[0].getCell('B2').numFmt).toBe('yyyy-mm-dd');
    expect(output.worksheets[0].views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(output.worksheets[0].getColumn(1).width).toBe(30);
    expect(output.worksheets[0].getRow(2).height).toBe(32);
    expect(Array.from(bytes)).toEqual(Array.from(unchanged));
  });

  it('keeps opaque original parts and untouched prefixed sheets when saving a cell edit', async () => {
    const original = await JSZip.loadAsync(await prefixedFixture());
    const opaque = '<custom xmlns="urn:application">원본 개체</custom>';
    original.file('customXml/item1.xml', opaque);
    const { workbook } = await importSpreadsheet(await original.generateAsync({ type: 'uint8array' }), '원본 보존.xlsx');
    workbook.sheets[workbook.sheetOrder[0]].cellData![0][0].v = '수정한 제목';
    const bytes = await exportSpreadsheet(workbook), saved = await JSZip.loadAsync(bytes);
    expect(await saved.file('customXml/item1.xml')!.async('string')).toBe(opaque);
    expect(await saved.file('xl/worksheets/sheet2.xml')!.async('string')).toBe(await original.file('xl/worksheets/sheet2.xml')!.async('string'));
    const reopened = (await importSpreadsheet(bytes, '보존 사본.xlsx')).workbook;
    expect(reopened.sheets[reopened.sheetOrder[0]].cellData![0][0].v).toBe('수정한 제목');
    expect(reopened.sheets[reopened.sheetOrder[1]].cellData![0][0].v).toBe('두 번째 시트');
  });

  it.skipIf(!process.env.OFFICER_XLSX_FIXTURE)('opens every populated cell in the supplied regression workbook and saves/reopens a copy', async () => {
    const bytes = new Uint8Array(await readFile(process.env.OFFICER_XLSX_FIXTURE!));
    const reference = XLSX.read(bytes, { type: 'array', cellNF: true });
    const { workbook } = await importSpreadsheet(bytes, '회귀 검증.xlsx');
    expect(workbook.sheetOrder.map(id => workbook.sheets[id].name)).toEqual(reference.SheetNames);
    const verify = (book: typeof workbook) => {
      let cells = 0;
      for (const id of book.sheetOrder) {
        const sheet = book.sheets[id], expected = reference.Sheets[sheet.name!];
        for (const [address, cell] of Object.entries(expected)) {
          if (address.startsWith('!') || cell.v === undefined) continue;
          const { r, c } = XLSX.utils.decode_cell(address), actual = sheet.cellData?.[r]?.[c];
          expect(actual?.v, `${sheet.name}!${address}`).toBe(cell.v);
          if (cell.f) expect(actual?.f).toBe(`=${cell.f}`);
          if (cell.z && cell.z !== 'General') expect((actual?.s as any)?.n?.pattern).toBe(cell.z);
          cells++;
        }
      }
      expect(cells).toBeGreaterThan(0);
      console.log(`Verified ${book.sheetOrder.length} sheets and ${cells} populated cells`);
    };
    verify(workbook);
    verify((await importSpreadsheet(await exportSpreadsheet(workbook), '저장 사본.xlsx')).workbook);
    expect(Array.from(await readFile(process.env.OFFICER_XLSX_FIXTURE!))).toEqual(Array.from(bytes));
  });
});

import {describe,expect,it,vi} from 'vitest';
import ExcelJS from 'exceljs';
import {importSpreadsheet,exportSpreadsheet} from './codec';
vi.mock('exceljs',async()=>{const {createRequire}=await import('node:module');return{default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};});
const utf8=(value:string)=>new TextEncoder().encode(value);
const first=(book:Awaited<ReturnType<typeof importSpreadsheet>>['workbook'])=>book.sheets[book.sheetOrder[0]];
async function reopen(bytes:Uint8Array){const book=new ExcelJS.Workbook();await book.xlsx.load(bytes as never);return book.worksheets[0];}

describe('CSV textual values and delimiters',()=>{
 it('preserves empty fields, identifiers, dates and literal formulas through XLSX',async()=>{
  const source=utf8('코드,날짜,금액,빈칸,수식\r\n0012,2026-10-28,12345678901234567890,"",=1+1\r\n"쉼표,한글","여러\r\n줄","따옴표 ""유지""",,');
  const result=await importSpreadsheet(source,'목록.csv'),sheet=first(result.workbook);
  expect(sheet.cellData![1][0].v).toBe('0012');expect(sheet.cellData![1][3].v).toBe('');
  expect(sheet.cellData![2][4].v).toBe('');expect(sheet.cellData![1][4].f).toBeUndefined();
  expect(sheet.columnData![1].w).toBeGreaterThan(64);expect(sheet.columnData![2].w).toBeGreaterThan(sheet.columnData![0].w!);
  expect(sheet.rowData![2].h).toBeGreaterThan(30);
  const saved=await reopen(await exportSpreadsheet(result.workbook));
  for(const [address,value] of Object.entries({A2:'0012',B2:'2026-10-28',C2:'12345678901234567890',D2:'',E2:'=1+1',A3:'쉼표,한글',B3:'여러\r\n줄',C3:'따옴표 "유지"',D3:'',E3:''})){
   expect(saved.getCell(address).value,address).toBe(value);expect(saved.getCell(address).numFmt,address).toBe('@');
  }
  expect(saved.getCell('B3').alignment.wrapText).toBe(true);expect(saved.getRow(3).height).toBeGreaterThanOrEqual(30);
  // ExcelJS shares the source style object between text cells. Wrapping the
  // multiline field must not make unrelated short rows wrap and hide text.
  for(const address of ['A1','A2','C2','E2','C3'])expect(saved.getCell(address).alignment?.wrapText,address).not.toBe(true);
 });
 it.each([',',';','\t','|'])('respects Excel sep=%s while keeping quoted delimiters and quoted directive text',async separator=>{
  const input=`sep=${separator}\r\n코드${separator}설명\r\n0012${separator}"한글${separator}값"`;
  const sheet=first((await importSpreadsheet(utf8(input),'지정.csv')).workbook);
  expect(sheet.cellData![0][0].v).toBe('코드');expect(sheet.cellData![1][1].v).toBe(`한글${separator}값`);
  const literal=first((await importSpreadsheet(utf8('"sep=;"\n"원문"'),'값.csv')).workbook);
  expect(literal.cellData![0][0].v).toBe('sep=;');
 });
 it.each([';', '\t', '|'])('detects consistent %s columns without splitting quoted commas',async delimiter=>{
  const sheet=first((await importSpreadsheet(utf8(`코드${delimiter}설명\n0012${delimiter}"한글, 쉼표"\n0013${delimiter}다음`),'목록.csv')).workbook);
  expect(sheet.cellData![1][0].v).toBe('0012');expect(sheet.cellData![1][1].v).toBe('한글, 쉼표');
 });
 it('retains empty files, blank rows and trailing fields',async()=>{
  const blank=first((await importSpreadsheet(new Uint8Array(),'빈.csv')).workbook);expect(blank.cellData![0][0].v).toBe('');
  const saved=await reopen(await exportSpreadsheet((await importSpreadsheet(utf8('앞,\n\n,뒤,'),'빈값.csv')).workbook));
  expect(saved.getCell('B1').value).toBe('');expect(saved.getCell('A2').value).toBe('');expect(saved.getCell('C3').value).toBe('');
 });
 it('decodes CP949 and both BOM UTF16 byte orders without silently replacing malformed bytes',async()=>{
  const korean=await importSpreadsheet(new Uint8Array([0xc7,0xd1,0xb1,0xdb,44,0x30,0x31]),'한글.csv');
  expect(first(korean.workbook).cellData![0][0].v).toBe('한글');expect(korean.warnings.join(' ')).toContain('CP949');
  for(const big of [false,true]){
   const source=Buffer.from('\ufeff한글,0012','utf16le');if(big)source.swap16();
   expect(first((await importSpreadsheet(source,'한글.csv')).workbook).cellData![0][1].v).toBe('0012');
  }
  for(const bytes of [[0xff],[0xff,0xfe,0x00],[0xfe,0xff,0x00]])await expect(importSpreadsheet(new Uint8Array(bytes),'잘림.csv')).rejects.toThrow('인코딩');
 });
 it('rejects truncated quotes and oversized fields or dimensions before conversion',async()=>{
  await expect(importSpreadsheet(utf8('a,"닫히지 않음'),'잘림.csv')).rejects.toThrow('따옴표');
  await expect(importSpreadsheet(utf8('a,"b"oops'),'잘림.csv')).rejects.toThrow('따옴표');
  await expect(importSpreadsheet(utf8('앞,가\0나'),'제어.csv')).rejects.toThrow('제어');
  await expect(importSpreadsheet(utf8('x'.repeat(32768)),'긴셀.csv')).rejects.toThrow('32,767');
  await expect(importSpreadsheet(utf8(','.repeat(16384)),'넓은.csv')).rejects.toThrow('열 수');
  await expect(importSpreadsheet(utf8(('x,'.repeat(499)+'x\n').repeat(501)),'많은.csv')).rejects.toThrow('250,000');
 });
});

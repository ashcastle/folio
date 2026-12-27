import { describe, expect, it } from 'vitest';
import type { IWorkbookData } from '@univerjs/core';
import { readSpreadsheet, validateSpreadsheetTools } from './spreadsheet-tools';
const book=()=>({name:'예산',sheetOrder:['sheet1'],sheets:{sheet1:{name:'예산',rowCount:100,columnCount:26,cellData:{0:{0:{v:'품목'},1:{v:1000,f:'=500*2'}}}}}} as unknown as IWorkbookData);
const tool=(name:string,args:Record<string,unknown>)=>({name,arguments:args});
describe('일반 스프레드시트 AI 도구',()=>{
  it('validates new sheet -> values -> formula -> style as one immutable plan',()=>{const workbook=book(),before=JSON.stringify(workbook);const result=validateSpreadsheetTools(workbook,[tool('create_sheet',{name:'매출',rows:100,columns:8}),tool('set_cells',{sheet:'매출',startCell:'A1',values:[['상품','가격','수량','금액'],['개발',1000,2,'=B2*C2']]}),tool('format_cells',{sheet:'매출',range:'A1:D1',bold:true,background:'#ECE9D8'})]);expect(result.changes).toHaveLength(3);expect(JSON.stringify(workbook)).toBe(before);});
  it.each([
    tool('set_cells',{sheet:'없는 시트',startCell:'A1',values:[[1]]}),
    tool('set_cells',{sheet:'예산',startCell:'A1',values:[[1,2],[1]]}),
    tool('set_cells',{sheet:'예산',startCell:'Z100',values:[[1,2]]}),
    tool('set_cells',{sheet:'예산',startCell:'A1',values:[['=WEBSERVICE("https://example.com")']]}),
    tool('set_cells',{sheet:'예산',startCell:'A1',values:[[Infinity]]}),
    tool('set_cells',{sheet:'예산',startCell:'A1',values:[["=cmd|' /C example'!A0"]]}),
    tool('format_cells',{sheet:'예산',range:'A1',background:'url(https://example.com)'}),
    tool('delete_rows',{sheet:'예산',start:1,count:100}),
    tool('rename_sheet',{sheet:'예산',name:'../danger'}),
    tool('run_code',{script:'anything'}),
  ])('rejects invalid whole plan %#',call=>expect(()=>validateSpreadsheetTools(book(),[call])).toThrow());
  it('uses new dimensions and renamed sheet names in later operations',()=>{expect(validateSpreadsheetTools(book(),[tool('insert_rows',{sheet:'예산',start:101,count:2}),tool('rename_sheet',{sheet:'예산',name:'이번 달'}),tool('set_cells',{sheet:'이번 달',startCell:'A102',values:[[42]]})]).changes).toHaveLength(3);});
  it('describes values/formulas without sending the binary workbook',()=>{expect(readSpreadsheet(book()).sheets[0].cells).toContainEqual({row:1,column:2,value:1000,formula:'=500*2'});});
});

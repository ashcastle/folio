import { describe, expect, it } from 'vitest';
import type { IWorkbookData } from '@univerjs/core';
import { spreadsheetPrintHtml } from './print';

const workbook=(extra:Partial<IWorkbookData>={}):IWorkbookData=>({id:'test',name:'인쇄',locale:'koKR' as IWorkbookData['locale'],appVersion:'1.7.0',styles:{},sheetOrder:['one'],sheets:{one:{name:'시트1',cellData:{0:{0:{v:'항목'},1:{v:1200,s:{n:{pattern:'#,##0"원"'},bl:1}}}}}},...extra});
describe('spreadsheet print output',()=>{
  it('prints saved styles and formatted cached formula results with merged cells',()=>{
    const data=workbook();data.sheets.one.mergeData=[{startRow:1,endRow:1,startColumn:0,endColumn:1}];data.sheets.one.cellData![1]={0:{v:2400,f:'=B1*2',s:{bg:{rgb:'#ffff00'},n:{pattern:'#,##0"원"'}}}};
    const doc=new DOMParser().parseFromString(spreadsheetPrintHtml(data),'text/html');
    expect(doc.querySelectorAll('td')).toHaveLength(3);expect(doc.querySelector('[colspan="2"]')?.textContent).toBe('2,400원');expect(doc.querySelector('[colspan="2"]')?.getAttribute('style')).toContain('background:#ffff00');
    expect(doc.querySelector('script')).toBeNull();
  });
  it('does not expose hidden rows, columns, or sheets in print',()=>{
    const data=workbook();data.sheets.one.columnData={1:{hd:1}};data.sheets.one.rowData={1:{hd:1}};data.sheets.one.cellData![1]={0:{v:'숨긴 행'}};data.sheetOrder.push('secret');data.sheets.secret={name:'비공개 시트',hidden:1,cellData:{0:{0:{v:'secret'}}}};
    const result=spreadsheetPrintHtml(data);expect(result).toContain('항목');expect(result).not.toContain('1,200원');expect(result).not.toContain('숨긴 행');expect(result).not.toContain('비공개 시트');
  });
  it('escapes document content and rejects active CSS',()=>{
    const data=workbook({name:'<script>alert(1)</script>'});data.sheets.one.cellData={0:{0:{v:'<img src=x onerror=alert(1)>',s:{bg:{rgb:'url(https://evil.test)'},ff:'";background:red'}}}};
    const doc=new DOMParser().parseFromString(spreadsheetPrintHtml(data),'text/html');expect(doc.querySelector('script,img')).toBeNull();expect(doc.querySelector('td')?.textContent).toBe('<img src=x onerror=alert(1)>');expect(doc.querySelector('td')?.getAttribute('style')).toBe('');
  });
  it('limits sparse far-away cells before generating enormous print tables',()=>{
    const data=workbook();data.sheets.one.cellData![999999]={1:{v:1}};expect(()=>spreadsheetPrintHtml(data)).toThrow('인쇄 범위가 너무 큽니다');
  });
  it('prints only selected cells of the active sheet with orientation, row height and numeric alignment',()=>{
    const data=workbook();data.sheets.one.rowData={0:{h:40}};
    data.sheetOrder.push('two');data.sheets.two={name:'다른 시트',cellData:{0:{0:{v:'제외할 내용'}}}};
    const html=spreadsheetPrintHtml(data,{scope:'selection',activeSheetId:'one',selection:{startRow:0,endRow:0,startColumn:1,endColumn:1},orientation:'portrait',gridlines:false});
    const doc=new DOMParser().parseFromString(html,'text/html');
    expect(doc.querySelectorAll('td')).toHaveLength(1);expect(doc.querySelector('td')?.textContent).toBe('1,200원');
    expect(doc.querySelector('td')?.getAttribute('style')).toContain('text-align:right');
    expect(doc.querySelector('tr')?.getAttribute('style')).toBe('height:40px');
    expect(html).toContain('size:A4 portrait');expect(html).toContain('border:1px solid transparent');expect(html).not.toContain('제외할 내용');
  });
  it('can remove the sheet heading without changing the printed cell content',()=>{
    const data=workbook();
    const parse=(show:boolean)=>new DOMParser().parseFromString(spreadsheetPrintHtml(data,{sheetNames:show}),'text/html');
    expect(parse(true).querySelector('section>h1')).not.toBeNull();
    expect(parse(false).querySelector('h1')).toBeNull();
    expect(parse(false).querySelector('table')?.innerHTML).toEqual(parse(true).querySelector('table')?.innerHTML);
  });
  it('rejects missing selection and omits hidden sheets instead of printing a blank document',()=>{
    expect(()=>spreadsheetPrintHtml(workbook(),{scope:'selection',activeSheetId:'one'})).toThrow('범위');
    const data=workbook();data.sheets.one.hidden=1;expect(()=>spreadsheetPrintHtml(data)).toThrow('시트');
  });
});

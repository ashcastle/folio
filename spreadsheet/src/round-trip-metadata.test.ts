import { expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { importSpreadsheet, exportSpreadsheet } from './codec';
import { formula, metadataWorkbook, numberCodes, pictureName, vector } from './test-support/round-trip-metadata';

vi.mock('exceljs',async()=>{
  const { createRequire }=await import('node:module');
  return { default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js') };
});

it('preserves picture, vector, formula, disjoint table names and built-in versus custom codes through two saves',async()=>{
  let bytes = await metadataWorkbook();
  for (let i=1;i<=2;i++) {
    const {workbook}=await importSpreadsheet(bytes,'확인.xlsx');
    const cells=workbook.sheets[workbook.sheetOrder[0]].cellData!;
    if(i===2) expect(cells[13][9].v).toBe('조정 1');
    cells[13]??={};
    cells[13][9]={v:'조정 '+i,t:1};
    bytes=await exportSpreadsheet(workbook);
    const zip=await JSZip.loadAsync(bytes);
    const xml=async(name:string)=>new DOMParser().parseFromString(await zip.file('xl/'+name+'.xml')!.async('string'),'application/xml');
    const drawing=await xml('drawings/drawing1');
    expect(drawing.getElementsByTagNameNS('*','cNvPr')[0].getAttribute('name')).toBe(pictureName);
    expect(drawing.getElementsByTagNameNS('*','svgBlip')).toHaveLength(1);
    expect(await zip.file('xl/media/header.svg')!.async('string')).toBe(vector);
    const tableNames=await Promise.all([1,2,3].map(async n=>(await xml('tables/table'+n)).documentElement.getAttribute('displayName')));
    expect(tableNames).toEqual(['A b','A_b','A_b2']);
    expect((await xml('worksheets/sheet1')).querySelector('c[r="D2"] f')?.textContent).toBe(formula);
    const styles=await xml('styles');
    expect([...styles.querySelectorAll('cellXfs xf')].map(el=>el.getAttribute('numFmtId')))
      .toEqual(['0','37','38','39','40','170','171','172','173']);
    expect([...styles.querySelectorAll('numFmts numFmt')].map(el=>el.getAttribute('formatCode'))).toEqual(numberCodes);
  }
});

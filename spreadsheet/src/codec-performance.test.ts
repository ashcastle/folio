import {it,vi,expect} from 'vitest';
import {readFile,writeFile} from 'node:fs/promises';
import {basename,delimiter} from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {importSpreadsheet} from './codec';
import * as preservation from './preservation';
vi.mock('exceljs',async()=>{const {createRequire}=await import('node:module');return{default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};});
// Explicit opt-in; timings are diagnostic, never CI assertions.
it.skipIf(!process.env.OFFICER_IMPORT_BENCH)('profiles supplied forms and a generated medium workbook',async()=>{
 const medium=new ExcelJS.Workbook(),sheet=medium.addWorksheet('중간 크기');
 const common={font:{name:'Arial',size:10},numFmt:'#,##0.00',border:{bottom:{style:'thin' as const,color:{argb:'FFDDDDDD'}}}};
 for(let r=1;r<=1500;r++){const row=sheet.getRow(r);for(let c=1;c<=20;c++){const cell=row.getCell(c);cell.value=c===1?`작업 ${r}`:c===20?{formula:`SUM(B${r}:S${r})`,result:r*171}:r*c;cell.style=common;}}
 medium.addImage({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3eoAAAAASUVORK5CYII=',extension:'png'});sheet.addImage(0,{tl:{col:22,row:1},ext:{width:16,height:16}});
 const inputs=process.env.OFFICER_IMPORT_INPUTS?.split(delimiter)??['outputs/reference-forms/project_schedule.xlsx','outputs/reference-forms/weekly_business_log.xlsx'];
 const fixtures=await Promise.all(inputs.map(async file=>({name:basename(file),bytes:new Uint8Array(await readFile(file))})));
 fixtures.push({name:'medium-30000.xlsx',bytes:new Uint8Array(await medium.xlsx.writeBuffer())});
 let metrics={excel:0,dom:0,zip:0,preservation:0,base64:0};
 const dom=DOMParser.prototype.parseFromString;vi.spyOn(DOMParser.prototype,'parseFromString').mockImplementation(function(this:DOMParser,...args){const start=performance.now();try{return dom.apply(this,args);}finally{metrics.dom+=performance.now()-start;}});
 const zip=JSZip.loadAsync;vi.spyOn(JSZip,'loadAsync').mockImplementation(async(...args)=>{const start=performance.now();try{return await zip.apply(JSZip,args);}finally{metrics.zip+=performance.now()-start;}});
 const prototype=Object.getPrototypeOf(new ExcelJS.Workbook().xlsx),load=prototype.load;vi.spyOn(prototype,'load').mockImplementation(async function(this:unknown,...args:unknown[]){const start=performance.now();try{return await load.apply(this,args);}finally{metrics.excel+=performance.now()-start;}});
 const base64=globalThis.btoa;vi.spyOn(globalThis,'btoa').mockImplementation((...args)=>{const start=performance.now();try{return base64(...args);}finally{metrics.base64+=performance.now()-start;}});
 const attach=preservation.attachSpreadsheetPreservation;vi.spyOn(preservation,'attachSpreadsheetPreservation').mockImplementation((...args)=>{const start=performance.now();try{return attach(...args);}finally{metrics.preservation+=performance.now()-start;}});
 const report=[];
 for(const fixture of fixtures){const runs:{total:number;excel:number;dom:number;zip:number;preservation:number;base64:number;other:number}[]=[];for(let i=0;i<6;i++){metrics={excel:0,dom:0,zip:0,preservation:0,base64:0};const start=performance.now(),result=await importSpreadsheet(fixture.bytes,fixture.name),total=performance.now()-start;expect(result.workbook.sheetOrder.length).toBeGreaterThan(0);if(i)runs.push({total,...metrics,other:total-metrics.excel-metrics.dom-metrics.zip-metrics.preservation});}const median=(key:keyof typeof runs[number])=>runs.map(run=>run[key]).sort((a,b)=>a-b)[2];report.push({name:fixture.name,bytes:fixture.bytes.length,medianMs:Object.fromEntries(Object.keys(runs[0]).map(key=>[key,Math.round(median(key as keyof typeof runs[number])*10)/10])),runs});}
 vi.restoreAllMocks();console.log(JSON.stringify(report));if(process.env.OFFICER_BENCH_OUTPUT)await writeFile(process.env.OFFICER_BENCH_OUTPUT,JSON.stringify(report,null,2));
},120000);

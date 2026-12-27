import { describe,expect,it,vi } from 'vitest';
import type { IWorkbookData } from '@univerjs/core';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { importSpreadsheet,exportSpreadsheet } from './codec';
import { packageFixture,IMAGE } from './test-support/object-book';
import { anchorAt, anchorBox, blankPicture, drawingData, marked, positioned, projectedAnchor, sheetSizes, sourcesFor, type Drawing } from './drawing-model';
import { chartFromRange, chartValues, projectedChart, types, type ChartType } from './drawing-data';
import { readPart,descendants } from './xlsx-parts';
import { spreadsheetPrintHtml } from './print';
import { chartSvg } from './drawing-render';
import { readSpreadsheet } from '../../src/spreadsheet-tools';
vi.mock('exceljs',async()=>{const {createRequire}=await import('node:module');return{default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};});

const sample=async()=>{
 const zip=await packageFixture(),bytes=await zip.generateAsync({type:'uint8array'});
 return {...await importSpreadsheet(bytes,'개체.xlsx'),zip,bytes};
};
const get=(w:IWorkbookData)=>drawingData(w.custom).items;
const set=(w:IWorkbookData,items:Drawing[])=>{w.custom={...w.custom,officer:{...w.custom?.officer,drawings:items}};};
const empty=():IWorkbookData=>({id:'test',name:'업무',appVersion:'1',locale:'koKR' as IWorkbookData['locale'],styles:{},sheetOrder:['a','b'],sheets:{
 a:{id:'a',name:'대표',rowCount:100,columnCount:40,cellData:{}},
 b:{id:'b',name:"영업 '월별' 현황",rowCount:100,columnCount:40,cellData:{0:{0:{v:'분류'},1:{v:'금액'}},1:{0:{v:1},1:{v:30}},2:{0:{v:2},1:{v:50}},3:{0:{v:3},1:{v:90}}}}
}});
function fresh(book:IWorkbookData,type:ChartType='column'):Drawing[]{
 const base={sheetId:'a',description:'연간 실적 & 계획',locked:false};
 const grid=sheetSizes(book.sheets.a);
 const chart=chartFromRange({sheetId:'b',address:'A1:B4',header:true,labels:true,rows:false},sourcesFor(book),0);
 chart.kind=type;chart.title='매출 <원> & 합계';chart.legend='b';chart.labels=true;
 return [
  {...base,kind:'picture',id:'p',name:'도장',anchor:anchorAt({x:50,y:20,w:60,h:42},grid,'oneCell',0),picture:{...blankPicture('data:image/png;base64,'+IMAGE),angle:90,flipH:true,crop:[2,3,4,5],opacity:60}},
  {...base,kind:'chart',id:'c',name:'그래프',anchor:anchorAt({x:88,y:80,w:310,h:190},grid,'twoCell',0),chart},
 ];
}
describe('Editable worksheet drawings',()=>{
 it('opens images and native charts without including their image bytes in assistant context',async()=>{
  const {workbook,bytes}=await sample(),[p,c]=get(workbook);
  expect(p.kind==='picture'&&p.picture.src).toBe('data:image/png;base64,'+IMAGE);
  expect(c.kind==='chart'&&chartValues(c.chart,sourcesFor(workbook)).series[0].values).toEqual([12]);
  expect(JSON.stringify(readSpreadsheet(workbook))).not.toContain(IMAGE);
  expect(await exportSpreadsheet(structuredClone(workbook))).toEqual(bytes);
 });
 it('writes only the requested title, palette, geometry and crop while keeping the original chart data and media',async()=>{
  const {workbook,zip}=await sample(),[p,c]=get(workbook);
  if(p.kind!=='picture'||c.kind!=='chart')throw Error('missing objects');
  const grid=sheetSizes(workbook.sheets[p.sheetId]);
  const pic=marked(p,'picture','ratio');pic.picture.crop=[10,11,8,7];pic.picture.angle=180;pic.picture.opacity=75;pic.locked=false;
  const chart=marked(c,'title','legend','colors','labels');chart.chart.title='수량 & <매출>';chart.chart.legend='r';chart.chart.series[0].color='#112233';chart.chart.labels=true;
  set(workbook,[positioned(pic,{x:64,y:20,w:123,h:64},grid,0),positioned(chart,{x:100,y:200,w:440,h:271},grid,0)]);
  const bytes=await exportSpreadsheet(workbook),result=await JSZip.loadAsync(bytes);
  for(const path of ['xl/media/image1.png','xl/drawings/_rels/drawing1.xml.rels','xl/pivotTables/pivotTable1.xml','customXml/item1.xml']){
   expect(await result.file(path)!.async('uint8array')).toEqual(await zip.file(path)!.async('uint8array'));
  }
  const raw=await readPart(result,'xl/charts/chart1.xml');
  expect(descendants(raw,'f')[0].textContent).toBe('Data!$B$2');
  expect(descendants(raw,'v')[0].textContent).toBe('12');
  const {workbook:opened}=await importSpreadsheet(bytes,'열기.xlsx'),[image,graph]=get(opened);
  expect(image).toMatchObject({locked:false,picture:{src:pic.picture.src,angle:180,crop:[10,11,8,7],opacity:75}});
  expect(graph).toMatchObject({chart:{title:chart.chart.title,legend:'r',labels:true,series:[{color:'#112233'}]}});
  for(const [item,expected] of [[image,{x:64,y:20,w:123,h:64}],[graph,{x:100,y:200,w:440,h:271}]] as const){
    const rect=anchorBox(item.anchor,sheetSizes(opened.sheets[item.sheetId]));
    for(const k of ['x','y','w','h'] as const)expect(rect[k]).toBeCloseTo(expected[k],2);
  }
 });
 it.each(Object.keys(types) as ChartType[])('writes a real %s chart and editable picture in a new book, updates linked data on a second save',async kind=>{
  const book=empty();set(book,fresh(book,kind));
  const bytes=await exportSpreadsheet(book),zip=await JSZip.loadAsync(bytes);
  const xml=await readPart(zip,'xl/charts/chart1.xml');
  expect(descendants(xml,'f').map(n=>n.textContent)).toContain("'영업 ''월별'' 현황'!$B$2:$B$4");
  expect(descendants(await readPart(zip,'xl/drawings/drawing1.xml'),'chart')).toHaveLength(1);
  const {workbook}=await importSpreadsheet(bytes,'처음.xlsx'),[p,c]=get(workbook);
  expect(p).toMatchObject({picture:{angle:90,flipH:true,opacity:60,crop:[2,3,4,5]}});
  expect(c).toMatchObject({chart:{kind,title:'매출 <원> & 합계',labels:true,legend:'b'}});
  const cells=workbook.sheets[workbook.sheetOrder[1]].cellData!;
  cells[1][1].v=800;
  expect(c.kind==='chart'&&chartValues(c.chart,sourcesFor(workbook)).series[0].values).toEqual([800,50,90]);
  const saved=await JSZip.loadAsync(await exportSpreadsheet(workbook));
  expect(descendants(await readPart(saved,'xl/charts/chart1.xml'),'v').map(n=>n.textContent)).toContain('800');
 });
 it('does not remove images shared by another picture when one is deleted or replaced',async()=>{
  const doc=new ExcelJS.Workbook(),sheet=doc.addWorksheet('그림'),id=doc.addImage({extension:'png',base64:IMAGE});
  for(const col of [1,3,5])sheet.addImage(id,{tl:{row:1,col},ext:{width:90,height:50}});
  const {workbook}=await importSpreadsheet(new Uint8Array(await doc.xlsx.writeBuffer()),'그림.xlsx');
  const [a,b,c]=get(workbook);if(b.kind!=='picture')throw Error();
  set(workbook,[{...a,deleted:true},marked({...b,picture:{...b.picture,src:'data:image/png;base64,'+IMAGE}},'replace'),c]);
  const result=await exportSpreadsheet(workbook),saved=await JSZip.loadAsync(result);
  expect(await saved.file('xl/media/image1.png')!.async('base64')).toBe(IMAGE);
  expect(get((await importSpreadsheet(result,'수정.xlsx')).workbook).map(i=>i.anchor.from.col)).toEqual([3,5]);
 });
 it('keeps current anchors and chart data coherent after later structure changes',()=>{
  const book=empty(),[p,c]=fresh(book);
  const edits=[{sheetId:'a',axis:'row',kind:'insert',at:0,count:3},{sheetId:'b',axis:'col',kind:'insert',at:1,count:1}] as const;
  expect(projectedAnchor(p,[...edits]).from.row).toBe(4);
  const moved=positioned(p,{x:1,y:100,w:40,h:32},sheetSizes(book.sheets.a),2);
  expect(projectedAnchor(moved,[...edits,edits[0]]).from.row).toBe(8);
  expect(c.kind==='chart'&&projectedChart(c.chart,[...edits]).series[0].values.ref?.range.s.c).toBe(2);
 });
 it('can remove pictures and charts without leaving their original binary payload behind',async()=>{
  const {workbook}=await sample();
  set(workbook,get(workbook).map(i=>({...i,deleted:true})));
  const result=await exportSpreadsheet(workbook),zip=await JSZip.loadAsync(result);
  expect(zip.file('xl/media/image1.png')).toBeNull();
  expect(zip.file('xl/charts/chart1.xml')).toBeNull();
  expect(get((await importSpreadsheet(result,'빈 시트.xlsx')).workbook)).toEqual([]);
 });
 it('shares identical image payloads while keeping chart copies fully independent',async()=>{
  const {workbook}=await sample(),[p,c]=get(workbook);
  if(c.kind!=='chart')throw Error();
  const copy={...c,id:'copy',name:'복사본',origin:undefined,template:c.origin!.part};
  const original=marked({...c,chart:{...c.chart,title:'복제 이후 편집'}},'title');
  set(workbook,[p,original,{...p,id:'p2',name:'그림 사본',origin:undefined},copy]);
  const saved=await exportSpreadsheet(workbook),zip=await JSZip.loadAsync(saved);
  expect(zip.file(/^xl\/media\/[^/]+$/)).toHaveLength(1);
  expect(zip.file(/^xl\/charts\/chart\d+\.xml$/)).toHaveLength(2);
  const objects=get((await importSpreadsheet(saved,'다시.xlsx')).workbook);
  expect(objects.filter(i=>i.kind==='chart').map(i=>i.chart.title)).toEqual(['복제 이후 편집','']);
  expect(objects.filter(i=>i.kind==='picture')).toHaveLength(2);
 });
 it('retains custom axes, series styling and unrelated metadata when only the data source changes',async()=>{
  const book=empty();set(book,fresh(book,'line'));
  const zip=await JSZip.loadAsync(await exportSpreadsheet(book)),part='xl/charts/chart1.xml';
  const before=(await zip.file(part)!.async('string')).replace('w="25400"','w="43900"')
    .replace('<c:scaling>','<c:scaling><c:max val="500"/>');
  zip.file(part,before);
  const {workbook}=await importSpreadsheet(await zip.generateAsync({type:'uint8array'}),'차트.xlsx');
  const [p,c]=get(workbook);if(c.kind!=='chart')throw Error();
  const chart=chartFromRange({...c.chart.data!,address:'A1:B3'},sourcesFor(workbook),0,c.chart);
  chart.xTitle='기간';chart.yTitle='금액 & 비율';
  set(workbook,[p,marked({...c,chart},'source','xTitle','yTitle')]);
  const output=await exportSpreadsheet(workbook),xml=await (await JSZip.loadAsync(output)).file(part)!.async('string');
  expect(xml).toContain('w="43900"');expect(xml).toContain('val="500"');
  expect(xml).toContain('$B$2:$B$3');expect(xml).not.toContain('$B$2:$B$4');
  const [,again]=get((await importSpreadsheet(output,'다시.xlsx')).workbook);
  expect(again).toMatchObject({chart:{xTitle:'기간',yTitle:'금액 & 비율',data:{address:'A1:B3'}}});
 });
 it('round trips a fixed-position object and a second pie slice colour',async()=>{
  const wb=empty(),[p,c]=fresh(wb,'pie');
  const pic=positioned(p,{x:106.5,y:75.25,w:78,h:49},sheetSizes(wb.sheets.a),0,'absolute');
  set(wb,[pic,c]);
  const {workbook}=await importSpreadsheet(await exportSpreadsheet(wb),'고정.xlsx');
  const [a,b]=get(workbook);
  expect(a.anchor.mode).toBe('absolute');
  expect(anchorBox(a.anchor,sheetSizes(workbook.sheets[a.sheetId])).x).toBeCloseTo(106.5);
  if(b.kind!=='chart')throw Error();
  const series=b.chart.series.map(s=>({...s,points:{...s.points,1:'#be3400'},pointsEdited:[1]}));
  set(workbook,[a,marked({...b,chart:{...b.chart,series}},'colors')]);
  const loaded=(await importSpreadsheet(await exportSpreadsheet(workbook),'수정.xlsx')).workbook;
  const [,d]=get(loaded);
  expect(d).toMatchObject({chart:{series:[{points:{0:'#4472C4',1:'#be3400'}}]}});
 });
 it('keeps headerless series editable and formats a date category and percent value',async()=>{
  const wb=empty(),cells=wb.sheets.b.cellData!;
  cells[1][0]={v:45292,s:{n:{pattern:'yyyy-mm-dd'}}};
  cells[1][1]={v:.267,s:{n:{pattern:'0.0%'}}};
  const [,c]=fresh(wb);
  if(c.kind!=='chart')throw Error();
  const chart=chartFromRange({sheetId:'b',address:'A2:B4',header:false,labels:true,rows:false},sourcesFor(wb),0);
  chart.labels=true;
  expect(chartSvg(chart,sourcesFor(wb),550,290)).toContain('26.7%');
  expect(chartValues(chart,sourcesFor(wb)).series[0].categories[0]).toBe('2024-01-01');
  set(wb,[{...c,chart}]);
  const again=(await importSpreadsheet(await exportSpreadsheet(wb),'숫자.xlsx')).workbook;
  expect(get(again)[0]).toMatchObject({chart:{data:{address:'A2:B4',header:false}}});
 });
 it('renders and prints only the intersecting objects on a sheet of drawings, including a single pie segment',()=>{
  const wb=empty(),[pic,c]=fresh(wb,'pie');if(c.kind!=='chart')throw Error();
  wb.sheets.b.cellData![1][1].v=0;wb.sheets.b.cellData![2][1].v=0;
  const title='제목 <img src=x> & "문서"';
  set(wb,[{...pic,description:'"><script>alert(1)</script>'},{...c,chart:{...c.chart,title}}]);
  const parse=(html:string)=>new DOMParser().parseFromString(html,'text/html');
  const doc=parse(spreadsheetPrintHtml(wb,{scope:'active',activeSheetId:'a'}));
  expect(doc.querySelectorAll('.sheet-object')).toHaveLength(2);expect(doc.querySelectorAll('img')).toHaveLength(1);
  expect(doc.querySelector('script')).toBeNull();expect(doc.querySelector('svg circle')).not.toBeNull();
  expect(doc.querySelector('svg')!.textContent).toContain(title);
  const selection=parse(spreadsheetPrintHtml(wb,{scope:'selection',activeSheetId:'a',selection:{startRow:1,startColumn:0,endRow:2,endColumn:0}}));
  expect(selection.querySelector('.sheet-layout')?.getAttribute('style')).toContain('overflow:hidden');
  expect(selection.querySelector('svg')).toBeNull();expect(selection.querySelectorAll('img')).toHaveLength(1);
 });
});

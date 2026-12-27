import {describe,it,expect,vi} from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {importSpreadsheet,exportSpreadsheet} from './codec';
import {needsSpreadsheetPreservation,hasSpreadsheetPreservation,SpreadsheetPreservationError} from './preservation';
import {readSpreadsheet} from '../../src/spreadsheet-tools';
import type {IWorkbookData} from '@univerjs/core';
vi.mock('exceljs',async()=>{const {createRequire}=await import('node:module');return{default:createRequire(import.meta.url)('exceljs/dist/exceljs.min.js')};});
import {packageFixture, OFFICE, S} from './test-support/object-book';
const xml=(text:string)=>new DOMParser().parseFromString(text,'application/xml');
const write=(doc:Document)=>new XMLSerializer().serializeToString(doc);
const bytes=(zip:JSZip)=>zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
const first=(book:IWorkbookData)=>book.sheets[book.sheetOrder[0]];
describe('opaque XLSX preservation overlay',()=>{
 it.each(['', 'd:'])('keeps drawings and charts using the "%s" SpreadsheetDrawing prefix through Hangul edits',async prefix=>{
  const original=await packageFixture(),part='xl/drawings/drawing1.xml';
  const drawing=(await original.file(part)!.async('string'))
   .replace('xmlns:xdr=',prefix?'xmlns:d=':'xmlns=')
   .replace(/(<\/?)xdr:/g,'$1'+prefix);
  original.file(part,drawing);
  const input=await bytes(original);
  const {workbook}=await importSpreadsheet(input,'한글 차트.xlsx');
  expect(first(workbook).cellData![0][0].v).toBe('항목');
  expect(await exportSpreadsheet(workbook)).toEqual(input);
  const value='닭값 꽃잎 읽기'.normalize('NFD')+'\n둘째 줄';
  first(workbook).cellData![1][0].v=value;
  const saved=await exportSpreadsheet(workbook),zip=await JSZip.loadAsync(saved);
  for(const path of [part,'xl/drawings/_rels/drawing1.xml.rels','xl/charts/chart1.xml','xl/media/image1.png']){
   expect(await zip.file(path)!.async('uint8array'),path).toEqual(await original.file(path)!.async('uint8array'));
  }
  expect(first((await importSpreadsheet(saved,'다시 열기.xlsx')).workbook).cellData![1][0].v).toBe(value);
 });
 it.each(['utf16le','utf16be','mixed'] as const)('preserves opaque %s parts through no-op and value/style/size edits',async encoding=>{
  const source=await packageFixture();
  source.file('xl/sharedStrings.xml',(await source.file('xl/sharedStrings.xml')!.async('string')).replace('기존','기존 한글\uFEFF🙂 �'));
  let index=0;
  for(const file of Object.values(source.files)){
   if(!/\.(?:xml|rels|vml)$/.test(file.name))continue;
   const kind=encoding==='mixed'?(['utf8','utf16le','utf16be'] as const)[index++%3]:encoding;
   const text=(await file.async('string')).replace(/encoding="UTF-8"/i,`encoding="${kind==='utf8'?'UTF-8':'UTF-16'}"`);
   const encoded=Buffer.from('\uFEFF'+text,kind==='utf16be'?'utf16le':kind);
   source.file(file.name,kind==='utf16be'?encoded.swap16():encoded);
  }
  const input=await bytes(source),copy=input.slice(),{workbook}=await importSpreadsheet(input,`${encoding}.xlsx`);
  expect(hasSpreadsheetPreservation(workbook)).toBe(true);
  expect(first(workbook).cellData![1][0].v).toBe('기존 한글\uFEFF🙂 �');
  expect(await exportSpreadsheet(workbook)).toEqual(input);
  first(workbook).cellData![1][0].v='수정 한글\uFEFF🙂 �';
  first(workbook).cellData![1][1].s={...(first(workbook).cellData![1][1].s as object),bl:1};
  first(workbook).rowData![1].h=40;first(workbook).columnData![1].w=180;
  const output=await exportSpreadsheet(workbook),saved=await JSZip.loadAsync(output);
  for(const file of Object.values(source.files)){
   if(file.dir||!(/^(?:xl\/(?:drawings|media|charts|pivotTables)\/|customXml\/)/.test(file.name)||file.name==='xl/pivotCache/pivotCacheRecords1.xml'))continue;
   expect(await saved.file(file.name)!.async('uint8array'),file.name).toEqual(await file.async('uint8array'));
  }
  expect(saved.file('xl/calcChain.xml')).toBeNull();
  expect(await saved.file('xl/pivotCache/pivotCacheDefinition1.xml')!.async('string')).toContain('refreshOnLoad="1"');
  const reopened=(await importSpreadsheet(output,'수정 사본.xlsx')).workbook;
  expect(first(reopened).cellData![1][0].v).toBe('수정 한글\uFEFF🙂 �');
  expect(first(reopened).cellData![1][1].s).toMatchObject({bl:1,cl:{rgb:'#123456'},n:{pattern:'#,##0.00'}});
  expect(first(reopened).cellData![1][2]).toMatchObject({f:'=B2*2',v:24});
  expect(first(reopened).rowData![1].h).toBe(40);
  expect(first(reopened).columnData![1].w).toBeCloseTo(180,0);
  first(reopened).cellData![9]={0:{v:'차단'}};
  await expect(exportSpreadsheet(reopened)).rejects.toThrow('피벗 결과 영역');
  expect(input).toEqual(copy);
 });

 it('keeps images, charts, pivot graph and unknown parts when cell values are edited',async()=>{
  const source=await packageFixture(),input=await bytes(source),{workbook,warnings}=await importSpreadsheet(input,'objects.xlsx');
  expect(hasSpreadsheetPreservation(workbook)).toBe(true);
  // Only the pattern conversion is lossy. Never report preserved objects as warnings.
  expect(warnings).toEqual([expect.stringContaining('패턴·그라데이션')]);
  expect(workbook.custom?.officer).not.toHaveProperty('warnings');
  first(workbook).cellData![1][0].v='수정한 한글';first(workbook).cellData![1][1].v=30;first(workbook).cellData![1][2].v=60;
  const output=await exportSpreadsheet(workbook),saved=await JSZip.loadAsync(output);
  for(const name of Object.keys(source.files).filter(name=>/^xl\/(drawings|media|charts|pivotTables)\//.test(name)||name==='customXml/item1.xml'||name==='xl/pivotCache/pivotCacheRecords1.xml')){
   if(source.files[name].dir)continue;
   if(name==='xl/charts/chart1.xml'){
    // The only intended difference is the cached point linked to B2.
    const original=await source.file(name)!.async('string');
    expect(original).toContain('<c:v>12</c:v>');
    expect(await saved.file(name)!.async('string')).toBe(original.replace('<c:v>12</c:v>','<c:v>30</c:v>'));
   }else expect(await saved.file(name)!.async('uint8array'),name).toEqual(await source.file(name)!.async('uint8array'));
  }
  expect(await saved.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('string')).toBe(await source.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('string'));
  expect(await saved.file('xl/styles.xml')!.async('string')).toBe(await source.file('xl/styles.xml')!.async('string'));
  expect(saved.file('xl/calcChain.xml')).toBeNull();expect(await saved.file('xl/workbook.xml')!.async('string')).toContain('fullCalcOnLoad="1"');expect(await saved.file('xl/pivotCache/pivotCacheDefinition1.xml')!.async('string')).toContain('refreshOnLoad="1"');
  const roundtrip=new ExcelJS.Workbook();await roundtrip.xlsx.load(output as never);expect(roundtrip.getWorksheet('Data')!.getCell('A2').value).toBe('수정한 한글');expect(roundtrip.getWorksheet('Data')!.getCell('B2').value).toBe(30);expect(roundtrip.getWorksheet('Data')!.getCell('C2').value).toEqual({formula:'B2*2',result:60});expect(roundtrip.getWorksheet('Data')!.getImages()).toHaveLength(1);
 });
 it('appends style resources, keeping original styles and object relationship indices valid',async()=>{
  const source=await packageFixture(),{workbook}=await importSpreadsheet(await bytes(source),'style.xlsx');
  first(workbook).cellData![0][0].s={ff:'Arial',fs:17,bl:1,cl:{rgb:'#FF0000'},bg:{rgb:'#FFFF00'},n:{pattern:'0.000"custom"'}};
  const result=await exportSpreadsheet(workbook),saved=await JSZip.loadAsync(result),originalStyles=xml(await source.file('xl/styles.xml')!.async('string')),savedStyles=xml(await saved.file('xl/styles.xml')!.async('string'));
  for(const collection of ['fonts','fills','borders','cellXfs']){const before=originalStyles.getElementsByTagName(collection)[0],after=savedStyles.getElementsByTagName(collection)[0];expect(after.children.length).toBeGreaterThanOrEqual(before.children.length);for(let i=0;i<before.children.length;i++)expect(write(after.children[i] as unknown as Document)).toBe(write(before.children[i] as unknown as Document));}
  const book=new ExcelJS.Workbook();await book.xlsx.load(result as never);expect(book.worksheets[0].getCell('A1').font).toMatchObject({name:'Arial',size:17,bold:true,color:{argb:'FFFF0000'}});expect(book.worksheets[0].getCell('A1').numFmt).toBe('0.000"custom"');expect(book.worksheets[0].getCell('B2').fill).toMatchObject({type:'pattern',pattern:'darkVertical'});
 });
 it('preserves row height, column width and added/cleared text without touching source bytes',async()=>{
  const input=await bytes(await packageFixture()),before=input.slice(),{workbook}=await importSpreadsheet(input,'sizes.xlsx');
  first(workbook).rowData![1].h=48;first(workbook).columnData![1].w=200;first(workbook).cellData![4]={0:{v:'새 셀',t:1}};first(workbook).cellData![1][0].v='';
  const output=new ExcelJS.Workbook();await output.xlsx.load(await exportSpreadsheet(workbook) as never);expect(output.worksheets[0].getRow(2).height).toBe(36);expect(output.worksheets[0].getColumn(2).width).toBeCloseTo((200-5)/7);expect(output.worksheets[0].getCell('A5').value).toBe('새 셀');expect(output.worksheets[0].getCell('A2').value??'').toBe('');expect(input).toEqual(before);
 });
 it('preserves untouched archives exactly and detects in-place edits against an immutable baseline',async()=>{
  const input=await bytes(await packageFixture()),{workbook}=await importSpreadsheet(input,'baseline.xlsx');
  expect(await exportSpreadsheet(workbook)).toEqual(input);
  const originalStyle=first(workbook).cellData![1][1].s as Record<string,unknown>;originalStyle.bl=1;
  const output=new ExcelJS.Workbook();await output.xlsx.load(await exportSpreadsheet(workbook) as never);
  expect(output.worksheets[0].getCell('B2').font.bold).toBe(true);expect(output.worksheets[0].getCell('B2').fill).toMatchObject({type:'pattern',pattern:'darkVertical'});
  first(workbook).mergeData!.push({startRow:4,endRow:4,startColumn:0,endColumn:1});await expect(exportSpreadsheet(workbook)).rejects.toThrow('구조');
 });
 it('rejects edits to any interior cell of array formula and data-table ranges',async()=>{
  for(const type of ['array','dataTable']){
   const source=await packageFixture(),doc=xml(await source.file('xl/worksheets/sheet1.xml')!.async('string'));
   const formula=doc.querySelector('c[r="C2"] f')!;formula.setAttribute('t',type);formula.setAttribute('ref','C2:C3');
   const row=doc.createElementNS(S,'row');row.setAttribute('r','3');const cell=doc.createElementNS(S,'c');cell.setAttribute('r','C3');const value=doc.createElementNS(S,'v');value.textContent='0';cell.appendChild(value);row.appendChild(cell);doc.querySelector('sheetData')!.appendChild(row);source.file('xl/worksheets/sheet1.xml',write(doc));
   const {workbook}=await importSpreadsheet(await bytes(source),'array.xlsx');first(workbook).cellData![2][2].v=100;await expect(exportSpreadsheet(workbook)).rejects.toThrow('배열·데이터 표');
  }
 });
 it('expands the entire shared formula group when a master formula is changed',async()=>{
  const source=await packageFixture(),doc=xml(await source.file('xl/worksheets/sheet1.xml')!.async('string'));
  const formula=doc.querySelector('c[r="C2"] f')!;formula.setAttribute('t','shared');formula.setAttribute('si','0');formula.setAttribute('ref','C2:C3');
  const row=doc.createElementNS(S,'row');row.setAttribute('r','3');const cell=doc.createElementNS(S,'c');cell.setAttribute('r','C3');const follower=doc.createElementNS(S,'f');follower.setAttribute('t','shared');follower.setAttribute('si','0');const value=doc.createElementNS(S,'v');value.textContent='0';cell.append(follower,value);row.appendChild(cell);doc.querySelector('sheetData')!.appendChild(row);source.file('xl/worksheets/sheet1.xml',write(doc));
  const input=await bytes(source),{workbook}=await importSpreadsheet(input,'shared.xlsx');expect(await exportSpreadsheet(workbook)).toEqual(input);
  first(workbook).cellData![1][2].f='=B2*3';first(workbook).cellData![1][2].v=36;
  const result=await exportSpreadsheet(workbook),saved=new ExcelJS.Workbook();await saved.xlsx.load(result as never);expect(saved.worksheets[0].getCell('C2').value).toEqual({formula:'B2*3',result:36});expect(saved.worksheets[0].getCell('C3').formula).toBe('B3*2');const savedZip=await JSZip.loadAsync(result);expect(xml(await savedZip.file('xl/worksheets/sheet1.xml')!.async('string')).querySelector('c[r="C3"] v')?.textContent).toBe('0');const reopened=await importSpreadsheet(result,'shared.xlsx');expect(first(reopened.workbook).cellData![2][2].v).toBe(0);
 });
 it('rejects table heading and pivot result edits while keeping ordinary data cells editable',async()=>{
  const source=await packageFixture();source.file('xl/tables/table1.xml',`<table xmlns="${S}" ref="A1:B2" name="Table1" displayName="Table1" id="1"><tableColumns count="2"><tableColumn id="1" name="항목"/><tableColumn id="2" name="금액"/></tableColumns></table>`);
  const rels=await source.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('string');source.file('xl/worksheets/_rels/sheet1.xml.rels',rels.replace('</Relationships>',`<Relationship Id="rIdTable" Type="${OFFICE}/table" Target="../tables/table1.xml"/></Relationships>`));
  const input=await bytes(source);
  for(const [r,c,message] of [[0,0,'제목 행'],[9,0,'피벗 결과']] as const){const {workbook}=await importSpreadsheet(input,'table.xlsx');(first(workbook).cellData![r]??={})[c]={v:'변경',t:1};await expect(exportSpreadsheet(workbook)).rejects.toThrow(message);}
  const {workbook}=await importSpreadsheet(input,'table.xlsx');first(workbook).cellData![1][1].v=50;await expect(exportSpreadsheet(workbook)).resolves.toBeInstanceOf(Uint8Array);
 });
 it('keeps original archive data local across serialization and omits it from AI context',async()=>{
  const {workbook}=await importSpreadsheet(await bytes(await packageFixture()),'local.xlsx'),copy=JSON.parse(JSON.stringify(workbook)) as IWorkbookData;
  expect(copy.custom?.officer?.preservation.archiveBase64.length).toBeGreaterThan(100);expect(JSON.stringify(readSpreadsheet(copy))).not.toMatch(/archiveBase64|preservation|알 수 없는 원본 파트/);
  first(copy).cellData![1][1].v=88;const result=await JSZip.loadAsync(await exportSpreadsheet(copy));expect(result.file('xl/charts/chart1.xml')).not.toBeNull();
 });
 it('rejects structural/ref changes and the mutation guard before touching an original',async()=>{
  const input=await bytes(await packageFixture());
  for(const mutate of [(book:IWorkbookData)=>{first(book).rowCount!++;},(book:IWorkbookData)=>{first(book).name='Renamed';},(book:IWorkbookData)=>{first(book).mergeData=[{startRow:0,endRow:0,startColumn:0,endColumn:1}];},(book:IWorkbookData)=>{book.custom!.officer.preservation.invalidReason='행을 이동했습니다.';}]){
   const {workbook}=await importSpreadsheet(input,'protected.xlsx');mutate(workbook);await expect(exportSpreadsheet(workbook)).rejects.toThrow(SpreadsheetPreservationError);
  }
 });
 it('keeps normal workbooks on the existing full editor export path',async()=>{
  const book=new ExcelJS.Workbook();book.addWorksheet('Plain').getCell('A1').value='normal';const zip=await JSZip.loadAsync(await book.xlsx.writeBuffer());expect(needsSpreadsheetPreservation(zip)).toBe(false);
  const {workbook}=await importSpreadsheet(await bytes(zip),'plain.xlsx');expect(hasSpreadsheetPreservation(workbook)).toBe(false);first(workbook).rowCount!++;first(workbook).name='Renamed';await expect(exportSpreadsheet(workbook)).resolves.toBeInstanceOf(Uint8Array);
 });
 it('does not silently enter opaque preservation for macro/control conversion packages',async()=>{
  const source=await packageFixture();source.file('xl/vbaProject.bin',new Uint8Array([1,2,3]));expect(needsSpreadsheetPreservation(source)).toBe(false);const {workbook,warnings}=await importSpreadsheet(await bytes(source),'macro.xlsx');expect(hasSpreadsheetPreservation(workbook)).toBe(false);expect(warnings.some(message=>message.includes('VBA'))).toBe(true);
 });
});

describe('일반 XLSX 시트 창과 보호 설정',()=>{
 async function plain(pane:string,protection=''){
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('분할');
  sheet.addRow(['재료',400]);sheet.addRow(['포장',10]);
  sheet.views=[{state:'normal',zoomScale:90}];
  const zip=await JSZip.loadAsync(await book.xlsx.writeBuffer());
  const path='xl/worksheets/sheet1.xml';
  zip.file(path,(await zip.file(path)!.async('string'))
    .replace(/<sheetView\b([^>]*?)\/>/,'<sheetView$1></sheetView>')
    .replace('</sheetView>',pane+'</sheetView>')
    .replace('</sheetData>','</sheetData>'+protection));
  const opened=await importSpreadsheet(await bytes(zip),'금액.xlsx');
  expect(hasSpreadsheetPreservation(opened.workbook)).toBe(false);
  return opened.workbook;
 }
 async function inspect(book:IWorkbookData) {
  const saved=await exportSpreadsheet(book);
  return {root:xml(await (await JSZip.loadAsync(saved)).file('xl/worksheets/sheet1.xml')!.async('string')),saved};
 }
 it.each([' state="split"',''])('고정하지 않은 창 분할%s의 단위·활성 창·선택 영역을 두 번 저장해도 유지한다 (#4982)',async state=>{
  const pane=`<pane xSplit="1920.5" ySplit="920" topLeftCell="F9" activePane="bottomRight"${state}/>`
    +'<selection pane="bottomRight" activeCell="G11" sqref="G11:G14"/><selection pane="topLeft" activeCell="A1" sqref="A1"/>';
  let book=await plain(pane);
  for(let i=0;i<2;i++){
   first(book).cellData![1][1].v=31+i;
   const {root,saved}=await inspect(book),p=root.querySelector('pane')!;
   expect(p?.getAttribute('xSplit')).toBe('1920.5');
   expect(p.getAttribute('ySplit')).toBe('920');
   expect(p.getAttribute('topLeftCell')).toBe('F9');
   expect(p.getAttribute('activePane')).toBe('bottomRight');
   expect(root.querySelector('selection[pane="bottomRight"]')?.getAttribute('sqref')).toBe('G11:G14');
   expect(root.querySelector('selection[pane="topLeft"]')?.getAttribute('activeCell')).toBe('A1');
   expect(root.querySelector('sheetView')?.getAttribute('zoomScale')).toBe('90');
   book=(await importSpreadsheet(saved,'다시 열기.xlsx')).workbook;
   expect(first(book).cellData![1][1].v).toBe(31+i);
  }
  first(book).freeze={xSplit:0,ySplit:1,startRow:1,startColumn:-1};
  const frozen=(await inspect(book)).root.querySelector('pane')!;
  expect(frozen.getAttribute('state')).toBe('frozen');
  expect(frozen.hasAttribute('xSplit')).toBe(false);
  expect(frozen.getAttribute('ySplit')).toBe('1');
 });
 it.each([['1','0'],['0','1'],['true','false'],['false','true']])('서로 다른 개체·시나리오 보호 설정 %s %s를 보존한다 (#4122)',async (objects,scenarios)=>{
  const book=await plain('',`<sheetProtection sheet="1" objects="${objects}" scenarios="${scenarios}" selectLockedCells="1"/>`);
  const tag=(await inspect(book)).root.querySelector('sheetProtection')!;
  const lock=(s:string|null)=>s==='1'||s==='true';
  expect(lock(tag.getAttribute('sheet'))).toBe(true);
  expect(lock(tag.getAttribute('objects'))).toBe(lock(objects));
  expect(lock(tag.getAttribute('scenarios'))).toBe(lock(scenarios));
  expect(lock(tag.getAttribute('selectLockedCells'))).toBe(true);
 });
});

import { build } from 'vite';
import { spreadsheetRenderCompat } from './spreadsheet-render-compat.mjs';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

// Run the real spreadsheet UI engine inside system WebKit, without keyboard or
// mouse automation and without writing back to the supplied workbook.
if(process.platform!=='darwin')throw new Error('This check requires macOS WebKit.');
if(process.argv[2]&&process.argv[3]){
 const input=await stat(resolve(process.argv[2]));
 const output=await stat(resolve(process.argv[3])).catch(error=>{if(error.code!=='ENOENT')throw error;return undefined;});
 if(output?.dev===input.dev&&output.ino===input.ino)throw new Error('The regression copy must not overwrite the input workbook.');
}
const root=fileURLToPath(new URL('..',import.meta.url));
const baseline=process.env.OFFICER_SCROLL_BASELINE==='1';
const temp=await mkdtemp(join(tmpdir(),'officer-sheet-engine-'));
let server;
try{
 let bytes;
 if(process.argv[2])bytes=await readFile(resolve(process.argv[2]));
 else{
  const source=new ExcelJS.Workbook(),sheet=source.addWorksheet('행 고정');
  sheet.views=[{state:'frozen',ySplit:1,topLeftCell:'A2'}];
  sheet.getCell('A1').value='한글 제목';sheet.getCell('A2').value='여러 줄로 표시할 긴 한글 내용 '.repeat(8);
  sheet.getCell('A2').alignment={wrapText:true,vertical:'middle'};sheet.getCell('A2').font={name:'Arial',size:10};sheet.getCell('A2').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFFF00'}};sheet.getCell('A4').value='10/27\n4. 세금계산서 - 미제출\n6. 부가세 - 미제출\n9. 결과보고서 - 미제출';sheet.getCell('A4').alignment={wrapText:true};sheet.getColumn(1).width=15;
  sheet.getCell('A3').value=10;sheet.getCell('B3').value={formula:'A3*2',result:20};
  sheet.getCell('B6').value='항목';sheet.getCell('D8').value=12;sheet.getCell('B12').value='합계';
  sheet.getCell('D12').value={formula:'SUM(D7:D11)',result:12};
  sheet.getCell('E7').value='앞😀'+ '닭값'.normalize('NFD')+' · 닭값 뒤';
  sheet.getCell('F7').value='하나 닭값\n둘 닭값';sheet.getCell('F7').alignment={wrapText:true};
  sheet.getCell('G7').value='닭값';
  const picture=source.addImage({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',extension:'png'});
  sheet.addImage(picture,{tl:{col:3,row:3},ext:{width:16,height:16}});
  bytes=await source.xlsx.writeBuffer();
 }
 const output=join(temp,'app');
 await build({configFile:false,root:join(root,'spreadsheet'),base:'./',publicDir:false,logLevel:'error',build:{target:'es2022',outDir:output,emptyOutDir:true},plugins:[...(baseline?[]:[spreadsheetRenderCompat()]),{
  name:'spreadsheet-engine-regression-observer',
  transform(code,id){
   if(id===join(root,'spreadsheet/src/main.ts'))return `
    import {checkTableInsertion} from '../../scripts/test-spreadsheet-tables.js';
    import {checkSpreadsheetNames} from '../../scripts/test-spreadsheet-names.js';
    import {checkSpreadsheetData} from '../../scripts/test-spreadsheet-data.js';
    import {checkSheetFormulas} from '../../scripts/test-spreadsheet-formulas.js';
    import {checkSpreadsheetComposition} from '../../scripts/test-spreadsheet-ime.js';
    import {checkSpreadsheetDrawings} from '../../scripts/test-spreadsheet-drawings.js';
    import {checkSpreadsheetHeaders} from '../../scripts/test-spreadsheet-headers.js';
    import {DOCS_NORMAL_EDITOR_UNIT_ID_KEY} from '@univerjs/core';
    import {scrollAndClearCanvas} from '@univerjs/engine-render';
    import {IContextMenuService} from '@univerjs/ui';
    ${code}
    window.__officerTestTables=checkTableInsertion;
    window.__officerTestNames=args=>checkSpreadsheetNames(univer,args);
    window.__officerTestData=args=>checkSpreadsheetData(univer,args);
    window.__officerTestFormulas=checkSheetFormulas;
    window.__officerTestIme=args=>checkSpreadsheetComposition(univer,args);
    window.__officerTestDrawings=checkSpreadsheetDrawings;
    window.__officerTestHeaders=checkSpreadsheetHeaders;
    window.__officerTestLarge=()=>{const data=blank();Object.assign(data.sheets.sheet1,{rowCount:1000000,defaultRowHeight:28});return replace(data);};
    window.__officerTestDoc=()=>instances.getUnit(DOCS_NORMAL_EDITOR_UNIT_ID_KEY);
    window.__officerTestEditing=()=>univer.__getInjector().get(IEditorBridgeService);
    window.__officerTestHideMenu=()=>univer.__getInjector().get(IContextMenuService).hideContextMenu();
    window.__officerTestContextMenu=()=>univer.__getInjector().get(IContextMenuService).visible;
    window.__officerTestScroll=scrollAndClearCanvas;
    window.__officerTestApi=univerAPI;
    window.__officerTestSelection=()=>univer.__getInjector().get(IRenderManagerService).getRenderUnitById(univerAPI.getActiveWorkbook().getId()).with(ISheetSelectionRenderService);
    window.__officerTestRender=()=>univer.__getInjector().get(IRenderManagerService).getRenderUnitById(univerAPI.getActiveWorkbook().getId());
   `;
   if(id.replaceAll('\\','/').endsWith('/@univerjs/engine-render/lib/es/index.js')){
    const patches=[
     ['_copyCacheForScrolling(targetCtx, sourceCanvas, offsetX, offsetY) {', '_copyCacheForScrolling(targetCtx, sourceCanvas, offsetX, offsetY) { window.__officerScrollTrace?.push({kind:"cache",x:offsetX,y:offsetY});'],
     ['ctx.drawImage(ctx.canvas, sourceX, sourceY, pixelCopyWidth, pixelCopyHeight, targetX, targetY, pixelCopyWidth, pixelCopyHeight);','window.__officerScrollTrace?.push({kind:"visible",x:targetX-sourceX,y:targetY-sourceY,rect:[sourceX,sourceY,pixelCopyWidth,pixelCopyHeight,targetX,targetY]});ctx.drawImage(ctx.canvas, sourceX, sourceY, pixelCopyWidth, pixelCopyHeight, targetX, targetY, pixelCopyWidth, pixelCopyHeight);'],
     ['refreshCacheCanvas(viewportInfo, param) {','refreshCacheCanvas(viewportInfo, param) { window.__officerScrollTrace?.push({kind:"repaint"});'],
    ];
    for(const [before,after]of patches){if(code.split(before).length!==2)throw Error('Scroll observer anchor changed');code=code.replace(before,after);}
    return {code,map:null};
   }
  },
 }]});
 server=createServer(async(request,response)=>{
  try{
   const pathname=new URL(request.url,'http://localhost').pathname;
   const path=resolve(output,'.'+decodeURIComponent(pathname==='/'?'/index.html':pathname));
   if(!path.startsWith(output+'/'))throw new Error('Invalid path');
   response.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm'})[extname(path)]??'application/octet-stream');
   response.end(await readFile(path));
  }catch{response.writeHead(404);response.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const scenario=process.argv[4]?JSON.parse(await readFile(resolve(process.argv[4]),'utf8')):{};
 // Exercise structured saves with a separate disposable workbook, even
 // when the primary fixture is a real document supplied by the caller.
 const gestureBook=new ExcelJS.Workbook(), grid=gestureBook.addWorksheet('검사');
 grid.getCell('B2').value='월';grid.getCell('C2').value=100;
 grid.getCell('B3').value='화';grid.getCell('C3').value=200;
 grid.getCell('H9').value={formula:'SUM(C2:C3)',result:300};
 grid.getCell('G11').value='원래 내용';
 grid.addTable({name:'AuditItems',ref:'E12',columns:[{name:'제목'},{name:'수량'}],rows:[['첫째',12],['둘째',32]]});
 const gestureBytes=Array.from(await gestureBook.xlsx.writeBuffer());
 const tableOnly=process.env.OFFICER_TABLE_CHECK==='1', suite=process.env.OFFICER_SHEET_SUITE==='1';
 const tableBytes=[];
 if(tableOnly || suite){
  const tableBook=new ExcelJS.Workbook(), sh=tableBook.addWorksheet('매출');
  sh.addTable({name:'Revenue',ref:'A1',columns:[{name:'품목'},{name:'수량'},{name:'금액'}],
    rows:[['첫째',10,20],['둘째',20,40],['셋째',30,60]]});
  for(let row=2;row<=4;row++){
    sh.getCell('C'+row).value={formula:'B'+row+'*2',result:(row-1)*20};
    sh.getCell('C'+row).numFmt='#,##0.00';
  }
  sh.dataValidations.add('B2:B4',{type:'whole',operator:'between',formulae:[1,100]});
  const zip=await JSZip.loadAsync(await tableBook.xlsx.writeBuffer());
  const path='xl/tables/table1.xml';
  const tableXml=await zip.file(path).async('string');
  zip.file(path,tableXml.replace(/(<tableColumn [^>]*name="금액"[^>]*)\/>/,
    '$1><calculatedColumnFormula>B2*2</calculatedColumnFormula></tableColumn>'));
  tableBytes.push(...await zip.generateAsync({type:'uint8array'}));
 }
 const input=join(temp,'input.json');
 await writeFile(input,JSON.stringify({
   gestureBytes,tableBytes,bytes:Array.from(bytes),name:process.argv[2]?basename(process.argv[2]):'regression.xlsx',
   expected:scenario.expected??[],baseline,syntheticFixture:!process.argv[2],distantRows:!!process.env.OFFICER_DISTANT_ROW_CHECK,
   floatMatrix:process.env.OFFICER_DISTANT_ROW_CHECK==='float',suite,tableOnly,namesOnly:process.env.OFFICER_NAMES_CHECK==='1',
   dataOnly:process.env.OFFICER_DATA_CHECK==='1',formulaOnly:process.env.OFFICER_FORMULA_CHECK==='1',
   drawingOnly:process.env.OFFICER_DRAWING_CHECK==='1',pointerOnly:process.env.OFFICER_POINTER_CHECK==='1',
   headerOnly:process.env.OFFICER_HEADER_CHECK==='1',
 }));
 const child=spawn('swift',[join(root,'scripts/test-spreadsheet-engine-webkit.swift'),`http://127.0.0.1:${server.address().port}/?defer-document`,input,...(process.argv[3]?[resolve(process.argv[3])]:[])],{stdio:'inherit'});
 const timer=setTimeout(()=>child.kill('SIGTERM'),150000);
 try{await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error(`Spreadsheet engine check failed (${code})`)));});}
 finally{clearTimeout(timer);}
 if(process.argv[2]&&!Buffer.from(await readFile(resolve(process.argv[2]))).equals(Buffer.from(bytes)))throw new Error('Input workbook changed');
}finally{
 if(server)await new Promise(resolve=>server.close(resolve));
 await rm(temp,{recursive:true,force:true});
}

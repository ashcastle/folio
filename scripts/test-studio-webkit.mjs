// Run after npm run build:frontend. Serve only the compiled app and the pinned packs on
// loopback. Nothing opens in the foreground or touches the user's documents.
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname,resolve,sep} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {officeWorkflows} from './office-workflows.mjs';
import {inspections,monitorCommands} from './studio-inspections.mjs';
import {exerciseObjects} from './studio-object-tests.mjs';
import {exerciseEditing} from './studio-edit-tests.mjs';
import {studioWorkflows} from './studio-workflows.mjs';
import {checkExports} from './studio-format-tests.mjs';
import {checkPresets} from './studio-preset-tests.mjs';
import {webEngine,unpackStudio} from './studio-pack.mjs';

if(process.platform!=='darwin')throw Error('macOS WebKit is required');
const dist=resolve('dist'),packs=resolve(process.env.STUDIO_ENGINE_DIR||'vendor/studio');
const office=process.argv.includes('--office');
const workflow=office||process.argv.includes('--flows');
let pdf;
const cliPdf=process.argv.includes('--cli-pdf');
if(cliPdf){
  const i=process.argv.indexOf('--binary');
  if(!office||i<0||!process.argv[i+1])throw Error('--cli-pdf requires --office --binary <officer>');
  const {renderMarkedFixture}=await import('./cli-pdf-fixtures.mjs');
  pdf=await renderMarkedFixture(process.argv[i+1]);
}
const fixtureImage=()=>readFile(new URL('../src-tauri/icons/128x128.png',import.meta.url));
async function samplePdf(revision=0){
  const {PDFDocument,rgb}=await import('pdf-lib'),{default:fontkit}=await import('@pdf-lib/fontkit');
  const doc=await PDFDocument.create();doc.registerFontkit(fontkit);
  const font=await doc.embedFont(await readFile(resolve('public/pdfjs/fonts/FolioSans-Regular.ttf')),{subset:true});
  if(revision===3){
    // Prepare fields on two different pages, as in PDF #10690.
    const form=doc.getForm();
    for(const name of ['first','second']){
      // A short page next to the last page can never fully leave the viewport.
      if(name==='second')doc.addPage([300,400]);
      const page=doc.addPage([300,400]);
      page.drawText(name==='first'?'첫 번째 확인란':'두 번째 확인란',{x:63,y:292,font,size:12});
      form.createCheckBox(name).addToPage(page,{x:40,y:290,width:14,height:14,borderWidth:1});
    }
    return doc.save();
  }
  for(let index=1;index<=3;index++){
    const page=doc.addPage([595,842]);
    if(revision===2&&index===1)page.drawImage(await doc.embedPng(await fixtureImage()),{x:110,y:360,width:208,height:208});
    page.drawText('한글 문서 검토 '+index+'쪽',{font,size:23,x:60,y:721,color:rgb(.04,.18,.36)});
    page.drawText(index===2&&revision?'수정 후 금액 135,000원':'수정 전 금액 125,000원',{font,size:15,x:60,y:658});
    page.drawText('닭 값과 꽃잎, 읽기 좋은 글꼴 2026',{font,size:15,x:60,y:620});
  }
  return doc.save();
}
const options={materialPreview:process.argv.includes('--material-preview'),pdfNote:process.argv.includes('--pdf-note'),fontSample:process.argv.includes('--font-sample'),paintSmall:process.argv.includes('--paint-small'),paintCancel:process.argv.includes('--paint-cancel'),paintCancelButton:process.argv.includes('--paint-cancel-button'),paintMenus:process.argv.includes('--paint-menus'),paintSearch:process.argv.includes('--paint-search'),paintReference:process.argv.includes('--paint-reference'),cutout:process.argv.includes('--cutout'),languagePaint:process.argv.includes('--language-paint'),paintBake:process.argv.includes('--paint-bake'),photoActions:process.argv.includes('--photo-actions'),photoKorean:process.argv.includes('--photo-korean'),preferences:process.argv.includes('--preferences'),siblingRetry:process.argv.includes('--sibling-retry'),siblingDelivery:process.argv.includes('--sibling-delivery'),siblingDecisions:process.argv.includes('--sibling-decisions'),siblingTabs:process.argv.includes('--sibling-tabs'),internalTransfer:process.argv.includes('--internal-transfer'),documentsOnly:process.argv.includes('--documents-only'),mixedClose:process.argv.includes('--mixed-close'),transitionGuard:process.argv.includes('--transition-guard'),batch:process.argv.includes('--batch'),languages:process.argv.includes('--languages'),details:process.argv.includes('--english-details'),intro:process.argv.includes('--intro'),english:process.argv.includes('--english'),stagedGrid:process.argv.includes('--staged-grid'),handoff:process.argv.includes('--handoff'),firstFrame:process.argv.includes('--first-frame'),cliPdf,checkpointKeys:process.argv.includes('--checkpoint-keys'),pdfForm:process.argv.includes('--pdf-form'),relaunch:process.argv.includes('--relaunch'),formats:process.argv.includes('--formats'),presets:process.argv.includes('--presets'),dismiss:process.argv.includes('--dismiss'),pdfGestures:process.argv.includes('--pdf-gestures'),coverage:!!process.env.STUDIO_COVERAGE,editCases:process.argv.includes('--editing'),cases:process.argv.includes('--cases')||process.argv.includes('--editing'),newTabs:process.argv.includes('--new-tabs'),upstream:process.argv.includes('--upstream'),chartLanguage:process.argv.includes('--chart-language'),liquify:process.argv.includes('--liquify'),input:process.argv.includes('--input'),paint:process.argv.includes('--paint'),draw:process.argv.includes('--draw'),display:process.argv.includes('--display'),cadDisplay:process.argv.includes('--cad-display'),switchTabs:process.argv.includes('--switch-tabs'),chrome:process.argv.includes('--chrome'),search:process.argv.includes('--search'),formula:process.argv.includes('--formula'),decomposed:process.argv.includes('--decomposed'),legacyGzip:process.argv.includes('--no-streams'),tabs:process.argv.includes('--tabs'),trace:process.argv.includes('--trace'),transfer:process.argv.includes('--transfer'),placedReopen:process.argv.includes('--placed-reopen'),productivity:process.argv.includes('--productivity'),cad:process.argv.includes('--cad-bench'),artifacts:!!process.env.STUDIO_ARTIFACTS,bench:process.argv.includes('--bench'),catalog:!!process.env.STUDIO_CATALOG,palette:process.argv.includes('--palette'),strictPalette:process.argv.includes('--strict-palette'),large:process.argv.includes('--large'),only:process.env.STUDIO_TOOLS?.trim().split(/\s+/).filter(Boolean)||[],native:process.argv.includes('--native'),screens:!!process.env.STUDIO_SNAPSHOTS,film:!!process.env.STUDIO_FILM};
if(process.argv.includes('--fresh-launch')){
  if(!workflow||office||!options.native||options.only.length!==1||
    process.argv.slice(2).some(arg=>!['--flows','--native','--fresh-launch','--relaunch'].includes(arg))){
    throw Error('Use --flows --native --fresh-launch with one STUDIO_TOOLS editor');
  }
  options.relaunch=options.freshLaunch=true;
}
if(options.languagePaint&&(!options.native||!options.languages||!workflow||office||!options.screens||
  options.only.length!==1||!['deck','fig','word','film','grid'].includes(options.only[0])||process.argv.includes('--compact'))){
  throw Error('Use --flows --native --languages --language-paint with one supported tool and STUDIO_SNAPSHOTS');
}
if(options.materialPreview&&(!workflow||office||!options.native||!options.coverage||!options.screens||
    options.only.join(' ')!=='material'||options.fontSample||process.argv.includes('--compact'))){
  throw Error('Use --flows --native --material-preview with STUDIO_TOOLS=material, STUDIO_SNAPSHOTS and STUDIO_COVERAGE');
}
if(options.pdfNote&&(!options.fontSample||options.only?.length!==1||options.only[0]!=='pdf')){
  throw Error('Use --pdf-note with --font-sample and STUDIO_TOOLS=pdf');
}
if(options.fontSample&&(!workflow||office||!options.native||!options.coverage||options.only?.length!==1||!process.env.STUDIO_SNAPSHOTS)){
  throw Error('Use --flows --native --font-sample with one STUDIO_TOOLS editor, STUDIO_SNAPSHOTS and STUDIO_COVERAGE');
}
if(options.paintBake&&(!workflow||office||!options.native||!options.coverage||!options.screens
    ||options.only.join(' ')!=='texture'||options.paintReference&&options.paintCancel)){
  throw Error('Use --flows --native --paint-bake with STUDIO_TOOLS=texture, STUDIO_SNAPSHOTS and STUDIO_COVERAGE');
}
if(options.internalTransfer&&(!workflow||office||!options.native||options.only.length!==1||!['fig','cad','light'].includes(options.only[0]))){
  throw Error('Use --flows --native --internal-transfer with STUDIO_TOOLS=fig, light or cad');
}
// Reference files stay local. Only known, versioned samples are served by
// the test server. The two third-party fixtures are never bundled with Folio.
let reference;
if(process.argv.includes('--cli-report')){
  const type=options.only[0],index=process.argv.indexOf('--binary');
  if(!office||options.only.length!==1||!['docx','pptx'].includes(type)||index<0||!process.argv[index+1]||
    process.argv.includes('--reference')||cliPdf)throw Error('Use --office --cli-report --binary <folio> with docx or pptx');
  const root=await mkdtemp(resolve(tmpdir(),'folio-brief-'));
  try{
    const input={
      output:'report.'+type,title:'채널별 매출 결산',period:'2026년 11월',unit:'만 원',source:'가상 자료',
      labels:['채널','목표','실적'],comment:'정산 확인',
      rows:[{label:'자사몰',target:500,actual:520},{label:'납품',target:300,actual:310}],
      actions:[{task:'대조',owner:'정산팀',due:'3일'}]
    };
    const result=JSON.parse(execFileSync(resolve(process.argv[index+1]),['call','officer_brief','-','--root',root],
      {input:JSON.stringify(input),encoding:'utf8',timeout:90000}));
    if(!result.ok)throw Error('Cannot create the synthetic sales report');
    reference=await readFile(resolve(root,input.output));
    options.reference='report';
  }finally{await rm(root,{force:true,recursive:true});}
}else if(process.argv.includes('--reference')){
  const selected=options.only[0];
  if(!office||options.only.length!==1||!['docx','pptx','hwpx'].includes(selected))throw Error('Use --office with one reference format');
  const builtin=selected==='docx'?'document-layout-reference.docx':'presentation-independent-reference.pptx';
  if(selected==='hwpx'&&!process.env.FOLIO_HWPX_FIXTURE)throw Error('Set FOLIO_HWPX_FIXTURE as described in docs/verification.en.md');
  reference=await readFile(selected==='hwpx'?process.env.FOLIO_HWPX_FIXTURE:new URL('../tests/fixtures/'+builtin,import.meta.url));
  if(selected==='hwpx'){
    const hash=createHash('sha256').update(reference).digest('hex');
    options.reference=({
      '3f35185806f29af903a31731ed03f9f102eef747d4225ca13ac3094296d53fe6':'table',
      '566d00f8fba8f2e65580cc87c4217fd0cb33ec1afa615f56499b00eafcef985a':'picture'
    })[hash];
    if(!options.reference)throw Error('Unrecognized HWPX reference fixture');
  }else options.reference=selected;
}
const content={'.wasm':'application/wasm','.mjs':'text/javascript','.woff2':'font/woff2','.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.ttf':'font/ttf','.png':'image/png','.json':'application/json'};
// Hold a single spreadsheet response while the old editor is still on
// screen. Only the isolated regression server simulates a failed startup.
const firstSheet=options.transitionGuard?Promise.withResolvers():undefined;
let heldSheet=false;
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    if(firstSheet&&path==='/release-first-sheet'){
      firstSheet.resolve();
      res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;
    }
    if(firstSheet&&!heldSheet&&path==='/spreadsheet/index.html'){
      heldSheet=true;
      const timer=setTimeout(firstSheet.resolve,12000);
      try{await firstSheet.promise;}finally{clearTimeout(timer);}
      res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});res.end('<!doctype html>');return;
    }
    if(options.fontSample&&(path==='/font-proof/pdf.mjs'||path==='/font-proof/pdf.worker.mjs')){
      const name=path.endsWith('worker.mjs')?'pdf.worker.mjs':'pdf.mjs';
      res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});
      res.end(await readFile(resolve('node_modules/pdfjs-dist/legacy/build',name)));
      return;
    }
    if(reference&&path==='/reference'){
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});res.end(reference);return;
    }
    if(options.upstream&&path==='/style.docx'){
      const {wordStyleFixture}=await import('./office-style-fixture.mjs');
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});res.end(wordStyleFixture());return;
    }
    if(options.upstream&&path==='/metadata.xlsx'){
      const {metadataWorkbook}=await import('../spreadsheet/src/test-support/round-trip-metadata.ts');
      const bytes=await metadataWorkbook();
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);return;
    }
    if(options.upstream&&path==='/query.xlsx'){
      const {queryTableFixture}=await import('../spreadsheet/src/test-support/query-table.ts');
      const xlsx=await queryTableFixture();
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});res.end(xlsx);return;
    }
    if(workflow&&options.upstream&&['/picture.pdf','/picture.png','/fields.pdf'].includes(path)){
      const png=path.endsWith('.png');
      res.writeHead(200,{'Content-Type':png?'image/png':'application/pdf','Cache-Control':'no-store'});
      res.end(png?await fixtureImage():await samplePdf(path==='/fields.pdf'?3:2));return;
    }
    if(workflow&&['/fixture.pdf','/revision.pdf'].includes(path)){
      const bytes=path==='/fixture.pdf'?(pdf??=await samplePdf()):await samplePdf(1);
      res.writeHead(200,{'Content-Type':'application/pdf','Cache-Control':'no-store'});res.end(bytes);return;
    }
    if(path==='/fixture.mp4'&&workflow&&options.film){
      const clip=await readFile(process.env.STUDIO_FILM);
      res.writeHead(200,{'Content-Type':'video/mp4','Cache-Control':'no-store'});res.end(clip);return;
    }
    const request=/^\/vendor\/studio\/([a-z]+)\.gz$/.exec(path);
    if(request){
      const id=request[1],pack=resolve(packs,id+'.ofw');
      const bytes=options.legacyGzip?await webEngine(id,1,{folder:packs}):unpackStudio(await readFile(pack));
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});
      res.end(bytes);return;
    }
    const file=resolve(dist,path==='/'?'index.html':'.'+path);
    if(!file.startsWith(dist+sep))throw Error('invalid path');
    const data=await readFile(file);
    res.writeHead(200,{'Content-Type':content[extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
    if(options.legacyGzip&&path.endsWith('.js')){
      res.write('globalThis.DecompressionStream=undefined;WebAssembly.compileStreaming=undefined;\n');
    }
    if(options.trace&&path==='/studio/frame.js'){
      res.write("window.addEventListener('keydown',e=>parent.postMessage({studioEvent:[e.code,e.keyCode,e.isTrusted,e.isComposing,e.repeat,e.target.tagName]},'*'),true);\n");
    }
    res.end(data);
  }catch{res.writeHead(404);res.end();}
});
async function exercise(){
  const q=s=>document.querySelector(s);
  const wait=async(test,what)=>{
    for(let i=0;i<550;i++){
      if(q('#studio-progress.failed'))throw Error(q('#studio-progress').innerText);
      if(test())return;
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error(what);
  };
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  await wait(()=>q('[data-studio]'),'launcher');
  const buttons=[...document.querySelectorAll('[data-studio]')],log=[];
  check(buttons.length===17,'editor count');
  check(!performance.getEntriesByType('resource').some(e=>e.name.includes('/studio/')),'unexpected startup load');
  const saved=[];
  HTMLAnchorElement.prototype.click=function(){
    if(this.download&&this.href.startsWith('blob:'))fetch(this.href).then(r=>r.arrayBuffer()).then(bytes=>saved.push([this.download,bytes]));
  };
  for(const b of buttons){
    const id=b.dataset.studio;
    b.click();
    await wait(()=>q('#studio-progress')?.hidden,id+' init');
    const frame=q('#studio iframe');
    check(frame.title&&frame.getAttribute('sandbox')==='allow-scripts'&&!frame.contentDocument,id+' isolation');
    if(id==='photo'){
      const sample=document.createElement('canvas');
      sample.width=80;sample.height=40;
      sample.getContext('2d').fillRect(0,0,55,20);
      const file=new File([await new Promise(r=>sample.toBlob(r))],'check.png',{type:'image/png'});
      const input=q('#studio-input'),transfer=new DataTransfer();transfer.items.add(file);
      input.files=transfer.files;input.dispatchEvent(new Event('change'));
      await wait(()=>q('#studio-filename').textContent==='check.png','photo import');
      await wait(()=>!q('#studio-save').disabled,'photo ready');
      q('#studio-save').click();await wait(()=>saved.length,'photo project download');
      const [project,archive]=saved[0];
      check(/\.pcraft$/i.test(project)&&new DataView(archive).getUint32(0,true)===0x04034b50&&
        new TextDecoder().decode(archive.slice(0,256)).includes('manifest.json'),'PCraft project');
      await wait(()=>!q('#studio-send').disabled,'export ready');
      q('#studio-send').click();
      await wait(()=>q('#studio-delivery[open] #studio-format'),'export options');
      const format=q('#studio-format');
      format.value='psd';format.dispatchEvent(new Event('change',{bubbles:true}));
      q('#studio-delivery .studio-form-actions button:last-child').click();
      await wait(()=>saved.length>1&&!q('#studio-save').disabled,'PSD download');
      check(/\.psd$/i.test(saved[1][0])&&new TextDecoder().decode(saved[1][1].slice(0,4))==='8BPS','PSD signature');
      q('#studio-close-window').click();
      check(q('#studio-confirm')?.open,'unsaved guard');
      q('#studio-confirm [value=stay]').click();await wait(()=>!q('#studio-confirm')?.open,'keep editing');
      check(frame.isConnected,'guard removed editor');
    }
    q('#studio-close-window').click();
    if(q('#studio-confirm')?.open)q('#studio-confirm [value=leave]').click();
    await wait(()=>!q('#studio'),id+' close');
    check(!frame.isConnected,id+' retained frame');log.push(id);
  }
  return log.join(', ');
}
const zipSource=workflow?(await readFile(resolve('node_modules/fflate/umd/index.js'),'utf8'))+'\n':'';
// Check saved page geometry and image placement with an independent PDF reader.
const checkPdf=(options.editCases||options.upstream||options.siblingDelivery&&options.only.includes('pdf'))&&(!options.only.length||options.only.includes('pdf')||options.only.includes('design'));
const pdfSource=checkPdf?(await readFile(resolve('node_modules/pdf-lib/dist/pdf-lib.min.js'),'utf8'))+'\n':'';
const code=workflow?zipSource+pdfSource+'return await ('+(office?officeWorkflows:studioWorkflows).toString()+')('+JSON.stringify(options)+(options.presets||options.formats?','+(options.presets?checkPresets.toString():'undefined')+(options.formats?','+checkExports.toString():''):'')+')':'return await ('+exercise.toString()+')()';
// No diagnostics in the product. Compare the original frame queue and
// immediate call with identical WebAssembly, command metadata and geometry.
// Test-only clipboard fixture. No read or write of the Mac's pasteboard.
function inputProbe(){
  if (self===top) return;
  addEventListener('message',e=>{
    if(e.source!==parent||!e.data?.probePaste)return;
    const data=new DataTransfer();
    data.setData('text/plain',e.data.probePaste);
    const target=document.activeElement;
    target.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
    parent.postMessage({probeReply:target.tagName},'*');
  });
}
// Only the standalone WebKit test runner injects this probe. The app never
// exposes a command bridge through postMessage.
function upstreamProbe(){
  if(self===top)return;
  let styleText='';
  let channelKey;
  addEventListener('keydown',e=>{
    if(e.code==='Backquote'||e.key===String.fromCharCode(96)){
      channelKey={code:e.code,key:e.key,ctrl:e.ctrlKey,cmd:e.metaKey};
    }
  },true);
  addEventListener('message',async event=>{
    const id=event.data?.upstreamCheck;
    if(event.source!==parent||!['film','cad','deck','grid','word','pdf','fig','photo'].includes(id))return;
    const result={};
    try{
      if(event.data.chartLanguage&&['grid','word','deck'].includes(id)){
        const run=(name,p={})=>OfficerEngine.officerCall('run',name,JSON.stringify(p));
        const ext={word:'docx',deck:'pptx',grid:'xlsx'}[id];
        if(id==='deck')run('slide.new',{layout:'blank'});
        if(id==='grid'){
          run('range.setValues',{range:'A1',values:[['분기','사용자 계열'],['A',10],['B',20]]});
          const {chart}=run('insert.chart',{range:'A1:B3',type:'column',at:'D5'});
          run('chart.addElement',{chart,element:'title',on:false});
          run('chart.addElement',{chart,element:'title',on:true});
          run('chart.addElement',{chart,element:'axisTitles',on:true});
        }else{
          run('insert.chart',{type:'column'});
          if(id==='word')run('chart.title');
        }
        result.original=OfficerEngine.officerExport(ext);
        OfficerEngine.officerSetLanguage(!event.data.english);
        result.switched=OfficerEngine.officerExport(ext);
      }else if(id==='photo'){
        // Isolated, nonpersistent WebKit instance. No application settings
        // are copied in or written to the user's preferences.
        const run=(cmd,args={})=>OfficerEngine.officerCall('run',cmd,JSON.stringify(args));
        if(event.data.mode){
          if(!['rgb','lab','cmyk','grayscale'].includes(event.data.mode))throw Error('test mode');
          run('image.mode.'+event.data.mode);
          if(event.data.mode==='grayscale')run('channel.new',{name:'회색조',fill:'black'});
          run('channel.target.slot3');
        }
        if(typeof event.data.legacy==='boolean')run('prefs.set',{path:'useLegacyChannelShortcuts',value:event.data.legacy});
        if(event.data.focus)document.querySelector('canvas').focus();
        result.target=run('channel.list').target.kind;
        result.pressed=channelKey;
        result.os=navigator.platform;
        channelKey=undefined;
        result.focus=document.activeElement?.tagName;
      }else if(id==='fig'){
        const run=(cmd,params={})=>OfficerEngine.officerCall('run',cmd,JSON.stringify(params));
        const state=()=>OfficerEngine.officerCall('state','','{}');
        if(event.data.start){
          const stub={writeText:async text=>{styleText=text},readText:async()=>styleText};
          Object.defineProperty(navigator,'clipboard',{value:stub,configurable:true});
          if(navigator.clipboard!==stub)throw Error('test clipboard unavailable');
          result.target=state().workspace.id;
          run('file.new',{name:'색상 원본'});
          run('style.create',{type:'paint',name:'여름 바다',value:[{type:'solid',color:'#137DA8'}]});
        }
        if(event.data.paste){
          const data=new DataTransfer();
          data.setData('text/plain',styleText);
          const target=document.activeElement||document.querySelector('canvas');
          result.focused=document.hasFocus();result.active=target.tagName;
          const ev=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data});
          result.hasStyle=ev.clipboardData?.getData('text')===styleText;
          target.dispatchEvent(ev);
          result.handled=ev.defaultPrevented;
          await new Promise(resolve=>setTimeout(resolve,1150));
        }
        result.copied=styleText.startsWith('figcraft://clipboard/style\n')&&styleText.includes('여름 바다');
        result.work=state().workspace;
        result.styles=run('style.list',{type:'paint'});
      }else if(id==='pdf'){
        const run=cmd=>OfficerEngine.officerCall('run',cmd,'{}');
        const state=()=>OfficerEngine.officerCall('state','','{}');
        const enabled=()=>OfficerEngine.officerCall('commands','','{}').find(c=>c.id==='edit.pasteImage')?.enabled;
        result.before=state().revision;
        if(event.data.wheel){
          const viewport=OfficerEngine.officerCall('state','view','{}').viewport;
          const canvas=document.querySelector('canvas');
          const [x,y,w,h]=viewport||[0,0,canvas.clientWidth,canvas.clientHeight];
          const at={bubbles:true,cancelable:true,clientX:x+w*.5,clientY:y+h*.5};
          canvas.dispatchEvent(new PointerEvent('pointermove',{...at,pointerType:'mouse',pointerId:1}));
          for(let k=0;k<8;k++){
            canvas.dispatchEvent(new WheelEvent('wheel',{...at,deltaY:event.data.wheel,deltaMode:0}));
            await new Promise(resolve=>setTimeout(resolve,57));
          }
          await new Promise(resolve=>setTimeout(resolve,690));
        }
        if(event.data.picture){
          const data=new DataTransfer();
          data.items.add(new File([event.data.picture],'그림.png',{type:'image/png'}));
          const e=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data});
          document.activeElement.dispatchEvent(e);
          result.accepted=e.defaultPrevented;
          for(let i=0;i<120&&state().revision===result.before;i++)await new Promise(ok=>setTimeout(ok,25));
        }else if(event.data.clip){
          // Override the platform clipboard for the lifetime of the test page.
          // Never read or replace an existing item on the user's Mac.
          const stub={write:async()=>{},writeText:async()=>{}};
          Object.defineProperty(navigator,'clipboard',{value:stub,configurable:true});
          if(navigator.clipboard!==stub)throw Error('isolated clipboard unavailable');
          const copy=OfficerEngine.officerCall('commands','','{}').find(c=>c.id==='edit.copy');
          result.copyable=copy?.enabled;
          if(copy?.enabled)run('edit.copy');
          result.copied=enabled()===true;
          if(result.copied)run('edit.pasteImage');
        }else if(event.data.action)run(event.data.action);
        result.after=state().revision;
        result.dirty=state().dirty;
        result.pages=state().pages;
        if(event.data.view)Object.assign(result,OfficerEngine.officerCall('state','view','{}'));
      }else if(id==='word'){
        // Word #10537: a refused edit must not silently replace the comment
        // with the first 10,000 paragraphs of the attempted replacement.
        const run=(name,p={})=>OfficerEngine.officerCall('run',name,JSON.stringify(p));
        if(event.data.wordStyle){
          const saved=[];
          let bytes=event.data.wordStyle;
          for(let i=1;i<=2;i++){
            OfficerEngine.officerOpen('서식'+i+'.docx',bytes,false);
            bytes=OfficerEngine.officerExport('docx');
            saved.push([bytes,new TextDecoder().decode(OfficerEngine.officerExport('txt'))]);
          }
          parent.postMessage({upstreamResult:{saved}},'*');return;
        }
        run('text.insert',{text:'기안서'});
        const note=run('review.newComment',{text:'기존 메모'});
        const text=()=>run('review.comments').find(x=>x.id===note.id)?.text;
        result.before=text();
        try{run('review.editComment',{id:note.id,text:'x\n'.repeat(10000)+'끝'});}catch(e){result.limit=String(e);}
        result.unchanged=text()===result.before;
        run('review.editComment',{id:note.id,text:'작업\r\n확인'});
        result.edited=text();run('edit.undo');result.undo=text()===result.before;
        run('review.editComment',{id:note.id,text:'한글'+String.fromCharCode(11)+'메모'});
        const docx=OfficerEngine.officerExport('docx');
        OfficerEngine.officerOpen('검토.docx',docx,false);
        result.reopened=run('review.comments').map(comment=>comment.text);
      }else if(id==='deck'){
        const run=(name,p={})=>OfficerEngine.officerCall('run',name,JSON.stringify(p));
        if(!event.data.shape){
          run('slide.new',{layout:'blank'});
          result.shape=run('shape.insert',{preset:'rect',rect:[300,180,190,126]}).id;
          run('edit.select',{ids:[result.shape]});
        }else result.shape=event.data.shape;
        if(event.data.history)run(event.data.history);
        if(event.data.typing==='copy'){
          // Empty text on a shape must replace old clipboard text with a marker.
          let payload='이전 클립보드 내용';
          const stub={
            writeText:async text=>{payload=text},
            write:async items=>{for(const i of items)if(i.types.includes('text/plain'))payload=await(await i.getType('text/plain')).text()},
            readText:async()=>payload,
          };
          Object.defineProperty(navigator,'clipboard',{value:stub,configurable:true});
          if(navigator.clipboard!==stub)throw Error('missing test clipboard');
          const node=run('shape.insert',{preset:'ellipse',rect:[35,390,90,64]});
          run('edit.select',{ids:[node.id]});
          const read=()=>run('slide.inspect').shapes;
          const initial=read();
          await new Promise(ok=>setTimeout(ok,420));
          const trigger=kind=>{
            const data=new DataTransfer();
            if(kind==='paste')data.setData('text/plain',payload);
            const event=new ClipboardEvent(kind,{clipboardData:data,bubbles:true,cancelable:true});
            (document.activeElement||document.querySelector('canvas')).dispatchEvent(event);
            if(kind==='copy'&&data.getData('text/plain'))payload=data.getData('text/plain');
            return event.defaultPrevented;
          };
          result.copyEvent=trigger('copy');
          await new Promise(ok=>setTimeout(ok,600));
          result.marker=payload.startsWith('\u2060')&&!payload.includes('이전 클립보드 내용');
          result.copied=initial.find(o=>o.id===node.id);
          result.pasteEvent=trigger('paste');
          await new Promise(ok=>setTimeout(ok,600));
          const changed=read();
          result.before=initial.length;result.after=changed.length;
          result.pasted=changed.find(o=>!initial.some(a=>a.id===o.id))||null;
          result.noStale=!JSON.stringify(changed).includes('이전 클립보드 내용');
          run('edit.undo');
          result.undone=JSON.stringify(read())===JSON.stringify(initial);
          run('edit.redo');
          result.redone=JSON.stringify(read())===JSON.stringify(changed);
          payload='다른 앱에서 복사한 글';
          trigger('paste');
          await new Promise(ok=>setTimeout(ok,450));
          const external=read().filter(o=>!changed.some(a=>a.id===o.id));
          result.external=external.map(o=>o.text);
          parent.postMessage({upstreamResult:result},'*');return;
        }
        if(event.data.typing==='start'){
          run('text.edit',{id:result.shape});
          run('text.insert',{text:'한글 파일'});
        }
        if(event.data.typing)result.text=run('text.get',{id:result.shape}).text;
        result.bounds=run('shape.inspect',{id:result.shape}).box;
      }else if(id==='grid'){
        // GridCraft #5757/#5853. Moving part of a legacy CSE array or
        // pasting over only one cell can lose data after serialization.
        const run=(name,p={})=>OfficerEngine.officerCall('run',name,JSON.stringify(p));
        if(event.data.afterEnter){
          parent.postMessage({upstreamResult:run('sheet.read',{range:'B1:B2'}).values},'*');return;
        }
        if(event.data.fillAtDestination){
          run('file.new');
          run('range.setValues',{range:'M4:N6',values:[['수량','단가'],[4,750],[5,900]]});
          run('range.fill',{range:'O5:O6',input:'=M5*N5'});
          run('cell.set',{cell:'P5',input:'=SUM(O5:O6)'});
          const read=(r,formulas)=>run('sheet.read',{range:'O'+r+':O'+(r+1),formulas}).values.flat();
          const snapshot=r=>[...read(r,true),...read(r,false),run('sheet.read',{range:'P5'}).values[0][0]];
          const first=snapshot(5), original=OfficerEngine.officerExport('xlsx');
          OfficerEngine.officerOpen('채우기.xlsx',original,false);
          const reopened=snapshot(5);
          run('range.move',{range:'M4:O6',to:'M8'});
          run('cell.set',{cell:'N10',input:'1000'});
          const changed=snapshot(9), edited=OfficerEngine.officerExport('xlsx');
          OfficerEngine.officerOpen('이동한 수식.xlsx',edited,false);
          const moved=snapshot(9);
          parent.postMessage({upstreamResult:{first,original,reopened,changed,edited,moved}},'*');return;
        }
        if(event.data.namedAreas){
          // Grid #1499. A repeated name can share all 2,106 precedents.
          // An additional reference switches the caller to dynamic recalc.
          run('file.new');
          run('range.setValues',{range:'C1:C2107',values:Array.from({length:2107},()=>[1])});
          const sheet=run('sheet.read',{range:'C1'}).sheet;
          if(sheet!=='시트1')throw Error('New sheet caption '+sheet);
          const define=(name,refersTo)=>run('formulas.defineName',{name,refersTo});
          const blocks=['first','second','third','fourth','fifth','sixth'].map(w=>w+'_sixth');
          blocks.forEach((name,i)=>define(name,'('+Array.from({length:351},(_,r)=>
            sheet+'!$C$'+(1+i*351+r)).join(',')+')'));
          const sum=blocks.map(name=>'SUM('+name+')').join('+');
          define('all_of_them',sum);
          define('sixths_and_one_again',sum+'+SUM(first_sixth)');
          define('sixths','LAMBDA(given,'+sum+'+given)');
          define('calls_sixths','sixths('+sheet+'!$C$1)');
          define('one_too_many',sum+'+'+sheet+'!$C$2107');
          const cells=['=calls_sixths','=sixths(C1)','=all_of_them','=one_too_many','=sixths_and_one_again','=all_of_them+all_of_them'];
          cells.forEach((input,i)=>run('cell.set',{cell:'A'+(i+1),input}));
          const values=()=>run('sheet.read',{range:'A1:A6'}).values.flat();
          const before=values();
          run('cell.set',{cell:'C5',input:'2'});
          run('cell.set',{cell:'C2107',input:'3'});
          const after=values();
          const bytes=OfficerEngine.officerExport('xlsx');
          OfficerEngine.officerOpen('이름 수식.xlsx',bytes,false);
          const reopened=values();
          parent.postMessage({upstreamResult:{before,after,reopened}},'*');return;
        }
        if(event.data.metadata){
          const saved=[];
          let data=event.data.metadata;
          for(let i=1;i<=2;i++){
            OfficerEngine.officerOpen('지출 '+i+'.xlsx',data,false);
            run('cell.set',{cell:'J14',input:'조정 '+i});
            data=OfficerEngine.officerExport('xlsx');
            saved.push(data);
          }
          parent.postMessage({upstreamResult:{saved}},'*');return;
        }
        if(event.data.linkedTable){
          const swatch=document.createElement('canvas');swatch.width=4;swatch.height=2;
          swatch.getContext('2d').fillRect(0,0,4,2);
          const picture=alt=>run('insert.picture',{placement:'cell',at:'B2',alt,
            base64:swatch.toDataURL('image/png').split(',')[1]});
          const pictures=[];
          for(const replace of [false,true]){
            run('file.new');picture('처음');run('cell.set',{cell:'D2',input:'대상 유지'});
            run('edit.cut',{range:'B2'});
            if(replace)picture('수정본');
            let moved=true;
            try{run('edit.paste',{at:'D2'});}catch{moved=false;}
            pictures.push([moved,run('cell.get',{cell:'D2'}).value,OfficerEngine.officerExport('xlsx')]);
          }
          const tables=[];
          OfficerEngine.officerOpen('재고.xlsx',event.data.linkedTable,false);
          for(const [action,cols] of [['home.insertColumns','B:B'],['home.deleteColumns','C:C']]){
            run(action,{cols});const xlsx=OfficerEngine.officerExport('xlsx');tables.push(xlsx);
            OfficerEngine.officerOpen('재고'+tables.length+'.xlsx',xlsx,false);
          }
          tables.push(OfficerEngine.officerExport('xlsx'));run('file.new');
          parent.postMessage({upstreamResult:{pictures,tables}},'*');return;
        }
        if(event.data.roundTrip){
          OfficerEngine.officerOpen('세로 정렬.xlsx',event.data.roundTrip,false);
          const save=()=>OfficerEngine.officerExport('xlsx');
          const heights=[save()];
          for(const [name,range] of [['home.alignTop','A2'],['home.alignMiddle','2:2'],['home.alignBottom','A:A']]){
            run(name,{range});heights.push(save());
          }
          run('home.fontSize',{range:'A2',size:20});heights.push(save());
          parent.postMessage({upstreamResult:{heights}},'*');return;
        }
        if(event.data.settings){
          run('file.new');
          run('range.setValues',{range:'A1:B2',values:[['분류','금액'],['교통',100]]});
          const original=OfficerEngine.officerExport('xlsx');
          run('cell.set',{cell:'B2',input:'200'});run('edit.undo');
          const before=run('history.list'),miss=run('edit.replace',{what:'없는 값',with:'새 값',all:true});
          const after=run('history.list');
          let redone;
          try{run('edit.redo');redone=run('sheet.read',{range:'B2'}).values[0][0];}catch{}
          const same=run('edit.replace',{what:'교통',with:'교통',all:true});
          run('insert.chart',{range:'A1:B2',type:'column'});
          run('chart.set',{style:48});
          run('chart.set',{title:'분류별 금액'});
          const chart=OfficerEngine.officerExport('xlsx');
          parent.postMessage({upstreamResult:{original,chart,before,after,miss,same,redone}},'*');return;
        }
        const read=()=>run('sheet.read',{range:'A1:H3'}).values;
        const init=()=>{
          run('range.setValues',{range:'A1',values:[[10,21],[20,22],[30,23]]});
          run('selection.set',{range:'C1:D3'});
          run('cell.set',{input:'=A1:B3*2',array:true});
          run('range.setValues',{range:'G1',values:[[101,102],[103,104],[105,106]]});
        };
        const attempt=(range,at)=>{
          const before=read();let error;
          run('edit.cut',{range});
          try{run('edit.paste',{at});}catch(e){error=String(e);}
          const after=read();
          return {before,after,error,stable:JSON.stringify(before)===JSON.stringify(after)};
        };
        init();
        result.source=attempt('C1','G1');
        run('file.new');init();
        result.target=attempt('G1','D2');
        run('file.new');init();
        result.child=attempt('D2','G1');
        run('file.new');init();
        result.anchor=attempt('G1','C1');
        run('file.new');init();
        try{run('range.move',{range:'C1:D2',to:'G1',overwrite:true});}catch(e){result.drag=String(e);}
        result.afterDrag=read();
        run('file.new');init();
        run('edit.copy',{range:'G1'});
        run('cell.set',{cell:'H2',input:'321'});
        run('edit.paste',{at:'F2'});
        result.copied=read()[1][5];
        run('cell.set',{cell:'G1',input:'432'});
        try{run('edit.paste',{at:'F1'});}catch{result.cleared=true;}
        result.sourceNow=read()[0];
        run('file.new');init();
        result.whole=attempt('C1:D3','G1');
        run('file.new');init();
        run('edit.copy',{range:'G1'});
        run('file.close',{document:true,force:true});
        run('file.new');
        run('cell.set',{cell:'B1',input:'보존'});
        run('selection.set',{range:'B1'});
        result.closed=run('cell.get',{cell:'B1'}).value;
        document.querySelector('canvas')?.focus();
      }else if(id==='film'){
        const run=(name,p={})=>window.filmcraft.execute(name,p);
        const walk=node=>node.children?node.children.flatMap(walk):[node];
        const media=walk((await run('project.inspect')).root).find(x=>Number.isSafeInteger(x.item)&&/still|image/i.test(x.type));
        if(!media)throw Error('missing clip');
        await run('source.open',{item:media.item,focus:true});
        for(const [key,command,seconds] of [['out','markers.markOut',1],['in','markers.markIn',2],['undo','edit.undo'],['redo','edit.redo'],['early','markers.markOut',0.5],['equal','markers.markIn',0.5]]){
          await run(command,seconds==null?{}:{target:'source',seconds});
          const {markIn,markOut}=await run('source.inspect');
          result[key]=[markIn??null,markOut??null];
        }
      }else{
        const before=await window.cadcraft.uiInspect();
        const [l,t,w,h]=before.canvasRect;
        const sx=innerWidth/before.window[0],sy=innerHeight/before.window[1];
        const step=before.view.height/h;
        const wheel=(dy,inside)=>{
          const x=inside?(l+w/2)*sx:1,y=inside?(t+h/2)*sy:1;
          const el=document.querySelector('canvas');
          el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,shiftKey:true,deltaY:dy}));
        };
        const assess=async()=>{
          await new Promise(done=>setTimeout(done,1050));
          const v=(await window.cadcraft.uiInspect()).view;
          return [v.height/before.view.height,(v.center[0]-before.view.center[0])/step*sx,(before.view.center[1]-v.center[1])/step*sy];
        };
        wheel(16,true);wheel(18,true);
        result.first=await assess();
        wheel(50,false);
        result.outside=await assess();
        wheel(-10,true);wheel(70,false);
        result.toOutside=await assess();
        wheel(43,false);wheel(-14,true);
        result.toInside=await assess();
      }
    }catch(e){result.error=String(e);}
    parent.postMessage({upstreamResult:result},'*');
  });
}
function cadMeasure(){
  if(window===top)return;
  addEventListener('message',async event=>{
    if(event.source!==parent||event.data!=='measure-commands')return;
    try{
      const direct=OfficerEngine.officerCad;
      const steps=[['rectang',{p1:[0,0],p2:[80,50]}],
        ...[[8,8],[72,8],[72,42],[8,42]].map(center=>['circle',{center,radius:2.5}]),
        ['dimlinear',{p1:[0,0],p2:[80,0],at:[40,-10]}],
        ['dimlinear',{p1:[0,0],p2:[0,50],at:[-10,25]}],['zoom.extents',{}]].map(([id,params])=>({id,params}));
      let first;const samples=[[],[]];
      for(const route of [1,0,0,1,1,0,1,0,0,1]){
        direct('new','{"metric":true}');
        await new Promise(r=>requestAnimationFrame(()=>r()));
        let result;
        const api=officerCommands({id:'cad',engine:route?OfficerEngine:{},
          send:(_,reply)=>{result=reply;},mark:()=>{},focus:()=>{}});
        const start=performance.now();
        await api.respond({seq:1,op:'execute',steps});
        const ms=performance.now()-start;
        if(result?.value?.done!==8)throw Error(result?.error||'Unfinished drawing');
        const doc=direct('drawing.inspect','{"entities":true}');
        const data=direct('export','{"format":"dxf"}').data;
        if(doc.entities.length!==7||doc.counts.Circle!==4||!data||data.length<1000)throw Error('Missing drawing elements '+JSON.stringify(doc.counts));
        const proof=JSON.stringify([doc.entities,doc.counts,data.length]);
        first??=proof;
        if(first!==proof)throw Error('Different drawing results');
        samples[route].push(Math.round(ms*100)/100);
      }
      const [a,b]=samples.map(s=>[...s].sort((x,y)=>x-y)[2]);
      parent.postMessage({benchResult:{samples,medians:[a,b],ratio:Math.round(100*a/b)/100,entities:7,dxfBase64Length:JSON.parse(first)[2]}},'*');
    }catch(e){parent.postMessage({benchError:String(e)},'*');}
  });
}
// Simulate a small provisional layout and a busy main thread. A visible
// workbook must not wait for the iframe's next idle resize callback.
function stageGrid(){
  if(self===top){
    addEventListener('DOMContentLoaded',()=>{
      const style=document.createElement('style');
      style.textContent='#spreadsheet-host.sheet-loading iframe{width:155px!important;height:190px!important}';
      document.head.append(style);
    },{once:true});
  }else if(location.pathname.includes('/spreadsheet/')){
    window.requestIdleCallback=fn=>setTimeout(()=>fn({timeRemaining:()=>16,didTimeout:false}),3500);
    window.cancelIdleCallback=clearTimeout;
  }
}
// Install before application code in every document, including opaque-origin
// Studio frames. Only report a signal, never the attempted URL or its payload.
function guardTestWindows(){
  const guarded=new WeakSet();
  let attempts=0;
  const report=()=>{
    ++attempts;
    // Signal the test runner even if this page reloads before the final check.
    window.webkit.messageHandlers.studioTest.postMessage({blockedWindow:true});
  };
  const block=()=>{
    if(self===top)report();
    else top.postMessage('studio:blocked-window','*');
    return null;
  };
  Object.defineProperty(window,'open',{value:block,writable:false,configurable:false});
  // The sandbox or editor may cancel a link before the navigation delegate
  // sees it. Inspect explicit and programmatic clicks, including detached links.
  const blockedLink=a=>{
    if(!a.hasAttribute('href')||a.protocol==='blob:'&&a.hasAttribute('download'))return false;
    if(a.target.toLowerCase()==='_blank')return true;
    if(['blob:','data:','about:'].includes(a.protocol))return false;
    return a.protocol!==location.protocol||a.host!==location.host;
  };
  addEventListener('click',event=>{
    const link=event.composedPath().find(node=>node instanceof HTMLAnchorElement);
    if(link&&blockedLink(link)){event.preventDefault();block();}
  },true);
  const click=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    if(blockedLink(this)){block();return;}
    return click.call(this);
  };
  if(self!==top){
    if(location.pathname==='/studio/frame.html')top.postMessage('studio:window-guard-ready','*');
    return;
  }
  addEventListener('message',event=>{
    if(event.data==='studio:blocked-window')report();
    if(event.data==='studio:window-guard-ready'&&event.source)guarded.add(event.source);
  });
  window.verifyStudioWindows=(...frames)=>{
    if(window.open!==block||frames.some(frame=>!guarded.has(frame.contentWindow)))throw Error('Missing Studio window guard');
    if(attempts)throw Error('Studio attempted an external link or a new window');
  };
}
const swift=String.raw`
import AppKit
import WebKit
let app=NSApplication.shared
app.setActivationPolicy(.prohibited)
let config=WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let seed=#"""
(${guardTestWindows.toString()})();
if(self===top){try{localStorage.setItem("folio.ui.language","${options.english?'en':'ko'}")}catch{}}
${options.stagedGrid?'('+stageGrid.toString()+')();':''}
${options.coverage?'('+monitorCommands.toString()+')('+JSON.stringify(inspections)+','+(options.editCases?exerciseEditing:exerciseObjects).toString()+','+String(options.paintBake||options.fontSample||options.materialPreview)+');':''}
${options.upstream?'('+upstreamProbe.toString()+')();':''}
${options.cad?'('+cadMeasure.toString()+')();':''}
if(self===top && ${options.languages||options.handoff&&options.english?'true':'false'}){
 // A hidden frame can remain paused until shown. Use the same bounded
 // probe after startup and after resuming a parked set of projects.
 window.readStudioLanguage=async(frame,lang)=>{
  const end=performance.now()+5000;
  let result;
  do{
   const channel=new MessageChannel();
   try{
    result=await new Promise(resolve=>{
     const timeout=setTimeout(()=>resolve({error:'timeout'}),1000);
     channel.port1.onmessage=e=>{clearTimeout(timeout);resolve(e.data);};
     frame.contentWindow.postMessage('inspectStudioLanguage','*',[channel.port2]);
    });
   }finally{channel.port1.close();}
   if(result.lang===lang&&result.engine===lang&&result.title===frame.title+(lang==='en'?' workspace':' 작업 영역')){
    const origin=new URL(frame.src).searchParams;
    const english=origin.get('lang')==='en';
    if(origin.get('engine')==='texture'&&origin.has('blank')){
     const base=english?'Material_Practice':'재질_연습';
     if(!result.name?.normalize('NFC').startsWith(base+'.'))throw Error('Wrong starter filename '+result.name+' expected '+base);
    }
    if(result.animation){
     const expected=english?['Scene 1','Layer 1']:['장면 1','레이어 1'];
     if(JSON.stringify(result.animation)!==JSON.stringify(expected)){
      throw Error('Unexpected new animation names '+JSON.stringify(result.animation)+' expected '+JSON.stringify(expected));
     }
    }
    return JSON.stringify([result.name,result.revision,result.dirty,result.animation]);
   }
   await new Promise(resolve=>setTimeout(resolve,80));
  }while(performance.now()<end);
  throw Error(frame.title+' canvas language '+lang+' '+JSON.stringify(result));
 };
}

if(self!==top && ${options.fontSample&&options.only[0]==='light'?'true':'false'} && location.pathname.endsWith('/studio/frame.html')&&new URLSearchParams(location.search).get('engine')==='light'){
 // Exercise the export dialog's writer with fixed synthetic values. The
 // command palette intentionally does not accept arbitrary output paths.
 addEventListener('message',event=>{
   if(event.source!==parent||event.data!=='test:watermark'||!event.ports[0])return;
   const ch=event.ports[0];
   try{
     const out=['한글 값','값글 한','AV office 12'].map((text,i)=>{
       const options={path:'probe'+i+'.png',format:'png',metadata:'none',
         watermark:{text,anchor:'center',size:.14,opacity:1,shadow:false}};
       return OfficerEngine.officerCall('run','app.export',JSON.stringify(options));
     });
     ch.postMessage({out});
   }catch(e){ch.postMessage({error:String(e)});}
   finally{ch.close();}
 });
}
if(self!==top && ${options.paintMenus?'true':'false'} && location.pathname.endsWith('/studio/frame.html')&&new URLSearchParams(location.search).get('engine')==='texture'){
 // Test only the five fixed menu actions in a synthetic project. Intercept
 // the outgoing file requests so this probe never opens a native picker.
 addEventListener('message',event=>{
  if(event.source!==parent||event.data!=='test:paintingMenus'||!event.ports[0])return;
  const ch=event.ports[0],messages=[],blocked=[];
  const state=()=>OfficerEngine.officerCall('state','','{}');
  const post=MessagePort.prototype.postMessage;
  try{
   const before=state();
   if(typeof self.folioTextureFile!=='function')throw Error('missing project menu bridge');
   MessagePort.prototype.postMessage=function(msg,...rest){
    if(['pick','close','save-project','save-as','saving','save'].includes(msg?.type)){
      messages.push(msg.type);return;
    }
    return post.call(this,msg,...rest);
   };
   for(const key of ['file.saveCopy','file.saveAs','file.save','file.open','file.close']){
    try{OfficerEngine.officerCall('menu',key,'{}');}
    catch(e){blocked.push([key,String(e)]);}
   }
   let duplicate;
   if(before.baking){
    try{OfficerEngine.officerCall('run','bake.run','{}');duplicate='accepted';}
    catch(e){duplicate=String(e);}
   }
   ch.postMessage({before,after:state(),messages,blocked,duplicate});
  }catch(e){ch.postMessage({error:String(e)});}
  finally{MessagePort.prototype.postMessage=post;ch.close();}
 });
}
if(self!==top && ${options.languages||options.handoff&&options.english?'true':'false'} && location.pathname.endsWith('/studio/frame.html')){
 // A label on the outer menu is insufficient. Read the engine's own locale
 // through a one-use test channel in this ephemeral WebKit instance.
 addEventListener('message',event=>{
  if(event.source!==parent||event.data!=='inspectStudioLanguage'||!event.ports[0])return;
  const port=event.ports[0];
  try{
   const state=OfficerEngine.officerState?.()??OfficerEngine.officerCall('state','','{}');
   // Inspect the serialized blank project, including its original names
   // after a language change. Existing content must never be translated.
   let animation;
   if(new URLSearchParams(location.search).get('engine')==='ani'){
    const bytes=OfficerEngine.officerExport('anicraft');
    const scene=JSON.parse(new TextDecoder().decode(bytes)).document.scenes[0];
    animation=[scene.name,scene.timeline.layers[0].name];
   }
   port.postMessage({animation,lang:document.documentElement.lang,title:document.querySelector('canvas').getAttribute('aria-label'),
    engine:state.uiLanguage,name:state.name,revision:state.revision,dirty:state.dirty});
  }catch{port.postMessage({error:true});}
  finally{port.close();}
 });
}
if(self!==top && ${options.display?'true':'false'}){
 addEventListener('message',e=>{
  if(e.source!==parent)return;
  if(e.data?.inspectCanvasName===true){
   const surface=document.querySelector('canvas');
   const help=surface?.getAttribute('aria-describedby');
   parent.postMessage({canvasInfo:{name:surface?.getAttribute('aria-label'),
     shortcut:surface?.getAttribute('aria-keyshortcuts'),
     help:help&&document.getElementById(help)?.textContent}},'*');
   return;
  }
  if(e.data?.attemptInactiveFocus!==true)return;
  const canvas=document.querySelector('canvas');
  canvas?.focus({preventScroll:true});
  const inert=document.documentElement.inert,focused=document.activeElement===canvas;
  parent.postMessage({inactiveFocusProbe:true,blocked:!!canvas&&inert&&!focused,inert,focused},'*');
 });
}
${options.input?'('+inputProbe.toString()+')();':''}
if(self!==top && ${options.trace?'true':'false'}){
 const post=MessagePort.prototype.postMessage;
 MessagePort.prototype.postMessage=function(message,...args){
  if(message?.type==='failed')parent.postMessage({studioProblem:String(message.message).slice(0,320)},'*');
  return post.call(this,message,...args);
 };
}
if(self===top && ${options.trace?'true':'false'}){
 addEventListener('message',e=>{
  if(e.data?.studioProblem)void window.webkit.messageHandlers.studioTest.postMessage({log:'editor failed: '+e.data.studioProblem});
 });
}
if(self===top && ${options.catalog?'true':'false'}){
 const post=MessagePort.prototype.postMessage;
 MessagePort.prototype.postMessage=function(message,...args){
  if(message?.type==='rpc'&&message.op==='catalog'){
   const id=new URL(document.querySelector('#studio iframe').src).searchParams.get('engine');
   const capture=event=>{
    if(event.data?.type==='reply'&&event.data.seq===message.seq){
     this.removeEventListener('message',capture);
     if(!Array.isArray(event.data.value)){window.recordedProblem=event.data.error||'invalid catalog';return;}
     window.recordedCatalog={id,rows:event.data.value};
    }
   };
   this.addEventListener('message',capture);
  }
  return post.call(this,message,...args);
 };
}
if(document.hidden){
 Object.defineProperties(document,{hidden:{get:()=>false},visibilityState:{get:()=>'visible'}});
 let tasks=new Map(),seq=0;
 window.requestAnimationFrame=fn=>{
  tasks.set(++seq,fn);
  if(tasks.size===1&&self!==top)parent.postMessage('test:request-frame','*');
  return seq;
 };
 window.cancelAnimationFrame=k=>tasks.delete(k);
 window.__animate=()=>{const callbacks=tasks;tasks=new Map();callbacks.forEach(f=>f(performance.now()))};
 addEventListener('message',e=>{if(e.source===parent&&e.data==='test:animate')window.__animate()});
}
if(self===top){
 // A real display coalesces missed frames. Send a synthetic tick only
 // when the iframe requested a frame, so slow draws cannot starve file RPCs.
 const requested=new WeakSet();
 addEventListener('message',e=>{if(e.source&&e.data==='test:request-frame')requested.add(e.source)});
 window.__animateFrames=()=>{
  window.__animate?.();
  for(const frame of document.querySelectorAll('iframe')){
   const target=frame.contentWindow;
   if(target&&requested.delete(target))target.postMessage('test:animate','*');
  }
 };
}
"""#
config.userContentController.addUserScript(.init(source:seed,injectionTime:.atDocumentStart,forMainFrameOnly:false))
final class Native: NSObject,WKScriptMessageHandlerWithReply{
 weak var window:NSWindow?
 var waitingForHome=false
 func userContentController(_ c:WKUserContentController,didReceive m:WKScriptMessage,replyHandler done:@escaping (Any?,String?)->Void){
  guard m.frameInfo.isMainFrame,let d=m.body as? [String:Any],let web=m.webView,let win=window else{done(nil,"Wrong frame");return}
  if d["blockedWindow"] as? Bool == true {
   print("Studio blocked an external link or a new window")
   exit(3)
  }
  if d["expectHome"] as? Bool==true {
   waitingForHome=true;done("",nil)
   DispatchQueue.main.asyncAfter(deadline:.now()+10){print("Home screen did not return after discard");exit(3)}
   return
  }
  if let file=d["artifact"] as? String,let encoded=d["bytes"] as? String,
     let directory=ProcessInfo.processInfo.environment["STUDIO_ARTIFACTS"],
     file.range(of:"^[a-z]+-[a-z0-9]+[.][a-z0-9]+$",options:.regularExpression) != nil,
     encoded.utf8.count<20000000,let bytes=Data(base64Encoded:encoded) {
    do {
      let out=URL(fileURLWithPath:directory,isDirectory:true)
      try FileManager.default.createDirectory(at:out,withIntermediateDirectories:true)
      try bytes.write(to:out.appendingPathComponent(file),options:.atomic)
      done("",nil)
    }catch{done(nil,error.localizedDescription)}
    return
  }
  if let name=(d["catalog"] ?? d["coverage"]) as? String,let json=d["rows"] as? String,
     let directory=ProcessInfo.processInfo.environment[d["coverage"] == nil ? "STUDIO_CATALOG" : "STUDIO_COVERAGE"],
     name.range(of:"^[a-z]{2,12}$",options:.regularExpression) != nil,json.utf8.count<32000000 {
    do {
      let out=URL(fileURLWithPath:directory,isDirectory:true)
      try FileManager.default.createDirectory(at:out,withIntermediateDirectories:true)
      try Data(json.utf8).write(to:out.appendingPathComponent(name+".json"),options:.atomic)
      done("",nil)
    }catch{done(nil,error.localizedDescription)}
    return
  }
  if let log=d["log"] as? String{
   if ${options.internalTransfer?'false':'true'} {FileHandle.standardError.write(Data((log+"\n").utf8))}
   done("",nil);return
  }
  if let width=d["panelWidth"] as? Int,let height=d["panelHeight"] as? Int,
     [1200,1600,1860].contains(width),[760,900,1100,1200].contains(height){
   win.setContentSize(NSSize(width:CGFloat(width),height:CGFloat(height)));done("",nil);return
  }
  if let width=d["cadWidth"] as? Int, [780,1200].contains(width){
   win.setContentSize(NSSize(width:CGFloat(width),height:760));done("",nil);return
  }
  if d["prismRows"] as? Bool == true || d["prismColor"] as? Bool == true {
   web.takeSnapshot(with:nil){(image,error) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw) else{done(nil,"3D snapshot failed");return}
    let w=bitmap.pixelsWide,h=bitmap.pixelsHigh
    if d["prismColor"] as? Bool == true {
     // Interior of the top face, away from the model tree and silhouettes.
     guard let c=bitmap.colorAt(x:w*3/5,y:h/2)?.usingColorSpace(.sRGB) else{done(nil,"Missing prism color");return}
     done([c.redComponent,c.greenComponent,c.blueComponent].map{Int(($0*255).rounded())},nil)
     return
    }
    var edges=[[Int]]()
    // Sample the straight sides of the tall gray test prism, away from
    // the top plane, model tree, axis widget, shadows and camera strip.
    for row in [31,38,45,52,59,66,73] {
     var left=w,right = -1,run=0
     for x in (w*34/100)..<(w*88/100) {
      if let c=bitmap.colorAt(x:x,y:h*row/100)?.usingColorSpace(.sRGB),
         c.alphaComponent>0.9,min(c.redComponent,c.greenComponent,c.blueComponent)>0.29 {
       run+=1
       // Ignore one-pixel diagonal grid lines and antialiased intersections.
       if run>=max(6,w/125) {
        left=min(x-run+1,left)
        right=x
       }
      }else{run=0}
     }
     edges.append([left,right])
    }
    done(edges,nil)
   };return
  }
  if let name=d["gridFrame"] as? String, ["first","settled","stable","return","retry"].contains(name) {
   web.takeSnapshot(with:nil){(image,error) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw) else{done(nil,"Grid snapshot failed");return}
    let w=bitmap.pixelsWide,h=bitmap.pixelsHigh
    var columns=0,rows=0,paper=0,points=0
    // Count continuous rules across a clean area away from the active cell,
    // formula bar and row/column headers. An empty white canvas must fail.
    for x in (w/4)..<(w*3/4) {
     var n=0
     for i in 0..<13 {
      if let c=bitmap.colorAt(x:x,y:h*(i+14)/35)?.usingColorSpace(.sRGB){
       if c.redComponent>0.96 && c.blueComponent>0.96 && c.greenComponent>0.96 {paper+=1}
       if c.redComponent>0.4 && c.redComponent<0.965 && abs(c.redComponent-c.blueComponent)<0.12 {n+=1}
       points+=1
      }
     }
     if n>=11 {columns+=1}
    }
    for y in (h*2/5)..<(h*3/4){
     var n=0
     for i in 0..<13 {
      if let c=bitmap.colorAt(x:w*(i+7)/29,y:y)?.usingColorSpace(.sRGB),
        c.redComponent>0.4 && c.redComponent<0.965 && abs(c.redComponent-c.blueComponent)<0.12 {n+=1}
     }
     if n>=11 {rows+=1}
    }
    if let dir=ProcessInfo.processInfo.environment["STUDIO_SNAPSHOTS"],let png=bitmap.representation(using:.png,properties:[:]){
     try? png.write(to:URL(fileURLWithPath:dir).appendingPathComponent("officexlsx-grid-"+name+".png"))
    }
    let result:[String:Any]=["columns":columns,"rows":rows,"paper":paper,"painted":columns>=3 && rows>=6 && paper>points/2]
    done(String(data:try! JSONSerialization.data(withJSONObject:result),encoding:.utf8),nil)
   }
   return
  }
  if d["ticketVisible"] as? Bool == true {
   // Sample the two large adjacent color fields of the generated ticket,
   // away from the toolbar and slide thumbnails. No native app hooks.
   web.takeSnapshot(with:nil){(image,_) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw) else{done(nil,"Document snapshot failed");return}
    var bands=0
    for row in 20..<88 {
     var navy=0,gold=0
     for col in 30..<108 {
      guard let c=bitmap.colorAt(x:bitmap.pixelsWide*col/120,y:bitmap.pixelsHigh*row/100)?.usingColorSpace(.sRGB) else{continue}
      if c.redComponent<0.17 && (0.12...0.27).contains(c.greenComponent) && (0.25...0.44).contains(c.blueComponent){navy+=1}
      if navy>=8 && c.redComponent>0.9 && (0.72...0.9).contains(c.greenComponent) && c.blueComponent<0.55 {gold+=1}
     }
     if gold>=2 {bands+=1}
    }
    done(bands,nil)
   };return
  }
  if let name=d["surface"] as? String, name.range(of:"^[a-z]+-[a-z]+-[0-9]+$",options:.regularExpression) != nil {
   web.takeSnapshot(with:nil){(image,error) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw) else{done(nil,"Surface snapshot failed");return}
    // The shell itself paints even when WebKit loses an editor surface.
    // Sample the frame below the shared toolbar, including the side panels.
    let w=bitmap.pixelsWide,h=bitmap.pixelsHigh
    var black=0, bins=[Int:Int](), lightPanel=0
    for row in 0..<40 { for col in 0..<64 {
     let x=w*(2*col+1)/128,y=h*(row+5)/46
     guard let c=bitmap.colorAt(x:x,y:y)?.usingColorSpace(.sRGB) else {done(nil,"Invalid pixel");return}
     if c.alphaComponent < 0.5 || max(c.redComponent,c.greenComponent,c.blueComponent)<0.025 {black+=1}
     // The default 3D painting workspace is charcoal. Sample the list and
     // layer dock at the 1200-point width, outside the object and previews.
     if name.hasPrefix("texture-wide-") && (46...60).contains(col) && (4...17).contains(row)
       && min(c.redComponent,c.greenComponent,c.blueComponent)>0.93 { lightPanel+=1 }
     let key=Int(c.redComponent*255)*65536+Int(c.greenComponent*255)*256+Int(c.blueComponent*255)
     bins[key,default:0]+=1
    }}
    let distinct=2560-(bins.values.max() ?? 0)
    if (name.hasSuffix("-0") || black>2500 || distinct<20),
       let dir=ProcessInfo.processInfo.environment["STUDIO_SNAPSHOTS"],
       let png=bitmap.representation(using:.png,properties:[:]){
     do{try png.write(to:URL(fileURLWithPath:dir).appendingPathComponent(name+".png"))}catch{done(nil,error.localizedDescription);return}
    }
    done([black,distinct,lightPanel],nil)
   };return
  }
  if let name=d["cadFrame"] as? String, name.range(of:"^cad-[a-z]+-[0-9]+$",options:.regularExpression) != nil {
   web.takeSnapshot(with:nil){(image,error) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw) else{done(nil,"CAD snapshot failed");return}
    let w=bitmap.pixelsWide,h=bitmap.pixelsHigh
    var lit=0
    // The middle of the empty drawing should contain a visible grid surface,
    // not a black Metal layer. Ignore the ribbon, axes and side panels.
    for row in 0..<9 { for col in 0..<9 {
     if let c=bitmap.colorAt(x:w*(36+col)/80,y:h*(36+row)/80)?.usingColorSpace(.sRGB),
        c.alphaComponent > 0.5, max(c.redComponent,c.greenComponent,c.blueComponent)>0.05 {lit+=1}
    }}
    if let dir=ProcessInfo.processInfo.environment["STUDIO_SNAPSHOTS"],
       let png=bitmap.representation(using:.png,properties:[:]){
     do{try png.write(to:URL(fileURLWithPath:dir).appendingPathComponent(name+".png"))}catch{done(nil,error.localizedDescription);return}
    }
    done(lit,nil)
   };return
  }
  if let name=d["snapshot"] as? String, name.range(of:"^[a-z0-9-]+$",options:.regularExpression) != nil,
    let dir=ProcessInfo.processInfo.environment["STUDIO_SNAPSHOTS"]{
   web.takeSnapshot(with:nil){(image,error) in
    guard let raw=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:raw),
          let png=bitmap.representation(using:.png,properties:[:]) else{done(nil,"Snapshot failed");return}
    var preview=[Int]()
    if let box=d["region"] as? [Int],box.count==4 {
     let (x,y,w,h)=(box[0],box[1],box[2],box[3])
     guard x>=0,y>=0,w>0,h>0,w<=360,h<=255,w*h<=26000,
           x+w<=Int(web.frame.width),y+h<=Int(web.frame.height)
       else{done(nil,"Invalid snapshot region");return}
     for row in y..<y+h {for col in x..<x+w {
      guard let c=bitmap.colorAt(x:col*bitmap.pixelsWide/Int(web.frame.width),
                                y:row*bitmap.pixelsHigh/Int(web.frame.height)),c.colorSpace.colorSpaceModel == .rgb
        else{done(nil,"Invalid snapshot pixel");return}
      preview.append(Int(c.redComponent*255)*65536+Int(c.greenComponent*255)*256+Int(c.blueComponent*255))
     }}
    }else if d["compareSheet"] as? Bool == true {
     // Return the same frame we write to the evidence folder. WebKit can
     // deliver the title update before the document has actually painted.
     for row in 0..<40 { for col in 0..<64 {
      let x=bitmap.pixelsWide*(2*col+1)/128,y=bitmap.pixelsHigh*(row+5)/46
      guard let c=bitmap.colorAt(x:x,y:y)?.usingColorSpace(.sRGB) else {done(nil,"Invalid sample");return}
      preview.append(Int(c.redComponent*255)*65536+Int(c.greenComponent*255)*256+Int(c.blueComponent*255))
     }}
    }
    do{try png.write(to:URL(fileURLWithPath:dir).appendingPathComponent(name+".png"));if preview.isEmpty{done("",nil)}else{done(preview,nil)}}catch{done(nil,error.localizedDescription)}
   };return
  }
  if let track=d["track"] as? [[CGFloat]],track.count>=1,track.count<=40,let action=d["action"] as? String{
   for (i,pos) in track.enumerated(){
    guard pos.count==2 else {done(nil,"Invalid point");return}
    let kind:NSEvent.EventType
    switch action{
     case "move": kind = .leftMouseDragged // WebKit drops mouseMoved outside the main screen. Offscreen drags report buttons=0.
     case "hold": kind = i==0 ? .leftMouseDown : .leftMouseDragged
     case "release": kind = .leftMouseUp
     case "right": kind = i==0 ? .rightMouseDown : .rightMouseUp
     default: kind = i==0 ? .leftMouseDown : i==track.count-1 ? .leftMouseUp : .leftMouseDragged
    }
    guard let event=NSEvent.mouseEvent(with:kind,location:CGPoint(x:pos[0],y:web.frame.height-pos[1]),modifierFlags:d["option"] as? Bool == true ? [.option] : [],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:win.windowNumber,context:nil,eventNumber:30+i,clickCount:kind == .mouseMoved ? 0:1,pressure:kind == .leftMouseUp || kind == .mouseMoved ? 0:1) else{done(nil,"Pointer sequence failed");return}
    switch kind {
     case .leftMouseDragged: web.mouseDragged(with:event)
     default: win.sendEvent(event)
    }
    if action != "rapid" {RunLoop.current.run(until:Date(timeIntervalSinceNow:0.035))}
   }
   done("",nil);return
  }
  if let x=d["x"] as? CGFloat,let y=d["y"] as? CGFloat{
   for t in [NSEvent.EventType.leftMouseDown,.leftMouseUp]{
    guard let event=NSEvent.mouseEvent(with:t,location:CGPoint(x:x,y:web.frame.height-y),modifierFlags:d["shift"] as? Bool == true ? [.shift] : [],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:win.windowNumber,context:nil,eventNumber:1,clickCount:(d["count"] as? Int) ?? 1,pressure:t == .leftMouseUp ? 0:1) else{done(nil,"Mouse event failed");return}
    win.sendEvent(event)
   }
   done("",nil);return
  }
  if let value=d["compose"] as? String {
   guard let client=win.firstResponder as? NSTextInputClient else{done(nil,"No WebKit text input client");return}
   let selected=NSRange(location:value.utf16.count,length:0),replacing=NSRange(location:NSNotFound,length:0)
   if d["commit"] as? Bool==true{ client.insertText(value,replacementRange:replacing) }
   else if d["finish"] as? Bool==true{ client.unmarkText() }
   else { client.setMarkedText(value,selectedRange:selected,replacementRange:replacing) }
   done("",nil);return
  }
  if let text=d["key"] as? String, let code=d["code"] as? UInt16{
   var flags:NSEvent.ModifierFlags=[]
   if d["control"] as? Bool==true{flags.insert(.control)}
   if d["option"] as? Bool==true{flags.insert(.option)}
   if d["shift"] as? Bool==true{flags.insert(.shift)}
   if d["command"] as? Bool==true{flags.insert(.command)}
   // The offscreen window has no Edit menu to deliver this standard action.
   if flags == [.command] && text == "a" && d["keyEquivalent"] as? Bool != true, let responder=win.firstResponder,
    responder.tryToPerform(NSSelectorFromString("selectAll:"),with:nil){done("",nil);return}
   for t in [NSEvent.EventType.keyDown,.keyUp]{
    guard let event=NSEvent.keyEvent(with:t,location:.zero,modifierFlags:flags,timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:win.windowNumber,context:nil,characters:text,charactersIgnoringModifiers:text,isARepeat:false,keyCode:code) else{done(nil,"Keyboard event failed");return}
    if t == .keyDown && d["keyEquivalent"] as? Bool == true{
     // Let WebKit process the event *before* the standard Edit action.
     // Calling selectAll: directly would miss the active canvas editor.
     if win.performKeyEquivalent(with:event){done("handled",nil)}
     else {done(nil,"The window did not route the key equivalent")}
     return
    }
    if t == .keyDown {win.firstResponder?.keyDown(with:event)} else{win.firstResponder?.keyUp(with:event)}
   }
   done("",nil);return
  }
  done(nil,"Invalid diagnostic")
 }
}
let driver=Native()
config.userContentController.addScriptMessageHandler(driver,contentWorld:.page,name:"studioTest")
let web=WKWebView(frame:NSRect(x:0,y:0,width:${options.draw||options.paint||options.input?1280:process.argv.includes('--compact')?780:1200},height:${options.draw||options.paint||options.input?900:760}),configuration:config)
let window=NSWindow(contentRect:web.frame,styleMask:[.borderless],backing:.buffered,defer:false)
window.contentView=web
window.acceptsMouseMovedEvents=true
driver.window=window
if ${options.native?'true':'false'} {
 window.setFrameOrigin(NSPoint(x:-9400,y:-9400))
 window.level=NSWindow.Level(rawValue:Int(CGWindowLevelForKey(.desktopWindow)))
 window.orderBack(nil)
}
window.makeFirstResponder(web)
let test=String(data:Data(base64Encoded:"${Buffer.from(code).toString('base64')}")!,encoding:.utf8)!
let fixtureURL=URL(string:CommandLine.arguments[1])!
class Observer:NSObject,WKNavigationDelegate{
 // A script can navigate its own frame without going through window.open.
 // Only permit this runner's exact loopback origin and local documents.
 func webView(_ view:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
  if action.targetFrame != nil,let url=action.request.url {
   let local=url.scheme==fixtureURL.scheme && url.host==fixtureURL.host && url.port==fixtureURL.port && url.user==nil && url.password==nil
   // Foundation can return an empty path for opaque about: URLs.
   let embedded=url.scheme=="blob" || url.scheme=="data" || ["about:blank","about:srcdoc"].contains(url.absoluteString)
   if local || embedded {decisionHandler(.allow);return}
  }
  decisionHandler(.cancel)
  print("Studio blocked an external navigation or a new window")
  exit(3)
 }
 func webViewWebContentProcessDidTerminate(_ view:WKWebView){print("Web process terminated");exit(2)}
 func webView(_ view:WKWebView,didFinish navigation:WKNavigation!){
  if driver.waitingForHome {
   let verify="for(let i=0;i<100;i++){if(document.querySelector('#startup-open')?.getClientRects().length&&!document.querySelector('dialog[open]'))return 'home';await new Promise(r=>setTimeout(r,40))}throw Error('No launcher')"
   view.callAsyncJavaScript(verify,arguments:[:],in:nil,in:.page){ result in
    switch result{case .success(let value): print("Studio WKWebView OK, discarded once",value as Any);exit(0)
     case .failure(let error): print(error);exit(3)}
   };return
  }
  view.callAsyncJavaScript(test,arguments:[:],in:nil,in:.page){result in
   // The old world is destroyed while its call is waiting. A new page
   // must actually load and display the launcher before we count success.
   if driver.waitingForHome{return}
   switch result{case .success(let value):print("Studio WKWebView OK",value as Any);exit(0)
    case .failure(let error):
${options.internalTransfer?String.raw`
     // WKJavaScriptExceptionSourceURL and the full error can include paths.
     let reason=(error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? ""
     if reason.contains("Missing Studio window guard"){print("Missing Studio window guard")}
     else if reason.contains("Studio attempted an external link or a new window"){print("Studio blocked an external link or a new window")}
     else {print("Studio internal transfer failed")}
`:'     print(error,(error as NSError).userInfo)'}
     exit(3)}
  }
 }
}
let observer=Observer()
extension Observer:WKUIDelegate{
 func webView(_ view:WKWebView,createWebViewWith config:WKWebViewConfiguration,for action:WKNavigationAction,windowFeatures:WKWindowFeatures)->WKWebView?{
  print("Studio blocked a new WebView")
  exit(3)
 }
}
web.uiDelegate=observer
web.navigationDelegate=observer
var waiting=false
Timer.scheduledTimer(withTimeInterval:1.0/30,repeats:true){_ in
 if waiting{return};waiting=true
 web.evaluateJavaScript("window.__animateFrames?.()"){_,_ in waiting=false}
}
web.load(URLRequest(url:fixtureURL))
DispatchQueue.main.asyncAfter(deadline:.now()+${workflow?680:190}){print("Studio timeout");exit(4)}
app.run()
`;
// Give WebKit a new client for this measurement, without clearing any
// system or user caches. The second launch reuses the same hidden client.
async function freshClient(folder){
  const bundle=resolve(folder,'StudioProbe.app'),source=resolve(folder,'probe.swift');
  const bin=resolve(bundle,'Contents/MacOS');
  await mkdir(bin,{recursive:true});
  await writeFile(source,swift);
  await writeFile(resolve(bundle,'Contents/Info.plist'),`<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>StudioProbe</string>
    <key>CFBundleIdentifier</key><string>app.folio.probe.${randomUUID()}</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSBackgroundOnly</key><true/>
    <key>NSHighResolutionCapable</key><true/>
  </dict></plist>`);
  const executable=resolve(bin,'StudioProbe');
  execFileSync('swiftc',[source,'-o',executable]);
  execFileSync('codesign',['--force','--timestamp=none','--sign','-',bundle]);
  return executable;
}
let probe;
server.listen(0,'127.0.0.1');
try{
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/';
  let child;
  if(options.freshLaunch){
    probe=await mkdtemp(resolve(tmpdir(),'folio-studio-probe-'));
    child=spawn(await freshClient(probe),[url],{stdio:'inherit'});
  }else{
    child=spawn('swift',['-',url],{stdio:['pipe','inherit','inherit']});
    child.stdin.end(swift);
  }
  const [code]=await once(child,'exit');
  if(code!==0)throw Error('Studio regression failed');
}finally{
  server.close();
  if(probe)await rm(probe,{recursive:true,force:true});
}

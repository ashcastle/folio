import Cocoa
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let input = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))) as! [String: Any]
let script = """
const wait = ms => window.webkit.messageHandlers.testDelay.postMessage(ms);
for(let attempt=0; !window.officerSheets && attempt<300; attempt++)await wait(50);
const bridge=window.officerSheets,api=window.__officerTestApi;
if(!bridge||!api)throw new Error('Spreadsheet engine did not initialize');
await bridge.ready;
// Exercise the real Univer canvas at a distant row (upstream #8568).
if(distantRows){
 if(floatMatrix){
 const original=CanvasRenderingContext2D.prototype.setTransform;
 CanvasRenderingContext2D.prototype.setTransform=function(...args){
  return original.apply(this,Math.abs(args[5])>1e6?args.map(Math.fround):args);
 };
 }
 await window.__officerTestLarge();await wait(130);
 const sh=api.getActiveWorkbook().getActiveSheet(),render=window.__officerTestRender();
 const scene=render.scene,grid=render.mainComponent,vp=scene.getMainViewport();
 const canvas=render.engine.getCanvas().getCanvasEle();
 const row=999959,results=[];
 for(const dpr of [1,1.5,2]){
  Object.defineProperty(window,'devicePixelRatio',{value:dpr,configurable:true});render.engine.dprChange();
  for(const zoom of [1.25,1.1,.9,1]){
   await bridge.setZoom(zoom);await wait(75);
   sh.setActiveRange(sh.getRange('D999960'));await wait(70);
   const pos=grid.getSkeleton().getNoMergeCellWithCoordByIndex(row,3);
   vp.scrollToViewportPos({viewportScrollX:0,viewportScrollY:pos.startY-300});
   grid.makeForceDirty();scene.makeDirty();scene.render();await wait(80);
   for(const delta of [0,1,-1,9,-9,1,9,-11]){
    if(delta){
     vp.scrollToViewportPos({viewportScrollX:0,viewportScrollY:vp.viewportScrollY+delta/zoom/dpr});
     scene.makeDirtyForScrolling();scene.render();await wait(55);
    }
    const rect=canvas.getBoundingClientRect();
    const [sel,gridLines]=await wait({grid:[3,5].map(c=>rect.left+(46+c*64+15)*zoom)});
    const borders=sel.filter(([,value])=>value<70).map(([y])=>y);
    const separation=borders.at(-1)-borders[0];
    const drift=Math.max(...borders.map(y=>Math.min(...gridLines.map(([gy])=>Math.abs(gy-y)))));
    results.push({dpr,zoom,delta,separation,drift});
    if(!borders.length||!Number.isFinite(drift)||Math.abs(separation-28*zoom)>2||drift>1)
     throw Error('High row selection mismatch '+JSON.stringify({zoom,dpr,delta,separation,drift,sel,gridLines}));
   }
  }
 }
 return JSON.stringify({results});
}
if(suite)return JSON.stringify({
 tables:await window.__officerTestTables({bridge,api,wait,tableBytes}),
 names:await window.__officerTestNames({bridge,api,wait}),
 data:await window.__officerTestData({bridge,api,wait}),
 formulas:await window.__officerTestFormulas({bridge,api,wait}),
});
if(tableOnly)return JSON.stringify(await window.__officerTestTables({bridge,api,wait,tableBytes}));
if(namesOnly)return JSON.stringify(await window.__officerTestNames({bridge,api,wait}));
if(dataOnly)return JSON.stringify(await window.__officerTestData({bridge,api,wait}));
if(formulaOnly)return JSON.stringify(await window.__officerTestFormulas({bridge,api,wait}));
if(drawingOnly)return JSON.stringify(await window.__officerTestDrawings({bridge,api,wait}));
const imeHandoff=syntheticFixture && !baseline && !pointerOnly && !headerOnly
  ? await window.__officerTestIme({bridge,api,wait}) : null;
const mutations=[];
api.addEvent(api.Event.CommandExecuted,event=>{mutations.push({id:event.id,type:event.type,unit:event.params?.unitId,options:event.options});});
const headerReport=headerOnly || ((pointerOnly || syntheticFixture) && !baseline)
  ? await window.__officerTestHeaders({bridge,api,bytes,name,mutations,wait,gestureBytes}) : null;
if(headerOnly)return JSON.stringify(headerReport);
// Target the actual border/widget handlers, which bypass normal grid selection.
if(pointerOnly){
 await bridge.newDocument();await wait(100);
 const sheet=api.getActiveWorkbook().getActiveSheet();
 sheet.getRange('B2:C3').setValues([['one','two'],['three','four']]);
 const render=window.__officerTestRender(),scene=render.scene,selection=window.__officerTestSelection();
 const results=[];
 for(const part of ['leftControl','bottomRightWidget','fillControl'])for(const gesture of [{button:2,buttons:2},{button:0,buttons:1,ctrlKey:true}]){
  sheet.setActiveRange(sheet.getRange('B2:C3'));await wait(20);
  const control=selection.getSelectionControls()[0];
  const range=JSON.stringify(sheet.getActiveRange().getRange()),cells=JSON.stringify(sheet.getRange('A1:H10').getValues());
  const event={...gesture,offsetX:100,offsetY:60,clientX:100,clientY:60,pointerType:'mouse',pointerId:1,stopPropagation(){}};
  control[part].onPointerDown$.emitEvent(event);
  const started=!scene.objectsEvented;
  if(!baseline&&started)throw Error('Secondary-click began a drag: '+part+' '+JSON.stringify(gesture));
  if(baseline){results.push({part,ctrl:!!gesture.ctrlKey,started});scene.onPointerUp$.emitEvent({...event,buttons:0});continue;}
  scene.onPointerMove$.emitEvent({...event,offsetX:350,offsetY:250});
  scene.onPointerMove$.emitEvent({...event,button:-1,buttons:0,offsetX:450,offsetY:350});
  scene.onPointerUp$.emitEvent({...event,buttons:0});await wait(20);
  if(JSON.stringify(sheet.getActiveRange().getRange())!==range||JSON.stringify(sheet.getRange('A1:H10').getValues())!==cells)throw Error('Secondary-click changed range or cells: '+part);
  results.push({part,ctrl:!!gesture.ctrlKey,started,unchanged:true});
 }
 if(baseline){if(!results.some(r=>r.started))throw Error('Original right-click drag was not reproduced');return JSON.stringify({baselineReproduced:true,results});}
 // A valid left drag still starts; a missing release ends before hover moves it.
 for(const part of ['leftControl','bottomRightWidget','fillControl']){
  sheet.setActiveRange(sheet.getRange('B2:C3'));await wait(20);
  const control=selection.getSelectionControls()[0],event={button:0,buttons:1,offsetX:100,offsetY:60,pointerType:'mouse',pointerId:1};
  control[part].onPointerDown$.emitEvent(event);
  if(scene.objectsEvented)throw Error('Primary drag no longer starts: '+part);
  const oldValues=JSON.stringify(sheet.getRange('A1:H15').getValues()),oldRevision=bridge.context().revision;
  let movements=0;
  const stream=part==='leftControl'?control.selectionMoving$:part==='bottomRightWidget'?control.selectionScaling$:control.selectionFilling$;
  const subscription=stream.subscribe(()=>movements++);
  scene.onPointerMove$.emitEvent({...event,offsetX:250,offsetY:160});
  if(!movements)throw Error('Primary drag no longer moves: '+part);
  const movesBeforeRelease=movements;
  scene.onPointerMove$.emitEvent({...event,buttons:0,offsetX:450,offsetY:350});
  if(!scene.objectsEvented||movements!==movesBeforeRelease)throw Error('Missing release moved selection or left drag active: '+part);
  subscription.unsubscribe();
  await wait(80);
  if(oldRevision!==bridge.context().revision||oldValues!==JSON.stringify(sheet.getRange('A1:H15').getValues()))throw Error('Missed release committed '+part);
 }
 sheet.setActiveRange(sheet.getRange('B2:C3'));await wait(30);
 const canvas=render.engine.getCanvas().getCanvasEle(),rect=canvas.getBoundingClientRect();
 const opts={button:0,buttons:1,pointerId:1,pointerType:'mouse',bubbles:true,cancelable:true,clientX:rect.left+120,clientY:rect.top+80};
 for(const ending of ['outside-up','cancel','blur','menu']){
  canvas.dispatchEvent(new PointerEvent('pointerdown',opts));
  if(ending==='outside-up')document.body.dispatchEvent(new PointerEvent('pointerup',{...opts,buttons:0}));
  else if(ending==='cancel')document.dispatchEvent(new PointerEvent('pointercancel',opts));
  else if(ending==='blur')window.dispatchEvent(new Event('blur'));
  else canvas.dispatchEvent(new MouseEvent('contextmenu',{...opts,button:2,buttons:2}));
  if(!scene.objectsEvented)throw Error('Drag survived '+ending);
 }
 const menuTrace=[];render.mainComponent.onPointerDown$.subscribeEvent(e=>menuTrace.push({button:e.button,x:e.offsetX,y:e.offsetY}));
 canvas.dispatchEvent(new PointerEvent('pointerdown',{...opts,button:2,buttons:2}));
 await wait(80);menuTrace.push({afterDown:window.__officerTestContextMenu()});
 canvas.dispatchEvent(new PointerEvent('pointerup',{...opts,button:2,buttons:0}));
 canvas.dispatchEvent(new MouseEvent('contextmenu',{...opts,button:2,buttons:0}));await wait(80);
 if(!window.__officerTestContextMenu())throw Error('Context menu no longer opens '+JSON.stringify({menuTrace,evented:scene.objectsEvented,range:sheet.getActiveRange().getRange(),rect:{x:rect.left,y:rect.top,w:rect.width,h:rect.height}}));
 return JSON.stringify({engine:'macOS WKWebView',results,headerReport,primaryDragAndMissedRelease:true,outsideReleaseCancelBlurMenu:true,contextMenuOpened:true});
}

// Compare the shipped canvas-copy helper with a fresh paint. The rectangle
// has the same fractional header edges as a 90% sheet. Use synthetic pixels
// so input workbook images cannot affect origin-clean readback.
const pixelReports=[];
for(const dpr of [1,2])for(const [dx,dy]of [[0,-1],[1,0],[1,-1],[0,1],[-1,0]]){
 const c=document.createElement('canvas');c.width=600*dpr;c.height=400*dpr;
 const ctx=c.getContext('2d');
 const paint=(x,y)=>{
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='white';ctx.fillRect(0,0,600,400);
  ctx.fillStyle='black';ctx.font='20px Arial';
  for(let i=0;i<15;i++)ctx.fillText('한글 스크롤 글자 테스트 123456',20+x,40+i*22+y);
 };
 paint(0,0);
 for(let i=0;i<24;i++)window.__officerTestScroll(ctx,dpr,[{bounds:{left:32.4,top:18.9,right:533,bottom:319.2},offsetX:dx/dpr,offsetY:dy/dpr}],[]);
 const cached=ctx.getImageData(70*dpr,60*dpr,280*dpr,200*dpr).data;
 paint(24*dx/dpr,24*dy/dpr);const fresh=ctx.getImageData(70*dpr,60*dpr,280*dpr,200*dpr).data;
 let changed=0,difference=0,ink=0;
 for(let i=0;i<fresh.length;i+=4){const delta=Math.abs(cached[i]-fresh[i]);difference+=delta;if(delta>8)changed++;if(fresh[i]<180)ink++;}
 const report={dpr,dx,dy,changed,meanDifference:difference/(fresh.length/4),ink};pixelReports.push(report);
 if(!ink||(!baseline&&difference))throw Error('Scrolled text differs from a fresh paint: '+JSON.stringify(report));
}
if(baseline&&!pixelReports.some(r=>r.changed>0))throw Error('Original pixel blur was not reproduced');

// Exercise the actual visible-canvas and viewport-cache paths. Instrumented
// copies report physical pixels, including zoom and Retina scale. No GUI input.
await bridge.newDocument();
const visualSheet=api.getActiveWorkbook().getActiveSheet();
visualSheet.getRange('A1:J60').setValues(Array.from({length:60},(_,r)=>Array.from({length:10},(_,c)=>`한글 글자 ${r+1}-${c+1}`)));
await wait(100);
const render=window.__officerTestRender(),scene=render.scene,grid=render.mainComponent;
const vp=scene.getMainViewport(),scrollReports=[];
// Secondary-click a selected row header through the actual DOM/engine route.
await bridge.setZoom(.9);await wait(50);
visualSheet.setActiveRange(visualSheet.getRange('8:10'));await wait(30);
const canvas=render.engine.getCanvas().getCanvasEle(),rect=canvas.getBoundingClientRect();
const rowPosition=grid.getSkeleton().getNoMergeCellWithCoordByIndex(8,0);
const selectedBefore=JSON.stringify(visualSheet.getActiveRange().getRange()),stateBefore=bridge.context();
const nativeSelection=document.getSelection(),canvasRange=document.createRange();
canvasRange.selectNode(canvas);nativeSelection.removeAllRanges();nativeSelection.addRange(canvasRange);
const clickOptions={button:2,buttons:2,pointerId:1,pointerType:'mouse',bubbles:true,cancelable:true,clientX:rect.left+8,clientY:rect.top+(rowPosition.startY+5)*scene.scaleY};
const down=new PointerEvent('pointerdown',clickOptions);canvas.dispatchEvent(down);
canvas.dispatchEvent(new PointerEvent('pointerup',{...clickOptions,buttons:0}));
const context=new MouseEvent('contextmenu',clickOptions),menuStart=performance.now();canvas.dispatchEvent(context);await wait(80);
if(!down.defaultPrevented||!context.defaultPrevented||nativeSelection.rangeCount||getComputedStyle(canvas).webkitUserSelect!=='none')throw Error('WebKit canvas still accepts native selection');
if(JSON.stringify(visualSheet.getActiveRange().getRange())!==selectedBefore)throw Error('Context menu changed selected rows');
if(bridge.context().revision!==stateBefore.revision)throw Error('Opening a context menu changed cells');
// The menu mounts asynchronously in WebKit. Observe this one gesture, as
// in checkSpreadsheetHeaders, without re-sending it or invoking menu APIs.
for(let retry=0;retry<30&&!window.__officerTestContextMenu();retry++)await wait(30);
if(!window.__officerTestContextMenu())throw Error('The spreadsheet context menu did not open');
if(document.elementFromPoint(clickOptions.clientX,clickOptions.clientY)?.closest('.od-object'))throw Error('A drawing covered the row header');
if(JSON.stringify(visualSheet.getActiveRange().getRange())!==selectedBefore||bridge.context().revision!==stateBefore.revision)throw Error('Delayed menu changed selection or data');
const contextMenuReport={nativeCanvasSelectionBlocked:true,selectedRowsPreserved:true,menuOpened:true,revisionUnchanged:true,observedAtMs:Math.round(performance.now()-menuStart)};
// Dismiss through a normal canvas click before exercising scroll rendering.
canvas.dispatchEvent(new PointerEvent('pointerdown',{...clickOptions,button:0,buttons:1,clientX:rect.left+200}));
canvas.dispatchEvent(new PointerEvent('pointerup',{...clickOptions,button:0,buttons:0,clientX:rect.left+200}));

const originalDpr=Object.getOwnPropertyDescriptor(window,'devicePixelRatio');
try {
 for(const dpr of [1,2]){
  Object.defineProperty(window,'devicePixelRatio',{value:dpr,configurable:true});render.engine.dprChange();
  for(const zoom of [.9,1,1.25]){
   await bridge.setZoom(zoom);await wait(30);
   for(const [dx,dy] of [[0,1.25],[1.25,0],[1.25,1.25],[0,-1.25],[0,1/zoom/dpr]]){
    vp.scrollToViewportPos({viewportScrollX:50,viewportScrollY:50});
    grid.makeForceDirty();scene.makeDirty();scene.render();window.__officerScrollTrace=[];
    for(let i=0;i<8;i++){
     vp.scrollToViewportPos({viewportScrollX:vp.viewportScrollX+dx,viewportScrollY:vp.viewportScrollY+dy});
     scene.makeDirtyForScrolling();scene.render();
    }
    const traces=window.__officerScrollTrace,copies=traces.filter(t=>t.kind!=='repaint');
    const fractional=copies.filter(t=>[t.x,t.y,...(t.rect??[])].some(v=>Math.abs(v-Math.round(v))>1e-6));
    if(!baseline&&fractional.length)throw Error('Fractional bitmap copies still occur: '+JSON.stringify({zoom,dpr,dx,dy,fractional}));
    scrollReports.push({dpr,zoom,dx,dy,copies:copies.length,fractionalCopies:fractional.length,repaints:traces.filter(t=>t.kind==='repaint').length});
   }
  }
 }
 if(baseline&&!scrollReports.some(r=>r.fractionalCopies>0))throw Error('The original blur path was not reproduced: '+JSON.stringify({scrollReports,viewport:vp.shouldIntoRender(),width:render.engine.width,height:render.engine.height,skeleton:!!grid.getSkeleton()}));
 if(!baseline&&!scrollReports.some(r=>r.copies>0))throw Error('The integer-pixel scroll optimization was lost');
 
} finally {
 if(originalDpr)Object.defineProperty(window,'devicePixelRatio',originalDpr);else delete window.devicePixelRatio;
 delete window.__officerScrollTrace;
}

await bridge.newDocument();
await bridge.load(new Uint8Array(bytes),name);
const verify=()=>{
 const sheets=api.getActiveWorkbook().getSheets();
 for(const cell of expected){
  const range=sheets[cell.sheet??0].getRange(cell.address);
  const actual=range.getValue();
  if(actual!==cell.value)throw new Error('Cell differs: '+cell.address+' '+JSON.stringify({expected:cell.value,actual}));
  // Formatted numeric values are strings here. Check the underlying cell as
  // well when an independent workbook reader provided the raw value.
  if('raw' in cell && range.getRawValue()!==cell.raw)throw new Error('Raw cell differs: '+cell.address+' '+JSON.stringify({expected:cell.raw,actual:range.getRawValue()}));
 }
};
verify();
mutations.length=0;
const opened=bridge.context(),before=await bridge.snapshot(),snapshotState=bridge.context();
await bridge.setZoom(.9);
window.dispatchEvent(new Event('resize'));
await wait(1600);
const settled=bridge.context(),after=await bridge.snapshot();
const changed=[];
for(const id of before.sheetOrder)for(const field of Object.keys(before.sheets[id])){
 if(JSON.stringify(before.sheets[id][field])!==JSON.stringify(after.sheets[id][field]))changed.push(field);
}
if(opened.dirty||snapshotState.dirty||settled.dirty||settled.revision!==opened.revision)throw new Error('Opening, recalculation or zoom marked the workbook dirty: '+JSON.stringify({opened,snapshotState,settled,mutations}));
const recovery=await bridge.export({recovery:true});
const originalXlsx=/\\.xlsx$/i.test(name);
if(!recovery||originalXlsx&&(recovery.bytes.length!==bytes.length||!recovery.bytes.every((v,i)=>v===bytes[i])))throw new Error('Unedited recovery differs from the original');
const lineEditReport={manualBreaksPreserved:false,wrapAndFillPreserved:false};
if(syntheticFixture){
 const b=api.getActiveWorkbook(),s=b.getActiveSheet();
 for(const address of ['A2','A4']){
  s.setActiveRange(s.getRange(address));if(!b.startEditing())throw Error('Cell editor did not open');await wait(60);
  const editing=window.__officerTestEditing(),model=window.__officerTestDoc(),data=structuredClone(model.getSnapshot());
  if(address==='A4'&&(data.body.paragraphs.length!==4||!data.body.dataStream.includes('10/27\\r4.')))throw Error('Opening editor stripped manual line breaks');
  data.body.dataStream=data.body.dataStream.replace(address==='A4'?'미제출':'여러',address==='A4'?'확인중':'긴긴');model.reset(data);editing.changeEditorDirty(true);
  await b.endEditingAsync(true);await wait(80);
  const cell=b.save().sheets[s.getSheetId()].cellData[address==='A2'?1:3][0];
  if(address==='A4'){if(cell.p?.body?.paragraphs?.length!==4||!cell.p.body.dataStream.includes('확인중'))throw Error('Committed edit lost manual breaks: '+JSON.stringify({cell,editor:data.body}));lineEditReport.manualBreaksPreserved=true;}
  else {if(!String(cell.v??cell.p?.body?.dataStream??'').includes('긴긴'))throw Error('Wrapped cell edit did not commit');const style=s.getRange(address).getCellStyleData();if(style.tb!==3||style.vt!==2||style.bg?.rgb!=='#FFFF00')throw Error('Editing reset wrap/alignment/fill: '+JSON.stringify(style));lineEditReport.wrapAndFillPreserved=true;}
 }
}

const sheet=api.getActiveWorkbook().getActiveSheet();
const verifySearch=phase=>{
 const s=api.getActiveWorkbook().getActiveSheet();
 // The rich text facade returns paragraph markers (CR). In the file
 // they must still be actual line breaks, including after reopening.
 const values=['E7','F7','G7'].map(address=>s.getRange(address).getValue().replace(/\\r\\n?/g,'\\n'));
 const stored=api.getActiveWorkbook().save().sheets[s.getSheetId()].cellData[6][5];
 if(stored.v!=='하나 닭값+\\n둘 닭값+'||stored.p?.body?.paragraphs?.length!==2)
  throw Error('Search replacement changed line breaks at '+phase+': '+JSON.stringify([stored.v,stored.p?.body]));
 if(JSON.stringify(values)!==JSON.stringify(['앞😀닭값+ · 닭값+ 뒤','하나 닭값+\\n둘 닭값+','닭값+']))
  throw Error('Replacement changed the surrounding text at '+phase+': '+JSON.stringify(values));
 if(s.getRange('F7').getCellStyleData()?.tb!==3)throw Error('Search replacement reset wrap');
};
if(syntheticFixture){
 const finder=await api.createTextFinderAsync('닭값');
 if(!finder||finder.findAll().length!==3)throw Error('Find missed Korean cells: '+finder?.findAll().length);
 await finder.matchEntireCellAsync(true);
 if(finder.findAll().length!==1)throw Error('Whole-cell Korean search failed');
 await finder.matchEntireCellAsync(false);
 await finder.replaceAllWithAsync('닭값+');
 await wait(100);
 verifySearch('edit');
 finder.dispose();
}
sheet.setActiveRange(sheet.getRange('Z900'));
sheet.getRange('Z900').setValue('한글 저장 회귀 검증');
await bridge.command('center');
if(!bridge.context().dirty)throw new Error('A real edit was not marked dirty');
const saved=await bridge.export();
if(!bridge.notifySaved(saved.revision)||bridge.context().dirty)throw new Error('Saved revision did not become clean');
await bridge.load(saved.bytes,'saved.xlsx');
await bridge.snapshot();
verify();
if(syntheticFixture){const s=api.getActiveWorkbook().getActiveSheet(),c=api.getActiveWorkbook().save().sheets[s.getSheetId()].cellData[3][0];if(c.p?.body?.paragraphs?.length!==4||!c.p.body.dataStream.includes('확인중')||s.getRange('A2').getCellStyleData().tb!==3)throw Error('Reopening reset edited line breaks or wrap');lineEditReport.savedAndReopened=true;}
if(syntheticFixture)verifySearch('reopen');
const reloaded=api.getActiveWorkbook().getActiveSheet().getRange('Z900');
if(reloaded.getValue()!=='한글 저장 회귀 검증'||reloaded.getCellStyleData()?.ht!==2||bridge.context().dirty)throw new Error('Edited value, alignment or clean state did not survive reopening');
return JSON.stringify({engine:'macOS WKWebView with actual spreadsheet UI',sourceFormat:name.split('.').pop(),hangulFindReopened:syntheticFixture,imeHandoff,verifiedSourceCells:expected.length,sheets:settled.sheetCount,cleanAfterLoad:true,headerReport,lineEditReport,contextMenuReport,pixelReports,scrollReports,cleanAfterCalculationAndZoom:true,unchangedRecovery:originalXlsx?true:null,editedValueAndAlignmentReopened:true,cleanAfterReopen:true,derivedFormulaMutations:mutations.filter(event=>event.options?.applyFormulaCalculationResult).length,savedBytes:Array.from(saved.bytes)});
"""
class Runner: NSObject, WKNavigationDelegate {
    var web: WKWebView!
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(script, arguments: input, in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                do {
                    guard let report = value as? String else { print("No result"); exit(1) }
                    var result = try JSONSerialization.jsonObject(with: Data(report.utf8)) as! [String: Any]
                    if let bytes = result.removeValue(forKey: "savedBytes") as? [UInt8], CommandLine.arguments.count > 3 {
                        try Data(bytes).write(to: URL(fileURLWithPath: CommandLine.arguments[3]))
                    }
                    print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!); exit(0)
                } catch { print(error); exit(1) }
            case .failure(let error): print(error); exit(1)
            }
        }
    }
}
// WebKit throttles timers in an offscreen window to one per second. Run the
// test's waits and rAF shim on the main queue without activating an app window.
class TestDelay: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if let request = message.body as? [String:[Double]], let scan = request["grid"], let web = message.webView {
            web.takeSnapshot(with: nil) { image, _ in
                guard let data = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else {
                    replyHandler(nil, "Cannot capture spreadsheet"); return
                }
                let sx = Double(bitmap.pixelsWide) / web.bounds.width, sy = Double(bitmap.pixelsHigh) / web.bounds.height
                var columns = [[[Int]]]()
                for left in scan {
                    let x = Int(round(left * sx))
                    guard x >= 0, x < bitmap.pixelsWide else {replyHandler(nil, "Invalid column"); return}
                    var rows = [[Int]]()
                    for y in Int(155*sy)..<min(Int(660*sy),bitmap.pixelsHigh) {
                        guard let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else {continue}
                        if c.redComponent < 0.97 {rows.append([Int(round(Double(y)/sy)),Int(c.redComponent*255)])}
                    }
                    columns.append(rows)
                }
                replyHandler(columns,nil)
            }
            return
        }
        let ms = max(0, min(1000, message.body as? Int ?? 0))
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { replyHandler(true, nil) }
    }
}
// Exercise WebKit's platform-specific event order and button mapping. Keep
// the clicks local to this hidden test window, even if another app has focus.
class HeaderClick: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let web = message.webView, let window = web.window,
              let payload = message.body as? [String: Any], let action = payload["action"] as? String,
              let x = payload["clientX"] as? CGFloat, let y = payload["clientY"] as? CGFloat,
              web.bounds.contains(CGPoint(x: x, y: y)) else { replyHandler(nil, "Invalid header location"); return }
        let kinds: [NSEvent.EventType]
        switch action {
        case "right": kinds = [.rightMouseDown, .rightMouseUp]
        case "control", "left": kinds = [.leftMouseDown, .leftMouseUp]
        case "hover": kinds = [.leftMouseDragged] // In a hidden window WebKit reports buttons=0.
        default: replyHandler(nil, "Invalid header action"); return
        }
        for kind in kinds {
            guard let event = NSEvent.mouseEvent(with: kind, location: CGPoint(x: x, y: web.bounds.height - y),
                modifierFlags: action == "control" ? .control : [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1,
                pressure: kind == .leftMouseDown || kind == .rightMouseDown ? 1 : 0)
                else { replyHandler(nil, "Cannot create header event"); return }
            if kind == .leftMouseDragged { web.mouseDragged(with: event) } else { window.sendEvent(event) }
        }
        replyHandler(true, nil)
    }
}
let runner = Runner()
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
configuration.userContentController.addScriptMessageHandler(TestDelay(), contentWorld: .page, name: "testDelay")
configuration.userContentController.addScriptMessageHandler(HeaderClick(), contentWorld: .page, name: "headerClick")
configuration.userContentController.addUserScript(WKUserScript(source: """
(() => {
  let id = 0;
  const pending = new Set();
  window.requestAnimationFrame = callback => {
    const token = ++id;
    pending.add(token);
    window.webkit.messageHandlers.testDelay.postMessage(16).then(() => {
      if (pending.delete(token)) callback(performance.now());
    });
    return token;
  };
  window.cancelAnimationFrame = token => pending.delete(token);
})();
""", injectionTime: .atDocumentStart, forMainFrameOnly: true))
runner.web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 900), configuration: configuration)
let window = NSWindow(contentRect: runner.web.frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = runner.web
window.acceptsMouseMovedEvents = true
window.setFrameOrigin(NSPoint(x: -9600, y: -9600))
window.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)))
window.orderBack(nil)
window.makeFirstResponder(runner.web)
runner.web.navigationDelegate = runner
runner.web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
DispatchQueue.main.asyncAfter(deadline: .now() + 140) { print("Spreadsheet engine check timed out"); exit(2) }
app.run()

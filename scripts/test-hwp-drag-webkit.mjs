import { build } from 'vite';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { spawn } from 'node:child_process';
const root=process.cwd(),vendor=join(root,'vendor/rhwp'),temp=await mkdtemp(join(tmpdir(),'officer-hwp-drag-'));
let server;
try {
  await build({configFile:false,root:join(vendor,'studio'),base:'./',publicDir:join(vendor,'studio/public'),logLevel:'error',
    define:{__APP_VERSION__:JSON.stringify('officer-regression'),__RHWP_DISABLE_EXTERNAL_WEBFONTS__:'true',__RHWP_HWPCTRL__:'false'},
    resolve:{alias:{'@':join(vendor,'studio/src'),'@wasm/rhwp.js':join(vendor,'core/rhwp.js'),'@wasm':join(vendor,'core')}},
    build:{target:'es2022',outDir:temp,emptyOutDir:true},plugins:[{name:'hwp-drag-test-host',transform(code,id){
      if(id===join(vendor,'studio/src/officer-bridge.ts'))return code.replace('  let revision = 0,','  Object.assign(window,{__dragHost:host});\n  let revision = 0,');
    }}]});
  const script=String.raw`
  const checks=[],errors=[];const sleep=ms=>window.webkit.messageHandlers.testDelay.postMessage(ms);
  const check=(ok,name)=>{if(!ok)throw Error(name);checks.push(name);};
  (async()=>{
    const f=document.querySelector('iframe');let w;
    for(let i=0;i<300;i++){w=f.contentWindow;if(w.officerHwp&&w.__dragHost)break;await sleep(100);}
    await w.officerHwp.ready;
    // RHWP #10648. A Hanyang PUA letter may render as two syllables but must
    // remain one editable character in both find and replace fields.
    await w.officerHwp.newDocument('hwpx');
    await w.officerHwp.command('edit:find-replace');
    await sleep(100);
    const finder=[...w.document.querySelectorAll('.find-dialog-input')];
    check(finder.length===2,'find and replace opened');
    for(const field of finder){
      field.value='가\uf53a\ue231나';field.setSelectionRange(2,3);
      check(field.value.slice(field.selectionStart,field.selectionEnd)==='\ue231','PUA selection intact');
      check(w.getComputedStyle(field).fontFamily.includes('RHWP Find Old Hangul'),'old Hangul find font cascade');
    }
    const face='24px "RHWP Find Old Hangul"';
    const loaded=await w.document.fonts.load(face,'\uf53a\ue231');
    check(loaded.length===1&&loaded[0].status==='loaded','local find subset loaded');
    const ctx=w.document.createElement('canvas').getContext('2d');ctx.font=face;
    check(ctx.measureText('\ue231').width>ctx.measureText('\uf53a').width*1.5,'two syllable old Hangul glyph');
    w.document.querySelector('.find-dialog .dialog-close').click();
    // RHWP #10729. The canvas already draws the composing glyph at document size.
    for(const format of ['hwp','hwpx']){
      await w.officerHwp.newDocument(format);
      const edit=w.__dragHost.input(),field=edit.textarea;
      const read=()=>w.__dragHost.wasm.getTextRange(0,0,0,1);
      edit.cursor.moveTo({sectionIndex:0,paragraphIndex:0,charOffset:0});
      field.focus();
      field.dispatchEvent(new w.CompositionEvent('compositionstart',{bubbles:true}));
      const overlay=w.document.querySelector('.caret-composition');
      for(const text of ['ㅎ','하','한']){
        field.value=text;
        field.dispatchEvent(new w.InputEvent('input',{inputType:'insertCompositionText',data:text,isComposing:true,bubbles:true}));
        await sleep(90);
        check(read()===text,format+' composition updates one document glyph '+text);
        check(overlay.offsetWidth>0&&overlay.offsetHeight>0,format+' composition box visible '+text);
        check(overlay.textContent===''&&w.getComputedStyle(overlay).mixBlendMode==='difference',format+' composition uses canvas glyph without a second font '+text);
      }
      const rect=overlay.getBoundingClientRect(),frame=f.getBoundingClientRect();
      const x=frame.left+f.clientLeft,y=frame.top+f.clientTop;
      const box={glyph:[x+rect.left,y+rect.top,x+rect.right,y+rect.bottom]};
      const inverted=await sleep(box);
      field.dispatchEvent(new w.CompositionEvent('compositionend',{data:'한',bubbles:true}));
      await sleep(90);
      check(!overlay.offsetWidth&&w.__dragHost.wasm.getTextRange(0,0,0,2)==='한',format+' composition commits once');
      const normal=await sleep(box),ink=inverted.filter(p=>p>50).length;
      // Use shape similarity rather than exact sRGB complement: the compositor
      // anti-aliases light-on-dark and dark-on-light at different intensities.
      const dark=normal.map(p=>255-p),dot=(a,b)=>a.reduce((sum,p,i)=>sum+p*b[i],0);
      const shape=dot(inverted,dark)/Math.sqrt(dot(inverted,inverted)*dot(dark,dark));
      check(ink>=5&&ink<normal.length*0.75&&shape>0.97,
        format+' composition and final glyph share pixels '+ink+' ink similarity '+shape.toFixed(4));
      edit.performUndo();await sleep(90);
      check(!read(),format+' undo clears composition');
    }
    await w.officerHwp.newDocument('hwpx');
    const host=w.__dragHost,input=host.input();host.wasm.insertText(0,0,0,'한글 선택 드래그가 클릭을 놓으면 멈춰야 합니다.');
    const c=input.cursor;const pos=n=>({sectionIndex:0,paragraphIndex:0,charOffset:n});
    const start=()=>{c.moveTo(pos(0));c.setAnchor();c.moveTo(pos(5));input.startTextSelectionDrag(new w.MouseEvent('mousedown',{button:0,buttons:1,clientX:100,clientY:120}));};
    start();let before=JSON.stringify(c.getSelection());
    let staleRan=false;input.dragRafId=w.requestAnimationFrame(()=>{staleRan=true;c.moveTo(pos(20));});
    input.container.dispatchEvent(new w.MouseEvent('mousemove',{bubbles:true,buttons:0,clientX:800,clientY:700}));
    await sleep(100);
    check(!input.isDragging&&input.dragRafId===0&&!staleRan,'button-up hover cancels pending selection frame');
    check(before===JSON.stringify(c.getSelection()),'button-up hover preserves last range');
    start();const target=w.document.createElement('button');input.container.append(target);target.onmouseup=e=>e.stopPropagation();target.dispatchEvent(new w.MouseEvent('mouseup',{button:0,bubbles:true}));
    check(!input.isDragging,'captured mouseup survives stopped bubbling');target.remove();
    start();w.dispatchEvent(new w.Event('blur'));check(!input.isDragging,'window blur ends selection');
    start();before=JSON.stringify(c.getSelection());window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:900,clientY:50}));
    check(!input.isDragging&&before===JSON.stringify(c.getSelection()),'parent toolbar release preserves range');
    for (const buttons of [0,2]) {
      start();before=JSON.stringify(c.getSelection());
      let stale=false;
      input.dragRafId=w.requestAnimationFrame(()=>{stale=true;c.moveTo(pos(20));});
      window.dispatchEvent(new MouseEvent('mousemove',{buttons,clientX:250,clientY:48}));
      await sleep(65);
      check(!input.isDragging&&!stale&&before===JSON.stringify(c.getSelection()),'parent movement after missed release preserves range, buttons='+buttons);
    }
    start();input.container.dispatchEvent(new w.MouseEvent('mousemove',{bubbles:true,buttons:1,clientX:110,clientY:125}));
    check(input.isDragging,'held left button still drags');w.dispatchEvent(new w.Event('blur'));
    const exported=await w.officerHwp.export('hwpx');check(exported.bytes.length>100,'HWPX export after interrupted gestures');
    // Keep real field controls on both sides of a paragraph boundary and inside a nested table.
    for (const format of ['hwp','hwpx']) {
      const bridge=w.officerHwp, wasm=host.wasm;
      await bridge.newDocument(format);
      const table=wasm.createTableEx({sectionIdx:0,paraIdx:0,charOffset:0,rowCount:2,colCount:2,colWidths:[9000,9000],rowHeights:[3500,3500],treatAsChar:false});
      const outer=[0,table.paraIdx,table.controlIdx];
      wasm.copyControl(...outer);
      wasm.pasteInternalInCell(...outer,0,0,0);
      const path=[{controlIndex:table.controlIdx,cellIndex:0,cellParaIndex:0},{controlIndex:0,cellIndex:3,cellParaIndex:0}];
      const inner=JSON.stringify(path);
      const position=charOffset=>({sectionIndex:0,parentParaIndex:table.paraIdx,paragraphIndex:0,
        controlIndex:table.controlIdx,cellIndex:0,cellParaIndex:0,cellPath:path,charOffset});
      wasm.insertTextInCellByPath(0,table.paraIdx,inner,0,'앞뒤끝');
      const insert=(offset,name)=>wasm.insertClickHereField(position(offset),'안내','메모',name,true);
      const second=insert(2,'둘째'), first=insert(1,'첫째');
      check(first.ok&&second.ok&&first.fieldId!==second.fieldId,format+' adjacent fields created inside nested table');
      check(wasm.getClickHereProps(first.fieldId).name==='첫째'&&
        wasm.updateClickHereProps(first.fieldId,'새 안내','메모','담당자',true).ok,format+' nested field properties updated');
      check(wasm.setFieldValue(first.fieldId,'채운 값').ok,format+' nested field filled');
      const reload=async name=>{
        host.eventBus.emit('document-changed');
        const {bytes}=await bridge.export(format);
        await bridge.load(bytes,name+'.'+format);
      };
      await reload('누름틀');
      const saved=wasm.getFieldList().find(item=>item.name==='담당자');
      check(saved?.value==='채운 값'&&wasm.getClickHereProps(saved.fieldId).guide==='새 안내',format+' nested field name and content survive reopen');
      check(wasm.removeFieldAt(position(2)).ok,format+' remove populated nested field');
      await reload('누름틀삭제');
      check(wasm.getTextInCellByPath(0,table.paraIdx,inner,0,3)==='앞뒤끝'
        &&wasm.getFieldList().map(item=>item.name).join(',')==='둘째',format+' preserve surrounding text and field after reopen');
      await bridge.newDocument(format);
      wasm.insertText(0,0,0,'ABCD');
      for (const [charOffset,name,value] of [[2,'이름','값값'],[4,'구분','둘둘']]) {
        const field=wasm.insertClickHereField({sectionIndex:0,paragraphIndex:0,charOffset},'안내','',name,true);
        check(field.ok&&wasm.setFieldValue(field.fieldId,value).ok,format+' fill '+name);
      }
      const values=()=>wasm.getFieldList().map(item=>item.name+'='+item.value).join(',');
      check(values()==='이름=값값,구분=둘둘',format+' independent adjacent values');
      wasm.splitParagraph(0,0,3);
      wasm.splitParagraph(0,1,2);
      for(let pass=1;pass<=2;pass++){
        await reload('문단분리');
        check(values()==='이름=값값,구분=둘둘',format+' separate split field values after reopen '+pass);
      }
      wasm.mergeParagraph(0,2);
      wasm.mergeParagraph(0,1);
      await reload('문단합침');
      check(values()==='이름=값값,구분=둘둘'&&wasm.getTextRange(0,0,0,8)==='AB값값둘둘CD',
        format+' rejoin both fields and preserve all surrounding text');
    }
    // Isolated ClipboardEvents exercise WebKit's DataTransfer without changing the Mac pasteboard.
    for (const format of ['hwp','hwpx']) {
      const bridge=w.officerHwp, wasm=host.wasm;
      await bridge.newDocument(format);
      const editor=host.input();
      const t=wasm.createTableEx({sectionIdx:0,paraIdx:0,charOffset:0,rowCount:1,colCount:2,colWidths:[13000,13000],rowHeights:[4200],treatAsChar:false});
      const owner=[0,t.paraIdx,t.controlIdx];
      wasm.copyControl(...owner);
      wasm.pasteInternalInCell(...owner,0,0,0);
      wasm.insertTextInCell(...owner,1,0,0,'바깥');
      const path=[{controlIndex:t.controlIdx,cellIndex:0,cellParaIndex:0},{controlIndex:0,cellIndex:1,cellParaIndex:0}];
      const pos=charOffset=>({sectionIndex:0,parentParaIndex:t.paraIdx,paragraphIndex:0,controlIndex:t.controlIdx,cellIndex:0,cellParaIndex:0,cellPath:path,charOffset});
      wasm.insertTextInCellByPath(0,t.paraIdx,JSON.stringify(path),0,'안쪽');
      const inner=()=>wasm.getTextInCellByPath(0,t.paraIdx,JSON.stringify(path),0,2);
      const intact=()=>wasm.getTextInCell(...owner,1,0,0,2)==='바깥'&&wasm.getTextRange(0,t.paraIdx,0,8).trim()==='';
      const dispatch=(type,data)=>editor.textarea.dispatchEvent(new w.ClipboardEvent(type,{clipboardData:data,bubbles:true,cancelable:true}));
      host.eventBus.emit('document-changed');await sleep(90);
      editor.textarea.focus();
      editor.cursor.moveTo(pos(0));editor.cursor.setAnchor();editor.cursor.moveTo(pos(2));
      const replace=new w.DataTransfer();
      replace.setData('text/plain','일반');
      replace.setData('text/html','<p><b>변경</b></p><!--[data-hwpjson]{"model":1}-->');
      dispatch('paste',replace);await sleep(100);
      check(inner()==='변경'&&intact(),format+' paste HWP model into nested cell '+inner());
      editor.performUndo();await sleep(100);
      check(inner()==='안쪽'&&intact(),format+' undo nested paste in one step');
      editor.cursor.clearSelection();
      editor.cursor.enterTableObjectSelectionDirect(...owner,path);
      const data=new w.DataTransfer();
      dispatch('cut',data);await sleep(100);
      check(data.getData('text/html').includes('rhwp-studio-clipboard:')&&intact()&&
        wasm.officerPlainText().indexOf('안쪽')===-1,format+' cut only the nested table');
      const afterCut=editor.cursor.getPosition();
      check(afterCut.parentParaIndex===t.paraIdx&&afterCut.cellPath?.length===1&&afterCut.cellIndex===0,format+' cut leaves the cursor inside parent '+JSON.stringify(afterCut));
      dispatch('paste',data);await sleep(100);
      check(inner()==='안쪽'&&intact(),format+' paste the cut table back into its parent');
      editor.performUndo();await sleep(100);
      check(!wasm.officerPlainText().includes('안쪽')&&intact(),format+' undo nested table paste');
      editor.performUndo();await sleep(100);
      check(inner()==='안쪽'&&intact(),format+' undo restores nested cells and surrounding content');
    }
    // Copy a real table into a cell. Codes such as sec=0, ppi=0, ci=2
    // can refer to different objects in successive documents.
    for (const format of ['hwp','hwpx']) {
      const bridge=w.officerHwp;
      await bridge.newDocument(format);
      const editor=host.input(), wasm=host.wasm;
      const table=wasm.createTableEx({sectionIdx:0,paraIdx:0,charOffset:0,rowCount:2,colCount:2,colWidths:[9000,9000],rowHeights:[3500,3500],treatAsChar:false});
      const outer=[0,table.paraIdx,table.controlIdx];
      wasm.insertTextInCell(...outer,3,0,0,'안쪽');
      wasm.copyControl(...outer);
      wasm.pasteInternalInCell(...outer,0,0,0);
      wasm.insertTextInCell(...outer,3,0,0,'바깥');
      const path=[{controlIndex:table.controlIdx,cellIndex:0,cellParaIndex:0},{controlIndex:0,cellIndex:3,cellParaIndex:0}];
      const inner=JSON.stringify(path);
      host.eventBus.emit('document-changed');
      await sleep(125);
      const content=()=>wasm.getTextInCellByPath(0,table.paraIdx,inner,0,2);
      const box=()=>wasm.getTableBBox(...outer);
      const position=()=>JSON.stringify(box());
      const offset=()=>wasm.getTablePlacementByPath(0,table.paraIdx,path);
      const rect=()=>wasm.getTableCellBboxesByPath(0,table.paraIdx,inner)[0];
      const select=()=>{editor.cursor.enterTableObjectSelectionDirect(...outer,path);editor.renderTableObjectSelection();host.eventBus.emit('table-object-selection-changed',true);editor.textarea.focus();};
      const press=key=>editor.textarea.dispatchEvent(new w.KeyboardEvent('keydown',{key,code:key,bubbles:true,cancelable:true}));
      check(content()==='안쪽'&&wasm.getTextInCell(...outer,3,0,0,2)==='바깥',format+' has actual nested table');
      const startPosition=position(), origin=offset(), first=rect(), revision=(await bridge.context()).revision;
      const atCell=cell=>{
        const scroll=editor.container.querySelector('#scroll-content'), view=scroll.getBoundingClientRect();
        const scale=editor.viewportManager.getZoom();
        const x=view.left+editor.virtualScroll.getPageLeftResolved(cell.pageIndex,scroll.clientWidth)+(cell.x+cell.w/2)*scale;
        const y=view.top+editor.virtualScroll.getPageOffset(cell.pageIndex)+(cell.y+cell.h/2)*scale;
        return (type,dx,buttons)=>editor.container.dispatchEvent(new w.MouseEvent(type,
          {button:0,buttons,bubbles:true,cancelable:true,clientX:x+dx,clientY:y}));
      };
      const nestedBoxes=wasm.getTableCellBboxesByPath(0,table.paraIdx,inner);
      // Inner table is twice its parent's width. A click in the clipped half
      // belongs to the visible neighbour, and Tab still reaches the offscreen cell.
      const clipped=atCell(nestedBoxes[3]);
      clipped('mousedown',0,1);clipped('mouseup',0,0);await sleep(90);
      const neighbour=editor.cursor.getPosition().cellPath;
      check(neighbour?.length===1&&neighbour[0].cellIndex===1,format+' respect the parent cell clip');
      const click=atCell(nestedBoxes[2]);
      click('mousedown',0,1);click('mouseup',0,0);await sleep(90);
      const visible=editor.cursor.getPosition().cellPath;
      check(visible?.length===2&&visible[1].cellIndex===2,format+' click inside the visible nested cell '+JSON.stringify(visible));
      editor.textarea.focus();press('Tab');await sleep(80);
      const tabbed=editor.cursor.getPosition().cellPath;
      check(tabbed?.length===2&&tabbed[1].cellIndex===3,format+' Tab to clipped nested cell '+JSON.stringify(tabbed));
      editor.textarea.focus();press('Escape');await sleep(80);
      check(editor.cursor.getSelectedTableRef()?.cellPath?.length===2,format+' Escape selects the innermost table');
      press('ArrowRight');await sleep(80);
      const next=(await bridge.context()).revision, moved=offset(), after=rect();
      check(next===revision+1&&startPosition===position()&&moved.horzOffset>origin.horzOffset
        &&after?.x>first.x&&content()==='안쪽',format+' nested arrow preserves parent');
      editor.performUndo();await sleep(85);
      check(offset().horzOffset===origin.horzOffset&&position()===startPosition,format+' Undo restores the inner offset');
      editor.performRedo();await sleep(85);
      check(offset().horzOffset===moved.horzOffset&&position()===startPosition,format+' Redo restores moved inner table');
      const drag=async cancelled=>{
        select();
        const mouse=atCell(rect());
        const revision=(await bridge.context()).revision;
        const initial=offset().horzOffset;
        mouse('mousedown',0,1);
        if(!editor.isMoveDragging || !editor.moveDragState.nestedOrigin)throw Error(format+' did not grab inner table');
        mouse('mousemove',14,1);
        await sleep(100);
        check(offset().horzOffset>initial&&position()===startPosition,format+' preview moves inner table alone');
        check(await bridge.export(format,{recovery:true})===null,format+' skips mid-gesture table recovery');
        if(cancelled)w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        mouse('mouseup',27,0);await sleep(100);
        check((await bridge.context()).revision===revision+Number(!cancelled)&&position()===startPosition,format+' drag commit count '+cancelled);
        check(cancelled?offset().horzOffset===initial:offset().horzOffset>initial,format+' inner table placement '+cancelled);
      };
      await drag(true);await drag(false);
      const final=offset();
      editor.performUndo();await sleep(90);
      check(offset().horzOffset===moved.horzOffset,format+' drag has its own undo');
      editor.performRedo();await sleep(90);
      check(offset().horzOffset===final.horzOffset,format+' drag redo');
      select();press('Delete');await sleep(100);
      let removed=false;try{removed=content()!=='안쪽';}catch{removed=true;}
      check(removed&&wasm.getTextInCell(...outer,3,0,0,2)==='바깥',format+' Delete removes only nested table');
      editor.performUndo();await sleep(110);
      check(content()==='안쪽',format+' Undo restores inner table');
      const output=await bridge.export(format);
      await bridge.load(output.bytes,'중첩표검사.'+format);
      check(content()==='안쪽'&&offset().horzOffset===final.horzOffset&&wasm.getTextInCell(...outer,3,0,0,2)==='바깥',
        format+' reopened nested table text and placement');
      const nextBox=rect(), nextPosition=position(), parentBefore=box(), priorOffset=offset();
      select();press('ArrowDown');await sleep(80);
      const lower=offset(), lowerBox=rect();
      // The parent row may grow to fit the moved child. Its origin must stay fixed.
      check(lower.vertOffset>priorOffset.vertOffset&&parentBefore.x===box().x&&parentBefore.y===box().y&&lowerBox.y>nextBox.y,
        format+' vertical arrow moves only reloaded nested table');
      editor.performUndo();await sleep(90);
      check(offset().vertOffset===priorOffset.vertOffset&&position()===nextPosition,format+' undo restores vertical offset');
      select();press('Backspace');await sleep(90);
      let missing=false;try{missing=content()!=='안쪽';}catch{missing=true;}
      check(missing&&wasm.getTextInCell(...outer,3,0,0,2)==='바깥',format+' Backspace preserves outer table after reload');
      await bridge.newDocument(format);
      const inline=wasm.createTableEx({sectionIdx:0,paraIdx:0,charOffset:0,rowCount:1,colCount:1,treatAsChar:true});
      const owner=[0,inline.paraIdx,inline.controlIdx];
      wasm.copyControl(...owner);wasm.pasteInternalInCell(...owner,0,0,0);
      const inside=[{controlIndex:inline.controlIdx,cellIndex:0,cellParaIndex:0},{controlIndex:0,cellIndex:0,cellParaIndex:0}];
      host.eventBus.emit('document-changed');await sleep(80);
      const inEditor=host.input(), savedAnchor=wasm.getTablePlacementByPath(0,inline.paraIdx,inside);
      const parentAnchor=JSON.stringify(wasm.getTableBBox(...owner)), clean=(await bridge.context()).revision;
      inEditor.cursor.enterTableObjectSelectionDirect(...owner,inside);
      host.eventBus.emit('table-object-selection-changed',true);inEditor.textarea.focus();
      inEditor.textarea.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true,cancelable:true}));
      await sleep(80);
      check(savedAnchor.treatAsChar && clean===(await bridge.context()).revision && parentAnchor===JSON.stringify(wasm.getTableBBox(...owner)),format+' inline object stays in text flow');
      let refused=false;
      try{wasm.setNestedTableOffsetByPath(0,inline.paraIdx,inside.slice(0,1),100,0);}catch{refused=true;}
      check(refused,format+' invalid path cannot move the outer table');
      const cleanFile=await bridge.export(format);
      // A document change can happen before compositionend / mouseup.
      w.document.dispatchEvent(new w.CompositionEvent('compositionstart'));
      await bridge.load(cleanFile.bytes,'같은위치.'+format);
      const reloaded=host.input();
      check(!reloaded.cursor.getSelectedTableRef()&&!reloaded.cursor.isInCellSelectionMode()
        &&!reloaded.cursor.isInPictureObjectSelection()&&!reloaded.cursor.hasSelection(),
        format+' reusing the same control indexes clears previous selections');
      const state=await bridge.context();
      check(!state.canUndo&&!state.dirty&&(await bridge.export(format,{recovery:true}))?.bytes.length>100,
        format+' new document is clean and recovery does not wait for old IME');
    }
    const png=w.Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWBQAAAAASUVORK5CYII='),ch=>ch.charCodeAt(0));
    for (const format of ['hwp','hwpx']) {
      const bridge=w.officerHwp;
      await bridge.newDocument(format);
      const editor=host.input(), wasm=host.wasm;
      const pic=wasm.insertPicture(0,0,0,'[]',png,10000,6800,1,1,'png','그림 이동');
      const ref={sec:0,ppi:pic.paraIdx,ci:pic.controlIdx,type:'image'};
      const coords=()=>{const p=wasm.getPictureProperties(0,ref.ppi,ref.ci);return [p.horzOffset,p.vertOffset,p.width,p.height,p.rotationAngle];};
      wasm.setPictureProperties(0,ref.ppi,ref.ci,{treatAsChar:false,horzOffset:2100,vertOffset:1750});
      host.eventBus.emit('document-changed');
      await sleep(150);
      editor.cursor.enterPictureObjectSelectionDirect(0,ref.ppi,ref.ci,'image');
      editor.renderPictureObjectSelection();
      const pos=()=> {
        const box=editor.findPictureBbox(ref), scroll=editor.container.querySelector('#scroll-content');
        if (!box) throw Error(format+' missing picture layout '+JSON.stringify(pic));
        const rect=scroll.getBoundingClientRect(), zoom=editor.viewportManager.getZoom();
        return {x:rect.left+editor.virtualScroll.getPageLeftResolved(box.pageIndex,scroll.clientWidth)+(box.x+box.w/2)*zoom,
          y:rect.top+editor.virtualScroll.getPageOffset(box.pageIndex)+(box.y+box.h/2)*zoom};
      };
      const initial=coords(),revision=(await bridge.context()).revision;
      await bridge.notifySaved(revision,'동작검사.'+format);
      w.document.dispatchEvent(new w.CompositionEvent('compositionstart'));
      check(await bridge.export(format,{recovery:true})===null,format+' defers recovery during Korean composition');
      w.document.dispatchEvent(new w.CompositionEvent('compositionend'));
      const pointer=(type,p,buttons,button=0)=>editor.container.dispatchEvent(new w.MouseEvent(type,{bubbles:true,cancelable:true,button,buttons,clientX:p.x,clientY:p.y}));
      const start=()=>{const p=pos();pointer('mousedown',p,1);if (!editor.isPictureMoveDragging) throw Error(format+' picture press '+JSON.stringify([initial,p]));return p;};
      const unchanged=async reason=>{
        const ctx=await bridge.context();
        if(JSON.stringify(coords())!==JSON.stringify(initial)||ctx.dirty||ctx.revision!==revision||editor.isPictureMoveDragging||
           editor.isPictureResizeDragging||editor.isPictureRotateDragging)
          throw Error(format+' '+reason+' '+JSON.stringify([initial,coords(),revision,ctx.dirty,ctx.revision,editor.isPictureMoveDragging]));
        check(true,format+' '+reason+' restores picture and clean state');
      };
      for (const reason of ['hover','Escape','menu','blur','parent','export','return','jitter','recovery']) {
        const p=start(),to={x:p.x+(reason==='jitter'?1:27),y:p.y+1};
        pointer('mousemove',to,1);await sleep(80);
        if (reason!=='jitter' && coords()[0]===initial[0]) throw Error(format+' missing live preview '+reason);
        if(reason==='hover')pointer('mousemove',{x:p.x+70,y:p.y+50},0);
        if(reason==='Escape')w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        if(reason==='menu')pointer('contextmenu',to,2,2);
        if(reason==='blur')w.dispatchEvent(new w.Event('blur'));
        if(reason==='parent')window.dispatchEvent(new MouseEvent('mouseup',{button:0}));
        if(reason==='export')await bridge.export(format);
        if(reason==='recovery'){
          const live=coords();
          const deferred=await bridge.export(format,{recovery:true});
          check(deferred===null&&editor.isPictureMoveDragging&&JSON.stringify(coords())===JSON.stringify(live),
            format+' recovery leaves the live drag in progress');
          w.dispatchEvent(new w.Event('blur'));
        }
        pointer('mouseup',reason==='return'?p:to,0);await sleep(65);
        await unchanged(reason);
        if(reason==='menu')w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      }
      for(const dir of ['se','rotate']){
        editor.renderPictureObjectSelection();
        const handle=editor.pictureObjectRenderer.handles.find(h=>h.dir===dir);
        if(!handle)throw Error(format+' missing picture handle '+dir);
        const r=editor.container.querySelector('#scroll-content').getBoundingClientRect();
        const p={x:r.left+handle.cx,y:r.top+handle.cy},to={x:p.x+38,y:p.y+18};
        pointer('mousedown',p,1);pointer('mousemove',to,1);await sleep(100);
        const index=dir==='se'?2:4;
        check(coords()[index]!==initial[index],format+' live '+dir+' geometry');
        w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        pointer('mouseup',to,0);await sleep(65);
        await unchanged(dir);
      }
      const p=start(),to={x:p.x+32,y:p.y+16};
      pointer('mousemove',{x:p.x+10,y:p.y+8},1);pointer('mouseup',to,0);await sleep(100);
      const final=coords(), ctx=await bridge.context();
      check(final[0]>initial[0] && final[1]>initial[1] && ctx.dirty && ctx.revision===revision+1,format+' real release commits exactly once');
      const recovery=await bridge.export(format,{recovery:true});
      check(recovery?.bytes.length>100 && recovery.revision===ctx.revision,format+' recovery resumes after commit');
      const output=await bridge.export(format);
      await bridge.load(output.bytes,'그림검사.'+format);
      const loaded=coords();
      check(loaded.every((v,i)=>v===final[i]),format+' picture geometry survives save and reopen');
    }
    // A real long selection must remain complete while only its nearby
    // paragraphs are queried and painted (edwardkim/rhwp 7f025f16).
    await w.officerHwp.newDocument('hwpx');
    const input2=host.input(),paper=host.wasm;
    const paste=new w.DataTransfer(),count=700;
    paste.setData('text/plain',Array.from({length:count},(_,i)=>'검토 문단 '+(i+1)+' · 줄 간격과 범위 선택').join('\n'));
    input2.textarea.focus();
    input2.textarea.dispatchEvent(new w.ClipboardEvent('paste',{clipboardData:paste,bubbles:true,cancelable:true}));
    for(let i=0;i<160&&paper.getParagraphCount(0)<count;i++)await sleep(40);
    await sleep(400);
    check(paper.getParagraphCount(0)===count&&paper.pageCount>10,'multi-page Korean paste '+paper.getParagraphCount(0)+' paragraphs '+paper.pageCount+' pages');
    const queried=[],engine=paper.doc,full=engine.getSelectionRects;
    engine.getSelectionRects=function(...args){queried.push(args[3]-args[1]);return full.apply(this,args);};
    const scroll=input2.virtualScroll,vm=input2.viewportManager;
    input2.cursor.moveTo(pos(0));vm.setScrollTop(0);await sleep(250);
    await w.officerHwp.command('edit:select-all');await sleep(200);
    const original=input2.cursor.getSelectionOrdered();
    check(original.start.paragraphIndex===0&&original.end.paragraphIndex===count-1,'select all includes last paragraph');
    const rects=JSON.parse(full.call(engine,0,0,0,count-1,original.end.charOffset));
    for(const page of [0,Math.floor(paper.pageCount/2),paper.pageCount-1,0]){
      vm.setScrollTop(scroll.getPageOffset(page));await sleep(320);
      const doc=w.document.getElementById('scroll-content'),zoom=vm.getZoom();
      const {width,height}=vm.getViewportSize();
      const visible=scroll.getVisiblePages(vm.getScrollY(),height,vm.getScrollX(),width);
      const expected=rects.filter(r=>visible.includes(r.pageIndex));
      const actual=[...doc.querySelectorAll('.selection-highlight')].filter(el=>el.style.display!=='none');
      const matches=r=>actual.some(el=>Math.abs(parseFloat(el.style.top)-scroll.getPageOffset(r.pageIndex)-r.y*zoom)<1&&
        Math.abs(parseFloat(el.style.left)-scroll.getPageLeftResolved(r.pageIndex,doc.clientWidth)-r.x*zoom)<1&&
        Math.abs(parseFloat(el.style.width)-r.width*zoom)<1&&Math.abs(parseFloat(el.style.height)-r.height*zoom)<1);
      check(expected.length>0&&expected.every(matches)&&actual.length<rects.length/2,'visible selection '+page+' ('+actual.length+' of '+rects.length+')');
      check(JSON.stringify(original)===JSON.stringify(input2.cursor.getSelectionOrdered()),'scroll preserves selection '+page);
    }
    check(queried.length>0&&Math.max(...queried)<count/2,'no off-screen full scan, widest query '+Math.max(...queried));
    engine.getSelectionRects=full;
    for (const lang of ['en','ko']){
      await w.officerHwp.command('tool:display-language');await sleep(80);
      const select=w.document.getElementById('opt-display-language');
      check(select?.options.length===3&&select.value===(lang==='en'?'ko':'en'),'language picker default '+select?.value);
      select.value=lang;select.dispatchEvent(new w.Event('change',{bubbles:true}));
      const ok=w.document.querySelector('.dialog-btn-primary');
      check(ok?.textContent===(lang==='en'?'확인':'OK'),'confirmed localized dialog '+lang);
      ok.click();await sleep(80);
      check(w.localStorage.getItem('rhwp-locale')===lang,'language persisted '+lang);
      const next=w.document;f.src=f.src;
      for(let i=0;i<240;i++){await sleep(75);w=f.contentWindow;if(w.document!==next&&w.officerHwp&&w.__dragHost)break;}
      await w.officerHwp.ready;await w.officerHwp.newDocument('hwpx');
      check(w.document.documentElement.lang===lang,'localized next editor '+lang);
    }
  })().catch(e=>errors.push(String(e)+String(e.stack||""))).finally(()=>{window.officerPdfResult={checks,errors};});`;
  await writeFile(join(temp,'harness.html'),`<!doctype html><meta charset="utf-8"><iframe style="width:900px;height:800px" src="/index.html?chrome=embed&renderer=canvas2d"></iframe><script>${script}</script>`);
  server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');const p=resolve(temp,'.'+decodeURIComponent(url.pathname));if(!p.startsWith(temp+'/'))throw Error();res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.woff2':'font/woff2','.wasm':'application/wasm'})[extname(p)]||'application/octet-stream');res.end(await readFile(p));}catch{res.writeHead(404);res.end();}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const result=join(temp,'result.json');
  await new Promise((resolve,reject)=>{const child=spawn('swift',[join(root,'scripts/test-pdf-runtime-webkit.swift'),`http://127.0.0.1:${server.address().port}/harness.html`,result,'--frames'],{stdio:'inherit'});child.once('error',reject);child.once('exit',c=>c===0?resolve():reject(Error('WebKit exit '+c)));});
  const report=JSON.parse(await readFile(result,'utf8'));if(report.errors.length)throw Error(report.errors.join('\n'));
} finally {if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(temp,{recursive:true,force:true});}

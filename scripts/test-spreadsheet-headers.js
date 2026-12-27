import JSZip from 'jszip';

// Dispatch through the canvas. The context menu can take the release away
// from WebKit, so a canvas down/up pair alone does not reproduce the bug.
function gridInput(api) {
  const sheet = api.getActiveWorkbook().getActiveSheet();
  const render = window.__officerTestRender(), scene = render.scene;
  const canvas = render.engine.getCanvas().getCanvasEle();
  const rect = canvas.getBoundingClientRect();
  function position(row, col, header, edge = false) {
    const skeleton = render.mainComponent.getSkeleton();
    const cell = skeleton.getNoMergeCellWithCoordByIndex(row - 1, col - 1);
    const x = edge ? cell.endX - 1 : (cell.startX + cell.endX) * .5;
    const y = edge ? cell.endY - 1 : (cell.startY + cell.endY) * .5;
    return {
      clientX: rect.left + scene.scaleX * (header === 'row' ? skeleton.rowHeaderWidth / 2 : x),
      clientY: rect.top + scene.scaleY * (header === 'col' ? skeleton.columnHeaderHeight / 2 : y),
    };
  }
  function send(type, point, options = {}, target = canvas) {
    const EventType = type === 'contextmenu' ? MouseEvent : PointerEvent;
    target.dispatchEvent(new EventType(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true,
      button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerdown' ? 1 : 0,
      bubbles: true, cancelable: true, ...point, ...options }));
  }
  const click = point => { send('pointerdown', point); send('pointerup', point); };
  const selection = () => JSON.stringify(sheet.getActiveRange().getRange());
  const values = () => JSON.stringify([sheet.getRange('A1:H16').getValues(), sheet.getRange('A1:H16').getFormulas()]);
  function handle(fill) {
    const cell = render.mainComponent.getSkeleton().getNoMergeCellWithCoordByIndex(fill ? 2 : 1, fill ? 2 : 1);
    return {
      clientX: rect.left + scene.scaleX * (fill ? cell.endX : cell.startX),
      clientY: rect.top + scene.scaleY * (fill ? cell.endY : cell.startY + 7),
    };
  }
  return { sheet, scene, position, send, click, selection, values, handle };
}

// A rendered menu follows the pointer event asynchronously. Check the
// pointer/resize state on its original schedule, then wait for this specific
// render on separators too. Do not repeat the gesture or open a menu in code.
async function waitForMenu(wait) {
  for (let retry = 0; retry < 30 && !window.__officerTestContextMenu(); retry++) await wait(30);
  return window.__officerTestContextMenu();
}

async function checkNativeHeaders(api, wait) {
  const {sheet, scene, position, selection, values, send} = gridInput(api);
  const pointer = (action, point) => window.webkit.messageHandlers.headerClick.postMessage({...point, action});
  const events = [], original = values();
  const record = e => {
    if (e.isTrusted) events.push([e.type, e.button, e.buttons, e.ctrlKey, e.target.tagName]);
  };
  const types = ['pointerdown', 'mousedown', 'contextmenu', 'pointerup', 'pointermove'];
  types.forEach(type => window.addEventListener(type, record, true));
  let count = 0;
  try {
    for (const [axis, multi] of [['row', false], ['col', false], ['row', true], ['col', true]]) {
      const at = position(9, 4, axis);
      const cell = position(4, 2);
      for (const action of ['right', 'control']) {
        events.length = 0;
        sheet.setActiveRange(sheet.getRange('A1'));
        await wait(40);
        if (multi) {
          // Off-screen NSEvents cannot hold the physical mouse button. Select
          // the group via the real canvas handlers, then use AppKit for menus.
          const first = position(axis === 'row' ? 8 : 9, axis === 'col' ? 3 : 4, axis);
          const last = position(axis === 'row' ? 10 : 9, axis === 'col' ? 5 : 4, axis);
          send('pointermove', first);
          send('pointerdown', first);
          send('pointermove', last, {buttons:1});
          send('pointerup', last);
        } else {
          await pointer('left', at);
        }
        await wait(90);
        const range = sheet.getActiveRange().getRange();
        const start = axis === 'row' ? range.startRow : range.startColumn;
        const end = axis === 'row' ? range.endRow : range.endColumn;
        const index = axis === 'row' ? 8 : 3;
        if (!range.rangeType || start !== index - Number(multi) || end !== index + Number(multi)) {
          throw Error('Native header click ' + JSON.stringify({axis, at, events, range}));
        }
        const prior = selection();
        events.length = 0;
        await pointer(action, at);
        const menu = await waitForMenu(wait);
        await pointer('hover', cell);
        await wait(70);
        if (!menu || !scene.objectsEvented || selection() !== prior || values() !== original ||
            !events.some(([type, button, , ctrl]) => type === 'pointerdown' && (button === 2 || ctrl)) ||
            !events.some(([type, , buttons]) => type === 'pointermove' && !buttons)) {
          throw Error('Native header menu ' + JSON.stringify({axis, action, prior, selected:selection(), menu, events}));
        }
        window.__officerTestHideMenu();
        await wait(60);
        await pointer('left', cell);
        await wait(70);
        const next = sheet.getActiveRange().getRange();
        if (next.startRow !== 3 || next.endRow !== 3 || next.startColumn !== 1 || next.endColumn !== 1 ||
            values() !== original) throw Error('Native click after menu ' + JSON.stringify({axis, action, next, events}));
        count++;
      }
    }
  } finally { types.forEach(type => window.removeEventListener(type, record, true)); }
  return count;
}

export async function checkSpreadsheetHeaders({ bridge, api, bytes, name, mutations, wait, gestureBytes }) {
  await bridge.load(new Uint8Array(bytes), name);
  await bridge.setZoom(.9);
  const source = await bridge.snapshot();
  await wait(100);
  const { sheet, scene, position, send, click, selection, values } = gridInput(api);
  let headerGestures = 0;
  const before = bridge.context(), originalCells = values();
  const nativeHeaders = await checkNativeHeaders(api, wait);
  if ('warnings' in before || document.querySelector('#sheet-warning')) throw Error('Internal diagnostics reached the spreadsheet UI');
  if (source.custom?.officer?.preservation && !before.requiresCopy) throw Error('Lost the copy-only flag');
  for (const [axis, range, row, col] of [
    ['row', '12:12', 12, 1], ['col', 'D:D', 1, 4],
    ['row', '8:10', 9, 1], ['col', 'C:E', 1, 4],
  ]) {
    const head = position(row, col, axis), target = position(6, 2);
    const multi = range === '8:10' || range === 'C:E';
    for (const [ending, gesture] of [
      ['outside', {button: 2, buttons: 2}],
      ['lost', {button: 2, buttons: 2}],
      ['canvas', {button: 2, buttons: 2}],
      ['control', {button: 0, buttons: 1, ctrlKey: true}],
      ['held', {button: 2, buttons: 2}],
      ['unselected', {button: 2, buttons: 2}],
    ]) {
      if (multi && ending === 'unselected') continue;
      sheet.setActiveRange(sheet.getRange('A1'));
      await wait(35);
      const at = delta => position(axis === 'row' ? row + delta : row, axis === 'col' ? col + delta : col, axis);
      const first = multi ? at(-1) : head, last = multi ? at(1) : head;
      if (ending !== 'unselected') {
        send('pointermove', first);
        send('pointerdown', first);
        if (multi) send('pointermove', last, { buttons: 1 });
        send('pointerup', last);
        await wait(55);
      }
      const prior = selection(), offset = mutations.length;
      send('pointermove', head);
      send('pointerdown', head, gesture);
      const captured = !scene.objectsEvented;
      send('contextmenu', head, gesture);
      if (ending === 'outside') send('pointerup', head, {...gesture, buttons: 0}, document.body);
      if (ending === 'canvas') send('pointerup', head, {...gesture, buttons: 0});
      const menu = await waitForMenu(wait);
      const start = selection(), selected = sheet.getActiveRange().getRange();
      const index = (axis === 'row' ? row : col) - 1;
      const [from, to] = axis === 'row' ? [selected.startRow, selected.endRow] : [selected.startColumn, selected.endColumn];
      if (!selected.rangeType || from !== index - Number(multi) || to !== index + Number(multi)
        || (ending !== 'unselected' && prior !== start)) throw Error('Wrong header selection ' + JSON.stringify({range, prior, start}));
      if (ending === 'held') {
        send('pointermove', target, {buttons: 2});
        send('pointerup', target, {button: 2});
      }
      send('pointermove', target);
      await wait(35);
      const activeOnHover = !scene.objectsEvented, selectionChanged = selection() !== start;
      click(target);
      await wait(65);
      const edits = mutations.slice(offset).map(e => e.id).filter(id => /move-rows|move-columns|move-cols/.test(id));
      const changed = values() !== originalCells, state = bridge.context();
      const report = {axis, range, ending, menu, captured, activeOnHover, head, start, actions: mutations.slice(offset).map(e=>e.id), selectionChanged, changed, edits,
        revisionChanged: state.revision !== before.revision, dirty: state.dirty};
      if (captured || !menu || activeOnHover || selectionChanged || changed || edits.length ||
          report.revisionChanged || state.dirty || !scene.objectsEvented) {
        throw Error('Header context menu: ' + JSON.stringify(report));
      }
      headerGestures++;
      window.__officerTestHideMenu();
      await wait(40);
    }
  }
  const recovery = await bridge.export({recovery: true});
  if (!recovery || 'warnings' in recovery || recovery.bytes.length !== bytes.length || recovery.bytes.some((b, i) => b !== bytes[i])) {
    throw Error('Right-click changed the recovery workbook');
  }
  const protectedInput = !!source.custom?.officer?.preservation;
  if (protectedInput) {
    sheet.setActiveRange(sheet.getRange('A14'));
    await bridge.command('row-before');
    const saved = await bridge.export();
    if (!saved?.bytes?.length || !bridge.context().dirty || 'warnings' in saved ||
      'warnings' in bridge.context() || document.querySelector('#sheet-warning')) {
      throw Error('Insert row failed or exposed internal diagnostics');
    }
    const after = await JSZip.loadAsync(saved.bytes), before = await JSZip.loadAsync(new Uint8Array(bytes));
    for(const path of Object.keys(before.files)) if (/^xl\/(media|drawings|tables|charts)\/.+/.test(path) && !before.files[path].dir && !after.file(path)) throw Error('Lost object '+path);
    const frozen = sheet.getFrozenRows();
    if (frozen > 0) {
      sheet.setActiveRange(sheet.getRange('A1:A2'));
      await bridge.command('row-before');
      const expanded = await bridge.export();
      await bridge.load(expanded.bytes, name);
      const reopened = api.getActiveWorkbook().getActiveSheet();
      if (reopened.getFrozenRows() !== frozen+2) throw Error('Frozen header did not follow inserted rows');
      reopened.setActiveRange(reopened.getRange('A1:A2'));
      await bridge.command('row-delete');
      const restored = await bridge.export();
      await bridge.load(restored.bytes, name);
      if (api.getActiveWorkbook().getActiveSheet().getFrozenRows() !== frozen) throw Error('Frozen header did not follow deleted rows');
    }
  }
  const primary = await checkPrimaryDrag({bridge, api, wait});
  await checkFreezeBars({bridge, api, wait});
  const handles = await checkCellHandles({bridge, api, wait, gestureBytes});
  const structure = await checkStructuralSave({bridge, api, wait, gestureBytes});
  return {headerGestures, nativeHeaders, handles, structure, unchangedRecovery: true, revisionUnchanged: true, guardedSave: protectedInput, freezeBars: true, ...primary};
}

async function checkStructuralSave({bridge, api, wait, gestureBytes}) {
  const name='표 구조 확인.xlsx';
  await bridge.load(new Uint8Array(gestureBytes),name);
  const sheet=()=>api.getActiveWorkbook().getActiveSheet();
  const perform=async(address,command)=>{
    sheet().setActiveRange(sheet().getRange(address));
    await bridge.command(command);
    await wait(50);
  };
  const inspect=async(expected,columns,recovery=false)=>{
    const result=await bridge.export({recovery});
    const zip=await JSZip.loadAsync(result.bytes);
    const xml=new DOMParser().parseFromString(await zip.file('xl/tables/table1.xml').async('string'),'application/xml');
    const names=Array.from(xml.getElementsByTagNameNS('*','tableColumn'),e=>e.getAttribute('name'));
    if(xml.documentElement.getAttribute('ref')!==expected || names.join(',')!==columns ||
        xml.getElementsByTagNameNS('*','autoFilter')[0]?.getAttribute('ref')!==expected) throw Error('Incorrect Excel table: '+expected+' '+names);
    return result;
  };
  await perform('E12','row-add');
  await perform('F12','col-before');
  sheet().getRange('F12').setValue('구분');
  sheet().getRange('E13:G13').setValues([['신규','현장',43]]);
  await inspect('E12:G15','제목,구분,수량',true);
  const first=await inspect('E12:G15','제목,구분,수량');
  if (!bridge.notifySaved(first.revision,name) || bridge.context().dirty) throw Error('Dirty after saving the expanded table');
  await perform('E14','row-delete');
  await perform('F12','col-delete');
  await inspect('E12:F14','제목,수량');
  await bridge.command('undo');await wait(100);
  await inspect('E12:G14','제목,구분,수량');
  await bridge.command('redo');await wait(100);
  const second=await inspect('E12:F14','제목,수량');
  await bridge.load(second.bytes,name);
  if (sheet().getRange('E13').getValue()!=='신규' || sheet().getRange('F13').getValue()!==43 ||
      sheet().getRange('F14').getValue()!==32) throw Error('Table row lost across two saves');
  await perform('A1','row-before');await perform('A1','col-add');
  const third=await inspect('F13:G15','제목,수량');
  await bridge.load(third.bytes,name);
  if (sheet().getRange('F14').getValue()!=='신규'||sheet().getRange('G14').getValue()!==43) throw Error('Reopened table did not move with inserts');
  return {insert:true,delete:true,recovery:true,undoRedo:true,savedTwice:true,reopened:true};
}

async function checkPrimaryDrag({bridge, api, wait}) {
  let cancelled = 0, moved = 0, resized = 0;
  for (const axis of ['row', 'col']) {
    // Use a disposable, unprotected sheet for real edits.
    await bridge.newDocument();
    if (bridge.context().requiresCopy) throw Error('New document inherited the previous save restriction');
    await bridge.setZoom(axis === 'row' ? 1 : 1.25);
    const {sheet, scene, position, send, click, values} = gridInput(api);
    sheet.getRange('A1:H16').setValues(Array.from({length:16},(_,r)=>Array.from({length:8},(_,c)=>'칸'+[r+1,c+1].join('-'))));
    await wait(100);
    const head = position(10, 4, axis), dest = position(5, 2), saved = values();
    const initial = bridge.context().revision;
    for (const ending of ['hover','cancel','blur','menu','escape','lost-capture','chord','other-pointer','return','release-at-origin','commit']) {
      sheet.setActiveRange(sheet.getRange('A1'));
      await wait(30);
      send('pointermove',head);
      click(head);
      await wait(35);
      send('pointerdown',head);
      if (scene.objectsEvented) throw Error('Left press did not capture ' + axis);
      send('pointermove',dest,{buttons:1});
      await wait(20);
      switch (ending) {
        case 'hover': send('pointermove',dest); break;
        case 'cancel': send('pointercancel',dest); break;
        case 'blur': window.dispatchEvent(new Event('blur')); break;
        case 'menu': send('contextmenu',dest,{button:2,buttons:2}); break;
        case 'escape': document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); break;
        case 'lost-capture': send('lostpointercapture',dest); break;
        case 'chord': send('pointermove',dest,{buttons:3}); break;
        case 'other-pointer': send('pointerup',dest,{pointerId:2}); break;
        case 'return': send('pointermove',head,{buttons:1}); send('pointerup',head); break;
        case 'release-at-origin': send('pointerup',head); break;
        case 'commit': send('pointerup',dest); break;
      }
      await wait(55);
      if (!scene.objectsEvented) throw Error('Drag stayed active after ' + ending);
      if (ending === 'commit') {
        const result = sheet.getRange('B5').getValue();
        if (result !== (axis === 'row' ? '칸10-2' : '칸5-4')) throw Error('Left drag did not move ' + axis + ': ' + result);
        moved++;
      } else {
        if (values() !== saved || bridge.context().revision !== initial) throw Error('Cancelled drag changed ' + axis + ' after ' + ending);
        cancelled++;
      }
    }
    sheet.setActiveRange(sheet.getRange('A1'));
    const size = () => axis === 'row' ? sheet.getRowHeight(9) : sheet.getColumnWidth(3);
    const startSize = size(), handle = position(10, 4, axis, true);
    const dragged = {...handle};
    dragged[axis === 'row' ? 'clientY' : 'clientX'] += 35;
    for (const mode of ['right','cancel','release-at-origin','resize']) {
      send('pointermove',head);
      send('pointermove',handle);
      await wait(40);
      const right = mode === 'right';
      send('pointerdown',handle,right ? {button:2,buttons:2} : {});
      if (scene.objectsEvented !== right) throw Error('Resize capture ' + axis + ' ' + mode);
      send('pointermove',dragged,{buttons:right ? 2 : 1});
      send(mode === 'cancel' ? 'pointercancel' : 'pointerup',mode==='release-at-origin'?handle:dragged,{button:right ? 2 : 0});
      await wait(65);
      if (!scene.objectsEvented || (mode === 'resize' ? size() <= startSize : size() !== startSize)) {
        throw Error('Resize mismatch ' + JSON.stringify({axis, mode, startSize, actual:size()}));
      }
      if (right) {
        if (!await waitForMenu(wait)) throw Error('No menu on ' + axis + ' separator');
        window.__officerTestHideMenu();
      }
    }
    resized++;
  }
  return {cancelled, moved, resized};
}

async function checkFreezeBars({bridge, api, wait}) {
  await bridge.newDocument();
  await bridge.setZoom(1);
  const {sheet, scene, position, send} = gridInput(api);
  sheet.setFrozenRows(4);
  sheet.setFrozenColumns(3);
  await wait(120);
  for (const axis of ['row', 'col']) {
    const count = () => axis === 'row' ? sheet.getFrozenRows() : sheet.getFrozenColumns();
    const start = count(), dest = position(8, 6);
    for (const mode of ['menu', 'cancel', 'release-at-origin', 'move']) {
      const head = position(4, 3, axis, true), menu = mode === 'menu';
      const handle = scene.getObject(axis === 'row' ? '__SpreadsheetFreezeRowHeaderName__' : '__SpreadsheetFreezeColumnHeaderName__');
      let hit = false;
      const listener = handle.onPointerDown$.subscribeEvent(() => { hit = true; });
      send('pointerdown', head, menu ? {button:2, buttons:2} : {});
      listener.unsubscribe();
      if (!hit || scene.objectsEvented !== menu) throw Error('Wrong freeze handle capture ' + axis + ' ' + mode);
      send('pointermove', dest, {buttons:menu ? 0 : 1});
      send(mode === 'cancel' ? 'pointercancel' : 'pointerup', mode==='release-at-origin'?head:dest, {button:menu ? 2 : 0});
      await wait(85);
      if (!scene.objectsEvented || (mode === 'move' ? count() <= start : count() !== start)) {
        throw Error('Freeze count mismatch ' + JSON.stringify({axis, mode, start, actual:count()}));
      }
      if (menu) {
        if (!await waitForMenu(wait)) throw Error('No context menu at freeze bar ' + axis);
        window.__officerTestHideMenu();
      }
    }
  }
}

// Exercise real canvas hit testing, including the 90% zoom used at startup.
// A released cursor or a hidden helper alone proves nothing about cell data.
async function checkCellHandles({bridge,api,wait,gestureBytes}) {
  const name = '드래그.xlsx', bytes = new Uint8Array(gestureBytes);
  await bridge.load(bytes, name);
  await bridge.setZoom(.9);
  await wait(110);
  const g = gridInput(api);
  let cancelled = 0;
  async function gesture(grid, fill, ending) {
    const {sheet,scene,handle,position,send,values} = grid;
    sheet.setActiveRange(sheet.getRange('B2:C3')); await wait(55);
    const start = handle(fill), far = fill ? position(7,3) : position(6,5);
    const near = {clientX:start.clientX - Number(!fill), clientY:start.clientY + Number(fill)};
    const before = values(), rev = bridge.context().revision;
    send('pointermove', start);
    send('pointerdown', start);
    if (scene.objectsEvented) throw Error('Missed ' + (fill ? 'fill' : 'border') + ' handle');
    if (ending !== 'click') send('pointermove', ending === 'jitter' ? near : far, {buttons:1});
    await wait(36);
    switch (ending) {
      case 'dispose': {
        // A formula range or another selection can replace the live control
        // while a button is held. Its pointer-up subscription is now gone.
        const controls=window.__officerTestSelection();
        if(!controls.getSelectionControls().some(c=>c._controlExtension?._scenePointerUpSub))throw Error('Missing active selection drag');
        controls._clearAllSelectionControls();
        if(!scene.objectsEvented)throw Error('Disposed selection left scene pointer input disabled, fill='+fill);
        break;
      }
      case 'escape': document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); break;
      case 'blur': window.dispatchEvent(new Event('blur')); break;
      case 'hover': send('pointermove',position(11,4)); break;
      case 'cancel': send('pointercancel',far); break;
      case 'lost': send('lostpointercapture',far); break;
      case 'context': send('contextmenu',far,{button:2,buttons:2}); break;
      case 'new-press': send('pointerdown',position(8,7)); break;
      case 'chord': send('pointermove',far,{buttons:3}); break;
      case 'other': send('pointerup',far,{pointerId:2}); break;
      case 'return': send('pointermove',start,{buttons:1}); break;
    }
    const up = ending === 'click' || ending === 'return' || ending === 'release-at-origin' ? start : ending === 'jitter' ? near : far;
    send('pointerup',up,{},ending === 'outside' ? document.body : undefined);
    await wait(110);
    if (!scene.objectsEvented) throw Error('Stuck handle ' + ending);
    if (ending !== 'commit' && ending !== 'outside') {
      if (values() !== before || bridge.context().revision !== rev) throw Error('Changed cells on ' + ending + ', fill=' + fill);
      cancelled++;
    }
    window.__officerTestHideMenu();
  }
  for (const fill of [false,true]) {
    for (const ending of ['click','jitter','escape','blur','hover','cancel','lost','context','new-press','chord','other','return','release-at-origin','dispose']) {
      await gesture(g,fill,ending);
    }
  }
  for (const recovery of [true,false]) {
    const result=await bridge.export({recovery});
    if (bridge.context().dirty || !result || result.bytes.length !== bytes.length || result.bytes.some((v,i)=>v!==bytes[i])) {
      throw Error('Cancelled drag changed saved bytes, recovery=' + recovery);
    }
  }
  // Earlier edits must survive both a cancellation and a later move + undo.
  g.sheet.getRange('G11').setValue('앞서 입력한 내용');
  g.sheet.getRange('C5').setValue(937);
  await api.getFormula().onCalculationResultApplied(5000);
  const original = g.values();
  await gesture(g,true,'escape');
  await gesture(g,false,'jitter');
  await gesture(g,false,'commit');
  const blocked=async()=>{if (await bridge.export().then(()=>true,()=>false)) throw Error('Unsafe move saved');};
  if(g.sheet.getRange('E6').getValue()!=='월'||g.sheet.getRange('H9').getFormula()!=='=SUM(F6:F7)')throw Error('Broken range move');
  await blocked();
  await bridge.command('undo'); await wait(100);
  await api.getFormula().onCalculationResultApplied(5000);
  if (g.values()!==original) throw Error('Undo lost original values or formulas: '+JSON.stringify([original,g.values()]));
  if (!(await bridge.export({recovery:true}))) throw Error('Undo blocked recovery');
  await bridge.command('redo'); await wait(100);
  await blocked();
  await bridge.command('undo'); await wait(100);
  const saved=await bridge.export();
  await bridge.load(saved.bytes,name); await wait(120);
  const restored=gridInput(api);
  if(!bridge.context().requiresCopy || restored.values()!==original) throw Error('Undo or reload lost the table, edits or formulas');
  await gesture(restored,true,'outside');
  if(restored.sheet.getRange('C7').getValue()!==600)throw Error('Auto fill no longer commits');
  await bridge.command('undo');await wait(110);
  if(restored.values()!==original)throw Error('Undo did not recover replaced cell');
  return {cancelled,normalMove:true,normalFill:true,recovery:true,undoRedo:true,reopened:true};
}

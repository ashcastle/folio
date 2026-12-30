import { spreadsheetDataCompat, fixNameBox, fixNameHints } from './spreadsheet-data-compat.mjs';

// The formula editor shapes East Asian letters one UTF-16 code unit at a
// time. Draw modern Hangul as a single syllable but map each glyph back to
// the original unit count, even after a surrogate pair.
export function formulaHangul(content) {
  if (!/[\u1161-\u1175\u11a8-\u11c2]/.test(content)) return;
  const plan = new Map();
  for (const {0:raw,index} of content.matchAll(/[\u1100-\u1112][\u1161-\u1175][\u11a8-\u11c2]?|[\uac00-\ud7a3][\u11a8-\u11c2]/g)) {
    const display = raw.normalize('NFC');
    if (display.length !== 1) continue;
    plan.set(index,{raw,display});
    for (let j = 1; j < raw.length; j++) plan.set(index+j,null);
  }
  return plan;
}
// The header controllers listen alongside the regular selection and menu
// handlers. Do not consume the event or open a second menu. On handles only,
// forward a secondary click to the header/grid obscured by the hit area.
function patchHeaderGestures(code) {
  for (const kind of ['Move', 'Resize', 'Freeze']) {
    const name = 'Header' + kind + 'RenderController';
    const start = code.indexOf('let ' + name + ' = class '), end = code.indexOf('\n' + name + ' = __decorate', start);
    if (start < 0 || end < 0) throw new Error('Review Univer ' + name);
    let body = code.slice(start, end);
    const replace = (from, to) => {
      if (body.split(from).length !== 2) throw new Error('Review Univer ' + name + ': ' + from);
      body = body.replace(from, () => to);
    };
    const after = (anchor, check) => replace(anchor, anchor + '\n' + check);
    const forward = (target) => `if (!isPrimarySheetPress(evt)) {
      if (evt.button === 2 || (evt.button === 0 && evt.ctrlKey)) ${target}?.onPointerDown$.emitEvent(evt);
      return;
    }`;
    const move = kind === 'Move' ? '_dragHeaderMoveSub' : '_scenePointerMoveSub';
    const moveStart = 'this.' + move + ' = scene.onPointerMove$.subscribeEvent((moveEvt) => {';
    const axis = kind === 'Freeze' ? 'freezeDirectionType === 0' : kind === 'Move' ? 'initialType === RANGE_TYPE.ROW' : 'initialType === 0';
    // WebKit can coalesce the last move into pointerup. A stale target must
    // never win over a release back on the original header or handle.
    const cancelled = `!officerDragged || !commitsSheetDrag(evt, upEvt) ||
      !hasSheetDragDistance(evt, upEvt, ${axis} ? 'row' : 'column')`;
    replace(moveStart, `let officerDragged = false;
      ${moveStart}
      if (!isHeldSheetPointer(evt, moveEvt)) { scene.onPointerUp$.emitEvent(moveEvt); return; }
      officerDragged = hasSheetDragDistance(evt, moveEvt, ${axis} ? 'row' : 'column');`);
    if (kind !== 'Move') {
      replace('this._scenePointerUpSub = scene.onPointerUp$.subscribeEvent(() => {',
        'this._scenePointerUpSub = scene.onPointerUp$.subscribeEvent((upEvt) => {');
    }
    if (kind === 'Move') {
      after('_onPointerDown(evt, state, initialType) {', 'if (!isPrimarySheetPress(evt)) return;');
      replace('this._startDragging(newEvtOffsetX, newEvtOffsetY, matchSelectionData, scrollType, initialType);',
        'this._startDragging(newEvtOffsetX, newEvtOffsetY, matchSelectionData, scrollType, initialType, evt);');
      replace('_startDragging(newEvtOffsetX, newEvtOffsetY, matchSelectionData, scrollType, initialType) {',
        '_startDragging(newEvtOffsetX, newEvtOffsetY, matchSelectionData, scrollType, initialType, evt) {');
      replace('subscribeEvent(() => this._onPointerUp(initialType))',
        'subscribeEvent((upEvt) => this._onPointerUp(initialType, evt, upEvt, officerDragged))');
      replace('_onPointerUp(initialType) {','_onPointerUp(initialType, evt, upEvt, officerDragged) {');
      // Ignore trackpad jitter. Moving back over the source must also clear a
      // previously computed destination before a release can commit it.
      replace('initScrollTimer();', 'if (!scrollTimerInitd && !officerDragged) return; initScrollTimer();');
      after('const HEADER_MOVE_CONTROLLER_LINE_SIZE_SCALE = HEADER_MOVE_CONTROLLER_LINE_SIZE / scale;',
        `if (initialType === RANGE_TYPE.ROW ? row >= selectedStartRow && row <= selectedEndRow
          : column >= selectedStartColumn && column <= selectedEndColumn) {
          this._changeToRow = this._changeToColumn = -1;
          this._moveHelperLineShape?.hide();
          return;
        }`);
      const selections = 'const selections = this._workbookSelections.getCurrentSelections();';
      replace(selections,
        `if (${cancelled}) {
          this._changeFromRow = this._changeToRow = this._changeFromColumn = this._changeToColumn = -1;
          return;
        }
        ${selections}`);
    } else if (kind === 'Resize') {
      after('eventBindingObject.onPointerDown$.subscribeEvent((evt) => {',
        forward('this._context.components.get(initialType === 0 ? "__SpreadsheetRowHeader__" : "__SpreadsheetColumnHeader__")'));
      replace('if (initialType === 0) this._commandService.executeCommand(DeltaRowHeightCommand.id, {',
        `if (${cancelled}) return;\nif (initialType === 0) this._commandService.executeCommand(DeltaRowHeightCommand.id, {`);
      replace('eventBindingObject.onDblclick$.subscribeEvent(() => {',
        'eventBindingObject.onDblclick$.subscribeEvent((evt) => { if (evt.button !== 0 || evt.ctrlKey) return;');
    } else {
      after('freezeObjectHeaderRect.onPointerDown$.subscribeEvent((evt) => {',
        forward('this._context.components.get(freezeDirectionType === 0 ? "__SpreadsheetRowHeader__" : "__SpreadsheetColumnHeader__")'));
      after('freezeObjectMainRect.onPointerDown$.subscribeEvent((evt) => {', forward('this._context.mainComponent'));
      after('this._clearObserverEvent();\n\t\t\tconst { rowHeaderWidthAndMarginLeft, columnHeaderHeightAndMarginTop } = skeleton;',
        `if (${cancelled}) { this._refreshCurrent(); return; }`);
    }
    code = code.slice(0, start) + body + code.slice(end);
  }
  return 'import { isPrimarySheetPress, isHeldSheetPointer, commitsSheetDrag, hasSheetDragDistance } from "../../../../../spreadsheet/src/header-gesture.ts";\n' + code;
}

// The three handlers below share a cached destination. Never reuse one
// across presses or commit the synthetic pointerup sent on blur / Escape.
// Leave upstream cursor, auto-scroll, fill colour and observer cleanup intact.
// Univer #8642. A replaced selection loses the pointer-up subscription
// before the release can restore object input. Only the active owner may
// reset the scene. Disposing a passive sibling must have no side effects.
export function cancelRemovedSelection(control) {
  if (!control._scenePointerUpSub) return;
  control._targetSelection = null;
  control._scene.resetCursor();
  control._scene.enableObjectsEvent();
}
function patchSelectionGestures(code) {
  const cleanup='this._fillControlColors = [];\n\t\tthis._clearObserverEvent();';
  if(code.split(cleanup).length!==2)throw Error('Review Univer selection disposal');
  code=code.replace(cleanup,()=>`(${cancelRemovedSelection.toString()})(this);\n\t\t${cleanup}`);
  for (const [signature, commit] of [
    ['_controlPointerDownHandler(evt)', 'this._control.selectionMoveEnd$.next(this._targetSelection);'],
    ['_widgetPointerDownEvent(evt, cursor)', 'this._control.selectionScaled$.next(this._targetSelection);'],
    ['_autoFillForPointerdown(evt)', 'this._control.refreshSelectionFilled(this._targetSelection);'],
  ]) {
    const anchor = '\t' + signature + ' {';
    const start = code.indexOf(anchor), end = code.indexOf('\n\t}', start) + 3;
    if (start < 0 || end <= start || start !== code.lastIndexOf(anchor)) throw Error('Review Univer ' + signature);
    let body = code.slice(start, end);
    const replace = (from, to) => {
      if (body.split(from).length !== 2) throw Error('Review Univer ' + signature + ': ' + from);
      body = body.replace(from, () => to);
    };
    replace(anchor, `${anchor}
      if (isSheetContextMenuGesture(evt, this._injector.get(IPlatformService).isMac, false)) {
        const type = this._control.model.rangeType;
        this._injector.get(IContextMenuService).triggerContextMenu(evt,
          type === RANGE_TYPE.ROW ? ContextMenuPosition.ROW_HEADER :
          type === RANGE_TYPE.COLUMN ? ContextMenuPosition.COL_HEADER : ContextMenuPosition.MAIN_AREA);
        return;
      }
      if (!isPrimarySheetPress(evt)) return;
      this._targetSelection = null;
      let officerDragged = false;`);
    const move = 'this._scenePointerMoveSub = scene.onPointerMove$.subscribeEvent((moveEvt) => {';
    replace(move, `${move}
      if (!isHeldSheetPointer(evt, moveEvt)) { scene.onPointerUp$.emitEvent(moveEvt); return; }
      officerDragged = hasSheetDragDistance(evt, moveEvt);
      if (!officerDragged && !this._targetSelection) return;`);
    replace('this._scenePointerUpSub = scene.onPointerUp$.subscribeEvent(() => {',
      'this._scenePointerUpSub = scene.onPointerUp$.subscribeEvent((upEvt) => {');
    replace(commit, `if (officerDragged && this._targetSelection && commitsSheetDrag(evt, upEvt) && hasSheetDragDistance(evt, upEvt)) {
      ${commit}
    } else { this._targetSelection = null; }`);
    code = code.slice(0, start) + body + code.slice(end);
  }
  return code;
}
// Switching from the formula bar to a cell first blurs the old editor and
// then broadcasts a blur to every editor. A keyboard may have already begun
// composing in the destination. A blur/focus pair there drops the first
// syllable on Android. Keep actual user blurs and editor exit untouched.
export function preserveSheetComposition(selection, unit, cell, formula) {
  return (unit === cell || unit === formula) && selection._isIMEInputApply === true && selection.hasFocus();
}
// Univer sends focus from *every* canvas to the cell editor. On mobile a
// delayed focus on the tapped formula canvas can thus undo a completed
// formula-bar handoff. Compare actual elements: the canvases share an id.
// Other canvases, menus and builds without a formula bar keep the default.
export function focusedSheetRender(renders, active, cell, formula) {
  const bar = renders.getRenderUnitById(formula);
  if (active && bar?.engine.getCanvasElement() === active) return bar;
  return renders.getRenderUnitById(cell);
}
// Keep the translation anchored at the visible cells when a canvas rounds
// the matrix to single precision at sheet-sized offsets. See Univer #8568.
export function setScrolledTransform(ctx,sx,sy,x,y) {
  if(Math.max(Math.abs(x),Math.abs(y)) < 1048576){
    ctx.setTransform(sx,0,0,sy,x,y);
    return;
  }
  const a=Math.fround(sx),d=Math.fround(sy);
  const tx=x*(a/sx),ty=y*(d/sy),left=Math.fround(tx),top=Math.fround(ty);
  ctx.setTransform(a,0,0,d,left,top);
  if(tx!==left||ty!==top)ctx.translate((tx-left)/a,(ty-top)/d);
}
function fixDistantRows(code) {
  const edit=(from,to,count=1)=>{
    if(code.split(from).length!==count+1)throw new Error('Review Univer canvas transform '+from);
    code=code.replaceAll(from,()=>to);
  };
  // The context scale already includes the backing canvas's pixel ratio.
  // A WebView can report a different window DPR. Use the same canvas ratio
  // here and in _applyCache so the source starts at the painted buffer edge.
  for(const [axis,origin,offset,scale] of [['X','Left','e','a'],['Y','Top','f','d']]){
    edit(`const bufferEdgeSize${axis} = bufferEdge${axis} * scale${axis} / window.devicePixelRatio;`,
      `const bufferEdgeSize${axis} = Math.round(bufferEdge${axis} * scale${axis});`);
    edit(`const source${origin} = bufferEdgeSize${axis} * Math.min(1, window.devicePixelRatio);`,
      `const source${origin} = bufferEdgeSize${axis} / cachePixelRatio;`);
    // _applyCache snaps the source and destination separately. Cancel the
    // same integer offsets here, including fractional header dimensions.
    const start=origin.toLowerCase(),edge=`viewportInfo.bufferEdge${axis}`;
    edit(`Math.round((${offset} / ${scale} - viewportInfo.${start}Origin + ${edge}) * ${scale})`,
      `Math.round(${offset}) - Math.round(viewportInfo.viewPortPosition.${start} * canvas.getPixelRatio()) + Math.round(${edge} * ${scale})`);
  }
  // WebKit resamples fractional rectangles even for integer moves.
  for(const name of ['sourceX','sourceY','targetX','targetY','pixelCopyWidth','pixelCopyHeight']){
    const match=Array.from(code.matchAll(new RegExp('const '+name+' = ([^;]+);','g')));
    if(match.length!==1)throw new Error('Review Univer scroll rectangle '+name);
    edit(match[0][0],'const '+name+' = Math.round('+match[0][1]+');');
  }
  const apply='ctx.drawImage(cacheCanvas.getCanvasEle(), blitRect.sx * pixelRatio, blitRect.sy * pixelRatio, blitRect.sw * pixelRatio, blitRect.sh * pixelRatio, blitRect.dx * pixelRatio, blitRect.dy * pixelRatio, blitRect.dw * pixelRatio, blitRect.dh * pixelRatio);';
  edit(apply,apply.replaceAll(/blitRect\.\w+ \* pixelRatio/g,v=>'Math.round('+v+')'));
  for(const name of ['renderCacheCtx','cacheCtx']){
    edit(name+'.setTransform(m.a, 0, 0, m.d, cacheState.left, cacheState.top);',
      'setScrolledTransform('+name+',m.a, m.d, cacheState.left, cacheState.top);',name==='cacheCtx'?1:2);
  }
  const start='const smoothing = native.imageSmoothingEnabled;\n\t\tnative.setTransform(1, 0, 0, 1, 0, 0);';
  edit(start,'const keepOrigin = Math.max(Math.abs(m.e), Math.abs(m.f)) >= 1048576; if(keepOrigin)native.save();\n'+start);
  const restore='native.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);\n\t\t\tnative.imageSmoothingEnabled = smoothing;';
  edit(restore,'if(keepOrigin) native.restore();else{'+restore+'}');
  const transform='ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);';
  edit('const m = this.transform.getMatrix();\n\t\t'+transform,`const m = this.transform.getMatrix();
    if(this.folioSelectionOrigin && m[0]===1 && m[3]===1 && !m[1] && !m[2] &&
       Math.max(Math.abs(m[4]),Math.abs(m[5])) >= 1048576) {
      const {a,b,c,d,e,f}=ctx.getTransform();
      ctx.setTransform(a,b,c,d,e+a*m[4]+c*m[5],f+b*m[4]+d*m[5]);
    } else ${transform}`);
  return setScrolledTransform.toString()+'\n'+code;
}


// Univer waits 300 ms after the workbench mounts, blocking both the first
// canvas and the formula queue. Keep the original wait for hidden or unmounted
// surfaces. A laid-out grid can attach on the next task in the same order.
export function workbenchDelay(content, renders) {
  return content.isConnected && content.clientWidth > 0 && content.clientHeight > 0 &&
    Array.from(renders.values()).some(render => render.isMainScene !== false && render.unitId)
    ? 0 : 300;
}

export function spreadsheetRenderCompat() {
  return {
    name: 'officer-spreadsheet-scroll-precision',
    transform(code, id) {
      const data = spreadsheetDataCompat(code, id);
      if (data) return data;
      if(id.replaceAll('\\','/').endsWith('/@univerjs/ui/lib/es/index.js')){
        const start=code.indexOf('this._renderTimeout = window.setTimeout(() => {');
        const end=code.indexOf('}, 300);',start);
        const mount=code.slice(start,end);
        if(start<0||end<0||!mount.includes('this._changeRenderUnit(key, contentElement)')||
           !mount.includes('this._lifecycleService.stage = LifecycleStages.Rendered;')||
           !mount.includes('this._renderManagerService.getRenderAll()')){
          throw new Error('Review Univer workbench mount');
        }
        const delay='}, workbenchDelay(contentElement, this._renderManagerService.getRenderAll()));';
        return {code:workbenchDelay.toString()+'\n'+code.slice(0,end)+delay+code.slice(end+'}, 300);'.length),map:null};
      }
      if(id.replaceAll('\\','/').endsWith('/@univerjs/sheets-formula/lib/es/index.js'))return {code:fixNameHints(code),map:null};
      if(id.replaceAll('\\','/').endsWith('/@univerjs/docs-ui/lib/es/index.js')){
        const broadcast='this._editorService.blur$.subscribe(() => {';
        if(code.split(broadcast).length!==2 || !code.includes('this._isIMEInputApply = true;') ||
           !code.includes('this._isIMEInputApply = false;') ||
           !code.includes('return this._getOwnerDocument().activeElement === this._input;')){
          throw new Error('Review Univer sheet composition handling');
        }
        const guard='if (('+preserveSheetComposition.toString()+')(this._docSelectionRenderService, this._context.unitId, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY)) return;';
        return {code:code.replace(broadcast,()=>broadcast+'\n'+guard),map:null};
      }
      if(id.replaceAll('\\','/').endsWith('/exceljs/dist/exceljs.min.js')){
        // ExcelJS 4.4.0's browser-only process.nextTick shim queues a
        // zero-delay timer for each stream drain. WebKit can throttle each
        // one by a second in a background sheet with many drawing parts.
        // Keep its FIFO, error handling and fallback. Only change scheduling
        // in this private shim, never timers in the host or the grid.
        const queue='u.push(new m(e,t)),1!==u.length||h||l(p)';
        if(code.split(queue).length!==2)throw new Error('Review ExcelJS stream scheduling');
        return {code:code.replace(queue,queue.replace('l(p)','(typeof queueMicrotask==="function"?queueMicrotask(p):l(p))')),map:null};
      }
      if(id.replaceAll('\\','/').endsWith('/@univerjs/sheets-find-replace/lib/es/index.js')){
        // The engine compares raw strings and re-scans rich cells after every
        // edit. Use our display text and original source ranges for all paths.
        const adapt=(original,replacement)=>{
          if(code.split(original).length!==2)throw new Error('Review Univer search: '+original);
          code=code.replace(original,()=>replacement);
        };
        adapt('const value = extractPureValue(cellData);','const value = officerCellText(extractPureValue(cellData),cellData?.p?.body);');
        adapt('const findString = query.caseSensitive ? query.findString : query.findString.toLowerCase();',
          'const findString = officerCellText(query.caseSensitive ? query.findString : query.findString.toLowerCase());');
        for(const expr of ['currentContent.f','currentContent.v.toString()']){
          adapt(expr+'.replace(regexp.createLiteralRegExp(findString, replaceFlag), replaceString)',
            'officerReplaceValue('+expr+', findString, replaceString, this._query.caseSensitive)');
        }
        adapt('replaceInDocumentBody(clonedRichText.body, findString, replaceString, this._query.caseSensitive);',
          'clonedRichText.body=officerReplaceBody(clonedRichText.body, findString, replaceString, this._query.caseSensitive);');
        adapt('return { p: clonedRichText };','return { p: clonedRichText, v: officerPlainValue(clonedRichText.body) };');
        const imports='import { cellPlainValue as officerPlainValue, cellSearchText as officerCellText, replaceCellBody as officerReplaceBody, replaceCellText as officerReplaceValue } from "../../../../../spreadsheet/src/cell-search.ts";\n';
        return {code:imports+code,map:null};
      }
      if(id.replaceAll('\\','/').endsWith('/@univerjs/sheets-ui/lib/es/index.js')){
        for(const name of ['_selectionShapeGroup','_rowHeaderGroup','_columnHeaderGroup']){
          const assign='this.'+name+' = new Group(';
          if(code.split(assign).length!==2)throw new Error('Review Univer selection geometry '+name);
          code=code.replace(new RegExp('this\\.'+name+' = new Group\\([^;]+;'),line=>line+' this.'+name+'.folioSelectionOrigin=true;');
        }
        code=fixNameBox(patchHeaderGestures(code));
        const focus='const cellEditorRender = this._injector.get(IRenderManagerService).getRenderUnitById(DOCS_NORMAL_EDITOR_UNIT_ID_KEY);';
        if(code.split(focus).length!==2)throw new Error('Review Univer canvas focus');
        code=code.replace(focus,()=>'const cellEditorRender = ('+focusedSheetRender.toString()+')(this._injector.get(IRenderManagerService), document.activeElement, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY);');
        // Cell editing extracts font runs; keep the cell's wrap/alignment,
        // borders, fill and number format when applying that font delta.
        const before='if (style) cellData.s = style;';
        if(code.split(before).length!==3)throw new Error('Univer cell-style edit patch needs review');
        code=code.replaceAll(before,'if (style) cellData.s = { ...(typeof cellData.s === "string" ? styles?.get(cellData.s) : cellData.s), ...style };');
        code=patchSelectionGestures(code);
        return {code,map:null};
      }
      if(id.replaceAll('\\','/').endsWith('/@univerjs/engine-render/lib/es/index.js'))return {code:fixDistantRows(code),map:null};
      // The formula-bar glyph layout moved into a separate chunk in 1.7.
      if (!/\/@univerjs\/engine-render\/lib\/es\/doc-skeleton-[\w-]+\.js$/.test(id.replaceAll('\\','/'))) return;
      const replacements = [
        ['const breaker = createShapingLineBreaker(', `const officerHangul = (${formulaHangul.toString()})(content);
        const breaker = createShapingLineBreaker(`],
        ['const word = content.slice(last, bk.position);', `if (officerHangul?.get(bk.position) === null) continue;
        const word = content.slice(last, bk.position);`],
        ['const noteGlyph = char ===', `const syllable = officerHangul?.get(i);
        if (syllable) {
          const config = getFontCreateConfig(i, viewModel, paragraphNode, sectionBreakConfig, paragraph);
          const glyph = createWhitespaceGlyph(syllable.display, config, i, viewModel, paragraphNode, sectionBreakConfig, snapToGrid, traditionalLayout);
          glyph.raw = syllable.raw;
          glyph.count = syllable.raw.length;
          shapedGlyphs.push(glyph);
          i += glyph.count;
          src = src.substring(glyph.count);
          continue;
        }
        const noteGlyph = char ===`],
      ];
      for (const [before, after] of replacements) {
        if (code.split(before).length !== 2) throw new Error('Univer formula glyph patch needs review: ' + before);
        code = code.replace(before, after);
      }
      return {code, map: null};
    },
  };
}

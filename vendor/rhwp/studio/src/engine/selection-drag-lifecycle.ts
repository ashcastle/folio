/** One physical press owns the gesture, even across Officer's iframe boundary. */
type Press = { x:number; y:number; dragged:boolean };
const presses = new WeakMap<object, Press>();
const beyondSlop = (press:Press, e:MouseEvent) => Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 4;

export function hasObjectDrag(self:any): boolean {
  return Boolean(self.isMoveDragging || self.isResizeDragging || self.isPictureMoveDragging ||
    self.isPictureResizeDragging || self.isPictureRotateDragging || self.isLineEndpointDragging ||
    self.imagePlacementDrag || self.textboxPlacementDrag);
}

function cancelFrame(self:any): void {
  if (self.dragRafId) {
    cancelAnimationFrame(self.dragRafId);
    self.dragRafId = 0;
  }
}

/** Object previews have already moved the live layout. Revert the original
 * properties without recording a second edit or undoing a previous command. */
function discardObjectPreview(self:any): void {
  const table = self.moveDragState;
  const move = self.pictureMoveState;
  const rotate = self.pictureRotateState;
  const line = self.lineEndpointState;
  const resize = self.pictureResizeState;
  let refresh = false;
  try {
    if (table && (table.totalDeltaH || table.totalDeltaV)) {
      const {sec,ppi,ci,cellPath} = table.tableRef;
      if (cellPath?.length > 1) {
        const {horzOffset, vertOffset} = table.nestedOrigin;
        self.wasm.setNestedTableOffsetByPath(sec, ppi, cellPath, horzOffset, vertOffset);
      } else {
        const actual = self.wasm.moveTableOffset(sec, ppi, ci, -table.totalDeltaH, -table.totalDeltaV);
        self.cursor.updateSelectedTableRef(sec, actual.ppi, actual.ci);
      }
      refresh = true;
    }
    if (move && (move.previewed || move.totalDeltaH || move.totalDeltaV)) {
      for (const r of move.multiRefs ?? [move]) {
        self.setObjectProperties(r.ref ?? r, {horzOffset:r.origHorzOffset, vertOffset:r.origVertOffset});
      }
      try { self.wasm.updateConnectorsInSection(move.ref.sec); } catch { /* No connectors. */ }
      refresh = true;
    }
    if (rotate?.previewed) {
      self.setObjectProperties(rotate.ref, {rotationAngle:rotate.origAngle});
      refresh = true;
    }
    if (line?.previewed) {
      const {sec,ppi,ci} = line.ref;
      const {sx,sy,ex,ey} = line.orig;
      self.wasm.moveLineEndpoint(sec, ppi, ci, sx, sy, ex, ey);
      refresh = true;
    }
    if (resize?.previewed) {
      // cleanupPictureResizeDrag owns the exact image transform journal.
      for (const r of resize.multiRefs ?? [resize]) {
        const ref = r.ref ?? r;
        if (ref.type === 'image') continue;
        self.setObjectProperties(ref, {
          width:r.origWidth, height:r.origHeight,
          horzOffset:r.origHorzOffset, vertOffset:r.origVertOffset,
          ...(r.origWidth === 0 || r.origHeight === 0 ? {restoreStoredZero:true} : {}),
        });
      }
      refresh = true;
    }
  } catch (error) {
    // Preserve any failed recovery as an unsaved edit rather than silently losing it.
    console.warn('[InputHandler] 개체 위치 복원 실패', error);
    self.eventBus.emit('document-changed');
  } finally {
    if (self.isResizeDragging) self.cleanupResizeDrag();
    if (self.isPictureResizeDragging) self.cleanupPictureResizeDrag();
    if (self.imagePlacementDrag) self.cancelImagePlacement();
    if (self.textboxPlacementDrag) self.cancelTextboxPlacement();
    self.isMoveDragging = self.isPictureMoveDragging = self.isPictureRotateDragging = self.isLineEndpointDragging = false;
    self.moveDragState = self.pictureMoveState = self.pictureRotateState = self.lineEndpointState = null;
    self.container.style.cursor = '';
    if (refresh) {
      self.eventBus.emit('object-drag-preview');
      if (table) self.renderTableObjectSelection();
      else self.renderPictureObjectSelection();
    }
  }
}

/** A release outside the editor must keep the last rendered text/cell range. */
export function interruptSelectionDrag(self: any): boolean {
  presses.delete(self);
  const object = hasObjectDrag(self);
  if (!self.isDragging && !self.cellSelectionDragState && !object) return false;
  self.hyperlinkClick = null;
  cancelFrame(self);
  if (self.isDragging || self.cellSelectionDragState) self.stopTextSelectionDrag();
  self.cellSelectionDragState = null;
  self.cellSelectionDragCandidate = null;
  const doc = self.container.ownerDocument;
  doc.removeEventListener('mousemove', self.onMouseMoveBound);
  doc.removeEventListener('mouseup', self.onMouseUpBound);
  if (object) discardObjectPreview(self);
  return true;
}

export function stopReleasedSelectionDrag(self: any, event: MouseEvent): boolean {
  if (!hasObjectDrag(self)) {
    return Boolean((self.isDragging || self.cellSelectionDragState) && !(event.buttons & 1) && interruptSelectionDrag(self));
  }
  if (event.buttons !== 1) return interruptSelectionDrag(self);
  const press = presses.get(self);
  if (press && !press.dragged) {
    if (!beyondSlop(press, event)) return true;
    press.dragged = true;
    if (self.moveDragState) self.moveDragState.dragStarted = true;
  }
  return false;
}

export function cancelObjectDrag(self:any): void {
  if (hasObjectDrag(self)) interruptSelectionDrag(self);
}

/** Capture release before a toolbar or overlay can stop its propagation. */
export function installSelectionDragLifecycle(self: any): () => void {
  const doc: Document = self.container.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => {};
  const interrupted = () => { interruptSelectionDrag(self); };
  const hidden = () => { if (doc.visibilityState === 'hidden') interrupted(); };
  const pressed = (e:MouseEvent) => {
    interrupted();
    if (e.button === 0 && e.buttons <= 1) presses.set(self, {x:e.clientX, y:e.clientY, dragged:false});
  };
  const key = (e:KeyboardEvent) => {
    if (!hasObjectDrag(self) || e.isComposing) return;
    if (e.key === 'Escape') {
      interrupted();
      e.stopImmediatePropagation();
      e.preventDefault();
    } else if (e.metaKey || e.ctrlKey || e.key === 'Delete' || e.key === 'Backspace') {
      // Saving, deleting or invoking undo while hovering must not consume a preview.
      if (e.key !== 'Control' && e.key !== 'Meta') interrupted();
    }
  };
  const released = (event: MouseEvent) => {
    const press = presses.get(self);
    presses.delete(self);
    if (hasObjectDrag(self)) {
      if (event.button !== 0 || event.buttons !== 0) return interrupted();
      const click = !press?.dragged && (self.isMoveDragging || self.imagePlacementDrag || self.textboxPlacementDrag);
      if (press && !click && (!press.dragged || !beyondSlop(press, event))) return interrupted();
    } else if (event.button !== 0 || (!self.isDragging && !self.cellSelectionDragState)) return;
    self.onMouseUpBound(event);
    doc.removeEventListener('mouseup', self.onMouseUpBound);
  };
  const lost = (event:MouseEvent) => {
    // A toolbar hover can be the only event after macOS consumed mouseup.
    // The iframe's own mousemove handler never sees that event. Stop pending
    // selection/auto-scroll frames before they can advance the range.
    if (hasObjectDrag(self) ? event.buttons !== 1 :
        (self.isDragging || self.cellSelectionDragState) && !(event.buttons & 1)) interrupted();
  };
  let parent: Window | undefined;
  try { if (win.parent !== win && win.parent.document) parent = win.parent; } catch { /* Cross-origin host. */ }
  const hosts = parent ? [win,parent] : [win];
  for (const host of hosts) {
    host.addEventListener('blur', interrupted);
    host.addEventListener('pointercancel', interrupted, true);
    host.addEventListener('contextmenu', interrupted, true);
    host.addEventListener('keydown', key, true);
    host.addEventListener('mousemove', lost, true);
    host.addEventListener('mousedown', host === win ? pressed : interrupted, true);
    host.addEventListener('mouseup', host === win ? released : interrupted, true);
  }
  // Removing a staged editor iframe does not necessarily run InputHandler.dispose.
  // Its parent must not retain that document and its WebAssembly heap.
  const pageHidden = (e:PageTransitionEvent) => {
    if (e.persisted) interrupted();
    else dispose();
  };
  const dispose = () => {
    interrupted();
    for (const host of hosts) {
      host.removeEventListener('blur', interrupted);
      host.removeEventListener('pointercancel', interrupted, true);
      host.removeEventListener('contextmenu', interrupted, true);
      host.removeEventListener('keydown', key, true);
      host.removeEventListener('mousemove', lost, true);
      host.removeEventListener('mousedown', host === win ? pressed : interrupted, true);
      host.removeEventListener('mouseup', host === win ? released : interrupted, true);
    }
    doc.removeEventListener('visibilitychange', hidden);
    win.removeEventListener('pagehide', pageHidden);
  };
  doc.addEventListener('visibilitychange', hidden);
  win.addEventListener('pagehide', pageHidden);
  return dispose;
}

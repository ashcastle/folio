import { cancelOnHostBlur, commitsSheetDrag, isPrimarySheetPress, isHeldSheetPointer } from './header-gesture';

/** Cell selection belongs to Univer; a DOM selection of the canvas paints a
 * second, full-sheet blue overlay in WebKit when opening a context menu. */
export function guardCanvasSelection(root: HTMLElement): () => void {
  const handle = (event: Event) => {
    const canvas = event.target;
    if (!(canvas instanceof HTMLCanvasElement) || !canvas.matches('[data-u-comp="render-canvas"]')) return;
    if (event.type === 'pointerdown' || event.type === 'mousedown') {
      const mouse = event as MouseEvent;
      if (mouse.button !== 2 && !(mouse.button === 0 && mouse.ctrlKey)) return;
    }
    // Do not stop propagation: Univer opens its own menu from pointerdown.
    event.preventDefault();
    const selection = root.ownerDocument.getSelection();
    if (!selection) return;
    for (let i = selection.rangeCount - 1; i >= 0; i--) {
      const range = selection.getRangeAt(i);
      const parent: ParentNode | null = canvas.parentNode;
      // Remove only an exact canvas-node selection, never formula/cell text.
      if (parent && range.startContainer === parent && range.endContainer === parent
        && range.endOffset === range.startOffset + 1 && parent.childNodes[range.startOffset] === canvas) {
        selection.removeRange(range);
      }
    }
  };
  const events = ['pointerdown', 'mousedown', 'contextmenu', 'selectstart', 'dragstart'];
  for (const type of events) root.addEventListener(type, handle, true);
  return () => { for (const type of events) root.removeEventListener(type, handle, true); };
}

/** Balance a primary press even if the release goes to a menu or another
 * element. Only a real matching pointerup may commit a structural change. */
export function guardCanvasPointerLifecycle(root: HTMLElement, finish: (event: Event) => void): () => void {
  const doc = root.ownerDocument, win = doc.defaultView!;
  let active: PointerEvent | undefined;
  const isCanvas = (target: EventTarget | null) => target instanceof win.HTMLCanvasElement
    && root.contains(target) && target.matches('[data-u-comp="render-canvas"]');
  let parent: Window | undefined;
  try { if (win.parent !== win && win.parent.document) parent = win.parent; } catch { /* Cross-origin host */ }
  let hostEvents: AbortController | undefined;
  const clear = () => {
    active = undefined;
    hostEvents?.abort();
    hostEvents = undefined;
  };
  const end = (event: Event) => { if (active) { clear(); finish(event); } };
  const cancel = () => end(new win.Event('pointercancel'));
  const down = (event: PointerEvent) => {
    end(event);
    if (!isCanvas(event.target) || !isPrimarySheetPress(event)) return;
    active = event;
    // A release on the enclosing Folio toolbar is in a different coordinate
    // space. Drop the preview and detach host listeners as soon as it ends.
    if (parent) {
      hostEvents = new win.AbortController();
      const options = { capture:true, signal:hostEvents.signal };
      cancelOnHostBlur(parent, doc, hostEvents.signal, cancel);
      for (const type of ['pointerdown','pointerup','pointercancel','contextmenu']) {
        parent.addEventListener(type, cancel, options);
      }
      parent.addEventListener('pointermove', move, options);
      parent.addEventListener('keydown', escape, options);
    }
  };
  const up = (event: PointerEvent) => {
    if (!active) return;
    if (!commitsSheetDrag(active, event)) return cancel();
    if (event.target === active.target) clear(); // The canvas handles the matching release.
    else end(event);
  };
  const move = (event: PointerEvent) => {
    if (active && !isHeldSheetPointer(active, event)) end(event);
  };
  const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') end(event); };
  const visibility = (event: Event) => { if (doc.hidden) end(event); };
  doc.addEventListener('pointerdown', down, true);
  doc.addEventListener('pointerup', up, true);
  doc.addEventListener('pointermove', move, true);
  doc.addEventListener('pointercancel', end, true);
  doc.addEventListener('lostpointercapture', end, true);
  doc.addEventListener('contextmenu', end, true);
  doc.addEventListener('keydown', escape, true);
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('blur', end);
  win.addEventListener('pagehide', cancel);
  return () => {
    clear();
    doc.removeEventListener('pointerdown', down, true);
    doc.removeEventListener('pointerup', up, true);
    doc.removeEventListener('pointermove', move, true);
    doc.removeEventListener('pointercancel', end, true);
    doc.removeEventListener('lostpointercapture', end, true);
    doc.removeEventListener('contextmenu', end, true);
    doc.removeEventListener('keydown', escape, true);
    doc.removeEventListener('visibilitychange', visibility);
    win.removeEventListener('blur', end);
    win.removeEventListener('pagehide', cancel);
  };
}

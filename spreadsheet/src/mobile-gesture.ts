// Univer's desktop selection starts on pointerdown. On a touch screen, defer
// just that press until the gesture is known so even the first scroll frame
// cannot commit an edit, move the selection or focus the on-screen keyboard.
const slop = 7; // CSS pixels
const holdToSelectMs = 320;
const holdForMenuMs = 500;
const scrollbar = 16; // matches the sheet preset

type Contact = {
  canvas: HTMLCanvasElement;
  start: PointerEvent;
  x: number;
  y: number;
  mode: 'waiting' | 'pan' | 'ignore';
};

export function installSheetTouch(
  win: Window & typeof globalThis,
  activeCanvas: () => HTMLCanvasElement | null | undefined,
  scroll: (dx: number, dy: number) => void,
): () => void {
  const abort = new win.AbortController();
  const options = { capture: true, passive: false, signal: abort.signal };
  let finger: Contact | undefined;
  // Keep ownership of a swallowed press until its release, even if the
  // primary contact ends first or the window loses focus mid-gesture.
  const claimed = new Set<number>();
  const replay = new WeakSet<Event>();
  let tap: Contact | undefined;
  let leaveTimer: number | undefined;
  function clearTap() {
    tap = undefined;
    if (leaveTimer !== undefined) win.clearTimeout(leaveTimer);
    leaveTimer = undefined;
  }
  // A finger lifts off the canvas after every tap. Univer's pointerleave
  // immediately resets its double-click detector. Defer just that leave
  // through the 500 ms double-tap window, and clear hover after the last tap.
  function leave(event: PointerEvent) {
    if (event.pointerType !== 'touch' || !tap || tap.canvas !== event.target
        || tap.start.pointerId !== event.pointerId) return;
    const {canvas} = tap;
    tap = undefined;
    event.stopImmediatePropagation();
    leaveTimer = win.setTimeout(() => {
      leaveTimer = undefined;
      if (canvas.isConnected && activeCanvas() === canvas) {
        canvas.dispatchEvent(new win.PointerEvent('pointerleave', event));
      }
    }, 500);
  }
  const clear = () => { finger = undefined; };
  function consume(event: Event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }
  function emit(touch: Contact, type: 'pointerdown' | 'pointerup', right = false) {
    const e = touch.start;
    const copy = new win.PointerEvent(type, {
      pointerType: 'touch', pointerId: e.pointerId, isPrimary: true,
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
      button: right ? 2 : 0, buttons: type === 'pointerup' ? 0 : right ? 2 : 1,
      shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
      view: e.view, bubbles: true, cancelable: true, composed: true,
    });
    replay.add(copy);
    touch.canvas.dispatchEvent(copy);
  }
  function down(event: PointerEvent) {
    if (replay.has(event)) return;
    clearTap();
    if (event.pointerType !== 'touch') return;
    if (event.isPrimary) {
      clear();
      claimed.clear();
    } else if (finger) {
      // A second contact outside the canvas still cancels the pending tap.
      finger.mode = 'ignore';
    }
    const canvas = activeCanvas();
    if (!canvas || event.target !== canvas) return;
    if (!event.isPrimary) {
      claimed.add(event.pointerId);
      consume(event);
      return;
    }
    if (event.button !== 0 || event.ctrlKey) return;
    const rect = canvas.getBoundingClientRect();
    // Scrollbar thumbs must still work immediately, in their native direction.
    if (event.clientX >= rect.right - scrollbar || event.clientY >= rect.bottom - scrollbar) return;
    finger = { start: event, canvas, x: event.clientX, y: event.clientY, mode: 'waiting' };
    claimed.add(event.pointerId);
    consume(event);
  }
  function handle(event: PointerEvent) {
    if (replay.has(event) || event.pointerType !== 'touch') return;
    if (!claimed.has(event.pointerId)) return;
    if (event.type === 'pointerup' || event.type === 'pointercancel') claimed.delete(event.pointerId);
    const touch = finger;
    if (!touch || event.pointerId !== touch.start.pointerId) {
      consume(event);
      return;
    }
    if (event.type === 'lostpointercapture' || event.type === 'pointercancel'
        || touch.canvas !== activeCanvas() || !touch.canvas.isConnected) {
      clear();
      consume(event);
      return;
    }
    const elapsed = event.timeStamp - touch.start.timeStamp;
    const dx = touch.x - event.clientX, dy = touch.y - event.clientY;
    if (event.type === 'pointerup') {
      clear();
      consume(event);
      if (touch.mode === 'waiting' && Math.hypot(dx, dy) < slop) {
        const menu = elapsed >= holdForMenuMs;
        if (!menu) tap = touch;
        emit(touch, 'pointerdown', menu);
        emit(touch, 'pointerup', menu);
      }
      return;
    }
    if (touch.mode === 'waiting' && Math.hypot(dx, dy) >= slop) {
      if (elapsed >= holdToSelectMs) {
        // Hand the rest of this gesture back to the normal selection lifecycle,
        // including pointer cancellation, drag guards and the real release.
        clear();
        claimed.delete(event.pointerId);
        emit(touch, 'pointerdown');
        return;
      }
      touch.mode = 'pan';
    }
    consume(event);
    if (touch.mode !== 'pan') return;
    touch.x = event.clientX;
    touch.y = event.clientY;
    // Ignore minor drift while allowing intentional diagonal navigation.
    scroll(Math.abs(dy) > 2 * Math.abs(dx) ? 0 : dx, Math.abs(dx) > 2 * Math.abs(dy) ? 0 : dy);
  }
  win.addEventListener('pointerdown', down, options);
  win.addEventListener('pointerleave', leave, options);
  for (const type of ['pointermove','pointerup','pointercancel','lostpointercapture'] as const) {
    win.addEventListener(type, handle, options);
  }
  win.addEventListener('contextmenu', event => {
    if (finger && event.target === finger.canvas) consume(event);
  }, options);
  win.addEventListener('blur', clear, { signal: abort.signal });
  win.addEventListener('pagehide', clear, { signal: abort.signal });
  win.document.addEventListener('visibilitychange', clear, { signal: abort.signal });
  return () => { clearTap(); clear(); abort.abort(); };
}

// Univer also focuses the off-screen cell input for ordinary selections.
// Keep hardware typing and the separate formula bar available. The real
// cell editor restores its original input mode as soon as editing starts.
export function guardSheetKeyboard(doc: Document, inputId: string, editing: () => boolean) {
  let held: {input: HTMLElement; mode: string | null} | undefined;
  function restore() {
    if (!held) return;
    const {input, mode} = held;
    if (mode === null) input.removeAttribute('inputmode');
    else input.setAttribute('inputmode', mode);
    held = undefined;
  }
  function refresh() {
    const input = doc.getElementById(inputId);
    if (held && held.input !== input) restore();
    if (!input || editing()) return restore();
    held ??= {input,mode:input.getAttribute('inputmode')};
    input.inputMode = 'none';
  }
  // A workbook replacement can create a new input after the first visibility event.
  doc.addEventListener('focusin', refresh, true);
  refresh();
  return {refresh,dispose() {
    doc.removeEventListener('focusin', refresh, true);
    restore();
  }};
}

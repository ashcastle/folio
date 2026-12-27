// Header and selection handles have their own Univer event streams. A
// pointerup emitted to clean those up is not necessarily a user release.
export function isPrimarySheetPress(event: PointerEvent) {
  return event.button === 0 && event.buttons === 1 && !event.ctrlKey
    && (event.pointerType === 'mouse' || event.isPrimary !== false);
}

export function isHeldSheetPointer(down: PointerEvent, event: PointerEvent) {
  return event.pointerId === down.pointerId && event.pointerType === down.pointerType && event.buttons === 1;
}

// Use CSS pixels so that zoom and the display scale do not change how far
// the pointer must travel. Test the latest position, including a return to
// the origin after an otherwise valid drag.
export function hasSheetDragDistance(down: PointerEvent, event: PointerEvent, axis?: 'row' | 'column') {
  const dx = Math.abs((event.clientX ?? event.offsetX) - (down.clientX ?? down.offsetX));
  const dy = Math.abs((event.clientY ?? event.offsetY) - (down.clientY ?? down.offsetY));
  return (axis === 'row' ? dy : axis === 'column' ? dx : Math.max(dx, dy)) >= 4;
}

export function commitsSheetDrag(down: PointerEvent, event?: PointerEvent & { officerCancelled?: boolean }) {
  return !!event && !event.officerCancelled && event.type === 'pointerup'
    && event.pointerId === down.pointerId && event.pointerType === down.pointerType
    && event.button === 0 && event.buttons === 0;
}

// A press in an unfocused frame makes WebKitGTK blur the host *after*
// pointerdown. Element blur and transfer into this frame are not a release.
export function cancelOnHostBlur(host: Window, doc: Document, signal: AbortSignal, cancel: () => void) {
  host.addEventListener('blur', () => {
    if (!doc.hasFocus()) cancel();
  }, { signal });
}

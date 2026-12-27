// Events inside a document iframe never reach the outer window's keymap.
// Keep the same file shortcuts in HWP and the spreadsheet, including when
// the Korean input source sends a jamo in key and a Latin letter in code.
export type DocumentFrameShortcut =
  | 'save' | 'saveAs' | 'open' | 'recent' | 'new' | 'print' | 'studio'
  | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'aiApply' | 'home' | 'close';

export function forwardDocumentFrameShortcut(
  event: KeyboardEvent, emit: (action: DocumentFrameShortcut) => void,
  composing: boolean, reviewActive: boolean, root: Document,
): void {
  if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey ||
      event.isComposing || composing || event.keyCode === 229) return;
  const { code, shiftKey } = event;
  const key = /^Key[SWONPQ]$/.test(code) && !/^[a-z]$/i.test(event.key)
    ? code.slice(3).toLowerCase() : event.key.toLowerCase();
  let action: DocumentFrameShortcut | undefined;
  if (key === 's') action = shiftKey ? 'saveAs' : 'save';
  else if (key === 'p') action = shiftKey ? 'studio' : 'print';
  else if (key === 'o') action = shiftKey ? 'recent' : 'open';
  else if (key === '+' || key === '=' || code === 'NumpadAdd') action = 'zoomIn';
  else if (key === '-' || code === 'NumpadSubtract') action = 'zoomOut';
  else if (!shiftKey) {
    if (key === 'n') action = 'new';
    else if (key === 'w') action = 'home';
    else if (key === 'q' && event.ctrlKey && !event.metaKey &&
      new URLSearchParams(root.defaultView?.location.search).has('ctrl-quit')) action = 'close';
    else if (key === '0' || code === 'Numpad0') action = 'zoomReset';
    else if (reviewActive && (key === 'enter' || code === 'NumpadEnter')) action = 'aiApply';
  }
  if (!action || root.querySelector('dialog[open],[role="dialog"]:not([aria-hidden="true"]),.modal-overlay')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat || action === 'zoomIn' || action === 'zoomOut') emit(action);
}


/** Dismiss one visible UI layer before leaving a mobile document. */
export function dismissMobileLayer(root: Document | ShadowRoot = document): boolean {
  const visible = (node: Element) => {
    const view = node.ownerDocument.defaultView;
    return node.getClientRects().length > 0 && view?.getComputedStyle(node).visibility !== 'hidden';
  };
  const dialogs = Array.from(root.querySelectorAll<HTMLDialogElement>('dialog[open]')).filter(visible);
  const dialog = dialogs.at(-1);
  if (dialog) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    return true;
  }
  const overlays = Array.from(root.querySelectorAll<HTMLElement>('.modal-overlay')).filter(visible);
  const close = overlays.at(-1)?.querySelector<HTMLElement>('.dialog-close');
  if (close) { close.click(); return true; }
  // A canvas menu can be drawn without an ARIA menu or a DOM overlay.
  // Only its owner can close it. A hidden editor must not consume Back.
  if (!root.dispatchEvent(new Event('folio:dismiss-menu', { cancelable: true }))) return true;
  const menu = Array.from(root.querySelectorAll<HTMLElement>('[role="menu"],[role="listbox"],[role="dialog"],.menu-item.open,.font-picker-menu,.sb-dropdown-menu,.sb-hl-palette,.context-menu')).find(visible);
  if (menu) {
    (root.activeElement ?? menu).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, composed: true, cancelable: true }));
    return true;
  }
  for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe')) {
    if (!visible(frame)) continue;
    try { if (frame.contentDocument && dismissMobileLayer(frame.contentDocument)) return true; } catch { /* Foreign frames cannot own host navigation. */ }
  }
  for (const host of root.querySelectorAll('office-kit-pptx-editor')) {
    if (visible(host) && host.shadowRoot && dismissMobileLayer(host.shadowRoot)) return true;
  }
  return false;
}

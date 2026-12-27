import { createHash } from 'node:crypto'

// Tiptap #8421. A paste rule must not delete another editor's *later*
// selection on a timer. Let ProseMirror own same-view moves and treat
// drops from another story as copies, including when a target refuses one.
export const documentDrop = {
  name: 'folio-document-drop',
  enforce: 'pre',
  transform(code, id) {
    if (!id.split('?')[0].replaceAll('\\', '/').endsWith('/@tiptap/core/dist/index.js')) return
    if (createHash('sha256').update(code).digest('hex') !== '27c1ef66ad11369f48b93a7b32b4f2bf386efcea1bc643d35fcdb24c08611d4b') {
      throw Error('Review the Tiptap drop handler before updating @tiptap/core.')
    }
    const start = code.indexOf('editor.on("destroy",', code.indexOf('function pasteRulesPlugin('))
    const end = code.indexOf('paste: (_view, event) => {', start)
    if (start < 0 || end < 0) throw Error('Cannot locate the document paste rules.')
    const adapted = code.slice(0, start) + `return rules.map((rule) => {
      return new Plugin({
        props: { handleDOMEvents: {
          drop: (view, event) => {
            isDroppedFromProseMirror = !!view.dragging || !!event.dataTransfer?.getData("text/html")?.includes("data-pm-slice");
            dropEvent = event;
            return false;
          },
          ` + code.slice(end)
    return { map: null, code: adapted
      .replace('let tiptapDragFromOtherEditor = null;', '')
      .replace('let dragSourceElement = null;', '') }
  }
}

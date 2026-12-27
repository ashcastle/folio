import { Extension, type Editor } from '@tiptap/core'
import { TableView } from '@tiptap/extension-table'
import type { Node as PMNode } from '@tiptap/pm/model'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { TableMap, columnResizingPluginKey } from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'

export type TableAlignment = 'left' | 'center' | 'right'
export type TableWrap = 'inline' | 'left' | 'right'
const MIN_COLUMN = 25, MIN_ROW = 20, MAX_SIZE = 10000
const layoutKey = new PluginKey('estimateTableLayout')
const tableViews = new WeakMap<EditorView, Set<EstimateTableView>>()
let viewId = 0
type LocatedTable = { node: PMNode; pos: number }

function selectedTable(state: EditorState): LocatedTable | null {
  const { selection } = state
  if (selection instanceof NodeSelection && selection.node.type.spec.tableRole === 'table') return { node: selection.node, pos: selection.from }
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    const node = selection.$from.node(depth)
    if (node.type.spec.tableRole === 'table') return { node, pos: selection.$from.before(depth) }
  }
  return null
}

function tableElement(view: EditorView, pos: number): HTMLTableElement | null {
  const dom = view.nodeDOM(pos)
  if (!(dom instanceof HTMLElement)) return null
  return dom instanceof HTMLTableElement ? dom : dom.querySelector('table')
}

/** Logical grid widths, including merged cells and cells spanning multiple rows. */
function recordedWidths(table: PMNode): number[] {
  const map = TableMap.get(table), result = Array<number>(map.width).fill(0), seen = new Set<number>()
  for (const offset of map.map) {
    if (seen.has(offset)) continue
    seen.add(offset)
    const cell = table.nodeAt(offset)
    if (!cell) continue
    const rect = map.findCell(offset)
    for (let col = rect.left; col < rect.right; col++) {
      const width = Number(cell.attrs.colwidth?.[col - rect.left])
      if (!result[col] && Number.isFinite(width) && width > 0) result[col] = width
    }
  }
  return result
}

function measuredWidths(table: PMNode, dom?: HTMLTableElement | null): number[] {
  const widths = recordedWidths(table)
  const known = widths.reduce((sum, width) => sum + width, 0), missing = widths.filter(width => !width).length
  const requested = Number(table.attrs.width) || dom?.offsetWidth || 0
  const fallback = missing && requested > known ? (requested - known) / missing : 100
  return widths.map((width, index) => width || parseFloat((dom?.querySelectorAll('col')[index] as HTMLElement | undefined)?.style.width ?? '') || Math.max(MIN_COLUMN, fallback))
}

/** Keep narrow columns usable while preserving proportions of the remaining columns. */
function scaleWidths(widths: number[], requested: number, min = MIN_COLUMN): number[] {
  const target = Math.round(Math.max(widths.length * min, Math.min(MAX_SIZE, requested)))
  const result = Array<number>(widths.length).fill(0), pending = new Set(widths.map((_, index) => index))
  let remaining = target
  while (pending.size) {
    const sum = [...pending].reduce((total, index) => total + widths[index], 0)
    const narrow = [...pending].filter(index => remaining * widths[index] / sum < min)
    if (!narrow.length) {
      let used = 0
      const indices = [...pending]
      indices.forEach((index, order) => {
        // Cumulative rounding ensures integer widths add up to the requested total.
        const cumulative = indices.slice(0, order + 1).reduce((total, current) => total + widths[current], 0)
        const next = Math.round(remaining * cumulative / sum)
        result[index] = next - used; used = next
      })
      break
    }
    for (const index of narrow) { result[index] = min; remaining -= min; pending.delete(index) }
  }
  return result
}

function writeWidths(tr: Transaction, table: LocatedTable, widths: number[]) {
  const map = TableMap.get(table.node), seen = new Set<number>()
  const width = widths.reduce((sum, value) => sum + value, 0)
  if (table.node.attrs.width !== width) tr.setNodeMarkup(table.pos, undefined, { ...table.node.attrs, width })
  for (const offset of map.map) {
    if (seen.has(offset)) continue
    seen.add(offset)
    const cell = table.node.nodeAt(offset)
    if (!cell) continue
    const rect = map.findCell(offset), colwidth = widths.slice(rect.left, rect.right)
    if (JSON.stringify(cell.attrs.colwidth) !== JSON.stringify(colwidth)) tr.setNodeMarkup(table.pos + 1 + offset, undefined, { ...cell.attrs, colwidth })
  }
}

function commit(view: EditorView, tr: Transaction): boolean {
  if (!tr.docChanged || !view.editable) return false
  const before = view.state.doc
  view.dispatch(closeHistory(tr))
  const changed = view.state.doc !== before
  if (changed) view.dispatch(closeHistory(view.state.tr))
  return changed
}

export function setTableWidth(editor: Editor, px: number): boolean {
  if (!Number.isFinite(px) || px <= 0) throw new Error('표 너비는 0보다 큰 숫자로 입력하세요.')
  const table = selectedTable(editor.state)
  if (!table) return false
  const widths = scaleWidths(measuredWidths(table.node, tableElement(editor.view, table.pos)), px)
  const tr = editor.state.tr
  writeWidths(tr, table, widths)
  return commit(editor.view, tr)
}

export function setTableAlignment(editor: Editor, alignment: TableAlignment): boolean {
  if (!['left', 'center', 'right'].includes(alignment)) throw new Error('올바른 표 정렬을 선택하세요.')
  const table = selectedTable(editor.state)
  if (!table || table.node.attrs.tableAlign === alignment) return false
  return commit(editor.view, editor.state.tr.setNodeMarkup(table.pos, undefined, { ...table.node.attrs, tableAlign: alignment }))
}

export function setTableWrap(editor: Editor, wrap: TableWrap): boolean {
  if (!['inline', 'left', 'right'].includes(wrap)) throw new Error('올바른 표 배치를 선택하세요.')
  const table = selectedTable(editor.state)
  if (!table || table.node.attrs.tableWrap === wrap) return false
  return commit(editor.view, editor.state.tr.setNodeMarkup(table.pos, undefined, { ...table.node.attrs, tableWrap: wrap }))
}

/** The table selection plugin attaches a root mousemove handler on press and
 * removes it only on mouseup/dragstart. Balance an interrupted press at the
 * root, outside the editable DOM, so it cannot be interpreted as a cell click. */
function guardCellSelection(view: EditorView) {
  const doc = view.dom.ownerDocument, win = doc.defaultView!
  let session: AbortController | undefined
  const clear = () => { session?.abort(); session = undefined }
  const interrupt = () => {
    if (!session) return
    clear()
    view.root.dispatchEvent(new win.MouseEvent('mouseup', { button:0, buttons:0, view:win }))
  }
  function arm(event: MouseEvent) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.buttons > 1 ||
        !(event.target instanceof Element) || !event.target.closest('td,th')) return
    session = new win.AbortController()
    const signal = session.signal, capture = { capture:true, signal }
    view.root.addEventListener('mouseup', clear, {signal})
    view.root.addEventListener('dragstart', clear, {signal})
    win.addEventListener('mousemove', e => { if (e.buttons !== 1) interrupt() }, capture)
    win.addEventListener('mousedown', interrupt, capture)
    win.addEventListener('pointercancel', interrupt, capture)
    win.addEventListener('contextmenu', interrupt, capture)
    win.addEventListener('blur', interrupt, {signal})
    win.addEventListener('keydown', e => { if (e.key === 'Escape') interrupt() }, capture)
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) interrupt() }, {signal})
  }
  view.dom.addEventListener('mousedown', arm)
  return () => { clear(); view.dom.removeEventListener('mousedown', arm) }
}

/** Column resizing changes colwidth only. Mirror its result to the DOCX table width. */
export const TableLayout = Extension.create({
  name: 'estimateTableLayout',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: layoutKey,
      view(view) {
        const destroy = guardCellSelection(view)
        const update = () => { for (const table of tableViews.get(view) ?? []) table.syncEditable() }
        update()
        return { update, destroy }
      },
      appendTransaction(transactions, oldState, state) {
        if (!transactions.some(tr => tr.docChanged) || transactions.some(isHistoryTransaction) || transactions.every(tr => tr.getMeta(layoutKey))) return null
        const tr = state.tr
        state.doc.descendants((node, pos) => {
          if (node.type.spec.tableRole !== 'table') return
          let oldPos = pos
          for (let index = transactions.length - 1; index >= 0; index--) oldPos = transactions[index].mapping.invert().map(oldPos, -1)
          const old = oldPos >= 0 && oldPos < oldState.doc.content.size ? oldState.doc.nodeAt(oldPos) : null
          if (!old || old.type !== node.type) return
          const widths = recordedWidths(node), previous = recordedWidths(old)
          if (JSON.stringify(widths) === JSON.stringify(previous)) return
          const fallback = measuredWidths(old)
          const width = Math.round(widths.reduce((sum, value, index) => sum + (value || (widths.length === fallback.length ? fallback[index] : MIN_COLUMN)), 0))
          if (width > 0 && node.attrs.width !== width) tr.setNodeMarkup(pos, undefined, { ...node.attrs, width })
        })
        return tr.docChanged ? tr.setMeta(layoutKey, true) : null
      },
    })]
  },
})

type ResizeSession = {
  original: PMNode; doc: PMNode; pointerId?: number; kind: 'table' | 'row' | 'column'; index: number
  startX: number; startY: number; scale: number; widths: number[]; heights: number[]
  nextWidths: number[]; nextHeights: number[]; moved: boolean
}

/** Adds Word-style handles around the standard Tiptap table/column-resize view. */
export class EstimateTableView extends TableView {
  private readonly view: EditorView
  private readonly moveHandle: HTMLDivElement
  private readonly resizeHandle: HTMLDivElement
  private readonly rowHandles: HTMLDivElement
  private readonly previewStyle: HTMLStyleElement
  private observer?: ResizeObserver
  private frame: number | null = null
  private destroyed = false
  private resizing: ResizeSession | null = null

  constructor(node: PMNode, cellMinWidth: number, view: EditorView, HTMLAttributes: Record<string, unknown> = {}) {
    super(node, cellMinWidth, view, HTMLAttributes)
    this.view = view
    this.dom.classList.add('estimate-table-wrapper')
    this.dom.dataset.tableResizeId = String(++viewId)
    this.dom.style.position = 'relative'
    this.dom.style.width = 'fit-content'
    this.dom.style.maxWidth = 'none'
    this.moveHandle = this.handle('table-move-handle', '표 선택 · 드래그하여 이동')
    this.moveHandle.draggable = true
    this.moveHandle.textContent = '✥'
    Object.assign(this.moveHandle.style, { left: '-15px', top: '-15px', width: '15px', height: '15px', cursor: 'move' })
    this.moveHandle.addEventListener('mousedown', this.selectTable)
    this.moveHandle.addEventListener('keydown', this.selectTableKey)
    // Let ProseMirror handle dragstart/drop using the selected table's native Slice.
    this.moveHandle.addEventListener('dragstart', this.selectForDrag)
    this.resizeHandle = this.handle('table-resize-handle', '표 너비와 높이 조절')
    Object.assign(this.resizeHandle.style, { right: '-6px', bottom: '-6px', width: '12px', height: '12px', cursor: 'nwse-resize', touchAction: 'none' })
    this.resizeHandle.addEventListener('pointerdown', this.startTableResize)
    this.table.addEventListener('mousedown', this.startColumnResize)
    this.rowHandles = document.createElement('div')
    this.rowHandles.className = 'table-row-resize-handles'
    this.rowHandles.contentEditable = 'false'
    Object.assign(this.rowHandles.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    this.dom.appendChild(this.rowHandles)
    this.rowHandles.addEventListener('pointerdown', this.startRowResize)
    this.previewStyle = this.dom.appendChild(document.createElement('style'))
    const views = tableViews.get(view) ?? new Set<EstimateTableView>()
    views.add(this); tableViews.set(view, views)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.scheduleHandles())
      this.observer.observe(this.table)
    }
    view.dom.ownerDocument.defaultView?.addEventListener('resize', this.scheduleHandles)
    this.applyLayout()
    this.scheduleHandles()
  }

  private handle(className: string, label: string) {
    const handle = document.createElement('div')
    handle.className = className; handle.contentEditable = 'false'
    handle.setAttribute('role', 'button'); handle.setAttribute('aria-label', label)
    handle.title = label; handle.tabIndex = -1
    Object.assign(handle.style, { position: 'absolute', zIndex: '3', userSelect: 'none' })
    this.dom.appendChild(handle)
    return handle
  }

  private position(): number | null {
    let found: number | null = null
    this.view.state.doc.descendants((node, pos) => {
      if (found !== null) return false
      // Copy/paste may reuse the same immutable node at several positions.
      if (node === this.node && this.view.nodeDOM(pos) === this.dom) { found = pos; return false }
    })
    return found
  }

  private select = () => {
    if (!this.view.editable) return
    const pos = this.position()
    if (pos !== null) this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)))
  }
  private selectTable = (event: MouseEvent) => {
    if (event.button !== 0 || event.ctrlKey) return
    this.select()
    // Keep the node selection while the browser prepares its native drag gesture.
    event.stopPropagation()
  }
  private selectTableKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.select(); this.view.focus() }
  }
  private selectForDrag = () => { this.select() }

  private applyLayout() {
    const wrap: TableWrap = this.node.attrs.tableWrap === 'left' || this.node.attrs.tableWrap === 'right' ? this.node.attrs.tableWrap : 'inline'
    const align: TableAlignment = this.node.attrs.tableAlign === 'center' || this.node.attrs.tableAlign === 'right' ? this.node.attrs.tableAlign : 'left'
    this.dom.dataset.tableAlign = align; this.dom.dataset.tableWrap = wrap
    this.dom.style.float = wrap === 'inline' ? 'none' : wrap
    this.dom.style.clear = wrap === 'inline' ? 'both' : 'none'
    this.dom.style.marginLeft = wrap === 'right' ? '12px' : wrap === 'left' || align === 'left' ? '0px' : 'auto'
    this.dom.style.marginRight = wrap === 'left' ? '12px' : wrap === 'right' || align === 'right' ? '0px' : 'auto'
    const widths = recordedWidths(this.node), width = Number(this.node.attrs.width)
    // Complete colwidth values are authoritative; attrs.width may be one transaction behind.
    if (widths.some(value => !value) && Number.isFinite(width) && width > 0) this.table.style.width = `${width}px`
    this.syncEditable()
  }

  /** Editable-only view updates do not call NodeView.update when its node is unchanged. */
  syncEditable() {
    const editable = this.view.editable
    if (!editable && this.resizing) this.cancelResize()
    for (const control of [this.moveHandle, this.resizeHandle, this.rowHandles]) if (control.hidden === editable) control.hidden = !editable
    this.moveHandle.tabIndex = editable ? 0 : -1
  }

  private scale() {
    const width = this.table.offsetWidth, rect = this.table.getBoundingClientRect()
    return width > 0 && rect.width > 0 ? rect.width / width : 1
  }

  private scheduleHandles = () => {
    if (this.destroyed || this.frame !== null) return
    const win = this.view.dom.ownerDocument.defaultView
    if (!win) return
    this.frame = win.requestAnimationFrame(() => { this.frame = null; if (!this.destroyed) this.layoutHandles() })
  }

  private layoutHandles() {
    const rows = Array.from(this.contentDOM.children).filter((row): row is HTMLTableRowElement => row instanceof HTMLTableRowElement)
    while (this.rowHandles.children.length > rows.length) this.rowHandles.lastElementChild!.remove()
    const base = this.dom.getBoundingClientRect(), scale = this.scale()
    rows.forEach((row, index) => {
      let handle = this.rowHandles.children[index] as HTMLDivElement | undefined
      if (!handle) {
        handle = document.createElement('div'); handle.className = 'table-row-resize-handle'
        handle.contentEditable = 'false'; handle.dataset.row = String(index)
        handle.title = `${index + 1}행 높이 조절`; handle.setAttribute('aria-label', handle.title)
        Object.assign(handle.style, { position: 'absolute', left: '3px', right: '3px', height: '5px', pointerEvents: 'auto', cursor: 'row-resize', touchAction: 'none', zIndex: '2' })
        this.rowHandles.appendChild(handle)
      }
      handle.style.top = `${(row.getBoundingClientRect().bottom - base.top) / scale - 2.5}px`
    })
  }

  private startTableResize = (event: PointerEvent) => this.startResize(event, 'table', -1)
  // Keep ProseMirror's edge hit testing and decorations. Its default mouse
  // handler commits on lost mouseup and interprets screen pixels as document
  // pixels. Route the actual gesture through the same preview as row resizing.
  private startColumnResize = (event: MouseEvent) => {
    const state = columnResizingPluginKey.getState(this.view.state)
    if (!state || state.activeHandle < 0 || state.dragging || !this.view.editable) return
    const target = event.target instanceof Element ? event.target.closest('td,th') : null
    if (!target || target.closest('table') !== this.table) return
    const pos = this.position()
    const map = TableMap.get(this.node)
    const offset = state.activeHandle - (pos ?? -1) - 1
    const bounds = target.getBoundingClientRect()
    if (pos === null || !map.map.includes(offset)
        || Math.min(Math.abs(event.clientX - bounds.left), Math.abs(event.clientX - bounds.right)) > 6) {
      this.view.dispatch(this.view.state.tr.setMeta(columnResizingPluginKey, { setHandle:-1 }))
      return
    }
    event.stopPropagation()
    if (event.button !== 0 || event.buttons > 1 || event.ctrlKey) return
    this.startResize(event, 'column', map.findCell(offset).right - 1)
  }
  private startRowResize = (event: PointerEvent) => {
    const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('.table-row-resize-handle') : null
    if (target && target.parentElement === this.rowHandles) this.startResize(event, 'row', Number(target.dataset.row))
  }
  private startResize(event: MouseEvent, kind: ResizeSession['kind'], index: number) {
    if (event.button !== 0 || event.buttons > 1 || event.ctrlKey || ('isPrimary' in event && event.isPrimary === false) || !this.view.editable || this.resizing) return
    const pos = this.position()
    if (pos === null) return
    const scale = this.scale(), rows = Array.from(this.contentDOM.children) as HTMLTableRowElement[]
    const heights = rows.map((el, index) => el.getBoundingClientRect().height / scale || el.offsetHeight || parseFloat(this.node.child(index).attrs.minHeight) || MIN_ROW)
    if (!heights.length || (kind === 'row' && !heights[index])) return
    const widths = measuredWidths(this.node, this.table)
    if (kind === 'column' && !widths[index]) return
    const pointerId = kind === 'column' ? undefined : (event as PointerEvent).pointerId
    this.resizing = { original: this.node, doc: this.view.state.doc, pointerId, kind, index, startX: event.clientX, startY: event.clientY, scale, widths, heights, nextWidths: widths, nextHeights: heights, moved: false }
    event.preventDefault(); event.stopPropagation()
    this.dom.classList.add('table-resizing')
    const doc = this.view.dom.ownerDocument
    if (kind === 'column') {
      this.view.dispatch(this.view.state.tr.setMeta(columnResizingPluginKey, { setDragging:{ startX:event.clientX, startWidth:widths[index] } }))
      doc.defaultView?.addEventListener('mousemove', this.moveResize, true)
      doc.defaultView?.addEventListener('mouseup', this.finishResize, true)
      doc.defaultView?.addEventListener('mousedown', this.cancelResize, true)
    } else {
      // Row handles can be recreated by a layout pass. Capture on the stable table wrapper.
      try { this.dom.setPointerCapture?.(pointerId!) } catch { /* Fall back to document events. */ }
      doc.addEventListener('pointermove', this.moveResize, true)
      doc.addEventListener('pointerup', this.finishResize, true)
      this.dom.addEventListener('lostpointercapture', this.cancelPointer)
    }
    doc.addEventListener('pointercancel', this.cancelPointer, true)
    doc.addEventListener('pointerdown', this.cancelPointer, true)
    doc.addEventListener('contextmenu', this.cancelResize, true)
    doc.addEventListener('visibilitychange', this.cancelHidden)
    doc.defaultView?.addEventListener('blur', this.cancelResize)
    doc.addEventListener('keydown', this.cancelResizeKey)
  }
  private moveResize = (event: MouseEvent) => {
    const drag = this.resizing
    if (!drag || (drag.pointerId !== undefined && (event as PointerEvent).pointerId !== drag.pointerId)) return
    if ((event.type.endsWith('move') && event.buttons !== 1) || this.view.state.doc !== drag.doc) { this.cancelResize(); return }
    event.preventDefault()
    const dx = (event.clientX - drag.startX) / drag.scale, dy = (event.clientY - drag.startY) / drag.scale
    const distance = drag.kind === 'row' ? Math.abs(dy) : drag.kind === 'column' ? Math.abs(dx) : Math.hypot(dx, dy)
    if (distance * drag.scale < 4) {
      if (drag.moved) { drag.moved = false; this.restorePreview() }
      return
    }
    drag.moved = true
    if (drag.kind === 'column') {
      drag.nextWidths = drag.widths.map((width, index) => index !== drag.index ? width
        : Math.round(Math.max(MIN_COLUMN, Math.min(MAX_SIZE, width + dx))))
      this.previewWidths(drag.nextWidths)
      this.layoutHandles()
      return
    }
    if (drag.kind === 'table') {
      drag.nextWidths = scaleWidths(drag.widths, drag.widths.reduce((sum, width) => sum + width, 0) + dx, this.cellMinWidth)
      const height = drag.heights.reduce((sum, value) => sum + value, 0)
      drag.nextHeights = scaleWidths(drag.heights, height + dy, MIN_ROW)
      this.previewWidths(drag.nextWidths)
    } else {
      drag.nextHeights = drag.heights.map((height, index) => index === drag.index ? Math.round(Math.max(MIN_ROW, Math.min(MAX_SIZE, height + dy))) : height)
    }
    this.previewHeights(drag.nextHeights)
    this.layoutHandles()
  }
  private previewWidths(widths: number[]) {
    this.table.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`
    this.table.style.minWidth = ''
    Array.from(this.colgroup.children).forEach((col, index) => { (col as HTMLElement).style.width = `${widths[index]}px`; (col as HTMLElement).style.minWidth = '' })
  }
  private previewHeights(heights: number[]) {
    // An outside-contentDOM stylesheet avoids row-attribute mutations being parsed
    // as document edits by ProseMirror's asynchronous DOM observer during a drag.
    const selector = `[data-table-resize-id="${this.dom.dataset.tableResizeId}"] > table > tbody > tr`
    this.previewStyle.textContent = heights.map((height, index) => `${selector}:nth-child(${index + 1}){height:${height}px!important}`).join('\n')
  }
  private stopResize() {
    const drag = this.resizing
    this.resizing = null
    const doc = this.view.dom.ownerDocument
    doc.removeEventListener('pointermove', this.moveResize, true)
    doc.removeEventListener('pointerup', this.finishResize, true)
    doc.removeEventListener('pointercancel', this.cancelPointer, true)
    doc.removeEventListener('pointerdown', this.cancelPointer, true)
    doc.removeEventListener('contextmenu', this.cancelResize, true)
    doc.removeEventListener('visibilitychange', this.cancelHidden)
    this.dom.removeEventListener('lostpointercapture', this.cancelPointer)
    doc.defaultView?.removeEventListener('blur', this.cancelResize)
    if (drag?.pointerId !== undefined && this.dom.hasPointerCapture?.(drag.pointerId)) this.dom.releasePointerCapture(drag.pointerId)
    if (drag?.kind === 'column') {
      doc.defaultView?.removeEventListener('mousemove', this.moveResize, true)
      doc.defaultView?.removeEventListener('mouseup', this.finishResize, true)
      doc.defaultView?.removeEventListener('mousedown', this.cancelResize, true)
      if (!this.destroyed && !this.view.isDestroyed && columnResizingPluginKey.getState(this.view.state)?.dragging) {
        this.view.dispatch(this.view.state.tr.setMeta(columnResizingPluginKey, { setDragging:null }))
      }
    }
    doc.removeEventListener('keydown', this.cancelResizeKey)
    this.dom.classList.remove('table-resizing')
    return drag
  }
  private restorePreview() {
    this.previewStyle.textContent = ''
    super.update(this.node)
    this.applyLayout(); this.scheduleHandles()
  }
  private finishResize = (event: MouseEvent) => {
    if (!this.resizing || (this.resizing.pointerId !== undefined && (event as PointerEvent).pointerId !== this.resizing.pointerId)) return
    if (event.button !== 0 || event.buttons !== 0) { this.cancelResize(); return }
    // The final position is meaningful even when a browser coalesced pointermove events.
    this.moveResize(event)
    const drag = this.stopResize(), pos = this.position()
    if (!drag?.moved || pos === null || this.view.state.doc !== drag.doc || this.node !== drag.original) { this.restorePreview(); return }
    const tr = this.view.state.tr
    if (drag.kind !== 'row') writeWidths(tr, { node: this.node, pos }, drag.nextWidths)
    this.node.forEach((row, offset, index) => {
      if (drag.kind === 'column' || (drag.kind === 'row' && index !== drag.index)) return
      const minHeight = `${drag.nextHeights[index]}px`
      if (row.attrs.minHeight !== minHeight) tr.setNodeMarkup(pos + 1 + offset, undefined, { ...row.attrs, minHeight })
    })
    commit(this.view, tr)
    this.restorePreview()
  }
  private cancelResize = () => { if (this.resizing) { this.stopResize(); this.restorePreview() } }
  private cancelHidden = () => { if (this.view.dom.ownerDocument.hidden) this.cancelResize() }
  private cancelPointer = (event: PointerEvent) => { if (this.resizing?.kind === 'column' || event.pointerId === this.resizing?.pointerId) this.cancelResize() }
  private cancelResizeKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); this.cancelResize() } }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    if (this.resizing && node !== this.node) this.cancelResize()
    // TableView now rejects any changed attributes. Folio owns these three
    // layout attributes and can update them in place without replacing handles.
    const { width, tableAlign, tableWrap } = node.attrs
    if (!node.hasMarkup(this.node.type, { ...this.node.attrs, width, tableAlign, tableWrap }, this.node.marks)) return false
    this.node = node
    if (!super.update(node)) return false
    this.applyLayout(); this.scheduleHandles()
    return true
  }

  stopEvent(event: Event) {
    const control = event.target instanceof HTMLElement ? event.target.closest('.table-move-handle,.table-resize-handle,.table-row-resize-handle') : null
    // Native ProseMirror drag handlers must receive dragstart/dragend/drop.
    return !!control && !['dragstart', 'dragend', 'dragover', 'dragenter', 'drop'].includes(event.type)
  }

  destroy() {
    this.destroyed = true
    this.table.removeEventListener('mousedown', this.startColumnResize)
    tableViews.get(this.view)?.delete(this)
    this.stopResize()
    this.observer?.disconnect()
    const win = this.view.dom.ownerDocument.defaultView
    if (this.frame !== null) win?.cancelAnimationFrame(this.frame)
    win?.removeEventListener('resize', this.scheduleHandles)
  }
}

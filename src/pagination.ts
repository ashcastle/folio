import { Extension, type JSONContent } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { PageSettings } from './docx'
import { documentSections } from './section-layout'
import type { DocumentPartCatalog } from './document-parts'
import { resolveDocumentSectionParts, resolveDocumentPageParts, type SectionDocumentParts } from './document-part-layout'
import { updatePageFields, type PageFieldContext } from './document-fields'
import './pagination.css'

const PX_PER_MM = 96 / 25.4
export const PAGE_GAP = 24
const key = new PluginKey<DecorationSet>('officerPagination')
const controllers = new WeakMap<HTMLElement, PaginationView>()
type Gap = { pos: number; height: number; inline: boolean }
type Line = { top: number; bottom: number; pos: number; block: HTMLElement; text?: Text; offset?: number; atom?: HTMLElement }
type PagePart = { path: string; distance: number; height: number }
export interface PhysicalPage { page: PageSettings; width: number; height: number; top: number; bottom: number; y: number; sectionIndex: number; blank?: boolean; pageNumber?: number; firstPage?: boolean; parts?: { header?: PagePart; footer?: PagePart } }
export interface PageLayout { page: PageSettings; width: number; height: number; top: number; bottom: number; gap: number; count: number; pages: PhysicalPage[]; totalHeight: number; partsResolved?: boolean }
export interface PaginationParts { catalog: DocumentPartCatalog; elements: ReadonlyMap<string, HTMLElement> }
export interface PaginationPartContext { sectionIndex: number; pageIndex: number; pageNumber: number; firstPage: boolean }

/** A projection of one document, never page nodes or synthetic content in its history. */
export const Pagination = Extension.create({
  name: 'officerPagination',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, previous) => tr.getMeta(key) ?? previous.map(tr.mapping, tr.doc),
      },
      props: { decorations: state => key.getState(state) },
      view: view => new PaginationView(view),
    })]
  },
})

export function setPaginationPage(root: HTMLElement, page: PageSettings) { controllers.get(root)?.setPage(page) }
export function setPaginationZoom(root: HTMLElement, ratio: number) { controllers.get(root)?.setZoom(ratio) }
export function setPaginationParts(root: HTMLElement, ready: Promise<PaginationParts>) { controllers.get(root)?.setParts(ready) }
export function paginationPartContext(root: HTMLElement, pos: number): PaginationPartContext | undefined { return controllers.get(root)?.partContext(pos) }
export function paginationRevision(root: HTMLElement) { return controllers.get(root)?.revision() }
export async function flushPagination(root: HTMLElement): Promise<PageLayout | undefined> {
  const controller = controllers.get(root)
  if (!controller) return
  for (;;) {
    const revision = controller.revision()
    await controller.waitForParts()
    await root.ownerDocument.fonts?.ready
    await Promise.all(Array.from(root.querySelectorAll('img')).map(img => img.decode?.().catch(() => {})))
    const current = controller.revision()
    if (revision.document === current.document && revision.parts === current.parts) break
  }
  controller.layout()
  if (root.dataset.paginationError) throw new Error(root.dataset.paginationError)
  return controller.result
}
export function paginationLayout(root: HTMLElement): PageLayout | undefined { return controllers.get(root)?.result }

/** Keep a break outside every intersecting line (also across adjacent table cells). */
export function safeLineCut(lines: Pick<Line, 'top' | 'bottom'>[], bottom: number, top: number): number {
  let cut = bottom
  for (let pass = 0; pass <= lines.length; pass++) {
    const crossing = lines.filter(line => line.top < cut - .5 && line.bottom > cut + .5)
    if (!crossing.length) break
    const next = Math.min(...crossing.map(line => line.top))
    if (next <= top + .5 || next >= cut) break
    cut = next
  }
  return cut
}

class PaginationView {
  private page?: PageSettings
  result?: PageLayout
  private frame = 0
  private running = false
  private destroyed = false
  private observer?: ResizeObserver
  private papers: HTMLElement
  private masks: HTMLElement
  private gaps: Gap[] = []
  private previewGaps: HTMLElement[] = []
  private previewMargins = new Map<HTMLElement, string>()
  private alignedCells: Decoration[] = []
  private geometry: Decoration[] = []
  private inkInsets: Decoration[] = []
  private sections: ReturnType<typeof documentSections> = []
  private parts?: PaginationParts
  private partsPending?: Promise<void>
  private partsVersion = 0
  private partsError?: Error
  private sectionParts: SectionDocumentParts[] = []
  private sectionStarts = new Map<number, number>()
  private partTemplates = new Map<string, { element: HTMLElement; height: number }>()
  private fieldPageCount = 1
  private surfaceWidth = 0
  private previewGeometry = new Map<HTMLElement, string>()
  private previewInk = new Map<HTMLElement, string>()
  private previewCellStyles = new Map<HTMLElement, string>()
  private zoom = 1
  constructor(private view: EditorView) {
    controllers.set(view.dom, this)
    const doc = view.dom.ownerDocument
    this.papers = doc.createElement('div'); this.papers.className = 'pagination-papers'; this.papers.setAttribute('aria-hidden', 'true')
    this.masks = doc.createElement('div'); this.masks.className = 'pagination-masks'; this.masks.setAttribute('aria-hidden', 'true')
    view.dom.parentElement?.prepend(this.papers)
    view.dom.parentElement?.append(this.masks)
    view.dom.addEventListener('load', this.schedule, true)
    view.dom.addEventListener('compositionend', this.schedule)
    doc.fonts?.addEventListener('loadingdone', this.schedule)
    doc.addEventListener('document-parts-updated', this.schedule)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this.schedule)
      this.observer.observe(view.dom)
    }
  }
  update(view: EditorView, previous: EditorView['state']) {
    if (this.running) return
    if (previous.doc !== view.state.doc || previous.plugins.some(plugin => plugin.spec.key !== key && plugin.props.decorations && plugin.props.decorations.call(plugin, previous) !== plugin.props.decorations.call(plugin, view.state))) this.schedule()
  }
  setPage(page: PageSettings) {
    if (page.width <= page.marginLeft + page.marginRight || page.height <= page.marginTop + page.marginBottom) return
    this.page = { ...page }
    const dom = this.view.dom
    dom.classList.add('paginated-document')
    dom.closest('.document-wrap')?.classList.add('has-pagination')
    // Section geometry is derived from the current document on each layout.
    // Changing a section or undoing it must not overwrite the final fallback.
    if (!dom.style.width) dom.style.width = `${page.width}mm`
    this.schedule()
  }
  setZoom(ratio: number) {
    this.zoom = Math.max(.25, Math.min(2, ratio))
    this.sizeSurface()
  }
  setParts(ready: Promise<PaginationParts>) {
    const version = ++this.partsVersion
    this.parts = undefined; this.partsError = undefined
    const pending = ready.then(async parts => {
      await Promise.all(Array.from(parts.elements.values()).flatMap(element => Array.from(element.querySelectorAll('img')).map(image => image.decode?.().catch(() => {}))))
      if (!this.destroyed && version === this.partsVersion) this.parts = parts
    }).catch(error => {
      if (!this.destroyed && version === this.partsVersion) this.partsError = error instanceof Error ? error : new Error(String(error))
    }).finally(() => {
      if (version === this.partsVersion) { this.partsPending = undefined; this.schedule() }
    })
    this.partsPending = pending
  }
  async waitForParts() {
    while (this.partsPending) await this.partsPending
    if (this.partsError) throw this.partsError
  }
  revision() { return { document: this.view.state.doc, parts: this.partsVersion } }
  private pageContext(sectionIndex: number, pageIndex: number): PaginationPartContext {
    let base = this.sectionParts[0]?.pageNumberStart ?? 1, previousStart = 0
    for (let index = 1; index <= sectionIndex; index++) {
      const start = this.sectionStarts.get(index) ?? pageIndex
      base = this.sectionParts[index]?.pageNumberStart ?? base + start - previousStart
      previousStart = start
    }
    const start = this.sectionStarts.get(sectionIndex) ?? 0
    return { sectionIndex, pageIndex, pageNumber: base + pageIndex - start, firstPage: pageIndex === start }
  }
  partContext(pos: number): PaginationPartContext | undefined {
    if (!this.result || !this.sections.length) return
    const position = Math.max(0, Math.min(this.view.state.doc.content.size, pos)), sectionIndex = this.sectionIndex(position)
    const coordinates = this.view.coordsAtPos(position), top = (coordinates.top - this.view.dom.getBoundingClientRect().top) / this.scale()
    const found = this.result.pages.findIndex(page => top >= page.y - .5 && top < page.y + page.height)
    return this.pageContext(sectionIndex, found < 0 ? this.sectionStarts.get(sectionIndex) ?? 0 : found)
  }
  private sizeSurface() {
    const wrap = this.view.dom.closest<HTMLElement>('.document-wrap')
    if (!wrap || !this.page) return
    wrap.style.zoom = ''
    wrap.style.setProperty('--page-zoom', String(this.zoom))
    wrap.style.width = `${(this.surfaceWidth || this.page.width * PX_PER_MM) * this.zoom}px`
    const height = this.result?.totalHeight ?? this.page.height * PX_PER_MM
    wrap.style.height = `${height * this.zoom}px`
  }
  private schedule = () => {
    if (this.destroyed || this.running || this.frame || !this.page) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.layout() })
  }
  private install() {
    const decorations = this.gaps.map((gap, index) => Decoration.widget(gap.pos, () => {
      const el = this.view.dom.ownerDocument.createElement(gap.inline ? 'span' : 'div')
      el.className = 'pagination-spacer'
      el.setAttribute('aria-hidden', 'true')
      el.style.height = `${gap.height}px`
      return el
    }, { side: -1, key: `page-gap-${index}-${gap.pos}-${gap.height}`, ignoreSelection: true }))
    this.view.dispatch(this.view.state.tr.setMeta(key, DecorationSet.create(this.view.state.doc, [...this.geometry, ...this.inkInsets, ...this.alignedCells, ...decorations])).setMeta('addToHistory', false))
  }
  private scale() {
    return this.view.dom.getBoundingClientRect().width / (this.surfaceWidth || this.page!.width * PX_PER_MM) || 1
  }
  private box(el: Element) {
    const rect = el.getBoundingClientRect(), root = this.view.dom.getBoundingClientRect(), scale = this.scale()
    return { top: (rect.top - root.top) / scale, bottom: (rect.bottom - root.top) / scale, height: rect.height / scale }
  }
  /** A list can contain a section marker. Descend only through containers that
   * cross one, retaining whole tables and ordinary lists as pagination units. */
  private flowBlocks(root = this.view.dom): HTMLElement[] {
    return Array.from(root.children).flatMap(el => {
      if (!(el instanceof HTMLElement) || el.matches('.pagination-spacer,.ai-inline-original') || !el.getClientRects().length) return []
      if (!el.matches('table,.tableWrapper,[data-ai-review-preview]') && el.querySelector('.section-break')) return this.flowBlocks(el)
      return [el]
    })
  }
  private sectionIndex(pos: number) {
    return this.sections.find(section => pos <= section.to)?.index ?? this.sections.length - 1
  }
  private fieldContext(sectionIndex: number, pageNumber: number): PageFieldContext {
    return { pageNumber, pageCount: this.fieldPageCount, numberFormat: this.sectionParts[sectionIndex]?.pageNumberFormat }
  }
  private partTemplate(kind: 'header' | 'footer', path: string, width: number, fields: PageFieldContext) {
    const source = this.parts?.elements.get(path)
    if (!source) throw new Error('머리말·꼬리말 미리보기를 준비하지 못했습니다.')
    const key = JSON.stringify([kind, path, width, source.querySelector('[data-page-field]') ? fields : null]), cached = this.partTemplates.get(key)
    if (cached) return cached
    const copy = this.view.dom.ownerDocument.createElement('div'); copy.className = `pagination-${kind}`
    copy.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;width:${width}px;`
    const content = source.cloneNode(true) as HTMLElement
    content.removeAttribute('contenteditable'); content.removeAttribute('role'); content.removeAttribute('aria-label')
    content.style.cssText += ';display:flow-root;width:100%;min-height:0;margin:0;padding:0;'
    content.querySelectorAll('.table-move-handle,.table-resize-handle,.table-row-resize-handles,.pagination-spacer').forEach(el => el.remove())
    updatePageFields(content, fields)
    copy.append(content); this.masks.append(copy)
    // Include glyph overhang (e.g. accented titles) in the measured story height.
    const bounds = copy.getBoundingClientRect(), range = copy.ownerDocument.createRange(), walker = copy.ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT)
    let top = bounds.top, bottom = bounds.bottom
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent?.trim()) continue
      range.selectNodeContents(walker.currentNode)
      for (const rect of range.getClientRects()) if (rect.width && rect.height) { top = Math.min(top, rect.top); bottom = Math.max(bottom, rect.bottom) }
    }
    content.style.paddingTop = `${Math.max(0, bounds.top - top) / this.scale()}px`
    content.style.paddingBottom = `${Math.max(0, bottom - bounds.bottom) / this.scale()}px`
    // Normalise transformed DOMRect rounding without ever rounding glyphs inward.
    const result = { element: copy, height: Math.ceil(this.box(copy).height * 1024) / 1024 }
    copy.remove(); this.partTemplates.set(key, result)
    return result
  }
  private physicalPage(sectionIndex: number, y: number, pageIndex: number, blank = false): PhysicalPage {
    const page = this.sections[sectionIndex].page
    if (!this.sectionStarts.has(sectionIndex)) this.sectionStarts.set(sectionIndex, pageIndex)
    const result: PhysicalPage = { page: { ...page }, width: page.width * PX_PER_MM, height: page.height * PX_PER_MM, top: page.marginTop * PX_PER_MM, bottom: page.marginBottom * PX_PER_MM, y, sectionIndex }
    if (blank) { result.blank = true; return result }
    if (this.parts) {
      const context = this.pageContext(sectionIndex, pageIndex), selection = resolveDocumentPageParts(this.sectionParts[sectionIndex], context)
      result.pageNumber = context.pageNumber; result.firstPage = context.firstPage; result.parts = {}
      for (const kind of ['header', 'footer'] as const) {
        const selected = selection[kind]
        if (!selected) continue
        const measured = this.partTemplate(kind, selected.path, (page.width - page.marginLeft - page.marginRight) * PX_PER_MM, this.fieldContext(sectionIndex, context.pageNumber))
        const distance = selection[kind === 'header' ? 'headerDistance' : 'footerDistance'] * PX_PER_MM
        result.parts[kind] = { path: selected.path, distance, height: measured.height }
        const edge = kind === 'header' ? 'top' : 'bottom'
        result[edge] = Math.max(result[edge], distance + measured.height)
      }
      if (result.height - result.top - result.bottom < 10 * PX_PER_MM) throw new Error('머리말·꼬리말과 여백이 본문 영역보다 큽니다. 높이 또는 용지 설정을 확인하세요.')
    }
    return result
  }
  private applySectionGeometry() {
    const root = this.view.dom, first = this.sections[0].page
    const bodyWidth = this.surfaceWidth - (first.marginLeft + first.marginRight) * PX_PER_MM
    const positions = new Map<globalThis.Node, { pos: number; size: number }>()
    this.view.state.doc.descendants((node, pos) => { const dom = this.view.nodeDOM(pos); if (dom) positions.set(dom, { pos, size: node.nodeSize }) })
    const scale = this.scale(), base = root.getBoundingClientRect()
    for (const block of this.flowBlocks()) {
      if (block.matches('.section-break,.page-break')) continue
      const located = positions.get(block)
      let pos: number
      try { pos = located?.pos ?? this.view.posAtDOM(block, 0) } catch { continue }
      const page = this.sections[this.sectionIndex(pos)].page, style = getComputedStyle(block), bounds = block.getBoundingClientRect()
      const targetWidth = (page.width - page.marginLeft - page.marginRight) * PX_PER_MM
      const delta = (page.marginLeft - first.marginLeft) * PX_PER_MM
      const number = (value: string) => parseFloat(value) || 0
      let left = number(style.marginLeft) + delta, right: number | undefined, width: number | undefined
      const table = block.matches('table') ? block : block.querySelector(':scope > table')
      if (table) {
        const available = targetWidth - Math.max(0, (block.parentElement!.getBoundingClientRect().left - base.left) / scale - first.marginLeft * PX_PER_MM)
        const tableWidth = bounds.width / scale, align = block.dataset.tableAlign
        if (style.float === 'right') { left = number(style.marginLeft); right = bodyWidth - targetWidth - delta + number(style.marginRight) }
        else if (style.float !== 'left') { left = delta + (align === 'right' ? Math.max(0, available - tableWidth) : align === 'center' ? Math.max(0, (available - tableWidth) / 2) : 0); right = 0 }
      } else if (!block.matches('.ooxml-object')) {
        // Natural container indents (lists/quotes) and paragraph indents are
        // already included in this measured width; only the paper delta changes.
        width = Math.max(1, bounds.width / scale + targetWidth - bodyWidth)
      }
      // Node views may legitimately refresh their own inline margins when inner
      // page spacers change. Keep projection values separate from their styles.
      const css = `--pagination-left:${left}px;${right === undefined ? '' : `--pagination-right:${right}px;`}${width === undefined ? '' : `--pagination-width:${width}px;`}--page-body-height:${(page.height - page.marginTop - page.marginBottom) * PX_PER_MM}px;`
      const classes=['pagination-flow',...(right===undefined?[]:['pagination-flow-right']),...(width===undefined?[]:['pagination-flow-width'])]
      if (located) this.geometry.push(Decoration.node(located.pos, located.pos + located.size, { style: css, class:classes.join(' ') }))
      else if (block.matches('[data-ai-review-preview]')) { this.previewGeometry.set(block, block.getAttribute('style') ?? ''); block.style.cssText += css;block.classList.add(...classes) }
    }
    if (this.geometry.length) this.install()
  }
  /** Tight line-height can place accents/descenders outside a paragraph's CSS
   * box. Include that measured ink before page cutting and masking; otherwise
   * the first/last line can be clipped even when its line box fits the page. */
  private containTextInk() {
    const positions = new Map<globalThis.Node, {pos:number;size:number}>()
    this.view.state.doc.descendants((node,pos)=>{if(node.isTextblock){const dom=this.view.nodeDOM(pos);if(dom)positions.set(dom,{pos,size:node.nodeSize})}})
    for(const block of this.view.dom.querySelectorAll<HTMLElement>('p,h1,h2,h3,h4,h5,h6,pre')){
      if(!block.getClientRects().length||block.closest('.ai-inline-original'))continue
      const lines=this.lines(block);if(!lines.length)continue
      const box=this.box(block),top=Math.max(0,box.top-Math.min(...lines.map(line=>line.top))),bottom=Math.max(0,Math.max(...lines.map(line=>line.bottom))-box.bottom)
      if(top<.5&&bottom<.5)continue
      const style=getComputedStyle(block),css=`--pagination-ink-top:${(parseFloat(style.paddingTop)||0)+top}px;--pagination-ink-bottom:${(parseFloat(style.paddingBottom)||0)+bottom}px;`
      const located=positions.get(block)
      if(located)this.inkInsets.push(Decoration.node(located.pos,located.pos+located.size,{class:'pagination-ink',style:css}))
      else if(block.closest('[data-ai-review-preview]')){this.previewInk.set(block,block.getAttribute('style')??'');block.style.cssText+=css;block.classList.add('pagination-ink')}
    }
    if(this.inkInsets.length)this.install()
  }
  /** Read actual glyph lines, not a character-count estimate. Ranges also retain marks and IME text. */
  private lines(root: HTMLElement): Line[] {
    const lines: Line[] = [], doc = root.ownerDocument, scale = this.scale(), base = this.view.dom.getBoundingClientRect().top
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const range = doc.createRange()
    while (walker.nextNode()) {
      const text = walker.currentNode as Text, parent = text.parentElement
      if (!text.length || !parent || parent.closest('.pagination-spacer,.ai-inline-original,.table-row-resize-handles,[contenteditable="false"]:not([data-ai-review-preview])') || !parent.getClientRects().length) continue
      const block = parent.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6,pre,li') ?? root
      range.selectNodeContents(text)
      const rects = Array.from(range.getClientRects()).filter(rect => rect.height > 0)
      let from = 0
      for (const rect of rects) {
        // Find the first character on this line with O(log n) range measurements.
        let lo = from, hi = text.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          range.setStart(text, mid); range.setEnd(text, Math.min(mid + 1, text.length))
          const probe = range.getBoundingClientRect()
          if (probe.bottom <= rect.top + 1) lo = mid + 1; else hi = mid
        }
        from = lo
        if (from >= text.length) continue
        let pos: number
        try { pos = this.view.posAtDOM(text, from) } catch { continue }
        const top = (rect.top - base) / scale, bottom = (rect.bottom - base) / scale
        const previous = lines.find(line => line.block === block && Math.abs(line.top - top) < 3)
        if (previous) { previous.bottom = Math.max(previous.bottom, bottom); previous.top = Math.min(previous.top, top); previous.pos = Math.min(previous.pos, pos) }
        else lines.push({ top, bottom, pos, block, text, offset: from })
      }
    }
    for (const el of root.querySelectorAll<HTMLElement>('img,.ooxml-object, p:has(>br:only-child)')) {
      if (!el.getClientRects().length || el.closest('.ai-inline-original')) continue
      const box = this.box(el)
      try { lines.push({ ...box, pos: this.view.posAtDOM(el, 0), block: el.closest<HTMLElement>('p,h1,h2,h3,pre,li') ?? root, atom: el }) } catch { /* preview atoms */ }
    }
    return lines.sort((a, b) => a.top - b.top || a.pos - b.pos)
  }
  private addGap(pos: number, height: number, inline: boolean) {
    if (height < .5 || pos < 0 || pos > this.view.state.doc.content.size) return false
    const previous = this.gaps.find(gap => gap.pos === pos)
    if (previous) previous.height += height
    else this.gaps.push({ pos, height, inline })
    return true
  }
  private gapAtLine(line: Line, height: number) {
    if (!line.block.closest('[data-ai-review-preview]')) return this.addGap(line.pos, height, true)
    const gap = this.view.dom.ownerDocument.createElement('span')
    gap.className = 'pagination-spacer'; gap.style.height = `${height}px`; gap.setAttribute('aria-hidden', 'true')
    if (line.text) {
      const range = this.view.dom.ownerDocument.createRange()
      range.setStart(line.text, line.offset ?? 0); range.collapse(true); range.insertNode(gap)
    } else if (line.atom) line.atom.before(gap)
    else line.block.prepend(gap)
    this.previewGaps.push(gap)
    return true
  }
  private gapBefore(block: HTMLElement, height: number) {
    if (block.matches('[data-ai-review-preview]')) {
      if (!this.previewMargins.has(block)) this.previewMargins.set(block, block.style.marginTop)
      block.style.marginTop = `${(parseFloat(getComputedStyle(block).marginTop) || 0) + height}px`
      return true
    }
    return this.addGap(this.view.posAtDOM(block, 0) - (block.matches('p,h1,h2,h3,blockquote,ul,ol,pre') ? 1 : 0), height, false)
  }
  private freezeCellAlignment() {
    // CSS vertical-align would recenter a cell after each page spacer increased
    // its row's height. Preserve its natural offset instead, before adding gaps.
    for (const cell of this.view.dom.querySelectorAll<HTMLElement>('td,th')) {
      const computed = getComputedStyle(cell), first = cell.firstElementChild
      if (!first || !['middle', 'bottom'].includes(computed.verticalAlign) || cell.closest('.ai-inline-original')) continue
      const padding = Math.max(0, this.box(first).top - this.box(cell).top - (parseFloat(computed.borderTopWidth) || 0) / 2 - (parseFloat(getComputedStyle(first).marginTop) || 0))
      const style = `vertical-align:top;padding-top:${padding}px;`
      if (cell.closest('[data-ai-review-preview]')) {
        this.previewCellStyles.set(cell, cell.getAttribute('style') ?? '')
        cell.style.cssText += style
      } else {
        const pos = this.view.posAtDOM(cell, 0) - 1, node = this.view.state.doc.nodeAt(pos)
        if (node && ['tableCell', 'tableHeader'].includes(node.type.name)) this.alignedCells.push(Decoration.node(pos, pos + node.nodeSize, { style }))
      }
    }
    if (this.alignedCells.length) this.install()
  }
  layout(fieldPass = 0) {
    if (!this.page || this.running || this.destroyed || this.view.composing || !this.view.dom.getBoundingClientRect().width) return
    if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0 }
    this.running = true
    const dom = this.view.dom
    const scroll = dom.closest<HTMLElement>('.canvas'), oldScroll = scroll?.scrollTop ?? 0
    const viewport = scroll?.getBoundingClientRect()
    const cursor = this.view.hasFocus() && this.view.state.selection.empty ? this.view.coordsAtPos(this.view.state.selection.head) : undefined
    const followCursor = !!(cursor && viewport && cursor.bottom >= viewport.top && cursor.top <= viewport.bottom)
    let repeatForFields = false
    try {
      if (this.partsError) throw this.partsError
      this.sections = documentSections(this.view.state.doc, this.page)
      this.sectionStarts = new Map([[0, 0]]); this.partTemplates.clear()
      this.sectionParts = this.parts ? resolveDocumentSectionParts(this.parts.catalog, this.sections.map(section => section.xml), Object.fromEntries(((this.view.state.doc.attrs.parts ?? []) as { path: string; content: JSONContent }[]).map(part => [part.path, part.content]))) : []
      const first = this.sections[0].page
      this.surfaceWidth = Math.max(...this.sections.map(section => section.page.width)) * PX_PER_MM
      dom.style.width = `${this.surfaceWidth}px`
      dom.style.padding = `${first.marginTop}mm ${first.marginRight}mm ${first.marginBottom}mm ${first.marginLeft}mm`
      dom.style.setProperty('--page-body-height', `${(first.height - first.marginTop - first.marginBottom) * PX_PER_MM}px`)
      const wrap = dom.closest<HTMLElement>('.document-wrap')
      wrap?.style.setProperty('--page-width', `${this.surfaceWidth}px`)
      wrap?.style.setProperty('--page-margin-left', `${first.marginLeft}mm`)
      wrap?.style.setProperty('--page-margin-right', `${first.marginRight}mm`)
      for (const gap of this.previewGaps) { const parent = gap.parentElement; gap.remove(); parent?.normalize() }
      this.previewGaps = []
      for (const [el, margin] of this.previewMargins) el.style.marginTop = margin
      this.previewMargins.clear()
      for (const [el, style] of this.previewCellStyles) el.style.cssText = style
      this.previewCellStyles.clear()
      for(const [el,style]of this.previewInk){el.style.cssText=style;el.classList.remove('pagination-ink')}
      this.previewInk.clear()
      for (const [el, style] of this.previewGeometry) {el.style.cssText = style;el.classList.remove('pagination-flow','pagination-flow-right','pagination-flow-width')}
      this.previewGeometry.clear()
      this.gaps = []; this.alignedCells = []; this.geometry = []; this.inkInsets=[]; this.install()
      dom.style.minHeight = `${first.height * PX_PER_MM}px`
      if (this.sections.some(section => (Object.keys(first) as (keyof PageSettings)[]).some(key => Math.abs(section.page[key] - first[key]) > .01))) this.applySectionGeometry()
      const pages: PhysicalPage[] = [this.physicalPage(0, 0, 0)]
      dom.style.paddingTop = `${pages[0].top}px`
      this.containTextInk()
      this.freezeCellAlignment()
      let pageIndex = 0, lastBottom = pages[0].top, activeSection = 0
      const explicit = new Set<number>()
      // Each pass advances one physical page. No document transaction, synthetic paragraph,
      // row, or hard break is ever inserted, so saving and undo keep the original semantics.
      let complete = false
      for (let pass = 0; pass < 1000; pass++) {
        const current = pages[pageIndex], { height, top, bottom } = current, bodyHeight = height - top - bottom
        const start = current.y + top, end = current.y + height - bottom
        const nextPage = (sectionIndex = activeSection) => {
          if (!pages[pageIndex + 1]) pages.push(this.physicalPage(sectionIndex, current.y + height + PAGE_GAP, pageIndex + 1))
          return pages[pageIndex + 1]
        }
        const nextStart = (pos: number) => { const next = nextPage(this.sectionIndex(pos)); return next.y + next.top }
        const blocks = this.flowBlocks()
        lastBottom = Math.max(top, ...blocks.map(el => this.box(el).bottom))
        let handled = false
        let advanceTo = pageIndex + 1
        for (const [blockIndex, block] of blocks.entries()) {
          const box = this.box(block)
          if (box.bottom < start - .5) continue
          if (block.matches('.page-break,.section-break')) {
            let pos: number
            try { pos = this.view.posAtDOM(block, 0) } catch { continue }
            const node = this.view.state.doc.nodeAt(pos)
            if (explicit.has(pos)) continue
            explicit.add(pos)
            if (node?.type.name === 'sectionBreak') {
              const following = this.sections.find(section => section.startBreakPos === pos)
              if (following) {
                activeSection = following.index
                const samePaper = Math.abs(current.page.width - following.page.width) < .01 && Math.abs(current.page.height - following.page.height) < .01
                if (following.breakType === 'continuous' && samePaper) { this.sectionStarts.set(following.index, pageIndex); continue }
                const parity = following.breakType === 'oddPage' ? 1 : following.breakType === 'evenPage' ? 0 : undefined
                if (parity !== undefined && (pageIndex + 2) % 2 !== parity) {
                  const blank = this.physicalPage(current.sectionIndex, current.y + height + PAGE_GAP, pageIndex + 1, true)
                  pages[pageIndex + 1] = blank
                  advanceTo++
                  this.sectionStarts.set(following.index, advanceTo)
                  pages[advanceTo] = this.physicalPage(activeSection, blank.y + blank.height + PAGE_GAP, advanceTo)
                }
                this.sectionStarts.set(following.index, advanceTo)
              }
            }
            const next = pages[advanceTo] ?? nextPage(activeSection)
            if (this.addGap(pos, next.y + next.top - box.top, false)) { this.install(); handled = true; break }
          }
          const keepNext = block.matches('h1,h2,h3,h4,h5,h6,[data-estimate-detail="heading"],[data-estimate-detail="title"]')
          const following = blocks[blockIndex + 1]
          const headingNeedsNext = keepNext && following && box.top > start + .5 && this.box(following).top + Math.min(this.box(following).height, parseFloat(getComputedStyle(following).lineHeight) || 20) > end
          if (box.bottom <= end + .5 && !headingNeedsNext) continue
          const table = block.matches('table') ? block : block.querySelector('table')
          const textLines = !table ? this.lines(block) : []
          const maySplitParagraph = !keepNext && block.matches('p,pre') && !block.querySelector('img,.ooxml-object') && textLines.length >= 4 && textLines.filter(line => line.bottom <= end + .5).length >= 2
          if (table) {
            const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr,:scope > thead > tr,:scope > tr'))
            const crossing = rows.find(row => this.box(row).bottom > end + .5)
            if (crossing) {
              const rowBox = this.box(crossing)
              if (rowBox.height <= bodyHeight && rowBox.top > start + .5) {
                const lines = this.lines(table)
                for (const cell of table.querySelectorAll<HTMLElement>('td,th')) {
                  const bounds = this.box(cell)
                  if (bounds.top > rowBox.top + .5 || bounds.bottom <= rowBox.top) continue
                  const cellLines = lines.filter(line => cell.contains(line.block))
                  const cut = safeLineCut(cellLines, rowBox.top, start)
                  const line = cellLines.find(line => line.top >= cut - .5)
                  if (line) handled = this.gapAtLine(line, nextStart(line.pos) - cut) || handled
                }
                if (handled) this.install()
                break
              }
            }
          } else if (box.height <= bodyHeight && box.top > start + .5 && !maySplitParagraph) {
            // Keep images/short paragraphs together, and headings with the next line.
            try { this.gapBefore(block, nextStart(this.view.posAtDOM(block, 0)) - box.top) } catch { break }
            this.install(); handled = true; break
          }
          const lines = table ? this.lines(block) : textLines
          // A tall table row can cross pages: insert a gap in each intersecting
          // cell's text flow. Rowspan/colspan and table editing positions stay intact.
          const containers = table ? Array.from(table.querySelectorAll<HTMLElement>('td,th')).filter(cell => { const b = this.box(cell); return b.top < end && b.bottom > end }) : [block]
          for (const container of containers) {
            // Columns with different fonts/vertical alignment need independent
            // line cuts. Looking for one shared gap can retreat an entire page.
            const cellLines = lines.filter(line => container.contains(line.block))
            // Avoid leaving a single trailing line of an ordinary paragraph.
            const overflow = !table ? cellLines.filter(line => line.bottom > end + .5) : []
            const boundary = overflow.length === 1 && cellLines.length > 3 ? cellLines[cellLines.length - 2].top : end
            const cut = safeLineCut(cellLines, boundary, start)
            const next = cellLines.find(line => line.top >= cut - .5)
            if (next) handled = this.gapAtLine(next, nextStart(next.pos) - cut) || handled
          }
          if (handled) this.install()
          break
        }
        if (!handled && lastBottom <= end + .5) { complete = true; break }
        if (!pages[advanceTo]) nextPage()
        pageIndex = advanceTo
      }
      if (!complete) {
        // Never mask or print an unmeasured tail. The intact content stays visible.
        this.result = undefined; this.papers.replaceChildren(); this.masks.replaceChildren()
        dom.style.background = 'white'; dom.style.minHeight = '0'
        const wrap = dom.closest<HTMLElement>('.document-wrap')
        if (wrap) wrap.style.height = `${dom.scrollHeight * this.zoom}px`
        dom.dataset.paginationError = '문서의 쪽 배치를 완료하지 못했습니다. 지나치게 큰 표·개체의 크기를 확인하세요.'
        dom.dispatchEvent(new CustomEvent('pagination-error', { bubbles: true, detail: dom.dataset.paginationError }))
        return
      }
      delete dom.dataset.paginationError; dom.style.background = ''
      const count = Math.max(1, pageIndex + 1), last = pages[count - 1], totalHeight = last.y + last.height
      repeatForFields = count !== this.fieldPageCount && !!this.parts && Array.from(this.parts.elements.values()).some(element => element.querySelector('[data-page-field="NUMPAGES"]'))
      if (repeatForFields && fieldPass >= 8) throw new Error('전체 쪽 수 필드의 배치가 안정되지 않았습니다. 머리말·꼬리말의 너비나 글자 크기를 조정해 주세요.')
      dom.style.paddingBottom = `${last.bottom}px`
      dom.style.minHeight = `${totalHeight}px`
      this.result = { page: { ...first }, width: this.surfaceWidth, height: pages[0].height, top: pages[0].top, bottom: pages[0].bottom, gap: PAGE_GAP, count, pages: pages.slice(0, count), totalHeight, ...(this.parts ? { partsResolved: true } : {}) }
      this.sizeSurface()
      this.drawPages()
      dom.dataset.pageCount = String(count)
      dom.dispatchEvent(new CustomEvent('pagination-change', { bubbles: true, detail: { count } }))
      if (scroll) {
        scroll.scrollTop = oldScroll
        if (followCursor && viewport) {
          const caret = this.view.coordsAtPos(this.view.state.selection.head)
          if (caret.bottom > viewport.bottom - 16) scroll.scrollTop += caret.bottom - viewport.bottom + 16
          else if (caret.top < viewport.top + 16) scroll.scrollTop += caret.top - viewport.top - 16
        }
      }
    } catch (error) {
      this.result = undefined; this.papers.replaceChildren(); this.masks.replaceChildren()
      dom.style.background = 'white'; dom.style.minHeight = '0'
      dom.dataset.paginationError = error instanceof Error ? error.message : String(error)
      dom.dispatchEvent(new CustomEvent('pagination-error', { bubbles: true, detail: dom.dataset.paginationError }))
    } finally { this.running = false }
    if (repeatForFields && this.result) { this.fieldPageCount = this.result.count; this.layout(fieldPass + 1) }
  }
  private drawPages() {
    const layout = this.result!, doc = this.view.dom.ownerDocument
    this.papers.replaceChildren(); this.masks.replaceChildren()
    for (const [index, physical] of layout.pages.entries()) {
      const { y, width, height, top, bottom, page } = physical
      const paper = doc.createElement('div'); paper.className = 'pagination-paper'
      paper.style.cssText = `top:${y}px;height:${height}px;width:${width}px`
      paper.dataset.page = String(index + 1); this.papers.append(paper)
      for (const kind of ['header', 'footer'] as const) {
        if(physical.blank)continue
        if (layout.partsResolved) {
          const selected = physical.parts?.[kind]
          if (!selected) continue
          const template = this.partTemplate(kind, selected.path, (page.width - page.marginLeft - page.marginRight) * PX_PER_MM, this.fieldContext(physical.sectionIndex, physical.pageNumber ?? index + 1))
          const copy = template.element.cloneNode(true) as HTMLElement
          copy.style.cssText = `position:absolute;left:${page.marginLeft}mm;width:${page.width - page.marginLeft - page.marginRight}mm;top:${kind === 'header' ? y + selected.distance : y + height - selected.distance - selected.height}px;`
          copy.dataset.page = String(index + 1); copy.dataset.partPath = selected.path
          this.masks.append(copy)
          continue
        }
        const part = this.view.dom.closest('.document-wrap')?.querySelector<HTMLElement>(`:scope > .document-${kind}:not([hidden]) .tiptap`)
        if (!part) continue
        const copy = doc.createElement('div'); copy.className = `pagination-${kind}`
        copy.dataset.page = String(index + 1)
        copy.style.cssText = `position:absolute;left:${page.marginLeft}mm;width:${page.width - page.marginLeft - page.marginRight}mm;${kind === 'header' ? `top:${y + 5 * PX_PER_MM}px` : `top:${y + height - 5 * PX_PER_MM}px;transform:translateY(-100%)`};max-height:${kind === 'header' ? top : bottom}px;overflow:hidden;`
        const content = part.cloneNode(true) as HTMLElement
        content.removeAttribute('contenteditable'); content.removeAttribute('role'); content.removeAttribute('aria-label')
        content.querySelectorAll('.table-move-handle,.table-resize-handle,.table-row-resize-handles,.pagination-spacer').forEach(el => el.remove())
        copy.append(content); this.masks.append(copy)
      }
      for (const [offset, maskHeight, className] of [[y, top, 'pagination-margin'], [y + height - bottom, bottom, 'pagination-margin'], [y + height, index < layout.count - 1 ? layout.gap : 0, 'pagination-gutter']] as const) {
        if (!maskHeight) continue
        const mask = doc.createElement('div'); mask.className = className; mask.style.cssText = `top:${offset}px;height:${maskHeight}px;width:${className === 'pagination-gutter' ? layout.width : width}px`; this.masks.append(mask)
        if (className === 'pagination-gutter') { const label = doc.createElement('span'); label.textContent = `${index + 1} / ${layout.count}`; mask.append(label) }
      }
    }
  }
  destroy() {
    this.destroyed = true; controllers.delete(this.view.dom)
    cancelAnimationFrame(this.frame); this.observer?.disconnect()
    this.view.dom.removeEventListener('load', this.schedule, true)
    this.view.dom.removeEventListener('compositionend', this.schedule)
    this.view.dom.ownerDocument.fonts?.removeEventListener('loadingdone', this.schedule)
    this.view.dom.ownerDocument.removeEventListener('document-parts-updated', this.schedule)
    this.papers.remove(); this.masks.remove()
  }
}

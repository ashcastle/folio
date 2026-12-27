import JSZip from 'jszip'
import type { PageSettings } from './docx'
import { flushPagination, paginationRevision, type PageLayout } from './pagination'
import numberingCss from './document-numbering.css?inline'

/** Ratios, shared by the selector and keyboard commands. */
export const ZOOM_STEPS = [0.25, 0.5, 0.65, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2] as const
export const clampZoom = (value: number): number => Number.isFinite(value) ? Math.min(2, Math.max(0.25, value)) : 1
export function stepZoom(value: number, direction: 'in' | 'out'): number {
  const current = clampZoom(value)
  return direction === 'in'
    ? ZOOM_STEPS.find(step => step > current + 0.00001) ?? 2
    : [...ZOOM_STEPS].reverse().find(step => step < current - 0.00001) ?? 0.25
}
export type DocumentViewAction = 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'print'
export type DocumentViewKey = Pick<KeyboardEvent, 'key'> & Partial<Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented'>>
/** The caller owns preventDefault, open-dialog checks, and applying the action. */
export function documentViewAction(event: DocumentViewKey): DocumentViewAction | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing || event.defaultPrevented) return null
  if (event.key === '+' || event.key === '=' || event.key === 'Add' || event.code === 'NumpadAdd') return 'zoom-in'
  if (event.key === '-' || event.key === 'Subtract' || event.code === 'NumpadSubtract') return 'zoom-out'
  if (!event.shiftKey && (event.key === '0' || event.code === 'Numpad0')) return 'zoom-reset'
  if (!event.shiftKey && (event.key.toLowerCase() === 'p' || event.code === 'KeyP')) return 'print'
  return null
}

export interface DocxPrintOptions {
  /** .document-wrap containing the main .tiptap and optional header/footer previews. */
  root: HTMLElement
  page: PageSettings
  title?: string
  /** Only used for section metadata; the printed content always comes from the current DOM. */
  source?: Uint8Array
}
export interface PreparedDocumentPrint { html: string; page: PageSettings; warnings: string[]; pageCount?: number; pages?: {width:number;height:number}[] }
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const MATH = 'http://www.w3.org/1998/Math/MathML'
const MAX_IMAGE = 32 * 1024 * 1024
const raster = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i
const htmlTags = new Set('div span p h1 h2 h3 h4 h5 h6 strong b em i u s del ins sub sup mark br hr a ul ol li table colgroup col thead tbody tfoot tr th td img blockquote pre code'.split(' '))
const svgTags = new Set('svg g rect ellipse circle line polyline polygon path text tspan title desc'.split(' '))
const mathTags = new Set('math mrow mi mn mo mtext ms mspace mfrac msqrt mroot msup msub msubsup mtable mtr mtd mfenced mover munder munderover mstyle mpadded menclose mphantom'.split(' '))
const classes = new Set('tiptap tableWrapper document-image ooxml-object page-break section-break reviewInsertion reviewDeletion reviewComment pagination-spacer officer-numbered-paragraph officer-number-marker'.split(' '))
const styles = new Set(('color background background-color font-family font-size font-weight font-style font-variant font-variant-numeric ' +
  'line-height letter-spacing text-align text-indent text-decoration text-decoration-line text-decoration-color text-decoration-style text-transform white-space overflow-wrap word-break ' +
  'width min-width max-width height min-height max-height aspect-ratio object-fit object-position vertical-align border border-top border-right border-bottom border-left border-color border-style border-width border-collapse border-spacing ' +
  'padding padding-top padding-right padding-bottom padding-left margin margin-top margin-right margin-bottom margin-left float clear table-layout list-style-type display').split(' '))
// CSSOM can enumerate a border shorthand as three properties per side.
// Keep the same value checks for each one when copying into the print document.
for (const side of ['top', 'right', 'bottom', 'left']) {
  for (const part of ['width', 'style', 'color']) styles.add('border-' + side + '-' + part)
}
const attributes = new Set('colspan rowspan span start reversed type width height alt dir lang data-wrap data-table-align data-table-wrap data-officer-number'.split(' '))
const vectorAttributes = new Set('width height viewBox x y x1 y1 x2 y2 dx dy cx cy r rx ry d points transform fill fill-opacity stroke stroke-width stroke-linejoin paint-order stroke-opacity opacity font-size font-family font-weight text-anchor dominant-baseline preserveAspectRatio display mathvariant mathsize mathcolor mathbackground stretchy fence separator accent accentunder columnalign rowalign columnspacing rowspacing linethickness'.split(' '))
const drop = 'script,style,link,meta,iframe,object,embed,template,button,input,select,textarea,form,.column-resize-handle,.table-move-handle,.table-resize-handle,.table-row-resize-handle,.ProseMirror-gapcursor,.ProseMirror-separator'

function checkedPage(page: PageSettings): PageSettings {
  const keys = ['width', 'height', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight'] as const
  if (keys.some(key => !Number.isFinite(page[key]) || page[key] < 0 || page[key] > 2000) || page.width <= page.marginLeft + page.marginRight || page.height <= page.marginTop + page.marginBottom) throw new Error('인쇄 용지 크기와 여백이 올바르지 않습니다.')
  return Object.fromEntries(keys.map(key => [key, Math.round(page[key] * 1000) / 1000])) as unknown as PageSettings
}

const documentCss = `
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#222;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:11pt;line-height:1.2}
.tiptap{overflow-wrap:break-word;width:auto!important;min-height:0!important;padding:0!important;margin:0!important;zoom:1!important;outline:none}
.tiptap:after{content:'';display:block;clear:both}p{overflow-wrap:anywhere;margin:0 0 6pt}h1{font-size:24pt;margin:0 0 12pt;line-height:1.25}h2{font-size:18pt;margin:12pt 0 8pt}h3{font-size:14pt;margin:10pt 0 6pt}
h4{font-size:12pt;margin:8pt 0 6pt}h5,h6{font-size:11pt;margin:6pt 0 6pt}
strong,b{font-weight:700}ul,ol{padding-left:1.7em}a{color:#215cba}blockquote{margin-left:1em}pre{white-space:pre-wrap}
.tableWrapper{overflow:visible;margin:0 0 6pt}table{border-collapse:collapse;table-layout:fixed;width:100%;margin:0}td,th{border:1px solid #b5b9bb;padding:5px 7px;vertical-align:top;min-width:16px}th{background:#e8edf1;font-weight:bold;text-align:left}td>p:last-child,th>p:last-child{margin-bottom:0}thead{display:table-header-group}tr{break-inside:avoid}
img{max-width:100%;height:auto;vertical-align:baseline}img[data-wrap=left]{float:left;margin:0 10px 6px 0}img[data-wrap=right]{float:right;margin:0 0 6px 10px}
.ooxml-object{display:inline-block;max-width:100%;vertical-align:middle;white-space:normal}.ooxml-object svg{width:auto;height:auto;max-width:100%}.ooxml-object math{font-size:1.15em}
.page-break{break-before:page;page-break-before:always;height:0;overflow:hidden;border:0;margin:0;font-size:0;color:transparent}.section-break{break-after:page;page-break-after:always;height:0;overflow:hidden;border:0;margin:0;font-size:0;color:transparent}
.document-header,.document-footer{position:fixed;left:0;right:0;padding:0;border:0;background:#fff}
`

async function sectionMetadata(source: Uint8Array | undefined, warn: (message: string) => void): Promise<{ header: number; footer: number }> {
  const result = { header: 5.08, footer: 5.08 }
  if (!source) return result
  if (source.byteLength > MAX_IMAGE) throw new Error('인쇄 원본 DOCX가 너무 큽니다.')
  const zip = await JSZip.loadAsync(source), entry = zip.file('word/document.xml')
  if (!entry) throw new Error('인쇄 원본 DOCX 본문을 찾을 수 없습니다.')
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
  if (size && size > 16 * 1024 * 1024) throw new Error('인쇄 원본 XML이 너무 큽니다.')
  const xml = await entry.async('string')
  if (xml.length > 16 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('인쇄 원본 XML을 읽을 수 없습니다.')
  const parsed = new DOMParser().parseFromString(xml, 'application/xml')
  if (parsed.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('인쇄 원본 XML이 올바르지 않습니다.')
  const sections = Array.from(parsed.getElementsByTagNameNS(W, 'sectPr')), last = sections.at(-1)
  const margin = last?.getElementsByTagNameNS(W, 'pgMar')[0]
  for (const kind of ['header', 'footer'] as const) {
    const value = margin?.getAttributeNS(W, kind)
    if (value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0) result[kind] = Number(value) * 25.4 / 1440
  }
  if (sections.length > 1) warn('다중 구역의 머리말·꼬리말은 현재 화면의 기본 미리보기를 공통으로 사용합니다.')
  if (Array.from(parsed.getElementsByTagNameNS(W, 'headerReference')).concat(Array.from(parsed.getElementsByTagNameNS(W, 'footerReference'))).some(el => ['first', 'even'].includes(el.getAttributeNS(W, 'type') ?? ''))) warn('첫 페이지·짝수 페이지 전용 머리말·꼬리말은 현재 화면의 미리보기로 인쇄됩니다.')
  return result
}

/** Copy only inert presentation nodes; editor listeners, raw OOXML attributes and external URLs are never exported. */
async function printableClone(source: globalThis.Node, doc: Document, warn: (message: string) => void, freeze = false): Promise<globalThis.Node | null> {
  if (source.nodeType === 3) return doc.createTextNode(source.textContent ?? '')
  if (source.nodeType !== 1) return null
  const el = source as Element
  if (el.matches(drop) || el.hasAttribute('hidden') || el.classList.contains('ai-inline-original')) return null
  const computed = freeze ? el.ownerDocument.defaultView?.getComputedStyle(el) : undefined
  if (computed?.display === 'none') return null
  const ns = el.namespaceURI, name = el.localName, allowed = ns === HTML ? htmlTags.has(name) : ns === SVG ? svgTags.has(name) : ns === MATH && mathTags.has(name)
  const copy = allowed ? doc.createElementNS(ns, name) : doc.createDocumentFragment()
  if (copy instanceof Element) {
    for (const attr of Array.from(el.attributes)) {
      if ((attributes.has(attr.name) || ((ns === SVG || ns === MATH) && vectorAttributes.has(attr.name))) && !/url\s*\(|javascript:|[\\<>@]/i.test(attr.value)) copy.setAttribute(attr.name, attr.value)
    }
    const className = Array.from(el.classList).filter(name => classes.has(name)).join(' ')
    if (className) copy.setAttribute('class', className)
    const inline = (el as HTMLElement).style
    if (inline) for (const property of Array.from(inline)) {
      const value = inline.getPropertyValue(property)
      // Reject escaped values too: CSS escapes must not disguise url()/expression().
      if (styles.has(property) && !/[\\<>@]|url\s*\(|expression\s*\(|image-set\s*\(|var\s*\(/i.test(value)) (copy as HTMLElement).style.setProperty(property, value)
    }
    // Freeze the same resolved font/spacing/table geometry used by the editor.
    // Native print uses a separate WebView and must not independently reflow it.
    if (computed && ns === HTML) for (const property of styles) {
      // A computed block height made explicit changes margin collapsing (lists,
      // paragraphs). Only atomic elements have an intrinsic fixed height.
      if (property === 'height' && !['img', 'svg'].includes(name) && !el.classList.contains('pagination-spacer')) continue
      const value = computed.getPropertyValue(property)
      if (value && !/[\\<>@]|url\s*\(|expression\s*\(|image-set\s*\(/i.test(value)) (copy as HTMLElement).style.setProperty(property, value)
    }
    if (name === 'img' && ns === HTML) {
      let src = el.getAttribute('src') ?? ''
      if (src.startsWith('blob:')) {
        try {
          const response = await fetch(src), blob = await response.blob()
          if (!/^image\/(png|jpeg|gif|webp)$/i.test(blob.type) || blob.size > MAX_IMAGE) throw new Error('image')
          const bytes = new Uint8Array(await blob.arrayBuffer())
          let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
          src = `data:${blob.type};base64,${btoa(binary)}`
        } catch { src = '' }
      }
      if (!raster.test(src) || src.length > MAX_IMAGE * 1.4) {
        warn('불러올 수 없는 이미지 또는 외부 이미지는 인쇄에서 제외했습니다.')
        return doc.createTextNode(el.getAttribute('alt') ?? '')
      }
      copy.setAttribute('src', src)
    }
  }
  for (const child of Array.from(source.childNodes)) { const clean = await printableClone(child, doc, warn, freeze); if (clean) copy.appendChild(clean) }
  return copy
}

/** Each sheet clips the already paginated flow at its body boundaries. Text remains
 * selectable/vector, and browser print cannot choose different line/row breaks. */
type PrintedPart = { kind: 'header' | 'footer'; content: Node; top: number }
function appendPages(doc: Document, content: Node, layout: PageLayout, parts: Map<number, PrintedPart[]>) {
  const main = doc.createElement('main'); main.className = 'officer-print-pages'
  for (const [index, physical] of layout.pages.entries()) {
    const {width,height,top,bottom,y,page}=physical
    const paper = doc.createElement('section'); paper.className = 'officer-print-page'; paper.dataset.page = String(index + 1)
    paper.style.cssText = `width:${width}px;height:${height}px;position:relative;overflow:hidden;break-after:page;page-break-after:always;background:white;page:officer-page-${index};`
    if(physical.blank){main.append(paper);continue}
    const viewport = doc.createElement('div'); viewport.className = 'officer-print-body'
    viewport.style.cssText = `position:absolute;left:0;right:0;top:${top}px;height:${height - top - bottom}px;overflow:hidden;`
    const flow = doc.createElement('div'); flow.className = 'officer-print-flow'
    flow.style.cssText = `position:absolute;left:0;top:${-y - top}px;width:${layout.width}px;`
    flow.append(content.cloneNode(true)); viewport.append(flow); paper.append(viewport)
    for (const {kind, content: part, top: partTop} of parts.get(index) ?? []) {
      const host = doc.createElement('div'); host.className = `document-${kind}`
      host.style.cssText = `position:absolute;left:${page.marginLeft}mm;right:${page.marginRight}mm;top:${partTop}px;`
      host.append(part.cloneNode(true)); paper.append(host)
    }
    main.append(paper)
  }
  main.lastElementChild?.setAttribute('style', main.lastElementChild.getAttribute('style') + 'break-after:auto;page-break-after:auto;')
  doc.body.append(main)
}

/** A standalone, resource-contained document for native print_document({html,page}) or a browser print frame. */
export async function prepareDocxPrint(options: DocxPrintOptions): Promise<PreparedDocumentPrint> {
  const page = checkedPage(options.page), warnings: string[] = [], warn = (message: string) => { if (!warnings.includes(message)) warnings.push(message) }
  const sourceBody = options.root.matches('.tiptap') ? options.root : Array.from(options.root.querySelectorAll<HTMLElement>('.tiptap')).find(el => !el.closest('.document-header,.document-footer,.document-part-bank,.pagination-header,.pagination-footer'))
  if (!sourceBody) throw new Error('인쇄할 문서 본문을 찾을 수 없습니다.')
  const requested = paginationRevision(sourceBody)
  const layout = await flushPagination(sourceBody)
  const revision = paginationRevision(sourceBody)
  if (requested && requested.document !== revision?.document) throw new Error('인쇄 준비 중 문서가 변경됐습니다. 다시 인쇄하세요.')
  const section = layout ? { header: 5.08, footer: 5.08 } : await sectionMetadata(options.source, warn)
  const doc = document.implementation.createHTMLDocument(options.title || '문서')
  doc.documentElement.lang = 'ko'
  const charset = doc.createElement('meta'); charset.setAttribute('charset', 'utf-8'); doc.head.prepend(charset)
  const csp = doc.createElement('meta'); csp.httpEquiv = 'Content-Security-Policy'; csp.content = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; base-uri 'none'; form-action 'none'"; doc.head.append(csp)
  const printPage=layout?.pages[0].page??page
  const style = doc.createElement('style'), mm = (value: number) => Math.round(value * 1000) / 1000
  style.textContent = layout
    ? `@page{size:${printPage.width}mm ${printPage.height}mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}.pagination-spacer{display:block!important;line-height:0!important;font-size:0!important}.page-break,.section-break{break-before:auto!important;break-after:auto!important;page-break-before:auto!important;page-break-after:auto!important}.officer-print-page{isolation:isolate}.officer-print-flow>.tiptap{display:flow-root;position:relative}.officer-print-page *{animation:none!important;transition:none!important}`
    : `@page{size:${page.width}mm ${page.height}mm;margin:${page.marginTop}mm ${page.marginRight}mm ${page.marginBottom}mm ${page.marginLeft}mm}\n${documentCss}\n.document-header{top:${mm(section.header - page.marginTop)}mm}.document-footer{bottom:${mm(section.footer - page.marginBottom)}mm}`
  style.textContent += '\n' + numberingCss
  doc.head.append(style)
  if(layout)style.textContent+=layout.pages.map((physical,index)=>`@page officer-page-${index}{size:${mm(physical.page.width)}mm ${mm(physical.page.height)}mm;margin:0}`).join('')
  const parts = new Map<number, PrintedPart[]>()
  if (layout) {
    // Clone each rendered story at its actual section width. A shared hidden
    // source can wrap differently and cannot identify first/even/blank pages.
    const scale = sourceBody.getBoundingClientRect().width / layout.width || 1
    for (const [index, physical] of layout.pages.entries()) {
      if (physical.blank) continue
      const printed: PrintedPart[] = []
      for (const kind of ['header', 'footer'] as const) {
        const rendered = options.root.querySelector<HTMLElement>(`.pagination-${kind}[data-page="${index + 1}"]`)
        if (!rendered) continue
        const element = rendered.querySelector('.tiptap') ?? rendered
        const content = await printableClone(element, doc, warn, true)
        if (!content) continue
        const top = (rendered.getBoundingClientRect().top - sourceBody.getBoundingClientRect().top) / scale - physical.y
        printed.push({ kind, content, top })
      }
      parts.set(index, printed)
    }
  } else for (const kind of ['header', 'footer'] as const) {
    const sourcePart = options.root.querySelector<HTMLElement>(`.document-${kind}:not([hidden])`)
    if (!sourcePart) continue
    const host = doc.createElement('div'); host.className = `document-${kind}`
    const content = await printableClone(sourcePart.querySelector('.tiptap') ?? sourcePart, doc, warn)
    if (content) host.append(content)
    doc.body.append(host)
  }
  const content = await printableClone(sourceBody, doc, warn, !!layout)
  if (layout && content) appendPages(doc, content, layout, parts)
  else { const main = doc.createElement('main'); if (content) main.append(content); doc.body.append(main) }
  const html = '<!doctype html>\n' + doc.documentElement.outerHTML
  const current = paginationRevision(sourceBody)
  if (revision && (current?.document !== revision.document || current?.parts !== revision.parts)) throw new Error('인쇄 준비 중 문서가 변경됐습니다. 다시 인쇄하세요.')
  if (html.length > 48 * 1024 * 1024) throw new Error('인쇄 문서가 너무 큽니다.')
  return { html, page: printPage, warnings, ...(layout ? { pageCount: layout.count, pages:layout.pages.map(physical=>({width:physical.page.width,height:physical.page.height})) } : {}) }
}

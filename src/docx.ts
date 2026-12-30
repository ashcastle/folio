import JSZip from 'jszip'
import { patchDocxText } from './docx-text-edits'
import type { JSONContent } from '@tiptap/core'
import { drawingXml, imageFromDataUrl, imageWrap, importedImage, isPlainInlinePicture, mergeProperties as mergePropertyXml, namespaceAttributes, packageTarget, parseFragment, preservedNode, readEmbeddedImages, serializeXml, setImageWrap, standaloneXml } from './ooxml-preservation'
import { DEFAULT_PAGE, readSectionProperties, validatedSectionPage, writeSectionProperties, type PageSettings } from './section-layout'
import { parsePackageXml as xml } from './ooxml-xml'
import {createNumberingReader,documentNumbering,numberingFormat,numberingHtmlType,numberingStart,type NumberingInfo,type NumberingLevel} from './document-numbering'
import {paragraphDefaults} from './document-typography'
import {paragraphMarks} from './paragraph-input'
export { DEFAULT_PAGE, type PageSettings } from './section-layout'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MAX_XML = 16 * 1024 * 1024
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml'
const COMMENTS_EXTENDED_REL = 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended'
type Attrs = NonNullable<JSONContent['attrs']>
type Mark = NonNullable<JSONContent['marks']>[number]
type RunStyle = { bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; script?: 'baseline' | 'superscript' | 'subscript'; fontFamily?: string; fontSize?: string; color?: string; backgroundColor?: string; ooxmlRPr?: string }
type ListInfo = NumberingInfo
type Style = { run: RunStyle; paragraph: Attrs }
const children = (el: Element | null | undefined, name?: string): Element[] => Array.from(el?.children ?? []).filter(c => !name || c.localName === name)
const child = (el: Element | null | undefined, name: string) => children(el, name)[0]
const all = (el: Element | Document, name: string): Element[] => Array.from(el.getElementsByTagNameNS('*', name))
const a = (el: Element | null | undefined, name = 'val'): string | undefined => el?.getAttributeNS(W, name) ?? el?.getAttribute(`w:${name}`) ?? undefined
const on = (el: Element | undefined) => !!el && !['0', 'false', 'off', 'none'].includes(a(el) ?? '')
const number = (s: unknown, fallback = 0) => typeof s === 'number' && Number.isFinite(s) ? s : typeof s === 'string' && s.trim() && Number.isFinite(Number(s)) ? Number(s) : fallback
const positive = (s: unknown, fallback = 1) => Math.max(1, Math.min(1000, Math.floor(number(s, fallback))))
const round = (n: number) => Math.round(n * 1000) / 1000
const twipsToMm = (v: unknown, fallback: number) => round(number(v, fallback * 1440 / 25.4) * 25.4 / 1440)
const color = (v?: string | null): string | undefined => v && /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined
const emptyP = (): JSONContent => ({ type: 'paragraph' })

async function openZip(data: Uint8Array | ArrayBuffer): Promise<JSZip> {
  if (data.byteLength > 32 * 1024 * 1024) throw new Error('32MB 이하의 DOCX 파일을 선택하세요.')
  let zip: JSZip
  try { zip = await JSZip.loadAsync(data) } catch { throw new Error('올바른 DOCX 파일이 아닙니다. 암호로 보호된 파일은 지원하지 않습니다.') }
  const entries = Object.values(zip.files)
  if (entries.length > 2000) throw new Error('파일에 포함된 항목이 너무 많습니다.')
  // JSZip has not inflated entries yet. Check its central-directory sizes first.
  const total = entries.reduce((sum, entry) => sum + number((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize), 0)
  if (total > 128 * 1024 * 1024) throw new Error('압축 해제된 문서가 128MB를 초과합니다.')
  if (entries.some(e => /vbaProject\.bin$/i.test(e.name))) throw new Error('매크로가 포함된 문서는 지원하지 않습니다. DOCX로 다시 저장하세요.')
  if (!zip.file('word/document.xml')) throw new Error('DOCX 본문을 찾을 수 없습니다.')
  return zip
}

async function readPart(zip: JSZip, name: string): Promise<XMLDocument | undefined> {
  const entry = zip.file(name)
  if (!entry) return undefined
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
  if (number(size) > MAX_XML) throw new Error(`${name}: XML이 너무 큽니다.`)
  return xml(await entry.async('uint8array'), name)
}

function runProperties(pr?: Element): RunStyle {
  const result: RunStyle = {}
  for (const [tag, key] of [['b', 'bold'], ['i', 'italic'], ['strike', 'strike']] as const) {
    const item = child(pr, tag)
    if (item) result[key] = on(item)
  }
  const u = child(pr, 'u')
  // A color-only underline element (as written by Pages) does not override its inherited value.
  if (a(u)) result.underline = a(u) !== 'none'
  const script = a(child(pr, 'vertAlign'))
  if (script === 'baseline' || script === 'superscript' || script === 'subscript') result.script = script
  const fonts = child(pr, 'rFonts')
  const family = a(fonts, 'ascii') || a(fonts, 'hAnsi') || a(fonts, 'eastAsia')
  if (family) result.fontFamily = family
  const size = a(child(pr, 'sz'))
  if (size && number(size) > 0) result.fontSize = `${number(size) / 2}pt`
  const c = a(child(pr, 'color'))
  if (c) result.color = color(c) ?? '#000000'
  const fill = a(child(pr, 'shd'), 'fill')
  if (fill) result.backgroundColor = color(fill)
  const highlight = a(child(pr, 'highlight'))
  const highlights: Record<string, string> = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff' }
  if (highlight) result.backgroundColor = highlights[highlight]
  return result
}

function paragraphProperties(pr?: Element): Attrs {
  const attrs: Attrs = {}
  const numPr = child(pr, 'numPr')
  if (a(child(numPr, 'numId')) !== undefined) attrs.numberingId = a(child(numPr, 'numId'))
  if (a(child(numPr, 'ilvl')) !== undefined) attrs.numberingLevel = number(a(child(numPr, 'ilvl')))
  const align = a(child(pr, 'jc'))
  if (align) attrs.textAlign = ({ both: 'justify', start: 'left', end: 'right' } as Record<string, string>)[align] ?? (['left', 'right', 'center', 'justify'].includes(align) ? align : 'left')
  const spacing = child(pr, 'spacing')
  if (a(spacing, 'before') !== undefined) attrs.spacingBefore = number(a(spacing, 'before')) / 20
  if (a(spacing, 'after') !== undefined) attrs.spacingAfter = number(a(spacing, 'after')) / 20
  // The value and its unit rule may come from different style levels. Resolve
  // them together only after the paragraph's complete cascade is known.
  if (a(spacing, 'line') !== undefined) attrs.lineHeightValue = number(a(spacing, 'line'))
  if (a(spacing, 'lineRule')) attrs.lineHeightRule = a(spacing, 'lineRule')
  const outline = a(child(pr, 'outlineLvl'))
  if (outline !== undefined && number(outline) < 6) attrs.level = number(outline) + 1
  const indent = child(pr, 'ind')
  if (a(indent, 'left') !== undefined || a(indent, 'start') !== undefined) attrs.indentLeft = number(a(indent, 'left') ?? a(indent, 'start')) / 20
  if (a(indent, 'right') !== undefined || a(indent, 'end') !== undefined) attrs.indentRight = number(a(indent, 'right') ?? a(indent, 'end')) / 20
  if (a(indent, 'firstLine') !== undefined || a(indent, 'hanging') !== undefined) attrs.firstLinePt = a(indent, 'hanging') !== undefined ? -number(a(indent, 'hanging')) / 20 : number(a(indent, 'firstLine')) / 20
  return attrs
}

function styleReader(doc?: XMLDocument) {
  const defaults = doc ? all(doc, 'docDefaults')[0] : undefined
  const base: Style = { run: runProperties(child(child(defaults, 'rPrDefault'), 'rPr')), paragraph: paragraphProperties(child(child(defaults, 'pPrDefault'), 'pPr')) }
  const styles = new Map((doc ? all(doc, 'style') : []).map(el => [a(el, 'styleId'), el]))
  const defaultId = [...styles].find(([, el]) => a(el, 'type') === 'paragraph' && a(el, 'default') === '1')?.[0]
  const resolve = (id?: string, seen = new Set<string>(), inheritDefaults = true): Style => {
    const initial = () => ({ run: { ...(inheritDefaults ? base.run : {}) }, paragraph: { ...(inheritDefaults ? base.paragraph : {}) } })
    if (!id || seen.has(id) || seen.size > 16) return initial()
    const el = styles.get(id)
    if (!el) return initial()
    seen.add(id)
    const parent = resolve(a(child(el, 'basedOn')), seen, inheritDefaults)
    const paragraph = paragraphProperties(child(el, 'pPr'))
    delete paragraph.numberingLevel // In styles the numbering level is selected by lvl/pStyle, not ilvl.
    if (paragraph.numberingId !== undefined) paragraph.numberingStyle = id
    return { run: { ...parent.run, ...runProperties(child(el, 'rPr')) }, paragraph: { ...parent.paragraph, ...paragraph } }
  }
  return { resolve, character: (id: string) => resolve(id, new Set(), false).run, defaultId }
}

function marksFromStyle(style: RunStyle): Mark[] {
  const marks: Mark[] = []
  for (const key of ['bold', 'italic', 'underline', 'strike'] as const) if (style[key]) marks.push({ type: key })
  if (style.script === 'superscript' || style.script === 'subscript') marks.push({ type: style.script })
  const attrs: Attrs = {}
  for (const key of ['fontFamily', 'fontSize', 'color', 'backgroundColor', 'ooxmlRPr'] as const) if (style[key]) attrs[key] = style[key]
  if (Object.keys(attrs).length) marks.push({ type: 'textStyle', attrs })
  return marks
}

function safeHref(href: string | undefined): string | undefined {
  if (!href || /[\u0000-\u0020\u007f]/.test(href)) return undefined
  return /^(?:https?:\/\/|mailto:|#[\w-])/i.test(href) ? href : undefined
}

function borderValue(border?: Element): string | undefined {
  if (!border) return undefined
  const value = a(border)
  if (value === 'nil' || value === 'none') return 'none'
  const style = value === 'double' ? 'double' : value?.toLowerCase().includes('dash') ? 'dashed' : value === 'dotted' ? 'dotted' : 'solid'
  return `${round(number(a(border, 'sz'), 4) / 6)}px ${style} ${color(a(border, 'color')) ?? '#000000'}`
}

export async function importDocx(data: Uint8Array | ArrayBuffer): Promise<{ content: JSONContent; warnings: string[]; source: Uint8Array; page: PageSettings }> {
  const zip = await openZip(data)
  const [doc, stylesDoc, numsDoc, rels] = await Promise.all(['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'].map(name => readPart(zip, name)))
  if (!doc) throw new Error('본문이 없습니다.')
  const body = all(doc, 'body')[0]
  if (!body) throw new Error('DOCX 본문이 올바르지 않습니다.')
  // Proofing anchors and last-rendered page boundaries are application caches,
  // not document objects or explicit page breaks. Strip them from the parsed
  // view, including tables/revisions/fields; leave the source bytes untouched.
  for (const name of ['proofErr', 'lastRenderedPageBreak']) {
    for (const marker of Array.from(doc.getElementsByTagNameNS(W, name))) marker.remove()
  }
  const warnings = new Set<string>()
  const styles = styleReader(stylesDoc), listInfo = createNumberingReader(numsDoc, id => styles.resolve(id).paragraph, message => warnings.add(message))
  const relationships = new Map((rels ? all(rels, 'Relationship') : []).map(el => [el.getAttribute('Id'), el.getAttribute('Target') ?? '']))
  const warn = (s: string) => warnings.add(s)
  const images = await readEmbeddedImages(zip, rels)
  const unverifiedDrawings = new Set(all(body, 'drawing'))
  const chartViews = rels && body.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/chart', 'chart').length
    ? await (await import('./docx-charts')).readDocumentCharts(zip, rels, unverifiedDrawings)
    : undefined
  const commentTarget = rels ? all(rels, 'Relationship').find(el => el.getAttribute('Type')?.endsWith('/comments') && el.getAttribute('TargetMode') !== 'External')?.getAttribute('Target') : undefined
  const extendedTarget = rels ? all(rels, 'Relationship').find(el => el.getAttribute('Type') === COMMENTS_EXTENDED_REL && el.getAttribute('TargetMode') !== 'External')?.getAttribute('Target') : undefined
  const commentsDoc = await readPart(zip, commentTarget ? packageTarget(commentTarget) ?? 'word/comments.xml' : 'word/comments.xml')
  const commentsExtended = await readPart(zip, extendedTarget ? packageTarget(extendedTarget) ?? 'word/commentsExtended.xml' : 'word/commentsExtended.xml')
  const resolvedComments = new Set((commentsExtended ? all(commentsExtended, 'commentEx') : []).filter(el => ['1', 'true'].includes(el.getAttributeNS(W15, 'done') ?? '')).map(el => el.getAttributeNS(W15, 'paraId')))
  const comments = new Map((commentsDoc ? all(commentsDoc, 'comment') : []).map(el => [a(el, 'id') ?? '', {
    id: a(el, 'id') ?? '', author: a(el, 'author') ?? '', date: a(el, 'date') ?? '', initials: a(el, 'initials') ?? '',
    text: children(el, 'p').map(p => all(p, 't').map(t => t.textContent ?? '').join('')).join('\n'), resolved: resolvedComments.has(all(el, 'p').at(-1)?.getAttributeNS(W14, 'paraId') ?? ''), originalXml: standaloneXml(el),
  }]))
  const rangedComments = new Set(all(body, 'commentRangeStart').map(el => a(el, 'id')).filter(id => id && comments.has(id) && all(body, 'commentRangeEnd').some(end => a(end, 'id') === id)))
  const activeComments = new Map<string, Attrs>()
  for (const [names, message] of [
    [['fldChar', 'fldSimple', 'instrText'], '필드 원본과 표시값을 보존합니다. 머리말·꼬리말의 PAGE·NUMPAGES는 화면·인쇄에서 갱신하며, 나머지 필드 계산은 Word에서 실행하세요.'],
    [['moveFrom', 'moveTo'], '이동 이력은 원본 개체로 보존됩니다. 편집기에서 수락·거절할 수 없습니다.'],
    [['footnoteReference', 'endnoteReference'], '각주·미주 연결과 원본 내용은 보존됩니다. 본문 개체로 표시하며 내용 편집은 지원하지 않습니다.'],
    [['oMath', 'oMathPara'], '수식 원본은 보존됩니다. 화면 미리보기는 Word의 수식 조판과 다를 수 있습니다.'],
    [['sdt'], '콘텐츠 컨트롤은 기능과 원본을 유지하는 개체로 보존됩니다.'],
    [['tabs', 'tab'], '탭 문자와 사용자 지정 탭 위치는 저장 시 유지되지만 화면 간격은 다를 수 있습니다.'],
  ] as const) if (names.some(n => all(body, n).length)) warn(message)
  if (all(body, 'sectPr').length > 1) warn('여러 구역의 용지·여백과 단 설정 원본을 보존합니다. 다단의 화면 배치는 Word와 다를 수 있습니다.')
  if (all(body, 'tblStyle').length) warn('표 스타일의 조건부 서식은 일부 단순화될 수 있습니다. 직접 지정한 셀 서식은 유지됩니다.')
  if (all(body, 'trHeight').some(el => a(el, 'hRule') === 'exact')) warn('표 행의 고정 높이는 내용이 잘리지 않도록 최소 높이로 가져옵니다.')
  if (all(body, 'textDirection').some(el => !['lrTb', 'lr'].includes(a(el) ?? ''))) warn('세로쓰기와 회전된 글자는 가로쓰기로 가져옵니다.')
  const section = children(body, 'sectPr').find(el => el.namespaceURI === W)
  const sectionXml = section ? standaloneXml(section) : undefined
  const page: PageSettings = { ...DEFAULT_PAGE, ...readSectionProperties(sectionXml).page }
  // Section properties close the preceding content. Historical sectPrChange values
  // do not define sections, and the final body section is separate from pPr markers.
  const sections = all(body, 'sectPr').filter(el => el.namespaceURI === W && el.parentElement?.namespaceURI === W && el.parentElement.localName === 'pPr' && el.parentElement.parentElement?.localName === 'p')
  const sectionPages = new Map<Element, PageSettings>()
  let followingPage = page
  for (const element of [...sections].reverse()) {
    const parsed = readSectionProperties(standaloneXml(element))
    const geometry = { ...(parsed.breakType === 'continuous' ? followingPage : page), ...parsed.page }
    sectionPages.set(element, geometry)
    followingPage = geometry
  }

  function paragraph(el: Element): { nodes: JSONContent[]; list?: ListInfo } {
    const pr = child(el, 'pPr'), style = styles.resolve(a(child(pr, 'pStyle')) ?? styles.defaultId)
    // OOXML leaves unspecified spacing to the style hierarchy, then to single
    // spacing with no before/after gap. Do not inherit the new-document CSS.
    const attrs: Attrs = { spacingBefore: 0, spacingAfter: 0, lineHeight: '1', ...style.paragraph, ...paragraphProperties(pr), ...(pr ? { ooxmlPPr: standaloneXml(pr) } : {}) }
    if (attrs.lineHeightValue !== undefined) attrs.lineHeight = attrs.lineHeightRule === 'exact' || attrs.lineHeightRule === 'atLeast' ? `${attrs.lineHeightValue / 20}pt` : `${round(attrs.lineHeightValue / 240)}`
    delete attrs.lineHeightValue
    const styleId = a(child(pr, 'pStyle'))
    const list = listInfo(attrs, styleId)
    delete attrs.numberingId; delete attrs.numberingLevel; delete attrs.numberingStyle
    if (!attrs.level && styleId && /^heading[ _]?[1-6]$/i.test(styleId)) attrs.level = Number(styleId.slice(-1))
    const nodes: JSONContent[] = [], content: JSONContent[] = []
    const make = (): JSONContent => ({ type: attrs.level ? 'heading' : 'paragraph', attrs: { ...attrs }, ...(content.length ? { content: content.splice(0) } : {}) })
    if (on(child(pr, 'pageBreakBefore'))) nodes.push({ type: 'pageBreak' })
    const markProperties = child(pr, 'rPr'),markStyle=a(child(markProperties,'rStyle'))
    attrs.paragraphMarks=paragraphMarks(marksFromStyle({...style.run,...(markStyle?styles.character(markStyle):{}),...runProperties(markProperties)}))
    // pPr/rPr formats the paragraph mark, not the text runs in the paragraph.
    const baseRun = style.run
    const emit = (node: JSONContent, extra: Mark[] = []) => {
      const marks = [...(node.marks ?? []), ...extra, ...[...activeComments.values()].map(attrs => ({ type: 'reviewComment', attrs }))]
      content.push({ ...node, ...(marks.length ? { marks } : {}) })
    }
    function inline(parent: Element, link?: string, review: Mark[] = []) {
      const items = children(parent)
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.localName === 'pPr') continue
        if (item.localName === 'commentRangeStart' && rangedComments.has(a(item, 'id'))) { activeComments.set(a(item, 'id')!, comments.get(a(item, 'id')!)!); continue }
        if (item.localName === 'commentRangeEnd' && rangedComments.has(a(item, 'id'))) { activeComments.delete(a(item, 'id')!); continue }
        if (item.localName === 'r' && all(item, 'fldChar').some(el => a(el, 'fldCharType') === 'begin')) {
          const field: Element[] = [], start = i
          let depth = 0
          for (; i < items.length; i++) {
            field.push(items[i])
            for (const char of all(items[i], 'fldChar')) depth += a(char, 'fldCharType') === 'begin' ? 1 : a(char, 'fldCharType') === 'end' ? -1 : 0
            if (depth <= 0) break
          }
          if (i === items.length) { i = start; emit(preservedNode(item, false, 'field'), review) }
          else emit(preservedNode(field, false, 'field'), review)
          continue
        }
        if (item.localName === 'r') {
          const rpr = child(item, 'rPr'), rStyleId = a(child(rpr, 'rStyle'))
          const run = { ...baseRun, ...(rStyleId ? styles.character(rStyleId) : {}), ...runProperties(rpr), ...(rpr ? { ooxmlRPr: standaloneXml(rpr) } : {}) }
          const marks = marksFromStyle(run)
          if (link) marks.push({ type: 'link', attrs: { href: link, target: '_blank', rel: 'noopener noreferrer' } })
          for (const atom of children(item)) {
            if (atom.localName === 'rPr') continue
            if (['t', 'delText'].includes(atom.localName) && atom.textContent) emit({ type: 'text', text: atom.textContent, ...(marks.length ? { marks } : {}) }, review)
            else if (atom.localName === 'tab') emit({ type: 'text', text: '\t', ...(marks.length ? { marks } : {}) }, review)
            else if (atom.localName === 'noBreakHyphen') emit({ type: 'text', text: '\u2011', ...(marks.length ? { marks } : {}) }, review)
            else if (atom.localName === 'br' && a(atom, 'type') === 'page') { if (content.length) nodes.push(make()); nodes.push({ type: 'pageBreak' }) }
            else if ((atom.localName === 'br' && (!a(atom, 'type') || a(atom, 'type') === 'textWrapping') && !a(atom, 'clear')) || atom.localName === 'cr') emit({ type: 'hardBreak', marks }, review)
            else if (atom.localName === 'commentReference' && rangedComments.has(a(atom, 'id'))) continue
            else {
              const isolated = item.cloneNode(false) as Element
              if (rpr) isolated.appendChild(rpr.cloneNode(true))
              isolated.appendChild(atom.cloneNode(true))
              // Detached clones need all original namespace bindings, including mc:Choice Requires.
              const fragment = parseFragment(standaloneXml(item)).firstElementChild!
              fragment.replaceChildren(...Array.from(isolated.children).map(el => el.cloneNode(true)))
              const chart=chartViews?.get(atom)
              if (chart) {
                const node=preservedNode(fragment, false, 'chart')
                node.attrs!.preview=chart.preview
                if(chart.inline)unverifiedDrawings.delete(atom)
                emit(node,[...marks,...review])
                continue
              }
              const image = importedImage(fragment, images)
              if (image && isPlainInlinePicture(atom)) unverifiedDrawings.delete(atom)
              emit(image ?? preservedNode(fragment), [...marks, ...review])
            }
          }
        } else if (item.localName === 'hyperlink') {
          const href = safeHref(a(item, 'anchor') ? `#${a(item, 'anchor')}` : relationships.get(item.getAttributeNS(R, 'id')))
          if (!href) warn('지원하지 않거나 안전하지 않은 링크는 텍스트만 가져옵니다.')
          inline(item, href, review)
        } else if (['ins', 'del'].includes(item.localName) && !review.length && children(item).every(el => el.localName === 'r') && !['drawing', 'pict', 'fldChar', 'oMath'].some(name => all(item, name).length)) {
          inline(item, link, [{ type: item.localName === 'ins' ? 'reviewInsertion' : 'reviewDeletion', attrs: { id: a(item, 'id') ?? '0', author: a(item, 'author') ?? '', date: a(item, 'date') ?? '' } }])
        } else emit(preservedNode(item), review)
      }
    }
    inline(el)
    if (content.length || !nodes.length || nodes.at(-1)?.type !== 'pageBreak') nodes.push(make())
    const section = child(pr, 'sectPr')
    if (section) nodes.push({ type: 'sectionBreak', attrs: { xml: standaloneXml(section), page: { width: twipsToMm(a(child(section, 'pgSz'), 'w'), DEFAULT_PAGE.width), height: twipsToMm(a(child(section, 'pgSz'), 'h'), DEFAULT_PAGE.height) } } })
    return { nodes, list }
  }

  function blocks(parent: Element): JSONContent[] {
    const result: JSONContent[] = []
    const stack: { info: ListInfo; node: JSONContent }[] = []
    const append = (nodes: JSONContent[], info?: ListInfo) => {
      if (!info) { stack.length = 0; result.push(...nodes); return }
      while (stack.length && stack.at(-1)!.info.level > info.level) stack.pop()
      if (stack.at(-1)?.info.level === info.level && (stack.at(-1)!.info.id !== info.id || stack.at(-1)!.info.ordered !== info.ordered)) stack.pop()
      if (!stack.length || stack.at(-1)!.info.level < info.level) {
        const node: JSONContent = { type: info.ordered ? 'orderedList' : 'bulletList', attrs: { ...(info.ordered ? { start: info.start, type: numberingHtmlType(info.numbering.levels[info.level]!.format) } : {}), numbering: { ...info.numbering, depth: stack.length } }, content: [] }
        const previous = stack.at(-1)?.node
        if (previous) {
          if (!previous.content?.length) previous.content = [{ type: 'listItem', content: [emptyP()] }]
          previous.content!.at(-1)!.content!.push(node)
        } else result.push(node)
        stack.push({ info, node })
      }
      const normalized = nodes.map(n => n.type === 'heading' ? { ...n, type: 'paragraph' } : n)
      if (normalized[0]?.type !== 'paragraph') normalized.unshift(emptyP())
      stack.at(-1)!.node.content!.push({ type: 'listItem', content: normalized })
    }
    for (const el of children(parent)) {
      if (el.localName === 'p') { const parsed = paragraph(el); append(parsed.nodes, parsed.list) }
      else if (el.localName === 'tbl') append([table(el)])
      else if (!['sectPr', 'tcPr'].includes(el.localName)) append([preservedNode(el, true)])
    }
    return result
  }

  function table(el: Element): JSONContent {
    if (children(el).some(node => !['tblPr', 'tblGrid', 'tr'].includes(node.localName)) || children(el, 'tr').some(row => children(row).some(node => !['tblPrEx', 'trPr', 'tc'].includes(node.localName)))) {
      warn('행 수준 콘텐츠 컨트롤·변경 이력이 포함된 표는 원본 개체로 보존됩니다.')
      return preservedNode(el, true, 'table')
    }
    const grid = children(child(el, 'tblGrid'), 'gridCol').map(col => Math.max(1, Math.round(number(a(col, 'w'), 1440) / 15)))
    const tpr = child(el, 'tblPr'), tableFill = color(a(child(tpr, 'shd'), 'fill')), tableBorders = child(tpr, 'tblBorders')
    const active = new Map<number, { node: JSONContent; span: number }>()
    const rows: JSONContent[] = []
    for (const [rowIndex, row] of children(el, 'tr').entries()) {
      const cells: JSONContent[] = [], continued = new Set<number>()
      let column = 0
      const before = number(a(child(child(row, 'trPr'), 'gridBefore')))
      if (before) { warn('일부 행의 생략된 셀은 빈 셀로 채웁니다.'); for (let i = 0; i < before; i++) cells.push({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1, colwidth: [grid[i] ?? 80] }, content: [emptyP()] }); column = before }
      const header = on(child(child(row, 'trPr'), 'tblHeader'))
      for (const cell of children(row, 'tc')) {
        const pr = child(cell, 'tcPr'), span = positive(a(child(pr, 'gridSpan'))), vm = child(pr, 'vMerge'), previous = active.get(column)
        const widths = Array.from({ length: span }, (_, i) => grid[column + i] ?? Math.max(1, Math.round(number(a(child(pr, 'tcW'), 'w'), 1440 * span) / 15 / span)))
        if (vm && a(vm) !== 'restart' && previous && previous.span === span) {
          previous.node.attrs!.rowspan += 1
          continued.add(column)
          column += span
          continue
        }
        if (vm && a(vm) !== 'restart') warn('연결이 끊어진 세로 병합 셀을 일반 셀로 복구했습니다.')
        const attrs: Attrs = { colspan: span, rowspan: 1, colwidth: widths, ...(pr ? { ooxmlTcPr: standaloneXml(pr) } : {}) }
        const fill = a(child(pr, 'shd'), 'fill')
        if (fill && fill !== 'auto') attrs.backgroundColor = color(fill)
        else if (!fill && tableFill) attrs.backgroundColor = tableFill
        const vAlign = a(child(pr, 'vAlign'))
        if (vAlign) attrs.verticalAlign = vAlign === 'center' ? 'middle' : vAlign
        const borders = child(pr, 'tcBorders')
        for (const side of ['top', 'right', 'bottom', 'left']) {
          const fallback = side === 'top' && rowIndex > 0 ? 'insideH' : side === 'left' && column > 0 ? 'insideV' : side
          const border = borderValue(child(borders, side) ?? child(tableBorders, fallback))
          if (border) attrs[`border${side[0].toUpperCase()}${side.slice(1)}`] = border
        }
        const mar = child(pr, 'tcMar') ?? child(tpr, 'tblCellMar')
        if (mar) attrs.padding = ['top', 'right', 'bottom', 'left'].map(side => `${round(number(a(child(mar, side), 'w'), 80) / 15)}px`).join(' ')
        const node: JSONContent = { type: header ? 'tableHeader' : 'tableCell', attrs, content: blocks(cell) }
        if (!node.content?.length) node.content = [emptyP()]
        cells.push(node)
        if (vm && a(vm) === 'restart') { active.set(column, { node, span }); continued.add(column) }
        column += span
      }
      for (const key of active.keys()) if (!continued.has(key)) active.delete(key)
      const height = a(child(child(row, 'trPr'), 'trHeight'))
      const rowPr = child(row, 'trPr')
      const tableExceptions = child(row, 'tblPrEx')
      if (cells.length) rows.push({ type: 'tableRow', attrs: { ...(height ? { minHeight: `${round(number(height) / 15)}px` } : {}), ...(rowPr ? { ooxmlTrPr: standaloneXml(rowPr) } : {}), ...(tableExceptions ? { ooxmlTblPrEx: standaloneXml(tableExceptions) } : {}) }, content: cells })
      else if (active.size) { // ProseMirror requires at least one cell per row: a fully merged row must be represented explicitly.
        warn('전체가 세로 병합된 행이 포함된 표는 구조 손실을 방지하기 위해 원본 개체로 보존됩니다.')
        return preservedNode(el, true, 'table')
      }
    }
    const tableWidth = child(tpr, 'tblW'), widthType = a(tableWidth, 'type'), rawWidth = number(a(tableWidth, 'w'))
    const owningSection = sections.find(section => !!(el.compareDocumentPosition(section) & 4))
    const tablePage = owningSection ? sectionPages.get(owningSection)! : page
    const width = widthType === 'dxa' && rawWidth > 0 ? rawWidth / 15 : widthType === 'pct' && rawWidth > 0 ? (tablePage.width - tablePage.marginLeft - tablePage.marginRight) * 96 / 25.4 * rawWidth / 5000 : undefined
    const tableAlign = a(child(tpr, 'jc'))
    const position = child(tpr, 'tblpPr'), tableWrap = position ? a(position, 'tblpXSpec') === 'right' ? 'right' : 'left' : 'inline'
    return { type: 'table', attrs: { ...(tpr ? { ooxmlTblPr: standaloneXml(tpr) } : {}), ...(width ? { width } : {}), tableWrap, ...(['left', 'center', 'right'].includes(tableAlign ?? '') ? { tableAlign } : {}) }, content: rows.length ? rows : [{ type: 'tableRow', content: [{ type: 'tableCell', content: [emptyP()] }] }] }
  }

  const content = blocks(body)
  if (unverifiedDrawings.size || ['pict','object','altChunk'].some(name => all(body, name).length)) {
    warn('일부 그림이나 개체의 배치와 효과가 원본과 다를 수 있습니다.')
  }
  for (const [list,start] of documentNumbering({type:'doc',content}).starts) if(list.type==='orderedList') list.attrs!.start=start
  return { content: { type: 'doc', ...(sectionXml ? { attrs: { sectionXml } } : {}), content: content.length ? content : [emptyP()] }, warnings: [...warnings], source: new Uint8Array(data instanceof ArrayBuffer ? data.slice(0) : data.slice()), page }
}

const esc = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const serialize = serializeXml
const tag = (name: string, attrs: Record<string, unknown> = {}, inner?: string) => `<w:${name}${Object.entries(attrs).map(([key, value]) => ` w:${key}="${esc(value)}"`).join('')}${inner === undefined ? '/>' : `>${inner}</w:${name}>`}`
const cssColor = (value: unknown) => {
  const text = String(value ?? '').trim()
  if (/^#[\da-f]{6}$/i.test(text)) return text.slice(1)
  if (/^#[\da-f]{3}$/i.test(text)) return text.slice(1).split('').map(c => c + c).join('')
  const rgb = text.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
  return rgb ? rgb.slice(1, 4).map(n => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('') : undefined
}
const points = (value: unknown, fallback = 11) => {
  const str = String(value ?? ''), n = parseFloat(str)
  return Number.isFinite(n) ? Math.max(1, Math.min(400, str.endsWith('px') ? n * 0.75 : n)) : fallback
}

async function invalidateProofing(zip: JSZip, relDoc: XMLDocument) {
  // Rewritten text no longer has the source application's proofing positions.
  // Reset an existing clean cache without changing the user's proofing options.
  const settingsTarget = all(relDoc, 'Relationship').find(el => el.getAttribute('Type') === `${R}/settings` && el.getAttribute('TargetMode') !== 'External')?.getAttribute('Target')
  const settingsPath = settingsTarget ? packageTarget(settingsTarget) ?? 'word/settings.xml' : 'word/settings.xml'
  const settings = await readPart(zip, settingsPath)
  const proofStates = settings ? Array.from(settings.getElementsByTagNameNS(W, 'proofState')) : []
  if (settings && proofStates.length) {
    for (const state of proofStates) { state.setAttributeNS(W, 'w:spelling', 'dirty'); state.setAttributeNS(W, 'w:grammar', 'dirty') }
    zip.file(settingsPath, DECL + serialize(settings.documentElement), {createFolders:false})
  }
}

async function packDocument(zip: JSZip) {
  const output = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  if (output.byteLength > 32 * 1024 * 1024) throw new Error('문서가 32MB를 초과합니다. 이미지 수나 크기를 줄여 주세요.')
  return output
}

export async function exportDocx(content: JSONContent, options: { source?: Uint8Array; page?: PageSettings } = {}): Promise<Uint8Array> {
  const zip = options.source ? await openZip(options.source) : new JSZip()
  const sourceDocument = options.source ? await readPart(zip, 'word/document.xml') : undefined
  const relDoc = await readPart(zip, 'word/_rels/document.xml.rels') ?? xml(`<Relationships xmlns="${REL}"/>`, 'relationships')
  const patch = options.source && sourceDocument && patchDocxText(sourceDocument, options.source, content, options.page)
  if (options.source && patch === 'unchanged') return options.source.slice()
  if (sourceDocument && patch === 'patched') {
    await invalidateProofing(zip, relDoc)
    zip.file('word/document.xml', DECL + serialize(sourceDocument.documentElement), {createFolders:false})
    return packDocument(zip)
  }
  const numbering = await readPart(zip, 'word/numbering.xml') ?? xml(`<w:numbering xmlns:w="${W}"/>`, 'numbering')
  const listDefinitions = documentNumbering(content).lists
  const exportStyles = styleReader(await readPart(zip, 'word/styles.xml'))
  const originalNumbering = createNumberingReader(numbering, id => exportStyles.resolve(id).paragraph, () => {})
  const generatedLists = new Map<string, number>()
  let numberingChanged = false
  const contentTypes = await readPart(zip, '[Content_Types].xml') ?? xml(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`, 'content types')
  const commentTarget = all(relDoc, 'Relationship').find(el => el.getAttribute('Type')?.endsWith('/comments'))?.getAttribute('Target') ?? 'comments.xml'
  const commentPath = packageTarget(commentTarget) ?? 'word/comments.xml'
  const commentsDocument = await readPart(zip, commentPath) ?? xml(`<w:comments xmlns:w="${W}"/>`, 'comments')
  const extendedTarget = all(relDoc, 'Relationship').find(el => el.getAttribute('Type') === COMMENTS_EXTENDED_REL)?.getAttribute('Target') ?? 'commentsExtended.xml'
  const extendedPath = packageTarget(extendedTarget) ?? 'word/commentsExtended.xml'
  const commentsExtended = await readPart(zip, extendedPath) ?? xml(`<w15:commentsEx xmlns:w15="${W15}"/>`, 'comments extended')
  const sourceImages = await readEmbeddedImages(zip, relDoc)
  const sourceSection = sourceDocument ? children(all(sourceDocument, 'body')[0], 'sectPr').find(el => el.namespaceURI === W) : undefined
  const originalSectionXml = content.type === 'doc' && content.attrs?.sectionXml != null ? content.attrs.sectionXml : sourceSection ? standaloneXml(sourceSection) : undefined
  const defaultPage: PageSettings = { ...DEFAULT_PAGE, ...readSectionProperties(originalSectionXml).page }
  const page = validatedSectionPage({ ...defaultPage, ...options.page, ...validatedSectionPage(content.type === 'doc' ? content.attrs?.sectionPage : undefined) })!
  const ids = new Set(all(relDoc, 'Relationship').map(el => el.getAttribute('Id')))
  function relationship(type: string, target: string, external = false): string {
    const relationType = type.includes('://') ? type : `${R}/${type}`
    const existing = all(relDoc, 'Relationship').find(el => el.getAttribute('Type') === relationType && el.getAttribute('Target') === target)
    if (existing) return existing.getAttribute('Id')!
    let i = 1
    while (ids.has(`rId${i}`)) i++
    const id = `rId${i}`, node = relDoc.createElementNS(REL, 'Relationship')
    ids.add(id); node.setAttribute('Id', id); node.setAttribute('Type', relationType); node.setAttribute('Target', target)
    if (external) node.setAttribute('TargetMode', 'External')
    relDoc.documentElement.appendChild(node)
    return id
  }
  function override(part: string, type: string) {
    if (all(contentTypes, 'Override').some(el => el.getAttribute('PartName') === part)) return
    const node = contentTypes.createElementNS(CT, 'Override')
    node.setAttribute('PartName', part); node.setAttribute('ContentType', `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`)
    contentTypes.documentElement.appendChild(node)
  }
  function defaultType(extension: string, type: string) {
    if (all(contentTypes, 'Default').some(el => el.getAttribute('Extension')?.toLowerCase() === extension)) return
    const node = contentTypes.createElementNS(CT, 'Default')
    node.setAttribute('Extension', extension); node.setAttribute('ContentType', type); contentTypes.documentElement.appendChild(node)
  }
  const commentSpans = new Map<string, { first: JSONContent; last: JSONContent; attrs: Attrs }>()
  const opaqueCommentIds = new Set<string>(), opaqueRevisionIds = new Set<string>()
  const collectComments = (node: JSONContent) => {
    for (const mark of node.marks ?? []) if (mark.type === 'reviewComment' && mark.attrs?.id !== undefined) {
      const id = String(mark.attrs.id), existing = commentSpans.get(id)
      if (existing) existing.last = node
      else commentSpans.set(id, { first: node, last: node, attrs: mark.attrs })
    }
    const rawXml = ['ooxmlInline', 'ooxmlBlock'].includes(node.type ?? '') ? node.attrs?.xml : node.type === 'image' ? node.attrs?.rawXml : undefined
    if (rawXml) {
      const fragment = parseFragment(rawXml)
      for (const name of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) for (const el of all(fragment, name)) if (a(el, 'id')) opaqueCommentIds.add(a(el, 'id')!)
      for (const name of ['ins', 'del', 'moveFrom', 'moveTo']) for (const el of all(fragment, name)) if (a(el, 'id')) opaqueRevisionIds.add(a(el, 'id')!)
    }
    node.content?.forEach(collectComments)
  }
  collectComments(content)
  const commentIds = new Map<string, string>()
  let nextCommentId = Math.max(-1, ...all(commentsDocument, 'comment').map(el => number(a(el, 'id'))), ...[...commentSpans.keys(), ...opaqueCommentIds].map(id => number(id))) + 1
  for (const id of commentSpans.keys()) commentIds.set(id, opaqueCommentIds.has(id) ? String(nextCommentId++) : id)
  let nextObject = Math.max(0, ...(sourceDocument ? all(sourceDocument, 'docPr').map(el => number(el.getAttribute('id'))) : [])) + 1
  const imageIds = new Map<string, string>()
  function imageRun(node: JSONContent): string {
    const attrs = node.attrs ?? {}, data = imageFromDataUrl(attrs.src)
    const width = number(attrs.width, 320), height = number(attrs.height, 240)
    const wrap = attrs.wrap === 'left' || attrs.wrap === 'right' ? attrs.wrap : 'inline'
    if (width <= 0 || height <= 0 || width > 10000 || height > 10000) throw new Error('그림 크기는 0보다 크고 10000px 이하여야 합니다.')
    if (attrs.rawXml) {
      const fragment = parseFragment(attrs.rawXml), blip = all(fragment, 'blip')[0]
      const id = blip?.getAttributeNS(R, 'embed') ?? '', original = sourceImages.get(id)
      if (original?.src === attrs.src) {
        const extent = all(fragment, 'extent')[0], transformExtent = all(fragment, 'xfrm').flatMap(el => children(el, 'ext'))[0]
        for (const el of [extent, transformExtent]) if (el) { el.setAttribute('cx', String(Math.round(width * 9525))); el.setAttribute('cy', String(Math.round(height * 9525))) }
        const info = all(fragment, 'docPr')[0]
        if (info) info.setAttribute('descr', String(attrs.alt ?? ''))
        if (attrs.wrap !== undefined && attrs.wrap !== null && wrap !== imageWrap(fragment)) setImageWrap(fragment, wrap)
        return children(fragment).map(standaloneXml).join('')
      }
    }
    let id = imageIds.get(data.src)
    if (!id) {
      let index = 1
      while (zip.file(`word/media/editor-image-${index}.${data.extension}`)) index++
      const target = `media/editor-image-${index}.${data.extension}`
      zip.file(`word/${target}`, data.bytes); defaultType(data.extension, data.extension === 'png' ? 'image/png' : 'image/jpeg')
      id = relationship('image', target); imageIds.set(data.src, id)
    }
    return drawingXml(id, nextObject++, width, height, String(attrs.alt ?? ''), wrap)
  }
  function raw(value: unknown): string {
    const fragment = parseFragment(value)
    for (const el of [fragment, ...all(fragment, '*')]) for (const attr of Array.from(el.attributes)) {
      if (attr.namespaceURI === R && ['id', 'embed', 'link'].includes(attr.localName) && !ids.has(attr.value)) throw new Error(`원본 개체의 연결(${attr.value})이 없습니다. 원본 DOCX와 함께 저장하세요.`)
    }
    return children(fragment).map(standaloneXml).join('')
  }
  function reviewXml(node: JSONContent, value: string): string {
    const marks = node.marks ?? []
    if (marks.some(mark => mark.type === 'reviewDeletion')) value = value.replace(/<w:t(?=[\s>])/g, '<w:delText').replaceAll('</w:t>', '</w:delText>')
    let before = '', after = ''
    for (const [id, span] of commentSpans) {
      const outputId = commentIds.get(id)!
      if (span.first === node) before += tag('commentRangeStart', { id: outputId })
      if (span.last === node) after += tag('commentRangeEnd', { id: outputId }) + tag('r', {}, tag('rPr', {}, tag('rStyle', { val: 'CommentReference' })) + tag('commentReference', { id: outputId }))
    }
    return before + value + after
  }
  const revisionIds = new Set<string>(opaqueRevisionIds)
  let nextRevision = Math.max(0, ...(sourceDocument ? ['ins', 'del', 'moveFrom', 'moveTo'].flatMap(name => all(sourceDocument, name).map(el => number(a(el, 'id')))) : [])) + 1
  const reserveRevisionIds = (node: JSONContent) => {
    for (const mark of node.marks ?? []) if (['reviewInsertion', 'reviewDeletion'].includes(mark.type)) nextRevision = Math.max(nextRevision, number(mark.attrs?.id) + 1)
    node.content?.forEach(reserveRevisionIds)
  }
  reserveRevisionIds(content)
  function paragraphRuns(nodes: JSONContent[], heading: number): string {
    let output = '', current: Mark | undefined, group = ''
    const flush = () => {
      if (!current) { output += group; group = ''; return }
      const attrs = current.attrs ?? {}, requested = String(attrs.id ?? 0)
      const id = revisionIds.has(requested) ? String(nextRevision++) : requested
      revisionIds.add(id)
      output += tag(current.type === 'reviewInsertion' ? 'ins' : 'del', { id, author: attrs.author ?? '', ...(attrs.date ? { date: attrs.date } : {}) }, group)
      group = ''
    }
    for (const node of nodes) {
      const revision = node.marks?.find(mark => ['reviewInsertion', 'reviewDeletion'].includes(mark.type))
      if (JSON.stringify(revision) !== JSON.stringify(current)) { flush(); current = revision }
      group += run(node, heading)
    }
    flush()
    return output
  }
  let nextNum = Math.max(0, ...all(numbering, 'num').map(n => number(a(n, 'numId')))) + 1
  let nextAbstract = Math.max(-1, ...all(numbering, 'abstractNum').map(n => number(a(n, 'abstractNumId')))) + 1
  function makeNumbering(ordered: boolean, start: number, format = 'decimal', definitions?: (NumberingLevel|null)[]): number {
    const id = nextNum++, abstractId = nextAbstract++
    numberingChanged = true
    const levels = Array.from({ length: 9 }, (_, level) => {
      const definition = definitions?.[level]
      if (definitions && !definition) return ''
      return tag('lvl', { ilvl: level }, tag('start', { val: definition?.start ?? start }) + tag('numFmt', { val: definition?.format ?? (ordered ? format : 'bullet') }) + tag('lvlRestart', {val: definition?.restart ?? level}) + tag('lvlText', { val: definition?.text ?? (ordered ? `%${level + 1}.` : '•') }) + (definition?.legal ? tag('isLgl') : '') + tag('lvlJc', { val: 'left' }) + tag('pPr', {}, tag('tabs', {}, tag('tab', { val: 'num', pos: (level + 1) * 360 })) + tag('ind', { left: (level + 1) * 360, hanging: 240 })) + (definition?.font ? tag('rPr', {}, tag('rFonts', {ascii:definition.font,hAnsi:definition.font})) : ''))
    }).join('')
    const fragment = xml(`<w:numbering xmlns:w="${W}">${tag('abstractNum', { abstractNumId: abstractId }, tag('multiLevelType', { val: 'multilevel' }) + levels)}${tag('num', { numId: id }, tag('abstractNumId', { val: abstractId }))}</w:numbering>`, 'numbering')
    const abstract = numbering.importNode(fragment.documentElement.children[0], true)
    const firstNum = children(numbering.documentElement, 'num')[0]
    numbering.documentElement.insertBefore(abstract, firstNum ?? null)
    numbering.documentElement.appendChild(numbering.importNode(fragment.documentElement.children[1], true))
    return id
  }

  // Large tables repeat the same run, paragraph and cell properties. Parse and
  // serialize each common combination once per export. Cache only immutable
  // strings and bound both entry count and input size for untrusted documents.
  const propertyCache = new Map<string, string>()
  function mergeProperties(name: string, original: unknown, generated: string, remove: string[] = []): string {
    if ((original != null && typeof original !== 'string') || (original?.length ?? 0) + generated.length > 16_384) {
      return mergePropertyXml(name, original, generated, remove)
    }
    const key = JSON.stringify([name, original, generated, remove])
    const cached = propertyCache.get(key)
    if (cached !== undefined) return cached
    const result = mergePropertyXml(name, original, generated, remove)
    if (propertyCache.size < 128) propertyCache.set(key, result)
    return result
  }

  function writeRunProperties(marks: Mark[], heading = 0, original?: unknown, fontHeading = heading): string {
    const has = (name: string) => marks.some(m => m.type === name)
    const style = marks.find(m => m.type === 'textStyle')?.attrs ?? {}
    let properties = tag('rFonts', { ascii: style.fontFamily || 'Arial', hAnsi: style.fontFamily || 'Arial', eastAsia: style.fontFamily || 'Arial' })
    properties += tag('b', { val: has('bold') || heading > 0 ? 1 : 0 }) + tag('i', { val: has('italic') ? 1 : 0 }) + tag('strike', { val: has('strike') ? 1 : 0 })
    properties += tag('color', { val: cssColor(style.color) ?? '222222' }) + tag('sz', { val: Math.round(points(style.fontSize, paragraphDefaults(fontHeading).fontSize) * 2) })
    properties += tag('u', { val: has('underline') ? 'single' : 'none' })
    // Write baseline explicitly on removal, overriding preserved direct rPr
    // and inherited paragraph/character styles without changing w:sz.
    properties += tag('vertAlign', { val: has('superscript') ? 'superscript' : has('subscript') ? 'subscript' : 'baseline' })
    if (cssColor(style.backgroundColor)) properties += tag('shd', { val: 'clear', fill: cssColor(style.backgroundColor) })
    return mergeProperties('rPr', original ?? style.ooxmlRPr, properties)
  }

  function run(node: JSONContent, heading = 0): string {
    if (node.type === 'hardBreak') return reviewXml(node, tag('r', {}, tag('br')))
    if (node.type === 'image') return reviewXml(node, imageRun(node))
    if (node.type === 'ooxmlInline') return reviewXml(node, raw(node.attrs?.xml))
    if (node.type !== 'text') return ''
    const marks = node.marks ?? []
    const text = (node.text ?? '').split(/(\t|\n)/).map(part => part === '\t' ? tag('tab') : part === '\n' ? tag('br') : `<w:t xml:space="preserve">${esc(part)}</w:t>`).join('')
    const result = tag('r', {}, writeRunProperties(marks, heading) + text)
    const href = safeHref(marks.find(m => m.type === 'link')?.attrs?.href)
    if (!href) return reviewXml(node, result)
    if (href.startsWith('#')) return reviewXml(node, tag('hyperlink', { anchor: href.slice(1) }, result))
    return reviewXml(node, `<w:hyperlink r:id="${relationship('hyperlink', href, true)}">${result}</w:hyperlink>`)
  }

  function p(node: JSONContent, num?: { id: number; level: number }, lastInCell = false): string {
    const attrs = node.attrs ?? {}, heading = node.type === 'heading' ? Math.min(6, positive(attrs.level)) : 0
    let props = heading ? tag('keepNext') : ''
    if (num) props += tag('numPr', {}, tag('ilvl', { val: Math.min(8, num.level) }) + tag('numId', { val: num.id }))
    else props += tag('numPr', {}, tag('numId', {val:0})) // Also cancel numbering inherited from a retained paragraph style.
    const align = ['left', 'center', 'right', 'justify'].includes(attrs.textAlign) ? attrs.textAlign : 'left'
    const defaults = paragraphDefaults(heading)
    const spacing: Record<string, unknown> = { before: Math.round(Math.max(0, number(attrs.spacingBefore, defaults.spacingBefore)) * 20), after: Math.round(Math.max(0, number(attrs.spacingAfter, lastInCell && !heading ? 0 : defaults.spacingAfter)) * 20) }
    const line = String(attrs.lineHeight ?? defaults.lineHeight)
    spacing.line = line.endsWith('pt') ? Math.round(points(line) * 20) : Math.round(number(line, 1.2) * 240)
    const originalParagraph = attrs.ooxmlPPr ? parseFragment(attrs.ooxmlPPr).firstElementChild : null
    spacing.lineRule = line.endsWith('pt') ? (attrs.lineHeightRule ?? a(child(originalParagraph, 'spacing'), 'lineRule')) === 'exact' ? 'exact' : 'atLeast' : 'auto'
    props += tag('spacing', spacing)
    if (['indentLeft', 'indentRight', 'firstLinePt'].some(key => attrs[key] !== null && attrs[key] !== undefined)) {
      const indent: Record<string, number> = {}
      for (const [key, target] of [['indentLeft', 'left'], ['indentRight', 'right']] as const) if (attrs[key] !== undefined && attrs[key] !== null) indent[target] = Math.round(Math.max(-1000, Math.min(1000, number(attrs[key]))) * 20)
      if (attrs.firstLinePt !== undefined && attrs.firstLinePt !== null) indent[number(attrs.firstLinePt) < 0 ? 'hanging' : 'firstLine'] = Math.round(Math.min(1000, Math.abs(number(attrs.firstLinePt))) * 20)
      props += tag('ind', indent)
    }
    props += tag('jc', { val: align === 'justify' ? 'both' : align })
    if (heading) props += tag('outlineLvl', { val: heading - 1 })
    if (Array.isArray(attrs.paragraphMarks) || !node.content?.length) {
      const originalMark = child(originalParagraph, 'rPr')
      const marks = Array.isArray(attrs.paragraphMarks) ? paragraphMarks(attrs.paragraphMarks) : []
      props += writeRunProperties(marks, Array.isArray(attrs.paragraphMarks) ? 0 : heading, originalMark ? standaloneXml(originalMark) : undefined, heading)
    }
    return tag('p', {}, mergeProperties('pPr', attrs.ooxmlPPr, props, ['sectPr', 'pageBreakBefore', ...(!num ? ['numPr'] : []), ...(!heading ? ['outlineLvl'] : [])]) + paragraphRuns(node.content ?? [], heading))
  }

  function cellProperties(node: JSONContent, widths: number[], continuation = false): string {
    const attrs = node.attrs ?? {}, span = positive(attrs.colspan), rowspan = positive(attrs.rowspan)
    let props = tag('tcW', { w: Math.round(widths.reduce((sum, w) => sum + w, 0) * 15), type: 'dxa' })
    if (span > 1) props += tag('gridSpan', { val: span })
    if (rowspan > 1) props += tag('vMerge', { val: continuation ? 'continue' : 'restart' })
    const borders = ['top', 'left', 'bottom', 'right'].map(side => {
      const value = attrs[`border${side[0].toUpperCase()}${side.slice(1)}`]
      if (value === 'none') return tag(side, { val: 'nil' })
      const match = String(value ?? '').match(/^([\d.]+)(px|pt)\s+(solid|dotted|dashed|double)\s+(.+)$/)
      return match ? tag(side, { val: ({ solid: 'single', dotted: 'dotted', dashed: 'dashed', double: 'double' } as Record<string, string>)[match[3]], sz: Math.max(2, Math.round(Number(match[1]) * (match[2] === 'px' ? 6 : 8))), color: cssColor(match[4]) ?? '888888' }) : tag(side, { val: 'single', sz: 4, color: 'b8b8b8' })
    }).join('')
    props += tag('tcBorders', {}, borders)
    if (cssColor(attrs.backgroundColor)) props += tag('shd', { val: 'clear', fill: cssColor(attrs.backgroundColor) })
    const padding = String(attrs.padding ?? '5.333px').split(/\s+/).map(v => parseFloat(v))
    const sides = padding.length === 1 ? [padding[0], padding[0], padding[0], padding[0]] : padding.length === 2 ? [padding[0], padding[1], padding[0], padding[1]] : padding.length === 3 ? [padding[0], padding[1], padding[2], padding[1]] : padding
    props += tag('tcMar', {}, ['top', 'right', 'bottom', 'left'].map((s, i) => tag(s, { w: Math.round(Math.max(0, number(sides[i], 5.333)) * 15), type: 'dxa' })).join(''))
    props += tag('vAlign', { val: attrs.verticalAlign === 'middle' ? 'center' : attrs.verticalAlign === 'bottom' ? 'bottom' : 'top' })
    return mergeProperties('tcPr', attrs.ooxmlTcPr, props, [...(span === 1 ? ['gridSpan'] : []), ...(rowspan === 1 ? ['vMerge'] : [])])
  }

  function table(node: JSONContent): string {
    type Placed = { node: JSONContent; column: number; row: number; colspan: number; rowspan: number }
    const rows = node.content ?? [], matrix: (Placed | undefined)[][] = rows.map(() => []), widths: number[] = []
    for (let ri = 0; ri < rows.length; ri++) {
      let col = 0
      for (const cell of rows[ri].content ?? []) {
        while (matrix[ri][col]) col++
        const colspan = positive(cell.attrs?.colspan), rowspan = Math.min(positive(cell.attrs?.rowspan), rows.length - ri)
        const placed: Placed = { node: { ...cell, attrs: { ...cell.attrs, rowspan } }, column: col, row: ri, colspan, rowspan }
        for (let r = ri; r < ri + rowspan; r++) for (let c = col; c < col + colspan; c++) {
          if (matrix[r][c]) throw new Error('표의 병합 영역이 겹칩니다. 셀 병합을 확인하세요.')
          matrix[r][c] = placed
        }
        for (let c = 0; c < colspan; c++) if (number(cell.attrs?.colwidth?.[c]) > 0) widths[col + c] = number(cell.attrs?.colwidth?.[c])
        col += colspan
      }
    }
    const columns = Math.max(1, ...matrix.map(r => r.length))
    if (columns > 200 || rows.length > 10000) throw new Error('표 크기가 지원 범위를 초과합니다.')
    for (let c = 0; c < columns; c++) widths[c] ||= (page.width - page.marginLeft - page.marginRight) * 96 / 25.4 / columns
    const requestedWidth = number(node.attrs?.width)
    if (requestedWidth > 0) {
      if (requestedWidth > 10000) throw new Error('표 너비는 10000px 이하여야 합니다.')
      const currentWidth = widths.reduce((sum, width) => sum + width, 0)
      for (let c = 0; c < columns; c++) widths[c] *= requestedWidth / currentWidth
    }
    const rowXml = matrix.map((row, ri) => {
      let cells = '', col = 0
      while (col < columns) {
        const placed = row[col]
        if (!placed) { cells += tag('tc', {}, cellProperties({ type: 'tableCell' }, [widths[col]]) + tag('p')); col++; continue }
        const continuation = placed.row < ri
        let body = continuation ? tag('p') : blocks(placed.node.content ?? [], undefined, true)
        if (!body || placed.node.content?.at(-1)?.type === 'table') body += tag('p')
        cells += tag('tc', {}, cellProperties(placed.node, widths.slice(col, col + placed.colspan), continuation) + body)
        col += placed.colspan
      }
      const isHeader = rows[ri].content?.length && rows[ri].content!.every(c => c.type === 'tableHeader')
      const minHeight = parseFloat(String(rows[ri].attrs?.minHeight ?? ''))
      const rowProps = (Number.isFinite(minHeight) && minHeight > 0 ? tag('trHeight', { val: Math.round(minHeight * 15), hRule: 'atLeast' }) : '') + (isHeader ? tag('tblHeader') : '')
      return tag('tr', {}, (rows[ri].attrs?.ooxmlTblPrEx ? raw(rows[ri].attrs!.ooxmlTblPrEx) : '') + mergeProperties('trPr', rows[ri].attrs?.ooxmlTrPr, rowProps, ['gridBefore', 'gridAfter', 'wBefore', 'wAfter', ...(!isHeader ? ['tblHeader'] : [])]) + cells)
    }).join('')
    const alignment = ['left', 'center', 'right'].includes(node.attrs?.tableAlign) ? tag('jc', { val: node.attrs!.tableAlign }) : ''
    const wrap = node.attrs?.tableWrap, originalPosition = node.attrs?.ooxmlTblPr ? child(parseFragment(node.attrs.ooxmlTblPr).firstElementChild, 'tblpPr') : undefined
    const originalWrap = originalPosition ? a(originalPosition, 'tblpXSpec') === 'right' ? 'right' : 'left' : 'inline'
    const position = (wrap === 'left' || wrap === 'right') && wrap !== originalWrap ? tag('tblpPr', { horizAnchor: 'margin', tblpXSpec: wrap, vertAnchor: 'text', tblpY: 0, leftFromText: 180, rightFromText: 180 }) : ''
    return tag('tbl', {}, mergeProperties('tblPr', node.attrs?.ooxmlTblPr, position + tag('tblW', { w: Math.round(widths.reduce((sum, w) => sum + w, 0) * 15), type: 'dxa' }) + alignment + tag('tblLayout', { type: 'fixed' }), wrap === 'inline' || position ? ['tblpPr'] : []) + tag('tblGrid', {}, widths.map(w => tag('gridCol', { w: Math.round(w * 15) })).join('')) + rowXml)
  }

  function blocks(nodes: JSONContent[], num?: { id: number; level: number }, inCell = false): string {
    const output: string[] = []
    for (const node of nodes) {
      if (node.type === 'sectionBreak') {
        const section = raw(node.attrs?.xml)
        const sectionNode = parseFragment(section).firstElementChild
        if (sectionNode?.localName !== 'sectPr') throw new Error('구역 나누기 원본이 올바르지 않습니다.')
        const previous = output.at(-1)
        if (previous && /<\/w:p>$/.test(previous)) {
          const fragment = parseFragment(previous), paragraph = fragment.lastElementChild!
          let props = child(paragraph, 'pPr')
          if (!props) { props = paragraph.ownerDocument.createElementNS(W, 'w:pPr'); paragraph.prepend(props) }
          props.appendChild(props.ownerDocument.importNode(sectionNode, true))
          output[output.length - 1] = children(fragment).map(standaloneXml).join('')
        } else output.push(tag('p', {}, tag('pPr', {}, section)))
        continue
      }
      output.push(block(node))
    }
    return output.join('')
    function block(node: JSONContent): string {
      if (node.type === 'paragraph' || node.type === 'heading') return p(node, num, inCell && node === nodes.at(-1))
      if (node.type === 'codeBlock') {
        const content = (node.content ?? []).flatMap(part => {
          if (part.type !== 'text') return [part]
          return (part.text ?? '').split(/\r\n|\r|\n/).flatMap((line, index) => [
            ...(index ? [{ type: 'hardBreak' }] : []),
            ...(line ? [{ ...part, text: line, marks: [...(part.marks ?? []).filter(mark => mark.type !== 'textStyle'), { type: 'textStyle', attrs: { fontFamily: 'Courier New' } }] }] : []),
          ])
        })
        return p({ type: 'paragraph', attrs: node.attrs, content }, num)
      }
      if (node.type === 'pageBreak') return tag('p', {}, tag('r', {}, tag('br', { type: 'page' })))
      if (node.type === 'ooxmlBlock') return raw(node.attrs?.xml)
      if (node.type === 'image') return tag('p', {}, run(node))
      if (node.type === 'table') return table(node)
      if (node.type === 'bulletList' || node.type === 'orderedList') {
        const definition = listDefinitions.get(node), level = definition?.level ?? (num ? num.level + 1 : 0)
        let id: number
        if (definition) {
          const original = originalNumbering({numberingId:definition.id,numberingLevel:level})
          const key = definition.id + JSON.stringify(definition.levels)
          if (original && JSON.stringify(original.numbering.levels) === JSON.stringify(definition.levels)) id=Number(definition.id)
          else {
            id=generatedLists.get(key) ?? makeNumbering(node.type==='orderedList',numberingStart(node.attrs?.start),numberingFormat(node.attrs?.type),definition.levels)
            generatedLists.set(key,id)
          }
        } else id = makeNumbering(node.type === 'orderedList', numberingStart(node.attrs?.start),numberingFormat(node.attrs?.type))
        return (node.content ?? []).map(item => (item.content ?? [emptyP()]).map((part, index) => blocks([part], index === 0 || ['bulletList', 'orderedList'].includes(part.type ?? '') ? { id, level } : undefined)).join('')).join('')
      }
      if (node.type === 'horizontalRule') return tag('p', {}, tag('pPr', {}, tag('pBdr', {}, tag('bottom', { val: 'single', sz: 6, color: '888888' }))))
      return blocks(node.content ?? [])
    }
  }

  const document = sourceDocument ?? xml(`<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body/></w:document>`, 'document')
  const body = all(document, 'body')[0]
  if (!body) throw new Error('DOCX 본문이 올바르지 않습니다.')
  const pageChanged = originalSectionXml == null || (Object.keys(page) as (keyof PageSettings)[]).some(key => Math.abs(page[key] - defaultPage[key]) > 0.001)
  const sectionXml = raw(pageChanged ? writeSectionProperties(originalSectionXml, page) : originalSectionXml)
  const section = document.importNode(parseFragment(sectionXml).firstElementChild!, true)
  const bodyFragment = xml(`<w:body ${namespaceAttributes}>${blocks(content.type === 'doc' ? content.content ?? [emptyP()] : [content]) || tag('p')}</w:body>`, 'generated body')
  body.replaceChildren(...children(bodyFragment.documentElement).map(n => document.importNode(n, true)), section)
  const paragraphIds = new Set(all(commentsDocument, 'p').map(el => el.getAttributeNS(W14, 'paraId')).filter(Boolean))
  let nextParagraphId = 1, writeExtendedComments = false
  for (const [logicalId, span] of commentSpans) {
    const id = commentIds.get(logicalId)!
    const attrs = span.attrs
    const existing = all(commentsDocument, 'comment').find(el => a(el, 'id') === id)
    let comment: Element
    if (attrs.originalXml) {
      const original = parseFragment(attrs.originalXml).firstElementChild
      if (original?.localName !== 'comment') throw new Error('메모 원본 형식이 올바르지 않습니다.')
      comment = commentsDocument.importNode(original, true)
    } else comment = xml(`<w:comment xmlns:w="${W}">${String(attrs.text ?? '').split('\n').map(line => tag('p', {}, tag('r', {}, `<w:t xml:space="preserve">${esc(line)}</w:t>`))).join('')}</w:comment>`, 'comment').documentElement
    comment.setAttributeNS(W, 'w:id', id); comment.setAttributeNS(W, 'w:author', String(attrs.author ?? '')); comment.setAttributeNS(W, 'w:initials', String(attrs.initials ?? ''))
    if (attrs.date) comment.setAttributeNS(W, 'w:date', String(attrs.date))
    const lastParagraph = all(comment, 'p').at(-1)
    if (lastParagraph) {
      const previousParagraphId = existing ? all(existing, 'p').at(-1)?.getAttributeNS(W14, 'paraId') : undefined
      let paragraphId = lastParagraph.getAttributeNS(W14, 'paraId') || previousParagraphId
      let extended = paragraphId ? all(commentsExtended, 'commentEx').find(el => el.getAttributeNS(W15, 'paraId') === paragraphId) : undefined
      if (attrs.resolved || extended) {
        if (!paragraphId) {
          do { paragraphId = (nextParagraphId++).toString(16).toUpperCase().padStart(8, '0') } while (paragraphIds.has(paragraphId))
          paragraphIds.add(paragraphId)
        }
        lastParagraph.setAttributeNS(W14, 'w14:paraId', paragraphId)
        if (!extended) { extended = commentsExtended.createElementNS(W15, 'w15:commentEx'); commentsExtended.documentElement.appendChild(extended) }
        extended.setAttributeNS(W15, 'w15:paraId', paragraphId); extended.setAttributeNS(W15, 'w15:done', attrs.resolved ? '1' : '0')
        writeExtendedComments = true
      }
    }
    if (existing) existing.replaceWith(comment)
    else commentsDocument.documentElement.appendChild(comment)
  }
  if (commentSpans.size) {
    zip.file(commentPath, DECL + serialize(commentsDocument.documentElement)); relationship('comments', commentTarget); override(`/${commentPath}`, 'comments')
  }
  if (writeExtendedComments) {
    zip.file(extendedPath, DECL + serialize(commentsExtended.documentElement)); relationship(COMMENTS_EXTENDED_REL, extendedTarget)
    if (!all(contentTypes, 'Override').some(el => el.getAttribute('PartName') === `/${extendedPath}`)) {
      const entry = contentTypes.createElementNS(CT, 'Override'); entry.setAttribute('PartName', `/${extendedPath}`); entry.setAttribute('ContentType', 'application/vnd.ms-word.commentsExtended+xml'); contentTypes.documentElement.appendChild(entry)
    }
  }
  await invalidateProofing(zip, relDoc)
  zip.file('word/document.xml', DECL + serialize(document.documentElement))
  if (!zip.file('word/styles.xml')) zip.file('word/styles.xml', DECL + `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`)
  relationship('styles', 'styles.xml'); override('/word/document.xml', 'document.main'); override('/word/styles.xml', 'styles')
  if (all(numbering, 'num').length) { if(numberingChanged || !zip.file('word/numbering.xml'))zip.file('word/numbering.xml', DECL + serialize(numbering.documentElement)); relationship('numbering', 'numbering.xml'); override('/word/numbering.xml', 'numbering') }
  zip.file('word/_rels/document.xml.rels', DECL + serialize(relDoc.documentElement))
  zip.file('[Content_Types].xml', DECL + serialize(contentTypes.documentElement))
  if (!zip.file('_rels/.rels')) zip.file('_rels/.rels', DECL + `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`)
  return packDocument(zip)
}

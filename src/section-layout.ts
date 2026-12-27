import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { escapeXml, mergeProperties, OOXML_NS, parseFragment, standaloneXml } from './ooxml-preservation'

/** Page geometry in millimetres. */
export interface PageSettings {
  width: number
  height: number
  marginTop: number
  marginBottom: number
  marginLeft: number
  marginRight: number
}
export const DEFAULT_PAGE: PageSettings = {
  width: 210, height: 297, marginTop: 20, marginBottom: 20, marginLeft: 20, marginRight: 20,
}
const keys = Object.keys(DEFAULT_PAGE) as (keyof PageSettings)[]
export type SectionBreakType = 'nextPage' | 'continuous' | 'evenPage' | 'oddPage' | 'nextColumn'
export interface DocumentSection {
  index: number
  from: number
  to: number
  /** Separator before this section; its XML belongs to the previous section. */
  startBreakPos?: number
  /** Separator holding this section's XML; absent for the final body section. */
  endBreakPos?: number
  page: PageSettings
  /** How this section starts relative to the previous one, not how it ends. */
  breakType: SectionBreakType
  xml?: string
}
const child = (element: Element, name: string) => Array.from(element.children).find(node => node.namespaceURI === OOXML_NS.w && node.localName === name)
const attr = (element: Element | undefined, name: string) => element?.getAttributeNS(OOXML_NS.w, name)

/** Null means no editor override. Non-null overrides must contain all six values. */
export function validatedSectionPage(value: unknown): PageSettings | undefined {
  if (value == null) return undefined
  if (typeof value !== 'object') throw new Error('용지 크기와 여백을 확인하세요.')
  const page = Object.fromEntries(keys.map(key => [key, (value as Record<string, unknown>)[key]])) as unknown as PageSettings
  for (const key of keys) if (typeof page[key] !== 'number' || !Number.isFinite(page[key]) || page[key] < 0 || page[key] > 1000) throw new Error('용지 크기와 여백을 확인하세요.')
  if (page.width < page.marginLeft + page.marginRight + 10 || page.height < page.marginTop + page.marginBottom + 10) throw new Error('용지 여백이 본문 영역보다 큽니다.')
  return page
}

function sectionElement(value: unknown): Element | undefined {
  if (value == null) return undefined
  const fragment = parseFragment(value), element = fragment.firstElementChild
  if (fragment.children.length !== 1 || !element || element.namespaceURI !== OOXML_NS.w || element.localName !== 'sectPr' || Array.from(fragment.childNodes).some(node => node.nodeType === 3 && !!node.textContent?.trim())) throw new Error('구역 설정 XML이 올바르지 않습니다.')
  return element
}

/** Only current, direct properties apply; sectPrChange contains historical values. */
export function readSectionProperties(value: unknown): { page: Partial<PageSettings>; breakType: SectionBreakType } {
  const section = sectionElement(value), page: Partial<PageSettings> = {}
  if (!section) return { page, breakType: 'nextPage' }
  const size = child(section, 'pgSz'), margins = child(section, 'pgMar')
  for (const [key, element, name] of [
    ['width', size, 'w'], ['height', size, 'h'], ['marginTop', margins, 'top'],
    ['marginBottom', margins, 'bottom'], ['marginLeft', margins, 'left'], ['marginRight', margins, 'right'],
  ] as const) {
    const raw = attr(element, name), twips = raw == null || !raw.trim() ? NaN : Number(raw)
    // Keep unsupported raw settings in XML, but do not hand invalid geometry to layout.
    if (Number.isFinite(twips) && twips >= 0 && twips <= 1000 * 1440 / 25.4) page[key] = Math.round(twips * 25.4 / 1440 * 1000) / 1000
  }
  const type = attr(child(section, 'type'), 'val')
  const breakType = (['nextPage', 'continuous', 'evenPage', 'oddPage', 'nextColumn'] as const).find(value => value === type) ?? 'nextPage'
  return { page, breakType }
}

/** Replace geometry only; preserve type, columns, headers, extensions and margin metadata. */
export function writeSectionProperties(value: unknown, settings: PageSettings): string {
  const page = validatedSectionPage(settings)!, section = sectionElement(value), margins = section && child(section, 'pgMar')
  const twips = (value: number) => Math.round(value * 1440 / 25.4)
  const attributes = (values: Record<string, unknown>) => Object.entries(values).map(([key, value]) => ` w:${key}="${escapeXml(value)}"`).join('')
  const size = `<w:pgSz${attributes({ w: twips(page.width), h: twips(page.height), orient: page.width > page.height ? 'landscape' : 'portrait' })}/>`
  const margin = `<w:pgMar${attributes({ top: twips(page.marginTop), bottom: twips(page.marginBottom), left: twips(page.marginLeft), right: twips(page.marginRight), header: attr(margins, 'header') ?? 288, footer: attr(margins, 'footer') ?? 288, gutter: attr(margins, 'gutter') ?? 0 })}/>`
  return mergeProperties('sectPr', section ? standaloneXml(section) : undefined, size + margin)
}

const cache = new WeakMap<ProseMirrorNode, { key: string; sections: DocumentSection[] }>()
export function documentSections(doc: ProseMirrorNode, finalPage: PageSettings): DocumentSection[] {
  const key = keys.map(name => finalPage[name]).join(','), previous = cache.get(doc)
  if (previous?.key === key) return previous.sections
  const sections: DocumentSection[] = []
  let from = 0, startBreakPos: number | undefined
  doc.descendants((node, pos) => {
    if (node.type.name !== 'sectionBreak') return
    const xml = typeof node.attrs.xml === 'string' ? node.attrs.xml : undefined
    sections.push({ index: sections.length, from, to: pos, startBreakPos, endBreakPos: pos, xml, page: { ...finalPage }, breakType: 'nextPage' })
    from = pos + node.nodeSize
    startBreakPos = pos
    return false
  })
  const xml = typeof doc.attrs.sectionXml === 'string' ? doc.attrs.sectionXml : undefined
  sections.push({ index: sections.length, from, to: doc.content.size, startBreakPos, xml, page: validatedSectionPage(doc.attrs.sectionPage) ?? validatedSectionPage(finalPage)!, breakType: readSectionProperties(xml).breakType })
  // A continuous section may omit page-level properties and inherit the following section.
  // Resolve right-to-left so a chain of such sections uses the eventual explicit geometry.
  for (let index = sections.length - 2; index >= 0; index--) {
    const section = sections[index], parsed = readSectionProperties(section.xml)
    section.breakType = parsed.breakType
    section.page = validatedSectionPage({ ...(parsed.breakType === 'continuous' ? sections[index + 1].page : finalPage), ...parsed.page })!
  }
  cache.set(doc, { key, sections })
  return sections
}

/** A selection on a separator edits the preceding section, whose properties it owns. */
export function sectionAt(doc: ProseMirrorNode, pos: number, finalPage: PageSettings): DocumentSection {
  const sections = documentSections(doc, finalPage), position = Math.max(0, Math.min(doc.content.size, pos))
  return sections.find(section => position <= section.to) ?? sections[sections.length - 1]
}

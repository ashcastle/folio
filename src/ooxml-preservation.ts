import type JSZip from 'jszip'
import type { JSONContent } from '@tiptap/core'

export const OOXML_NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  m: 'http://schemas.openxmlformats.org/officeDocument/2006/math',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
}
const XMLNS = 'http://www.w3.org/2000/xmlns/'
export const namespaceAttributes = Object.entries(OOXML_NS).map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`).join(' ')
/**
 * WebKit can repeat an explicit xmlns declaration when serializing a detached,
 * namespace-qualified clone. Remove only identical declarations on the same tag;
 * conflicting namespace bindings and ordinary duplicate attributes remain errors.
 * Tokenizing complete quoted attributes avoids changing text, CDATA or comments.
 */
export function normalizeNamespaces(source: string): string {
  return source.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g, token => {
    if (/^<[\/!?]/.test(token)) return token
    const declarations = new Map<string, string>()
    return token.replace(/\s+([^\s=/>]+)\s*=\s*("[^"]*"|'[^']*')/g, (attribute, name: string, quoted: string) => {
      if (name !== 'xmlns' && !name.startsWith('xmlns:')) return attribute
      const value = quoted.slice(1, -1)
      if (!declarations.has(name)) { declarations.set(name, value); return attribute }
      if (declarations.get(name) !== value) throw new Error(`문서 XML의 네임스페이스 선언이 충돌합니다 (${name}).`)
      return ''
    })
  })
}
export const serializeXml = (node: Node) => normalizeNamespaces(new XMLSerializer().serializeToString(node))
export const escapeXml = (value: unknown) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')

/** Namespace bindings used only by attribute values (e.g. mc:Choice Requires) matter too. */
export function standaloneXml(element: Element): string {
  const clone = element.cloneNode(true) as Element
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    for (const attr of Array.from(ancestor.attributes)) {
      if (attr.namespaceURI === XMLNS && !clone.hasAttribute(attr.name)) clone.setAttributeNS(XMLNS, attr.name, attr.value)
    }
  }
  return serializeXml(clone)
}

export function parseFragment(value: unknown): Element {
  if (typeof value !== 'string' || value.length > 16 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY|<\?xml/i.test(value)) throw new Error('보존된 OOXML 개체 형식이 올바르지 않습니다.')
  // Also accepts snapshots captured before the WebKit serializer workaround.
  const parsed = new DOMParser().parseFromString(`<preserved ${namespaceAttributes}>${normalizeNamespaces(value)}</preserved>`, 'application/xml')
  const error = parsed.getElementsByTagNameNS('*', 'parsererror')[0]
  if (error) throw new Error(`보존된 OOXML 개체를 읽을 수 없습니다. ${error.textContent?.slice(0, 240) ?? ''}`)
  return parsed.documentElement
}

export function validatedFragment(value: unknown): string {
  return Array.from(parseFragment(value).children).map(standaloneXml).join('')
}

export function preservedNode(element: Element | Element[], block = false, kind?: string): JSONContent {
  const elements = Array.isArray(element) ? element : [element]
  const first = elements[0]
  const names = elements.flatMap(el => [el.localName, ...Array.from(el.getElementsByTagNameNS('*', '*')).map(child => child.localName)])
  const detected = kind ?? (names.some(n => ['oMath', 'oMathPara'].includes(n)) ? 'math' : names.some(n => ['drawing', 'pict', 'AlternateContent'].includes(n)) ? 'shape' : names.some(n => ['fldChar', 'fldSimple', 'instrText'].includes(n)) ? 'field' : names.some(n => ['footnoteReference', 'endnoteReference'].includes(n)) ? 'note' : first.localName)
  const labels: Record<string, string> = { math: '수식', chart: '차트', shape: '도형', field: '필드', note: '각주·미주', sdt: '콘텐츠 컨트롤', ins: '블록 삽입 이력', del: '블록 삭제 이력' }
  const preview = elements.flatMap(el => Array.from(el.getElementsByTagNameNS('*', '*')).filter(child => ['t', 'delText'].includes(child.localName)).map(child => child.textContent ?? '')).join('').slice(0, 2000)
  return { type: block ? 'ooxmlBlock' : 'ooxmlInline', attrs: { xml: elements.map(standaloneXml).join(''), kind: detected, label: labels[detected] ?? '문서 개체', ...(preview ? { preview } : {}) } }
}

export function packageTarget(target: string, owner = 'word/document.xml'): string | undefined {
  if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.includes('\\')) return undefined
  const url = new URL(target, `https://package.invalid/${owner}`)
  return url.origin === 'https://package.invalid' ? decodeURIComponent(url.pathname).slice(1) : undefined
}

export type EmbeddedImage = { src: string; bytes: Uint8Array; extension: string }
export async function readEmbeddedImages(zip: JSZip, rels?: Document): Promise<Map<string, EmbeddedImage>> {
  const result = new Map<string, EmbeddedImage>()
  for (const relation of Array.from(rels?.getElementsByTagNameNS('*', 'Relationship') ?? [])) {
    if (!relation.getAttribute('Type')?.endsWith('/image') || relation.getAttribute('TargetMode') === 'External') continue
    const path = packageTarget(relation.getAttribute('Target') ?? ''), entry = path ? zip.file(path) : null
    if (!entry) continue
    if (((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0) > 20 * 1024 * 1024) continue
    const bytes = await entry.async('uint8array')
    const extension = imageFormat(bytes)
    if (!extension) continue
    result.set(relation.getAttribute('Id') ?? '', { bytes, extension, src: `data:image/${extension === 'jpg' ? 'jpeg' : extension};base64,${await entry.async('base64')}` })
  }
  return result
}

export function imageFormat(bytes: Uint8Array): 'png' | 'jpg' | undefined {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return 'png'
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg'
  return undefined
}

export function imageFromDataUrl(source: unknown): EmbeddedImage {
  const match = typeof source === 'string' ? source.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z\d+/]*={0,2})$/) : null
  if (!match || match[2].length > 28 * 1024 * 1024) throw new Error('그림은 20MB 이하의 PNG 또는 JPEG여야 합니다.')
  let binary: string
  try { binary = atob(match[2]) } catch { throw new Error('그림 데이터가 올바르지 않습니다.') }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0)), extension = imageFormat(bytes)
  if (!extension || (match[1] === 'png') !== (extension === 'png')) throw new Error('그림 내용과 파일 형식이 일치하지 않습니다.')
  return { bytes, extension, src: source as string }
}

// Only skip the fidelity notice for an image we actually decoded and can
// display without approximating its placement, cropping, shape or effects.
export function isPlainInlinePicture(drawing: Element): boolean {
  if (drawing.localName !== 'drawing' || drawing.namespaceURI !== OOXML_NS.w) return false
  if (drawing.children.length !== 1 || drawing.firstElementChild?.localName !== 'inline') return false
  const nodes = drawing.getElementsByTagNameNS(OOXML_NS.a, 'blip')
  if (nodes.length !== 1 || nodes[0].childElementCount || nodes[0].hasAttributeNS(OOXML_NS.r, 'link')) return false
  const shape = drawing.getElementsByTagNameNS(OOXML_NS.pic, 'spPr')[0]
  if (!shape || Array.from(shape.children).some(n => !['xfrm', 'prstGeom'].includes(n.localName))) return false
  const transform = shape.getElementsByTagNameNS(OOXML_NS.a, 'xfrm')[0]
  if (transform && ['rot','flipH','flipV'].some(name => transform.hasAttribute(name))) return false
  const geometry = shape.getElementsByTagNameNS(OOXML_NS.a, 'prstGeom')[0]
  if (geometry?.getAttribute('prst') !== 'rect') return false
  return !['srcRect','tile','style','effectExtent','extLst'].some(name => drawing.getElementsByTagNameNS('*',name).length)
}

export function importedImage(run: Element, images: Map<string, EmbeddedImage>): JSONContent | undefined {
  const drawings = Array.from(run.getElementsByTagNameNS(OOXML_NS.w, 'drawing'))
  const blips = Array.from(run.getElementsByTagNameNS(OOXML_NS.a, 'blip'))
  // Preserve grouped shapes, alternate-content fallbacks and multiple images as one opaque object.
  if (drawings.length !== 1 || blips.length !== 1 || run.getElementsByTagNameNS('*', 'AlternateContent').length || run.getElementsByTagNameNS('*', 'txbxContent').length) return undefined
  const image = images.get(blips[0].getAttributeNS(OOXML_NS.r, 'embed') ?? '')
  if (!image) return undefined
  const extent = run.getElementsByTagNameNS(OOXML_NS.wp, 'extent')[0], info = run.getElementsByTagNameNS(OOXML_NS.wp, 'docPr')[0]
  return { type: 'image', attrs: { src: image.src, width: Number(extent?.getAttribute('cx') ?? 952500) / 9525, height: Number(extent?.getAttribute('cy') ?? 952500) / 9525, alt: info?.getAttribute('descr') || info?.getAttribute('name') || '', wrap: imageWrap(run), rawXml: standaloneXml(run) } }
}

export type ObjectWrap = 'inline' | 'left' | 'right'
export function imageWrap(root: Element): ObjectWrap {
  const anchor = root.getElementsByTagNameNS(OOXML_NS.wp, 'anchor')[0]
  if (!anchor) return 'inline'
  const position = anchor.getElementsByTagNameNS(OOXML_NS.wp, 'positionH')[0]
  return position?.getElementsByTagNameNS(OOXML_NS.wp, 'align')[0]?.textContent === 'right' ? 'right' : 'left'
}

/** Preserve picture geometry/effects; change only the Word wrapping container on request. */
export function setImageWrap(root: Element, wrap: ObjectWrap): void {
  const container = root.getElementsByTagNameNS(OOXML_NS.wp, 'inline')[0] ?? root.getElementsByTagNameNS(OOXML_NS.wp, 'anchor')[0]
  if (!container) throw new Error('그림 배치 컨테이너를 찾을 수 없습니다.')
  const owner = container.ownerDocument, replacement = owner.createElementNS(OOXML_NS.wp, `wp:${wrap === 'inline' ? 'inline' : 'anchor'}`)
  for (const distance of ['distT', 'distB', 'distL', 'distR']) replacement.setAttribute(distance, container.getAttribute(distance) ?? (distance === 'distL' || distance === 'distR' ? '114300' : '0'))
  if (wrap !== 'inline') {
    for (const [key, value] of Object.entries({ simplePos: '0', relativeHeight: '0', behindDoc: '0', locked: '0', layoutInCell: '1', allowOverlap: '1' })) replacement.setAttribute(key, value)
    const positioning = parseFragment(`<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>${wrap}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>`)
    for (const child of Array.from(positioning.children)) replacement.appendChild(owner.importNode(child, true))
  }
  for (const name of ['extent', 'effectExtent']) {
    const child = Array.from(container.children).find(el => el.localName === name)
    if (child) replacement.appendChild(child.cloneNode(true))
  }
  if (wrap !== 'inline') { const square = owner.createElementNS(OOXML_NS.wp, 'wp:wrapSquare'); square.setAttribute('wrapText', 'bothSides'); replacement.appendChild(square) }
  for (const child of Array.from(container.children)) if (['docPr', 'cNvGraphicFramePr', 'graphic'].includes(child.localName)) replacement.appendChild(child.cloneNode(true))
  container.replaceWith(replacement)
}

const propertyOrder: Record<string, string[]> = {
  pPr: ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'],
  rPr: ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange'],
  tblPr: ['tblStyle', 'tblpPr', 'tblOverlap', 'bidiVisual', 'tblStyleRowBandSize', 'tblStyleColBandSize', 'tblW', 'jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption', 'tblDescription', 'tblPrChange'],
  tcPr: ['cnfStyle', 'tcW', 'gridSpan', 'hMerge', 'vMerge', 'tcBorders', 'shd', 'noWrap', 'tcMar', 'textDirection', 'tcFitText', 'vAlign', 'hideMark', 'headers', 'cellIns', 'cellDel', 'cellMerge', 'tcPrChange'],
  trPr: ['cnfStyle', 'divId', 'gridBefore', 'gridAfter', 'wBefore', 'wAfter', 'cantSplit', 'trHeight', 'tblHeader', 'tblCellSpacing', 'jc', 'hidden', 'ins', 'del', 'trPrChange'],
  sectPr: ['headerReference', 'footerReference', 'footnotePr', 'endnotePr', 'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'],
}

/** Replace known properties, retaining unmodeled properties and attributes on their containers. */
export function mergeProperties(name: string, original: unknown, generated: string, remove: string[] = []): string {
  const existing = original ? parseFragment(original).firstElementChild : null
  const wrapper = parseFragment(`<w:${name}>${generated}</w:${name}>`).firstElementChild!
  if (existing && existing.localName !== name) throw new Error('문서 서식의 OOXML 종류가 일치하지 않습니다.')
  if (!existing) return standaloneXml(wrapper)
  const root = existing.cloneNode(true) as Element
  for (const key of remove) for (const el of Array.from(root.children)) if (el.localName === key) el.remove()
  for (const update of Array.from(wrapper.children)) {
    const matches = Array.from(root.children).filter(el => el.localName === update.localName && el.namespaceURI === update.namespaceURI)
    const previous = matches[0]
    const merged = update.cloneNode(true) as Element
    if (previous) {
      const superseded = update.localName === 'ind' ? new Set([
        ...(update.hasAttributeNS(OOXML_NS.w, 'left') ? ['start', 'startChars', 'leftChars'] : []),
        ...(update.hasAttributeNS(OOXML_NS.w, 'right') ? ['end', 'endChars', 'rightChars'] : []),
        ...(update.hasAttributeNS(OOXML_NS.w, 'firstLine') ? ['hanging', 'hangingChars', 'firstLineChars'] : []),
        ...(update.hasAttributeNS(OOXML_NS.w, 'hanging') ? ['firstLine', 'firstLineChars', 'hangingChars'] : []),
      ]) : new Set<string>()
      for (const attr of Array.from(previous.attributes)) if (!merged.hasAttributeNS(attr.namespaceURI, attr.localName) && !(attr.namespaceURI === OOXML_NS.w && superseded.has(attr.localName))) merged.setAttributeNS(attr.namespaceURI, attr.name, attr.value)
      // Side border/margin subproperties not represented by the editor must survive too.
      if (['tcBorders', 'tcMar'].includes(update.localName)) for (const old of Array.from(previous.children)) if (!Array.from(merged.children).some(el => el.localName === old.localName)) merged.appendChild(old.cloneNode(true))
      root.insertBefore(merged, previous)
      for (const old of matches) old.remove()
    } else root.appendChild(merged)
  }
  const order = propertyOrder[name] ?? []
  const sorted = Array.from(root.children).sort((left, right) => {
    const index = (el: Element) => { const i = order.indexOf(el.localName); return i < 0 ? order.length : i }
    return index(left) - index(right)
  })
  root.replaceChildren(...sorted)
  return standaloneXml(root)
}

export function drawingXml(id: string, objectId: number, width: number, height: number, alt: string, wrap: ObjectWrap = 'inline'): string {
  const cx = Math.round(width * 9525), cy = Math.round(height * 9525)
  const value = `<w:r ${namespaceAttributes}><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${objectId}" name="Picture ${objectId}" descr="${escapeXml(alt)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${OOXML_NS.pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${objectId}" name="Picture ${objectId}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${escapeXml(id)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  if (wrap === 'inline') return value
  const fragment = parseFragment(value); setImageWrap(fragment, wrap)
  return standaloneXml(fragment.firstElementChild!)
}

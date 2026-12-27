import type JSZip from 'jszip'
import { OOXML_NS, packageTarget } from './ooxml-preservation'
import { parsePackageXml } from './ooxml-xml'
import { spreadsheetColors } from '../spreadsheet/src/colors'
import { CHART, readCachedChart } from '../spreadsheet/src/drawing-import'
import { chartSvg } from '../spreadsheet/src/drawing-render'

type View = { preview: string; inline: boolean }
const { r, wp } = OOXML_NS
const limit = 2 * 1024 * 1024
const dimension = (extent: Element | undefined, axis: 'cx' | 'cy', fallback: number) =>
  Math.max(1, Math.min(3000, Math.round(Number(extent?.getAttribute(axis)) / 9525) || fallback))

// Only look up internal chart and theme parts. Never open the embedded
// workbook, evaluate formulas, or request external data just to show a chart.
export async function readDocumentCharts(zip: JSZip, rels: Document, drawings: Set<Element>) {
  const views = new Map<Element, View>()
  const paths = new Map<string, string>()
  let theme: string | undefined
  for (const relation of Array.from(rels.getElementsByTagNameNS('*', 'Relationship'))) {
    const type = relation.getAttribute('Type')
    if (type !== r + '/chart' && type !== r + '/theme') continue
    const mode = relation.getAttribute('TargetMode')
    if (mode && mode !== 'Internal') continue
    try {
      const path = packageTarget(relation.getAttribute('Target') ?? '')
      if (!path || !path.startsWith('word/') || !path.endsWith('.xml')) continue
      if (type === r + '/theme') theme = path
      else paths.set(relation.getAttribute('Id') ?? '', path)
    } catch { /* Leave a malformed reference opaque. */ }
  }
  async function part(path: string) {
    const entry = zip.file(path)
    if (!entry || ((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0) > limit) return
    const bytes = await entry.async('uint8array')
    if (bytes.byteLength <= limit) return parsePackageXml(bytes, path)
  }
  let colors = spreadsheetColors()
  if (theme) {
    try {
      const doc = await part(theme)
      if (doc) colors = spreadsheetColors(new XMLSerializer().serializeToString(doc))
    } catch { /* Standard theme colors are sufficient for a preview. */ }
  }
  let remaining = 8 * 1024 * 1024, attempts = 64
  for (const drawing of drawings) {
    const link = drawing.getElementsByTagNameNS(CHART, 'chart')[0]?.getAttributeNS(r, 'id')
    const path = link && paths.get(link)
    if (!path) continue
    if (--attempts < 0 || remaining <= 0) break
    try {
      const doc = await part(path)
      const root = doc?.documentElement
      if (!root || root.namespaceURI !== CHART || root.localName !== 'chartSpace') continue
      if (root.getElementsByTagNameNS(CHART, 'pt').length > 10000 || root.getElementsByTagNameNS(CHART,'ser').length > 64) continue
      const chart = readCachedChart(root, colors)
      if (!chart || chart.special || chart.series.some(series =>
        !series.values.cached?.some(v => typeof v === 'number' && Number.isFinite(v)))) continue
      const extent = drawing.getElementsByTagNameNS(wp, 'extent')[0]
      const preview = chartSvg(chart, new Map(), dimension(extent, 'cx', 480), dimension(extent, 'cy', 260), true)
      if (preview.length > limit || preview.length > remaining) continue
      remaining -= preview.length
      views.set(drawing, { preview, inline: !!drawing.getElementsByTagNameNS(wp, 'inline').length })
    } catch { /* Keep the chart, its data and relationships even if preview fails. */ }
  }
  return views
}


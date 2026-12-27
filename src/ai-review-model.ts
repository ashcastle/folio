import type { JSONContent } from '@tiptap/core'
import type { IWorkbookData, ICellData, IStyleData } from '@univerjs/core'
import { applyDocumentTools } from './document-tools'
import type { ToolCall } from './ai-tool-types'
import { hwpParagraphs, validateHwpTools, type HwpAiDocument } from './hwp-tools'
import { spreadsheetCell, validateSpreadsheetTools } from './spreadsheet-tools'
import { tableGrid } from './table-grid'
import { markdownReview, type MarkdownSnapshot } from './markdown-model'
import { language } from './ui-language'

export type AiReviewMode = 'document' | 'hwp' | 'spreadsheet' | 'markdown'
export interface ReviewEntry {
  index: number
  label: string
  before: string
  after: string
  /** Text to diff when the description above contains an app-generated placeholder. */
  diffBefore?: string
  diffAfter?: string
  dependsOn: number[]
  /** The target in the original snapshot, even when a later call uses a newly created ID. */
  anchorCall: ToolCall
  docxPath?: number[]
  docxAfterPath?: number[]
  /** Full-state comparison, independent of truncated display excerpts. */
  noOp?: boolean
}

interface DocumentReviewContext { mode: 'document'; snapshot: JSONContent; calls: ToolCall[] }
const documentContexts = new WeakMap<ReviewEntry, DocumentReviewContext>()
export interface DocxReviewBlock {
  before?: JSONContent
  after?: JSONContent
  originalIndex?: number
  /** Insertions appear after this original block; -1 means document start. */
  afterOriginalIndex?: number
  entries: ReviewEntry[]
}

const previewBlocksCache = new WeakMap<ReviewEntry[], {key: string; blocks: DocxReviewBlock[]}>()

/** Simulate only the accepted operations, so collocated edits never preview rejected values. */
export function docxReviewBlocks(entries: ReviewEntry[], selected: Set<number>): DocxReviewBlock[] | undefined {
  const context = entries.map(item => documentContexts.get(item)).find(Boolean)
  if (!context) return undefined
  const key = [...selected].sort((a, b) => a - b).join(','), cached = previewBlocksCache.get(entries)
  if (cached?.key === key) return cached.blocks
  const remember = (blocks: DocxReviewBlock[]) => { previewBlocksCache.set(entries, {key, blocks}); return blocks }
  const { snapshot, calls } = context, accepted = calls.filter((_, index) => selected.has(index))
  const result = !accepted.length ? snapshot : applyDocumentTools(snapshot, accepted).document
  const original = snapshot.content ?? []
  const originalIds = original.map((_, index) => `block_${index + 1}`), displayOrder = [...originalIds], alive = new Set(originalIds)
  for (const call of accepted) {
    const id = String(call.arguments.id)
    if (call.name === 'insert_paragraph' || call.name === 'insert_table') {
      const after = call.arguments.afterId, at = after === undefined ? displayOrder.length : displayOrder.indexOf(String(after)) + 1
      displayOrder.splice(at, 0, id); alive.add(id)
    } else if (call.name === 'delete_block') alive.delete(id)
  }
  const finalNodes = new Map(displayOrder.filter(id => alive.has(id)).map((id, index) => [id, result.content?.[index]]))
  let lastOriginalIndex = -1
  const blocks: DocxReviewBlock[] = []
  for (const id of displayOrder) {
    const originalIndex = originalIds.indexOf(id), related = entries.filter(item => String(calls[item.index].arguments.id) === id)
    if (originalIndex >= 0) {
      lastOriginalIndex = originalIndex
      if (related.length) blocks.push({ before: original[originalIndex], after: finalNodes.get(id), originalIndex, entries: related })
    } else if (alive.has(id)) blocks.push({ after: finalNodes.get(id), afterOriginalIndex: lastOriginalIndex, entries: related })
  }
  // Rejected insertions retain only a small location marker, allowing right-click to restore them.
  for (const item of entries) if (!selected.has(item.index) && ['insert_paragraph', 'insert_table'].includes(calls[item.index].name)) {
    const id = String(calls[item.index].arguments.id)
    if (!displayOrder.includes(id)) blocks.push({ afterOriginalIndex: item.docxAfterPath?.[0] ?? original.length - 1, entries: entries.filter(value => String(calls[value.index].arguments.id) === id) })
  }
  return remember(blocks)
}

/** Original versus the currently accepted final value, never a sequential intermediate. */
export function reviewComparison(entries: ReviewEntry[], selected: Set<number>, index: number): {before: string; after: string} | undefined {
  const item = entries.find(entry => entry.index === index)
  if (!item) return undefined
  const context = documentContexts.get(item)
  if (!context) return {before: item.before, after: selected.has(index) ? item.after : item.before}
  const blocks = docxReviewBlocks(entries, selected), block = blocks?.find(value => value.entries.includes(item))
  if (!block) return {before: item.before, after: selected.has(index) ? item.after : item.before}
  const path = block.originalIndex === undefined ? [] : item.docxPath?.slice(1) ?? []
  const read = (node: JSONContent | undefined, indices: number[]) => { for (const at of indices) node = node?.content?.[at]; return node }
  const structural = block.entries.some(entry => selected.has(entry.index) && ['insert_table_row','delete_table_row'].includes(context.calls[entry.index].name))
  const before = plain(read(block.before, structural ? [] : path)), after = plain(read(block.after, structural ? [] : path))
  if (!selected.has(index)) return {before, after: before}
  if (before === after && context.calls[index].name.includes('format')) return {before: item.before, after: item.after}
  return {before, after}
}

const clone = <T>(value: T): T => structuredClone(value)
const en = () => language() === 'en'
const ui = (ko: string, english: string) => en() ? english : ko
const empty = () => ui('(비어 있음)', '(empty)')
const number = (value: unknown) => Number(value).toLocaleString(en() ? 'en-US' : 'ko-KR')
const scalar = (value: unknown) => typeof value === 'boolean' ? value ? 'TRUE' : 'FALSE' : String(value ?? '')
function textChange(item: ReviewEntry, before: string, after: string, added = '', removed = false) {
  item.before = added || before || empty()
  item.after = removed ? ui('(삭제)', '(deleted)') : after || empty()
  if (!before) item.diffBefore = ''
  if (!after) item.diffAfter = ''
}
const plain = (node?: JSONContent): string => !node ? '' : node.type === 'hardBreak' ? '\n' : node.text ?? (node.content ?? []).map(plain).join(node.type === 'tableRow' ? ' | ' : ['table', 'tableCell', 'tableHeader', 'doc'].includes(node.type ?? '') ? '\n' : '')
const excerpt = (value: string, limit = 16000) => value.length <= limit ? value : `${value.slice(0, limit)}\n… ${ui('(이후 내용 생략)', '(remaining text omitted)')}`
const alignment: Record<string, string> = { left: '왼쪽', center: '가운데', right: '오른쪽', justify: '양쪽' }
const formatNames: Record<string, string> = { bold: '굵게', italic: '기울임', underline: '밑줄', fontSize: '글자 크기', color: '글자색', background: '배경색', alignment: '정렬', numberFormat: '표시 형식', level: '문단 종류' }
const englishFormats: Record<string, string> = { bold: 'Bold', italic: 'Italic', underline: 'Underline', fontSize: 'Font size', color: 'Text color', background: 'Background', alignment: 'Alignment', numberFormat: 'Number format', level: 'Paragraph style' }
function formatValue(key: string, value: unknown): string {
  if (value === undefined || value === null) return ui('기본값', 'Default')
  if (key === 'level') return Number(value) ? `${ui('제목', 'Heading')} ${value}` : ui('본문', 'Body text')
  if (key === 'alignment') return en() ? ({left:'Left',center:'Center',right:'Right',justify:'Justified'} as Record<string,string>)[String(value)] ?? String(value) : alignment[String(value)] ?? String(value)
  if (key === 'fontSize') return `${value}pt`
  if (typeof value === 'boolean') return value ? ui('켜기', 'On') : ui('끄기', 'Off')
  return String(value)
}
function formats(values: Record<string, unknown>, keys: string[]) { return keys.map(key => `${(en() ? englishFormats : formatNames)[key] ?? key}: ${formatValue(key, values[key])}`).join(' · ') }
function entry(index: number, call: ToolCall, label: string, before: string, after: string): ReviewEntry { return { index, label, before: excerpt(before), after: excerpt(after), dependsOn: [], anchorCall: clone(call) } }
function depend(entry: ReviewEntry, ...indices: (number | undefined)[]) { entry.dependsOn = [...new Set([...entry.dependsOn, ...indices.filter((value): value is number => value !== undefined && value !== entry.index)])].sort((a, b) => a - b) }
function group(entries: ReviewEntry[], indices: number[]) { for (const index of indices) depend(entries[index], ...indices) }

/** Dependency closure is deliberately bidirectional for inseparable structural groups. */
export function toggleAiReview(entries: ReviewEntry[], selected: Set<number>, index: number, checked: boolean): Set<number> {
  const byIndex = new Map(entries.map(item => [item.index, item])), next = new Set([...selected].filter(value => byIndex.has(value)))
  if (!byIndex.has(index)) return next
  const queue = [index], visited = new Set<number>()
  while (queue.length) {
    const current = queue.pop()!
    if (visited.has(current)) continue
    visited.add(current)
    if (checked) { next.add(current); queue.push(...byIndex.get(current)!.dependsOn.filter(value => byIndex.has(value))) }
    else { next.delete(current); for (const item of entries) if (item.dependsOn.includes(current)) queue.push(item.index) }
  }
  return next
}

function documentReview(snapshot: JSONContent, calls: ToolCall[]): ReviewEntry[] {
  applyDocumentTools(snapshot, calls)
  const entries: ReviewEntry[] = [], order = (snapshot.content ?? []).map((_, index) => `block_${index + 1}`)
  const originalPaths = new Map(order.map((id, index) => [id, [index]])), created = new Map<string, number>(), last = new Map<string, number>()
  const anchors = new Map<string, number[]>(), inserted = new Set<string>()
  const rowOrigins = new Map(order.flatMap((id, index) => snapshot.content?.[index].type === 'table' ? [[id, snapshot.content[index].content!.map((_, row) => row)] as [string, (number | null)[]]] : []))
  const lastCell = new Map<string, number>(), tableCalls = new Map<string, number[]>(), positionalTables = new Set<string>()
  let previous = snapshot
  calls.forEach((call, index) => {
    const a = call.arguments, id = String(a.id), insert = call.name === 'insert_paragraph' || call.name === 'insert_table'
    const target = insert ? a.afterId === undefined ? order.at(-1) : String(a.afterId) : id
    const prior = target === undefined ? undefined : previous.content?.[order.indexOf(target)]
    // IDs are request-stable; remap just this validated call into the current clone
    // instead of replaying every prefix whenever a streamed change arrives.
    const localCall = clone(call)
    if (insert) { localCall.arguments.id = 'review_added_block'; if (a.afterId !== undefined) localCall.arguments.afterId = `block_${order.indexOf(String(a.afterId)) + 1}` }
    else localCall.arguments.id = `block_${order.indexOf(id) + 1}`
    const next = applyDocumentTools(previous, [localCall]).document
    if (call.name === 'delete_block' && order.length === 1) next.content = []
    const item = entry(index, call, '', '', '')
    if (target) { depend(item, created.get(target)); if (call.name !== 'set_table_cell') depend(item, last.get(target)); const path = originalPaths.get(target) ?? anchors.get(target); if (path) { if (insert || inserted.has(target)) item.docxAfterPath = [...path]; else item.docxPath = [...path]; item.anchorCall.arguments[insert ? 'afterId' : 'id'] = `block_${path[0] + 1}` } }
    if (!insert && prior?.type === 'table') { const previous = tableCalls.get(id) ?? []; if (call.name === 'delete_block') depend(item, ...previous); tableCalls.set(id, [...previous, index]); if (call.name === 'insert_table_row' || call.name === 'delete_table_row') positionalTables.add(id) }
    if (insert) {
      const at = a.afterId === undefined ? order.length : order.indexOf(String(a.afterId)) + 1
      order.splice(at, 0, id); created.set(id, index); inserted.add(id)
      if (item.docxAfterPath) anchors.set(id, item.docxAfterPath)
      item.label = call.name === 'insert_table' ? ui('표 추가', 'Insert table') : Number(a.level) ? ui('제목 추가', 'Insert heading') : ui('문단 추가', 'Insert paragraph')
      textChange(item, '', plain(next.content?.[at]), ui('(새로 추가)', '(new)'))
    } else {
      const node = next.content?.[order.indexOf(id)]
      switch (call.name) {
        case 'update_paragraph': item.label = prior?.type === 'heading' ? ui('제목 수정', 'Edit heading') : ui('문단 수정', 'Edit paragraph'); textChange(item, plain(prior), plain(node)); break
        case 'delete_block': item.label = prior?.type === 'table' ? ui('표 삭제', 'Delete table') : ui('문단 삭제', 'Delete paragraph'); textChange(item, plain(prior), '', '', true); order.splice(order.indexOf(id), 1); break
        case 'format_paragraph': {
          const keys = Object.keys(a).filter(key => key !== 'id')
          const style = (value?: JSONContent) => ({ level: value?.type === 'heading' ? value.attrs?.level : 0, alignment: value?.attrs?.textAlign ?? 'left', ...Object.fromEntries(['bold', 'italic'].map(key => { const runs = value?.content?.filter(run => run.type === 'text') ?? []; const marks = runs.map(run => !!run.marks?.some(mark => mark.type === key)); return [key, marks.length && marks.some(Boolean) && !marks.every(Boolean) ? ui('혼합', 'Mixed') : marks.some(Boolean)] })) })
          item.label = ui('문단 서식', 'Format paragraph'); item.before = `${plain(prior) || empty()}\n${formats(style(prior), keys)}`; item.after = `${plain(node) || empty()}\n${formats(style(node), keys)}`; break
        }
        case 'set_table_cell': {
          const row = Number(a.row) - 1, column = Number(a.column) - 1, beforeCell = tableGrid(prior!)[row][column], afterCell = tableGrid(node!)[row][column]
          item.label = ui(`표 ${row + 1}행 ${column + 1}열`, `Table row ${row + 1}, column ${column + 1}`); textChange(item, plain(beforeCell ?? undefined), plain(afterCell ?? undefined))
          const ownerRow = prior!.content!.findIndex(row => row.content?.includes(beforeCell!)), cellKey = `${id}:${ownerRow}:${prior!.content![ownerRow].content!.indexOf(beforeCell!)}`
          depend(item, lastCell.get(cellKey)); lastCell.set(cellKey, index)
          const originalRow = rowOrigins.get(id)?.[row]
          if (item.docxPath && originalRow !== undefined && originalRow !== null) { const original = snapshot.content![item.docxPath[0]], cell = tableGrid(original)[originalRow][column], rowIndex = original.content?.findIndex(row => row.content?.includes(cell!)) ?? -1; if (rowIndex >= 0) item.docxPath.push(rowIndex, original.content![rowIndex].content!.indexOf(cell!)) }
          break
        }
        case 'insert_table_row': item.label = ui(`표 ${a.index}행 추가`, `Insert table row ${a.index}`); textChange(item, '', plain(node?.content?.[Number(a.index) - 1]), ui('(새 행)', '(new row)')); rowOrigins.get(id)?.splice(Number(a.index) - 1, 0, null); break
        case 'delete_table_row': { const at = Number(a.index) - 1, originalRow = rowOrigins.get(id)?.[at]; item.label = ui(`표 ${a.index}행 삭제`, `Delete table row ${a.index}`); textChange(item, plain(prior?.content?.[at]), '', '', true); if (item.docxPath && originalRow !== undefined && originalRow !== null) item.docxPath.push(originalRow); rowOrigins.get(id)?.splice(at, 1); break }
      }
    }
    item.noOp = JSON.stringify(previous) === JSON.stringify(next)
    last.set(id, index); entries.push(item); previous = next
  })
  for (const id of positionalTables) group(entries, tableCalls.get(id) ?? [])
  if ((snapshot.content?.length ?? 0) + calls.filter(call => call.name === 'insert_paragraph' || call.name === 'insert_table').length > 5000) group(entries, calls.flatMap((call, index) => ['insert_paragraph', 'insert_table', 'delete_block'].includes(call.name) ? [index] : []))
  return entries.map(item => ({ ...item, before: excerpt(item.before), after: excerpt(item.after) }))
}

function hwpReview(snapshot: HwpAiDocument, calls: ToolCall[]): ReviewEntry[] {
  validateHwpTools(snapshot, calls)
  const nodes = new Map(hwpParagraphs(clone(snapshot)).map(node => [node.id, node])), original = new Set(nodes.keys()), anchors = new Map<string, string>(), created = new Map<string, number>(), last = new Map<string, number>()
  return calls.map((call, index) => {
    const a = call.arguments, targetId = String(a.afterId ?? a.id), target = nodes.get(targetId)!, inserting = call.name === 'hwp_insert_paragraph' || call.name === 'hwp_insert_table'
    const item = entry(index, call, '', '', ''), anchor = original.has(targetId) ? targetId : anchors.get(targetId)!
    depend(item, created.get(targetId), last.get(targetId))
    item.anchorCall.arguments[inserting ? 'afterId' : 'id'] = anchor
    if (inserting) {
      item.label = call.name === 'hwp_insert_table' ? ui('한글 표 추가', 'Insert HWP table') : ui('한글 문단 추가', 'Insert HWP paragraph'); item.diffBefore = ''; item.noOp = false; item.before = ui('(새로 추가)', '(new)'); item.after = call.name === 'hwp_insert_table' ? (a.rows as string[][]).map(row => row.join(' | ')).join('\n') : String(a.text)
      const id = String(a.id); created.set(id, index); anchors.set(id, anchor)
      if (call.name === 'hwp_insert_paragraph') nodes.set(id, { ...clone(target), id, text: String(a.text) })
      last.set(id, index)
    } else if (call.name === 'hwp_format_paragraph') {
      const keys = Object.keys(a).filter(key => key !== 'id'); item.label = target.kind === 'cell' ? ui('한글 표 셀 서식', 'Format HWP table cell') : ui('한글 문단 서식', 'Format HWP paragraph'); item.before = `${target.text || empty()}\n${formats(target.format ?? {}, keys)}`
      target.format = { ...target.format, ...Object.fromEntries(keys.map(key => [key, a[key]])) }; item.after = `${target.text || empty()}\n${formats(target.format, keys)}`; last.set(targetId, index)
    } else { item.label = target.kind === 'cell' ? ui('한글 표 셀 수정', 'Edit HWP table cell') : ui('한글 문단 수정', 'Edit HWP paragraph'); item.noOp = target.text === String(a.text); textChange(item, target.text, String(a.text)); target.text = String(a.text); last.set(targetId, index) }
    return { ...item, noOp: item.noOp ?? item.before === item.after, before: excerpt(item.before), after: excerpt(item.after) }
  })
}

type Area = { r1: number; c1: number; r2: number; c2: number }
type ReviewCell = { value: string; format: Record<string, unknown>; formula?: boolean; dependsOn?: number[] }
type ReviewSheet = { name: string; originalName?: string; rows: number; columns: number; cells: Map<string, ReviewCell>; widths: Map<number, number>; heights: Map<number, number>; defaultWidth: number; defaultHeight: number; frozenRows: number; frozenColumns: number; merges: Area[]; calls: number[]; nameDependency?: number; positional: boolean; areas: { index: number; area: Area }[]; state: Map<string, number>; defaults: IStyleData; rowStyles: Map<number, IStyleData>; columnStyles: Map<number, IStyleData> }
const cellKey = (row: number, column: number) => `${row},${column}`
function columnName(index: number) { let result = ''; for (let n = index; n; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result; return result }
function areaName(area: Area) { const start = `${columnName(area.c1)}${area.r1}`, end = `${columnName(area.c2)}${area.r2}`; return start === end ? start : `${start}:${end}` }
function areaOf(value: unknown): Area { const [start, end] = String(value).split(':'), a = spreadsheetCell(start), b = spreadsheetCell(end ?? start); return { r1: a.row, c1: a.column, r2: b.row, c2: b.column } }
const overlaps = (a: Area, b: Area) => a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1
function sheetStyle(style: IStyleData | null | undefined): Record<string, unknown> { return { bold: !!style?.bl, italic: !!style?.it, fontSize: style?.fs, color: style?.cl?.rgb, background: style?.bg?.rgb, alignment: style?.ht === 2 ? 'center' : style?.ht === 3 ? 'right' : 'left', numberFormat: style?.n?.pattern } }
function baseCellStyle(sheet: ReviewSheet, row: number, column: number): IStyleData { return { ...sheet.defaults, ...sheet.rowStyles.get(row), ...sheet.columnStyles.get(column) } }
const dimensionCount = (count: number, row: boolean) => `${number(count)} ${row ? 'row' : 'column'}${count === 1 ? '' : 's'}`
const cellSuffix = (changed: number) => changed > 40 ? '\n… ' + ui(`(${number(changed)}개 변경 셀 중 40개 표시)`, `(showing 40 of ${number(changed)} changed cells)`) : ''
function cellsText(sheet: ReviewSheet, area: Area, formatKeys?: string[]): string {
  const lines: string[] = [], total = (area.r2 - area.r1 + 1) * (area.c2 - area.c1 + 1)
  outer: for (let row = area.r1; row <= area.r2; row++) for (let col = area.c1; col <= area.c2; col++) { const cell = sheet.cells.get(cellKey(row, col)); lines.push(`${columnName(col)}${row}: ${formatKeys ? formats(cell?.format ?? sheetStyle(baseCellStyle(sheet, row, col)), formatKeys) : cell?.value || empty()}`); if (lines.length === 40) break outer }
  if (total > lines.length) lines.push(ui(`… (${number(total)}개 셀 중 ${lines.length}개 표시)`, `… (showing ${lines.length} of ${number(total)} cells)`))
  return excerpt(lines.join('\n'))
}
function spreadsheetReview(snapshot: IWorkbookData, calls: ToolCall[]): ReviewEntry[] {
  validateSpreadsheetTools(snapshot, calls)
  const entries: ReviewEntry[] = [], sheets = new Map<string, ReviewSheet>(), freedNames = new Map<string, number>()
  const resolveStyle = (style: IStyleData | string | null | undefined | void): IStyleData => (typeof style === 'string' ? snapshot.styles?.[style] : style) || {}
  for (const [id, source] of Object.entries(snapshot.sheets)) {
    const sheet: ReviewSheet = { name: source.name ?? id, originalName: source.name ?? id, rows: source.rowCount ?? 1000, columns: source.columnCount ?? 26, cells: new Map(), widths: new Map(), heights: new Map(), defaultWidth: source.defaultColumnWidth ?? 88, defaultHeight: source.defaultRowHeight ?? 24, frozenRows: source.freeze?.ySplit ?? 0, frozenColumns: source.freeze?.xSplit ?? 0, merges: (source.mergeData ?? []).map(area => ({ r1: area.startRow + 1, c1: area.startColumn + 1, r2: area.endRow + 1, c2: area.endColumn + 1 })), calls: [], positional: false, areas: [], state: new Map(), defaults: { ...resolveStyle(snapshot.defaultStyle), ...resolveStyle(source.defaultStyle) }, rowStyles: new Map(Object.entries(source.rowData ?? {}).map(([row, data]) => [Number(row) + 1, resolveStyle(data?.s)])), columnStyles: new Map(Object.entries(source.columnData ?? {}).map(([column, data]) => [Number(column) + 1, resolveStyle(data?.s)])) }
    for (const [row, cols] of Object.entries(source.cellData ?? {})) for (const [col, cell] of Object.entries(cols)) if (cell) { const value = cell as ICellData, style = typeof value.s === 'string' ? snapshot.styles?.[value.s] : value.s; sheet.cells.set(cellKey(Number(row) + 1, Number(col) + 1), { value: value.f || scalar(value.p?.body?.dataStream?.replace(/\r\n$/, '') ?? value.v), format: sheetStyle({ ...baseCellStyle(sheet, Number(row) + 1, Number(col) + 1), ...resolveStyle(style) }), formula: !!value.f }) }
    for (const [column, data] of Object.entries(source.columnData ?? {})) if (data?.w !== undefined) sheet.widths.set(Number(column) + 1, data.w)
    for (const [row, data] of Object.entries(source.rowData ?? {})) if (data?.h !== undefined) sheet.heights.set(Number(row) + 1, data.h)
    sheets.set(sheet.name.toLocaleLowerCase(), sheet)
  }
  calls.forEach((call, index) => {
    const a = call.arguments, item = entry(index, call, '', '', '')
    if (call.name === 'create_sheet') {
      const name = String(a.name).trim(), key = name.toLocaleLowerCase(); depend(item, freedNames.get(key)); item.label = ui('시트 추가', 'Add sheet')
      textChange(item, '', `${name} · ` + ui(`${number(a.rows)}행 × ${number(a.columns)}열`, `${dimensionCount(Number(a.rows), true)} × ${dimensionCount(Number(a.columns), false)}`), ui('(새 시트)', '(new sheet)'))
      sheets.set(key, { name, rows: Number(a.rows), columns: Number(a.columns), cells: new Map(), widths: new Map(), heights: new Map(), defaultWidth: 88, defaultHeight: 24, frozenRows: 0, frozenColumns: 0, merges: [], calls: [index], nameDependency: index, positional: false, areas: [], state: new Map(), defaults: {}, rowStyles: new Map(), columnStyles: new Map() }); entries.push(item); return
    }
    const key = String(a.sheet).trim().toLocaleLowerCase(), sheet = sheets.get(key)!
    depend(item, sheet.nameDependency); sheet.calls.push(index)
    if (sheet.originalName) item.anchorCall.arguments.sheet = sheet.originalName
    let area: Area | undefined
    if (call.name === 'set_cells') { const start = spreadsheetCell(a.startCell), values = a.values as unknown[][]; area = { r1: start.row, c1: start.column, r2: start.row + values.length - 1, c2: start.column + values[0].length - 1 } }
    else if (a.range !== undefined) area = areaOf(a.range)
    if (area) {
      if (call.name === 'unmerge_cells') for (const merge of sheet.merges) if (overlaps(merge, area)) area = { r1: Math.min(area.r1, merge.r1), c1: Math.min(area.c1, merge.c1), r2: Math.max(area.r2, merge.r2), c2: Math.max(area.c2, merge.c2) }
      for (const prior of sheet.areas) if (overlaps(area, prior.area)) depend(item, prior.index)
      for (const [key, cell] of sheet.cells) { const [row, col] = key.split(',').map(Number); if (row >= area.r1 && row <= area.r2 && col >= area.c1 && col <= area.c2) depend(item, ...(cell.dependsOn ?? [])) }
      sheet.areas.push({ index, area })
    }
    const prefix = `${sheet.name}${area ? `!${areaName(area)}` : ''}`
    switch (call.name) {
      case 'rename_sheet': { const name = String(a.name).trim(); item.label = ui('시트 이름 수정', 'Rename sheet'); item.before = sheet.name; item.after = name; depend(item, freedNames.get(name.toLocaleLowerCase())); freedNames.set(key, index); sheets.delete(key); sheet.name = name; sheet.nameDependency = index; sheets.set(name.toLocaleLowerCase(), sheet); for (const current of sheets.values()) for (const cell of current.cells.values()) if (cell.formula) { cell.value = ui('수식 (시트 이름 변경에 맞춰 자동 조정)', 'Formula (adjusted for the new sheet name)'); cell.dependsOn = [...(cell.dependsOn ?? []), index] } break }
      case 'set_cells': {
        item.label = ui(`${prefix} 입력`, `Edit ${prefix}`)
        const values = a.values as unknown[][], cells: {address:string; before:string; after:string}[] = []; let changed = 0
        values.forEach((row, ri) => row.forEach((value, ci) => {
          const r = area!.r1 + ri, c = area!.c1 + ci, key = cellKey(r, c), prior = sheet.cells.get(key), after = scalar(value), before = prior?.value ?? ''
          if (before !== after) { changed++; if (cells.length < 40) cells.push({address: columnName(c) + r, before, after}) }
          sheet.cells.set(key, { value: after, format: prior?.format ?? sheetStyle(baseCellStyle(sheet, r, c)), formula: typeof value === 'string' && value.startsWith('=') })
        }))
        const lines = (side: 'before'|'after', blank = empty()) => cells.map(cell => `${cell.address}: ${cell[side] || blank}`).join('\n') + cellSuffix(changed)
        item.noOp = !changed; item.before = lines('before'); item.after = lines('after')
        if (cells.some(cell => !cell.before)) item.diffBefore = lines('before', '')
        if (cells.some(cell => !cell.after)) item.diffAfter = lines('after', '')
        break
      }
      case 'format_cells': {
        const keys = Object.keys(a).filter(key => !['sheet', 'range'].includes(key)); item.label = ui(`${prefix} 서식`, `Format ${prefix}`)
        const oldFormats: string[] = [], newFormats: string[] = []; let changed = 0
        for (let row = area!.r1; row <= area!.r2; row++) for (let col = area!.c1; col <= area!.c2; col++) {
          const key = cellKey(row, col), cell = sheet.cells.get(key) ?? { value: '', format: sheetStyle(baseCellStyle(sheet, row, col)) }, before = formats(cell.format, keys)
          for (const name of keys) cell.format[name] = a[name]
          const after = formats(cell.format, keys); if (before !== after) { changed++; if (oldFormats.length < 40) { oldFormats.push(`${columnName(col)}${row}: ${before}`); newFormats.push(`${columnName(col)}${row}: ${after}`) } }
          sheet.cells.set(key, cell)
        }
        const suffix = cellSuffix(changed)
        item.noOp = !changed; item.before = oldFormats.join('\n') + suffix; item.after = newFormats.join('\n') + suffix; break
      }
      case 'merge_cells': case 'unmerge_cells': {
        const merges = sheet.merges.filter(previous => overlaps(previous, area!)), merging = call.name === 'merge_cells'
        item.label = merging ? ui(`${prefix} 병합`, `Merge ${prefix}`) : ui(`${prefix} 병합 해제`, `Unmerge ${prefix}`)
        const merged = merges.length ? ui('병합: ', 'Merged: ') + merges.map(areaName).join(', ') : ui('병합 없음', 'No merged cells')
        item.before = `${merged}\n${cellsText(sheet, area!)}`
        if (merging && merges.length) throw new Error(`${prefix}: ` + ui('이미 병합된 셀을 먼저 병합 해제하세요.', 'Unmerge the existing cells first.'))
        sheet.merges = sheet.merges.filter(previous => !overlaps(previous, area!))
        if (call.name === 'merge_cells') { sheet.merges.push(area!); for (let row = area!.r1; row <= area!.r2; row++) for (let col = area!.c1; col <= area!.c2; col++) if (row !== area!.r1 || col !== area!.c1) { const key = cellKey(row, col), cell = sheet.cells.get(key); if (cell) sheet.cells.set(key, { ...cell, value: '', formula: false }) } }
        const address = areaName(area!), kept = sheet.cells.get(cellKey(area!.r1, area!.c1))?.value || empty()
        item.after = merging
          ? ui(`${address} 하나의 셀로 병합\n왼쪽 위 셀 유지: ${kept}\n나머지 셀 내용 삭제`, `Merge ${address} into one cell\nKeep the top-left value: ${kept}\nClear the other cells`)
          : ui(`${address} 개별 셀로 나누기`, `Split ${address} into individual cells`) + '\n' + cellsText(sheet, area!)
        break
      }
      case 'freeze_panes': {
        depend(item, sheet.state.get('freeze')); sheet.state.set('freeze', index); item.label = ui(`${prefix} 틀 고정`, `Freeze panes in ${prefix}`)
        const panes = () => ui(`위 ${sheet.frozenRows}행 · 왼쪽 ${sheet.frozenColumns}열`, `${dimensionCount(sheet.frozenRows, true)} at the top · ${dimensionCount(sheet.frozenColumns, false)} on the left`)
        item.before = sheet.state.has('freezeNeedsRefresh') ? ui('행·열 변경에 맞춰 자동 조정된 틀 고정', 'Frozen panes adjusted for row or column changes') : panes()
        sheet.frozenRows = Number(a.rows); sheet.frozenColumns = Number(a.columns); item.after = panes(); sheet.state.delete('freezeNeedsRefresh'); break
      }
      case 'set_column_width': case 'set_row_height': {
        const row = call.name === 'set_row_height', sizes = row ? sheet.heights : sheet.widths, start = Number(a.start), count = Number(a.count), dimension = row ? '행' : '열', value = Number(row ? a.height : a.width)
        const range = count === 1 ? String(start) : `${start}–${start + count - 1}`
        item.label = ui(`${prefix} ${start}~${start + count - 1}${dimension} ${row ? '높이' : '너비'}`, `${prefix} · ${row ? 'Row height' : 'Column width'} (${range})`)
        item.before = [...new Set(Array.from({ length: count }, (_, i) => sizes.get(start + i) ?? (row ? sheet.defaultHeight : sheet.defaultWidth)))].map(size => `${size}px`).join(' / '); item.after = `${value}px`; for (let i = 0; i < count; i++) { sizes.set(start + i, value); const key = `${dimension}:${start + i}`; depend(item, sheet.state.get(key)); sheet.state.set(key, index) } break
      }
      case 'insert_rows': case 'delete_rows': case 'insert_columns': case 'delete_columns': {
        const row = /rows/.test(call.name), insert = call.name.startsWith('insert'), start = Number(a.start), count = Number(a.count), dimension = row ? '행' : '열', size = row ? sheet.rows : sheet.columns
        const nextSize = size + (insert ? count : -count)
        item.label = ui(`${prefix} ${start}번째부터 ${count}${dimension} ${insert ? '추가' : '삭제'}`, `${prefix} · ${insert ? 'Insert' : 'Delete'} ${dimensionCount(count, row)} at ${row ? 'row' : 'column'} ${start}`)
        item.before = insert ? ui(`현재 ${number(size)}${dimension}`, `Currently ${dimensionCount(size, row)}`)
          : cellsText(sheet, row ? { r1: start, r2: start + count - 1, c1: 1, c2: sheet.columns } : { r1: 1, r2: sheet.rows, c1: start, c2: start + count - 1 })
        item.after = ui(`${insert ? '빈 ' + count + dimension + ' 추가' : count + dimension + ' 삭제'} · ${number(nextSize)}${dimension}`,
          `${dimensionCount(count, row)} ${insert ? 'added' : 'deleted'} · ${dimensionCount(nextSize, row)} total`)
        const move = (value: number): number | undefined => value < start ? value : insert ? value + count : value < start + count ? undefined : value - count
        const next = new Map<string, ReviewCell>()
        for (const [key, cell] of sheet.cells) { const [r, c] = key.split(',').map(Number), position = move(row ? r : c); if (position !== undefined) next.set(cellKey(row ? position : r, row ? c : position), { ...cell, ...(cell.formula ? { value: ui('수식 (행·열 변경에 맞춰 자동 조정)', 'Formula (adjusted for row or column changes)'), dependsOn: [...(cell.dependsOn ?? []), index] } : {}) }) }
        sheet.cells = next; const sizes = row ? sheet.heights : sheet.widths, nextSizes = new Map<number, number>(); for (const [key, value] of sizes) { const position = move(key); if (position !== undefined) nextSizes.set(position, value) }
        const nextStyles = new Map<number, IStyleData>(); for (const [key, value] of row ? sheet.rowStyles : sheet.columnStyles) { const position = move(key); if (position !== undefined) nextStyles.set(position, value) }
        if (row) sheet.rowStyles = nextStyles; else sheet.columnStyles = nextStyles
        sheet.merges = sheet.merges.flatMap(area => {
          let first = row ? area.r1 : area.c1, last = row ? area.r2 : area.c2
          if (insert) { if (start <= first) first += count; if (start <= last) last += count }
          else { if (first >= start && first < start + count) first = start + count; if (last >= start && last < start + count) last = start - 1; if (first > last) return []; first = move(first)!; last = move(last)! }
          return [{ ...area, ...(row ? { r1: first, r2: last } : { c1: first, c2: last }) }]
        })
        for (const current of sheets.values()) for (const cell of current.cells.values()) if (cell.formula) { cell.value = ui('수식 (행·열 변경에 맞춰 자동 조정)', 'Formula (adjusted for row or column changes)'); cell.dependsOn = [...new Set([...(cell.dependsOn ?? []), index])] }
        if (row) { sheet.rows += insert ? count : -count; sheet.heights = nextSizes } else { sheet.columns += insert ? count : -count; sheet.widths = nextSizes } sheet.positional = true; sheet.state.set('freezeNeedsRefresh', index); break
      }
    }
    entries.push(item)
  })
  for (const sheet of sheets.values()) if (sheet.positional) group(entries, sheet.calls)
  return entries
}

/** Validate first; review creation never mutates a document or executes engine commands. */
export function buildAiReview(mode: AiReviewMode, snapshot: JSONContent | HwpAiDocument | IWorkbookData | MarkdownSnapshot, calls: ToolCall[]): ReviewEntry[] {
  if (!calls.length) return []
  if (mode === 'markdown') {
    const changes = markdownReview(snapshot as MarkdownSnapshot, calls)
    if (en()) for (const change of changes) {
      const { from, to } = change.anchorCall.arguments
      change.label = `Markdown characters ${Number(from) + 1}–${to}`
    }
    return changes
  }
  const all = mode === 'document' ? documentReview(snapshot as JSONContent, calls) : mode === 'hwp' ? hwpReview(snapshot as HwpAiDocument, calls) : spreadsheetReview(snapshot as IWorkbookData, calls)
  const byIndex = new Map(all.map(item => [item.index, item])), entries = all.filter(item => !(item.noOp ?? item.before === item.after)), retained = new Set(entries.map(item => item.index))
  // A no-op does not create a selectable change, but its meaningful prerequisites remain necessary.
  for (const item of entries) {
    const pending = [...item.dependsOn], visited = new Set<number>(), dependencies = new Set<number>()
    while (pending.length) { const index = pending.pop()!; if (visited.has(index) || index === item.index) continue; visited.add(index); if (retained.has(index)) dependencies.add(index); else pending.push(...(byIndex.get(index)?.dependsOn ?? [])) }
    item.dependsOn = [...dependencies].sort((a, b) => a - b)
  }
  if (mode === 'document') {
    const context: DocumentReviewContext = { mode, snapshot: clone(snapshot as JSONContent), calls: clone(calls) }
    for (const item of entries) documentContexts.set(item, context)
  }
  return entries
}

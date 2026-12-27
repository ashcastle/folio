import { Extension, Mark, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Mark as PMMark, type Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from '@tiptap/pm/transform'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { OOXML_NS, parseFragment } from './ooxml-preservation'

export const REVIEW_SKIP = 'estimate-review-skip'
const INSERT = 'reviewInsertion', DELETE = 'reviewDeletion', COMMENT = 'reviewComment'
const revisionNames = new Set([INSERT, DELETE])
const key = new PluginKey<TrackingState>('estimateReview')
type TrackingState = { enabled: boolean; author: string }
type Span = { from: number; to: number; mark: PMMark; text: string }
export interface ReviewComment { id: string; author: string; date: string; initials: string; text: string; resolved: boolean; from: number; to: number; anchorText: string }
export interface ReviewRevision { id: string; type: 'insertion' | 'deletion'; author: string; date: string; text: string; from: number; to: number }
const warnings = new WeakMap<Editor, string>()
const warningHandlers = new WeakMap<Editor, (message: string) => void>()
const string = (value: unknown) => typeof value === 'string' ? value : ''
type ReservedIds = { comments: Set<string>; revisions: Set<string> }
const reservedXmlIds = new WeakMap<PMNode, ReservedIds>()
const commentElements = new Set(['comment', 'commentRangeStart', 'commentRangeEnd', 'commentReference'])
const revisionElements = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd', 'rPrChange', 'pPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'sectPrChange'])

function reservedIds(node: PMNode): ReservedIds {
  const cached = reservedXmlIds.get(node)
  if (cached) return cached
  const ids: ReservedIds = { comments: new Set(), revisions: new Set() }
  function readXml(value: unknown) {
    if (typeof value !== 'string' || !value) return
    try {
      const root = parseFragment(value)
      for (const el of Array.from(root.getElementsByTagNameNS(OOXML_NS.w, '*'))) {
        const id = el.getAttributeNS(OOXML_NS.w, 'id')
        if (id === null) continue
        if (commentElements.has(el.localName)) ids.comments.add(id)
        if (revisionElements.has(el.localName)) ids.revisions.add(id)
      }
    } catch { /* Invalid opaque XML is rejected by the DOCX serializer. */ }
  }
  function readAttrs(attrs: Record<string, unknown>) {
    for (const [name, value] of Object.entries(attrs)) if (name === 'xml' || name === 'rawXml' || name.startsWith('ooxml')) readXml(value)
  }
  readAttrs(node.attrs)
  // Header/footer overrides share the Word annotation ID namespace and survive draft recovery.
  function readPart(value: unknown) {
    if (!value || typeof value !== 'object') return
    const item = value as { type?: string; attrs?: Record<string, unknown>; marks?: unknown[]; content?: unknown[] }
    if (item.attrs) {
      readAttrs(item.attrs)
      if (item.attrs.id !== undefined) {
        if (item.type === COMMENT) ids.comments.add(String(item.attrs.id))
        if (revisionNames.has(item.type ?? '')) ids.revisions.add(String(item.attrs.id))
      }
    }
    for (const child of [...(item.content ?? []), ...(item.marks ?? [])]) readPart(child)
  }
  if (Array.isArray(node.attrs.parts)) for (const part of node.attrs.parts) readPart(part?.content)
  reservedXmlIds.set(node, ids)
  return ids
}

function reviewAttributes(comment = false) {
  return Object.fromEntries(Object.entries({ id: '', author: '', date: '', ...(comment ? { initials: '', text: '', resolved: false, originalXml: null } : {}) }).map(([name, value]) => [name, { default: value, rendered: false }]))
}
function revisionMark(name: string, tag: string, label: string, style: string) {
  return Mark.create({
    name, inclusive: false, clearable: false, excludes: `${INSERT} ${DELETE}`,
    addAttributes: () => reviewAttributes(),
    parseHTML: () => [{ tag: `${tag}[data-review-id]`, getAttrs: el => ({ id: (el as HTMLElement).dataset.reviewId ?? '', author: (el as HTMLElement).dataset.reviewAuthor ?? '', date: (el as HTMLElement).dataset.reviewDate ?? '' }) }],
    renderHTML: ({ mark }) => [tag, { 'data-review-id': mark.attrs.id, 'data-review-author': mark.attrs.author, 'data-review-date': mark.attrs.date, class: name, title: `${label} · ${mark.attrs.author || '작성자 없음'}`, style }, 0],
  })
}

const InsertionMark = revisionMark(INSERT, 'ins', '추가된 내용', 'text-decoration:underline;color:#176438;background:#e4f5e9')
const DeletionMark = revisionMark(DELETE, 'del', '삭제 제안', 'text-decoration:line-through;color:#a22c2c;background:#fde8e8')
const CommentMark = Mark.create({
  name: COMMENT, inclusive: false, clearable: false, excludes: '',
  addAttributes: () => reviewAttributes(true),
  parseHTML: () => [{ tag: 'span[data-comment-id]', getAttrs: el => { const d = (el as HTMLElement).dataset; return { id: d.commentId ?? '', author: d.commentAuthor ?? '', date: d.commentDate ?? '', initials: d.commentInitials ?? '', text: d.commentText ?? '', resolved: d.commentResolved === 'true' } } }],
  renderHTML: ({ mark }) => ['span', { 'data-comment-id': mark.attrs.id, 'data-comment-author': mark.attrs.author, 'data-comment-date': mark.attrs.date, 'data-comment-initials': mark.attrs.initials, 'data-comment-text': mark.attrs.text, 'data-comment-resolved': String(mark.attrs.resolved), class: COMMENT, title: `${mark.attrs.author || '메모'}: ${mark.attrs.text}`, style: 'background:#fff0ad;border-bottom:1px dotted #977118' }, 0],
})

function spans(doc: PMNode, names: Set<string>, id?: string): Span[] {
  const result: Span[] = []
  doc.descendants((node, pos) => {
    if (!node.isInline) return
    for (const mark of node.marks) if (names.has(mark.type.name) && (id === undefined || String(mark.attrs.id) === id)) {
      result.push({ from: pos, to: pos + node.nodeSize, mark, text: node.isText ? node.text! : node.type.name === 'hardBreak' ? '\n' : '￼' })
    }
  })
  return result
}
function nextId(doc: PMNode, names: Set<string>): string {
  const used = new Set(spans(doc, names).map(span => String(span.mark.attrs.id)))
  const reserve = (node: PMNode) => {
    const ids = reservedIds(node)
    for (const id of names.has(COMMENT) ? ids.comments : ids.revisions) used.add(id)
  }
  reserve(doc); doc.descendants(node => { reserve(node) })
  let id = 0
  for (const value of used) if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) < Number.MAX_SAFE_INTEGER - 1) id = Math.max(id, Number(value) + 1)
  while (used.has(String(id))) id++
  return String(id)
}
function commit(editor: Editor, transaction: Transaction): boolean {
  if (!transaction.docChanged) return false
  transaction.setMeta(REVIEW_SKIP, true)
  editor.view.dispatch(closeHistory(transaction))
  // A later keystroke must not become part of the review action's undo event.
  editor.view.dispatch(closeHistory(editor.state.tr))
  return true
}
function validText(value: string, max = 10000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error(`메모는 1~${max}자의 텍스트로 입력하세요.`)
}

export function listComments(editor: Editor): ReviewComment[] {
  const comments = new Map<string, ReviewComment>()
  for (const span of spans(editor.state.doc, new Set([COMMENT]))) {
    const attrs = span.mark.attrs, id = String(attrs.id), existing = comments.get(id)
    if (existing) { existing.to = Math.max(existing.to, span.to); existing.anchorText += span.text }
    else comments.set(id, { id, author: string(attrs.author), date: string(attrs.date), initials: string(attrs.initials), text: string(attrs.text), resolved: attrs.resolved === true, from: span.from, to: span.to, anchorText: span.text })
  }
  return [...comments.values()]
}

export function addComment(editor: Editor, options: { text: string; author?: string; initials?: string; from?: number; to?: number }): string {
  validText(options.text)
  const from = options.from ?? editor.state.selection.from, to = options.to ?? editor.state.selection.to
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > editor.state.doc.content.size || from >= to) throw new Error('메모를 달 텍스트나 개체를 먼저 선택하세요.')
  let inline = false
  editor.state.doc.nodesBetween(from, to, node => { if (node.isInline) inline = true })
  if (!inline) throw new Error('메모를 달 텍스트나 개체를 먼저 선택하세요.')
  const id = nextId(editor.state.doc, new Set([COMMENT]))
  const mark = editor.schema.marks[COMMENT]?.create({ id, author: options.author?.trim() || '사용자', date: new Date().toISOString(), initials: options.initials ?? '', text: options.text, resolved: false, originalXml: null })
  if (!mark) throw new Error('메모 확장이 준비되지 않았습니다.')
  commit(editor, editor.state.tr.addMark(from, to, mark))
  return id
}

export function updateComment(editor: Editor, id: string, update: string | { text?: string; resolved?: boolean }): boolean {
  const patch = typeof update === 'string' ? { text: update } : update
  if (patch.text !== undefined) validText(patch.text)
  const found = spans(editor.state.doc, new Set([COMMENT]), id), tr = editor.state.tr
  for (const span of found) {
    tr.removeMark(span.from, span.to, span.mark)
    tr.addMark(span.from, span.to, span.mark.type.create({ ...span.mark.attrs, ...patch, originalXml: null }))
  }
  return commit(editor, tr)
}
export function deleteComment(editor: Editor, id: string): boolean {
  const tr = editor.state.tr
  for (const span of spans(editor.state.doc, new Set([COMMENT]), id)) tr.removeMark(span.from, span.to, span.mark)
  return commit(editor, tr)
}

export function listRevisions(editor: Editor): ReviewRevision[] {
  const revisions = new Map<string, ReviewRevision>()
  for (const span of spans(editor.state.doc, revisionNames)) {
    const attrs = span.mark.attrs, id = String(attrs.id), type = span.mark.type.name === INSERT ? 'insertion' : 'deletion', key = `${type}:${id}`, existing = revisions.get(key)
    if (existing) { existing.to = Math.max(existing.to, span.to); existing.text += span.text }
    else revisions.set(key, { id, type, author: string(attrs.author), date: string(attrs.date), text: span.text, from: span.from, to: span.to })
  }
  return [...revisions.values()]
}
function decide(editor: Editor, id: string | undefined, accept: boolean): boolean {
  const tr = editor.state.tr
  for (const span of spans(editor.state.doc, revisionNames, id).sort((a, b) => b.from - a.from)) {
    if ((span.mark.type.name === DELETE) === accept) tr.delete(span.from, span.to)
    else tr.removeMark(span.from, span.to, span.mark)
  }
  return commit(editor, tr)
}
export const acceptRevision = (editor: Editor, id: string) => decide(editor, id, true)
export const rejectRevision = (editor: Editor, id: string) => decide(editor, id, false)
export const acceptAllRevisions = (editor: Editor) => decide(editor, undefined, true)
export const rejectAllRevisions = (editor: Editor) => decide(editor, undefined, false)

function ownInsertion(node: PMNode, author: string) { return node.marks.some(mark => mark.type.name === INSERT && mark.attrs.author === author) }
function validReplace(step: ReplaceStep, doc: PMNode, author: string): boolean {
  const from = doc.resolve(step.from), to = doc.resolve(step.to)
  if (from.parent !== to.parent || !from.parent.isTextblock || step.slice.openStart || step.slice.openEnd) return false
  let safe = true
  doc.nodesBetween(step.from, step.to, node => {
    if (node.isInline && (!node.isText || node.marks.some(mark => mark.type.name === DELETE || (mark.type.name === INSERT && mark.attrs.author !== author)))) safe = false
  })
  step.slice.content.forEach(node => { if (!node.isText || node.marks.some(mark => mark.type.name === DELETE || (mark.type.name === INSERT && mark.attrs.author !== author))) safe = false })
  return safe
}
function insertionMetadata(state: EditorState, step: ReplaceStep, author: string) {
  const pos = state.doc.resolve(step.from), candidates = [...(pos.nodeBefore?.marks ?? []), ...(pos.nodeAfter?.marks ?? [])]
  const recent = candidates.find(mark => mark.type.name === INSERT && mark.attrs.author === author && Date.now() - Date.parse(mark.attrs.date) < 30000)
  return recent ? { ...recent.attrs } : { id: nextId(state.doc, revisionNames), author, date: new Date().toISOString() }
}

const Tracking = Extension.create({
  name: 'reviewTracking',
  addProseMirrorPlugins() {
    const editor = this.editor
    return [new Plugin<TrackingState>({
      key,
      state: { init: () => ({ enabled: false, author: '사용자' }), apply: (tr, value) => tr.getMeta(key) ?? value },
      filterTransaction(tr, state) {
        const tracking = key.getState(state)
        if (!tracking?.enabled || !tr.docChanged || tr.getMeta(REVIEW_SKIP) || isHistoryTransaction(tr)) return true
        let replacements = 0, supported = true
        tr.steps.forEach((step, index) => {
          if (step instanceof ReplaceStep) { replacements++; if (!validReplace(step, tr.docs[index], tracking.author)) supported = false }
          else if (step instanceof RemoveMarkStep || step instanceof AddMarkStep) { if (revisionNames.has(step.mark.type.name) || step.mark.type.name === COMMENT) supported = false }
          else supported = false
        })
        if (supported && replacements <= 1) return true
        const message = '변경 추적은 한 문단 안의 텍스트 입력·삭제만 지원합니다. 표·문단·개체를 변경하거나 다른 변경 제안을 수정하려면 추적을 끄세요.'
        warnings.set(editor, message); warningHandlers.get(editor)?.(message)
        return false
      },
      appendTransaction(transactions, oldState, newState) {
        const tracking = key.getState(oldState)
        if (!tracking?.enabled) return null
        const changed = transactions.filter(tr => tr.docChanged && !tr.getMeta(REVIEW_SKIP) && !isHistoryTransaction(tr))
        if (changed.length !== 1) return null
        const source = changed[0], index = source.steps.findIndex(step => step instanceof ReplaceStep)
        if (index < 0) return null
        const step = source.steps[index] as ReplaceStep
        if (!validReplace(step, source.docs[index], tracking.author)) return null
        const tr = newState.tr.setMeta(REVIEW_SKIP, true)
        const metadata = insertionMetadata(oldState, step, tracking.author)
        if (step.slice.size) tr.addMark(step.from, step.from + step.slice.size, newState.schema.marks[INSERT].create(metadata))
        const removed: PMNode[] = []
        source.docs[index].slice(step.from, step.to).content.forEach(node => { if (!ownInsertion(node, tracking.author)) removed.push(node) })
        if (removed.length) {
          // Insertion and deletion are distinct Word revisions, with distinct IDs.
          const deletion = newState.schema.marks[DELETE].create({ ...metadata, id: nextId(tr.doc, revisionNames) })
          const content = Fragment.fromArray(removed.map(node => node.mark(deletion.addToSet(node.marks))))
          tr.replace(step.from, step.from, new Slice(content, 0, 0))
        }
        return tr.docChanged ? tr : null
      },
    })]
  },
})

export const ReviewExtensions = [InsertionMark, DeletionMark, CommentMark, Tracking]

/** Disable tracking before document replacement/import; programmatic review helpers bypass it. */
export function setTracking(editor: Editor, enabled: boolean, author = '사용자', onBlocked?: (message: string) => void): void {
  if (onBlocked) warningHandlers.set(editor, onBlocked)
  warnings.delete(editor)
  editor.view.dispatch(closeHistory(editor.state.tr.setMeta(key, { enabled, author: author.trim() || '사용자' })))
}
export const isTracking = (editor: Editor): boolean => key.getState(editor.state)?.enabled ?? false
export const getReviewWarning = (editor: Editor): string | undefined => warnings.get(editor)

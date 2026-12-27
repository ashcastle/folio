import type { JSONContent } from '@tiptap/core'
import type { PageSettings } from './section-layout'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const XML = 'http://www.w3.org/XML/1998/namespace'
type Baseline = { content: JSONContent; page: PageSettings }
const originals = new WeakMap<Uint8Array, Baseline>()

/**
 * Record the editor's normalized schema at import, before any edits. Bind it to
 * the original package, not to a filename (which can be reused or changed).
 * Failed saves, subsequent edits and undo continue to use the same baseline.
 */
export function rememberDocxLayout(source: Uint8Array, content: JSONContent, page: PageSettings) {
  originals.set(source, { content: structuredClone(content), page: { ...page } })
}

type TextEdit = { before: string; after: string }

function compareNodes(before: JSONContent, after: JSONContent, runs: TextEdit[]): boolean {
  if (before.type !== after.type || before.content?.length !== after.content?.length) return false
  // Only text leaves may change. This includes a comparison of marks, images,
  // table/cell geometry, revision metadata and section/header overrides.
  if ((before.attrs !== after.attrs && JSON.stringify(before.attrs) !== JSON.stringify(after.attrs))
    || (before.marks !== after.marks && JSON.stringify(before.marks) !== JSON.stringify(after.marks))) return false
  if (before.type !== 'text' && before.text !== after.text) return false
  if (before.type === 'text') {
    if (!before.text || !after.text || /[\u0000-\u001f]/.test(after.text)) return false
    runs.push({ before: before.text, after: after.text })
  }
  return (before.content ?? []).every((child, index) => compareNodes(child, after.content![index], runs))
}

type Patch = { element: Element; text: string }

function adjacent(left: Element, right: Element) {
  const first=left.parentElement!, last=right.parentElement!
  if(first===last)return left.nextElementSibling===right
  if(first.nextElementSibling!==last || left.nextElementSibling || first.parentElement!==last.parentElement)return false
  // A bookmark, break, drawing or field between runs is a hard boundary.
  const properties=last.firstElementChild
  const hasStyle=properties?.namespaceURI===W && properties.localName==='rPr'
  if((hasStyle?properties.nextElementSibling:properties)!==right)return false
  const initial=first.firstElementChild
  return hasStyle ? properties.isEqualNode(initial) : initial?.localName!=='rPr'
}

// Word processors often split a paragraph by script (Korean, punctuation,
// Latin text). ProseMirror coalesces neighbouring text with identical marks.
// Validate the exact source sequence, including all unedited text. Never
// consume across a paragraph, a hyperlink boundary or a different run style.
function planPatches(source: Element[], runs: TextEdit[]): Patch[] | undefined {
  const changes: Patch[]=[]
  let cursor=0
  for(const {before,after} of runs){
    let length=0
    const start=cursor
    while(length<before.length){
      const el=source[cursor]
      if(!el || el.childElementCount || !el.textContent || !before.startsWith(el.textContent,length))return
      const run=el.parentElement
      if(run?.namespaceURI!==W || run.localName!=='r' || run.parentElement?.namespaceURI!==W ||
        !['p','hyperlink'].includes(run.parentElement.localName))return
      if(cursor>start && !adjacent(source[cursor-1],el))return
      length+=el.textContent.length
      cursor++
    }
    if(before===after)continue
    if(cursor===start+1){changes.push({element:source[start],text:after});continue}
    // Keep every unmodified leading/trailing run in place. Collapse only the
    // changed range into the first affected run, whose formatting is identical.
    let left=start, right=cursor-1, from=0, to=after.length
    while(left<right && after.startsWith(source[left].textContent!,from)){
      from+=source[left++].textContent!.length
    }
    while(right>left){
      const suffix=source[right].textContent!
      if(to-suffix.length<from || !after.endsWith(suffix,to))break
      to-=suffix.length
      right--
    }
    for(let i=left;i<=right;i++)changes.push({element:source[i],text:i===left?after.slice(from,to):''})
  }
  return cursor===source.length?changes:undefined
}

/**
 * Keep Word's exact table style cascade, paragraph defaults and object anchors
 * when all editable text leaves match consecutive ordinary source runs.
 * Never guess a location by searching for text. Validate the entire mapping
 * before mutating the package. All other edits go through the full writer.
 */
export function patchDocxText(
  document: XMLDocument, source: Uint8Array, content: JSONContent, page?: PageSettings,
): 'unchanged' | 'patched' | false {
  const original = originals.get(source)
  if (!original || !page || JSON.stringify(page) !== JSON.stringify(original.page)) return false
  const runs: TextEdit[] = []
  if (!compareNodes(original.content, content, runs)) return false
  if (!runs.some(r => r.before !== r.after)) return 'unchanged'
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  if (!body) return false
  // These can carry text that is intentionally absent from the editor, or a
  // cached field result with an independent source of truth.
  if (['fldChar', 'fldSimple', 'instrText', 'sdt', 'del', 'ins', 'moveFrom', 'moveTo', 'txbxContent']
    .some(tag => body.getElementsByTagNameNS(W, tag).length)) return false
  const text = Array.from(body.getElementsByTagNameNS(W, 't')).filter(t => t.textContent)
  const edits=planPatches(text,runs)
  if (!edits) return false
  for (const {element:el,text:after} of edits) {
    if (after.trim() !== after) el.setAttributeNS(XML, 'xml:space', 'preserve')
    el.textContent = after
  }
  for (const name of ['proofErr', 'lastRenderedPageBreak']) {
    for (const node of Array.from(body.getElementsByTagNameNS(W, name))) node.remove()
  }
  return 'patched'
}

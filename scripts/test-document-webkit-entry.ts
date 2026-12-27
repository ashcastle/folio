import { Editor, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { closeHistory } from '@tiptap/pm/history'
import { columnResizingPluginKey, CellSelection } from '@tiptap/pm/tables'
import { DocumentFormat, PageBreak, setDocumentContent } from '../src/extensions'
import { ObjectExtensions } from '../src/objects'
import { ReviewExtensions } from '../src/review'
import { EstimateTableView, TableLayout } from '../src/table-editing'
import { importDocx, exportDocx } from '../src/docx'
import { DEFAULT_PAGE, documentSections, writeSectionProperties, type PageSettings } from '../src/section-layout'
import { Pagination, flushPagination, setPaginationPage, setPaginationZoom, setPaginationParts, type PageLayout } from '../src/pagination'
import { prepareDocxPrint } from '../src/document-view'
import { readDocumentPartCatalog } from '../src/document-parts'
import { exportWithParts } from '../src/advanced-ui'
import {numberingFixture} from '../src/numbering-fixture'
import {emptyParagraphFixture} from '../src/empty-paragraph-fixture'
import '../src/style.css'

const px = 96 / 25.4
const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const heading = (text: string): JSONContent => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] })
const xml = (page: PageSettings, type = 'nextPage') => writeSectionProperties('<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:type w:val="' + type + '"/></w:sectPr>', page)
const marker = (page: PageSettings): JSONContent => ({ type: 'sectionBreak', attrs: { xml: xml(page) } })
const portrait: PageSettings = { width: 140, height: 180, marginTop: 12, marginBottom: 15, marginLeft: 16, marginRight: 14 }
const landscape: PageSettings = { width: 210, height: 140, marginTop: 14, marginBottom: 16, marginLeft: 19, marginRight: 17 }
const boundaryPage: PageSettings = { width: 140, height: 100, marginTop: 10, marginBottom: 10, marginLeft: 10, marginRight: 10 }
const beforeBoundary: JSONContent = { ...paragraph('경계 앞의 문단'), attrs: { spacingAfter: ((boundaryPage.height - boundaryPage.marginTop - boundaryPage.marginBottom) * px + 8 - 17.6) * .75 } }
const cell = (text: string): JSONContent => ({ type: 'tableCell', attrs: { colwidth: [150] }, content: [paragraph(text)] })
const table: JSONContent = { type: 'table', attrs: { width: 450 }, content: Array.from({ length: 15 }, (_, row) => ({ type: 'tableRow', content: [cell('표 ' + row + ' 한글'), cell('두 번째 셀 ' + row), cell('Third ' + row)] })) }
const longText = Array.from({ length: 90 }, (_, index) => '긴 문단 ' + index + ' English words와 한글 글줄을 경계에서 자르지 않고 이어갑니다.').join(' ')
const nested: JSONContent = { type: 'doc', attrs: { sectionXml: xml(landscape) }, content: [
  heading('세로 구역의 제목'), { ...paragraph(longText), attrs: { indentLeft: 36 } },
  { type: 'bulletList', content: [
    { type: 'listItem', content: [paragraph('목록 안의 첫 구역 마지막 문단'), marker(portrait)] },
    { type: 'listItem', content: [paragraph('가로 구역 첫 목록 문단: 새로운 용지 너비를 사용합니다.')] },
  ] }, heading('표 앞의 짧은 제목'), table, paragraph('문서의 마지막 문단'),
] }
type Snapshot = { name: string; pages: PageLayout['pages']; lines: { top: number; bottom: number; left: number; right: number; bodyLeft:number;bodyRight:number;text: string; page: number; font: string; lineHeight: string; blockTop: number; metricOverhang: number }[]; badLines: unknown[]; papers: { width: number; height: number; top: number }[]; tables: unknown[]; parts: {page: number;kind: string;path?: string;text: string;top: number;bottom: number}[]; totalHeight: number; documentSize: number; scale: number }
function differences(before: unknown, after: unknown, path = ''): unknown[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return [{ path, before, after }]
  const old = before as Record<string, unknown>, next = after as Record<string, unknown>
  return [...new Set([...Object.keys(old), ...Object.keys(next)])].flatMap(key => differences(old[key], next[key], path + '/' + key)).slice(0, 20)
}

function snapshot(editor: Editor, layout: PageLayout, name: string, finalPage:PageSettings): Snapshot {
  const dom = editor.view.dom, root = dom.getBoundingClientRect(), scale = root.width / layout.width
  const sections = documentSections(editor.state.doc,finalPage)
  const lines: Snapshot['lines'] = [], walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT), range = document.createRange()
  while (walker.nextNode()) {
    const text = walker.currentNode as Text, parent = text.parentElement
    if (!text.textContent?.trim() || !parent || parent.closest('.pagination-spacer,.table-move-handle,.table-resize-handle,.table-row-resize-handles,[contenteditable="false"]')) continue
    range.selectNodeContents(text)
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue
      const computed = getComputedStyle(parent), block = parent.closest('p,h1,h2,h3,li') || parent
      // Retain negative-leading evidence, but page containment uses the unadjusted
      // Range box: accents can be clipped even when the CSS line box fits.
      const metricOverhang = Math.max(0, (rect.height / scale - (parseFloat(computed.lineHeight) || rect.height / scale)) / 2)
      const pos=editor.view.posAtDOM(parent,0),section=sections.find(section=>pos<=section.to)??sections.at(-1)!
      const line = { top: (rect.top - root.top) / scale, bottom: (rect.bottom - root.top) / scale, left: (rect.left - root.left) / scale, right: (rect.right - root.left) / scale, bodyLeft:section.page.marginLeft*px,bodyRight:(section.page.width-section.page.marginRight)*px,text: text.textContent!.slice(0, 80), page: -1, font: [computed.fontSize, computed.fontFamily, computed.fontWeight].join(' '), lineHeight: computed.lineHeight, blockTop: (block.getBoundingClientRect().top - root.top) / scale, metricOverhang }
      line.page = layout.pages.findIndex(page => line.top >= page.y + page.top - .1 && line.bottom <= page.y + page.height - page.bottom + .1)
      lines.push(line)
    }
  }
  // A continuous section can change horizontal margins within the same sheet.
  const badLines = lines.filter(line => line.page < 0 || line.left < line.bodyLeft - 2 || line.right > line.bodyRight + 2)
  const papers = Array.from(dom.parentElement!.querySelectorAll<HTMLElement>('.pagination-paper')).map(el => ({ width: parseFloat(el.style.width), height: parseFloat(el.style.height), top: parseFloat(el.style.top) }))
  const tables: unknown[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'table') return
    const nodeDOM = editor.view.nodeDOM(pos) as HTMLElement, wrapper = nodeDOM.matches('.tableWrapper') ? nodeDOM : nodeDOM.closest('.tableWrapper')
    const ancestors = []; let current: HTMLElement | null = nodeDOM
    for (let depth = 0; current && depth < 4; depth++, current = current.parentElement) { const box = current.getBoundingClientRect(); ancestors.push({ tag: current.tagName, class: current.className, left: (box.left - root.left) / scale, width: box.width / scale, style: current.getAttribute('style'), computedLeft: getComputedStyle(current).marginLeft }) }
    tables.push({ pos, nodeDOM: nodeDOM.tagName, nodeClass: nodeDOM.className, wrapper: wrapper?.outerHTML.slice(0, 1200), ancestors })
  })
  const parts = Array.from(dom.parentElement!.querySelectorAll<HTMLElement>('.pagination-header,.pagination-footer')).map(el => {
    const bounds = el.getBoundingClientRect(), page = Number(el.dataset.page) - 1, physical = layout.pages[page]
    return { page: page + 1, kind: el.className, path: el.dataset.partPath, text: el.textContent ?? '', top: (bounds.top - root.top) / scale - physical.y, bottom: (bounds.bottom - root.top) / scale - physical.y }
  })
  return { name, pages: structuredClone(layout.pages), lines, badLines, papers, tables, parts, totalHeight: layout.totalHeight, documentSize: editor.state.doc.content.size, scale }
}

async function inspectPrintParts(html: string) {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:absolute;left:0;top:0;width:1500px;height:1200px;visibility:hidden'
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Print part frame timed out')), 10000)
      frame.onload = () => { clearTimeout(timer); resolve() }
      frame.srcdoc = html; document.body.append(frame)
    })
    const doc = frame.contentDocument!
    await doc.fonts.ready
    return Array.from(doc.querySelectorAll<HTMLElement>('.officer-print-page')).flatMap((paper, index) => {
      const bounds = paper.getBoundingClientRect()
      return Array.from(paper.querySelectorAll<HTMLElement>('.document-header,.document-footer')).flatMap(part => {
        const walker = doc.createTreeWalker(part, NodeFilter.SHOW_TEXT), range = doc.createRange(), lines = []
        let textIndex = 0
        while (walker.nextNode()) {
          const ordinal = textIndex++
          if (!walker.currentNode.textContent) continue
          range.selectNodeContents(walker.currentNode)
          for (const box of range.getClientRects()) if (box.width && box.height) lines.push({
            page: index + 1, kind: part.className, text: walker.currentNode.textContent, textIndex: ordinal,
            top: box.top - bounds.top, bottom: box.bottom - bounds.top, height: bounds.height,
            outside: box.top < bounds.top || box.bottom > bounds.bottom,
          })
        }
        return lines
      })
    })
  } finally { frame.remove() }
}

type ExpectedParts = {id: string;pageCount: number;sections: unknown[];pages: {bodyMarker: string;headerText: string|null;footerText: string|null;headerPath: string|null;footerPath: string|null;sectionIndex: number;pageNumber: number}[]}

function scriptPositions(root:HTMLElement) {
  const doc=root.ownerDocument,view=doc.defaultView!,walker=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT),range=doc.createRange()
  let base:Node|undefined
  while(walker.nextNode())if(walker.currentNode.textContent?.includes('기준 x')){base=walker.currentNode;break}
  if(!base)throw new Error('Missing baseline text for script geometry check')
  range.selectNodeContents(base);const baseline=range.getBoundingClientRect(),baseSize=parseFloat(view.getComputedStyle(base.parentElement!).fontSize)
  return Array.from(root.querySelectorAll<HTMLElement>('sup,sub')).map(element=>{
    range.selectNodeContents(element);const bounds=range.getBoundingClientRect(),style=view.getComputedStyle(element)
    return {tag:element.tagName.toLowerCase(),fontSize:parseFloat(style.fontSize),baseSize,topOffset:bounds.top-baseline.top,bottomOffset:bounds.bottom-baseline.bottom}
  })
}
function emptyParagraphs(editor:Editor){
  const result:{pos:number;fontSize:number;fontFamily:string;fontWeight:string;height:number}[]=[]
  editor.state.doc.descendants((node,pos)=>{
    if(!['paragraph','heading'].includes(node.type.name)||node.content.size)return
    const element=editor.view.nodeDOM(pos) as HTMLElement,style=getComputedStyle(element)
    result.push({pos,fontSize:parseFloat(style.fontSize),fontFamily:style.fontFamily,fontWeight:style.fontWeight,height:element.getBoundingClientRect().height})
  })
  return result
}
// Multiple paste rules used to queue deletion of the current selection even
// after a drop into a read-only header or a rejected drop (Tiptap #8421).
async function dropBetweenSections() {
  const errors: string[] = [], checks: string[] = []
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;z-index:9999;left:8px;top:8px;width:580px;background:white'
  document.body.append(host)
  const section = (text: string, editable = true) => new Editor({
    element: host.appendChild(document.createElement('div')), extensions: [StarterKit, DocumentFormat],
    editable, content: { type:'doc', content:[paragraph(text)] },
  })
  const body = section('본문 보호'), preview = section('미리보기',false), header = section('머리말')
  try {
    const send = (editor: Editor, type: string, pos: number, dataTransfer: DataTransfer) => {
      const box = editor.view.coordsAtPos(pos)
      const ev = new DragEvent(type, { bubbles: true, cancelable:true, dataTransfer,
        clientX: box.left + 1, clientY: (box.top + box.bottom) / 2 })
      editor.view.dom.querySelector('p')!.dispatchEvent(ev)
    }
    for (const target of [preview,header]) {
      const transfer = new DataTransfer()
      body.commands.setTextSelection({from:1,to:3})
      send(body,'dragstart',2,transfer)
      if (!body.view.dragging) throw Error('dragstart did not create a slice')
      send(target,'drop',2,transfer)
      send(body,'dragend',2,transfer)
      body.commands.setTextSelection({from:4,to:6})
      await new Promise(resolve=>setTimeout(resolve,65))
      checks.push(`${target.isEditable?'header':'preview'}: ${body.getText()} → ${target.getText()}`)
      if (body.getText() !== '본문 보호') {
        errors.push('source changed on cross-section drop: '+body.getText())
        body.commands.setContent({type:'doc',content:[paragraph('본문 보호')]})
      }
      if (target === preview && target.getText() !== '미리보기') errors.push('preview changed')
      if (target === header && target.getText().split('본문').length !== 2) errors.push('header copy missing or duplicated')
    }
    const transfer = new DataTransfer()
    body.commands.setTextSelection({from:1,to:3})
    send(body,'dragstart',2,transfer)
    send(body,'drop',6,transfer)
    send(body,'dragend',2,transfer)
    checks.push('same section: '+body.getText())
    if (body.getText().trim() !== '보호본문') errors.push('same-section move failed: '+body.getText())
    if (!body.commands.undo() || body.getText() !== '본문 보호') errors.push('move undo failed')
    const text = new DataTransfer()
    text.setData('text/plain','**강조**')
    header.commands.setTextSelection(1)
    header.view.dom.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:text}))
    if (header.view.dom.querySelector('strong')?.textContent !== '강조') errors.push('paste rules stopped working')
  } finally {
    for (const editor of [body,preview,header]) editor.destroy()
    host.remove()
  }
  return {name:'word-section-drop',errors,checks,snapshots:[]}
}

export async function run(input: { reference: number[]; css: string; partFixtures?: {source: number[];expected: ExpectedParts}[] }) {
  const style = document.createElement('style'); style.textContent = input.css + '\nbody{overflow:auto}.canvas{padding:0;height:1200px;overflow:auto}.document-wrap{margin:0}'; document.head.append(style)
  const reference = await importDocx(new Uint8Array(input.reference))
  const controlHeading = structuredClone(reference.content.content![0])
  const addAccents = (node: JSONContent): boolean => {
    if (node.type === 'text') { node.text = 'ÅÉ ' + node.text; return true }
    return node.content?.some(addAccents) ?? false
  }
  addAccents(controlHeading)
  const tall = structuredClone(reference.content)
  tall.attrs = {...tall.attrs, parts: [
    {path:'word/header1.xml',content:{type:'doc',content:Array.from({length:6},()=>structuredClone(controlHeading))}},
    {path:'word/footer1.xml',content:{type:'doc',content:Array.from({length:4},(_,index)=>paragraph('여러 줄 꼬리말 '+index))}},
  ]}
  const scriptRun=(text:string,position?:string):JSONContent=>({type:'text',text,marks:[{type:'textStyle',attrs:{fontFamily:'Arial',fontSize:'16pt'}},...(position?[{type:position}]:[])]})
  const scripts=await importDocx(await exportDocx({type:'doc',content:[{type:'paragraph',content:[scriptRun('기준 x'),scriptRun('2','superscript'),scriptRun(' + H'),scriptRun('2','subscript'),scriptRun('O')]}]}))
  const numbering=await importDocx(await numberingFixture())
  const emptyLines=await importDocx(await emptyParagraphFixture())
  const cases: {name: string;content: JSONContent;page: PageSettings;source?: Uint8Array;expectedSections: number;expectedParts?: ExpectedParts}[] = [
    { name:'table-mouse', content:{type:'doc',content:[paragraph('편집 전'),{type:'table',attrs:{width:300},content:[
      {type:'tableRow',content:[{type:'tableCell',attrs:{colwidth:[150,150],colspan:2},content:[paragraph('합계')]}]},
      {type:'tableRow',content:[cell('구분'),cell('금액')]},
    ]}, paragraph('표 다음')]},page:DEFAULT_PAGE,expectedSections:1 },
    { name: 'empty-paragraphs', content:emptyLines.content,page:emptyLines.page,source:emptyLines.source,expectedSections:1 },
    { name: 'script-position', content:scripts.content,page:scripts.page,source:scripts.source,expectedSections:1 },
    { name: 'numbering', content:numbering.content,page:numbering.page,source:numbering.source,expectedSections:1 },
    { name: 'typography-defaults', content:{type:'doc',content:[paragraph('새 문서의 본문'),...[1,2,3,4,5,6].map(level=>({type:'heading',attrs:{level},content:[{type:'text',text:`제목 ${level}`}]})),paragraph('마지막 본문')]},page:DEFAULT_PAGE,expectedSections:1 },
    { name: 'reference', content: reference.content, page: reference.page, source: reference.source, expectedSections: 2 },
    { name: 'tall-stories', content: tall, page: reference.page, source: reference.source, expectedSections: 2 },
    { name: 'heading-control', content: { type: 'doc', content: [controlHeading] } as JSONContent, page: DEFAULT_PAGE, source: undefined, expectedSections: 1 },
    { name: 'nested-long-table', content: nested, page: landscape, source: undefined, expectedSections: 2 },
    { name: 'boundary-marker', content: { type: 'doc', attrs: { sectionXml: xml(landscape) }, content: [beforeBoundary, marker(boundaryPage), paragraph('구역 경계 뒤의 짧은 문단')] } as JSONContent, page: landscape, source: undefined, expectedSections: 2 },
    { name: 'boundary-page-break', content: { type: 'doc', content: [beforeBoundary, { type: 'pageBreak' }, paragraph('쪽 경계 뒤의 짧은 문단')] } as JSONContent, page: boundaryPage, source: undefined, expectedSections: 1 },
    ...['continuous', 'evenPage', 'oddPage'].map(type => ({ name: 'transition-' + type, content: { type: 'doc', attrs: { sectionXml: xml(DEFAULT_PAGE, type) }, content: [paragraph('앞 구역'), marker(DEFAULT_PAGE), paragraph('뒤 구역')] } as JSONContent, page: DEFAULT_PAGE, source: undefined, expectedSections: 2 })),
  ]
  for (const fixture of input.partFixtures ?? []) {
    const imported = await importDocx(new Uint8Array(fixture.source))
    cases.push({ name: fixture.expected.id, content: imported.content, page: imported.page, source: imported.source, expectedSections: fixture.expected.sections.length, expectedParts: fixture.expected })
    if (fixture.expected.id === 'section-variants') {
      const first = imported.content.content!.find(node => node.type === 'sectionBreak')!
      const final = writeSectionProperties(imported.content.attrs!.sectionXml, DEFAULT_PAGE)
      const continuous = final.replace(/(<w:type\b[^>]*w:val=")[^"]+/, '$1continuous')
      cases.push({name:'continuous-stories',content:{type:'doc',attrs:{sectionXml:continuous},content:[paragraph('앞 구역'),structuredClone(first),paragraph('연속 구역 시작'),{type:'pageBreak'},paragraph('연속 구역 둘째 쪽')]},page:DEFAULT_PAGE,source:imported.source,expectedSections:2,
        expectedParts:{id:'continuous-stories',sections:[{},{}],pageCount:2,pages:[fixture.expected.pages[0],{...fixture.expected.pages[1],sectionIndex:1}]}})
      const odd = final.replace(/(<w:type\b[^>]*w:val=")[^"]+/, '$1oddPage')
      const giant = {type:'doc',content:Array.from({length:100},()=>structuredClone(controlHeading))}
      cases.push({name:'blank-unused-story',content:{type:'doc',attrs:{sectionXml:odd,parts:[{path:'word/header-s1-even.xml',content:giant}]},content:[paragraph('앞 구역'),structuredClone(first),paragraph('홀수 구역 시작')]},page:DEFAULT_PAGE,source:imported.source,expectedSections:2})
    }
  }
  const reports: { name: string; errors: string[]; snapshots: Snapshot[]; printPages?: number; checks: string[]; jsonChanges?: unknown[]; printParts?: Awaited<ReturnType<typeof inspectPrintParts>>; scripts?:{editor:ReturnType<typeof scriptPositions>;print:ReturnType<typeof scriptPositions>};numbering?:{editor:string[];print:string[]} }[] = []
  const artifacts: { name: string; html: string }[] = []
  reports.push(await dropBetweenSections())
  for (const test of cases) {
    const report: typeof reports[number] = { name: test.name, errors: [], snapshots: [], checks: [], jsonChanges: [] }; reports.push(report)
    document.body.innerHTML = '<div class="canvas"><div class="document-wrap"><div id="editor"></div></div></div>'
    const editor = new Editor({ element: document.querySelector<HTMLElement>('#editor')!, extensions: [
      Pagination, StarterKit.configure({ link: { openOnClick: false } }), TableKit.configure({ table: { resizable: true, allowTableNodeSelection: true, View: EstimateTableView } }),
      TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), PageBreak, DocumentFormat, ...ObjectExtensions, ...ReviewExtensions, TableLayout,
    ], content: '<p>Previous document</p>' })
    const partEditors: Editor[] = []
    try {
      // The installed app reuses its editor; constructor-only tests miss root
      // attributes dropped by Tiptap's ordinary setContent command.
      editor.commands.command(setDocumentContent(test.content))
      const storyBank = (source: Uint8Array | undefined, content: JSONContent) => readDocumentPartCatalog(source).then(catalog => {
        partEditors.splice(0).forEach(part => part.destroy())
        document.querySelector('.document-part-bank')?.remove()
        const bank = document.createElement('div'); bank.className = 'document-part-bank'; document.querySelector('.document-wrap')!.append(bank)
        const elements = new Map<string,HTMLElement>()
        const overrides = Object.fromEntries(((content.attrs?.parts ?? []) as {path:string;content:JSONContent}[]).map(part=>[part.path,part.content]))
        for (const part of catalog.parts) {
          const host = document.createElement('div'); host.className = 'document-part'; host.dataset.partPath = part.path; host.dataset.partKind = part.kind; bank.append(host)
          const preview = new Editor({ element: host, content: overrides[part.path]??part.content, editable: false, extensions: [StarterKit, TableKit, TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), DocumentFormat, ...ObjectExtensions, ...ReviewExtensions] })
          partEditors.push(preview); elements.set(part.path, preview.view.dom)
        }
        return {catalog,elements}
      })
      setPaginationParts(editor.view.dom, storyBank(test.source, test.content))
      // StarterKit's trailingNode initializes on the first transaction. Settle that
      // ordinary schema normalization before testing pagination/history neutrality.
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
      setPaginationPage(editor.view.dom, test.page)
      const before = JSON.stringify(editor.getJSON())
      const capture = async (name: string, checkExpected = true) => {
        const layout = await flushPagination(editor.view.dom)
        if (!layout) throw new Error('No pagination layout: ' + name)
        const result = snapshot(editor, layout, name, test.page); report.snapshots.push(result)
        if (result.badLines.length) report.errors.push(name + ': ' + result.badLines.length + ' glyph lines outside page body; first ' + JSON.stringify(result.badLines[0]))
        if (result.papers.length !== result.pages.length || result.papers.some((paper, index) => Math.abs(paper.width - result.pages[index].width) > .1 || Math.abs(paper.height - result.pages[index].height) > .1 || Math.abs(paper.top - result.pages[index].y) > .1)) report.errors.push(name + ': paper DOM geometry differs from page model')
        for (const part of result.parts) {
          const page = result.pages[part.page - 1]
          if (part.top < -.1 || part.bottom > page.height + .1 || (part.kind === 'pagination-header' ? part.bottom > page.top + .1 : part.top < page.height - page.bottom - .1)) report.errors.push(name + ': story overlaps body or paper edge')
        }
        if (checkExpected && test.expectedParts) {
          if (result.pages.length !== test.expectedParts.pageCount) report.errors.push(name + ': wrong physical page count')
          for (const [index, expected] of test.expectedParts.pages.entries()) {
            const page = result.pages[index]
            if (page?.sectionIndex !== expected.sectionIndex || page?.pageNumber !== expected.pageNumber) report.errors.push(name + ': wrong section/logical page number on page ' + (index + 1))
            for (const kind of ['header','footer'] as const) {
              const part = result.parts.find(part => part.page === index + 1 && part.kind === 'pagination-' + kind)
              if ((part?.text ?? null) !== expected[kind === 'header' ? 'headerText' : 'footerText'] || (part?.path ?? null) !== expected[kind === 'header' ? 'headerPath' : 'footerPath']) report.errors.push(name + ': wrong ' + kind + ' on page ' + (index + 1))
              if (part && (part.top < -.1 || part.bottom > page.height + .1 || (kind === 'header' ? part.bottom > page.top + .1 : part.top < page.height - page.bottom - .1))) report.errors.push(name + ': ' + kind + ' overlaps body or paper edge')
            }
          }
        }
        return result
      }
      const initial = await capture('initial')
      const initialEmpty=emptyParagraphs(editor)
      if(test.name==='empty-paragraphs'){
        const expected=[24,80/3,56/3,24]
        if(initialEmpty.length!==4||initialEmpty.some((line,index)=>Math.abs(line.fontSize-expected[index])>.01||Math.abs(line.height-expected[index])>1))report.errors.push('Empty paragraphs do not use their imported font size/line height: '+JSON.stringify(initialEmpty))
        report.checks.push('empty paragraph font and line-box geometry')
      }
      if (JSON.stringify(editor.getJSON()) !== before) { report.errors.push('Pagination modified document JSON'); report.jsonChanges = differences(JSON.parse(before), editor.getJSON()) }
      const sections = documentSections(editor.state.doc, test.page)
      if (sections.length !== test.expectedSections) report.errors.push('Section count differs')
      if (['reference','nested-long-table','boundary-marker'].includes(test.name) && !initial.pages.some(page => page.sectionIndex === 1 && page.page.width > page.page.height)) report.errors.push('Missing landscape physical page for second section')
      if (test.name === 'reference' && !(initial.pages[0].page.width < initial.pages[0].page.height)) report.errors.push('First reference page is not portrait')
      if (test.name === 'transition-continuous' && initial.pages.length !== 1) report.errors.push('Same-paper continuous section created a page break')
      if (test.name === 'transition-evenPage' && initial.pages.length !== 2) report.errors.push('Even section did not begin on physical page 2')
      if (test.name === 'transition-oddPage' && initial.pages.length !== 3) report.errors.push('Odd section did not begin on physical page 3')
      if (test.name.startsWith('boundary-') && initial.pages.length !== 2) report.errors.push('A marker just after the body end did not create exactly two pages')
      if (test.name === 'blank-unused-story' && (initial.pages.length !== 3 || !initial.pages[1].blank || initial.parts.some(part=>part.page===2))) report.errors.push('Unused story was rendered on an odd-page filler')
      if (test.name === 'tall-stories' && initial.pages[0].top <= initial.pages[0].page.marginTop*px) report.errors.push('Tall header did not reserve body space')
      const stable = await capture('repeat')
      if (JSON.stringify(stable.pages) !== JSON.stringify(initial.pages) || stable.lines.length !== initial.lines.length || stable.lines.some((line, index) => Math.abs(line.top - initial.lines[index].top) > 1 || Math.abs(line.left - initial.lines[index].left) > 1)) report.errors.push('Repeated layout changed pages or glyph coordinates')
      report.checks.push('section geometry', 'raw Range boundary containment (0.1px layout rounding only)', 'repeat stability', 'JSON unchanged')

      for (const ratio of [.5, 1.5]) {
        setPaginationZoom(editor.view.dom, ratio)
        const zoomed = await capture('zoom-' + ratio)
        if(test.name==='table-mouse'){
          const table=editor.view.dom.querySelector('table')!
          const left=table.rows[1].cells[0],right=table.rows[1].cells[1]
          left.scrollIntoView({block:'center'})
          const mouse=(target:EventTarget,type:string,x:number,y:number,buttons=0,button=0,ctrlKey=false)=>{
            target.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,buttons,button,ctrlKey,view:window}))
          }
          const width=()=>editor.state.doc.child(1).child(1).child(0).attrs.colwidth[0]
          for(const reason of ['right','control','missing','contextmenu','Escape','return','drag']){
            const r=left.getBoundingClientRect(),x=r.right-2,y=r.top+r.height/2
            mouse(left,'mousemove',x,y)
            const handle=columnResizingPluginKey.getState(editor.state)?.activeHandle
            if(handle===undefined||handle<0)throw Error('Missing column handle at '+ratio+' '+reason+' '+JSON.stringify([r.x,r.y,x,y]))
            mouse(left,'mousedown',x,y,reason==='right'?2:1,reason==='right'?2:0,reason==='control')
            const held=!!columnResizingPluginKey.getState(editor.state)?.dragging
            if(held!==(!['control','right'].includes(reason)))report.errors.push('Unexpected capture '+reason)
            mouse(window,'mousemove',x+30*ratio,y,1)
            if(reason==='missing')mouse(window,'mousemove',x+70*ratio,y,0)
            if(reason==='contextmenu')mouse(left,'contextmenu',x+30*ratio,y,2,2)
            if(reason==='Escape')document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
            mouse(window,'mouseup',reason==='return'?x:x+40*ratio,y,0,reason==='right'?2:0)
            if(reason==='drag'){
              if(width()!==190)report.errors.push('Column width at zoom '+ratio+' is '+width())
              const bytes=await exportDocx(editor.getJSON(),{page:test.page})
              const reopened=await importDocx(bytes)
              if(reopened.content.content![1].content![1].content![0].attrs?.colwidth[0]!==190)report.errors.push('Saved column width at '+ratio)
              editor.commands.undo()
            }
            if(JSON.stringify(editor.getJSON())!==before||columnResizingPluginKey.getState(editor.state)?.dragging)report.errors.push(reason+' changed table at zoom '+ratio)
          }
          const row=editor.view.dom.querySelector('table')!.rows[1]
          const from=row.cells[0], to=row.cells[1]
          const a=from.getBoundingClientRect(),b=to.getBoundingClientRect(),ax=a.x+a.width*.4,ay=a.y+a.height/2,bx=b.x+b.width*.4
          mouse(from,'mousemove',ax,ay)
          mouse(from,'mousedown',ax,ay,1)
          mouse(to,'mousemove',bx,ay,0)
          if(editor.state.selection instanceof CellSelection)report.errors.push('Button-free hover extended a cell selection at zoom '+ratio)
          mouse(to,'mouseup',bx,ay)
          mouse(from,'mousedown',ax,ay,1)
          mouse(to,'mousemove',bx,ay,1)
          mouse(to,'mouseup',bx,ay)
          if(!(editor.state.selection instanceof CellSelection))report.errors.push('Real table range selection failed at zoom '+ratio+' '+JSON.stringify([!!left.isConnected,a.toJSON(),b.toJSON(),editor.state.selection.toJSON(),editor.view.posAtCoords({left:ax,top:ay}),editor.view.posAtCoords({left:bx,top:ay}),document.elementFromPoint(bx,ay)?.nodeName]))
          editor.commands.setTextSelection(1)
          report.checks.push('column handles, interrupted gestures, saved widths, range selection at '+ratio)
        }
        if (JSON.stringify(zoomed.pages) !== JSON.stringify(initial.pages) || zoomed.lines.length !== initial.lines.length || zoomed.lines.some((line, index) => Math.abs(line.top - initial.lines[index].top) > 1 || Math.abs(line.left - initial.lines[index].left) > 1)) report.errors.push('Zoom ' + ratio + ' changed physical pagination')
      }
      setPaginationZoom(editor.view.dom, 1)
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.commands.insertContentAt(1, '편집 ')
      await capture('edited')
      editor.commands.undo()
      const undone = await capture('undo')
      if (JSON.stringify(editor.getJSON()) !== before || JSON.stringify(undone.pages) !== JSON.stringify(initial.pages)) report.errors.push('Undo failed to restore source document and pagination')
      report.checks.push('zoom 50% and 150%', 'edit and undo')
      if(test.name==='empty-paragraphs'){
        for(const [index,fontSize] of ['18pt','20pt','14pt','18pt'].entries()){
          editor.commands.setTextSelection(initialEmpty[index].pos+1)
          if(editor.getAttributes('textStyle').fontSize!==fontSize)report.errors.push('Selecting blank paragraph lost '+fontSize+' typing style')
        }
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('Selecting a blank line changed the document')
        editor.commands.setTextSelection(initialEmpty[0].pos+1);editor.view.dispatch(closeHistory(editor.state.tr))
        editor.view.pasteText('빈 줄에 18pt 붙여넣기')
        const pasted=await capture('paste-into-styled-blank')
        if(!pasted.lines.find(line=>line.text==='빈 줄에 18pt 붙여넣기')?.font.startsWith('24px Georgia 700'))report.errors.push('Blank-line paste lost the imported font or bold style')
        editor.commands.undo();await capture('undo-blank-paste')
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('Blank-line paste undo did not restore original')
        editor.commands.setTextSelection(initialEmpty[1].pos+1);editor.view.dispatch(closeHistory(editor.state.tr));editor.commands.setFontSize('24pt')
        editor.commands.setTextSelection(initialEmpty[0].pos+1);editor.commands.setTextSelection(initialEmpty[1].pos+1)
        if(editor.getAttributes('textStyle').fontSize!=='24pt'||Math.abs(emptyParagraphs(editor)[1].fontSize-32)>.01)report.errors.push('New blank-line font was lost after cursor movement')
        editor.commands.undo();await capture('undo-blank-font')
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('Blank-line font undo did not restore original')
        report.checks.push('blank-line selection without document changes','blank-line font, paste, cursor movement and undo')
      }
      const listLabels=(root:HTMLElement)=>Array.from(root.querySelectorAll<HTMLElement>('[data-officer-number]')).map(el=>el.dataset.officerNumber!)
      const expectedNumbers=['III.','III.a)','III.b)','IV.','IV.a)','V.','I.']
      if(test.name==='numbering'){
        if(JSON.stringify(listLabels(editor.view.dom))!==JSON.stringify(expectedNumbers))report.errors.push('Original list labels differ')
        let position=0;editor.state.doc.descendants((node,pos)=>{if(node.type.name==='listItem'&&node.textContent.startsWith('첫 항목'))position=pos+node.nodeSize})
        editor.view.dispatch(closeHistory(editor.state.tr));editor.commands.insertContentAt(position,{type:'listItem',content:[paragraph('추가 항목')]})
        await capture('add-numbered-item')
        if(JSON.stringify(listLabels(editor.view.dom))!==JSON.stringify(['III.','III.a)','III.b)','IV.','V.','V.a)','VI.','I.']))report.errors.push('Continuation did not update after insertion')
        editor.commands.undo();await capture('undo-numbered-item')
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('Numbering labels changed document history')
        report.checks.push('continued and multilevel numbering after insert and undo')
        editor.state.doc.descendants((node,pos)=>{if(node.isText&&node.text==='첫 항목')position=pos+node.nodeSize})
        editor.commands.setTextSelection(position);editor.view.dispatch(closeHistory(editor.state.tr))
        editor.commands.splitListItem('listItem');await capture('split-list-item')
        if(editor.getAttributes('textStyle').fontSize!=='14pt')report.errors.push('Enter lost active typing style')
        editor.view.dispatch(closeHistory(editor.state.tr));editor.view.pasteText('붙여넣은 번호 항목')
        const pasted=await capture('paste-into-empty-item')
        if(!pasted.lines.find(line=>line.text==='붙여넣은 번호 항목')?.font.startsWith('18.666'))report.errors.push('Plain paste lost 14pt typing style')
        editor.commands.undo();editor.commands.undo();await capture('undo-list-paste')
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('List split/paste undo did not restore original')
        report.checks.push('14pt typing style through Enter, plain paste, pagination and undo')
      }

      if (test.name === 'page-fields-count') {
        editor.view.dispatch(closeHistory(editor.state.tr))
        editor.commands.insertContentAt(editor.state.doc.content.size,[{type:'pageBreak'},paragraph('Added page')])
        const added=await capture('add-page',false)
        if(added.pages.length!==13||added.parts.some(part=>part.text!==`PAGE ${part.page} / 13`))report.errors.push('Page fields did not update after adding page 13')
        editor.commands.undo();await capture('undo-added-page')
        if(JSON.stringify(editor.getJSON())!==before)report.errors.push('Page field refresh polluted undo history')
        report.checks.push('page count changes and undo without mutating fields')
      }

      if (test.name === 'reference' || test.name === 'nested-long-table') {
        editor.view.dispatch(closeHistory(editor.state.tr.setDocAttribute('sectionPage', { ...test.page, marginLeft: test.page.marginLeft + 5 })))
        const changed = await capture('section-edit')
        if (changed.pages.at(-1)!.page.marginLeft !== test.page.marginLeft + 5) report.errors.push('Final section override was not laid out')
        editor.commands.undo()
        const restored = await capture('section-undo')
        if (JSON.stringify(editor.getJSON()) !== before || JSON.stringify(restored.pages) !== JSON.stringify(initial.pages)) report.errors.push('Section geometry undo did not restore document and pages')
        report.checks.push('section geometry edit and undo')
      }

      const prepared = await prepareDocxPrint({ root: document.querySelector<HTMLElement>('.document-wrap')!, page: test.page, title: test.name, source: test.source })
      if(test.name==='script-position'||test.name==='numbering'){
        const frame=document.createElement('iframe');frame.style.cssText='position:absolute;left:0;top:0;width:1500px;height:1200px;visibility:hidden'
        try{
          await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('Script print frame timed out')),10000);frame.onload=()=>{clearTimeout(timeout);resolve()};frame.srcdoc=prepared.html;document.body.append(frame)})
          await frame.contentDocument!.fonts.ready
          if(test.name==='numbering'){
            report.numbering={editor:listLabels(editor.view.dom),print:listLabels(frame.contentDocument!.body)}
            for(const [view,root] of [['editor',editor.view.dom],['print',frame.contentDocument!.body]] as const){
              if(JSON.stringify(listLabels(root))!==JSON.stringify(expectedNumbers))report.errors.push(view+': printed list labels differ')
              const markers=Array.from(root.querySelectorAll('.officer-number-marker'))
              if(JSON.stringify(markers.map(item=>item.textContent))!==JSON.stringify(expectedNumbers))report.errors.push(view+': actual marker text differs')
              for(const item of markers){
                const style=root.ownerDocument.defaultView!.getComputedStyle(item),range=root.ownerDocument.createRange();range.selectNodeContents(item)
                const box=range.getBoundingClientRect(),paragraph=item.parentElement!.getBoundingClientRect()
                if(style.position!=='absolute'||style.whiteSpace!=='pre')report.errors.push(view+': custom list marker CSS was not applied')
                if(box.height>parseFloat(style.fontSize)*1.5||box.width<1||box.right>paragraph.left+1)report.errors.push(view+': marker glyphs wrap or overlap the editable paragraph')
              }
            }
            report.checks.push('list markers in editor and printed WebKit DOM')
          }else{
          report.scripts={editor:scriptPositions(editor.view.dom),print:scriptPositions(frame.contentDocument!.body)}
          for(const [view,metrics] of Object.entries(report.scripts)){
            if(metrics.length!==2||metrics.some(item=>item.fontSize>=item.baseSize*.8||item.fontSize<item.baseSize*.6|| (item.tag==='sup'?item.topOffset>=-1:item.bottomOffset<=1)))report.errors.push(view+': script size/baseline geometry differs')
          }
          report.checks.push('superscript/subscript glyph size and baseline in editor and print')
          }
        }finally{frame.remove()}
      }
      report.printPages = prepared.pageCount
      if (prepared.pageCount !== initial.pages.length) report.errors.push('Print preview page count differs from editor')
      report.printParts = await inspectPrintParts(prepared.html)
      if (report.printParts.some(line => line.outside)) report.errors.push('Printed header/footer glyphs extend outside the physical page')
      if (test.name === 'reference' && report.printParts.filter(line => line.kind === 'document-footer').length !== initial.pages.length) report.errors.push('Printed footer missing on a physical page')
      if (test.expectedParts) for (const [index, expected] of test.expectedParts.pages.entries()) for (const kind of ['header','footer'] as const) {
        // A wrapped text node may have several rectangles, but distinct fields
        // may legitimately have the same value (e.g. PAGE 12 / NUMPAGES 12).
        const text = [...new Map(report.printParts.filter(line => line.page === index + 1 && line.kind === 'document-' + kind).map(line => [line.textIndex,line.text])).values()].join('') || null
        if (text !== expected[kind === 'header' ? 'headerText' : 'footerText']) report.errors.push('Printed ' + kind + ' mismatch on page ' + (index + 1))
      }
      if (test.source) report.checks.push('printed header/footer glyph containment')
      artifacts.push({ name: test.name + '-print.html', html: prepared.html })
      const saved = await exportWithParts(editor.getJSON(), { source: test.source, page: test.page }), reopened = await importDocx(saved)
      if (documentSections(editor.schema.nodeFromJSON(reopened.content), reopened.page).length !== sections.length) report.errors.push('DOCX roundtrip lost a section')
      editor.commands.command(setDocumentContent(reopened.content))
      setPaginationParts(editor.view.dom, storyBank(saved, reopened.content))
      setPaginationPage(editor.view.dom, reopened.page)
      const roundtrip=await capture('reopen')
      if(test.name==='numbering'||test.name==='typography-defaults'||test.name==='empty-paragraphs'){
        if(roundtrip.lines.length!==initial.lines.length||roundtrip.lines.some((line,index)=>{
          const original=initial.lines[index]
          // DOCX stores a font family, not the editor's CSS fallback list.
          // Compare the primary face/size/weight plus actual glyph geometry.
          const primaryFont=(font:string)=>font.replace(/,.* (\d+)$/,' $1')
          return !original||line.text!==original.text||primaryFont(line.font)!==primaryFont(original.font)||Math.abs(parseFloat(line.lineHeight)-parseFloat(original.lineHeight))>1||['top','bottom','left','right'].some(key=>Math.abs(line[key as 'top']-original[key as 'top'])>1)
        }))report.errors.push('Save/reopen changed typography or paragraph positions')
        report.checks.push('save/reopen font size, font family, line height and paragraph geometry')
      }
      if(test.name==='empty-paragraphs'){
        const reopenedEmpty=emptyParagraphs(editor)
        if(reopenedEmpty.length!==initialEmpty.length||reopenedEmpty.some((line,index)=>Math.abs(line.height-initialEmpty[index].height)>1||Math.abs(line.fontSize-initialEmpty[index].fontSize)>.01||line.fontWeight!==initialEmpty[index].fontWeight))report.errors.push('Save/reopen changed empty paragraph layout')
        editor.commands.setTextSelection(reopenedEmpty[0].pos+1)
        if(editor.getAttributes('textStyle').fontSize!=='18pt')report.errors.push('Reopened blank paragraph lost its typing font')
        report.checks.push('save/reopen blank-line geometry and active typing font')
      }
      if(test.name==='numbering'&&JSON.stringify(listLabels(editor.view.dom))!==JSON.stringify(expectedNumbers))report.errors.push('Reopened list labels differ')
      report.checks.push('print page count', 'DOCX section roundtrip', 'reopened story selection')
    } catch (error) { report.errors.push(error instanceof Error ? error.message : String(error)) }
    finally { partEditors.forEach(part => part.destroy()); editor.destroy() }
  }
  return { engine: 'macOS WKWebView', date: new Date().toISOString(), cases: reports, artifacts }
}

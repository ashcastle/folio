import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState } from '@tiptap/pm/state'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import { Pagination, setPaginationPage, setPaginationZoom, flushPagination } from '../src/pagination'
import { PageBreak, DocumentFormat } from '../src/extensions'
import { ObjectExtensions } from '../src/objects'
import { EstimateTableView, TableLayout } from '../src/table-editing'
import { prepareDocxPrint } from '../src/document-view'
import { DEFAULT_PAGE, importDocx, exportDocx, type PageSettings } from '../src/docx'
import { AiReviewDecorations, showDocxReview, clearDocxReview } from '../src/ai-review-view'
import { buildAiReview } from '../src/ai-review-model'
import '../src/style.css'

const style = document.createElement('style')
style.textContent = 'body{display:block;overflow:auto;height:auto;padding:10px}#results{white-space:pre-wrap;max-height:260px;overflow:auto}.canvas{height:600px;overflow:auto;background:#808080}.document-wrap{zoom:1}.tiptap{white-space:pre-wrap}'
document.head.append(style)
const output = document.querySelector('#results')!
const editor = new Editor({ element: document.querySelector('#editor')!, extensions: [Pagination, AiReviewDecorations, StarterKit, TableKit.configure({ table: { resizable: true, View: EstimateTableView } }), TextStyleKit, PageBreak, DocumentFormat, ...ObjectExtensions, TableLayout], content: '<p></p>' })
let currentPage: PageSettings = DEFAULT_PAGE
setPaginationPage(editor.view.dom, currentPage)
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const sentence = '글을 수정하거나 표와 이미지를 넣으면 다음 페이지로 자동으로 넘어갑니다. '
const cell = (text: string, attrs = {}) => ({ type: 'tableCell', attrs, content: [p(text)] })
const row = (a: string, b: string) => ({ type: 'tableRow', content: [cell(a), cell(b)] })
const table = (rows: unknown[]) => ({ type: 'table', content: rows })
function audit(root: HTMLElement) {
  const bounds = root.getBoundingClientRect(), scale = bounds.width / (currentPage.width * 96 / 25.4), h = currentPage.height * 96 / 25.4, stride = h + 24, top = currentPage.marginTop * 96 / 25.4, bottom = currentPage.marginBottom * 96 / 25.4
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange(), bad: unknown[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode as Text
    if (text.parentElement?.closest('.pagination-spacer,.table-move-handle,.ai-inline-original,style')) continue
    range.selectNodeContents(text)
    for (const rect of range.getClientRects()) {
      if (!rect.height || !rect.width) continue
      const y = (rect.top - bounds.top) / scale, end = (rect.bottom - bounds.top) / scale, index = Math.floor(y / stride)
      if (y - index * stride < top - 1 || end - index * stride > h - bottom + 1) bad.push({ sample: text.textContent?.slice(0, 20), y: Math.round(y), end: Math.round(end), page: index + 1 })
    }
  }
  for (const image of root.querySelectorAll('img')) {
    const rect = image.getBoundingClientRect(), y = (rect.top - bounds.top) / scale, end = (rect.bottom - bounds.top) / scale, index = Math.floor(y / stride)
    if (y - index * stride < top - 1 || end - index * stride > h - bottom + 1) bad.push({ image: true, y, end })
  }
  return bad
}
const cases: [string, unknown[]][] = [
  ['paragraphs', Array.from({ length: 80 }, (_, i) => p(`${i + 1}. ${sentence}`))],
  ['long paragraph', [p(sentence.repeat(250))]],
  ['table rows', [table(Array.from({ length: 80 }, (_, i) => row(String(i), sentence)))]],
  ['tall table cell', [p(sentence.repeat(15)), table([row('before', sentence), row('tall', sentence.repeat(180)), row('after', sentence)])]],
  ['rowspan centered', [p(sentence.repeat(90)), table([{ type: 'tableRow', content: [cell('MERGED CENTER', { rowspan: 30, verticalAlign: 'middle' }), cell(sentence)] }, ...Array.from({ length: 29 }, () => ({ type: 'tableRow', content: [cell(sentence)] }))])]],
  ['explicit breaks', [p('first'), { type: 'pageBreak' }, p('second'), { type: 'pageBreak' }, { type: 'pageBreak' }, p('fourth')]],
  ['image overflow', [p(sentence.repeat(90)), { type: 'paragraph', content: [{ type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', width: 200, height: 1400 } }] }, p('after image')]],
  ['two tall cells', [table([{type:'tableRow',content:[cell(sentence.repeat(160)),cell(sentence.repeat(120),{verticalAlign:'middle'})]},row('end', 'LAST ROW')])]],
  ['rowspan long centered', [table([{type:'tableRow',content:[cell(sentence.repeat(90),{rowspan:4,verticalAlign:'middle'}),cell(sentence.repeat(30))]},...Array.from({length:3},()=>({type:'tableRow',content:[cell(sentence.repeat(30))]}))])]],
  ['lists', [{ type: 'bulletList', content: Array.from({ length: 40 }, (_, i) => ({ type: 'listItem', content: [p(`${i}. ${sentence.repeat(3)}`)] })) }]],
]

async function printDeltas() {
  const prepared=await prepareDocxPrint({root:document.querySelector('.document-wrap')!,page:currentPage})
  const frame=document.createElement('iframe');frame.style.cssText='width:900px;height:300px';document.body.append(frame)
  await new Promise<void>(resolve=>{frame.onload=()=>resolve();frame.srcdoc=prepared.html})
  await frame.contentDocument!.fonts.ready
  const liveRoot=editor.view.dom.getBoundingClientRect(),scale=liveRoot.width/(currentPage.width*96/25.4)
  const live=[...editor.view.dom.querySelectorAll('p,td,th,img')].filter(el=>!el.closest('.ai-inline-original,.ProseMirror-separator')).map(el=>{const r=el.getBoundingClientRect();return {top:(r.top-liveRoot.top)/scale,height:r.height/scale,width:r.width/scale}})
  const printed=frame.contentDocument!.querySelector('.tiptap')!,base=printed.getBoundingClientRect()
  const deltas=[...printed.querySelectorAll('p,td,th,img')].map((el,i)=>{const r=el.getBoundingClientRect();return Math.max(Math.abs(r.top-base.top-live[i].top),Math.abs(r.height-live[i].height),Math.abs(r.width-live[i].width))}).filter(delta=>delta>1)
  frame.remove();return deltas
}

async function run() {
  output.textContent = ''
  let failures = 0
  const template=await importDocx(new Uint8Array(await (await fetch('/template.docx')).arrayBuffer()))
  for (const [name, content] of [...cases, ['estimate template',template.content.content??[]]] as typeof cases) {
    const begin = performance.now()
    editor.commands.setContent({ type: 'doc', content } as any)
    const before = JSON.stringify(editor.getJSON())
    editor.commands.setTextSelection(2)
    const selection = editor.state.selection.from
    const layout = await flushPagination(editor.view.dom)
    const bad = audit(editor.view.dom)
    if (JSON.stringify(editor.getJSON()) !== before) bad.push('document changed during layout')
    if (editor.state.selection.from !== selection) bad.push('selection moved')
    if (name === 'explicit breaks' && layout?.count !== 4) bad.push(`expected 4 pages; got ${layout?.count}`)
    if(name==='table rows'){const roundtrip=await importDocx(await exportDocx(editor.getJSON(),{page:currentPage}));if(roundtrip.content.content?.some(n=>n.type==='pageBreak')||roundtrip.content.content?.[0].content?.length!==80)bad.push('pagination leaked into DOCX')}
    if (bad.length) failures++
    const deltas=await printDeltas();if(deltas.length){failures++;output.textContent+=`FAIL ${name} print: ${deltas.length} geometry differences, max ${Math.max(...deltas)}px\n`}
    output.textContent += `${bad.length ? 'FAIL' : 'PASS'} ${name}: ${layout?.count} pages, ${Math.round(performance.now() - begin)}ms ${JSON.stringify(bad.slice(0, 8))}\n`
  }
  for (const isTable of [false, true]) {
    editor.commands.setContent({type:'doc',content:isTable?[table([row('unchanged','before')])]:[p('before')]})
    const before = JSON.stringify(editor.getJSON())
    const entries = buildAiReview('document',editor.getJSON(),[{name:isTable?'set_table_cell':'update_paragraph',arguments:isTable?{id:'block_1',row:1,column:2,text:sentence.repeat(180)}:{id:'block_1',text:sentence.repeat(180)}}])
    showDocxReview(editor,entries,new Set([0]),0,{toggle:()=>{},focus:()=>{}},'result')
    const layout = await flushPagination(editor.view.dom)
    const bad = audit(editor.view.dom)
    if(before!==JSON.stringify(editor.getJSON()))bad.push('preview mutated document')
    if(bad.length)failures++
    output.textContent += `${bad.length?'FAIL':'PASS'} AI ${isTable?'table':'paragraph'} preview: ${layout?.count} pages ${JSON.stringify(bad.slice(0,8))}\n`
    clearDocxReview(editor)
  }
  const wrap = document.querySelector<HTMLElement>('.document-wrap')!
  const partHosts: HTMLElement[] = []
  for (const kind of ['header', 'footer']) {
    const host = document.createElement('div'); host.className = `document-${kind}`
    host.innerHTML = `<div class="tiptap"><p style="text-align:right">${kind.toUpperCase()} CHECK</p></div>`
    wrap.append(host); partHosts.push(host)
  }
  for (const [name, page] of [
    ['landscape', { ...DEFAULT_PAGE, width: 297, height: 210 }],
    ['custom margins', { ...DEFAULT_PAGE, marginTop: 32, marginBottom: 28, marginLeft: 38, marginRight: 15 }],
  ] as [string, PageSettings][]) {
    currentPage = page; setPaginationPage(editor.view.dom, page)
    editor.commands.setContent({type:'doc',content:[p(sentence.repeat(160)),table(Array.from({length:25},(_,i)=>row(String(i),sentence)))]})
    const layout = await flushPagination(editor.view.dom), bad = audit(editor.view.dom), deltas = await printDeltas()
    const prepared = await prepareDocxPrint({root:wrap,page})
    const frame = document.createElement('iframe'); document.body.append(frame)
    await new Promise<void>(resolve => {frame.onload=()=>resolve();frame.srcdoc=prepared.html})
    await frame.contentDocument!.fonts.ready
    const pages = frame.contentDocument!.querySelectorAll('.officer-print-page')
    for (let i=0;i<pages.length;i++) for(const kind of ['header','footer']) {
      const screen = wrap.querySelectorAll(`.pagination-${kind} p`)[i]?.getBoundingClientRect()
      const paper = wrap.querySelectorAll('.pagination-paper')[i].getBoundingClientRect()
      const printed = pages[i].querySelector(`.document-${kind} p`)?.getBoundingClientRect()
      const target = pages[i].getBoundingClientRect()
      if(!screen || !printed || Math.abs(screen.top-paper.top-printed.top+target.top)>1 || Math.abs(screen.width-printed.width)>1) bad.push(`${kind} geometry page ${i+1}`)
    }
    frame.remove()
    if(bad.length || deltas.length || pages.length!==layout?.count) failures++
    output.textContent += `${bad.length || deltas.length ? 'FAIL':'PASS'} ${name} + header/footer: ${layout?.count} pages ${JSON.stringify(bad.slice(0,8))}; ${deltas.length} print differences\n`
  }
  partHosts.forEach(host=>host.remove()); currentPage=DEFAULT_PAGE; setPaginationPage(editor.view.dom,currentPage)
  editor.commands.setContent({ type: 'doc', content: [p('PRINT PARITY'), ...Array.from({ length: 80 }, (_, i) => p(`${i}. ${sentence}`)), table(Array.from({ length: 10 }, (_, i) => row(String(i), sentence)))] })
  await flushPagination(editor.view.dom)
  const prepared = await prepareDocxPrint({ root: document.querySelector('.document-wrap')!, page: currentPage })
  const frame = document.createElement('iframe'); frame.style.cssText = 'width:900px;height:600px'; document.body.append(frame)
  await new Promise<void>(resolve => { frame.onload = () => resolve(); frame.srcdoc = prepared.html })
  await frame.contentDocument!.fonts.ready
  const live = [...editor.view.dom.querySelectorAll('p,td,th,img')].filter(el=>!el.classList.contains('ProseMirror-separator')).map(el => { const r = el.getBoundingClientRect(), base = editor.view.dom.getBoundingClientRect(); return { top: r.top - base.top, height: r.height, width: r.width } })
  const printed = frame.contentDocument!.querySelector('.tiptap')!, base = printed.getBoundingClientRect()
  const mismatch = [...printed.querySelectorAll('p,td,th,img')].map((el, i) => { const r = el.getBoundingClientRect(); return Math.max(Math.abs(r.top - base.top - live[i].top), Math.abs(r.height - live[i].height), Math.abs(r.width - live[i].width)) }).filter(delta => delta > 1)
  if (mismatch.length) failures++
  output.textContent += `${mismatch.length ? 'FAIL' : 'PASS'} print parity: ${prepared.pageCount} pages; ${mismatch.length} mismatches; max ${Math.max(0, ...mismatch)}px\n`
  const count=editor.view.dom.dataset.pageCount
  for(const zoom of [.5,.9,1.25,2]){setPaginationZoom(editor.view.dom,zoom);await flushPagination(editor.view.dom);const bad=audit(editor.view.dom),diff=await printDeltas();if(bad.length||diff.length||editor.view.dom.dataset.pageCount!==count){failures++;output.textContent+=`FAIL zoom ${zoom}: ${bad.length} clipped, ${diff.length} print differences\n`}else output.textContent+=`PASS zoom ${zoom}\n`}
  ;setPaginationZoom(editor.view.dom,1)
  const json = JSON.stringify(editor.getJSON())
  editor.view.updateState(EditorState.create({doc:editor.state.doc,schema:editor.schema,plugins:editor.state.plugins}))
  editor.commands.insertContent(' EDIT TEST ')
  await flushPagination(editor.view.dom)
  editor.commands.undo()
  await flushPagination(editor.view.dom)
  const undo = JSON.stringify(editor.getJSON()) === json
  if (!undo) failures++
  output.textContent += `${undo ? 'PASS' : 'FAIL'} undo after reflow\n${failures ? `${failures} CHECKS FAILED` : 'ALL CHECKS PASSED'}`
  document.body.dataset.result = failures ? 'failed' : 'passed'
}
document.querySelector('#run')!.addEventListener('click', () => { void run().catch(error => { output.textContent += `\nERROR ${error.stack}` }) })

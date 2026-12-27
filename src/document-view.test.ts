// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { DocumentFormat, PageBreak } from './extensions'
import { ObjectExtensions, createEquation, createShape } from './objects'
import { DEFAULT_PAGE, importDocx } from './docx'
import * as pagination from './pagination'
import { ZOOM_STEPS, clampZoom, stepZoom, documentViewAction, prepareDocxPrint, type DocumentViewKey } from './document-view'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })
const wrap = (body: string) => { const root = document.createElement('div'); root.className = 'document-wrap'; root.style.zoom = '2'; root.innerHTML = body; document.body.append(root); return root }
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')

describe('문서 확대 단축키', () => {
  it.each<[DocumentViewKey, string]>([
    [{ key: '=', code: 'Equal', metaKey: true }, 'zoom-in'],
    [{ key: '+', code: 'Equal', metaKey: true, shiftKey: true }, 'zoom-in'],
    [{ key: '+', code: 'NumpadAdd', ctrlKey: true }, 'zoom-in'],
    [{ key: 'Add', metaKey: true }, 'zoom-in'],
    [{ key: 'Unidentified', code: 'NumpadAdd', metaKey: true }, 'zoom-in'],
    [{ key: '-', code: 'Minus', metaKey: true }, 'zoom-out'],
    [{ key: '-', code: 'NumpadSubtract', ctrlKey: true }, 'zoom-out'],
    [{ key: 'Subtract', metaKey: true }, 'zoom-out'],
    [{ key: '0', code: 'Digit0', metaKey: true }, 'zoom-reset'],
    [{ key: 'Insert', code: 'Numpad0', ctrlKey: true }, 'zoom-reset'],
    [{ key: 'p', code: 'KeyP', metaKey: true }, 'print'],
    [{ key: 'P', code: 'KeyP', ctrlKey: true }, 'print'],
    [{ key: 'ㅔ', code: 'KeyP', metaKey: true }, 'print'],
  ])('%j → %s', (event, action) => expect(documentViewAction(event)).toBe(action))

  it.each<DocumentViewKey>([
    { key: '+' }, { key: '0' }, { key: 'p' }, { key: '=', metaKey: true, altKey: true },
    { key: '=', ctrlKey: true, isComposing: true }, { key: '=', metaKey: true, defaultPrevented: true },
    { key: 'P', metaKey: true, shiftKey: true }, { key: ')', code: 'Digit0', metaKey: true, shiftKey: true },
    { key: '_', code: 'Minus', metaKey: true, shiftKey: true }, { key: 's', metaKey: true },
  ])('다른 입력·조합·이미 처리된 키는 가로채지 않는다: %j', event => expect(documentViewAction(event)).toBeNull())

  it('25~200% 범위에서 메뉴와 동일한 단계를 오르내린다', () => {
    expect(ZOOM_STEPS[0]).toBe(0.25); expect(ZOOM_STEPS.at(-1)).toBe(2)
    for (let i = 1; i < ZOOM_STEPS.length; i++) {
      expect(stepZoom(ZOOM_STEPS[i - 1], 'in')).toBe(ZOOM_STEPS[i])
      expect(stepZoom(ZOOM_STEPS[i], 'out')).toBe(ZOOM_STEPS[i - 1])
    }
    expect(stepZoom(2, 'in')).toBe(2); expect(stepZoom(0.25, 'out')).toBe(0.25)
    expect(stepZoom(1.1, 'in')).toBe(1.25); expect(stepZoom(1.1, 'out')).toBe(1)
    expect(clampZoom(-5)).toBe(0.25); expect(clampZoom(99)).toBe(2)
    expect(clampZoom(NaN)).toBe(1); expect(clampZoom(Infinity)).toBe(1)
  })
})

describe('독립 DOCX 인쇄 준비', () => {
  it('구역별 크기와 누적 위치로 본문을 잘라 네이티브 출력에 같은 순서를 전달한다', async () => {
    const portrait={...DEFAULT_PAGE},landscape={...DEFAULT_PAGE,width:297,height:210,marginTop:12,marginBottom:18,marginLeft:30,marginRight:15},px=96/25.4
    const first={page:portrait,width:portrait.width*px,height:portrait.height*px,top:portrait.marginTop*px,bottom:portrait.marginBottom*px,y:0,sectionIndex:0}
    const second={page:landscape,width:landscape.width*px,height:landscape.height*px,top:landscape.marginTop*px,bottom:landscape.marginBottom*px,y:first.height+24,sectionIndex:1}
    vi.spyOn(pagination,'flushPagination').mockResolvedValue({page:portrait,width:second.width,height:first.height,top:first.top,bottom:first.bottom,gap:24,count:2,pages:[first,second],totalHeight:second.y+second.height})
    const root=wrap('<div class="tiptap"><p>현재 편집 본문</p></div>'),before=root.outerHTML
    const prepared=await prepareDocxPrint({root,page:landscape}),doc=parse(prepared.html),papers=Array.from(doc.querySelectorAll<HTMLElement>('.officer-print-page'))
    expect(prepared.page).toEqual(portrait)
    expect(prepared.pages).toEqual([{width:210,height:297},{width:297,height:210}])
    expect(papers).toHaveLength(2)
    // CSS serializes lengths to a limited number of significant digits.
    for (const [i, box] of [first,second].entries()) {
      expect(parseFloat(papers[i].style.width)).toBeCloseTo(box.width, 3)
      expect(parseFloat(papers[i].style.height)).toBeCloseTo(box.height, 3)
    }
    expect(parseFloat(papers[1].querySelector<HTMLElement>('.officer-print-flow')!.style.top)).toBeCloseTo(-second.y-second.top)
    expect(parseFloat(papers[1].querySelector<HTMLElement>('.officer-print-body')!.style.height)).toBeCloseTo(second.height-second.top-second.bottom)
    expect(prepared.html).toContain('@page officer-page-0{size:210mm 297mm;margin:0}')
    expect(prepared.html).toContain('@page officer-page-1{size:297mm 210mm;margin:0}')
    expect(root.outerHTML).toBe(before)
  })
  it('현재 본문·머리말·꼬리말과 병합·서식을 보존하고 편집UI와 확대율을 제외한다', async () => {
    const root = wrap(`<div class="document-header"><div class="tiptap"><p>머리말</p></div></div>
      <div id="editor"><div class="tiptap ProseMirror" contenteditable="true" style="width:210mm;padding:20mm;min-height:297mm">
      <p style="text-align:right;margin-left:12pt"><strong>현재 수정된 본문</strong><br class="ProseMirror-trailingBreak"></p>
      <div class="tableWrapper" style="float:right;margin-left:auto;width:fit-content"><button class="table-move-handle">이동</button><table style="width:300px"><colgroup><col style="width:150px"><col style="width:150px"></colgroup><tbody><tr style="height:30px"><td colspan="2" rowspan="2" style="background-color:#fee;border-bottom:2px solid red"><p>병합</p><div class="column-resize-handle"></div></td></tr></tbody></table></div>
      <div class="page-break">페이지 나누기</div></div></div>
      <div class="document-footer"><div class="tiptap"><p>꼬리말</p></div></div><button>앱 도구</button>`)
    const before = root.outerHTML, page = { ...DEFAULT_PAGE, width: 297, height: 210, marginTop: 15, marginLeft: 18 }
    const result = await prepareDocxPrint({ root, page, title: '현재 & <문서>' }), doc = parse(result.html)
    expect(root.outerHTML).toBe(before)
    expect(doc.title).toBe('현재 & <문서>')
    expect(doc.querySelector('main')!.textContent).toContain('현재 수정된 본문')
    expect(doc.querySelector('.document-header')!.textContent).toBe('머리말')
    expect(doc.querySelector('.document-footer')!.textContent).toBe('꼬리말')
    expect(doc.querySelector('td')!.getAttribute('rowspan')).toBe('2')
    expect((doc.querySelector('td') as HTMLElement).style.borderBottom).toBe('2px solid red')
    expect((doc.querySelector('table') as HTMLElement).style.width).toBe('300px')
    expect(doc.querySelector('button,[contenteditable],.column-resize-handle')).toBeNull()
    expect(doc.querySelector('br')).not.toBeNull()
    expect(doc.querySelector('style')!.textContent).toContain('@page{size:297mm 210mm;margin:15mm 20mm 20mm 18mm}')
    expect(doc.querySelector('style')!.textContent).toContain('zoom:1!important')
    expect(result.page).toEqual(page); expect(result.page).not.toBe(page); expect(result.warnings).toEqual([])
  })

  it('외부 리소스·스크립트·이벤트·CSS URL은 포함하지 않고 안전한 그림·수식은 유지한다', async () => {
    const root = wrap(`<div class="tiptap"><p onclick="alert(1)" style="color:red;background-image:url(https://invalid/track)">본문<a href="javascript:alert(1)">링크</a></p>
      <img src="https://invalid/track.png" alt="외부 그림"><img src="data:image/png;base64,AQID" onerror="alert(1)" width="30">
      <script>alert(1)</script><iframe src="https://invalid"></iframe><style>@import 'https://invalid';</style>
      <span class="ooxml-object"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="20" fill="#abc"/><text x="1" y="2">도형</text></svg></span>
      <math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mn>1</mn><mn>2</mn></mfrac></math></div>`)
    const result = await prepareDocxPrint({ root, page: DEFAULT_PAGE }), doc = parse(result.html)
    expect(result.html).not.toContain('https://invalid'); expect(result.html).not.toContain('alert(1)')
    expect(doc.querySelector('script,iframe,a[href],img[onerror]')).toBeNull()
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')).toContain("default-src 'none'")
    expect(doc.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AQID')
    expect(doc.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 10 20')
    expect(doc.querySelector('svg text')!.textContent).toBe('도형')
    expect(doc.querySelector('mfrac')!.children).toHaveLength(2)
    expect((doc.querySelector('p') as HTMLElement).style.color).toBe('red')
    expect(result.warnings).toEqual(['불러올 수 없는 이미지 또는 외부 이미지는 인쇄에서 제외했습니다.'])
  })

  it('현재 문서 blob 이미지를 data URL로 옮기며 외부 주소를 fetch하지 않는다', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ blob: async () => ({ type: 'image/png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) })
    vi.stubGlobal('fetch', fetchMock)
    const root = wrap('<div class="tiptap"><img src="blob:https://app.invalid/image" width="40"><img src="https://outside.invalid/track"></div>')
    const result = await prepareDocxPrint({ root, page: DEFAULT_PAGE })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('blob:https://app.invalid/image')
    expect(parse(result.html).querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AQID')
  })

  it('이미지를 준비하는 중 문서가 바뀌면 섞인 내용으로 인쇄하지 않는다', async () => {
    const root = wrap('<div class="document-header"><div class="tiptap"><img src="blob:https://app.invalid/current"></div></div><div id="editor"></div>')
    const editor = new Editor({ element: root.querySelector<HTMLElement>('#editor')!, content: '<p>원래 본문</p>', extensions: [StarterKit, pagination.Pagination] }); editors.push(editor)
    let complete!: (value: unknown) => void, started!: () => void
    const fetching = new Promise<void>(resolve => { started = resolve })
    vi.stubGlobal('fetch', vi.fn(() => { started(); return new Promise(resolve => { complete = resolve }) }))
    const printing = prepareDocxPrint({ root, page: DEFAULT_PAGE }).then(() => null, error => error)
    await fetching
    editor.commands.insertContentAt(1, '변경됨 ')
    complete({ blob: async () => ({ type: 'image/png', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }) })
    expect(await printing).toMatchObject({ message: '인쇄 준비 중 문서가 변경됐습니다. 다시 인쇄하세요.' })
  })

  it('원본 구역의 머리말·꼬리말 거리를 적용하고 복잡한 구역 인쇄의 제한을 알린다', async () => {
    const zip = new JSZip(), W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    zip.file('word/document.xml', `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:sectPr><w:headerReference w:type="first"/><w:pgMar w:header="720" w:footer="360"/></w:sectPr></w:body></w:document>`)
    const result = await prepareDocxPrint({ root: wrap('<div class="tiptap"><p>본문</p></div>'), page: DEFAULT_PAGE, source: await zip.generateAsync({ type: 'uint8array' }) })
    expect(result.html).toContain('.document-header{top:-7.3mm}.document-footer{bottom:-13.65mm}')
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings.join(' ')).toContain('다중 구역')
    expect(result.warnings.join(' ')).toContain('첫 페이지')
  })

  it('독립 제작 병합 표와 현재 편집기에서 생성한 도형·분수를 인쇄 DOM에 유지한다', async () => {
    const source = new Uint8Array(readFileSync('tests/fixtures/office-tables.docx')), imported = await importDocx(source)
    const root = wrap('<div id="editor"></div>')
    const editor = new Editor({ element: root.firstElementChild as HTMLElement, content: imported.content, extensions: [StarterKit, TableKit, TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), DocumentFormat, PageBreak, ...ObjectExtensions] })
    editors.push(editor)
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'paragraph', content: [createEquation('fraction', '1', '2'), createShape('rect', '승인', 120, 40, '#dae8f0')] })
    const result = await prepareDocxPrint({ root, page: imported.page, source }), doc = parse(result.html)
    expect(doc.querySelectorAll('table')).toHaveLength(2)
    expect(doc.querySelectorAll('td[rowspan],th[rowspan]').length).toBeGreaterThan(0)
    expect(doc.querySelector('main')!.textContent).toContain('병합 표 편집 시험')
    expect(doc.querySelector('mfrac')!.textContent).toBe('12')
    expect(doc.querySelector('svg text')!.textContent).toBe('승인')
    expect(result.warnings).toEqual([])
  })

  it('숨겨진 머리말은 제외하고 잘못된 용지·누락 본문은 인쇄하지 않는다', async () => {
    const root = wrap('<div class="document-header" hidden><div class="tiptap"><p>숨김</p></div></div><div class="tiptap"><p>본문</p></div>')
    expect((await prepareDocxPrint({ root, page: DEFAULT_PAGE })).html).not.toContain('숨김')
    await expect(prepareDocxPrint({ root, page: { ...DEFAULT_PAGE, width: NaN } })).rejects.toThrow('용지')
    await expect(prepareDocxPrint({ root, page: { ...DEFAULT_PAGE, marginLeft: 205 } })).rejects.toThrow('용지')
    await expect(prepareDocxPrint({ root: document.createElement('div'), page: DEFAULT_PAGE })).rejects.toThrow('본문')
  })
})

describe('bookmarks and cached Word charts',()=>{
  async function report(mode='Internal'){
    const zip=new JSZip()
    const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    const c='http://schemas.openxmlformats.org/drawingml/2006/chart'
    const r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const wp='http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
    zip.file('word/document.xml',`<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:wp="${wp}" xmlns:c="${c}"><w:body>
      <w:p><w:bookmarkStart w:id="4" w:name="report"/><w:r><w:t>보고서</w:t></w:r><w:bookmarkEnd w:id="4"/></w:p>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="1905000"/><wp:docPr id="1" name="Chart" descr="두 채널의 목표"/>
      <c:chart r:id="rId1"/></wp:inline></w:drawing></w:r></w:p><w:sectPr/></w:body></w:document>`)
    zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/chart" Target="charts/chart1.xml" TargetMode="${mode}"/></Relationships>`)
    zip.file('word/charts/chart1.xml',`<c:chartSpace xmlns:c="${c}"><c:chart><c:plotArea><c:barChart><c:ser>
      <c:tx><c:v>목표</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>가게</c:v></c:pt><c:pt idx="1"><c:v>납품</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numRef><c:f>Data!$A$1:$A$2</c:f><c:numCache><c:pt idx="0"><c:v>25</c:v></c:pt><c:pt idx="1"><c:v>42</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`)
    const source=await zip.generateAsync({type:'uint8array'}), imported=await importDocx(source)
    const root=wrap('<div></div>')
    const editor=new Editor({element:root.firstElementChild as HTMLElement,content:imported.content,extensions:[StarterKit,DocumentFormat,...ObjectExtensions]})
    editors.push(editor)
    return {root,source,editor,imported}
  }
  it('keeps marker XML invisible, renders cached data on screen and paper, and saves the actual chart',async()=>{
    const {root,source,editor,imported}=await report()
    expect(root.querySelectorAll('[data-object-kind^=bookmark][hidden]')).toHaveLength(2)
    expect(root.textContent).not.toContain('bookmark')
    const chart=root.querySelector('[data-object-kind=chart] svg')
    expect(chart?.getAttribute('width')).toBe('400')
    expect(chart?.getAttribute('aria-label')).toBe('두 채널의 목표')
    expect(chart?.textContent).toContain('가게')
    expect(chart?.textContent).toContain('납품')
    const print=await prepareDocxPrint({root,source,page:imported.page})
    expect(parse(print.html).querySelector('svg')?.textContent).toContain('납품')
    expect(print.html).not.toContain('bookmark')
    const {exportDocx}=await import('./docx')
    const out=await JSZip.loadAsync(await exportDocx(editor.getJSON(),{source,page:imported.page}))
    const main=await out.file('word/document.xml')!.async('string')
    expect(main).toContain('bookmarkStart')
    expect(main).toContain('bookmarkEnd')
    expect(main).toContain('c:chart')
    expect(main).not.toContain('<svg')
    expect(await out.file('word/charts/chart1.xml')!.async('string')).toEqual(await (await JSZip.loadAsync(source)).file('word/charts/chart1.xml')!.async('string'))
  })
  it('does not render external references or mount active content from a recovery preview',async()=>{
    const {root,editor}=await report('External')
    expect(root.querySelector('svg')).toBeNull()
    editor.commands.insertContent({type:'ooxmlInline',attrs:{kind:'chart',xml:'<r/>',preview:'<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.invalid/x"/></svg>'}})
    expect(root.querySelector('svg,image,script,[href]')).toBeNull()
  })
})


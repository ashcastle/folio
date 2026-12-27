// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { NodeSelection } from '@tiptap/pm/state'
import { CellSelection, TableMap, columnResizingPluginKey } from '@tiptap/pm/tables'
import { DocumentFormat } from './extensions'
import { EstimateTableView, TableLayout, setTableAlignment, setTableWidth, setTableWrap } from './table-editing'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren(); vi.restoreAllMocks() })
const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
const cell = (text: string, widths = [100]): JSONContent => ({ type: 'tableCell', attrs: { colwidth: widths, colspan: widths.length, ooxmlTcPr: '<w:tcPr/>' }, content: [paragraph(text)] })
const table = (): JSONContent => ({ type: 'table', attrs: { width: 300, ooxmlTblPr: '<w:tblPr/>' }, content: [
  { type: 'tableRow', attrs: { minHeight: '40px', ooxmlTrPr: '<w:trPr/>' }, content: [cell('병합', [100, 200])] },
  { type: 'tableRow', attrs: { minHeight: '60px' }, content: [cell('왼쪽', [100]), cell('오른쪽', [200])] },
] })

function create(input: JSONContent = { type: 'doc', content: [paragraph('앞'), table(), paragraph('뒤')] }) {
  const editor = new Editor({ element: document.body.appendChild(document.createElement('div')), extensions: [StarterKit, TableKit.configure({ table: { resizable: true, allowTableNodeSelection: true, View: EstimateTableView } }), DocumentFormat, TableLayout], content: input })
  editors.push(editor)
  editor.commands.setNodeSelection(3)
  return editor
}
function selected(editor: Editor) { return editor.state.doc.nodeAt(3)! }
function pointer(target: EventTarget, type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true, ...options })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  target.dispatchEvent(event)
}
function rect(x: number, y: number, width: number, height: number): DOMRect {
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }
}
/** jsdom has no layout engine. Model only the DOM measurements, while all events,
 * ProseMirror transactions, node views, history and native drag handlers run for real. */
async function layout(editor: Editor, scale = 1.5) {
  const wrapper = editor.view.dom.querySelector<HTMLElement>('.estimate-table-wrapper')!
  const dom = wrapper.querySelector('table')!, rows = Array.from(dom.tBodies[0].rows)
  const width = () => parseFloat(dom.style.width) || 300
  const heights = () => rows.map((row, index) => parseFloat(getComputedStyle(row).height) || [40, 60][index])
  Object.defineProperty(dom, 'offsetWidth', { configurable: true, get: width })
  dom.getBoundingClientRect = () => rect(100, 100, width() * scale, heights().reduce((a, b) => a + b, 0) * scale)
  wrapper.getBoundingClientRect = dom.getBoundingClientRect
  rows.forEach((row, index) => {
    Object.defineProperty(row, 'offsetHeight', { configurable: true, get: () => heights()[index] })
    row.getBoundingClientRect = () => rect(100, 100 + heights().slice(0, index).reduce((a, b) => a + b, 0) * scale, width() * scale, heights()[index] * scale)
  })
  window.dispatchEvent(new Event('resize'))
  await new Promise(resolve => requestAnimationFrame(resolve))
  return { wrapper, dom, rows }
}

describe('표 크기·배치 편집', () => {
  it('문서 열기의 편집 잠금 → 본문 교체 → 잠금 해제 후 표 손잡이를 즉시 다시 표시한다', async () => {
    const editor = create(), onUpdate = vi.fn()
    editor.on('update', onUpdate)
    editor.commands.setContent({ type: 'doc', content: [paragraph('')] }, { emitUpdate: false })
    editor.setEditable(false, false)
    editor.commands.setContent({ type: 'doc', content: [paragraph('앞'), table(), paragraph('새 문서')] }, { emitUpdate: false })
    const before = editor.getJSON(), { wrapper } = await layout(editor)
    const controls = Array.from(wrapper.querySelectorAll<HTMLElement>('.table-move-handle,.table-resize-handle,.table-row-resize-handles'))
    expect(controls).toHaveLength(3)
    expect(controls.every(control => control.hidden)).toBe(true)
    editor.setEditable(true, false)
    expect(controls.every(control => !control.hidden)).toBe(true)
    expect(wrapper.querySelector<HTMLElement>('.table-move-handle')!.tabIndex).toBe(0)
    expect(editor.getJSON()).toEqual(before)
    expect(onUpdate).not.toHaveBeenCalled()
    editor.setEditable(false, false)
    expect(controls.every(control => control.hidden)).toBe(true)
    expect(wrapper.querySelector<HTMLElement>('.table-move-handle')!.tabIndex).toBe(-1)
    editor.setEditable(true, false)
    const resize = wrapper.querySelector('.table-resize-handle')!
    pointer(resize, 'pointerdown', 550, 250)
    pointer(document, 'pointerup', 700, 325)
    expect(selected(editor).attrs.width).toBe(400)
  })

  it('표 너비를 병합 셀과 모든 행에 비례 반영하고 기존 서식 및 한 번의 Undo를 유지한다', () => {
    const editor = create(), before = editor.getJSON()
    expect(setTableWidth(editor, 450)).toBe(true)
    const resized = selected(editor)
    expect(resized.attrs.width).toBe(450)
    expect(resized.child(0).child(0).attrs.colwidth).toEqual([150, 300])
    expect(resized.child(1).child(0).attrs.colwidth).toEqual([150])
    expect(resized.child(1).child(1).attrs.colwidth).toEqual([300])
    expect(resized.attrs.ooxmlTblPr).toBe('<w:tblPr/>')
    expect(resized.child(0).attrs.ooxmlTrPr).toBe('<w:trPr/>')
    expect(resized.child(0).child(0).attrs.ooxmlTcPr).toBe('<w:tcPr/>')
    editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
    editor.commands.redo()
    expect(selected(editor).attrs.width).toBe(450)
  })

  it('표가 아닌 위치와 잘못된 입력을 처리하고 최소 열 너비를 보장한다', () => {
    const editor = create()
    expect(() => setTableWidth(editor, NaN)).toThrow('너비')
    expect(setTableWidth(editor, 1)).toBe(true)
    expect(selected(editor).attrs.width).toBe(50)
    expect(selected(editor).child(0).child(0).attrs.colwidth).toEqual([25, 25])
    editor.commands.setTextSelection(1)
    expect(setTableWidth(editor, 500)).toBe(false)
  })

  it('정렬·본문 배치가 실제 표 wrapper의 margin/float에 반영되고 Undo로 복원된다', () => {
    const editor = create(), wrapper = editor.view.dom.querySelector<HTMLElement>('.estimate-table-wrapper')!
    setTableAlignment(editor, 'center')
    expect(wrapper.style.marginLeft).toBe('auto'); expect(wrapper.style.marginRight).toBe('auto')
    setTableWrap(editor, 'right')
    expect(wrapper.style.float).toBe('right'); expect(wrapper.style.marginLeft).toBe('12px')
    editor.commands.undo()
    expect(wrapper.style.float).toBe('none'); expect(wrapper.style.marginLeft).toBe('auto')
    setTableAlignment(editor, 'right')
    expect(wrapper.style.marginRight).toBe('0px'); expect(wrapper.style.marginLeft).toBe('auto')
    setTableWrap(editor, 'left')
    expect(wrapper.style.float).toBe('left'); expect(wrapper.style.marginRight).toBe('12px')
  })

  it('기존 열 조절의 colwidth 변경을 표 너비와 동기화하고 Undo가 원본을 정확히 복원한다', () => {
    const editor = create(), before = editor.getJSON(), node = selected(editor), map = TableMap.get(node)
    const tr = editor.state.tr
    const seen = new Set<number>()
    for (let row = 0; row < map.height; row++) {
      const offset = map.map[row * map.width]
      if (seen.has(offset)) continue
      seen.add(offset)
      const target = node.nodeAt(offset)!, widths = [...target.attrs.colwidth]; widths[0] = 170
      tr.setNodeMarkup(4 + offset, undefined, { ...target.attrs, colwidth: widths })
    }
    editor.view.dispatch(tr)
    expect(selected(editor).attrs.width).toBe(370)
    expect(editor.view.dom.querySelector('table')!.style.width).toBe('370px')
    editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
  })

  it('기본 열 경계 마우스 드래그도 실제 플러그인을 통해 계속 작동한다', async () => {
    const editor = create(), before = editor.getJSON(), { dom } = await layout(editor, 1)
    const cellDOM = dom.rows[1].cells[0], map = TableMap.get(selected(editor)), cellPos = 4 + map.map[map.width]
    cellDOM.getBoundingClientRect = () => rect(100, 140, 100, 60)
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: cellPos + 2, inside: cellPos })
    cellDOM.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 198, clientY: 170 }))
    expect(columnResizingPluginKey.getState(editor.state)?.activeHandle).toBe(cellPos)
    cellDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 198, clientY: 170 }))
    expect(columnResizingPluginKey.getState(editor.state)?.dragging).toBeTruthy()
    const move = new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 248, clientY: 170 })
    Object.defineProperty(move, 'which', { value: 1 })
    window.dispatchEvent(move)
    expect(dom.style.width).toBe('350px')
    expect(editor.getJSON()).toEqual(before)
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 248, clientY: 170 }))
    expect(selected(editor).attrs.width).toBe(350)
    expect(selected(editor).child(0).child(0).attrs.colwidth).toEqual([150, 200])
    expect(selected(editor).child(1).child(0).attrs.colwidth).toEqual([150])
    expect(columnResizingPluginKey.getState(editor.state)?.dragging).toBeNull()
    editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
  })

  it.each(['right','control','lost','chord','Escape','contextmenu','blur','return','jitter','outside'])('열 경계에서 %s 이후 원래 셀 너비를 복원한다', async reason => {
    const editor=create(), before=editor.getJSON(), {dom}=await layout(editor,1.5)
    const cellDOM=dom.rows[1].cells[0], map=TableMap.get(selected(editor)), cellPos=4+map.map[map.width]
    cellDOM.getBoundingClientRect=()=>rect(100,160,150,90)
    vi.spyOn(editor.view,'posAtCoords').mockReturnValue({pos:cellPos+2,inside:cellPos})
    const send=(target:EventTarget,type:string,x:number,buttons:number,button=0,ctrlKey=false)=>{
      const e=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:173,buttons,button,ctrlKey})
      Object.defineProperty(e,'which',{value:buttons & 1 ? 1 : 0})
      target.dispatchEvent(e)
    }
    send(cellDOM,'mousemove',249,0)
    expect(columnResizingPluginKey.getState(editor.state)?.activeHandle).toBe(cellPos)
    const secondary=reason==='right'||reason==='control'
    send(cellDOM,'mousedown',249,reason==='right'?2:1,reason==='right'?2:0,reason==='control')
    const captured=!!columnResizingPluginKey.getState(editor.state)?.dragging
    send(window,'mousemove',reason==='jitter'?250:309,1)
    if(reason==='lost'||reason==='chord')send(window,'mousemove',345,reason==='lost'?0:3)
    if(reason==='Escape')document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    if(reason==='contextmenu')send(cellDOM,'contextmenu',309,2,2)
    if(reason==='blur')window.dispatchEvent(new Event('blur'))
    if(reason==='outside')document.dispatchEvent(new Event('pointercancel'))
    send(window,'mouseup',reason==='return'?249:reason==='jitter'?250:309,0,reason==='right'?2:0)
    expect(captured).toBe(!secondary)
    expect(columnResizingPluginKey.getState(editor.state)?.dragging).toBeFalsy()
    expect(editor.getJSON()).toEqual(before)
    expect(dom.style.width).toBe('300px')
  })

  it('확대한 워드 표에서 열 너비만 조절하고 병합 셀과 행 높이를 유지한다',async()=>{
    const editor=create(), before=editor.getJSON(), {dom}=await layout(editor,1.5)
    const cellDOM=dom.rows[1].cells[0], map=TableMap.get(selected(editor)), cellPos=4+map.map[map.width]
    cellDOM.getBoundingClientRect=()=>rect(100,160,150,90)
    vi.spyOn(editor.view,'posAtCoords').mockReturnValue({pos:cellPos+2,inside:cellPos})
    const send=(target:EventTarget,type:string,x:number,buttons:number)=>{
      const e=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:173,button:0,buttons})
      Object.defineProperty(e,'which',{value:buttons})
      target.dispatchEvent(e)
    }
    send(cellDOM,'mousemove',249,0);send(cellDOM,'mousedown',249,1);send(window,'mousemove',295,1);send(window,'mouseup',309,0)
    expect(selected(editor).attrs.width).toBe(340)
    expect(selected(editor).child(0).child(0).attrs.colwidth).toEqual([140,200])
    expect(selected(editor).child(1).child(0).attrs.colwidth).toEqual([140])
    expect(selected(editor).child(1).attrs.minHeight).toBe('60px')
    editor.commands.undo();expect(editor.getJSON()).toEqual(before)
  })

  it('세로 병합된 셀도 같은 논리 열의 너비를 유지한다', () => {
    const data = table()
    data.content![0].content = [cell('세로 병합', [100]), cell('윗행', [200])]
    data.content![0].content[0].attrs!.rowspan = 2
    data.content![1].content = [cell('아랫행', [200])]
    const editor = create({ type: 'doc', content: [paragraph('앞'), data, paragraph('뒤')] })
    setTableWidth(editor, 450)
    expect(selected(editor).child(0).child(0).attrs).toMatchObject({ rowspan: 2, colwidth: [150] })
    expect(selected(editor).child(0).child(1).attrs.colwidth).toEqual([300])
    expect(selected(editor).child(1).child(0).attrs.colwidth).toEqual([300])
  })

  it('동일한 immutable 표 노드를 복제한 경우에도 클릭한 표만 선택한다', () => {
    const editor = create(), original = selected(editor), secondPos = editor.state.doc.content.size
    editor.view.dispatch(editor.state.tr.insert(secondPos, original))
    const handles = editor.view.dom.querySelectorAll('.table-move-handle')
    expect(handles).toHaveLength(2)
    handles[1].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    expect(editor.state.selection.from).toBe(secondPos)
    handles[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    expect(editor.state.selection.from).toBe(3)
  })

  it('150% 확대 상태의 전체 표 드래그는 폭·행 높이를 한 번에 저장하며 Undo 한 번으로 취소한다', async () => {
    const editor = create(), before = editor.getJSON(), { wrapper, dom } = await layout(editor)
    const handle = wrapper.querySelector('.table-resize-handle')!
    pointer(handle, 'pointerdown', 550, 250)
    pointer(document, 'pointermove', 700, 325)
    await new Promise(resolve => setTimeout(resolve, 35))
    expect(editor.getJSON()).toEqual(before)
    expect(dom.style.width).toBe('400px')
    pointer(document, 'pointerup', 700, 325)
    const resized = selected(editor)
    expect(resized.attrs.width).toBe(400)
    expect(resized.child(0).child(0).attrs.colwidth).toEqual([133, 267])
    expect(resized.child(0).attrs.minHeight).toBe('60px')
    expect(resized.child(1).attrs.minHeight).toBe('90px')
    editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
    expect(dom.style.width).toBe('300px')
  })

  it.each(['table-resize-handle', 'table-row-resize-handle'])('%s는 클릭 흔들림, 우클릭, 버튼 해제 누락과 포커스 이탈을 편집으로 남기지 않는다', async kind => {
    const editor = create(), before = editor.getJSON(), { wrapper, dom } = await layout(editor)
    const start = (options?: MouseEventInit) => pointer(wrapper.querySelector('.' + kind)!, 'pointerdown', 550, 250, options)
    start({ ctrlKey: true })
    expect(wrapper.classList.contains('table-resizing')).toBe(false)
    start()
    pointer(document, 'pointerup', 552, 252)
    for (const cancel of [
      () => pointer(document, 'pointermove', 760, 390, { buttons: 3 }),
      () => document.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,button:2})),
      () => pointer(document, 'pointerup', 760, 390, { buttons: 2 }),
      () => pointer(document, 'pointermove', 760, 390, { buttons: 0 }), () => window.dispatchEvent(new Event('blur')), () => pointer(wrapper, 'lostpointercapture', 720, 370)]) {
      start()
      pointer(document, 'pointermove', 700, 325)
      expect(wrapper.classList.contains('table-resizing')).toBe(true)
      cancel()
      expect(wrapper.classList.contains('table-resizing')).toBe(false)
      pointer(document, 'pointerup', 730, 380)
      expect(dom.style.width).toBe('300px')
      expect(editor.getJSON()).toEqual(before)
    }
  })

  it('행 하단 경계 드래그는 지정한 행 높이만 바꾸고 Escape는 미리보기도 취소한다', async () => {
    const editor = create(), { wrapper } = await layout(editor)
    const handle = wrapper.querySelector('.table-row-resize-handle')!
    expect(handle).not.toBeNull()
    pointer(handle, 'pointerdown', 200, 160)
    pointer(document, 'pointermove', 200, 205)
    pointer(document, 'pointerup', 200, 205)
    expect(selected(editor).child(0).attrs.minHeight).toBe('70px')
    expect(selected(editor).child(1).attrs.minHeight).toBe('60px')
    const beforeCancel = editor.getJSON()
    pointer(handle, 'pointerdown', 200, 205)
    pointer(document, 'pointermove', 200, 250)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(editor.getJSON()).toEqual(beforeCancel)
    expect(wrapper.querySelector('tr')!.style.height).toBe('70px')
    editor.commands.undo()
    expect(selected(editor).child(0).attrs.minHeight).toBe('40px')
  })

  it('크기 조절 중 다른 편집이 생기면 오래된 표 위치로 변경을 적용하지 않는다', async () => {
    const editor = create(), { wrapper } = await layout(editor)
    pointer(wrapper.querySelector('.table-resize-handle')!, 'pointerdown', 550, 250)
    pointer(document, 'pointermove', 700, 325)
    editor.view.dispatch(editor.state.tr.insertText('추가', 1))
    pointer(document, 'pointerup', 700, 325)
    expect(editor.state.doc.child(1).attrs.width).toBe(300)
    expect(editor.state.doc.child(0).textContent).toBe('추가앞')
  })

  it('이동 손잡이는 표 NodeSelection을 만들고 ProseMirror의 네이티브 drop으로 표를 이동·Undo한다', async () => {
    const editor = create(), before = editor.getJSON(), { wrapper } = await layout(editor, 1)
    editor.commands.setTextSelection(1)
    const handle = wrapper.querySelector<HTMLElement>('.table-move-handle')!
    handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, clientX: 95, clientY: 95 }))
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect((editor.state.selection as NodeSelection).node.type.name).toBe('table')
    const values = new Map<string, string>()
    const transfer = { files: [], clearData: () => values.clear(), setData: (type: string, value: string) => values.set(type, value), getData: (type: string) => values.get(type) ?? '', effectAllowed: '' }
    const drag = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 95, clientY: 95 })
    Object.defineProperty(drag, 'dataTransfer', { value: transfer })
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 3, inside: -1 })
    handle.dispatchEvent(drag)
    expect(editor.view.dragging?.slice.content.firstChild?.type.name).toBe('table')
    expect(values.get('text/html')).toContain('<table')
    expect(values.get('text/html')).not.toContain('table-move-handle')
    vi.mocked(editor.view.posAtCoords).mockReturnValue({ pos: editor.state.doc.content.size, inside: -1 })
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 100, clientY: 400 })
    Object.defineProperty(drop, 'dataTransfer', { value: transfer })
    editor.view.dom.dispatchEvent(drop)
    expect(editor.state.doc.child(0).textContent).toBe('앞')
    expect(editor.state.doc.child(1).textContent).toBe('뒤')
    expect(editor.state.doc.child(2).type.name).toBe('table')
    expect(editor.state.doc.child(2).toJSON()).toEqual(before.content![1])
    editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
  })
})

describe('표의 여러 셀에 목록 적용 (Tiptap #8102)',()=>{
  for(const reverse of [false,true]){
    it('병합된 윗줄을 남기고 아랫줄의 두 칸에만 적용하고 되돌린다 '+(reverse?'역방향':'정방향'),()=>{
      const editor=create(), start=4, map=TableMap.get(selected(editor))
      const [a,b]=reverse?[3,2]:[2,3]
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc,start+map.map[a],start+map.map[b])))
      const names=()=>[...selected(editor).child(1).content.content].map(n=>n.firstChild?.type.name)
      const before=editor.state.doc
      expect(editor.commands.toggleBulletList()).toBe(true)
      expect(names()).toEqual(['bulletList','bulletList'])
      expect(editor.state.selection).toBeInstanceOf(CellSelection)
      expect(selected(editor).firstChild!.eq(before.nodeAt(3)!.firstChild!)).toBe(true)
      expect(editor.commands.toggleOrderedList()).toBe(true)
      expect(names()).toEqual(['orderedList','orderedList'])
      expect(editor.commands.toggleOrderedList()).toBe(true)
      expect(names()).toEqual(['paragraph','paragraph'])
      expect(editor.getText()).toContain('왼쪽')
      expect(editor.getText()).toContain('오른쪽')
    })
  }
  it('병합된 셀과 일반 셀을 한 번씩 바꾸고 한 번의 실행 취소로 원래 표를 복원한다',()=>{
    const editor=create()
    const start=4,map=TableMap.get(selected(editor))
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc,start+map.map[0],start+map.map[3])))
    const before=editor.state.doc
    expect(editor.commands.toggleOrderedList()).toBe(true)
    let count=0
    editor.state.doc.descendants(node=>{if(node.type.name==='orderedList')count++})
    expect(count).toBe(3)
    expect(editor.commands.undo()).toBe(true)
    expect(editor.state.doc.eq(before)).toBe(true)
  })
})

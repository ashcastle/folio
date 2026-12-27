// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import type { IWorkbookData } from '@univerjs/core'
import { buildAiReview, toggleAiReview, docxReviewBlocks, reviewComparison, type ReviewEntry } from './ai-review-model'
import { applyDocumentTools } from './document-tools'
import type { ToolCall } from './ai-tool-types';
import type { HwpAiDocument } from './hwp-tools'
import { language, setLanguage } from './ui-language'

const tool = (name: string, args: Record<string, unknown>): ToolCall => ({ name, arguments: args })
const p = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const table = (): JSONContent => ({ type: 'table', content: [['첫 행', 'A'], ['둘째 행', 'B']].map(row => ({ type: 'tableRow', content: row.map(text => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [p(text)] })) })) })
const workbook = () => ({ name: '장부', sheetOrder: ['sheet1', 'sheet2'], sheets: { sheet1: { name: '매출', rowCount: 20, columnCount: 8, defaultColumnWidth: 88, defaultRowHeight: 24, cellData: { 0: { 0: { v: '기존' }, 1: { v: 1000 }, 2: { f: '=B1*2', v: 2000 } }, 1: { 0: { v: '다음 행' } } } }, sheet2: { name: '기타', rowCount: 20, columnCount: 8 } } } as unknown as IWorkbookData)
const selectedCalls = (entries: ReviewEntry[], calls: ToolCall[], index: number) => { const selected = toggleAiReview(entries, new Set(), index, true); return calls.filter((_, i) => selected.has(i)) }

it('영문 검토 제목과 서식만 바꾸고 Word·HWP·Markdown의 제목, 원문, 대체 내용은 유지한다', () => {
  const initial = language()
  try {
    setLanguage('en', false)
    const source = doc({...p('문단 수정'),type:'heading',attrs:{level:1}}, table())
    const entries = buildAiReview('document',source,[
      tool('update_paragraph',{id:'block_1',text:'표 삭제'}),
      tool('format_paragraph',{id:'block_1',bold:true}),
      tool('set_table_cell',{id:'block_2',row:1,column:1,text:'제목 추가'}),
    ])
    expect(entries[0]).toMatchObject({label:'Edit heading',before:'문단 수정',after:'표 삭제'})
    expect(entries[1]).toMatchObject({label:'Format paragraph',after:'표 삭제\nBold: On',dependsOn:[0]})
    expect(entries[2]).toMatchObject({label:'Table row 1, column 1',before:'첫 행',after:'제목 추가'})
    const hwp:HwpAiDocument={kind:'hwp',paragraphs:[{id:'p1',kind:'paragraph',text:'한글 문단 수정',editable:true,section:0,paragraph:0}],tables:[],warnings:[]}
    expect(buildAiReview('hwp',hwp,[tool('hwp_replace_paragraph',{id:'p1',text:'(삭제)'})])[0])
      .toMatchObject({label:'Edit HWP paragraph',before:'한글 문단 수정',after:'(삭제)'})
    expect(buildAiReview('markdown',{source:'원문',scope:{from:0,to:2}},[tool('replace_markdown',{expected:'원문',text:'시트 추가'})])[0])
      .toMatchObject({label:'Markdown characters 1–2',before:'원문',after:'시트 추가'})
  } finally { setLanguage(initial, false) }
})

it('언어가 달라도 동일한 셀 변경과 의존 관계를 검토하며 시트명과 실제 셀 문구를 그대로 둔다', () => {
  const initial = language(), source = workbook()
  const sheet='저장 · 표 삭제'
  source.sheets.sheet1.name=sheet
  const calls=[
    tool('set_cells',{sheet,startCell:'D1',values:[['(비어 있음)','(empty)']]}),
    tool('format_cells',{sheet,range:'D1',bold:true}),
    tool('merge_cells',{sheet,range:'A1:B1'}),
    tool('freeze_panes',{sheet,rows:1,columns:0}),
    tool('insert_rows',{sheet,start:3,count:1}),
  ]
  const original=structuredClone(source)
  try {
    setLanguage('ko',false)
    const ko=buildAiReview('spreadsheet',source,calls)
    setLanguage('en',false)
    const en=buildAiReview('spreadsheet',source,calls)
    const selection=(entries:ReviewEntry[])=>entries.map(({index,dependsOn,anchorCall})=>({index,dependsOn,anchorCall}))
    expect(selection(en)).toEqual(selection(ko))
    expect(en[0]).toMatchObject({label:'Edit 저장 · 표 삭제!D1:E1',before:'D1: (empty)\nE1: (empty)',after:'D1: (비어 있음)\nE1: (empty)',diffBefore:'D1: \nE1: '})
    expect(ko[0].after).toBe(en[0].after)
    expect(en[1].after).toBe('D1: Bold: On')
    expect(en[2].after).toContain('Keep the top-left value: 기존')
    expect(en[3].after).toBe('1 row at the top · 0 columns on the left')
    expect(en[4].label).toBe('저장 · 표 삭제 · Insert 1 row at row 3')
    expect(source).toEqual(original)
  } finally { setLanguage(initial,false) }
})

describe('AI 문서 변경안 미리보기', () => {
  it('문단별 실제 전후 내용을 표시하고 독립적인 문단 선택을 유지한다', () => {
    const snapshot = doc(p('첫 문단'), p('둘째 문단')), before = structuredClone(snapshot)
    const entries = buildAiReview('document', snapshot, [tool('update_paragraph', { id: 'block_1', text: '첫 수정' }), tool('update_paragraph', { id: 'block_2', text: '둘째 수정' })])
    expect(entries.map(entry => [entry.before, entry.after, entry.docxPath, entry.dependsOn])).toEqual([['첫 문단', '첫 수정', [0], []], ['둘째 문단', '둘째 수정', [1], []]])
    expect(snapshot).toEqual(before)
    expect(toggleAiReview(entries, new Set([0, 1]), 0, false)).toEqual(new Set([1]))
  })
  it('새 ID를 원본 문단에 연결하고 중간 변경값을 정확히 추적한다', () => {
    const snapshot = doc(p('원본'), p('끝')), calls = [tool('insert_paragraph', { afterId: 'block_1', id: 'new', text: '신규' }), tool('update_paragraph', { id: 'new', text: '신규 수정' }), tool('format_paragraph', { id: 'new', bold: true }), tool('update_paragraph', { id: 'block_2', text: '끝 수정' })]
    const entries = buildAiReview('document', snapshot, calls)
    expect(entries[1]).toMatchObject({ before: '신규', after: '신규 수정', docxAfterPath: [0], dependsOn: [0] })
    expect(entries[2].before).toContain('신규 수정'); expect(entries[2].after).toContain('굵게: 켜기'); expect(entries[3].docxPath).toEqual([1])
    expect(toggleAiReview(entries, new Set(), 2, true)).toEqual(new Set([0, 1, 2]))
    expect(applyDocumentTools(snapshot, selectedCalls(entries, calls, 2)).document.content?.[1].content?.map(node => node.text ?? '').join('')).toBe('신규 수정')
  })
  it('행 추가 뒤 셀 수정은 원본 행의 정확한 위치를 찾는다', () => {
    const entries = buildAiReview('document', doc(table()), [tool('insert_table_row', { id: 'block_1', index: 1, values: ['새 행', '신규'] }), tool('set_table_cell', { id: 'block_1', row: 3, column: 2, text: '변경' })])
    expect(entries[1]).toMatchObject({ before: 'B', after: '변경', docxPath: [0, 1, 1], dependsOn: [0] })
  })
  it('독립적인 표 셀은 따로 선택하고 같은 셀의 후속 수정만 연결한다', () => {
    const entries = buildAiReview('document', doc(table()), [tool('set_table_cell', { id: 'block_1', row: 1, column: 1, text: '첫 수정' }), tool('set_table_cell', { id: 'block_1', row: 2, column: 1, text: '둘째 수정' }), tool('set_table_cell', { id: 'block_1', row: 1, column: 1, text: '후속 수정' })])
    expect(entries[0].dependsOn).toEqual([]); expect(entries[1].dependsOn).toEqual([]); expect(entries[2].dependsOn).toEqual([0]); expect(entries[2].before).toBe('첫 수정')
  })
  it('지원하지 않는 도구는 미리보기를 만들기 전에 거부한다', () => expect(() => buildAiReview('document', doc(p('원문')), [tool('run_code', { script: 'anything' })])).toThrow())
})

describe('AI 한글 변경안 미리보기', () => {
  const snapshot: HwpAiDocument = { kind: 'hwp', paragraphs: [{ id: 'p1', kind: 'paragraph', text: '한글 본문', editable: true, section: 0, paragraph: 0, format: { bold: false, fontSize: 10 } }], tables: [], warnings: [] }
  it('새 문단 내용·서식의 실제 중간 상태와 원본 위치를 추적한다', () => {
    const entries = buildAiReview('hwp', snapshot, [tool('hwp_insert_paragraph', { id: 'new', afterId: 'p1', text: '추가 문단' }), tool('hwp_replace_paragraph', { id: 'new', text: '추가 문단 수정' }), tool('hwp_format_paragraph', { id: 'new', bold: true }), tool('hwp_format_paragraph', { id: 'new', bold: false })])
    expect(entries[1]).toMatchObject({ before: '추가 문단', after: '추가 문단 수정', anchorCall: { arguments: { id: 'p1' } } })
    expect(entries[3].before).toContain('굵게: 켜기'); expect(entries[3].after).toContain('굵게: 끄기'); expect(toggleAiReview(entries, new Set(), 3, true)).toEqual(new Set([0, 1, 2, 3])); expect(snapshot.paragraphs[0].text).toBe('한글 본문')
  })
})

describe('AI 스프레드시트 변경안 미리보기', () => {
  it('각 셀 주소와 값·수식 전후를 표시하고 떨어진 셀 변경은 분리한다', () => {
    const snapshot = workbook(), before = structuredClone(snapshot), entries = buildAiReview('spreadsheet', snapshot, [tool('set_cells', { sheet: '매출', startCell: 'A1', values: [['신규']] }), tool('set_cells', { sheet: '매출', startCell: 'B1', values: [[2000]] }), tool('set_cells', { sheet: '매출', startCell: 'C1', values: [['=B1*3']] })])
    expect(entries[0]).toMatchObject({ before: 'A1: 기존', after: 'A1: 신규', dependsOn: [] }); expect(entries[1].dependsOn).toEqual([]); expect(entries[2]).toMatchObject({ before: 'C1: =B1*2', after: 'C1: =B1*3' }); expect(snapshot).toEqual(before)
  })
  it('겹치는 셀 후속 입력·서식은 전후 값에 맞는 선행 변경을 선택한다', () => {
    const entries = buildAiReview('spreadsheet', workbook(), [tool('set_cells', { sheet: '매출', startCell: 'A1', values: [['신규']] }), tool('set_cells', { sheet: '매출', startCell: 'A1', values: [['후속']] }), tool('format_cells', { sheet: '매출', range: 'A1', bold: true }), tool('format_cells', { sheet: '매출', range: 'A1', bold: false })])
    expect(entries[1].before).toBe('A1: 신규'); expect(entries[3].before).toContain('굵게: 켜기'); expect(toggleAiReview(entries, new Set(), 3, true)).toEqual(new Set([0, 1, 2, 3]))
  })
  it('새 시트·이름 변경·후속 셀 입력과 이름 재사용의 의존성을 지킨다', () => {
    const entries = buildAiReview('spreadsheet', workbook(), [tool('rename_sheet', { sheet: '매출', name: '올해' }), tool('create_sheet', { name: '매출', rows: 20, columns: 8 }), tool('set_cells', { sheet: '매출', startCell: 'A1', values: [['새 시트']] }), tool('set_cells', { sheet: '올해', startCell: 'A1', values: [['원래 시트']] })])
    expect(toggleAiReview(entries, new Set(), 2, true)).toEqual(new Set([0, 1, 2])); expect(entries[3]).toMatchObject({ before: 'A1: 기존', anchorCall: { arguments: { sheet: '매출' } }, dependsOn: [0] })
  })
  it('행 이동 후 셀의 이전 값을 정확히 추적하고 같은 시트의 위치 변경을 묶는다', () => {
    const entries = buildAiReview('spreadsheet', workbook(), [tool('insert_rows', { sheet: '매출', start: 1, count: 1 }), tool('set_cells', { sheet: '매출', startCell: 'A2', values: [['이동 후 수정']] }), tool('set_cells', { sheet: '기타', startCell: 'A1', values: [['독립']] })])
    expect(entries[1].before).toBe('A2: 기존'); expect(toggleAiReview(entries, new Set(), 1, true)).toEqual(new Set([0, 1])); expect(entries[2].dependsOn).toEqual([])
  })
  it('병합 시 사라질 셀 내용을 알리고 후속 셀 수정 이전 값도 비운다', () => {
    const entries = buildAiReview('spreadsheet', workbook(), [tool('merge_cells', { sheet: '매출', range: 'A1:B1' }), tool('unmerge_cells', { sheet: '매출', range: 'A1:B1' }), tool('set_cells', { sheet: '매출', startCell: 'B1', values: [[2000]] })])
    expect(entries[0].before).toContain('B1: 1000'); expect(entries[0].after).toContain('나머지 셀 내용 삭제'); expect(entries[2].before).toBe('B1: (비어 있음)'); expect(toggleAiReview(entries, new Set(), 2, true)).toEqual(new Set([0, 1, 2]))
  })
  it('시트 크기와 틀 고정 후속 변경도 중간 상태에 의존한다', () => {
    const entries = buildAiReview('spreadsheet', workbook(), [tool('set_column_width', { sheet: '매출', start: 1, count: 1, width: 100 }), tool('set_column_width', { sheet: '매출', start: 1, count: 1, width: 120 }), tool('freeze_panes', { sheet: '매출', rows: 1, columns: 0 }), tool('freeze_panes', { sheet: '매출', rows: 2, columns: 1 })])
    expect(entries[1]).toMatchObject({ before: '100px', after: '120px', dependsOn: [0] }); expect(entries[3]).toMatchObject({ before: '위 1행 · 왼쪽 0열', dependsOn: [2] })
  })
  it('상속된 기본·행·열 서식을 빈 셀에서도 전후 비교한다', () => {
    const snapshot = workbook(); snapshot.defaultStyle = { fs: 11 }; snapshot.sheets.sheet1.rowData = { 2: { s: { bl: 1 } } }; snapshot.sheets.sheet1.columnData = { 1: { s: { it: 1 } } }
    const entries = buildAiReview('spreadsheet', snapshot, [tool('format_cells', { sheet: '매출', range: 'B3', bold: false, italic: false, fontSize: 14 })])
    expect(entries[0].before).toContain('굵게: 켜기'); expect(entries[0].before).toContain('기울임: 켜기'); expect(entries[0].before).toContain('11pt'); expect(entries[0].after).toContain('14pt')
  })
  it('행 이동 후 기존 병합 범위를 사용하고 다른 시트 수식의 조정을 알린다', () => {
    const snapshot = workbook(); snapshot.sheets.sheet1.mergeData = [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }]; snapshot.sheets.sheet2.cellData = { 0: { 0: { f: '=매출!B1' } } }
    const entries = buildAiReview('spreadsheet', snapshot, [tool('insert_rows', { sheet: '매출', start: 1, count: 1 }), tool('unmerge_cells', { sheet: '매출', range: 'A2:B2' }), tool('set_cells', { sheet: '기타', startCell: 'A1', values: [[10]] })])
    expect(entries[1].before).toContain('병합: A2:B2'); expect(entries[2].before).toContain('수식 (행·열 변경에 맞춰 자동 조정)'); expect(entries[2].dependsOn).toContain(0)
  })
})

describe('의존 변경 선택', () => {
  it('순환 의존성을 안전하게 선택·해제하고 입력 Set은 보존한다', () => {
    const entries = [0, 1, 2].map(index => ({ index, label: '', before: '', after: '', anchorCall: tool('', {}), dependsOn: index === 0 ? [1] : index === 1 ? [0] : [1] })), selected = new Set([0, 1, 2])
    expect(toggleAiReview(entries, new Set(), 2, true)).toEqual(selected); expect(toggleAiReview(entries, selected, 0, false)).toEqual(new Set()); expect(selected.size).toBe(3)
  })
})


describe('인라인 미리보기의 실제 결과', () => {
  it('새 블록에 연속 수정해도 현재 선택에 해당하는 최종 노드만 만든다', () => {
    const snapshot=doc(p('원본'),p('끝')),calls=[tool('insert_paragraph',{id:'new',afterId:'block_1',text:'초안'}),tool('update_paragraph',{id:'new',text:'완성'}),tool('update_paragraph',{id:'block_2',text:'끝 수정'})],entries=buildAiReview('document',snapshot,calls)
    const blocks=docxReviewBlocks(entries,new Set([0,1]))!
    expect(blocks.find(block=>!block.before)?.after?.content?.[0].text).toBe('완성')
    expect(blocks.find(block=>block.originalIndex===1)?.after?.content?.[0].text).toBe('끝')
  })
  it('마지막 원본 삭제 후 삽입 시 가짜 빈 문단을 끼워 넣지 않는다', () => {
    const calls=[tool('delete_block',{id:'block_1'}),tool('insert_paragraph',{id:'new',text:'새 내용'}),tool('update_paragraph',{id:'new',text:'새 내용 수정'})],entries=buildAiReview('document',doc(p('기존')),calls)
    expect(entries[2].before).toBe('새 내용');expect(entries[2].after).toBe('새 내용 수정')
    const blocks=docxReviewBlocks(entries,new Set([0,1,2]))!
    expect(blocks[0].after).toBeUndefined();expect(blocks[1].after?.content?.map(node=>node.text??'').join('')).toBe('새 내용 수정')
  })
  it('아무 변화 없는 작업을 제외해도 후속 작업의 의미 있는 의존성은 유지한다', () => {
    const calls=[tool('update_paragraph',{id:'block_1',text:'수정'}),tool('update_paragraph',{id:'block_1',text:'수정'}),tool('update_paragraph',{id:'block_1',text:'최종'})],entries=buildAiReview('document',doc(p('원문')),calls)
    expect(entries.map(entry=>entry.index)).toEqual([0,2]);expect(entries[1].dependsOn).toEqual([0]);expect(toggleAiReview(entries,new Set(),2,true)).toEqual(new Set([0,2]))
  })
  it('표시 범위 뒤 41번째 셀의 실제 변경을 no-op으로 버리지 않는다', () => {
    const snapshot=workbook();snapshot.sheets.sheet1.rowCount=60;snapshot.sheets.sheet1.cellData={};for(let i=0;i<50;i++)snapshot.sheets.sheet1.cellData[i]={0:{v:'그대로'}}
    const values=Array.from({length:50},(_,index)=>[index===40?'변경':'그대로']),entries=buildAiReview('spreadsheet',snapshot,[tool('set_cells',{sheet:'매출',startCell:'A1',values})])
    expect(entries).toHaveLength(1);expect(entries[0].before).toBe('A41: 그대로');expect(entries[0].after).toBe('A41: 변경')
  })
})


describe('선택 항목 상세 비교', () => {
  it('같은 문단 연속 변경의 처음·마지막 항목 모두 원본과 최종값을 비교한다', () => {
    const entries=buildAiReview('document',doc(p('원래 문장')),[tool('update_paragraph',{id:'block_1',text:'중간 문장'}),tool('update_paragraph',{id:'block_1',text:'최종 문장'})])
    expect(reviewComparison(entries,new Set([0,1]),0)).toEqual({before:'원래 문장',after:'최종 문장'});expect(reviewComparison(entries,new Set([0,1]),1)).toEqual({before:'원래 문장',after:'최종 문장'});expect(reviewComparison(entries,new Set([0]),1)).toEqual({before:'원래 문장',after:'원래 문장'})
  })
  it('표 셀은 다른 셀을 끼워 넣지 않고 원래 셀과 선택 결과만 비교한다', () => {
    const entries=buildAiReview('document',doc(table()),[tool('set_table_cell',{id:'block_1',row:1,column:1,text:'수정 셀'}),tool('set_table_cell',{id:'block_1',row:2,column:2,text:'수정 B'})])
    expect(reviewComparison(entries,new Set([0,1]),1)).toEqual({before:'B',after:'수정 B'})
  })
  it('새 문단을 후속 수정했으면 빈 원본과 최종 새 문단을 비교한다', () => {
    const entries=buildAiReview('document',doc(p('원문')),[tool('insert_paragraph',{id:'new',text:'초안'}),tool('update_paragraph',{id:'new',text:'최종 추가'})])
    expect(reviewComparison(entries,new Set([0,1]),1)).toEqual({before:'',after:'최종 추가'})
  })
})

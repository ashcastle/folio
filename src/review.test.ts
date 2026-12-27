// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor, Node, type JSONContent } from '@tiptap/core'
import { ObjectExtensions } from './objects'
import { DocumentFormat } from './extensions'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { ReviewExtensions, addComment, updateComment, deleteComment, listComments, listRevisions, acceptRevision, rejectRevision, acceptAllRevisions, rejectAllRevisions, setTracking, isTracking, getReviewWarning } from './review'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren() })
const p = (text: string): JSONContent => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
function create(content: JSONContent = { type: 'doc', content: [p('견적 금액')] }) {
  const atom = Node.create({ name: 'reviewTestObject', inline: true, group: 'inline', atom: true, addAttributes: () => ({ payload: { default: null } }), renderHTML: () => ['span', { 'data-test-object': '' }, '개체'] })
  const editor = new Editor({ element: document.body.appendChild(document.createElement('div')), extensions: [StarterKit, TableKit, atom, DocumentFormat, ...ObjectExtensions, ...ReviewExtensions], content })
  editors.push(editor)
  return editor
}
const reviewed = (): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content: [
  { type: 'text', text: '기존 ' },
  { type: 'text', text: '추가', marks: [{ type: 'reviewInsertion', attrs: { id: '11', author: '검토자', date: '2026-10-13T01:00:00Z' } }, { type: 'bold' }] },
  { type: 'text', text: '삭제', marks: [{ type: 'reviewDeletion', attrs: { id: '12', author: '검토자', date: '2026-10-13T01:00:00Z' } }] },
  { type: 'text', text: ' 문장', marks: [{ type: 'reviewComment', attrs: { id: '0', author: '검토자', date: '2026-10-13T01:00:00Z', initials: '검', text: '원본 메모', originalXml: '<w:comment/>' } }] },
] }] })

describe('댓글과 기존 변경 내역', () => {
  it('댓글 메타데이터를 JSON 복구 후에도 보존하고 겹친 댓글을 각각 수정·삭제한다', () => {
    const editor = create(reviewed())
    const restored = create(JSON.parse(JSON.stringify(editor.getJSON())))
    expect(listComments(restored)[0]).toMatchObject({ id: '0', text: '원본 메모', author: '검토자', initials: '검', anchorText: ' 문장' })
    const added = addComment(restored, { from: 7, to: 10, text: '겹친 메모', author: '다른 검토자' })
    expect(added).toBe('1')
    expect(listComments(restored)).toHaveLength(2)
    expect(updateComment(restored, '0', '수정한 메모')).toBe(true)
    expect(listComments(restored).find(comment => comment.id === added)?.text).toBe('겹친 메모')
    expect(listComments(restored).find(comment => comment.id === '0')?.text).toBe('수정한 메모')
    expect(JSON.stringify(restored.getJSON())).not.toContain('<w:comment/>')
    expect(deleteComment(restored, added)).toBe(true)
    expect(listComments(restored)).toHaveLength(1)
    expect(restored.commands.undo()).toBe(true)
    expect(listComments(restored)).toHaveLength(2)
    expect(restored.state.doc.textContent).toBe(editor.state.doc.textContent)
  })

  it('빈 선택·빈 메모를 거부하고 서식 지우기는 리뷰 표시를 지우지 않는다', () => {
    const editor = create(reviewed())
    expect(() => addComment(editor, { text: '메모' })).toThrow('선택')
    expect(() => addComment(editor, { from: 1, to: 3, text: ' ' })).toThrow('메모')
    editor.commands.selectAll(); editor.commands.unsetAllMarks()
    expect(listComments(editor)).toHaveLength(1)
    expect(listRevisions(editor)).toHaveLength(2)
    expect(editor.getJSON().content![0].content!.some(node => node.marks?.some(mark => mark.type === 'bold'))).toBe(false)
  })

  it('기존 삽입·삭제를 각각 수락·거절하고 실행 취소로 원래 메타데이터를 복원한다', () => {
    const editor = create(reviewed()), before = editor.getJSON()
    expect(listRevisions(editor).map(item => [item.id, item.type, item.text])).toEqual([['11', 'insertion', '추가'], ['12', 'deletion', '삭제']])
    acceptRevision(editor, '11'); rejectRevision(editor, '12')
    expect(listRevisions(editor)).toHaveLength(0)
    expect(editor.state.doc.textContent).toBe('기존 추가삭제 문장')
    expect(listComments(editor)[0].text).toBe('원본 메모')
    editor.commands.undo(); editor.commands.undo()
    expect(editor.getJSON()).toEqual(before)
    rejectRevision(editor, '11'); acceptRevision(editor, '12')
    expect(editor.state.doc.textContent).toBe('기존  문장')
    expect(listComments(editor)[0].text).toBe('원본 메모')
  })

  it('문서 전체 검토는 여러 문단의 범위를 뒤에서 처리하여 위치를 어긋나게 하지 않는다', () => {
    const input = reviewed(); input.content!.push(...reviewed().content!)
    const accepted = create(input), rejected = create(input)
    acceptAllRevisions(accepted); rejectAllRevisions(rejected)
    expect(accepted.state.doc.textContent).toBe('기존 추가 문장기존 추가 문장')
    expect(rejected.state.doc.textContent).toBe('기존 삭제 문장기존 삭제 문장')
    expect(listRevisions(accepted)).toHaveLength(0)
    expect(listRevisions(rejected)).toHaveLength(0)
  })

  it('인라인 개체의 댓글과 변경 표시를 유지하고 제안 거절만 해당 개체를 제거한다', () => {
    const editor = create({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '그림 ' },
      { type: 'reviewTestObject', attrs: { payload: '<opaque-original/>' }, marks: [{ type: 'reviewInsertion', attrs: { id: '50', author: '검토자' } }] },
      { type: 'text', text: ' 유지' },
    ] }] })
    const comment = addComment(editor, { from: 4, to: 5, text: '그림 확인' })
    expect(listComments(editor)[0]).toMatchObject({ id: comment, anchorText: '￼' })
    acceptRevision(editor, '50')
    expect((editor.getJSON() as JSONContent).content![0].content![1].attrs?.payload).toBe('<opaque-original/>')
    expect(listComments(editor)).toHaveLength(1)
    editor.commands.undo()
    rejectRevision(editor, '50')
    expect(editor.state.doc.textContent).toBe('그림  유지')
    expect(listComments(editor)).toHaveLength(0)
  })

  it('보존 XML 및 머리말 오버라이드의 댓글·리비전 ID를 JSON 복구 후에도 예약한다', () => {
    const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    const source: JSONContent = { type: 'doc', attrs: { parts: [{ path: 'word/header1.xml', content: { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '머리말', marks: [{ type: 'reviewComment', attrs: { id: '101', text: '머리말 메모' } }] },
    ] }] } }] }, content: [p('원문'), { type: 'ooxmlBlock', attrs: { kind: 'sdt', xml: `<w:sdt xmlns:w="${namespace}"><w:sdtContent><w:p><w:commentRangeStart w:id="90"/><w:ins w:id="150"><w:r><w:t>보존된 개체</w:t></w:r></w:ins><w:commentRangeEnd w:id="90"/><w:r><w:commentReference w:id="90"/></w:r></w:p></w:sdtContent></w:sdt>` } }] }
    const restored = create(JSON.parse(JSON.stringify(create(source).getJSON())))
    expect(addComment(restored, { from: 1, to: 3, text: '새 메모' })).toBe('102')
    setTracking(restored, true)
    restored.view.dispatch(restored.state.tr.insertText('추가', 3))
    expect(listRevisions(restored)[0].id).toBe('151')
    expect(JSON.stringify(restored.getJSON())).toContain('보존된 개체')
  })
})

describe('한 문단 텍스트 변경 추적', () => {
  it('대체 입력은 삭제 원문과 삽입을 함께 보존하고 실행 취소·다시 실행 및 검토할 수 있다', () => {
    const editor = create(), before = editor.getJSON()
    setTracking(editor, true, '작성자')
    expect(isTracking(editor)).toBe(true)
    editor.view.dispatch(editor.state.tr.insertText('가격', 4, 6))
    const revisions = listRevisions(editor)
    expect(revisions.map(item => [item.type, item.text])).toEqual([['deletion', '금액'], ['insertion', '가격']])
    expect(revisions[0].id).not.toBe(revisions[1].id)
    expect(editor.state.doc.textContent).toBe('견적 금액가격')
    const tracked = editor.getJSON()
    expect(editor.commands.undo()).toBe(true)
    expect(editor.getJSON()).toEqual(before)
    expect(editor.commands.redo()).toBe(true)
    expect(editor.getJSON()).toEqual(tracked)
    rejectAllRevisions(editor)
    expect(editor.getJSON()).toEqual(before)
    editor.commands.undo()
    acceptAllRevisions(editor)
    expect(editor.state.doc.textContent).toBe('견적 가격')
    expect(listRevisions(editor)).toHaveLength(0)
  })

  it('연속 입력과 한국어 조합 중간 텍스트의 교체를 같은 삽입으로 묶고 백스페이스가 삭제 이력을 만들지 않는다', () => {
    const editor = create({ type: 'doc', content: [p('')] })
    setTracking(editor, true, '작성자')
    editor.view.dispatch(editor.state.tr.insertText('ㅎ', 1).setMeta('composition', 1))
    editor.view.dispatch(editor.state.tr.insertText('하', 1, 2).setMeta('composition', 1))
    editor.view.dispatch(editor.state.tr.insertText('한', 1, 2).setMeta('composition', 1))
    editor.view.dispatch(editor.state.tr.insertText('글', 2))
    expect(listRevisions(editor)).toHaveLength(1)
    expect(listRevisions(editor)[0]).toMatchObject({ type: 'insertion', text: '한글', author: '작성자' })
    editor.view.dispatch(editor.state.tr.delete(2, 3))
    expect(editor.state.doc.textContent).toBe('한')
    expect(listRevisions(editor)).toHaveLength(1)
    rejectAllRevisions(editor)
    expect(editor.state.doc.textContent).toBe('')
  })

  it('원문 삭제는 서식과 댓글을 보존하며 거절하면 원래 JSON으로 되돌린다', () => {
    const editor = create({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '검토', marks: [{ type: 'bold' }, { type: 'reviewComment', attrs: { id: '2', text: '확인', author: '팀원' } }] }, { type: 'text', text: ' 문서' },
    ] }] }), before = editor.getJSON()
    setTracking(editor, true)
    editor.view.dispatch(editor.state.tr.delete(1, 3))
    expect(listRevisions(editor)[0]).toMatchObject({ type: 'deletion', text: '검토' })
    expect(listComments(editor)[0].anchorText).toBe('검토')
    rejectAllRevisions(editor)
    expect(editor.getJSON()).toEqual(before)
  })

  it('추적 중 문단·표 구조 변경과 다른 사람의 제안 수정을 원자적으로 거부한다', () => {
    const editor = create(reviewed()), before = editor.getJSON(), notices: string[] = []
    setTracking(editor, true, '작성자', message => notices.push(message))
    editor.commands.insertContentAt(1, '<p>다른 문단</p>')
    expect(editor.getJSON()).toEqual(before)
    editor.view.dispatch(editor.state.tr.insertText('교체', 4, 6))
    expect(editor.getJSON()).toEqual(before)
    expect(notices.length).toBeGreaterThan(0)
    expect(getReviewWarning(editor)).toContain('추적을 끄세요')
    setTracking(editor, false)
    expect(getReviewWarning(editor)).toBeUndefined()
    editor.commands.insertContentAt(1, '<p>다른 문단</p>')
    expect(editor.state.doc.textContent).toContain('다른 문단')
  })
})

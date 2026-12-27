// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TextStyleKit } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { EditorState } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { TableMap } from '@tiptap/pm/tables';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { DocumentFormat, PageBreak } from './extensions';
import { exportDocx, importDocx } from './docx';

const editors: Editor[] = [];
afterEach(() => { for (const editor of editors.splice(0)) editor.destroy(); document.body.replaceChildren(); });
const template = () => importDocx(readFileSync('tests/fixtures/office-tables.docx'));
const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');
const find = (node: JSONContent, type: string): JSONContent[] => [...(node.type === type ? [node] : []), ...(node.content ?? []).flatMap(child => find(child, type))];
function createEditor(content: JSONContent) {
  const element = document.body.appendChild(document.createElement('div'));
  const editor = new Editor({
    element, content,
    extensions: [StarterKit.configure({ link: { openOnClick: false } }), TableKit.configure({ table: { resizable: true, allowTableNodeSelection: true } }), TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), PageBreak, DocumentFormat],
  });
  editors.push(editor);
  return editor;
}
function editorTables(editor: Editor) {
  const tables: { node: ProseMirrorNode; pos: number }[] = [];
  editor.state.doc.descendants((node, pos) => { if (node.type.name === 'table') { tables.push({ node, pos }); return false; } });
  return tables;
}
function selectCell(editor: Editor, tableIndex: number, rowIndex: number, cellIndex: number) {
  const { node, pos } = editorTables(editor)[tableIndex];
  let offset = pos + 4;
  for (let r = 0; r < rowIndex; r++) offset += node.child(r).nodeSize;
  for (let c = 0; c < cellIndex; c++) offset += node.child(rowIndex).child(c).nodeSize;
  expect(editor.commands.setTextSelection(offset)).toBe(true);
}
function textPosition(editor: Editor, fragment: string) {
  let position = -1;
  editor.state.doc.descendants((node, pos) => { if (position < 0 && node.isText && node.text?.includes(fragment)) position = pos + node.text.indexOf(fragment); });
  if (position < 0) throw new Error(`Text not found: ${fragment}`);
  return position;
}
function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key, item]) => item != null && !key.startsWith('ooxml')).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, clean(item)]));
  return value;
}
// ProseMirror may join adjacent OOXML runs. Compare formatting per character instead of run boundaries.
function styledCharacters(content: JSONContent) {
  return find(content, 'text').flatMap(node => {
    const marks = (node.marks ?? []).map(mark => clean(mark)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return [...node.text!].map(char => ({ char, marks }));
  });
}
function expectSourceAttributes(before: JSONContent, after: JSONContent) {
  for (const type of ['paragraph', 'heading', 'table', 'tableRow', 'tableCell', 'tableHeader', 'pageBreak', 'hardBreak']) {
    const originalNodes = find(before, type), actualNodes = find(after, type);
    expect(actualNodes, `${type} node count`).toHaveLength(originalNodes.length);
    originalNodes.forEach((node, i) => {
      for (const [attribute, value] of Object.entries(node.attrs ?? {})) {
        if (attribute.startsWith('ooxml')) continue; // Raw properties change when known formatting is normalized; preservation has dedicated tests.
        expect(actualNodes[i].attrs?.[attribute], `${type}[${i}].${attribute}`).toEqual(value);
      }
    });
  }
}

describe('실제 편집기와 DOCX 연결', () => {
  it('독립 제작 표 문서를 편집기 스키마로 읽어도 텍스트, 서식, 병합, 열 너비와 행 높이가 유지된다', async () => {
    const imported = await template(), editor = createEditor(imported.content), content = editor.getJSON();
    expect(text(content)).toBe(text(imported.content));
    expectSourceAttributes(imported.content, content);
    expect(styledCharacters(content)).toEqual(styledCharacters(imported.content));
    expect(editorTables(editor).map(({ node }) => TableMap.get(node).width)).toEqual([4, 6]);
    expect(editorTables(editor).every(({ node }) => !TableMap.get(node).problems?.length)).toBe(true);
  });

  it('편집기를 거쳐 저장한 DOCX를 다시 열어도 내용과 서식이 유지된다', async () => {
    const imported = await template(), editor = createEditor(imported.content);
    const saved = await exportDocx(editor.getJSON(), { source: imported.source, page: imported.page });
    const reopened = await importDocx(saved);
    expect(text(reopened.content)).toBe(text(imported.content));
    expectSourceAttributes(imported.content, reopened.content);
    expect(styledCharacters(reopened.content)).toEqual(styledCharacters(imported.content));
    expect(reopened.page).toEqual(imported.page);
    expect(createEditor(reopened.content).getText()).toBe(editor.getText());
  });

  it('세로 병합된 항목 중간에 행을 추가하고 실행 취소·재실행·삭제해도 기존 내용이 보존된다', async () => {
    const { content } = await template(), editor = createEditor(content);
    selectCell(editor, 1, 1, 3);
    const before = editor.getJSON();
    expect(editor.commands.addRowAfter()).toBe(true);
    const added = editor.getJSON();
    expect(editorTables(editor)[1].node.childCount).toBe(27);
    expect(TableMap.get(editorTables(editor)[1].node).problems).toBeNull();
    expect(text(added)).toBe(text(before));
    expect(find(added, 'table')[1].content![1].content![0].attrs?.rowspan).toBe(11);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(added);
    selectCell(editor, 1, 2, 0);
    expect(editor.commands.deleteRow()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
  });

  it('병합 표의 마지막 열 뒤에 열을 추가하고 취소·재실행·삭제해도 원본 셀이 보존된다', async () => {
    const { content } = await template(), editor = createEditor(content);
    selectCell(editor, 1, 1, 5);
    const before = editor.getJSON();
    expect(editor.commands.addColumnAfter()).toBe(true);
    const added = editor.getJSON();
    expect(TableMap.get(editorTables(editor)[1].node).width).toBe(7);
    expect(TableMap.get(editorTables(editor)[1].node).problems).toBeNull();
    expect(text(added)).toBe(text(before));
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(added);
    selectCell(editor, 1, 1, 6);
    expect(editor.commands.deleteColumn()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
  });

  it('서식이 나뉜 여러 텍스트 런에 걸친 수정이 저장·재열기 및 실행 취소에서 유지된다', async () => {
    const content: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '프로젝트 ' },
      { type: 'text', text: '개발', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' 견적서', marks: [{ type: 'textStyle', attrs: { color: '#17375e', fontSize: '12pt' } }] },
    ] }] };
    const editor = createEditor(content), before = editor.getJSON();
    const from = textPosition(editor, '개발'), to = textPosition(editor, '견적서') + '견적서'.length;
    expect(editor.commands.insertContentAt({ from, to }, '운영 계약서')).toBe(true);
    const edited = editor.getJSON();
    expect(editor.state.doc.textContent).toBe('프로젝트 운영 계약서');
    const reopened = await importDocx(await exportDocx(edited));
    expect(text(reopened.content)).toBe('프로젝트 운영 계약서');
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.getJSON()).toEqual(edited);
  });

  it('제목, 문단 간격, 글꼴, 강조와 페이지 나누기를 편집기와 DOCX에서 유지한다', async () => {
    const source: JSONContent = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2, textAlign: 'center', lineHeight: '1.5', spacingBefore: 6, spacingAfter: 12 }, content: [
        { type: 'text', text: '개발 견적서', marks: [{ type: 'bold' }, { type: 'italic' }, { type: 'underline' }, { type: 'strike' }, { type: 'textStyle', attrs: { fontFamily: 'Malgun Gothic', fontSize: '18pt', color: '#17375e', backgroundColor: '#fff2cc' } }] },
      ] },
      { type: 'pageBreak' },
      { type: 'paragraph', attrs: { textAlign: 'right', spacingAfter: 0 }, content: [
        { type: 'text', text: '둘째 페이지' }, { type: 'hardBreak' }, { type: 'text', text: '견적 조건' },
      ] },
    ] };
    const editor = createEditor(source);
    expectSourceAttributes(source, editor.getJSON());
    expect(styledCharacters(editor.getJSON())).toEqual(styledCharacters(source));
    expect(editor.view.dom.querySelectorAll('[data-page-break]')).toHaveLength(1);
    const reopened = await importDocx(await exportDocx(editor.getJSON()));
    expectSourceAttributes(source, reopened.content);
    expect(text(reopened.content)).toBe(text(source));
    const heading = find(reopened.content, 'heading')[0];
    expect(styledCharacters(heading)).toEqual(styledCharacters(source.content![0]));
  });

  it('문서를 바꿀 때 기록을 초기화하면 실행 취소로 이전 문서가 복원되지 않는다', () => {
    const paragraph = (value: string): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });
    const editor = createEditor(paragraph('이전 문서'));
    expect(editor.commands.insertContentAt(1, '수정한 ')).toBe(true);
    expect(editor.can().undo()).toBe(true);
    editor.commands.setContent(paragraph('새 문서'));
    editor.view.updateState(EditorState.create({ schema: editor.schema, doc: editor.state.doc, plugins: editor.state.plugins }));
    expect(editor.commands.undo()).toBe(false);
    expect(editor.state.doc.textContent).toBe('새 문서');
    editor.view.dispatch(closeHistory(editor.state.tr));
    expect(editor.commands.insertContentAt(1, '다음 ')).toBe(true);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.textContent).toBe('새 문서');
    expect(editor.commands.undo()).toBe(false);
  });
});

// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { NodeSelection } from '@tiptap/pm/state';
import { CellSelection, TableMap } from '@tiptap/pm/tables';
import { DocumentFormat } from './extensions';
import { ObjectExtensions } from './objects';
import { TableLayout, EstimateTableView } from './table-editing';
import { installContextEditing } from './context-editing';

const editors: Editor[] = [];
const rangeDescriptors = Object.fromEntries(['getClientRects', 'getBoundingClientRect'].map(name => [name, Object.getOwnPropertyDescriptor(Range.prototype, name)]));
// jsdom omits text Range measurements. Only these native layout reads are stubbed;
// DOM events, selections, table node views, commands and history execute for real.
beforeAll(() => {
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10, toJSON: () => ({}) };
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [rect] },
    getBoundingClientRect: { configurable: true, value: () => rect },
  });
});
afterAll(() => {
  for (const [name, descriptor] of Object.entries(rangeDescriptors)) {
    if (descriptor) Object.defineProperty(Range.prototype, name, descriptor);
    else Reflect.deleteProperty(Range.prototype, name);
  }
});
beforeEach(() => { vi.spyOn(window, 'scrollBy').mockImplementation(() => {}); });
const p = (text: string): JSONContent => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
const table = (): JSONContent => ({ type: 'table', attrs: { width: 240, ooxmlTblPr: '<w:tblPr/>' }, content: Array.from({ length: 3 }, (_, row) => ({
  type: 'tableRow', attrs: { minHeight: '30px' }, content: Array.from({ length: 2 }, (_, col) => ({ type: 'tableCell', attrs: { colwidth: [120], backgroundColor: row === 0 ? '#ddeeff' : null }, content: [p(`${row + 1}행 ${col + 1}열`)] })),
})) });

function create(data = table()) {
  document.body.innerHTML = '<div class="canvas"><div id="context-editor"></div></div><aside><div class="table-actions"></div><div class="split-fields"><input id="paragraph-space"></div></aside>';
  const editor = new Editor({
    element: document.querySelector<HTMLElement>('#context-editor')!,
    extensions: [StarterKit, TableKit.configure({ table: { resizable: true, allowTableNodeSelection: true, View: EstimateTableView } }), DocumentFormat, ...ObjectExtensions, TableLayout],
    content: { type: 'doc', content: [p('앞'), data, p('뒤')] },
  });
  editors.push(editor);
  const toast = vi.fn(), editObject = vi.fn(() => editor.state.selection);
  installContextEditing(editor, { toast, editObject, pageWidth: () => 600 });
  return { editor, toast, editObject, popup: document.querySelector<HTMLElement>('.editor-context-menu')! };
}
function rightClick(target: Element, x = 100, y = 150) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y });
  target.dispatchEvent(event);
  return event;
}
function button(popup: HTMLElement, label: string) {
  const target = Array.from(popup.querySelectorAll('button')).find(item => item.textContent === label);
  expect(target, `context menu button: ${label}`).toBeDefined();
  return target!;
}
function click(popup: HTMLElement, label: string) {
  const target = button(popup, label);
  const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  target.click();
}
function key(value: string) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
}
const selectedTable = (editor: Editor) => editor.state.doc.child(1);
const domCells = (editor: Editor) => Array.from(editor.view.dom.querySelectorAll<HTMLTableCellElement>('td,th'));
const imageNodes = (editor: Editor) => { const result: JSONContent[] = []; editor.state.doc.descendants(node => { if (node.type.name === 'image') result.push(node.toJSON()); }); return result; };

afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('실제 편집기의 우클릭 메뉴', () => {
  it('문서를 불러오는 동안 편집이 잠기면 기존 메뉴와 새 우클릭 모두 문서를 변경하지 않는다', () => {
    const { editor, popup } = create(), before = editor.getJSON();
    rightClick(domCells(editor)[0]);
    editor.setEditable(false, false);
    click(popup, '행 삭제');
    expect(editor.getJSON()).toEqual(before);
    expect(popup.hidden).toBe(true);
    rightClick(domCells(editor)[0]);
    expect(popup.hidden).toBe(true);
    editor.setEditable(true, false);
    rightClick(domCells(editor)[0]);
    expect(popup.hidden).toBe(false);
  });
  it('다른 곳에 커서가 있어도 우클릭한 행을 삭제하고 Undo로 문서 전체를 복원한다', () => {
    const { editor, popup, toast } = create(), before = editor.getJSON();
    editor.commands.setTextSelection(1);
    const target = domCells(editor)[2].querySelector('p')!;
    expect(rightClick(target).defaultPrevented).toBe(true);
    expect(popup.hidden).toBe(false);
    expect(popup.getAttribute('role')).toBe('menu');
    click(popup, '행 삭제');
    expect(popup.hidden).toBe(true);
    expect(selectedTable(editor).childCount).toBe(2);
    expect(selectedTable(editor).textContent).toContain('1행 1열');
    expect(selectedTable(editor).textContent).toContain('3행 2열');
    expect(selectedTable(editor).textContent).not.toContain('2행');
    expect(editor.state.doc.firstChild!.textContent).toBe('앞');
    expect(editor.state.doc.lastChild!.textContent).toBe('뒤');
    expect(toast).not.toHaveBeenCalled();
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
    expect(editor.commands.redo()).toBe(true);
    expect(selectedTable(editor).childCount).toBe(2);
  });

  it('선택한 여러 셀을 우클릭해도 선택 범위를 유지하여 병합하고 다시 나눈다', () => {
    const { editor, popup, toast } = create();
    const map = TableMap.get(selectedTable(editor)), tableStart = editor.state.doc.child(0).nodeSize + 1;
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, tableStart + map.map[0], tableStart + map.map[1])));
    const selection = editor.state.selection;
    expect(domCells(editor).filter(cell => cell.classList.contains('selectedCell'))).toHaveLength(2);
    rightClick(domCells(editor)[1].querySelector('p')!);
    expect(editor.state.selection.eq(selection)).toBe(true);
    expect(button(popup, '셀 병합').disabled).toBe(false);
    expect(button(popup, '병합 해제').disabled).toBe(true);
    click(popup, '셀 병합');
    const merged = selectedTable(editor).child(0);
    expect(merged.childCount).toBe(1);
    expect(merged.child(0).attrs).toMatchObject({ colspan: 2, colwidth: [120, 120], backgroundColor: '#ddeeff' });
    expect(merged.textContent).toContain('1행 1열');
    expect(merged.textContent).toContain('1행 2열');
    rightClick(domCells(editor)[0].querySelector('p')!);
    expect(button(popup, '병합 해제').disabled).toBe(false);
    click(popup, '병합 해제');
    expect(selectedTable(editor).child(0).childCount).toBe(2);
    expect(selectedTable(editor).child(0).child(0).attrs.colspan).toBe(1);
    expect(TableMap.get(selectedTable(editor)).width).toBe(2);
    expect(selectedTable(editor).textContent).toContain('1행 1열');
    expect(selectedTable(editor).textContent).toContain('1행 2열');
    expect(toast).not.toHaveBeenCalled();
  });

  it('셀 안 이미지 속성은 해당 이미지 노드를 선택하고 개체 삭제는 셀의 다른 내용을 보존한다', () => {
    const data = table();
    data.content![1].content![0].content = [{ type: 'paragraph', content: [
      { type: 'text', text: '이미지 앞' },
      { type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgo=', alt: '선택할 이미지', width: 32, height: 24 } },
      { type: 'text', text: '이미지 뒤' },
    ] }];
    const { editor, popup, editObject, toast } = create(data), before = editor.getJSON();
    editor.commands.setTextSelection(1);
    rightClick(editor.view.dom.querySelector('img')!);
    expect(button(popup, '행 삭제')).toBeDefined();
    click(popup, '개체 속성…');
    expect(editObject).toHaveBeenCalledTimes(1);
    const selection = editObject.mock.results[0].value as NodeSelection;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect(selection.node.type.name).toBe('image');
    expect(selection.node.attrs.alt).toBe('선택할 이미지');
    expect(editor.getJSON()).toEqual(before);
    rightClick(editor.view.dom.querySelector('img')!);
    click(popup, '개체 삭제');
    expect(imageNodes(editor)).toHaveLength(0);
    expect(selectedTable(editor).childCount).toBe(3);
    expect(selectedTable(editor).child(1).childCount).toBe(2);
    expect(selectedTable(editor).child(1).child(0).textContent).toBe('이미지 앞이미지 뒤');
    expect(selectedTable(editor).child(1).child(1).textContent).toBe('2행 2열');
    expect(toast).not.toHaveBeenCalled();
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON()).toEqual(before);
  });

  it('방향키는 비활성 명령을 건너뛰고 Home/End로 이동하며 Escape로 편집기에 돌아간다', async () => {
    const { editor, popup } = create(), before = editor.getJSON();
    rightClick(domCells(editor)[0]);
    const enabled = Array.from(popup.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    expect(document.activeElement).toBe(enabled[0]);
    expect(button(popup, '셀 병합').disabled).toBe(true);
    expect(button(popup, '병합 해제').disabled).toBe(true);
    for (const target of enabled.slice(1)) {
      expect(key('ArrowDown').defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(target);
    }
    key('ArrowDown'); expect(document.activeElement).toBe(enabled[0]);
    key('ArrowUp'); expect(document.activeElement).toBe(enabled.at(-1));
    key('Home'); expect(document.activeElement).toBe(enabled[0]);
    key('End'); expect(document.activeElement).toBe(enabled.at(-1));
    key('Escape');
    expect(popup.hidden).toBe(true);
    await vi.waitFor(() => expect(editor.view.hasFocus()).toBe(true));
    expect(editor.getJSON()).toEqual(before);
  });

  it('바깥 클릭 및 문서 스크롤은 열린 메뉴를 닫고 본문 우클릭은 가로채지 않는다', () => {
    const { editor, popup } = create();
    rightClick(domCells(editor)[0]);
    document.querySelector('aside')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(popup.hidden).toBe(true);
    rightClick(domCells(editor)[0]);
    document.querySelector('.canvas')!.dispatchEvent(new Event('scroll'));
    expect(popup.hidden).toBe(true);
    expect(rightClick(editor.view.dom.querySelector('p')!).defaultPrevented).toBe(false);
    expect(popup.hidden).toBe(true);
  });
});

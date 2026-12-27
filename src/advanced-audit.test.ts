// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import { Editor, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { importDocx, exportDocx } from './docx'
import { DocumentFormat, PageBreak } from './extensions'
import { ObjectExtensions } from './objects'
import { ReviewExtensions, addComment } from './review'
import { installAdvancedEditing, exportWithParts } from './advanced-ui'
import { readDocumentParts } from './document-parts'
import { applyDocumentTools } from './document-tools'
import { createAdvancedFixture, ADVANCED_MARKERS } from './advanced-fixture'

const editors: Editor[] = []
const extensions = () => [StarterKit, TableKit, TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), PageBreak, DocumentFormat, ...ObjectExtensions, ...ReviewExtensions]
const plain = (node: JSONContent): string => node.text ?? (node.content ?? []).map(plain).join('')
const fixture = () => createAdvancedFixture(new Uint8Array(readFileSync('public/document-icon-32.png')))
let sampleDocument: JSONContent
beforeAll(async () => { sampleDocument = (await importDocx(await fixture())).content })
afterEach(() => { editors.splice(0).forEach(editor => editor.destroy()); document.body.replaceChildren(); vi.restoreAllMocks() })

describe('새 편집 기능의 저장 경계', () => {
  it('구역 속성은 생략된 여백을 현재 구역 값으로 표시하고 무변경 적용은 원본을 보존한다',async()=>{
    Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true}});
    Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.open=false;this.dispatchEvent(new Event('close'))}});
    const xml='<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:headerReference w:type="default" r:id="rIdHeader"/><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/><w:cols w:num="2"/></w:sectPr>';
    document.body.innerHTML='<div class="tabs"></div><aside class="inspector"></aside><div class="document-wrap"><div id="editor"></div></div>';
    const editor=new Editor({element:document.querySelector<HTMLElement>('#editor')!,extensions:extensions(),content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'구역'}]},{type:'sectionBreak',attrs:{xml}}]}});editors.push(editor);
    const toast=vi.fn();const actions=installAdvancedEditing(editor,{getSource:()=>undefined,getPage:()=>({width:240,height:180,marginTop:17,marginBottom:18,marginLeft:19,marginRight:20}),extensions,toast});
    const pos=editor.state.doc.child(0).nodeSize;editor.commands.setNodeSelection(pos);
    const before=editor.getJSON(),couldUndo=editor.can().undo();actions['object-edit']();
    let inputs=Array.from(document.querySelectorAll<HTMLInputElement>('.advanced-dialog input'));
    expect(inputs.map(i=>Number(i.value))).toEqual([210.01,297,17,18,19,20]);
    document.querySelector<HTMLFormElement>('.advanced-dialog form')!.dispatchEvent(new Event('submit',{cancelable:true}));
    expect(editor.getJSON()).toEqual(before);expect(editor.can().undo()).toBe(couldUndo);
    actions['object-edit']();inputs=Array.from(document.querySelectorAll<HTMLInputElement>('.advanced-dialog input'));inputs[0].value='300';
    document.querySelector<HTMLFormElement>('.advanced-dialog form')!.dispatchEvent(new Event('submit',{cancelable:true}));
    const changed=String(editor.state.doc.nodeAt(pos)!.attrs.xml);
    expect(changed).toContain('rIdHeader');expect(changed).toContain('continuous');expect(changed).toContain('w:num="2"');expect(changed).toContain('landscape');
    editor.commands.undo();expect(editor.getJSON()).toEqual(before);expect(toast).not.toHaveBeenCalled();
  });

  it('머리말 간 이동 후 실행 취소로 다른 머리말 내용이 섞이지 않는다', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.open = true } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')) } })
    const sourceZip = await JSZip.loadAsync(await fixture())
    const rels = await sourceZip.file('word/_rels/document.xml.rels')!.async('string')
    sourceZip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdSecondHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/></Relationships>'))
    sourceZip.file('word/header2.xml', '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>SECOND HEADER</w:t></w:r></w:p></w:hdr>')
    const source = await sourceZip.generateAsync({ type: 'uint8array' })
    const original = source.slice(), imported = await importDocx(source)
    document.body.innerHTML = '<div class="tabs"></div><aside class="inspector"></aside><div class="document-wrap"><div id="editor"></div></div>'
    const editor = new Editor({ element: document.querySelector<HTMLElement>('#editor')!, extensions: extensions(), content: imported.content }); editors.push(editor)
    const actions = installAdvancedEditing(editor, { getSource: () => source, extensions, toast: () => {} })
    await actions.header()
    const part = (document.querySelector('.part-editor .tiptap') as HTMLElement & { editor: Editor }).editor
    expect(part.state.doc.textContent).toContain('HEADER: advanced fixture')
    const select = document.querySelector<HTMLSelectElement>('.part-dialog select')!
    select.value = 'word/header2.xml'; select.dispatchEvent(new Event('change'))
    expect(part.state.doc.textContent).toBe('SECOND HEADER')
    part.commands.undo()
    expect(part.state.doc.textContent).toBe('SECOND HEADER')
    document.querySelector<HTMLFormElement>('.part-dialog form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    const saved = await exportWithParts(editor.getJSON(), { source, page: imported.page })
    expect(plain((await readDocumentParts(saved)).find(item => item.path === 'word/header2.xml')!.content)).toBe('SECOND HEADER')
    expect(source).toEqual(original)
    editor.commands.undo()
    expect(editor.state.doc.attrs.parts).toBeNull()
  })

  it('AI가 수정하는 제목에 보존 개체가 있으면 적용 전에 거부한다', () => {
    const input = structuredClone(sampleDocument)
    input.content![1].content!.push({ type: 'ooxmlInline', attrs: { kind: 'field', xml: '<w:fldSimple xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" w:instr="DATE"/>' } })
    const before = structuredClone(input)
    expect(() => applyDocumentTools(input, [{ name: 'update_paragraph', arguments: { id:'block_2', text: '새 제목' } }])).toThrow()
    expect(input).toEqual(before)
  })


  it('보존된 콘텐츠 컨트롤 안의 댓글 ID와 새 댓글 ID가 충돌하지 않는다', async () => {
    const zip = await JSZip.loadAsync(await fixture()), namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    const xml = new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'), 'application/xml')
    const anchor = xml.getElementsByTagNameNS(namespace, 'commentRangeStart')[0].parentElement!
    const wrapper = xml.createElementNS(namespace, 'w:sdt'), content = xml.createElementNS(namespace, 'w:sdtContent')
    anchor.replaceWith(wrapper); wrapper.append(content); content.append(anchor)
    zip.file('word/document.xml', new XMLSerializer().serializeToString(xml))
    const source = await zip.generateAsync({ type: 'uint8array' }), imported = await importDocx(source)
    const editor = new Editor({ extensions: extensions(), content: imported.content }); editors.push(editor)
    addComment(editor, { from: 1, to: 3, text: '새로운 독립 메모', author: '다른 작성자' })
    const saved = await JSZip.loadAsync(await exportDocx(editor.getJSON(), { source, page: imported.page }))
    const comments = await saved.file('word/comments.xml')!.async('string')
    expect(comments).toContain(ADVANCED_MARKERS.comment)
    expect(comments).toContain('새로운 독립 메모')
  })
})

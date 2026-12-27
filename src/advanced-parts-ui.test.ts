// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { Editor, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import TextAlign from '@tiptap/extension-text-align'
import { DocumentFormat, PageBreak } from './extensions'
import { ObjectExtensions } from './objects'
import { ReviewExtensions } from './review'
import { exportDocx, importDocx } from './docx'
import { installAdvancedEditing } from './advanced-ui'
import { setLanguage } from './ui-language'
import * as partsApi from './document-parts'
import * as pagination from './pagination'

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const editors:Editor[]=[]
const extensions=()=>[StarterKit,TableKit,TextStyleKit,TextAlign.configure({types:['paragraph','heading']}),DocumentFormat,PageBreak,...ObjectExtensions,...ReviewExtensions]
const paragraph=(text:string):JSONContent=>({type:'paragraph',content:[{type:'text',text}]})
const content=(text:string):JSONContent=>({type:'doc',content:[paragraph(text)]})
const submit=()=>document.querySelector<HTMLFormElement>('.part-dialog form')!.dispatchEvent(new Event('submit',{cancelable:true}))
const currentPart=()=> (document.querySelector('.part-editor .tiptap') as HTMLElement&{editor:Editor}).editor
const selectPart=(path:string)=>{const select=document.querySelector<HTMLSelectElement>('.part-dialog select')!;select.value=path;select.dispatchEvent(new Event('change'));return select}
function mount(doc:JSONContent,source?:Uint8Array){
  document.body.innerHTML='<div class="tabs"></div><aside class="inspector"></aside><div class="document-wrap"><div id="editor"></div></div>'
  const editor=new Editor({element:document.querySelector<HTMLElement>('#editor')!,extensions:extensions(),content:doc});editors.push(editor)
  const toast=vi.fn(),actions=installAdvancedEditing(editor,{getSource:()=>source,extensions,toast})
  return {editor,actions,toast,setSource:(value:Uint8Array|undefined)=>{source=value;document.dispatchEvent(new Event('document-loaded'))}}
}
let source:Uint8Array,imported:Awaited<ReturnType<typeof importDocx>>
beforeAll(async()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.open=true}})
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.open=false;this.dispatchEvent(new Event('close'))}})
  const zip=await JSZip.loadAsync(await exportDocx(content('fixture')))
  const first='<w:headerReference w:type="default" r:id="rHd"/><w:headerReference w:type="first" r:id="rHf"/><w:headerReference w:type="even" r:id="rHe"/><w:footerReference w:type="default" r:id="rFd"/><w:titlePg/>'
  zip.file('word/document.xml',`<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:pPr><w:sectPr>${first}</w:sectPr></w:pPr><w:r><w:t>FIRST</w:t></w:r></w:p><w:p><w:pPr><w:sectPr><w:pgNumType w:start="2"/></w:sectPr></w:pPr><w:r><w:t>SECOND</w:t></w:r></w:p><w:p><w:r><w:t>THIRD</w:t></w:r></w:p><w:sectPr><w:pgNumType w:start="3"/></w:sectPr></w:body></w:document>`)
  let rels=await zip.file('word/_rels/document.xml.rels')!.async('string')
  for(const [id,path,text,kind]of [['rHd','header1','공유 기본 머리말','header'],['rHf','header2','첫 쪽 머리말','header'],['rHe','header3','짝수 쪽 머리말','header'],['rFd','footer1','공유 꼬리말','footer']]){
    rels=rels.replace('</Relationships>',`<Relationship Id="${id}" Type="${R}/${kind}" Target="${path}.xml"/></Relationships>`)
    const tag=kind==='header'?'hdr':'ftr';zip.file(`word/${path}.xml`,`<w:${tag} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${tag}>`)
  }
  rels=rels.replace('</Relationships>',`<Relationship Id="rSettingsParts" Type="${R}/settings" Target="parts-settings.xml"/></Relationships>`)
  zip.file('word/parts-settings.xml',`<w:settings xmlns:w="${W}"><w:evenAndOddHeaders/></w:settings>`)
  // The base exporter currently has no settings relation, but do not depend on it.
  const relDoc=new DOMParser().parseFromString(rels,'application/xml')
  for(const relation of Array.from(relDoc.documentElement.children))if(relation.getAttribute('Type')===`${R}/settings`&&relation.getAttribute('Id')!=='rSettingsParts')relation.remove()
  zip.file('word/_rels/document.xml.rels',new XMLSerializer().serializeToString(relDoc))
  source=await zip.generateAsync({type:'uint8array'});imported=await importDocx(source)
})
afterEach(()=>{editors.splice(0).forEach(editor=>editor.destroy());document.body.replaceChildren();vi.restoreAllMocks()})

describe('구역별 머리말·꼬리말 UI',()=>{
  it('영어 미리보기 오류는 원본 진단에 포함된 한글 파일명을 보존한다',async()=>{
    setLanguage('en',false)
    try{
      const detail='Missing: 문서 · 저장 · 열.docx'
      vi.spyOn(partsApi,'readDocumentPartCatalog').mockRejectedValueOnce(new Error(detail))
      const {toast}=mount(content('본문'),source)
      await vi.waitFor(()=>expect(toast).toHaveBeenCalledWith('Couldn’t prepare the header and footer preview. '+detail,true))
    }finally{setLanguage('ko',false)}
  })
  it('영어 메모 오류를 보여도 선택하지 않은 문서와 입력 중인 메모를 바꾸지 않는다',()=>{
    setLanguage('en',false)
    try{
      const {editor,actions,toast}=mount(content('행 · 저장 · 열'))
      const before=editor.getJSON()
      editor.commands.setTextSelection(1)
      actions.comment()
      const input=document.querySelector<HTMLTextAreaElement>('.advanced-dialog textarea')!
      input.value='메모 · 저장 · 그림'
      input.form!.dispatchEvent(new Event('submit',{cancelable:true}))
      expect(toast).toHaveBeenCalledWith('Select text or an object to comment on.',true)
      expect(input.value).toBe('메모 · 저장 · 그림')
      expect(editor.getJSON()).toEqual(before)
      input.closest('dialog')!.close()
    }finally{setLanguage('ko',false)}
  })
  it('쪽 번호 필드를 삽입하고 취소·적용·문서 실행 취소로 복원한다',async()=>{
    const {editor,actions}=mount(content('본문')),before=editor.getJSON();await actions.footer();
    const click=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('.part-toolbar button')).find(button=>button.textContent===label)!.click();
    click('쪽 번호');expect(currentPart().view.dom.querySelector('[data-page-field="PAGE"]')).not.toBeNull();
    click('실행 취소');expect(currentPart().view.dom.querySelector('[data-page-field]')).toBeNull();
    click('쪽 번호');currentPart().commands.insertContent(' / ');click('전체 쪽 수');submit();
    const added=editor.state.doc.attrs.parts[0];expect(added.path).toBe('word/footer1.xml');
    expect(JSON.stringify(added.content)).toContain('NUMPAGES');expect(JSON.stringify(added.content)).toContain('PAGE');
    editor.commands.undo();expect(editor.getJSON()).toEqual(before);
  })
  it('첫 페이지와 현재 구역의 짝수 쪽, 상속된 기본 영역을 선택한다',async()=>{
    const {editor,actions}=mount(imported.content,source)
    await actions.header();expect(currentPart().getText()).toBe('첫 쪽 머리말');submit()
    let second=0,third=0
    editor.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&node.textContent==='SECOND')second=pos+1;if(node.type.name==='paragraph'&&node.textContent==='THIRD')third=pos+1})
    editor.commands.setTextSelection(second);await actions.header();expect(currentPart().getText()).toBe('짝수 쪽 머리말');submit()
    editor.commands.setTextSelection(third);await actions.header();expect(currentPart().getText()).toBe('공유 기본 머리말');expect(document.querySelector('[data-part-impact]')!.textContent).toContain('구역 3');submit()
    await actions.footer();expect(currentPart().getText()).toBe('공유 꼬리말');submit()
  })

  it('현재 커서의 물리 페이지 문맥을 사용하고 없는 영역을 다른 항목으로 대체하지 않는다',async()=>{
    vi.spyOn(pagination,'paginationPartContext').mockReturnValue({sectionIndex:0,pageIndex:1,pageNumber:2,firstPage:false})
    const {actions}=mount(imported.content,source)
    await actions.header();expect(currentPart().getText()).toBe('짝수 쪽 머리말');submit()
    vi.mocked(pagination.paginationPartContext).mockReturnValue({sectionIndex:0,pageIndex:0,pageNumber:1,firstPage:true})
    await actions.footer()
    expect(document.querySelector<HTMLSelectElement>('.part-dialog select')!.value).toBe('')
    expect(currentPart().isEditable).toBe(false);expect(currentPart().getText()).toBe('')
    expect(document.querySelector('[data-part-impact]')!.textContent).toContain('연결된 영역이 없습니다')
  })

  it('항목을 둘러보고 무변경 적용하면 본문과 실행 취소 기록을 그대로 둔다',async()=>{
    const {editor,actions}=mount(imported.content,source),before=editor.getJSON(),couldUndo=editor.can().undo()
    await actions.header();selectPart('word/header1.xml');selectPart('word/header3.xml');selectPart('word/header2.xml');submit()
    expect(editor.getJSON()).toEqual(before);expect(editor.can().undo()).toBe(couldUndo)
  })

  it('공유 영역의 한 번의 변경만 저장하고 실행 취소·다시 실행한다',async()=>{
    const {editor,actions}=mount(imported.content,source),before=editor.getJSON()
    await actions.header();selectPart('word/header1.xml')
    expect(document.querySelector('[data-part-impact]')!.textContent).toContain('구역 1 · 기본, 구역 2 · 기본, 구역 3 · 기본')
    currentPart().commands.setContent(content('바꾼 공유 머리말'));selectPart('word/header3.xml');submit()
    expect(editor.state.doc.attrs.parts).toHaveLength(1);expect(editor.state.doc.attrs.parts[0].path).toBe('word/header1.xml')
    const changed=editor.getJSON();editor.commands.undo();expect(editor.getJSON()).toEqual(before);editor.commands.redo();expect(editor.getJSON()).toEqual(changed)
  })

  it('편집 후 원래 내용으로 복원하면 불필요한 override를 남기지 않는다',async()=>{
    const {editor,actions}=mount(imported.content,source),before=editor.getJSON()
    await actions.header();const original=currentPart().getJSON();currentPart().commands.setContent(content('임시 수정'))
    selectPart('word/header1.xml');selectPart('word/header2.xml');currentPart().commands.setContent(original);submit()
    expect(editor.getJSON()).toEqual(before)
  })

  it('한글 조합 중 적용·항목 이동을 막고 조합 종료 후 한 번 적용한다',async()=>{
    const {editor,actions,toast}=mount(content('새 본문'))
    await actions.header();const form=document.querySelector<HTMLFormElement>('.part-dialog form')!
    currentPart().commands.setContent(content('한글 머리말'));form.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));submit()
    expect(editor.state.doc.attrs.parts).toBeNull();expect(document.querySelector('.part-dialog')).not.toBeNull();expect(toast).toHaveBeenCalledWith('한글 입력을 마친 뒤 적용하세요.')
    form.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));submit()
    expect(editor.state.doc.attrs.parts).toHaveLength(1)
  })

  it('초기 준비 Promise를 즉시 등록하고 모든 항목과 신규 기본 override를 bank에서 렌더링한다',async()=>{
    const register=vi.spyOn(pagination,'setPaginationParts')
    const {editor}=mount(imported.content,source)
    expect(register).toHaveBeenCalledTimes(1);const pending=register.mock.calls[0][1]
    const ready=await pending;expect(ready.elements.size).toBe(4)
    expect(Array.from(ready.elements.keys())).toEqual(expect.arrayContaining(['word/header1.xml','word/header2.xml','word/header3.xml','word/footer1.xml']))
    expect(document.querySelector('.document-part-bank')!.hasAttribute('hidden')).toBe(false)
    for(const element of ready.elements.values()){expect(element.classList.contains('tiptap')).toBe(true);expect(element.closest('.document-part')!.getAttribute('data-part-path')).toBeTruthy()}
    editor.destroy();editors.splice(editors.indexOf(editor),1)
    register.mockClear();const blank=mount(content('본문'))
    blank.editor.view.dispatch(blank.editor.state.tr.setDocAttribute('parts',[{path:'word/header1.xml',content:content('복구한 새 머리말')}]))
    const recovered=await register.mock.calls.at(-1)![1]
    expect(recovered.elements.get('word/header1.xml')!.textContent).toBe('복구한 새 머리말')
  })

  it('늦게 끝난 이전 문서의 bank가 새 문서를 덮어쓰지 않는다',async()=>{
    const catalog=(text:string):partsApi.DocumentPartCatalog=>({parts:[{path:'word/header1.xml',kind:'header',content:content(text),warnings:[]}],relationships:{},evenAndOddHeaders:false,warnings:[]})
    let resolveOld!:(value:partsApi.DocumentPartCatalog)=>void
    vi.spyOn(partsApi,'readDocumentPartCatalog').mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce(catalog('새 문서 머리말'))
    const register=vi.spyOn(pagination,'setPaginationParts'),{setSource}=mount(content('본문'),new Uint8Array([1]))
    const previous=register.mock.calls[0][1];setSource(new Uint8Array([2]));await register.mock.calls.at(-1)![1]
    resolveOld(catalog('이전 문서 머리말'));await previous
    expect(document.querySelector('.document-part-bank')!.textContent).toBe('새 문서 머리말')
  })
})

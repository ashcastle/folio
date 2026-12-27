// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import type { JSONContent } from '@tiptap/core'
import { DEFAULT_PAGE, importDocx, exportDocx } from './docx'
import { rememberDocxLayout, patchDocxText } from './docx-text-edits'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml')
const words = (content: JSONContent): JSONContent[] => content.type === 'text' ? [content] : (content.content ?? []).flatMap(words)
const fixture = async () => {
  const data = new Uint8Array(readFileSync('tests/fixtures/document-layout-reference.docx'))
  const result = await importDocx(data)
  rememberDocxLayout(result.source, result.content, result.page)
  return result
}
const main = async (bytes: Uint8Array) => (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')

describe('DOCX text-only edits keep imported layout', () => {
  it('does not rebuild the table, inherited styles, sections or drawings for a title edit', async () => {
    const { content, source, page } = await fixture()
    const before = parse(await main(source))
    const heading = words(content).find(n => n.text?.includes('비교'))!
    heading.text = heading.text!.replace('비교', '대조')
    const saved = await exportDocx(content, { source, page })
    const after = parse(await main(saved))
    expect(after.documentElement.textContent).toContain('한글 문서 보존 대조')
    for (const tag of ['tbl', 'sectPr', 'drawing', 'tblGrid']) {
      const parts = (d: Document) => Array.from(d.getElementsByTagNameNS(W, tag), n => n.outerHTML)
      expect(parts(before).length).toBeGreaterThan(0)
      expect(parts(after)).toEqual(parts(before))
    }
    const zip = await JSZip.loadAsync(saved)
    const original = await JSZip.loadAsync(source)
    expect(Object.keys(zip.files).sort()).toEqual(Object.keys(original.files).sort())
    for (const name of Object.keys(original.files)) {
      if (['word/document.xml','word/settings.xml'].includes(name)) continue
      expect(await zip.file(name)!.async('base64')).toBe(await original.file(name)!.async('base64'))
    }
    const cell = words(content).find(n => n.text === '설계')!
    cell.text = ' 연구 & 개발 '
    const more = parse(await main(await exportDocx(content, { source, page })))
    const changed = Array.from(more.getElementsByTagNameNS(W, 't')).find(t => t.textContent === cell.text)
    expect(changed?.getAttribute('xml:space')).toBe('preserve')
    expect(more.documentElement.textContent).toContain('한글 문서 보존 대조')
  })
  it('returns identical bytes after undo or Save As and still writes later format and page changes', async () => {
    const { content, source, page } = await fixture()
    const title = words(content)[0], original = title.text!
    title.text = 'temporary'
    title.text = original
    const saved = await exportDocx(content, { source, page })
    expect(saved).not.toBe(source)
    expect(saved).toEqual(source)
    title.marks = [{type:'italic'}]
    title.text = '서식과 용지'
    const adjusted = { ...page, marginLeft: 33 }
    expect(patchDocxText(parse(await main(source)), source, content, page)).toBe(false)
    const reopened = await importDocx(await exportDocx(content, {source,page:adjusted}))
    expect(words(reopened.content)[0].text).toBe('서식과 용지')
    expect(words(reopened.content)[0].marks?.some(m=>m.type==='italic')).toBe(true)
    expect(reopened.page.marginLeft).toBeCloseTo(33,1)
  })
  it('validates repeated runs and the complete source before writing anything', () => {
    const original = new Uint8Array([1])
    const content: JSONContent = {type:'doc', content:['same','same','tail'].map(text=>({type:'paragraph',content:[{type:'text',text}]}))}
    rememberDocxLayout(original,content,DEFAULT_PAGE)
    const model = words(content)
    model[1].text = 'different'
    const frame = (values: string[]) => parse(`<w:document xmlns:w="${W}"><w:body>${values.map(s=>`<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`)
    const valid = frame(['same','same','tail'])
    expect(patchDocxText(valid,original,content,DEFAULT_PAGE)).toBe('patched')
    expect(valid.documentElement.textContent).toBe('samedifferenttail')
    const wrong = frame(['same','same','last mismatch'])
    expect(patchDocxText(wrong,original,content,DEFAULT_PAGE)).toBe(false)
    expect(wrong.documentElement.textContent).toBe('samesamelast mismatch')
    for (const [source,page] of [[original.slice(),DEFAULT_PAGE],[original,{...DEFAULT_PAGE,width:500}]] as const)
      expect(patchDocxText(frame(['same','same','tail']),source,content,page)).toBe(false)
    model[1].text = 'a\tb'
    expect(patchDocxText(frame(['same','same','tail']),original,content,DEFAULT_PAGE)).toBe(false)
  })
})


it('keeps script runs split by the producer, including spaces and non-BMP text',()=>{
  const words=['본문',': ','한글',' / ','Latin ©','문장']
  const run=(s:string)=>`<w:r><w:rPr><w:sz w:val="21"/></w:rPr><w:t>${s}</w:t></w:r>`
  const sample=(inner:string)=>parse(`<w:document xmlns:w="${W}"><w:body><w:p>${inner}</w:p></w:body></w:document>`)
  const original=new Uint8Array([1])
  const leaf={type:'text',text:words.join('')}
  const model={type:'doc',content:[{type:'paragraph',content:[leaf]}]}
  rememberDocxLayout(original,model,DEFAULT_PAGE)
  const source=words.map(run).join('')
  for(const edit of ['본문: 한글 / English 🤝문장','본문:  한글 변경 문장','본문: 한글 / Latin ©문장!','더 짧게','본문']){
    leaf.text=edit
    const doc=sample(source)
    expect(patchDocxText(doc,original,model,DEFAULT_PAGE)).toBe('patched')
    expect(doc.documentElement.textContent).toBe(edit)
    expect(doc.getElementsByTagNameNS(W,'rPr')).toHaveLength(words.length)
  }
  for(const barrier of ['</w:p><w:p>','<w:bookmarkStart w:id="1" w:name="a"/>','<w:r><w:br/></w:r>']){
    const doc=sample(run(words[0])+barrier+words.slice(1).map(run).join(''))
    expect(patchDocxText(doc,original,model,DEFAULT_PAGE)).toBe(false)
    expect(doc.documentElement.textContent).toBe(words.join(''))
  }
  const different=sample(source.replace('w:val="21"','w:val="20"'))
  expect(patchDocxText(different,original,model,DEFAULT_PAGE)).toBe(false)
})


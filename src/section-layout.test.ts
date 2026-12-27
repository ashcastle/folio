// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { Editor, getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import JSZip from 'jszip'
import { DocumentFormat } from './extensions'
import { ObjectExtensions } from './objects'
import { exportDocx, importDocx } from './docx'
import { DEFAULT_PAGE, documentSections, readSectionProperties, sectionAt, validatedSectionPage, writeSectionProperties, type PageSettings, type SectionBreakType } from './section-layout'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const extensions = [StarterKit, TableKit, TextStyleKit, DocumentFormat, ...ObjectExtensions]
const schema = getSchema(extensions)
const paragraph = (text = '본문'): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const sectionXml = (page: PageSettings, type?: SectionBreakType) => writeSectionProperties(`<w:sectPr xmlns:w="${W}">${type ? `<w:type w:val="${type}"/>` : ''}</w:sectPr>`, page)
const marker = (page: PageSettings, type?: SectionBreakType): JSONContent => ({ type: 'sectionBreak', attrs: { xml: sectionXml(page, type), page: { width: 1, height: 2 } } })
const landscape = { ...DEFAULT_PAGE, width: 297, height: 210, marginLeft: 25, marginRight: 25 }
const pm = (content: JSONContent[], attrs: Record<string, unknown> = {}) => schema.nodeFromJSON({ type: 'doc', attrs, content })
const closePage = (actual: PageSettings, expected: PageSettings) => { for (const key of Object.keys(expected) as (keyof PageSettings)[]) expect(actual[key], key).toBeCloseTo(expected[key], 1) }
const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.destroy()))

describe('section layout model', () => {
  it('assigns XML to the preceding section and start type to the current section', () => {
    const doc = pm([paragraph('앞'), marker(DEFAULT_PAGE, 'continuous'), paragraph('뒤')], { sectionXml: sectionXml(landscape, 'oddPage') })
    const [first, last] = documentSections(doc, landscape)
    expect(first).toMatchObject({ index: 0, from: 0, to: 3, startBreakPos: undefined, endBreakPos: 3, breakType: 'continuous' })
    expect(last).toMatchObject({ index: 1, from: 4, to: 7, startBreakPos: 3, breakType: 'oddPage' })
    expect(last.endBreakPos).toBeUndefined()
    closePage(first.page, DEFAULT_PAGE)
    closePage(last.page, landscape)
    expect(sectionAt(doc, 3, landscape)).toBe(first)
    expect(sectionAt(doc, 4, landscape)).toBe(last)
    expect(sectionAt(doc, -10, landscape)).toBe(first)
    expect(sectionAt(doc, 1000, landscape)).toBe(last)
  })

  it('finds nested list markers and selects the following item in the same list', () => {
    const doc = pm([{ type: 'bulletList', content: [
      { type: 'listItem', content: [paragraph('앞'), marker(DEFAULT_PAGE, 'nextPage')] },
      { type: 'listItem', content: [paragraph('뒤')] },
    ] }], { sectionXml: sectionXml(landscape, 'continuous') })
    let breakPos = -1, nextTextPos = -1
    doc.descendants((node, pos) => { if (node.type.name === 'sectionBreak') breakPos = pos; if (node.isText && node.text === '뒤') nextTextPos = pos })
    const [first, last] = documentSections(doc, landscape)
    expect(first.endBreakPos).toBe(breakPos)
    expect(last.startBreakPos).toBe(breakPos)
    expect(last.from).toBe(breakPos + 1)
    expect(sectionAt(doc, breakPos, landscape).index).toBe(0)
    expect(sectionAt(doc, nextTextPos, landscape).index).toBe(1)
    expect(last.breakType).toBe('continuous')
  })

  it('keeps empty initial and final sections and defaults omitted type to nextPage', () => {
    const doc = pm([marker(DEFAULT_PAGE), paragraph(), marker(landscape)])
    const sections = documentSections(doc, DEFAULT_PAGE)
    expect(sections).toHaveLength(3)
    expect(sections[0]).toMatchObject({ from: 0, to: 0, breakType: 'nextPage' })
    expect(sections[2].from).toBe(doc.content.size)
    expect(sections[2].to).toBe(doc.content.size)
    expect(sectionAt(doc, doc.content.size, DEFAULT_PAGE).index).toBe(2)
  })

  it('inherits omitted continuous geometry from the following section and ignores historical settings', () => {
    const xml = `<w:sectPr xmlns:w="${W}"><w:type w:val="continuous"/><w:pgMar w:left="720"/><w:sectPrChange><w:sectPr><w:type w:val="evenPage"/><w:pgSz w:w="100" w:h="100"/></w:sectPr></w:sectPrChange></w:sectPr>`
    const doc = pm([paragraph(), { type: 'sectionBreak', attrs: { xml } }, paragraph()], { sectionXml: sectionXml(landscape) })
    const first = documentSections(doc, landscape)[0]
    closePage(first.page, { ...landscape, marginLeft: 12.7 })
    expect(first.breakType).toBe('continuous')
    expect(first.xml).toBe(xml)
  })

  it('uses document overrides without altering the caller baseline and refreshes on undo', () => {
    const editor = new Editor({ extensions, content: { type: 'doc', attrs: { sectionXml: sectionXml(DEFAULT_PAGE, 'evenPage') }, content: [paragraph()] } })
    editors.push(editor)
    const before = documentSections(editor.state.doc, DEFAULT_PAGE)
    editor.view.dispatch(editor.state.tr.setDocAttribute('sectionPage', landscape))
    expect(documentSections(editor.state.doc, DEFAULT_PAGE)[0].page).toEqual(landscape)
    expect(documentSections(editor.state.doc, DEFAULT_PAGE)[0].breakType).toBe('evenPage')
    expect(editor.getJSON().attrs?.sectionXml).toBe(sectionXml(DEFAULT_PAGE, 'evenPage'))
    editor.commands.undo()
    expect(editor.state.doc.attrs.sectionPage).toBeNull()
    expect(documentSections(editor.state.doc, DEFAULT_PAGE)[0].page).toEqual(before[0].page)
    expect(DEFAULT_PAGE.width).toBe(210)
  })

  it('refreshes cached geometry when the final-page fallback changes', () => {
    const doc = pm([paragraph()])
    expect(documentSections(doc, DEFAULT_PAGE)[0].page.width).toBe(210)
    expect(documentSections(doc, landscape)[0].page.width).toBe(297)
  })

  it('rejects impossible resolved section geometry before it reaches DOM layout', () => {
    for (const properties of ['<w:pgSz w:w="0"/>', '<w:pgMar w:left="50000"/>']) {
      const doc = pm([{ type: 'sectionBreak', attrs: { xml: `<w:sectPr xmlns:w="${W}">${properties}</w:sectPr>` } }, paragraph()])
      expect(() => documentSections(doc, DEFAULT_PAGE)).toThrow('용지')
    }
    expect(() => documentSections(pm([paragraph()]), { ...DEFAULT_PAGE, height: 0 })).toThrow('용지')
  })

  it('validates complete overrides and rejects malformed or unsafe section XML', () => {
    expect(validatedSectionPage(null)).toBeUndefined()
    for (const value of [{ width: 210 }, { ...DEFAULT_PAGE, width: NaN }, { ...DEFAULT_PAGE, height: Infinity }, { ...DEFAULT_PAGE, marginLeft: -1 }, { ...DEFAULT_PAGE, width: 10 }]) expect(() => validatedSectionPage(value)).toThrow()
    for (const value of ['<w:p/>', '<w:sectPr/><w:sectPr/>', '<x:sectPr xmlns:x="urn:wrong"/>', '<!DOCTYPE sectPr><w:sectPr/>', '<w:sectPr>', 'text<w:sectPr/>']) expect(() => readSectionProperties(value)).toThrow()
  })

  it('changes only geometry and retains type, columns and margin metadata', () => {
    const input = `<w:sectPr xmlns:w="${W}" w:rsidR="1234"><w:type w:val="evenPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:header="456" w:footer="789" w:gutter="123"/><w:cols w:num="2"/><w:docGrid w:linePitch="360"/></w:sectPr>`
    const output = writeSectionProperties(input, landscape)
    closePage({ ...DEFAULT_PAGE, ...readSectionProperties(output).page }, landscape)
    expect(readSectionProperties(output).breakType).toBe('evenPage')
    const xml = new DOMParser().parseFromString(output, 'application/xml')
    expect(xml.documentElement.getAttributeNS(W, 'rsidR')).toBe('1234')
    expect(xml.getElementsByTagNameNS(W, 'cols')[0].getAttributeNS(W, 'num')).toBe('2')
    expect(xml.getElementsByTagNameNS(W, 'pgMar')[0].getAttributeNS(W, 'header')).toBe('456')
    expect(xml.getElementsByTagNameNS(W, 'pgMar')[0].getAttributeNS(W, 'gutter')).toBe('123')
  })
})

async function fixture(body: string) {
  const zip = new JSZip()
  zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}
const bodyXml = async (bytes: Uint8Array) => new DOMParser().parseFromString(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string'), 'application/xml')
const pXml = (text: string, section = '') => `<w:p>${section ? `<w:pPr>${section}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`

describe('DOCX section state and geometry preservation', () => {
  it('preserves final section XML through the editor and saving without a source package', async () => {
    const final = `<w:sectPr xmlns:w="${W}"><w:type w:val="continuous"/><w:pgSz w:w="16838" w:h="11906"/><w:cols w:num="2"/><w:sectPrChange><w:sectPr><w:pgSz w:w="100" w:h="100"/></w:sectPr></w:sectPrChange></w:sectPr>`
    const imported = await importDocx(await fixture(pXml('앞', sectionXml(DEFAULT_PAGE)) + pXml('뒤') + final))
    closePage(imported.page, { ...landscape, marginLeft: 20, marginRight: 20 })
    const editor = new Editor({ extensions, content: imported.content }); editors.push(editor)
    expect(editor.getJSON().attrs?.sectionXml).toContain('sectPrChange')
    expect(editor.state.doc.attrs.sectionPage).toBeNull()
    const saved = await exportDocx(editor.getJSON())
    const reopened = await importDocx(saved)
    expect(readSectionProperties(reopened.content.attrs?.sectionXml).breakType).toBe('continuous')
    expect(reopened.content.attrs?.sectionXml).toContain('w:num="2"')
    expect(reopened.content.attrs?.sectionXml).toContain('sectPrChange')
    closePage(reopened.page, imported.page)
  })

  it('keeps legacy source fallback, existing page options, and gives sectionPage override priority', async () => {
    const imported = await importDocx(await fixture(pXml('본문') + sectionXml(DEFAULT_PAGE, 'oddPage')))
    const legacy = { ...imported.content, attrs: undefined }
    const optionsSaved = await importDocx(await exportDocx(legacy, { source: imported.source, page: landscape }))
    closePage(optionsSaved.page, landscape)
    expect(readSectionProperties(optionsSaved.content.attrs?.sectionXml).breakType).toBe('oddPage')
    const custom = { ...DEFAULT_PAGE, width: 250, height: 300, marginTop: 30 }
    const changed = { ...imported.content, attrs: { ...imported.content.attrs, sectionPage: custom } }
    const overrideSaved = await importDocx(await exportDocx(changed, { source: imported.source, page: landscape }))
    closePage(overrideSaved.page, custom)
    expect(overrideSaved.content.attrs?.sectionPage).toBeUndefined()
    await expect(exportDocx({ ...changed, attrs: { ...changed.attrs, sectionPage: { width: 300 } } })).rejects.toThrow('용지')
  })

  it('rejects missing relationships in final section XML instead of dropping headers silently', async () => {
    const content: JSONContent = { type: 'doc', attrs: { sectionXml: `<w:sectPr xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:headerReference w:type="default" r:id="rIdMissing"/></w:sectPr>` }, content: [paragraph()] }
    await expect(exportDocx(content)).rejects.toThrow('rIdMissing')
  })

  it('computes percentage table widths using the table section and its six page properties', async () => {
    const table = '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>표</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    const portrait = { ...DEFAULT_PAGE, marginLeft: 21, marginRight: 19 }
    const imported = await importDocx(await fixture(table + pXml('앞', sectionXml(portrait)) + table + sectionXml(landscape)))
    const tables = imported.content.content!.filter(node => node.type === 'table')
    expect(tables[0].attrs?.width).toBeCloseTo(170 * 96 / 25.4, 0)
    expect(tables[1].attrs?.width).toBeCloseTo(247 * 96 / 25.4, 0)
    const reopened = await importDocx(await exportDocx(imported.content, imported))
    const savedTables = reopened.content.content!.filter(node => node.type === 'table')
    expect(savedTables[0].attrs?.width).toBeCloseTo(tables[0].attrs?.width, 0)
    expect(savedTables[1].attrs?.width).toBeCloseTo(tables[1].attrs?.width, 0)
  })

  it.skipIf(!existsSync('tests/fixtures/document-layout-reference.docx'))('resolves the independent reference DOCX portrait and landscape sections before and after saving', async () => {
    const imported = await importDocx(new Uint8Array(readFileSync('tests/fixtures/document-layout-reference.docx')))
    const doc = schema.nodeFromJSON(imported.content), sections = documentSections(doc, imported.page)
    expect(sections).toHaveLength(2)
    closePage(sections[0].page, { width: 210.008, height: 297.004, marginTop: 20.003, marginBottom: 23.001, marginLeft: 21.008, marginRight: 18.997 })
    closePage(sections[1].page, { width: 297.004, height: 210.008, marginTop: 20.003, marginBottom: 23.001, marginLeft: 24.994, marginRight: 24.994 })
    const saved = await exportDocx(imported.content, imported), reopened = await importDocx(saved)
    const after = documentSections(schema.nodeFromJSON(reopened.content), reopened.page)
    expect(after.map(section => section.page)).toEqual(sections.map(section => section.page))
    expect(Array.from((await bodyXml(saved)).getElementsByTagNameNS(W, 'sectPr'))).toHaveLength(2)
  })
})

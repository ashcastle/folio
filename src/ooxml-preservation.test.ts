// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import type { JSONContent } from '@tiptap/core'
import { exportDocx, importDocx } from './docx'
import { ADVANCED_MARKERS, createAdvancedFixture, inspectAdvancedFixture } from './advanced-fixture'
import { OOXML_NS, imageFromDataUrl, mergeProperties, normalizeNamespaces, parseFragment, standaloneXml } from './ooxml-preservation'

const png = new Uint8Array(readFileSync('src-tauri/icons/32x32.png'))
const find = (node: JSONContent, type: string): JSONContent[] => [...(node.type === type ? [node] : []), ...(node.content ?? []).flatMap(child => find(child, type))]
const W = OOXML_NS.w, R = OOXML_NS.r
const nodes = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(nodes)]
const source = () => createAdvancedFixture(png)
const parse = (text: string) => new DOMParser().parseFromString(text, 'application/xml')
const all = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS('*', name))
async function mainXml(bytes: Uint8Array) { return parse(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')) }
async function bodyFixture(body: string) {
  const zip = new JSZip()
  zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:m="${OOXML_NS.m}" xmlns:x="urn:test:unmodeled"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:bottom="1000" w:left="1000" w:right="1000"/><w:cols w:num="2"/></w:sectPr></w:body></w:document>`)
  return zip.generateAsync({ type: 'uint8array' })
}

describe('OOXML objects and sections', () => {
  it('does not turn cached spelling/grammar anchors into inline or block objects', async () => {
    const bytes = await bodyFixture('<w:proofErr w:type="gramStart"/><w:p><w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t>한글</w:t></w:r><w:proofErr w:type="spellEnd"/><w:hyperlink w:anchor="target"><w:proofErr w:type="gramStart"/><w:r><w:t> 링크</w:t></w:r><w:proofErr w:type="gramEnd"/></w:hyperlink><w:ins w:id="9" w:author="검토자"><w:proofErr w:type="spellStart"/><w:r><w:t> 수정</w:t></w:r><w:proofErr w:type="spellEnd"/></w:ins></w:p><w:proofErr w:type="gramEnd"/><w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:proofErr w:type="spellEnd"/><w:r><w:t>표 안 내용</w:t></w:r></w:p></w:tc></w:tr></w:tbl>')
    const imported = await importDocx(bytes)
    expect(find(imported.content, 'ooxmlInline')).toHaveLength(0)
    expect(find(imported.content, 'ooxmlBlock')).toHaveLength(0)
    expect(find(imported.content, 'text').map(n => n.text)).toEqual(['한글', ' 링크', ' 수정', '표 안 내용'])
    expect(find(imported.content, 'text')[0].marks).toContainEqual({ type: 'bold' })
    expect(find(imported.content, 'text')[1].marks?.some(m => m.type === 'link')).toBe(true)
    expect(find(imported.content, 'text')[2].marks?.some(m => m.type === 'reviewInsertion')).toBe(true)
    expect(find(imported.content, 'table')).toHaveLength(1)
    expect(all(await mainXml(imported.source), 'proofErr')).toHaveLength(9)
  })

  it('rechecks proofing after a text round trip and preserves unrelated settings and same-named foreign objects', async () => {
    const zip = await JSZip.loadAsync(await bodyFixture('<w:p><w:proofErr w:type="spellStart"/><w:r><w:t>교정 전</w:t></w:r><w:proofErr w:type="spellEnd"/><x:proofErr x:value="keep"/></w:p>'))
    zip.file('word/settings.xml', `<w:settings xmlns:w="${W}"><w:zoom w:percent="110"/><w:hideSpellingErrors/><w:proofState w:spelling="clean" w:grammar="clean"/></w:settings>`)
    const bytes = await zip.generateAsync({ type: 'uint8array' }), original = bytes.slice()
    const imported = await importDocx(bytes)
    expect(find(imported.content, 'ooxmlInline')).toHaveLength(1)
    find(imported.content, 'text')[0].text = '교정 후'
    const saved = await exportDocx(imported.content, imported), output = await JSZip.loadAsync(saved)
    const document = await mainXml(saved), settings = parse(await output.file('word/settings.xml')!.async('string'))
    expect(document.getElementsByTagNameNS(W, 'proofErr')).toHaveLength(0)
    expect(document.getElementsByTagNameNS('urn:test:unmodeled', 'proofErr')).toHaveLength(1)
    expect(all(document, 't').map(el => el.textContent)).toEqual(['교정 후'])
    expect(all(settings, 'proofState')[0].getAttributeNS(W, 'spelling')).toBe('dirty')
    expect(all(settings, 'proofState')[0].getAttributeNS(W, 'grammar')).toBe('dirty')
    expect(all(settings, 'zoom')[0].getAttributeNS(W, 'percent')).toBe('110')
    expect(all(settings, 'hideSpellingErrors')).toHaveLength(1)
    expect(find((await importDocx(saved)).content, 'text')[0].text).toBe('교정 후')
    expect(bytes).toEqual(original)
  })

  it('ignores cached pagination while retaining explicit page and line breaks', async () => {
    const bytes = await bodyFixture('<w:p><w:r><w:t>앞</w:t><w:lastRenderedPageBreak/><w:t>뒤</w:t><w:br/><w:t>다음 줄</w:t><w:br w:type="page"/><w:t>다음 페이지</w:t></w:r></w:p>')
    const imported = await importDocx(bytes)
    expect(find(imported.content, 'ooxmlInline')).toHaveLength(0)
    expect(find(imported.content, 'pageBreak')).toHaveLength(1)
    expect(find(imported.content, 'hardBreak')).toHaveLength(1)
    const saved = await exportDocx(imported.content, imported), document = await mainXml(saved)
    expect(all(document, 'lastRenderedPageBreak')).toHaveLength(0)
    expect(all(document, 'br').map(el => el.getAttributeNS(W, 'type'))).toEqual([null, 'page'])
    expect(all(document, 't').map(el => el.textContent).join('')).toBe('앞뒤다음 줄다음 페이지')
    expect(all(await mainXml(bytes), 'lastRenderedPageBreak')).toHaveLength(1)
    const reopened = await importDocx(saved)
    expect(find(reopened.content, 'pageBreak')).toHaveLength(1)
    expect(find(reopened.content, 'hardBreak')).toHaveLength(1)
  })

  it('normalizes repeated namespace declarations without altering quoted values, comments, CDATA or nested bindings', () => {
    const source = `<root xmlns:w="urn:outer" xmlns:w='urn:outer' data=" xmlns:w='keep' xmlns:w='keep'"><!-- <x xmlns:w="same" xmlns:w="same"/> --><![CDATA[<x xmlns:w="same" xmlns:w="same"/>]]><?keep xmlns:w="same" xmlns:w="same"?><child xmlns:w="urn:inner" xmlns:w="urn:inner"><w:leaf/></child></root>`
    const normalized = normalizeNamespaces(source)
    expect(normalized).toContain('data=" xmlns:w=\'keep\' xmlns:w=\'keep\'"')
    expect(normalized).toContain('<!-- <x xmlns:w="same" xmlns:w="same"/> -->')
    expect(normalized).toContain('<![CDATA[<x xmlns:w="same" xmlns:w="same"/>]]>')
    expect(normalized).toContain('<?keep xmlns:w="same" xmlns:w="same"?>')
    const parsed = parseFragment(normalized)
    expect(all(parsed, 'leaf')[0].namespaceURI).toBe('urn:inner')
    expect(parsed.firstElementChild!.lookupNamespaceURI('w')).toBe('urn:outer')
    expect(normalizeNamespaces(normalized)).toBe(normalized)
    expect(parseFragment('<r xmlns="urn:default" xmlns="urn:default"/>').firstElementChild!.namespaceURI).toBe('urn:default')
  })

  it('rejects conflicting namespace declarations and keeps rejecting ordinary duplicate attributes', () => {
    expect(() => parseFragment('<w:r xmlns:w="urn:first" xmlns:w="urn:second"/>')).toThrow('선언이 충돌')
    expect(() => parseFragment('<w:r w:id="1" w:id="1"/>')).toThrow('OOXML')
    expect(() => parseFragment('<w:r><w:t>Unclosed')).toThrow('OOXML')
  })

  it('survives WebKit-style duplicate namespace serializer output throughout advanced DOCX editing and export', async () => {
    const bytes = await source(), expected = await inspectAdvancedFixture(bytes)
    const nativeSerialize = XMLSerializer.prototype.serializeToString
    const serializer = vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(function (this: XMLSerializer, node: Node) {
      return nativeSerialize.call(this, node).replace(/\s+(xmlns(?::[^\s=]+)?)=("[^"]*")/, '$& $1=$2')
    })
    try {
      const imported = await importDocx(bytes)
      find(imported.content, 'text').find(node => node.text === ADVANCED_MARKERS.original)!.text = ADVANCED_MARKERS.edited
      const output = await exportDocx(imported.content, imported), actual = await inspectAdvancedFixture(output)
      expect(actual.text).toContain(ADVANCED_MARKERS.edited)
      for (const key of ['textboxes', 'fractions', 'floatingObjects', 'sections', 'comments', 'insertions', 'deletions', 'footnotes', 'headerTexts', 'footerTexts'] as const) expect(actual[key], key).toEqual(expected[key])
      expect(actual.images[0].bytes).toEqual(expected.images[0].bytes)
      const zip = await JSZip.loadAsync(output)
      for (const [path, entry] of Object.entries(zip.files)) if (path.endsWith('.xml') || path.endsWith('.rels')) expect(all(parse(await entry.async('string')), 'parsererror'), path).toHaveLength(0)
      expect(find((await importDocx(output)).content, 'image')).toHaveLength(1)
      const blank = await exportDocx({ type: 'doc', content: [{ type: 'paragraph' }] })
      expect((await importDocx(blank)).content.content?.[0].type).toBe('paragraph')
    } finally { serializer.mockRestore() }
  })

  it('saves preserved attributes already captured with duplicate declarations in an older WebKit session', async () => {
    const imported = await importDocx(await source())
    for (const node of nodes(imported.content)) for (const key of ['xml', 'rawXml', 'ooxmlPPr', 'ooxmlTblPr', 'ooxmlTcPr']) {
      if (typeof node.attrs?.[key] === 'string') node.attrs[key] = node.attrs[key].replace(/\s+(xmlns(?::[^\s=]+)?)=("[^"]*")/, '$& $1=$2')
    }
    const output = await exportDocx(imported.content, imported)
    expect((await inspectAdvancedFixture(output)).fractions).toEqual([{ numerator: '1', denominator: '2' }])
  })

  it('edits normal text without losing fixture images, floating shapes, equations, reviews, notes, headers or two sections', async () => {
    const bytes = await source(), original = await inspectAdvancedFixture(bytes), imported = await importDocx(bytes)
    expect(find(imported.content, 'image')).toHaveLength(1)
    expect(find(imported.content, 'ooxmlInline').map(n => n.attrs?.kind)).toEqual(expect.arrayContaining(['shape', 'math', 'note']))
    expect(find(imported.content, 'sectionBreak')).toHaveLength(1)
    const editable = find(imported.content, 'text').find(node => node.text === ADVANCED_MARKERS.original)!
    expect(editable).toBeTruthy(); editable.text = ADVANCED_MARKERS.edited
    const output = await exportDocx(imported.content, imported), inventory = await inspectAdvancedFixture(output)
    expect(inventory.text).toContain(ADVANCED_MARKERS.edited)
    expect(inventory.text).not.toContain(ADVANCED_MARKERS.original)
    for (const key of ['textboxes', 'headerTexts', 'footerTexts', 'footerPageFields', 'commentStarts', 'commentEnds', 'commentReferences', 'comments', 'insertions', 'deletions', 'footnoteReferences', 'footnotes', 'fractions', 'floatingObjects', 'sections', 'missingTargets'] as const) expect(inventory[key], key).toEqual(original[key])
    expect(inventory.images[0].bytes).toEqual(png)
    const reimported = await importDocx(output)
    expect(find(reimported.content, 'sectionBreak')).toHaveLength(1)
    expect(find(reimported.content, 'image')[0].attrs?.width).toBe(64)
    const beforeZip = await JSZip.loadAsync(bytes), afterZip = await JSZip.loadAsync(output)
    for (const part of ['word/header1.xml', 'word/footer1.xml', 'word/footnotes.xml', 'word/styles.xml', 'word/media/fixture-icon.png']) expect(await afterZip.file(part)!.async('uint8array'), part).toEqual(await beforeZip.file(part)!.async('uint8array'))
  })

  it('preserves full AlternateContent namespace bindings, unknown inline/block XML and complex nested fields', async () => {
    const bytes = await bodyFixture('<w:p><w:r><w:t>Editable</w:t></w:r><x:inline x:mode="keep"><x:payload>value</x:payload></x:inline><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> IF 1 = </w:instrText></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Result</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><x:block x:version="7"><x:payload>block content</x:payload></x:block>')
    const imported = await importDocx(bytes)
    expect(find(imported.content, 'ooxmlInline')).toHaveLength(2)
    expect(find(imported.content, 'ooxmlBlock')).toHaveLength(1)
    expect(find(imported.content, 'ooxmlInline')[1].attrs?.preview).toBe('Result')
    find(imported.content, 'text')[0].text = 'Changed'
    const output = await mainXml(await exportDocx(imported.content, imported))
    expect(all(output, 'inline')[0].getAttributeNS('urn:test:unmodeled', 'mode')).toBe('keep')
    expect(all(output, 'block')[0].getAttributeNS('urn:test:unmodeled', 'version')).toBe('7')
    expect(all(output, 'fldChar')).toHaveLength(5)
    expect(all(output, 'instrText').map(el => el.textContent)).toEqual([' IF 1 = ', 'PAGE'])
    const advanced = await importDocx(await source())
    const shape = find(advanced.content, 'ooxmlInline').find(n => n.attrs?.kind === 'shape')!
    const raw = parseFragment(shape.attrs?.xml)
    expect(all(raw, 'Choice')[0].lookupNamespaceURI('wps')).toBe('http://schemas.microsoft.com/office/word/2010/wordprocessingShape')
  })

  it('retains unmodeled paragraph and run properties while applying changed text styling', async () => {
    const bytes = await bodyFixture('<w:p><w:pPr><w:keepLines/><w:tabs><w:tab w:val="right" w:pos="4500"/></w:tabs><w:ind w:left="720"/><w:spacing w:before="80" w:after="40"/><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="AABBCC"/><w:sz w:val="24"/><w:vertAlign w:val="superscript"/><w:lang w:val="en-US"/></w:rPr><w:t>Editable</w:t></w:r></w:p>')
    const imported = await importDocx(bytes), paragraph = imported.content.content![0]
    paragraph.attrs!.textAlign = 'center'
    const text = find(paragraph, 'text')[0]
    text.text = 'Edited'; text.marks!.find(m => m.type === 'textStyle')!.attrs!.color = '#123456'
    const output = await mainXml(await exportDocx(imported.content, imported))
    expect(all(output, 'keepLines')).toHaveLength(1)
    expect(all(output, 'tab')[0].getAttributeNS(W, 'pos')).toBe('4500')
    expect(all(output, 'ind')[0].getAttributeNS(W, 'left')).toBe('720')
    const editedRun = all(output, 'r').find(run => all(run, 't').some(text => text.textContent === 'Edited'))!
    expect(all(editedRun, 'vertAlign')[0].getAttributeNS(W, 'val')).toBe('superscript')
    expect(all(editedRun, 'lang')[0].getAttributeNS(W, 'val')).toBe('en-US')
    expect(all(output, 'jc')[0].getAttributeNS(W, 'val')).toBe('center')
    expect(all(editedRun, 'color')[0].getAttributeNS(W, 'val')).toBe('123456')
    expect(all(output, 't')[0].textContent).toBe('Edited')
  })

  it('embeds a new PNG with valid relationships and updates imported image dimensions', async () => {
    const src = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
    const doc: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'image', attrs: { src, width: 123, height: 87, alt: 'New & image' } }] }] }
    const output = await exportDocx(doc), imported = await importDocx(output)
    expect(find(imported.content, 'image')[0].attrs).toMatchObject({ src, width: 123, height: 87, alt: 'New & image' })
    expect(imported.warnings.filter(s => s.includes('그림'))).toEqual([])
    const zip = await JSZip.loadAsync(output), main = await mainXml(output)
    const rels = parse(await zip.file('word/_rels/document.xml.rels')!.async('string'))
    const imageId = all(main, 'blip')[0].getAttributeNS(R, 'embed')
    const target = all(rels, 'Relationship').find(el => el.getAttribute('Id') === imageId)!.getAttribute('Target')!
    expect(await zip.file(`word/${target}`)!.async('uint8array')).toEqual(png)
    find(imported.content, 'image')[0].attrs!.width = 246
    const resized = await importDocx(await exportDocx(imported.content, imported))
    expect(find(resized.content, 'image')[0].attrs?.width).toBe(246)
    expect(resized.warnings.filter(s => s.includes('그림'))).toEqual([])
    // The same bytes with an unsupported transform still need a warning.
    const xml = await zip.file('word/document.xml')!.async('string')
    zip.file('word/document.xml', xml.replace('<a:xfrm>', '<a:xfrm rot="2700000">'))
    const rotated = await importDocx(await zip.generateAsync({ type: 'uint8array' }))
    expect(rotated.warnings.some(s => s.includes('그림'))).toBe(true)
  })

  it('exports actual PNG/JPEG bytes only and never fetches external image URLs', async () => {
    for (const src of ['https://example.org/private.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,YmFk', 'data:image/jpeg;base64,' + Buffer.from(png).toString('base64')]) {
      await expect(exportDocx({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'image', attrs: { src } }] }] })).rejects.toThrow(/그림/)
    }
    expect(imageFromDataUrl('data:image/jpeg;base64,/9j/2Q==').extension).toBe('jpg')
  })

  it('roundtrips image inline/left/right wrapping and preserves untouched custom anchor offsets', async () => {
    const imported = await importDocx(await source()), image = find(imported.content, 'image')[0]
    image.attrs!.wrap = 'right'
    const right = await exportDocx(imported.content, imported), rightXml = await mainXml(right)
    const pictureAnchor = all(rightXml, 'anchor').find(el => all(el, 'blip').length)!
    expect(all(pictureAnchor, 'positionH')[0].getAttribute('relativeFrom')).toBe('column')
    expect(all(pictureAnchor, 'align')[0].textContent).toBe('right')
    expect(all(pictureAnchor, 'wrapSquare')).toHaveLength(1)
    const floating = await importDocx(right)
    expect(find(floating.content, 'image')[0].attrs?.wrap).toBe('right')
    find(floating.content, 'image')[0].attrs!.wrap = 'inline'
    const inline = await mainXml(await exportDocx(floating.content, floating))
    expect(all(inline, 'inline').filter(el => all(el, 'blip').length)).toHaveLength(1)

    const zip = await JSZip.loadAsync(right)
    const position = all(pictureAnchor, 'positionH')[0]
    position.replaceChildren(); const offset = rightXml.createElementNS(OOXML_NS.wp, 'wp:posOffset'); offset.textContent = '123456'; position.appendChild(offset)
    zip.file('word/document.xml', new XMLSerializer().serializeToString(rightXml))
    const custom = await importDocx(await zip.generateAsync({ type: 'uint8array' }))
    expect(find(custom.content, 'image')[0].attrs?.wrap).toBe('left')
    const untouched = await mainXml(await exportDocx(custom.content, custom))
    const preserved = all(untouched, 'anchor').find(el => all(el, 'blip').length)!
    expect(all(all(preserved, 'positionH')[0], 'posOffset')[0].textContent).toBe('123456')
  })

  it('switches table wrapping between left/right floating and ordinary document flow', async () => {
    const imported = await importDocx(new Uint8Array(readFileSync('tests/fixtures/office-tables.docx'))), table = find(imported.content, 'table')[0]
    table.attrs!.tableWrap = 'left'
    const floating = await exportDocx(imported.content, imported), main = await mainXml(floating)
    const position = all(all(main, 'tbl')[0], 'tblpPr')[0]
    expect(position.getAttributeNS(W, 'horizAnchor')).toBe('margin')
    expect(position.getAttributeNS(W, 'tblpXSpec')).toBe('left')
    expect(position.getAttributeNS(W, 'vertAnchor')).toBe('text')
    const reopened = await importDocx(floating)
    expect(find(reopened.content, 'table')[0].attrs?.tableWrap).toBe('left')
    find(reopened.content, 'table')[0].attrs!.tableWrap = 'right'
    const right = await importDocx(await exportDocx(reopened.content, reopened))
    expect(find(right.content, 'table')[0].attrs?.tableWrap).toBe('right')
    find(right.content, 'table')[0].attrs!.tableWrap = 'inline'
    const inline = await mainXml(await exportDocx(right.content, right))
    expect(all(all(inline, 'tbl')[0], 'tblpPr')).toHaveLength(0)
  })

  it('reuses repeated table formatting while keeping each cell’s source attributes and edits', async () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      `<w:tr><w:tc><w:tcPr x:group="${i % 2}"><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${i}</w:t></w:r></w:p></w:tc></w:tr>`).join('')
    const imported = await importDocx(await bodyFixture(`<w:tbl><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid>${rows}</w:tbl>`))
    const cells = find(imported.content, 'tableCell')
    cells[4].attrs!.backgroundColor = '#12ab34'
    const parser = vi.spyOn(DOMParser.prototype, 'parseFromString')
    try {
      const output = await mainXml(await exportDocx(imported.content, imported))
      const properties = all(output, 'tcPr')
      expect(properties.map(el => el.getAttributeNS('urn:test:unmodeled', 'group'))).toEqual(cells.map((_, i) => String(i % 2)))
      expect(all(properties[4], 'shd')[0].getAttributeNS(W, 'fill')).toBe('12ab34')
      expect(all(output, 'shd')).toHaveLength(1)
      // Two source variants plus a single edited cell. Count XML operations,
      // not wall time, so the check is independent of machine speed.
      const generated = parser.mock.calls.filter(([xml]) => xml.includes('<w:tcPr><w:tcW'))
      expect(generated.length).toBeLessThanOrEqual(3)
    } finally { parser.mockRestore() }
  })

  it('keeps source final section columns and intermediate portrait settings when changing final page geometry', async () => {
    const imported = await importDocx(await source())
    const output = await exportDocx(imported.content, { source: imported.source, page: { ...imported.page, width: 320, height: 220 } })
    const main = await mainXml(output), inventory = await inspectAdvancedFixture(output)
    expect(inventory.sections).toHaveLength(2)
    expect(inventory.sections[0]).toMatchObject({ width: 12240, height: 15840, orientation: 'portrait' })
    expect(inventory.sections[1]).toMatchObject({ width: Math.round(320 * 1440 / 25.4), height: Math.round(220 * 1440 / 25.4), orientation: 'landscape' })
    expect(all(main, 'cols')).toHaveLength(2)
    expect(all(main, 'type').filter(el => el.parentElement?.localName === 'sectPr').map(el => el.getAttributeNS(W, 'val'))).toEqual(['nextPage', 'nextPage'])
  })

  it('roundtrips edited/new comments and insertion/deletion metadata', async () => {
    const imported = await importDocx(await source())
    const marked = nodes(imported.content).find(node => node.marks?.some(mark => mark.type === 'reviewComment'))!
    const comment = marked.marks!.find(mark => mark.type === 'reviewComment')!
    expect(comment.attrs).toMatchObject({ id: '0', author: 'Fixture Reviewer', text: ADVANCED_MARKERS.comment })
    comment.attrs = { ...comment.attrs, text: 'Edited comment\nSecond line', originalXml: null }
    const plain = find(imported.content, 'text').find(node => node.text === ADVANCED_MARKERS.original)!
    plain.marks = [...(plain.marks ?? []), { type: 'reviewComment', attrs: { id: '20', author: 'New Author', date: '2026-10-13T03:00:00Z', text: 'New comment' } }]
    const output = await exportDocx(imported.content, imported), inventory = await inspectAdvancedFixture(output)
    expect(inventory.comments).toEqual(expect.arrayContaining([{ id: '0', author: 'Fixture Reviewer', text: 'Edited commentSecond line' }, { id: '20', author: 'New Author', text: 'New comment' }]))
    const again = await importDocx(output)
    expect(nodes(again.content).flatMap(node => node.marks ?? []).filter(mark => mark.type === 'reviewDeletion')[0].attrs).toMatchObject({ id: '12', author: 'Fixture Author', date: '2026-10-13T00:01:00Z' })
    expect(nodes(again.content).flatMap(node => node.marks ?? []).filter(mark => mark.type === 'reviewComment').map(mark => mark.attrs?.text)).toEqual(expect.arrayContaining(['New comment', 'Edited comment\nSecond line']))
  })

  it('stores and reopens comment resolution using Word commentsExtended metadata', async () => {
    const imported = await importDocx(await source())
    const comment = nodes(imported.content).flatMap(node => node.marks ?? []).find(mark => mark.type === 'reviewComment')!
    comment.attrs!.resolved = true
    const resolved = await exportDocx(imported.content, imported)
    const zip = await JSZip.loadAsync(resolved)
    expect(await zip.file('word/commentsExtended.xml')!.async('string')).toContain('w15:done="1"')
    const again = await importDocx(resolved)
    const restored = nodes(again.content).flatMap(node => node.marks ?? []).find(mark => mark.type === 'reviewComment')!
    expect(restored.attrs?.resolved).toBe(true)
    restored.attrs!.resolved = false
    const reopened = await importDocx(await exportDocx(again.content, again))
    expect(nodes(reopened.content).flatMap(node => node.marks ?? []).find(mark => mark.type === 'reviewComment')!.attrs?.resolved).toBe(false)
  })

  it('groups styled runs into one revision and allocates unique IDs for disjoint revisions', async () => {
    const revision = { type: 'reviewInsertion', attrs: { id: '7', author: 'Editor', date: '2026-10-13T03:00:00Z' } }
    const doc: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'First ', marks: [revision] }, { type: 'text', text: 'bold', marks: [revision, { type: 'bold' }] },
      { type: 'text', text: ' untracked ' }, { type: 'text', text: 'Next', marks: [revision] },
    ] }] }
    const main = await mainXml(await exportDocx(doc)), revisions = all(main, 'ins')
    expect(revisions).toHaveLength(2)
    expect(all(revisions[0], 'r')).toHaveLength(2)
    expect(revisions[0].getAttributeNS(W, 'id')).toBe('7')
    expect(revisions[1].getAttributeNS(W, 'id')).not.toBe('7')
    expect(new Set(revisions.map(el => el.getAttributeNS(W, 'id'))).size).toBe(2)
  })

  it('writes table alignment and proportional width plus paragraph and hanging indents', async () => {
    const imported = await importDocx(new Uint8Array(readFileSync('tests/fixtures/office-tables.docx')))
    const table = find(imported.content, 'table')[1]
    table.attrs = { ...table.attrs, tableAlign: 'right', width: 500 }
    const paragraph = find(table, 'paragraph')[0]
    paragraph.attrs = { ...paragraph.attrs, indentLeft: 24, indentRight: 12, firstLinePt: -8 }
    const output = await exportDocx(imported.content, imported), main = await mainXml(output), tables = all(main, 'tbl')
    const properties = Array.from(tables[1].children).find(el => el.localName === 'tblPr')!
    expect(all(properties, 'jc')[0].getAttributeNS(W, 'val')).toBe('right')
    expect(all(properties, 'tblW')[0].getAttributeNS(W, 'w')).toBe('7500')
    const grid = Array.from(tables[1].children).find(el => el.localName === 'tblGrid')!
    expect(all(grid, 'gridCol').reduce((sum, el) => sum + Number(el.getAttributeNS(W, 'w')), 0)).toBeCloseTo(7500, -1)
    const again = await importDocx(output), reopened = find(again.content, 'table')[1]
    expect(reopened.attrs).toMatchObject({ tableAlign: 'right', width: 500 })
    expect(find(reopened, 'paragraph')[0].attrs).toMatchObject({ indentLeft: 24, indentRight: 12, firstLinePt: -8 })
    expect(all(main, 'tblPrEx').length).toBeGreaterThan(20)
  })

  it('rejects malformed preserved XML, entity declarations and source-less missing relationships', async () => {
    expect(() => parseFragment('<!DOCTYPE x><x/>')).toThrow('OOXML')
    expect(() => parseFragment('<w:r>')).toThrow('OOXML')
    const imported = await importDocx(await source())
    const note = find(imported.content, 'ooxmlInline').find(node => node.attrs?.kind === 'note')!
    expect(note.attrs?.xml).toContain('footnoteReference')
    await expect(exportDocx({ type: 'doc', content: [{ type: 'ooxmlBlock', attrs: { xml: `<w:altChunk r:id="missing"/>` } }] })).rejects.toThrow('원본 개체의 연결')
  })

  it('merges properties in OOXML order while preserving unmodeled attributes and namespace bindings', () => {
    const original = `<w:pPr xmlns:w="${W}" xmlns:x="urn:example" x:keep="true"><w:keepLines/><w:ind w:left="400"/><w:rPr><w:b/></w:rPr></w:pPr>`
    const merged = parseFragment(mergeProperties('pPr', original, '<w:spacing w:after="20"/><w:jc w:val="center"/>')).firstElementChild!
    expect(Array.from(merged.children).map(el => el.localName)).toEqual(['keepLines', 'spacing', 'ind', 'jc', 'rPr'])
    expect(merged.getAttributeNS('urn:example', 'keep')).toBe('true')
    expect(standaloneXml(merged)).toContain('xmlns:x="urn:example"')
  })
})

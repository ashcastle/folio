// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'
import type { JSONContent } from '@tiptap/core'
import { DEFAULT_PAGE, exportDocx, importDocx } from './docx'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const source = () => new Uint8Array(readFileSync('tests/fixtures/office-tables.docx'))
const text = (node: JSONContent): string => node.text ?? node.content?.map(text).join('') ?? ''
const find = (node: JSONContent, type: string): JSONContent[] => [...(node.type === type ? [node] : []), ...(node.content ?? []).flatMap(child => find(child, type))]
const p = (value: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })

it('코드 블록의 한글·들여쓰기·빈 줄을 DOCX 저장 후에도 보존한다', async () => {
  const code = '  const 제목 = "한글";\n\n  return 제목;'
  const bytes = await exportDocx({ type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: code }] }] })
  const reopened = await importDocx(bytes)
  const paragraph = reopened.content.content![0]
  expect(paragraph.content!.map(node => node.type === 'hardBreak' ? '\n' : node.text ?? '').join('')).toBe(code)
  expect(paragraph.content!.filter(node => node.type === 'text').every(node => node.marks?.some(mark => mark.type === 'textStyle' && mark.attrs?.fontFamily === 'Courier New'))).toBe(true)
})
const c = (value: string, attrs: Record<string, unknown> = {}): JSONContent => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1, colwidth: [100], ...attrs }, content: [p(value)] })
const xmlDoc = (value: string) => new DOMParser().parseFromString(value, 'application/xml')

async function fixture(body: string, parts: Record<string, string> = {}) {
  const zip = new JSZip()
  zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`)
  for (const [name, value] of Object.entries(parts)) zip.file(name, value)
  return zip.generateAsync({ type: 'uint8array' })
}

// Check the resulting logical table, including implicit slots occupied by rowspans.
function tableGrid(table: JSONContent): number {
  const rows = table.content ?? [], matrix: boolean[][] = rows.map(() => [])
  for (const [r, row] of rows.entries()) {
    let column = 0
    for (const cell of row.content ?? []) {
      while (matrix[r][column]) column++
      const cols = cell.attrs?.colspan ?? 1, height = cell.attrs?.rowspan ?? 1
      expect(cell.attrs?.colwidth?.length).toBe(cols)
      for (let y = r; y < r + height; y++) for (let x = column; x < column + cols; x++) {
        expect(y).toBeLessThan(rows.length)
        expect(matrix[y][x]).not.toBe(true)
        matrix[y][x] = true
      }
      column += cols
    }
  }
  const width = matrix[0].length
  for (const row of matrix) { expect(row.length).toBe(width); expect(row.every(Boolean)).toBe(true) }
  return width
}

describe('DOCX import and export', () => {
  it('opens the independently authored table fixture with all text, formatting, widths and rectangular merges', async () => {
    const bytes = source(), imported = await importDocx(bytes)
    const tables = find(imported.content, 'table')
    expect(tables).toHaveLength(2)
    expect(tables.map(t => t.content?.length)).toEqual([3, 26])
    expect(tables.map(tableGrid)).toEqual([4, 6])
    expect(tables[0].content![2].content![1].attrs?.colspan).toBe(3)
    expect(tables[1].content![1].content![0].attrs?.rowspan).toBe(10)
    expect(tables[1].content![1].content![1].attrs?.rowspan).toBe(2)
    expect(text(imported.content)).toContain('일반 문서 시험 자료')
    expect(imported.page.width).toBeCloseTo(215.9, 2)
    expect(imported.page.height).toBeCloseTo(279.4, 2)
    expect(imported.page.marginLeft).toBeCloseTo(16.51, 2)
    const texts = find(imported.content, 'text')
    expect(texts.find(n => n.text === 'OFFICER TABLE TEST')?.marks).toContainEqual({ type: 'bold' })
    expect(texts.find(n => n.text === 'OFFICER TABLE TEST')?.marks).not.toContainEqual({ type: 'underline' })
    expect(texts.find(n => n.text === 'OFFICER TABLE TEST')?.marks?.find(m => m.type === 'textStyle')?.attrs).toMatchObject({ color: '#17375e', fontSize: '17pt' })
    const zip = await JSZip.loadAsync(bytes), original = xmlDoc(await zip.file('word/document.xml')!.async('string'))
    const originalText = Array.from(original.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('')
    expect(text(imported.content)).toBe(originalText)
  })

  it('roundtrips the independently authored table fixture and preserves header/footer/styles package parts', async () => {
    const initial = await importDocx(source())
    const bytes = await exportDocx(initial.content, { source: initial.source, page: initial.page })
    const imported = await importDocx(bytes)
    expect(text(imported.content)).toBe(text(initial.content))
    const beforeTables = find(initial.content, 'table'), afterTables = find(imported.content, 'table')
    expect(afterTables.map(tableGrid)).toEqual([4, 6])
    for (let i = 0; i < beforeTables.length; i++) {
      const attrs = (t: JSONContent) => find(t, 'tableCell').map(cell => ({ colspan: cell.attrs?.colspan, rowspan: cell.attrs?.rowspan, colwidth: cell.attrs?.colwidth, backgroundColor: cell.attrs?.backgroundColor }))
      expect(attrs(afterTables[i])).toEqual(attrs(beforeTables[i]))
      expect(afterTables[i].content?.map(row => row.attrs?.minHeight)).toEqual(beforeTables[i].content?.map(row => row.attrs?.minHeight))
    }
    const original = await JSZip.loadAsync(initial.source), saved = await JSZip.loadAsync(bytes)
    for (const name of ['word/header1.xml', 'word/footer1.xml', 'word/styles.xml', 'word/theme/theme1.xml']) expect(await saved.file(name)!.async('string')).toBe(await original.file(name)!.async('string'))
    const document = xmlDoc(await saved.file('word/document.xml')!.async('string'))
    expect(document.getElementsByTagName('parsererror')).toHaveLength(0)
    expect(document.getElementsByTagNameNS(W, 'headerReference')).toHaveLength(1)
    expect(imported.page).toEqual(initial.page)
  })

  it('roundtrips edited formatting, paragraphs, links, page breaks, header rows and merged cells', async () => {
    const content: JSONContent = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2, textAlign: 'center', spacingAfter: 10 }, content: [{ type: 'text', text: '견적 <&> "수정"', marks: [{ type: 'bold' }, { type: 'italic' }, { type: 'underline' }, { type: 'strike' }, { type: 'textStyle', attrs: { fontFamily: 'Malgun Gothic', fontSize: '18pt', color: '#123456', backgroundColor: '#ffeebb' } }] }] },
      { type: 'paragraph', attrs: { textAlign: 'right', lineHeight: '1.5' }, content: [{ type: 'text', text: '홈페이지', marks: [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }] }, { type: 'hardBreak' }, { type: 'text', text: '추가\t항목' }] },
      { type: 'pageBreak' },
      { type: 'table', content: [
        { type: 'tableRow', content: [{ ...c('제목', { colspan: 2, colwidth: [120, 160], backgroundColor: '#ddeeff' }), type: 'tableHeader' }] },
        { type: 'tableRow', content: [c('두 행', { rowspan: 2, colwidth: [120], verticalAlign: 'middle', borderTop: '2px solid #123456' }), c('첫 줄', { colwidth: [160] })] },
        { type: 'tableRow', content: [c('둘째 줄', { colwidth: [160] })] },
      ] },
    ] }
    const page = { ...DEFAULT_PAGE, width: 297, height: 210, marginLeft: 15 }
    const bytes = await exportDocx(content, { page }), imported = await importDocx(bytes)
    expect(text(imported.content)).toBe(text(content))
    expect(find(imported.content, 'heading')[0].attrs).toMatchObject({ level: 2, textAlign: 'center', spacingAfter: 10 })
    expect(find(imported.content, 'text')[0].marks).toMatchObject(find(content, 'text')[0].marks!)
    expect(find(imported.content, 'pageBreak')).toHaveLength(1)
    expect(find(imported.content, 'hardBreak')).toHaveLength(1)
    const table = find(imported.content, 'table')[0]
    expect(tableGrid(table)).toBe(2)
    expect(find(table, 'tableHeader')[0].attrs?.backgroundColor).toBe('#ddeeff')
    expect(find(table, 'tableCell')[0].attrs).toMatchObject({ rowspan: 2, verticalAlign: 'middle', borderTop: '2px solid #123456' })
    expect(imported.page.width).toBeCloseTo(page.width, 1)
    expect(imported.page.height).toBeCloseTo(page.height, 1)
    const zip = await JSZip.loadAsync(bytes), types = await zip.file('[Content_Types].xml')!.async('string')
    expect(types).toContain('wordprocessingml.document.main+xml')
    expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('TargetMode="External"')
  })

  it('keeps separate ordered-list starts and nested list items', async () => {
    const content: JSONContent = { type: 'doc', content: [
      { type: 'orderedList', attrs: { start: 3 }, content: [
        { type: 'listItem', content: [p('첫 항목'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('하위 항목')] }] }] },
        { type: 'listItem', content: [p('둘째 항목')] },
      ] },
      p('구분'),
      { type: 'orderedList', attrs: { start: 7 }, content: [{ type: 'listItem', content: [p('다른 목록')] }] },
    ] }
    const imported = await importDocx(await exportDocx(content))
    expect(text(imported.content)).toBe(text(content))
    expect(find(imported.content, 'orderedList').map(n => n.attrs?.start)).toEqual([3, 7])
    expect(find(imported.content, 'bulletList')).toHaveLength(1)
    expect(find(imported.content, 'orderedList')[0].content).toHaveLength(2)
  })

  it('does not let a character style reset inherited paragraph font formatting', async () => {
    const bytes = await fixture('<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:rPr><w:rStyle w:val="Accent"/></w:rPr><w:t>강조</w:t></w:r></w:p>', {
      'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:b w:val="0"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Body"><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="character" w:styleId="Accent"><w:rPr><w:color w:val="aabbcc"/></w:rPr></w:style></w:styles>`,
    })
    const imported = await importDocx(bytes), marks = find(imported.content, 'text')[0].marks
    expect(marks).toContainEqual({ type: 'bold' })
    expect(marks?.find(m => m.type === 'textStyle')?.attrs).toMatchObject({ color: '#aabbcc', fontSize: '16pt' })
  })

  const linux = process.platform === 'linux'
  const reader = linux ? '/usr/bin/libreoffice' : '/usr/bin/textutil'
  const name = linux ? 'is readable by LibreOffice Writer on Linux' : 'is readable by the macOS native DOCX parser'
  it.skipIf(!existsSync(reader))(name, async () => {
    const imported = await importDocx(source()), bytes = await exportDocx(imported.content, { source: imported.source, page: imported.page })
    const dir = mkdtempSync(join(tmpdir(), 'estimate-docx-'))
    try {
      const path = join(dir, 'roundtrip.docx')
      writeFileSync(path, bytes)
      let nativeText: string
      if (linux) {
        // A unique profile keeps this conversion separate from any open Writer windows.
        const profile = pathToFileURL(join(dir, 'profile')).href
        execFileSync(reader, ['-env:UserInstallation=' + profile, '--headless', '--norestore',
          '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', dir, path], { timeout: 30000 })
        nativeText = readFileSync(join(dir, 'roundtrip.txt'), 'utf8')
      } else {
        nativeText = execFileSync(reader, ['-convert', 'txt', '-stdout', path], { encoding: 'utf8', timeout: 30000 })
      }
      expect(nativeText).toContain('OFFICER TABLE TEST')
      expect(nativeText).toContain('일반 문서 시험 자료')
      expect(nativeText).toContain('행 26 열 6')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 40000)

  it('rejects invalid XML, entity declarations, oversized input and macros', async () => {
    await expect(importDocx(new Uint8Array([1, 2, 3]))).rejects.toThrow('올바른 DOCX')
    await expect(importDocx(new Uint8Array(33 * 1024 * 1024))).rejects.toThrow('32MB')
    const zip = new JSZip()
    zip.file('word/document.xml', '<!DOCTYPE document [<!ENTITY secret SYSTEM "file:///etc/passwd">]><document>&secret;</document>')
    await expect(importDocx(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('엔터티')
    zip.file('word/document.xml', '<w:document>')
    await expect(importDocx(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('XML 형식')
    zip.file('word/vbaProject.bin', new Uint8Array([0]))
    await expect(importDocx(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('매크로')
  })

  it('warns for lossy components and strips unsafe hyperlinks while preserving their text', async () => {
    const bytes = await fixture('<w:p><w:hyperlink r:id="bad"><w:r><w:t>위험 링크</w:t></w:r></w:hyperlink><w:r><w:drawing/><w:fldChar w:fldCharType="begin"/></w:r></w:p>', {
      'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="bad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>',
    })
    const imported = await importDocx(bytes)
    expect(text(imported.content)).toBe('위험 링크')
    expect(find(imported.content, 'text')[0].marks?.some(m => m.type === 'link')).not.toBe(true)
    expect(imported.warnings.some(s => s.includes('그림'))).toBe(true)
    expect(imported.warnings.some(s => s.includes('필드'))).toBe(true)
    expect(imported.warnings.some(s => s.includes('안전하지 않은 링크'))).toBe(true)
  })

  it('validates page geometry before saving', async () => {
    await expect(exportDocx({ type: 'doc', content: [p('test')] }, { page: { ...DEFAULT_PAGE, marginLeft: 200 } })).rejects.toThrow('여백')
  })
})

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { DocumentFormat } from './extensions';
import { SectionBreak } from './objects';
import { DEFAULT_PAGE, documentSections } from './section-layout';
import { readDocumentPartCatalog, type DocumentPart, type DocumentPartCatalog } from './document-parts';
import { resolveDocumentPageParts, resolveDocumentSectionParts } from './document-part-layout';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const section = (properties = '') => `<w:sectPr xmlns:w="${W}" xmlns:r="${R}">${properties}</w:sectPr>`;
const ref = (kind: 'header' | 'footer', type: string, id: string) => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
const content = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
function catalog(evenAndOddHeaders = true): DocumentPartCatalog {
  const parts: DocumentPart[] = ['header', 'footer'].flatMap(kind => ['default', 'first', 'even'].map(type => ({
    path: `word/${kind}-${type}.xml`, kind: kind as DocumentPart['kind'], type: type as DocumentPart['type'], content: content(kind + '-' + type), warnings: [],
  })));
  return { parts, relationships: Object.fromEntries(parts.map(part => [part.kind + part.type, { kind: part.kind, path: part.path }])), evenAndOddHeaders, warnings: [] };
}
const allRefs = () => ['header', 'footer'].flatMap(kind => ['default', 'first', 'even'].map(type => ref(kind as 'header' | 'footer', type, kind + type))).join('');

describe('live section header/footer resolution', () => {
  it('selects first, even and default independently for headers and footers', () => {
    const [resolved] = resolveDocumentSectionParts(catalog(), [section(allRefs() + '<w:titlePg/>')]);
    for (const [firstPage, pageNumber, type] of [[true, 2, 'first'], [false, 2, 'even'], [false, 3, 'default']] as const) {
      const page = resolveDocumentPageParts(resolved, { firstPage, pageNumber });
      expect(page.type).toBe(type);
      expect(page.header?.path).toBe(`word/header-${type}.xml`);
      expect(page.footer?.path).toBe(`word/footer-${type}.xml`);
    }
  });

  it('leaves undefined first/even types blank instead of substituting the default', () => {
    const [resolved] = resolveDocumentSectionParts(catalog(), [section(ref('header', 'default', 'headerdefault') + ref('footer', 'default', 'footerdefault') + '<w:titlePg/>')]);
    expect(resolveDocumentPageParts(resolved, { firstPage: true, pageNumber: 1 })).toMatchObject({ header: null, footer: null, type: 'first' });
    expect(resolveDocumentPageParts(resolved, { firstPage: false, pageNumber: 2 })).toMatchObject({ header: null, footer: null, type: 'even' });
    expect(resolveDocumentPageParts(resolved, { firstPage: false, pageNumber: 3 }).header?.type).toBe('default');
  });

  it('inherits every missing type from its matching prior section even when not displayed there', () => {
    const resolved = resolveDocumentSectionParts(catalog(), [section(allRefs()), section('<w:titlePg/>'), section('<w:titlePg w:val="false"/>')]);
    expect(resolved[0].titlePage).toBe(false);
    expect(resolveDocumentPageParts(resolved[1], { firstPage: true, pageNumber: 1 }).header?.type).toBe('first');
    expect(resolved[1].headers).toEqual(resolved[0].headers);
    expect(resolved[1].footers).toEqual(resolved[0].footers);
    expect(resolveDocumentPageParts(resolved[2], { firstPage: true, pageNumber: 4 }).header?.type).toBe('even');
  });

  it('honors explicit off flags and uses logical numbering parity, including the first page', () => {
    const [resolved] = resolveDocumentSectionParts(catalog(), [section(allRefs() + '<w:titlePg w:val="0"/><w:pgNumType w:start="8"/>')]);
    expect(resolved.pageNumberStart).toBe(8);
    expect(resolveDocumentPageParts(resolved, { firstPage: true, pageNumber: resolved.pageNumberStart! }).type).toBe('even');
    const [disabled] = resolveDocumentSectionParts(catalog(false), [section(allRefs() + '<w:titlePg w:val="off"/>')]);
    expect(resolveDocumentPageParts(disabled, { firstPage: true, pageNumber: 8 }).header?.type).toBe('default');
  });

  it('does not inherit titlePage/page-number restart and ignores historical sectPrChange values', () => {
    const [first, next] = resolveDocumentSectionParts(catalog(), [section(allRefs() + '<w:titlePg/><w:pgNumType w:start="10"/>'), section('<w:sectPrChange><w:sectPr><w:titlePg/><w:pgNumType w:start="90"/>' + ref('header', 'default', 'missing') + '</w:sectPr></w:sectPrChange>')]);
    expect(first.pageNumberStart).toBe(10);
    expect(next.pageNumberStart).toBeUndefined();
    expect(next.titlePage).toBe(false);
    expect(next.headers.default).toBe(first.headers.default);
  });

  it('reads live header/footer edge distances in mm and suppresses parity filler pages', () => {
    const [resolved] = resolveDocumentSectionParts(catalog(), [section(allRefs() + '<w:pgMar w:header="720" w:footer="0"/>')]);
    expect(resolved.headerDistance).toBe(12.7);
    expect(resolved.footerDistance).toBe(0);
    expect(resolveDocumentPageParts(resolved, { firstPage: false, pageNumber: 2, blank: true })).toMatchObject({ header: null, footer: null, headerDistance: 12.7, footerDistance: 0 });
    expect(resolveDocumentSectionParts(catalog(), [null])[0]).toMatchObject({ headerDistance: 5.08, footerDistance: 5.08 });
  });

  it('applies content overrides to all inherited references without mutating the catalog', () => {
    const original = catalog(), before = JSON.stringify(original), changed = content('편집한 머리말');
    const sections = resolveDocumentSectionParts(original, [section(allRefs()), section()], { 'word/header-default.xml': changed });
    expect(sections[0].headers.default?.content).toBe(changed);
    expect(sections[1].headers.default?.content).toBe(changed);
    expect(sections[1].footers.default?.content).toBe(original.parts[3].content);
    expect(JSON.stringify(original)).toBe(before);
  });

  it('supports new default overrides without a source but never invents first/even parts', async () => {
    const original = await readDocumentPartCatalog();
    const [resolved] = resolveDocumentSectionParts(original, [section('<w:titlePg/>')], { 'word/header1.xml': content('새 머리말'), 'word/footer1.xml': content('새 꼬리말') });
    expect(resolved.headers.default?.path).toBe('word/header1.xml');
    expect(resolved.footers.default?.path).toBe('word/footer1.xml');
    expect(resolved.headers.first).toBeNull();
    expect(resolved.footers.even).toBeNull();
    expect(resolveDocumentSectionParts(original, [undefined])[0].headers.default).toBeNull();
    expect(() => resolveDocumentSectionParts(original, [null], { 'word/header7.xml': content('임의 경로') })).toThrow('경로');
  });

  it('fails explicit missing, wrong-kind, duplicate or malformed references instead of inheriting', () => {
    const cases = [ref('header', 'default', 'missing'), ref('header', 'default', 'footerdefault'), ref('header', 'default', 'headerdefault').repeat(2), ref('header', 'odd', 'headerdefault'), '<w:headerReference w:type="default"/>'];
    for (const bad of cases) expect(() => resolveDocumentSectionParts(catalog(), [section(allRefs()), section(bad)])).toThrow('연결');
    expect(() => resolveDocumentSectionParts(catalog(), [section(ref('header', 'default', 'missing'))], { 'word/header1.xml': content('대체 금지') })).toThrow('missing');
    expect(() => resolveDocumentSectionParts(catalog(), [section(allRefs())], { 'word/header1.xml': content('중복 기본') })).toThrow('기본');
  });

  it('rejects invalid live XML, boolean, numbering and distances', () => {
    for (const input of ['<w:p/>', '<w:sectPr/><w:sectPr/>', '<!DOCTYPE x><w:sectPr/>', section('<w:titlePg w:val="maybe"/>'), section('<w:titlePg/><w:titlePg/>'), section('<w:pgNumType w:start="NaN"/>'), section('<w:pgNumType w:start="2147483648"/>'), section('<w:pgMar w:header="-1"/>')]) expect(() => resolveDocumentSectionParts(catalog(), [input])).toThrow();
  });

  it('re-resolves live final XML after editing, undo and section insertion without rereading the source', () => {
    const sourceCatalog = catalog();
    const editor = new Editor({ extensions: [StarterKit, DocumentFormat, SectionBreak], content: { type: 'doc', attrs: { sectionXml: section(ref('header', 'default', 'headerdefault')) }, content: [content('본문').content![0]] } });
    try {
      const resolve = () => resolveDocumentSectionParts(sourceCatalog, documentSections(editor.state.doc, DEFAULT_PAGE).map(item => item.xml));
      expect(resolve()[0].headers.default?.path).toBe('word/header-default.xml');
      editor.view.dispatch(editor.state.tr.setDocAttribute('sectionXml', section(ref('header', 'default', 'headerfirst'))));
      expect(resolve()[0].headers.default?.path).toBe('word/header-first.xml');
      editor.commands.undo();
      expect(resolve()[0].headers.default?.path).toBe('word/header-default.xml');
      editor.commands.insertContentAt(editor.state.doc.content.size, [{ type: 'sectionBreak', attrs: { xml: section(ref('header', 'even', 'headereven')) } }, { type: 'paragraph' }]);
      const inserted = resolve();
      expect(inserted).toHaveLength(2);
      expect(inserted[0].headers.default).toBeNull();
      expect(inserted[1].headers.default?.path).toBe('word/header-default.xml');
      expect(inserted[1].headers.even?.path).toBe('word/header-even.xml');
    } finally { editor.destroy(); }
  });
});

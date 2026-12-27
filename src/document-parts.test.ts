// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { ADVANCED_MARKERS as marker, createAdvancedFixture } from './advanced-fixture';
import { exportDocx } from './docx';
import { readDocumentPartCatalog, readDocumentParts, writeDocumentPart } from './document-parts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const png = new Uint8Array(readFileSync(`${process.cwd()}/public/document-icon-32.png`));
let source: Uint8Array;
beforeAll(async () => { source = await createAdvancedFixture(png); });
const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');
const content = (value: string): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });
const xml = (value: string) => new DOMParser().parseFromString(value, 'application/xml');
const xmlPart = async (zip: JSZip, path: string) => xml(await zip.file(path)!.async('string'));
function replaceText(node: JSONContent, oldText: string, newText: string): JSONContent {
  return { ...node, ...(node.text ? { text: node.text.replace(oldText, newText) } : {}), ...(node.content ? { content: node.content.map(child => replaceText(child, oldText, newText)) } : {}) };
}

describe('머리말·꼬리말 개별 편집', () => {
  it('관계 ID·실제 파트 경로·문서 설정을 같은 카탈로그로 읽는다', async () => {
    const zip = await JSZip.loadAsync(source);
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', rels.replace('Target="settings.xml"', 'Target="config/settings-main.xml"'));
    zip.remove('word/settings.xml');
    zip.file('word/config/settings-main.xml', `<w:settings xmlns:w="${W}"><w:evenAndOddHeaders/></w:settings>`);
    const result = await readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }));
    expect(result.evenAndOddHeaders).toBe(true);
    expect(Object.values(result.relationships)).toEqual(expect.arrayContaining([{ kind: 'header', path: 'word/header1.xml' }, { kind: 'footer', path: 'word/footer1.xml' }]));
    expect(result.parts.map(part => part.path)).toEqual(['word/header1.xml', 'word/footer1.xml']);
    expect(text(result.parts[0].content)).toContain(marker.header);
  });

  it.each(['0', 'false', 'off'])('짝수·홀수 머리말 설정 %s는 꺼진 것으로 읽는다', async value => {
    const zip = await JSZip.loadAsync(source);
    zip.file('word/settings.xml', `<w:settings xmlns:w="${W}"><w:evenAndOddHeaders w:val="${value}"/></w:settings>`);
    expect((await readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).evenAndOddHeaders).toBe(false);
  });

  it('끊긴 구역 참조는 파트 목록이 비어 있어도 조용히 무시하지 않는다', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="missing"/></w:sectPr></w:body></w:document>`);
    await expect(readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('missing');
  });

  it('새 기본 머리말은 현재 구역에만 연결하고 이전 구역 변경 기록은 보존한다', async () => {
    const zip = await JSZip.loadAsync(await exportDocx(content('본문')));
    const main = await xmlPart(zip, 'word/document.xml'), current = main.getElementsByTagNameNS(W, 'sectPr')[0];
    const history = main.createElementNS(W, 'w:sectPrChange'), old = main.createElementNS(W, 'w:sectPr');
    old.append(main.createElementNS(W, 'w:titlePg')); history.append(old); current.append(history);
    zip.file('word/document.xml', new XMLSerializer().serializeToString(main));
    const result = await writeDocumentPart(await zip.generateAsync({ type: 'uint8array' }), 'word/header1.xml', content('새 기본 머리말'));
    const saved = await xmlPart(await JSZip.loadAsync(result), 'word/document.xml');
    expect(saved.getElementsByTagNameNS(W, 'headerReference')).toHaveLength(1);
    expect(saved.getElementsByTagNameNS(W, 'sectPrChange')[0].getElementsByTagNameNS(W, 'headerReference')).toHaveLength(0);
    expect(saved.getElementsByTagNameNS(W, 'sectPrChange')[0].getElementsByTagNameNS(W, 'titlePg')).toHaveLength(1);
  });

  it('중복 관계 ID와 명시적으로 누락된 설정 파트를 거부한다', async () => {
    const zip = await JSZip.loadAsync(source), relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const first = relationships.match(/<Relationship\s[^>]*\/?\s*>/)![0];
    zip.file('word/_rels/document.xml.rels', relationships.replace('</Relationships>', first + '</Relationships>'));
    await expect(readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('중복');
    zip.file('word/_rels/document.xml.rels', relationships);
    zip.remove('word/settings.xml');
    await expect(readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('settings.xml');
  });

  it('내부 연결로 위장한 URL과 잘못된 설정 값을 거부한다', async () => {
    const zip = await JSZip.loadAsync(source), relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', relationships.replace('Target="header1.xml"', 'Target="https://docx.invalid/word/header1.xml"'));
    await expect(readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('외부');
    zip.file('word/_rels/document.xml.rels', relationships);
    zip.file('word/settings.xml', `<w:settings xmlns:w="${W}"><w:evenAndOddHeaders w:val="unknown"/></w:settings>`);
    await expect(readDocumentPartCatalog(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('켜기');
  });

  it('기존 머리말·꼬리말을 경로와 유형, 편집 가능한 문서로 읽는다', async () => {
    const parts = await readDocumentParts(source);
    expect(parts.map(({ path, kind, type }) => ({ path, kind, type }))).toEqual([
      { path: 'word/header1.xml', kind: 'header', type: 'default' },
      { path: 'word/footer1.xml', kind: 'footer', type: 'default' },
    ]);
    expect(parts[0].content.type).toBe('doc');
    expect(text(parts[0].content)).toContain(marker.header);
    expect(text(parts[1].content)).toContain(marker.footer);
  });

  it('내용 변경이 없으면 원본 패키지를 바이트 단위로 그대로 반환한다', async () => {
    const header = (await readDocumentParts(source))[0];
    const output = await writeDocumentPart(source, header.path, header.content);
    expect(output).toEqual(source);
  });

  it('머리말 수정은 본문·꼬리말·미디어·메모·변경 추적과 구역을 건드리지 않는다', async () => {
    const header = (await readDocumentParts(source))[0];
    const output = await writeDocumentPart(source, header.path, replaceText(header.content, marker.header, 'HEADER: edited company name'));
    const before = await JSZip.loadAsync(source), after = await JSZip.loadAsync(output);
    for (const path of ['word/document.xml', 'word/_rels/document.xml.rels', 'word/footer1.xml', 'word/comments.xml', 'word/footnotes.xml', 'word/styles.xml', 'word/settings.xml', 'word/media/fixture-icon.png', 'docProps/core.xml']) {
      expect(await after.file(path)!.async('uint8array'), path).toEqual(await before.file(path)!.async('uint8array'));
    }
    const parts = await readDocumentParts(output);
    expect(text(parts[0].content)).toContain('HEADER: edited company name');
    expect(text(parts[0].content)).not.toContain(marker.header);
    expect(text(parts[1].content)).toContain(marker.footer);
  });

  it('새 문서에 기본 머리말과 꼬리말을 추가하고 연결·MIME 형식을 생성한다', async () => {
    const blank = await exportDocx(content('본문은 그대로 유지'));
    expect(await readDocumentParts(blank)).toEqual([]);
    const withHeader = await writeDocumentPart(blank, 'word/header1.xml', content('회사 머리말'));
    const complete = await writeDocumentPart(withHeader, 'word/footer1.xml', content('계약 꼬리말'));
    const parts = await readDocumentParts(complete);
    expect(parts.map(part => text(part.content))).toEqual(['회사 머리말', '계약 꼬리말']);
    const zip = await JSZip.loadAsync(complete), main = await xmlPart(zip, 'word/document.xml');
    expect(Array.from(main.getElementsByTagNameNS(W, 't')).map(node => node.textContent).join('')).toBe('본문은 그대로 유지');
    expect(main.getElementsByTagNameNS(W, 'headerReference')).toHaveLength(1);
    expect(main.getElementsByTagNameNS(W, 'footerReference')).toHaveLength(1);
    const rels = await xmlPart(zip, 'word/_rels/document.xml.rels');
    const relationships = Array.from(rels.getElementsByTagNameNS(REL, 'Relationship'));
    for (const kind of ['header', 'footer']) {
      const relationship = relationships.find(rel => rel.getAttribute('Type') === `${R}/${kind}`)!;
      expect(relationship).toBeDefined();
      expect(main.getElementsByTagNameNS(W, `${kind}Reference`)[0].getAttributeNS(R, 'id')).toBe(relationship.getAttribute('Id'));
    }
    const types = await xmlPart(zip, '[Content_Types].xml');
    const overrides = Array.from(types.getElementsByTagNameNS(CT, 'Override'));
    expect(overrides.find(node => node.getAttribute('PartName') === '/word/header1.xml')?.getAttribute('ContentType')).toContain('wordprocessingml.header+xml');
    expect(overrides.find(node => node.getAttribute('PartName') === '/word/footer1.xml')?.getAttribute('ContentType')).toContain('wordprocessingml.footer+xml');
  });

  it('빈 머리말도 연결을 생성하고 재저장 시 중복 관계를 만들지 않는다', async () => {
    const blank = await exportDocx(content('본문'));
    const first = await writeDocumentPart(blank, 'word/header1.xml', { type: 'doc', content: [{ type: 'paragraph' }] });
    const part = (await readDocumentParts(first))[0];
    expect(part.path).toBe('word/header1.xml');
    const second = await writeDocumentPart(first, part.path, part.content);
    expect(second).toEqual(first);
  });

  it('기존 머리말 내부 링크와 새 링크를 서로 다른 관계로 보존한다', async () => {
    const zip = await JSZip.loadAsync(source);
    const header = await zip.file('word/header1.xml')!.async('string');
    zip.file('word/header1.xml', header.replace('</w:hdr>', '<w:p><w:hyperlink r:id="rIdLink"><w:r><w:t>기존 링크</w:t></w:r></w:hyperlink></w:p></w:hdr>'));
    zip.file('word/_rels/header1.xml.rels', `<Relationships xmlns="${REL}"><Relationship Id="rIdLink" Type="${R}/hyperlink" Target="https://example.com/original" TargetMode="External"/></Relationships>`);
    const bytes = await zip.generateAsync({ type: 'uint8array' }), parts = await readDocumentParts(bytes);
    const edited = replaceText(parts[0].content, marker.header, 'HEADER: link test');
    edited.content!.push({ type: 'paragraph', content: [{ type: 'text', text: '새 링크', marks: [{ type: 'link', attrs: { href: 'https://example.com/new' } }] }] });
    const output = await writeDocumentPart(bytes, parts[0].path, edited), result = await JSZip.loadAsync(output);
    const rels = await xmlPart(result, 'word/_rels/header1.xml.rels');
    const relations = Array.from(rels.getElementsByTagNameNS(REL, 'Relationship'));
    expect(relations.map(rel => rel.getAttribute('Target'))).toEqual(expect.arrayContaining(['https://example.com/original', 'https://example.com/new']));
    expect(new Set(relations.map(rel => rel.getAttribute('Id'))).size).toBe(relations.length);
    const outHeader = await xmlPart(result, 'word/header1.xml');
    for (const link of Array.from(outHeader.getElementsByTagNameNS(W, 'hyperlink'))) expect(relations.some(rel => rel.getAttribute('Id') === link.getAttributeNS(R, 'id'))).toBe(true);
    expect(await result.file('word/_rels/document.xml.rels')!.async('string')).toBe(await zip.file('word/_rels/document.xml.rels')!.async('string'));
  });

  it('하위 폴더의 머리말에 있는 그림을 편집 후에도 같은 미디어 관계로 연결한다', async () => {
    const zip = await JSZip.loadAsync(source), main = await xmlPart(zip, 'word/document.xml'), header = await xmlPart(zip, 'word/header1.xml');
    const drawing = header.importNode(main.getElementsByTagNameNS(W, 'drawing')[0], true) as Element;
    drawing.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip')[0].setAttributeNS(R, 'r:embed', 'rIdHeaderImage');
    const paragraph = header.createElementNS(W, 'w:p'), run = header.createElementNS(W, 'w:r');
    run.append(drawing); paragraph.append(run); header.documentElement.append(paragraph);
    zip.remove('word/header1.xml');
    zip.file('word/headers/header-main.xml', new XMLSerializer().serializeToString(header));
    zip.file('word/headers/_rels/header-main.xml.rels', `<Relationships xmlns="${REL}"><Relationship Id="rIdHeaderImage" Type="${R}/image" Target="../media/fixture-icon.png"/></Relationships>`);
    zip.file('word/_rels/document.xml.rels', (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('Target="header1.xml"', 'Target="headers/header-main.xml"'));
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('/word/header1.xml', '/word/headers/header-main.xml'));
    const bytes = await zip.generateAsync({ type: 'uint8array' }), part = (await readDocumentParts(bytes)).find(part => part.kind === 'header')!;
    expect(part.path).toBe('word/headers/header-main.xml');
    const edited = replaceText(part.content, marker.header, 'HEADER: image retained');
    const output = await writeDocumentPart(bytes, part.path, edited), saved = await JSZip.loadAsync(output);
    const savedHeader = await xmlPart(saved, part.path), rels = await xmlPart(saved, 'word/headers/_rels/header-main.xml.rels');
    const blips = savedHeader.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip');
    expect(blips).toHaveLength(1);
    expect(blips[0].getAttributeNS(R, 'embed')).toBe('rIdHeaderImage');
    expect(Array.from(rels.getElementsByTagNameNS(REL, 'Relationship')).find(rel => rel.getAttribute('Id') === 'rIdHeaderImage')?.getAttribute('Target')).toBe('../media/fixture-icon.png');
    expect(await saved.file('word/media/fixture-icon.png')!.async('uint8array')).toEqual(png);
    expect(await saved.file('word/document.xml')!.async('string')).toBe(await zip.file('word/document.xml')!.async('string'));
  });

  it('꼬리말 텍스트를 바꿔도 PAGE 자동 필드의 시작·구분·끝을 유지한다', async () => {
    const footer = (await readDocumentParts(source)).find(part => part.kind === 'footer')!;
    const edited = replaceText(footer.content, marker.footer, 'FOOTER: edited footer');
    const output = await writeDocumentPart(source, footer.path, edited), saved = await JSZip.loadAsync(output);
    const savedFooter = await xmlPart(saved, footer.path);
    expect(Array.from(savedFooter.getElementsByTagNameNS(W, 'instrText')).map(node => node.textContent?.trim())).toContain('PAGE');
    expect(Array.from(savedFooter.getElementsByTagNameNS(W, 'fldChar')).map(node => node.getAttributeNS(W, 'fldCharType'))).toEqual(['begin', 'separate', 'end']);
    expect(Array.from(savedFooter.getElementsByTagNameNS(W, 't')).map(node => node.textContent).join('')).toContain('FOOTER: edited footer');
  });

  it('머리말에 번호 목록을 추가하면 본문 관계와 충돌하지 않는 번호 정의를 추가한다', async () => {
    const header = (await readDocumentParts(source))[0];
    const edited: JSONContent = { ...header.content, content: [...header.content.content!, { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: content('목록 내용').content }] }] };
    const output = await writeDocumentPart(source, header.path, edited), zip = await JSZip.loadAsync(output);
    expect(zip.file('word/numbering.xml')).not.toBeNull();
    const mainRels = await xmlPart(zip, 'word/_rels/document.xml.rels');
    const rels = Array.from(mainRels.getElementsByTagNameNS(REL, 'Relationship'));
    expect(rels.filter(rel => rel.getAttribute('Type') === `${R}/numbering`)).toHaveLength(1);
    expect(new Set(rels.map(rel => rel.getAttribute('Id'))).size).toBe(rels.length);
    const reread = (await readDocumentParts(output))[0];
    expect(reread.content.content?.find(node => node.type === 'orderedList')?.attrs?.start).toBe(3);
    expect(await zip.file('word/document.xml')!.async('string')).toBe(await (await JSZip.loadAsync(source)).file('word/document.xml')!.async('string'));
  });

  it('머리말 이름으로 임의의 패키지 파일을 변경할 수 없다', async () => {
    await expect(writeDocumentPart(source, 'word/document.xml', content('대체'))).rejects.toThrow('경로');
    await expect(writeDocumentPart(source, '../header.xml', content('대체'))).rejects.toThrow('경로');
  });

  it('외부 머리말 연결을 다운로드하거나 편집하지 않는다', async () => {
    const zip = await JSZip.loadAsync(source);
    const original = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', original.replace('Target="header1.xml"', 'Target="https://example.com/header.xml" TargetMode="External"'));
    await expect(readDocumentParts(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow('외부 머리말');
  });
});

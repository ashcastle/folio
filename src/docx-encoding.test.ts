// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/core';
import { ADVANCED_MARKERS as marker, createAdvancedFixture } from './advanced-fixture';
import { exportDocx, importDocx } from './docx';
import { readDocumentPartCatalog, writeDocumentPart } from './document-parts';

type Encoding = 'utf8-bom' | 'utf16le' | 'utf16be';
const unicode = '한글\uFEFF🙂 원문 �';
const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join('');
const replace = (node: JSONContent, before: string, after: string): JSONContent => ({
  ...node, ...(node.text ? { text: node.text.replace(before, after) } : {}),
  ...(node.content ? { content: node.content.map(child => replace(child, before, after)) } : {}),
});
function encode(source: string, encoding: Encoding): Uint8Array {
  const xml = source.replace(/^\uFEFF/, '').replace(/^<\?xml[^?]*\?>/, '');
  const declaration = `<?xml version="1.0" encoding="${encoding === 'utf8-bom' ? 'UTF-8' : 'UTF-16'}" standalone="yes"?>`;
  const bytes = Buffer.from('\uFEFF' + declaration + xml, encoding === 'utf8-bom' ? 'utf8' : 'utf16le');
  return encoding === 'utf16be' ? bytes.swap16() : bytes;
}
let source: Uint8Array;
beforeAll(async () => {
  const zip = await JSZip.loadAsync(await createAdvancedFixture(new Uint8Array(readFileSync('public/document-icon-32.png'))));
  for (const path of ['word/document.xml', 'word/header1.xml', 'word/footer1.xml', 'word/comments.xml']) {
    zip.file(path, (await zip.file(path)!.async('string')).replace('</w:t>', ` ${unicode}</w:t>`));
  }
  source = await zip.generateAsync({ type: 'uint8array' });
});

describe('DOCX package XML encodings', () => {
  it.each(['utf8-bom', 'utf16le', 'utf16be', 'mixed'] as const)('%s: opens, edits, saves and reopens body and stories without losing Unicode or untouched parts', async encoding => {
    const zip = await JSZip.loadAsync(source), plain = await importDocx(source), plainParts = await readDocumentPartCatalog(source);
    let index = 0;
    for (const part of Object.values(zip.files)) if (!part.dir && /\.(xml|rels)$/.test(part.name)) {
      zip.file(part.name, encode(await part.async('string'), encoding === 'mixed' ? (['utf8-bom','utf16le','utf16be'] as const)[index++ % 3] : encoding));
    }
    const encoded = await zip.generateAsync({ type: 'uint8array' }), imported = await importDocx(encoded), catalog = await readDocumentPartCatalog(encoded);
    expect(imported.content).toEqual(plain.content);
    expect(imported.source).toEqual(encoded);
    expect(imported.page).toEqual(plain.page);
    expect(text(imported.content)).toContain(unicode);
    expect(catalog).toEqual(plainParts);

    const changed = replace(imported.content, marker.original, marker.edited);
    const saved = await exportDocx(changed, { source: encoded, page: imported.page });
    expect(text((await importDocx(saved)).content)).toBe(text(changed));
    const savedZip = await JSZip.loadAsync(saved);
    for (const path of ['word/styles.xml','word/header1.xml','word/footer1.xml','word/footnotes.xml','word/media/fixture-icon.png']) {
      expect(await savedZip.file(path)!.async('uint8array')).toEqual(await zip.file(path)!.async('uint8array'));
    }
    expect((await readDocumentPartCatalog(saved)).parts).toEqual(catalog.parts);

    const header = catalog.parts.find(part => part.kind === 'header')!;
    expect(await writeDocumentPart(encoded, header.path, header.content)).toEqual(encoded);
    const headerEdited = await writeDocumentPart(encoded, header.path, replace(header.content, marker.header, '수정한 머리말'));
    const editedCatalog = await readDocumentPartCatalog(headerEdited), editedZip = await JSZip.loadAsync(headerEdited);
    expect(text(editedCatalog.parts.find(part => part.kind === 'header')!.content)).toContain('수정한 머리말');
    expect(text(editedCatalog.parts.find(part => part.kind === 'header')!.content)).toContain(unicode);
    for (const path of ['word/document.xml','word/footer1.xml','word/footnotes.xml','word/comments.xml','word/media/fixture-icon.png']) {
      expect(await editedZip.file(path)!.async('uint8array')).toEqual(await zip.file(path)!.async('uint8array'));
    }
  });

  it('rejects malformed UTF-8 instead of silently replacing original characters', async () => {
    const zip = await JSZip.loadAsync(source), xml = await zip.file('word/document.xml')!.async('string');
    const [before, after] = xml.split(marker.original);
    zip.file('word/document.xml', Buffer.concat([Buffer.from(before), Buffer.from([0xc3,0x28]), Buffer.from(after)]));
    await expect(importDocx(await zip.generateAsync({ type: 'uint8array' }))).rejects.toThrow(/word\/document.xml.*인코딩/);
  });
});

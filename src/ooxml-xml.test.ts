// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { decodePackageXml, decodePackageXmlPart, parsePackageXml } from './ooxml-xml';

const content = '<root>한글\uFEFF🙂 �</root>';
function bytes(encoding: 'utf8' | 'utf16le' | 'utf16be', declaration?: string, bom = true) {
  const source = (bom ? '\uFEFF' : '') + (declaration === undefined ? '' : `<?xml version="1.0" encoding="${declaration}"?>`) + content;
  const result = Buffer.from(source, encoding === 'utf16be' ? 'utf16le' : encoding);
  return encoding === 'utf16be' ? result.swap16() : result;
}

describe('package XML byte decoding', () => {
  it('reports when a UTF-8-only reader needs a replacement copy and respects caller limits', () => {
    expect(decodePackageXmlPart(bytes('utf8', 'UTF-8', false), 'part').transcoded).toBe(false);
    for (const kind of ['utf8', 'utf16le', 'utf16be'] as const) expect(decodePackageXmlPart(bytes(kind), 'part').transcoded).toBe(true);
    const input = bytes('utf8', 'UTF-8', false);
    expect(() => decodePackageXml(input, 'sheet.xml', input.length - 1)).toThrow('너무 큽니다');
    expect(decodePackageXml(input, 'sheet.xml', input.length)).toContain(content);
  });

  it.each([
    ['utf8', undefined, false], ['utf8', 'UTF-8', false], ['utf8', 'uTf-8', true],
    ['utf16le', undefined, true], ['utf16be', undefined, true],
    ['utf16le', 'UTF-16', true], ['utf16be', 'UTF-16', true],
    ['utf16le', 'UTF-16LE', false], ['utf16be', 'UTF-16BE', false],
  ] as const)('reads %s / %s / BOM=%s without stripping text characters', (encoding, declaration, bom) => {
    const original = bytes(encoding, declaration, bom), copy = original.slice();
    expect(parsePackageXml(original, 'word/document.xml').documentElement.textContent).toBe('한글\uFEFF🙂 �');
    expect(original).toEqual(copy);
    expect(decodePackageXml(original, 'part')).not.toMatch(/encoding="UTF-16/);
  });

  it.each([
    ['utf8', 'UTF-16', true], ['utf8', 'UTF-16LE', false],
    ['utf16le', 'UTF-8', true], ['utf16be', 'UTF-16LE', true],
    ['utf16le', 'UTF-16', false], ['utf16be', 'UTF-16', false],
    ['utf8', 'windows-1252', false],
  ] as const)('rejects inconsistent/unsupported %s / %s / BOM=%s declarations', (encoding, declaration, bom) => {
    expect(() => parsePackageXml(bytes(encoding, declaration, bom), 'word/styles.xml')).toThrow(/word\/styles.xml.*인코딩/);
  });

  it('rejects invalid Unicode bytes without replacement or fallback', () => {
    for (const damaged of [
      Buffer.from([0xc0,0xaf]), Buffer.from([0xef,0xbb,0xbf,0xed,0xa0,0x80]),
      Buffer.from([0xff,0xfe,0x3c]), Buffer.from([0xff,0xfe,0,0xd8]),
      Buffer.from([0xfe,0xff,0xdc,0]), Buffer.from([0xff,0xfe,0,0,0x3c,0,0,0]),
    ]) expect(() => parsePackageXml(damaged, 'part')).toThrow(/인코딩/);
  });

  it('retains XML and entity validation after decoding', () => {
    const source = '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE root [<!ENTITY value "text">]><root>&value;</root>';
    expect(() => parsePackageXml(Buffer.from('\uFEFF'+source, 'utf16le'), 'word/header1.xml')).toThrow(/외부 엔터티/);
    expect(() => parsePackageXml(new TextEncoder().encode('<root>'), 'word/footer1.xml')).toThrow(/word\/footer1.xml.*XML 형식/);
    expect(() => parsePackageXml(new Uint8Array(16*1024*1024+1), 'word/document.xml')).toThrow(/너무 큽니다/);
    expect(parsePackageXml('\uFEFF<?xml version="1.0"?><root>\uFEFF</root>', 'generated').documentElement.textContent).toBe('\uFEFF');
  });
});

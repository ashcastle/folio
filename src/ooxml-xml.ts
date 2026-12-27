/** XML package parts are bytes, not necessarily UTF-8 strings. Decode before
 * DOMParser so JSZip cannot silently replace invalid data or expose a BOM to
 * WebKit as text preceding the XML declaration. Original ZIP entries stay intact. */
const MAX_XML_BYTES = 16 * 1024 * 1024;
type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be';
const encodingError = (part: string, detail: string) => new Error(`${part}: XML 인코딩을 읽을 수 없습니다. ${detail}`);

export function decodePackageXmlPart(bytes: Uint8Array, part: string, maxBytes = MAX_XML_BYTES): { source: string; transcoded: boolean } {
  if (bytes.byteLength > maxBytes) throw new Error(`${part}: XML이 너무 큽니다.`);
  const starts = (...prefix: number[]) => prefix.every((value, index) => bytes[index] === value);
  if (starts(0, 0, 0xfe, 0xff) || starts(0xff, 0xfe, 0, 0) || starts(0, 0, 0xff, 0xfe) || starts(0xfe, 0xff, 0, 0)) {
    throw encodingError(part, 'UTF-8 또는 UTF-16 XML을 사용하세요.');
  }
  const bom: Encoding | undefined = starts(0xef, 0xbb, 0xbf) ? 'utf-8' : starts(0xff, 0xfe) ? 'utf-16le' : starts(0xfe, 0xff) ? 'utf-16be' : undefined;
  const encoding: Encoding = bom ?? (starts(0x3c, 0, 0x3f, 0) ? 'utf-16le' : starts(0, 0x3c, 0, 0x3f) ? 'utf-16be' : 'utf-8');
  let source: string;
  try { source = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw encodingError(part, `${encoding.toUpperCase()} 바이트가 손상되었습니다.`); }

  const declaration = /^<\?xml\s[\s\S]*?\?>/.exec(source)?.[0];
  const attribute = declaration && /\bencoding\s*=\s*(['"])([^'"]+)\1/.exec(declaration);
  const declared = attribute?.[2].toLowerCase();
  const supported = ['utf-8', 'utf-16', 'utf-16le', 'utf-16be'];
  if (declared && !supported.includes(declared)) throw encodingError(part, 'UTF-8 또는 UTF-16 XML을 사용하세요.');
  if (declared && declared !== encoding && !(declared === 'utf-16' && bom && bom !== 'utf-8')) {
    throw encodingError(part, '인코딩 선언과 실제 바이트 순서가 일치하지 않습니다.');
  }
  if (encoding !== 'utf-8' && !bom && declared !== encoding) throw encodingError(part, 'UTF-16 바이트 순서 표시 또는 명시적인 UTF-16LE/UTF-16BE 선언이 필요합니다.');
  // DOMParser receives an already decoded JS string. Its transport is no longer
  // the source byte encoding; keep the declaration consistent in this copy only.
  if (attribute && declared !== 'utf-8') source = source.replace(declaration!, declaration!.replace(attribute[0], 'encoding="UTF-8"'));
  return { source, transcoded: !!bom || encoding !== 'utf-8' };
}

export function decodePackageXml(bytes: Uint8Array, part: string, maxBytes = MAX_XML_BYTES): string {
  return decodePackageXmlPart(bytes, part, maxBytes).source;
}

export function parsePackageXml(value: string | Uint8Array, part: string): XMLDocument {
  const source = typeof value === 'string' ? value.replace(/^\uFEFF/, '') : decodePackageXml(value, part);
  if (source.length > MAX_XML_BYTES) throw new Error(`${part}: XML이 너무 큽니다.`);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error(`${part}: 외부 엔터티가 포함된 XML은 열 수 없습니다.`);
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error(`${part}: XML 형식이 올바르지 않습니다.`);
  return doc;
}

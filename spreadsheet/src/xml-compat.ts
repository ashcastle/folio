import type JSZip from 'jszip';
import { decodePackageXml, decodePackageXmlPart } from '../../src/ooxml-xml';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const UNPREFIXED = new Set([MAIN, PACKAGE_REL, 'http://schemas.openxmlformats.org/package/2006/content-types']);
const DECLARATION = /xmlns:([\w.-]+)\s*=\s*["']([^"']+)["']/g;
// Keep the codec's existing expanded archive limit; large worksheets may exceed
// the document editor's smaller per-part limit.
const MAX_XML_BYTES = 160 * 1024 * 1024;

// The reader only indexes commentsN.xml, vmlDrawingN.vml and tableN.xml.
// openpyxl instead writes xl/comments/commentN.xml and commentsDrawingN.vml.
// Allocate collision-free aliases in the reader package only. The archive
// used for export always retains the original paths and relationship IDs.
function objectAliases(zip:JSZip) {
  const aliases = new Map<string,string>();
  let next = 1;
  for (const path of Object.keys(zip.files)) {
    const format = /^xl\/comments\/comment\d+\.xml$/i.test(path) ? (n:number)=>`xl/comments${n}.xml` :
      /^xl\/drawings\/commentsDrawing\d+\.vml$/i.test(path) ? (n:number)=>`xl/drawings/vmlDrawing${n}.vml` :
      /^xl\/tables\/[^/]+\.xml$/.test(path) && !/^xl\/tables\/table\d+\.xml$/.test(path) ? (n:number)=>`xl/tables/table${n}.xml` : undefined;
    if (!format) continue;
    while (zip.file(format(next))) next++;
    aliases.set(path,format(next++));
  }
  return aliases;
}

function worksheetObjectTarget(type: string, target: string, aliases?:ReadonlyMap<string,string>): string | undefined {
  // ExcelJS indexes these parts by fixed relative strings instead of resolving
  // relationship URIs. Absolute package paths and dotted relatives are valid.
  const pattern = type === `${REL}/table` ? /^xl\/tables\/table\d+\.xml$/
    : type === `${REL}/comments` ? /^xl\/comments\d+\.xml$/
    : type === `${REL}/vmlDrawing` ? /^xl\/drawings\/vmlDrawing\d+\.vml$/ : undefined;
  if (!pattern || !target || /[?#:]|^\/\//.test(target)) return;
  const segments = target.startsWith('/') ? [] : ['xl', 'worksheets'];
  for (const segment of target.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') { if (!segments.length) return; segments.pop(); }
    else segments.push(segment);
  }
  const raw = segments.join('/'), path = aliases?.get(raw) ?? raw;
  if (pattern.test(path)) return `../${path.slice(3)}`;
}

export function parseSpreadsheetXml(value: string | Uint8Array, part: string): Document {
  const source = typeof value === 'string' ? value.replace(/^\uFEFF/, '') : decodePackageXml(value, part, MAX_XML_BYTES);
  if (source.length > MAX_XML_BYTES) throw new Error(`${part}: XML이 너무 큽니다.`);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error(`${part}: 외부 엔터티가 포함된 XML은 열 수 없습니다.`);
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  const error = doc.getElementsByTagNameNS('*', 'parsererror')[0];
  if (error) {
    const detail = error.textContent?.replace(/\s+/g, ' ').trim().slice(0, 220) ?? '';
    throw new Error(`Excel XML을 읽을 수 없습니다. (${part}) ${detail}`);
  }
  return doc;
}

/** ExcelJS matches qualified tag names rather than namespace URIs. Normalize only
 * its known namespaces in the in-memory reader copy, never the original file. */
export function normalizeSpreadsheetXml(source: string, part = 'XML', aliases?:ReadonlyMap<string,string>): string {
  source = source.replace(/^\uFEFF/, '');
  const worksheetRels = /^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(part);
  // ExcelJS dispatches on the literal xdr:wsDr name. With openpyxl's
  // default namespace it otherwise creates no drawing and then reads .anchors
  // from undefined when reconciling the sheet. Normalize only the reader copy.
  const drawing = /^xl\/drawings\/[^/]+\.xml$/.test(part) && source.includes(XDR);
  const comments = /^xl\/comments\d+\.xml$/.test(part);
  if (!drawing && !comments && !worksheetRels && ![...source.matchAll(DECLARATION)].some(([, prefix, uri]) => UNPREFIXED.has(uri) || (uri === REL && prefix !== 'r'))) return source;
  const doc = parseSpreadsheetXml(source, part);
  let changed = false;
  for (let node of Array.from(doc.getElementsByTagName('*'))) {
    for (const attribute of Array.from(node.attributes)) {
      const drawingBinding = drawing && attribute.namespaceURI === XMLNS && attribute.value === XDR && attribute.localName !== 'xdr';
      if (drawingBinding || (attribute.prefix === 'xmlns' && (UNPREFIXED.has(attribute.value) || (attribute.value === REL && attribute.localName !== 'r')))) {
        node.removeAttributeNode(attribute); changed = true;
      }
    }
    if (worksheetRels && node.namespaceURI === PACKAGE_REL && node.localName === 'Relationship' && node.getAttribute('TargetMode') !== 'External') {
      const target = node.getAttribute('Target') ?? '';
      const relative = worksheetObjectTarget(node.getAttribute('Type') ?? '', target,aliases);
      if (relative && relative !== target) { node.setAttribute('Target', relative); changed = true; }
    }
    const needsDrawingPrefix = drawing && node.namespaceURI === XDR && node.prefix !== 'xdr';
    if (needsDrawingPrefix || (node.prefix && UNPREFIXED.has(node.namespaceURI ?? ''))) {
      const replacement = doc.createElementNS(node.namespaceURI, needsDrawingPrefix ? `xdr:${node.localName}` : node.localName);
      for (const attribute of Array.from(node.attributes)) replacement.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
      // Give XMLSerializer an explicit binding for the name ExcelJS expects.
      if (!needsDrawingPrefix) replacement.setAttributeNS(XMLNS, 'xmlns', node.namespaceURI!);
      else if (node.parentElement?.lookupNamespaceURI('xdr') !== XDR) replacement.setAttributeNS(XMLNS, 'xmlns:xdr', XDR);
      while (node.firstChild) replacement.appendChild(node.firstChild);
      node.replaceWith(replacement); node = replacement; changed = true;
    }
    if (comments && node.namespaceURI === MAIN && node.localName === 't' && node.parentElement?.localName === 'text') {
      // ExcelJS reads rich runs in notes but skips an ordinary <text><t>.
      const run = doc.createElementNS(MAIN,'r');
      node.replaceWith(run);
      run.appendChild(node);
      changed = true;
    }
    for (const attribute of Array.from(node.attributes)) {
      if (attribute.namespaceURI === REL && attribute.prefix !== 'r') {
        node.removeAttributeNode(attribute);
        node.setAttributeNS(XMLNS, 'xmlns:r', REL);
        node.setAttributeNS(REL, `r:${attribute.localName}`, attribute.value);
        changed = true;
      }
    }
  }
  return changed ? new XMLSerializer().serializeToString(doc) : source;
}

export async function prepareSpreadsheetXml(zip: JSZip) {
  const texts = new Map<string, string>();
  const aliases = objectAliases(zip);
  let changed = false;
  // Reuse these texts in the codec instead of inflating worksheets a second time.
  for (const file of Object.values(zip.files)) {
    const path = aliases.get(file.name) ?? file.name;
    if (file.dir || !/^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml|comments[^/]*\.xml|tables\/[^/]+\.xml|theme\/[^/]+\.xml|drawings\/[^/]+\.(?:xml|vml)|.*\.rels))$/.test(path)) continue;
    const { source, transcoded } = decodePackageXmlPart(await file.async('uint8array'), file.name, MAX_XML_BYTES);
    const normalized = normalizeSpreadsheetXml(source, path, aliases);
    texts.set(path, normalized);
    // ExcelJS also decodes all of its XML as UTF-8. Replace encoded parts only
    // in this reader copy, even when namespace normalization is unnecessary.
    if (path !== file.name) zip.remove(file.name);
    if (path !== file.name || transcoded || normalized !== source) { zip.file(path, normalized); changed = true; }
  }
  return { changed, read: async (path: string) => {
    if (texts.has(path)) return texts.get(path);
    const file = zip.file(path);
    if (!file) return;
    const source = decodePackageXml(await file.async('uint8array'), path, MAX_XML_BYTES);
    texts.set(path, source);
    return source;
  } };
}

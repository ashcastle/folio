import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/core';
import { exportDocx, importDocx } from './docx';
import { serializeXml, standaloneXml } from './ooxml-preservation';
import { readDocumentOnOff, resolveDocumentSectionParts } from './document-part-layout';
import { parsePackageXml as parse } from './ooxml-xml';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MAIN = 'word/document.xml';
const MAIN_RELS = 'word/_rels/document.xml.rels';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export type DocumentPart = {
  path: string;
  kind: 'header' | 'footer';
  type?: 'default' | 'first' | 'even';
  content: JSONContent;
  warnings: string[];
};
type PartDescriptor = Omit<DocumentPart, 'content' | 'warnings'>;
export interface DocumentPartCatalog {
  parts: DocumentPart[];
  relationships: Record<string, { kind: 'header' | 'footer'; path: string }>;
  evenAndOddHeaders: boolean;
  warnings: string[];
}

const elements = (root: Document | Element, namespace: string, name: string) => Array.from(root.getElementsByTagNameNS(namespace, name));
const serialize = (root: Element) => DECL + serializeXml(root);
const relPath = (part: string) => { const slash = part.lastIndexOf('/'); return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`; };
function resolveTarget(part: string, target: string): string {
  if (!target || target.includes('\\')) throw new Error('문서 내부 연결 경로가 올바르지 않습니다.');
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(target)) throw new Error('외부 머리말·꼬리말은 지원하지 않습니다.');
  const base = new URL(part, 'https://docx.invalid/'), resolved = new URL(target, base);
  if (resolved.origin !== base.origin || resolved.search || resolved.hash) throw new Error('외부 머리말·꼬리말은 지원하지 않습니다.');
  const path = decodeURIComponent(resolved.pathname.slice(1));
  if (path.split('/').some(segment => !segment || segment === '.' || segment === '..') || /[\\\u0000-\u001f]/.test(path)) throw new Error('문서 내부 연결 경로가 올바르지 않습니다.');
  return path;
}
function relativeTarget(part: string, destination: string): string {
  const from = part.split('/').slice(0, -1), to = destination.split('/');
  while (from.length && to.length && from[0] === to[0]) { from.shift(); to.shift(); }
  return [...from.map(() => '..'), ...to].join('/');
}
async function partXml(zip: JSZip, path: string): Promise<XMLDocument> {
  const part = zip.file(path);
  if (!part) throw new Error(`문서 내부 파일을 찾을 수 없습니다: ${path}`);
  const size = (part as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  if (size > 16 * 1024 * 1024) throw new Error('문서 내부 XML이 너무 큽니다.');
  return parse(await part.async('uint8array'), path);
}
async function openPackage(source: Uint8Array | ArrayBuffer): Promise<JSZip> {
  if (source.byteLength > 32 * 1024 * 1024) throw new Error('32MB 이하 DOCX를 선택하세요.');
  const zip = await JSZip.loadAsync(source);
  const entries = Object.values(zip.files);
  if (entries.length > 2000 || entries.reduce((sum, item) => sum + ((item as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0) > 128 * 1024 * 1024) throw new Error('압축 해제된 문서가 너무 큽니다.');
  if (entries.some(entry => /vbaProject\.bin$/i.test(entry.name))) throw new Error('매크로가 포함된 문서는 지원하지 않습니다.');
  return zip;
}
function currentSections(main: XMLDocument): Element[] {
  return elements(main, W, 'sectPr').filter(section => section.parentElement?.namespaceURI === W && (section.parentElement.localName === 'body' || section.parentElement.localName === 'pPr' && section.parentElement.parentElement?.localName === 'p'));
}
async function packageMetadata(zip: JSZip): Promise<{ parts: PartDescriptor[]; relationships: DocumentPartCatalog['relationships']; main: XMLDocument; settingsPath?: string }> {
  const main = await partXml(zip, MAIN), rels = zip.file(MAIN_RELS) ? await partXml(zip, MAIN_RELS) : emptyRelationships();
  if (rels.documentElement.namespaceURI !== REL || rels.documentElement.localName !== 'Relationships') throw new Error('문서 내부 관계 XML이 올바르지 않습니다.');
  const found: PartDescriptor[] = [];
  const relationships: DocumentPartCatalog['relationships'] = Object.create(null), ids = new Set<string>();
  let settingsPath: string | undefined;
  const references = currentSections(main).flatMap(section => Array.from(section.children));
  for (const rel of elements(rels, REL, 'Relationship')) {
    const id = rel.getAttribute('Id');
    if (!id || /\s/.test(id) || ids.has(id)) throw new Error('문서 내부 관계 ID가 없거나 중복되었습니다.');
    ids.add(id);
    const type = rel.getAttribute('Type'), kind = type === `${R}/header` ? 'header' : type === `${R}/footer` ? 'footer' : undefined;
    if (!kind && type !== `${R}/settings`) continue;
    if (rel.getAttribute('TargetMode') === 'External') throw new Error('외부 머리말·꼬리말은 지원하지 않습니다.');
    if (rel.hasAttribute('TargetMode') && rel.getAttribute('TargetMode') !== 'Internal') throw new Error('문서 내부 연결 방식이 올바르지 않습니다.');
    const path = resolveTarget(MAIN, rel.getAttribute('Target') ?? '');
    if (!kind) { if (settingsPath) throw new Error('문서 설정 연결이 중복되었습니다.'); settingsPath = path; continue; }
    relationships[id] = { kind, path };
    const existing = found.find(part => part.path === path);
    if (existing) { if (existing.kind !== kind) throw new Error('머리말·꼬리말 연결의 종류가 일치하지 않습니다.'); continue; }
    const referenceType = references.find(ref => ref.namespaceURI === W && ref.localName === `${kind}Reference` && ref.getAttributeNS(R, 'id') === id)?.getAttributeNS(W, 'type');
    found.push({ path, kind, ...(referenceType && ['default', 'first', 'even'].includes(referenceType) ? { type: referenceType as DocumentPart['type'] } : {}) });
  }
  return { parts: found, relationships, main, settingsPath };
}
async function descriptors(zip: JSZip): Promise<PartDescriptor[]> { return (await packageMetadata(zip)).parts; }
function emptyRelationships(): XMLDocument { return parse(`<Relationships xmlns="${REL}"/>`, 'relationships'); }
async function createDefaultPart(zip: JSZip, path: string): Promise<PartDescriptor> {
  const kind = path === 'word/header1.xml' ? 'header' : path === 'word/footer1.xml' ? 'footer' : undefined;
  if (!kind) throw new Error('새 머리말·꼬리말의 경로가 올바르지 않습니다.');
  const main = await partXml(zip, MAIN), body = elements(main, W, 'body')[0];
  if (!body) throw new Error('DOCX 본문을 찾을 수 없습니다.');
  let sections = currentSections(main);
  const references = sections.flatMap(section => Array.from(section.children)).filter(reference => reference.namespaceURI === W && reference.localName === `${kind}Reference`);
  if (references.some(ref => ref.getAttributeNS(W, 'type') === 'default')) throw new Error('기본 머리말·꼬리말이 이미 있습니다. 기존 항목을 선택하세요.');
  const rels = zip.file(MAIN_RELS) ? await partXml(zip, MAIN_RELS) : emptyRelationships();
  const ids = new Set(elements(rels, REL, 'Relationship').map(rel => rel.getAttribute('Id'))); let index = 1;
  while (ids.has(`rId${index}`)) index++;
  const id = `rId${index}`, rel = rels.createElementNS(REL, 'Relationship');
  rel.setAttribute('Id', id); rel.setAttribute('Type', `${R}/${kind}`); rel.setAttribute('Target', relativeTarget(MAIN, path));
  rels.documentElement.append(rel);
  if (!sections.length) { const section = main.createElementNS(W, 'w:sectPr'); body.append(section); sections = [section]; }
  for (const section of sections) {
    const reference = main.createElementNS(W, `w:${kind}Reference`);
    reference.setAttributeNS(W, 'w:type', 'default'); reference.setAttributeNS(R, 'r:id', id);
    const before = Array.from(section.children).find(child => kind === 'header' ? child.localName !== 'headerReference' : !['headerReference', 'footerReference'].includes(child.localName));
    section.insertBefore(reference, before ?? null);
  }
  zip.file(MAIN, serialize(main.documentElement)); zip.file(MAIN_RELS, serialize(rels.documentElement));
  if (!zip.file(path)) zip.file(path, `${DECL}<w:${kind === 'header' ? 'hdr' : 'ftr'} xmlns:w="${W}" xmlns:r="${R}"><w:p/></w:${kind === 'header' ? 'hdr' : 'ftr'}>`);
  const types = await partXml(zip, '[Content_Types].xml');
  if (!elements(types, CT, 'Override').some(item => item.getAttribute('PartName') === `/${path}`)) {
    const type = types.createElementNS(CT, 'Override'); type.setAttribute('PartName', `/${path}`); type.setAttribute('ContentType', `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`); types.documentElement.append(type);
    zip.file('[Content_Types].xml', serialize(types.documentElement));
  }
  return { path, kind, type: 'default' };
}
function rebaseRelationships(doc: XMLDocument, from: string, to: string): XMLDocument {
  const copy = parse(serialize(doc.documentElement), 'relationships');
  for (const rel of elements(copy, REL, 'Relationship')) if (rel.getAttribute('TargetMode') !== 'External') {
    rel.setAttribute('Target', relativeTarget(to, resolveTarget(from, rel.getAttribute('Target') ?? '')));
  }
  return copy;
}
async function virtualDocument(zip: JSZip, part: PartDescriptor): Promise<{ bytes: Uint8Array; root: XMLDocument; relationships: XMLDocument }> {
  const root = await partXml(zip, part.path);
  if (root.documentElement.namespaceURI !== W || root.documentElement.localName !== (part.kind === 'header' ? 'hdr' : 'ftr')) throw new Error('머리말·꼬리말 XML이 올바르지 않습니다.');
  const doc = parse(`<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body/></w:document>`, 'part-document');
  for (const attr of Array.from(root.documentElement.attributes)) {
    if (attr.namespaceURI === XMLNS || attr.name.startsWith('xmlns')) doc.documentElement.setAttributeNS(XMLNS, attr.name, attr.value);
    else doc.documentElement.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  }
  const body = elements(doc, W, 'body')[0];
  for (const child of Array.from(root.documentElement.children)) body.append(doc.importNode(child, true));
  const relationships = zip.file(relPath(part.path)) ? await partXml(zip, relPath(part.path)) : emptyRelationships();
  const virtual = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
  virtual.file(MAIN, serialize(doc.documentElement));
  virtual.file(MAIN_RELS, serialize(rebaseRelationships(relationships, part.path, MAIN).documentElement));
  return { bytes: await virtual.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), root, relationships };
}

/** Read each existing header/footer with the same document schema used by the body editor. */
export async function readDocumentParts(source: Uint8Array | ArrayBuffer): Promise<DocumentPart[]> {
  return (await readDocumentPartCatalog(source)).parts;
}

/** Read a package once for the header/footer catalog and document-level switches. */
export async function readDocumentPartCatalog(source?: Uint8Array | ArrayBuffer): Promise<DocumentPartCatalog> {
  if (!source) return { parts: [], relationships: {}, evenAndOddHeaders: false, warnings: [] };
  const zip = await openPackage(source), metadata = await packageMetadata(zip);
  const result: DocumentPartCatalog = { parts: [], relationships: metadata.relationships, evenAndOddHeaders: false, warnings: [] };
  const settingsPath = metadata.settingsPath ?? (zip.file('word/settings.xml') ? 'word/settings.xml' : undefined);
  if (settingsPath) {
    const settings = (await partXml(zip, settingsPath)).documentElement;
    if (settings.namespaceURI !== W || settings.localName !== 'settings') throw new Error('문서 설정 XML이 올바르지 않습니다.');
    const switches = Array.from(settings.children).filter(element => element.namespaceURI === W && element.localName === 'evenAndOddHeaders');
    if (switches.length > 1) throw new Error('짝수·홀수 머리말 설정이 중복되었습니다.');
    result.evenAndOddHeaders = readDocumentOnOff(switches[0]);
  }
  for (const part of metadata.parts) {
    const virtual = await virtualDocument(zip, part), imported = await importDocx(virtual.bytes);
    result.parts.push({ ...part, content: imported.content, warnings: imported.warnings });
    result.warnings.push(...imported.warnings.filter(warning => !result.warnings.includes(warning)));
  }
  // Also fail explicitly for dangling refs when no relationships/parts were found.
  resolveDocumentSectionParts(result, currentSections(metadata.main).map(standaloneXml));
  return result;
}

/** Edit an existing part, or create a default word/header1.xml or word/footer1.xml. */
export async function writeDocumentPart(source: Uint8Array | ArrayBuffer, path: string, content: JSONContent): Promise<Uint8Array> {
  const zip = await openPackage(source), existing = (await descriptors(zip)).find(part => part.path === path);
  const part = existing ?? await createDefaultPart(zip, path);
  const virtual = await virtualDocument(zip, part);
  const before = await importDocx(virtual.bytes);
  if (JSON.stringify(before.content) === JSON.stringify(content)) return existing ? new Uint8Array(source instanceof ArrayBuffer ? source.slice(0) : source.slice()) : zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const edited = await JSZip.loadAsync(await exportDocx(content, { source: virtual.bytes }));
  const output = await partXml(edited, MAIN), body = elements(output, W, 'body')[0];
  if (!body) throw new Error('머리말·꼬리말 저장 결과가 올바르지 않습니다.');
  const newRoot = virtual.root.documentElement;
  const blocks = Array.from(body.children).filter(node => node.namespaceURI !== W || node.localName !== 'sectPr');
  newRoot.replaceChildren(...blocks.map(block => virtual.root.importNode(block, true)));
  if (!newRoot.children.length) newRoot.append(virtual.root.createElementNS(W, 'w:p'));
  zip.file(part.path, serialize(newRoot));

  // Keep original part relationships, including unused links. Add newly used links/images,
  // rebasing their targets from the temporary body document back to the real part path.
  const usedIds = new Set<string>();
  for (const node of [newRoot, ...Array.from(newRoot.getElementsByTagName('*'))]) for (const attr of Array.from(node.attributes)) if (attr.namespaceURI === R) usedIds.add(attr.value);
  const outputRels = rebaseRelationships(await partXml(edited, MAIN_RELS), MAIN, part.path);
  const originalIds = new Set(elements(virtual.relationships, REL, 'Relationship').map(rel => rel.getAttribute('Id')));
  for (const rel of elements(outputRels, REL, 'Relationship')) if (usedIds.has(rel.getAttribute('Id') ?? '') && !originalIds.has(rel.getAttribute('Id'))) virtual.relationships.documentElement.append(virtual.relationships.importNode(rel, true));
  if (virtual.relationships.documentElement.children.length || zip.file(relPath(part.path))) zip.file(relPath(part.path), serialize(virtual.relationships.documentElement));

  // Numbering and image data live at package scope. The body itself is never re-exported.
  for (const entry of Object.values(edited.files)) if (!entry.dir && (entry.name === 'word/numbering.xml' || entry.name.startsWith('word/media/') || entry.name === '[Content_Types].xml' || entry.name === 'word/styles.xml' && !zip.file(entry.name))) zip.file(entry.name, await entry.async('uint8array'));
  if (edited.file('word/numbering.xml')) {
    const mainRels = await partXml(zip, MAIN_RELS);
    const all = elements(mainRels, REL, 'Relationship');
    if (!all.some(rel => rel.getAttribute('Type') === `${R}/numbering`)) {
      const ids = new Set(all.map(rel => rel.getAttribute('Id'))); let index = 1;
      while (ids.has(`rId${index}`)) index++;
      const rel = mainRels.createElementNS(REL, 'Relationship');
      rel.setAttribute('Id', `rId${index}`); rel.setAttribute('Type', `${R}/numbering`); rel.setAttribute('Target', 'numbering.xml');
      mainRels.documentElement.append(rel); zip.file(MAIN_RELS, serialize(mainRels.documentElement));
    }
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

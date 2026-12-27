import { Inflate } from 'fflate';
import { getSlideCount, getSlideSize, getSlides, loadPresentation, type PresentationData } from '@office-kit/pptx';
import type { PrintPreviewDocument } from './print-preview';

const MAX_BYTES = 32 * 1024 * 1024;
export const PPTX_LOAD_LIMITS = {
  maxEntries: 5000,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
  maxXmlPartBytes: 16 * 1024 * 1024,
  maxTotalXmlBytes: 64 * 1024 * 1024,
} as const;
const MAX_SLIDES = 200, MAX_XML_NODES = 100_000, MAX_TOTAL_NODES = 1_000_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const fail = (message: string): never => { throw new Error(`PPTX: ${message}`); };
interface ZipEntry { name: string; start: number; compressed: number; size: number; method: number }
export interface PptxInspection { warnings: string[]; slideCount: number; presentation: PresentationData }

/** Only inspects ZIP metadata. The library remains responsible for package loading. */
function zipEntries(bytes: Uint8Array): ZipEntry[] {
  if (bytes.byteLength > MAX_BYTES) fail('32MB보다 큰 파일은 열 수 없습니다.');
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf) fail('암호화된 Office 파일 또는 이전 PPT 형식은 열 수 없습니다.');
  if (bytes.length < 22) fail('올바른 ZIP 문서가 아닙니다.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fits = (at: number, length: number) => { if (at < 0 || length < 0 || at + length > bytes.length) fail('ZIP 문서가 잘렸습니다.'); };
  const u16 = (at: number) => { fits(at, 2); return view.getUint16(at, true); };
  const u32 = (at: number) => { fits(at, 4); return view.getUint32(at, true); };
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  if (end < Math.max(0, bytes.length - 65557)) fail('올바른 ZIP 문서가 아닙니다.');
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) fail('분할 ZIP 문서는 지원하지 않습니다.');
  const count = u16(end + 10), centralSize = u32(end + 12), centralStart = u32(end + 16);
  if (count === 65535 || centralStart === 0xffffffff || centralSize === 0xffffffff || (end >= 20 && u32(end - 20) === 0x07064b50)) fail('ZIP64 문서는 지원하지 않습니다.');
  if (count > PPTX_LOAD_LIMITS.maxEntries) fail('ZIP 항목이 5000개를 초과합니다.');
  if (centralStart + centralSize > end) fail('ZIP 목차가 올바르지 않습니다.');
  const entries: ZipEntry[] = [], names = new Set<string>();
  let at = centralStart, total = 0, xmlTotal = 0;
  for (let index = 0; index < count; index++) {
    fits(at, 46);
    if (u32(at) !== 0x02014b50) fail('ZIP 목차가 올바르지 않습니다.');
    const flags = u16(at + 8), method = u16(at + 10), compressed = u32(at + 20), size = u32(at + 24), local = u32(at + 42);
    const nameLength = u16(at + 28), extraLength = u16(at + 30), commentLength = u16(at + 32);
    fits(at + 46, nameLength + extraLength + commentLength);
    let name: string;
    try { name = utf8.decode(bytes.subarray(at + 46, at + 46 + nameLength)); } catch { return fail('ZIP 항목 이름의 인코딩을 읽을 수 없습니다.'); }
    if (/[%\\\x00-\x1f?#]/.test(name) || name.startsWith('/') || name.split('/').some(segment => segment === '.' || segment === '..')) fail('올바르지 않은 ZIP 항목 경로입니다.');
    if (names.has(name.toLowerCase())) fail('이름이 중복된 ZIP 항목이 있습니다.');
    names.add(name.toLowerCase());
    if (flags & 0x41) fail('암호화된 ZIP 문서는 열 수 없습니다.');
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) fail('ZIP64 문서는 지원하지 않습니다.');
    if (/vbaProject|vbaData|_xmlsignatures/i.test(name)) fail(/_xmlsignatures/i.test(name) ? '전자 서명된 문서는 서명 보존을 위해 열 수 없습니다.' : '매크로가 포함된 문서는 열 수 없습니다.');
    total += size;
    if (total > PPTX_LOAD_LIMITS.maxTotalUncompressedBytes) fail('압축 해제 크기가 128MB를 초과합니다.');
    if (/\.(xml|rels)$/i.test(name)) {
      xmlTotal += size;
      if (size > PPTX_LOAD_LIMITS.maxXmlPartBytes || xmlTotal > PPTX_LOAD_LIMITS.maxTotalXmlBytes) fail('XML 크기 한도(개별 16MB, 전체 64MB)를 초과합니다.');
    }
    fits(local, 30);
    if (u32(local) !== 0x04034b50 || (u16(local + 6) & 0x41)) fail('암호화되었거나 올바르지 않은 ZIP 항목입니다.');
    if (u16(local + 8) !== method || (method !== 0 && method !== 8)) fail('지원하지 않는 ZIP 압축 방식입니다.');
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    fits(start, compressed);
    if (start + compressed > centralStart) fail('ZIP 항목이 목차와 겹칩니다.');
    if (method === 0 && size !== compressed) fail('ZIP 항목 크기가 올바르지 않습니다.');
    entries.push({ name, start, compressed, size, method });
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (at !== centralStart + centralSize) fail('ZIP 목차 크기가 올바르지 않습니다.');
  return entries;
}

/** Preflight XML before the library's recursive parser can allocate an unbounded tree. */
function readXml(bytes: Uint8Array, entry: ZipEntry): string {
  let output: Uint8Array;
  const input = bytes.subarray(entry.start, entry.start + entry.compressed);
  if (entry.method === 0) output = input;
  else {
    output = new Uint8Array(entry.size);
    let produced = 0;
    const inflate = new Inflate(chunk => {
      if (produced + chunk.length > entry.size) fail('XML의 실제 압축 해제 크기가 선언된 크기를 초과합니다.');
      output.set(chunk, produced); produced += chunk.length;
    });
    try {
      for (let offset = 0; offset < input.length; offset += 4096) inflate.push(input.subarray(offset, offset + 4096), offset + 4096 >= input.length);
    } catch (error) { if (error instanceof Error && error.message.startsWith('PPTX:')) throw error; return fail('XML 압축 데이터가 손상되었습니다.'); }
    if (produced !== entry.size) fail('XML 압축 해제 크기가 올바르지 않습니다.');
  }
  let source: string;
  try { source = utf8.decode(output); } catch { return fail('XML 인코딩을 읽을 수 없습니다. UTF-8 문서로 다시 저장해 주세요.'); }
  if (/<\?xml[^?]*encoding\s*=\s*["'](?!utf-?8["'])/i.test(source)) fail('UTF-8 이외의 XML 인코딩은 지원하지 않습니다.');
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) fail('DTD 또는 엔티티 선언이 있는 문서는 열 수 없습니다.');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(source)) fail('XML에 올바르지 않은 제어 문자가 있습니다.');
  return source;
}

function checkXmlStructure(source: string): number {
  let depth = 0, count = 0, last = 0, textSize = 0;
  const refs = (value: string) => {
    for (const match of value.matchAll(/&([^;\s<]*);?/g)) {
      const name = match[1];
      if (!match[0].endsWith(';') || !/^(?:amp|lt|gt|apos|quot|#\d+|#x[\da-f]+)$/i.test(name)) fail('XML 문자 참조가 올바르지 않습니다.');
      if (name.startsWith('#')) {
        const point = Number.parseInt(name.slice(name[1]?.toLowerCase() === 'x' ? 2 : 1), name[1]?.toLowerCase() === 'x' ? 16 : 10);
        if (!(point === 9 || point === 10 || point === 13 || (point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) && point !== 0xfffe && point !== 0xffff))) fail('XML 문자 참조가 올바르지 않습니다.');
      }
    }
  };
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:"[^"]*"|'[^']*'|[^'">])*>/g;
  for (const match of source.matchAll(tags)) {
    const text = source.slice(last, match.index);
    refs(text); textSize += text.trim().length; last = match.index! + match[0].length;
    const tag = match[0];
    if (tag.startsWith('<![CDATA[')) textSize += tag.length - 12;
    if (textSize > 2_000_000) fail('XML 한 부분의 텍스트가 200만 자를 초과합니다.');
    if (tag.startsWith('<?') || tag.startsWith('<!')) continue;
    refs(tag);
    if (tag.startsWith('</')) depth--;
    else {
      if (++count > MAX_XML_NODES) fail('XML 요소 수가 100000개를 초과합니다.');
      if (!/\/\s*>$/.test(tag)) depth++;
      if ((tag.match(/\s[^\s=/>]+\s*=/g)?.length ?? 0) > 1000) fail('XML 속성이 너무 많습니다.');
      for (const span of tag.matchAll(/\b(?:gridSpan|rowSpan)\s*=\s*["']([^"']+)["']/g)) if (!/^\d+$/.test(span[1]) || Number(span[1]) > 1000) fail('표의 병합 범위가 너무 큽니다.');
    }
    if (depth < 0 || depth > 128) fail('XML 중첩 깊이 한도(128)를 초과했거나 구조가 올바르지 않습니다.');
  }
  refs(source.slice(last));
  if (depth !== 0) fail('XML 요소가 올바르게 닫히지 않았습니다.');
  return count;
}

function xmlDocument(source: string): Document {
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) fail('XML 문서가 손상되었습니다.');
  return document;
}

export async function inspectPptx(bytes: Uint8Array): Promise<PptxInspection> {
  const entries = zipEntries(bytes), warnings = new Set<string>();
  let nodes = 0, hasPresentation = false, hasTypes = false;
  for (const entry of entries) {
    if (!/\.(xml|rels)$/i.test(entry.name)) continue;
    const source = readXml(bytes, entry);
    nodes += checkXmlStructure(source);
    if (nodes > MAX_TOTAL_NODES) fail('문서 전체 XML 요소가 너무 많습니다.');
    if (/http:\/\/purl\.oclc\.org\/ooxml\//.test(source)) fail('Strict OOXML 문서는 아직 지원하지 않습니다. 일반 PowerPoint 프레젠테이션으로 다시 저장해 주세요.');
    if (entry.name === '[Content_Types].xml') {
      hasTypes = true;
      const doc = xmlDocument(source);
      for (const type of Array.from(doc.documentElement.children)) {
        const contentType = type.getAttribute('ContentType') ?? '';
        if (/macroEnabled|vbaProject/i.test(contentType)) fail('매크로가 포함된 문서는 열 수 없습니다.');
        if (/digital-signature/i.test(contentType)) fail('전자 서명된 문서는 서명 보존을 위해 열 수 없습니다.');
        if (contentType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' && type.getAttribute('PartName') !== '/ppt/presentation.xml') fail('이 문서의 본문 경로는 지원하지 않습니다. PowerPoint에서 다시 저장해 주세요.');
      }
    }
    if (entry.name === 'ppt/presentation.xml') {
      hasPresentation = true;
      const doc = xmlDocument(source);
      if (doc.documentElement.namespaceURI !== 'http://schemas.openxmlformats.org/presentationml/2006/main') fail('PowerPoint 본문 형식이 올바르지 않습니다.');
      if (doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/presentationml/2006/main', 'sldId').length > MAX_SLIDES) fail('슬라이드는 200장까지 열 수 있습니다.');
    }
    if (entry.name.endsWith('.rels')) {
      for (const rel of Array.from(xmlDocument(source).getElementsByTagNameNS('http://schemas.openxmlformats.org/package/2006/relationships', 'Relationship'))) {
        const type = rel.getAttribute('Type') ?? '', external = rel.getAttribute('TargetMode') === 'External';
        if (/digital-signature|vbaProject/i.test(type)) fail('매크로 또는 전자 서명이 포함된 문서는 열 수 없습니다.');
        if (external && /\/(?:officeDocument|slide|slideLayout|slideMaster|theme)$/.test(type)) fail('문서 본문이 외부 파일을 참조하여 열 수 없습니다.');
        if (external && !/\/hyperlink$/.test(type)) warnings.add('외부 파일을 참조하는 그림·미디어는 불러오지 않습니다. 원본 연결은 저장할 때 유지됩니다.');
      }
    }
    if (/<(?:[\w.-]+:)?(?:oleObj|videoFile|audioFile|relIds)\b/.test(source)) warnings.add('임베디드 객체·미디어·SmartArt 일부는 미리보기에 표시되지 않을 수 있으며 원본 데이터는 저장 시 유지됩니다.');
  }
  if (!hasTypes || !hasPresentation) fail('PowerPoint 본문이 없는 문서입니다.');
  let presentation: PresentationData;
  try { presentation = await loadPresentation(bytes, { limits: PPTX_LOAD_LIMITS }); }
  catch (error) { return fail(`문서를 읽을 수 없습니다. ${error instanceof Error ? error.message : String(error)}`); }
  const slideCount = getSlideCount(presentation);
  if (slideCount < 1 || slideCount > MAX_SLIDES) fail('슬라이드는 1~200장이어야 합니다.');
  const size = getSlideSize(presentation);
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width < 36000 * 50 || size.height < 36000 * 50 || size.width > 36000 * 1000 || size.height > 36000 * 1000) fail('슬라이드 크기는 각 변 50~1000mm 범위여야 합니다.');
  // Resolve references now, so missing slides fail before the editor changes mode.
  if (getSlides(presentation).length !== slideCount) fail('슬라이드 참조가 올바르지 않습니다.');
  return { warnings: [...warnings], slideCount, presentation };
}

/** SVG from the renderer is untrusted whenever a font, link, or image came from a file. */
export function prepareSlideSvg(source: string) {
  if (source.length > 32 * 1024 * 1024) fail('슬라이드가 너무 커서 표시할 수 없습니다.');
  const doc = xmlDocument(source), root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') fail('슬라이드 화면을 만들지 못했습니다.');
  let removed = false;
  const fallback = !!root.querySelector('[data-pptx-fallback]');
  const forbidden = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base', 'form', 'input', 'button', 'img', 'source', 'track', 'audio', 'video', 'animate', 'animatemotion', 'animatetransform', 'set']);
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (forbidden.has(element.localName.toLowerCase())) { element.remove(); removed = true; continue; }
    for (const attr of Array.from(element.attributes)) {
      const name = attr.localName.toLowerCase(), value = attr.value;
      const local = /^#[\w:.-]+$/.test(value);
      const image = element.localName === 'image' && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i.test(value);
      if (name.startsWith('on') || /^(?:src|srcdoc|srcset|ping|action|formaction|poster|background|codebase)$/.test(name) || ((name === 'href') && !local && !image) || name === 'style' && /(?:url\s*\(|@import|expression\s*\(|[\\<>])/i.test(value) || /url\s*\(/i.test(value) && !/^url\(\s*['"]?#[\w:.-]+['"]?\s*\)$/.test(value)) {
        element.removeAttributeNode(attr); removed = true;
      }
    }
  }
  return { root, removed, fallback };
}
function printSvg(source: string) {
  const { root, removed, fallback } = prepareSlideSvg(source);
  return { svg: new XMLSerializer().serializeToString(root), removed, fallback };
}

export async function safePrintPptx(bytes: Uint8Array): Promise<PrintPreviewDocument> {
  const inspected = await inspectPptx(bytes), { renderSlideToSvg } = await import('./pptx-render');
  const warnings = new Set(inspected.warnings), size = getSlideSize(inspected.presentation)!;
  const page = { width: size.width / 36000, height: size.height / 36000 };
  const slides: string[] = [];
  let totalSize = 0;
  for (const slide of getSlides(inspected.presentation)) {
    const rendered = printSvg(renderSlideToSvg(inspected.presentation, slide));
    totalSize += rendered.svg.length;
    if (totalSize > 64 * 1024 * 1024) fail('전체 슬라이드 인쇄 내용이 64MB를 초과합니다.');
    if (rendered.fallback) warnings.add('일부 도형·객체는 대체 표시로 인쇄됩니다. 인쇄 미리보기를 확인해 주세요.');
    if (rendered.removed) warnings.add('인쇄 문서에서 외부 링크 또는 지원하지 않는 리소스를 제외했습니다.');
    slides.push(`<section class="officer-print-page">${rendered.svg}</section>`);
  }
  warnings.add('설치된 글꼴에 따라 줄바꿈과 글자 모양이 달라질 수 있습니다.');
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; base-uri 'none'; form-action 'none'"><title>슬라이드 인쇄</title><style>@page{size:${page.width}mm ${page.height}mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0}.officer-print-page{width:${page.width}mm;height:${page.height}mm;overflow:hidden;break-after:page;background:white}.officer-print-page:last-child{break-after:auto}.officer-print-page>svg{display:block;width:100%;height:100%}a{pointer-events:none;color:inherit;text-decoration:inherit}@media print{.officer-print-page{margin:0;box-shadow:none}}</style></head><body>${slides.join('')}</body></html>`;
  return { html, page, pageCount: inspected.slideCount, warnings: [...warnings] };
}

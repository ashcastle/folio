import type { JSONContent } from '@tiptap/core';
import type { DocumentPart, DocumentPartCatalog } from './document-parts';
import { OOXML_NS, parseFragment } from './ooxml-preservation';

export type DocumentPartType = 'default' | 'first' | 'even';
type PartVariants = Record<DocumentPartType, DocumentPart | null>;
export interface SectionDocumentParts {
  index: number;
  titlePage: boolean;
  evenAndOddHeaders: boolean;
  /** Explicit logical page-number restart. Absent means continue the preceding section. */
  pageNumberStart?: number;
  /** Unsupported chapter-number prefixes keep the field's cached result. */
  pageNumberFormat?: string;
  /** Distances from the corresponding paper edge, in millimetres. */
  headerDistance: number;
  footerDistance: number;
  headers: PartVariants;
  footers: PartVariants;
}
export interface PageDocumentParts {
  header: DocumentPart | null;
  footer: DocumentPart | null;
  type: DocumentPartType;
  headerDistance: number;
  footerDistance: number;
}
const variants: DocumentPartType[] = ['default', 'first', 'even'];
const blank = (): PartVariants => ({ default: null, first: null, even: null });
const direct = (element: Element | undefined, name: string) => Array.from(element?.children ?? []).filter(child => child.namespaceURI === OOXML_NS.w && child.localName === name);
const one = (element: Element | undefined, name: string) => {
  const found = direct(element, name);
  if (found.length > 1) throw new Error(`구역의 ${name} 설정이 중복되었습니다.`);
  return found[0];
};

/** Presence alone means true; explicit false/0/off must not be treated as enabled. */
export function readDocumentOnOff(element: Element | undefined): boolean {
  if (!element) return false;
  const value = element.getAttributeNS(OOXML_NS.w, 'val');
  if (value == null || ['true', '1', 'on'].includes(value)) return true;
  if (['false', '0', 'off'].includes(value)) return false;
  throw new Error(`${element.localName}: 켜기·끄기 값이 올바르지 않습니다.`);
}

function sectionElement(value: string | null | undefined): Element | undefined {
  if (value == null) return undefined;
  const fragment = parseFragment(value), root = fragment.firstElementChild;
  if (fragment.children.length !== 1 || !root || root.namespaceURI !== OOXML_NS.w || root.localName !== 'sectPr' || Array.from(fragment.childNodes).some(node => node.nodeType === 3 && node.textContent?.trim())) throw new Error('머리말·꼬리말의 구역 XML이 올바르지 않습니다.');
  return root;
}
function distance(margins: Element | undefined, kind: 'header' | 'footer'): number {
  const raw = margins?.getAttributeNS(OOXML_NS.w, kind);
  if (raw == null) return 5.08; // Existing Folio default: 288 twips.
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > 1000 * 1440 / 25.4) throw new Error(`${kind}: 머리말·꼬리말 거리가 올바르지 않습니다.`);
  return Number(raw) * 25.4 / 1440;
}

/**
 * Resolve live editor XML, not the original package's section order. Missing refs
 * inherit the SAME type from the preceding section (Word's documented behavior).
 * Explicit broken refs never fall back to a different part or variant.
 * https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/e9535962-4cf3-4279-9367-637241e4b195
 */
export function resolveDocumentSectionParts(
  catalog: DocumentPartCatalog,
  sectionXmls: readonly (string | null | undefined)[],
  overrides: Readonly<Record<string, JSONContent>> = {},
): SectionDocumentParts[] {
  if (sectionXmls.length > 1000 || sectionXmls.reduce((size, value) => size + (value?.length ?? 0), 0) > 64 * 1024 * 1024) throw new Error('머리말·꼬리말 구역 설정이 너무 큽니다.');
  const parts = new Map(catalog.parts.map(part => [part.path, part]));
  const added = new Map<'header' | 'footer', DocumentPart>();
  for (const [path, content] of Object.entries(overrides)) {
    if (!content || content.type !== 'doc') throw new Error('머리말·꼬리말 편집 내용이 올바르지 않습니다.');
    const existing = parts.get(path);
    if (existing) parts.set(path, { ...existing, content });
    else {
      const kind = path === 'word/header1.xml' ? 'header' : path === 'word/footer1.xml' ? 'footer' : undefined;
      if (!kind) throw new Error(`원본에 없는 머리말·꼬리말 경로입니다: ${path}`);
      const part: DocumentPart = { path, kind, type: 'default', content, warnings: [] };
      parts.set(path, part); added.set(kind, part);
    }
  }
  const result: SectionDocumentParts[] = [];
  for (const [index, xml] of sectionXmls.entries()) {
    const section = sectionElement(xml), previous = result.at(-1);
    const headers = previous ? { ...previous.headers } : blank(), footers = previous ? { ...previous.footers } : blank();
    for (const kind of ['header', 'footer'] as const) {
      const seen = new Set<DocumentPartType>(), target = kind === 'header' ? headers : footers;
      for (const reference of direct(section, `${kind}Reference`)) {
        const type = reference.getAttributeNS(OOXML_NS.w, 'type') as DocumentPartType | null;
        const id = reference.getAttributeNS(OOXML_NS.r, 'id');
        if (!type || !variants.includes(type) || !id || seen.has(type)) throw new Error(`구역 ${index + 1}의 ${kind} 연결 유형·ID가 없거나 중복되었습니다.`);
        seen.add(type);
        const relation = Object.hasOwn(catalog.relationships, id) ? catalog.relationships[id] : undefined;
        const part = relation && parts.get(relation.path);
        if (!relation || relation.kind !== kind || !part || part.kind !== kind) throw new Error(`구역 ${index + 1}의 ${kind} 연결(${id})을 찾을 수 없습니다.`);
        if (type === 'default' && added.has(kind)) throw new Error('기본 머리말·꼬리말이 이미 있습니다. 기존 항목을 편집하세요.');
        target[type] = part;
      }
      // A newly edited default part is linked to all sections when exported.
      // This fallback applies only to a new permitted part, never an unresolved r:id.
      if (!previous && added.has(kind)) target.default = added.get(kind)!;
    }
    const margins = one(section, 'pgMar'), numbering = one(section, 'pgNumType');
    const rawStart = numbering?.getAttributeNS(OOXML_NS.w, 'start');
    if (rawStart != null && (!/^-?\d+$/.test(rawStart) || !Number.isSafeInteger(Number(rawStart)) || Number(rawStart) < -2147483648 || Number(rawStart) > 2147483647)) throw new Error('구역의 시작 쪽 번호가 올바르지 않습니다.');
    result.push({ index, titlePage: readDocumentOnOff(one(section, 'titlePg')), evenAndOddHeaders: catalog.evenAndOddHeaders,
      ...(rawStart != null ? { pageNumberStart: Number(rawStart) } : {}),
      pageNumberFormat: numbering?.hasAttributeNS(OOXML_NS.w, 'chapStyle') || numbering?.hasAttributeNS(OOXML_NS.w, 'chapSep') ? 'chapter' : numbering?.getAttributeNS(OOXML_NS.w, 'fmt') ?? 'decimal',
      headerDistance: distance(margins, 'header'), footerDistance: distance(margins, 'footer'), headers, footers });
  }
  return result;
}

/** pageNumber is the logical number after pgNumType.start/continuation, not a physical index. */
export function resolveDocumentPageParts(section: SectionDocumentParts, page: { firstPage: boolean; pageNumber: number; blank?: boolean }): PageDocumentParts {
  if (!Number.isSafeInteger(page.pageNumber)) throw new Error('쪽 번호가 올바르지 않습니다.');
  const type: DocumentPartType = page.firstPage && section.titlePage ? 'first' : section.evenAndOddHeaders && page.pageNumber % 2 === 0 ? 'even' : 'default';
  return { type, header: page.blank ? null : section.headers[type], footer: page.blank ? null : section.footers[type], headerDistance: section.headerDistance, footerDistance: section.footerDistance };
}

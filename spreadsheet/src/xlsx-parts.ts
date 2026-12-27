import type JSZip from 'jszip';
import { parseSpreadsheetXml } from './xml-compat';

export const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export class SpreadsheetPreservationError extends Error {}
export function invalid(message: string): never { throw new SpreadsheetPreservationError(message); }
export const serialize = (doc: Document) => new XMLSerializer().serializeToString(doc);
export const children = (node: Element, name: string) => Array.from(node.children).filter(child => child.localName === name);
export const child = (node: Element, name: string): Element | undefined => children(node, name)[0];
export const descendants = (node: Element | Document, name: string) => Array.from(node.getElementsByTagNameNS('*', name));

export function relativePart(base: string, target: string): string {
  const stack = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!stack.length) invalid('원본 관계 경로가 올바르지 않습니다.');
      stack.pop();
    } else stack.push(segment);
  }
  return stack.join('/');
}
export async function readPart(zip: JSZip, path: string): Promise<Document> {
  const file = zip.file(path);
  if (!file) invalid('원본 개체 연결을 확인하지 못했습니다.');
  return parseSpreadsheetXml(await file.async('uint8array'), path);
}
export async function relatedParts(zip: JSZip, path: string, types: string[]) {
  const rels = zip.file(path.replace(/([^/]+)$/, '_rels/$1.rels'));
  if (!rels) return [];
  const result: {type: string; path: string}[] = [];
  for (const rel of Array.from((await readPart(zip, rels.name)).documentElement.children)) {
    const type = rel.getAttribute('Type')?.split('/').pop();
    if (!type || !types.includes(type) || rel.getAttribute('TargetMode') === 'External') continue;
    result.push({type, path: relativePart(path, rel.getAttribute('Target') ?? '')});
  }
  return result;
}

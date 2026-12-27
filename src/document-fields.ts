import type { JSONContent } from '@tiptap/core';
import { OOXML_NS, parseFragment } from './ooxml-preservation';

type PageField = 'PAGE' | 'NUMPAGES';
export interface PageFieldContext { pageNumber: number; pageCount: number; numberFormat?: string }
type Field = { instruction: string; result: Element[]; dynamic?: { kind: PageField; format?: string } };
const W = OOXML_NS.w;
const value = (element: Element | undefined, name = 'val') => element?.getAttributeNS(W, name);
const children = (element: Element | undefined, name: string) => Array.from(element?.children ?? []).filter(child => child.namespaceURI === W && child.localName === name);
const locked = (element: Element) => element.hasAttributeNS(W, 'fldLock') && !['false', '0', 'off'].includes(value(element, 'fldLock')!);

function instruction(source: string): Field['dynamic'] {
  const head = /^\s*(PAGE|NUMPAGES)\b/i.exec(source); if (!head) return;
  let rest = source.slice(head[0].length), format: string | undefined;
  while (rest.trim()) {
    const match = /^\s*\\\*\s+([A-Za-z]+)\b/.exec(rest); if (!match) return;
    const name = match[1]; rest = rest.slice(match[0].length);
    if (/^MERGEFORMAT$/i.test(name)) continue;
    const formats: Record<string, string> = { Arabic: 'decimal', ARABIC: 'decimal', arabic: 'decimal', ROMAN: 'upperRoman', roman: 'lowerRoman', ALPHABETIC: 'upperLetter', alphabetic: 'lowerLetter' };
    if (!Object.hasOwn(formats, name) || format) return;
    format = formats[name];
  }
  return { kind: head[1].toUpperCase() as PageField, ...(format ? { format } : {}) };
}

/** Inspect field instructions as data. Nested/formula/locked fields keep their
 * cached result; no instructions, links or external field data are executed. */
function readField(xml: unknown): Field | undefined {
  let root: Element; try { root = parseFragment(xml); } catch { return; }
  const all = Array.from(root.getElementsByTagNameNS(W, '*'));
  const simple = root.children.length === 1 && root.firstElementChild?.namespaceURI === W && root.firstElementChild.localName === 'fldSimple' ? root.firstElementChild : undefined;
  if (!simple && !all.some(el => el.localName === 'fldChar')) return;
  let code = '', eligible = false;
  const result: Element[] = [];
  if (simple) {
    code = value(simple, 'instr') ?? '';
    eligible = !locked(simple) && all.filter(el => ['fldSimple', 'fldChar'].includes(el.localName)).length === 1;
    // Nested complex fields can occur in a simple field's cached result.
    const states: boolean[] = [];
    for (const el of all) {
      if (el.localName === 'fldChar') {
        const type = value(el, 'fldCharType');
        if (type === 'begin') states.push(false); else if (type === 'separate' && states.length) states[states.length - 1] = true; else if (type === 'end') states.pop();
      } else if (['t', 'tab', 'br', 'cr'].includes(el.localName) && states.every(Boolean)) result.push(el);
    }
  } else {
    const states: boolean[] = []; let begins = 0, separators = 0, ends = 0, valid = true, isLocked = false;
    for (const el of all) {
      if (el.localName === 'fldSimple') valid = false;
      if (el.localName === 'fldChar') {
        const type = value(el, 'fldCharType');
        if (type === 'begin') { states.push(false); begins++; isLocked ||= locked(el); }
        else if (type === 'separate' && states.length) { states[states.length - 1] = true; separators++; }
        else if (type === 'end' && states.length) { states.pop(); ends++; }
        else valid = false;
      } else if (el.localName === 'instrText' && states.length === 1 && !states[0]) code += el.textContent ?? '';
      else if (['t', 'tab', 'br', 'cr'].includes(el.localName)) {
        if (states.length && states.every(Boolean)) result.push(el);
        else if (!states.length) valid = false;
      }
    }
    eligible = valid && !isLocked && !states.length && begins === 1 && separators === 1 && ends === 1;
  }
  return { instruction: code, result, ...(eligible ? { dynamic: instruction(code) } : {}) };
}

function resultStyle(element: Element, target: HTMLElement) {
  const run = element.parentElement?.namespaceURI === W && element.parentElement.localName === 'r' ? element.parentElement : undefined;
  const props = children(run, 'rPr')[0], prop = (name: string) => children(props, name)[0];
  const enabled = (name: string) => { const item = prop(name); return !!item && !['false', '0', 'off'].includes(value(item) ?? ''); };
  if (prop('b')) target.style.fontWeight = enabled('b') ? 'bold' : 'normal'; if (prop('i')) target.style.fontStyle = enabled('i') ? 'italic' : 'normal';
  const font = prop('rFonts'), family = value(font, 'ascii') || value(font, 'hAnsi') || value(font, 'eastAsia');
  if (family) target.style.fontFamily = JSON.stringify(family);
  const size = Number(value(prop('sz'))); if (size > 0 && size <= 3276) target.style.fontSize = `${size / 2}pt`;
  const color = value(prop('color')); if (color && /^[\da-f]{6}$/i.test(color)) target.style.color = `#${color}`;
  const decorations = [];
  if (prop('u') && value(prop('u')) !== 'none') decorations.push('underline'); if (enabled('strike')) decorations.push('line-through');
  if (decorations.length) target.style.textDecoration = decorations.join(' ');
  const vertical = value(prop('vertAlign')); if (vertical === 'superscript' || vertical === 'subscript') { target.style.verticalAlign = vertical === 'superscript' ? 'super' : 'sub'; target.style.fontSize = size > 0 && size <= 3276 ? `${size * .375}pt` : '.75em'; }
}

/** Render saved field results, retaining raw OOXML in the document model. */
export function renderDocumentField(dom: HTMLElement, xml: unknown, fallback: string): void {
  const field = readField(xml); dom.classList.add('document-field'); dom.style.verticalAlign = 'baseline'; dom.style.whiteSpace = 'pre-wrap';
  if (!field) { dom.textContent = fallback; return; }
  dom.title = field.instruction ? `필드: ${field.instruction.trim()}` : '필드';
  for (const item of field.result) {
    const span = dom.ownerDocument.createElement('span'); resultStyle(item, span);
    span.textContent = item.localName === 't' ? item.textContent : item.localName === 'tab' ? '\t' : '\n'; dom.append(span);
  }
  if (field.dynamic) { dom.dataset.pageField = field.dynamic.kind; if (field.dynamic.format) dom.dataset.numberFormat = field.dynamic.format; }
}

export function formatPageNumber(number: number, format = 'decimal'): string | undefined {
  if (!Number.isSafeInteger(number)) return;
  if (format === 'decimal') return String(number);
  if (format === 'decimalZero') return number >= 0 ? String(number).padStart(2, '0') : String(number);
  if (number < 1) return;
  if (format === 'upperLetter' || format === 'lowerLetter') {
    let text = ''; for (let n = number; n > 0; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(65 + (n - 1) % 26) + text;
    return format === 'lowerLetter' ? text.toLowerCase() : text;
  }
  if ((format === 'upperRoman' || format === 'lowerRoman') && number <= 3999) {
    let text = '', n = number;
    for (const [value, letters] of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']] as const) while (n >= value) { text += letters; n -= value; }
    return format === 'lowerRoman' ? text.toLowerCase() : text;
  }
}

/** Apply only to presentation clones, never to an editor's live document DOM. */
export function updatePageFields(root: HTMLElement, context: PageFieldContext): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-page-field]')) {
    const page = element.dataset.pageField === 'PAGE', format = element.dataset.numberFormat ?? (page ? context.numberFormat : 'decimal');
    if (page && context.numberFormat === 'chapter') continue;
    const text = formatPageNumber(page ? context.pageNumber : context.pageCount, format); if (text === undefined) continue;
    const styled = element.firstElementChild?.cloneNode(false) as HTMLElement | undefined;
    const value = styled ?? element.ownerDocument.createElement('span'); value.textContent = text; element.replaceChildren(value);
  }
}

export function createPageField(kind: PageField): JSONContent {
  return { type: 'ooxmlInline', attrs: { kind: 'field', label: '필드', preview: '1', xml: `<w:fldSimple xmlns:w="${W}" w:instr="${kind}" w:dirty="true"><w:r><w:t>1</w:t></w:r></w:fldSimple>` } };
}

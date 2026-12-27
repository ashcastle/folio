import { generateJSON, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TextStyleKit } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { DocumentFormat } from './extensions';
import { ObjectExtensions } from './objects';

export type TextDocumentFormat = 'txt' | 'md' | 'html' | 'htm';
type Mark = NonNullable<JSONContent['marks']>[number];
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const MAX_BLOCKS = 50_000;
const MAX_NODES = 50_000;
const MAX_TABLE_CELLS = 100_000;
const MAX_TABLE_SPAN = 1_000;
const structureError = () => new Error('문서 구조가 너무 큽니다. 표 또는 문서 내용을 나누어 열어 주세요.');
const mono: Mark = { type: 'textStyle', attrs: { fontFamily: 'Courier New' } };
const paragraph = (content: JSONContent[] = []): JSONContent => ({ type: 'paragraph', ...(content.length ? { content } : {}) });
const literal = (text: string, marks?: Mark[]): JSONContent[] => text ? [{ type: 'text', text, ...(marks?.length ? { marks } : {}) }] : [];
const safeHref = (value: string) => /^(?:https?:\/\/|mailto:|#)/i.test(value) && !/[\u0000-\u0020\u007f]/.test(value);

/** Decode before parsing; never turn undecodable bytes into replacement characters. */
function decode(bytes: Uint8Array, warnings: Set<string>): string {
  if (bytes.length > MAX_TEXT_BYTES) throw new Error('32MB 이하의 텍스트 문서를 선택하세요.');
  let result: string;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) result = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) result = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
    else {
      try { result = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch {
        result = new TextDecoder('euc-kr', { fatal: true }).decode(bytes);
        warnings.add('UTF-8이 아닌 텍스트를 한국어 인코딩(CP949/EUC-KR)으로 읽었습니다. 글자가 올바른지 확인하세요.');
      }
    }
  } catch { throw new Error('텍스트 인코딩을 읽을 수 없습니다. UTF-8 또는 BOM이 있는 UTF-16으로 저장해 다시 열어 주세요.'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(result)) throw new Error('문서로 저장할 수 없는 제어 문자 또는 바이너리 데이터가 포함되어 있습니다.');
  if (result.includes('\ufffd')) warnings.add('원문에 이미 대체 문자(�)가 포함되어 있습니다. 원본 인코딩을 확인하세요.');
  return result.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function inline(value: string, warnings: Set<string>, marks: Mark[] = [], depth = 0): JSONContent[] {
  if (depth > 12) return literal(value, marks);
  const result: JSONContent[] = [];
  let plain = '', index = 0;
  const flush = () => { result.push(...literal(plain, marks)); plain = ''; };
  while (index < value.length) {
    if (result.length >= MAX_NODES) throw structureError();
    const remaining = value.slice(index);
    const escaped = /^\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/.exec(remaining);
    if (escaped) { plain += escaped[1]; index += escaped[0].length; continue; }
    const ticks = /^`+/.exec(remaining)?.[0];
    if (ticks) {
      const end = value.indexOf(ticks, index + ticks.length);
      if (end >= 0) { flush(); result.push(...literal(value.slice(index + ticks.length, end), [...marks, mono])); index = end + ticks.length; continue; }
    }
    const link = /^(!?)\[([^\]\n]*)\]\(([^\s()]*(?:\([^()]*\)[^\s()]*)*)(?:\s+["'][^"']*["'])?\)/.exec(remaining);
    if (link) {
      if (link[1]) {
        flush(); result.push(...literal(`[그림: ${link[2] || '설명 없음'}]`, marks));
        warnings.add('Markdown 그림은 설명 텍스트로 가져옵니다. 필요한 그림은 문서에 직접 삽입하세요.');
        index += link[0].length; continue;
      }
      if (safeHref(link[3])) {
        flush(); result.push(...inline(link[2], warnings, [...marks, { type: 'link', attrs: { href: link[3], target: '_blank', rel: 'noopener noreferrer' } }], depth + 1));
        index += link[0].length; continue;
      }
    }
    const delimiter = ['**', '__', '~~', '*', '_'].find(token => remaining.startsWith(token));
    if (delimiter && !(delimiter.includes('_') && /[\p{L}\p{N}]/u.test(value[index - 1] ?? ''))) {
      const end = value.indexOf(delimiter, index + delimiter.length);
      if (end > index + delimiter.length && !/\s/.test(value[index + delimiter.length]) && !/\s/.test(value[end - 1])) {
        flush(); result.push(...inline(value.slice(index + delimiter.length, end), warnings, [...marks, { type: delimiter === '~~' ? 'strike' : delimiter.length === 2 ? 'bold' : 'italic' }], depth + 1));
        index = end + delimiter.length; continue;
      }
    }
    plain += value[index++];
  }
  flush(); return result;
}

function paragraphLines(lines: string[], warnings: Set<string>): JSONContent {
  const content: JSONContent[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index], hard = /(?: {2,}|\\)$/.test(line);
    content.push(...inline(hard ? line.replace(/(?: {2,}|\\)$/, '') : line, warnings));
    if (index + 1 < lines.length) content.push(...(hard ? [{ type: 'hardBreak' }] : literal(' ')));
  }
  return paragraph(content);
}

function cells(line: string): string[] {
  const value = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const result: string[] = []; let cell = '', code = false;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\\' && value[index + 1] === '|') { cell += '|'; index++; }
    else if (value[index] === '`') { code = !code; cell += '`'; }
    else if (value[index] === '|' && !code) {
      if (result.length >= MAX_TABLE_SPAN - 1) throw structureError();
      result.push(cell.trim()); cell = '';
    }
    else cell += value[index];
  }
  result.push(cell.trim()); return result;
}

const listLine = (line: string) => /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line);
const fenceLine = (line: string) => /^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
const tableDivider = (line: string) => line.includes('|') && cells(line).every(cell => /^:?-{3,}:?$/.test(cell));
const isBlock = (lines: string[], index: number) => !lines[index].trim() || !!fenceLine(lines[index]) || /^ {0,3}(?:#{1,6}\s|>)/.test(lines[index]) || !!listLine(lines[index]) || (index + 1 < lines.length && tableDivider(lines[index + 1]));

function markdown(lines: string[], warnings: Set<string>, depth = 0): JSONContent[] {
  if (depth > 16) return lines.map(line => paragraph(literal(line)));
  const result: JSONContent[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = fenceLine(line);
    if (fence) {
      const text: string[] = []; index++;
      const closing = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (index < lines.length && !closing.test(lines[index])) text.push(lines[index++]);
      if (index < lines.length) index++;
      // Use ordinary editable paragraphs so code formatting also survives DOCX reimport.
      result.push(paragraph(text.flatMap((value, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...literal(value, [mono])])));
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { result.push({ type: 'heading', attrs: { level: heading[1].length }, content: inline(heading[2].replace(/\s+#+\s*$/, ''), warnings) }); index++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index])) quoted.push(lines[index++].replace(/^ {0,3}> ?/, ''));
      result.push(...indent(markdown(quoted, warnings, depth + 1), 18)); continue;
    }
    if (index + 1 < lines.length && line.includes('|') && tableDivider(lines[index + 1])) {
      const rows = [cells(line)], alignment = cells(lines[index + 1]); index += 2;
      let width = rows[0].length;
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        const row = cells(lines[index++]); width = Math.max(width, row.length);
        if ((rows.length + 1) * width > MAX_TABLE_CELLS) throw structureError();
        rows.push(row);
      }
      // Retain every cell, including nonrectangular source rows, by padding to the widest row.
      if (rows.length * width * 3 > MAX_NODES) throw structureError();
      result.push({ type: 'table', content: rows.map((row, r) => ({ type: 'tableRow', content: Array.from({ length: width }, (_, c) => ({ type: r ? 'tableCell' : 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: [Math.max(40, Math.floor(600 / width))] }, content: [{ ...paragraph(inline(row[c] ?? '', warnings)), attrs: { textAlign: /^:-+:$/.test(alignment[c] ?? '') ? 'center' : /:$/.test(alignment[c] ?? '') ? 'right' : 'left' } }] })) })) });
      continue;
    }
    const list = listLine(line);
    if (list) {
      const ordered = /^\d/.test(list[2]), items: JSONContent[] = [], baseIndent = list[1].length;
      while (index < lines.length) {
        const item = listLine(lines[index]);
        if (!item || item[1].length !== baseIndent || /^\d/.test(item[2]) !== ordered) break;
        const body = [item[4]], offset = item[1].length + item[2].length + item[3].length; index++;
        while (index < lines.length) {
          const next = lines[index], indentation = /^ */.exec(next)![0].length;
          if (next.trim() && indentation >= offset) { body.push(next.slice(offset)); index++; }
          else if (!next.trim() && index + 1 < lines.length && /^ */.exec(lines[index + 1])![0].length >= offset) { body.push(''); index++; }
          else break;
        }
        const content = markdown(body, warnings, depth + 1);
        if (content[0]?.type !== 'paragraph') content.unshift(paragraph());
        items.push({ type: 'listItem', content });
      }
      result.push({ type: ordered ? 'orderedList' : 'bulletList', ...(ordered ? { attrs: { start: Number.parseInt(list[2]) } } : {}), content: items }); continue;
    }
    const body = [line]; index++;
    while (index < lines.length && !isBlock(lines, index)) body.push(lines[index++]);
    result.push(paragraphLines(body, warnings));
  }
  return result;
}

function indent(nodes: JSONContent[], amount: number): JSONContent[] {
  return nodes.map(node => ({ ...node, ...(['paragraph', 'heading'].includes(node.type ?? '') ? { attrs: { ...node.attrs, indentLeft: Number(node.attrs?.indentLeft ?? 0) + amount } } : {}), ...(node.content ? { content: indent(node.content, amount) } : {}) }));
}

const styles = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-align', 'margin-left', 'margin-right', 'text-indent', 'line-height', 'vertical-align', 'list-style-type', 'width', 'height', 'border-top', 'border-right', 'border-bottom', 'border-left', 'padding'];
const allowedTags = new Set('p div span h1 h2 h3 h4 h5 h6 br hr b strong i em u s strike del sup sub a ol ul li table thead tbody tfoot tr td th colgroup col blockquote pre code img'.split(' '));
function htmlContent(source: string, warnings: Set<string>): JSONContent {
  // Bound structural input before asking the DOM parser to allocate its tree.
  const tags = /<\s*[a-z!]/gi; let tagCount = 0;
  while (tags.exec(source)) if (++tagCount > MAX_NODES) throw structureError();
  // Template content stays in an inert document; no original resource-bearing node reaches the page.
  const template = document.createElement('template'); template.innerHTML = source;
  const walker = document.createTreeWalker(template.content, 0xffffffff); let nodeCount = 0;
  while (walker.nextNode()) {
    if (++nodeCount > MAX_NODES) throw structureError();
    let ancestor = walker.currentNode.parentNode, depth = 0;
    while (ancestor && ancestor !== template.content) {
      if (++depth > 128) throw structureError();
      ancestor = ancestor.parentNode;
    }
  }
  let tableCells = 0;
  for (const cell of Array.from(template.content.querySelectorAll('td,th'))) {
    const span = (name: string) => {
      const raw = cell.getAttribute(name);
      if (raw === null) return 1;
      if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_TABLE_SPAN) throw structureError();
      return Number(raw);
    };
    tableCells += span('colspan') * span('rowspan');
    if (tableCells > MAX_TABLE_CELLS) throw structureError();
  }
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    const tag = element.localName.toLowerCase();
    if (/^(script|style|title|iframe|frame|frameset|object|embed|link|meta|base|template|svg|math|audio|video|source|track)$/.test(tag)) { element.remove(); warnings.add('스크립트·외부 리소스·지원하지 않는 HTML 개체는 가져오지 않았습니다.'); continue; }
    if (tag === 'img') {
      const src = element.getAttribute('src') ?? '';
      if (!/^data:image\/(?:png|jpeg);base64,[a-z0-9+/\s]+=*$/i.test(src) || src.length > 14 * 1024 * 1024) {
        element.replaceWith(template.ownerDocument.createTextNode(`[그림: ${element.getAttribute('alt') || '설명 없음'}]`));
        warnings.add('외부·연결 그림은 설명 텍스트로 가져옵니다. 필요한 그림은 문서에 직접 삽입하세요.'); continue;
      }
    }
    if (!allowedTags.has(tag)) {
      if (tag === 'input') element.replaceWith(template.ownerDocument.createTextNode(/^(password|hidden|file)$/i.test(element.getAttribute('type') ?? '') ? '' : element.getAttribute('value') ?? ''));
      else element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    const retained = new Map<string, string>();
    if(tag==='ol'&&/^[1AaIi]$/.test(element.getAttribute('type')??''))retained.set('type',element.getAttribute('type')!);
    if(tag==='ol'&&/^\d+$/.test(element.getAttribute('start')??'')&&Number(element.getAttribute('start'))<=2147483647)retained.set('start',element.getAttribute('start')!);
    if (tag === 'a' && safeHref(element.getAttribute('href') ?? '')) retained.set('href', element.getAttribute('href')!);
    if (tag === 'img') { retained.set('src', element.getAttribute('src')!); retained.set('alt', element.getAttribute('alt') ?? ''); }
    for (const name of ['colspan', 'rowspan', 'width', 'height', 'start']) {
      const value = element.getAttribute(name);
      if (value && /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 10_000) retained.set(name, value);
    }
    const declaration = (element as HTMLElement).style;
    const safeStyles = styles.flatMap(name => {
      const value = declaration?.getPropertyValue(name) ?? '';
      return value && !/(?:url\s*\(|expression\s*\(|var\s*\(|[{}@\\<>])/i.test(value) ? [`${name}:${value}`] : [];
    });
    if (safeStyles.length) retained.set('style', safeStyles.join(';'));
    for (const attribute of Array.from(element.attributes)) element.removeAttribute(attribute.name);
    for (const [name, value] of retained) element.setAttribute(name, value);
  }
  const content = generateJSON(template.innerHTML, [StarterKit.configure({ link: { openOnClick: false } }), TableKit, TextStyleKit, TextAlign.configure({ types: ['heading', 'paragraph'] }), DocumentFormat, ...ObjectExtensions]) as JSONContent;
  return { type: 'doc', content: normalize(content.content ?? []) };
}

/** Flatten unsupported wrapper nodes into DOCX-safe blocks without losing their text. */
function normalize(nodes: JSONContent[]): JSONContent[] {
  return nodes.flatMap(node => {
    if (node.type === 'blockquote') return indent(normalize(node.content ?? []), 18);
    if (node.type === 'codeBlock') return [paragraph((node.content ?? []).flatMap(child => literal(child.text ?? '', [mono])))];
    return [{ ...node, ...(node.marks ? { marks: node.marks.flatMap(mark => mark.type === 'code' ? [mono] : [mark]) } : {}), ...(node.content ? { content: normalize(node.content) } : {}) }];
  });
}

export function importTextDocument(bytes: Uint8Array, format: TextDocumentFormat): { content: JSONContent; warnings: string[] } {
  const warnings = new Set<string>(), value = decode(bytes, warnings), lines = value.split('\n');
  if (lines.length > MAX_BLOCKS) throw new Error('텍스트 문서의 줄 수가 너무 많습니다. 50,000줄 이하로 나누어 열어 주세요.');
  const content = format === 'html' || format === 'htm' ? htmlContent(value, warnings) : { type: 'doc', content: format === 'md' ? markdown(lines, warnings) : lines.map(line => paragraph(literal(line))) };
  if (!content.content?.length) content.content = [paragraph()];
  const pending: JSONContent[] = [content]; let nodes = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (++nodes > MAX_NODES) throw structureError();
    if (node.content) pending.push(...node.content);
  }
  return { content, warnings: [...warnings] };
}

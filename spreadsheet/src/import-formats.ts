import { delimitedRows } from './delimited';
import { Inflate } from 'fflate';
import * as XLSX from 'xlsx';
import type ExcelJS from 'exceljs';

const TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
const OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const FO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
const TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const NUMBER = 'urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0';
const MAX_CELLS = 250_000, MAX_BYTES = 32 * 1024 * 1024;
const bad = (message: string): never => { throw new Error(message); };
const get = (node: Element, uri: string, name: string) => node.getAttributeNS(uri, name) ?? '';
const elements = (node: Element | Document, uri: string, name: string) => Array.from(node.getElementsByTagNameNS(uri, name));

function readDelimited(bytes:Uint8Array,warnings:Set<string>,format:'CSV'|'TSV'):XLSX.WorkBook{
  const rows=delimitedRows(bytes,warnings,format);
  const workbook = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet(rows);
  // Text files have no layout. Give common identifiers and Korean descriptions
  // readable initial widths without measuring a huge canvas selection.
  const widths:number[]=[],heights:XLSX.RowInfo[]=[];
  rows.forEach((row,r)=>{
    let lineCount=1;
    row.forEach((value,c)=>{
      const lines=value.split(/\r\n?|\n/);lineCount=Math.max(lineCount,lines.length);
      let width=10;
      for(const line of lines){let units=0;for(const char of line){units+=char.codePointAt(0)!>255?2:1;if(units>=46)break;}width=Math.max(width,Math.min(48,units+2));}
      widths[c]=Math.max(widths[c]??10,width);
    });
    if(lineCount>1)heights[r]={hpt:Math.min(409,15*lineCount+2)};
  });
  sheet['!cols']=widths.map(wch=>({wch}));sheet['!rows']=heights;
  for (const [name, cell] of Object.entries(sheet)) if (!name.startsWith('!')) { cell.t = 's'; cell.z = '@'; delete cell.f; }
  XLSX.utils.book_append_sheet(workbook, sheet, '시트1');
  warnings.add(`${format} 파일은 모든 값을 문자로 열고 XLSX 사본으로 저장합니다. 숫자·날짜 모양과 선행 0, 수식처럼 보이는 문장을 그대로 유지합니다.`);
  return workbook;
}

export const readTsv=(bytes:Uint8Array,warnings:Set<string>):XLSX.WorkBook=>readDelimited(bytes,warnings,'TSV');
export const readCsv=(bytes:Uint8Array,warnings:Set<string>):XLSX.WorkBook=>readDelimited(bytes,warnings,'CSV');

interface ZipEntry { name: string; start: number; compressed: number; size: number; method: number }
/** Same bounded ZIP preflight policy as the PPTX importer, before any inflation. */
function odsEntries(bytes: Uint8Array): ZipEntry[] {
  if (!bytes.length || bytes.length > MAX_BYTES) bad('ODS 파일은 32MB 이하로 열 수 있습니다.');
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) bad('암호화된 ODS 파일은 열 수 없습니다.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fits = (at: number, size: number) => { if (at < 0 || size < 0 || at + size > bytes.length) bad('ODS ZIP 문서가 잘렸습니다.'); };
  const u16 = (at: number) => { fits(at, 2); return view.getUint16(at, true); };
  const u32 = (at: number) => { fits(at, 4); return view.getUint32(at, true); };
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  if (end < Math.max(0, bytes.length - 65557)) bad('올바른 ODS ZIP 문서가 아닙니다.');
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) bad('분할 ODS ZIP은 지원하지 않습니다.');
  const count = u16(end + 10), offset = u32(end + 16), centralSize = u32(end + 12);
  if (count === 65535 || offset === 0xffffffff || centralSize === 0xffffffff || end >= 20 && u32(end - 20) === 0x07064b50) bad('ZIP64 ODS는 지원하지 않습니다.');
  if (count > 5000 || offset + centralSize > end) bad('ODS ZIP 항목 수 또는 목차가 올바르지 않습니다.');
  const entries: ZipEntry[] = [], names = new Set<string>();
  let at = offset, total = 0, xmlTotal = 0;
  for (let index = 0; index < count; index++) {
    fits(at, 46);
    if (u32(at) !== 0x02014b50) bad('ODS ZIP 목차가 올바르지 않습니다.');
    const flags = u16(at + 8), method = u16(at + 10), compressed = u32(at + 20), size = u32(at + 24), local = u32(at + 42);
    const n = u16(at + 28), extra = u16(at + 30), comment = u16(at + 32); fits(at + 46, n + extra + comment);
    let name: string;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at + 46, at + 46 + n)); } catch { return bad('ODS ZIP 이름의 인코딩이 올바르지 않습니다.'); }
    if (/[%\\\x00-\x1f?#]/.test(name) || name.startsWith('/') || name.split('/').some(part => part === '.' || part === '..') || names.has(name.toLowerCase())) bad('ODS ZIP 경로가 올바르지 않거나 중복되었습니다.');
    names.add(name.toLowerCase());
    if (flags & 0x41) bad('암호화된 ODS 파일은 열 수 없습니다.');
    if ([compressed, size, local].includes(0xffffffff)) bad('ZIP64 ODS는 지원하지 않습니다.');
    if (/^META-INF\/.*signatures?\.xml$/i.test(name)) bad('서명된 ODS 파일은 서명 보존을 위해 열 수 없습니다.');
    if (/^(?:Basic|Scripts)\//i.test(name) || /vbaProject\.bin$/i.test(name)) bad('매크로가 포함된 ODS 파일은 열 수 없습니다.');
    total += size;
    if (total > 128 * 1024 * 1024) bad('ODS 압축 해제 크기가 128MB를 초과합니다.');
    if (/\.xml$/i.test(name)) { xmlTotal += size; if (size > 16 * 1024 * 1024 || xmlTotal > 64 * 1024 * 1024) bad('ODS XML 크기 한도(개별 16MB, 전체 64MB)를 초과합니다.'); }
    fits(local, 30);
    if (u32(local) !== 0x04034b50 || u16(local + 6) & 0x41 || u16(local + 8) !== method || ![0, 8].includes(method)) bad('ODS ZIP 압축 방식 또는 항목이 올바르지 않습니다.');
    const start = local + 30 + u16(local + 26) + u16(local + 28); fits(start, compressed);
    if (start + compressed > offset || method === 0 && compressed !== size) bad('ODS ZIP 항목 크기가 올바르지 않습니다.');
    entries.push({ name, start, compressed, size, method }); at += 46 + n + extra + comment;
  }
  if (at !== offset + centralSize) bad('ODS ZIP 목차 크기가 올바르지 않습니다.');
  return entries;
}
function entryText(bytes: Uint8Array, entry: ZipEntry): string {
  if (entry.size > 16 * 1024 * 1024) bad('ODS XML이 너무 큽니다.');
  const input = bytes.subarray(entry.start, entry.start + entry.compressed);
  let output = input;
  if (entry.method === 8) {
    output = new Uint8Array(entry.size); let produced = 0;
    const inflate = new Inflate(chunk => { if (produced + chunk.length > entry.size) bad('ODS 실제 압축 해제 크기가 선언된 크기를 초과합니다.'); output.set(chunk, produced); produced += chunk.length; });
    try { for (let at = 0; at < input.length; at += 4096) inflate.push(input.subarray(at, at + 4096), at + 4096 >= input.length); }
    catch (error) { throw new Error(`ODS 압축 데이터가 손상되었습니다. ${error instanceof Error ? error.message : ''}`); }
    if (produced !== entry.size) bad('ODS 실제 압축 해제 크기가 올바르지 않습니다.');
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(output); } catch { return bad('ODS XML 인코딩은 UTF-8이어야 합니다.'); }
}
function boundedXml(source: string): Document {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) bad('ODS의 DTD 또는 엔티티 선언은 지원하지 않습니다.');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(source)) bad('ODS XML에 올바르지 않은 문자가 있습니다.');
  let depth = 0, nodes = 0;
  for (const match of source.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:"[^"]*"|'[^']*'|[^'">])*>/g)) {
    const tag = match[0]; if (tag.startsWith('<?') || tag.startsWith('<!')) continue;
    if (tag.startsWith('</')) depth--; else { if (++nodes > 1_000_000) bad('ODS XML 요소가 너무 많습니다.'); if (!/\/\s*>$/.test(tag)) depth++; }
    if (depth < 0 || depth > 128) bad('ODS XML 중첩 깊이가 너무 크거나 올바르지 않습니다.');
  }
  if (depth !== 0) bad('ODS XML 요소가 올바르게 닫히지 않았습니다.');
  const doc = new DOMParser().parseFromString(source.replace(/^\uFEFF/, ''), 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) bad('ODS XML을 읽을 수 없습니다.');
  return doc;
}

interface CellStyleRange { sheet: string; row: number; column: number; rows: number; columns: number; style: Partial<ExcelJS.Style> }
interface ColumnStyleRange { sheet: string; column: number; columns: number; style: Partial<ExcelJS.Style> }
interface AxisDimension { start: number; count: number; pixels: number; hidden: boolean }
interface SheetDimensions { sheet: string; defaultColumn: number; defaultRow: number; columns: AxisDimension[]; rows: AxisDimension[] }
export interface OdsImport { workbook: XLSX.WorkBook; styles: CellStyleRange[]; columnStyles: ColumnStyleRange[]; dimensions: SheetDimensions[] }
function lengthPixels(value: string, axis: 'row' | 'column', warnings: Set<string>): number | undefined {
  if (!value) return;
  const match = /^([+]?(?:\d+(?:\.\d*)?|\.\d+))(cm|mm|in|pt|pc|px)$/.exec(value.trim());
  if (!match) return bad('ODS 행 높이·열 너비의 길이 단위가 올바르지 않습니다.');
  const pixels = Number(match[1]) * ({ cm: 96 / 2.54, mm: 96 / 25.4, in: 96, pt: 96 / 72, pc: 16, px: 1 }[match[2]]!);
  if (!Number.isFinite(pixels)) bad('ODS 행 높이·열 너비의 길이가 유한한 숫자가 아닙니다.');
  // The codec maps pixels to character widths with (pixels - 5) / 7.
  // Keep at least 1/256 of a character: ExcelJS omits an exact width of zero
  // when writing XML, which would otherwise restore a normal-width column.
  const minimum = axis === 'column' && pixels > 0 ? 5 + 7 / 256 : 0;
  const bounded = Math.max(minimum, Math.min(pixels, axis === 'row' ? 546 : 1790));
  if (bounded !== pixels) warnings.add('ODS의 일부 행 높이·열 너비는 XLSX 표현 범위에 맞게 근사했습니다. 원본 ODS는 변경하지 않습니다.');
  return bounded;
}
function visualStyle(node: Element | undefined): Partial<ExcelJS.Style> {
  if (!node) return {};
  const result: Partial<ExcelJS.Style> = {}, text = elements(node, STYLE, 'text-properties')[0], cell = elements(node, STYLE, 'table-cell-properties')[0], paragraph = elements(node, STYLE, 'paragraph-properties')[0];
  const font: Partial<ExcelJS.Font> = {};
  if (text) {
    const family = get(text, FO, 'font-family') || get(text, STYLE, 'font-name'), size = get(text, FO, 'font-size'), color = get(text, FO, 'color');
    if (family) font.name = family.replace(/^['"]|['"]$/g, '');
    if (/^[\d.]+pt$/.test(size)) font.size = Number.parseFloat(size);
    if (get(text, FO, 'font-weight')) font.bold = get(text, FO, 'font-weight') === 'bold';
    if (get(text, FO, 'font-style')) font.italic = get(text, FO, 'font-style') === 'italic';
    if (/^#[\da-f]{6}$/i.test(color)) font.color = { argb: `FF${color.slice(1)}` };
    if (get(text, STYLE, 'text-underline-style') && get(text, STYLE, 'text-underline-style') !== 'none') font.underline = true;
  }
  if (Object.keys(font).length) result.font = font as ExcelJS.Font;
  const background = cell && get(cell, FO, 'background-color');
  if (background && /^#[\da-f]{6}$/i.test(background)) result.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${background.slice(1)}` } };
  const alignment: Partial<ExcelJS.Alignment> = {};
  const horizontal = paragraph && get(paragraph, FO, 'text-align');
  if (horizontal && ['left', 'center', 'right', 'justify'].includes(horizontal)) alignment.horizontal = horizontal as ExcelJS.Alignment['horizontal'];
  if (cell && get(cell, FO, 'wrap-option')) alignment.wrapText = get(cell, FO, 'wrap-option') === 'wrap';
  const vertical = cell && get(cell, STYLE, 'vertical-align');
  if (vertical && ['top', 'middle', 'bottom'].includes(vertical)) alignment.vertical = vertical as ExcelJS.Alignment['vertical'];
  if (Object.keys(alignment).length) result.alignment = alignment;
  return result;
}
function numberStyle(node: Element): string | undefined {
  let result = '';
  for (const part of Array.from(node.children)) {
    if (part.namespaceURI !== NUMBER) return;
    const long = get(part, NUMBER, 'style') === 'long';
    switch (part.localName) {
      case 'number': {
        const digits = Number(get(part, NUMBER, 'min-integer-digits') || 1), decimals = Number(get(part, NUMBER, 'decimal-places') || 0);
        if (!Number.isInteger(digits) || !Number.isInteger(decimals) || digits < 0 || digits > 30 || decimals < 0 || decimals > 30) return;
        result += (get(part, NUMBER, 'grouping') === 'true' ? '#,##' : '') + '0'.repeat(Math.max(1, digits)) + (decimals ? '.' + '0'.repeat(decimals) : ''); break;
      }
      case 'text': result += part.textContent === '%' ? '%' : `"${(part.textContent ?? '').replaceAll('"', '""')}"`; break;
      case 'currency-symbol': result += `"${(part.textContent ?? '').replaceAll('"', '""')}"`; break;
      case 'year': result += long ? 'yyyy' : 'yy'; break;
      case 'month': result += get(part, NUMBER, 'textual') === 'true' ? long ? 'mmmm' : 'mmm' : long ? 'mm' : 'm'; break;
      case 'day': result += long ? 'dd' : 'd'; break;
      case 'day-of-week': result += long ? 'dddd' : 'ddd'; break;
      case 'hours': result += long ? 'hh' : 'h'; break;
      case 'minutes': result += long ? 'mm' : 'm'; break;
      case 'seconds': result += long ? 'ss' : 's'; break;
      case 'am-pm': result += 'AM/PM'; break;
      case 'text-content': result += '@'; break;
      default: return;
    }
  }
  return result || undefined;
}

export async function readOds(bytes: Uint8Array, warnings: Set<string>): Promise<OdsImport> {
  const entries = odsEntries(bytes), byName = new Map(entries.map(entry => [entry.name, entry]));
  if (!byName.has('mimetype') || !byName.has('content.xml') || !byName.has('META-INF/manifest.xml')) bad('ODS 필수 파일이 없습니다.');
  if (entryText(bytes, byName.get('mimetype')!).trim() !== 'application/vnd.oasis.opendocument.spreadsheet') bad('OpenDocument 스프레드시트가 아닙니다.');
  // Encrypted ODF entries are opaque bytes, even when named content.xml. Check
  // the manifest before attempting to decode those entries as ordinary XML.
  const manifest = boundedXml(entryText(bytes, byName.get('META-INF/manifest.xml')!));
  if (elements(manifest, '*', 'encryption-data').length || elements(manifest, '*', 'encrypted-key').length) bad('암호화된 ODS 파일은 열 수 없습니다.');
  const documents = new Map<string, Document>();
  for (const entry of entries) if (/\.xml$/i.test(entry.name)) {
    const doc = entry.name === 'META-INF/manifest.xml' ? manifest : boundedXml(entryText(bytes, entry)); documents.set(entry.name, doc);
    for (const node of Array.from(doc.getElementsByTagName('*'))) {
      if (node.localName === 'encryption-data' || node.localName === 'encrypted-key') bad('암호화된 ODS 파일은 열 수 없습니다.');
      if (node.localName === 'Signature' || node.localName === 'document-signatures') bad('서명된 ODS 파일은 열 수 없습니다.');
      if (node.localName === 'script' || node.localName === 'event-listener' && Array.from(node.attributes).some(attr => /macro|script/.test(attr.localName))) bad('매크로가 포함된 ODS 파일은 열 수 없습니다.');
      for (const attr of Array.from(node.attributes)) {
        if (attr.namespaceURI === TEXT && attr.localName === 'c' && (!/^[1-9]\d*$/.test(attr.value) || Number(attr.value) > 32767)) bad('ODS 반복 공백이 Excel 셀 한도를 초과합니다.');
        if (attr.namespaceURI === NUMBER && /^(?:decimal-places|min-decimal-places|min-integer-digits|min-exponent-digits|min-numerator-digits|min-denominator-digits)$/.test(attr.localName) && (!/^\d+$/.test(attr.value) || Number(attr.value) > 30)) bad('ODS 숫자 서식의 반복 자릿수가 너무 큽니다.');
      }
      if (node.namespaceURI === NUMBER && node.localName.endsWith('-style') && ((node.textContent?.length ?? 0) > 1024 || node.children.length > 128)) bad('ODS 숫자 서식이 너무 깁니다.');
    }
  }
  const content = documents.get('content.xml')!, root = content.documentElement, defs = documents.get('styles.xml');
  if (root.namespaceURI !== OFFICE || root.localName !== 'document-content') bad('ODS 본문 형식이 올바르지 않습니다.');
  const body = elements(content, OFFICE, 'spreadsheet')[0]; if (!body) bad('ODS 스프레드시트 본문이 없습니다.');
  const tables = Array.from(body.children).filter(node => node.namespaceURI === TABLE && node.localName === 'table');
  if (!tables.length || tables.length > 200) bad('시트 수가 올바르지 않거나 200개를 초과합니다.');
  if (new Set(tables.map(node => get(node, TABLE, 'name').toLowerCase())).size !== tables.length) bad('ODS에 이름이 중복된 시트가 있습니다.');
  const styleNodes = new Map<string, Element>();
  const defaultStyles = new Map<string, Element>();
  const numberFormats = new Map<string, string>();
  for (const doc of [defs, content]) if (doc) for (const node of elements(doc, STYLE, 'style')) styleNodes.set(get(node, STYLE, 'name'), node);
  for (const doc of [defs, content]) if (doc) for (const node of elements(doc, STYLE, 'default-style')) defaultStyles.set(get(node, STYLE, 'family'), node);
  for (const doc of [defs, content]) if (doc) for (const node of Array.from(doc.getElementsByTagNameNS(NUMBER, '*'))) if (node.localName.endsWith('-style')) {
    const format = numberStyle(node); if (format) numberFormats.set(get(node, STYLE, 'name'), format);
  }
  const cache = new Map<string, Partial<ExcelJS.Style>>();
  const styleOf = (name: string, parents = new Set<string>()): Partial<ExcelJS.Style> => {
    if (cache.has(name)) return cache.get(name)!;
    if (parents.has(name) || parents.size > 32) bad('ODS 셀 서식의 상속 관계가 올바르지 않습니다.');
    const node = styleNodes.get(name); if (!node) return {};
    parents.add(name); const parent = get(node, STYLE, 'parent-style-name'), base = parent ? styleOf(parent, parents) : {}, own = visualStyle(node);
    const numFmt = numberFormats.get(get(node, STYLE, 'data-style-name')); if (numFmt) own.numFmt = numFmt;
    const style = { ...base, ...own, ...(base.font || own.font ? { font: { ...base.font, ...own.font } as ExcelJS.Font } : {}), ...(base.alignment || own.alignment ? { alignment: { ...base.alignment, ...own.alignment } } : {}) };
    cache.set(name, style); return style;
  };
  const dimensionCache = new Map<string, { size?: number; minimum?: number }>();
  const dimensionStyle = (name: string, axis: 'row' | 'column', parents = new Set<string>()): { size?: number; minimum?: number } => {
    const family = `table-${axis}`, key = `${family}:${name}`;
    if (dimensionCache.has(key)) return dimensionCache.get(key)!;
    if (parents.has(key) || parents.size > 32) bad('ODS 행·열 서식의 상속 관계가 올바르지 않습니다.');
    parents.add(key);
    const candidate = name ? styleNodes.get(name) : defaultStyles.get(family);
    const node = candidate && get(candidate, STYLE, 'family') === family ? candidate : undefined;
    const parent = node && get(node, STYLE, 'parent-style-name');
    const result = name ? { ...dimensionStyle(parent || '', axis, parents) } : {} as { size?: number; minimum?: number };
    const properties = node && Array.from(node.children).find(child => child.namespaceURI === STYLE && child.localName === `${family}-properties`);
    if (properties) {
      const size = lengthPixels(get(properties, STYLE, axis === 'row' ? 'row-height' : 'column-width'), axis, warnings);
      const minimum = axis === 'row' ? lengthPixels(get(properties, STYLE, 'min-row-height'), axis, warnings) : undefined;
      if (size !== undefined) result.size = size;
      if (minimum !== undefined) result.minimum = minimum;
    }
    dimensionCache.set(key, result); return result;
  };
  const axisHidden = (node: Element, table: Element): boolean => {
    const visibility = get(node, TABLE, 'visibility');
    if (visibility && !['visible', 'collapse', 'filter'].includes(visibility)) bad('ODS 행·열 표시 상태가 올바르지 않습니다.');
    if (visibility === 'collapse' || visibility === 'filter') return true;
    for (let parent = node.parentElement; parent && parent !== table; parent = parent.parentElement)
      if (parent.namespaceURI === TABLE && ['table-row-group', 'table-column-group'].includes(parent.localName) && get(parent, TABLE, 'display') === 'false') return true;
    return false;
  };
  const repeat = (node: Element, name: string, max: number) => { const value = get(node, TABLE, name); if (!value) return 1; if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) bad('ODS 반복 행·열 또는 병합 범위가 Excel 한도를 초과합니다.'); return Number(value); };
  const styles: CellStyleRange[] = [], columnStyles: ColumnStyleRange[] = []; let populated = 0, styleCells = 0, styledColumns = 0, parsedCells = 0, arrayRegions = 0;
  const dimensions: SheetDimensions[] = []; let dimensionItems = 0;
  for (const table of tables) {
    const name = get(table, TABLE, 'name'); let rowIndex = 0;
    const defaultRow = dimensionStyle('', 'row'), defaultColumn = dimensionStyle('', 'column');
    const layout: SheetDimensions = { sheet: name, defaultColumn: defaultColumn.size || 8.43 * 7 + 5, defaultRow: Math.max(defaultRow.size ?? 20, defaultRow.minimum ?? 0), columns: [], rows: [] };
    const columnDefaults: string[] = []; let columnIndex = 0;
    for (const column of elements(table, TABLE, 'table-column')) {
      const count = repeat(column, 'number-columns-repeated', 16384), styleName = get(column, TABLE, 'default-cell-style-name');
      if (columnIndex + count > 16384) bad('ODS 열 범위가 Excel 한도를 초과합니다.');
      const width = dimensionStyle(get(column, TABLE, 'style-name'), 'column').size ?? layout.defaultColumn;
      layout.columns.push({ start: columnIndex, count, pixels: width || layout.defaultColumn, hidden: width === 0 || axisHidden(column, table) });
      if (styleName) {
        for (let index = columnIndex; index < columnIndex + count; index++) columnDefaults[index] = styleName;
        const style = styleOf(styleName);
        if (styleName !== 'Default' && Object.keys(style).length) {
          styledColumns += count; if (styledColumns > MAX_CELLS) bad('ODS의 서식이 있는 열이 너무 많습니다.');
          columnStyles.push({ sheet: name, column: columnIndex, columns: count, style });
        }
      }
      columnIndex += count;
    }
    const rows = elements(table, TABLE, 'table-row');
    for (const row of rows) {
      const rowRepeat = repeat(row, 'number-rows-repeated', 1048576); let column = 0, hasValue = false;
      const rowDefault = get(row, TABLE, 'default-cell-style-name');
      if (rowIndex + rowRepeat > 1048576) bad('ODS 행 범위가 Excel 한도를 초과합니다.');
      const height = dimensionStyle(get(row, TABLE, 'style-name'), 'row');
      const pixels = Math.max(height.size ?? layout.defaultRow, height.minimum ?? 0);
      layout.rows.push({ start: rowIndex, count: rowRepeat, pixels: pixels || layout.defaultRow, hidden: pixels === 0 || axisHidden(row, table) });
      // SheetJS's FODS reader advances rows on closing tags, not <table-row/>.
      if (!row.children.length) row.append(content.createElementNS(TABLE, 'table:table-cell'));
      for (const cell of Array.from(row.children).filter(node => node.namespaceURI === TABLE && ['table-cell', 'covered-table-cell'].includes(node.localName))) {
        parsedCells++;
        const columns = repeat(cell, 'number-columns-repeated', 16384), colSpan = repeat(cell, 'number-columns-spanned', 16384), rowSpan = repeat(cell, 'number-rows-spanned', 1048576);
        if (column + columns > 16384 || rowIndex + rowRepeat > 1048576 || column + colSpan > 16384 || rowIndex + rowSpan > 1048576) bad('ODS 셀 범위가 Excel 한도를 초과합니다.');
        if (colSpan * rowSpan > MAX_CELLS) bad('ODS 병합 범위가 250,000셀을 초과합니다.');
        const matrixRows = repeat(cell, 'number-matrix-rows-spanned', 1048576), matrixColumns = repeat(cell, 'number-matrix-columns-spanned', 16384);
        if (matrixRows * matrixColumns > MAX_CELLS || rowIndex + matrixRows > 1048576 || column + matrixColumns > 16384) bad('ODS 배열 수식 범위가 너무 큽니다.');
        if (cell.hasAttributeNS(TABLE, 'number-matrix-rows-spanned') && cell.hasAttributeNS(TABLE, 'number-matrix-columns-spanned') && ++arrayRegions > 1000) bad('ODS 배열 수식 영역은 1,000개까지 변환할 수 있습니다.');
        const length = (cell.textContent?.length ?? 0) + elements(cell, TEXT, 's').reduce((sum, node) => sum + Number(get(node, TEXT, 'c') || 1), 0);
        if (length > 32767) bad('ODS 셀 내용이 Excel의 32,767자 한도를 초과합니다.');
        if (['float', 'currency', 'percentage'].includes(get(cell, OFFICE, 'value-type')) && (!get(cell, OFFICE, 'value').trim() || !Number.isFinite(Number(get(cell, OFFICE, 'value'))))) bad('ODS 숫자 값이 올바르지 않습니다.');
        if (get(cell, OFFICE, 'value-type') === 'boolean' && !/^(?:true|false|1|0)$/.test(get(cell, OFFICE, 'boolean-value'))) bad('ODS 논리 값이 올바르지 않습니다.');
        const formula = get(cell, TABLE, 'formula');
        if (formula && /(?:https?:|file:|ftp:|\\\\|\[[^\]]*#|\b(?:DDE|WEBSERVICE|RTD)\s*\()/i.test(formula)) { cell.removeAttributeNS(TABLE, 'formula'); warnings.add('외부 파일·네트워크 참조 수식은 실행하지 않고 저장된 결과 값으로 변환합니다.'); }
        const typed = !!get(cell, OFFICE, 'value-type') || !!get(cell, TABLE, 'formula') || cell.textContent?.trim() !== '' || elements(cell, OFFICE, 'annotation').length > 0;
        const styleName = get(cell, TABLE, 'style-name'), style = styleOf(styleName || rowDefault || columnDefaults[column] || 'Default');
        const nondefault = !!styleName && styleName !== 'Default' && (Object.keys(style).length > 0 || !!get(styleNodes.get(styleName) ?? cell, STYLE, 'data-style-name'));
        if (typed || colSpan > 1 || rowSpan > 1) { hasValue = true; populated += rowRepeat * columns * colSpan * rowSpan; if (populated > MAX_CELLS) bad('편집 가능한 셀 수는 250,000개까지입니다.'); }
        if (typed || nondefault) {
          // ODF precedence is explicit cell, row default, then column default.
          // A repeated value may cross columns with different default formats.
          for (let offset = 0; offset < columns;) {
            const inherited = styleName || rowDefault || columnDefaults[column + offset] || 'Default';
            let count = 1;
            while (offset + count < columns && (styleName || rowDefault || columnDefaults[column + offset + count] || 'Default') === inherited) count++;
            const resolved = styleOf(inherited);
            if (Object.keys(resolved).length) {
              styleCells += rowRepeat * count; if (styleCells > MAX_CELLS) bad('ODS의 서식이 있는 빈 반복 영역이 너무 큽니다. 원본에서 사용 범위를 줄여 주세요.');
              styles.push({ sheet: name, row: rowIndex, column: column + offset, rows: rowRepeat, columns: count, style: resolved });
            }
            offset += count;
          }
        }
        if (!typed && nondefault) { populated += rowRepeat * columns; if (populated > MAX_CELLS) bad('ODS의 서식이 있는 빈 반복 영역이 너무 큽니다.'); }
        if (!typed && !nondefault && colSpan === 1 && rowSpan === 1) while (cell.firstChild) cell.firstChild.remove();
        else if (!cell.children.length && (typed || colSpan > 1 || rowSpan > 1)) {
          // Its self-closing cell branch only handles strings, and does not
          // expand repeated cells or retain numeric/boolean/formula values.
          const paragraph = content.createElementNS(TEXT, 'text:p');
          paragraph.textContent = get(cell, OFFICE, 'string-value'); cell.append(paragraph);
        }
        column += columns;
      }
      if (!hasValue && rowRepeat > MAX_CELLS && rowIndex + rowRepeat >= 1048576) {
        // A trailing blank row may cover the rest of Calc's grid. It has no
        // values/merges to materialize, and ordinary empty cells stay sparse.
        row.remove();
      }
      rowIndex += rowRepeat;
    }
    if (!elements(table, TABLE, 'table-row').length) {
      const row = content.createElementNS(TABLE, 'table:table-row'); row.append(content.createElementNS(TABLE, 'table:table-cell')); table.append(row);
    }
    // Calc can record the rest of its million-row/16k-column grid as one
    // repeated dimension. Store that common size as the worksheet default;
    // only exceptions need ExcelJS row/column objects.
    for (const axis of ['rows', 'columns'] as const) {
      const ranges = layout[axis], tail = ranges.at(-1), max = axis === 'rows' ? 1048576 : 16384;
      const key = axis === 'rows' ? 'defaultRow' : 'defaultColumn';
      if (tail && !tail.hidden && tail.start + tail.count === max && tail.count > 1000) layout[key] = tail.pixels;
      layout[axis] = ranges.filter(range => range.hidden || Math.abs(range.pixels - layout[key]) > 0.000001);
      for (const range of layout[axis]) {
        dimensionItems += range.count;
        if (dimensionItems > MAX_CELLS) bad('ODS의 개별 크기·숨김 행/열이 250,000개를 초과합니다. 원본에서 범위를 줄여 주세요.');
      }
    }
    dimensions.push(layout);
  }
  // The pinned FODS reader scans prior array ranges for each parsed cell.
  if (parsedCells * arrayRegions > 20_000_000) bad('ODS 배열 수식의 변환 계산량이 너무 큽니다. 원본의 범위를 줄여 주세요.');
  for (const node of Array.from(content.getElementsByTagName('*'))) {
    // Covered cells only advance the column cursor; the anchor owns the merge.
    // Use sparse empty cells so SheetJS's sheetStubs mode retains uncached
    // formulas without allocating every covered-cell placeholder.
    if (node.namespaceURI === TABLE && node.localName === 'covered-table-cell') {
      const placeholder = content.createElementNS(TABLE, 'table:table-cell');
      if (node.hasAttributeNS(TABLE, 'number-columns-repeated')) placeholder.setAttributeNS(TABLE, 'table:number-columns-repeated', get(node, TABLE, 'number-columns-repeated'));
      node.replaceWith(placeholder); continue;
    }
    if (node.localName === 'forms' && node.children.length || ['frame', 'object', 'object-ole', 'chart', 'image'].includes(node.localName)) warnings.add('ODS 그림·차트·도형·양식·포함 개체는 XLSX 사본에 포함되지 않습니다.');
    if (['table-source', 'dde-links'].includes(node.localName)) warnings.add('ODS 외부 리소스 연결은 불러오거나 XLSX 사본에 포함하지 않습니다.');
    if (['forms', 'frame', 'object', 'object-ole', 'chart', 'image', 'table-source', 'dde-links'].includes(node.localName)) { node.remove(); continue; }
    for (const attr of Array.from(node.attributes)) if (attr.namespaceURI === 'http://www.w3.org/1999/xlink' && attr.localName === 'href' && !attr.value.startsWith('#')) {
      if (!(node.namespaceURI === TEXT && node.localName === 'a' && /^https?:\/\//i.test(attr.value))) { node.removeAttributeNode(attr); warnings.add('ODS 외부 리소스 연결은 불러오거나 XLSX 사본에 포함하지 않습니다.'); }
    }
  }
  // Feed only checked XML to SheetJS. Images and other ZIP payloads are never
  // inflated a second time by its permissive archive reader.
  const flat = content.createElementNS(OFFICE, 'office:document');
  for (const attr of Array.from(root.attributes)) flat.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  if (defs) for (const node of Array.from(defs.documentElement.children)) if (node.localName === 'styles') flat.append(content.importNode(node, true));
  while (root.firstChild) flat.append(root.firstChild); root.replaceWith(flat);
  const source = new XMLSerializer().serializeToString(content).replace(/^<\?xml[^?]*\?>\s*/, '');
  const workbook = XLSX.read(`<?xml version="1.0" encoding="UTF-8"?>${source}`, { type: 'string', cellNF: true, cellFormula: true, sheetStubs: true });
  for (const sheet of Object.values(workbook.Sheets)) {
    const refs = Object.keys(sheet).filter(key => !key.startsWith('!')).map(key => XLSX.utils.decode_cell(key));
    for (const merge of sheet['!merges'] ?? []) refs.push(merge.s, merge.e);
    if (refs.length) {
      const low = { r: Infinity, c: Infinity }, high = { r: 0, c: 0 };
      for (const ref of refs) { low.r = Math.min(low.r, ref.r); low.c = Math.min(low.c, ref.c); high.r = Math.max(high.r, ref.r); high.c = Math.max(high.c, ref.c); }
      if ((high.r - low.r + 1) * (high.c - low.c + 1) > 2_000_000) bad('ODS 데이터 사이의 빈 범위가 너무 커서 안전하게 변환할 수 없습니다.');
      sheet['!ref'] = XLSX.utils.encode_range({ s: low, e: high });
    } else sheet['!ref'] = 'A1';
  }
  warnings.add('ODS 파일은 XLSX 사본으로 변환하여 저장합니다. 원본 ODS는 변경하지 않습니다.');
  warnings.add('ODS의 조건부 서식·검증·인쇄 설정·일부 글꼴·테두리 등은 변환 시 유지되지 않을 수 있습니다. 값·수식·숫자/날짜 서식과 기본 셀 서식을 확인해 주세요.');
  return { workbook, styles, columnStyles, dimensions };
}

export function applyOdsStyles(workbook: ExcelJS.Workbook, ranges: CellStyleRange[], columns: ColumnStyleRange[] = [], dimensions: SheetDimensions[] = []): void {
  for (const layout of dimensions) {
    const sheet = workbook.getWorksheet(layout.sheet); if (!sheet) continue;
    sheet.properties.defaultColWidth = (layout.defaultColumn - 5) / 7;
    sheet.properties.defaultRowHeight = layout.defaultRow * 72 / 96;
    for (const range of layout.columns) for (let offset = 0; offset < range.count; offset++) {
      const column = sheet.getColumn(range.start + offset + 1); column.width = (range.pixels - 5) / 7; column.hidden = range.hidden;
    }
    for (const range of layout.rows) for (let offset = 0; offset < range.count; offset++) {
      const row = sheet.getRow(range.start + offset + 1); row.height = range.pixels * 72 / 96; row.hidden = range.hidden;
    }
  }
  for (const range of columns) {
    const sheet = workbook.getWorksheet(range.sheet); if (!sheet) continue;
    for (let col = 0; col < range.columns; col++) sheet.getColumn(range.column + col + 1).style = { ...range.style };
  }
  for (const range of ranges) {
    const sheet = workbook.getWorksheet(range.sheet); if (!sheet) continue;
    for (let row = 0; row < range.rows; row++) for (let col = 0; col < range.columns; col++) {
      const cell = sheet.getCell(range.row + row + 1, range.column + col + 1);
      cell.style = { ...cell.style, ...range.style };
    }
  }
}

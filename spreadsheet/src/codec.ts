import { packageCellFormula } from './xlsx-coordinates';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { attachSpreadsheetPreservation, needsSpreadsheetPreservation, preserveSpreadsheet } from './preservation';
import { importDrawings } from './drawing-import';
import { writeDrawings } from './drawing-export';
import { editorRuleRange, packageRuleRange } from './xlsx-rule-ranges';
import { readLinkLocations, makeLinkResolver } from './xlsx-links';
import { readSheetSettings, restoreSheetSettings } from './xlsx-sheet-options';
import { loadTableDefinitions } from './xlsx-tables';
import { spreadsheetColors, spreadsheetColor as color, type SpreadsheetColors } from './colors';
import { orderGeneratedFonts } from './font-order';
import { prepareSpreadsheetXml, parseSpreadsheetXml } from './xml-compat';
import { applyOdsStyles, readOds, readTsv, readCsv, type OdsImport } from './import-formats';
import type { IWorkbookData, IWorksheetData, ICellData, IStyleData, IRange, LocaleType, DateSystem } from '@univerjs/core';

const MAX_CELLS = 250_000;
const MAX_BYTES = 32 * 1024 * 1024;
const FILTER = 'SHEET_FILTER_PLUGIN', VALIDATION = 'SHEET_DATA_VALIDATION_PLUGIN', CF = 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', NAMES = 'SHEET_DEFINED_NAME_PLUGIN';
const BORDER_NAMES = ['', 'thin', 'hair', 'dotted', 'dashed', 'dashDot', 'dashDotDot', 'double', 'medium', 'mediumDashed', 'mediumDashDot', 'mediumDashDotDot', 'slantDashDot', 'thick'];
type Json = Record<string, any>;
const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const list = (node: ParentNode | null, name: string) => node ? Array.from(node.querySelectorAll(name)) : [];
const attr = (node: Element, name: string, fallback = '') => node.getAttribute(name) ?? fallback;
const xml = (source: string, part = 'XML') => parseSpreadsheetXml(source, part);
const escapeXml = (value: unknown) => String(value).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!));
// Univer's plain-value editor strips CR/LF. Multiline Excel text must enter
// its document editor as real paragraphs, including rich-text run offsets.
function cellTextDocument(runs:Array<{text:string;font?:Partial<ExcelJS.Font>}>,baseFont:Partial<ExcelJS.Font>|undefined,theme:SpreadsheetColors):NonNullable<ICellData['p']>{
  const original=runs.map(r=>r.text).join(''),offsets:number[]=[],font=fromStyle({font:baseFont},theme);let text='';
  for(let i=0;i<original.length;i++){offsets[i]=text.length;if(original[i]==='\r'&&original[i+1]==='\n'){text+='\r';offsets[++i]=text.length;}else text+=original[i]==='\n'?'\r':original[i];}offsets[original.length]=text.length;
  let cursor=0;const textRuns=runs.map(run=>{const st=offsets[cursor];cursor+=run.text.length;return {st,ed:offsets[cursor],ts:{...font,...fromStyle({font:run.font},theme)}};}).filter(r=>r.ed>r.st);
  const dataStream=text+'\r\n',paragraphs=Array.from(dataStream.matchAll(/\r/g),m=>({paragraphId:crypto.randomUUID(),startIndex:m.index!}));
  return {id:crypto.randomUUID(),documentStyle:{textStyle:font},body:{dataStream,textRuns,paragraphs,sectionBreaks:[{sectionId:crypto.randomUUID(),startIndex:dataStream.length-1}]}};
}
function range(ref: string): IRange { const r = XLSX.utils.decode_range(ref.replace(/\$/g, '')); return { startRow: r.s.r, startColumn: r.s.c, endRow: r.e.r, endColumn: r.e.c }; }
function address(r: IRange): string { return XLSX.utils.encode_range({ s: { r: r.startRow, c: r.startColumn }, e: { r: r.endRow, c: r.endColumn } }); }
function assertRange(r: IRange) { if (![r.startRow, r.startColumn, r.endRow, r.endColumn].every(Number.isInteger) || r.startRow < 0 || r.startColumn < 0 || r.endRow < r.startRow || r.endColumn < r.startColumn || r.endRow >= 1048576 || r.endColumn >= 16384) throw new Error('Excel 범위를 벗어난 셀이 있습니다.'); }
function resource(workbook: IWorkbookData, name: string): Json { const item = workbook.resources?.find(item => item.name === name); if (!item?.data) return {}; try { return JSON.parse(item.data); } catch { throw new Error('스프레드시트 부가 정보가 올바르지 않습니다.'); } }
function number(value: unknown, fallback: number): number { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }
function dateSerial(value: Date, date1904: boolean) { return value.getTime() / 86400000 + 25569 - (date1904 ? 1462 : 0); }
function argb(value: unknown): { argb: string } | undefined {
  if (typeof value !== 'string' || !value) return;
  let rgb = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(rgb)) rgb = rgb.split('').map(c => c + c).join('');
  const css = value.match(/^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/i);
  if (css) rgb = css.slice(1, 4).map(n => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('');
  return /^[0-9a-f]{6}$/i.test(rgb) ? { argb: `FF${rgb.toUpperCase()}` } : undefined;
}
function fromStyle(source: Partial<ExcelJS.Style>, theme: SpreadsheetColors, warnings?: Set<string>): IStyleData {
  const style: IStyleData = {}, f = source.font, a = source.alignment;
  if (f) {
    if (f.name) style.ff = f.name; if (f.size) style.fs = f.size;
    if (f.bold !== undefined) style.bl = f.bold ? 1 : 0; if (f.italic !== undefined) style.it = f.italic ? 1 : 0;
    if (f.strike !== undefined) style.st = { s: f.strike ? 1 : 0 };
    if (f.underline && f.underline !== 'none') style.ul = { s: 1, t: f.underline === 'double' ? 10 : f.underline === 'singleAccounting' ? 18 : f.underline === 'doubleAccounting' ? 19 : 12 };
    const c = color(f.color, theme); if (c) style.cl = { rgb: c };
    if (f.vertAlign) style.va = f.vertAlign === 'subscript' ? 2 : 3;
  }
  const fill = source.fill;
  if (fill?.type === 'pattern' && fill.pattern === 'solid') { const c = color(fill.fgColor, theme); if (c) style.bg = { rgb: c }; }
  else if (fill && (fill.type === 'gradient' || (fill.type === 'pattern' && fill.pattern !== 'none'))) warnings?.add('패턴·그라데이션 셀 배경은 편집 화면에서 단색으로 단순화됩니다.');
  if (source.border) {
    const borders: Json = {};
    for (const [from, to] of [['top', 't'], ['bottom', 'b'], ['left', 'l'], ['right', 'r']] as const) {
      const border = source.border[from]; if (border?.style) borders[to] = { s: Math.max(1, BORDER_NAMES.indexOf(border.style)), cl: { rgb: color(border.color, theme) ?? '#000000' } };
    }
    const diag = source.border.diagonal; if (diag?.style) { const border = { s: Math.max(1, BORDER_NAMES.indexOf(diag.style)), cl: { rgb: color(diag.color, theme) ?? '#000000' } }; if (diag.down) borders.tl_br = border; if (diag.up) borders.bl_tr = border; }
    if (Object.keys(borders).length) style.bd = borders;
  }
  if (source.numFmt && source.numFmt !== 'General') style.n = { pattern: source.numFmt };
  if (a) {
    if (a.horizontal) style.ht = ({ left: 1, center: 2, right: 3, justify: 4, distributed: 6, centerContinuous: 2, fill: 1 } as const)[a.horizontal];
    if (a.vertical) style.vt = ({ top: 1, middle: 2, bottom: 3, distributed: 2, justify: 2 } as const)[a.vertical];
    if (a.wrapText !== undefined) style.tb = a.wrapText ? 3 : 1;
    if (a.shrinkToFit !== undefined) style.stf = a.shrinkToFit ? 1 : 0;
    if (a.textRotation !== undefined) style.tr = a.textRotation === 'vertical' ? { a: 0, v: 1 } : { a: a.textRotation, v: 0 };
    if (a.readingOrder) style.td = a.readingOrder === 'rtl' ? 2 : 1;
    if (a.indent) style.pd = { l: a.indent * 9 };
  }
  return style;
}
function toStyle(style: IStyleData): Partial<ExcelJS.Style> {
  const result: Partial<ExcelJS.Style> = {}, font: Partial<ExcelJS.Font> = {}, alignment: Partial<ExcelJS.Alignment> = {};
  if (style.ff) font.name = style.ff; if (style.fs !== undefined) font.size = style.fs;
  if (style.bl !== undefined) font.bold = style.bl === 1; if (style.it !== undefined) font.italic = style.it === 1;
  if (style.st) font.strike = style.st.s === 1; if (style.ul) font.underline = style.ul.s ? style.ul.t === 10 ? 'double' : style.ul.t === 18 ? 'singleAccounting' : style.ul.t === 19 ? 'doubleAccounting' : 'single' : false;
  const foreground = argb(style.cl?.rgb); if (foreground) font.color = foreground;
  if (style.va === 2 || style.va === 3) font.vertAlign = style.va === 2 ? 'subscript' : 'superscript';
  if (Object.keys(font).length) result.font = font;
  const background = argb(style.bg?.rgb); if (background) result.fill = { type: 'pattern', pattern: 'solid', fgColor: background };
  if (style.n?.pattern) result.numFmt = style.n.pattern;
  if (style.ht) alignment.horizontal = ({ 1: 'left', 2: 'center', 3: 'right', 4: 'justify', 5: 'justify', 6: 'distributed' } as const)[style.ht];
  if (style.vt) alignment.vertical = ({ 1: 'top', 2: 'middle', 3: 'bottom' } as const)[style.vt];
  if (style.tb !== undefined) alignment.wrapText = style.tb === 3;
  if (style.stf !== undefined) alignment.shrinkToFit = style.stf === 1;
  if (style.tr) alignment.textRotation = style.tr.v ? 'vertical' : style.tr.a;
  if (style.td) alignment.readingOrder = style.td === 2 ? 'rtl' : 'ltr';
  if (style.pd?.l) alignment.indent = Math.round(style.pd.l / 9);
  if (Object.keys(alignment).length) result.alignment = alignment;
  if (style.bd) {
    const borders: Json = {};
    for (const [from, to] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
      const b = style.bd[from]; if (b?.s && BORDER_NAMES[b.s]) borders[to] = { style: BORDER_NAMES[b.s], color: argb(b.cl?.rgb) ?? { argb: 'FF000000' } };
    }
    const d = style.bd.tl_br ?? style.bd.bl_tr; if (d?.s) borders.diagonal = { style: BORDER_NAMES[d.s], color: argb(d.cl?.rgb), down: !!style.bd.tl_br, up: !!style.bd.bl_tr };
    result.border = borders;
  }
  return result;
}
function resolveStyle(workbook: IWorkbookData, value: IStyleData | string | null | undefined | void): IStyleData { return (typeof value === 'string' ? workbook.styles[value] : value) || {}; }
function makeBook(name: string, date1904 = false): IWorkbookData {
  return { id: crypto.randomUUID(), name: name.replace(/\.(xlsx|xls|csv|ods|tsv)$/i, '') || '통합 문서', appVersion: '1.7.0', locale: 'koKR' as LocaleType, dateSystem: (date1904 ? 'date1904' : 'date1900') as DateSystem, styles: {}, sheetOrder: [], sheets: {} };
}
async function inspectArchive(bytes: Uint8Array, warnings: Set<string>, preserveOriginal: boolean) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  const size = entries.reduce((sum, file) => sum + number((file as unknown as Json)._data?.uncompressedSize, 0), 0);
  if (entries.length > 10000 || size > 160 * 1024 * 1024) throw new Error('압축을 푼 Excel 파일이 너무 큽니다.');
  const preservesOpaqueParts = preserveOriginal && needsSpreadsheetPreservation(zip);
  // Preserved parts are a save policy, not an import failure. Only report
  // potential conversion losses to callers that inspect the codec directly.
  if (!preservesOpaqueParts) for (const [pattern, message] of [
    [/^xl\/(?:drawings\/drawing[^/]*\.xml|(?:charts|media)\/[^/]+)$/, '그림·차트·도형은 현재 Excel 편집·저장 경로에서 지원하지 않습니다. 편집 후 저장하면 제외됩니다.'],
    [/^xl\/pivot/, '피벗 테이블은 일반 셀 값으로 표시되며 편집 후 저장하면 피벗 기능이 제외됩니다.'],
    [/vbaProject\.bin$/i, 'VBA 매크로는 실행하지 않으며 XLSX 저장에 포함하지 않습니다.'],
    [/^xl\/(externalLinks|connections|queryTables)/, '외부 데이터 연결과 외부 통합 문서 참조는 갱신할 수 없으며 저장 시 제외됩니다.'],
    [/^xl\/(slicer|activeX|ctrlProps|embeddings)/, '슬라이서·컨트롤·포함 개체는 편집 후 저장에 포함되지 않습니다.'],
    [/^xl\/tables\//, 'Excel 표의 셀 데이터와 수식은 읽지만 표 개체와 구조적 참조 기능은 편집 후 저장 시 유지되지 않습니다.'],
  ] as const) if (entries.some(file => !file.dir && pattern.test(file.name))) warnings.add(message);
  if (entries.some(file => /^_xmlsignatures\//i.test(file.name))) throw new Error('서명된 Excel 문서는 서명 보존을 위해 편집하지 않습니다.');
  const prepared = await prepareSpreadsheetXml(zip);
  const [themeXml, stylesXml] = await Promise.all([prepared.read('xl/theme/theme1.xml'), prepared.read('xl/styles.xml')]);
  const theme = spreadsheetColors(themeXml, stylesXml);
  const workbookXml = await prepared.read('xl/workbook.xml'), relsXml = await prepared.read('xl/_rels/workbook.xml.rels');
  if (!workbookXml || !relsXml) throw new Error('올바른 XLSX 통합 문서가 아닙니다.');
  const rels = new Map(list(xml(relsXml, 'xl/_rels/workbook.xml.rels'), 'Relationship').map(item => [attr(item, 'Id'), attr(item, 'Target')]));
  const bookXml = xml(workbookXml, 'xl/workbook.xml');
  const paths = list(bookXml, 'sheet').map(sheet => { const target = rels.get(attr(sheet, 'r:id')) ?? ''; return target.startsWith('/') ? target.slice(1) : `xl/${target}`; });
  const readerBytes = prepared.changed ? await zip.generateAsync({ type: 'uint8array', compression: 'STORE' }) : bytes;
  return { zip, theme, paths, bookXml, preservesOpaqueParts, readerBytes, readXml: prepared.read };
}
function readFilter(document: Document, warnings: Set<string>): Json | undefined {
  const node = document.querySelector('autoFilter'); if (!node?.getAttribute('ref')) return;
  const ref = range(attr(node, 'ref'));
  const filterColumns = list(node, 'filterColumn').map(column => {
    const result: Json = { colId: ref.startColumn + Number(attr(column, 'colId')) };
    const filters = column.querySelector('filters'), custom = column.querySelector('customFilters');
    if (filters) result.filters = { ...(attr(filters, 'blank') === '1' ? { blank: true } : {}), filters: list(filters, 'filter').map(f => attr(f, 'val')) };
    if (custom) result.customFilters = { ...(attr(custom, 'and') === '1' ? { and: 1 } : {}), customFilters: list(custom, 'customFilter').map(f => ({ operator: attr(f, 'operator', 'equal'), val: attr(f, 'val') })) };
    if (!filters && !custom) warnings.add('색상·날짜 그룹·상위 항목 필터 조건은 기본 필터 범위로 단순화됩니다.');
    return result;
  });
  return { ref, filterColumns };
}
function readValidations(document: Document): Json[] {
  return list(document, 'dataValidation').map((node, index) => {
    const type = attr(node, 'type', 'none'), formula = node.querySelector('formula1')?.textContent ?? '';
    const result: Json = { uid: `validation-${index}`, type, ranges: attr(node, 'sqref').split(/\s+/).filter(Boolean).map(range), formula1: type === 'list' && /^".*"$/.test(formula) ? formula.slice(1, -1).split(',').join(',') : formula && !/^[\d.\-]+$/.test(formula) ? `=${formula.replace(/^=/, '')}` : formula };
    const formula2 = node.querySelector('formula2')?.textContent; if (formula2) result.formula2 = formula2;
    for (const key of ['operator', 'errorStyle', 'error', 'errorTitle', 'prompt', 'promptTitle']) if (node.hasAttribute(key)) result[key] = attr(node, key);
    for (const key of ['allowBlank', 'showErrorMessage', 'showInputMessage']) if (node.hasAttribute(key)) result[key] = attr(node, key) !== '0';
    result.showDropDown = attr(node, 'showDropDown') !== '1';
    return result;
  });
}
function fromCf(source: Json, theme: SpreadsheetColors): Json | null {
  const base: Json = { type: 'highlightCell', style: fromStyle(source.style ?? {}, theme) };
  if (source.type === 'expression') return { ...base, subType: 'formula', value: `=${String(source.formulae?.[0] ?? '').replace(/^=/, '')}` };
  if (source.type === 'cellIs' && (source.formulae ?? []).every((v: unknown) => Number.isFinite(Number(v)))) return { ...base, subType: 'number', operator: source.operator ?? 'equal', value: source.formulae.length === 2 ? source.formulae.map(Number) : Number(source.formulae[0]) };
  if (source.type === 'top10') return { ...base, subType: 'rank', isBottom: !!source.bottom, isPercent: !!source.percent, value: source.rank ?? 10 };
  if (source.type === 'duplicateValues' || source.type === 'uniqueValues') return { ...base, subType: source.type };
  if (source.type === 'containsText') return { ...base, subType: 'text', operator: source.operator ?? 'containsText', value: source.text };
  if (source.type === 'timePeriod') return { ...base, subType: 'timePeriod', operator: source.timePeriod };
  if (source.type === 'aboveAverage') return { ...base, subType: 'average', operator: source.aboveAverage === false ? 'lessThan' : 'greaterThan' };
  if (source.type === 'colorScale') return { type: 'colorScale', config: (source.cfvo ?? []).map((value: Json, index: number) => ({ index, color: color(source.color?.[index], theme) ?? '#FFFFFF', value })) };
  if (source.type === 'dataBar') return { type: 'dataBar', isShowValue: source.showValue !== false, config: { min: source.cfvo?.[0] ?? { type: 'min' }, max: source.cfvo?.[1] ?? { type: 'max' }, isGradient: source.gradient !== false, positiveColor: color(source.color, theme) ?? '#638EC6', nativeColor: '#FF0000' } };
  return null;
}

function decodeSpreadsheetText(bytes:Uint8Array):string {
  if((bytes[0]===0xff&&bytes[1]===0xfe)||(bytes[0]===0x3c&&bytes[1]===0))return new TextDecoder('utf-16le').decode(bytes);
  if((bytes[0]===0xfe&&bytes[1]===0xff)||(bytes[0]===0&&bytes[1]===0x3c))return new TextDecoder('utf-16be').decode(bytes);
  const prefix=new TextDecoder('latin1').decode(bytes.subarray(0,4096)),declared=prefix.match(/(?:charset|encoding)\s*=\s*["']?([a-z0-9_-]+)/i)?.[1].toLowerCase();
  if(declared&&/^(?:euc-kr|cp949|windows-949|ks_c_5601-1987)$/.test(declared))return new TextDecoder('euc-kr').decode(bytes);
  if(declared&&/^(?:windows-125[0-8]|shift_jis|euc-jp|big5|gbk|gb18030)$/.test(declared))return new TextDecoder(declared).decode(bytes);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return new TextDecoder('euc-kr').decode(bytes);}
}
function isTextSpreadsheet(bytes:Uint8Array):boolean {
  if((bytes[0]===0xff&&bytes[1]===0xfe)||(bytes[0]===0xfe&&bytes[1]===0xff)||(bytes[0]===0x3c&&bytes[1]===0)||(bytes[0]===0&&bytes[1]===0x3c))return true;
  return new TextDecoder('utf-8').decode(bytes.subarray(0,4096)).replace(/^\uFEFF/,'').trimStart().startsWith('<');
}

export async function importSpreadsheet(bytes: Uint8Array, name: string): Promise<{ workbook: IWorkbookData; warnings: string[] }> {
  if ((!bytes.length && !/\.(?:tsv|csv)$/i.test(name)) || bytes.length > MAX_BYTES) throw new Error('Excel 파일은 32MB 이하로 열 수 있습니다.');
  // JSZip and ExcelJS use realm-local type checks; the host sends a typed array from its window.
  bytes = new Uint8Array(bytes);
  const warnings = new Set<string>(), extension = name.split('.').pop()?.toLowerCase();
  let ods: OdsImport | undefined;
  let textWorkbook: XLSX.WorkBook | undefined;
  if (extension === 'ods' || extension === 'tsv' || extension === 'csv') {
    const converted = extension === 'ods' ? (ods = await readOds(bytes, warnings)).workbook : (textWorkbook = extension==='csv'?readCsv(bytes,warnings):readTsv(bytes, warnings));
    bytes = new Uint8Array(XLSX.write(converted, { type: 'array', bookType: 'xlsx', cellStyles: true }));
    if (bytes.length > MAX_BYTES) throw new Error('변환된 XLSX 파일이 32MB를 초과합니다. 원본의 사용 범위를 줄여 주세요.');
  } else if (extension === 'xls') {
    let input: Uint8Array | string = bytes;
    if (isTextSpreadsheet(bytes)) input=decodeSpreadsheetText(bytes);
    let legacy:XLSX.WorkBook;
    try{legacy=XLSX.read(input,{type:typeof input==='string'?'string':'array',cellNF:true,cellStyles:true,bookVBA:true});}
    catch(error){if(/password|encrypt|protected/i.test(error instanceof Error?error.message:String(error)))throw new Error('암호로 보호된 Excel 파일입니다. Excel에서 암호를 해제한 뒤 다시 열어 주세요.');throw new Error('Excel 파일을 읽을 수 없습니다. 파일 형식이나 손상 여부를 확인해 주세요.');}
    if (legacy.vbaraw) warnings.add('VBA 매크로는 실행하거나 XLSX로 내보내지 않습니다.');
    if (extension === 'xls') warnings.add('XLS 파일은 XLSX로 저장됩니다. 오래된 서식·그림·차트·개체는 변환 과정에서 유지되지 않을 수 있습니다.');
    bytes = new Uint8Array(XLSX.write(legacy, { type: 'array', bookType: 'xlsx', cellStyles: true }));
  } else if (extension !== 'xlsx') throw new Error('XLSX, XLS, CSV, ODS 또는 TSV 파일을 선택하세요.');
  const { zip, theme, paths, bookXml, preservesOpaqueParts, readerBytes, readXml } = await inspectArchive(bytes, warnings, extension === 'xlsx');
  // Rules are read directly from sqref below. The ExcelJS loader would
  // expand a single whole-column rule to over a million address entries.
  const source = new ExcelJS.Workbook();
  await source.xlsx.load(readerBytes as never, {ignoreNodes:['dataValidations']});
  if (ods) applyOdsStyles(source, ods.styles, ods.columnStyles, ods.dimensions);
  // ExcelJS reads an empty inline string emitted by SheetJS as null. Restore
  // the already bounded CSV/TSV values so empty fields remain textual on save.
  if (textWorkbook) for (const [name, sheet] of Object.entries(textWorkbook.Sheets)) for (const [address, entry] of Object.entries(sheet)) if (!address.startsWith('!')) {
    const cell = source.getWorksheet(name)!.getCell(address); cell.value = String(entry.v ?? ''); cell.numFmt = '@';
    // ExcelJS deduplicates styles while loading; clone before adding per-cell
    // wrapping so short, single-line rows do not inherit it and hide text.
    if(/[\r\n]/.test(cell.value))cell.style={...cell.style,alignment:{...cell.alignment,wrapText:true}};
  }
  if (!source.worksheets.length || source.worksheets.length > 200) throw new Error('시트 수가 올바르지 않거나 200개를 초과합니다.');
  const date1904 = !!source.properties.date1904, workbook = makeBook(name, date1904);
  const filters: Json = {}, validations: Json = {}, cfs: Json = {};
  let cellCount = 0, hasLocalLinks = false;
  for (const [index, sheet] of source.worksheets.entries()) {
    const id = `sheet-${index + 1}`, entry = zip.file(paths[index]);
    if (!entry) throw new Error('Excel 시트 파일이 없습니다.');
    const doc = xml((await readXml(paths[index]))!, paths[index]);
    const rawValues=new Map<string,string|null>(),rawTypes=new Map<string,string>();
    // Traverse raw cells once. CSS queries per cell dominate larger worksheets.
    for(const node of doc.querySelectorAll('c')){const address=attr(node,'r');rawTypes.set(address,attr(node,'t'));for(let value=node.firstElementChild;value;value=value.nextElementSibling)if(value.localName==='v'){rawValues.set(address,value.textContent);break;}}
    const view = sheet.views?.[0] ?? {}, frozen = view.state === 'frozen' ? view : null;
    const top = frozen?.topLeftCell ? XLSX.utils.decode_cell(frozen.topLeftCell) : null;
    const xSplit=frozen?.xSplit??0,ySplit=frozen?.ySplit??0;
    const data: Partial<IWorksheetData> = {
      id, name: sheet.name, tabColor: color(sheet.properties.tabColor, theme) ?? '', hidden: sheet.state === 'veryHidden' ? 2 : sheet.state === 'hidden' ? 1 : 0,
      rowCount: Math.min(1048576, Math.max(1000, sheet.rowCount + 100)), columnCount: Math.min(16384, Math.max(26, sheet.columnCount + 10)), defaultColumnWidth: (sheet.properties.defaultColWidth ?? 8.43) * 7 + 5, defaultRowHeight: (sheet.properties.defaultRowHeight ?? 15) * 96 / 72,
      rowHeader: { width: 46 }, columnHeader: { height: 22 }, showGridlines: view.showGridLines === false ? 0 : 1, rightToLeft: view.rightToLeft ? 1 : 0,
      zoomRatio: (view.zoomScale ?? 100) / 100, scrollTop: 0, scrollLeft: 0,
      // Univer uses -1 for the unfrozen axis, including a single-axis Excel pane.
      // Match its model before recording the opaque-object preservation baseline.
      freeze: { xSplit, ySplit, startColumn: xSplit>0?(top?.c??xSplit):-1, startRow: ySplit>0?(top?.r??ySplit):-1 },
      mergeData: list(doc,'mergeCell').map(node=>range(attr(node,'ref'))), cellData: {}, rowData: {}, columnData: {},
      custom: { officer: { pageSetup: clone(sheet.pageSetup), headerFooter: clone(sheet.headerFooter), sheetProtection: clone((sheet as unknown as Json).sheetProtection), ...readSheetSettings(doc) } },
    };
    sheet.columns?.forEach((column, c) => { if (column.width !== undefined || column.hidden || Object.keys(column.style ?? {}).length) data.columnData![c] = { ...(column.width !== undefined ? { w: column.width * 7 + 5 } : {}), ...(column.hidden ? { hd: 1 as const } : {}), s: fromStyle(column.style ?? {}, theme, warnings), custom: { officer: { outlineLevel: column.outlineLevel ?? 0 } } }; });
    // Pinned ExcelJS sparse arrays retain styled empty cells without allocating every gap.
    ((sheet as unknown as { _rows: ExcelJS.Row[] })._rows).forEach(row => {
      if (!row) return;
      const r = row.number - 1;
      data.rowData![r] = { ...(row.height !== undefined ? { h: row.height * 96 / 72 } : {}), ...(row.hidden ? { hd: 1 as const } : {}), s: fromStyle((row as unknown as { style: Partial<ExcelJS.Style> }).style ?? {}, theme, warnings), custom: { officer: { outlineLevel: row.outlineLevel ?? 0 } } };
      ((row as unknown as { _cells: ExcelJS.Cell[] })._cells).forEach((cell, c) => {
        if (!cell) return;
        const c1 = c + 1;
        if (++cellCount > MAX_CELLS) throw new Error('편집 가능한 셀 수는 250,000개까지입니다.');
        const mergeSlave = cell.isMerged && cell.master.address !== cell.address;
        const entry: ICellData = { s: fromStyle(cell.style, theme, warnings) }, extra: Json = {};
        const raw = mergeSlave ? null : cell.value;
        let value: unknown = raw;
        if (raw && typeof raw === 'object' && !(raw instanceof Date)) {
          if ('formula' in raw || 'sharedFormula' in raw) { entry.f = `=${cell.formula.replace(/^=/, '')}`; value = raw.result; const cached=rawValues.get(cell.address); if (value===undefined&&cached!==undefined&&cached!==null&&cached!==''&&['','n'].includes(rawTypes.get(cell.address)??'')&&Number.isFinite(Number(cached))) value=Number(cached); if ((cell.model as unknown as Json).shareType === 'array') { entry.ft = 2; entry.ref = (cell.model as unknown as Json).ref; } if (/\[[^\]]+\]/.test(entry.f)) warnings.add('외부 참조·구조적 참조 수식은 Excel과 동일하게 계산되지 않을 수 있습니다.'); }
          else if ('richText' in raw) {
            value=raw.richText.map(run=>run.text).join('');entry.p=cellTextDocument(raw.richText,cell.font,theme);
          } else if ('hyperlink' in raw) { value = raw.text; extra.hyperlink = raw.hyperlink; extra.tooltip = raw.tooltip; if(raw.hyperlink?.startsWith('#'))hasLocalLinks=true; }
          else if ('error' in raw) { value = raw.error; extra.error = raw.error; }
        }
        if (value instanceof Date) { const rawNode = rawValues.get(cell.address); value = rawNode && Number.isFinite(Number(rawNode)) ? Number(rawNode) : dateSerial(value, date1904); }
        if (value && typeof value === 'object' && 'error' in value) value = (value as Json).error;
        if(typeof value==='string'&&/[\r\n]/.test(value)&&!entry.f&&!entry.p){entry.p=cellTextDocument([{text:value}],cell.font,theme);extra.multilineText=true;}
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') { entry.v = value; entry.t = typeof value === 'number' ? 2 : typeof value === 'boolean' ? 3 : 1; }
        if (cell.note) extra.note = clone(cell.note);
        if (cell.protection && Object.keys(cell.protection).length) extra.protection = clone(cell.protection);
        if (Object.keys(extra).length) entry.custom = { officer: extra };
        (data.cellData![r] ??= {})[c1 - 1] = entry;
      });
    });
    // ExcelJS discards a location without r:id, and loses the location
    // part of external workbook links. Reattach them before snapshotting.
    for(const [ref,link] of readLinkLocations(doc)){
      if(!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(ref))continue;
      const {r,c}=XLSX.utils.decode_cell(ref);
      if(r>=1048576||c>=16384)continue;
      const location=attr(link,'location');
      if(!location)continue;
      const row=data.cellData![r]??={};
      if(!row[c] && ++cellCount > MAX_CELLS)throw new Error('편집 가능한 셀 수는 250,000개까지입니다.');
      const cell=row[c]??={v:attr(link,'display',location),t:1};
      const extra=(cell.custom??={}).officer??={};
      if(extra.hyperlink && !String(extra.hyperlink).startsWith('#') && extra.hyperlink!==location)extra.externalLocation=location;
      else {
        extra.hyperlink='#'+(location==='#REF!'?location:location.replace(/^#/,''));
        hasLocalLinks=true;
      }
      if(link.hasAttribute('tooltip'))extra.tooltip=attr(link,'tooltip');
    }
    // Empty but formatted/hidden rows and columns are significant too.
    for (const rowNode of list(doc, 'row')) { const r = Number(attr(rowNode, 'r')) - 1; if (r < 0 || r >= 1048576) continue; const target = data.rowData![r] ??= {}; if (rowNode.hasAttribute('ht')) target.h = Number(attr(rowNode, 'ht')) * 96 / 72; if (attr(rowNode, 'hidden') === '1') target.hd = 1; }
    const filter = readFilter(doc, warnings); if (filter) filters[id] = filter;
    const rules = readValidations(doc);
    for(const rule of rules)rule.ranges=rule.ranges.map((r:IRange)=>editorRuleRange(r,data));
    if (rules.length) validations[id] = rules;
    const conditional: Json[] = [];
    for (const group of (sheet as unknown as Json).conditionalFormattings ?? []) for (const rule of group.rules ?? []) { const mapped = fromCf(rule, theme); if (mapped) conditional.push({ cfId: `cf-${conditional.length}`, ranges: group.ref.split(/\s+/).map((ref:string)=>editorRuleRange(range(ref),data)), stopIfTrue: !!rule.stopIfTrue, rule: mapped }); else warnings.add(preservesOpaqueParts?'일부 아이콘·확장 조건부 서식은 화면에서 표시하지 않지만 원본을 보존합니다.':'일부 아이콘·확장 조건부 서식은 편집 후 저장 시 유지되지 않습니다.'); }
    if (conditional.length) cfs[id] = conditional;
    workbook.sheetOrder.push(id); workbook.sheets[id] = data;
  }
  if (workbook.sheetOrder.every(id => workbook.sheets[id].hidden)) { workbook.sheets[workbook.sheetOrder[0]].hidden = 0; warnings.add('모든 시트가 숨겨져 있어 첫 시트를 표시했습니다.'); }
  const names: Json = {};
  list(bookXml, 'definedName').filter(node => !attr(node, 'name').startsWith('_xlnm.')).forEach((node, index) => { const id = `name-${index}`; names[id] = { id, name: attr(node, 'name'), formulaOrRefString: node.textContent ?? '', ...(node.hasAttribute('localSheetId') ? { localSheetId: workbook.sheetOrder[Number(attr(node, 'localSheetId'))] } : {}), hidden: /^(1|true)$/i.test(attr(node, 'hidden')), ...(node.hasAttribute('comment') ? { comment: attr(node, 'comment') } : {}) }; });
  workbook.resources = [[FILTER, filters], [VALIDATION, validations], [CF, cfs], [NAMES, names]].filter(([, values]) => Object.keys(values).length).map(([name, values]) => ({ name: String(name), data: JSON.stringify(values) }));
  workbook.custom = { officer: { version: 1, creator: source.creator, created: source.created?.toISOString(), definedNames: clone(source.definedNames.model) } };
  if (hasLocalLinks && !preservesOpaqueParts) workbook.custom!.officer.linkSheets = Object.fromEntries(
    workbook.sheetOrder.map(id=>[id,workbook.sheets[id].name]));
  if (extension === 'xlsx' && preservesOpaqueParts) {
    await importDrawings(zip,paths,workbook,theme);
    const tables = Object.keys(zip.files).some(path => /^xl\/tables\//i.test(path)) ? await loadTableDefinitions(zip,paths,workbook) : undefined;
    attachSpreadsheetPreservation(workbook, bytes, paths, tables);
  }
  return { workbook, warnings: [...warnings] };
}
function textFromCell(cell: ICellData): string { const data=cell.p?.body?.dataStream;return data!==undefined?(data.endsWith('\r\n')?data.slice(0,-2):data).replace(/\r\n?|\n/g,'\n'):String(cell.v??''); }
function richText(cell: ICellData): ExcelJS.RichText[] | null {
  const body = cell.p?.body; if (!body?.textRuns?.length) return null;
  const text = textFromCell(cell), result: ExcelJS.RichText[] = []; let offset = 0;
  for (const run of [...body.textRuns].sort((a, b) => a.st - b.st)) {
    const start = Math.max(offset, Math.min(run.st, text.length)), end = Math.max(start, Math.min(run.ed, text.length));
    if (start > offset) result.push({ text: text.slice(offset, start) });
    if (end > start) result.push({ text: text.slice(start, end), font: toStyle(run.ts ?? {}).font });
    offset = end;
  }
  if (offset < text.length) result.push({ text: text.slice(offset) });
  return result;
}
function toCf(source: Json, priority: number): Json {
  const config = source.rule, base = { priority, stopIfTrue: !!source.stopIfTrue, style: toStyle(config.style ?? {}) };
  if (config.type === 'highlightCell') {
    if (config.subType === 'formula') return { ...base, type: 'expression', formulae: [String(config.value ?? '').replace(/^=/, '')] };
    if (config.subType === 'number') return { ...base, type: 'cellIs', operator: config.operator, formulae: (Array.isArray(config.value) ? config.value : [config.value]).map(String) };
    if (config.subType === 'rank') return { ...base, type: 'top10', rank: config.value ?? 10, percent: !!config.isPercent, bottom: !!config.isBottom };
    if (config.subType === 'duplicateValues' || config.subType === 'uniqueValues') return { ...base, type: config.subType };
    if (config.subType === 'text') return { ...base, type: 'containsText', operator: config.operator, text: config.value ?? '' };
    if (config.subType === 'timePeriod') return { ...base, type: 'timePeriod', timePeriod: config.operator };
    if (config.subType === 'average') return { ...base, type: 'aboveAverage', aboveAverage: config.operator.startsWith('greater'), equalAverage: config.operator.endsWith('Equal') };
  }
  if (config.type === 'colorScale') return { priority, type: 'colorScale', cfvo: config.config.map((entry: Json) => entry.value), color: config.config.map((entry: Json) => argb(entry.color) ?? { argb: 'FFFFFFFF' }) };
  if (config.type === 'dataBar') return { priority, type: 'dataBar', cfvo: [config.config.min, config.config.max], gradient: config.config.isGradient !== false, showValue: config.isShowValue !== false, color: argb(config.config.positiveColor), negativeFillColor: argb(config.config.nativeColor) };
  throw new Error('현재 XLSX 저장에서 지원하지 않는 조건부 서식이 있습니다. 해당 규칙을 제거한 뒤 저장하세요.');
}
function filterXml(filter: Json): string {
  assertRange(filter.ref);
  const columns = (filter.filterColumns ?? []).map((column: Json) => {
    if (column.colorFilters) throw new Error('색상 필터는 현재 XLSX로 저장할 수 없습니다. 값 또는 조건 필터를 사용하세요.');
    let content = '';
    if (column.filters) content = `<filters${column.filters.blank ? ' blank="1"' : ''}>${(column.filters.filters ?? []).map((value: unknown) => `<filter val="${escapeXml(value)}"/>`).join('')}</filters>`;
    if (column.customFilters) content = `<customFilters${column.customFilters.and ? ' and="1"' : ''}>${(column.customFilters.customFilters ?? []).map((value: Json) => `<customFilter operator="${escapeXml(value.operator ?? 'equal')}" val="${escapeXml(value.val)}"/>`).join('')}</customFilters>`;
    return `<filterColumn colId="${Number(column.colId) - filter.ref.startColumn}">${content}</filterColumn>`;
  }).join('');
  return `<autoFilter ref="${address(filter.ref)}">${columns}</autoFilter>`;
}
function validationsXml(rules: Json[]): string {
  const supported = ['list', 'whole', 'decimal', 'date', 'time', 'textLength', 'custom', 'none', 'any'];
  const nodes = rules.filter(rule => rule.type !== 'none' && rule.type !== 'any').map(rule => {
    if (!supported.includes(rule.type)) throw new Error('체크박스·다중 선택 목록은 현재 XLSX 저장에서 지원하지 않습니다. 일반 목록으로 바꾼 뒤 저장하세요.');
    const ranges: IRange[] = (rule.ranges ?? []).map(packageRuleRange); ranges.forEach(assertRange);
    let attrs = `type="${escapeXml(rule.type)}" sqref="${escapeXml(ranges.map(address).join(' '))}"`;
    for (const key of ['operator', 'errorStyle', 'error', 'errorTitle', 'prompt', 'promptTitle']) if (rule[key] !== undefined) attrs += ` ${key}="${escapeXml(rule[key])}"`;
    for (const key of ['allowBlank', 'showErrorMessage', 'showInputMessage']) if (rule[key] !== undefined) attrs += ` ${key}="${rule[key] ? 1 : 0}"`;
    if (rule.showDropDown === false) attrs += ' showDropDown="1"';
    let first = String(rule.formula1 ?? '');
    if (rule.type === 'list' && !first.startsWith('=')) {
      try { const options = JSON.parse(first); if (Array.isArray(options)) { if (options.some(value => String(value).includes(','))) throw new Error('comma-list'); first = options.join(','); } } catch (error) { if (error instanceof Error && error.message === 'comma-list') throw new Error('쉼표가 포함된 목록 항목은 셀 범위를 참조하는 목록으로 바꾼 뒤 저장하세요.'); }
      first = `"${first.replace(/"/g, '""')}"`;
    }
    else first = first.replace(/^=/, '');
    return `<dataValidation ${attrs}><formula1>${escapeXml(first)}</formula1>${rule.formula2 !== undefined ? `<formula2>${escapeXml(String(rule.formula2).replace(/^=/, ''))}</formula2>` : ''}</dataValidation>`;
  });
  return nodes.length ? `<dataValidations count="${nodes.length}">${nodes.join('')}</dataValidations>` : '';
}
function insertSheetXml(source: string, node: string, before: string[]): string {
  if (!node) return source;
  const at = before.map(name => source.search(new RegExp(`<${name}(?=[\\s/>])`))).filter(index => index >= 0).sort((a, b) => a - b)[0];
  return at === undefined ? source.replace('</worksheet>', `${node}</worksheet>`) : source.slice(0, at) + node + source.slice(at);
}
export async function exportSpreadsheet(workbook: IWorkbookData): Promise<Uint8Array> {
  if (!workbook.sheetOrder?.length) throw new Error('저장할 시트가 없습니다.');
  const output = new ExcelJS.Workbook(), meta = workbook.custom?.officer ?? {};
  const destination=makeLinkResolver(workbook);
  const localLinks=new Map<string,string[]>(), externalLocations=new Map<string,Map<string,string>>();
  output.creator = meta.creator || 'Folio'; output.created = meta.created && Number.isFinite(Date.parse(meta.created)) ? new Date(meta.created) : new Date();
  output.modified = new Date(); output.lastModifiedBy = 'Folio'; output.properties.date1904 = workbook.dateSystem === 'date1904';
  output.calcProperties.fullCalcOnLoad = true;
  const hasDefinedNames = workbook.resources?.some(item => item.name === NAMES);
  if (!hasDefinedNames && Array.isArray(meta.definedNames)) output.definedNames.model = clone(meta.definedNames);
  const filters = resource(workbook, FILTER), validations = resource(workbook, VALIDATION), conditional = resource(workbook, CF);
  let count = 0;
  for (const id of workbook.sheetOrder) {
    const data = workbook.sheets[id]; if (!data) throw new Error('시트 데이터가 없습니다.');
    const sheet = output.addWorksheet(data.name || 'Sheet', { state: data.hidden === 2 ? 'veryHidden' : data.hidden === 1 ? 'hidden' : 'visible' });
    const info = data.custom?.officer ?? {};
    const links:string[]=[], external=new Map<string,string>();
    localLinks.set(id,links);externalLocations.set(id,external);
    if (info.pageSetup) sheet.pageSetup = clone(info.pageSetup); if (info.headerFooter) sheet.headerFooter = clone(info.headerFooter);
    if (info.sheetProtection) (sheet as unknown as Json).sheetProtection = clone(info.sheetProtection);
    const tabColor = argb(data.tabColor); if (tabColor) sheet.properties.tabColor = tabColor;
    sheet.properties.defaultRowHeight = number(data.defaultRowHeight, 20) * 72 / 96;
    sheet.properties.defaultColWidth = Math.max(0, (number(data.defaultColumnWidth, 64) - 5) / 7);
    const freeze = data.freeze, frozen = !!freeze && (freeze.xSplit > 0 || freeze.ySplit > 0);
    sheet.views = [{ state: frozen ? 'frozen' : 'normal', ...(frozen ? { xSplit: freeze!.xSplit, ySplit: freeze!.ySplit, topLeftCell: XLSX.utils.encode_cell({ r: Math.max(freeze!.ySplit, freeze!.startRow), c: Math.max(freeze!.xSplit, freeze!.startColumn) }) } : {}), showGridLines: data.showGridlines !== 0, rightToLeft: data.rightToLeft === 1, zoomScale: Math.round(number(data.zoomRatio, 1) * 100) }];
    for (const [index, row] of Object.entries(data.rowData ?? {})) { if (!row) continue; const target = sheet.getRow(Number(index) + 1); if (row.h !== undefined || row.ah !== undefined) target.height = number(row.ia ? row.ah ?? row.h : row.h, 20) * 72 / 96; target.hidden = row.hd === 1; (target as unknown as { style: Partial<ExcelJS.Style> }).style = toStyle(resolveStyle(workbook, row.s)); target.outlineLevel = row.custom?.officer?.outlineLevel ?? 0; }
    for (const [index, column] of Object.entries(data.columnData ?? {})) { if (!column) continue; const target = sheet.getColumn(Number(index) + 1); if (column.w !== undefined) target.width = Math.max(0, (column.w - 5) / 7); target.hidden = column.hd === 1; target.style = toStyle(resolveStyle(workbook, column.s)); target.outlineLevel = column.custom?.officer?.outlineLevel ?? 0; }
    for (const [r, row] of Object.entries(data.cellData ?? {})) for (const [c, cell] of Object.entries(row ?? {}) as Array<[string, ICellData]>) {
      if (!cell) continue;
      if (++count > MAX_CELLS) throw new Error('저장 가능한 셀 수는 250,000개까지입니다.');
      const rowIndex = Number(r), colIndex = Number(c); assertRange({ startRow: rowIndex, endRow: rowIndex, startColumn: colIndex, endColumn: colIndex });
      const target = sheet.getCell(rowIndex + 1, colIndex + 1), extra = cell.custom?.officer ?? {};
      const style = { ...resolveStyle(workbook, workbook.defaultStyle), ...resolveStyle(workbook, data.defaultStyle), ...resolveStyle(workbook, data.columnData?.[colIndex]?.s), ...resolveStyle(workbook, data.rowData?.[rowIndex]?.s), ...resolveStyle(workbook, cell.s) };
      target.style = toStyle(style);
      if (extra.protection) target.protection = clone(extra.protection);
      const local=typeof extra.hyperlink==='string' && extra.hyperlink.startsWith('#');
      if(local){
        const tooltip=extra.tooltip?` tooltip="${escapeXml(extra.tooltip)}"`:'';
        const location=destination(id,extra.hyperlink.slice(1));
        links.push(`<hyperlink ref="${target.address}" location="${escapeXml(location)}"${tooltip}/>`);
      }else if(extra.externalLocation)external.set(target.address,extra.externalLocation);
      if (cell.f) target.value = { formula: packageCellFormula(cell.f), result: cell.v ?? undefined, ...(cell.ft === 2 && cell.ref ? { shareType: 'array', ref: cell.ref } : {}) };
      else if (extra.hyperlink && !local) target.value = { text: textFromCell(cell), hyperlink: String(extra.hyperlink), ...(extra.tooltip ? { tooltip: String(extra.tooltip) } : {}) };
      else if (extra.error && cell.v === extra.error) target.value = { error: extra.error };
      else if (cell.p) {
        const runs=richText(cell),text=textFromCell(cell),uniform=!!runs?.length&&runs.every(run=>JSON.stringify(run.font??{})===JSON.stringify(runs[0].font??{}));
        if(extra.multilineText&&uniform){target.value=typeof cell.v==='string'&&cell.v.replace(/\r\n?|\n/g,'\n')===text?cell.v:text;target.font={...target.font,...runs![0].font};}
        else target.value=runs?{richText:runs}:text;
      }
      else target.value = cell.v ?? null;
      if (extra.note) target.note = clone(extra.note);
    }
    for (const merge of data.mergeData ?? []) { assertRange(merge); sheet.mergeCellsWithoutStyle(address(merge)); }
    for (const [index, item] of (conditional[id] ?? []).entries()) { const refs:IRange[]=item.ranges.map(packageRuleRange); refs.forEach(assertRange); sheet.addConditionalFormatting({ ref: refs.map(address).join(' '), rules: [toCf(item, index + 1) as ExcelJS.ConditionalFormattingRule] }); }
  }
  if (output.worksheets.every(sheet => sheet.state !== 'visible')) throw new Error('최소 하나의 시트가 표시되어 있어야 저장할 수 있습니다.');
  const zip = await JSZip.loadAsync(await output.xlsx.writeBuffer());
  const styles=zip.file('xl/styles.xml');
  if(styles){
    const original=await styles.async('string'),ordered=orderGeneratedFonts(original);
    if(ordered!==original)zip.file(styles.name,ordered);
  }
  // ExcelJS emits literal CR in shared text. XML readers normalize CR/CRLF;
  // character references retain the original cell text across save/reopen.
  const strings=zip.file('xl/sharedStrings.xml');
  if(strings){
    const text=await strings.async('string');
    const ordered=(text.includes('<rPr>')?orderGeneratedFonts(text):text).replace(/\r/g,'&#13;');
    if(ordered!==text)zip.file(strings.name,ordered);
  }
  for (const [index, id] of workbook.sheetOrder.entries()) {
    const path = `xl/worksheets/sheet${index + 1}.xml`, file = zip.file(path); if (!file) throw new Error('출력 시트가 없습니다.');
    const {freeze,custom}=workbook.sheets[id];
    let source = restoreSheetSettings(await file.async('string'),custom?.officer ?? {},!!freeze && (freeze.xSplit > 0 || freeze.ySplit > 0));
    if (filters[id]) source = insertSheetXml(source, filterXml(filters[id]), ['sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'drawing', 'extLst']);
    if (validations[id]) source = insertSheetXml(source, validationsXml(validations[id]), ['hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'drawing', 'extLst']);
    const links=localLinks.get(id)!;
    if(links.length) {
      const body=links.join('');
      source=source.includes('<hyperlinks>') ? source.replace('<hyperlinks>',()=>'<hyperlinks>'+body)
        : insertSheetXml(source,`<hyperlinks>${body}</hyperlinks>`,['printOptions','pageMargins','pageSetup','headerFooter','rowBreaks','colBreaks','drawing','extLst']);
    }
    const external=externalLocations.get(id)!;
    if(external.size){
      const doc=xml(source,path);
      for(const link of list(doc,'hyperlink')){
        const location=external.get(attr(link,'ref'));if(location)link.setAttribute('location',location);
      }
      source=new XMLSerializer().serializeToString(doc);
    }
    zip.file(path, source);
  }
  if (hasDefinedNames) {
    const definitions = Object.values(resource(workbook, NAMES)).filter((entry: Json) => !entry.name?.startsWith('_xlnm.')).map((entry: Json) => {
      const local = entry.localSheetId && entry.localSheetId !== 'AllDefaultWorkbook' ? workbook.sheetOrder.indexOf(entry.localSheetId) : -1;
      if (entry.localSheetId && entry.localSheetId !== 'AllDefaultWorkbook' && local < 0) return '';
      return `<definedName name="${escapeXml(entry.name)}"${local >= 0 ? ` localSheetId="${local}"` : ''}${entry.hidden ? ' hidden="1"' : ''}${entry.comment ? ` comment="${escapeXml(entry.comment)}"` : ''}>${escapeXml(String(entry.formulaOrRefString ?? '').replace(/^=/, ''))}</definedName>`;
    }).join('');
    if (definitions) { let source = await zip.file('xl/workbook.xml')!.async('string'); source = source.includes('</definedNames>') ? source.replace('</definedNames>', definitions + '</definedNames>') : source.includes('<calcPr') ? source.replace('<calcPr', `<definedNames>${definitions}</definedNames><calcPr`) : source.replace('</workbook>', `<definedNames>${definitions}</definedNames></workbook>`); zip.file('xl/workbook.xml', source); }
  }
  const preserved = await preserveSpreadsheet(workbook, zip);
  if (preserved) return preserved;
  await writeDrawings(zip,workbook,Object.fromEntries(workbook.sheetOrder.map((id,i)=>[id,'xl/worksheets/sheet'+(i+1)+'.xml'])));
  const result = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  if (result.length > MAX_BYTES) throw new Error('저장할 Excel 파일이 32MB를 초과했습니다.');
  return result;
}

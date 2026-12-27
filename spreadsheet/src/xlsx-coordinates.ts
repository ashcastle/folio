import * as XLSX from 'xlsx';
import { invalid } from './xlsx-parts';

export type Axis = 'row' | 'col';
export type AxisEdit = {sheetId: string; axis: Axis; kind: 'insert' | 'delete'; at: number; count: number};
// A table can grow into an existing empty row. Keep this separate from a
// worksheet insertion so neighbouring cells, drawings and references stay put.
export type TableGrowth = {
  sheetId:string; table:string; afterEdits:number; row:number; validation:Rect[];
};
export const limit = {row: 1048576, col: 16384};
export type Span = [number, number];
export type Rect = {startRow: number; endRow: number; startColumn: number; endColumn: number};

// All coordinates are zero-based and inclusive. An insertion strictly inside a
// range grows it; one at the first cell moves it. Deleted endpoints clip to the
// surviving portion. Returning null distinguishes a deleted cell from an anchor
// (which should move to the deletion boundary).
export function shiftSpan([start, end]: Span, edit: AxisEdit): Span | null {
  const {at, count, kind} = edit;
  if (at > end) return [start, end];
  if (kind === 'insert') return [start >= at ? start + count : start, end + count];
  if (start >= at + count) return [start - count, end - count];
  if (at <= start && at + count > end) return null;
  return [Math.min(start, at), Math.max(at - 1, end - count)];
}
export function shiftBoundary(value: number, edit: AxisEdit) {
  if (value < edit.at) return value;
  return edit.kind === 'insert' ? value + edit.count : Math.max(value - edit.count, edit.at);
}
export function readRange(ref: string): XLSX.Range {
  if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?$/i.test(ref)) invalid('Excel 범위를 읽지 못했습니다.');
  const range = XLSX.utils.decode_range(ref.replaceAll('$', '').toUpperCase());
  if (range.s.r > range.e.r || range.s.c > range.e.c || range.e.r >= limit.row || range.e.c >= limit.col) invalid('Excel 범위를 벗어났습니다.');
  return range;
}
export function inRange(p: XLSX.CellAddress, {s, e}: XLSX.Range) {
  return p.r >= s.r && p.r <= e.r && p.c >= s.c && p.c <= e.c;
}

export class SheetEdits {
  private indices = {row: new Map<number, number | null>(), col: new Map<number, number | null>()};
  readonly rows: AxisEdit[];
  readonly cols: AxisEdit[];
  constructor(readonly id: string, readonly name: string, readonly edits: AxisEdit[], readonly growth: TableGrowth[] = []) {
    this.rows = edits.filter(e => e.axis === 'row');
    this.cols = edits.filter(e => e.axis === 'col');
  }
  get changed() { return !!this.edits.length; }
  steps(axis: Axis) { return axis === 'row' ? this.rows : this.cols; }
  index(axis: Axis, value: number): number | null {
    if (!this.steps(axis).length) return value;
    const cache = this.indices[axis], found = cache.get(value);
    if (found !== undefined) return found;
    let index: number | null = value;
    for (const edit of this.steps(axis)) {
      if (edit.at > index) continue;
      if (edit.kind === 'delete' && index < edit.at + edit.count) { index = null; break; }
      index += edit.kind === 'insert' ? edit.count : -edit.count;
    }
    if (index !== null && index >= limit[axis]) invalid('Excel 범위를 벗어난 셀이 있습니다.');
    cache.set(value, index);
    return index;
  }
  // The inserted bands in the final sheet have no counterpart in the archive.
  inserted(axis: Axis, value: number): boolean {
    return this.original(axis,value) === null;
  }
  original(axis: Axis, value: number): number | null {
    const steps = this.steps(axis);
    for (let i = steps.length - 1; i >= 0; i--) {
      const edit = steps[i];
      if (value < edit.at) continue;
      if (edit.kind === 'insert' && value < edit.at + edit.count) return null;
      value += edit.kind === 'insert' ? -edit.count : edit.count;
    }
    return value;
  }
  // Use the action's chronological position (and the offset within that
  // action), so later inserts to its left do not renumber a new table field.
  insertionOrder(axis: Axis, value: number): number | null {
    const steps = this.steps(axis);
    for (let i = steps.length - 1; i >= 0; i--) {
      const edit = steps[i];
      if (value < edit.at) continue;
      if (edit.kind === 'insert' && value < edit.at + edit.count) {
        let ordinal = value - edit.at;
        for (let n=0; n<i; n++) if (steps[n].kind === 'insert') ordinal += steps[n].count;
        return ordinal;
      }
      value += edit.kind === 'insert' ? -edit.count : edit.count;
    }
    return null;
  }
  span(axis: Axis, start: number, end: number): Span | null {
    // Whole-column and whole-row references always span the complete axis.
    if (start === 0 && end === limit[axis] - 1) return [start, end];
    let result: Span = [start, end];
    for (const edit of this.steps(axis)) {
      const next = shiftSpan(result, edit);
      if (!next || next[0] >= limit[axis]) return null;
      result = [next[0], Math.min(limit[axis] - 1, next[1])];
    }
    return result;
  }
  // Unlike span(), this follows only original cells. Insertions inside the
  // interval leave a gap, and a delete/insert replacement loses the old cells.
  survivors(axis: Axis, start: number, end: number): Span[] {
    let bands: Span[] = [[start,end]];
    for (const edit of this.steps(axis)) {
      const next: Span[] = [];
      for (const band of bands) {
        const [a,b] = band;
        if (edit.kind === 'insert' && a < edit.at && edit.at <= b) {
          next.push([a,edit.at-1], [edit.at+edit.count,b+edit.count]);
        } else {
          const shifted = shiftSpan(band,edit);
          if (shifted) next.push(shifted);
        }
      }
      bands = next;
    }
    return bands;
  }
  intact({s,e}: XLSX.Range, after: XLSX.Range) {
    const same = (axis: Axis, start: number, end: number, newLength: number) =>
      newLength === end - start + 1 && this.survivors(axis,start,end).reduce((n,[a,b]) => n+b-a+1,0) === newLength;
    return same('row',s.r,e.r,after.e.r-after.s.r+1) && same('col',s.c,e.c,after.e.c-after.s.c+1);
  }
  cell({r, c}: XLSX.CellAddress): XLSX.CellAddress | null {
    const row = this.index('row', r), col = this.index('col', c);
    return row === null || col === null ? null : {r: row, c: col};
  }
  range({s, e}: XLSX.Range): XLSX.Range | null {
    const row = this.span('row', s.r, e.r), col = this.span('col', s.c, e.c);
    return row && col && {s: {r: row[0], c: col[0]}, e: {r: row[1], c: col[1]}};
  }
  rect(rect: Rect): Rect | null {
    const row = this.span('row', rect.startRow, rect.endRow), col = this.span('col', rect.startColumn, rect.endColumn);
    return row && col && {startRow: row[0], endRow: row[1], startColumn: col[0], endColumn: col[1]};
  }
  // Interleave local table extensions with structural edits in their original
  // order. Extending only the final coordinate would resurrect a deleted row.
  extended(rect: Rect, table?: string): Rect | null {
    if (!this.growth.length) return this.rect(rect);
    let row: Span = [rect.startRow,rect.endRow], col: Span = [rect.startColumn,rect.endColumn];
    let cursor = 0;
    for (let i=0; i<=this.edits.length; i++) {
      while (cursor<this.growth.length && this.growth[cursor].afterEdits===i) {
        const item = this.growth[cursor++];
        if (item.row!==row[1]+1) continue;
        const match = table ? item.table===table : item.validation.some(range =>
          range.startRow===row[0] && range.endRow===row[1] &&
          range.startColumn===col[0] && range.endColumn===col[1]);
        if (match) row[1]=item.row;
      }
      if (i===this.edits.length) break;
      const edit=this.edits[i], next=shiftSpan(edit.axis==='row'?row:col,edit);
      if (!next || next[0]>=limit[edit.axis]) return null;
      next[1]=Math.min(next[1],limit[edit.axis]-1);
      if (edit.axis==='row') row=next;
      else col=next;
    }
    return {startRow:row[0],endRow:row[1],startColumn:col[0],endColumn:col[1]};
  }
  tableRange(name:string,{s,e}:XLSX.Range) {
    const next=this.extended({startRow:s.r,endRow:e.r,startColumn:s.c,endColumn:e.c},name);
    return next && {s:{r:next.startRow,c:next.startColumn},e:{r:next.endRow,c:next.endColumn}};
  }
  validationRef(ref: string): string | null {
    const {s,e}=readRange(ref);
    const next=this.extended({startRow:s.r,endRow:e.r,startColumn:s.c,endColumn:e.c});
    return next && XLSX.utils.encode_range({s:{r:next.startRow,c:next.startColumn},e:{r:next.endRow,c:next.endColumn}});
  }
  ref(ref: string): string | null {
    const range = this.range(readRange(ref));
    return range && XLSX.utils.encode_range(range);
  }
}

// Match a complete reference, including its optional sheet qualifier. The lexer
// below skips quoted strings, structured fields and external workbook tokens.
// Relative and absolute references both follow a structural edit. The $ markers
// themselves must survive because they affect subsequent copy/fill operations.
const sheetToken = /(?:'(?:[^']|'')+'|[\p{L}\p{M}\p{N}_.\\]+)/u;
// Treat a three-dimensional reference as one qualifier. Never bind only
// the right-hand sheet of First:Last!A1 to a single-sheet edit.
const qualifier = new RegExp(`${sheetToken.source}(?::${sheetToken.source})?!`,'u');
const address = /\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}/;
const column = /\$?[A-Za-z]{1,3}/;
const row = /\$?[1-9]\d{0,6}/;
const reference = new RegExp(`(${qualifier.source})?(${address.source}(?::${address.source})?|${column.source}:${column.source}|${row.source}:${row.source})(?![\\p{L}\\p{M}\\p{N}_.!\\[(])`, 'uy');
const nameChar = /[\p{L}\p{M}\p{N}_.\\]/u;
function unquote(prefix: string) {
  return prefix.startsWith("'") ? prefix.slice(1,-2).replaceAll("''","'") : prefix.slice(0,-1);
}

type Replacement = (prefix: string, token: string) => string;
export function mapFormulaReferences(source: string, convert: Replacement): string {
  return rewriteFormula(source, convert);
}

// Excel's dynamic SORT and FILTER use both compatibility prefixes. Only
// rewrite complete function tokens, never strings, sheet names or table fields.
export function packageCellFormula(source: string): string {
  const body = source.replace(/^=/, '');
  if (!/(?:sort|filter)\s*\(/i.test(body)) return body;
  return rewriteFormula(body, undefined);
}

function rewriteFormula(source: string, convert: Replacement | undefined): string {
  const worksheet = convert ? null : /(?:_xlfn\.)?(?:_xlws\.)?(SORT|FILTER)(?=\s*\()/iy;
  let out = '', last = 0;
  for (let i = 0; i < source.length;) {
    const ch = source[i];
    if (ch === '"') {
      i++;
      while (i < source.length) {
        if (source[i++] !== '"') continue;
        if (source[i] !== '"') break;
        i++;
      }
      continue;
    }
    if (ch === '[') {
      let depth = 1;
      for (i++; i < source.length && depth; i++) {
        if (source[i] === "'") i++;
        else if (source[i] === '[') depth++;
        else if (source[i] === ']') depth--;
      }
      // [Book.xlsx]Sheet!A1 must not be mistaken for a local Sheet!A1.
      reference.lastIndex = i;
      const external = reference.exec(source);
      if (external?.[1]) i += external[0].length;
      continue;
    }
    if (i && (nameChar.test(source[i-1]) || source[i-1] === '!')) { i++; continue; }
    if (worksheet) {
      worksheet.lastIndex = i;
      const fn = worksheet.exec(source);
      if (fn) {
        out += source.slice(last, i) + '_xlfn._xlws.' + fn[1].toUpperCase();
        i += fn[0].length;
        last = i;
        continue;
      }
    }
    reference.lastIndex = i;
    const found = reference.exec(source);
    if (found) {
      const [all, prefix = '', token] = found;
      const next = convert ? convert(prefix, token) : all;
      if (all !== next) { out += source.slice(last, i) + next; last = i + all.length; }
      i += all.length;
    } else if (ch === "'") {
      // A quoted sheet before a defined name is not itself a cell.
      for (i++; i < source.length; i++) if (source[i] === "'") {
        if (source[i+1] === "'") i++;
        else { i++; break; }
      }
    } else i++;
  }
  return out + source.slice(last);
}

type Point = {col: number; row: number; colAbs: boolean; rowAbs: boolean; lower: boolean};
function point(value: string): Point {
  const [, dc, letters, dr, digits] = /^(\$?)([a-z]*)(\$?)(\d*)$/i.exec(value)!;
  return {
    col: letters ? XLSX.utils.decode_col(letters.toUpperCase()) : -1, row: digits ? Number(digits) - 1 : -1,
    colAbs: !!dc && !!letters, rowAbs: !!dr || (!letters && !!dc), lower: letters === letters.toLowerCase(),
  };
}
function format(p: Point) {
  const col = p.col < 0 ? '' : XLSX.utils.encode_col(p.col);
  return (p.colAbs ? '$' : '') + (p.lower ? col.toLowerCase() : col) + (p.rowAbs ? '$' : '') + (p.row < 0 ? '' : String(p.row+1));
}
function projectReference(value: string, grid: SheetEdits): string | null {
  const points = value.split(':').map(point), a = points[0], b = points[1] ?? a;
  for (const axis of ['row', 'col'] as const) {
    if (a[axis] >= limit[axis] || b[axis] >= limit[axis]) return value; // a name, e.g. XFE1
    if (a[axis] < 0) continue;
    const reversed = a[axis] > b[axis];
    const span = grid.span(axis, Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis]));
    if (!span) return null;
    [a[axis], b[axis]] = reversed ? [span[1], span[0]] : span;
  }
  return points.map(format).join(':');
}
// A hyperlink location is one address or a named destination, never
// a formula. Do not tokenize URLs or fragments of external documents.
const localDestination = new RegExp(`^(${qualifier.source})?(${address.source}(?::${address.source})?|${column.source}:${column.source}|${row.source}:${row.source})$`,'u');
export function relocateLink(location:string, local:SheetEdits|undefined, find:(name:string)=>SheetEdits|undefined, currentName?:(id:string)=>string|undefined) {
  const found = localDestination.exec(location);
  if(!found)return location;
  const name = found[1] ? unquote(found[1]) : undefined;
  const grid = name ? find(name) : local;
  if(!grid)return location;
  const active = currentName ? currentName(grid.id) : grid.name;
  if(!active)return '#REF!';
  const prefix = name && active !== grid.name ? `'${active.replaceAll("'","''")}'!` : found[1] ?? '';
  const target = grid.changed ? projectReference(found[2],grid) : found[2];
  return target ? prefix+target : '#REF!';
}

export function isCellReference(token: string) {
  if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}$/i.test(token)) return false;
  const {row,col}=point(token);
  return col<limit.col && row<limit.row;
}
export function copyFormula(source: string, rowOffset: number, colOffset: number) {
  return mapFormulaReferences(source, (prefix, value) => {
    const points = value.split(':').map(point);
    for (const p of points) {
      if (p.col >= limit.col || p.row >= limit.row) return prefix + value;
      for (const axis of ['row', 'col'] as const) {
        if (p[axis] < 0 || (axis === 'row' ? p.rowAbs : p.colAbs)) continue;
        p[axis] += axis === 'row' ? rowOffset : colOffset;
        if (p[axis] < 0 || p[axis] >= limit[axis]) return '#REF!';
      }
    }
    return prefix + points.map(format).join(':');
  });
}
export function canonicalFormula(source: string) {
  return mapFormulaReferences(source, (prefix, token) => {
    const value = token.toUpperCase(), [start,end] = value.split(':');
    // Univer can serialize the last remaining element of A1:A2 as A1.
    // Keep A:A and 1:1 intact, and do not collapse mixed absolute references.
    const ref = start === end && /^\$?[A-Z]+\$?\d+$/.test(start) ? start : value;
    return (prefix ? unquote(prefix).toUpperCase() + '!' : '') + ref;
  });
}
type TableSource = {sheetId:string; name:string; range:XLSX.Range; fields:{name:string}[]};
type DeletedFields = {table:TableSource; names:Set<string>};

// Match complete single-field structured operands. A remote workbook, quoted
// text and the endpoints of multi-column selectors have different semantics.
export function mapTableReferences(source:string, replace:(match:string, table:string, field:string, section:string)=>string) {
  const ref = /"(?:[^"]|"")*"|'(?:[^']|'')*'|([\p{L}\p{M}\p{N}_.\\]*)\[(?:\[(#(?:This Row|Data|Headers|Totals|All))\],\s*\[([^\[\]]+)\]|@\[([^\[\]]+)\]|@([^\[\]]+)|([^\[\]]+))\](?![\p{L}\p{M}\p{N}_!.:\[\]])/giu;
  return source.replace(ref,(match,table,section,nested,bracketed,short,simple,offset) => {
    if (table === undefined || (offset && /[\[\]:!]/.test(source[offset-1]))) return match;
    const field = nested ?? bracketed ?? short ?? simple;
    if (field.startsWith('#')) return match;
    return replace(match,table,field,section ?? (simple ? '' : '#This Row'));
  });
}

export class WorkbookEdits {
  readonly sheets = new Map<string, SheetEdits>();
  private names = new Map<string, SheetEdits>();
  private deletedFields = new Map<string,DeletedFields>();
  constructor(sheets: {id: string; name: string; rowCount: number; columnCount: number}[], edits: AxisEdit[], tables:TableSource[] = [], growth:TableGrowth[] = []) {
    if (!Array.isArray(edits)) invalid('행·열 변경 기록이 올바르지 않습니다.');
    const sizes = new Map(sheets.map(s => [s.id, {row: s.rowCount, col: s.columnCount}]));
    for (const edit of edits) {
      const size = sizes.get(edit?.sheetId);
      if (!size || !['col','row'].includes(edit.axis) || !['insert','delete'].includes(edit.kind) ||
          !Number.isSafeInteger(edit.at) || !Number.isSafeInteger(edit.count) || edit.at < 0 || edit.count <= 0 ||
          edit.at > size[edit.axis] || edit.count > limit[edit.axis] ||
          (edit.kind === 'delete' && (edit.at + edit.count > size[edit.axis] || edit.count === size[edit.axis]))) invalid('행·열 변경 기록이 올바르지 않습니다.');
      size[edit.axis] += edit.kind === 'insert' ? edit.count : -edit.count;
    }
    for (const sheet of sheets) {
      const grid = new SheetEdits(sheet.id, sheet.name, edits.filter(e => e.sheetId === sheet.id), growth.filter(g=>g.sheetId===sheet.id));
      if (grid.growth.some((g,i) => !Number.isSafeInteger(g.afterEdits) || g.afterEdits<0 || g.afterEdits>grid.edits.length ||
          (i>0 && g.afterEdits<grid.growth[i-1].afterEdits) || !Number.isSafeInteger(g.row) || g.row<1 ||
          g.row>=limit.row || !Array.isArray(g.validation) || !tables.some(t=>t.sheetId===sheet.id && t.name===g.table))) {
        invalid('표 확장 기록이 올바르지 않습니다.');
      }
      this.sheets.set(sheet.id, grid);
      this.names.set(sheet.name.toUpperCase(), grid);
    }
    for (const table of tables) {
      const grid = this.sheets.get(table.sheetId);
      if (!grid?.cols.some(edit => edit.kind === 'delete')) continue;
      const names = new Set(table.fields.flatMap((f,i) => grid.index('col',table.range.s.c+i) === null ? [f.name.toUpperCase()] : []));
      if (names.size) this.deletedFields.set(table.name.toUpperCase(),{table,names});
    }
  }
  byName(name: string) { return this.names.get(name.toUpperCase()); }
  formula(source: string, local?: SheetEdits, owner?:string|XLSX.CellAddress): string {
    if (this.deletedFields.size && source.includes('[')) {
      const current = typeof owner === 'string' ? owner :
        owner && [...this.deletedFields.values()].find(({table}) => table.sheetId === local?.id && inRange(owner,table.range))?.table.name;
      source = mapTableReferences(source,(match,name,field) => {
        const missing = this.deletedFields.get((name || current || '').toUpperCase());
        return missing?.names.has(field.toUpperCase()) ? '#REF!' : match;
      });
    }
    return mapFormulaReferences(source, (prefix, token) => {
      const grid = prefix ? this.byName(unquote(prefix)) : local;
      if (!grid?.changed) return prefix + token;
      const mapped = projectReference(token, grid);
      return mapped ? prefix + mapped : '#REF!';
    });
  }
  simpleSource(source: string, local?: SheetEdits) {
    const match = new RegExp(`^(${qualifier.source})?(${address.source}(?::${address.source})?)$`, 'u').exec(source);
    if (!match) return;
    const grid = match[1] ? this.byName(unquote(match[1])) : local;
    if (grid) return {grid, range: readRange(match[2])};
  }
}

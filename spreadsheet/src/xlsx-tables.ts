import * as XLSX from 'xlsx';
import type JSZip from 'jszip';
import type { ICellData, IWorkbookData } from '@univerjs/core';
import { copyFormula, mapTableReferences, readRange, type SheetEdits, type WorkbookEdits } from './xlsx-coordinates';
import { child, children, descendants, invalid, NS, readPart, relatedParts } from './xlsx-parts';
import { projectFilter, projectSorts } from './xlsx-worksheet';

export type TablePlan = {
  headers: Map<string, string>;
  formulas: Map<string, string>;
  appended?: XLSX.Range[];
};
type Json = Record<string, any>;
const address = (r: number, c: number) => XLSX.utils.encode_cell({r,c});
const key = (value: string) => value.normalize('NFC').toUpperCase();

export type TableDefinition = {
  sheetId: string; name: string; range: XLSX.Range; header: boolean; totals: boolean;
  fields: {name: string; formula?: string}[];
  fixed?: boolean;
};

// Excel permits implicit table names, whereas the formula engine needs the
// table qualifier. Only expand exact local fields. The original XML formula
// is kept when updating a cached result, including the short SUBTOTAL form.
export function engineTableFormula(source: string, table: TableDefinition) {
  if (!source.includes('[')) return source;
  const total = /^(=?SUBTOTAL\(\s*\d+\s*,\s*)\[([^\[\]]+)\](\s*\))$/i.exec(source);
  if (total && table.fields.some(field => field.name === total[2])) return total[1]+table.name+'['+total[2]+']'+total[3];
  return mapTableReferences(source,(match,qualifier,title,section) => {
    if (section !== '#This Row' || (qualifier && key(qualifier) !== key(table.name))) return match;
    if (!table.fields.some(field => field.name === title)) return match;
    return table.name + '[[#This Row],[' + title + ']]';
  });
}

function tableDefinition(root:Element,sheetId:string):TableDefinition {
  const name = root.getAttribute('displayName') || root.getAttribute('name') || '';
  const range = readRange(root.getAttribute('ref') ?? '');
  const fields = children(child(root,'tableColumns') ?? root,'tableColumn').map(field => ({
    name:field.getAttribute('name') ?? '', formula:child(field,'calculatedColumnFormula')?.textContent || undefined,
  }));
  return {sheetId,name,range,fields,
    fixed: (root.getAttribute('tableType') || 'worksheet')!=='worksheet' || root.hasAttribute('connectionId'),
    header:Number(root.getAttribute('headerRowCount') ?? 1)>0,totals:Number(root.getAttribute('totalsRowCount') ?? 0)>0};
}

export async function loadTableDefinitions(zip: JSZip, paths: string[], book: IWorkbookData) {
  const tables: TableDefinition[] = [];
  for (const [index,sheetId] of book.sheetOrder.entries()) {
    const local:TableDefinition[] = [];
    for (const {path} of await relatedParts(zip,paths[index],['table'])) {
      const table = tableDefinition((await readPart(zip,path)).documentElement,sheetId);
      if (table.name && table.fields.length === table.range.e.c-table.range.s.c+1) local.push(table);
    }
    const cells = book.sheets[sheetId].cellData;
    if (!local.length) continue;
    const source=(await readPart(zip,paths[index])).documentElement;
    if (['sheetProtection','protectedRanges','pivotTableParts'].some(tag=>!!child(source,tag))) {
      for (const table of local) table.fixed=true;
    }
    tables.push(...local);
    // Visit actual cells once even if the sheet contains many sparse tables.
    for (const [r,row] of Object.entries(cells ?? {})) {
      for (const [c,cell] of Object.entries(row) as Array<[string, ICellData]>) {
        if (!cell?.f?.includes('[')) continue;
        const table = local.find(({range:{s,e},header}) => +r>=s.r+Number(header) && +r<=e.r && +c>=s.c && +c<=e.c);
        if (table) cell.f = engineTableFormula(cell.f,table);
      }
    }
  }
  return tables;
}

export function projectedTable(table: TableDefinition, grid: SheetEdits, changes: WorkbookEdits) {
  const range = grid.tableRange(table.name,table.range);
  if (!range) return;
  const header = table.header && grid.index('row',table.range.s.r) !== null;
  const totals = table.totals && grid.index('row',table.range.e.r) !== null;
  const first = range.s.r + Number(header), last = range.e.r - Number(totals);
  const oldFirst = table.range.s.r + Number(table.header), oldLast = table.range.e.r - Number(table.totals);
  // A calculated column using A1 syntax has its template at the first data
  // row. If that row is removed, start with a surviving member of the column
  // instead of turning the entire template into #REF!.
  const anchor = oldLast>=oldFirst && table.fields.some(f => f.formula) ? grid.survivors('row',oldFirst,oldLast)[0]?.[0] : undefined;
  const original = anchor === undefined ? null : grid.original('row',anchor);
  const calculation = (source:string) => {
    if (original === null || anchor === undefined) return changes.formula(source,grid,table.name);
    const moved = changes.formula(copyFormula(source,original-oldFirst,0),grid,table.name);
    return copyFormula(moved,first-anchor,0);
  };
  const fields = table.fields.flatMap((field,index) => {
    const col = grid.index('col',table.range.s.c+index);
    return col === null ? [] : [{name:field.name,col,index,formula:field.formula && calculation(field.formula)}];
  });
  return {range,header,totals,fields,first,last};
}

function columnNames(fields: Map<number, Element>, requests: Map<number,string>) {
  const used = new Set(Array.from(fields.values(), field => key(field.getAttribute('name') ?? '')));
  const names = new Map<number,string>();
  let next = 1;
  // Reserve explicit titles first so an empty inserted column cannot steal one.
  for (const [index, requested] of requests) {
    if (!requested) continue;
    const base = requested.slice(0,255);
    let title = base, suffix = 2;
    while (used.has(key(title))) {
      const extra = String(suffix++);
      title = base.slice(0,255-extra.length) + extra;
    }
    names.set(index,title);
    used.add(key(title));
  }
  for (const [index, requested] of requests) {
    if (requested) continue;
    while (used.has(key('열' + next))) next++;
    const title = '열' + next++;
    names.set(index,title);
    used.add(key(title));
  }
  return names;
}

// Keep the existing table id, names, column ids, styles, filter criteria and
// extensions. Table column ids need not be consecutive after a deletion.
export function projectTable(root: Element, grid: SheetEdits, changes: WorkbookEdits, cells: Json, plan: TablePlan) {
  const table = tableDefinition(root,grid.id), before = table.range, projection = projectedTable(table,grid,changes);
  if (!projection) invalid('표 전체를 삭제하는 범위입니다.');
  const {range:after,header,totals,first,last} = projection;
  const fields = child(root,'tableColumns'), columns = fields && children(fields,'tableColumn');
  if (!fields || !columns || columns.length !== before.e.c-before.s.c+1) invalid('원본 표의 열 구성이 올바르지 않습니다.');
  if (last < first && !header) invalid('표에 남은 데이터가 없습니다.');
  if (table.header && !header) {
    // Deleting the header must not turn the first surviving data row into a
    // header. Excel can retain the column names in a headerless table.
    root.setAttribute('headerRowCount','0');
    child(root,'autoFilter')?.remove();
  }
  if (table.totals && !totals) {
    root.setAttribute('totalsRowCount','0');
    root.setAttribute('totalsRowShown','0');
  }
  const ref = XLSX.utils.encode_range(after);
  root.setAttribute('ref',ref);
  const filter = child(root,'autoFilter');
  if (filter) {
    projectFilter(filter,grid);
    filter.setAttribute('ref',XLSX.utils.encode_range({s: after.s, e: {r:last,c:after.e.c}}));
  }
  projectSorts(root,grid);
  const survivors = new Map<number,Element>(), requests = new Map<number,string>();
  let maxId = 0;
  for (const [index,field] of columns.entries()) {
    const mapped = grid.index('col',before.s.c+index);
    maxId = Math.max(maxId,Number(field.getAttribute('id')));
    if (mapped === null) field.remove();
    else survivors.set(mapped,field);
  }
  if (!Number.isSafeInteger(maxId)) invalid('원본 표의 열 번호를 확인하지 못했습니다.');
  for (let c=after.s.c;c<=after.e.c;c++) {
    if (survivors.has(c)) continue;
    const value = header ? cells[address(after.s.r,c)]?.value : undefined;
    if (value?.f) invalid('표의 새 제목에는 수식 대신 이름을 입력하세요.');
    requests.set(c, String(value?.v ?? '').trim());
  }
  const ids = new Map<number, number>();
  for (const c of requests.keys()) {
    const order = grid.insertionOrder('col',c);
    if (order === null || maxId + order + 1 > 4294967295) invalid('표 열 변경을 확인하지 못했습니다.');
    ids.set(c, maxId + order + 1);
  }
  const names = columnNames(survivors, new Map([...requests].sort(([a],[b]) => ids.get(a)!-ids.get(b)!)));
  let following: Element | null = child(fields,'extLst') ?? null;
  for (let c=after.e.c;c>=after.s.c;c--) {
    const existing = survivors.get(c);
    if (existing) { following = existing; continue; }
    const field = root.ownerDocument.createElementNS(root.namespaceURI ?? NS,'tableColumn'), name = names.get(c)!;
    field.setAttribute('id',String(ids.get(c)!));
    field.setAttribute('name',name);
    fields.insertBefore(field,following);
    following = field;
    if (header) plan.headers.set(address(after.s.r,c),name);
  }
  fields.setAttribute('count',String(after.e.c-after.s.c+1));
  for (const f of descendants(fields,'totalsRowFormula')) if (f.textContent) f.textContent = changes.formula(f.textContent,grid,table.name);
  for (const {index,formula} of projection.fields) if (formula) child(columns[index],'calculatedColumnFormula')!.textContent = formula;
  // A local extension adds table members without adding worksheet rows.
  // Grant exceptions only inside the new band of this particular table.
  const oldEnd = grid.span('row',before.s.r,before.e.r)?.[1] ?? first-1;
  const appendStart = Math.max(first,oldEnd+1);
  const appended = appendStart<=last && grid.growth.some(item=>item.table===table.name);
  if (appended) (plan.appended??=[]).push({s:{r:appendStart,c:after.s.c},e:{r:last,c:after.e.c}});
  const inserted = grid.rows.some(e => e.kind === 'insert');
  if (!inserted && !appended) return;
  for (const [c,field] of survivors) {
    const calculation = child(field,'calculatedColumnFormula')?.textContent;
    if (!calculation) continue;
    // Only inserted, still-empty cells are inferred. Explicit exceptions in
    // existing calculated columns (including intentionally blank cells) stay.
    for (let r=inserted?first:appendStart;r<=last;r++) {
      // Never infer an unsupported formula during export. Only restore Excel's
      // spelling for a formula the live editor already filled in a new member.
      const extension = appended && r>=appendStart;
      if (!extension && !grid.inserted('row',r)) continue;
      const cell = address(r,c), existing = cells[cell]?.value;
      if (extension && !existing?.f) continue;
      const expected = copyFormula(calculation,r-first,0);
      if (existing?.f) {
        if (existing.f === '='+expected || existing.f !== '='+engineTableFormula(expected,table).replace(/^=/,'')) continue;
      } else if (existing && (existing.v != null || existing.rich)) continue;
      if (plan.formulas.size >= 250000) invalid('표에 추가할 계산 셀이 너무 많습니다.');
      plan.formulas.set(cell,expected);
    }
  }
}

export function writeTableCells(plan: TablePlan, ensureCell: (address: string) => Element) {
  for (const [entries,tag] of [[plan.headers,'is'],[plan.formulas,'f']] as const) {
    for (const [name,value] of entries) {
      const cell = ensureCell(name), doc = cell.ownerDocument;
      const calculated = tag === 'f' && child(cell,'f');
      if (calculated) {
        // Restore the table's original syntax without clearing the live cache.
        calculated.textContent = value.replace(/^=/,'');
        continue;
      }
      for (const item of Array.from(cell.children)) if (['is','v','f'].includes(item.localName)) item.remove();
      const entry = doc.createElementNS(NS,tag);
      if (tag === 'is') {
        cell.setAttribute('t','inlineStr');
        const text = doc.createElementNS(NS,'t');
        text.textContent = value;
        entry.appendChild(text);
      } else {
        cell.removeAttribute('t');
        entry.textContent = value.replace(/^=/,'');
      }
      cell.insertBefore(entry, child(cell,'extLst') ?? null);
    }
  }
}

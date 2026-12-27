import type { ICellData, IObjectMatrixPrimitiveType, IUniverInstanceService } from '@univerjs/core';
import type { ISuperTableService } from '@univerjs/engine-formula';
import { InsertRowCommand, SetRangeValuesMutation, type IInsertRowCommandParams, type SheetInterceptorService } from '@univerjs/sheets';
import type { FWorkbook } from '@univerjs/sheets/facade';
import type { SpreadsheetPreservation } from './preservation';
import { copyFormula, WorkbookEdits } from './xlsx-coordinates';
import { engineTableFormula, projectedTable } from './xlsx-tables';
import { SpreadsheetPreservationError } from './xlsx-parts';

type Calculation = {sheetId:string; first:number; last:number; col:number; formula:string};

// Keep the live formula service on the very same coordinates as the OOXML
// exporter. The active and replacement workbooks can briefly exist together.
export function installTableCalculations(tables: ISuperTableService, interceptor: SheetInterceptorService, instances: IUniverInstanceService) {
  const active = new Map<string,{names:string[]; calculations:Calculation[]}>();
  function clear(id:string) {
    for (const name of active.get(id)?.names ?? []) tables.remove(id,name);
    active.delete(id);
  }
  instances.unitDisposed$.subscribe(unit => clear(unit.getUnitId()));

  function sync(book:FWorkbook) {
    const id = book.getId(), info = book.getCustomMetadata()?.officer?.preservation as SpreadsheetPreservation | undefined;
    if (!info?.tables?.length || info.invalidReason) { clear(id); return; }
    const names:string[] = [], calculations:Calculation[] = [];
    try {
      const changes = new WorkbookEdits(info.baseline.structure.sheets,info.edits ?? [],info.tables,info.growth);
      for (const table of info.tables) {
        const {sheetId,name} = table, grid = changes.sheets.get(sheetId)!;
        const projection = projectedTable(table,grid,changes);
        if (!projection) continue;
        const {range:{s,e},header,totals,fields,first,last} = projection;
        if (last < first) continue;
        const titleMap = new Map(fields.map(field => [field.name,field.col-s.c]));
        // Univer uses -1 for a missing title, then adds the table's column
        // offset. A table starting in B would silently read column A. Target
        // an invalid absolute coordinate until the field is restored by Undo.
        for (const field of table.fields) if (!titleMap.has(field.name)) titleMap.set(field.name,-s.c-1);
        tables.registerTable(id,name,{sheetId,titleMap,showHeader:header,showFooter:totals,
          range:{startRow:s.r,endRow:e.r,startColumn:s.c,endColumn:e.c}});
        names.push(name);
        for (const {col,formula} of fields) if (formula) {
          const source = engineTableFormula(formula,table).replace(/^=/,'');
          calculations.push({sheetId,first,last,col,formula:'='+source});
        }
      }
      for (const name of active.get(id)?.names ?? []) if (!names.includes(name)) tables.remove(id,name);
      active.set(id,{names,calculations});
    } catch (error) {
      // Leave the exporter to report an out-of-bounds edit. Never interrupt
      // a mutation between modifying the sheet and recording its undo item.
      if (!(error instanceof SpreadsheetPreservationError)) throw error;
      for (const name of names) tables.remove(id,name);
      clear(id);
    }
  }

  // Built-in formula interceptors clear the newly opened rows. Populate
  // calculated fields *after* that pass, in the insert command's own history
  // entry. Removing the inserted rows also removes these cells on Undo.
  interceptor.interceptAfterCommand({getMutations(command) {
    const empty = {undos:[],redos:[]};
    if (command.id !== InsertRowCommand.id) return empty;
    const {unitId,subUnitId,range,cellValue:provided} = command.params as IInsertRowCommandParams;
    const calculations = active.get(unitId)?.calculations;
    if (!calculations?.length) return empty;
    const cellValue:IObjectMatrixPrimitiveType<ICellData> = {};
    let count = 0;
    for (const {sheetId,first,last,col,formula} of calculations) {
      if (sheetId !== subUnitId) continue;
      for (let row=Math.max(first,range.startRow);row<=Math.min(last,range.endRow);row++) {
        const cell = provided?.[row]?.[col];
        if (cell && (cell.f || cell.v != null || cell.p)) continue;
        if (++count > 250000) return empty;
        (cellValue[row] ??= {})[col] = {f:copyFormula(formula,row-first,0),v:null};
      }
    }
    return count ? {undos:[],redos:[{id:SetRangeValuesMutation.id,params:{unitId,subUnitId,cellValue}}]} : empty;
  }});
  return sync;
}

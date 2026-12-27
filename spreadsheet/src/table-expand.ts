import {
  CommandType, ICommandService, IUndoRedoService, type ICellData, type IMutationInfo,
  type IObjectMatrixPrimitiveType, type IRange, type Univer,
} from '@univerjs/core';
import { DataValidationModel, UpdateDataValidationMutation, UpdateRuleType } from '@univerjs/data-validation';
import { SheetInterceptorService, SetRangeValuesCommand, SetRangeValuesMutation, SetRangeValuesUndoMutationFactory, type ISetRangeValuesCommandParams } from '@univerjs/sheets';
import type { FWorkbook } from '@univerjs/sheets/facade';
import type { SpreadsheetPreservation } from './preservation';
import { copyFormula, isCellReference, limit, mapFormulaReferences, mapTableReferences, WorkbookEdits, type TableGrowth } from './xlsx-coordinates';
import { engineTableFormula, projectedTable, type TableDefinition } from './xlsx-tables';

const changeId='sheet.mutation.folio-table-growth';
type Entry={unitId:string;subUnitId:string;growth:TableGrowth;append:boolean};
type Context=ReturnType<Univer['__getInjector']>;
type Area=NonNullable<ReturnType<typeof projectedTable>>;
const empty=(cell?:ICellData|null|void)=>!cell || (cell.v==null && !cell.p && !cell.f && !cell.si && !cell.ref && !cell.ft);
const inside=(range:IRange,row:number,col:number)=>range.startRow<=row && row<=range.endRow && range.startColumn<=col && col<=range.endColumn;

// Only propagate scalar arithmetic, current-row fields and known scalar
// functions. External links, array formulas, unknown names and spills stay put.
function scalar(formula:string,table:TableDefinition) {
  if (!formula.startsWith('=') || formula.length>8192) return false;
  const rowFields = mapTableReferences(formula.slice(1),(match,qualifier,name,section)=>
    section==='#This Row' && qualifier===table.name && table.fields.some(field=>field.name===name) ? '0' : match);
  // The same lexer used to offset references keeps e.g. FOO1() and XFE2
  // distinct from A1 references, and leaves quoted strings alone.
  const text=mapFormulaReferences(rowFields,(prefix,token)=>!prefix && isCellReference(token) ? '0' : '?')
    .replace(/"(?:[^"]|"")*"/g,'0')
    .replace(/\b(?:SUM|MIN|MAX|COUNT|COUNTA|AVERAGE|ROUND|ROUNDUP|ROUNDDOWN|INT|ABS|IF|IFERROR|AND|OR|NOT|MOD|PRODUCT|SUMIF|COUNTIF|DATE|YEAR|MONTH|DAY|LEN|LEFT|MID|RIGHT|TRIM|TEXT)\s*(?=\()/gi,'');
  return !/[^0-9\s=+/*^().,<>&%-]/.test(text);
}

function formulaFor(table:TableDefinition,area:Area,column:number,read:(row:number)=>ICellData|null|void) {
  const stored=area.fields.find(field=>field.col===column)?.formula;
  let first=stored && '='+engineTableFormula(stored,table).replace(/^=/,'');
  if (!first) {
    if (area.first===area.last) return;
    first=read(area.first)?.f || undefined;
    if (!first) return;
    for (let row=area.first;row<=area.last;row++) {
      const cell=read(row);
      if (cell?.ref || cell?.ft || cell?.f!==copyFormula(first,row-area.first,0)) return;
    }
  }
  const next=copyFormula(first,area.last+1-area.first,0);
  if (scalar(next,table)) return next;
}

function extend(injector:Context,book:FWorkbook,sheetId:string,row:number,col:number,info:SpreadsheetPreservation) {
  const sheet=book.getSheetBySheetId(sheetId);
  if (!sheet || !book.getWorkbookPermission().canEdit() || !sheet.getWorksheetPermission().canEdit()) return;
  const raw=sheet.getSheet(), input=raw.getCellRaw(row,col);
  if (empty(input) || input?.v==='' || row>=limit.row) return;
  const changes=new WorkbookEdits(info.baseline.structure.sheets,info.edits??[],info.tables,info.growth);
  const grid=changes.sheets.get(sheetId);
  if (!grid) return;
  const areas=(info.tables??[]).filter(t=>t.sheetId===sheetId).flatMap(table=>{
    const area=projectedTable(table,grid,changes);
    return area ? [{area,table}] : [];
  });
  const source=areas.find(({area:{range:{s,e}}})=>e.r+1===row && s.c<=col && col<=e.c);
  if (!source || source.table.fixed || source.area.totals || source.area.first>source.area.last) return;
  const {table,area}=source, {s,e}=area.range;
  if (areas.some(({area:{range}})=>range.s.r<=row && row<=range.e.r && s.c<=range.e.c && range.s.c<=e.c)) return;
  if (raw.getMergedCellRange(row,s.c,row,e.c).length) return;
  const permission=sheet.getWorksheetPermission();
  for (let c=s.c;c<=e.c;c++) if (!permission.canEditCell(row,c)) return;
  const unitId=book.getId(), target={unitId,subUnitId:sheetId};
  const growth:TableGrowth={sheetId,table:table.name,afterEdits:grid.edits.length,row,validation:[]};
  const commands=injector.get(ICommandService);
  const rules=injector.has(DataValidationModel)?injector.get(DataValidationModel).getRules(unitId,sheetId):[];
  const steps:{redo:IMutationInfo;undo:IMutationInfo}[]=[];
  const metadata=(append:boolean)=>({id:changeId,params:{...target,growth,append}});
  steps.push({redo:metadata(true),undo:metadata(false)});
  const cellValue:IObjectMatrixPrimitiveType<ICellData>={};
  const scan=(area.last+1-area.first)*(e.c-s.c+1)<=250000;
  for (let c=s.c;c<=e.c;c++) {
    const current=raw.getCellRaw(row,c), patch:ICellData={};
    if (current?.ref || current?.ft) return;
    if (c!==col && empty(current) && (scan || area.fields.some(x=>x.col===c&&x.formula))) {
      const formula=formulaFor(table,area,c,r=>raw.getCellRaw(r,c));
      if (formula) Object.assign(patch,{f:formula,v:null});
    }
    if (scan && !raw.getCellStyle(row,c)?.n) {
      const fmt=raw.getCellStyle(area.first,c)?.n;
      if (fmt?.pattern) {
        let same=true;
        for (let r=area.first+1;r<=area.last;r++) {
          if (raw.getCellStyle(r,c)?.n?.pattern!==fmt.pattern) {same=false;break;}
        }
        if (same) patch.s={n:{...fmt}};
      }
    }
    if (patch.f || patch.s) (cellValue[row]??={})[c]=patch;
    if (rules.some(rule=>rule.ranges.some((r:IRange)=>inside(r,row,c)))) continue;
    const rule=rules.find(r=>r.ranges.length===1 && r.ranges[0].startColumn===c && r.ranges[0].endColumn===c &&
      r.ranges[0].startRow===area.first && r.ranges[0].endRow===area.last);
    if (!rule) continue;
    const before={...rule.ranges[0]};
    growth.validation.push(before);
    const mutation=(range:IRange)=>({id:UpdateDataValidationMutation.id,
      params:{...target,ruleId:rule.uid,payload:{type:UpdateRuleType.RANGE,payload:[range]}}});
    steps.push({redo:mutation({...before,endRow:row}),undo:mutation(before)});
  }
  if (cellValue[row]) {
    const params={...target,cellValue};
    const undo=SetRangeValuesUndoMutationFactory(injector,params);
    steps.push({redo:{id:SetRangeValuesMutation.id,params},undo:{id:SetRangeValuesMutation.id,params:undo}});
  }
  const done:IMutationInfo[]=[];
  try {
    for (const {redo,undo} of steps) {
      if (!commands.syncExecuteCommand(redo.id,redo.params)) throw Error('표 확장 실패');
      done.unshift(undo);
    }
    injector.get(IUndoRedoService).pushUndoRedo({unitID:unitId,undoMutations:done,redoMutations:steps.map(x=>x.redo)});
  } catch (error) {
    for (const undo of done) commands.syncExecuteCommand(undo.id,undo.params);
    throw error;
  }
}

/** Only a direct, single-cell entry starts an expansion. Recalculations,
 * imports, undo and redo use mutations and must never trigger another one. */
export function installTableGrowth(injector:Context,current:()=>FWorkbook|null,sync:(book:FWorkbook)=>void) {
  const commands=injector.get(ICommandService);
  commands.registerCommand({
    id:changeId,type:CommandType.MUTATION,
    handler(_accessor,params) {
      const {unitId,growth,append}=params as Entry;
      const book=current();
      if (!book || book.getId()!==unitId) return false;
      const meta=book.getCustomMetadata(), data=meta?.officer?.preservation as SpreadsheetPreservation|undefined;
      if (!data) return false;
      const prior=data.growth??[];
      if (!append && (prior.at(-1)?.table!==growth.table || prior.at(-1)?.row!==growth.row)) return false;
      const next=append?[...prior,growth]:prior.slice(0,-1);
      book.setCustomMetadata({...meta,officer:{...meta?.officer,preservation:{...data,growth:next}}});
      sync(book);
      return true;
    },
  });
  // A keyboard edit is provisional until the validator has finished. An
  // extra history item on top would prevent LocalUndoRedoService.rollback
  // from removing a rejected edit. Multi-selection and unrelated edits
  // must not consume the callback from a previous keystroke.
  type Pending={unitId:string;subUnitId:string;row:number;col:number;id:string;apply:()=>void};
  let pending:Pending|undefined;
  // Univer 1.7 publishes the final validation promise on this observable,
  // which is omitted from its type declarations. Observe that result instead
  // of getting ahead of other validators on the cell interceptor chain.
  type Validated={unitId:string;subUnitId:string;row:number;col:number;redoUndoId:string;validation:Promise<boolean>};
  const events=injector.get(SheetInterceptorService) as SheetInterceptorService & {
    cellEditValidation$?:{subscribe(listener:(event:Validated)=>void):unknown};
  };
  events.cellEditValidation$?.subscribe(({unitId,subUnitId,row,col,redoUndoId,validation})=>{
    const edit=pending;
    if (!edit || edit.id!==redoUndoId || edit.unitId!==unitId || edit.subUnitId!==subUnitId ||
      edit.row!==row || edit.col!==col) return;
    pending=undefined;
    void validation.then(accepted=>{
      if (accepted && current()?.getId()===unitId && injector.get(IUndoRedoService).pitchTopUndoElement()?.id===edit.id) {
        edit.apply();
      }
    },()=>{ /* the editor handles rejected validation */ });
  });
  const blank=new WeakSet<object>();
  commands.beforeCommandExecuted(command=>{
    if (command.id!==SetRangeValuesCommand.id || !command.params) return;
    const {range,unitId,subUnitId}=command.params as ISetRangeValuesCommandParams;
    if (!range || !subUnitId || range.startColumn!==range.endColumn || range.startRow!==range.endRow) return;
    const book=current();
    if (!book || book.getId()!==unitId || !book.getCustomMetadata()?.officer?.preservation?.tables?.length) return;
    const cell=book.getSheetBySheetId(subUnitId)?.getSheet().getCellRaw(range.startRow,range.startColumn);
    if (empty(cell)) blank.add(command.params);
  });
  commands.onCommandExecuted(command=>{
    if (command.id!==SetRangeValuesCommand.id || !command.params || !blank.delete(command.params)) return;
    const {range,unitId,subUnitId,redoUndoId}=command.params as ISetRangeValuesCommandParams;
    if (!range || !unitId || !subUnitId) return;
    const {startRow:row,startColumn:col}=range;
    const apply=()=>{
      const book=current(), info=book?.getCustomMetadata()?.officer?.preservation as SpreadsheetPreservation|undefined;
      if (!book || book.getId()!==unitId || !info || info.invalidReason) return;
      try {
        extend(injector,book,subUnitId,row,col,info);
      } catch {
        // Inheritance is optional. The original command is already committed
        // and must remain editable and undoable even after a failed extension.
        console.warn('표 자동 확장을 건너뛰었습니다.');
      }
    };
    if (!redoUndoId) return apply();
    const edit=pending={unitId,subUnitId,row,col,id:redoUndoId,apply};
    queueMicrotask(()=>{if (pending===edit) pending=undefined;});
  });
}


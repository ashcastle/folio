// UI projections of the workbook's defined names. Keep every original entry in
// the formula service and in XLSX. Adapted from dream-num/univer #8672 (Apache-2.0).
import { FunctionType, type IDefinedNameMapItem, type IDefinedNamesServiceParam as NamedRange, type IDescriptionService } from '@univerjs/engine-formula';

function globalName(entry: NamedRange) {
  return entry.localSheetId == null || entry.localSheetId === 'AllDefaultWorkbook';
}

export function visibleNames(names?: IDefinedNameMapItem) {
  return Object.values(names ?? {}).filter(item => !item.hidden);
}

export function nameForDisplay(names: IDefinedNameMapItem | undefined, sheet: string, reference: string) {
  let fallback: NamedRange | undefined;
  for (const item of Object.values(names ?? {})) {
    if (item.hidden || item.formulaOrRefString !== reference) continue;
    if (sheet && item.localSheetId === sheet) return item;
    if (globalName(item)) fallback ??= item;
  }
  return fallback;
}

export function nameBoxAction(names: IDefinedNameMapItem | undefined, sheet: string | undefined, value: string) {
  let workbook: NamedRange | undefined;
  let reserved = false;
  const key = value.toUpperCase();
  for (const item of Object.values(names ?? {})) {
    if (item.name.toUpperCase() !== key) continue;
    reserved = true;
    if (item.hidden) continue;
    if (sheet && item.localSheetId === sheet) return {type:'focusDefinedName', definedName:item};
    if (globalName(item)) workbook ??= item;
  }
  if (workbook) return {type:'focusDefinedName', definedName:workbook};
  return reserved ? {type:'reset'} : undefined;
}

export function syncNameHints(service: IDescriptionService, active: Map<string, NamedRange>, names?: IDefinedNameMapItem, sheet?: string) {
  // A hidden local name still takes precedence in calculations. Never offer a
  // workbook suggestion that would evaluate to another value in this sheet.
  const resolved = new Map<string, NamedRange>();
  if (sheet) for (const item of Object.values(names ?? {})) {
    const key = item.name.toUpperCase();
    if (item.localSheetId === sheet || (globalName(item) && !resolved.has(key))) resolved.set(key,item);
  }
  const stale: string[] = [];
  for (const [key, item] of active) {
    if (item === resolved.get(key) && !item.hidden) continue;
    active.delete(key);
    if (service.hasDefinedNameDescription(item.name)) stale.push(item.name);
  }
  if (stale.length) service.unregisterDescriptions(stale);
  const added = [];
  for (const [key, item] of resolved) {
    if (item.hidden || service.hasDescription(item.name)) continue;
    active.set(key, item);
    added.push({
      functionName:item.name, description:item.formulaOrRefString + (item.comment ?? ''),
      abstract:item.formulaOrRefString, functionType:FunctionType.DefinedName, functionParameter:[],
    });
  }
  if (added.length) service.registerDescriptions(added);
}

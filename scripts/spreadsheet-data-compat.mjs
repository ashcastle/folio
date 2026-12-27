// Compatibility with the pinned Univer ESM build. Apply the data fixes at build
// time, before minification, and stop on drift so they can be retired upstream.
// Upstream sources: dream-num/univer PRs 8481, 8633, 8636, 8637, 8643, 8648,
// 8650. Apache-2.0. The host also writes ExcelJS formulas in xlsx-coordinates.ts.
export function spreadsheetDataCompat(source, id) {
  const match = id.replaceAll('\\','/').match(/\/@univerjs\/(engine-formula|sheets|sheets-filter)\/lib\/es\/plugin-[\w-]+\.js$/);
  if (!match) return null;
  const module = match[1];
  const replace = (before, after) => {
    const at = source.indexOf(before);
    if (at === -1 || at !== source.lastIndexOf(before)) {
      throw Error('Review Univer '+module+' adapter at '+before.slice(0,68));
    }
    source = source.slice(0,at) + after + source.slice(at+before.length);
  };
  if (module === 'engine-formula') {
    // Excel truncates offsets toward zero, including -0.5 and -1.5.
    replace('const workingDays = Math.floor(+days.getValue());', 'const workingDays = Math.trunc(+days.getValue());');
    const normalize = `function normalizeFunctionToken(token) {
	for (const prefix of [
		"_XLFN.",
		"_XLWS.",
		"_XLETA."
	]) if (token.startsWith(prefix)) return token.slice(prefix.length);
	return token;
}`;
    replace(normalize, String.raw`function normalizeFunctionToken(token) {
	return token.replace(/^(?:_XL(?:FN|WS|ETA)\.)+/, "");
}`);
    const future = 'else if (NEW_EXCEL_FUNCTIONS.has(tokenForFunction)) {\n\t\t\tformulaStrings.push(`${this._xlfnPrefix}${tokenTrim}`);';
    replace(future, `else if (NEW_EXCEL_FUNCTIONS.has(tokenForFunction)) {
      const worksheet = this._xlfnPrefix && (tokenForFunction === "FILTER" || tokenForFunction === "SORT");
      formulaStrings.push(this._xlfnPrefix + (worksheet ? "_xlws." : "") + tokenTrim);`);
  } else if (module === 'sheets') {
    // A move must not give the worksheet a mutable reference to its undo data.
    source = 'import { cloneCellData as folioCopyCell } from "@univerjs/core";\n' + source;
    for (const side of ['from','to']) {
      const start = side+'CellMatrix.setValue(row, col, ';
      replace(start+'newVal);', start+'folioCopyCell(newVal));');
    }
    // The formula anchor lives on the raw cell. A computed spill can hide it.
    const target = 'cell.f !== ((_worksheet$getCell = worksheet.getCell(row, col))';
    replace(target, target.replace('.getCell(', '.getCellRaw('));
    replace('cell.fd ??= null;', 'cell.fd ??= null;\n\t\t\t\tcell.ref ??= null;');
    const undo = 'undoData.setValue(row, col, setNull(cell));';
    replace(undo, 'if (newVal?.ref !== undefined && cell.ref === undefined) cell.ref = null;\n\t\t'+undo);
    replace('delete oldValue.fd;', 'delete oldValue.fd;\n\t\tif (newValue.ref === undefined) delete oldValue.ref;');
    // Write permission is distinct from permission to read referenced cells.
    const loop = 'for (const range of ranges) for (let row = range.startRow; row <= range.endRow; row++) for (let column = range.startColumn; column <= range.endColumn; column++) if (!this._permissionCheckFormulaReferences(';
    replace(loop, `if (!this.permissionCheckWithRanges({
      workbookTypes: [WorkbookEditablePermission],
      worksheetTypes: [WorksheetSetCellValuePermission, WorksheetEditPermission],
      rangeTypes: [RangeProtectionPermissionEditPoint],
    }, ranges, unitId, subUnitId)) return false;
    ` + loop);
  } else {
    const previous = 'if (!((_filterCol$oldColInde = filterCol[oldColIndex])';
    replace(previous, previous.replace('if (', 'if (oldColIndex < newStart || oldColIndex > newEnd || '));
  }
  return {code:source, map:null};
}

// #8672. The pinned package has three lists and a separate name box resolver.
// Leave the formula service's internal map intact so hidden operands still work.
const namesModule = '../../../../../spreadsheet/src/defined-names.ts';
export function fixNameBox(source) {
  const list = 'if (definedNameMap) return Object.values(definedNameMap);';
  const lookup = `if (inputValue === rangeString) return { type: "noop" };
	const definedName = definedNamesService.getValueByName(unitId, inputValue);
	if (definedName) return {
		type: "focusDefinedName",
		definedName
	};`;
  const display = 'definedNamesService.getDefinedNameByRefString(currentWorkbook.getUnitId(), absoluteRef)';
  if (source.split(list).length!==4 || source.split(lookup).length!==2 || source.split(display).length!==2) {
    throw Error('Review Univer defined name controls');
  }
  const imports = 'import { visibleNames as folioNames, nameBoxAction as folioNameAction, nameForDisplay as folioDisplayName } from "' + namesModule + '";\n';
  return imports + source.replaceAll(list,'if (definedNameMap) return folioNames(definedNameMap);')
    .replace(lookup, `const scope = folioNameAction(definedNamesService.getDefinedNameMap(unitId), worksheet?.getSheetId(), inputValue);
      if (scope) return scope;
      if (inputValue === rangeString) return {type:"noop"};`)
    .replace(display,'folioDisplayName(definedNamesService.getDefinedNameMap(currentWorkbook.getUnitId()), currentSheet.getSheetId(), absoluteRef)');
}

export function fixNameHints(source) {
  const start = source.indexOf('let DefinedNameController = class DefinedNameController extends Disposable {');
  const init = source.indexOf('_defineProperty(this, "_preUnitId", null);',start);
  const end = source.indexOf('\n};\nDefinedNameController = __decorate([',init);
  if (start<0 || init<=start || end<=init || !source.slice(init,end).includes('_unregisterDescriptionsForNotInSheetId(')) {
    throw Error('Review Univer formula name suggestions');
  }
  const replacement = `const registered = new Map();
    const sync = (changed) => {
      const book = _univerInstanceService.getCurrentUnitOfType(UniverInstanceType.UNIVER_SHEET);
      const id = book?.getUnitId();
      if (changed !== undefined && changed !== id) return;
      folioSyncNames(_descriptionService, registered, id && _definedNamesService.getDefinedNameMap(id), book?.getActiveSheet(true)?.getSheetId());
    };
    this.disposeWithMe(toDisposable(_univerInstanceService.getCurrentTypeOfUnit$(UniverInstanceType.UNIVER_SHEET).subscribe(() => sync())));
    this.disposeWithMe(toDisposable(_definedNamesService.update$.subscribe(event => sync(event.unitId))));
    this.disposeWithMe(_commandService.onCommandExecuted(command => {
      if (command.id === SetWorksheetActiveOperation.id) sync(command.params?.unitId);
    }));
  }`;
  return 'import { syncNameHints as folioSyncNames } from "'+namesModule+'";\n'+source.slice(0,init)+replacement+source.slice(end);
}

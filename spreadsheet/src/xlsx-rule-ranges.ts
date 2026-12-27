import { RANGE_TYPE, type IRange, type IWorksheetData } from '@univerjs/core';
import { limit } from './xlsx-coordinates';

// A sheet can expose only 1,000 rows in the editor, while an XLSX whole
// column always extends to row 1,048,576. Keep the axis semantic through
// edits and materialize Excel's endpoints only at the package boundary.
export function editorRuleRange(input:IRange, sheet:Partial<IWorksheetData>):IRange {
  const column=input.startRow===0 && input.endRow===limit.row-1;
  const row=input.startColumn===0 && input.endColumn===limit.col-1;
  if(!row && !column)return input;
  return {
    ...input,rangeType:column ? (row ? RANGE_TYPE.ALL : RANGE_TYPE.COLUMN) : RANGE_TYPE.ROW,
    endRow:column ? (sheet.rowCount ?? limit.row)-1 : input.endRow,
    endColumn:row ? (sheet.columnCount ?? limit.col)-1 : input.endColumn,
  };
}

export function packageRuleRange(input:IRange):IRange {
  const axis=input.rangeType;
  const row=axis===RANGE_TYPE.ROW || axis===RANGE_TYPE.ALL;
  const column=axis===RANGE_TYPE.COLUMN || axis===RANGE_TYPE.ALL;
  if(!row && !column)return input;
  return {
    ...input,
    ...(column ? {startRow:0,endRow:limit.row-1} : {}),
    ...(row ? {startColumn:0,endColumn:limit.col-1} : {}),
  };
}


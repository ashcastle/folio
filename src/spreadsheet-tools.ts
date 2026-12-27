import type { IWorkbookData, ICellData } from '@univerjs/core';
import type { ToolCall } from './ai-tool-types';

const MAX_ROWS=100000, MAX_COLUMNS=1024, MAX_CELLS=10000;
function fail(message:string):never {throw new Error(message);}
const integer=(value:unknown,min:number,max:number,label:string)=>typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max?value:fail(`${label}: ${min}~${max} 사이 정수가 필요합니다.`);
const text=(value:unknown,max:number,label:string)=>typeof value==='string'&&value.length<=max?value:fail(`${label}이 올바르지 않습니다.`);
function sheetName(value:unknown){const name=text(value,31,'시트 이름').trim();if(!name||/[\\/?*\[\]:]/.test(name))fail('시트 이름이 올바르지 않습니다.');return name;}
export function spreadsheetCell(value:unknown){const match=/^([A-Z]{1,3})([1-9]\d*)$/i.exec(text(value,16,'셀 주소'));if(!match)return fail('A1 형식의 셀 주소가 필요합니다.');let col=0;for(const char of match[1].toUpperCase())col=col*26+char.charCodeAt(0)-64;return{row:integer(Number(match[2]),1,MAX_ROWS,'행'),column:integer(col,1,MAX_COLUMNS,'열')};}
function range(value:unknown){const parts=text(value,34,'셀 범위').split(':');if(parts.length>2)fail('셀 범위가 올바르지 않습니다.');const start=spreadsheetCell(parts[0]),end=spreadsheetCell(parts[1]??parts[0]);if(start.row>end.row||start.column>end.column)fail('셀 범위의 시작과 끝이 뒤바뀌었습니다.');if((end.row-start.row+1)*(end.column-start.column+1)>MAX_CELLS)fail('한 번에 10,000셀까지 수정할 수 있습니다.');return{start,end};}
const fields:Record<string,string[]>={create_sheet:['name','rows','columns'],rename_sheet:['sheet','name'],set_cells:['sheet','startCell','values'],format_cells:['sheet','range','bold','italic','fontSize','color','background','alignment','numberFormat'],insert_rows:['sheet','start','count'],delete_rows:['sheet','start','count'],insert_columns:['sheet','start','count'],delete_columns:['sheet','start','count'],merge_cells:['sheet','range'],unmerge_cells:['sheet','range'],set_column_width:['sheet','start','count','width'],set_row_height:['sheet','start','count','height'],freeze_panes:['sheet','rows','columns']};

/** Validate the complete batch before the engine mutates any cell. */
export function validateSpreadsheetTools(workbook:IWorkbookData,calls:ToolCall[]):{calls:ToolCall[];changes:string[]}{
  if(!Array.isArray(calls)||!calls.length||calls.length>40)fail('AI 작업은 1~40개여야 합니다.');
  const sheets=new Map(Object.entries(workbook.sheets).map(([id,sheet])=>[(sheet.name??id).toLocaleLowerCase(),{rows:sheet.rowCount??1000,columns:sheet.columnCount??26}]));
  const changes:string[]=[];let written=0;
  for(const call of calls){
    if(!call||!Object.hasOwn(fields,call.name)||!call.arguments||Array.isArray(call.arguments)||typeof call.arguments!=='object')fail('허용하지 않은 스프레드시트 도구입니다.');
    const a=call.arguments;
    for(const key of Object.keys(a))if(!fields[call.name].includes(key))fail(`허용하지 않은 인자: ${key}`);
    if(call.name==='create_sheet'){
      const name=sheetName(a.name),rows=integer(a.rows,1,MAX_ROWS,'행 수'),columns=integer(a.columns,1,MAX_COLUMNS,'열 수');
      if(sheets.has(name.toLocaleLowerCase())||sheets.size>=100)fail('시트 이름이 중복되거나 시트 수가 너무 많습니다.');
      sheets.set(name.toLocaleLowerCase(),{rows,columns});changes.push(`시트 “${name}” 추가 (${rows}행 × ${columns}열)`);continue;
    }
    const name=sheetName(a.sheet),key=name.toLocaleLowerCase(),sheet=sheets.get(key);if(!sheet)fail(`시트를 찾을 수 없습니다: ${name}`);
    if(call.name==='rename_sheet'){
      const next=sheetName(a.name);if(next.toLocaleLowerCase()!==key&&sheets.has(next.toLocaleLowerCase()))fail('이미 있는 시트 이름입니다.');
      sheets.delete(key);sheets.set(next.toLocaleLowerCase(),sheet);changes.push(`시트 “${name}” → “${next}”`);continue;
    }
    if(call.name==='set_cells'){
      const start=spreadsheetCell(a.startCell),values=a.values;
      if(!Array.isArray(values)||!values.length||values.length>MAX_CELLS)fail('셀 값은 비어 있지 않은 2차원 배열이어야 합니다.');
      let cols=0;for(const row of values){if(!Array.isArray(row)||!row.length||cols&&row.length!==cols)fail('셀 값의 각 행은 같은 열 수여야 합니다.');cols=row.length;for(const cell of row){if(cell!==null&&!['string','number','boolean'].includes(typeof cell))fail('셀 값은 문자·숫자·참/거짓이어야 합니다.');if(typeof cell==='number'&&!Number.isFinite(cell))fail('유한한 숫자를 입력하세요.');if(typeof cell==='string'){if(cell.length>8000)fail('셀 텍스트가 너무 깁니다.');if(cell.startsWith('=')&&/(?:[|]|https?:|file:|\\\\|\[[^\]]+\]|WEBSERVICE\s*\(|HYPERLINK\s*\()/i.test(cell))fail('외부 파일·네트워크 수식은 AI로 넣을 수 없습니다.');}}}
      written+=values.length*cols;if(written>MAX_CELLS)fail('한 변경안은 10,000셀까지 입력할 수 있습니다.');
      if(start.row+values.length-1>sheet.rows||start.column+cols-1>sheet.columns)fail('시트 범위를 벗어났습니다. 행·열을 먼저 추가하세요.');
      const preview=values.slice(0,3).map(row=>row.slice(0,5).map((value:unknown)=>String(value??'(비움)').slice(0,70)).join(' | ')).join(' / ');changes.push(`${name}!${a.startCell}부터 ${values.length}행 × ${cols}열 입력: ${preview}${values.length>3||cols>5?' …':''}`);continue;
    }
    if(['format_cells','merge_cells','unmerge_cells'].includes(call.name)){
      const area=range(a.range);if(area.end.row>sheet.rows||area.end.column>sheet.columns)fail('시트 범위를 벗어났습니다.');
      if(call.name==='format_cells'){
        if(!Object.keys(a).some(key=>!['sheet','range'].includes(key)))fail('바꿀 서식을 지정하세요.');
        for(const key of ['bold','italic'])if(a[key]!==undefined&&typeof a[key]!=='boolean')fail('글자 서식 값이 올바르지 않습니다.');
        if(a.fontSize!==undefined)integer(a.fontSize,6,96,'글자 크기');
        for(const key of ['color','background'])if(a[key]!==undefined&&(typeof a[key]!=='string'||!/^#[\da-f]{6}$/i.test(a[key])))fail('색상은 #RRGGBB 형식이어야 합니다.');
        if(a.alignment!==undefined&&!['left','center','right'].includes(String(a.alignment)))fail('정렬 값이 올바르지 않습니다.');
        if(a.numberFormat!==undefined)text(a.numberFormat,100,'표시 형식');
      }
      changes.push(`${name}!${a.range} ${call.name==='format_cells'?'서식 변경':call.name==='merge_cells'?'병합':'병합 해제'}`);continue;
    }
    if(call.name==='freeze_panes'){
      integer(a.rows,0,sheet.rows-1,'고정 행');integer(a.columns,0,sheet.columns-1,'고정 열');changes.push(`${name}: 위 ${a.rows}행 · 왼쪽 ${a.columns}열 고정`);continue;
    }
    const rowAction=/rows|row_height/.test(call.name),size=rowAction?sheet.rows:sheet.columns;
    const start=integer(a.start,1,size+(/insert/.test(call.name)?1:0),'시작 위치'),count=integer(a.count,1,1000,'개수');
    if(!call.name.startsWith('insert')&&start+count-1>size)fail('시트 범위를 벗어났습니다.');
    if(call.name.startsWith('insert')){const next=size+count;if(next>(rowAction?MAX_ROWS:MAX_COLUMNS))fail('지원하는 시트 크기를 초과합니다.');if(rowAction)sheet.rows=next;else sheet.columns=next;}
    if(call.name.startsWith('delete')){if(count>=size)fail('시트에는 최소 한 행과 한 열이 필요합니다.');if(rowAction)sheet.rows-=count;else sheet.columns-=count;}
    if(call.name==='set_column_width')integer(a.width,20,1000,'열 너비');
    if(call.name==='set_row_height')integer(a.height,12,500,'행 높이');
    changes.push(`${name}: ${start}번째부터 ${count}${rowAction?'행':'열'} ${call.name.startsWith('insert')?'추가':call.name.startsWith('delete')?'삭제':'크기 변경'}`);
  }
  return{calls:structuredClone(calls),changes};
}
export function readSpreadsheet(workbook:IWorkbookData){
  let remaining=5000;
  return{kind:'spreadsheet',name:workbook.name,sheets:workbook.sheetOrder.map(id=>{const sheet=workbook.sheets[id],cells:Array<{row:number;column:number;value:unknown;formula?:string}>=[];let truncated=false;
    for(const [row,columns] of Object.entries(sheet.cellData??{}))for(const [column,cell] of Object.entries(columns as Record<string,ICellData>)){if(!cell)continue;if(remaining--<=0){truncated=true;continue;}cells.push({row:Number(row)+1,column:Number(column)+1,value:typeof cell.v==='string'?cell.v.slice(0,1000):cell.v,formula:cell.f??undefined});}
    return{name:sheet.name,rows:sheet.rowCount,columns:sheet.columnCount,cells,truncated};})};
}

import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { Univer,LocaleType,IUndoRedoService,CommandType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { FWorksheet } from '@univerjs/sheets/facade';
import type {} from '@univerjs/sheets-ui/facade';
import { focusSpreadsheetAiChange,forwardSpreadsheetShortcut } from './ai-review';
import type { ToolCall } from '../../src/ai-tool-types';

let univer:Univer,api:FUniver,history:IUndoRedoService;
beforeEach(()=>{
  univer=new Univer({locale:LocaleType.KO_KR});univer.registerPlugin(UniverSheetsPlugin);
  api=FUniver.newAPI(univer);history=univer.__getInjector().get(IUndoRedoService);
  // The headless test keeps real models and selection services. The browser's
  // renderer scroll call is observed without requiring a GPU/canvas surface.
  Object.defineProperty(FWorksheet.prototype,'scrollToCell',{value:vi.fn(function(this:FWorksheet){return this;}),configurable:true});
});
afterEach(()=>{univer.dispose();document.body.replaceChildren();vi.restoreAllMocks();});
const data=()=>({id:'review',name:'검토',sheetOrder:['one','two'],sheets:{one:{id:'one',name:'첫 시트',rowCount:100,columnCount:20,cellData:{0:{0:{v:'원본'}}}},two:{id:'two',name:'둘째',rowCount:50,columnCount:10,cellData:{4:{2:{v:'기존 셀'}}}}}});

describe('spreadsheet read-only AI target navigation',()=>{
  it.each<[ToolCall,string,number,number]>([
    [{name:'set_cells',arguments:{sheet:'둘째',startCell:'C5',values:[['수정',10],['둘',20]]}},'C5:D6',4,2],
    [{name:'format_cells',arguments:{sheet:'둘째',range:'B3:E7',bold:true}},'B3:E7',2,1],
    [{name:'delete_rows',arguments:{sheet:'둘째',start:9,count:3}},'A9:J11',8,0],
    [{name:'set_column_width',arguments:{sheet:'둘째',start:3,count:2,width:120}},'C1:D50',0,2],
    [{name:'insert_rows',arguments:{sheet:'둘째',start:51,count:4}},'A50:J50',49,0],
    [{name:'freeze_panes',arguments:{sheet:'둘째',rows:2,columns:3}},'A1:C2',0,0],
    [{name:'rename_sheet',arguments:{sheet:'둘째',name:'새 이름'}},'A1',0,0],
  ])('%s selects the target without cell changes or history', (call,notation,row,column)=>{
    const book=api.createWorkbook(data()),before=book.save(),undo=history.getUndoRedoStatus(book.getId()),mutations:string[]=[];
    api.addEvent(api.Event.CommandExecuted,event=>{if(event.type===CommandType.MUTATION)mutations.push(event.id);});
    focusSpreadsheetAiChange(book,call);
    expect(book.getActiveSheet().getSheetName()).toBe('둘째');
    expect(book.getActiveSheet().getActiveRange()!.getA1Notation()).toBe(notation);
    expect(FWorksheet.prototype.scrollToCell).toHaveBeenCalledWith(row,column,0);
    expect(book.save().sheets).toEqual(before.sheets);expect(history.getUndoRedoStatus(book.getId())).toEqual(undo);expect(mutations).toEqual([]);
  });
  it('proposed sheets do not create a sheet or alter the current selection',()=>{
    const book=api.createWorkbook(data());book.getActiveSheet().setActiveSelection(book.getActiveSheet().getRange('D8'));
    const before=book.save(),undo=history.getUndoRedoStatus(book.getId());
    focusSpreadsheetAiChange(book,{name:'create_sheet',arguments:{name:'새 시트',rows:100,columns:20}});
    focusSpreadsheetAiChange(book,{name:'set_cells',arguments:{sheet:'새 시트',startCell:'A1',values:[['추가']]}});
    expect(book.save()).toEqual(before);expect(book.getActiveSheet().getActiveRange()!.getA1Notation()).toBe('D8');
    expect(history.getUndoRedoStatus(book.getId())).toEqual(undo);expect(FWorksheet.prototype.scrollToCell).not.toHaveBeenCalled();
  });
});

it('forwards Cmd/Ctrl Enter while leaving IME and dialog keys intact',()=>{
  const emit=vi.fn(),key=(options:KeyboardEventInit={},composing=false)=>{const event=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',metaKey:true,cancelable:true,...options});forwardSpreadsheetShortcut(event,emit,composing,true);return event;};
  const normal=new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,cancelable:true});forwardSpreadsheetShortcut(normal,emit);expect(normal.defaultPrevented).toBe(false);expect(emit).not.toHaveBeenCalled();
  expect(key().defaultPrevented).toBe(true);expect(key({metaKey:false,ctrlKey:true}).defaultPrevented).toBe(true);expect(emit.mock.calls).toEqual([['aiApply'],['aiApply']]);emit.mockClear();
  expect(key({isComposing:true}).defaultPrevented).toBe(false);expect(key({},true).defaultPrevented).toBe(false);
  document.body.innerHTML='<section role="dialog" aria-modal="true"></section>';expect(key().defaultPrevented).toBe(false);expect(emit).not.toHaveBeenCalled();
  document.body.replaceChildren();expect(key({key:'s',code:'KeyS'}).defaultPrevented).toBe(true);expect(emit).toHaveBeenLastCalledWith('save');
});

it('forwards close once from a Korean or English keyboard, without closing a dialog or IME',()=>{
  const emit=vi.fn();
  const send=(options:KeyboardEventInit={})=>{
    const event=new KeyboardEvent('keydown',{metaKey:true,key:'ㅈ',code:'KeyW',cancelable:true,...options});
    forwardSpreadsheetShortcut(event,emit);
    return event.defaultPrevented;
  };
  expect(send({shiftKey:true})).toBe(false);
  expect(send({isComposing:true})).toBe(false);
  const modal=document.createElement('dialog');modal.open=true;document.body.append(modal);
  try{expect(send()).toBe(false);}finally{modal.remove();}
  expect(send()).toBe(true);expect(send({repeat:true})).toBe(true);
  expect(send({key:'w',metaKey:false,ctrlKey:true})).toBe(true);
  expect(send({key:'ㄴ',code:'KeyS'})).toBe(true);
  expect(emit.mock.calls).toEqual([['home'],['home'],['save']]);
});

it('파일 단축키의 Shift를 보존하고 길게 누른 키와 조합 중 입력을 넘기지 않는다',()=>{
  const emit=vi.fn();
  const send=(key:string,code:string,options:KeyboardEventInit={})=>{
    const e=new KeyboardEvent('keydown',{key,code,metaKey:true,shiftKey:true,cancelable:true,bubbles:true,...options});
    forwardSpreadsheetShortcut(e,emit);
    return e.defaultPrevented;
  };
  expect(send('ㅔ','KeyP')).toBe(true);
  expect(send('P','KeyP',{repeat:true})).toBe(true);
  expect(send('ㅐ','KeyO',{metaKey:false,ctrlKey:true})).toBe(true);
  expect(send('ㄴ','KeyS')).toBe(true);
  expect(send('p','KeyP',{shiftKey:false})).toBe(true);
  expect(send('N','KeyN')).toBe(false);
  expect(send('ㅔ','KeyP',{isComposing:true})).toBe(false);
  expect(send(')','Digit0')).toBe(false);
  expect(emit.mock.calls.map(([value])=>value)).toEqual(['studio','recent','saveAs','print']);
});

it('only the desktop document host opts into Ctrl+Q and receives one close request',()=>{
  const emit=vi.fn();
  const previous=location.href;
  const send=(extra: KeyboardEventInit={},composing=false)=>{
    const event=new KeyboardEvent('keydown',{ctrlKey:true,code:'KeyQ',key:'ㅂ',cancelable:true,...extra});
    forwardSpreadsheetShortcut(event,emit,composing);
    return event.defaultPrevented;
  };
  try{
    expect(send()).toBe(false);
    window.history.replaceState(null,'','?ctrl-quit');
    expect(send({key:'a'})).toBe(false);
    expect(send({metaKey:true})).toBe(false);
    expect(send({altKey:true})).toBe(false);
    expect(send({shiftKey:true})).toBe(false);
    expect(send({isComposing:true})).toBe(false);
    expect(send({},true)).toBe(false);
    const dialog=document.createElement('dialog');
    dialog.open=true;
    document.body.append(dialog);
    try{ expect(send()).toBe(false); }finally{ dialog.remove(); }
    expect(send()).toBe(true);
    expect(send({repeat:true})).toBe(true);
    expect(send({key:'q',code:'KeyA'})).toBe(true);
    expect(emit.mock.calls).toEqual([['close'],['close']]);
  }finally{ window.history.replaceState(null,'',previous); }
});

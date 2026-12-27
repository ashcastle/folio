// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onContextMenu } from './studio/src/engine/input-handler-mouse';
import { installOfficerTableToolbar, officerTableCommands } from './studio/src/officer-table-toolbar';
import { CommandRegistry } from './studio/src/command/registry';
import { CommandDispatcher } from './studio/src/command/dispatcher';
import { EventBus } from './studio/src/core/event-bus';

beforeEach(() => { document.body.innerHTML = '<div id="style-bar"></div><div id="scroll-content"></div>'; });
function rightClick(range: any = null, point: any = null, sameCell = false) {
  const hit = { sectionIndex: 0, parentParaIndex: 0, controlIndex: 0, cellIndex: 3 };
  const cursor = { isInPictureObjectSelection:()=>false, isInTableObjectSelection:()=>false, isInHeaderFooter:()=>false,
    getSelectedCellRange:()=>range, getExcludedCells:()=>new Set(), getPosition:()=>({...hit,cellIndex:sameCell?3:0}),
    exitCellSelectionMode:vi.fn(),clearSelection:vi.fn(),moveToHit:vi.fn(),resetPreferredX:vi.fn() };
  const self:any = { active:true,contextMenu:{show:vi.fn()},cursor,viewportManager:{getZoom:()=>1},container:document.body,
    virtualScroll:{getPageAtPoint:()=>0,getPageOffset:()=>0,getPageWidth:()=>800,getPageLeftResolved:()=>0},
    wasm:{hitTest:()=>hit,getFieldInfoAt:()=>({inField:false})}, hitTestCellRowCol:()=>point,
    cellSelectionRenderer:{clear:vi.fn()},selectionRenderer:{clear:vi.fn()},updateCaret:vi.fn(),emitCursorFormatState:vi.fn(),eventBus:new EventBus(),
    getTableContextMenuItems:()=>[{type:'command',commandId:'table:delete-row'}],getDefaultContextMenuItems:()=>[] };
  onContextMenu.call(self,new MouseEvent('contextmenu',{clientX:10,clientY:10}));
  return {self,cursor,hit};
}
describe('HWP table context target',()=>{
  it('retargets a different cell before opening row commands',()=>{const {cursor,hit}=rightClick();expect(cursor.moveToHit).toHaveBeenCalledWith(hit);});
  it('preserves a multi-cell block when right-clicked inside it',()=>{const {cursor}=rightClick({startRow:0,endRow:2,startCol:0,endCol:2},{row:1,col:1});expect(cursor.moveToHit).not.toHaveBeenCalled();expect(cursor.exitCellSelectionMode).not.toHaveBeenCalled();});
  it('replaces the cell block when right-clicked outside it',()=>{const {cursor}=rightClick({startRow:0,endRow:0,startCol:0,endCol:0},{row:1,col:1});expect(cursor.moveToHit).toHaveBeenCalledOnce();});
  it('keeps text selection in the same cell',()=>{expect(rightClick(null,null,true).cursor.clearSelection).not.toHaveBeenCalled();});
});
it('contextual tools appear only for a table and preserve selection on mousedown', async()=>{
  const events=new EventBus();let inTable=false, inline=true;
  const ctx=()=>({hasDocument:true,inTable,inCellSelectionMode:false,inTableObjectSelection:false,isEditable:true,isFormMode:false});
  const operation=vi.fn((request:any)=>request.operation(services.wasm));
  const services:any={eventBus:events,getContext:ctx,getInputHandler:()=>({getSelectedTableRef:()=>null,isInTable:()=>inTable,getCursorPosition:()=>({sectionIndex:0,parentParaIndex:0,controlIndex:0}),executeOperation:operation,selectTableCells:vi.fn()}),
    wasm:{getTableDimensions:()=>({rowCount:3,colCount:2}),getTableProperties:()=>({treatAsChar:inline}),setTableProperties:(_s:number,_p:number,_c:number,props:any)=>{inline=props.treatAsChar;return{ok:true};}}};
  const registry=new CommandRegistry();registry.registerAll(officerTableCommands);
  const dispatcher=new CommandDispatcher(registry,services,events);
  const dispose=installOfficerTableToolbar(document.querySelector('#style-bar')!,services,dispatcher);
  const bar=document.querySelector<HTMLElement>('#officer-table-toolbar')!;
  expect(bar.hidden).toBe(true);inTable=true;events.emit('cursor-format-changed');await Promise.resolve();expect(bar.hidden).toBe(false);expect(bar.textContent).toContain('3행 × 2열');
  const button=bar.querySelector('button')!;const event=new MouseEvent('mousedown',{cancelable:true});button.dispatchEvent(event);expect(event.defaultPrevented).toBe(true);
  const checkbox=bar.querySelector<HTMLInputElement>('input')!;expect(checkbox.checked).toBe(true);checkbox.click();expect(inline).toBe(false);expect(operation).toHaveBeenCalledOnce();
  inTable=false;events.emit('command-state-changed');await Promise.resolve();expect(bar.hidden).toBe(true);dispose();
});

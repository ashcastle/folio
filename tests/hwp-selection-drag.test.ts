import { afterEach, describe, expect, it, vi } from 'vitest';
import { installSelectionDragLifecycle, stopReleasedSelectionDrag } from '../vendor/rhwp/studio/src/engine/selection-drag-lifecycle';
import { onMouseMove } from '../vendor/rhwp/studio/src/engine/input-handler-mouse';
import { finishPictureMoveDrag } from '../vendor/rhwp/studio/src/engine/input-handler-picture';
import { moveSelectedTable } from '../vendor/rhwp/studio/src/engine/input-handler-table';
import { MoveNestedTableCommand } from '../vendor/rhwp/studio/src/engine/command';
let dispose=()=>{};
afterEach(()=>{dispose();vi.restoreAllMocks();document.body.replaceChildren();});
function owner(doc=document) {
  const container=doc.createElement('div');doc.body.append(container);
  const self:any={container,isDragging:true,cellSelectionDragState:null,cellSelectionDragCandidate:{},dragRafId:0,hyperlinkClick:{uri:'https://example.com'},
    stopTextSelectionDrag:vi.fn(()=>{self.isDragging=false;self.cellSelectionDragCandidate=null;}),onMouseMoveBound:vi.fn(),onMouseUpBound:vi.fn(()=>{self.isDragging=false;self.cellSelectionDragState=null;}),
    updateTextSelectionDragPointer:vi.fn(),updateTextSelectionDragFromPointer:vi.fn(),cursor:{selection:{anchor:1,focus:8}}};
  return self;
}
describe('HWP selection drag lifecycle',()=>{
  it('a button-up hover cancels a pending frame without extending or clearing the selected text',()=>{
    const self=owner();self.dragRafId=requestAnimationFrame(()=>{throw Error('stale drag frame');});
    const cancel=vi.spyOn(window,'cancelAnimationFrame');
    onMouseMove.call(self,new MouseEvent('mousemove',{buttons:0,clientX:900,clientY:700}));
    expect(self.isDragging).toBe(false);expect(self.dragRafId).toBe(0);expect(cancel).toHaveBeenCalled();
    expect(self.updateTextSelectionDragPointer).not.toHaveBeenCalled();expect(self.cursor.selection).toEqual({anchor:1,focus:8});expect(self.hyperlinkClick).toBeNull();
  });
  it.each([1,3,5])('keeps a genuine left-button drag (buttons=%i)',buttons=>{
    const self=owner();self.cellSelectionDragCandidate=null;
    expect(stopReleasedSelectionDrag(self,new MouseEvent('mousemove',{buttons}))).toBe(false);
    expect(self.isDragging).toBe(true);expect(self.stopTextSelectionDrag).not.toHaveBeenCalled();
  });
  it.each([0,2,4])('ends a stale table selection without hitting a new cell (buttons=%i)',buttons=>{
    const self=owner();self.isDragging=false;self.cellSelectionDragState={lastRow:2,lastCol:3};
    onMouseMove.call(self,new MouseEvent('mousemove',{buttons,clientX:500,clientY:500}));
    expect(self.cellSelectionDragState).toBeNull();expect(self.cursor.selection).toEqual({anchor:1,focus:8});
  });
  it('captures release even when an overlay stops bubbling, and ignores right release',()=>{
    const self=owner();dispose=installSelectionDragLifecycle(self);
    self.container.addEventListener('mouseup',(e:Event)=>e.stopPropagation());
    self.container.dispatchEvent(new MouseEvent('mouseup',{button:2,bubbles:true}));expect(self.onMouseUpBound).not.toHaveBeenCalled();
    self.container.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true}));expect(self.onMouseUpBound).toHaveBeenCalledOnce();
  });
  it.each(['blur','pointercancel'])('stops selection on %s and unregisters on disposal',type=>{
    const self=owner();dispose=installSelectionDragLifecycle(self);window.dispatchEvent(new Event(type));expect(self.isDragging).toBe(false);
    dispose();self.isDragging=true;window.dispatchEvent(new Event(type));expect(self.isDragging).toBe(true);
  });
  it('handles release over the parent of an embedded editor without using parent coordinates',()=>{
    const frame=document.createElement('iframe');document.body.append(frame);const self=owner(frame.contentDocument!);
    dispose=installSelectionDragLifecycle(self);window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:900}));
    expect(self.isDragging).toBe(false);expect(self.onMouseUpBound).not.toHaveBeenCalled();expect(self.cursor.selection.focus).toBe(8);
  });
  it.each(['text','cells'])('ends %s selection on parent hover after a lost release',kind=>{
    const frame=document.createElement('iframe');document.body.append(frame);const self=owner(frame.contentDocument!);
    if (kind==='cells') { self.isDragging=false;self.cellSelectionDragState={lastRow:2,lastCol:3}; }
    self.dragRafId=requestAnimationFrame(()=>{throw Error('stale frame');});
    dispose=installSelectionDragLifecycle(self);
    window.dispatchEvent(new MouseEvent('mousemove',{buttons:1}));
    expect(self.dragRafId).toBeTruthy();
    window.dispatchEvent(new MouseEvent('mousemove',{buttons:0}));
    expect(self.dragRafId).toBe(0);expect(self.isDragging).toBe(false);
    expect(self.cellSelectionDragState).toBeNull();expect(self.cursor.selection.focus).toBe(8);
  });
  it('does not suppress ordinary hover or click-to-place drawing modes',()=>{
    const self=owner();self.isDragging=false;self.polygonDrawingMode=true;
    expect(stopReleasedSelectionDrag(self,new MouseEvent('mousemove',{buttons:0}))).toBe(false);expect(self.stopTextSelectionDrag).not.toHaveBeenCalled();
  });
});

function draggingObject(doc=document) {
  const self=owner(doc);
  self.isDragging=false;
  self.container.style.cursor='move';
  Object.assign(self, {
    setObjectProperties:vi.fn(),renderPictureObjectSelection:vi.fn(),renderTableObjectSelection:vi.fn(),
    eventBus:{emit:vi.fn()},wasm:{updateConnectorsInSection:vi.fn(),moveTableOffset:vi.fn(()=>({ppi:4,ci:3})),moveLineEndpoint:vi.fn()},
    cursor:{...self.cursor,updateSelectedTableRef:vi.fn()}, executeOperation:vi.fn(),
  });
  dispose=installSelectionDragLifecycle(self);
  self.container.dispatchEvent(new MouseEvent('mousedown',{button:0,buttons:1,clientX:40,clientY:60,bubbles:true}));
  return self;
}
const pictureRef={sec:1,ppi:2,ci:3,type:'image',cellPath:[1,0,0]};
function moved(self:any) {
  self.isPictureMoveDragging=true;
  self.pictureMoveState={ref:pictureRef,origHorzOffset:123,origVertOffset:456,totalDeltaH:750,totalDeltaV:-150};
}
describe('HWP object gestures',()=>{
  it('disconnects the parent listeners when a staged editor is discarded',()=>{
    const frame=document.createElement('iframe');document.body.append(frame);
    const self=draggingObject(frame.contentDocument!);moved(self);
    frame.contentWindow!.dispatchEvent(new Event('pagehide'));
    expect(self.isPictureMoveDragging).toBe(false);
    moved(self);
    window.dispatchEvent(new Event('blur'));
    expect(self.isPictureMoveDragging).toBe(true);
  });
  it('records a mixed multi-object move in one history entry with the original owners',()=>{
    const self=draggingObject();moved(self);
    self.pictureMoveState.multiRefs=[
      {...pictureRef,origHorzOffset:100,origVertOffset:200},
      {sec:0,ppi:0,ci:0,type:'image',headerFooter:{kind:'header',outerParaIdx:4,outerControlIdx:2},origHorzOffset:300,origVertOffset:400},
      {sec:0,ppi:3,ci:1,type:'shape',origHorzOffset:500,origVertOffset:600},
    ];
    finishPictureMoveDrag.call(self);
    expect(self.executeOperation).toHaveBeenCalledOnce();
    const {command}=self.executeOperation.mock.calls[0][0];
    const wasm={setCellPicturePropertiesByPath:vi.fn(),setHeaderFooterPictureProperties:vi.fn(),setShapeProperties:vi.fn(),setPictureProperties:vi.fn()};
    command.undo(wasm);
    expect(wasm.setCellPicturePropertiesByPath).toHaveBeenCalledWith(1,2,pictureRef.cellPath,3,{horzOffset:100,vertOffset:200});
    expect(wasm.setHeaderFooterPictureProperties).toHaveBeenCalledWith(0,4,2,0,0,{horzOffset:300,vertOffset:400});
    expect(wasm.setShapeProperties).toHaveBeenCalledWith(0,3,1,{horzOffset:500,vertOffset:600});
    command.execute(wasm);
    expect(wasm.setHeaderFooterPictureProperties).toHaveBeenLastCalledWith(0,4,2,0,0,{horzOffset:1050,vertOffset:250});
    expect(wasm.setPictureProperties).not.toHaveBeenCalled();
  });
  it.each(['hover','contextmenu','pointercancel','blur','Escape','chord','secondary up','return','new press'])('restores a nested picture on %s without recording an edit',reason=>{
    const self=draggingObject();moved(self);
    self.dragRafId=requestAnimationFrame(()=>{throw Error('stale object movement');});
    if(reason==='hover'||reason==='chord') onMouseMove.call(self,new MouseEvent('mousemove',{buttons:reason==='hover'?0:3,clientX:100,clientY:60}));
    else if(reason==='Escape') window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    else if(reason==='secondary up'||reason==='return')window.dispatchEvent(new MouseEvent('mouseup',{button:reason==='return'?0:2,clientX:41,clientY:60}));
    else if(reason==='new press')self.container.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,buttons:1}));
    else window.dispatchEvent(new Event(reason));
    expect(self.isPictureMoveDragging).toBe(false);expect(self.pictureMoveState).toBeNull();
    expect(self.setObjectProperties).toHaveBeenCalledWith(pictureRef,{horzOffset:123,vertOffset:456});
    expect(self.onMouseUpBound).not.toHaveBeenCalled();expect(self.executeOperation).not.toHaveBeenCalled();
    expect(self.eventBus.emit).not.toHaveBeenCalledWith('document-changed');
    expect(self.dragRafId).toBe(0);expect(self.container.style.cursor).toBe('');
  });
  it('restores the selected table anchor after a release in the host',()=>{
    const frame=document.createElement('iframe');document.body.append(frame);
    const self=draggingObject(frame.contentDocument!);
    self.isMoveDragging=true;self.moveDragState={tableRef:{sec:0,ppi:5,ci:2},totalDeltaH:100,totalDeltaV:-75};
    window.dispatchEvent(new MouseEvent('mouseup',{button:0}));
    expect(self.wasm.moveTableOffset).toHaveBeenCalledWith(0,5,2,-100,75);
    expect(self.cursor.updateSelectedTableRef).toHaveBeenCalledWith(0,4,3);
    expect(self.isMoveDragging).toBe(false);expect(self.moveDragState).toBeNull();
  });
  it('restores the original signed offsets inside the same parent cell on Escape',()=>{
    const self=draggingObject();
    const path=[{controlIndex:2,cellIndex:4,cellParaIndex:1},{controlIndex:0,cellIndex:0,cellParaIndex:0}];
    self.wasm.setNestedTableOffsetByPath=vi.fn();
    self.isMoveDragging=true;
    self.moveDragState={tableRef:{sec:0,ppi:5,ci:2,cellPath:path},nestedOrigin:{horzOffset:-25,vertOffset:300},totalDeltaH:100,totalDeltaV:-75};
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    expect(self.wasm.setNestedTableOffsetByPath).toHaveBeenCalledWith(0,5,path,-25,300);
    expect(self.wasm.moveTableOffset).not.toHaveBeenCalled();
    expect(self.executeOperation).not.toHaveBeenCalled();
    expect(self.eventBus.emit).not.toHaveBeenCalledWith('document-changed');
  });
  it('keeps an inline nested table attached to the text on arrow keys',()=>{
    const self=draggingObject();
    self.gridStepMm=1;
    self.cursor.getSelectedTableRef=()=>({sec:0,ppi:0,ci:2,cellPath:[{controlIndex:2},{controlIndex:0}]});
    self.wasm.getTablePlacementByPath=()=>({treatAsChar:true,horzOffset:0,vertOffset:0});
    self.wasm.setNestedTableOffsetByPath=vi.fn();
    moveSelectedTable.call(self,'ArrowRight');
    expect(self.wasm.moveTableOffset).not.toHaveBeenCalled();
    expect(self.wasm.setNestedTableOffsetByPath).not.toHaveBeenCalled();
    expect(self.executeOperation).not.toHaveBeenCalled();
  });
  it('merges only consecutive key presses on the same inner table and preserves its original owner',()=>{
    const path=[{controlIndex:2,cellIndex:4,cellParaIndex:1},{controlIndex:0,cellIndex:0,cellParaIndex:0}];
    const at=(horzOffset:number)=>({horzOffset,vertOffset:0});
    const one=new MoveNestedTableCommand(1,3,path,at(-30),at(20),true,1000);
    const two=new MoveNestedTableCommand(1,3,path,at(20),at(70),true,1100);
    const drag=new MoveNestedTableCommand(1,3,path,at(20),at(70),false,1200);
    const sibling=structuredClone(path);sibling[0].cellIndex++;
    expect(one.mergeWith(new MoveNestedTableCommand(1,3,sibling,at(20),at(70),true,1150))).toBeNull();
    expect(one.mergeWith(drag)).toBeNull();
    const combined=one.mergeWith(two)!;
    const owner=structuredClone(path);path[0].cellParaIndex++;
    const wasm={setNestedTableOffsetByPath:vi.fn()};
    expect(combined.execute(wasm as any).cellPath).toEqual(owner);
    expect(wasm.setNestedTableOffsetByPath).toHaveBeenLastCalledWith(1,3,owner,70,0);
    expect(combined.undo(wasm as any).cellPath).toEqual(owner);
    expect(wasm.setNestedTableOffsetByPath).toHaveBeenLastCalledWith(1,3,owner,-30,0);
  });
  it('restores a line endpoint and rotation after interruption',()=>{
    const self=draggingObject();
    self.isLineEndpointDragging=true;self.lineEndpointState={ref:pictureRef,orig:{sx:1,sy:2,ex:30,ey:40},previewed:true};
    window.dispatchEvent(new Event('blur'));
    expect(self.wasm.moveLineEndpoint).toHaveBeenCalledWith(1,2,3,1,2,30,40);
    expect(self.lineEndpointState).toBeNull();
    self.isPictureRotateDragging=true;self.pictureRotateState={ref:pictureRef,origAngle:42,previewed:true};
    window.dispatchEvent(new Event('pointercancel'));
    expect(self.setObjectProperties).toHaveBeenCalledWith(pictureRef,{rotationAngle:42});
    expect(self.isPictureRotateDragging).toBe(false);
  });
  it('discards brief trackpad movement before a table resize',()=>{
    const self=draggingObject();
    self.isResizeDragging=true;self.cleanupResizeDrag=vi.fn(()=>{self.isResizeDragging=false;});
    onMouseMove.call(self,new MouseEvent('mousemove',{buttons:1,clientX:41,clientY:60}));
    window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:41,clientY:60}));
    expect(self.cleanupResizeDrag).toHaveBeenCalledOnce();expect(self.onMouseUpBound).not.toHaveBeenCalled();
  });
  it('retains normal table click and click-to-place behavior',()=>{
    const self=draggingObject();
    self.isMoveDragging=true;self.moveDragState={pendingEnterCellHit:{},totalDeltaH:0,totalDeltaV:0};
    window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:41,clientY:60}));
    expect(self.onMouseUpBound).toHaveBeenCalledOnce();
    self.isMoveDragging=false;self.imagePlacementDrag={isDragging:false};
    window.dispatchEvent(new MouseEvent('mouseup',{button:0,clientX:41,clientY:60}));
    expect(self.onMouseUpBound).toHaveBeenCalledTimes(2);
    self.imagePlacementDrag=null;
  });
});

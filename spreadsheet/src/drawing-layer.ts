import type { IRender, Spreadsheet } from '@univerjs/engine-render';
import type { FWorkbook } from '@univerjs/sheets/facade';
import { anchorBox, drawingData, moveBox, projectedAnchor, renderSizes, resizeBox, type Box, type Drawing, type GridSizes, type Sources } from './drawing-model';
import { cancelOnHostBlur, commitsSheetDrag, hasSheetDragDistance, isHeldSheetPointer, isPrimarySheetPress } from './header-gesture';
import { chartSvg,pictureHtml } from './drawing-render';
import { projectedChart } from './drawing-data';
import { liveSources } from './drawing-commands';

type Live={book:FWorkbook;render:IRender};
type Hooks={
  live:()=>Live|undefined; selected:()=>string|undefined; cutting:()=>string|undefined;
  select:(id:string)=>void; commit:(id:string,box:Box)=>void;
  edit:(id:string)=>void; context:(id:string,x:number,y:number)=>void;
  beforePointer:(id:string)=>boolean;
};
type Drag={down:PointerEvent;capture:HTMLElement;id:string;edge:string;box:Box;locked:boolean;scale:number;grid:GridSizes;preview?:Box;events:AbortController};
type View={element:HTMLElement;content:HTMLElement;drawing?:Drawing;version:number};
type Pane={element:HTMLElement;items:Map<string,View>};
const edges=['nw','n','ne','e','se','s','sw','w'];
const px=(v:number)=>v+'px';
function place(el:HTMLElement,box:Box){
  const {x,y,w,h}=box,style=el.style;
  style.left=px(x);style.top=px(y);style.width=px(w);style.height=px(h);
}
export function gridFor(render:IRender):GridSizes|undefined{
  const s=(render.mainComponent as Spreadsheet|null)?.getSkeleton();
  if(!s?.columnWidthAccumulation.length||!s.rowHeightAccumulation.length)return;
  return {x:renderSizes(s.columnWidthAccumulation,64),y:renderSizes(s.rowHeightAccumulation,20)};
}
// Convert a client position through the pane actually under the cursor.
// Frozen header rows and columns scroll on only one axis.
export function drawingPoint(render:IRender,event:DragEvent){
  const skeleton=(render.mainComponent as Spreadsheet|null)?.getSkeleton();
  if(!skeleton)return;
  const canvas=render.engine.getCanvas().getCanvasEle(),bounds=canvas.getBoundingClientRect();
  const x=event.clientX-bounds.left,y=event.clientY-bounds.top;
  if(x<0||y<0||x>=bounds.width-16||y>=bounds.height-16)return;
  for(const vp of render.scene.getViewports()){
    if(!vp.isActive||!vp.viewportKey.startsWith('viewMain'))continue;
    if(x<vp.left||y<vp.top||x>=vp.left+(vp.width??bounds.width)||y>=vp.top+(vp.height??bounds.height))continue;
    return {x:Math.max(0,x/render.scene.scaleX+vp.viewportScrollX-skeleton.rowHeaderWidth),
      y:Math.max(0,y/render.scene.scaleY+vp.viewportScrollY-skeleton.columnHeaderHeight)};
  }
}
function view(item:Drawing):View{
  const element=document.createElement('div'),content=document.createElement('div');
  element.className='od-object';element.dataset.objectId=item.id;element.dataset.kind=item.kind;
  element.setAttribute('role','button');element.tabIndex=-1;
  content.className='od-content';element.appendChild(content);
  for(const edge of edges){
    const handle=document.createElement('i');
    handle.className='od-grip';handle.dataset.edge=edge;handle.setAttribute('aria-hidden','true');
    element.appendChild(handle);
  }
  return {element,content,version:-1};
}

// Each frozen pane has its own clip and scroll transform, but all fragments
// refer to the same drawing. The grid and its scrollbars stay native targets.
export class DrawingLayer {
  readonly root=document.createElement('div');
  private render?:IRender;
  private panes=new Map<string,Pane>();
  private drag?:Drag;
  private subscription?:{unsubscribe():void};
  private version=0;
  private painting=false;
  constructor(private hooks:Hooks) {
    const root=this.root;
    root.className='od-layer';
    root.addEventListener('pointerdown',this.down);
    root.addEventListener('mousedown',e=>{e.preventDefault();e.stopPropagation();});
    root.addEventListener('dragstart',e=>e.preventDefault());
    root.addEventListener('selectstart',e=>e.preventDefault());
    root.addEventListener('click',e=>{
      e.preventDefault();e.stopPropagation();
      const id=this.target(e)?.dataset.objectId;
      if(id&&e.detail===0)this.hooks.select(id);
    });
    root.addEventListener('dblclick',e=>{
      e.preventDefault();e.stopPropagation();
      const id=this.target(e)?.dataset.objectId;
      if(id&&!e.ctrlKey&&e.button===0)this.hooks.edit(id);
    });
    root.addEventListener('contextmenu',e=>{
      e.preventDefault();e.stopPropagation();
      this.cancel();
      const id=this.target(e)?.dataset.objectId;
      if(id)this.hooks.context(id,e.clientX,e.clientY);
    });
    root.addEventListener('wheel',e=>{
      const canvas=this.render?.engine.getCanvas().getCanvasEle();
      if(!canvas)return;
      e.preventDefault();e.stopPropagation();
      canvas.dispatchEvent(new WheelEvent('wheel',{clientX:e.clientX,clientY:e.clientY,deltaX:e.deltaX,deltaY:e.deltaY,
        deltaZ:e.deltaZ,deltaMode:e.deltaMode,shiftKey:e.shiftKey,ctrlKey:e.ctrlKey,metaKey:e.metaKey,altKey:e.altKey,
        cancelable:true,bubbles:true}));
    },{passive:false});
  }
  private target(e:Event){return (e.target as Element).closest<HTMLElement>('.od-object');}
  private down=(e:PointerEvent)=>{
    const el=this.target(e),id=el?.dataset.objectId;
    const live=this.hooks.live();
    if(!id||!el||!live)return;
    e.stopPropagation();e.preventDefault();this.cancel();
    if(!this.hooks.beforePointer(id))return;
    const {book,render}=live,grid=gridFor(render),{items,edits}=drawingData(book.getCustomMetadata());
    const item=items.find(i=>i.id===id);
    if(!item||!grid)return;
    this.hooks.select(id);
    if(!isPrimarySheetPress(e))return;
    el.focus({preventScroll:true});
    const edge=(e.target as HTMLElement).dataset.edge??'';
    const events=new AbortController();
    this.drag={down:e,capture:el,id,edge,box:anchorBox(projectedAnchor(item,edits),grid),locked:item.locked,scale:render.scene.scaleX,grid,events};
    const opts={capture:true,signal:events.signal};
    document.addEventListener('pointermove',this.move,opts);
    document.addEventListener('pointerup',this.up,opts);
    document.addEventListener('pointerdown',this.cancel,opts);
    document.addEventListener('lostpointercapture',event=>{
      if(event.pointerId===e.pointerId&&event.target===el)this.cancel();
    },opts);
    for(const kind of ['pointercancel','contextmenu','visibilitychange'])document.addEventListener(kind,this.cancel,opts);
    window.addEventListener('blur',this.cancel,{signal:events.signal});
    window.addEventListener('pagehide',this.cancel,opts);
    try{
      if(window.parent!==window&&window.parent.document){
        cancelOnHostBlur(window.parent,document,events.signal,this.cancel);
        for(const kind of ['pointerdown','pointerup','pointercancel','contextmenu'])window.parent.addEventListener(kind,this.cancel,opts);
        window.parent.addEventListener('pointermove',evt=>{if(evt.buttons!==1)this.cancel();},opts);
        window.parent.addEventListener('keydown',evt=>{if(evt.key==='Escape')this.cancel();},opts);
      }
    }catch{/* An embedded editor can be isolated from its parent. */}
    try{el.setPointerCapture(e.pointerId);}catch{/* Document listeners cover synthetic or interrupted input. */}
  };
  private nextBox(d:Drag,e:PointerEvent){
    const dx=(e.clientX-d.down.clientX)/d.scale,dy=(e.clientY-d.down.clientY)/d.scale;
    return d.edge?resizeBox(d.box,d.edge,dx,dy,d.locked!==e.shiftKey):
      moveBox(d.box,e.shiftKey&&Math.abs(dy)>Math.abs(dx)?0:dx,e.shiftKey&&Math.abs(dx)>=Math.abs(dy)?0:dy,d.grid);
  }
  private move=(e:PointerEvent)=>{
    const d=this.drag;if(!d)return;
    if(!isHeldSheetPointer(d.down,e)||e.ctrlKey)return this.cancel();
    e.preventDefault();e.stopImmediatePropagation();
    d.preview=hasSheetDragDistance(d.down,e)?this.nextBox(d,e):undefined;
    this.paint();
  };
  private up=(e:PointerEvent)=>{
    const d=this.drag;
    if(!d)return;
    const ok=d.preview&&commitsSheetDrag(d.down,e)&&!e.ctrlKey&&hasSheetDragDistance(d.down,e);
    this.cancel();
    if(ok){
      e.preventDefault();e.stopImmediatePropagation();
      const box=this.nextBox(d,e);
      if(box.x!==d.box.x||box.y!==d.box.y||box.w!==d.box.w||box.h!==d.box.h)this.hooks.commit(d.id,box);
    }
  };
  cancel=()=>{
    const d=this.drag;
    if(!d)return false;
    this.drag=undefined;d.events.abort();
    const element=d.capture;
    if(element.hasPointerCapture?.(d.down.pointerId))element.releasePointerCapture(d.down.pointerId);
    if(d.preview)this.paint();
    return true;
  };
  detach(){
    this.cancel();this.subscription?.unsubscribe();this.subscription=undefined;
    this.render=undefined;this.root.remove();this.root.replaceChildren();this.panes.clear();
  }
  refresh(invalidate=true){
    const live=this.hooks.live();
    if(!live){this.detach();return;}
    const {render,book}=live,canvas=render.engine.getCanvas().getCanvasEle();
    if(!drawingData(book.getCustomMetadata()).items.length){if(this.render)this.detach();return;}
    if(this.render!==render||this.root.parentElement!==canvas.parentElement){
      this.detach();
      if(!canvas.parentElement)return;
      canvas.parentElement.appendChild(this.root);
      this.render=render;
      this.subscription=render.scene.afterRender$.subscribe(()=>this.paint());
    }
    if(invalidate)this.version++;
    this.paint();
  }
  private paint(){
    if(this.painting||!this.render||this.render.isDisposed())return;
    const live=this.hooks.live();
    if(live?.render!==this.render)return;
    this.painting=true;
    try{this.paintGrid(live);}finally{this.painting=false;}
  }
  private paintGrid({book,render}:Live) {
    const scene=render.scene,canvas=render.engine.getCanvas().getCanvasEle();
    const skeleton=(render.mainComponent as Spreadsheet|null)?.getSkeleton(),grid=gridFor(render);
    if(!skeleton||!grid)return;
    const {items,edits}=drawingData(book.getCustomMetadata()),sheetId=book.getActiveSheet()?.getSheetId();
    const visible=items.filter(item=>!item.deleted&&item.sheetId===sheetId);
    const selected=this.hooks.selected(),zoom=scene.scaleX;
    const boxes=visible.map(item=>(this.drag?.id===item.id&&this.drag.preview)||anchorBox(projectedAnchor(item,edits),grid));
    const paneKeys=new Set<string>();
    const cw=canvas.clientWidth-16,ch=canvas.clientHeight-16;
    let sources:Sources|undefined;
    const markup=new Map<string,string>();
    for(const vp of scene.getViewports()){
      const key=vp.viewportKey;
      if(!vp.isActive||!key.startsWith('viewMain'))continue;
      const x=vp.left,y=vp.top,w=Math.min(vp.width??cw,cw-x),h=Math.min(vp.height??ch,ch-y);
      if(w<=0||h<=0)continue;
      let pane=this.panes.get(key);
      if(!pane){
        const element=document.createElement('div');
        element.className='od-pane';element.dataset.pane=key;
        pane={element,items:new Map()};this.panes.set(key,pane);this.root.appendChild(element);
      }
      paneKeys.add(key);place(pane.element,{x,y,w,h});
      const seen=new Set<string>();
      const dx=(skeleton.rowHeaderWidth-vp.viewportScrollX)*zoom-x;
      const dy=(skeleton.columnHeaderHeight-vp.viewportScrollY)*zoom-y;
      for(const [i,item] of visible.entries()){
        const box=boxes[i],left=box.x*zoom+dx,top=box.y*zoom+dy,width=box.w*zoom,height=box.h*zoom;
        const pad=item.id===selected?10:0;
        if((left>=w+pad||top>=h+pad||left+width<=-pad||top+height<=-pad||width<=0||height<=0)&&this.drag?.id!==item.id)continue;
        let node=pane.items.get(item.id);
        if(!node){node=view(item);pane.items.set(item.id,node);pane.element.appendChild(node.element);}
        seen.add(item.id);
        const el=node.element;
        place(el,{x:left,y:top,w:width,h:height});
        el.style.zIndex=String(i+1);
        el.setAttribute('aria-pressed',String(selected===item.id));
        el.classList.toggle('od-selected',selected===item.id);
        el.classList.toggle('od-cut',this.hooks.cutting()===item.id);
        el.classList.toggle('od-moving',this.drag?.id===item.id&&!!this.drag.preview);
        if(node.drawing!==item||item.kind==='chart'&&node.version!==this.version){
          if(!markup.has(item.id))markup.set(item.id,item.kind==='picture'?pictureHtml(item.picture,item.description):
            chartSvg(projectedChart(item.chart,edits),sources??=liveSources(book),box.w,box.h));
          node.content.innerHTML=markup.get(item.id)!;node.drawing=item;node.version=this.version;
          el.setAttribute('aria-label',item.name+(item.description?' · '+item.description:''));
        }
      }
      for(const [id,node] of pane.items)if(!seen.has(id)){node.element.remove();pane.items.delete(id);}
    }
    for(const [key,pane] of this.panes)if(!paneKeys.has(key)){pane.element.remove();this.panes.delete(key);}
  }
}

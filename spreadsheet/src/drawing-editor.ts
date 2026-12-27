import type { IRender } from '@univerjs/engine-render';
import type { FWorkbook } from '@univerjs/sheets/facade';
import { utils } from 'xlsx';
import { anchorBox, clamp, drawingData, locate, marked, moveBox, positioned, projectedAnchor, type Box, type Drawing } from './drawing-model';
import { chartFromRange, projectedChart, type Chart, type DataRange } from './drawing-data';
import { liveSources, localImage, newItem, objectName, suggestedRange } from './drawing-commands';
import { drawingPoint, DrawingLayer, gridFor } from './drawing-layer';
import { openDrawingDialog } from './drawing-dialog';
import { sheetLabel, type SheetLabel } from './sheet-labels';

type Dependencies={
  live:()=>{book:FWorkbook;render:IRender}|undefined;
  commit:(book:FWorkbook,items:Drawing[])=>void;
  command:(id:string)=>Promise<unknown>;
  fail:(error:unknown)=>void;
  busy:()=>boolean;
  finishCell:()=>Promise<void>;
};
const button=(action:string,label:SheetLabel)=>'<button type="button" data-object-action="'+action+'">'+sheetLabel(label)+'</button>';
type Pick={back:string;done:(data?:DataRange)=>void};
const nextTo=(a:number,size:number,max:number)=>clamp(a,0,Math.max(0,max-size));

export class DrawingEditor {
  private selected?:string;
  private layer:DrawingLayer;
  private toolbar=document.createElement('div');
  private context?:HTMLElement;
  private dialog?:()=>void;
  private pick?:Pick;
  private picker?:HTMLInputElement;
  private unit?:string;
  private sheetId?:string;
  private queued=false;
  private toolsKey='';
  private clipboard?:{item:Drawing;box:Box;cut:boolean};
  private list:HTMLSelectElement;

  constructor(private deps:Dependencies){
    this.layer=new DrawingLayer({
      live:deps.live,selected:()=>this.selected,cutting:()=>this.clipboard?.cut?this.clipboard.item.id:undefined,
      select:id=>this.select(id),
      commit:(id,box)=>this.position(id,box),
      edit:id=>{this.select(id);this.action('edit');},
      context:(id,x,y)=>this.openMenu(id,x,y),
      beforePointer:id=>{
        if(this.unavailable()||this.dialog)return false;
        if(!this.live()?.book.isCellEditing())return true;
        const book=this.unit;
        void deps.finishCell().then(()=>{if(this.unit===book)this.select(id);}).catch(deps.fail);return false;
      },
    });
    const format=document.getElementById('sheet-formatting')!;
    this.toolbar.className='od-tools';this.toolbar.hidden=true;
    this.toolbar.setAttribute('role','toolbar');this.toolbar.setAttribute('aria-label',sheetLabel('개체 편집'));
    format.after(this.toolbar);
    this.toolbar.addEventListener('mousedown',e=>{if((e.target as Element).closest('button'))e.preventDefault();});
    this.toolbar.addEventListener('click',this.click);
    this.list=document.createElement('select');
    this.list.className='od-list';this.list.hidden=true;
    this.list.setAttribute('aria-label',sheetLabel('개체 선택'));
    this.list.title=sheetLabel('이 시트의 그림과 차트');format.appendChild(this.list);
    this.list.addEventListener('change',()=>{
      const id=this.list.value;this.list.selectedIndex=0;
      if(id)void this.deps.finishCell().then(()=>this.select(id,true)).catch(deps.fail);
    });
    document.addEventListener('pointerdown',e=>{
      const target=e.target as Element;
      if(!target.closest('.od-context'))this.closeMenu();
      if(!this.selected||this.dialog||this.pick||target.closest('.od-layer,.od-tools,.od-dialog,.od-context'))return;
      this.select();
    },true);
    window.addEventListener('keydown',this.key,true);
    window.addEventListener('blur',()=>{
      this.closeMenu();
      if(!this.clipboard)return;
      try{if(!parent.document.hasFocus())this.clearClipboard();}catch{this.clearClipboard();}
    });
    window.addEventListener('paste',this.paste,true);
    window.addEventListener('dragover',e=>{
      if(e.dataTransfer?.types.includes('Files')&&(e.target as Element)?.closest?.('#sheet-app'))e.preventDefault();
    },true);
    window.addEventListener('drop',this.drop,true);
    for(const type of ['copy','cut'])window.addEventListener(type,()=>this.clearClipboard(),true);
    // A click in Folio's host window does not bubble into its sheet iframe.
    try{
      if(parent!==window&&parent.document){
        const closer=()=>this.closeMenu();
        parent.addEventListener('pointerdown',closer,true);
        window.addEventListener('pagehide',()=>parent.removeEventListener('pointerdown',closer,true),{once:true});
      }
    }catch{/* standalone */}
  }
  private live(){return this.deps.live();}
  private unavailable(){return this.deps.busy();}
  private current(){
    const live=this.live();if(!live)return;
    const {render,book}=live,grid=gridFor(render),sheet=book.getActiveSheet();if(!grid||!sheet)return;
    const {items,edits}=drawingData(book.getCustomMetadata()),id=sheet.getSheetId();
    const item=items.find(i=>i.sheetId===id&&i.id===this.selected&&!i.deleted);
    return {render,grid,book,sheet,id,items,edits,item};
  }
  reset(){
    this.layer.detach();this.layer.root.classList.remove('od-picking');this.closeMenu();this.dialog?.();this.dialog=undefined;this.pick=undefined;
    this.picker?.remove();this.picker=undefined;this.clipboard=undefined;
    this.selected=this.unit=this.sheetId=undefined;this.toolsKey='';
    this.toolbar.hidden=true;this.list.hidden=true;
    document.getElementById('sheet-formatting')!.hidden=false;
  }
  invalidate(){
    if(this.queued)return;
    this.queued=true;
    queueMicrotask(()=>{this.queued=false;if(!this.deps.busy())this.refresh();});
  }
  refresh(){
    const live=this.live();if(!live)return;
    const id=live.book.getId(),sheetId=live.book.getActiveSheet()?.getSheetId();
    if(!sheetId)return;
    if(id!==this.unit){
      this.reset();this.unit=id;
    }
    if(this.sheetId!==sheetId){
      this.layer.cancel();this.closeMenu();this.selected=undefined;this.sheetId=sheetId;
      if(!this.pick){this.dialog?.();this.dialog=undefined;}
    }
    const {items}=drawingData(live.book.getCustomMetadata());
    if(this.clipboard?.cut&&!items.some(i=>i.id===this.clipboard!.item.id&&!i.deleted))this.clipboard=undefined;
    if(!items.length&&!this.selected&&!this.pick&&this.list.hidden&&!this.layer.root.isConnected)return;
    if(!items.some(i=>i.id===this.selected&&!i.deleted&&i.sheetId===sheetId))this.selected=undefined;
    this.tools();this.layer.refresh();
  }
  selectionChanged(){
    if(this.pick)this.tools();
  }
  private click=(e:Event)=>{
    const button=(e.target as Element).closest<HTMLElement>('[data-object-action]');
    if(!button)return;
    e.preventDefault();e.stopPropagation();this.closeMenu();
    this.action(button.dataset.objectAction!);
  };
  private closeMenu(){this.context?.remove();this.context=undefined;}
  private openMenu(id:string,x:number,y:number){
    if(this.unavailable()||this.dialog)return;
    this.closeMenu();this.select(id);
    const item=this.current()?.item;if(!item)return;
    const menu=document.createElement('div');menu.className='od-context';menu.setAttribute('role','menu');
    menu.innerHTML=button('edit',item.kind==='picture'?'그림 편집…':'차트 편집…')+
      (item.kind==='picture'?button('replace','그림 바꾸기…'):button('data','데이터 선택…'))+
      button('copy','복사')+button('cut','잘라내기')+button('duplicate','복제')+button('front','맨 앞으로')+button('back','맨 뒤로')+button('remove','삭제');
    menu.addEventListener('click',this.click);
    document.body.appendChild(menu);
    menu.style.left=clamp(x,0,innerWidth-menu.offsetWidth-1)+'px';menu.style.top=clamp(y,0,innerHeight-menu.offsetHeight-1)+'px';
    this.context=menu;
  }
  private selectionLabel(){
    const sheet=this.live()?.book.getActiveSheet(),r=sheet?.getActiveRange()?.getRange();
    return sheet&&r?sheet.getSheetName()+'!'+utils.encode_range({s:{r:r.startRow,c:r.startColumn},e:{r:r.endRow,c:r.endColumn}}):sheetLabel('셀을 선택하세요');
  }
  private tools(){
    const live=this.live();if(!live)return;
    const local=drawingData(live.book.getCustomMetadata()).items.filter(i=>i.sheetId===live.book.getActiveSheet()?.getSheetId()&&!i.deleted);
    const item=local.find(i=>i.id===this.selected);
    const key=JSON.stringify([local.map(i=>[i.id,i.name]),item?.id,this.pick?this.selectionLabel():null]);
    if(this.toolsKey===key)return;this.toolsKey=key;
    const format=document.getElementById('sheet-formatting')!;
    this.list.replaceChildren(new Option(sheetLabel('개체 선택'),''),...local.map(i=>new Option(i.name,i.id)));
    this.list.hidden=!local.length;
    format.hidden=!!item||!!this.pick;
    const bar=this.toolbar;bar.hidden=!format.hidden;
    this.layer.root.classList.toggle('od-picking',!!this.pick);
    if(this.pick){
      bar.innerHTML='<b>'+sheetLabel('데이터 범위')+'</b><span class="od-range-value"></span>'+button('confirmRange','선택 완료')+button('cancelRange','취소');
      bar.querySelector('span')!.textContent=this.selectionLabel();return;
    }
    if(!item){bar.replaceChildren();return;}
    bar.innerHTML=button('done','닫기')+'<b></b>'+
      (item.kind==='picture'?button('edit','그림 편집…')+button('replace','그림 바꾸기…')+button('rotate','회전 ↻'):
        button('edit','차트 편집…')+button('data','데이터 선택…'))+
      '<span class="format-divider"></span>'+button('duplicate','복제')+button('front','맨 앞으로')+button('back','맨 뒤로')+button('remove','삭제');
    bar.querySelector('b')!.textContent=item.name;
    bar.scrollLeft=0;
  }
  private select(id?:string,reveal=false){
    this.selected=id;this.closeMenu();
    const state=this.current();
    if(reveal&&state?.item){
      const box=anchorBox(projectedAnchor(state.item,state.edits),state.grid);
      state.sheet.scrollToCell(locate(state.grid.y,box.y),locate(state.grid.x,box.x),0);
    }
    this.tools();this.layer.refresh(false);
    if(reveal)this.live()?.render.engine.getCanvas().getCanvasEle().focus({preventScroll:true});
  }
  private update(items:Drawing[],selected?:string){
    const state=this.current();
    if(!state||this.unavailable())return;
    this.deps.commit(state.book,items);
    this.select(selected);
  }
  private replace(item:Drawing){
    const state=this.current();if(!state||item.sheetId!==state.id)return;
    const updated=state.items.some(d=>d.id===item.id)?state.items.map(i=>i.id===item.id?item:i):[...state.items,item];
    this.update(updated,item.deleted?undefined:item.id);
  }
  private position(id:string,box:Box){
    const state=this.current();
    if(!state?.item||state.item.id!==id)return;
    this.replace(positioned(state.item,box,state.grid,state.edits.length));
  }
  private remove(item:Drawing,items:Drawing[]){
    this.update(item.origin?items.map(i=>i===item?{...i,deleted:true}:i):items.filter(i=>i!==item));
  }
  private clearClipboard(){
    const cut=this.clipboard?.cut;
    this.clipboard=undefined;
    if(cut)this.layer.refresh(false);
  }
  private copy(item:Drawing,cut:boolean){
    const state=this.current();if(!state)return;
    if(item.kind==='picture'&&!item.picture.src)throw Error('이 그림은 복제할 수 없습니다.');
    this.clipboard={item,cut,box:anchorBox(projectedAnchor(item,state.edits),state.grid)};
    this.layer.refresh(false);
  }
  private duplicate(item:Drawing,paste=false){
    const state=this.current();if(!state)return;
    const {grid,edits,items,id,sheet}=state;
    const clip=paste?this.clipboard:undefined;
    const cutting=clip?.cut&&items.find(i=>i.id===item.id&&!i.deleted);
    const box=clip?.box??anchorBox(projectedAnchor(item,edits),grid);
    const target=paste&&!this.selected?sheet.getActiveRange()?.getRange():undefined;
    const placed=target?{...box,x:grid.x.at(target.startColumn),y:grid.y.at(target.startRow)}:moveBox(box,18,18,grid);
    // A cut is committed only once a destination is chosen. Same-sheet
    // moves keep the native object's identity and all of its properties.
    if(cutting&&cutting.sheetId===id){
      this.clipboard=undefined;
      this.replace(positioned(cutting,placed,grid,edits.length));return;
    }
    const copy=positioned(cutting||item,placed,grid,edits.length);
    if(copy.kind==='chart'){
      copy.chart=projectedChart(copy.chart,edits);
      copy.template=copy.origin?.part??copy.template;
    }else if(!copy.picture.src)throw Error('복제할 수 없는 그림 형식입니다.');
    delete copy.origin;delete copy.deleted;
    if(!copy.template)delete copy.changes;
    copy.id=crypto.randomUUID();copy.sheetId=id;copy.name=objectName(items,id,item.kind);
    if(cutting){
      this.clipboard=undefined;
      const rest=cutting.origin?items.map(i=>i===cutting?{...i,deleted:true}:i):items.filter(i=>i!==cutting);
      this.update([...rest,copy],copy.id);
    }else this.replace(copy);
  }
  private action(action:string) {
    try{
      if(this.pick){
        const pick=this.pick,book=this.live()?.book;
        if(!book)return;
        const data=action==='confirmRange'?suggestedRange(book,liveSources(book)):undefined;
        if(book.getActiveSheet().getSheetId()!==pick.back)book.setActiveSheet(pick.back);
        this.pick=undefined;this.sheetId=pick.back;
        this.tools();pick.done(data);return;
      }
      if(action==='paste'&&this.clipboard){this.duplicate(this.clipboard.item,true);return;}
      const state=this.current(),item=state?.item;
      if(!state||!item||this.unavailable()||this.dialog)return;
      const {items}=state;
      switch(action){
        case 'cut':case 'copy':this.copy(item,action==='cut');break;
        case 'remove':this.remove(item,items);break;
        case 'duplicate':this.duplicate(item);break;
        case 'done':this.layer.cancel();this.select(undefined,true);break;
        case 'front':case 'back':{
          const rest=items.filter(i=>i.id!==item.id),updated=marked(item,'order');
          this.update(action==='front'?[...rest,updated]:[updated,...rest],item.id);break;
        }
        case 'rotate':if(item.kind==='picture')this.replace(marked({...item,picture:{...item.picture,angle:(item.picture.angle+90)%360}},'picture'));break;
        case 'replace':this.openImage(item.id);break;
        case 'edit':case 'data':this.edit(item,false,action==='data');break;
      }
    }catch(error){this.deps.fail(error);}
  }
  private edit(item:Drawing,insert:boolean,focusSource=false){
    const state=this.current();if(!state||this.dialog)return;
    const {grid,edits,book}=state;
    const done=()=>{
      this.dialog=undefined;this.pick=undefined;
      queueMicrotask(()=>{this.tools();this.live()?.render.engine.getCanvas().getCanvasEle().focus({preventScroll:true});});
    };
    this.dialog=openDrawingDialog({item,insert,grid,edits,sources:liveSources(book),focusSource,
      cancel:done,
      apply:updated=>{
        if(this.current()?.id!==item.sheetId)throw Error('원래 시트를 다시 선택하세요.');
        if(insert||item!==updated)this.replace(updated);
        done();
      },
      chooseRange:callback=>{
        this.pick={back:item.sheetId,done:callback};this.select();this.tools();
        const data=item.kind==='chart'&&projectedChart(item.chart,edits).data;
        if(data){
          const sheet=book.getSheetBySheetId(data.sheetId);
          if(sheet){book.setActiveSheet(sheet);sheet.setActiveRange(sheet.getRange(data.address));}
        }
        this.live()?.render.engine.getCanvas().getCanvasEle().focus({preventScroll:true});
      }});
  }
  private start(w:number,h:number,data?:DataRange):Box{
    const state=this.current();if(!state)throw Error('시트가 아직 열리지 않았습니다.');
    const {sheet,grid,render}=state;
    const r=sheet.getActiveRange()?.getRange(),vp=render.scene.getMainViewport();
    const scale=render.scene.scaleX,canvas=render.engine.getCanvas().getCanvasEle();
    const startX=vp.viewportScrollX,startY=vp.viewportScrollY;
    const right=Math.min(grid.x.at(grid.x.count),startX+(canvas.clientWidth-70)/scale);
    const bottom=Math.min(grid.y.at(grid.y.count),startY+(canvas.clientHeight-44)/scale);
    const factor=Math.min(1,(right-startX-12)/w,(bottom-startY-12)/h);
    if(factor>0){w=Math.round(w*factor);h=Math.round(h*factor);}
    let x=r?grid.x.at(r.startColumn):startX+12,y=r?grid.y.at(r.startRow):startY+12;
    if(data){
      const area=utils.decode_range(data.address);
      const end=grid.x.at(area.e.c+1)+18,below=grid.y.at(area.e.r+1)+16;
      x=Math.max(startX+12,grid.x.at(area.s.c));y=Math.max(grid.y.at(area.s.r),startY+16);
      if(end+w<=right&&end>=startX)x=end;
      else if(below+h<=bottom&&below>=startY)y=below;
      else x=startX+Math.max(12,(right-startX-w)/2);
    }
    return {x:nextTo(Math.max(startX,x),w,right),y:nextTo(Math.max(startY,y),h,bottom),w,h};
  }
  private insertChart(){
    const state=this.current();if(!state)return;
    const {book,edits,grid}=state,sources=liveSources(book),data=suggestedRange(book,sources);
    let chart:Chart;
    try{chart=chartFromRange(data,sources,edits.length);}
    catch{chart={data,at:edits.length,title:'',kind:'column',series:[],labels:false,legend:'none'};}
    const box=this.start(444,264,data);
    const item:Drawing={...newItem(book,box,grid,'chart'),kind:'chart',chart};
    this.edit(item,true,!chart.series.length);
  }
  private openImage(replace?:string) {
    const unit=this.unit,sheetId=this.sheetId;
    const picker=document.createElement('input');
    this.picker?.remove();this.picker=picker;
    picker.type='file';picker.accept='image/jpeg,image/png,image/gif,image/webp,image/bmp';picker.hidden=true;
    document.body.appendChild(picker);
    picker.addEventListener('cancel',()=>picker.remove(),{once:true});
    picker.addEventListener('change',()=>{
      const file=picker.files?.[0];picker.remove();
      if(file&&unit===this.unit&&sheetId===this.sheetId)void this.addImage(file,replace).catch(this.deps.fail);
    },{once:true});
    picker.click();
  }
  private async addImage(file:File,replace?:string,point?:{x:number;y:number}){
    const unit=this.unit,sheet=this.sheetId;
    const {w,h,picture}=await localImage(file);
    const current=this.current();
    if(!current||unit!==this.unit||sheet!==current.id||this.unavailable())return;
    if(replace){
      const item=current.items.find(i=>i.id===replace&&!i.deleted);
      if(item?.kind==='picture')this.replace(marked({...item,picture},'replace','picture'));
    }else {
      const size=this.start(w,h),box=point?moveBox({...size,...point},0,0,current.grid):size;
      this.replace({...newItem(current.book,box,current.grid,'picture'),kind:'picture',picture});
    }
  }
  private drop=(e:DragEvent)=>{
    if(this.unavailable()||this.dialog||!(e.target as Element)?.closest?.('#sheet-app'))return;
    const files=e.dataTransfer?.files,live=this.live();
    if(!live||files?.length!==1)return;
    const file=files[0],point=drawingPoint(live.render,e);
    if(!point||!(/^image\//i.test(file.type)||/\.(?:jpe?g|gif|png|bmp|webp)$/i.test(file.name)))return;
    e.stopImmediatePropagation();e.preventDefault();
    const unit=this.unit,sheet=this.sheetId;
    void this.deps.finishCell().then(()=>{
      if(unit===this.unit&&sheet===this.sheetId)return this.addImage(file,undefined,point);
    }).catch(this.deps.fail);
  };
  private paste=(e:ClipboardEvent)=>{
    if(this.unavailable()||this.dialog||!this.live()||this.live()?.book.isCellEditing()||
      (e.target as Element)?.closest?.('input,textarea,[contenteditable=true]'))return;
    this.clearClipboard();
    const data=e.clipboardData;
    if(!this.selected&&data?.types.some(type=>type==='text/plain'||type==='text/html'))return;
    const file=Array.from(data?.files??[]).find(f=>f.type.startsWith('image/'));
    if(file){
      e.stopImmediatePropagation();e.preventDefault();
      void this.addImage(file).catch(this.deps.fail);
    }
  };
  private key=(e:KeyboardEvent)=>{
    if(e.isComposing||e.keyCode===229||this.unavailable())return;
    if(this.pick&&(e.key==='Escape'||e.key==='Enter')){
      e.preventDefault();e.stopImmediatePropagation();this.action(e.key==='Escape'?'cancelRange':'confirmRange');return;
    }
    if(this.dialog||this.pick||this.live()?.book.isCellEditing())return;
    if((e.target as Element)?.closest?.('input,textarea,select,dialog,[contenteditable=true]'))return;
    const key=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
    const handled=()=>{e.preventDefault();e.stopImmediatePropagation();};
    if(ctrl&&key==='v'&&this.clipboard&&!e.shiftKey){handled();this.action('paste');return;}
    if(!this.selected){
      if(key==='escape'||ctrl&&(key==='c'||key==='x'))this.clearClipboard();
      return;
    }
    const state=this.current(),item=state?.item;if(!item||!state)return;
    if(key==='escape'){
      handled();if(this.context)this.closeMenu();else if(!this.layer.cancel()){this.clearClipboard();this.action('done');}
    }else if(key==='delete'||key==='backspace'){handled();if(!e.repeat)this.action('remove');}
    else if(key==='enter'||key==='f2'){handled();this.action('edit');}
    else if(ctrl&&key==='d'){handled();this.action('duplicate');}
    else if(ctrl&&['z','y'].includes(key)){handled();void this.deps.command(key==='y'||e.shiftKey?'redo':'undo').catch(this.deps.fail);}
    else if(ctrl&&(key==='x'||key==='c')){handled();this.action(key==='x'?'cut':'copy');}
    else if(['arrowup','arrowdown','arrowleft','arrowright'].includes(key)){
      handled();
      const box=anchorBox(projectedAnchor(item,state.edits),state.grid);
      const amount=e.shiftKey?10:1;
      this.position(item.id,moveBox(box,key==='arrowleft'?-amount:key==='arrowright'?amount:0,
        key==='arrowup'?-amount:key==='arrowdown'?amount:0,state.grid));
    }else if(!ctrl&&!e.altKey&&key.length===1)handled();
  };
  handle(id:string){
    if(this.dialog||this.pick)return true;
    if(id==='sheet-picture'){this.openImage();return true;}
    if(id==='sheet-chart'){this.insertChart();return true;}
    if(id==='paste'&&this.clipboard){this.action('paste');return true;}
    if(!this.selected){
      if(id==='copy'||id==='cut')this.clearClipboard();
      return false;
    }
    if(id==='clear-contents'){this.action('remove');return true;}
    if(id==='copy'||id==='cut'){this.action(id);return true;}
    if(!['undo','redo'].includes(id))this.select();
    return false;
  }
}

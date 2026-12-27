import type {Tool} from './catalog';
import {stripRasterTags} from './raster';
export type Params = Record<string,unknown>;
export type Step = {id:string; params:Params; menu?:boolean; suggestedTitle?:string};
export interface Command {
  id:string; label:string; local?:string; menu:string[]; shortcut:string; aliases:string[];
  params:string; enabled:boolean; reason?:string; restricted?:string;
  inMenu?:boolean; menuOnly?:boolean; menuEnabled?:boolean;
}
export interface ActivePicture {id:number;name:string;width:number;height:number;revision:number;dirty:boolean}
export interface DocumentTab {id:number;name:string;dirty:boolean;revision:number|null}
export type PaintTarget='quickMask'|'layerMask'|'filterMask'|'alpha'|'color'|'vectorMask';
export interface WorkspaceTabs {id:number;paintTarget?:PaintTarget|null;items:Array<{id:number;name:string;dirty:boolean;generated?:boolean}>}
export type TabAction='select'|'close'|'settings'|'files'|'properties'|'templates';
export function workspaceTabs(state:State):WorkspaceTabs|undefined {
  const value=state.workspace;
  if(!value||!value.items?.length)return;
  if(!Array.isArray(value.items)||value.items.length>1024||
      value.items.some(t=>!t||!Number.isSafeInteger(t.id)||t.id<0||typeof t.name!=='string'||typeof t.dirty!=='boolean')||
      !value.items.some(t=>t.id===value.id)||new Set(value.items.map(t=>t.id)).size!==value.items.length)
    throw Error('열린 작업 목록을 확인할 수 없습니다.');
  return value;
}
export interface State {
  closePending?:boolean;
  workspace?:WorkspaceTabs;ribbon?:import('./ribbon').Ribbon;mode?:string;
  documentId?:number; tabs?:DocumentTab[];
  dirty?:boolean;active?:boolean|ActivePicture;name?:string;revision?:number;count?:number;sequence?:number;
}
export interface Returned {done:number;result?:unknown}
export interface BatchOptions {steps:Step[];sizes:number[];format:string;quality:number;strip:boolean;fast?:boolean}
export interface BatchImage {width:number;height:number;bytes:ArrayBuffer;warning:string;fast?:boolean}
export interface TemplateField {name:string;example:string;fit:boolean;multiline:boolean}
export interface Template {id:number;name:string;width:number;height:number;revision:number;fields:TemplateField[]}
export interface CopyRow {name:string;fields:[string,string][]}
export interface Capture {bytes:ArrayBuffer;sources:File[]}
export const projectFormats:Record<Tool,string>={
  word:'docx',grid:'xlsx',deck:'pptx',pdf:'pdf',
  photo:'pcraft',film:'fcproj',effect:'ecproj',sound:'scraftz',cad:'dxf',solid:'sc',texture:'tcraft',
  light:'olight',vector:'vectorcraft',fig:'figcraft',design:'designcraft',ani:'anicraft',material:'mcraft'
};
export const outputFormats:Record<Tool,string[]>={
  word:['pdf','odt','md','rtf','txt','png'],grid:['csv','tsv','json'],deck:['pdf','deckcraft','ppsx','potx','rtf','txt','gif'],pdf:[],
  photo:['png','jpg','webp','psd','ora','tiff'],film:[],effect:[],sound:[],
  cad:['dwg','png','pdf','svg'],solid:['stl','3mf','step','obj'],texture:['png','zip','glb','obj'],
  light:['jpg','png','webp','tiff','psd','xmp'],vector:['svg','png','pdf','eps','ai','dxf','jpg'],
  fig:['png','svg','pdf','jpg','fig'],design:['pdf','epub','pptx'],
  ani:['png','svg','gif','webp','apng','lottie'],material:['mcmat','png','zip']
};
export function activeName(state:State) {
  const value=typeof state.active==='object'?state.active?.name:state.name;
  return value?.normalize('NFC').split(/[/\\]/).at(-1)?.trim();
}
export function documentTabs(state:State){
  if(!state.tabs)return;
  const tabs=state.tabs;
  if(!Array.isArray(tabs)||tabs.length!==state.count||tabs.some(t=>!t||!Number.isSafeInteger(t.id)||t.id<0||
      typeof t.name!=='string'||typeof t.dirty!=='boolean'||(t.revision!==null&&!Number.isSafeInteger(t.revision)))||
      new Set(tabs.map(t=>t.id)).size!==tabs.length||state.active&&!tabs.some(t=>t.id===state.documentId))
    throw Error('열린 문서 목록이 바뀌었습니다. 다시 시도하세요.');
  return tabs;
}
export function baseName(raw:string,ext:string){
  const stem=Array.from(raw.normalize('NFC').replace(/\.[a-z0-9]{1,12}$/i,'').replace(/[\/\\:*?<>|\x00-\x1f\x7f]/g,'_').trim().replace(/^\.+/,'')).slice(0,55).join('')||'Folio';
  return stem+'.'+ext;
}
// Serialize work. Wasm holds mutable access to the live session only for a
// single call. Never deliver a late answer into the next document.
export class StudioBridge {
  // Offer the recipe title only while its new document keeps its initial
  // engine title. A manual rename or a new tab takes precedence.
  private readonly names=new Map<number,{initial:string;title:string}>();
  private next=0;
  private tail:Promise<unknown>=Promise.resolve();
  private pending?:{seq:number;done:(value:unknown,error?:string)=>void};
  constructor(private readonly port:MessagePort,private readonly signal:AbortSignal){
    signal.addEventListener('abort',()=>this.pending?.done(null,'편집기가 바뀌었습니다.'),{once:true});
  }
  reply(message:{seq:number;value?:unknown;error?:string}){
    if(message.seq===this.pending?.seq)this.pending?.done(message.value,message.error);
  }
  private send<T>(op:string,data:Params={}):Promise<T>{
    const task=this.tail.then(()=>new Promise<T>((resolve,reject)=>{
      if(this.signal.aborted){reject(new Error('편집기가 닫혔습니다.'));return;}
      const seq=++this.next;
      const timer=window.setTimeout(()=>this.pending?.done(null,'응답을 확인하지 못했습니다. 작업 결과를 확인한 뒤 다시 시도하세요.'),op==='batch'||op==='open'?120000:op==='execute'||op==='capture'||op==='copies'||op==='copy'?90000:18000);
      this.pending={seq,done:(value,error)=>{
        clearTimeout(timer);this.pending=undefined;
        if(error)reject(new Error(error));else resolve(value as T);
      }};
      try{this.port.postMessage({type:'rpc',seq,op,...data});}
      catch(e){this.pending.done(null,String(e));}
    }));
    this.tail=task.catch(()=>{});
    return task;
  }
  async catalog(){
    const rows=await this.send<Command[]>('catalog');
    if(!Array.isArray(rows)||!rows.length||rows.length>15000)throw Error('명령 목록을 불러오지 못했습니다.');
    return rows.filter(row=>typeof row?.id==='string'&&typeof row.label==='string'&&Array.isArray(row.menu)&&Array.isArray(row.aliases));
  }
  open(file:File,place:boolean,bundle?:{project:File;sources:File[]}){
    return this.send<{confirmed:boolean;count?:number;preview?:number;opened?:{id:number;name:string}}>('open',{file,place,bundle});
  }
  async mode(action:string){return this.withNames(await this.send<State>('mode',{action}));}
  async ribbon(action:string){return this.withNames(await this.send<State>('ribbon',{action}));}
  history(action:'undo'|'redo'){return this.send<void>(action);}
  async tab(action:TabAction,documentId:number){
    return this.withNames(await this.send<State>('workspace',{action,documentId}));
  }
  async state(){return this.withNames(await this.send<State>('state'));}
  private withNames(s:State){
    if(s.tabs&&this.names.size){
      const tabs=documentTabs(s)!;
      for(const [id,label] of this.names){
        const tab=tabs.find(t=>t.id===id);
        if(!tab||tab.name!==label.initial){this.names.delete(id);continue;}
        tab.name=label.title;
        if(id===s.documentId)s.name=label.title;
      }
    }
    if(s.workspace&&s.tabs)s.workspace.items=s.tabs;
    return s;
  }
  async execute(steps:Step[]){
    const response=await this.send<Returned>('execute',{steps});
    const title=steps[0]?.suggestedTitle;
    if(steps[0]?.id==='file.new'&&typeof title==='string'&&title.trim()){
      try{
        const view=await this.send<State>('state');
        const tab=documentTabs(view)?.find(t=>t.id===view.documentId);
        if(tab)this.names.set(tab.id,{initial:tab.name,title:baseName(title+'.ext','tmp').slice(0,-4)});
      }catch{/* A name suggestion must never replay a completed recipe. */}
    }
    return response;
  }
  async template(){
    const t=await this.send<Template|null>('template');
    if(t&&(!Number.isSafeInteger(t.id)||!Array.isArray(t.fields)||t.fields.length>200||t.fields.some(f=>typeof f.name!=='string'||typeof f.example!=='string')))throw Error('프레임의 글자 레이어를 확인하세요.');
    return t;
  }
  async copies(t:Template,rows:CopyRow[]){
    const ids=await this.send<number[]>('copies',{template:{id:t.id,revision:t.revision},rows});
    if(!Array.isArray(ids)||ids.length!==rows.length||ids.some(n=>!Number.isSafeInteger(n)))throw Error('생성된 프레임 수를 확인하세요.');
    return ids;
  }
  async copy(copy:number,format:string){
    const bytes=await this.send<ArrayBuffer>('copy',{copy,format});
    if(!(bytes instanceof ArrayBuffer)||!bytes.byteLength||bytes.byteLength>64*1024*1024)throw Error('한 장의 출력 크기는 64MB까지 가능합니다.');
    return bytes;
  }
  async batch(file:File,options:BatchOptions){
    const images=await this.send<BatchImage[]>('batch',{file,options});
    if(!Array.isArray(images)||images.length!==options.sizes.length||
      images.some(out=>!(out?.bytes instanceof ArrayBuffer)||!out.bytes.byteLength||!(out.width>0&&out.height>0))){
      throw Error('일괄 처리한 결과를 읽을 수 없습니다.');
    }
    if(options.strip&&(options.format==='jpg'||options.format==='png')){
      for(const image of images)image.bytes=stripRasterTags(new Uint8Array(image.bytes),options.format).buffer;
    }
    return images;
  }
  stopBatch(){if(!this.signal.aborted)this.port.postMessage({type:'stop-job'});}
  async capture(format:string,include=false,documentId?:number,recovery=false){
    const payload=await this.send<Capture>('capture',{format,include,documentId,recovery});
    if(!(payload?.bytes instanceof ArrayBuffer)||!payload.bytes.byteLength||!Array.isArray(payload.sources))throw Error('결과 파일이 비어 있습니다.');
    return payload;
  }
}

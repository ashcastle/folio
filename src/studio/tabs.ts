import {tools,type Tool} from './catalog';
import {label} from '../ui-language';
import {activeName,baseName,documentTabs,workspaceTabs,projectFormats,type State,type StudioBridge,type DocumentTab} from './bridge';
import {limit,type Output} from './files';

// A painting target is transient UI state. Prefix it even when a long name
// is truncated. It must never become part of a filename or a document ID.
export function photoTabPrefix(tool:Tool|undefined,target:import('./bridge').PaintTarget|null|undefined){
  if(tool!=='photo')return '';
  switch(target){
    case 'quickMask':return label('빠른 마스크')+' · ';
    case 'layerMask':return label('레이어 마스크')+' · ';
    case 'filterMask':return label('필터 마스크')+' · ';
    case 'alpha':return label('알파 채널')+' · ';
    case 'color':return label('색상 채널')+' · ';
    case 'vectorMask':return label('벡터 마스크')+' · ';
    default:return '';
  }
}

export const hasDocumentTabs=(id:Tool)=>id==='pdf'||id==='word'||id==='deck'||id==='grid';

export const canStoreTabs=(id:Tool)=>hasDocumentTabs(id)||['photo','vector','design','fig','ani','cad','solid'].includes(id);

// The title of the active tab can change independently of the last opened file.
// Only use a display name, never expose paths returned by an engine.
const placeholder=(text:string)=>/^(?:untitled|제목 ?없음)(?:[ _-]?\d+)?$/i.test(text);
// Some vector projects store a placeholder title even after being renamed
// on disk. Offer the source basename of the *closing* tab for that one file
// dialog. The engine always supplies the bytes and the actual export format.
export function vectorCloseName(download:string,source?:string){
  const suffix='.'+projectFormats.vector;
  if(!source||!download.toLowerCase().endsWith(suffix)||!placeholder(download.slice(0,-suffix.length)))return download;
  const leaf=source.normalize('NFC').split(/[/\\:]/).at(-1)?.trim();
  if(!leaf||leaf.startsWith('.')||/[\x00-\x1f\x7f]/.test(leaf))return download;
  return leaf.toLowerCase().endsWith(suffix)?leaf:baseName(leaf,projectFormats.vector);
}
export type FileAlias=(id:number,internal:string)=>string|undefined;
export function suggestedName(state:State,source:string,fallback:string,alias?:FileAlias){
  const active=activeName(state);
  const doc=state.workspace?.items.find(t=>t.id===state.workspace?.id);
  const mapped=doc&&alias?.(doc.id,doc.name);
  if(mapped)return mapped;
  const local=doc?.name.normalize('NFC').split(/[/\\]/).at(-1)?.trim()||active;
  if(state.tabs||typeof state.active==='object'||(state.workspace&&state.workspace.items.length>1)){
    return !local||placeholder(local)?fallback:local;
  }
  // The host may echo the default title as its current file. A real source
  // with an extension (including a file actually named Untitled.sc) wins.
  if(source&&!placeholder(source))return source;
  return !local||placeholder(local)?fallback:local;
}

// The three document engines generate numbered names without extensions.
// Never localize a filename supplied by the user (e.g. Book1.xlsx).
export function blankNumber(tool:Tool,tab:DocumentTab) {
  const prefix=tool==='word'?'Document':tool==='grid'?'Book':tool==='deck'?'Presentation':'';
  if(!prefix||!tab.name.startsWith(prefix))return;
  const number=tab.name.slice(prefix.length);
  return /^[1-9]\d*$/.test(number)?number:undefined;
}
export function tabName(tool:Tool,tab:DocumentTab) {
  const title=tab.name.normalize('NFC').split(/[/\\]/).at(-1)?.trim()||label('문서')+' '+tab.id;
  const format=projectFormats[tool];
  const serial=blankNumber(tool,tab);
  if(serial)return label(tools[tool].title)+' '+serial+'.'+format;
  // Some editors supply a title without its extension, e.g. "정산 2.1".
  return baseName(title.replace(/\.(?:pdf|docx?|rtf|md|txt|odt|xlsx?|csv|tsv|pptx?|ppsx|potx)$/i,'')+'.ext',format);
}

export async function tabOutput(tool:Tool,api:StudioBridge,tab:DocumentTab,recovery=false):Promise<Output>{
  if(tab.revision===null)throw Error('보호된 문서는 편집기에서 직접 저장하세요.');
  const {bytes}=await api.capture(projectFormats[tool],false,tab.id,recovery);
  return {bytes,name:tabName(tool,tab)};
}

export async function snapshotTabs(tool:Tool,api:StudioBridge,state:State,assertCurrent:()=>void){
  const tabs=documentTabs(state);
  if(!tabs?.length||!hasDocumentTabs(tool))throw Error('보관할 문서가 없습니다.');
  if(tabs.length>100)throw Error('한 번에 보관할 수 있는 문서는 최대 100개입니다.');
  const files:Output[]=[];
  let size=0;
  for(const tab of tabs){
    const file=await tabOutput(tool,api,tab);
    assertCurrent();
    if((size+=file.bytes.byteLength)>limit)throw Error('총 512MB를 초과합니다. 문서를 나누어 보관하세요.');
    files.push(file);
  }
  const check=documentTabs(await api.state());
  assertCurrent();
  if(!check||check.length!==tabs.length||tabs.some((t,i)=>t.id!==check[i].id||
    t.revision!==check[i].revision||t.name!==check[i].name||t.dirty!==check[i].dirty))
    throw Error('보관 중에 문서가 바뀌었습니다. 다시 시도하세요.');
  return files;
}

// Distinct documents commonly start with the same revision and even the same
// name. Never use either as identity when scheduling or replacing recovery data.
export function pendingRecovery(state:State,saved:Map<number,number>){
  const tabs=documentTabs(state);
  if(!tabs)return;
  const live=new Set(tabs.map(t=>t.id));
  for(const id of saved.keys())if(!live.has(id))saved.delete(id);
  return tabs.filter(t=>t.dirty&&t.revision!==null&&saved.get(t.id)!==t.revision)
    .sort((a,b)=>Number(b.id===state.documentId)-Number(a.id===state.documentId));
}

// Creative project encoders read the current document. The modal dialog
// blocks editing while the session is visited. Verify each switch and restore
// the user's selection before the storage transaction, including after errors.
export async function snapshotWorkspace(tool:Tool,api:StudioBridge,state:State,assertCurrent:()=>void,alias?:FileAlias){
  const start=workspaceTabs(state);
  if(!start||!canStoreTabs(tool)||hasDocumentTabs(tool))throw Error('보관할 작업을 확인하세요.');
  if(start.items.length>100)throw Error('한 번에 보관할 수 있는 작업은 최대 100개입니다.');
  const files:Output[]=[];
  const format=projectFormats[tool];
  let size=0,switched=false;
  function verify(view:State,id:number){
    assertCurrent();
    const w=workspaceTabs(view);
    if(!w||w.id!==id||w.items.length!==start!.items.length||w.items.some((doc,i)=>{
      const saved=start!.items[i];
      return doc.id!==saved.id||doc.name!==saved.name||doc.dirty!==saved.dirty;
    }))throw Error('작업 보관 중 열린 탭이 바뀌었습니다. 다시 시도하세요.');
  }
  try{
    for(const doc of start.items){
      assertCurrent();
      let current=state;
      if(switched||doc.id!==start.id){
        switched=true;
        current=await api.tab('select',doc.id);
      }
      verify(current,doc.id);
      if(!current.active)throw Error('보관할 작업을 먼저 여세요.');
      if(typeof current.active==='object'&&current.active.width*current.active.height>100_000_000)
        throw Error('1억 픽셀이 넘는 사진이 있습니다. 사진 크기를 줄인 뒤 보관하세요.');
      const {bytes}=await api.capture(format,false);
      assertCurrent();
      if((size+=bytes.byteLength)>limit)throw Error('총 512MB를 초과합니다. 작업을 나누어 보관하세요.');
      const after=await api.state();
      verify(after,doc.id);
      const revision=(v:State)=>typeof v.active==='object'?v.active?.revision:v.revision;
      if(revision(after)!==revision(current))throw Error('보관하는 동안 작업 내용이 바뀌었습니다.');
      const name=doc.name.normalize('NFC').split(/[/\\]/).at(-1)?.trim()||label('작업')+' '+(files.length+1);
      const shown=alias?.(doc.id,doc.name)??(placeholder(name)?label(tools[tool].title)+' '+(files.length+1):name);
      files.push({name:baseName(shown,format),bytes});
    }
  }finally{
    if(switched)verify(await api.tab('select',start.id),start.id);
  }
  return files;
}

// A close may activate a neighbour, or open the editor's own save prompt.
// Match document IDs, including when titles are identical. CAD and 3D expose
// positions instead, so only translate those after one confirmed removal.
export function tabAfterClose(
  tool:Tool,before:State['workspace'],after:State['workspace'],target:number,answered:boolean
):{closed:boolean;dismissed:boolean;restore?:number}{
  const unchanged={closed:false,dismissed:false};
  if(!before||!after||!before.items.some(t=>t.id===target))return unchanged;
  const indexed=tool==='cad'||tool==='solid';
  const removed=before.items.length===after.items.length+1;
  const remaining=removed?before.items.filter(t=>t.id!==target):before.items;
  if(remaining.length!==after.items.length||remaining.some((t,i)=>indexed?
    after.items[i].id!==i:after.items[i].id!==t.id))return unchanged;
  // An editor can refuse to close, e.g. to finish a protected operation.
  // Never interpret an unchanged list alone as cancellation of its prompt.
  const dismissed=!removed&&answered&&(after.id===target||after.id===before.id);
  const previous=remaining.findIndex(t=>t.id===before.id);
  const select=after.items[previous]?.id;
  if((removed||dismissed)&&select!==undefined&&select!==after.id)
    return {closed:removed,dismissed,restore:select};
  return {closed:removed,dismissed};
}

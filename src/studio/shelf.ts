import {extension,ids,tools,type Tool} from './catalog';
import {fileName,limit,type Output} from './files';

export type ShelfKind='auto'|'version'|'asset';
export interface Entry {
  key:string;tool:Tool;kind:ShelfKind;name:string;size:number;time:number;thumb?:string;tab?:number;
}
const maxAutomatic=64*1024*1024;
export const automaticLimit=maxAutomatic;
export function displaySize(n:number){
  return n<1024? n+' B':n<1024*1024?Math.ceil(n/1024)+' KB':(n/1024/1024).toFixed(1)+' MB';
}
export function destinations(name:string) {
  const ext=extension(name);
  return ids.filter(id=>tools[id].formats.split(' ').includes(ext));
}
export function prune(rows:Entry[],incoming:Entry){
  if(incoming.size<=0||incoming.size>limit)throw Error('보관 가능한 파일 용량은 최대 512MB입니다.');
  if(incoming.kind==='auto'&&incoming.size>maxAutomatic)throw Error('64MB를 넘는 작업은 직접 보관하거나 파일로 저장하세요.');
  const existing=rows.filter(r=>r.key!==incoming.key);
  if(rows.some(r=>r.key===incoming.key&&(r.kind!=='auto'||incoming.kind!=='auto'||r.tool!==incoming.tool)))throw Error('다른 작업을 덮어쓸 수 없습니다.');
  const older=existing.filter(r=>r.kind==='auto').sort((a,b)=>a.time-b.time);
  let total=existing.reduce((sum,r)=>sum+r.size,incoming.size),count=1+existing.length,autos=older.length+Number(incoming.kind==='auto');
  const expired:string[]=[];
  while((total>limit||autos>10||count>100)&&older.length){
    const victim=older.shift()!;total-=victim.size;autos--;count--;expired.push(victim.key);
  }
  if(total>limit||count>100)throw Error('보관함이 가득 찼습니다. 필요한 파일을 디스크에 저장하고 보관함을 정리하세요.');
  return expired;
}
async function database(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const r=indexedDB.open('officer-studio',1);
    r.onupgradeneeded=()=>{
      r.result.createObjectStore('index',{keyPath:'key'});
      r.result.createObjectStore('content');
    };
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(new Error('이 기기의 작업 보관함을 열지 못했습니다.'));
  });
}
// A single transaction for content, index and eviction. In particular, a quota
// failure cannot discard the previous good snapshot or publish a broken entry.
async function transact<T>(write:boolean,action:(index:IDBObjectStore,content:IDBObjectStore,finish:(value:T)=>void,fail:(reason:Error)=>void)=>void){
  const db=await database();
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction(['index','content'],write?'readwrite':'readonly');
      let result:T,problem:Error|undefined;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(problem??Error('보관함 저장 공간이 부족하거나 작업이 중단됐습니다. 파일로 저장하세요.'));
      action(tx.objectStore('index'),tx.objectStore('content'),value=>result=value,e=>{problem=e;tx.abort();});
    });
  }finally{db.close();}
}
export async function listShelf(){
  return transact<Entry[]>(false,(index,_,finish)=>{
    const all=index.getAll();
    all.onsuccess=()=>finish((all.result as Entry[]).filter(r=>ids.includes(r.tool)).sort((a,b)=>b.time-a.time||(a.tab??0)-(b.tab??0)));
  });
}
export async function loadEntry(entry:Entry){
  return transact<File>(false,(_,content,finish,fail)=>{
    const read=content.get(entry.key);
    read.onsuccess=()=>{
      const bytes=read.result;
      if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==entry.size){fail(Error('항목이 변경됐습니다. 보관함을 다시 여세요.'));return;}
      finish(new File([bytes],entry.name,{lastModified:entry.time}));
    };
  });
}
export async function removeEntry(entry:Entry){
  await transact<void>(true,(index,content,finish,fail)=>{
    const current=index.get(entry.key);
    current.onsuccess=()=>{
      if(current.result?.time!==entry.time){fail(Error('항목이 변경됐습니다. 보관함을 다시 여세요.'));return;}
      index.delete(entry.key);content.delete(entry.key);finish();
    };
  });
}
async function thumbnail(out:Output){
  if(!/\.(png|jpe?g|webp)$/i.test(out.name)||out.bytes.byteLength>16*1024*1024)return;
  const url=URL.createObjectURL(new Blob([out.bytes]));
  try{
    const image=new Image();image.src=url;await image.decode();
    const c=document.createElement('canvas'),k=Math.min(1,112/image.naturalWidth,74/image.naturalHeight);
    c.width=Math.max(1,Math.round(image.naturalWidth*k));c.height=Math.max(1,Math.round(image.naturalHeight*k));
    c.getContext('2d')?.drawImage(image,0,0,c.width,c.height);
    return c.toDataURL('image/png');
  }catch{return;}
  finally{URL.revokeObjectURL(url);}
}
export async function putEntry(tool:Tool,kind:ShelfKind,out:Output,slot?:string,tab?:number){
  const entry:Entry={tool,kind,tab,time:Date.now(),name:fileName(out.name),size:out.bytes.byteLength,
    key:kind==='auto'&&slot?'auto-'+slot:crypto.randomUUID(),thumb:kind==='asset'?await thumbnail(out):undefined};
  await commitEntries([{entry,bytes:out.bytes}]);
  return entry;
}

export async function putVersions(tool:Tool,files:Output[]){
  if(!files.length)throw Error('보관할 문서가 없습니다.');
  const time=Date.now();
  const rows=files.map((out,i)=>({
    entry:{key:crypto.randomUUID(),tool,kind:'version' as const,time,tab:files.length>1?i+1:undefined,name:fileName(out.name),size:out.bytes.byteLength},
    bytes:out.bytes
  }));
  await commitEntries(rows);
}

// Write as a single unit. Plan every eviction before touching existing rows so
// a failed multi-document checkpoint leaves the last usable recovery set intact.
async function commitEntries(batch:{entry:Entry;bytes:ArrayBuffer}[]){
  await transact<void>(true,(index,content,finish,fail)=>{
    const all=index.getAll();
    all.onsuccess=()=>{
      try{
        let entries=all.result as Entry[];
        const expired=new Set<string>();
        for(const {entry} of batch){
          for(const old of prune(entries,entry))expired.add(old);
          entries=entries.filter(row=>!expired.has(row.key)&&row.key!==entry.key);
          entries.push(entry);
        }
        for(const old of expired){index.delete(old);content.delete(old);}
        for(const {entry,bytes} of batch){content.put(bytes,entry.key);index.put(entry);}
        finish();
      }catch(e){fail(e instanceof Error?e:Error('보관함에 저장할 수 없습니다.'));}
    };
  });
}

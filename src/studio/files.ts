import {inGpui, gpuiSave} from '../gpui';
import {invoke, isTauri} from '@tauri-apps/api/core';
import type {Tool} from './catalog';
export const limit=512*1024*1024;
export interface Output {name:string; bytes:ArrayBuffer}
export function fileName(input:string) {
  const name=input.normalize('NFC').split(/[/\\:]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g,'').trim();
  if(!name||name.startsWith('.')||!/\.[a-z0-9]{1,16}$/i.test(name)||new TextEncoder().encode(name).byteLength>240)
    throw Error('파일 이름과 확장자를 확인하세요.');
  return name;
}
export async function writeFile(file:Output):Promise<string|null> {
  const name=fileName(file.name);
  if (!file.bytes.byteLength||file.bytes.byteLength>limit)throw Error('저장할 파일은 512MB 이하여야 합니다.');
  if (inGpui) return gpuiSave(name,new Uint8Array(file.bytes));
  if (isTauri()) {
    const encoded=btoa(String.fromCharCode(...new TextEncoder().encode(name)));
    return invoke<string|null>('studio_save',file.bytes,{headers:{'x-officer-name':encoded}});
  }
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([file.bytes]));link.download=name;
  try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(link.href),30000);}
  return name;
}
export async function loadModule(id:Tool,signal:AbortSignal) {
  const packed=isTauri()?await invoke<ArrayBuffer>('studio_engine',{id}):
    await fetch('/vendor/studio/'+id+'.gz',{signal}).then(r=>{if(!r.ok)throw Error('편집기 파일을 읽지 못했습니다.');return r.arrayBuffer();});
  const bytes=new Uint8Array(packed);
  return prepareModule(bytes,signal);
}

// Older versions of WKWebView can run Wasm but lack the gzip stream API.
// Keep inflation off the UI thread and cancel it if the user switches editors.
export async function prepareModule(bytes:Uint8Array<ArrayBuffer>,signal:AbortSignal):Promise<ArrayBuffer>{
  const invalid=()=>new Error('편집기 파일이 손상되었습니다.');
  const cancelled=()=>new DOMException('편집기 열기를 취소했습니다.','AbortError');
  if(signal.aborted)throw cancelled();
  if(bytes.length>=8&&bytes.length<=320*1024*1024&&new DataView(bytes.buffer,bytes.byteOffset,8).getUint32(0,true)===0x6d736100){
    if(new DataView(bytes.buffer,bytes.byteOffset,8).getUint32(4,true)!==1)throw invalid();
    return bytes.byteOffset===0&&bytes.length===bytes.buffer.byteLength?bytes.buffer:bytes.slice().buffer;
  }
  if(bytes.length<18||bytes[0]!==31||bytes[1]!==139||bytes[2]!==8)throw invalid();
  const size=new DataView(bytes.buffer,bytes.byteOffset+bytes.length-4,4).getUint32(0,true);
  if(size<8||size>320*1024*1024)throw invalid();
  const stream=typeof DecompressionStream==='function'&&typeof ReadableStream==='function'&&
    typeof ReadableStream.prototype.pipeThrough==='function'&&typeof WebAssembly!=='undefined'&&typeof WebAssembly.compileStreaming==='function';
  if(stream)return bytes.byteOffset===0&&bytes.length===bytes.buffer.byteLength?bytes.buffer:bytes.slice().buffer;
  const {gunzip}=await import('fflate');
  if(signal.aborted)throw cancelled();
  return new Promise<ArrayBuffer>((resolve,reject)=>{
    const stop=gunzip(bytes,{consume:true},(e,data)=>{
      signal.removeEventListener('abort',abort);
      if(e||data?.length!==size||data[0]!==0||data[1]!==97||data[2]!==115||data[3]!==109)reject(invalid());
      else resolve(data.byteOffset===0&&data.byteLength===data.buffer.byteLength?data.buffer as ArrayBuffer:data.slice().buffer);
    });
    function abort(){stop();reject(cancelled());}
    signal.addEventListener('abort',abort,{once:true});
  });
}
export async function loadPack(id:Tool,signal:AbortSignal,batchOnly=false) {
  async function local(url:string) {
    const response=await fetch(url,{signal});
    if(!response.ok)throw Error('편집기를 불러오지 못했습니다. 설치 파일을 확인하세요.');
    return response.arrayBuffer();
  }
  const extras=id==='photo'?['photo.js','photo-job.js',...(batchOnly?[]:['FolioSans-Regular.ttf'])]:id==='texture'?['Phosphor.ttf','studio_small_09_512.hdr','FolioSans-Regular.ttf']:id==='solid'?['BIZUDPGothic-Regular.ttf','FolioSans-Regular.ttf']:id==='effect'?['effect-worker.js','FolioSans-Regular.ttf']:['ani','light','fig','deck','grid','word','vector','cad','film','sound','pdf','material'].includes(id)?['FolioSans-Regular.ttf']:[];
  const [packed,...buffers]=await Promise.all([batchOnly&&id==='photo'?new ArrayBuffer(0):loadModule(id,signal),...extras.map(name=>local(name==='FolioSans-Regular.ttf'?'/pdfjs/fonts/FolioSans-Regular.ttf':'/studio/'+name))]);
  return {packed,files:Object.fromEntries(extras.map((key,i)=>[key,buffers[i]]))};
}
// Store already compressed media once. Load from Blob slices, never expand a user archive.
const tags={film:'OFCFILM1',effect:'OFCEFF01'} as const;
type Portable=keyof typeof tags;
type Entry = [string,number];
function dataView(value:number){const count=new ArrayBuffer(4);new DataView(count).setUint32(0,value,true);return count;}
export function packFilm(project:Output,sources:File[]){return packProject('film',project,sources);}
export async function packProject(id:Portable,project:Output,sources:File[]):Promise<Output>{
  const magic=tags[id], ext=id==='film'?'fcproj':'ecproj';
  const entries:Entry[]=[[fileName(project.name),project.bytes.byteLength],...sources.map((f):Entry=>[fileName(f.name),f.size])];
  if(!entries[0][0].toLowerCase().endsWith('.'+ext)||entries.length>257||entries.some(([,n])=>!n)||entries.slice(1).some(([n])=>/\.(?:fcproj|fcpkg|ecproj|ecpkg)$/i.test(n))
      ||new Set(entries.map(e=>e[0])).size!==entries.length)
    throw Error('소스 이름이 중복되었거나 묶을 수 없는 프로젝트입니다. 원본을 보관하고 편집 정보만 저장하세요.');
  const header=new TextEncoder().encode(JSON.stringify(entries));
  const size=entries.reduce((n,e)=>n+e[1],header.length+12);
  if(size>limit||header.length>131072)throw Error('소스 포함 용량이 512MB를 넘습니다. 원본을 보관하고 편집 정보만 저장하세요.');
  const data=new Blob([magic,dataView(header.length),header,project.bytes,...sources]);
  return {name:entries[0][0].slice(0,-4)+'pkg',bytes:await data.arrayBuffer()};
}
export function unpackFilm(file:Blob){return unpackProject('film',file);}
export async function unpackProject(id:Portable,file:Blob) {
  const magic=tags[id],ext=id==='film'?'.fcproj':'.ecproj';
  const invalid=()=>new Error('올바른 Folio 프로젝트 묶음이 아닙니다.');
  if(file.size<15||file.size>limit)throw invalid();
  const start=await file.slice(0,12).arrayBuffer();
  if(new TextDecoder().decode(start.slice(0,8))!==magic)throw invalid();
  const headerLength=new DataView(start).getUint32(8,true);
  if(headerLength>131072||12+headerLength>=file.size)throw invalid();
  let offset=12+headerLength,entries:unknown;
  try{entries=JSON.parse(await file.slice(12,offset).text());}catch{throw invalid();}
  if(!Array.isArray(entries)||!entries.length||entries.length>257)throw invalid();
  const names=new Set<string>(), parts:File[]=[];
  for(const item of entries){
    if(!Array.isArray(item)||item.length!==2)throw invalid();
    const [name,length]=item;
    if(typeof name!=='string'||name!==fileName(name)||names.has(name)||!Number.isSafeInteger(length)||length<=0||offset+length>file.size)throw invalid();
    if(!parts.length?!name.toLowerCase().endsWith(ext):/\.(?:fcproj|fcpkg|ecproj|ecpkg)$/i.test(name))throw invalid();
    names.add(name);parts.push(new File([file.slice(offset,offset+length)],name));offset+=length;
  }
  if(offset!==file.size)throw invalid();
  const [project,...sources]=parts;
  return {project,sources};
}

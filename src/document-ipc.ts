import {invoke} from '@tauri-apps/api/core';
import type {PdfPaper} from './pdf-types';
import {receiveMobileDocument, withMobileBytes, type MobileDocument} from './mobile-transfer';

export type OpenedDocument = {path:string;name:string;bytes:number[]|Uint8Array;version?:string};
export type DocumentResponse = ArrayBuffer|OpenedDocument|MobileDocument|null;
export type SaveRequest = {path:string|null;suggestedName:string;expectedVersion?:string;bytes:Uint8Array};
export type SavedDocument = {path:string;name:string;version?:string};
export const documentBytes=(bytes:OpenedDocument['bytes'])=>bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
const binaryThreshold=16*1024;
const maxHeaderBytes=6144; // 8 KiB after base64
const bodyOf=(bytes:Uint8Array)=>bytes.byteLength===bytes.buffer.byteLength?bytes:bytes.slice();
const encodeHeader=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes));

// Desktop sends original bytes, UTF-8 metadata and a 4-byte little-endian
// metadata length. Keep reading the older JSON format during upgrades.
function unpackPacket(data:ArrayBuffer){
  const error=new Error('문서 정보를 읽을 수 없습니다.');
  const end=data.byteLength-4;
  if(end<2)throw error;
  const length=new DataView(data).getUint32(end,true);
  if(length>Math.min(end,131072)||!length)throw error;
  const size=end-length;
  let meta:unknown;
  try{meta=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(data,size,length)));}
  catch{throw error;}
  // Consumers sometimes pass bytes.buffer directly to a worker. Never include a
  // path or version string in that buffer, even for a zero-length Markdown file.
  const owned=data as ArrayBuffer&{transferToFixedLength?(length:number):ArrayBuffer};
  const bytes=new Uint8Array(owned.transferToFixedLength?.(size)??data.slice(0,size));
  return {meta,bytes};
}
export function unpackDocument(data:ArrayBuffer|OpenedDocument|null):OpenedDocument|null{
  if(!(data instanceof ArrayBuffer))return data;
  if(!data.byteLength)return null;
  const {meta,bytes}=unpackPacket(data);
  if(!meta||typeof meta!=='object'||!('path' in meta)||typeof meta.path!=='string'||
     !('name' in meta)||typeof meta.name!=='string'||!('version' in meta)||typeof meta.version!=='string'){
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  return {name:meta.name,path:meta.path,version:meta.version,bytes};
}
export async function receiveDocument(response:DocumentResponse):Promise<OpenedDocument|null>{
  if(response && !(response instanceof ArrayBuffer) && !('bytes' in response)){
    return receiveMobileDocument(response);
  }
  return unpackDocument(response);
}
export async function openNativeDocument(path?:string){
  const response=path===undefined
    ?await invoke<DocumentResponse>('open_document')
    :await invoke<DocumentResponse>('open_recent_document',{path});
  return receiveDocument(response);
}
export async function saveNativeDocument(request:SaveRequest,android:boolean){
  const {bytes,...meta}=request;
  if(android)return withMobileBytes(bytes,payload=>invoke<SavedDocument|null>('save_document',{...meta,bytes:payload}));
  if(bytes.byteLength>=binaryThreshold){
    const utf8=new TextEncoder().encode(JSON.stringify(meta));
    if(utf8.length<=maxHeaderBytes){
      const headers={'x-officer-document':encodeHeader(utf8)};
      return invoke<SavedDocument|null>('save_document_bytes',bodyOf(bytes),{headers});
    }
  }
  return invoke<SavedDocument|null>('save_document',{...meta,bytes:Array.from(bytes)});
}

export async function importNativeDocument(bytes:Uint8Array,format:'doc'|'rtf'|'odt'|'ppt'|'odp',android:boolean){
  const presentation=format==='ppt'||format==='odp';
  // Neither converter exists on Android. Don't allocate an array or transfer the document.
  if(android)throw new Error(presentation
    ?'PPT·ODP 가져오기는 LibreOffice가 설치된 macOS Folio에서 지원합니다. PPTX로 저장한 뒤 열어 주세요.'
    :'DOC·RTF·ODT 가져오기는 macOS에서 지원합니다. DOCX로 저장한 뒤 열어 주세요.');
  if(bytes.byteLength>=binaryThreshold){
    const result=await invoke<ArrayBuffer>('convert_import_bytes',bodyOf(bytes),{headers:{'x-officer-format':format}});
    const {bytes:converted,meta}=unpackPacket(result);
    if(!converted.length||!Array.isArray(meta)||!meta.every(item=>typeof item==='string')){
      throw new Error('변환한 문서 정보를 읽을 수 없습니다.');
    }
    return {bytes:converted,warnings:meta as string[]};
  }
  const input={bytes:Array.from(bytes),format};
  if(presentation){
    const converted=await invoke<number[]>('convert_presentation_import',input);
    return {bytes:new Uint8Array(converted),warnings:[] as string[]};
  }
  const result=await invoke<{bytes:number[];warnings:string[]}>('convert_document_import',input);
  return {bytes:new Uint8Array(result.bytes),warnings:result.warnings};
}

export async function printNativePdf(bytes:Uint8Array,title:string,android:boolean,paper?:PdfPaper){
  if(android)return withMobileBytes(bytes,payload=>invoke<boolean>('print_pdf_document',{bytes:payload,title,paper}));
  if(bytes.byteLength>=binaryThreshold){
    const utf8=new TextEncoder().encode(title);
    if(utf8.length<=maxHeaderBytes){
      return invoke<boolean>('print_pdf_bytes',bodyOf(bytes),{headers:{'x-officer-title':encodeHeader(utf8)}});
    }
  }
  return invoke<boolean>('print_pdf_document',{bytes:Array.from(bytes),title});
}

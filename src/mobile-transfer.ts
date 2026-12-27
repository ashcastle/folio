import {invoke} from '@tauri-apps/api/core';
import {MAX_DOCUMENT_BYTES} from './document-format';

// Match mobile_transfer.rs. No Android IPC message contains an entire large
// document. A block encodes to at most 512 KiB of ASCII without line breaks.
const BLOCK = 3 * 128 * 1024;
const INVALID = '문서를 전송하지 못했습니다. 다시 시도해 주세요.';

export type MobileDocument = {
  path: string;
  name: string;
  length: number;
  first: string;
  ticket: number | null;
};

type Part =
  | {action:'append'; ticket:number|null; offset:number; length:number; data:string}
  | {action:'read'; ticket:number; offset:number}
  | {action:'cancel'; ticket:number};

const send = <T>(part:Part) => invoke<T>('mobile_document_part', {part});
const validTicket = (id:unknown):id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && id <= 0xffff_ffff;

async function cancel(ticket:number|null) {
  if (validTicket(ticket)) {
    // Keep the original error even if a reload has already removed the transfer.
    try { await send({action:'cancel',ticket}); } catch { /* expired on the native side */ }
  }
}

function encode(bytes:Uint8Array):string {
  const native = bytes as Uint8Array & {toBase64?():string};
  if (native.toBase64) return native.toBase64();
  const parts:string[] = [];
  for (let i=0; i<bytes.length; i+=8192) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i+8192)));
  }
  return btoa(parts.join(''));
}

function decode(encoded:string, output:Uint8Array) {
  if (typeof encoded !== 'string' || encoded.length !== Math.ceil(output.length/3)*4) {
    throw new Error(INVALID);
  }
  try {
    const native = output as Uint8Array & {setFromBase64?(value:string):{read:number;written:number}};
    if (native.setFromBase64) {
      const {read,written}=native.setFromBase64(encoded);
      if (read!==encoded.length || written!==output.length) throw new Error(INVALID);
    } else {
      const raw = atob(encoded);
      if (raw.length !== output.length) throw new Error(INVALID);
      for (let i=0; i<raw.length; i++) output[i]=raw.charCodeAt(i);
    }
  } catch {
    throw new Error(INVALID);
  }
}

export async function receiveMobileDocument({name,path,length,first,ticket}:MobileDocument) {
  try {
    if (typeof name!=='string' || typeof path!=='string' || !Number.isSafeInteger(length)
      || length<0 || length>MAX_DOCUMENT_BYTES || (length>BLOCK ? !validTicket(ticket) : ticket!==null)) {
      throw new Error(INVALID);
    }
    const bytes=new Uint8Array(length);
    decode(first,bytes.subarray(0,BLOCK));
    if (ticket!==null) {
      for (let offset=BLOCK; offset<length; offset+=BLOCK) {
        const data = await send<string>({action:'read',ticket,offset});
        decode(data,bytes.subarray(offset,offset+BLOCK));
      }
    }
    return {path,name,bytes};
  } catch (error) {
    await cancel(ticket);
    throw error;
  }
}

export async function withMobileBytes<T>(bytes:Uint8Array, finish:(payload:number[]|{ticket:number})=>Promise<T>):Promise<T> {
  const length=bytes.length;
  if (length>MAX_DOCUMENT_BYTES) throw new Error('32MB 이하 문서를 선택하세요.');
  if (length<64*1024) return finish(Array.from(bytes));
  let ticket:number|null=null;
  try {
    for (let offset=0; offset<length; offset+=BLOCK) {
      const data=encode(bytes.subarray(offset,offset+BLOCK));
      const id:number = await send<number>({action:'append',ticket,offset,length,data});
      if (!validTicket(id) || (ticket!==null && ticket!==id)) throw new Error(INVALID);
      ticket=id;
    }
    if (ticket===null) throw new Error(INVALID);
    return await finish({ticket});
  } catch (error) {
    await cancel(ticket);
    throw error;
  }
}

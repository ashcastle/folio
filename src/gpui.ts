import {encodeBase64} from './base64';

// Only the local top-level editor has a native bridge. Isolated Studio frames
// receive a MessagePort and never access paths or a native file writer.
type Message = {op:string; name?:string; data?:string; size?:number};
type Host = {webkit?:{messageHandlers?:{folio?:{postMessage:(message:Message)=>Promise<unknown>}}}};
const bridge=typeof location!=='undefined' && location.protocol==='folio:' && location.hostname==='localhost' && window===window.top
  ? (window as Host).webkit?.messageHandlers?.folio : undefined;
export const inGpui=!!bridge;

export function notifyGpui(op:'ready'|'closed'|'home'|'solid') {
  return bridge?.postMessage({op});
}

// Never keep access to a user path in JS. A fresh native save panel authorizes
// exactly one write. A cancelled dialog or failed disk write stays unsaved.
export async function gpuiSave(name:string, bytes:Uint8Array):Promise<string|null>{
  if(!bridge)throw Error('편집기에 연결하지 못했습니다.');
  if(bytes.byteLength>512*1024*1024)throw Error('파일은 512MB 이하여야 합니다.');
  const selected=await bridge.postMessage({op:'save',name,size:bytes.byteLength});
  if(typeof selected!=='string')return null;
  try{
    for(let i=0;i<bytes.length;i+=768*1024){
      const block=bytes.subarray(i,i+768*1024);
      await bridge.postMessage({op:'append',data:encodeBase64(block)});
    }
    await bridge.postMessage({op:'finish'});
    return selected;
  }catch(error){
    await bridge.postMessage({op:'abort'}).catch(()=>{});
    throw error;
  }
}

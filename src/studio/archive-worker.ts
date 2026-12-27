import {zipSync} from 'fflate';
import type {Output} from './files';

self.onmessage=({data}:MessageEvent<Output[]>)=>{
  try{
    const entries=Object.fromEntries(data.map(f=>[f.name,new Uint8Array(f.bytes)]));
    // The document packages and PDFs are already compressed.
    const bytes=zipSync(entries,{level:0});
    const buffer=bytes.byteOffset||bytes.byteLength!==bytes.buffer.byteLength?bytes.slice().buffer:bytes.buffer;
    self.postMessage(buffer,{transfer:[buffer]});
  }catch{self.postMessage(null);}
};

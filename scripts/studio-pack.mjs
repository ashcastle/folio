// Fixed, independently decompressible Brotli blocks. Each block is bounded, so
// the native readers can decode straight into disjoint parts of the Wasm buffer.
// The public web build keeps ordinary single-stream gzip files.
import {promisify} from 'node:util';
import {brotliCompress,brotliDecompressSync,constants as z,gzip as compress} from 'node:zlib';
import {readFile} from 'node:fs/promises';
const encode=promisify(brotliCompress),gzip=promisify(compress);
const maxBytes=320*1024*1024;
const u32=value=>{const bytes=Buffer.alloc(4);bytes.writeUInt32LE(value);return bytes;};
function checkWasm(data){
  if(data.length<8||data.length>maxBytes||data.readUInt32LE(0)!==0x6d736100||data.readUInt32LE(4)!==1)
    throw Error('Invalid WebAssembly payload');
}

export async function packStudio(raw){
  checkWasm(raw);
  // Group four equal jobs to avoid one long final block. Tiny inputs in
  // pack tests still need at least one nonempty block.
  const count=raw.length<1024*1024?1:4*Math.ceil(raw.length/(16*1024*1024));
  const block=Math.ceil(raw.length/count);
  const chunks=await Promise.all(Array.from({length:count},async(_,i)=>{
    const bytes=raw.subarray(i*block,(i+1)*block);
    return encode(bytes,{params:{
      [z.BROTLI_PARAM_QUALITY]:11,[z.BROTLI_PARAM_SIZE_HINT]:bytes.length,
      [z.BROTLI_PARAM_LGWIN]:Math.max(20,Math.ceil(Math.log2(bytes.length)))
    }});
  }));
  return Buffer.concat([Buffer.from('OFB1'),u32(raw.length),u32(count),u32(block),...chunks.map(c=>u32(c.length)),...chunks]);
}

export function unpackStudio(pack){
  if(pack.length<20||pack.toString('latin1',0,4)!=='OFB1')throw Error('Invalid editor pack');
  const size=pack.readUInt32LE(4),count=pack.readUInt32LE(8),step=pack.readUInt32LE(12);
  if(size<8||size>maxBytes||count<1||count>80||step<1||step>4194304||Math.ceil(size/step)!==count)
    throw Error('Invalid editor block dimensions');
  let position=16+4*count;
  const result=Buffer.allocUnsafe(size);
  for(let i=0;i<count;i++){
    const length=pack.readUInt32LE(16+4*i),last=position+length;
    if(!length||last>pack.length)throw Error('Truncated editor block');
    const expected=Math.min(step,size-i*step);
    const {buffer,engine}=brotliDecompressSync(pack.subarray(position,last),{maxOutputLength:expected,info:true});
    if(engine.bytesWritten!==length||buffer.length!==expected)throw Error('Invalid editor block length');
    buffer.copy(result,i*step);position=last;
  }
  if(position!==pack.length)throw Error('Trailing bytes in editor pack');
  checkWasm(result);
  return result;
}

export async function webEngine(id,level=1){
  if(!/^[a-z]+$/.test(id))throw Error('Unexpected editor name');
  const pack=await readFile(new URL('../vendor/studio/'+id+'.ofw',import.meta.url));
  return gzip(unpackStudio(pack),{level});
}

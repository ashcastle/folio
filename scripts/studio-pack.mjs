// Fixed, independently decompressible Brotli blocks. Each block is bounded, so
// the native readers can decode straight into disjoint parts of the Wasm buffer.
// The public web build keeps ordinary single-stream gzip files.
import {promisify} from 'node:util';
import {brotliCompress,brotliDecompress,brotliDecompressSync,constants as z,gzip as compress} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {digest,root} from './studio-pins.mjs';
import {installedStudio} from './studio-variants.mjs';
const encode=promisify(brotliCompress),decode=promisify(brotliDecompress),gzip=promisify(compress);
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

function blocksOf(pack){
  if(pack.length<20||pack.toString('latin1',0,4)!=='OFB1')throw Error('Invalid editor pack');
  const size=pack.readUInt32LE(4),count=pack.readUInt32LE(8),step=pack.readUInt32LE(12);
  if(size<8||size>maxBytes||count<1||count>80||step<1||step>4194304||Math.ceil(size/step)!==count)
    throw Error('Invalid editor block dimensions');
  let position=16+4*count;
  if(position>pack.length)throw Error('Truncated editor header');
  const blocks=[];
  for(let i=0;i<count;i++){
    const length=pack.readUInt32LE(16+4*i),last=position+length;
    if(!length||last>pack.length)throw Error('Truncated editor block');
    const maxOutputLength=Math.min(step,size-i*step);
    // Avoid a libuv round trip for every 16 KiB of a multi-megabyte block.
    const chunkSize=Math.max(64,Math.min(1024*1024,maxOutputLength+1));
    blocks.push({data:pack.subarray(position,last),offset:i*step,options:{maxOutputLength,chunkSize,info:true}});
    position=last;
  }
  if(position!==pack.length)throw Error('Trailing bytes in editor pack');
  return {blocks,result:Buffer.allocUnsafe(size)};
}

function copyBlock(result,{data,offset,options},{buffer,engine}){
  if(engine.bytesWritten!==data.length||buffer.length!==options.maxOutputLength)throw Error('Invalid editor block length');
  buffer.copy(result,offset);
}

export function unpackStudio(pack){
  const {blocks,result}=blocksOf(pack);
  for(const block of blocks)copyBlock(result,block,brotliDecompressSync(block.data,block.options));
  checkWasm(result);
  return result;
}

// Decompress independent blocks on libuv workers. Bound the temporary output
// to four blocks and stop dispatching work when the editor tab is closed.
export async function unpackStudioAsync(pack,signal){
  signal?.throwIfAborted();
  const {blocks,result}=blocksOf(pack);
  let next=0;
  async function worker(){
    while(next<blocks.length){
      signal?.throwIfAborted();
      const block=blocks[next++];
      copyBlock(result,block,await decode(block.data,block.options));
    }
  }
  try{
    await Promise.all(Array.from({length:Math.min(4,blocks.length)},worker));
  }finally{
    next=blocks.length;
  }
  signal?.throwIfAborted();
  checkWasm(result);
  return result;
}

export async function localEngine(id,{signal,files,folder=join(root,'vendor/studio')}={}){
  if(!/^[a-z]+$/.test(id))throw Error('Unexpected editor name');
  signal?.throwIfAborted();
  files??=(await installedStudio(folder)).manifest.files;
  const name='vendor/studio/'+id+'.ofw';
  if(!Object.hasOwn(files,name))throw Error('Unlisted editor pack: '+id);
  const pack=await readFile(join(folder,id+'.ofw'),{signal});
  if(digest(pack)!==files[name])throw Error('Unexpected pack digest: '+id);
  return unpackStudioAsync(pack,signal);
}

export async function webEngine(id,level=1,options){
  return gzip(await localEngine(id,options),{level});
}

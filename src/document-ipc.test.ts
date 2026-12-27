// @vitest-environment node
import {beforeEach,expect,it,vi} from 'vitest';
import {importNativeDocument,openNativeDocument,printNativePdf,saveNativeDocument,unpackDocument} from './document-ipc';
const invoke=vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));

const info={name:'마감일 표.xlsx',path:'/documents/마감일 표.xlsx',version:'34-abcdef12'};
function packet(bytes:Uint8Array,meta:unknown=info){
  const header=new TextEncoder().encode(JSON.stringify(meta));
  const payload=new Uint8Array(bytes.length+header.length+4);
  payload.set(bytes);payload.set(header,bytes.length);
  new DataView(payload.buffer).setUint32(bytes.length+header.length,header.length,true);
  return payload.buffer;
}
beforeEach(()=>invoke.mockReset());

it('keeps the header out of the document including when a worker transfers the whole buffer',async()=>{
  for(const length of [0,11,4*1024*1024]){
    const input=Uint8Array.from({length},(_,i)=>i%256);
    invoke.mockResolvedValueOnce(packet(input));
    const result=await openNativeDocument(info.path);
    expect(result).toMatchObject(info);
    expect(invoke).toHaveBeenCalledWith('open_recent_document',{path:info.path});
    const data=result!.bytes as Uint8Array;
    expect(data.buffer.byteLength).toBe(length);
    expect(Buffer.compare(data,input)).toBe(0);
  }
});
it('handles cancellation, existing Android objects and malformed replies',()=>{
  expect(unpackDocument(null)).toBeNull();
  expect(unpackDocument(new ArrayBuffer(0))).toBeNull();
  const old={...info,bytes:[1,2]};
  expect(unpackDocument(old)).toBe(old);
  for(const response of [new ArrayBuffer(1),new Uint8Array(42).fill(255).buffer,packet(new Uint8Array(),{})])
    expect(()=>unpackDocument(response)).toThrow('문서 정보');
});
it('sends exactly the selected slice with Unicode names and the stale-write guard',async()=>{
  const frame=new Uint8Array(20000).fill(93);
  const bytes=frame.subarray(4,-50);
  const meta={expectedVersion:info.version,suggestedName:info.name,path:info.path};
  await saveNativeDocument({...meta,bytes},false);
  const [cmd,body,opts]=invoke.mock.calls[0];
  expect(cmd).toBe('save_document_bytes');
  expect(body.buffer.byteLength).toBe(bytes.byteLength);
  expect(body[0]).toBe(93);
  expect(JSON.parse(Buffer.from(opts.headers['x-officer-document'],'base64').toString())).toEqual(meta);
  await saveNativeDocument({...meta,bytes},true);
  expect(invoke.mock.calls[1][0]).toBe('save_document');
  expect(invoke.mock.calls[1][1].bytes.length).toBe(bytes.byteLength);
});

it('imports just the chosen bytes and returns a worker-safe document separate from conversion warnings',async()=>{
  const source=new Uint8Array(25000).fill(19);
  const input=source.subarray(5,-20);
  for(const format of ['doc','rtf','odt','ppt','odp'] as const){
    const warnings=format==='ppt'||format==='odp'?[]:['문서 배치 확인'];
    invoke.mockResolvedValueOnce(packet(new Uint8Array([80,75,3,4]),warnings));
    const result=await importNativeDocument(input,format,false);
    expect(result).toEqual({bytes:new Uint8Array([80,75,3,4]),warnings});
    expect(result.bytes.buffer.byteLength).toBe(4);
    const [command,body,options]=invoke.mock.calls.at(-1)!;
    expect(command).toBe('convert_import_bytes');
    expect(body.buffer.byteLength).toBe(input.length);
    expect(options.headers['x-officer-format']).toBe(format);
  }
  for(const bad of [info,[null],{warnings:[]},null]){
    invoke.mockResolvedValueOnce(packet(new Uint8Array(2),bad));
    await expect(importNativeDocument(input,'rtf',false)).rejects.toThrow('문서 정보');
  }
});

it('avoids unsupported mobile conversion transfers, including legacy presentations',async()=>{
  for(const format of ['ppt','odt'] as const){
    await expect(importNativeDocument(new Uint8Array(65536),format,true)).rejects.toThrow('macOS');
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('preserves the UTF-8 print title and excludes unrelated bytes from desktop PDF print',async()=>{
  const title='그림과 표 📊.pdf';
  const source=new Uint8Array(16386);
  source[0]=255;source[source.length-1]=255;
  const bytes=source.subarray(1,-1);
  invoke.mockResolvedValueOnce(true);
  expect(await printNativePdf(bytes,title,false)).toBe(true);
  const [command,body,options]=invoke.mock.calls[0];
  expect(command).toBe('print_pdf_bytes');
  expect(body.buffer.byteLength).toBe(bytes.length);
  expect(body.includes(255)).toBe(false);
  expect(Buffer.from(options.headers['x-officer-title'],'base64').toString()).toBe(title);
  const paper = {width:842, height:595, pages:3};
  await printNativePdf(bytes,title,true,paper);
  expect(invoke.mock.calls[1][0]).toBe('print_pdf_document');
  expect(invoke.mock.calls[1][1].title).toBe(title);
  expect(invoke.mock.calls[1][1].paper).toEqual(paper);
});

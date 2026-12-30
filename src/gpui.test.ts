import {afterEach, describe, expect, it, vi} from 'vitest';

type Request = {op:string; data?:string; name?:string; size?:number};
async function load(postMessage:(message:Request)=>Promise<unknown>,protocol='folio:',frame=false){
  const page:{top?:unknown;webkit:unknown}={webkit:{messageHandlers:{folio:{postMessage}}}};
  page.top=frame?{}:page;
  vi.stubGlobal('window',page);
  vi.stubGlobal('location',{protocol,hostname:'localhost'});
  return import('./gpui');
}

afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});

describe('GPUI native save bridge',()=>{
  it('requires the top-level Folio origin',async()=>{
    const send=vi.fn();
    const browser=await load(send,'https:');
    expect(browser.inGpui).toBe(false);
    await expect(browser.gpuiSave('a.md',new Uint8Array())).rejects.toThrow();
    vi.resetModules();
    const frame=await load(send,'folio:',true);
    expect(frame.inGpui).toBe(false);
    expect(frame.notifyGpui('closed')).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
  it('retains unsaved state on cancellation',async()=>{
    const send=vi.fn(async()=>null);
    const {gpuiSave}=await load(send);
    await expect(gpuiSave('저장.md',new Uint8Array([1]))).resolves.toBeNull();
    expect(send.mock.calls).toEqual([[{op:'save',name:'저장.md',size:1}]]);
  });
  it('sends exact bytes in bounded messages and returns only the chosen name',async()=>{
    const messages:Request[]=[];
    const {gpuiSave}=await load(async message=>{
      messages.push(message);
      return message.op==='save'?'새 이름.docx':true;
    });
    const bytes=Uint8Array.from({length:768*1024+3},(_,i)=>i%256);
    expect(await gpuiSave('원본.docx',bytes)).toBe('새 이름.docx');
    expect(messages.map(m=>m.op)).toEqual(['save','append','append','finish']);
    expect(messages[0].size).toBe(bytes.byteLength);
    const parts=messages.slice(1,-1).map(m=>Buffer.from(m.data!,'base64'));
    expect(parts[0].length).toBe(768*1024);
    expect(Buffer.concat(parts).equals(bytes)).toBe(true);
  });
  it('aborts once and propagates errors without finishing a partial save',async()=>{
    const calls:string[]=[];
    const {gpuiSave}=await load(async ({op})=>{
      calls.push(op);
      if(op==='append')throw Error('disk full');
      return '문서.md';
    });
    await expect(gpuiSave('문서.md',new Uint8Array([1]))).rejects.toThrow('disk full');
    expect(calls).toEqual(['save','append','abort']);
  });
});

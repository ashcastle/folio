// @vitest-environment node
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {openNativeDocument, saveNativeDocument} from './document-ipc';
import {MAX_DOCUMENT_BYTES} from './document-format';
import {receiveMobileDocument, withMobileBytes} from './mobile-transfer';

const invoke = vi.hoisted(()=>vi.fn());
vi.mock('@tauri-apps/api/core',()=>({invoke}));

const size=3*128*1024;
const info={name:'검토 자료.xlsx',path:'content://files/document/안건'};
const fixture=(length:number)=>Uint8Array.from({length},(_,i)=>i%251);
const encode=(view:Uint8Array)=>Buffer.from(view).toString('base64');
beforeEach(()=>{invoke.mockReset();});

describe.each([false,true])('Android WebView legacy codecs %s',legacy=>{
  beforeEach(()=>{
    if(!legacy)return;
    const saved=Object.getOwnPropertyDescriptors(Uint8Array.prototype);
    for(const name of ['toBase64','setFromBase64'] as const) {
      if(name in Uint8Array.prototype)Object.defineProperty(Uint8Array.prototype,name,{value:undefined,configurable:true});
    }
    return ()=>{
      for (const key of ['toBase64','setFromBase64']) {
        if(saved[key])Object.defineProperty(Uint8Array.prototype,key,saved[key]);
      }
    };
  });
  it('receives inline, empty and split messages as an exact byte buffer',async()=>{
    for(const length of [0,1,2,3,65535,size,size+1,2*size+1]){
      const bytes=fixture(length);
      let next=size;
      invoke.mockImplementation(async(cmd,args)=>{
        if(cmd==='open_document')return {...info,first:encode(bytes.subarray(0,size)),length,ticket:length>size?3:null};
        expect(cmd).toBe('mobile_document_part');
        expect(args.part).toEqual({action:'read',ticket:3,offset:next});
        const encoded=encode(bytes.subarray(next,next+size));
        next+=size;
        return encoded;
      });
      const result=await openNativeDocument();
      expect(result?.path).toBe(info.path);
      const out=result!.bytes as Uint8Array;
      expect(out.buffer.byteLength).toBe(length);
      expect(Buffer.compare(out,bytes)).toBe(0);
    }
  });

  it('stages only the selected range and commits the complete document once',async()=>{
    const input=fixture(2*size+31).subarray(7,-10);
    const pieces:Buffer[]=[];
    const meta={path:info.path,suggestedName:info.name};
    invoke.mockImplementation(async(cmd,args)=>{
      if(cmd==='save_document'){
        expect(args).toEqual({...meta,bytes:{ticket:17}});
        expect(Buffer.compare(Buffer.concat(pieces),input)).toBe(0);
        return info;
      }
      expect(cmd).toBe('mobile_document_part');
      const {action,ticket,data,offset,length}=args.part;
      expect(action).toBe('append');
      expect(ticket).toBe(pieces.length?17:null);
      expect(offset).toBe(pieces.length*size);
      expect(length).toBe(input.length);
      expect(data.length).toBeLessThanOrEqual(512*1024);
      pieces.push(Buffer.from(data,'base64'));
      return 17;
    });
    expect(await saveNativeDocument({...meta,bytes:input},true)).toEqual(info);
    expect(pieces.map(p=>p.length)).toEqual([size,size,14]);
    expect(invoke).toHaveBeenCalledTimes(4);
  });
});

it('refuses oversized, short or invalid blocks and releases interrupted transfers',async()=>{
  const message={...info,length:size+1,ticket:21,first:encode(fixture(size))};
  invoke.mockResolvedValueOnce('!!!!');
  await expect(receiveMobileDocument(message)).rejects.toThrow('전송');
  expect(invoke).toHaveBeenLastCalledWith('mobile_document_part',{part:{action:'cancel',ticket:21}});
  for(const length of [-1,1.5,MAX_DOCUMENT_BYTES+1]){
    await expect(receiveMobileDocument({...message,length})).rejects.toThrow('전송');
  }
  await expect(receiveMobileDocument({...message,first:'YQ=='})).rejects.toThrow('전송');
  const finish=vi.fn();
  invoke.mockResolvedValueOnce(52).mockRejectedValueOnce(new Error('중단'));
  await expect(withMobileBytes(fixture(size+1),finish)).rejects.toThrow('중단');
  expect(finish).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('mobile_document_part',{part:{action:'cancel',ticket:52}});
  await expect(withMobileBytes(new Uint8Array(MAX_DOCUMENT_BYTES+1),finish)).rejects.toThrow('32MB');
});

it('does not publish a changed ticket and preserves errors from the native picker',async()=>{
  invoke.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
  const finish=vi.fn();
  await expect(withMobileBytes(fixture(size+1),finish)).rejects.toThrow('전송');
  expect(finish).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenLastCalledWith('mobile_document_part',{part:{action:'cancel',ticket:1}});
  invoke.mockResolvedValueOnce(9).mockRejectedValueOnce(new Error('expired'));
  await expect(withMobileBytes(fixture(size),async()=>{throw new Error('권한');})).rejects.toThrow('권한');
});

import {expect,it,vi} from 'vitest';
import {encodeBase64} from './base64';

it('encodes only the visible range with native encoders and with the fallback',()=>{
  const input=Uint8Array.from({length:8192*3+7},(_,i)=>i%256);
  for(const length of [0,1,2,3,8191,8192,8193,8192*3+2]){
    const bytes=input.subarray(5,5+length),expected=Buffer.from(bytes).toString('base64');
    const encoder=vi.fn(function(this:Uint8Array){return Buffer.from(this).toString('base64');});
    Object.defineProperty(bytes,'toBase64',{value:encoder,configurable:true});
    expect(encodeBase64(bytes)).toBe(expected);
    expect(encoder).toHaveBeenCalledOnce();
    Object.defineProperty(bytes,'toBase64',{value:undefined});
    expect(encodeBase64(bytes)).toBe(expected);
  }
});

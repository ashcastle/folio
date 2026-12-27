import {it,expect} from 'vitest';
import {packStudio,unpackStudio} from './studio-pack.mjs';

const header=Buffer.from([0,97,115,109,1,0,0,0]);

it('작은 모듈과 마지막 블록 길이가 다른 병렬 모듈을 바이트 그대로 복원한다',async()=>{
  for(const size of [8,1048585]){
    const input=Buffer.alloc(size,42);
    header.copy(input);
    const packed=await packStudio(input);
    expect(packed.readUInt32LE(8)).toBe(size===8?1:4);
    expect(unpackStudio(packed).equals(input)).toBe(true);
  }
});

it('잘린 헤더, 범위를 벗어난 크기, 누락되거나 남는 압축 데이터를 거부한다',async()=>{
  const bytes=await packStudio(header);
  for(let i=0;i<bytes.length;i++)expect(()=>unpackStudio(bytes.subarray(0,i))).toThrow();
  for(const offset of [0,4,8,12,16]){
    for(const invalid of [0,0xffffffff]){
      const changed=Buffer.from(bytes);
      changed.writeUInt32LE(invalid,offset);
      expect(()=>unpackStudio(changed)).toThrow();
    }
  }
  const trailing=Buffer.concat([bytes,Buffer.from([0])]);
  expect(()=>unpackStudio(trailing)).toThrow();
  trailing.writeUInt32LE(trailing.length-20,16);
  expect(()=>unpackStudio(trailing)).toThrow();
  await expect(packStudio(Buffer.alloc(8))).rejects.toThrow();
});

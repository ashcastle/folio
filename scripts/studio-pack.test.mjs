import {it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {localEngine,packStudio,unpackStudio,unpackStudioAsync,webEngine} from './studio-pack.mjs';
import {expected} from './studio-pins.mjs';
import {checkStudioBuild,installedStudio} from './studio-variants.mjs';

const header=Buffer.from([0,97,115,109,1,0,0,0]);

it('작은 모듈과 마지막 블록 길이가 다른 병렬 모듈을 바이트 그대로 복원한다',async()=>{
  for(const size of [8,1048585]){
    const input=Buffer.alloc(size);
    for(let i=0;i<size;i+=65536)input.fill(i/65536,i,Math.min(size,i+65536));
    header.copy(input);
    const packed=await packStudio(input);
    expect(packed.readUInt32LE(8)).toBe(size===8?1:4);
    expect(unpackStudio(packed).equals(input)).toBe(true);
    expect((await unpackStudioAsync(packed)).equals(input)).toBe(true);
  }
});

it('잘린 헤더, 범위를 벗어난 크기, 누락되거나 남는 압축 데이터를 거부한다',async()=>{
  async function reject(input){
    expect(()=>unpackStudio(input)).toThrow();
    await expect(unpackStudioAsync(input)).rejects.toThrow();
  }
  const bytes=await packStudio(header);
  for(let i=0;i<bytes.length;i++)await reject(bytes.subarray(0,i));
  for(const offset of [0,4,8,12,16]){
    for(const invalid of [0,0xffffffff]){
      const changed=Buffer.from(bytes);
      changed.writeUInt32LE(invalid,offset);
      await reject(changed);
    }
  }
  const trailing=Buffer.concat([bytes,Buffer.from([0])]);
  await reject(trailing);
  trailing.writeUInt32LE(trailing.length-20,16);
  await reject(trailing);
  const short=Buffer.from(bytes);
  short.writeUInt32LE(9,4);short.writeUInt32LE(9,12);
  await reject(short);
  await expect(packStudio(Buffer.alloc(8))).rejects.toThrow();
});

it('편집기 열기를 취소하면 복원 전과 복원 중 모두 작업을 중단한다',async()=>{
  const controller=new AbortController();
  const pending=unpackStudioAsync(await packStudio(header),controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  await expect(unpackStudioAsync(Buffer.alloc(0),controller.signal)).rejects.toMatchObject({name:'AbortError'});
  await expect(localEngine('../solid')).rejects.toThrow('Unexpected editor name');
});

it('선택한 릴리스의 해시와 일치하는 로컬 편집기만 불러온다',async()=>{
  const raw=Buffer.concat([header,Buffer.from([1])]);
  const pack=await packStudio(raw);
  const files={'vendor/studio/solid.ofw':createHash('sha256').update(pack).digest('hex')};
  const folder=await mkdtemp(join(tmpdir(),'folio-pack-'));
  try{
    const path=join(folder,'solid.ofw');
    await writeFile(path,pack);
    await expect(localEngine('texture',{folder,files})).rejects.toThrow('Unlisted editor pack');
    expect((await localEngine('solid',{folder,files})).equals(raw)).toBe(true);
    expect(gunzipSync(await webEngine('solid',9,{folder,files})).equals(raw)).toBe(true);
    await writeFile(path,await packStudio(header));
    await expect(localEngine('solid',{folder,files})).rejects.toThrow('Unexpected pack digest');
  }finally{await rm(folder,{force:true,recursive:true});}
});

it('다른 릴리스로 교체할 때만 바뀌는 팩을 모두 빌드하도록 확인한다',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'folio-upgrade-'));
  try{
    const {manifest}=await installedStudio(folder);
    await expect(checkStudioBuild(['texture'],{folder})).resolves.toBeUndefined();
    await expect(checkStudioBuild(['texture'],{folder,files:manifest.files})).resolves.toBeUndefined();
    const files={...manifest.files},changed=['solid','texture','film','effect'];
    for(const id of changed)files['vendor/studio/'+id+'.ofw']=createHash('sha256').update(id).digest('hex');
    for(const omitted of changed){
      const tools=changed.filter(id=>id!==omitted);
      await expect(checkStudioBuild(tools,{folder,files})).rejects.toThrow('also build '+omitted);
    }
    await expect(checkStudioBuild(['cad'],{folder,files})).rejects.toThrow('--compile');
    await expect(checkStudioBuild(changed,{folder,files})).resolves.toBeUndefined();
    await expect(checkStudioBuild(expected,{folder,files})).resolves.toBeUndefined();
  }finally{await rm(folder,{force:true,recursive:true});}
});

it('첫 병렬 묶음 다음에 오는 블록도 길이와 순서를 확인한다',async()=>{
  const count=8,table=Buffer.alloc(16+4*count);
  const inputs=Array.from({length:count},(_,i)=>Buffer.concat([header,Buffer.from([i])]));
  const blocks=await Promise.all(inputs.map(async input=>(await packStudio(input)).subarray(20)));
  const expected=Buffer.concat(inputs);
  table.write('OFB1');
  table.writeUInt32LE(expected.length,4);
  table.writeUInt32LE(count,8);
  table.writeUInt32LE(inputs[0].length,12);
  blocks.forEach((block,i)=>table.writeUInt32LE(block.length,16+4*i));
  const pack=Buffer.concat([table,...blocks]);
  expect((await unpackStudioAsync(pack)).equals(expected)).toBe(true);
  pack.writeUInt32LE(expected.length-1,4);
  expect(()=>unpackStudio(pack)).toThrow();
  await expect(unpackStudioAsync(pack)).rejects.toThrow();
});

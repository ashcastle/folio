// @vitest-environment node
import {expect,it} from 'vitest';
import {ids,toolFor,tools,documentTools} from './catalog';
import {fileName,packFilm,unpackFilm,prepareModule} from './files';

import {gzipSync} from 'node:zlib';

it('편집기 로딩에서 닫은 탭과 크기 한도를 벗어난 압축 파일을 거절한다',async()=>{
  const controller=new AbortController();
  const bytes=new Uint8Array(gzipSync(Uint8Array.of(0,97,115,109,1,0,0,0)));
  const packet=await prepareModule(bytes,controller.signal);
  expect(packet).toBe(bytes.buffer);
  const big=bytes.slice();
  big.fill(255,-4);
  await expect(prepareModule(big,controller.signal)).rejects.toThrow(/손상/);
  await expect(prepareModule(bytes.slice(0,12),controller.signal)).rejects.toThrow(/손상/);
  controller.abort();
  await expect(prepareModule(bytes,controller.signal)).rejects.toMatchObject({name:'AbortError'});
});

const project={name:'테스트.fcproj',bytes:new TextEncoder().encode('{"duration":3}').buffer};
const source=new File([new Uint8Array([0,1,254,255])],'소스 영상.mp4');
it('routes by extension, preserves document types and makes ambiguous defaults explicit',()=>{
  expect(ids).toHaveLength(17);
  for(const tool of documentTools)expect(toolFor('x.'+tools[tool].formats.split(' ')[0])).toBeUndefined();
  for(const tool of ids.filter(t=>!documentTools.includes(t)))expect(toolFor('x.'+tools[tool].formats.split(' ')[0])).toBe(tool);
  expect(toolFor('원이미지.PSD')).toBe('photo');
  expect(toolFor('사진.편집.fcPKG')).toBe('film');
  expect(toolFor('도면.dxf')).toBe('cad');
  expect(toolFor('시안.glb')).toBe('solid');
  expect(toolFor('녹음.WAV')).toBe('sound');
  for(const ext of ['docx','pptx','xlsx','hwpx','hwp','md','pdf','html','csv','txt','app'])expect(toolFor('a.'+ext)).toBeUndefined();
});
it('reopens an Folio film package with the same media and edit data',async()=>{
  const saved=await packFilm(project,[source]);
  expect(saved.name).toBe('테스트.fcpkg');
  const result=await unpackFilm(new Blob([saved.bytes]));
  expect(result.project.name).toBe(project.name);
  expect(await result.project.arrayBuffer()).toEqual(project.bytes);
  expect(result.sources[0].name).toBe(source.name);
  expect(await result.sources[0].arrayBuffer()).toEqual(await source.arrayBuffer());
});
it('rejects duplicate, malformed, truncated or padded packages',async()=>{
  await expect(packFilm(project,[source,source])).rejects.toThrow();
  const saved=await packFilm(project,[source]);
  for(const data of [new Blob([new Uint8Array(80)]),new Blob([saved.bytes.slice(0,-1)]),new Blob([saved.bytes,'x'])])
    await expect(unpackFilm(data)).rejects.toThrow();
  const mismatch=saved.bytes.slice(0);
  new DataView(mismatch).setUint32(8,0xffffffff,true);
  await expect(unpackFilm(new Blob([mismatch]))).rejects.toThrow();
  expect(fileName('/folder/path/한글.sc')).toBe('한글.sc');
  expect(()=>fileName('.hidden.sc')).toThrow();
});

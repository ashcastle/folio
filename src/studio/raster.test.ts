import {it,expect} from 'vitest';
import {stripRasterTags} from './raster';

const bytes=(...parts:(number|string)[])=>new Uint8Array(parts.flatMap(p=>
  typeof p==='string'?Array.from(new TextEncoder().encode(p)):[p]));

it('JPEG의 EXIF·IPTC·주석을 지우고 색상 및 압축 데이터를 보존한다',()=>{
  const start=bytes(255,216,255,224,0,6,'JFIF'),icc=bytes(255,226,0,5,'ICC');
  const metadata=bytes(255,225,0,6,'Exif',255,237,0,6,'IPTC',255,254,0,5,'Com');
  const end=bytes(255,218,0,4,0,0,34,255,0,225,'Exif',255,217);
  const combined=new Uint8Array([7,...start,...metadata,...icc,...end,7]);
  const result=stripRasterTags(combined.subarray(1,-1),'jpg');
  expect(result).toEqual(new Uint8Array([...start,...icc,...end]));
  expect(stripRasterTags(result,'jpg')).toBe(result);
  expect(()=>stripRasterTags(result.slice(0,-1),'jpg')).toThrow();
  expect(()=>stripRasterTags(bytes(255,216,255,225,255,255,...end),'jpg')).toThrow();
});

it('PNG의 텍스트·EXIF·시간 청크만 제거하고 IDAT와 CRC는 바꾸지 않는다',()=>{
  const start=bytes(137,80,78,71,13,10,26,10);
  const chunk=(name:string)=>bytes(0,0,0,4,name,'data',1,2,3,4);
  const kept=bytes(...chunk('IHDR'),...chunk('sRGB'),...chunk('IDAT'));
  const end=bytes(0,0,0,0,'IEND',0,0,0,0);
  const tags=['tEXt','zTXt','iTXt','eXIf','tIME'].flatMap(t=>Array.from(chunk(t)));
  const result=stripRasterTags(bytes(...start,...tags,...kept,...end),'png');
  expect(result).toEqual(bytes(...start,...kept,...end));
  expect(stripRasterTags(result,'png')).toBe(result);
  for(let n=0;n<result.length;n++)expect(()=>stripRasterTags(result.slice(0,n),'png')).toThrow();
});

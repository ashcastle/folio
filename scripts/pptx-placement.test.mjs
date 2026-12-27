import {it,expect} from 'vitest';
import {artworkBounds} from './pptx-placement.mjs';

it('제목과 부제목을 피해 원래 비율로 삽입하고 배경 도형과 유효하지 않은 좌표를 무시한다',()=>{
  const box={x:55,y:160,w:820,h:84},subtitle={x:55,y:250,w:820,h:45};
  const inserted=artworkBounds(960,540,960,360,[{x:0,y:0,w:960,h:540},box,null,{x:10,y:NaN,w:30,h:90},subtitle]);
  expect(inserted).toEqual(artworkBounds(960,540,960,360,[box,subtitle]));
  expect(inserted.y).toBeGreaterThan(subtitle.y+subtitle.h);
  expect(inserted.x).toBeGreaterThan(0);
  expect(inserted.y+inserted.h).toBeLessThan(540);
  expect(Math.abs(inserted.w-inserted.h*960/360)).toBeLessThan(2);
});
it('좁은 세로 칸에 맞추고 빈 자리가 없는 슬라이드도 편집 화면 안에서 이동 가능하다',()=>{
  const shape={x:80,y:0,w:900,h:1600};
  const a=artworkBounds(1440,1600,200,500,[shape]);
  expect(a.x).toBeGreaterThan(980);
  expect(a.x+a.w).toBeLessThan(1440);
  const b=artworkBounds(1440,1600,200,500,[shape,{x:900,y:0,w:540,h:1600}]);
  expect(b).toMatchObject({w:512,h:1280});
  expect(b.x+b.w/2).toBe(720);
  expect(b.y+b.h/2).toBe(800);
});

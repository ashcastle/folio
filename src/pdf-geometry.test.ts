import {describe,expect,it} from 'vitest';
import {markMatrix,pdfBox,resizedMark,scaleFromCorner,viewBox,viewSize} from './pdf-geometry';
import type {PdfMark} from './pdf-types';

describe('cropped and rotated PDF annotations',()=>{
  for(const rotation of [0,90,180,270] as const){
    const page={sourceIndex:0,x:43.5,y:-77,width:531,height:794,rotation};
    const box={x:35,y:90,width:200,height:73};
    const mark:PdfMark={sourceIndex:0,kind:'image',id:'image',text:'',fontSize:12,color:'#000000',counterRotation:rotation,...pdfBox(page,box)};
    it(rotation+'° aligns the appearance, mouse and page viewport',()=>{
      expect(viewBox(page,mark)).toEqual(box);
      const [a,b,c,d,e,f]=markMatrix(mark);
      for(const [u,v] of [[0,0],[200,0],[0,73],[200,73]]) {
        const location={x:mark.x+a*u+c*v+e,y:mark.y+b*u+d*v+f,width:0,height:0};
        expect(viewBox(page,location)).toEqual({x:box.x+u,y:box.y+box.height-v,width:0,height:0});
      }
    });
    it(rotation+'° follows the corner on long thin marks even with off-axis motion',()=>{
      // A short edge once dominated the gesture. A 6 pt wobble could
      // shrink an underline by 60% while the user was making it longer.
      for(const [width,height,mx,my] of [[200,10,40,-6],[10,200,-6,40],[220,22,124,84]]){
        const original={...box,width,height};
        const ink={...mark,...pdfBox(page,original)};
        const point=(dx:number,dy:number)=>pdfBox(page,{x:box.x+width+dx,y:box.y+height+dy,width:0,height:0});
        const start=point(0,0),end=point(mx,my);
        const moved=scaleFromCorner(ink,page,end.x-start.x,end.y-start.y);
        const after=viewBox(page,moved);
        expect(after.x).toBeCloseTo(box.x);expect(after.y).toBeCloseTo(box.y);
        expect(after.width/after.height).toBeCloseTo(width/height);
        expect(after.width).toBeGreaterThan(width);
        expect(Math.abs(Math.max(after.width,after.height)-Math.max(width+mx,height+my))).toBeLessThan(9);
        const errorX=after.width-width-mx,errorY=after.height-height-my;
        // The constrained handle is the closest point on the diagonal.
        expect(errorX*width+errorY*height).toBeCloseTo(0,6);
      }
    });
    it(rotation+'° does not resize on motion perpendicular to the diagonal',()=>{
      const square={...mark,...pdfBox(page,{...box,width:84,height:84})};
      const a=pdfBox(page,{x:60,y:120,width:0,height:0});
      const b=pdfBox(page,{x:70,y:110,width:0,height:0});
      expect(scaleFromCorner(square,page,b.x-a.x,b.y-a.y)).toBe(square);
    });
    it(rotation+'° resizes from the top left, preserves aspect ratio and respects page bounds',()=>{
      const start=pdfBox(page,{x:235,y:163,width:0,height:0});
      const end=pdfBox(page,{x:335,y:199.5,width:0,height:0});
      const resized=scaleFromCorner(mark,page,end.x-start.x,end.y-start.y);
      expect(viewBox(page,resized)).toEqual({...box,width:300,height:109.5});
      expect(resizedMark(mark,page,300,109.5)).toEqual(resized);
      const limit=scaleFromCorner(mark,page,1000*(end.x-start.x),1000*(end.y-start.y));
      const {x,y,width,height}=viewBox(page,limit);
      expect(x).toBeCloseTo(box.x);expect(y).toBeCloseTo(box.y);
      expect(width/height).toBeCloseTo(200/73);
      expect(x+width).toBeLessThanOrEqual(viewSize(page,rotation).width+.001);
      expect(y+height).toBeLessThanOrEqual(viewSize(page,rotation).height+.001);
    });
  }
});

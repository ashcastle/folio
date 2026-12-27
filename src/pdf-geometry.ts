import type { PdfMark, PdfPageInfo, PdfRotation } from './pdf-types';

export type Box = Pick<PdfMark, 'x'|'y'|'width'|'height'>;
type Size = Pick<Box, 'width'|'height'>;

export function viewSize({width,height}:Size, rotation:PdfRotation) {
  return rotation % 180 ? {width:height,height:width} : {width,height};
}

// Coordinates on the cropped page in display points, from its top left.
// Use the same conversion for mouse placement and for AI preview rectangles.
export function viewBox(page:PdfPageInfo, box:Box, rotation:PdfRotation = page.rotation):Box {
  const x=box.x-page.x, y=box.y-page.y, right=page.width-x-box.width, top=page.height-y-box.height;
  const size=viewSize(box,rotation);
  switch(rotation){
    case 0:return {x,y:top,...size};
    case 90:return {x:y,y:x,...size};
    case 180:return {x:right,y,...size};
    case 270:return {x:top,y:right,...size};
  }
}

export function pdfBox(page:PdfPageInfo, box:Box, rotation:PdfRotation = page.rotation):Box {
  const {x,y}=box, size=viewSize(box,rotation), right=page.x+page.width-size.width, top=page.y+page.height-size.height;
  switch(rotation){
    case 0:return {x:page.x+x,y:top-y,...size};
    case 90:return {x:page.x+y,y:page.y+x,...size};
    case 180:return {x:right-x,y:page.y+y,...size};
    case 270:return {x:right-y,y:top-x,...size};
  }
}

// Map a glyph or picture's local bottom-left coordinate system to its physical
// PDF rectangle. Subsequent page rotations still turn the page and marks together.
export function markMatrix({width:w,height:h,counterRotation:r=0}:Pick<PdfMark,'width'|'height'|'counterRotation'>):[number,number,number,number,number,number] {
  switch(r){
    case 0:return [1,0,0,1,0,0];
    case 90:return [0,1,-1,0,w,0];
    case 180:return [-1,0,0,-1,w,h];
    case 270:return [0,-1,1,0,0,h];
  }
}

export function resizedMark(mark:PdfMark,page:PdfPageInfo,width:number,height:number):PdfMark {
  const rotation=mark.counterRotation??0;
  const rect=viewBox(page,mark,rotation);
  return {...mark,...pdfBox(page,{...rect,width,height},rotation)};
}

export function scaleFromCorner(mark:PdfMark,page:PdfPageInfo,dx:number,dy:number):PdfMark {
  const rotation=mark.counterRotation??0;
  const bounds=viewSize(page,rotation),box=viewBox(page,mark,rotation);
  const [a,b,c,d]=markMatrix(mark);
  // Project the pointer onto the rotated handle diagonal. Dividing by each
  // side separately amplifies tiny sideways motions on long, thin ink marks.
  const along=((a*dx+b*dy)*box.width-(c*dx+d*dy)*box.height)/(box.width**2+box.height**2);
  const minFactor=Math.max(1/box.width,1/box.height);
  const maxFactor=Math.min((bounds.width-box.x)/box.width,(bounds.height-box.y)/box.height);
  const factor=Math.min(maxFactor,Math.max(minFactor,1+along));
  // Preserve the original PDF coordinates on a no-op, including at page edges.
  if (Math.abs(factor-1)<1e-12) return mark;
  return resizedMark(mark,page,box.width*factor,box.height*factor);
}

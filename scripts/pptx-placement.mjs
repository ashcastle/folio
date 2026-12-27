// Keep this function self contained. The version-pinned PPTX adapter embeds
// its source so the editor and geometry checks use exactly the same code.
export function artworkBounds(slideWidth,slideHeight,width,height,shapes) {
  const gutter=Math.min(slideWidth,slideHeight)*.035;
  const frame={x:gutter,y:gutter,r:slideWidth-gutter,b:slideHeight-gutter};
  const scale=box=>Math.min((box.r-box.x)/width,(box.b-box.y)/height);
  const maximum=.8*Math.min(slideWidth/width,slideHeight/height);
  const place=(box,s)=>{
    const w=Math.max(1,Math.round(width*s)),h=Math.max(1,Math.round(height*s));
    return {x:Math.round((box.x+box.r-w)/2),y:Math.round((box.y+box.b-h)/2),w,h};
  };
  let free=[frame];
  // Split available rectangles around each occupied shape. Drop duplicates
  // and keep the best candidates bounded even with many slide elements.
  for(const item of shapes){
    if(!item||![item.x,item.y,item.w,item.h].every(Number.isFinite)||item.w<=0||item.h<=0)continue;
    if(item.w>=.98*slideWidth&&item.h>=.98*slideHeight)continue;
    const left=item.x-gutter,top=item.y-gutter,right=item.x+item.w+gutter,bottom=item.y+item.h+gutter;
    const next=new Map();
    const keep=rect=>{if(scale(rect)>0)next.set([rect.x,rect.y,rect.r,rect.b].join(','),rect);};
    for(const box of free){
      if(left>=box.r||top>=box.b||right<=box.x||bottom<=box.y){keep(box);continue;}
      keep({...box,r:left});keep({...box,x:right});keep({...box,b:top});keep({...box,y:bottom});
    }
    free=[...next.values()].sort((a,b)=>scale(b)-scale(a)).slice(0,48);
    if(!free.length)break;
  }
  // A dense slide may have no legible empty region. Use the editor's
  // ordinary, selected picture placement so it can still be repositioned.
  if(!free.length||scale(free[0])<.14*maximum)return place(frame,maximum);
  return place(free[0],Math.min(scale(free[0]),maximum));
}


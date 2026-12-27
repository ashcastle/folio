export interface PdfImageAsset { data: string; width: number; height: number }
export type StampMode = 'red' | 'white';

/** Remove paper without replacing existing transparency; keep antialiased edges. */
export function removeStampBackground(pixels:Uint8ClampedArray,mode:StampMode,threshold:number){
  const output=new Uint8ClampedArray(pixels),cut=Math.max(100,Math.min(250,threshold));
  for(let i=0;i<output.length;i+=4){
    const [r,g,b]=output.subarray(i,i+3);
    const opacity=mode==='red'?Math.max(0,Math.min(1,(r-Math.max(g,b)-(250-cut)/2-8)/45)):Math.max(0,Math.min(1,(cut-Math.min(r,g,b))/30));
    output[i+3]=Math.round(output[i+3]*opacity);
    // Undo white-paper blending at retained edges to prevent a pale halo.
    if(opacity>0&&opacity<1)for(let c=0;c<3;c++)output[i+c]=Math.max(0,Math.min(255,Math.round((output[i+c]-255*(1-opacity))/opacity)));
  }
  return output;
}
export function imageBytes(data:string):Uint8Array{
  if(!/^data:image\/(?:png|jpeg);base64,[a-z\d+/]+={0,2}$/i.test(data)||data.length>6_000_000)throw new Error('사진은 PNG/JPEG로 4MB 이하로 넣어 주세요.');
  const bytes=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),c=>c.charCodeAt(0));
  const png=bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71, jpeg=bytes[0]===255&&bytes[1]===216;
  if(!bytes.length||bytes.length>4_000_000||!(data.startsWith('data:image/png;')?png:jpeg))throw new Error('올바른 PNG/JPEG 사진이 아닙니다.');
  return bytes;
}
export async function decodeImage(data:string):Promise<HTMLImageElement>{
  const image=new Image();await new Promise<void>((resolve,reject)=>{image.onload=()=>resolve();image.onerror=()=>reject(new Error('사진을 읽을 수 없습니다. PNG·JPEG·WebP 사진을 선택하세요.'));image.src=data;});return image;
}
export async function readPdfImage(file:File):Promise<PdfImageAsset>{
  if(!file.size||file.size>10*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('10MB 이하 PNG·JPEG·WebP 사진을 선택하세요.');
  const url=URL.createObjectURL(file);
  try{
    const image=await decodeImage(url);
    if(!image.naturalWidth||image.naturalWidth*image.naturalHeight>40_000_000)throw new Error('사진은 4천만 화소 이하로 선택하세요.');
    const ratio=Math.min(1,1600/Math.max(image.naturalWidth,image.naturalHeight)),canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('사진을 처리할 수 없습니다.');ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const data=canvas.toDataURL(file.type==='image/jpeg'?'image/jpeg':'image/png',.9);imageBytes(data);
    return {data,width:canvas.width,height:canvas.height};
  }finally{URL.revokeObjectURL(url);}
}
export async function prepareStamp(asset:PdfImageAsset,mode:StampMode,threshold:number):Promise<PdfImageAsset>{
  const image=await decodeImage(asset.data),canvas=document.createElement('canvas');canvas.width=asset.width;canvas.height=asset.height;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('인감을 처리할 수 없습니다.');ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);pixels.data.set(removeStampBackground(pixels.data,mode,threshold));
  let left=canvas.width,top=canvas.height,right=-1,bottom=-1;
  for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++)if(pixels.data[(y*canvas.width+x)*4+3]>16){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
  if(right<left)throw new Error('남는 인감이 없습니다. 배경 제거 방식을 바꾸거나 밝기 기준을 높여 주세요.');
  ctx.putImageData(pixels,0,0);left=Math.max(0,left-2);top=Math.max(0,top-2);right=Math.min(canvas.width-1,right+2);bottom=Math.min(canvas.height-1,bottom+2);
  const crop=document.createElement('canvas');crop.width=right-left+1;crop.height=bottom-top+1;crop.getContext('2d')!.drawImage(canvas,left,top,crop.width,crop.height,0,0,crop.width,crop.height);
  const data=crop.toDataURL('image/png');imageBytes(data);return{data,width:crop.width,height:crop.height};
}

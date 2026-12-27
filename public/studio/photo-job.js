// Joined to the pinned photo glue by the frame, under the frame's CSP.
// The module is instantiated lazily. Only full editor commands need a session.
let initialized,compiled;

// Admit only bounded, 8-bit baseline/progressive JPEGs. Unusual precision,
// ICC profiles, dependent views and CMYK go to the document renderer.
function simpleJPEG(header){
  const b=new DataView(header);
  if(header.byteLength<12||b.getUint16(0)!==0xffd8)return;
  let start=2,width=0,height=0;
  while(start+4<header.byteLength){
    if(b.getUint8(start++)!==255)return;
    while(start<header.byteLength&&b.getUint8(start)===255)start++;
    if(start+3>header.byteLength)return;
    const mark=b.getUint8(start++),n=b.getUint16(start);
    if(n<2||start+n>header.byteLength)return;
    if(mark===0xda){
      if(width&&height&&width*height<=48000000)return [width,height];
      return;
    }
    if(mark===0xc0||mark===0xc2){
      if(width||n<8||b.getUint8(start+2)!==8||![1,3].includes(b.getUint8(start+7)))return;
      width=b.getUint16(start+5);height=b.getUint16(start+3);
    }else if(mark===0xe2||mark===0xee||(mark<0xd0&&mark!==0xc4))return;
    start+=n;
  }
}
async function raster(file,options){
  if(!options.fast||options.steps?.length!==0||!options.strip||!/^image\/jpeg$/i.test(file.type)
      ||!['png','jpg'].includes(options.format)||!Array.isArray(options.sizes)||!options.sizes.length
      ||options.sizes.length>4||options.sizes.some(v=>!Number.isInteger(v)||v<0||v>16384)
      ||typeof OffscreenCanvas!=='function'||!OffscreenCanvas.prototype.convertToBlob
      ||typeof createImageBitmap!=='function')return;
  const shape=simpleJPEG(await file.slice(0,262144).arrayBuffer());
  if(!shape)return;
  // Honor EXIF orientation. Never resample a previous output, copy EXIF/GPS
  // or silently save PNG bytes with a JPEG extension.
  const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
  let canvas;
  try{
    const w=bitmap.width,h=bitmap.height;
    if(w*h!==shape[0]*shape[1])return;
    const type=options.format==='jpg'?'image/jpeg':'image/png';
    const value=[];
    let total=0;
    for(const px of options.sizes){
      const ratio=px?Math.min(1,px/Math.max(w,h)):1;
      const width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio));
      canvas=new OffscreenCanvas(width,height);
      const ctx=canvas.getContext('2d',{alpha:false,colorSpace:'srgb'});
      if(!ctx)return;
      ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
      ctx.drawImage(bitmap,0,0,width,height);
      const blob=await canvas.convertToBlob({type,quality:options.quality/100});
      canvas.width=1;canvas.height=1;
      if(blob.type!==type||!blob.size||(total+=blob.size)>256*1024*1024)return;
      value.push({width,height,bytes:await blob.arrayBuffer(),warning:'',fast:true});
    }
    return value;
  }finally{
    bitmap.close();if(canvas){canvas.width=1;canvas.height=1;}
  }
}
self.onmessage=async({data})=>{
  const {module,seq,file,options}=data;
  try{
    compiled??=module;
    let value=data.slow?null:await raster(file,options).catch(()=>null);
    if(!value){
      if(!compiled){self.postMessage({seq,needModule:true});return;}
      initialized??=OfficerEngine.default({module_or_path:compiled});
      await initialized;
      const input=new Uint8Array(await file.arrayBuffer());
      const rows=OfficerEngine.officerBatch(file.name,input,JSON.stringify(options));
      value=rows.map(([width,height,pixels,warning])=>{
        const bytes=pixels.byteOffset||pixels.buffer.byteLength!==pixels.byteLength?pixels.slice().buffer:pixels.buffer;
        return {width,height,bytes,warning};
      });
    }
    self.postMessage({seq,value},value.map(obj=>obj.bytes));
  }catch(e){
    self.postMessage({seq,error:String(e?.message||e).slice(0,320),restart:e instanceof WebAssembly.RuntimeError});
  }
};

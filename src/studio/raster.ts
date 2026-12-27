// Only for fresh, flattened exports. ImageIO and canvas encoders can add
// their own metadata even when no properties were copied from the source.
// Never touch compressed pixels, color profiles, or the original file.
export function stripRasterTags(bytes:Uint8Array<ArrayBuffer>,format:'jpg'|'png'):Uint8Array<ArrayBuffer> {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const bad=():never=>{throw Error('사진의 메타데이터를 정리할 수 없습니다.');};
  const removed:[number,number][]=[];
  const omit=(start:number,end:number)=>{
    if(removed.length>=1024)bad();
    removed.push([start,end]);
  };
  if(format==='jpg'){
    if(bytes.length<12||view.getUint16(0)!==0xffd8||view.getUint16(bytes.length-2)!==0xffd9)bad();
    let offset=2;
    for(;;){
      const start=offset;
      if(bytes[offset++]!==255)bad();
      while(bytes[offset]===255)offset++;
      if(offset+3>bytes.length)bad();
      const tag=bytes[offset++],size=view.getUint16(offset);
      if(size<2||offset+size>bytes.length-2)bad();
      if(tag===0xda)break;
      offset+=size;
      // APP1 (EXIF/XMP), APP13 (IPTC), COM. Keep JFIF, ICC and Adobe color.
      if(tag===0xe1||tag===0xed||tag===0xfe)omit(start,offset);
    }
  }else{
    if(bytes.length<20||view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a)bad();
    let offset=8;
    for(;;){
      if(offset+12>bytes.length)bad();
      const end=offset+12+view.getUint32(offset);
      if(end>bytes.length)bad();
      const name=String.fromCharCode(...bytes.subarray(offset+4,offset+8));
      if(name==='IEND'){
        if(end!==bytes.length||end-offset!==12)bad();
        break;
      }
      if(name==='eXIf'||name==='tEXt'||name==='zTXt'||name==='iTXt'||name==='tIME')omit(offset,end);
      offset=end;
    }
  }
  if(!removed.length)return bytes;
  const output=new Uint8Array(bytes.length-removed.reduce((n,[a,b])=>n+b-a,0));
  let from=0,to=0;
  for(const [a,b] of removed){
    output.set(bytes.subarray(from,a),to);to+=a-from;from=b;
  }
  output.set(bytes.subarray(from),to);
  return output;
}

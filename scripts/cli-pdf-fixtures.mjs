// Synthetic input only. Every page has a different physical orientation and
// the same displayed size. A small green fiducial rotates with the page.
import {PDFDocument,PDFName,degrees,rgb} from 'pdf-lib';
import upng from '@pdf-lib/upng';
import {writeFile,readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
const png=upng.default??upng;
export const label='한글 닭값 꽃잎 읽기'.normalize('NFD');
export const rotations=[0,90,180,270];
export function pixels(data){
  const image=png.decode(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
  const rgba=new Uint8Array(png.toRGBA8(image)[0]);
  return (x,y)=>Array.from(rgba.slice(4*(y*image.width+x),4*(y*image.width+x)+3));
}
export async function markFixture(root){
  const doc=await PDFDocument.create();
  for(const angle of rotations){
    const [width,height]=angle%180?[480,620]:[620,480];
    const page=doc.addPage([width+72,height+96]);
    page.setCropBox(31,52,width,height);page.setRotation(degrees(angle));
    page.drawRectangle({x:31,y:52,width,height,color:rgb(.96,.96,.9)});
    page.drawRectangle({x:38,y:60,width:25,height:12,color:rgb(.1,.6,.46)});
  }
  const path='회전원본.pdf',output='편집표시.pdf';
  await writeFile(join(root,path),await doc.save());
  doc.catalog.set(PDFName.of('Perms'),doc.context.obj({}));
  await writeFile(join(root,'서명보호.pdf'),await doc.save());
  const buffer=new Uint8Array(240*120*4).fill(255);
  for(let y=0;y<120;y++)for(let x=0;x<240;x++){
    const inset=Math.min(x,y,239-x,119-y);
    if(inset>=6&&inset<13||x>100&&x<140&&y>28&&y<92||y>50&&y<70&&x>65&&x<175)
      buffer.set([198,34,29],(y*240+x)*4);
    if(x>22&&x<43&&y>22&&y<43)buffer.set([20,20,20],(y*240+x)*4);
  }
  await writeFile(join(root,'붉은 연습.png'),new Uint8Array(png.encode([buffer.buffer],240,120,0)));
  const changes=rotations.flatMap((_,index)=>{
    const page=index+1;
    return [
      {page,kind:'text',x:10,y:10,width:78,height:15,fontSize:26,text:label},
      {page,kind:'highlight',x:39,y:35,width:34,height:26},
      {page,kind:'image',x:40,y:36,width:32,height:24,path:'붉은 연습.png',background:'red'},
      {page,kind:'ink',x:25,y:86,width:37,height:7,lineWidth:3,points:[{x:0,y:16},{x:35,y:90},{x:100,y:26}]}
    ];
  });
  return {path,output,changes};
}
export async function renderMarkedFixture(binary){
  const root=await mkdtemp(join(tmpdir(),'officer-roundtrip-'));
  try{
    const params=await markFixture(root);
    const result=JSON.parse(execFileSync(resolve(binary),['call','officer_pdf_edit','-','--root',root],
      {input:JSON.stringify(params),encoding:'utf8',timeout:90000}));
    if(!result.ok||result.result.total!==16)throw Error('Synthetic PDF annotation creation failed');
    return await readFile(join(root,params.output));
  }finally{await rm(root,{force:true,recursive:true});}
}

import {PDFDocument} from 'pdf-lib';
import {readPdfImage,prepareStamp,decodeImage} from '../src/pdf-image';
import {savedStamps,saveStamp,deleteStamp} from '../src/pdf-stamps';
import {openPdf,exportPdf} from '../src/pdf-codec';
export async function run(){
 const checks:string[]=[],errors:string[]=[];
 const assert=(condition:unknown,description:string)=>{if(!condition)throw new Error(description);checks.push(description);};
 const canvas=document.createElement('canvas');canvas.width=420;canvas.height=280;const ctx=canvas.getContext('2d')!;
 ctx.fillStyle='#faf7f2';ctx.fillRect(0,0,420,280);ctx.strokeStyle='#ba121d';ctx.lineWidth=9;ctx.beginPath();ctx.arc(210,140,85,0,Math.PI*2);ctx.stroke();ctx.fillStyle='#ba121d';ctx.font='bold 26px sans-serif';ctx.fillText('TEST',175,149);
 const raw=canvas.toDataURL('image/png'),blob=await(await fetch(raw)).blob(),asset=await readPdfImage(new File([blob],'인감-검증.png',{type:'image/png'}));
 const stamp=await prepareStamp(asset,'red',220),image=await decodeImage(stamp.data);canvas.width=stamp.width;canvas.height=stamp.height;ctx.drawImage(image,0,0);
 const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;let clear=0,ink=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]===0)clear++;if(pixels[i]>128)ink++;}
 assert(clear>pixels.length/8&&ink>100,'배경 투명화 및 붉은 인감 유지');assert(stamp.width<asset.width&&stamp.height<asset.height,'인감 영역 자동 자르기');
 const saved={...stamp,id:'webkit-test',name:'테스트 인감',createdAt:Date.now()};await saveStamp(saved);const loaded=await savedStamps();assert(loaded.some(s=>s.id===saved.id&&s.data===stamp.data),'IndexedDB 인감 저장 및 별도 트랜잭션 재읽기');await deleteStamp(saved.id);assert(!(await savedStamps()).some(s=>s.id===saved.id),'인감 보관함 삭제');
 const doc=await PDFDocument.create();doc.addPage([500,500]);const source=await doc.save(),model=await openPdf(source);
 const marks=[{id:'stamp',sourceIndex:0,kind:'image' as const,x:60,y:280,width:100,height:100*stamp.height/stamp.width,text:'',fontSize:12,color:'#000000',imageData:stamp.data},{id:'photo',sourceIndex:0,kind:'image' as const,x:260,y:250,width:180,height:120,text:'',fontSize:12,color:'#000000',imageData:raw},{id:'ink',sourceIndex:0,kind:'ink' as const,x:70,y:100,width:330,height:80,text:'',fontSize:12,color:'#1247bc',points:[[.05,.2],[.25,.8],[.45,.3],[.7,.9],[.95,.2]] as [number,number][],lineWidth:4}];
 const bytes=await exportPdf(model,{pages:model.pages,marks}),reopened=await openPdf(bytes);const canonical=(value:unknown)=>JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);assert(canonical(reopened.marks)===canonical(marks),'WebKit 사진·인감·그리기 저장 후 재열기');assert(!reopened.warnings.length,'사진 리소스 무결성 검사');
 return{engine:'macOS WKWebView',checks,errors,artifacts:{'source-stamp.png':raw.split(',')[1],'transparent-stamp.png':stamp.data.split(',')[1],'photos-stamp-ink.pdf':btoa(String.fromCharCode(...bytes))}};
}

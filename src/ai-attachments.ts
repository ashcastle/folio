import type { AiImage } from './ai';
import type { JSONContent } from '@tiptap/core';
import { loadPdfRuntime } from './pdf-runtime';

export const AI_ATTACHMENT_ACCEPT = '.png,.jpg,.jpeg,.webp,.pdf,.docx,.hwp,.hwpx,.xlsx,.xls,.csv,.txt,.md,.json';
export type AiAttachment = { id:string; name:string; size:number; text?:string; image?:AiImage; notice?:string };
const bytesOf = (value:string) => new TextEncoder().encode(value).length;
export function limitReferenceText(value:string, limit=50_000):{text:string;notice?:string} {
  const clean=value.replace(/\u0000/g,'').trim(),bytes=new TextEncoder().encode(clean);
  if(!clean)throw new Error('읽을 수 있는 텍스트가 없습니다. 스캔 문서는 페이지를 이미지로 첨부하세요.');
  if(bytes.length<=limit)return {text:clean};
  let text=new TextDecoder().decode(bytes.subarray(0,limit));if(text.endsWith('\ufffd'))text=text.slice(0,-1);
  return {text,notice:`앞부분 ${limit.toLocaleString()}바이트만 포함 · 나머지 생략`};
}
function plain(node:JSONContent):string {
  if(node.text)return node.text;if(node.type==='hardBreak')return '\n';
  return (node.content??[]).map(plain).join(node.type==='tableRow'?' | ':['doc','table','tableCell','tableHeader','bulletList','orderedList','listItem'].includes(node.type??'')?'\n':'');
}
export async function readAttachmentBytes(file:File):Promise<Uint8Array> {
  if(file.arrayBuffer)return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(new Uint8Array(reader.result as ArrayBuffer));reader.onerror=()=>reject(new Error('파일을 읽을 수 없습니다.'));reader.readAsArrayBuffer(file);});
}
function base64(bytes:Uint8Array):string {let value='';for(let i=0;i<bytes.length;i+=32768)value+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(value);}
export function imageAttachment(bytes:Uint8Array,name:string):AiImage {
  if(bytes.length>5*1024*1024)throw new Error('이미지는 한 개당 5 MB 이하여야 합니다.');
  const head=String.fromCharCode(...bytes.subarray(0,12));
  const mimeType=head.startsWith('\x89PNG\r\n\x1a\n')?'image/png':head.startsWith('\xff\xd8\xff')?'image/jpeg':head.startsWith('RIFF')&&head.slice(8)==='WEBP'?'image/webp':undefined;
  if(!mimeType)throw new Error('PNG, JPEG, WebP 이미지 파일을 선택하세요.');
  return {name,mimeType,data:base64(bytes)};
}
async function pdfText(bytes:Uint8Array):Promise<string> {
  const pdf=await loadPdfRuntime();
  const task=pdf.getDocument({data:bytes.slice(),disableFontFace:true,enableXfa:false,useWasm:false,stopAtErrors:true});
  try {
    const doc=await task.promise;let result='';
    if(doc.numPages>100)throw new Error('PDF는 100쪽 이하로 나누어 첨부하세요.');
    for(let i=1;i<=doc.numPages;i++){
      const page=await doc.getPage(i),content=await page.getTextContent();
      result+=`\n[${i}쪽]\n`+content.items.map(item=>'str' in item?item.str+(item.hasEOL?'\n':' '):'').join('');
      page.cleanup();if(new TextEncoder().encode(result).length>50_000){result+='\n[나머지 PDF 페이지 생략]';break;}
    }
    if(!result.replace(/\[\d+쪽\]/g,'').trim())throw new Error('스캔 PDF에는 읽을 수 있는 텍스트가 없습니다. 필요한 페이지를 이미지로 첨부하세요.');
    return result;
  }finally{await task.destroy();}
}
async function spreadsheetText(bytes:Uint8Array):Promise<string> {
  const XLSX=await import('xlsx'),book=XLSX.read(bytes,{type:'array',sheetRows:1001});
  const sections:string[]=[];let count=0,truncated=false;
  for(const name of book.SheetNames){
    const sheet=book.Sheets[name],lines:string[]=[];
    if(sheet['!fullref'])truncated=true;
    for(const key of Object.keys(sheet)){
      if(key.startsWith('!'))continue;if(++count>10000){truncated=true;break;}
      const cell=sheet[key];if(cell.v!==undefined||cell.f)lines.push(`${key}: ${cell.w??cell.v??''}${cell.f?` (수식: =${cell.f})`:''}`);
    }
    sections.push(`[시트: ${name}]\n${lines.join('\n')}`);if(count>10000)break;
  }
  if(truncated)sections.push('[일부 생략: 시트당 1,001행, 전체 10,000셀까지만 읽음]');
  return sections.join('\n\n');
}
async function hwpText(bytes:Uint8Array,name:string):Promise<string> {
  const {HwpEditor}=await import('./hwp-editor');
  const host=document.createElement('div');host.style.cssText='position:fixed;left:-10000px;top:0;width:800px;height:600px;visibility:hidden';document.body.append(host);
  const reader=new HwpEditor(host);
  try {await reader.load(bytes,name);const {document:doc}=await reader.capture();return [...doc.paragraphs.map(p=>p.text),...doc.tables.map(table=>table.cells.map(cell=>cell.paragraphs.map(p=>p.text).join('\n')).join(' | '))].join('\n');}
  finally{reader.destroy();host.remove();}
}
export async function readAiAttachment(file:File):Promise<AiAttachment> {
  if(!file.size)throw new Error('빈 파일입니다.');if(file.size>16*1024*1024)throw new Error('참고 파일은 한 개당 16 MB 이하여야 합니다.');
  const ext=file.name.split('.').pop()?.toLowerCase()??'',bytes=await readAttachmentBytes(file);
  const result:AiAttachment={id:crypto.randomUUID(),name:file.name.slice(0,255),size:file.size};let value='';
  if(['png','jpg','jpeg','webp'].includes(ext)||file.type.startsWith('image/'))return {...result,image:imageAttachment(bytes,result.name)};
  if(ext==='docx'){const {importDocx}=await import('./docx');value=plain((await importDocx(bytes)).content);}
  else if(ext==='pdf')value=await pdfText(bytes);
  else if(['xlsx','xls'].includes(ext))value=await spreadsheetText(bytes);
  else if(['hwp','hwpx'].includes(ext))value=await hwpText(bytes,file.name);
  else if(['txt','md','csv','json'].includes(ext)){
    if(bytes[0]===255&&bytes[1]===254)value=new TextDecoder('utf-16le').decode(bytes);
    else if(bytes[0]===254&&bytes[1]===255)value=new TextDecoder('utf-16be').decode(bytes);
    else {try{value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{value=new TextDecoder('euc-kr').decode(bytes);}}
    if(/[\x00-\x08\x0e-\x1f]/.test(value))throw new Error('텍스트 파일 안에 읽을 수 없는 바이너리 데이터가 있습니다.');
  } else throw new Error('지원 파일: 이미지, PDF, DOCX, HWP/HWPX, XLSX/XLS, CSV, TXT, MD, JSON');
  return {...result,...limitReferenceText(value)};
}
export function attachmentContext(items:AiAttachment[]) {
  const images=items.flatMap(item=>item.image?[item.image]:[]);
  if(images.length>4||items.filter(item=>item.image).reduce((n,item)=>n+item.size,0)>12*1024*1024)throw new Error('이미지는 최대 4개, 합계 12 MB까지 첨부하세요.');
  const referenceAttachments=items.map(item=>({name:item.name,kind:item.image?'image':'document',...(item.text?{text:item.text}:{}),...(item.notice?{notice:item.notice}:{})}));
  if(bytesOf(JSON.stringify(referenceAttachments))>120_000)throw new Error('참고 자료의 텍스트가 너무 많습니다. 파일을 나누거나 일부를 제거하세요. (합계 120 KB)');
  return {images,referenceAttachments};
}

export class AiAttachments {
  private items:AiAttachment[]=[];
  private generation=0;
  private reading=false;
  private locked=false;
  private input:HTMLInputElement;
  private list:HTMLElement;
  private status:HTMLElement;
  private add:HTMLButtonElement;
  private details:HTMLDetailsElement;
  constructor(private host:HTMLElement,private changed:()=>void){
    host.innerHTML=`<div class="ai-attachment-heading"><span>참고 자료</span><button type="button" id="ai-attach">이미지·파일 첨부…</button></div><input id="ai-attachment-input" type="file" multiple accept="${AI_ATTACHMENT_ACCEPT}" hidden><details id="ai-attachment-details" open hidden><summary>첨부 파일</summary><ul id="ai-attachments"></ul></details><p id="ai-attachment-status" class="field-note" role="status">여기로 파일을 끌어 놓거나 이미지를 붙여넣으세요.</p>`;
    this.details=host.querySelector('details')!;this.input=host.querySelector('input')!;this.list=host.querySelector('ul')!;this.status=host.querySelector('p')!;this.add=host.querySelector('button')!;
    this.add.onclick=()=>this.input.click();this.input.onchange=()=>{const files=Array.from(this.input.files??[]);this.input.value='';void this.addFiles(files);};
    const panel=host.closest('#panel-ai')??host;
    panel.addEventListener('dragover',event=>{if((event as DragEvent).dataTransfer?.types.includes('Files')){event.preventDefault();host.classList.add('drag-over');}});
    panel.addEventListener('dragleave',()=>host.classList.remove('drag-over'));
    panel.addEventListener('drop',event=>{const files=Array.from((event as DragEvent).dataTransfer?.files??[]);if(!files.length)return;event.preventDefault();event.stopPropagation();host.classList.remove('drag-over');void this.addFiles(files);});
    panel.addEventListener('paste',event=>{const files=Array.from((event as ClipboardEvent).clipboardData?.files??[]);if(!files.length)return;event.preventDefault();void this.addFiles(files);});
  }
  get busy(){return this.reading;}
  get names(){return this.items.map(item=>item.name);}
  snapshot(){return attachmentContext(this.items);}
  reset(){
    this.generation++;
    this.items=[];this.reading=false;this.input.value='';
    this.host.classList.remove('compact','drag-over');this.details.open=true;
    this.status.textContent='여기로 파일을 끌어 놓거나 이미지를 붙여넣으세요.';
    this.render();this.changed();
  }
  lock(value:boolean){this.locked=value;if(value){this.details.open=false;this.host.classList.add('compact');}this.render();}
  async addFiles(files:File[]){
    if(this.locked||this.reading){this.status.textContent='현재 작업이 끝나면 첨부할 수 있습니다.';return;}
    const generation=this.generation;
    this.host.classList.remove('compact');this.details.open=true;this.reading=true;this.render();this.changed();const errors:string[]=[];
    try{for(const file of files){try{
      if(this.items.length>=8)throw new Error('참고 자료는 최대 8개까지 첨부하세요.');
      if(this.items.reduce((n,item)=>n+item.size,0)+file.size>32*1024*1024)throw new Error('첨부 파일은 합계 32 MB 이하여야 합니다.');
      this.status.textContent=`읽는 중: ${file.name}`;
      const item=await readAiAttachment(file);
      if(generation!==this.generation)return;
      attachmentContext([...this.items,item]);this.items.push(item);this.render();
    }catch(error){
      if(generation!==this.generation)return;
      errors.push(`${file.name}: ${error instanceof Error?error.message:String(error)}`);
    }}}
    finally{
      if(generation===this.generation){
        this.reading=false;this.render();this.changed();
        this.status.textContent=errors.length?errors.join('\n'):this.items.length?`${this.items.length}개 첨부 · 요청할 때 함께 전송합니다. 파일의 텍스트만 읽으며, 그림·배치는 원본 이미지로 첨부하세요.`:'첨부할 파일을 선택하세요.';
      }
    }
  }
  private render(){
    this.details.hidden=!this.items.length;this.details.querySelector('summary')!.textContent=`첨부 ${this.items.length}개 · 목록 보기`;this.add.disabled=this.locked||this.reading;this.input.disabled=this.add.disabled;
    this.list.replaceChildren(...this.items.map(item=>{
      const li=document.createElement('li'),label=document.createElement('span'),remove=document.createElement('button');
      if(item.image){const img=document.createElement('img');img.src=`data:${item.image.mimeType};base64,${item.image.data}`;img.alt='';li.append(img);}
      label.dataset.userContent='';label.textContent=`${item.name}\n${item.image?'이미지':`${item.text?.length.toLocaleString()}자`}${item.notice?` · ${item.notice}`:''}`;label.title=item.name;
      remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`${item.name} 첨부 제거`);remove.disabled=this.locked||this.reading;
      remove.onclick=()=>{this.items=this.items.filter(value=>value.id!==item.id);this.render();this.status.textContent=`${this.items.length}개 첨부`;this.changed();};
      li.append(label,remove);return li;
    }));
  }
}

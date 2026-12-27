import { language, label, localizeControls } from './ui-language';
import { icon } from './xp-icons';
import './print-preview.css';

type Paper = {width:number; height:number};
export interface PrintPreviewDocument {
  html: string;
  page: Paper & {marginTop?:number; marginBottom?:number; marginLeft?:number; marginRight?:number};
  warnings?: string[];
  pageCount?: number;
  /** Physical page sizes for the vector native print path. */
  pages?: Paper[];
}
export interface PrintChoices {
  scope: 'all'|'active'|'selection';
  orientation: 'portrait'|'landscape';
  gridlines: boolean;
  sheetNames: boolean;
}

const sizes: [string,number,number][] = [
  ['A3',297,420], ['A4',210,297], ['A5',148,210], ['B4',257,364], ['B5',182,257],
  ['레터',215.9,279.4], ['리걸',215.9,355.6],
];
export function paperLabel({width,height}:Paper) {
  const match=sizes.find(([,w,h])=>Math.abs(Math.min(width,height)-w)<.1 && Math.abs(Math.max(width,height)-h)<.1);
  const direction=width===height?'정사각형':width>height?'가로':'세로';
  return `${match?label(match[0])+' ':''}${label(direction)} · ${Math.round(width*10)/10} × ${Math.round(height*10)/10} mm`;
}

const zoomSteps=[.25,.5,.75,1,1.25,1.5];
const bounded=(value:number)=>Number.isFinite(value)?Math.max(.03,Math.min(1.5,value)):1;
export function previewScale(doc:PrintPreviewDocument, mode:string, width:number, height:number) {
  if(mode!=='fit'&&mode!=='width')return bounded(Number(mode));
  const pages=doc.pages??[doc.page];
  // The screen frame has a 16px gutter on each side. Allow space for scrollbars.
  const x=(width-48)*25.4/(96*Math.max(...pages.map(p=>p.width)));
  const y=(height-40)*25.4/(96*Math.max(...pages.map(p=>p.height)));
  return bounded(mode==='fit'?Math.min(x,y):x);
}

/** Screen-only styling. The print command always receives the untouched source. */
export function previewHtml(prepared:PrintPreviewDocument, scale=1, sheets=false):string {
  const {page,pages}=prepared;
  const valid=(p:Paper)=>[p.width,p.height].every(v=>Number.isFinite(v)&&v>=20&&v<=2000);
  if(!valid(page)||(pages&&(!pages.length||pages.length>1000||!pages.every(valid))))throw new Error(label('인쇄 용지가 올바르지 않습니다.'));
  const doc=new DOMParser().parseFromString(prepared.html,'text/html');
  const paginated=!!doc.querySelector('.officer-print-page');
  if(!paginated)for(const footer of doc.querySelectorAll('.document-footer'))doc.body.append(footer);
  const margin=(n:number|undefined)=>Number.isFinite(n)?Math.max(0,Math.min(100,n!)):0;
  const padding=[page.marginTop,page.marginRight,page.marginBottom,page.marginLeft].map(n=>margin(n)+'mm').join(' ');
  const width=Math.max(page.width,...(pages??[]).map(p=>p.width));
  const surface='background:white!important;box-shadow:0 1px 3px #162e4a66,0 4px 14px #172a4026';
  const paper=`box-sizing:border-box;width:${page.width}mm;min-height:${page.height}mm;padding:${padding};${surface}`;
  const style=doc.createElement('style');
  style.textContent=`@media screen{
    html{background:#75879a!important;padding:16px;box-sizing:border-box;min-height:100%}
    body{width:${width}mm;margin:0 auto!important;padding:0;background:transparent!important;zoom:${bounded(scale)}}
    a{pointer-events:none}
    ${paginated
      ? `.officer-print-page{margin:0 auto 24px;${surface}}`
      : sheets
        ? `body>section{margin:0 auto 24px;${paper}}`
        : `body{${paper}} .document-header,.document-footer{position:static!important;margin:0 0 5mm!important}.document-footer{margin-top:5mm!important}section+section{margin-top:12mm}`}
  }`;
  doc.head.append(style);
  return '<!doctype html>'+doc.documentElement.outerHTML;
}

interface PreviewOptions {
  name: string;
  spreadsheet: boolean;
  activeSheetName?: string;
  prepare(choices:PrintChoices):Promise<PrintPreviewDocument>;
  print(prepared:PrintPreviewDocument):Promise<void|boolean>;
}

function previewDialog() {
  const dialog=document.createElement('dialog');
  dialog.className='print-preview-dialog';
  dialog.setAttribute('aria-label','인쇄 미리보기');
  dialog.innerHTML=`
    <div class="dialog-title"><span>인쇄 미리보기</span><span class="print-filename"></span>
      <button type="button" data-close aria-label="미리보기 닫기">${icon('x')}</button>
    </div>
    <div class="print-preview-tools">
      <div class="print-navigation" data-navigation hidden>
        <button data-prev aria-label="이전 쪽" title="이전 쪽">‹</button>
        <input type="number" data-current min="1" step="1" aria-label="현재 쪽">
        <span data-count></span>
        <button data-next aria-label="다음 쪽" title="다음 쪽">›</button>
      </div>
      <div class="print-zoom">
        <button data-reduce aria-label="미리보기 축소">−</button>
        <select data-scale aria-label="미리보기 배율">
          <option value="fit">한 쪽 맞춤</option>
          <option value="width">너비 맞춤</option>
          ${zoomSteps.map(n=>`<option value="${n}">${n*100}%</option>`).join('')}
        </select>
        <button data-increase aria-label="미리보기 확대">+</button>
      </div>
      <button data-print class="primary" disabled>${icon('printer')}인쇄…</button>
    </div>
    <div class="print-sheet-settings" data-sheet>
      <label><span>범위</span><select data-scope aria-label="인쇄 범위">
        <option value="active">현재 시트</option><option value="selection">선택한 셀</option><option value="all">모든 시트</option>
      </select></label>
      <label><span>방향</span><select data-orientation aria-label="용지 방향"><option value="landscape">가로</option><option value="portrait">세로</option></select></label>
      <label><input type="checkbox" data-grid checked>눈금선</label>
      <label><input type="checkbox" data-names checked>시트 이름</label>
    </div>
    <div class="print-stage">
      <iframe title="인쇄 내용" sandbox="allow-same-origin"></iframe>
      <div class="print-message" hidden><span></span><button data-retry>다시 시도</button></div>
    </div>
    <div class="print-preview-footer">
      <span data-paper></span><span class="print-preview-status" role="status" aria-live="polite"></span>
      <button data-close>닫기</button>
    </div>`;
  // Localize controls before inserting document and sheet names. The print
  // frame is a separate document and must keep every original string.
  localizeControls(dialog);
  const frame=dialog.querySelector('iframe')!;
  frame.title=label('인쇄 내용');
  return dialog;
}

export async function openPrintPreview(options:PreviewOptions) {
  if(document.querySelector('.print-preview-dialog[open]'))return;
  const dialog=previewDialog();
  const get=<T extends HTMLElement=HTMLElement>(selector:string)=>dialog.querySelector<T>(selector)!;
  const button=(name:string)=>get<HTMLButtonElement>(`[data-${name}]`);
  const scale=get<HTMLSelectElement>('[data-scale]');
  const scope=get<HTMLSelectElement>('[data-scope]');
  const orientation=get<HTMLSelectElement>('[data-orientation]');
  const frame=get<HTMLIFrameElement>('iframe');
  const status=get('[role=status]'),message=get('.print-message');
  const current=get<HTMLInputElement>('[data-current]');
  const unit=options.spreadsheet?'시트':/\.pptx?$/i.test(options.name)?'장':'쪽';
  const en=language()==='en';
  const subject=options.spreadsheet?'sheet':unit==='장'?'slide':'page';
  const moving=options.spreadsheet?'시트':unit==='장'?'슬라이드':'쪽';
  get('.print-filename').textContent=options.name;
  get('.print-filename').title=options.name;
  get('[data-sheet]').hidden=!options.spreadsheet;
  if(options.activeSheetName)scope.options[0].textContent=label('현재 시트')+' · '+options.activeSheetName;
  current.setAttribute('aria-label',en?'Current '+subject:'현재 '+moving);
  for(const [key,label] of [['prev','이전 '],['next','다음 ']]) {
    const description=en?(key==='prev'?'Previous ':'Next ')+subject:label+moving;
    button(key).title=description;
    button(key).setAttribute('aria-label',description);
  }
  let prepared:PrintPreviewDocument|undefined, sequence=0, sending=false;
  let items:HTMLElement[]=[], index=0, ratio=1;
  const feedback=(text:string,error=false)=>{
    status.textContent=label(text);
    status.title=status.textContent;
    status.classList.toggle('print-error',error);
  };
  const displayPage=(i:number)=>{
    index=Math.max(0,Math.min(items.length-1,i));
    if(document.activeElement!==current)current.value=String(index+1);
    button('prev').disabled=index===0;
    button('next').disabled=index>=items.length-1;
    if(prepared)get('[data-paper]').textContent=paperLabel(prepared.pages?.[index]??prepared.page);
  };
  const goTo=(i:number)=>{
    displayPage(i);
    const node=items[index];
    if(node&&frame.contentWindow)frame.contentWindow.scrollBy(0,node.getBoundingClientRect().top-16);
  };
  const trackScroll=()=>{
    if(items.length<2)return;
    let lo=0,hi=items.length-1;
    while(lo<hi){
      const mid=Math.ceil((lo+hi)/2);
      // On a phone several landscape slides can fit above the midpoint.
      // Advance only after most of the preceding sheet has scrolled past.
      const threshold=16+Math.min(frame.clientHeight,items[mid-1].getBoundingClientRect().height)*.4;
      if(items[mid].getBoundingClientRect().top<=threshold)lo=mid;
      else hi=mid-1;
    }
    if(lo!==index)displayPage(lo);
  };
  const zoom=()=>{
    if(!prepared)return;
    const doc=frame.contentDocument;
    const width=frame.clientWidth,height=frame.clientHeight;
    if(!width||!height)return;
    const value=(mode:string)=>previewScale(prepared!,mode,width,height);
    ratio=value(scale.value);
    scale.options[0].textContent=`${label('한 쪽 맞춤')} (${Math.round(value('fit')*100)}%)`;
    scale.options[1].textContent=`${label('너비 맞춤')} (${Math.round(value('width')*100)}%)`;
    button('reduce').disabled=ratio<=zoomSteps[0];
    button('increase').disabled=ratio>=zoomSteps.at(-1)!;
    if(!doc?.body)return;
    // Scale the preview in place. Replacing srcdoc would reset the current page,
    // reload every image and reparse all embedded fonts for each zoom step.
    const top=frame.contentWindow?.scrollY??0,previous=Number(doc.body.style.zoom)||1;
    const offset=items[index]?.getBoundingClientRect().top;
    doc.body.style.zoom=String(ratio);
    // Let even a short final slide reach the same top inset as the first one.
    if(items.length>1){
      const lastHeight=items[items.length-1].getBoundingClientRect().height;
      doc.documentElement.style.paddingBottom=Math.max(16,height-16-lastHeight)+'px';
    }
    if(offset===undefined)frame.contentWindow?.scrollTo(0,top*ratio/previous);
    else if(items[index])frame.contentWindow?.scrollBy(0,items[index].getBoundingClientRect().top-offset);
  };
  const step=(direction:number)=>{
    const levels=direction>0?zoomSteps:[...zoomSteps].reverse();
    const next=levels.find(n=>(n-ratio)*direction>.001);
    if(next!==undefined){scale.value=String(next);zoom();}
  };
  const keydown=(e:KeyboardEvent)=>{
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'){e.preventDefault();if(!sending)dialog.close();return;}
    if((e.ctrlKey||e.metaKey)&&!e.altKey&&(e.code==='KeyP'||e.key.toLowerCase()==='p')){
      e.preventDefault();if(!e.repeat)button('print').click();return;
    }
    if(e.ctrlKey||e.metaKey||e.altKey||!items.length||['INPUT','SELECT'].includes((e.target as Element)?.tagName))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();goTo(index+(e.key==='ArrowLeft'?-1:1));}
  };
  function onLoad() {
    const doc=frame.contentDocument;
    if(!dialog.open||!prepared||!doc?.body)return;
    items=Array.from(doc.querySelectorAll<HTMLElement>(options.spreadsheet?'body>section':'.officer-print-page'));
    get('[data-navigation]').hidden=items.length<2;
    current.max=String(items.length);
    get('[data-count]').textContent=`/ ${items.length}${en?' '+subject+(items.length===1?'':'s'):unit==='시트'?' 시트':unit}`;
    doc.addEventListener('scroll',trackScroll,{passive:true});
    doc.addEventListener('keydown',keydown);
    doc.addEventListener('click',event=>event.preventDefault());
    displayPage(0);
    zoom();
  }
  const refresh=async()=>{
    const request=++sequence;
    button('print').disabled=true;
    prepared=undefined;items=[];index=0;
    get('[data-navigation]').hidden=true;
    get('[data-paper]').textContent='';
    message.hidden=false;button('retry').hidden=true;
    get('.print-message span').textContent=label('인쇄 내용을 준비하고 있습니다…');
    scope.title=scope.selectedOptions[0].text;
    feedback('미리보기 준비 중…');
    try{
      const next=await options.prepare({
        scope:scope.value as PrintChoices['scope'],
        orientation:orientation.value as PrintChoices['orientation'],
        gridlines:get<HTMLInputElement>('[data-grid]').checked,
        sheetNames:get<HTMLInputElement>('[data-names]').checked,
      });
      if(!dialog.open||request!==sequence)return;
      const html=previewHtml(next,1,options.spreadsheet);
      prepared=next;
      scale.options[0].hidden=!next.pageCount;
      if(request===1||(!next.pageCount&&scale.value==='fit'))scale.value=next.pageCount?'fit':'width';
      frame.srcdoc=html;
      displayPage(0);
      message.hidden=true;
      feedback(next.warnings?.join(' · ')||(next.pageCount?'미리보기 배율은 인쇄 크기에 영향을 주지 않습니다.':'최종 쪽 나눔은 인쇄 창에서 확인하세요.'));
      button('print').disabled=false;
    }catch(error){
      if(!dialog.open||request!==sequence)return;
      frame.srcdoc='';
      get('.print-message span').textContent=label(error instanceof Error?error.message:String(error));
      button('retry').hidden=false;
      feedback('미리보기를 준비하지 못했습니다.',true);
    }
  };
  const resize=typeof ResizeObserver==='function'?new ResizeObserver(zoom):undefined;
  frame.addEventListener('load',onLoad);
  scale.onchange=zoom;
  button('increase').onclick=()=>step(1);
  button('reduce').onclick=()=>step(-1);
  button('prev').onclick=()=>goTo(index-1);
  button('next').onclick=()=>goTo(index+1);
  current.onchange=()=>{
    const target=current.valueAsNumber;
    goTo(Number.isInteger(target)?target-1:index);
    current.value=String(index+1);
  };
  current.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();current.blur();}};
  get('[data-sheet]').addEventListener('change',()=>{if(!sending)void refresh();});
  button('retry').onclick=()=>void refresh();
  dialog.querySelectorAll<HTMLButtonElement>('[data-close]').forEach(b=>b.onclick=()=>{if(!sending)dialog.close();});
  dialog.oncancel=event=>{if(sending)event.preventDefault();};
  dialog.onclose=()=>{sequence++;resize?.disconnect();dialog.remove();};
  dialog.addEventListener('keydown',keydown);
  button('print').onclick=async()=>{
    if(!prepared||sending)return;
    sending=true;
    button('print').disabled=true;
    get('[data-sheet]').inert=true;
    feedback('인쇄 창을 여는 중…');
    try{
      const sent=await options.print(prepared);
      if(sent===true)dialog.close();
      else feedback('인쇄 창을 닫았습니다. 미리보기 설정은 유지됩니다.');
    }catch(error){
      feedback(error instanceof Error?error.message:String(error),true);
    }finally{
      sending=false;
      button('print').disabled=false;
      get('[data-sheet]').inert=false;
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  resize?.observe(frame);
  await refresh();
}

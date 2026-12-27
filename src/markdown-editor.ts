import {bindControls,bindRegionNames,language,label as uiLabel,localizeControls} from './ui-language';
import { highlightResult, occurrences, renderedMatches } from './text-search';
import { Marked } from 'marked';
import {restoreListCodeTabs} from './markdown-list-code';
import {restoreAutoLinks} from './markdown-autolinks';
import DOMPurify from 'dompurify';
import { decodeMarkdown,encodeMarkdown,type MarkdownFile,type MarkdownScope } from './markdown-model';
import './markdown-editor.css';

// Only a matching fence with no trailing text ends a fenced code block.
function nextFence(line:string, open:string) {
  const m=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if(!m)return open;
  if(open)return m[1][0]===open[0]&&m[1].length>=open.length&&!m[2].trim()?'':open;
  return m[1][0]==='`'&&m[2].includes('`')?'':m[1];
}
function insideCodeBlock(source:string, at:number) {
  let open='';
  for(const match of source.slice(0,at).matchAll(/^ {0,3}(?:`{3,}|~{3,}).*$/gm))open=nextFence(match[0],open);
  return !!open;
}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const safeMarkdownLink=(s:string)=>/^(https?:\/\/|mailto:|#)/i.test(s)&&!/[\u0000-\u0020\u007f]/.test(s);
const parser=new Marked({gfm:true,breaks:false,walkTokens(token){restoreListCodeTabs(token);restoreAutoLinks(token);},renderer:{
  html:({text})=>escape(text),
  image:({href,text})=>`<span class="md-image" data-md-src="${escape(href)}" data-md-alt="${escape(text)}">${escape(text||uiLabel('그림'))}</span>`,
}});
export function markdownHtml(source:string):string {
  // No resource-bearing HTML is attached before sanitization. Raw HTML is
  // displayed as text; Markdown images are inert placeholders until resolved.
  const metadata=/^---\n([\s\S]{0,20000}?)\n(?:---|\.\.\.)\n/.exec(source);
  const front=metadata&&/^\w[^\n:]*:/m.test(metadata[1])?`<details class="md-metadata"><summary>${escape(uiLabel('문서 정보'))}</summary><pre>${escape(metadata[1])}</pre></details>`:'';
  let html:string;try{html=front+parser.parse(front?source.slice(metadata![0].length):source,{async:false});}catch{html=`<pre>${escape(source)}</pre>`;}
  return DOMPurify.sanitize(html,{ALLOWED_TAGS:['p','br','hr','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','input','table','thead','tbody','tr','th','td','pre','code','strong','em','del','a','span','details','summary'],ALLOWED_ATTR:['href','title','class','type','checked','disabled','align','start','data-md-src','data-md-alt'],ALLOW_DATA_ATTR:false});
}
// A single embedded photograph can exceed the text preview budget. Keep
// base64 out of Marked and the HTML parser. Only substitute a URL when the
// parser actually emitted it as one Markdown image, never code or a link.
function previewBody(full:string){
  const limit=500_000, prefix='officer-embedded-image-';
  const original=()=>({html:markdownHtml(full.slice(0,limit)),images:new Map<string,string>(),complete:full.length<=limit});
  if(!full.includes('](data:image/')||full.includes(prefix))return original();
  const images=new Map<string,string>();
  const source=full.replace(/\]\((data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+)\)/g,(match:string,data:string)=>{
    if(data.length<4096||data.length>=6_000_000||images.size>=24)return match;
    const key=prefix+images.size;
    images.set(key,data);
    return ']('+key+')';
  });
  if(!images.size)return original();
  const html=markdownHtml(source.slice(0,limit));
  const seen=new Set<string>();
  const rest=html.replace(/data-md-src="(officer-embedded-image-\d+)"/g,(_,key:string)=>{
    if(!images.has(key)||seen.has(key))return key;
    seen.add(key);
    return '';
  });
  if(rest.includes(prefix)||seen.size!==images.size)return original();
  return {html,images,complete:source.length<=limit};
}
export type MarkdownState={revision:number;dirty:boolean;canUndo:boolean;canRedo:boolean;length:number;lines:number;selection:MarkdownScope};
type Options={onState:(state:MarkdownState)=>void;onError:(message:string)=>void;onAi:()=>void;resolveImage?:(href:string)=>Promise<string>;openLink?:(href:string)=>Promise<void>};
type History={source:string;from:number;to:number};
const MAX_HISTORY=80,MAX_HISTORY_CHARS=8_000_000;
export class MarkdownEditor{
  readonly input:HTMLTextAreaElement;
  readonly preview:HTMLElement;
  private file:MarkdownFile=decodeMarkdown(new Uint8Array());
  private lastExport?:{revision:number;source:string};
  private saved:string|undefined='';private revision=0;private composing=false;private timer?:ReturnType<typeof setTimeout>;private view='read';
  private undoStack:History[]=[];private redoStack:History[]=[];private prior:History={source:'',from:0,to:0};
  private findIndex=-1;
  private foundText?:ReturnType<typeof renderedMatches>;
  private sourceMatches?:ReturnType<typeof occurrences>;
  private outlineOpen=window.innerWidth>600;
  private outlineButton:HTMLButtonElement;
  private readonly releaseLabels:()=>void;
  private outline:HTMLElement;private search:HTMLInputElement;private renderToken=0;private pendingImages:Promise<unknown>[]=[];
  constructor(readonly host:HTMLElement,private options:Options){
    host.innerHTML='<div class="md-toolbar"><div role="group" aria-label="Markdown 보기"><button data-md-view="read" aria-pressed="true">읽기</button><button data-md-view="edit" aria-pressed="false">편집</button><button data-md-view="split" aria-pressed="false">나란히</button></div><button data-md-command="outline" aria-pressed="true">목차</button><button data-md-command="ai">선택한 부분 AI · ⌘K</button><div class="md-finder"><input class="md-search" type="search" aria-label="Markdown에서 찾기" placeholder="문서에서 찾기" autocomplete="off"><span class="md-matches" role="status"></span><button data-md-command="prev" aria-label="이전 찾기" title="이전 찾기 (Shift+Enter)">‹</button><button data-md-command="find" aria-label="다음 찾기" title="다음 찾기 (Enter)">›</button></div></div><div class="md-body"><nav class="md-outline" aria-label="Markdown 목차"></nav><div class="md-panes"><textarea class="md-source" aria-label="Markdown 원문" spellcheck="false"></textarea><article class="md-preview" aria-label="Markdown 읽기" tabindex="0"></article></div></div><p class="md-note"></p>';
    this.input=host.querySelector('textarea')!;this.preview=host.querySelector('article')!;this.outline=host.querySelector('nav')!;this.search=host.querySelector('input')!;
    this.outlineButton=host.querySelector('[data-md-command=outline]')!;
    const ai=host.querySelector<HTMLButtonElement>('[data-md-command=ai]')!;
    if(document.documentElement.classList.contains('android'))ai.textContent='선택 영역 AI';
    // The launcher reuses this editor after changing language. Translate the
    // region names alone, leaving the user's headings, links and text intact.
    const releaseTools=bindControls(host.querySelector('.md-toolbar'),host.querySelector('.md-note'));
    const releaseNames=bindRegionNames(this.input,this.preview,this.outline);
    const updatePreviewControls=()=>{
      const summary=this.preview.querySelector('.md-metadata > summary');
      if(summary)summary.textContent=uiLabel('문서 정보');
      for(const copy of this.preview.querySelectorAll<HTMLButtonElement>('button.md-copy'))
        copy.textContent=uiLabel(copy.dataset.copied?'복사됨':'복사');
      for(const link of this.preview.querySelectorAll<HTMLAnchorElement>('a:not([href])'))
        link.title=uiLabel('웹 주소와 문서 내 제목 링크만 열 수 있습니다.');
    };
    window.addEventListener('folio:language',updatePreviewControls);
    this.releaseLabels=()=>{releaseTools();releaseNames();window.removeEventListener('folio:language',updatePreviewControls);};
    // Preserve a preview text selection when clicking the toolbar.
    ai.addEventListener('mousedown',event=>event.preventDefault());
    host.addEventListener('click',e=>{const target=(e.target as Element).closest<HTMLElement>('[data-md-view],[data-md-command]');if(!target)return;
      if(target.dataset.mdView){
        this.setView(target.dataset.mdView);
        if(this.view==='edit')this.input.focus();
      }
      const cmd=target.dataset.mdCommand;if(cmd==='ai')this.requestSelection();if(cmd==='outline'){this.outlineOpen=!this.outlineOpen;this.syncOutline();}if(cmd==='find'||cmd==='prev')this.find(cmd==='prev'?-1:1);
    });
    this.input.addEventListener('beforeinput',()=>this.rememberSelection());
    this.input.addEventListener('compositionstart',()=>{this.rememberSelection();this.composing=true;clearTimeout(this.timer);});
    this.input.addEventListener('compositionend',()=>{this.composing=false;this.changed();});
    this.input.addEventListener('input',()=>{if(this.composing){this.revision++;this.emit();}else this.changed();});
    for(const type of ['select','keyup','mouseup'])this.input.addEventListener(type,()=>{
      // The browser can dispatch a queued selection after this editor has been replaced.
      if(!this.input.isConnected)return;
      this.rememberSelection();this.emit();
    });
    this.input.addEventListener('keydown',e=>{
      if(e.isComposing||this.composing||e.keyCode===229)return;
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.stopPropagation();this.command(e.shiftKey?'redo':'undo');return;}
      if(e.key==='Tab'&&!e.metaKey&&!e.ctrlKey&&!e.altKey){e.preventDefault();this.indent(e.shiftKey);return;}
      if(e.key==='Enter'&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){
        const at=this.input.selectionStart,end=this.input.selectionEnd,line=this.source.slice(this.source.lastIndexOf('\n',at-1)+1,at),m=/^(\s*)([-+*]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
        if(!m||at!==end||insideCodeBlock(this.source,at))return;
        if(!m[5].trim()&&at<this.source.length&&this.source[at]!=='\n')return;
        e.preventDefault();
        if(!m[5].trim())this.replace(at-line.length,at,'');
        else {
          const marker=/^\d/.test(m[2])?String(parseInt(m[2])+1)+m[2].slice(-1):m[2];
          this.replace(at,end,`\n${m[1]}${marker}${m[3]}${m[4]?'[ ] ':''}`);
        }
      }
    });
    this.preview.addEventListener('click',e=>{
      const a=(e.target as Element).closest<HTMLAnchorElement>('a');if(!a)return;e.preventDefault();const href=a.getAttribute('href')??'';
      if(href.startsWith('#')){let id=href.slice(1);try{id=decodeURIComponent(id);}catch{}const heading=Array.from(this.preview.querySelectorAll('[id]')).find(x=>x.id===id);heading?.scrollIntoView({block:'start'});}
      else if(safeMarkdownLink(href))void(this.options.openLink?this.options.openLink(href):Promise.resolve(window.open(href,'_blank','noopener,noreferrer'))).catch(err=>this.error(err));
    });
    this.host.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&(e.key.toLowerCase()==='k'||e.code==='KeyK')&&!e.isComposing&&!this.composing&&e.keyCode!==229){e.preventDefault();this.requestSelection();}});
    this.search.addEventListener('input',()=>this.clearSearch());
    this.search.addEventListener('keydown',e=>{
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Enter'){e.preventDefault();this.find(e.shiftKey?-1:1);}
      if(e.key==='Escape'){e.preventDefault();this.search.value='';this.clearSearch();}
    });
    this.setView('read');
  }
  destroy(){clearTimeout(this.timer);this.renderToken++;this.releaseLabels();}
  get source(){return this.input.value;}
  get state():MarkdownState{return {revision:this.revision,dirty:this.source!==this.saved,canUndo:!!this.undoStack.length,canRedo:!!this.redoStack.length,length:this.source.length,lines:this.source.split('\n').length,selection:this.selection()};}
  markRecovered(){this.saved=undefined;this.emit();}
  get inComposition(){return this.composing;}
  selection():MarkdownScope{return {from:this.input.selectionStart,to:this.input.selectionEnd};}
  load(bytes:Uint8Array,render=true){const file=decodeMarkdown(bytes);clearTimeout(this.timer);this.composing=false;this.file=file;this.lastExport=undefined;this.search.value='';this.clearSearch();this.preview.scrollTop=0;this.input.scrollTop=0;this.outline.scrollTop=0;this.input.value=file.source;this.saved=file.source;this.undoStack=[];this.redoStack=[];this.revision++;this.prior={source:file.source,from:0,to:0};this.input.setSelectionRange(0,0);this.setView('read');this.note(file.warning??'Markdown 원문으로 저장됩니다. 외부 그림은 링크로 엽니다.');if(render)this.render();this.emit();}
  export(){
    if(this.composing)throw new Error(uiLabel('한글 입력을 마친 뒤 저장해 주세요.'));
    const source=this.source,revision=this.revision,bytes=encodeMarkdown(this.file,source);
    this.lastExport={revision,source};
    return {bytes,revision};
  }
  notifySaved(revision:number){
    // Undo may have restored the previous file contents while the write was pending.
    if(this.lastExport?.revision===revision)this.saved=this.lastExport.source;
    else if(revision===this.revision)this.saved=this.source;
    else return false;
    this.lastExport=undefined;
    this.emit();
    return !this.composing&&this.source===this.saved;
  }
  recovery():Uint8Array|null{return this.composing?null:encodeMarkdown(this.file,this.source);}
  apply(source:string){if(this.composing)throw new Error('한글 입력을 마친 뒤 적용하세요.');this.replace(0,this.source.length,source);}
  focusRange(from:number,to:number){this.setView('split');this.input.focus();this.input.setSelectionRange(from,to);this.prior.from=from;this.prior.to=to;this.emit();}
  setZoom(ratio:number){this.host.style.setProperty('--md-size',`${16*ratio}px`);}
  command(action:string){if(this.composing)return;
    if(action==='search'){this.search.focus();this.search.select();return;}
    if(action==='select-all'){this.setView('edit');this.input.focus();this.input.select();this.emit();return;}
    if(action==='undo'||action==='redo'){
      const from=action==='undo'?this.undoStack:this.redoStack,to=action==='undo'?this.redoStack:this.undoStack,item=from.pop();if(!item)return;
      to.push({source:this.source,from:this.input.selectionStart,to:this.input.selectionEnd});this.clearSearch();this.input.value=item.source;this.input.setSelectionRange(item.from,item.to);this.prior={...item};this.revision++;this.render();this.emit();
    }
  }
  private rememberSelection(){
    if(!this.composing && this.source===this.prior.source)Object.assign(this.prior,this.selection());
  }
  private indent(outdent:boolean) {
    const {from,to}=this.selection(), source=this.source;
    if(from===to&&!outdent){this.replace(from,to,'  ');return;}
    const start=from===0?0:source.lastIndexOf('\n',from-1)+1;
    // A selection ending at column zero must leave that next line alone.
    const last=to>from&&source[to-1]==='\n'?to-1:to;
    const stop=source.indexOf('\n',last),end=stop<0?source.length:stop;
    const block=source.slice(start,end);
    let firstDelta=0;
    const replacement=block.replace(/^(?: {1,2}|\t)?/gm,(prefix:string,offset:number)=>{
      const indent=outdent?'':'  '+prefix;
      if(offset===0)firstDelta=indent.length-prefix.length;
      return indent;
    });
    if(replacement===block)return;
    const nextFrom=from===start?start:Math.max(start,from+firstDelta);
    const nextTo=from===to?nextFrom:Math.max(nextFrom,to+replacement.length-block.length);
    const direction=this.input.selectionDirection;
    this.rememberSelection();
    this.input.setRangeText(replacement,start,end);
    this.input.setSelectionRange(nextFrom,nextTo,direction);
    this.changed();
  }
  private replace(from:number,to:number,text:string){this.rememberSelection();this.input.setRangeText(text,from,to,'end');this.changed();}
  private changed(){if(this.source===this.prior.source)return;this.clearSearch();
    const bytes=new TextEncoder().encode(this.source).length;if(bytes>32*1024*1024){this.input.value=this.prior.source;this.options.onError('Markdown은 32 MB까지 편집할 수 있습니다.');return;}
    this.undoStack.push({...this.prior});while(this.undoStack.length>MAX_HISTORY||this.undoStack.reduce((n,v)=>n+v.source.length,0)>MAX_HISTORY_CHARS)this.undoStack.shift();this.redoStack=[];
    this.prior={source:this.source,from:this.input.selectionStart,to:this.input.selectionEnd};this.revision++;this.emit();clearTimeout(this.timer);this.timer=setTimeout(()=>this.render(),200);
  }
  private emit(){this.options.onState(this.state);}
  private error(err:unknown){this.options.onError(err instanceof Error?err.message:String(err));}
  private syncOutline(){
    this.outlineButton.disabled=!this.outline.childElementCount;
    this.outline.hidden=!this.outlineOpen||this.outlineButton.disabled;
    this.outlineButton.setAttribute('aria-pressed',String(!this.outline.hidden));
  }
  private requestSelection(){
    if(this.composing)return;
    const range=this.host.ownerDocument.getSelection();
    if(this.view!=='edit'&&range&&!range.isCollapsed&&this.preview.contains(range.anchorNode)&&this.preview.contains(range.focusNode)){
      const selected=range.toString(),at=this.source.indexOf(selected);
      // A formatted or repeated phrase may not have an unambiguous source range.
      if(!selected.trim()||at<0||at!==this.source.lastIndexOf(selected)){
        this.setView('split');
        this.options.onError(uiLabel('원문에서 수정할 부분을 직접 선택해 주세요.'));return;
      }
      this.focusRange(at,at+selected.length);
    }else if(this.view==='read'||this.input.selectionStart===this.input.selectionEnd){
      this.setView('edit');this.input.focus();
      this.note('원문에서 원하는 부분을 선택하고 선택 영역 AI를 누르세요.');return;
    }
    this.options.onAi();
  }
  private note(value:string){const note=this.host.querySelector('.md-note')!;note.textContent=value;localizeControls(note);}
  setView(view:string){if(view!==this.view)this.clearSearch();this.view=view;this.host.dataset.view=view;for(const b of this.host.querySelectorAll<HTMLElement>('[data-md-view]'))b.setAttribute('aria-pressed',String(b.dataset.mdView===view));}
  private clearSearch(){
    this.foundText=undefined;this.sourceMatches=undefined;this.findIndex=-1;
    this.host.querySelector('.md-matches')!.textContent='';
    highlightResult('officer-markdown');
  }
  private find(direction:number){
    const query=this.search.value;
    if(!query){this.search.focus();return;}
    const count=this.host.querySelector('.md-matches')!;
    const reading=this.view==='read';
    const hits=reading?(this.foundText??=renderedMatches(this.preview,query)):(this.sourceMatches??=occurrences(this.source,query));
    if(!hits.length){
      this.findIndex=-1;count.textContent='결과 없음';localizeControls(count);return;
    }
    if(!reading&&this.findIndex<0){
      const first=hits.findIndex(hit=>hit.from>=this.input.selectionEnd);
      this.findIndex=(first<0?0:first)-(direction>0?1:0);
    }else if(this.findIndex<0&&direction<0)this.findIndex=0;
    this.findIndex=(this.findIndex+direction+hits.length)%hits.length;
    count.textContent=`${this.findIndex+1} / ${hits.length}`;
    if(!reading){
      const hit=hits[this.findIndex];
      this.input.focus();this.input.setSelectionRange(hit.from,hit.to);
      this.prior.from=hit.from;this.prior.to=hit.to;this.emit();
      return;
    }
    const hit=this.foundText![this.findIndex];
    const range=document.createRange();
    range.setStart(hit.start,hit.from);range.setEnd(hit.end,hit.to);
    hit.start.parentElement?.closest('details')?.setAttribute('open','');
    if(!highlightResult('officer-markdown',range)){
      const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
    }
    if(range.getBoundingClientRect){
      const bounds=this.preview.getBoundingClientRect(),target=range.getBoundingClientRect();
      if(target.top<bounds.top+8||target.bottom>bounds.bottom-8)
        this.preview.scrollTop+=target.top-bounds.top-bounds.height*.35;
    }
  }
  render(){
    if(this.foundText)this.clearSearch();
    const full=this.source,{html,images,complete}=previewBody(full),token=++this.renderToken,oldScroll=this.preview.scrollTop,headings=new Map<string,number>();
    this.preview.innerHTML=html;if(!complete)this.note('큰 문서의 읽기 화면은 앞 500,000자까지 표시합니다. 편집·저장은 원문 전체를 유지합니다.');this.preview.scrollTop=oldScroll;this.outline.replaceChildren();this.pendingImages=[];
    for(const h of this.preview.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')){
      const base=(h.textContent??'').toLowerCase().trim().replace(/[^\p{L}\p{N}_ -]/gu,'').replace(/\s+/g,'-')||'section',count=headings.get(base)??0;headings.set(base,count+1);h.id=base+(count?`-${count}`:'');
      const b=document.createElement('button');b.textContent=h.textContent;b.style.paddingLeft=`${(Number(h.tagName[1])-1)*10+8}px`;b.onclick=()=>{
        if(this.view==='edit')this.setView('split');
        if(window.innerWidth<=600){this.outlineOpen=false;this.syncOutline();}
        h.scrollIntoView({block:'start'});
      };this.outline.append(b);
    }
    this.syncOutline();
    for(const a of this.preview.querySelectorAll('a')){const href=a.getAttribute('href')??'';if(!safeMarkdownLink(href)){a.removeAttribute('href');a.title=uiLabel('웹 주소와 문서 내 제목 링크만 열 수 있습니다.');}else{a.rel='noopener noreferrer';a.target='_blank';}}
    for(const pre of this.preview.querySelectorAll('pre')){
      // Front matter has no code element. Capture the text before adding the control.
      const content=pre.textContent??'',b=document.createElement('button');
      b.type='button';b.className='md-copy';b.textContent=uiLabel('복사');
      b.onclick=async()=>{
        try{await navigator.clipboard.writeText(content);b.dataset.copied='true';b.textContent=uiLabel('복사됨');}
        catch(error){this.error(error);}
      };
      pre.append(b);
    }
    if(complete)this.bindTasks(full);
    // Bound preview work for very large files; the entire source stays editable.
    let imageCount=0;
    for(const holder of this.preview.querySelectorAll<HTMLElement>('.md-image')){
      if(++imageCount>24){holder.textContent=uiLabel('그림은 미리보기에서 24개까지 표시합니다.');continue;}
      const ref=holder.dataset.mdSrc??'',href=images.get(ref)??ref,alt=holder.dataset.mdAlt??'그림';
      const show=(data:string)=>{if(token!==this.renderToken||this.source!==full)return;const img=document.createElement('img');img.alt=alt;img.loading='lazy';img.src=data;img.onerror=()=>{holder.textContent=language()==='en'?`Could not load image · ${alt}`:`그림을 읽을 수 없습니다: ${alt}`;};holder.replaceChildren(img);};
      if(/^https:\/\//i.test(href)){const a=document.createElement('a');a.textContent=language()==='en'?`Open external image · ${alt}`:`외부 그림 열기 · ${alt}`;a.href=href;a.title=href;holder.replaceChildren(a);}
      else if(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(href)&&href.length<6_000_000)show(href);
      else if(!/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(href)&&this.options.resolveImage)this.pendingImages.push(this.options.resolveImage(href).then(show).catch(()=>{if(token===this.renderToken)holder.textContent=language()==='en'?`Check image path · ${alt}`:`그림 경로를 확인하세요: ${alt}`;}));
      else holder.textContent=language()==='en'?`Image · ${alt} (Open the document in Folio to load nearby images)`:`그림: ${alt} (앱에서 파일을 열면 같은 폴더의 그림을 표시합니다)`;
    }
    return complete;
  }
  private bindTasks(source:string){
    const offsets:number[]=[];let fence='',at=0;
    for(const line of source.split('\n')){
      fence=nextFence(line,fence);
      if(!fence){const m=/^(\s*(?:>\s*)*(?:[-+*]|\d+[.)])\s+\[)([ xX])\]/.exec(line);if(m)offsets.push(at+m[1].length);}
      at+=line.length+1;
    }
    const boxes=this.preview.querySelectorAll<HTMLInputElement>('input[type=checkbox]');if(boxes.length!==offsets.length)return;
    boxes.forEach(box=>box.closest('li')?.classList.add('md-task'));
    boxes.forEach((box,i)=>{const offset=offsets[i];box.disabled=false;box.setAttribute('aria-label',box.parentElement?.textContent?.trim()||uiLabel('할 일'));box.onchange=()=>{if(source!==this.source||this.composing){this.render();return;}this.replace(offset,offset+1,box.checked?'x':' ');this.render();};});
  }
  async printHtml(){
    if(!this.render())throw new Error('50만 자를 넘는 Markdown은 인쇄 범위를 나누어 주세요. 원문 저장은 전체를 유지합니다.');
    const token=this.renderToken;
    await Promise.all(this.pendingImages);
    if(token!==this.renderToken)throw new Error('인쇄 준비 중 문서가 변경되었습니다. 다시 시도하세요.');
    const clone=this.preview.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('button').forEach(b=>b.remove());
    // Print each task's state as text so it survives PDF export and cannot be toggled in preview.
    for(const box of clone.querySelectorAll<HTMLInputElement>('input[type=checkbox]')){
      box.closest('li')?.classList.add('md-task');
      box.replaceWith(box.checked?'☑':'☐');
    }
    return `<!doctype html><html lang="${language()}"><head><meta charset="UTF-8"><title>${uiLabel('마크다운 문서')}</title><style>@page{size:A4;margin:16mm}body{margin:0;font:11pt -apple-system,sans-serif;line-height:1.7;overflow-wrap:anywhere;color:#222}h1,h2,h3{break-after:avoid}li.md-task{list-style:none}table{border-collapse:collapse;max-width:100%}tr,img{break-inside:avoid}td,th{border:1px solid #bbb;padding:6px}pre{white-space:pre-wrap;background:#f3f4f6;padding:12px}blockquote{border-left:3px solid #aaa;padding-left:12px}img{max-width:100%;max-height:260mm;object-fit:contain}a{color:#21599d}</style></head><body>${clone.innerHTML}</body></html>`;
  }
}

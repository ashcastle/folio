import {Extension,type Editor} from '@tiptap/core';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {DOMSerializer,type Node as PMNode} from '@tiptap/pm/model';
import {docxReviewBlocks,reviewComparison,type ReviewEntry} from './ai-review-model';
import {language} from './ui-language';
import './ai-inline-review.css';

const ui=(ko:string,english:string)=>language()==='en'?english:ko;

export type AiReviewDisplay='result'|'original'|'diff';
export interface ReviewHandlers {toggle(index:number,checked:boolean):void;focus(index:number):void}
type ViewState={decorations:DecorationSet;handlers?:ReviewHandlers;selected?:Set<number>};
const key=new PluginKey<ViewState>('officerAiPreview');
function targetIndices(target:EventTarget|null):number[]{
  const element=target instanceof Element?target:(target as Node|null)?.parentElement;
  return (element?.closest('[data-ai-review-ids]')?.getAttribute('data-ai-review-ids')??'').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
}
function toggleTarget(event:Event,state:ViewState|undefined){
  const indices=targetIndices(event.target);if(!indices.length||!state?.handlers)return false;
  event.preventDefault();event.stopImmediatePropagation();
  // A visible final change may comprise several dependent edits. Rejecting its
  // earliest accepted step restores the original, rather than an intermediate value.
  const included=indices.find(index=>state.selected?.has(index));
  state.handlers.toggle(included??indices[indices.length-1],included===undefined);return true;
}
export const AiReviewDecorations=Extension.create({
  name:'officerAiPreview',
  addProseMirrorPlugins:()=>[new Plugin<ViewState>({
    key,state:{init:()=>({decorations:DecorationSet.empty}),apply(tr,value){return tr.getMeta(key)??(tr.docChanged?{decorations:DecorationSet.empty}:value);}},
    props:{decorations(state){return key.getState(state)?.decorations??null;},handleDOMEvents:{contextmenu(view,event){return toggleTarget(event,key.getState(view.state));}},
      handleClick(view,_pos,event){const indices=targetIndices(event.target);if(indices.length)key.getState(view.state)?.handlers?.focus(indices[0]);return false;}},
    view(view){
      // Capture also covers non-editable widgets and prevents the ordinary table
      // context menu from interpreting preview rows as real document positions.
      const context=(event:Event)=>{if(toggleTarget(event,key.getState(view.state)))return;const target=event.target instanceof Element?event.target:null;if(target?.closest('[data-ai-review-preview]')){event.preventDefault();event.stopImmediatePropagation();}};
      view.dom.addEventListener('contextmenu',context,true);
      return {destroy(){view.dom.removeEventListener('contextmenu',context,true);}};
    },
  })],
});

function el<K extends keyof HTMLElementTagNameMap>(tag:K,className:string,text?:string){const node=document.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;}
function checkbox(entry:ReviewEntry,selected:boolean,handler:ReviewHandlers['toggle']){
  const label=el('label','ai-review-choice'),input=document.createElement('input');input.type='checkbox';input.checked=selected;input.dataset.aiReviewToggle=String(entry.index);input.setAttribute('aria-label',ui(`변경 ${entry.index+1} 적용: ${entry.label}`,`Apply change ${entry.index+1} · ${entry.label}`));
  input.addEventListener('change',()=>handler(entry.index,input.checked));label.append(input,el('span','',selected?ui('적용','Include'):ui('제외','Exclude')));return label;
}
export type TextChange={kind:'same'|'delete'|'insert';text:string};
/** Unicode-safe, multiple-span diff. Long unrelated text is bounded to avoid blocking typing. */
export function diffReviewText(before:string,after:string):TextChange[]{
  const result:TextChange[]=[];
  const push=(kind:TextChange['kind'],text:string)=>{if(!text)return;const previous=result.at(-1);if(previous?.kind===kind)previous.text+=text;else result.push({kind,text});};
  const walk=(a:string[],b:string[],wordFallback=true)=>{
    let start=0,end=0;while(start<Math.min(a.length,b.length)&&a[start]===b[start])start++;
    while(end<Math.min(a.length,b.length)-start&&a[a.length-1-end]===b[b.length-1-end])end++;
    push('same',a.slice(0,start).join(''));
    const left=a.slice(start,a.length-end),right=b.slice(start,b.length-end);
    if(!left.length)push('insert',right.join(''));
    else if(!right.length)push('delete',left.join(''));
    else if(left.length*right.length>2_000_000){
      if(wordFallback){const tokens=(text:string)=>text.match(/[\p{L}\p{N}]+|[^\p{L}\p{N}]/gu)??[];walk(tokens(left.join('')),tokens(right.join('')),false);}
      else {push('delete',left.join(''));push('insert',right.join(''));}
    }else{
      const width=right.length+1,dp=new Uint32Array((left.length+1)*width);
      for(let i=left.length-1;i>=0;i--)for(let j=right.length-1;j>=0;j--)dp[i*width+j]=left[i]===right[j]?dp[(i+1)*width+j+1]+1:Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
      let i=0,j=0;while(i<left.length||j<right.length){if(i<left.length&&j<right.length&&left[i]===right[j]){push('same',left[i++]);j++;}else if(i<left.length&&(j===right.length||dp[(i+1)*width+j]>=dp[i*width+j+1]))push('delete',left[i++]);else push('insert',right[j++]);}
    }
    if(end)push('same',a.slice(a.length-end).join(''));
  };
  const tokens=(value:string)=>value.match(/\d+(?:,\d{3})*(?:\.\d+)?%?|[^\d]/gu)??[];
  walk(tokens(before),tokens(after));
  const meaningful=(value:string)=>tokens(value.replace(/\s/g,'')).length;
  const common=result.filter(change=>change.kind==='same').reduce((sum,change)=>sum+meaningful(change.text),0);
  // Unrelated sentences should read as a complete replacement, not a weave of
  // coincidentally shared Korean syllables, punctuation and digits.
  if(result.some(change=>change.kind==='delete')&&result.some(change=>change.kind==='insert')&&common/Math.max(meaningful(before),meaningful(after),1)<.45)return [{kind:'delete',text:before},{kind:'insert',text:after}];
  return result;
}
const numberClass=(value:string)=>/^[-+]?\d[\d,.]*%?$/.test(value)?' ai-inline-number':'';
function appendTextDiff(target:HTMLElement,before:string,after:string,compact=false){
  const changes=diffReviewText(before,after);
  for(const change of changes){
    const limit=change.kind==='same'?20:60,value=compact&&change.text.length>limit?change.text.slice(0,limit)+'…':change.text;
    if(change.kind==='same')target.append(document.createTextNode(value));else target.append(el(change.kind==='delete'?'del':'ins',`ai-inline-${change.kind}${numberClass(change.text)}`,value));
  }
}
function rightClickToggle(node:HTMLElement,entry:ReviewEntry,selected:boolean,handlers:ReviewHandlers){node.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation();handlers.toggle(entry.index,!selected);});}
export function reviewCard(entry:ReviewEntry,selected:boolean,handlers:ReviewHandlers){
  const card=el('section',`ai-review-card ai-inline-card${selected?'':' is-excluded'}`);card.contentEditable='false';card.dataset.aiReviewCard=String(entry.index);card.setAttribute('aria-label',ui(`변경 ${entry.index+1} 비교`,`Compare change ${entry.index+1}`));
  const heading=el('div','ai-review-card-title');heading.append(el('strong','',`${entry.index+1}. ${entry.label}`),checkbox(entry,selected,handlers.toggle));
  const comparison=el('div','ai-inline-comparison');if(selected)appendTextDiff(comparison,entry.diffBefore??entry.before,entry.diffAfter??entry.after);else comparison.textContent=entry.before;
  card.append(heading,comparison,el('div','ai-inline-note',selected?ui('취소선: 삭제 · 밑줄: 추가 · 우클릭: 제외','Strikethrough marks deletions. Underlining marks additions. Right-click to exclude.'):ui('제외됨 · 우클릭: 다시 포함','Excluded · Right-click to include')));rightClickToggle(card,entry,selected,handlers);return card;
}
export function renderReviewList(container:HTMLElement,entries:ReviewEntry[],selected:Set<number>,active:number,handlers:ReviewHandlers){
  container.replaceChildren(...entries.map(entry=>{
    const included=selected.has(entry.index),item=el('li',`ai-review-list-item ai-inline-list-item${included?'':' is-excluded'}${entry.index===active?' is-active':''}`);item.dataset.aiReviewItem=String(entry.index);
    const target=el('button','ai-review-jump',`${entry.index+1}. ${entry.label}`);target.type='button';target.setAttribute('aria-label',ui(`변경 ${entry.index+1} 위치 보기`,`Go to change ${entry.index+1}`));target.addEventListener('click',()=>handlers.focus(entry.index));
    item.append(checkbox(entry,included,handlers.toggle),target);
    const comparison=reviewComparison(entries,selected,entry.index);
    const raw=included?entry.diffAfter??comparison?.after??entry.after:entry.diffBefore??comparison?.before??entry.before;
    const value=raw.replace(/\s+/g,' ').trim();
    const summary=el('div','ai-inline-list-summary',value.slice(0,110)+(value.length>110?'…':'')||(included?ui('삭제됨','Deleted'):ui('원문 유지','Original kept')));
    item.append(summary);rightClickToggle(item,entry,included,handlers);return item;
  }));
}

function locate(doc:PMNode,path:number[]){let node=doc,pos=0;for(let depth=0;depth<path.length;depth++){const index=path[depth];if(index<0||index>=node.childCount)return;if(depth)pos++;for(let i=0;i<index;i++)pos+=node.child(i).nodeSize;node=node.child(index);}return path.length?{node,pos}:undefined;}
const equal=(before?:PMNode,after?:PMNode)=>!!before&&!!after&&before.eq(after);
const textOf=(node:PMNode)=>node.textBetween(0,node.content.size,'','\n');
const prefix=(a:number[],b:number[])=>a.length<=b.length&&a.every((value,index)=>value===b[index]);
function targetEntries(entries:ReviewEntry[],path:number[]):ReviewEntry[]{
  const matches=entries.filter(entry=>entry.docxPath&&(prefix(entry.docxPath,path)||prefix(path,entry.docxPath)));
  if(!matches.length)return entries.filter(entry=>!entry.docxPath);
  // A cell-specific proposal should not toggle another independent cell in its table.
  const depth=Math.max(...matches.map(entry=>Math.min(entry.docxPath!.length,path.length)));
  return matches.filter(entry=>Math.min(entry.docxPath!.length,path.length)===depth);
}
function tagTarget(node:HTMLElement,entries:ReviewEntry[],selected:Set<number>,active:number,excluded=false){
  if(!entries.length)return;node.dataset.aiReviewIds=entries.map(entry=>entry.index).join(',');node.classList.add('ai-inline-target');
  node.classList.toggle('is-active',entries.some(entry=>entry.index===active));node.classList.toggle('is-excluded',excluded);
  node.title=entries.map(entry=>`${entry.index+1}. ${entry.label}`).join(' / ')+(excluded?ui(' · 우클릭: 다시 포함',' · Right-click to include'):ui(' · 우클릭: 변경 제외',' · Right-click to exclude'));
  node.setAttribute('aria-label',node.title);node.dataset.aiReviewSelected=String(entries.some(entry=>selected.has(entry.index)));
}
function changeMarker(entries:ReviewEntry[],selected:Set<number>,active:number,label:string){
  const marker=el('span','ai-inline-change-marker',`${entries.map(entry=>entry.index+1).join(', ')} ${label}`);marker.setAttribute('role','button');marker.tabIndex=0;tagTarget(marker,entries,selected,active,entries.every(entry=>!selected.has(entry.index)));return marker;
}
function markerSlot(base:PMNode|undefined,entries:ReviewEntry[],selected:Set<number>,active:number,label:string){
  const marker=changeMarker(entries,selected,active,label);
  if(base?.type.name==='tableRow'){const row=el('tr','ai-inline-marker-row'),cell=el('td','ai-inline-marker-cell');cell.colSpan=Math.max(1,Array.from({length:base.childCount},(_,i)=>Number(base.child(i).attrs.colspan??1)).reduce((a,b)=>a+b,0));cell.append(marker);row.append(cell);return row;}
  const slot=el('p','ai-inline-marker-slot');slot.append(marker);return slot;
}
function inlineDiff(before:PMNode|undefined,after:PMNode|undefined,serializer:DOMSerializer,entries:ReviewEntry[],selected:Set<number>,active:number,display:AiReviewDisplay){
  const base=(display==='original'?before:after)??before??after!,dom=serializer.serializeNode(base) as HTMLElement;dom.replaceChildren();
  const beforeText=before?textOf(before):'',afterText=after?textOf(after):'',changes=diffReviewText(beforeText,afterText);let oldOffset=0,newOffset=0,deletionMarkerAdded=false;
  for(const [index,change]of changes.entries()){
    const visible=display==='diff'||change.kind==='same'||(display==='result'?change.kind==='insert':change.kind==='delete');
    const source=display==='original'&&change.kind==='same'?before!:(change.kind==='delete'?before!:after!),offset=source===before?oldOffset:newOffset;
    if(visible){
      const fragment=serializer.serializeFragment(source.content.cut(offset,offset+change.text.length));
      if(change.kind==='same')dom.append(fragment);
      else {const mark=el(display==='diff'?(change.kind==='delete'?'del':'ins'):'span',`ai-inline-${change.kind}${numberClass(change.text)}${display==='diff'?'':' ai-inline-clean-change'}`);mark.append(fragment);tagTarget(mark,entries,selected,active);dom.append(mark);}
    }else if(display==='result'&&change.kind==='delete'&&changes[index+1]?.kind!=='insert'&&!deletionMarkerAdded){const marker=changeMarker(entries,selected,active,ui('삭제','Deleted'));marker.classList.add('ai-inline-intext-delete-marker');dom.classList.add('ai-inline-has-deletion');dom.append(marker);deletionMarkerAdded=true;}
    if(change.kind!=='insert')oldOffset+=change.text.length;if(change.kind!=='delete')newOffset+=change.text.length;
  }
  if(!dom.childNodes.length)dom.append(document.createElement('br'));
  if(beforeText===afterText&&!equal(before,after)){dom.classList.add('ai-inline-format');tagTarget(dom,entries,selected,active);dom.append(el('sup','ai-inline-format-label',ui('서식','Formatting')));}
  else if(display==='original'&&!equal(before,after))tagTarget(dom,entries,selected,active);
  return dom;
}
/** Align unchanged siblings before pairing replacements, preserving row insertion/deletion positions. */
function alignChildren(before:PMNode|undefined,after:PMNode|undefined):Array<{before?:PMNode;after?:PMNode;index:number}>{
  const a=before?Array.from({length:before.childCount},(_,i)=>before.child(i)):[],b=after?Array.from({length:after.childCount},(_,i)=>after.child(i)):[];
  if(a.length===b.length)return a.map((node,index)=>({before:node,after:b[index],index}));
  const width=b.length+1,result:Array<{before?:PMNode;after?:PMNode;index:number}>=[];
  if(a.length*b.length>1_000_000)return Array.from({length:Math.max(a.length,b.length)},(_,index)=>({before:a[index],after:b[index],index}));
  const dp=new Uint16Array((a.length+1)*width);
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)dp[i*width+j]=a[i].eq(b[j])?dp[(i+1)*width+j+1]+1:Math.max(dp[(i+1)*width+j],dp[i*width+j+1]);
  let i=0,j=0;const removed:Array<{node:PMNode;index:number}>=[],added:PMNode[]=[];
  const flush=()=>{for(let k=0;k<Math.max(removed.length,added.length);k++)result.push({before:removed[k]?.node,after:added[k],index:removed[k]?.index??i});removed.length=0;added.length=0;};
  while(i<a.length||j<b.length){if(i<a.length&&j<b.length&&a[i].eq(b[j])){flush();result.push({before:a[i],after:b[j],index:i});i++;j++;}else if(i<a.length&&(j===b.length||dp[(i+1)*width+j]>=dp[i*width+j+1]))removed.push({node:a[i],index:i++});else added.push(b[j++]);}
  flush();return result;
}
function renderNode(before:PMNode|undefined,after:PMNode|undefined,path:number[],serializer:DOMSerializer,entries:ReviewEntry[],selected:Set<number>,active:number,display:AiReviewDisplay):HTMLElement{
  const base=(display==='original'?before:after)??before??after!,related=targetEntries(entries,path),excluded=related.length>0&&related.every(entry=>!selected.has(entry.index));
  if(display==='result'&&!after)return markerSlot(before,related.length?related:entries,selected,active,ui('삭제','Deleted'));
  if(display==='original'&&!before)return markerSlot(after,related.length?related:entries,selected,active,ui('추가','Added'));
  if(base.isTextblock&&(!before||before.isTextblock)&&(!after||after.isTextblock)){
    const dom=inlineDiff(before,after,serializer,related,selected,active,display);
    if(excluded){tagTarget(dom,related,selected,active,true);dom.append(el('sup','ai-inline-excluded-label',ui('제외','Excluded')));}
    return dom;
  }
  const dom=serializer.serializeNode(base) as HTMLElement;
  if(!base.isLeaf){
    const content=base.type.name==='table'?dom.querySelector('tbody')??dom:dom;content.replaceChildren();
    for(const child of alignChildren(before,after)){
      // Original view retains the original rows/paragraphs; insertions can still
      // be selected on the containing block or in the proposal list.
      if(display==='original'&&!child.before)continue;
      content.append(renderNode(child.before,child.after,[...path,child.index],serializer,entries,selected,active,display));
    }
  }
  if(!before||!after){dom.classList.add(after?'ai-inline-added-node':'ai-inline-deleted-node');tagTarget(dom,related.length?related:entries,selected,active);}
  else if(excluded&&related.some(entry=>entry.docxPath?.length===path.length)){tagTarget(dom,related,selected,active,true);}
  else if(display==='original'&&!equal(before,after))tagTarget(dom,related.length?related:entries,selected,active);
  return dom;
}

/** Pure visual overlays: editor JSON, saved DOCX, copy/export and undo history retain the original. */
export function showDocxReview(editor:Editor,entries:ReviewEntry[],selected:Set<number>,active:number,handlers:ReviewHandlers,display:AiReviewDisplay='result'):boolean{
  const decorations:Decoration[]=[],serializer=DOMSerializer.fromSchema(editor.schema),blocks=docxReviewBlocks(entries,selected);
  if(!blocks){clearDocxReview(editor);return false;}
  for(const [order,block]of blocks.entries()){
    const found=block.originalIndex===undefined?undefined:locate(editor.state.doc,[block.originalIndex]);
    const before=block.before?editor.schema.nodeFromJSON(block.before):undefined,after=block.after?editor.schema.nodeFromJSON(block.after):undefined;
    const rejected=block.entries.length>0&&block.entries.every(entry=>!selected.has(entry.index));
    if(equal(before,after)&&!rejected)continue;
    let position=found?.pos??0;
    if(block.originalIndex===undefined&&block.afterOriginalIndex!==undefined&&block.afterOriginalIndex>=0){const anchor=locate(editor.state.doc,[block.afterOriginalIndex]);position=anchor?anchor.pos+anchor.node.nodeSize:editor.state.doc.content.size;}
    if(found)decorations.push(Decoration.node(found.pos,found.pos+found.node.nodeSize,{class:'ai-inline-original'}));
    decorations.push(Decoration.widget(position,()=>{
      const dom=before||after?renderNode(before,after,block.originalIndex===undefined?[]:[block.originalIndex],serializer,block.entries,selected,active,display):markerSlot(undefined,block.entries,selected,active,ui('추가 제외됨','Addition excluded'));
      dom.classList.add('ai-inline-preview',`ai-inline-view-${display}`);dom.contentEditable='false';dom.dataset.aiReviewPreview='true';
      if(!before&&!after)tagTarget(dom,block.entries,selected,active,true);
      dom.addEventListener('click',event=>{const indices=targetIndices(event.target);if(indices.length){event.preventDefault();handlers.focus(indices[0]);}});
      return dom;
    },{side:-1000+order,stopEvent:()=>true,ignoreSelection:true}));
  }
  editor.view.dispatch(editor.state.tr.setMeta(key,{decorations:DecorationSet.create(editor.state.doc,decorations),handlers,selected:new Set(selected)} satisfies ViewState).setMeta('addToHistory',false));
  return true;
}
export function clearDocxReview(editor:Editor){editor.view.dispatch(editor.state.tr.setMeta(key,{decorations:DecorationSet.empty}).setMeta('addToHistory',false));}
export function scrollToDocxReview(editor:Editor,index:number){const target=Array.from(editor.view.dom.querySelectorAll<HTMLElement>('[data-ai-review-ids]')).find(node=>node.dataset.aiReviewIds?.split(',').includes(String(index)));target?.scrollIntoView?.({block:'center',behavior:'instant'});}

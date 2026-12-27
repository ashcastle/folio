import { composeHangul, modern } from './hangul-display.ts';

export type TextSpan = {from:number;to:number};

/** Match the displayed syllables, then address the original UTF-16 string.
 * Advance one cursor over the contractions. Never normalize saved text, use
 * a transformed query's length to delete source characters or allocate a
 * document-sized index array. */
export function occurrences(text:string,query:string,caseSensitive=false):TextSpan[]{
  if(!query||!text)return [];
  const escaped=composeHangul(query).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp(escaped,caseSensitive?'gu':'giu');
  const display=composeHangul(text);
  const contractions=display!==text?text.matchAll(modern):undefined;
  let next=contractions?.next(),delta=0;
  function original(offset:number){
    while(next&&!next.done&&next.value.index<offset+delta){
      const raw=next.value[0];
      delta+=raw.length-raw.normalize('NFC').length;
      next=contractions!.next();
    }
    return offset+delta;
  }
  return Array.from(display.matchAll(pattern),m=>({
    from:original(m.index),to:original(m.index+m[0].length),
  }));
}

/** Paint just the current result. No tags enter copy, save, undo or print. */
export function highlightResult(key:string,range?:Range){
  if(typeof CSS==='undefined'||!CSS.highlights||typeof Highlight==='undefined')return false;
  if(range)CSS.highlights.set(key,new Highlight(range));
  else CSS.highlights.delete(key);
  return true;
}

type Run={node:Text;offset:number};
export function renderedMatches(root:HTMLElement,query:string){
  const hits:{start:Text;end:Text;from:number;to:number}[]=[];
  if(!query)return hits;
  const walker=root.ownerDocument.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let block:Element|null=null,text='',runs:Run[]=[];
  function finish(){
    let i=0;
    for(const {from,to} of occurrences(text,query)){
      while(i+1<runs.length&&runs[i+1].offset<=from)i++;
      const start=runs[i];
      while(i+1<runs.length&&runs[i+1].offset<to)i++;
      hits.push({start:start.node,end:runs[i].node,from:from-start.offset,to:to-runs[i].offset});
    }
    runs=[];text='';
  }
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    const parent=node.parentElement;
    if(!parent||!node.textContent||parent.closest('button,[hidden]'))continue;
    const next=parent.closest('p,li,h1,h2,h3,h4,h5,h6,pre,th,td,summary,blockquote')??root;
    if(block!==next){finish();block=next;}
    runs.push({node:node as Text,offset:text.length});text+=node.textContent;
  }
  finish();
  return hits;
}

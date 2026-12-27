import {language} from './ui-language';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { occurrences } from './text-search';
import { icon } from './xp-icons';

type Hit={from:number;to:number};
export function installWordSearch(editor:Editor,dialog:HTMLDialogElement){
  dialog.setAttribute('aria-labelledby','find-title');
  dialog.innerHTML=`<div class="dialog-title"><span id="find-title">찾기 및 바꾸기</span>
    <button data-action="dialog-close" aria-label="닫기">${icon('x')}</button></div>
    <div class="dialog-content">
      <label>찾을 내용<input id="find-input" autocomplete="off" spellcheck="false"></label>
      <div class="find-controls"><label><input id="find-case" type="checkbox" checked>대소문자 구분</label>
        <button data-action="find-prev" title="이전 찾기 (Shift+Enter)">이전</button>
        <button data-action="find-next" title="다음 찾기 (Enter)" class="primary">다음</button>
      </div>
      <p id="find-status" role="status" class="field-note"></p>
      <label>바꿀 내용<input id="replace-input" autocomplete="off"></label>
      <div class="dialog-actions"><button data-action="replace-one">바꾸기</button><button data-action="replace-all">모두 바꾸기</button></div>
    </div>`;
  const input=dialog.querySelector<HTMLInputElement>('#find-input')!;
  const replacement=dialog.querySelector<HTMLInputElement>('#replace-input')!;
  const exact=dialog.querySelector<HTMLInputElement>('#find-case')!;
  const status=dialog.querySelector('#find-status')!;
  const controls=dialog.querySelectorAll<HTMLButtonElement>('.dialog-content button');
  // WKWebView can paint CSS Highlights over a modal's title when the matched
  // text is in its inert background. Put the paint outside ProseMirror instead.
  const canvas=editor.view.dom.closest<HTMLElement>('.canvas')!;
  const layer=document.createElement('div');
  layer.className='word-match-layer';layer.setAttribute('aria-hidden','true');
  canvas.append(layer);
  let hits:Hit[]=[],searched=editor.state.doc,current=-1;
  function scan(){
    searched=editor.state.doc;hits=[];current=-1;
    const term=input.value;
    layer.replaceChildren();
    if(term)searched.descendants((node,pos)=>{
      if(!node.isTextblock)return;
      let value='';
      const map:number[]=[];
      node.descendants((child,offset)=>{
        if(child.isText){
          const raw=child.text!;
          value+=raw;
          for(let i=0;i<raw.length;i++)map.push(pos+1+offset+i);
        }else if(child.isLeaf){
          value+='\u0000';map.push(pos+1+offset);
        }
      });
      for(const {from,to} of occurrences(value,term,exact.checked)){
        hits.push({from:map[from],to:map[to-1]+1});
      }
      return false;
    });
    controls.forEach(b=>b.disabled=!hits.length);
    status.textContent=!term?'문서 본문과 표에서 찾습니다.':hits.length?language()==='en'?`${hits.length.toLocaleString('en')} ${hits.length===1?'match':'matches'}`:`총 ${hits.length.toLocaleString()}개`:'일치하는 내용이 없습니다.';
  }
  function display(index:number){
    if(!hits.length)return;
    current=(index+hits.length)%hits.length;
    const hit=hits[current];
    editor.commands.setTextSelection(hit);
    status.textContent=`${current+1} / ${hits.length}${language()==='en'?'':'개'}`;
    paint(true);
  }
  function paint(scroll=false){
    layer.replaceChildren();
    const hit=hits[current];
    if(!dialog.open||!hit||searched!==editor.state.doc)return;
    const start=editor.view.domAtPos(hit.from),end=editor.view.domAtPos(hit.to);
    const range=document.createRange();
    range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);
    const area=canvas.getBoundingClientRect(),box=range.getBoundingClientRect();
    const rects=Array.from(range.getClientRects()).filter(rect=>rect.width&&rect.height);
    const left=canvas.scrollLeft-area.left,top=canvas.scrollTop-area.top;
    for(const rect of rects){
      const mark=document.createElement('span');
      mark.style.cssText=`left:${left+rect.left}px;top:${top+rect.top}px;width:${rect.width}px;height:${rect.height}px`;
      layer.append(mark);
    }
    if(scroll){
      if(box.top<area.top+8||box.bottom>area.bottom-16)canvas.scrollTop+=box.top-area.top-area.height*.42;
      if(box.left<area.left||box.right>area.right-16)canvas.scrollLeft+=box.left-area.left-32;
    }
    const found=range.getBoundingClientRect();
    dialog.classList.toggle('find-low',found.top<area.top+area.height/2&&found.right>innerWidth-dialog.offsetWidth-20);
  }
  window.addEventListener('resize',()=>{if(dialog.open)paint();});
  editor.view.dom.addEventListener('pagination-change',()=>{if(dialog.open)paint();});
  function navigate(direction:number){
    if(searched!==editor.state.doc)scan();
    if(!hits.length)return;
    if(current>=0)return display(current+direction);
    const sel=editor.state.selection;
    let index=hits.findIndex(hit=>hit.from>=sel.from);
    if(direction<0){index=hits.length-1;while(index>=0&&hits[index].to>sel.to)index--;}
    display(index<0&&direction>0?0:index);
  }
  function replace(one:boolean){
    if(searched!==editor.state.doc)scan();
    if(!editor.isEditable||!hits.length)return;
    const sel=editor.state.selection;
    const index=hits.findIndex(hit=>hit.from===sel.from&&hit.to===sel.to);
    if(one&&index<0){navigate(1);return;}
    const targets=one?[hits[index]]:hits, value=replacement.value;
    let tr=closeHistory(editor.state.tr);
    for(const item of [...targets].reverse())tr=value?tr.insertText(value,item.from,item.to):tr.delete(item.from,item.to);
    editor.view.dispatch(tr);
    scan();
    if(one&&hits.length){
      const next=hits.findIndex(hit=>hit.from>=sel.from+value.length);
      display(next<0?0:next);
    }
    status.textContent=(language()==='en'?`Replaced ${targets.length}.`:`${targets.length}개 바꿨습니다.`)+(hits.length?'  '+status.textContent:'');
  }
  input.oninput=scan;exact.onchange=scan;
  dialog.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey)return;
    if(e.key==='Enter'&&(e.target===input||e.target===replacement)){
      e.preventDefault();
      if(e.target===input)navigate(e.shiftKey?-1:1);
      else if(!e.repeat)replace(true);
    }
  });
  const clear=()=>{hits=[];current=-1;layer.replaceChildren();};
  dialog.onclose=()=>{clear();dialog.classList.remove('find-low');};
  document.addEventListener('document-loaded',()=>{clear();input.value='';replacement.value='';searched=editor.state.doc;});
  return {
    search:()=>{
      const {from,to}=editor.state.selection;
      if(to>from&&to-from<=256){
        const selected=editor.state.doc.textBetween(from,to,'\n');
        if(selected&&!selected.includes('\n'))input.value=selected;
      }
      scan();dialog.showModal();input.focus();input.select();
    },
    'find-next':()=>navigate(1),'find-prev':()=>navigate(-1),
    'replace-one':()=>replace(true),'replace-all':()=>replace(false),
  };
}

import {language,label,localizeControls} from './ui-language';
import { icon } from './xp-icons';
import type { DraftInfo } from './storage';

export type Recent = {path:string; name:string; time:number};
const format=(lang:string)=>({
  date:new Intl.DateTimeFormat(lang,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),
  clock:new Intl.DateTimeFormat(lang,{hour:'numeric',minute:'2-digit'}),
});
const dates={ko:format('ko-KR'),en:format('en-US')};
function timestamp(value:number){
  const {date,clock}=dates[language()];
  const d=new Date(value),today=new Date(),yesterday=new Date();
  yesterday.setDate(today.getDate()-1);
  if(!Number.isFinite(d.getTime()))return '';
  if(d.toDateString()===today.toDateString())return label('오늘')+' '+clock.format(d);
  if(d.toDateString()===yesterday.toDateString())return label('어제')+' '+clock.format(d);
  return date.format(d);
}
const normalized=(value:string)=>value.normalize('NFC').toLowerCase();
const fileUri=/^file:\//i;
// The native handle is used only to reopen or forget a document. It must
// never become a tooltip, accessibility label or full text search field.
function displayPath(value:string){
  let text=value;
  if(fileUri.test(text)){
    try{text=decodeURIComponent(new URL(text).pathname).replace(/^\/([A-Za-z]:\/)/,'$1');}
    catch{return '';}
  }
  return text.replace(/\\/g,'/').replace(/\/{2,}/g,'/').normalize('NFC');
}
export function recentName(value:string){
  // Older imports could supply the full source path in the name field.
  if(!value.includes('/')&&!/^(?:[A-Za-z]:\\|\\\\)/.test(value))return value;
  // Strip URL metadata before decoding. A literal # or ? can be part of a
  // normal filename, and a shared URI can include encoded path separators.
  if(/^content:\/\//i.test(value)){
    try{value=decodeURIComponent(new URL(value).pathname);}
    catch{return label('공유 문서');}
  }
  return displayPath(value).split('/').at(-1)||label('문서');
}
function internalLocation(path:string){
  if(/^content:\/\//i.test(path))return label('공유 문서');
  const clean=displayPath(path);
  if(!clean&&fileUri.test(path))return label('이 컴퓨터');
  const folder=clean.slice(0,Math.max(0,clean.lastIndexOf('/')));
  if(/^\/(?:private\/)?(?:tmp|var\/(?:folders|tmp|run|mobile\/Containers\/Data\/Application\/[^/]+\/tmp)|run\/user)(?:\/|$)/i.test(folder)||
      /^[A-Z]:\/Temp(?:\/|$)/i.test(folder)||
      /\/(?:Windows\/Temp|AppData\/Local\/(?:Temp|Packages\/[^/]+\/TempState)|Library\/Caches|\.cache|\.Trash|\.?TemporaryItems)(?:\/|$)/i.test(folder)){
    return label('임시 폴더');
  }
  if(/\/Library\/(?:Containers|Application Support)(?:\/|$)/i.test(folder))return label('앱 저장 공간');
}
// An open document's save indicator must still identify its exact target.
// The recent list always uses the short label, even for regular user files.
export function saveLocation(path:string){
  return internalLocation(path)??path;
}
export function recentFolder(path:string) {
  const location=internalLocation(path);
  if(location)return location;
  const clean=displayPath(path);
  const folder=clean.slice(0,Math.max(0,clean.lastIndexOf('/')));
  if(/^\/(?:Users|home)\/[^/]+$|^[A-Z]:\/Users\/[^/]+$/i.test(folder))return label('홈 폴더');
  const name=folder.split('/').filter(Boolean).pop();
  if(!name||name==='.'||name==='..')return label('이 컴퓨터');
  return name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'');
}
export function recentMatches(item:Recent,term:string) {
  // Finder can return decomposed Hangul even when the query uses composed syllables.
  const key=normalized(recentName(item.name)+' '+recentFolder(item.path));
  return normalized(term).trim().split(/\s+/).every(part=>key.includes(part));
}

export function fileRow(item:DraftInfo|Recent,open:()=>void,remove?:()=>void){
  const recovery='id' in item;
  const title=recentName(item.name);
  const row=document.createElement('div');
  row.className='startup-file-row';
  const button=document.createElement('button');
  button.type='button';button.onclick=open;
  const format=document.createElement('span');
  format.className='startup-type';format.textContent=title.split('.').at(-1)?.toUpperCase().slice(0,5)??'';
  format.dataset.format=format.textContent;
  const name=document.createElement('strong');name.textContent=title;
  const info=document.createElement('span');info.className='startup-file-info';info.append(name);
  if(!recovery){
    const folder=document.createElement('small');
    const path=document.createElement('bdi');path.dir='ltr';
    path.textContent=recentFolder(item.path);
    folder.append(path);info.append(folder);
  }
  const time=document.createElement('span');
  time.className='startup-time';time.textContent=timestamp(item.time);
  if(time.textContent)time.title=dates[language()].date.format(item.time);
  button.title=recovery?(language()==='en'?'Recover '+title:`${title} 복구`):`${title} · ${recentFolder(item.path)}`;
  button.append(format,info,time);
  if(recovery){
    button.dataset.startupAction='recover';
    const restore=document.createElement('span');restore.textContent=label('복구');button.append(restore);
  }
  row.append(button);
  if(remove){
    const forget=document.createElement('button');forget.type='button';forget.className='startup-forget';
    forget.title=label(recovery?'복구 사본 삭제':'목록에서 제거');
    forget.setAttribute('aria-label',title+' '+forget.title);
    forget.textContent='×';forget.onclick=remove;
    row.append(forget);
  }
  return row;
}

/** The same local list is used on the start screen and in the file menu. */
export function recentList(host:HTMLElement,open:(item:Recent)=>void,forget?:(item:Recent)=>void){
  host.innerHTML=`<div class="recent-search">
    <label>${icon('search')}<input type="search" placeholder="파일 이름, 폴더 또는 확장자" aria-label="최근 문서 찾기" autocomplete="off" spellcheck="false"></label>
    <span role="status"></span></div>
    <div class="recent-items"></div><p class="recent-empty" hidden></p>`;
  const input=host.querySelector('input')!,status=host.querySelector('[role=status]')!;
  const items=host.querySelector<HTMLElement>('.recent-items')!,empty=host.querySelector<HTMLElement>('.recent-empty')!;
  if(forget)items.id='startup-history';
  let all:Recent[]=[];
  const render=()=>{
    const matches=all.filter(item=>recentMatches(item,input.value));
    input.placeholder=label('파일 이름, 폴더 또는 확장자');
    input.setAttribute('aria-label',label('최근 문서 찾기'));
    status.textContent=language()==='ko'?matches.length+'개':String(matches.length);
    empty.hidden=!!matches.length;
    empty.textContent=label(all.length?'일치하는 문서가 없습니다. 다른 이름이나 폴더로 찾아보세요.':'아직 최근 문서가 없습니다. 파일을 열거나 저장하면 여기에 표시됩니다.');
    items.hidden=!matches.length;
    items.replaceChildren(...matches.map(item=>fileRow(item,()=>open(item),forget?()=>forget(item):undefined)));
    items.scrollTop=0;
  };
  input.oninput=render;
  host.onkeydown=event=>{
    if(event.isComposing||event.keyCode===229||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const buttons=[...items.querySelectorAll<HTMLButtonElement>('.startup-file-row>button:first-child:not(:disabled)')];
    const index=buttons.indexOf(event.target as HTMLButtonElement);
    if(event.key==='Escape'&&input.value){
      event.preventDefault();event.stopPropagation();input.value='';render();input.focus();
    }else if(event.target===input&&event.key==='Enter'){
      event.preventDefault();if(!event.repeat)buttons[0]?.click();
    }else if((index>=0||event.target===input)&&buttons.length&&['ArrowUp','ArrowDown'].includes(event.key)){
      event.preventDefault();
      const next=event.key==='ArrowDown'?Math.min(index+1,buttons.length-1):index===-1?buttons.length-1:index-1;
      (buttons[next]??input).focus();
    }
  };
  return {input,refresh:render,update(entries:Recent[]){all=entries;render();}};
}

export function chooseRecent(entries:Recent[]):Promise<Recent|undefined>{
  const dialog=document.createElement('dialog');
  dialog.className='recent-dialog';dialog.setAttribute('aria-label',label('최근 문서 열기'));
  dialog.innerHTML=`<div class="dialog-title">최근 문서 열기<button aria-label="닫기">${icon('x')}</button></div>
    <div class="recent-panel"></div>
    <div class="recent-footer"><span>↑ ↓ 이동　 Enter 열기</span><button>취소</button></div>`;
  return new Promise(resolve=>{
    let choice:Recent|undefined;
    const list=recentList(dialog.querySelector('.recent-panel')!,item=>{choice=item;dialog.close();});
    list.update(entries);
    for(const close of dialog.querySelectorAll<HTMLButtonElement>('.dialog-title button,.recent-footer button'))close.onclick=()=>dialog.close();
    dialog.onclose=()=>{dialog.remove();resolve(choice);};
    localizeControls(dialog.querySelector('.dialog-title')!);
    localizeControls(dialog.querySelector('.recent-footer')!);
    document.body.append(dialog);dialog.showModal();list.input.focus();
  });
}

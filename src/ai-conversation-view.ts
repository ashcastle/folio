import {notice as uiNotice,language,label} from './ui-language';
import {AiConversations,turnStatusLabel} from './ai-conversations';
import './ai-conversations.css';
export class AiConversationView{
 private lookup:HTMLDetailsElement;private query:HTMLInputElement;private results:HTMLElement;private searchDocument='';
 private select:HTMLSelectElement;private add:HTMLButtonElement;private log:HTMLElement;private note:HTMLElement;private warning:HTMLElement;private key='';
 constructor(private host:HTMLElement,private model:AiConversations,private handlers:{newThread:()=>void;select:(id:string)=>void;reuse:(value:string)=>void;feedback?:(turnId:string)=>void}){
  host.innerHTML='<div class="ai-chat-toolbar"><select aria-label="이 문서의 AI 대화"></select><button type="button" aria-label="새 AI 대화">새 대화</button></div><details class="ai-chat-search"><summary>이 문서의 이전 대화 찾기</summary><input type="search" maxlength="160" aria-label="이전 대화 검색" placeholder="내 요청과 답변에서 찾기"><div role="region" aria-label="대화 검색 결과"></div></details><div class="ai-chat-log" role="log" aria-label="AI 대화 기록" aria-live="polite"></div><p class="ai-chat-note"></p><p class="ai-chat-warning" role="status" hidden></p>';
  this.select=host.querySelector('select')!;this.add=host.querySelector('button')!;this.log=host.querySelector('.ai-chat-log')!;this.note=host.querySelector('.ai-chat-note')!;this.warning=host.querySelector('.ai-chat-warning')!;
  this.lookup=host.querySelector('.ai-chat-search')!;this.query=this.lookup.querySelector('input')!;this.results=this.lookup.querySelector('div')!;
  this.query.oninput=()=>this.updateResults();
  this.lookup.ontoggle=()=>{if(this.lookup.open){this.updateResults();this.query.focus();}};
  this.query.onkeydown=e=>{
   e.stopPropagation();
   if(e.key==='Escape'){e.preventDefault();this.lookup.open=false;this.lookup.querySelector('summary')?.focus();}
   if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();this.results.querySelector('button')?.focus();}
  };
  this.add.onclick=handlers.newThread;this.select.onchange=()=>handlers.select(this.select.value);this.render();
 }
 private updateResults(){
  this.results.replaceChildren();
  if(!this.lookup.open||!this.query.value.trim())return;
  const matches=this.model.search(this.query.value);
  if(!matches.length)this.results.textContent='일치하는 대화가 없습니다.';
  for(const match of matches){
   const item=document.createElement('button'),title=document.createElement('strong'),excerpt=document.createElement('span');
   item.type='button';item.disabled=this.model.locked||this.model.loading;
   title.textContent=match.title+' · '+match.kind;excerpt.textContent=match.excerpt;item.append(title,excerpt);
   item.onclick=()=>{
    if(this.model.locked||this.model.loading)return;
    if(this.model.active?.id!==match.threadId)this.handlers.select(match.threadId);
    if(this.model.active?.id!==match.threadId)return;
    this.lookup.open=false;
    const selected=[...this.log.querySelectorAll<HTMLElement>('.ai-chat-turn')].find(node=>node.dataset.turnId===match.turnId);
    if(selected){
     selected.tabIndex=-1;selected.focus({preventScroll:true});
     selected.scrollIntoView?.({block:'nearest'});
    }
   };
   this.results.append(item);
  }
 }
 render(){const t=this.model.active,threads=this.model.threads;
  if(this.searchDocument!==this.model.documentKey){
   this.searchDocument=this.model.documentKey;this.lookup.open=false;this.query.value='';this.results.replaceChildren();
  }
  this.lookup.hidden=!threads.some(x=>x.turns.length);
  this.query.disabled=this.model.locked||this.model.loading;
  if(this.lookup.open)this.updateResults();
  this.select.replaceChildren(...threads.map(x=>new Option(x.turns.length?x.title:label(x.title),x.id)));this.select.value=t?.id??'';this.select.disabled=this.add.disabled=this.model.locked||this.model.loading;
  this.note.textContent=this.model.loading?'이 문서의 대화를 불러오는 중…':t?.turns.length?language()==='en'?`${t.turns.length} ${t.turns.length===1?'turn':'turns'} · Chat history is included.`:`이 문서의 대화 ${t.turns.length}회 · 이전 대화도 함께 전송합니다.`:'대화 기록은 이 기기에 저장됩니다.';
  this.warning.hidden=!this.model.storageWarning;this.warning.textContent=this.model.storageWarning;
  this.log.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.disabled=this.model.locked);
  const key=language()+JSON.stringify(t);if(key===this.key)return;const switched=this.log.dataset.thread!==t?.id,nearEnd=this.log.scrollHeight-this.log.clientHeight-this.log.scrollTop<48,top=this.log.scrollTop;this.key=key;this.log.dataset.thread=t?.id??'';this.log.replaceChildren();
  this.log.hidden=!t?.turns.length;
  if(!t?.turns.length)return;
  for(const turn of t.turns){
   const group=document.createElement('section');group.className='ai-chat-turn';group.dataset.turnId=turn.id;
   const user=document.createElement('div');user.className='ai-chat-user';const author=document.createElement('strong');author.textContent='나';const request=document.createElement('p');request.dataset.userContent='';request.textContent=turn.request;user.append(author,request);
   const answer=document.createElement('div');answer.className='ai-chat-assistant';const title=document.createElement('strong');title.textContent=`AI · ${turnStatusLabel[turn.status]}`;answer.append(title);
   const content=document.createElement('p');content.textContent=turn.error==null?turn.answer??'':uiNotice(turn.error);if(content.textContent)content.dataset.userContent='';else content.textContent=turn.status==='pending'?'답변을 기다리는 중…':turn.changes.length?'아래 변경을 제안했습니다.':'답변 내용이 없습니다.';answer.append(content);
   if(turn.changes.length){const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent=language()==='en'?`Proposed changes (${turn.changes.length+turn.omittedChanges})${turn.omittedChanges?' · History truncated':''}`:`제안한 변경 ${turn.changes.length+turn.omittedChanges}개${turn.omittedChanges?' · 기록 일부 생략':''}`;details.append(summary);for(const c of turn.changes){const part=document.createElement('div');part.className='ai-chat-change';for(const [label,text]of [['위치',c.label+(c.applied===true?(language()==='en'?' · Applied':' · 당시 적용'):c.applied===false?(language()==='en'?' · Excluded':' · 당시 제외'):'')],['원문',c.before],['수정 후',c.after]]){const p=document.createElement('p'),b=document.createElement('b');b.textContent=label+' ';const entry=document.createElement('span');if(text)entry.dataset.userContent='';entry.textContent=text||'(없음)';p.append(b,entry);part.append(p);}details.append(part);}answer.append(details);}
   if(turn.appliedCount!==undefined){const p=document.createElement('p');p.className='ai-chat-meta';p.textContent=language()==='en'?`Applied ${turn.appliedCount}. The current document reflects later edits and undo.`:`${turn.appliedCount}개 적용 · 이후 직접 수정/실행 취소한 내용은 현재 문서가 기준입니다.`;answer.append(p);}
   const reuse=document.createElement('button');reuse.type='button';reuse.className='ai-chat-reuse';reuse.textContent='이 요청 다시 쓰기';reuse.disabled=this.model.locked;reuse.onclick=()=>this.handlers.reuse(turn.request);group.append(user,answer,reuse);
   if(this.handlers.feedback&&turn.status!=='pending'){const feedback=document.createElement('button');feedback.type='button';feedback.className='ai-chat-feedback';feedback.textContent='피드백 기억';feedback.disabled=this.model.locked;feedback.onclick=()=>this.handlers.feedback!(turn.id);group.append(feedback);}this.log.append(group);
  }
  if(switched||nearEnd)this.log.scrollTop=this.log.scrollHeight;else this.log.scrollTop=top;
 }
}

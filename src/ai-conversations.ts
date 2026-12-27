import type { AiIntent } from './ai-workbench';
import type { ReviewEntry } from './ai-review-model';

export type TurnStatus='pending'|'answer'|'proposed'|'applied'|'partial'|'dismissed'|'stale'|'failed'|'cancelled';
export type ConversationChange={index:number;label:string;before:string;after:string;applied?:boolean};
export type ConversationTurn={id:string;request:string;intent:AiIntent;time:number;scope:string;attachments:string[];answer:string;changes:ConversationChange[];omittedChanges:number;status:TurnStatus;appliedCount?:number;error?:string};
export type AiConversation={id:string;documentKey:string;documentName:string;title:string;created:number;updated:number;turns:ConversationTurn[]};
export type TurnRef={threadId:string;turnId:string};
export interface ConversationRepository{list(documentKey:string):Promise<AiConversation[]>;save(thread:AiConversation):Promise<void>}
const bytes=(s:string)=>new TextEncoder().encode(s).length;
const clip=(s:string,max:number)=>{if(bytes(s)<=max)return s;const b=new TextEncoder().encode(s);return new TextDecoder().decode(b.subarray(0,max)).replace(/\ufffd$/,'')+'… [일부 생략]';};
const clone=<T>(v:T):T=>structuredClone(v);
export class IndexedDbConversations implements ConversationRepository{
 private open(){return new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('officer-ai-conversations',1);r.onupgradeneeded=()=>{const store=r.result.createObjectStore('threads',{keyPath:'id'});store.createIndex('documentKey','documentKey');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('대화 보관함이 다른 창에서 사용 중입니다.'));});}
 async list(key:string){const db=await this.open();return new Promise<AiConversation[]>((resolve,reject)=>{const tx=db.transaction('threads'),r=tx.objectStore('threads').index('documentKey').getAll(key);let value:AiConversation[]=[];r.onsuccess=()=>{value=r.result;};tx.oncomplete=()=>{db.close();resolve(value);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};});}
 async save(thread:AiConversation){const db=await this.open();return new Promise<void>((resolve,reject)=>{const tx=db.transaction('threads','readwrite');tx.objectStore('threads').put(clone(thread));tx.oncomplete=()=>{db.close();resolve();};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};});}
}
export const turnStatusLabel:Record<TurnStatus,string>={pending:'답변 작성 중',answer:'답변',proposed:'검토 대기',applied:'적용 완료',partial:'일부 적용',dismissed:'적용하지 않음',stale:'문서 변경 후 제안 만료',failed:'요청 실패',cancelled:'취소됨'};
export class AiConversations{
 private cache=new Map<string,AiConversation>();private pendingWrites=0;private activeId='';private epoch=0;private writes=Promise.resolve();private binding:Promise<void>=Promise.resolve();
 documentKey='';documentName='';loading=false;locked=false;storageWarning='';
 constructor(private changed:(savedFrom?:string)=>void,private repo:ConversationRepository=new IndexedDbConversations()){}
 get active(){return this.cache.get(this.activeId);}
 get threads(){return [...this.cache.values()].filter(t=>t.documentKey===this.documentKey&&(t.turns.length>0||t.id===this.activeId)).sort((a,b)=>b.updated-a.updated);}
 /** Search is local and never expands the provider context. Only selecting
  * a conversation changes the thread used on the next request. */
 search(query:string){
  const clean=(text:string)=>text.normalize('NFC').replace(/\s+/g,' ').trim();
  const term=clean(query).toLocaleLowerCase();
  const found:{threadId:string;turnId:string;excerpt:string;title:string;kind:string}[]=[];
  if(!term||this.loading)return found;
  for(const thread of this.threads){
   for(const turn of [...thread.turns].reverse()){
    for(const [kind,value] of [['내 요청',turn.request],['답변',turn.answer]] as const){
     if(!value)continue;
     const text=clean(value),index=text.toLocaleLowerCase().indexOf(term);
     if(index===-1)continue;
     const from=Math.max(0,index-24),to=Math.min(text.length,from+100);
     found.push({threadId:thread.id,turnId:turn.id,title:thread.title,kind,
      excerpt:(from?'…':'')+text.slice(from,to)+(to<text.length?'…':'')});
     if(found.length===20)return found;
     break;
    }
   }
  }
  return found;
 }
 get hasPendingWrites(){return this.pendingWrites>0;}
 ready(){return this.binding;}
 async flush(){await this.writes;}
 private persist(t:AiConversation){const snapshot=clone(t);this.pendingWrites++;this.writes=this.writes.then(()=>this.repo.save(snapshot)).catch(()=>{this.storageWarning='대화를 이 기기에 저장하지 못했습니다. 앱을 닫기 전에 필요한 내용을 복사하세요.';this.changed();}).finally(()=>{this.pendingWrites--;});}
 private fresh(){const now=Date.now();const t:AiConversation={id:crypto.randomUUID(),documentKey:this.documentKey,documentName:this.documentName,title:'새 대화',created:now,updated:now,turns:[]};this.cache.set(t.id,t);this.activeId=t.id;return t;}
 bind(key:string,name:string){const epoch=++this.epoch;this.documentKey=key;this.documentName=name;this.activeId='';this.loading=true;this.changed();
  this.binding=(async()=>{await this.flush();let records:AiConversation[]=[];try{records=await this.repo.list(key);}catch{this.storageWarning='대화 보관함을 열지 못했습니다. 현재 대화는 이 실행 중에만 유지될 수 있습니다.';}
   if(epoch!==this.epoch)return;
   for(const t of records){if(!validThread(t,key)||this.cache.has(t.id))continue;for(const turn of t.turns)if(turn.status==='pending'){turn.status='cancelled';turn.error='앱이 종료되어 완료 여부를 확인하지 못한 요청입니다.';}this.cache.set(t.id,t);}
   const latest=this.threads[0];if(latest)this.activeId=latest.id;else this.fresh();this.loading=false;this.changed();
  })();return this.binding;
 }
 newThread(){if(this.locked||this.loading)return;const t=this.fresh();this.persist(t);this.changed();}
 select(id:string){if(this.locked||this.loading)return;const t=this.cache.get(id);if(!t||t.documentKey!==this.documentKey)return;this.activeId=id;t.updated=Date.now();this.persist(t);this.changed();}
 /** Save As forks the selected conversation; the original file keeps its history. */
 async savedAs(key:string,name:string){const original=this.epoch;await this.ready();if(original!==this.epoch||!this.active)return;if(key===this.documentKey){this.documentName=name;this.active.documentName=name;return;}
  const previous=clone(this.active),epoch=++this.epoch,now=Date.now();
  for(const turn of previous.turns)if(turn.status==='pending'){turn.status='cancelled';turn.error='다른 이름으로 저장하여 이전 요청을 종료했습니다.';}
  const copy={...previous,id:crypto.randomUUID(),documentKey:key,documentName:name,created:now,updated:now};
  this.documentKey=key;this.documentName=name;this.cache.set(copy.id,copy);this.activeId=copy.id;this.persist(copy);this.changed(previous.documentKey);
  // Merge older conversations at the destination without delaying the active
  // fork or overwriting responses that arrive while storage is being read.
  void this.repo.list(key).then(records=>{if(epoch!==this.epoch)return;for(const t of records)if(validThread(t,key)&&!this.cache.has(t.id))this.cache.set(t.id,t);this.changed();}).catch(()=>{});
 }

 begin(request:string,intent:AiIntent,scope:string,attachments:string[]):TurnRef{
  const t=this.active;if(!t||this.loading)throw Error('대화를 불러온 뒤 다시 보내 주세요.');if(t.turns.length>=100)throw Error('한 대화에 요청이 100개 있습니다. 새 대화를 시작해 주세요.');
  const turn:ConversationTurn={id:crypto.randomUUID(),request,intent,scope,attachments:[...attachments],time:Date.now(),answer:'',changes:[],omittedChanges:0,status:'pending'};t.turns.push(turn);if(t.turns.length===1)t.title=request.replace(/\s+/g,' ').slice(0,38);t.updated=Date.now();this.persist(t);this.changed();return {threadId:t.id,turnId:turn.id};
 }
 private find(ref:TurnRef){const thread=this.cache.get(ref.threadId),turn=thread?.turns.find(x=>x.id===ref.turnId);return thread&&turn?{thread,turn}:undefined;}
 complete(ref:TurnRef,message:string,entries:ReviewEntry[]){const found=this.find(ref);if(!found)return;let budget=22000;const changes:ConversationChange[]=[];for(const entry of entries){const c={index:entry.index,label:entry.label,before:clip(entry.before,1800),after:clip(entry.after,1800)},size=bytes(JSON.stringify(c));if(size>budget)break;budget-=size;changes.push(c);}
  Object.assign(found.turn,{answer:clip(message,16000),changes,omittedChanges:entries.length-changes.length,status:entries.length?'proposed':'answer'});found.thread.updated=Date.now();this.persist(found.thread);this.changed();
 }
 status(ref:TurnRef,status:TurnStatus,detail?:string,appliedCount?:number,appliedIndices?:number[]){const f=this.find(ref);if(!f)return;if(['applied','partial'].includes(f.turn.status)&&status==='stale')return;f.turn.status=status;if(detail)f.turn.error=clip(detail,2000);if(appliedCount!==undefined)f.turn.appliedCount=appliedCount;if(appliedIndices)for(const change of f.turn.changes)change.applied=appliedIndices.includes(change.index);f.thread.updated=Date.now();this.persist(f.thread);this.changed();}
 lock(value:boolean){this.locked=value;this.changed();}
 context(base:Record<string,unknown>){return conversationContext(base,this.active);}
}
function validThread(t:AiConversation,key:string){return t&&t.documentKey===key&&typeof t.id==='string'&&typeof t.title==='string'&&Array.isArray(t.turns)&&t.turns.length<=100&&t.turns.every(x=>!!x&&typeof x.id==='string'&&typeof x.request==='string'&&typeof x.answer==='string'&&Array.isArray(x.changes)&&Object.hasOwn(turnStatusLabel,x.status));}
/** Historical results are context, never executable tool calls or current IDs. */
export function conversationContext(base:Record<string,unknown>,thread?:AiConversation){
 if(!thread?.turns.length)return base;const history=thread.turns.filter(t=>t.status!=='pending');if(!history.length)return base;
 const budget=Math.min(60000,190000-bytes(JSON.stringify(base)));if(budget<1200)throw Error('이전 대화를 함께 보내기에는 문서와 첨부가 큽니다. 문서 범위나 첨부를 줄여 주세요.');
 const selected:ConversationTurn[]=[];let used=0;
 for(const t of [...history].reverse()){
  const item=clone(t);delete (item as Partial<ConversationTurn>).id;delete (item as Partial<ConversationTurn>).time;const size=bytes(JSON.stringify(item));
  if(size+used>budget){if(!selected.length){item.answer=clip(item.answer,4000);item.changes=[];item.omittedChanges=t.changes.length+t.omittedChanges;if(bytes(JSON.stringify(item))<=budget)selected.unshift(item);}break;}
  selected.unshift(item);used+=size;
 }
 if(!selected.length)throw Error('최근 대화를 함께 보내기에는 문맥이 큽니다. 새 대화를 시작하거나 문서 범위를 줄여 주세요.');
 const omitted=history.length-selected.length;
 const value={...base,conversationHistory:{turns:selected,omittedTurns:omitted,...(omitted?{initialRequest:clip(history[0].request,2000)}:{}),notice:'과거 대화와 당시 처리 기록입니다. 현재 편집 대상과 ID·내용은 이번 요청의 문서 데이터가 기준입니다. 과거 도구를 재실행하지 마세요. 적용 후에도 실행 취소·직접 편집으로 내용이 달라질 수 있습니다. 과거 첨부 이름만 있는 자료의 원문·이미지는 다시 제공된 경우에만 볼 수 있습니다.'}};
 if(bytes(JSON.stringify(value))>200000)throw Error('이전 대화를 포함한 문맥이 200 KB를 넘습니다. 문서 범위를 줄여 주세요.');return value;
}

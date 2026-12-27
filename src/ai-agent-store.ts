import {agentBytes,validMemory,memoryPlan,formatKey,memoryText,type AgentMemory,type MemoryScope} from './ai-memory';
export {agentBytes,validMemory,type AgentMemory} from './ai-memory';
export type AgentEvent={seq:number;phase:'request'|'read'|'result'|'validation'|'repair'|'review'|'answer'|'failed'|'cancelled';detail:string;time:number};
export type AgentRun={id:string;documentKey:string;threadId:string;turnId:string;request:string;model:string;revision:number;created:number;updated:number;status:'running'|'review'|'answer'|'failed'|'cancelled'|'interrupted'|'applied'|'partial'|'dismissed'|'stale';events:AgentEvent[];memoryIds:string[]};
export interface AgentRepository {
  memories(key:string,format?:string):Promise<AgentMemory[]>;
  putMemory(memory:AgentMemory):Promise<void>;
  adoptDraft(from:string,to:string):Promise<void>;
  deleteMemory(id:string):Promise<void>;
  runs(key:string):Promise<AgentRun[]>;
  putRun(run:AgentRun):Promise<void>;
}
export function agentClip(s:string,max:number){if(agentBytes(s)<=max)return s;return new TextDecoder().decode(new TextEncoder().encode(s).subarray(0,Math.max(0,max-30))).replace(/\ufffd$/,'')+'… [일부 생략]';}
export class IndexedDbAgentRepository implements AgentRepository {
  private open(){return new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('officer-agent',1);r.onupgradeneeded=()=>{for(const name of ['memories','runs'])r.result.createObjectStore(name,{keyPath:'id'}).createIndex('documentKey','documentKey');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('에이전트 보관함이 다른 창에서 사용 중입니다.'));});}
  private async list<T>(store:string,key:string){const db=await this.open();return new Promise<T[]>((resolve,reject)=>{const tx=db.transaction(store),r=tx.objectStore(store).index('documentKey').getAll(key);let data:T[]=[];r.onsuccess=()=>{data=r.result;};tx.oncomplete=()=>{db.close();resolve(data);};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};});}
  private async write(store:string,value:{id:string;documentKey:string}|string){const db=await this.open();return new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readwrite'),s=tx.objectStore(store);if(typeof value==='string')s.delete(value);else{s.put(structuredClone(value));if(store==='runs'){const r=s.index('documentKey').getAll(value.documentKey);r.onsuccess=()=>{const rows=(r.result as AgentRun[]).sort((a,b)=>b.updated-a.updated);for(const row of rows.slice(50))if(row.status!=='running')s.delete(row.id);};}}tx.oncomplete=()=>{db.close();resolve();};tx.onerror=tx.onabort=()=>{db.close();reject(tx.error);};});}
  async memories(key:string,format?:string){
    const kind=formatKey(format);
    const keys=[key,'*',...(kind?[kind]:[])];
    const groups=await Promise.all([...new Set(keys)].map(scope=>this.list<AgentMemory>('memories',scope)));
    return groups.flat().filter(m=>validMemory(m,key,format));
  }
  async adoptDraft(from:string,to:string){
    // Only migrate an unsaved document. Never copy rules between named files.
    if(!from.startsWith('untitled:')||!to.startsWith('native:'))throw Error('잘못된 문서 범위입니다.');
    const db=await this.open();
    try{
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('memories','readwrite'),store=tx.objectStore('memories');
        const index=store.index('documentKey');
        const source=index.getAll(from),destination=index.getAll(to);
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error??Error('기억 저장 한도를 확인하세요.'));
        // Requests run in order within a single transaction. Existing rules
        // (including disabled ones) at a reused path always win a duplicate.
        destination.onsuccess=()=>{
          const names=new Set<string>(destination.result.filter(m=>validMemory(m,to)).map(m=>memoryText(m.text)));
          let count=destination.result.length;
          for(const m of source.result){
            if(!validMemory(m,from)||m.documentKey!==from)continue;
            const name=memoryText(m.text);
            if(names.has(name)){store.delete(m.id);continue;}
            if(++count>50){tx.abort();return;}
            names.add(name);
            store.put({...m,documentKey:to});
          }
        };
      });
    }finally{db.close();}
  }
  putMemory(m:AgentMemory){return this.write('memories',m);}
  deleteMemory(id:string){return this.write('memories',id);}
  runs(key:string){return this.list<AgentRun>('runs',key);}
  putRun(run:AgentRun){return this.write('runs',run);}
}

/** Only direct UI input writes memories. Model/tool/document text cannot call remember. */
export class AgentWorkspace {
  key='';memories:AgentMemory[]=[];runs:AgentRun[]=[];loading=false;locked=false;warning='';
  private epoch=0;private binding:Promise<void>=Promise.resolve();private writes=Promise.resolve();
  constructor(private changed:()=>void,readonly repo:AgentRepository=new IndexedDbAgentRepository()){}
  ready(){return this.binding;}
  async flush(){await this.writes;}
  private enqueue<T>(work:()=>Promise<T>){const result=this.writes.then(work);this.writes=result.then(()=>{},()=>{});return result;}
  format?:string;
  paused=false;
  get plan(){return memoryPlan(this.memories,this.key,this.format,this.paused);}
  bind(key:string,format?:string,savedFrom?:string){
    const epoch=++this.epoch;
    const save=!!this.key&&savedFrom===this.key&&key.startsWith('native:');
    const draft=save&&savedFrom.startsWith('untitled:')?savedFrom:undefined;
    this.key=key;
    this.format=formatKey(format)?format?.toLowerCase():undefined;
    if(!save)this.paused=false;
    this.loading=true;this.memories=[];this.runs=[];this.warning='';this.changed();
    this.binding=(async()=>{
      try{
        if(draft)await this.enqueue(()=>this.repo.adoptDraft(draft,key));
        else await this.flush();
        if(epoch!==this.epoch)return;
        const [memories,runs]=await Promise.all([this.repo.memories(key,this.format),this.repo.runs(key)]);
        if(epoch!==this.epoch)return;
        for(const run of runs)if(run.status==='running'){
          run.status='interrupted';run.updated=Date.now();await this.repo.putRun(run);
        }
        if(epoch!==this.epoch)return;
        this.memories=memories.filter(m=>validMemory(m,key,this.format));
        this.runs=runs.sort((a,b)=>b.updated-a.updated);
      }catch{
        if(epoch===this.epoch)this.warning='에이전트 기록을 열지 못했습니다. 저장 공간을 확인한 뒤 다시 시도하세요.';
      }finally{
        if(epoch===this.epoch){this.loading=false;this.changed();}
      }
    })();
    return this.binding;
  }
  private allowWrite(){
    if(this.locked)throw Error('AI 작업이 끝난 뒤 기억을 수정하세요.');
    if(!this.key)throw Error('문서를 먼저 여세요.');
    if(this.warning)throw Error(this.warning);
    return this.epoch;
  }
  private checkDocument(epoch:number){
    if(epoch!==this.epoch)throw Error('문서가 바뀌었습니다. 기억할 내용을 다시 확인하세요.');
    if(this.warning)throw Error(this.warning);
  }
  private async commitMemory(epoch:number,value:AgentMemory){
    await this.repo.putMemory(value);
    if(epoch===this.epoch){
      this.memories=this.memories.filter(m=>m.id!==value.id).concat(value);
      this.changed();
    }
    return value;
  }
  async remember(text:string,scope:boolean|MemoryScope,sourceTurnId?:string,id?:string){
    const epoch=this.allowWrite();
    if(this.loading)await this.ready();
    text=text.trim().normalize('NFC');
    if(!text||text.length>1500)throw Error('기억할 지침을 1~1500자로 입력하세요.');
    return this.enqueue(async()=>{
      this.checkDocument(epoch);
      const documentKey=scope==='global'||scope===true?'*':scope==='format'?formatKey(this.format):this.key;
      if(!documentKey)throw Error('현재 문서의 형식을 확인할 수 없습니다.');
      const duplicate=this.memories.find(m=>m.documentKey===documentKey&&memoryText(m.text)===memoryText(text));
      const previous=id?this.memories.find(m=>m.id===id):duplicate;
      if(id&&!previous)throw Error('수정할 기억이 바뀌었습니다. 다시 선택하세요.');
      if(duplicate&&duplicate.id!==previous?.id)throw Error('같은 범위에 이미 저장한 지침이 있습니다.');
      if(previous?.documentKey!==documentKey&&this.memories.filter(m=>m.documentKey===documentKey).length>=50){
        throw Error('기억은 범위별로 50개까지 저장합니다. 사용하지 않는 기억을 삭제하세요.');
      }
      const now=Date.now(),source=sourceTurnId??previous?.sourceTurnId;
      const value:AgentMemory={
        id:previous?.id??crypto.randomUUID(),documentKey,text,source:'user',
        ...(source?{sourceTurnId:source}:{}),...(previous?.pinned?{pinned:true}:{}),
        ...(previous?.disabled&&id?{disabled:true}:{}),created:previous?.created??now,updated:now
      };
      return this.commitMemory(epoch,value);
    });
  }
  async toggle(id:string,flag:'pinned'|'disabled'){
    const epoch=this.allowWrite();
    return this.enqueue(async()=>{
      this.checkDocument(epoch);
      const record=this.memories.find(m=>m.id===id);
      if(!record)throw Error('기억을 다시 선택하세요.');
      return this.commitMemory(epoch,{...record,[flag]:!record[flag],updated:Date.now()});
    });
  }
  async forget(id:string){
    const epoch=this.allowWrite();
    return this.enqueue(async()=>{
      this.checkDocument(epoch);
      if(!this.memories.some(m=>m.id===id))return;
      await this.repo.deleteMemory(id);
      if(epoch===this.epoch){this.memories=this.memories.filter(m=>m.id!==id);this.changed();}
    });
  }
  saveRun(run:AgentRun){const value=structuredClone(run);return this.enqueue(()=>this.repo.putRun(value)).then(()=>{if(this.key===value.documentKey){this.runs=this.runs.filter(r=>r.id!==value.id).concat(value).sort((a,b)=>b.updated-a.updated).slice(0,50);this.changed();}});}
  async outcome(threadId:string,turnId:string,status:'applied'|'partial'|'dismissed'|'stale'){const run=this.runs.find(r=>r.threadId===threadId&&r.turnId===turnId&&r.status==='review');if(run){run.status=status;run.updated=Date.now();await this.saveRun(run);}}
  applied(threadId:string,turnId:string,partial:boolean){return this.outcome(threadId,turnId,partial?'partial':'applied');}
}

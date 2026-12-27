/** Only direct user input can be written. Scope keys stay in local storage. */
export type AgentMemory={
  id:string;documentKey:string;text:string;source:'user';sourceTurnId?:string;
  created:number;updated:number;pinned?:boolean;disabled?:boolean;
};
export type MemoryScope='document'|'format'|'global';
export const memoryBudget=6000;
export const agentBytes=(s:string)=>new TextEncoder().encode(s).length;
export const memoryText=(value:string)=>value.normalize('NFC').trim().replace(/\s+/g,' ');
export function formatKey(value?:string){
  const format=value?.toLowerCase();
  return format&&/^(?:docx|hwpx?|xlsx?|csv|ods|tsv|pdf|pptx|md)$/.test(format)?'format:'+format:undefined;
}
export function validMemory(m:AgentMemory,key:string,format?:string){
  return !!m&&typeof m.id==='string'&&!!m.id&&m.id.length<=256&&typeof m.documentKey==='string'&&
    (m.documentKey===key||m.documentKey==='*'||m.documentKey===formatKey(format))&&
    m.source==='user'&&typeof m.text==='string'&&!!m.text.trim()&&m.text.length<=1500&&Number.isFinite(m.updated)&&
    (m.pinned===undefined||typeof m.pinned==='boolean')&&(m.disabled===undefined||typeof m.disabled==='boolean');
}
export type MemoryEntry={id:string;scope:'this-document'|'same-format'|'all-documents';text:string};
type Reason='included'|'disabled'|'duplicate'|'budget'|'paused';
export function memoryPlan(items:AgentMemory[],key:string,format?:string,paused=false){
  const entries:MemoryEntry[]=[],reasons=new Map<string,Reason>(),texts=new Set<string>();
  const rank=(m:AgentMemory)=>m.documentKey===key?0:m.documentKey==='*'?2:1;
  // A correction for this document wins over general style preferences.
  const ordered=items.filter(m=>validMemory(m,key,format)).sort((a,b)=>
    rank(a)-rank(b)||Number(!!b.pinned)-Number(!!a.pinned)||
    Number(!!b.sourceTurnId)-Number(!!a.sourceTurnId)||b.updated-a.updated||a.id.localeCompare(b.id));
  let bytes=2; // JSON array brackets. Measure only what the provider will see.
  for(const m of ordered){
    if(reasons.has(m.id))continue;
    if(m.disabled||paused){reasons.set(m.id,m.disabled?'disabled':'paused');continue;}
    const normalized=memoryText(m.text);
    if(texts.has(normalized)){reasons.set(m.id,'duplicate');continue;}
    const entry:MemoryEntry={id:m.id,scope:m.documentKey===key?'this-document':m.documentKey==='*'?'all-documents':'same-format',text:m.text};
    const size=agentBytes(JSON.stringify(entry))+(entries.length?1:0);
    // A large entry that does not fit must not exclude shorter items below it.
    if(bytes+size>memoryBudget){reasons.set(m.id,'budget');continue;}
    bytes+=size;entries.push(entry);texts.add(normalized);reasons.set(m.id,'included');
  }
  return {entries,reasons,ordered,bytes};
}

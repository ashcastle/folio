import type { AiRequest } from './ai';

export const services = {
  openrouter: {label:'OpenRouter', endpoint:'https://openrouter.ai/api/v1'},
  codex: {label:'Codex 로그인', endpoint:''},
  nous: {label:'Nous Portal · Hermes', endpoint:'https://inference-api.nousresearch.com/v1'},
  openai: {label:'OpenAI API', endpoint:'https://api.openai.com/v1'},
  gemini: {label:'Google Gemini', endpoint:'https://generativelanguage.googleapis.com/v1beta/openai'},
  deepseek: {label:'DeepSeek', endpoint:'https://api.deepseek.com/v1'},
  ollama: {label:'Ollama · 로컬', endpoint:'http://127.0.0.1:11434/v1'},
  lmstudio: {label:'LM Studio · 로컬', endpoint:'http://127.0.0.1:1234/v1'},
  custom: {label:'직접 입력 · OpenAI 호환', endpoint:''}
} as const;
export type Service = keyof typeof services;
export type Credential = {id:string;kind:'session'|'keychain'};
export type Profile = {
  id:string;name:string;provider:Service;model:string;endpoint:string;
  codexModel:string;codexReasoningEffort:string;credential?:Credential;
};
export type Connections={active:string;profiles:Profile[]};
export const STORAGE='estimate-ai-settings';
export const MAX_PROFILES=20;
const clean=(s:unknown,n=200)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,n):'';
export const isLocal=(endpoint:string)=>{
  try{return /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(endpoint).hostname);}catch{return false;}
};
export function normalizeEndpoint(value:string){
  const address=value.trim();
  if(!address||address.length>2048||/[\x00-\x20\x7f?#\\]/.test(address))throw new Error('API 주소에 공백, 쿼리, #을 넣을 수 없습니다.');
  let url:URL;
  try{url=new URL(address);}catch{throw new Error('올바른 API 주소를 입력하세요.');}
  if(url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&isLocal(address))){
    throw new Error('로그인 정보가 없는 HTTPS 주소를 입력하세요. 로컬 서버는 HTTP도 사용할 수 있습니다.');
  }
  url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/chat\/completions$/,'')||'/v1';
  return url.href;
}

export function makeProfile(provider:Service='openrouter',id=crypto.randomUUID() as string):Profile{
  return {id,name:services[provider].label,provider,endpoint:services[provider].endpoint,
    model:provider==='openrouter'?'openrouter/auto':'',codexModel:'',codexReasoningEffort:''};
}
export function credentialOf(value:unknown):Credential|undefined{
  if(!value||typeof value!=='object')return;
  const {id,kind}=value as Credential;
  if((kind==='session'||kind==='keychain')&&typeof id==='string'&&/^[A-Za-z0-9_-]{43}$/.test(id))return {id,kind};
}
function restore(data:unknown,legacy=false):Profile|undefined{
  if(!data||typeof data!=='object')return;
  const raw=data as Partial<Profile>;
  const id=legacy?'default':raw.id;
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id))return;
  let service:Service=raw.provider&&Object.hasOwn(services,raw.provider)?raw.provider:'openrouter';
  let endpoint='';
  if(service!=='codex'){
    try{endpoint=normalizeEndpoint(raw.endpoint||services[service].endpoint);}catch{return;}
    // Preserve old OpenAI-compatible hosts without suggesting an OpenRouter login.
    if(services[service].endpoint!==endpoint)service='custom';
  }
  const p=makeProfile(service,id);
  p.name=clean(raw.name,54)||p.name;
  p.model=clean(raw.model)||p.model;
  p.endpoint=endpoint;
  p.codexModel=clean(raw.codexModel);
  p.codexReasoningEffort=clean(raw.codexReasoningEffort,36);
  const c=credentialOf(raw.credential);
  if(service!=='codex'&&c?.kind==='keychain')p.credential=c;
  return p;
}

export function readConnections(raw:string|null,mobile=false):Connections{
  const profiles:Profile[]=[];
  let selected='';
  try{
    const stored=JSON.parse(raw||'null');
    const list=Array.isArray(stored?.profiles)?stored.profiles:[];
    if(list.length){
      for(const candidate of list.slice(0,MAX_PROFILES)){
        const p=restore(candidate);
        if(p&&!profiles.some(other=>other.id===p.id))profiles.push(p);
      }
      selected=stored.active;
    }else{
      const old=restore(stored,true);
      if(old)profiles.push(old);
      if(old?.provider==='codex'&&stored.endpoint){
        const api=restore({...stored,provider:'openrouter'},true);
        if(api)profiles.push({...api,id:'previous-api'});
      }
    }
  }catch{/* A broken or obsolete value must not block starting the editor. */}
  const available=profiles.filter(p=>!mobile||p.provider!=='codex');
  if(!available.length){
    const first=makeProfile('openrouter',profiles.length?crypto.randomUUID():'default');
    profiles.push(first);available.push(first);
  }
  return {profiles,active:(available.find(p=>p.id===selected)??available[0]).id};
}
export function writeConnections(data:Connections){
  const profiles=data.profiles.map(p=>{
    // Use a fixed schema. No typed key, temporary handle, model list or login code.
    const item=restore(p);
    if(!item)throw new Error('저장할 수 없는 AI 연결입니다.');
    return item;
  });
  const active=profiles.find(p=>p.id===data.active);
  if(!active||profiles.length>MAX_PROFILES)throw new Error('AI 연결을 확인하세요.');
  // Retain the four non-secret fields read by earlier Folio builds.
  return JSON.stringify({version:2,active:data.active,profiles,provider:active.provider==='codex'?'codex':'openrouter',
    endpoint:active.endpoint,model:active.model,codexModel:active.codexModel,codexReasoningEffort:active.codexReasoningEffort});
}

export function routing(profile:Profile,webKey:string):Pick<AiRequest,'provider'|'model'|'endpoint'|'apiKey'|'credential'|'reasoningEffort'>{
  if(profile.provider==='codex')return {provider:'codex',model:profile.codexModel,endpoint:'',apiKey:'',reasoningEffort:profile.codexReasoningEffort||undefined};
  return {provider:profile.provider==='openrouter'?'openrouter':'compatible',model:profile.model,
    apiKey:profile.credential?'':webKey,credential:profile.credential,endpoint:profile.endpoint};
}

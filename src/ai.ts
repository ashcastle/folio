import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { AiCompletionStream, AiSseParser } from './ai-stream';
import prompts from './ai-prompts.json';
import agentDefinitions from './ai-agent-tools.json';
import documentDefinitions from './document-ai-tools.json';
import spreadsheetDefinitions from './spreadsheet-ai-tools.json';
import hwpDefinitions from './ai-hwp-tools.json';
import markdownDefinitions from './markdown-ai-tools.json';
import type { ToolCall } from './ai-tool-types';
export type AiResponse = {calls:ToolCall[];message?:string};
export type AiMode = 'document'|'spreadsheet'|'hwp'|'markdown';
export type AiImage = {name:string;mimeType:string;data:string};
export type AiRequest = {endpoint:string;model:string;apiKey:string;instruction:string;context:string;provider?:'openrouter'|'codex'|'compatible';credential?:import('./ai-connections').Credential;mode?:AiMode;reasoningEffort?:string;images?:AiImage[]};
export type AiProgress = {requestId?:string;phase:'connecting'|'connected'|'thinking'|'receiving'|'tool'|'validating';detail?:string;receivedBytes?:number;calls?:ToolCall[];timeoutMs?:number};
export type AiRequestOptions = {onProgress?:(progress:AiProgress)=>void;signal?:AbortSignal;requestId?:string};
const IDLE_TIMEOUT_MS=120_000,TOTAL_TIMEOUT_MS=600_000,MAX_RESPONSE_BYTES=1024*1024;
export type CodexStatus = {installed:boolean;loggedIn:boolean;message:string};
export async function getCodexStatus():Promise<CodexStatus> { return isTauri()?invoke('codex_status'):{installed:false,loggedIn:false,message:'Codex 로그인은 Folio 데스크톱 앱에서 사용할 수 있습니다.'}; }
export async function loginCodex():Promise<CodexStatus> { if(!isTauri())throw new Error('Codex 로그인은 Folio 데스크톱 앱에서 사용할 수 있습니다.');return invoke('codex_login'); }
export async function cancelCodexLogin():Promise<void> { if(isTauri())await invoke('codex_cancel_login'); }
export function aiToolDefinitions(mode:AiMode) { const tools={document:documentDefinitions,spreadsheet:spreadsheetDefinitions,hwp:hwpDefinitions,markdown:markdownDefinitions}[mode];if(!tools)throw new Error('허용하지 않은 AI 편집 모드입니다.');return [...tools,...agentDefinitions]; }
function validateValue(value:unknown,rule:any,depth=0):void {
  if(depth>10)throw new Error('AI 도구 인자가 너무 깊습니다.');
  const types=Array.isArray(rule.type)?rule.type:[rule.type];
  const valid=types.some((type:string)=>type==='null'?value===null:type==='array'?Array.isArray(value):type==='object'?!!value&&typeof value==='object'&&!Array.isArray(value):type==='number'?typeof value==='number'&&Number.isFinite(value):type==='integer'?typeof value==='number'&&Number.isInteger(value):typeof value===type);
  if(!valid)throw new Error('AI 도구 인자의 형식이 올바르지 않습니다.');
  if(rule.enum&&!rule.enum.includes(value))throw new Error('AI 도구 인자의 선택 값이 올바르지 않습니다.');
  if(typeof value==='string'&&((rule.minLength!==undefined&&value.length<rule.minLength)||(rule.maxLength!==undefined&&value.length>rule.maxLength)))throw new Error('AI 도구 인자가 너무 길거나 짧습니다.');
  if(typeof value==='number'&&((rule.minimum!==undefined&&value<rule.minimum)||(rule.maximum!==undefined&&value>rule.maximum)||(rule.exclusiveMinimum!==undefined&&value<=rule.exclusiveMinimum)||(rule.exclusiveMaximum!==undefined&&value>=rule.exclusiveMaximum)))throw new Error('AI 도구 숫자가 범위를 벗어났습니다.');
  if(Array.isArray(value)){if((rule.minItems!==undefined&&value.length<rule.minItems)||(rule.maxItems!==undefined&&value.length>rule.maxItems))throw new Error('AI 도구 배열 크기가 올바르지 않습니다.');for(const entry of value)validateValue(entry,rule.items,depth+1);}
  else if(value&&typeof value==='object'){const args=value as Record<string,unknown>;if((rule.required??[]).some((key:string)=>!Object.hasOwn(args,key))||(rule.minProperties!==undefined&&Object.keys(args).length<rule.minProperties))throw new Error('AI 도구의 필수 인자가 없습니다.');for(const [key,entry]of Object.entries(args)){if(!Object.hasOwn(rule.properties??{},key))throw new Error('AI 도구에 허용하지 않은 속성이 있습니다.');validateValue(entry,rule.properties[key],depth+1);}}
}

function validateImages(images:AiImage[] = []):void {
  if(!Array.isArray(images)||images.length>4)throw new Error('이미지는 최대 4개까지 첨부할 수 있습니다.');
  let total=0;
  for(const image of images){
    if(!image||!['image/png','image/jpeg','image/webp'].includes(image.mimeType)||typeof image.name!=='string'||!image.name.trim()||image.name.length>255||typeof image.data!=='string')throw new Error('PNG, JPEG, WebP 이미지만 첨부할 수 있습니다.');
    if(image.data.length>4*Math.ceil(5*1024*1024/3)||!image.data.length||image.data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))throw new Error('첨부 이미지 데이터가 올바르지 않거나 5 MB를 초과합니다.');
    const bytes=image.data.length/4*3-(image.data.endsWith('==')?2:image.data.endsWith('=')?1:0);
    if(bytes>5*1024*1024)throw new Error('이미지는 한 개당 5 MB 이하여야 합니다.');
    const signature=atob(image.data.slice(0,Math.min(32,image.data.length)));
    const png=signature.startsWith('\x89PNG\r\n\x1a\n'),jpeg=signature.startsWith('\xff\xd8\xff'),webp=signature.startsWith('RIFF')&&signature.slice(8,12)==='WEBP';
    if(!(image.mimeType==='image/png'?png:image.mimeType==='image/jpeg'?jpeg:webp))throw new Error('첨부 이미지의 형식과 실제 데이터가 일치하지 않습니다.');
    total+=bytes;
  }
  if(total>12*1024*1024)throw new Error('첨부 이미지의 전체 크기는 12 MB 이하여야 합니다.');
}

function cancelled():Error { return new Error('AI 요청을 취소했습니다. 변경안은 적용하지 않았습니다.'); }
function ensureNotAborted(signal?:AbortSignal):void { if(signal?.aborted)throw cancelled(); }
function withAbort<T>(work:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise<T>((resolve,reject)=>{
    const cleanup=()=>signal.removeEventListener('abort',abort);
    const abort=()=>{cleanup();reject(signal.reason??cancelled());};
    signal.addEventListener('abort',abort,{once:true});
    work.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
    if(signal.aborted)abort();
  });
}

export function aiSystemPrompt(mode:AiMode):string { return `${prompts.common}\n\n${prompts[mode]}`; }

export async function requestAiPlan(request:AiRequest,options:AiRequestOptions={}):Promise<AiResponse> {
  const mode=request.mode??'document',toolDefinitions=aiToolDefinitions(mode);
  ensureNotAborted(options.signal);validateImages(request.images);
  if(!request.instruction.trim()||new TextEncoder().encode(request.instruction).length>12000||new TextEncoder().encode(request.context).length>200000)throw new Error('AI 요청은12 KB, 문서 데이터는200 KB 이하여야 합니다.');
  const dataContext=JSON.parse(request.context);if(!dataContext||Array.isArray(dataContext)||typeof dataContext!=='object')throw new Error('현재 문서 데이터는 객체여야 합니다.');
  const requestId=options.requestId??crypto.randomUUID();
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(requestId))throw new Error('AI 요청 식별자가 올바르지 않습니다.');
  const progress=(event:AiProgress)=>options.onProgress?.({...event,requestId});
  const validateCall=(call:any):ToolCall=>{
    const definition=toolDefinitions.find(tool=>tool.function.name===call?.function?.name);
    if(!call||call.type!=='function'||!definition)throw new Error('허용하지 않은 AI 도구 호출입니다.');
    let args;try{args=JSON.parse(call.function.arguments);}catch{throw new Error('AI 도구 인자가 올바르지 않습니다.');}
    if(!args||Array.isArray(args)||typeof args!=='object')throw new Error('AI 도구 인자는 객체여야 합니다.');
    validateValue(args,definition.function.parameters);return {name:call.function.name,arguments:args};
  };
  const validateNative=(calls:ToolCall[]):ToolCall[]=>{
    if(!Array.isArray(calls)||calls.length>40)throw new Error('도구 호출 개수가 올바르지 않습니다.');
    return calls.map(call=>validateCall({type:'function',function:{name:call?.name,arguments:JSON.stringify(call?.arguments)}}));
  };
  if(isTauri()){
    const channel=new Channel<AiProgress>();
    const controller=new AbortController();
    let active=true;
    const abort=()=>{if(!active)return;controller.abort(cancelled());void invoke('cancel_ai_plan',{requestId}).catch(()=>{});};
    options.signal?.addEventListener('abort',abort,{once:true});
    channel.onmessage=event=>{
      if(!active||controller.signal.aborted||(event.requestId&&event.requestId!==requestId))return;
      try{progress({...event,...(event.calls?{calls:validateNative(event.calls)}:{})});}
      catch(error){controller.abort(error);void invoke('cancel_ai_plan',{requestId}).catch(()=>{});}
    };
    try{
      progress({phase:'connecting',detail:'AI 연결을 시작합니다.',timeoutMs:IDLE_TIMEOUT_MS});
      ensureNotAborted(options.signal);
      const common={instruction:request.instruction,context:request.context,mode,model:request.model,images:request.images,requestId,onProgress:channel};
      const work=request.provider==='codex'
        ?invoke<AiResponse>('codex_plan',{...common,reasoningEffort:request.reasoningEffort})
        :invoke<AiResponse>('ai_plan',{...request,...common});
      if(options.signal?.aborted)abort();
      const response=await withAbort(work,controller.signal);
      const calls=validateNative(response.calls);
      if(!calls.length&&!response.message?.trim())throw new Error('AI 제안이 비어 있습니다.');
      progress({phase:'validating',detail:'받은 변경안의 도구와 인자를 확인했습니다.',calls});
      return {...response,calls};
    }finally{active=false;options.signal?.removeEventListener('abort',abort);channel.onmessage=()=>{};}
  }
  if(request.provider==='codex')throw new Error('Codex AI는 Folio 데스크톱 앱에서 사용할 수 있습니다.');
  if(request.credential)throw new Error('저장된 인증 정보는 앱에서만 사용할 수 있습니다.');
  const endpoint=new URL(request.endpoint);
  if(endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw new Error('API 주소에는 계정 정보, 쿼리, 해시를 넣을 수 없습니다.');
  if(endpoint.protocol!=='https:'&&!(endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)))throw new Error('HTTPS 또는 로컬 AI 주소를 입력하세요.');
  const url=request.endpoint.replace(/\/$/,'').replace(/\/chat\/completions$/,'')+'/chat/completions';
  const controller=new AbortController();
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,idleTimer:ReturnType<typeof setTimeout>|undefined,size=0,phase:AiProgress['phase']='connecting';
  const timeout=(total:boolean)=>{
    const at=phase==='connecting'?'서버 연결 응답을 기다리는 중':phase==='connected'?'모델의 첫 응답을 기다리는 중':phase==='thinking'?'모델의 처리 신호를 받은 뒤 다음 응답을 기다리는 중':'변경안 데이터를 받는 중';
    controller.abort(new Error(total?`AI 요청이 전체 제한 시간 10분을 넘었습니다. 마지막 상태: ${at}. 요청 범위를 줄여 다시 시도해 주세요.`:`AI 요청이 120초 동안 새 데이터를 받지 못했습니다. 마지막 상태: ${at}. 모델 처리 지연이나 네트워크 문제일 수 있습니다. 변경안은 적용하지 않았습니다.`));
  };
  const touch=()=>{if(idleTimer)clearTimeout(idleTimer);idleTimer=setTimeout(()=>timeout(false),IDLE_TIMEOUT_MS);};
  const totalTimer=setTimeout(()=>timeout(true),TOTAL_TIMEOUT_MS);
  const abort=()=>controller.abort(cancelled());
  options.signal?.addEventListener('abort',abort,{once:true});
  const emit=(next:AiProgress['phase'],detail:string,calls?:ToolCall[])=>{phase=next;progress({phase,detail,receivedBytes:size,timeoutMs:IDLE_TIMEOUT_MS,...(calls?{calls}:{})});};
  try{
    ensureNotAborted(options.signal);touch();emit('connecting','AI 서버의 연결 응답을 기다립니다.');
    const text=JSON.stringify({instruction:request.instruction,[mode]:dataContext});
    const content=request.images?.length?[{type:'text',text},...request.images.map(image=>({type:'image_url',image_url:{url:`data:${image.mimeType};base64,${image.data}`}}))]:text;
    const response=await withAbort(fetch(url,{method:'POST',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json',...(request.apiKey?{Authorization:`Bearer ${request.apiKey}`}:{}),...(endpoint.hostname==='openrouter.ai'?{'X-OpenRouter-Title':'Folio'}:{})},body:JSON.stringify({model:request.model,stream:true,messages:[{role:'system',content:aiSystemPrompt(mode)},{role:'user',content}],tools:toolDefinitions,tool_choice:'auto',...(endpoint.hostname==='openrouter.ai'?{provider:{require_parameters:true}}:{}),max_tokens:16384}),signal:controller.signal}),controller.signal);
    if(!response.ok)throw new Error(`${endpoint.hostname==='openrouter.ai'?'OpenRouter':'AI 서버'} 요청 실패 (${response.status}). 키·모델·잔액을 확인하세요.`);
    touch();emit('connected','서버에 연결되었습니다. 모델 응답을 기다립니다.');
    if(Number(response.headers.get('content-length')||0)>MAX_RESPONSE_BYTES)throw new Error('AI 응답이 너무 큽니다.');
    reader=response.body?.getReader();if(!reader)throw new Error('AI 응답이 비어 있습니다.');
    const decoder=new TextDecoder();let raw='';
    const streaming=response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')??false;
    const completion=new AiCompletionStream(validateCall,calls=>emit('tool',`${calls.length}개 변경안의 내용을 받았습니다.`,calls),activity=>emit(activity,activity==='thinking'?'모델의 처리 신호를 받고 있습니다.':'변경안 응답을 받고 있습니다.'));
    const parser=new AiSseParser((data,event)=>completion.accept(data,event));
    while(true){
      const {value,done}=await withAbort(reader.read(),controller.signal);if(done)break;
      size+=value.length;if(size>MAX_RESPONSE_BYTES)throw new Error('AI 응답이 너무 큽니다.');touch();
      const chunk=decoder.decode(value,{stream:true});
      if(streaming){parser.push(chunk);progress({phase,receivedBytes:size,timeoutMs:IDLE_TIMEOUT_MS});}
      else{raw+=chunk;emit('receiving','변경안 응답을 받고 있습니다.');}
    }
    const rest=decoder.decode();
    let result:AiResponse;
    if(streaming){parser.push(rest);parser.finish();result=completion.finish();}
    else{
      raw+=rest;let data;try{data=JSON.parse(raw);}catch{throw new Error('AI 응답이 올바르지 않습니다.');}
      const choice=data?.choices?.[0];if(!choice)throw new Error('AI 응답이 올바르지 않습니다.');
      if(choice.finish_reason==='length')throw new Error('AI 제안이 중간에 잘렸습니다. 요청 범위를 줄여 주세요.');
      if(choice.finish_reason==='content_filter'||choice.finish_reason==='error')throw new Error('AI 서비스가 변경안 생성을 완료하지 못했습니다.');
      const rawCalls=choice.message?.tool_calls??[];if(!Array.isArray(rawCalls)||rawCalls.length>40)throw new Error('도구 호출 개수가 올바르지 않습니다.');
      const calls=rawCalls.map(validateCall),message=typeof choice.message?.content==='string'?choice.message.content:undefined;
      if(!calls.length&&!message?.trim())throw new Error('AI 제안이 비어 있습니다.');
      result={calls,message};if(calls.length)emit('tool',`${calls.length}개 변경안의 내용을 받았습니다.`,calls);
    }
    emit('validating','받은 변경안의 도구와 인자를 확인했습니다.',result.calls);return result;
  }catch(error){
    if(controller.signal.aborted)throw controller.signal.reason??cancelled();
    throw error;
  }finally{
    clearTimeout(totalTimer);if(idleTimer)clearTimeout(idleTimer);options.signal?.removeEventListener('abort',abort);
    if(reader){void reader.cancel().catch(()=>{});reader.releaseLock();}
  }
}

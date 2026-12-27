import {afterEach,beforeEach,it,expect,vi} from 'vitest';
const invoke=vi.hoisted(()=>vi.fn<(...args:any[])=>Promise<any>>());
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true,invoke,Channel:class {onmessage:(event:unknown)=>void=()=>{};}}));
import {requestAiPlan,type AiRequest,type AiProgress} from './ai';
const request:AiRequest={provider:'codex',model:'selected-model',reasoningEffort:'high',mode:'document',instruction:'제목 추가',context:'{}',apiKey:'',endpoint:''};
beforeEach(()=>{invoke.mockReset();invoke.mockResolvedValue({calls:[],message:'추가할 제목을 알려 주세요.'});});
afterEach(()=>vi.restoreAllMocks());
it('passes the selected Codex model and Thinking to the native command',async()=>{
  await requestAiPlan(request,{requestId:'native-test'});
  expect(invoke).toHaveBeenCalledWith('codex_plan',expect.objectContaining({model:'selected-model',reasoningEffort:'high',mode:'document',instruction:'제목 추가',context:'{}',requestId:'native-test',onProgress:expect.any(Object)}));
});

it('native channel delivers validated complete calls and stops accepting late or other-request events',async()=>{
  const events:AiProgress[]=[],calls=[{name:'update_paragraph',arguments:{id:'block-1',text:'새 문장'}}];
  let channel:any;
  invoke.mockImplementationOnce(async(_command,args)=>{
    channel=args.onProgress;
    channel.onmessage({requestId:'other-request',phase:'tool',calls});
    channel.onmessage({requestId:'native-progress',phase:'thinking'});
    channel.onmessage({requestId:'native-progress',phase:'tool',calls});
    return {calls};
  });
  await requestAiPlan(request,{requestId:'native-progress',onProgress:event=>events.push(event)});
  expect(events.map(event=>event.phase)).toEqual(['connecting','thinking','tool','validating']);
  expect(events[2].calls).toEqual(calls);
  channel.onmessage({phase:'thinking'});
  expect(events).toHaveLength(4);
});

it('cancellation targets only the current native request and removes the caller abort listener',async()=>{
  const controller=new AbortController(),remove=vi.spyOn(controller.signal,'removeEventListener');
  invoke.mockImplementation((command)=>command==='codex_plan'?new Promise(()=>{}):Promise.resolve());
  const work=requestAiPlan(request,{signal:controller.signal,requestId:'cancel-this-only'});
  const assertion=expect(work).rejects.toThrow('취소했습니다');
  controller.abort();await assertion;
  expect(invoke).toHaveBeenCalledWith('cancel_ai_plan',{requestId:'cancel-this-only'});
  expect(remove).toHaveBeenCalledWith('abort',expect.any(Function));
});

it('an already aborted request does not invoke a provider',async()=>{
  const controller=new AbortController();controller.abort();
  await expect(requestAiPlan(request,{signal:controller.signal})).rejects.toThrow('취소했습니다');
  expect(invoke).not.toHaveBeenCalled();
});

it('unknown tools in native progress cancel the request before publishing that proposal',async()=>{
  const events:AiProgress[]=[];
  invoke.mockImplementation(async(command,args)=>{
    if(command==='codex_plan'){args.onProgress.onmessage({phase:'tool',calls:[{name:'write_file',arguments:{path:'/tmp/irrelevant'}}]});return {calls:[],message:'잘못된 도구'};}
  });
  await expect(requestAiPlan(request,{requestId:'reject-tool',onProgress:event=>events.push(event)})).rejects.toThrow('허용하지 않은');
  expect(events).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith('cancel_ai_plan',{requestId:'reject-tool'});
});

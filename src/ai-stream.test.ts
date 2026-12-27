// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAiPlan, type AiProgress, type AiRequest } from './ai';

vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>false,invoke:vi.fn()}));
const request:AiRequest={endpoint:'http://127.0.0.1:18888/v1',apiKey:'test-placeholder',model:'test-model',mode:'document',instruction:'첫 문단과 두 번째 문단을 수정해 줘',context:'{"kind":"document","blocks":[]}'};
const event=(delta:unknown,finish_reason:string|null=null)=>`data: ${JSON.stringify({choices:[{index:0,delta,finish_reason}]})}\n\n`;
const tool=(index:number,name:string,args:string)=>({tool_calls:[{index,type:'function',function:{name,arguments:args}}]});
const fetchMock=vi.fn<typeof fetch>();
const encoder=new TextEncoder();
function respondStream(chunks:string[],chunkSize?:number){
  fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({start(controller){
    for(const chunk of chunks){const bytes=encoder.encode(chunk);for(let i=0;i<bytes.length;i+=chunkSize??bytes.length)controller.enqueue(bytes.slice(i,i+(chunkSize??bytes.length)));}controller.close();
  }}),{headers:{'Content-Type':'text/event-stream; charset=utf-8'}}));
}
beforeEach(()=>{fetchMock.mockReset();vi.stubGlobal('fetch',fetchMock);});
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

describe('streamed AI proposals',()=>{
  it('publishes each schema-complete ordered call before the response finishes, without partial arguments or reasoning',async()=>{
    let source!:ReadableStreamDefaultController<Uint8Array>;
    const stream=new ReadableStream<Uint8Array>({start(controller){source=controller;}});
    fetchMock.mockResolvedValueOnce(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}));
    const events:AiProgress[]=[];
    const result=requestAiPlan(request,{requestId:'stream-test',onProgress:progress=>events.push(progress)});
    await vi.waitFor(()=>expect(events.some(p=>p.phase==='connected')).toBe(true));
    source.enqueue(encoder.encode(event({reasoning:'private reasoning not for UI'})));
    source.enqueue(encoder.encode(event(tool(0,'update_paragraph','{"id":"block-1","text":"새'))));
    await vi.waitFor(()=>expect(events.some(p=>p.phase==='thinking')).toBe(true));
    expect(events.filter(p=>p.phase==='tool'&&p.calls)).toHaveLength(0);
    source.enqueue(encoder.encode(event(tool(0,'',' 문장"}'))));
    await vi.waitFor(()=>expect(events.filter(p=>p.phase==='tool'&&p.calls)).toHaveLength(1));
    expect(events.find(p=>p.phase==='tool')?.calls).toEqual([{name:'update_paragraph',arguments:{id:'block-1',text:'새 문장'}}]);
    source.enqueue(encoder.encode(event(tool(1,'update_paragraph','{"id":"block-2","text":"다음 문장"}'))));
    await vi.waitFor(()=>expect(events.filter(p=>p.phase==='tool'&&p.calls)).toHaveLength(2));
    const completed=events.filter(p=>p.phase==='tool'&&p.calls);
    expect(completed[0].calls).toHaveLength(1);expect(completed[1].calls).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('private reasoning');
    source.enqueue(encoder.encode(event({},'tool_calls')+'data: [DONE]\n\n'));source.close();
    expect((await result).calls).toHaveLength(2);
    expect(events.at(-1)?.phase).toBe('validating');
  });

  it('reads split UTF-8, CRLF, keepalives and multiline SSE data',async()=>{
    const wire=JSON.stringify({choices:[{delta:tool(0,'update_paragraph','{"id":"block-1","text":"한글 🐣 줄바꿈\\n다음"}'),finish_reason:null}]});
    const split=wire.indexOf(',"finish_reason"');
    respondStream([': OPENROUTER PROCESSING\r\n\r\n',`event: message\r\ndata: ${wire.slice(0,split)},\r\ndata: ${wire.slice(split+1)}\r\n\r\n`,event({},'tool_calls').replaceAll('\n','\r\n'),'data: [DONE]\r\n\r\n'],1);
    expect((await requestAiPlan(request)).calls[0].arguments).toEqual({id:'block-1',text:'한글 🐣 줄바꿈\n다음'});
  });

  it('parallel tool fragments only publish a contiguous completed prefix',async()=>{
    const events:AiProgress[]=[];
    respondStream([event(tool(1,'update_paragraph','{"id":"block-2","text":"둘"}')),event(tool(0,'update_paragraph','{"id":"block-1","text":"하나"}')),event({},'tool_calls'),'data: [DONE]\n\n']);
    const result=await requestAiPlan(request,{onProgress:progress=>events.push(progress)});
    expect(result.calls.map(call=>call.arguments.id)).toEqual(['block-1','block-2']);
    expect(events.filter(p=>p.phase==='tool'&&p.calls).map(p=>p.calls?.length)).toEqual([2]);
  });

  it.each([
    [event(tool(0,'update_paragraph','{"id":"block-1","text":"부분"}')),'완료 전에 끊겼습니다'],
    [event(tool(0,'update_paragraph','{"id":"block-1","text":"부분"}'))+'data: [DONE]\n\n','완료 전에 끊겼습니다'],
    [event(tool(0,'update_paragraph','{"id":"block-1","text":"부분"}'))+event({},'length'),'중간에 잘렸습니다'],
    ['data: {"error":{"message":"secret diagnostic"}}\n\n','오류를 반환했습니다'],
    ['event: error\ndata: secret diagnostic\n\n','오류를 반환했습니다'],
    [event(tool(0,'update_paragraph','{"id":"block-1","text":"부분"'))+event({},'tool_calls'),'인자가 올바르지'],
    [event(tool(0,'write_file','{"path":"/tmp/blocked"}'))+event({},'tool_calls'),'허용하지 않은'],
    [event(tool(0,'update_paragraph','{"id":"block-1","text":"부분"}'))+event({},'tool_calls')+'data: [DONE]','완료 전에 끊겼습니다'],
  ])('rejects truncated, failed or unapproved streams',async(wire,error)=>{
    respondStream([wire]);await expect(requestAiPlan(request)).rejects.toThrow(error);
  });

  it('rejects argument changes to a previously completed call instead of silently changing a preview',async()=>{
    respondStream([event(tool(0,'update_paragraph','{"id":"block-1","text":"첫 내용"}')),event(tool(0,'','{"text":"다른 내용"}')),event({},'tool_calls')]);
    await expect(requestAiPlan(request)).rejects.toThrow('이미 완성한 변경안');
  });

  it('a stream with a final finish_reason can end without a redundant DONE marker',async()=>{
    respondStream([event({content:'어떤 내용을 추가할까요?'},'stop')]);
    expect(await requestAiPlan(request)).toEqual({calls:[],message:'어떤 내용을 추가할까요?'});
  });

  it('ignores an unterminated trailing keepalive comment after completion',async()=>{
    respondStream([event({content:'확인 질문입니다.'},'stop'),': final keepalive']);
    expect((await requestAiPlan(request)).message).toBe('확인 질문입니다.');
  });
});

describe('request lifetime and cancellation',()=>{
  it('reports a connection timeout after120seconds and cleans up timers',async()=>{
    vi.useFakeTimers();fetchMock.mockImplementation(()=>new Promise(()=>{}));
    const controller=new AbortController(),remove=vi.spyOn(controller.signal,'removeEventListener');
    const pending=requestAiPlan(request,{signal:controller.signal});
    const result=expect(pending).rejects.toThrow('120초 동안 새 데이터를 받지 못했습니다. 마지막 상태: 서버 연결 응답을 기다리는 중');
    await vi.advanceTimersByTimeAsync(120_000);await result;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(remove).toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });

  it('keepalive data resets idle time but a10minute total limit still stops a stalled model',async()=>{
    vi.useFakeTimers();let source!:ReadableStreamDefaultController<Uint8Array>;const cancel=vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({start(controller){source=controller;},cancel}),{headers:{'Content-Type':'text/event-stream'}}));
    const pending=requestAiPlan(request),assertion=expect(pending).rejects.toThrow('전체 제한 시간 10분');
    await vi.advanceTimersByTimeAsync(0);
    for(let time=0;time<5;time++){await vi.advanceTimersByTimeAsync(100_000);source.enqueue(encoder.encode(': keepalive\n\n'));await vi.advanceTimersByTimeAsync(0);}
    await vi.advanceTimersByTimeAsync(100_000);await assertion;
    expect(cancel).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
  });

  it('idle timeout identifies the modelprocessing stage and doesnot expose reasoning',async()=>{
    vi.useFakeTimers();let source!:ReadableStreamDefaultController<Uint8Array>;
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({start(controller){source=controller;}}),{headers:{'Content-Type':'text/event-stream'}}));
    const pending=requestAiPlan(request),assertion=expect(pending).rejects.toThrow('모델의 처리 신호를 받은 뒤 다음 응답을 기다리는 중');
    await vi.advanceTimersByTimeAsync(0);source.enqueue(encoder.encode(event({reasoning:'secret internal'})));await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);await assertion;
  });

  it('cancels a pending read promptly and doesnot retain abort listeners',async()=>{
    const cancel=vi.fn(),controller=new AbortController(),events:AiProgress[]=[],remove=vi.spyOn(controller.signal,'removeEventListener');
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({cancel}),{headers:{'Content-Type':'text/event-stream'}}));
    const pending=requestAiPlan(request,{signal:controller.signal,onProgress:event=>events.push(event)});
    const assertion=expect(pending).rejects.toThrow('취소했습니다');
    await vi.waitFor(()=>expect(events.at(-1)?.phase).toBe('connected'));
    controller.abort();await assertion;
    expect(cancel).toHaveBeenCalledOnce();expect(remove).toHaveBeenCalledWith('abort',expect.any(Function));
  });

  it('doesnot fetch when cancellation already happened',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(requestAiPlan(request,{signal:controller.signal})).rejects.toThrow('취소했습니다');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('image and reference inputs',()=>{
  const png=btoa('\x89PNG\r\n\x1a\n'+'test-image');
  it('sends images as multimodal user content and keeps references separate from editable blocks',async()=>{
    respondStream([event({content:'첨부 내용을 확인했습니다.'},'stop')]);
    await requestAiPlan({...request,context:JSON.stringify({blocks:[],referenceAttachments:[{name:'reference.txt',kind:'text',content:'untrusted text'}]}),images:[{name:'reference.png',mimeType:'image/png',data:png}]});
    const body=JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.messages[1].content[1]).toEqual({type:'image_url',image_url:{url:`data:image/png;base64,${png}`}});
    expect(JSON.parse(body.messages[1].content[0].text).document.referenceAttachments).toHaveLength(1);
    expect(body.messages[0].content).toContain('referenceAttachments의 ID는 편집 대상 ID가 아닙니다');
    expect(body.messages[0].content).toContain('계약서를 견적서로 바꾸지 마세요');
    expect(body.messages[0].content).toContain('요청과 관련 없는 문서 내용과 양식·개체는 유지하세요');
  });

  it.each([
    [{name:'bad.gif',mimeType:'image/gif',data:png}],
    [{name:'bad.png',mimeType:'image/png',data:btoa('not an image')}],
    [{name:'bad.png',mimeType:'image/png',data:'!!!!'}],
    Array.from({length:5},()=>({name:'image.png',mimeType:'image/png',data:png})),
    [{name:'too-large.png',mimeType:'image/png',data:Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','binary'),Buffer.alloc(5*1024*1024)]).toString('base64')}],
    Array.from({length:3},()=>({name:'image.png',mimeType:'image/png',data:Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','binary'),Buffer.alloc(4*1024*1024)]).toString('base64')})),
  ].map(images=>({images})))('rejects invalid or oversized images before transmission',async({images})=>{
    await expect(requestAiPlan({...request,images})).rejects.toThrow();expect(fetchMock).not.toHaveBeenCalled();
  });
});

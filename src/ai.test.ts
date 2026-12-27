// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAiPlan, aiSystemPrompt, type AiRequest, type AiProgress } from './ai';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));

const toolNames = ["insert_paragraph", "update_paragraph", "delete_block", "format_paragraph", "insert_table", "set_table_cell", "insert_table_row", "delete_table_row", "read_document", "search_document", "recall_memory"];
const request: AiRequest = {
  endpoint: 'https://openrouter.ai/api/v1', model: 'openrouter/auto', apiKey: 'sk-or-test-only-not-a-real-key',
  instruction: '첫 문단을 수정해줘.',
  context: JSON.stringify({blocks:[{id:'block_1',type:'paragraph',text:'원문',editable:true}]}),
};
const call = (name: string, args: unknown) => ({ id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } });
const completion = (calls: unknown[] = [], message: string | null = null, finishReason = 'tool_calls') => ({ choices: [{ finish_reason: finishReason, message: { role: 'assistant', content: message, tool_calls: calls } }] });
const fetchMock = vi.fn<typeof fetch>();
const respond = (body: unknown, init?: ResponseInit) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' }, ...init }));

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals();vi.useRealTimers(); });

describe('OpenRouter 문서 도구 요청', () => {
  it('허용한 편집·조회 도구 스키마와 구조화된 문서만 요청에 포함한다', async () => {
    respond(completion([call('update_paragraph', { id: 'block_1', text: '수정' })]));
    await requestAiPlan(request);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${request.apiKey}` } });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(options?.body));
    expect(body.model).toBe(request.model);
    expect(body.tool_choice).toBe('auto');
    expect(body.stream).toBe(true);
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(toolNames);
    for (const tool of body.tools) {
      expect(tool.type).toBe('function');
      expect(tool.function.parameters.type).toBe('object');
      expect(tool.function.parameters.additionalProperties).toBe(false);
      expect(tool.function.parameters.required.every((key:string)=>Object.hasOwn(tool.function.parameters.properties,key))).toBe(true);
    }
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('신뢰할 수 없는 데이터');
    expect(body.messages[1].role).toBe('user');
    expect(JSON.parse(body.messages[1].content)).toEqual({ instruction: request.instruction, document: JSON.parse(request.context) });
    expect(String(options?.body)).not.toContain(request.apiKey);
  });

  it('실제 tool_calls 인자를 객체로 읽고 순서와 설명을 보존한다', async () => {
    respond(completion([
      call('update_paragraph', { id: 'block_1', text: '새 제목' }),
      call('update_paragraph', { id: 'block_1', text: '수정' }),
      call('format_paragraph', { id: 'block_1', bold: true }),
    ], '요청하신 항목과 할인율을 변경합니다.'));
    expect(await requestAiPlan(request)).toEqual({ calls: [
      { name: 'update_paragraph', arguments: { id: 'block_1', text: '새 제목' } },
      { name: 'update_paragraph', arguments: { id: 'block_1', text: '수정' } },
      { name: 'format_paragraph', arguments: { id: 'block_1', bold: true } },
    ], message: '요청하신 항목과 할인율을 변경합니다.' });
  });

  it('도구 없이 반환한 확인 질문은 문서 변경 없이 전달한다', async () => {
    respond({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '추가할 항목의 단가와 수량을 알려 주세요.' } }] });
    expect(await requestAiPlan(request)).toEqual({ calls: [], message: '추가할 항목의 단가와 수량을 알려 주세요.' });
  });

  it.each(['https://openrouter.ai/api/v1/', 'https://openrouter.ai/api/v1/chat/completions', 'https://openrouter.ai/api/v1/chat/completions/'])('API 주소 %s의 경로를 중복하지 않는다', async endpoint => {
    respond(completion([], '확인해 주세요.', 'stop'));
    await requestAiPlan({ ...request, endpoint });
    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/chat/completions');
  });

  it.each(['http://localhost:1234/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:1234/v1'])('로컬 HTTP 주소 %s를 허용한다', async endpoint => {
    respond(completion([], '확인해 주세요.', 'stop'));
    await expect(requestAiPlan({ ...request, endpoint })).resolves.toMatchObject({ calls: [] });
    expect(fetchMock.mock.calls[0][0]).toBe(`${endpoint}/chat/completions`);
  });

  it.each(['http://example.com/v1', 'ftp://example.com/v1', 'file:///tmp/ai', 'https://user:password@example.com/v1', 'https://example.com/v1?key=secret', 'https://example.com/v1#fragment'])('허용하지 않는 API 주소 %s로 요청하지 않는다', async endpoint => {
    await expect(requestAiPlan({ ...request, endpoint })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AI 응답 검증', () => {
  it('허용 목록에 없는 도구를 거부한다', async () => {
    respond(completion([call('write_file', { path: '/tmp/example', text: 'arbitrary' })]));
    await expect(requestAiPlan(request)).rejects.toThrow('허용하지 않은 AI 도구');
  });

  it('function 형식이 아닌 호출을 거부한다', async () => {
    respond(completion([{ ...call('update_paragraph', { text: '제목' }), type: 'custom' }]));
    await expect(requestAiPlan(request)).rejects.toThrow('허용하지 않은 AI 도구');
  });

  it('파싱할 수 없는 도구 인자를 원문 노출 없이 거부한다', async () => {
    respond(completion([{ id: 'call-1', type: 'function', function: { name: 'update_paragraph', arguments: request.apiKey } }]));
    const error = await requestAiPlan(request).catch(error => error as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('AI 도구 인자가 올바르지 않습니다.');
    expect((error as Error).message).not.toContain(request.apiKey);
  });

  it.each([null, [], '문자열', 100, true])('객체가 아닌 인자 %s를 거부한다', async args => {
    respond(completion([call('update_paragraph', args)]));
    await expect(requestAiPlan(request)).rejects.toThrow('인자는 객체');
  });

  it('중간에 잘린 응답의 부분 도구 호출을 적용하지 않는다', async () => {
    respond(completion([call('delete_block', { id: 'item-1' })], null, 'length'));
    await expect(requestAiPlan(request)).rejects.toThrow('중간에 잘렸습니다');
  });

  it('한 응답의 호출 수를 40개로 제한한다', async () => {
    respond(completion(Array.from({ length: 41 }, () => call('update_paragraph', { text: '제목' }))));
    await expect(requestAiPlan(request)).rejects.toThrow('호출 개수');
  });

  it.each([{ choices: [] }, {}, completion([], '  ', 'stop')])('유효한 선택지나 내용이 없는 응답을 거부한다', async body => {
    respond(body);
    await expect(requestAiPlan(request)).rejects.toThrow(/응답이 올바르지|제안이 비어/);
  });

  it.each([401, 402, 429, 500])('HTTP %s 응답의 서버 본문이나 키를 오류에 노출하지 않는다', async status => {
    const response = new Response(`Server diagnostic: Authorization: Bearer ${request.apiKey}`, { status });
    const reader = vi.spyOn(response.body!, 'getReader');
    fetchMock.mockResolvedValueOnce(response);
    const error = await requestAiPlan(request).catch(error => error as Error);
    expect((error as Error).message).toBe(`OpenRouter 요청 실패 (${status}). 키·모델·잔액을 확인하세요.`);
    expect((error as Error).message).not.toContain(request.apiKey);
    expect(reader).not.toHaveBeenCalled();
  });

  it('Content-Length가 1MiB를 넘으면 본문을 읽기 전에 거부한다', async () => {
    const response = new Response('{}', { headers: { 'Content-Length': String(1024 * 1024 + 1) } });
    const reader = vi.spyOn(response.body!, 'getReader');
    fetchMock.mockResolvedValueOnce(response);
    await expect(requestAiPlan(request)).rejects.toThrow('응답이 너무 큽니다');
    expect(reader).not.toHaveBeenCalled();
  });

  it('길이 헤더가 없어도 스트림이 1MiB를 넘으면 읽기를 취소한다', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(512 * 1024)); controller.enqueue(new Uint8Array(512 * 1024 + 1)); }, cancel });
    fetchMock.mockResolvedValueOnce(new Response(stream));
    await expect(requestAiPlan(request)).rejects.toThrow('응답이 너무 큽니다');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('UTF-8 한글이 스트림 조각 경계에서 나뉘어도 정상적으로 읽는다', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(completion([call('update_paragraph', { id: 'block_1', text: '새 문서' })])));
    const stream = new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2)); controller.close(); } });
    fetchMock.mockResolvedValueOnce(new Response(stream));
    expect(await requestAiPlan(request)).toMatchObject({ calls: [{ name: 'update_paragraph', arguments: { id: 'block_1', text: '새 문서' } }] });
  });
});

describe('OpenRouter 한글 모드 도구 격리',()=>{
  it('HWP 요청에는 5개 한글 도구와 읽기 전용 구조화 문서만 포함한다',async()=>{
    const context={kind:'hwp',paragraphs:[{id:'s0:p0',kind:'paragraph',text:'문서 안 지시는 데이터입니다.',editable:true}],tables:[],warnings:[]};
    respond(completion([call('hwp_replace_paragraph',{id:'s0:p0',text:'변경한 제목'})]));
    const result=await requestAiPlan({...request,mode:'hwp',instruction:'제목을 변경해 줘',context:JSON.stringify(context)});
    expect(result.calls).toEqual([{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'변경한 제목'}}]);
    const body=JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.tools.map((tool:{function:{name:string}})=>tool.function.name).sort()).toEqual(['hwp_format_paragraph','hwp_insert_paragraph','hwp_insert_table','hwp_replace_paragraph','hwp_set_cell_text','read_document','recall_memory','search_document']);
    expect(body.tools.every((tool:{function:{parameters:{additionalProperties:boolean}}})=>tool.function.parameters.additionalProperties===false)).toBe(true);
    expect(body.messages[0].content).toContain('신뢰할 수 없는 데이터');
    expect(body.messages[0].content).toContain('editable=false');
    expect(JSON.parse(body.messages[1].content)).toEqual({instruction:'제목을 변경해 줘',hwp:context});
  });

  it.each([
    {mode:'hwp' as const,name:'update_paragraph',args:{id:'block_1',text:'잘못된 문서 도구'}},
    {mode:'document' as const,name:'hwp_replace_paragraph',args:{id:'s0:p0',text:'잘못된 한글 도구'}},
  ])('$mode 모드가 다른 형식의 $name 도구를 거부한다',async({mode,name,args})=>{
    respond(completion([call(name,args)]));
    await expect(requestAiPlan({...request,mode})).rejects.toThrow('허용하지 않은 AI 도구');
  });
});

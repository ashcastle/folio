// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AiProgressView} from './ai-progress';
import {language,setLanguage} from './ui-language';
import type {AgentEvent} from './ai-agent-store';

const initial=language();
const stop=vi.fn(),retry=vi.fn();
let view:AiProgressView,host:HTMLElement;
const find=(selector:string)=>host.querySelector<HTMLElement>(selector)!;
const text=(selector:string)=>find(selector).textContent;
beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  setLanguage('en',false);host=document.createElement('section');
  view=new AiProgressView(host,stop,retry);view.start();
});
afterEach(()=>{view.hide();setLanguage(initial,false);vi.useRealTimers();vi.clearAllMocks();});

it('진행 중 언어를 바꿔도 요청 내용과 실제 소요 시간, 재시도 기능을 보존한다',()=>{
  expect(text('#ai-progress-state')).toBe('Reading the current document…');
  expect(text('#ai-stop')).toBe('Stop');
  expect(text('#ai-sent-scope')).toContain('Nothing has been sent yet.');
  view.sent(()=>[(language()==='en'?'Document · ':'문서 · ')+'검토 · 저장.docx','(삭제)']);
  const calls=[{name:'update_paragraph',arguments:{id:'굵게 · 표 삭제'}}];
  view.progress({phase:'tool',detail:'1개 변경안의 내용을 받았습니다.',receivedBytes:1536,calls});
  expect(text('#ai-progress-activity')).toBe('1.5 KB received · 1 operation received');
  expect(text('#ai-progress-state')).toBe('Received 1 proposed change.');
  view.attempt({calls,attempt:1,failedIndex:0,error:'문서가 바뀌었습니다. 다시 선택하세요.'});
  expect(text('#ai-tool-attempts summary')).toBe('Tool check 1 · 1 call · Failed');
  expect(text('#ai-tool-attempts')).toContain('id=굵게 · 표 삭제 ← Error');
  vi.advanceTimersByTime(2000);setLanguage('ko',false);
  expect(text('#ai-progress-clock')).toBe('경과 2초 · 마지막 신호 2초 전');
  expect(text('#ai-sent-scope div')).toBe('문서 · 검토 · 저장.docx(삭제)');
  expect(text('#ai-tool-attempts')).toContain('1차 도구 검증 · 1개 · 실패');
  expect(text('#ai-progress-activity')).toBe('수신 1.5 KB · 1개 작업 수신');
  find('#ai-stop').click();expect(stop).toHaveBeenCalledOnce();
  view.finish(()=>language()==='en'?'Stopped':'중지됨',true);
  vi.advanceTimersByTime(9000);setLanguage('en',false);
  expect(text('#ai-progress-log summary')).toBe('Finished in 2s · View log');
  expect(text('#ai-progress-clock')).toBe('Elapsed 2s · Last update 2s ago');
  expect(text('#ai-progress-state')).toBe('Stopped');
  expect(text('#ai-retry')).toBe('Retry');find('#ai-retry').click();expect(retry).toHaveBeenCalledOnce();
  view.start();expect(text('#ai-progress-log summary')).toBe('Activity log');
  expect(text('#ai-tool-attempts')).toBe('');expect(text('#ai-progress-activity')).toBe('');
});

it('상태 문구만 번역하고 조회 결과, 검토 제목과 직접 입력한 문자열은 그대로 표시한다',()=>{
  const state=()=>text('#ai-progress-state');
  view.progress({phase:'connecting',detail:'AI 서버의 연결 응답을 기다립니다.'});
  expect(state()).toBe('Waiting for the AI server to connect…');
  view.progress({phase:'thinking',detail:'Codex의 처리 신호를 받았습니다. 변경 내용을 준비하고 있습니다.'});
  expect(state()).toBe('Codex is preparing changes…');
  view.progress({phase:'tool',detail:'2개 변경안의 내용을 받았습니다.',calls:[]});
  expect(state()).toBe('Received 2 proposed changes.');
  const agent=(phase:AgentEvent['phase'],detail:string)=>view.agent({phase,detail,time:Date.now(),seq:1});
  agent('request','1/6 · 현재 문서와 기억 2개를 바탕으로 다음 작업을 요청합니다.');
  expect(state()).toContain('1/6 · Requesting the next step');
  agent('review','2개 변경안 검증 완료 · 사용자 검토 대기');
  expect(state()).toBe('2 proposed changes checked · Ready for review');
  const content='AI 서버의 연결 응답을 기다립니다.';
  agent('result',content);expect(state()).toBe(content);
  view.sent(['표 삭제 · (비어 있음)']);expect(text('#ai-sent-scope div')).toBe('표 삭제 · (비어 있음)');
  view.preview('시트 추가 · 저장',1);expect(state()).toBe('Showing 1 change · 시트 추가 · 저장');
  view.finish(content);expect(state()).toBe(content);
});

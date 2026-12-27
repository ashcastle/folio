// @vitest-environment jsdom
import {describe,it,expect,vi} from 'vitest';
import {AiConversations,conversationContext,type AiConversation,type ConversationRepository} from './ai-conversations';
import {AiConversationView} from './ai-conversation-view';
import {setLanguage} from './ui-language';
const repo=()=>{const records=new Map<string,AiConversation>();return {records,list:vi.fn(async(key:string)=>[...records.values()].filter(x=>x.documentKey===key).map(x=>structuredClone(x))),save:vi.fn(async(t:AiConversation)=>{records.set(t.id,structuredClone(t));})};};
const entry={index:0,label:'첫 문장',before:'원문',after:'교정',dependsOn:[],anchorCall:{name:'replace_markdown',arguments:{expected:'원문',text:'교정'}}};
describe('문서별 이어지는 AI 대화',()=>{
 it('요청·응답·적용 상태를 저장하고 앱 재실행 뒤 복원한다',async()=>{const r=repo(),a=new AiConversations(()=>{},r);await a.bind('native:/a.md','a.md');const ref=a.begin('정중한 말투로','edit','문서 전체',[]);a.complete(ref,'말투를 바꿉니다.',[entry]);a.status(ref,'applied',undefined,1);await a.flush();const b=new AiConversations(()=>{},r);await b.bind('native:/a.md','a.md');expect(b.active?.turns[0]).toMatchObject({request:'정중한 말투로',answer:'말투를 바꿉니다.',status:'applied',appliedCount:1});});
 it('현재 문서와 이전 답변을 함께 보내되 과거 실행 도구는 넣지 않는다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('a','a.md');const ref=a.begin('제목을 정해 줘','ask','문서 전체',[]);a.complete(ref,'제목은 봄 소식입니다.',[]);const c=a.context({text:'최신 원문'});expect(c).toMatchObject({text:'최신 원문',conversationHistory:{turns:[{request:'제목을 정해 줘',answer:'제목은 봄 소식입니다.'}]}});expect(JSON.stringify(c)).not.toContain('anchorCall');expect(JSON.stringify(c)).not.toContain('replace_markdown');});
 it('새 대화는 문서를 그대로 두고 문맥을 분리하며 이전 대화를 고를 수 있다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('a','a.md');const first=a.begin('첫 요청','ask','전체',[]);a.complete(first,'첫 답변',[]);a.newThread();expect(a.context({text:'현재'})).toEqual({text:'현재'});a.select(first.threadId);expect(JSON.stringify(a.context({}))).toContain('첫 답변');});
 it('같은 이름의 다른 문서나 새로운 문서에 대화를 섞지 않는다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('native:/one/a.md','a.md');const ref=a.begin('비공개 요청','ask','전체',[]);a.complete(ref,'비공개 답변',[]);await a.bind('native:/two/a.md','a.md');expect(a.active?.turns).toEqual([]);expect(JSON.stringify(a.context({}))).not.toContain('비공개');await a.bind('native:/one/a.md','a.md');expect(a.active?.turns[0].answer).toBe('비공개 답변');});
 it('다른 이름으로 저장은 대화를 복사하고 원래 파일의 대화도 유지한다',async()=>{const r=repo(),a=new AiConversations(()=>{},r);await a.bind('a','a.md');const first=a.begin('요청','ask','전체',[]);a.complete(first,'답변',[]);await a.savedAs('b','b.md');expect(a.active?.id).not.toBe(first.threadId);expect(a.active?.turns[0].answer).toBe('답변');await a.bind('a','a.md');expect(a.active?.id).toBe(first.threadId);});
 it('문서를 빨리 바꾸거나 과거 요청이 늦게 끝나도 새 문서로 응답이 이동하지 않는다',async()=>{const r=repo(),a=new AiConversations(()=>{},r);await a.bind('a','a');const ref=a.begin('이전 문서','ask','전체',[]);await a.bind('b','b');a.complete(ref,'늦은 답변',[]);expect(a.active?.turns).toEqual([]);await a.bind('a','a');expect(a.active?.turns[0].answer).toBe('늦은 답변');});
 it('이전 제안을 제외하거나 문서가 바뀐 사실을 다음 요청에 전달한다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('a','a');const ref=a.begin('교정','edit','전체',[]);a.complete(ref,'',[entry]);a.status(ref,'dismissed');expect(JSON.stringify(a.context({text:'그대로'}))).toContain('dismissed');a.status(ref,'stale');expect(JSON.stringify(a.context({text:'직접 수정'}))).toContain('stale');});
 it('실패·취소와 재시작 중 미완료 요청은 완료된 것으로 기록하지 않는다',async()=>{const r=repo(),a=new AiConversations(()=>{},r);await a.bind('a','a');const ref=a.begin('미완료','ask','전체',[]);await a.flush();const b=new AiConversations(()=>{},r);await b.bind('a','a');expect(b.active?.turns[0].status).toBe('cancelled');a.status(ref,'failed','연결 실패');expect(JSON.stringify(a.context({}))).toContain('연결 실패');});
 it('긴 대화는 최근 내용을 우선하고 생략 수를 표시하며 UTF-8 크기를 제한한다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('a','a');for(let i=0;i<18;i++){const ref=a.begin(`요청 ${i}`,'ask','전체',[]);a.complete(ref,'답변'.repeat(2000),[]);}const c=a.context({text:'현재'});expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThanOrEqual(200000);expect((c as any).conversationHistory.omittedTurns).toBeGreaterThan(0);expect((c as any).conversationHistory.turns.at(-1).request).toBe('요청 17');});
 it('저장 실패를 알리되 현재 실행 중의 대화는 유지한다',async()=>{const r:ConversationRepository={list:async()=>[],save:async()=>{throw Error('quota');}};const a=new AiConversations(()=>{},r);await a.bind('a','a');const ref=a.begin('요청','ask','전체',[]);a.complete(ref,'답변',[]);await a.flush();expect(a.storageWarning).toContain('저장하지 못');expect(a.active?.turns[0].answer).toBe('답변');expect(a.hasPendingWrites).toBe(false);});
 it('악성 HTML 대화는 텍스트로 표시하고 잠금 해제 후 다시 쓰기 버튼을 복원한다',async()=>{const r=repo(),a=new AiConversations(()=>{},r);await a.bind('a','a');const host=document.createElement('section');let v:AiConversationView|undefined;const ref=a.begin('<img src=x onerror=alert(1)>','ask','전체',[]);a.complete(ref,'<script>alert(1)</script>',[]);v=new AiConversationView(host,a,{newThread:()=>{},select:()=>{},reuse:()=>{}});expect(host.querySelector('img,script')).toBeNull();a.lock(true);v.render();expect(host.querySelector<HTMLButtonElement>('.ai-chat-reuse')?.disabled).toBe(true);a.lock(false);v.render();expect(host.querySelector<HTMLButtonElement>('.ai-chat-reuse')?.disabled).toBe(false);});
});
it('일부 적용 시 어떤 제안이 적용되고 제외됐는지도 다음 대화에 전달한다',async()=>{const a=new AiConversations(()=>{},repo());await a.bind('a','a');const ref=a.begin('두 곳 수정','edit','전체',[]);a.complete(ref,'',[entry,{...entry,index:2,label:'다른 문장'}]);a.status(ref,'partial',undefined,1,[2]);const turn=(a.context({}) as any).conversationHistory.turns[0];expect(turn.changes.map((c:any)=>({index:c.index,applied:c.applied}))).toEqual([{index:0,applied:false},{index:2,applied:true}]);});

it('이 문서의 예전 답변을 한글로 검색하고 선택할 때만 해당 대화로 이동한다',async()=>{
  const store=repo(),host=document.createElement('section');
  let view:AiConversationView|undefined;
  const model=new AiConversations(()=>view?.render(),store);
  view=new AiConversationView(host,model,{newThread:()=>model.newThread(),select:id=>model.select(id),reuse:vi.fn()});
  await model.bind('one','한글.md');
  const first=model.begin('일정과 공지 문구','ask','전체',[]);
  model.complete(first,'<img src=x> 올봄 전시회는 금요일에 엽니다.',[]);
  model.newThread();
  const latest=model.active!.id;
  const search=host.querySelector<HTMLDetailsElement>('.ai-chat-search')!;
  const input=search.querySelector('input')!;
  search.open=true;input.value='전시회'.normalize('NFD');input.dispatchEvent(new Event('input'));
  expect(search.querySelectorAll('button')).toHaveLength(1);
  expect(search.querySelector('img')).toBeNull();
  expect(model.active?.id).toBe(latest);
  search.querySelector('button')!.click();
  expect(model.active?.id).toBe(first.threadId);
  expect(search.open).toBe(false);
  await model.bind('two','한글.md');
  expect(model.search('전시회')).toEqual([]);
  expect(input.value).toBe('');
  expect(host.textContent).not.toContain('금요일');
});

it('translates Folio failures at display time and leaves matching conversation text untouched',async()=>{
  const model=new AiConversations(()=>{},repo());
  const host=document.createElement('section');
  const view=new AiConversationView(host,model,{newThread:vi.fn(),select:vi.fn(),reuse:vi.fn()});
  await model.bind('example','회의.md');
  const message='셀을 찾을 수 없습니다.';
  const first=model.begin(message,'ask','전체',[]);
  model.complete(first,message,[]);
  const failed=model.begin('재시도','ask','전체',[]);
  model.status(failed,'failed',message);
  const read=()=>[...host.querySelectorAll('.ai-chat-assistant p')].map(p=>p.textContent);
  try{
    setLanguage('en',false);view.render();
    expect(read()).toEqual([message,'Couldn’t find the cell.']);
    expect(model.active?.turns[1].error).toBe(message);
    setLanguage('ko',false);view.render();
    expect(read()).toEqual([message,message]);
  }finally{setLanguage('ko',false);}
});

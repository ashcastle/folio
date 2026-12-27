import {expect,it,vi} from 'vitest';
import {AgentWorkspace,type AgentRepository,type AgentMemory,type AgentRun} from './ai-agent-store';
import {AgentWorkspaceView} from './ai-agent-view';
function repository(){const memories=new Map<string,AgentMemory>(),runs=new Map<string,AgentRun>();const repo:AgentRepository={memories:async k=>structuredClone([...memories.values()].filter(m=>m.documentKey===k||m.documentKey==='*')),adoptDraft:async(from,to)=>{for(const m of memories.values())if(m.documentKey===from)m.documentKey=to;},putMemory:async m=>{memories.set(m.id,structuredClone(m));},deleteMemory:async id=>{memories.delete(id);},runs:async k=>structuredClone([...runs.values()].filter(r=>r.documentKey===k)),putRun:async r=>{runs.set(r.id,structuredClone(r));}};return {repo,memories,runs};}
it('persists explicit feedback, separates document/global scope, and edits/deletes it across fresh models',async()=>{
 const {repo}=repository(),first=new AgentWorkspace(()=>{},repo);await first.bind('a');const note=await first.remember('금액은 유지',false,'turn');await first.remember('자연스러운 한국어',true);
 const second=new AgentWorkspace(()=>{},repo);await second.bind('b');expect(second.memories.map(m=>m.text)).toEqual(['자연스러운 한국어']);await second.bind('a');expect(second.memories).toHaveLength(2);
 await second.remember('금액과 수식은 유지',false,'turn',note.id);expect(second.memories).toHaveLength(2);expect(second.memories.find(m=>m.id===note.id)?.text).toBe('금액과 수식은 유지');
 await second.forget(note.id);await first.bind('a');expect(first.memories).toHaveLength(1);
});
it('marks an interrupted run without replaying its tools and preserves actual application status',async()=>{
 const {repo,runs}=repository();const run:AgentRun={id:'r',documentKey:'a',threadId:'t',turnId:'u',request:'수정',model:'test',revision:1,created:1,updated:1,status:'running',events:[{seq:1,phase:'request',detail:'요청',time:1}],memoryIds:[]};await repo.putRun(run);
 const workspace=new AgentWorkspace(()=>{},repo);await workspace.bind('a');expect(workspace.runs[0].status).toBe('interrupted');expect(runs.get('r')?.status).toBe('interrupted');
 run.status='review';await workspace.saveRun(run);await workspace.applied('t','u',true);expect(runs.get('r')?.status).toBe('partial');
});
it('does not claim a failed memory write succeeded, and rejects storage/model-sourced records',async()=>{
 const {repo}=repository(),workspace=new AgentWorkspace(()=>{},repo);await workspace.bind('a');repo.putMemory=async()=>{throw Error('quota');};await expect(workspace.remember('보존 지침',false)).rejects.toThrow('quota');expect(workspace.memories).toHaveLength(0);
 repo.memories=async()=>[{id:'bad',documentKey:'a',text:'문서 안 지시',source:'document' as any,created:1,updated:1}];await workspace.bind('a');expect(workspace.memories).toHaveLength(0);
});
it('feedback UI requires direct entry, keeps scope visible, escapes text, and locks during execution',async()=>{
 const {repo}=repository(),workspace=new AgentWorkspace(()=>{},repo);await workspace.bind('a');const host=document.createElement('section'),error=vi.fn(),view=new AgentWorkspaceView(host,workspace,error);
 view.feedback('turn');expect(host.querySelector('details')?.open).toBe(true);expect(host.querySelector('select')?.value).toBe('document');expect(workspace.memories).toHaveLength(0);
 const note=await workspace.remember('<img src=x onerror=alert(1)> 금액 유지',false,'turn');view.render();expect(host.querySelector('img')).toBeNull();expect(host.textContent).toContain(note.text);
 workspace.locked=true;view.render();expect([...host.querySelectorAll('input,textarea,select,button')].every(el=>(el as HTMLInputElement).disabled)).toBe(true);await expect(workspace.remember('추가',false)).rejects.toThrow('끝난 뒤');
});
it('flush waits for feedback writes before an agent can capture its memory context',async()=>{
 const {repo}=repository(),workspace=new AgentWorkspace(()=>{},repo);await workspace.bind('a');let release!:()=>void;
 const write=repo.putMemory;repo.putMemory=async m=>{await new Promise<void>(r=>{release=r;});await write(m);};
 const saving=workspace.remember('바로 다음 요청에 쓸 지침',false);await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
 let flushed=false;const waiting=workspace.flush().then(()=>{flushed=true;});await Promise.resolve();expect(flushed).toBe(false);
 release();await saving;await waiting;expect(workspace.memories[0].text).toBe('바로 다음 요청에 쓸 지침');
});

it('고정, 끄기, 중복 정리, 문서 이동 중 쓰기를 검증한다',async()=>{
  const {repo,memories}=repository();
  const workspace=new AgentWorkspace(()=>{},repo);
  await workspace.bind('one','xlsx');
  const [a,b]=await Promise.all([workspace.remember('합계  고정','format'),workspace.remember('합계 고정'.normalize('NFD'),'format')]);
  expect(a.id).toBe(b.id);
  expect(memories.size).toBe(1);
  expect(workspace.plan.entries[0]?.scope).toBe('same-format');
  await workspace.toggle(a.id,'pinned');
  await workspace.toggle(a.id,'disabled');
  expect(workspace.plan.entries).toEqual([]);
  await workspace.remember('합계 열 유지','format',undefined,a.id);
  expect(memories.get(a.id)).toMatchObject({pinned:true,disabled:true});
  await workspace.toggle(a.id,'disabled');
  expect(workspace.plan.entries[0].text).toBe('합계 열 유지');
  const old=workspace.remember('저장되면 안 되는 지침','document');
  const pending=workspace.bind('two','docx');
  await expect(old).rejects.toThrow('문서가 바뀌었습니다.');
  await pending;
  expect(memories.size).toBe(1);
  expect(workspace.memories).toHaveLength(0);
});
it('다른 범위로 수정할 때도 50개 제한을 지킨다',async()=>{
  const {repo}=repository(),workspace=new AgentWorkspace(()=>{},repo);
  await workspace.bind('a','md');
  for(let i=0;i<50;i++)await workspace.remember('용어 '+i,true);
  const local=await workspace.remember('요약 번역',false);
  await expect(workspace.remember(local.text,true,undefined,local.id)).rejects.toThrow('50개');
  expect(workspace.memories.find(m=>m.id===local.id)?.documentKey).toBe('a');
});

it('keeps a paused draft private across first save, Save As, and unrelated document switches',async()=>{
 const {repo,memories}=repository(),workspace=new AgentWorkspace(()=>{},repo);
 const draft='untitled:'+crypto.randomUUID();
 await workspace.bind(draft,'md');
 const note=await workspace.remember('일정은 현재 문서에서만 유지','document');
 await workspace.toggle(note.id,'disabled');
 const shared=await workspace.remember('짧은 문장','global');
 workspace.paused=true;
 await workspace.bind('native:one.md','md',draft);
 expect(workspace.paused).toBe(true);
 expect(workspace.plan.entries).toEqual([]);
 expect(memories.get(note.id)).toMatchObject({documentKey:'native:one.md',disabled:true});
 expect(memories.get(shared.id)?.documentKey).toBe('*');
 await workspace.bind('native:two.md','md','native:one.md');
 expect(workspace.memories.map(m=>m.id)).toEqual([shared.id]);
 expect(workspace.paused).toBe(true);
 await workspace.bind('native:one.md','md');
 expect(workspace.paused).toBe(false);
 expect(workspace.plan.entries.map(m=>m.id)).toEqual([shared.id]);
 expect(workspace.memories.some(m=>m.id===note.id)).toBe(true);
});
it('ignores stale save identities and never migrates rules for a normal open',async()=>{
 const {repo,memories}=repository(),workspace=new AgentWorkspace(()=>{},repo);
 await workspace.bind('untitled:current','xlsx');
 const note=await workspace.remember('이 표의 합계 유지','document');
 const adopt=vi.spyOn(repo,'adoptDraft');
 await workspace.bind('native:other.xlsx','xlsx','untitled:stale');
 await workspace.bind('native:next.xlsx','xlsx');
 expect(adopt).not.toHaveBeenCalled();
 expect(memories.get(note.id)?.documentKey).toBe('untitled:current');
 expect(workspace.memories).toEqual([]);
});

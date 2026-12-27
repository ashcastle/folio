import {AgentWorkspace} from '../src/ai-agent-store';
import {AgentWorkspaceView} from '../src/ai-agent-view';
import {runDocumentAgent} from '../src/ai-agent';
import {AiConversations} from '../src/ai-conversations';
import {AiConversationView} from '../src/ai-conversation-view';
import {MarkdownEditor} from '../src/markdown-editor';
import {applyMarkdownTools} from '../src/markdown-model';
export async function run(){const checks:string[]=[],errors:string[]=[];const assert=(ok:unknown,label:string)=>{if(!ok)throw Error(label);checks.push(label);};try{
 const a=new AiConversations(()=>{});await a.bind('native:/synthetic-conversation.md','문서.md');const first=a.begin('제목을 추천해 줘','ask','문서 전체',[]);a.complete(first,'제목은 봄 소식입니다.',[]);await a.flush();
 const b=new AiConversations(()=>{});await b.bind('native:/synthetic-conversation.md','문서.md');assert(b.active?.turns[0].answer==='제목은 봄 소식입니다.','IndexedDB restores a previous conversation in a fresh model');
 const ctx=b.context({format:'markdown',text:'# 제목\n\n원문'});assert(JSON.stringify(ctx).includes('제목은 봄 소식입니다.'),'Follow-up context includes the earlier answer and current document');
 const host=document.createElement('div');document.body.append(host);const editor=new MarkdownEditor(host,{onState:()=>{},onError:e=>{throw Error(e);},onAi:()=>{}});editor.load(new TextEncoder().encode('# 제목\n\n원문'));
 const second=b.begin('방금 제목으로 바꿔 줘','edit','전체',[]),call={name:'replace_markdown',arguments:{expected:'# 제목',text:'# 봄 소식'}};
 editor.apply(applyMarkdownTools({source:editor.source,scope:{from:0,to:editor.source.length}},[call]));b.complete(second,'',[{index:0,label:'제목',before:'# 제목',after:'# 봄 소식',dependsOn:[],anchorCall:call}]);b.status(second,'applied',undefined,1);await b.flush();assert(editor.source==='# 봄 소식\n\n원문','Conversation edit applies to current source');editor.command('undo');assert(editor.source==='# 제목\n\n원문','Conversation edit remains one undo action');
 const c=new AiConversations(()=>{});await c.bind('native:/synthetic-conversation.md','문서.md');assert(c.active?.turns[1].status==='applied','Applied status survives a fresh IndexedDB read');const old=c.active!.id;c.newThread();assert(!(c.context({text:'현재'}) as any).conversationHistory,'New conversation starts without prior history');c.select(old);assert(c.active?.turns.length===2,'Previous conversation can be selected again');
 await c.savedAs('native:/synthetic-copy.md','사본.md');assert(c.active?.turns.length===2&&c.active.id!==old,'Save As forks conversation without losing the original');await c.flush();await c.bind('native:/synthetic-conversation.md','문서.md');assert(c.active?.id===old,'Original document keeps its conversation');
 const ui=document.createElement('section');document.body.append(ui);new AiConversationView(ui,c,{newThread:()=>{},select:()=>{},reuse:()=>{}});assert(ui.textContent?.includes('방금 제목으로 바꿔 줘')&&ui.textContent.includes('적용 완료'),'Conversation UI shows requests and actual application status');

 const workspace=new AgentWorkspace(()=>{});await workspace.bind('native:/agent-reference-a.md');
 const local=await workspace.remember('견적 금액은 그대로 두세요.',false,'feedback-turn');await workspace.remember('자연스러운 한국어로 작성하세요.',true);
 const restored=new AgentWorkspace(()=>{});await restored.bind('native:/agent-reference-b.md');assert(restored.memories.some(m=>m.documentKey==='*')&&!restored.memories.some(m=>m.id===local.id),'Agent memory keeps global preferences and isolates other document feedback');
 await restored.bind('native:/agent-reference-a.md');assert(restored.memories.some(m=>m.id===local.id),'Explicit user feedback survives a fresh IndexedDB workspace');
 // A new untitled file gets its first stable key during save. Later Save As
 // copies the selected conversation, but cannot share a file-specific rule.
 const draft=new AgentWorkspace(()=>{});
 const chats=new AiConversations(savedFrom=>{
   if(chats.documentKey&&draft.key!==chats.documentKey)void draft.bind(chats.documentKey,'md',savedFrom);
 });
 const temp='untitled:'+crypto.randomUUID();
 await chats.bind(temp,'제안서');await draft.ready();
 const privateNote=await draft.remember('이 문서의 표에서 비고 열을 보존하세요.','document');
 await draft.toggle(privateNote.id,'pinned');draft.paused=true;
 await chats.savedAs('native:/proposal.md','제안서.md');await draft.ready();
 assert(draft.paused&&draft.plan.entries.length===0,'A first save keeps memory paused');
 assert(draft.memories.some(m=>m.id===privateNote.id&&m.pinned&&m.documentKey==='native:/proposal.md'),'First save keeps a pinned document instruction');
 await chats.savedAs('native:/other-proposal.md','사본.md');await draft.ready();
 assert(draft.paused&&!draft.memories.some(m=>m.id===privateNote.id),'Save As respects the pause and keeps document instructions private');
 await draft.bind(temp,'md');
 assert(!draft.memories.some(m=>m.id===privateNote.id),'Temporary keys no longer hold saved instructions');
 await draft.bind('native:/proposal.md','md');
 assert(!draft.paused&&draft.plan.entries.some(m=>m.id===privateNote.id),'Reopening restores only the saved document instruction');
 const existing=await draft.remember('이 경로에서는 소제목을 유지하세요.','document');
 await draft.toggle(existing.id,'disabled');
 const other='untitled:'+crypto.randomUUID();
 await draft.bind(other,'md');
 await draft.remember(existing.text,'document');
 await draft.bind('native:/proposal.md','md',other);
 assert(draft.memories.filter(m=>m.text===existing.text).length===1&&!draft.plan.entries.some(m=>m.text===existing.text),
   'A reused destination never re-enables a disabled duplicate');
 const agentHost=document.createElement('section');document.body.append(agentHost);const view=new AgentWorkspaceView(agentHost,restored,e=>{throw e;});view.feedback('feedback-turn');assert(agentHost.querySelector('details')!.open&&agentHost.querySelector('select')!.value==='document','Feedback opens an explicit document-scoped memory form');
 await restored.bind('native:/agent-reference-a.md','md');
 const rule=await restored.remember('Markdown 문서의 머리말은 유지하세요.','format');
 await restored.toggle(rule.id,'pinned');
 const next=new AgentWorkspace(()=>{});
 await next.bind('native:/agent-reference-b.md','md');
 assert(next.plan.entries.length===2&&next.plan.entries[0].id===rule.id&&next.memories.find(m=>m.id===rule.id)?.pinned,'Pinned format rules follow the format while document feedback remains private');
 await next.bind('native:/agent-reference-a.docx','docx');
 assert(next.plan.entries.length===1&&next.plan.entries[0].scope==='all-documents','A different format receives only explicitly shared rules');
 await next.bind('native:/agent-reference-a.md','md');
 await next.toggle(rule.id,'disabled');
 await restored.bind('native:/agent-reference-a.md','md');
 assert(restored.plan.reasons.get(rule.id)==='disabled'&&restored.plan.entries.length===2,'Disabling persists without deleting the saved instruction');
 await restored.forget(rule.id);
 const interrupted={id:crypto.randomUUID(),documentKey:restored.key,threadId:'thread',turnId:'interrupted',request:'中断 test',model:'scripted',revision:1,created:Date.now(),updated:Date.now(),status:'running' as const,events:[],memoryIds:[]};await restored.saveRun(interrupted);
 const fresh=new AgentWorkspace(()=>{});await fresh.bind(restored.key);assert(fresh.runs.some(r=>r.id===interrupted.id&&r.status==='interrupted'),'Interrupted agent work is recorded without automatically replaying edits');
 let requests=0;const original='# 제목\n\n원문',snap={source:original,scope:{from:0,to:original.length}};
 const response=await runDocumentAgent({provider:'codex',model:'scripted',endpoint:'',apiKey:'',mode:'markdown',instruction:'제목 수정',context:JSON.stringify({text:original})},{run:{...interrupted,id:crypto.randomUUID(),turnId:'completed',status:'running'},memories:fresh.memories,save:r=>fresh.saveRun(r),isCurrent:()=>true,validate:calls=>{applyMarkdownTools(snap,calls);},request:async request=>{requests++;const ctx=JSON.parse(request.context);assert(ctx.agentSession.memory.some((m:any)=>m.id===local.id),'Agent context includes directly saved feedback');return requests===1?{calls:[{name:'read_document',arguments:{path:'/text'}}]}:{calls:[{name:'replace_markdown',arguments:{expected:'# 제목',text:'# 다듬은 제목'}}]};}});
 assert(requests===2&&fresh.runs[0].status==='review'&&snap.source===original,'Agent reads then validates a proposal without mutating the source');editor.load(new TextEncoder().encode(original));editor.apply(applyMarkdownTools(snap,response.calls));assert(editor.source==='# 다듬은 제목\n\n원문','Validated agent proposal applies through the real Markdown editor');editor.command('undo');assert(editor.source===original,'Agent document editing remains reversible');
 await fresh.forget(local.id);const deleted=new AgentWorkspace(()=>{});await deleted.bind(fresh.key);assert(!deleted.memories.some(m=>m.id===local.id),'Deleted feedback stays deleted after reloading');
 }catch(e){errors.push(e instanceof Error?[e.message,e.stack].join('\n'):String(e));}return {checks,errors,artifacts:{}};}

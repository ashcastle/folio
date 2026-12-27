import {language,label} from './ui-language';
import {AgentWorkspace,type AgentRun,type AgentMemory} from './ai-agent-store';
import {memoryBudget,type MemoryScope} from './ai-memory';
import './ai-agent.css';

const status:Record<AgentRun['status'],string>={
  running:'진행 중',review:'검토 대기',answer:'답변 완료',failed:'실패',cancelled:'취소',
  interrupted:'종료로 중단',applied:'적용 완료',partial:'일부 적용',dismissed:'적용하지 않음',stale:'문서 변경으로 만료'
};
const reasonLabel={included:'전송 예정',disabled:'꺼짐',duplicate:'같은 지침 있음',budget:'용량 초과',paused:'사용 중지'};
export class AgentWorkspaceView {
  private details:HTMLDetailsElement;
  private input:HTMLTextAreaElement;
  private scope:HTMLSelectElement;
  private save:HTMLButtonElement;
  private cancel:HTMLButtonElement;
  private enabled:HTMLInputElement;
  private info:HTMLElement;
  private list:HTMLElement;
  private runs:HTMLElement;
  private note:HTMLElement;
  private sourceTurnId?:string;
  private editingId?:string;
  private key='';
  private busy=false;

  constructor(host:HTMLElement,private model:AgentWorkspace,private error:(e:unknown)=>void){
    host.classList.add('ai-agent');
    host.innerHTML=`<details>
      <summary>기억과 피드백</summary>
      <p>직접 저장한 지침만 사용합니다. 아래에서 AI에 함께 보낼 내용을 확인하세요.</p>
      <label for="ai-memory-text">기억할 지침이나 고쳐야 할 점</label>
      <textarea id="ai-memory-text" maxlength="1500" rows="3" placeholder="표의 금액은 그대로 두고 설명만 다듬어 줘."></textarea>
      <div class="ai-memory-actions">
        <select aria-label="기억 적용 범위">
          <option value="document">이 문서</option><option value="format">같은 형식</option><option value="global">모든 문서</option>
        </select><button type="button">기억하기</button><button type="button" hidden>취소</button>
      </div>
      <p class="ai-memory-note" role="status"></p>
      <label class="ai-memory-enabled"><input type="checkbox" checked>이 문서를 열어 둔 동안 기억 사용</label>
      <p class="ai-memory-info"></p>
      <div class="ai-memory-list"></div>
      <details class="ai-agent-runs"><summary>에이전트 실행 기록</summary><div></div></details>
    </details>`;
    this.details=host.querySelector('details')!;
    this.input=host.querySelector('textarea')!;
    this.scope=host.querySelector('select')!;
    this.save=host.querySelector('button')!;
    this.cancel=host.querySelector('.ai-memory-actions button:last-child')!;
    this.enabled=host.querySelector('input')!;
    this.info=host.querySelector('.ai-memory-info')!;
    this.list=host.querySelector('.ai-memory-list')!;
    this.runs=host.querySelector('.ai-agent-runs>div')!;
    this.note=host.querySelector('.ai-memory-note')!;
    this.save.onclick=()=>this.work(async()=>{
      const stored=await model.remember(this.input.value,this.scope.value as MemoryScope,this.sourceTurnId,this.editingId);
      if(this.key!==model.key)return;
      this.reset();
      const reason=model.plan.reasons.get(stored.id);
      this.note.textContent=reason==='included'?'저장했습니다. 다음 요청부터 적용합니다.':
        '저장했습니다. '+(reason?reasonLabel[reason]:'목록에서 확인하세요.');
    });
    this.cancel.onclick=()=>{this.reset();this.render();};
    this.enabled.onchange=()=>{
      if(this.disabled())return;
      model.paused=!this.enabled.checked;
      this.note.textContent=model.paused?'저장된 지침을 보내지 않습니다. 대화 기록은 그대로 사용합니다.':'';
      this.render();
    };
    this.render();
  }
  private disabled(){return this.busy||this.model.loading||this.model.locked||!!this.model.warning;}
  private reset(){
    this.sourceTurnId=this.editingId=undefined;
    this.scope.value='document';this.input.value='';this.note.textContent='';
  }
  private work(fn:()=>Promise<void>){
    if(this.disabled())return;
    this.busy=true;this.render();
    void fn().catch(this.error).finally(()=>{this.busy=false;this.render();});
  }
  feedback(turnId:string){
    if(this.disabled())return;
    this.reset();this.sourceTurnId=turnId;this.details.open=true;
    this.note.textContent='이 답변에서 고쳐야 할 점을 적고 기억하기를 누르세요.';
    this.render();this.input.focus();
  }
  private edit(m:AgentMemory){
    this.editingId=m.id;this.sourceTurnId=m.sourceTurnId;this.input.value=m.text;
    this.scope.value=m.documentKey==='*'?'global':m.documentKey===this.key?'document':'format';
    this.note.textContent='기억을 수정하는 중입니다.';
    this.render();this.input.focus();
  }
  render(){
    if(this.key!==this.model.key){this.key=this.model.key;this.reset();}
    const disabled=this.disabled();
    const format=this.model.format?.toUpperCase();
    const en=language()==='en';
    this.scope.options[1].hidden=this.scope.options[1].disabled=!format;
    this.scope.options[1].textContent=format?(en?'All '+format+' documents':format+' 문서 전체'):'같은 형식';
    this.save.disabled=this.cancel.disabled=this.input.disabled=this.scope.disabled=this.enabled.disabled=disabled;
    this.save.textContent=this.editingId?'수정 저장':'기억하기';
    this.cancel.hidden=!this.editingId&&!this.sourceTurnId;
    this.enabled.checked=!this.model.paused;
    if(this.model.warning)this.note.textContent=this.model.warning;
    const plan=this.model.plan;
    this.details.querySelector('summary')!.textContent=en?'Memory and feedback'+(this.model.paused?' · Paused':plan.ordered.length?' · '+plan.entries.length+' active':''):'기억과 피드백'+(this.model.paused?' · 사용 중지':plan.ordered.length?' · '+plan.entries.length+'개 적용':'');
    this.info.textContent=plan.ordered.length?
      en?`Next request: ${plan.entries.length} of ${plan.ordered.length} saved · ${Math.ceil(plan.bytes/100)/10} / ${memoryBudget/1000} KB`:
      `다음 요청 ${plan.entries.length}개 / 저장 ${plan.ordered.length}개 · ${Math.ceil(plan.bytes/100)/10} / ${memoryBudget/1000} KB`:'';
    this.list.replaceChildren();
    for(const m of plan.ordered){
      const row=document.createElement('div'),text=document.createElement('p'),meta=document.createElement('small');
      const scope=m.documentKey==='*'?'모든 문서':m.documentKey===this.key?'이 문서':en?format:format+' 문서';
      const reason=plan.reasons.get(m.id)!;
      row.dataset.state=reason;
      meta.textContent=[scope,m.sourceTurnId?'피드백':'',reasonLabel[reason]].filter(Boolean).join(' · ');
      text.textContent=m.text;
      row.append(meta,text);
      const add=(label:string,handler:()=>void,pressed?:boolean)=>{
        const el=document.createElement('button');
        el.type='button';el.textContent=label;el.disabled=disabled;el.onclick=handler;
        if(pressed!==undefined)el.setAttribute('aria-pressed',String(pressed));
        row.append(el);
      };
      add(m.pinned?'고정 해제':'고정',()=>this.work(async()=>{await this.model.toggle(m.id,'pinned');}),!!m.pinned);
      add(m.disabled?'켜기':'끄기',()=>this.work(async()=>{await this.model.toggle(m.id,'disabled');}));
      add('수정',()=>this.edit(m));
      add('삭제',()=>this.work(async()=>{
        await this.model.forget(m.id);
        if(this.editingId===m.id)this.reset();
      }));
      this.list.append(row);
    }
    const open=new Set(Array.from(this.runs.querySelectorAll<HTMLDetailsElement>('details[open]')).map(d=>d.dataset.id));
    this.runs.replaceChildren();
    for(const run of this.model.runs.slice(0,10)){
      const details=document.createElement('details'),title=document.createElement('summary');
      details.dataset.id=run.id;details.open=open.has(run.id);
      title.textContent=`${label(status[run.status])} · ${run.request.slice(0,45)}`;
      details.append(title);
      if(run.memoryIds?.length){
        const used=document.createElement('p');
        used.textContent=en?`Memories used: ${run.memoryIds.length}`:'사용한 기억 '+run.memoryIds.length+'개';details.append(used);
      }
      for(const event of run.events){
        const p=document.createElement('p');p.textContent=`${event.seq}. ${event.detail}`;details.append(p);
      }
      this.runs.append(details);
    }
  }
}

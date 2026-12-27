export type CodexModel = {
  model:string; displayName:string; description:string; isDefault:boolean;
  defaultReasoningEffort:string;
  supportedReasoningEfforts:{reasoningEffort:string;description:string}[];
};

const effortLabels:Record<string,string>={none:'없음 (None)',minimal:'최소 (Minimal)',low:'낮음 (Low)',medium:'보통 (Medium)',high:'높음 (High)',xhigh:'매우 높음 (XHigh)',max:'최대 (Max)',ultra:'최상 (Ultra)'};
const label=(effort:string)=>effortLabels[effort]??effort;

export class CodexModelPicker {
  private models:CodexModel[]=[];
  private ready=false;
  private selectedModel='';
  private selectedEffort='';
  constructor(private model:HTMLSelectElement,private effort:HTMLSelectElement,private note:HTMLElement){
    model.addEventListener('change',()=>{
      this.selectedModel=model.value;
      if(!this.current()?.supportedReasoningEfforts.some(option=>option.reasoningEffort===this.selectedEffort))this.selectedEffort='';
      this.render();
    });
    effort.addEventListener('change',()=>{this.selectedEffort=effort.value;});
    this.unavailable('로그인 후 모델 목록을 불러옵니다.');
  }
  setSelection(model:string,effort:string){this.selectedModel=model;this.selectedEffort=effort;this.render();}
  loading(){this.ready=false;this.render();this.note.textContent='모델 목록 불러오는 중…';}
  unavailable(message:string){this.ready=false;this.models=[];this.render();this.note.textContent=message;}
  setModels(models:CodexModel[]){
    if(!models.length){this.unavailable('선택할 모델이 없습니다. 상태 확인을 눌러 다시 불러오세요.');return;}
    this.models=models;this.ready=true;this.render();
  }
  selection(){
    if(!this.ready)throw new Error('모델 목록을 불러온 뒤 선택해 주세요. 상태 확인으로 다시 시도할 수 있습니다.');
    const current=this.current();
    if(!current)throw new Error('이전에 저장한 모델이 목록에 없습니다. 모델을 다시 선택해 주세요.');
    if(this.selectedEffort&&!current.supportedReasoningEfforts.some(option=>option.reasoningEffort===this.selectedEffort))throw new Error('선택한 모델의 Thinking 단계를 다시 선택해 주세요.');
    return {codexModel:this.selectedModel,codexReasoningEffort:this.selectedEffort};
  }
  private current(){return this.models.find(model=>this.selectedModel?model.model===this.selectedModel:model.isDefault);}
  private render(){
    const defaultModel=this.models.find(model=>model.isDefault);
    const defaultOption=new Option(defaultModel?`Codex 기본 모델 (${defaultModel.displayName})`:'Codex 기본 모델','');
    defaultOption.disabled=this.ready&&!defaultModel;
    this.model.replaceChildren(defaultOption,...this.models.map(model=>new Option(model.displayName,model.model)));
    const current=this.current();
    if(this.selectedModel&&!current){const missing=new Option(`${this.selectedModel} (${this.ready?'목록에 없음':'저장된 모델'})`,this.selectedModel);missing.disabled=true;this.model.add(missing);}
    this.model.value=this.selectedModel;
    this.model.disabled=!this.ready;
    const options=current?.supportedReasoningEfforts??[];
    this.effort.replaceChildren(new Option(current?`기본값 · ${label(current.defaultReasoningEffort)}`:'모델 기본값',''),...options.map(option=>{
      const item=new Option(label(option.reasoningEffort),option.reasoningEffort);item.title=option.description;return item;
    }));
    const unsupported=this.selectedEffort&&!options.some(option=>option.reasoningEffort===this.selectedEffort);
    if(unsupported){const missing=new Option(`${label(this.selectedEffort)} (${this.ready?'지원하지 않음':'저장된 단계'})`,this.selectedEffort);missing.disabled=true;this.effort.add(missing);}
    this.effort.value=this.selectedEffort;
    this.effort.disabled=!this.ready||!current||!options.length;
    if(this.ready)this.note.textContent=!current?'저장된 모델이 목록에 없습니다. 다시 선택해 주세요.':unsupported?'이 모델에서 지원하는 Thinking 단계를 선택해 주세요.':'Thinking이 높을수록 응답에 시간이 더 걸릴 수 있습니다.';
  }
}

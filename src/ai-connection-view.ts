import {label} from './ui-language';
import {invoke} from '@tauri-apps/api/core';
import type { CodexModelPicker } from './codex-models';
import {
  credentialOf, isLocal, makeProfile, MAX_PROFILES, normalizeEndpoint, readConnections, routing,
  services, STORAGE, writeConnections, type Connections, type Credential, type Profile, type Service,
} from './ai-connections';
import './ai-connection-view.css';

export const connectionControls=`
  <div class="ai-config-row">
    <label>저장된 연결<select id="ai-profile"></select></label>
    <button type="button" id="ai-add-profile">추가</button>
    <button type="button" id="ai-delete-profile">삭제</button>
  </div>
  <div class="ai-config-row">
    <label>연결 이름<input id="ai-profile-name" maxlength="54" required></label>
    <label>서비스<select id="ai-provider">${Object.entries(services).map(([id,s])=>`<option value="${id}">${s.label}</option>`).join('')}</select></label>
  </div>
  <div id="openrouter-settings">
    <label>API 주소<input id="ai-endpoint" type="url" spellcheck="false" autocomplete="off" maxlength="2048" placeholder="https://example.org/v1"></label>
    <div class="ai-config-row">
      <label>API 키<input id="api-key" type="password" spellcheck="false" maxlength="8192" autocomplete="off" autocapitalize="off"></label>
      <button type="button" id="ai-router-login" hidden>브라우저 로그인</button>
      <button type="button" id="ai-cancel-login" hidden>로그인 취소</button>
    </div>
    <label id="ai-keep-field" hidden><input id="ai-keep" type="checkbox">이 Mac의 키체인에 저장</label>
    <p id="ai-key-note" class="field-note"></p>
    <div class="ai-config-row">
      <label>모델 ID<input id="ai-model" spellcheck="false" autocomplete="off" list="ai-model-options" maxlength="200"><datalist id="ai-model-options"></datalist></label>
      <button type="button" id="ai-list-models">모델 불러오기</button>
    </div>
  </div>`;
export const connectionFooter=`
  <p class="field-note" id="ai-config-status" role="status"></p>
  <div class="dialog-actions">
    <button type="button" data-action="ai-clear-key">키 지우기</button>
    <button type="button" data-action="dialog-close">취소</button>
    <button class="primary" type="submit">설정 적용</button>
  </div>`;
const field=<T extends HTMLElement=HTMLInputElement>(id:string)=>document.querySelector<T>(id)!;
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
type Options={
  native:boolean;mobile:boolean;picker:CodexModelPicker;
  refreshCodex:()=>void;changed:(message:string)=>void;
};
function forget(endpoint:string,credential:Credential){
  return invoke<void>('ai_forget_credential',{endpoint,credential});
}
const openRouter=services.openrouter.endpoint;
export class ConnectionView{
  private state:Connections;
  private keys=new Map<string,string>(); // Browser only, never serialized.
  private draft!:Profile;
  private temporary?:Credential;
  private dropping=false;
  private login?:string;
  private generation=0;
  private confirmDelete=false;
  private checking=false;
  private readonly form=field<HTMLFormElement>('#ai-settings-form');
  private readonly dialog=field<HTMLDialogElement>('#ai-settings-dialog');
  private readonly profiles=field<HTMLSelectElement>('#ai-profile');
  private readonly service=field<HTMLSelectElement>('#ai-provider');
  private readonly name=field('#ai-profile-name');
  private readonly address=field('#ai-endpoint');
  private readonly model=field('#ai-model');
  private readonly key=field('#api-key');
  private readonly keep=field('#ai-keep');
  private readonly note=field('#ai-config-status');
  private readonly catalog=field<HTMLDataListElement>('#ai-model-options');
  private readonly list=field<HTMLButtonElement>('#ai-list-models');
  private readonly remove=field<HTMLButtonElement>('#ai-delete-profile');
  private readonly add=field<HTMLButtonElement>('#ai-add-profile');
  private readonly loginButton=field<HTMLButtonElement>('#ai-router-login');
  private readonly cancelButton=field<HTMLButtonElement>('#ai-cancel-login');
  private readonly clear=field<HTMLButtonElement>('[data-action=ai-clear-key]');
  pending?:Promise<boolean>;
  constructor(private options:Options){
    let raw=null;
    try{raw=localStorage.getItem(STORAGE);}catch{/* Settings will report any storage error on Apply. */}
    this.state=readConnections(raw,options.mobile);
    const desktop=options.native&&!options.mobile;
    const codex=this.service.querySelector<HTMLOptionElement>('[value=codex]')!;
    if(!desktop){codex.disabled=true;codex.textContent='Codex · 데스크톱 전용';}
    field('#ai-keep-field').hidden=!desktop||!(/Mac/i.test(navigator.platform));
    this.list.hidden=!options.native;
    this.profiles.onchange=()=>this.choose(this.byId(this.profiles.value)||this.current,true);
    this.add.onclick=()=>{
      const draft=makeProfile();
      draft.name=this.uniqueName(draft.name);
      this.choose(draft,true);this.name.select();
    };
    this.remove.onclick=()=>this.deleteProfile();
    this.service.onchange=()=>this.changeService();
    this.address.oninput=()=>{this.invalidate();this.key.value='';this.keep.checked=false;this.sync();};
    this.key.oninput=()=>{this.invalidate();this.sync();};
    this.keep.onchange=()=>{this.resetDelete();this.sync();};
    this.name.oninput=this.model.oninput=()=>this.resetDelete();
    this.list.onclick=()=>void this.loadModels();
    this.loginButton.onclick=()=>void this.authorize();
    this.cancelButton.onclick=()=>{this.invalidate();this.sync();this.message('로그인을 취소했습니다.');};
    this.form.onsubmit=e=>{e.preventDefault();this.submit();};
    this.dialog.addEventListener('cancel',event=>{if(this.pending)event.preventDefault();});
    this.dialog.addEventListener('close',()=>{
      if(this.dialog.open)return;
      this.invalidate();this.key.value='';
    });
    this.choose(this.current,false);
  }
  get current(){return this.byId(this.state.active)!;}
  get request(){return routing(this.current,this.keys.get(this.current.id)||'');}
  get ready(){const p=this.current;return p.provider==='codex'||!!(p.model&&(isLocal(p.endpoint)||p.credential||this.keys.has(p.id)));}
  get detail(){
    if(!this.ready)return '연결 설정 필요';
    const p=this.current;
    return p.credential?.kind==='keychain'?'키체인 사용':p.credential||this.keys.has(p.id)?'이번 실행에서 사용':'로컬 서버';
  }
  private byId(id:string){return this.state.profiles.find(p=>p.id===id);}
  private uniqueName(name:string,id?:string){
    const taken=(text:string)=>this.state.profiles.some(p=>p.name===text&&p.id!==id);
    if(!taken(name))return name;
    for(let i=2;;i++){const value=`${name.slice(0,49)} ${i}`;if(!taken(value))return value;}
  }
  private message(text:string,error=false){this.note.textContent=text;this.note.classList.toggle('error',error);}
  private resetDelete(){
    if(this.confirmDelete){this.confirmDelete=false;this.remove.textContent='삭제';this.message('');}
  }
  private invalidate(){
    ++this.generation;
    this.resetDelete();
    this.checking=false;
    this.catalog.replaceChildren();
    this.list.textContent='모델 불러오기';
    if(this.login){
      void invoke('ai_cancel_login',{requestId:this.login}).catch(()=>{});
      this.login=undefined;
    }
    if(this.temporary){
      void forget(openRouter,this.temporary).catch(()=>{});
      this.temporary=undefined;
    }
    this.message('');
  }
  open(){
    if(this.pending)return;
    this.choose(this.current,true);
    if(!this.dialog.open)this.dialog.showModal();
  }
  private choose(profile:Profile,refresh:boolean){
    this.invalidate();
    this.draft=profile;this.dropping=false;
    const choices=this.state.profiles.map(p=>{
      const option=new Option(p.name,p.id);
      option.disabled=this.options.mobile&&p.provider==='codex';return option;
    });
    const fresh=!this.byId(profile.id);
    if(fresh)choices.push(new Option(label('새 연결'),profile.id));
    this.profiles.replaceChildren(...choices);this.profiles.value=profile.id;
    this.remove.disabled=fresh;
    this.add.disabled=this.state.profiles.length>=MAX_PROFILES;
    this.service.value=profile.provider;this.name.value=profile.name;
    this.address.value=profile.endpoint;this.model.value=profile.model;
    this.key.value='';this.keep.checked=profile.credential?.kind==='keychain';
    this.options.picker.setSelection(profile.codexModel,profile.codexReasoningEffort);
    this.sync();
    if(refresh&&profile.provider==='codex')this.options.refreshCodex();
  }
  private changeService(){
    const from=this.draft,service=this.service.value as Service;
    const def=makeProfile(service);
    this.invalidate();this.dropping=false;
    const custom=service==='custom';
    const back=from.provider===service;
    if(this.name.value===from.name||!this.name.value||Object.values(services).some(s=>s.label===this.name.value||label(s.label)===this.name.value)){
      this.name.value=back?from.name:this.uniqueName(label(def.name),from.id);
    }
    this.address.value=back?from.endpoint:def.endpoint;
    this.model.value=back?from.model:def.model;
    this.key.value='';this.keep.checked=back&&from.credential?.kind==='keychain';
    this.sync();
    if(service==='codex')this.options.refreshCodex();
    else if(custom)this.address.focus();
  }
  private sameEndpoint(){
    if(this.draft.provider!==this.service.value)return false;
    if(this.service.value==='codex')return true;
    try{return normalizeEndpoint(this.address.value)===this.draft.endpoint;}catch{return false;}
  }
  private reusable(){return this.sameEndpoint()&&!this.dropping;}
  private existing(){
    if(this.temporary&&this.service.value==='openrouter'&&this.address.value===openRouter)return this.temporary;
    return this.reusable()?this.draft.credential:undefined;
  }
  private tempKey(){return this.reusable()?this.keys.get(this.draft.id)||'':'';}
  private sync(){
    const codex=this.service.value==='codex';
    const local=isLocal(this.address.value),existing=!!this.existing()||!!this.tempKey();
    field('#openrouter-settings').hidden=codex;field('#codex-settings').hidden=!codex;
    this.model.required=this.address.required=!codex;
    this.model.disabled=this.address.disabled=this.key.disabled=codex;
    this.address.readOnly=this.service.value!=='custom';
    this.address.title=this.address.readOnly?'다른 서버는 서비스에서 직접 입력을 선택하세요.':'';
    this.model.placeholder=local?'실행 중인 모델 이름':'모델 ID를 입력하거나 불러오세요';
    this.key.placeholder=existing?'키가 설정되어 있습니다':local?'서버에서 요구할 때만 입력':'API 키';
    this.loginButton.hidden=!!this.login||!this.options.native||this.options.mobile||this.service.value!=='openrouter';
    this.cancelButton.hidden=!this.login;
    this.list.disabled=!!this.login||this.checking;
    this.clear.hidden=codex;this.clear.disabled=!!this.login||!existing&&!this.key.value;
    this.form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled=!!this.login;
    const changing=this.byId(this.draft.id)&&!this.sameEndpoint()&&(this.draft.credential||this.keys.has(this.draft.id));
    field('#ai-key-note').textContent=this.dropping?'적용하면 이 연결의 키를 지웁니다.':
      changing?'기존 연결에 키가 있어 새 연결로 추가합니다.':
      this.keep.checked?'설정을 적용하면 이 Mac의 키체인에 키를 보관합니다.':
      this.reusable()&&this.draft.credential?.kind==='keychain'?'적용하면 키체인에서 키를 지우고 이번 실행에서만 사용합니다.':
      local?'키 없이 로컬 서버를 사용할 수 있습니다.':'키는 앱을 종료하면 지워집니다.';
  }
  clearKey(){
    this.invalidate();this.key.value='';this.keep.checked=false;this.dropping=true;this.sync();
  }
  private async authorize(){
    if(this.login||this.service.value!=='openrouter'||this.address.value!==openRouter)return;
    this.invalidate();const id=crypto.randomUUID();this.login=id;this.key.value='';this.sync();
    this.message('기본 브라우저에서 OpenRouter 연결을 승인하세요.');
    try{
      const c=credentialOf(await invoke('ai_openrouter_login',{requestId:id}));
      if(c?.kind!=='session')throw new Error('로그인 정보를 확인하지 못했습니다.');
      if(this.login!==id){await forget(openRouter,c);return;}
      this.temporary=c;this.dropping=false;
      this.message('로그인했습니다. 사용할 모델을 선택하고 설정을 적용하세요.');
    }catch(e){if(this.login===id)this.message(errorText(e),true);}
    finally{if(this.login===id){this.login=undefined;this.sync();}}
  }
  private endpoint(){
    const service=this.service.value as Service;
    const endpoint=normalizeEndpoint(this.address.value);
    if(service!=='custom'&&endpoint!==services[service].endpoint)throw new Error('서비스 주소가 바뀌었습니다. 연결을 다시 선택하세요.');
    return endpoint;
  }
  private async loadModels(){
    const generation=++this.generation;
    this.checking=true;this.sync();this.message('모델 목록을 확인합니다. 문서 내용은 보내지 않습니다.');
    try{
      const endpoint=this.endpoint(),apiKey=this.key.value.trim()||this.tempKey();
      const ids=await invoke<string[]>('ai_models',{endpoint,apiKey,credential:apiKey?undefined:this.existing()});
      if(this.generation!==generation)return;
      this.catalog.replaceChildren(...ids.map(id=>new Option(id,id)));
      if(ids.length===1&&!this.model.value)this.model.value=ids[0];
      this.message(`모델 ${ids.length}개를 찾았습니다. 문서 편집에는 도구 호출을 지원하는 모델을 사용하세요.`);
      this.model.focus();this.model.select();
      try{this.model.showPicker?.();}catch{/* WebKit may require a second click. */}
    }catch(e){if(generation===this.generation)this.message(errorText(e),true);}
    finally{if(generation===this.generation){this.checking=false;this.sync();}}
  }
  private commit(state:Connections){
    const payload=writeConnections(state);
    try{localStorage.setItem(STORAGE,payload);}
    catch{throw new Error('연결 설정을 저장할 수 없습니다. 기기의 저장 공간을 확인하세요.');}
    this.state=state;
  }
  private finish(message:string){
    this.key.value='';
    this.dialog.close();
    this.invalidate();
    this.options.changed(message);
  }
  private setLocked(busy:boolean){
    for(const el of this.dialog.querySelectorAll<HTMLInputElement|HTMLButtonElement|HTMLSelectElement>('button,input,select')){
      if(busy){if(!el.disabled){el.disabled=true;el.dataset.connectionLocked='';}}
      else if('connectionLocked' in el.dataset){el.disabled=false;delete el.dataset.connectionLocked;}
    }
  }
  private apply(task:()=>Promise<void>){
    if(this.pending||this.login)return;
    const result=task();
    if(this.dialog.open)this.setLocked(true);
    this.pending=result.then(()=>true,e=>{this.message(errorText(e),true);return false;}).finally(()=>{
      this.setLocked(false);
      this.pending=undefined;
      this.sync();
    });
  }
  private deleteProfile(){
    if(!this.byId(this.draft.id)||this.pending||this.login)return;
    if(!this.confirmDelete){
      this.confirmDelete=true;this.remove.textContent='삭제 확인';
      this.message(`‘${this.draft.name}’ 연결과 이 연결에 저장한 키를 지웁니다. 삭제 확인을 누르세요.`);return;
    }
    this.apply(async()=>{
      const old=this.draft;
      const profiles=this.state.profiles.filter(p=>p.id!==old.id);
      const other=profiles.find(p=>p.id===this.state.active)||profiles.find(p=>!this.options.mobile||p.provider!=='codex');
      if(!other)profiles.push(makeProfile());
      if(old.credential)await forget(old.endpoint,old.credential);
      this.keys.delete(old.id);
      this.commit({active:(other||profiles.at(-1)!).id,profiles});
      this.finish('AI 연결을 삭제했습니다.');
    });
  }
  private submit(){
    let selection:ReturnType<CodexModelPicker['selection']>|undefined;
    if(this.service.value==='codex'){
      try{selection=this.options.picker.selection();}catch(error){this.message(errorText(error),true);return;}
    }
    this.apply(async()=>{
      const from=this.draft;
      const service=this.service.value as Service;
      const codex=service==='codex';
      const name=this.name.value.trim();
      if(!name)throw new Error('연결 이름을 입력하세요.');
      const endpoint=codex?'':this.endpoint();
      const model=codex?'':this.model.value.trim();
      if(!codex&&(!model||new TextEncoder().encode(model).length>200))throw new Error('사용할 모델 ID를 입력하세요. 최대 200바이트입니다.');
      const changing=!this.sameEndpoint()&&!!(from.credential||this.keys.has(from.id));
      const id=changing?crypto.randomUUID():from.id;
      if(!this.byId(id)&&this.state.profiles.length>=MAX_PROFILES)throw new Error('사용하지 않는 연결을 먼저 지워 주세요.');
      const next:Profile={...makeProfile(service,id),name:this.uniqueName(name,id),endpoint,model,
        ...selection};
      const typed=codex?'':this.key.value.trim();
      const old=this.existing();
      const persist=!codex&&!field('#ai-keep-field').hidden&&this.keep.checked;
      const previous=this.byId(id)?.credential;
      let created:Credential|undefined;
      if(!codex&&this.options.native){
        if(typed||old&&(old.kind==='keychain')!==persist){
          created=credentialOf(await invoke('ai_store_credential',{endpoint,apiKey:typed,credential:typed?undefined:old,persist}));
          if(!created||created.kind!==(persist?'keychain':'session'))throw new Error('인증 정보를 저장하지 못했습니다.');
          next.credential=created;
        }else next.credential=old;
      }
      const profiles=this.state.profiles.slice();
      const i=profiles.findIndex(p=>p.id===next.id);
      if(i<0)profiles.push(next);else profiles[i]=next;
      const before=this.state;
      try{
        this.commit({active:next.id,profiles});
        if(previous&&previous.id!==next.credential?.id)await forget(from.endpoint,previous);
      }catch(error){
        if(this.state!==before)this.commit(before);
        if(created)await forget(endpoint,created);
        throw error;
      }
      if(!this.options.native){
        const key=typed||this.tempKey();
        if(key&&!codex)this.keys.set(id,key);else this.keys.delete(id);
      }
      if(this.temporary===next.credential)this.temporary=undefined;
      this.finish('AI 설정을 적용했습니다.');
    });
  }
}

import {language,label as uiLabel,localizeControls} from './ui-language';
import {prepareStamp,readPdfImage,type PdfImageAsset,type StampMode} from './pdf-image';
import {savedStamps,saveStamp,deleteStamp} from './pdf-stamps';

/** The owning editor closes this dialog on document replacement. */
export function stampLibrary(dialog:HTMLDialogElement,place:(asset:PdfImageAsset)=>void){
  dialog.classList.add('pdf-stamp-dialog');
  dialog.setAttribute('aria-labelledby','pdf-stamp-title');
  dialog.innerHTML=`
    <h3 id="pdf-stamp-title">인감 보관함</h3>
    <p>이 기기에만 보관합니다. 인감을 고른 뒤 PDF에서 찍을 위치를 누르세요.</p>
    <div class="pdf-stamp-list" data-user-content></div>
    <hr><h4>새 인감 등록</h4>
    <div class="pdf-stamp-source">
      <label>인감 사진<input type="file" accept="image/png,image/jpeg,image/webp" aria-label="인감 사진"></label>
      <label>이름<input name="stamp-name" maxlength="40"></label>
      <div class="pdf-mark-fields">
        <label>배경 제거<select name="mode">
          <option value="red">붉은 인감 추출</option>
          <option value="white">흰 배경 제거 · 검정 도장/서명</option>
        </select></label>
        <label><span>제거 기준 <output>220</output></span>
          <input name="threshold" type="range" min="100" max="250" value="220">
        </label>
      </div>
    </div>
    <div class="pdf-stamp-preview"><img alt="배경을 제거한 인감 미리보기" hidden></div>
    <p class="pdf-stamp-status" role="status"></p>
    <div class="pdf-form-actions">
      <button type="button" data-close>닫기</button>
      <button type="button" data-use disabled>보관 없이 찍기</button>
      <button type="button" data-save disabled>보관함에 저장</button>
    </div>`;
  // Only translate the controls. A stamp can have the same name as a command.
  localizeControls(dialog);
  const q=<T extends HTMLElement=HTMLElement>(selector:string)=>dialog.querySelector<T>(selector)!;
  const list=q('.pdf-stamp-list'),source=q('.pdf-stamp-source');
  const input=q<HTMLInputElement>('[type=file]'),name=q<HTMLInputElement>('[name=stamp-name]');
  const mode=q<HTMLSelectElement>('[name=mode]'),threshold=q<HTMLInputElement>('[name=threshold]');
  const preview=q<HTMLImageElement>('.pdf-stamp-preview img'),status=q('.pdf-stamp-status');
  const save=q<HTMLButtonElement>('[data-save]'),use=q<HTMLButtonElement>('[data-use]');
  name.defaultValue=uiLabel('내 인감');
  let original:PdfImageAsset|undefined,result:PdfImageAsset|undefined;
  let operation=0,renderId=0,reading=false,saving=false,update=0;
  const active=()=>dialog.isConnected&&dialog.open;
  function note(text:string,bad=false){
    status.textContent=uiLabel(text);status.classList.toggle('pdf-form-error',bad);
  }
  function fail(e:unknown){
    if(active())note(e instanceof Error?e.message:String(e),true);
  }
  function controls(){
    use.disabled=!result||saving;
    save.disabled=use.disabled||!name.value.trim();
    source.inert=list.inert=saving;
  }
  async function render(){
    const id=++renderId,stamps=await savedStamps();
    if(!active()||renderId!==id)return;
    list.replaceChildren();
    if(!stamps.length)list.textContent=uiLabel('보관한 인감이 없습니다.');
    for(const stamp of stamps){
      const card=document.createElement('div'),button=document.createElement('button');
      const image=document.createElement('img'),label=document.createElement('span');
      const remove=document.createElement('button');
      card.className='pdf-stamp-card';button.type=remove.type='button';
      image.src=stamp.data;image.alt='';label.textContent=stamp.name;
      button.append(image,label);button.addEventListener('click',()=>place(stamp));
      remove.textContent=uiLabel('삭제');
      remove.setAttribute('aria-label',language()==='en'?`Remove ${stamp.name} from saved stamps`:`${stamp.name} 보관함에서 삭제`);
      remove.addEventListener('click',()=>{
        remove.disabled=true;
        deleteStamp(stamp.id).then(render).catch(e=>{remove.disabled=false;fail(e);});
      });
      card.append(button,remove);list.append(card);
    }
  }
  function reset(){
    result=undefined;preview.hidden=true;
    preview.removeAttribute('src');note('');controls();
  }
  async function refresh(){
    const token=++operation;
    reset();
    if(!original||reading)return;
    try{
      const value=await prepareStamp(original,mode.value as StampMode,Number(threshold.value));
      if(!active()||token!==operation)return;
      result=value;preview.src=value.data;preview.hidden=false;controls();
    }catch(e){if(token===operation)fail(e);}
  }
  input.addEventListener('change',async()=>{
    const file=input.files?.[0];if(!file)return;
    const token=++operation;
    clearTimeout(update);
    reading=true;original=undefined;reset();note('사진 처리 중…');
    name.value=file.name.replace(/\.[^.]+$/,'').slice(0,40)||uiLabel('내 인감');
    try{
      const asset=await readPdfImage(file);
      if(!active()||token!==operation)return;
      original=asset;reading=false;await refresh();
    }catch(e){if(token===operation){reading=false;input.value='';fail(e);}}
  });
  mode.addEventListener('change',()=>{clearTimeout(update);if(!reading)void refresh();});
  threshold.addEventListener('input',()=>{
    q<HTMLOutputElement>('output').value=threshold.value;
    if(reading||!original)return;
    // Repeatedly decoding a large image on each pointer move stalls the UI.
    ++operation;clearTimeout(update);result=undefined;controls();
    update=window.setTimeout(()=>{if(active())void refresh();},90);
  });
  name.addEventListener('input',controls);
  use.addEventListener('click',()=>{if(result&&!use.disabled)place(result);});
  save.addEventListener('click',async()=>{
    if(!result||save.disabled||saving)return;
    saving=true;controls();
    try{
      await saveStamp({...result,id:crypto.randomUUID(),name:name.value.trim(),createdAt:Date.now()});
      if(!active())return;
      original=undefined;input.value='';name.value=name.defaultValue;reset();
      await render();
      if(active())note('보관했습니다. 위 인감을 선택해 찍으세요.');
    }catch(e){fail(e);}
    finally{saving=false;controls();}
  });
  dialog.addEventListener('close',()=>{++operation;clearTimeout(update);},{once:true});
  void render().catch(fail);
}

// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {bindControls,bindRegionNames,initializeLanguage,language,preferredLanguage,setLanguage,label} from './ui-language';
import {studioChoices,tools,type Tool} from './studio/catalog';
import {resultSummary,studioMessage} from './studio/feedback';
import {tabName} from './studio/tabs';
import {toolHelp} from './studio/help';
import {photoTabPrefix} from './studio/tabs';
import {recipes,valuesOf} from './studio/recipes';
import {recipeLabel} from './studio/recipe-labels';
import {matchingEntries} from './studio/chooser';
import {studioDescription} from './studio/feedback';
import {buildActions,filterActions} from './studio/actions';

let release:(()=>void)|undefined;
afterEach(()=>{
  release?.();release=undefined;document.body.replaceChildren();
  setLanguage('ko',false);localStorage.removeItem('folio.ui.language');
});

it('uses a supported local choice before the browser language',()=>{
  expect(preferredLanguage('ko-KR')).toBe('ko');
  expect(preferredLanguage('KO')).toBe('ko');
  expect(preferredLanguage('en-US')).toBe('en');
  expect(preferredLanguage('fr-FR','invalid')).toBe('en');
  expect(preferredLanguage('ko','en')).toBe('en');
  expect(preferredLanguage('en','ko')).toBe('ko');
  setLanguage('en');setLanguage('ko',false);initializeLanguage();
  expect([language(),document.documentElement.lang]).toEqual(['en','en']);
});

it('only translates controls, including late menu items, and switches back cleanly',async()=>{
  document.body.innerHTML=`<nav>
    <button title="닫기">저장</button><bdi>저장</bdi><span id="word-count">2 sheets · 저장</span>
    <div id="window-title">저장 - Folio</div><div id="startup-recent-list">저장</div>
    <span id="page-caption">보기 · XLSX</span><div class="ProseMirror">닫기</div>
    <section data-user-content title="닫기">저장</section><div contenteditable>저장</div>
    <select><option>저장</option><option value="save">저장</option></select>
    <textarea>저장</textarea><input value="저장"><div id="studio-tabs">저장</div>
  </nav>`;
  const nav=document.querySelector('nav')!,b=nav.querySelector('button')!;
  const before=nav.innerHTML;
  release=bindControls(nav);
  setLanguage('en');
  expect([b.innerText||b.textContent,b.title]).toEqual(['Save','Close']);
  expect(nav.querySelector('input')?.value).toBe('저장');
  expect(nav.querySelector('textarea')?.value).toBe('저장');
  expect(nav.querySelector('select')?.value).toBe('저장');
  expect(nav.querySelector('select')?.lastElementChild?.textContent).toBe('Save');
  for(const item of nav.querySelectorAll('bdi,#startup-recent-list,[data-user-content],[contenteditable],#studio-tabs')){
    expect(item.textContent).toBe('저장');
  }
  expect(nav.querySelector('#word-count')?.textContent).toBe('2 sheets · 저장');
  expect(nav.querySelector('#window-title')?.textContent).toBe('저장 - Folio');
  expect(nav.querySelector('#page-caption')?.textContent).toBe('보기 · XLSX');
  expect(nav.querySelector('.ProseMirror')?.textContent).toBe('닫기');
  const trigger=nav.appendChild(document.createElement('button'));
  trigger.textContent='변경 버리기';trigger.title='열기';
  await Promise.resolve();
  expect([trigger.textContent,trigger.title]).toEqual(['Discard','Open']);
  trigger.textContent='계속 편집';await Promise.resolve();
  expect(trigger.textContent).toBe('Keep editing');
  trigger.remove();setLanguage('ko');
  expect(nav.innerHTML).toEqual(before);
});

it('localizes workspace names without translating document text or metadata',()=>{
  const region=document.createElement('section');
  region.setAttribute('aria-label','문서 작업 영역');
  region.innerHTML='<p aria-label="저장" title="그림">열기</p>';
  const html=region.innerHTML;
  setLanguage('en',false);
  release=bindRegionNames(region);
  expect(region.getAttribute('aria-label')).toBe('Document workspace');
  expect(region.innerHTML).toBe(html);
  setLanguage('ko',false);
  expect(region.getAttribute('aria-label')).toBe('문서 작업 영역');
  expect(region.innerHTML).toBe(html);
});

it('uses complete tag translations in every Studio tooltip after switching languages',()=>{
  const picker=document.createElement('div');
  picker.innerHTML=studioChoices()+studioChoices(true);
  document.body.append(picker);
  const original=picker.innerHTML;
  release=bindControls(picker);
  setLanguage('en',false);
  const items=Array.from(picker.querySelectorAll<HTMLElement>('[data-studio]'));
  expect(items).toHaveLength(Object.keys(tools).length);
  for(const item of items){
    const help=toolHelp(item.dataset.studio as Tool);
    expect(item.title).toBe(help.title+' · '+help.tag);
    expect(item.title).not.toMatch(/[가-힣]/);
  }
  setLanguage('ko',false);
  expect(picker.innerHTML).toBe(original);
});

it('names every creative and document tool and translates only the temporary paint prefix',()=>{
  setLanguage('en');
  for(const key of Object.keys(tools) as Tool[]){
    const tool=toolHelp(key);
    expect([tool.title,tool.tag,tool.tip,tool.info].join(' ')).not.toMatch(/[가-힣]/);
    expect(tool.formats).toBe(tools[key].formats);
  }
  expect(photoTabPrefix('photo','layerMask')).toBe('Layer mask · ');
  expect(label('파일 · constructor')).toBe('File · constructor');
  expect(label('파일(⌘O)')).toBe('File(⌘O)');
  expect(label('파일(')).toBe('File (');
});


it('localizes each recipe and choice while keeping the arguments intact',()=>{
  const presets=Object.values(recipes).flat();
  const before=JSON.stringify(presets);
  setLanguage('en');
  const untranslated=new Set<string>();
  for(const r of presets){
    const labels=[r.title,r.description,...r.fields.flatMap(f=>[f.title,f.unit,...(f.options??[]).map(o=>o[1])])];
    for(const s of labels)if(s&&/[가-힣]/.test(recipeLabel(s)))untranslated.add(s);
    const values=valuesOf(r.fields);
    for(const f of r.fields){
      if(f.options||typeof f.value!=='string')expect(values[f.key]).toEqual(f.value);
      else if(/[가-힣]/.test(String(values[f.key])))untranslated.add(String(values[f.key]));
    }
    expect(()=>r.steps(values)).not.toThrow();

  }
  expect([...untranslated]).toEqual([]);
  expect(JSON.stringify(presets)).toBe(before);
  expect(matchingEntries('mounting plate').some(m=>m.id==='solid')).toBe(true);
  expect(matchingEntries('장착판').some(m=>m.id==='solid')).toBe(true);
  setLanguage('ko');
  for(const r of presets)expect(recipeLabel(r.title)).toBe(r.title);
});

it('uses the English engine label and searches both languages without translating saved names',()=>{
  const preset={favorites:[],recent:[],sequences:[{id:'user-1',title:'파일',steps:[]}]};
  const rows=[{id:'example.test',label:'Review artwork',menu:['Tools'],aliases:[],shortcut:'',enabled:true,params:'{}'}];
  const words={'example.test':'작품 검토'};
  setLanguage('en');
  const english=buildActions('photo',rows,words,preset);
  for(const query of ['Review artwork','작품 검토','ㅈㅍㄱㅌ']){
    const hit=filterActions(english,query,preset,'all').find(a=>a.id==='example.test');
    expect(hit?.title).toBe('Review artwork');
  }
  expect(english.find(a=>a.id==='user-1')?.title).toBe('파일');
  setLanguage('ko');
  expect(buildActions('photo',rows,words,preset).find(a=>a.id==='example.test')?.title).toBe('작품 검토');
});

it('keeps document, chat, memory, and profile content intact in localized AI controls',async()=>{
  document.body.innerHTML=`<section id="panel-ai">
    <div class="ai-chat-toolbar"><select><option value="t">기억하기</option></select></div>
    <div class="ai-memory-list"><p>기억하기</p><button>기억하기</button></div>
    <span id="ai-provider-label">기억하기</span>
    <textarea placeholder="기억하기">기억하기</textarea>
    <div id="ai-document-summary">기억하기</div>
    <select id="ai-profile"><option value="p">기억하기</option></select>
    <div class="ai-message">기억하기</div>
    <div class="ai-agent-runs"><summary>기억하기</summary><div>기억하기</div></div>
  </section>`;
  const host=document.querySelector('#panel-ai')!;
  const before=host.innerHTML;
  release=bindControls(host);
  setLanguage('en');
  const ta=host.querySelector('textarea')!;
  expect(ta.placeholder).toBe('Remember');
  expect(ta.value).toBe('기억하기');
  expect(ta.defaultValue).toBe('기억하기');
  expect(host.querySelector('button')!.textContent).toBe('Remember');
  const answer=document.createElement('p');answer.dataset.userContent='';answer.textContent='닫기';host.append(answer);
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(answer.textContent).toBe('닫기');answer.remove();
  for(const el of host.querySelectorAll('option,p,#ai-document-summary,.ai-agent-runs>div,.ai-message,#ai-provider-label')){
    expect(el.textContent).toBe('기억하기');
  }
  setLanguage('ko');
  expect(host.innerHTML).toBe(before);
});

it('uses the requested language for AI prompts without changing user input or removing review safeguards',async()=>{
  const {aiQuickRequests,aiWorkbenchInstruction}=await import('./ai-workbench');
  for(const r of Object.values(aiQuickRequests))expect(r.english).not.toMatch(/[가-힣]/);
  const request=aiWorkbenchInstruction('정리해 줘','ask','날짜 유지','en');
  expect(request).toContain('empty calls array');
  expect(request).toContain('날짜 유지');
  expect(request.endsWith('정리해 줘')).toBe(true);
  expect(aiWorkbenchInstruction('정리해 줘','edit','','en')).toContain('before review');
});


it('localizes project operations without changing user file names or engine values',()=>{
  setLanguage('en',false);
  const tab={name:'Book3',id:3,dirty:false,revision:0};
  expect(tabName('grid',tab)).not.toMatch(/[가-힣]/);
  expect(tabName('grid',{...tab,name:'파일.xlsx'})).toBe('파일.xlsx');
  expect(studioMessage('3단계에서 중단했습니다. 2개 단계가 적용됐습니다. nothing to undo'))
    .toBe('Stopped at step 3. Steps applied: 2. Nothing to undo.');
  expect(studioMessage('bad parameters for `clip.inspect`: `clip` id required')).toBe('Check the clip field.');
  expect(resultSummary({name:'파일',visible:true,pageCount:15,layers:[1,2]}))
    .toEqual(['Name  파일','Visible  Yes','Page count  15','Layers 2']);
  expect(resultSummary([{title:'보관함'}])).toEqual(['Items 1','보관함']);
});

it('shows platform shortcuts only on controls and keeps filenames and Markdown literal',()=>{
  document.body.innerHTML=`<nav><button title="저장 (⌘S)">선택한 부분 AI · ⌘K</button>
    <kbd>⇧⌘S</kbd><span>⌘/Ctrl+F</span><bdi>⌘S.md</bdi><article class="md-preview">⌘K</article>
    <button id="ai-review-commit">선택 적용 · Ctrl+Enter</button><button id="ai-apply">선택한 변경 적용 · Ctrl+Enter</button>
    <div id="startup-recent-list"><button>⌘N.md</button></div></nav>`;
  const nav=document.querySelector('nav')!,button=nav.querySelector('button')!;
  const platform=vi.spyOn(window.navigator,'platform','get').mockReturnValue('Linux aarch64');
  try{
    release=bindControls(nav);
    setLanguage('en');
    expect([button.textContent,button.title,nav.querySelector('kbd')?.textContent]).toEqual(
      ['Ask AI about selection · Ctrl+K','Save (Ctrl+S)','Ctrl+Shift+S']);
    expect(nav.querySelector('span')?.textContent).toBe('⌘/Ctrl+F');
    expect(nav.querySelector('#ai-review-commit')?.textContent).toBe('Apply selected · Ctrl+Enter');
    expect(nav.querySelector('#ai-apply')?.textContent).toBe('Apply selected changes · Ctrl+Enter');
    expect(label('창작 도구와 빠른 작업')).toBe('Creative tools and quick actions');
    expect(nav.querySelector('bdi')?.textContent).toBe('⌘S.md');
    expect(nav.querySelector('article')?.textContent).toBe('⌘K');
    expect(nav.querySelector('#startup-recent-list')?.textContent).toBe('⌘N.md');
    expect(label('Markdown을 열었습니다. 읽기·편집·나란히 보기를 선택하세요.')).toBe('Markdown opened. Choose Read, Edit or Split.');
    setLanguage('ko');
    expect(button.title).toBe('저장 (Ctrl+S)');
    expect(nav.querySelector('#ai-review-commit')?.textContent).toBe('선택 적용 · Ctrl+Enter');
    platform.mockReturnValue('MacIntel');setLanguage('en');
    expect(button.title).toBe('Save (⌘S)');
  }finally{platform.mockRestore();}
});

it('explains missing Studio resources and extension errors in English',()=>{
  setLanguage('en',false);
  expect(studioMessage('편집기를 읽지 못했습니다. Folio 설치 파일을 확인하세요.')).toMatch(/includes the Studio files/);
  expect(studioMessage('편집기와 앱 버전이 일치하지 않습니다. Folio 설치 파일을 확인하세요.')).toMatch(/matching Studio files/);
  expect(studioMessage('원래 형식인 .dxf 확장자로 저장하세요.')).toBe('Keep the .dxf extension when saving this file.');
  expect(studioMessage('.psd2 형식은 아직 지원하지 않습니다. 다른 형식으로 내보내세요.')).toMatch(/^\.psd2 is not supported/);
  expect(studioMessage('선택한 도면.dxf')).toBe('선택한 도면.dxf');
});

it('describes embedded commands in Folio without changing file formats, identifiers or personal names',()=>{
  const preset={favorites:[],recent:[],sequences:[{id:'mine',title:'PhotoCraft 연습',steps:[]}]};
  const params="{layer?} — re-cooks a MaterialCraft material layer from .mcraft";
  const raw={id:'material.link.cook',label:'Re-cook MaterialCraft material',params,menu:[],shortcut:'',aliases:[],enabled:true};
  for(const lang of ['ko','en'] as const){
    setLanguage(lang);
    const rows=buildActions('texture',[raw],{'material.link.cook':'절차적 재질 다시 계산'},preset);
    const action=rows.find(r=>r.id===raw.id)!;
    expect(action.title).toBe(lang==='ko'?'절차적 재질 다시 계산':'Recalculate procedural material');
    expect(action.cmd?.params).toBe(params);
    expect(rows.find(r=>r.id==='mine')?.title).toBe('PhotoCraft 연습');
    expect(studioDescription(params)).not.toContain('MaterialCraft');
    expect(studioDescription(params)).toContain('.mcraft');
    const values='ICC: "VectorCraft Coated CMYK (FOGRA51)", `VectorCraft Generic CMYK (SWOP-like)`, {name: Craft|Slate}';
    expect(studioDescription(values)).toBe(values);
    expect(studioDescription('`.vectorcraft` / `file.sendToTextureCraft`')).toBe('`.vectorcraft` / `file.sendToTextureCraft`');
    const disabled={...raw,id:'image.detectFaces',label:'Detect Faces',enabled:false,reason:"face detection isn't available in the browser version of PhotoCraft; use the desktop app"};
    const hidden=buildActions('photo',[disabled],{},preset).find(r=>r.id===disabled.id)!;
    expect(hidden.reason).toBe(lang==='ko'?'Folio에서는 얼굴 감지를 지원하지 않습니다.':'Face detection is unavailable in Folio.');
  }
  setLanguage('ko');
});

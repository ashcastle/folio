import {language,label,localizeControls} from './ui-language';
import {english} from './ui-labels';
import {icon} from './xp-icons';
import {xpPicture,illustrateChoices} from './xp-art';
import {tools,type Tool} from './studio/catalog';
import {toolHelp} from './studio/help';
import './startup-explorer.css';

const sections={all:'Folio',docs:'새 문서',studio:'창작 도구',office:'문서 도구',recent:'최근 문서'};
type Location=keyof typeof sections;
const views={tiles:'큰 아이콘',icons:'작은 아이콘',list:'목록'};
type View=keyof typeof views;
const folders=(studio:boolean)=>(Object.keys(sections) as Location[]).filter(k=>studio||!['studio','office'].includes(k));

/** A local launcher. The address control navigates within Folio and never
 * executes a typed path or changes the operating system's file associations. */
export function installExplorer(root:HTMLElement,studio:boolean) {
  const stop=new AbortController(),{signal}=stop;
  const q=<T extends HTMLElement=HTMLElement>(selector:string)=>root.querySelector<T>(selector)!;
  const main=q('.startup-main'),heading=q('.startup-heading'),recent=q('#startup-recent');
  const places=folders(studio);
  root.classList.add('xp-explorer');
  const bar=document.createElement('div');
  bar.className='explorer-bars';
  bar.innerHTML=`<div class="explorer-menu-row">
      <nav class="menubar" role="menubar" aria-label="Folio 메뉴"></nav>
      <span class="explorer-mark"><img src="/document-icon-32.png" width="18" height="18" alt=""></span></div>
    <div class="explorer-tools" role="toolbar" aria-label="탐색">
      <span class="xp-grip"></span>
      <button data-go="back" title="뒤로 (Alt+←)">${xpPicture('back')}뒤로</button>
      <button data-go="forward" aria-label="앞으로" title="앞으로 (Alt+→)">${xpPicture('forward')}</button>
      <button data-go="all" aria-label="처음으로" title="처음으로 (Alt+↑)">${xpPicture('up')}</button><i></i>
      <button data-go="search" title="검색 (⌘F)">${xpPicture('search')}검색</button>
      <button data-go="folders" aria-pressed="true" title="작업창 표시 및 숨기기">${xpPicture('folder')}작업창</button>
      <i></i><button data-go="views" aria-haspopup="menu" aria-label="보기 방식" title="보기 방식">${xpPicture('views')}<span class="xp-down"></span></button>
      <input id="xp-search" type="search" aria-label="도구 검색" spellcheck="false" placeholder="이름 또는 확장자" autocomplete="off" hidden>
    </div>
    <label class="xp-address"><span class="xp-grip"></span>주소(D)
      <span class="xp-address-field">${icon('return-home')}<select id="xp-location" aria-label="위치">${places.map(k=>`<option value="${k}"></option>`).join('')}</select></span>
    </label>
    <div class="explorer-popup" role="menu" hidden></div>`;
  main.before(bar);
  const work=document.createElement('div');
  work.className='xp-files';
  const aside=document.createElement('aside');
  aside.className='xp-task-pane';
  aside.setAttribute('aria-label','작업창');
  const tasks=(title:string,body:string)=>`<section><h2><button class="xp-fold" aria-expanded="true">${title}<i></i></button></h2><div class="xp-links">${body}</div></section>`;
  const action=(id:string,title:string,mark:string)=>`<button type="button" data-go="${id}">${icon(mark)}<span>${title}</span></button>`;
  aside.innerHTML=tasks('파일 및 문서 작업',
      action('open','문서 열기…','folder-open')+action('new','새 문서 만들기','file-new')+action('template','양식에서 만들기…','table-2')+
      (studio?action('media','사진·영상·설계 열기…','folder-open')+action('shelf','작업 보관함…','save'):''))
    +tasks('다른 위치',places.map(k=>action(k,sections[k],k==='all'?'return-home':'folder-open')).join(''))
    +tasks('자세히',`<div class="xp-details"><img src="/document-icon-128.png" width="44" height="44" alt=""><strong>Folio</strong><p>${studio?'문서와 그림 파일을 이 창에 끌어 놓아 열 수 있습니다.':'문서를 이 창에 끌어 놓아 열 수 있습니다.'}</p></div>`);
  for(const child of [...main.children])work.append(child);
  main.append(aside,work);
  heading.hidden=true;
  work.setAttribute('aria-label','문서와 도구');
  const files=q('.startup-choices');
  const studioSection=root.querySelector<HTMLElement>('.startup-studio');
  const advanced=root.querySelector<HTMLElement>('.studio-docs');
  if(advanced){
    const group=document.createElement('section');
    group.className='advanced-files';
    group.innerHTML='<div class="startup-section-title"><h2>문서 도구</h2></div>';
    group.append(advanced);
    studioSection?.after(group);
  }
  const welcome=q('.startup-open');
  welcome.classList.add('xp-drop');
  const drop=q('#startup-open-title');
  drop.textContent='파일을 이곳에 끌어 놓으세요';
  const original=q('.startup-desk');
  original.after(recent);
  const empty=document.createElement('p');
  empty.className='xp-empty';empty.hidden=true;work.append(empty);
  const footer=q('.startup-status'),meter=document.createElement('div');
  meter.className='xp-explorer-status';footer.before(meter);meter.append(footer);
  meter.insertAdjacentHTML('beforeend','<span class="xp-count"></span><span class="xp-location-name"></span><i></i>');
  illustrateChoices(work);
  const choices=Array.from(work.querySelectorAll<HTMLButtonElement>('.startup-choices>button,.studio-choices>button'));
  const menu=q('.explorer-popup');
  const search=q<HTMLInputElement>('#xp-search'),address=q<HTMLSelectElement>('#xp-location');
  const go=(name:string)=>q<HTMLButtonElement>('[data-go="'+name+'"]');
  if(innerWidth<=650){main.classList.add('no-tasks');go('folders').setAttribute('aria-pressed','false');}
  const history:Location[]=['all'];
  let cursor=0,view:View='tiles',showing:HTMLElement|undefined;
  const sectionOf=(btn:Element):Location=>btn.closest('.studio-docs')?'office':btn.closest('.studio-choices')?'studio':'docs';
  const terms=(s:string)=>s.normalize('NFC').toLowerCase().replace(/[\s.]+/g,'');
  // Index the launcher's own labels before the first translation pass. A
  // language switch must not hide the tool the user was searching for.
  const index=new Map(choices.map(button=>{
    const names=Array.from(button.querySelectorAll('strong,small'),el=>el.textContent?.trim()??'');
    const formats=tools[button.dataset.studio as Tool]?.formats??'';
    const labels=names.flatMap(name=>[name,english[name]??'']);
    return [button,terms([...labels,formats].join('|'))] as const;
  }));
  try{
    const saved=localStorage.getItem('folio.launcher.view');
    if(saved&&Object.hasOwn(views,saved))view=saved as View;
  }catch{/* Session preferences still work without storage. */}
  function apply(){
    const where=history[cursor],term=terms(search.value);
    const all=where==='all';
    root.dataset.location=where;
    root.dataset.view=view;
    for(const [i,place] of places.entries()){
      const text=place==='all'?'Folio':'Folio  ›  '+label(sections[place]);
      if(address.options[i].textContent!==text)address.options[i].textContent=text;
    }
    address.value=where;
    go('back').disabled=cursor===0;go('forward').disabled=cursor===history.length-1;go('all').disabled=all;
    for(const b of aside.querySelectorAll('button[data-go]'))b.setAttribute('aria-current',String(b.getAttribute('data-go')===where));
    for(const b of choices){
      b.hidden=(!all&&sectionOf(b)!==where)||!!term&&!index.get(b)?.includes(term);
    }
    original.hidden=![...files.children].some(b=>!b.hasAttribute('hidden'));
    if(studioSection)studioSection.hidden=!studioSection.querySelector('.studio-choices>button:not([hidden])');
    if(advanced)advanced.parentElement!.hidden=!advanced.querySelector('button:not([hidden])');
    welcome.hidden=!all||!!term;
    recent.classList.toggle('xp-hidden',(!all&&where!=='recent')||!!term);
    const count=choices.filter(b=>!b.hidden).length;
    empty.hidden=!!count||(!recent.hidden&&!recent.classList.contains('xp-hidden'));
    empty.textContent=where==='recent'?'최근에 연 문서가 없습니다.':'검색 결과가 없습니다.';
    const entries=recent.hidden||recent.classList.contains('xp-hidden')?0:recent.querySelectorAll('.startup-file-row').length;
    const total=count+entries;
    q('.xp-count').textContent=language()==='ko'?total+'개 항목':total+(total===1?' item':' items');
    q('.xp-location-name').textContent=label(sections[where]);
    q('#window-title,#startup-window-title').textContent=all?'Folio':label(sections[where])+' - Folio';
  }
  function move(place:Location){
    if(!places.includes(place))return;
    if(history[cursor]!==place){history.splice(cursor+1);history.push(place);cursor++;}
    if(innerWidth<=650){main.classList.add('no-tasks');go('folders').setAttribute('aria-pressed','false');}
    search.value='';apply();work.scrollTop=0;
  }
  function find(){
    if(history[cursor]==='recent'&&!recent.hidden){
      recent.querySelector('input')?.focus();return;
    }
    if(search.hidden){search.hidden=false;go('search').setAttribute('aria-pressed','true');}
    search.focus();search.select();
  }
  search.oninput=apply;
  function endSearch(){
    search.value='';search.hidden=true;go('search').setAttribute('aria-pressed','false');apply();go('search').focus();
  }
  search.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();endSearch();}
    if(e.key==='Enter'){const matches=choices.filter(b=>!b.hidden);if(matches.length===1)matches[0].click();else matches[0]?.focus();}
  };
  address.onchange=()=>move(address.value as Location);
  const run=(a:string)=>{
    if(a==='views'){show(go(a),viewItems);return;}
    closeMenu();
    if(places.includes(a as Location)){move(a as Location);return;}
    if(a==='back'||a==='forward'){cursor=Math.max(0,Math.min(history.length-1,cursor+(a==='back'?-1:1)));search.value='';work.scrollTop=0;apply();return;}
    if(a==='search'){if(search.hidden)find();else endSearch();return;}
    if(a==='folders'){const hidden=main.classList.toggle('no-tasks');go('folders').setAttribute('aria-pressed',String(!hidden));return;}
    if(Object.hasOwn(views,a)){
      view=a as View;apply();
      try{localStorage.setItem('folio.launcher.view',view);}catch{/* Optional. */}
      return;
    }
    const target=({new:'[data-startup-action="new-docx"]',open:'#startup-open',template:'[data-startup-action="new-template"]',
      media:'#startup-studio-pick',shelf:'#startup-studio-shelf',commands:'#startup-studio-search',legal:'#officer-legal-button',
      close:'#startup-close',batch:'#startup-batch'} as Record<string,string>)[a];
    if(target)root.querySelector<HTMLButtonElement>(target)?.click();
  };
  for(const b of root.querySelectorAll<HTMLElement>('button[data-go]'))b.onclick=()=>run(b.dataset.go!);
  for(const b of aside.querySelectorAll('button.xp-fold')){
    b.addEventListener('click',()=>{
      const links=b.parentElement!.nextElementSibling as HTMLElement;links.hidden=!links.hidden;
      b.setAttribute('aria-expanded',String(!links.hidden));
    });
  }
  type Command=[string,string,string?];
  const viewItems:Command[]=(Object.keys(views) as View[]).map(k=>[k,views[k]]);
  const menus:[string,string,Command[]][]=[
    ['파일','F',[['new','새 문서','⌘N'],['template','양식에서 만들기…'],['open','문서 열기…','⌘O'],['media','사진·영상·설계 열기…'],['close','닫기','⌘W']]],
    ['보기','V',[...viewItems,['folders','작업창'],['search','검색','⌘F']]],
    ['이동','G',[['back','뒤로','Alt+←'],['forward','앞으로','Alt+→'],...places.map((k):Command=>[k,sections[k]])]],
    ['도구','T',[['commands','작업 찾기…','⌘K'],['shelf','작업 보관함…'],['batch','사진 일괄 처리…']]],
    ['도움말','H',[['legal','Folio 정보 및 라이선스']]],
  ];
  function closeMenu(){
    menu.hidden=true;showing?.setAttribute('aria-expanded','false');showing=undefined;
  }
  function show(anchor:HTMLElement,rows:Command[],keyboard=false){
    if(showing===anchor){closeMenu();return;}
    closeMenu();showing=anchor;anchor.setAttribute('aria-expanded','true');menu.replaceChildren();
    for(const [id,title,hint] of rows){
      if(!studio&&id==='media')continue;
      const b=document.createElement('button');b.type='button';b.setAttribute('role','menuitem');
      const checked=id===history[cursor]||id===view||id==='folders'&&!main.classList.contains('no-tasks')||id==='search'&&!search.hidden;
      b.innerHTML=`<span>${checked?'✓':''}</span>${title}<kbd>${hint||''}</kbd>`;
      b.disabled=(id==='back'||id==='forward')&&go(id).disabled;
      b.onclick=()=>run(id);menu.append(b);
    }
    localizeControls(menu);
    const r=anchor.getBoundingClientRect();
    menu.hidden=false;menu.style.left=Math.max(0,Math.min(r.left,innerWidth-menu.offsetWidth-6)-3)+'px';menu.style.top=r.bottom+'px';
    if(keyboard)menu.querySelector<HTMLElement>('button:enabled')?.focus();
  }
  for(const [title,k,rows] of menus){
    if(k==='T'&&!studio)continue;
    const b=document.createElement('button');b.type='button';b.dataset.accelerator=k;
    b.innerHTML=title+'(<span>'+k+'</span>)';b.setAttribute('role','menuitem');b.setAttribute('aria-haspopup','true');
    b.onclick=()=>show(b,rows);b.onmouseenter=()=>{if(showing&&showing!==b)show(b,rows);};
    q('.menubar').append(b);
  }
  root.addEventListener('pointerdown',e=>{if(!(e.target as Element).closest('.menubar,.explorer-popup,[data-go="views"]'))closeMenu();},{signal});
  let described:HTMLButtonElement|undefined;
  function describe(b:HTMLButtonElement){
    described=b;
    const details=q('.xp-details');
    const title=b.querySelector('strong')?.textContent||'';
    const desc=b.querySelector('small')?.textContent||'';
    const id=b.dataset.studio as Tool;
    const extra=Object.hasOwn(tools,id)?toolHelp(id).tip:'';
    details.replaceChildren();
    details.insertAdjacentHTML('beforeend',xpPicture(b.dataset.startupAction||b.dataset.studio||'batch'));
    for(const [t,s] of [['strong',title],['p',desc],['p',extra]])if(s){
      const el=document.createElement(t);el.textContent=s;details.append(el);
    }
    localizeControls(details);
  }
  for(const b of choices){
    b.addEventListener('mouseenter',()=>describe(b));b.addEventListener('focus',()=>describe(b));
    b.addEventListener('keydown',e=>{
      if(e.altKey||e.metaKey||e.ctrlKey||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
      const list=choices.filter(entry=>!entry.hidden);
      const idx=list.indexOf(b),group=list.filter(el=>el.parentElement===b.parentElement);
      const cols=group.filter(el=>el.offsetTop===b.offsetTop).length;
      const i=({ArrowLeft:idx-1,ArrowRight:idx+1,ArrowUp:idx-cols,ArrowDown:idx+cols,Home:0,End:list.length-1} as Record<string,number>)[e.key];
      e.preventDefault();list[Math.min(list.length-1,Math.max(0,i))]?.focus();
    });
  }
  document.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.defaultPrevented||!root.isConnected||root.getAttribute('aria-busy')==='true'||document.querySelector('dialog[open]'))return;
    if(e.altKey&&['ArrowLeft','ArrowRight','ArrowUp'].includes(e.key)){
      e.preventDefault();run(e.key==='ArrowUp'?'all':e.key==='ArrowLeft'?'back':'forward');return;
    }
    if(e.altKey&&e.code==='KeyD'){e.preventDefault();address.focus();return;}
    if((e.metaKey||e.ctrlKey)&&e.code==='KeyF'&&!e.shiftKey){
      if(!recent.hidden&&!recent.classList.contains('xp-hidden')&&document.activeElement!==search)return;
      e.preventDefault();e.stopImmediatePropagation();find();return;
    }
    if(e.altKey||e.key==='F10'){
      const key=e.key==='F10'?'F':e.code.slice(3);
      const b=Array.from(bar.querySelectorAll<HTMLElement>('[data-accelerator]')).find(b=>b.dataset.accelerator===key);
      if(b){e.preventDefault();show(b,menus.find(m=>m[1]===key)![2],true);return;}
    }
    if(!showing)return;
    if(e.key==='Escape'||e.key==='Tab'){showing.focus();closeMenu();return;}
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      e.preventDefault();
      const items=Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const i=items.indexOf(document.activeElement as HTMLButtonElement);
      items[(i+items.length+(e.key==='ArrowUp'?-1:1))%items.length]?.focus();
    }
  },{signal,capture:true});
  window.addEventListener('resize',closeMenu,{signal});
  window.addEventListener('blur',closeMenu,{signal});
  const observe=new MutationObserver(apply);
  observe.observe(recent,{attributes:true,attributeFilter:['hidden'],childList:true,subtree:true});
  apply();
  return {
    refresh(){
      apply();
      // Details copy the translated caption and tool tip from the last choice.
      if(described)describe(described);
    },
    destroy(){stop.abort();observe.disconnect();},
    recent:()=>move('recent'),
  };
}

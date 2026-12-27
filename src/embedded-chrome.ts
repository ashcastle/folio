import {label as uiLabel} from './ui-language';
import {icon} from './xp-icons';
import sheet from './embedded-chrome.css?inline';

/** Tool panels stay in their original editor. Only the host opens or replaces a document. */
export interface EmbeddedChrome {
  file:(button:HTMLButtonElement,keyboard:boolean)=>void;
  close:()=>void;
  command:(action:string)=>void;
}
function mountFile(root:Document|ShadowRoot,menu:HTMLElement,original:HTMLElement,host:EmbeddedChrome){
  const doc=menu.ownerDocument;
  const style=doc.createElement('style');
  style.textContent=sheet;
  ('head' in root?root.head:root).append(style);
  const file=doc.createElement('button');
  file.type='button';file.className='folio-file';file.textContent=uiLabel('파일');
  file.setAttribute('aria-haspopup','menu');file.setAttribute('aria-expanded','false');
  original.classList.add('folio-file-source');
  menu.prepend(file);
  const onDown=(e:Event)=>{if(!e.composedPath().includes(file))host.close();};
  const onScroll=()=>host.close();
  function openFile(keyboard:boolean){
    // Both editors treat presses inside their own menu bar as internal. Toggle
    // the open title through its controller so hover and Escape state reset too.
    const title=menu.querySelector<HTMLElement>('.menu-item.open .menu-title');
    if(title)title.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));
    menu.querySelector<HTMLButtonElement>('.top>.title[aria-expanded=true]')?.click();
    host.file(file,keyboard);
  }
  // Pressing in a subframe can blur the popup's host window before click.
  // Remember the pressed state so this gesture cannot reopen the same menu.
  let pressedOpen=false;
  file.addEventListener('pointerdown',()=>{pressedOpen=file.getAttribute('aria-expanded')==='true';});
  file.addEventListener('pointercancel',()=>{pressedOpen=false;});
  file.addEventListener('mousedown',event=>event.preventDefault());
  file.addEventListener('click',event=>{
    event.stopPropagation();
    const dismiss=event.detail>0&&pressedOpen;
    pressedOpen=false;
    if(dismiss)host.close();else openFile(event.detail===0);
  });
  file.addEventListener('keydown',event=>{
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();event.stopPropagation();openFile(true);
    }
    if(event.key==='Escape')host.close();
  });
  root.addEventListener('pointerdown',onDown,true);
  const strip=menu.closest('.topbar')??menu;
  strip.addEventListener('scroll',onScroll);
  return ()=>{
    if(file.getAttribute('aria-expanded')==='true')host.close();
    root.removeEventListener('pointerdown',onDown,true);strip.removeEventListener('scroll',onScroll);
    original.classList.remove('folio-file-source');style.remove();file.remove();
  };
}
function toolPicker(doc:Document){
  const select=doc.createElement('select');
  select.className='folio-tools';select.title=uiLabel('편집 도구 선택');
  select.setAttribute('aria-label',select.title);
  return select;
}
type Option=readonly [id:string,label:string];
function setOptions(select:HTMLSelectElement,options:Option[],key:string){
  const previous=Array.from(select.options);
  if(previous.length!==options.length||options.some(([id,label],i)=>previous[i].value!==id||previous[i].text!==label)){
    select.replaceChildren(...options.map(([value,text])=>{
      const opt=select.ownerDocument.createElement('option');opt.value=value;opt.textContent=text;return opt;
    }));
  }
  if(key!==select.value)select.value=key;
}
function smallButton(doc:Document,title:string,picture:string,click:()=>void){
  const b=doc.createElement('button');b.type='button';b.className='folio-quick';b.title=uiLabel(title);
  b.setAttribute('aria-label',b.title);b.innerHTML=icon(picture);b.onclick=click;
  return b;
}
// A positioned dropdown inside a horizontally scrolling strip is clipped by the
// strip. Keep it in the editor's DOM for command routing and anchor it to the
// viewport, including submenus near the bottom or right edge.
function pinHangulMenus(menu:HTMLElement){
  const doc=menu.ownerDocument,view=doc.defaultView;
  function fit(panel:HTMLElement,anchor:HTMLElement,sub:boolean){
    const pos=anchor.getBoundingClientRect();
    const width=doc.documentElement.clientWidth,height=doc.documentElement.clientHeight;
    const x=sub?(pos.right+panel.offsetWidth>width?pos.left-panel.offsetWidth+2:pos.right-2):pos.left;
    const y=sub?pos.top-4:menu.getBoundingClientRect().bottom;
    panel.style.top=Math.max(0,sub?Math.min(y,height-panel.offsetHeight):y)+'px';
    panel.style.left=Math.max(0,Math.min(x,width-panel.offsetWidth))+'px';
  }
  function position(){
    const panel=menu.querySelector<HTMLElement>('.menu-item.open>.menu-dropdown');
    if(!panel)return;
    panel.style.maxHeight=Math.max(0,doc.documentElement.clientHeight-menu.getBoundingClientRect().bottom-2)+'px';
    fit(panel,panel.parentElement!,false);
    for(const child of panel.querySelectorAll<HTMLElement>('.md-sub-panel')){
      if(child.offsetHeight)fit(child,child.parentElement!,true);
    }
  }
  const observer=new MutationObserver(position);
  for(const item of menu.querySelectorAll('.menu-item')){
    observer.observe(item,{attributes:true,attributeFilter:['class']});
  }
  menu.addEventListener('scroll',position,true);
  menu.addEventListener('mouseover',position);
  view?.addEventListener('resize',position);
  return ()=>{
    observer.disconnect();
    menu.removeEventListener('scroll',position,true);
    menu.removeEventListener('mouseover',position);
    view?.removeEventListener('resize',position);
    for(const el of menu.querySelectorAll<HTMLElement>('.menu-dropdown,.md-sub-panel')){
      for(const prop of ['left','top','max-height'])el.style.removeProperty(prop);
    }
  };
}
export function mountHangulMenus(doc:Document,host:EmbeddedChrome){
  const menu=doc.querySelector<HTMLElement>('#menu-bar');
  const original=menu?.querySelector<HTMLElement>('.menu-item[data-menu=file]');
  if(!menu||!original)return;
  const clear=mountFile(doc,menu,original,host),unpin=pinHangulMenus(menu);
  const picker=toolPicker(doc),table=doc.getElementById('officer-table-toolbar');
  const row=doc.createElement('div');row.className='folio-commands';
  const root=doc.documentElement;
  const fold=doc.createElement('button');fold.type='button';fold.className='folio-quick';
  row.append(smallButton(doc,'열기','folder-open',()=>host.command('open')),
    smallButton(doc,'저장','save',()=>host.command('save')),picker,
    smallButton(doc,'AI 작업창','panel-right-close',()=>host.command('sidebar')),fold);
  menu.append(row);
  let normal='format',current=normal,collapsed=false;
  function sync(){
    const items:Option[]=[];
    if(root.dataset.toolboxFormat!=='hidden')items.push(['format','서식 도구']);
    if(root.dataset.toolboxBasic!=='hidden')items.push(['basic','기본 도구']);
    if(table&&!table.hidden)items.push(['table','표 도구']);
    if(!items.some(([key])=>key===current))current=items.find(([key])=>key===normal)?.[0]??items[0]?.[0]??'';
    picker.hidden=fold.hidden=!items.length;
    setOptions(picker,items.map(([key,caption])=>[key,uiLabel(caption)]),current);
    const show=!!current&&!collapsed;
    const next=show?current:'none';
    const changed=next!==root.dataset.folioTools;
    root.dataset.folioTools=next;
    fold.title=uiLabel(show?'도구 접기':'도구 펼치기');fold.textContent=show?'⌃':'⌄';
    fold.setAttribute('aria-expanded',String(show));fold.setAttribute('aria-label',fold.title);
    if(changed)doc.defaultView?.dispatchEvent(new Event('resize'));
  }
  picker.onchange=()=>{current=picker.value;if(current!=='table')normal=current;collapsed=false;sync();};
  fold.onclick=()=>{collapsed=!collapsed;sync();};
  const observer=new MutationObserver(records=>{
    // Use the editor's own persisted toolbox visibility preferences.
    if(!records.some(r=>r.target===root||table&&((r.oldValue===null)===table.hidden)))return;
    if(records.some(r=>r.target===root))collapsed=false;
    sync();
  });
  observer.observe(root,{attributes:true,attributeFilter:['data-toolbox-basic','data-toolbox-format']});
  if(table)observer.observe(table,{attributes:true,attributeFilter:['hidden'],attributeOldValue:true});
  sync();
  return ()=>{unpin();clear();observer.disconnect();row.remove();delete root.dataset.folioTools;};
}
export function mountSlideMenus(root:ShadowRoot,host:EmbeddedChrome){
  const strip=root.querySelector<HTMLElement>('.topbar');
  const menu=strip?.querySelector<HTMLElement>('.menubar');
  const original=menu?.querySelector<HTMLElement>('.top');
  const ribbon=root.querySelector<HTMLElement>('.ribbon');
  if(!strip||!menu||!original||!ribbon)return;
  const clear=mountFile(root,menu,original,host);
  const doc=strip.ownerDocument, picker=toolPicker(doc);
  const row=doc.createElement('div');row.className='folio-commands';
  const fold=doc.createElement('button');fold.type='button';fold.className='folio-quick';
  const comments=doc.createElement('button');comments.type='button';comments.className='folio-quick folio-comments';
  comments.innerHTML='<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="M1.5 2.5h13v9H8l-4.5 3v-3h-2zM4 5.5h8M4 8.5h6"/></svg>';
  const caption=doc.createElement('span');comments.append(caption);
  const dismissFile=()=>host.close();
  menu.addEventListener('scroll',dismissFile);
  row.append(picker,comments,fold);
  const right=strip.querySelector('.right');
  if(right)right.before(row);else strip.append(row);
  ribbon.classList.add('folio-ribbon');
  function sync(){
    const groups=Array.from(ribbon!.querySelectorAll<HTMLButtonElement>('.tabs button.tab[id]'));
    const current=groups.find(g=>g.classList.contains('active')||g.getAttribute('aria-selected')==='true');
    const toggle=ribbon!.querySelector<HTMLButtonElement>('.ribbon-toggle');
    const notes=ribbon!.querySelector<HTMLButtonElement>('.actions .comments');
    picker.hidden=!groups.length;
    setOptions(picker,groups.map(b=>[b.id,b.textContent?.trim()||b.title]),current?.id??'');
    fold.hidden=!toggle;
    const expanded=!!ribbon!.querySelector('#ribbon-panel');
    fold.title=toggle?.title||uiLabel(expanded?'도구 접기':'도구 펼치기');
    fold.setAttribute('aria-label',fold.title);fold.setAttribute('aria-expanded',String(expanded));
    fold.textContent=expanded?'⌃':'⌄';
    comments.hidden=!notes;
    const name=notes?.textContent?.trim()||uiLabel('댓글');
    caption.textContent=name;comments.title=name;comments.setAttribute('aria-label',name);
    comments.disabled=!!notes?.disabled;
    comments.setAttribute('aria-pressed',notes?.getAttribute('aria-pressed')??'false');
  }
  picker.onchange=()=>{
    const button=root.getElementById(picker.value);
    if(button?.closest('.tabs')&&ribbon.contains(button))button.click();
  };
  fold.onclick=()=>ribbon.querySelector<HTMLButtonElement>('.ribbon-toggle')?.click();
  comments.onclick=()=>ribbon.querySelector<HTMLButtonElement>('.actions .comments')?.click();
  // Contextual tabs, comments and locale changes can all replace the buttons.
  const observer=new MutationObserver(sync);
  observer.observe(ribbon,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','aria-selected','aria-pressed','disabled']});
  sync();
  return ()=>{menu.removeEventListener('scroll',dismissFile);clear();observer.disconnect();row.remove();ribbon.classList.remove('folio-ribbon');};
}

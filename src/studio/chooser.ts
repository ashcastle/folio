import {recipeLabel} from './recipe-labels';
import {initials,plain} from './actions';
import {ids,tools,type Tool} from './catalog';
import {recipes} from './recipes';
import {xpPicture} from '../xp-art';
import {label as uiLabel,language} from '../ui-language';
import {toolHelp} from './help';

export interface ActiveDocument {
  id:Tool;
  name:string;
  textOnly:boolean;
  copy:()=>Promise<File>;
}
type Entry={id:Tool;title:string;detail:string;command?:string};
const candidates:Entry[]=ids.flatMap(id=>{
  const tool=tools[id];
  return [{id,title:tool.title,detail:tool.tag},
    ...recipes[id].filter(r=>r.description).map(r=>({id,title:r.title,detail:tool.title,command:r.id}))];
});
export function matchingEntries(query:string){
  const terms=query.split(/\s+/).map(plain).filter(Boolean);
  if(!terms.length)return [];
  return candidates.map(item=>{
    const t=tools[item.id],title=plain(recipeLabel(item.title));
    const hits=[title,initials(title),plain(item.detail),plain(item.command??''),plain(t.engine),plain(item.title),initials(item.title),plain(uiLabel(item.detail)),...t.formats.split(' ')];
    let score=0;
    for(const word of terms){
      if(!hits.some(tag=>tag.includes(word)))return {item,score:0};
      score+=word===title?10:title.startsWith(word)?7:titlesMatch(word,hits)?6:title.includes(word)?4:1;
    }
    return {item,score};
  }).filter(r=>r.score).sort((a,b)=>b.score-a.score).map(r=>r.item);
}
function titlesMatch(word:string,values:string[]){return values[1].startsWith(word)||values[3]===word;}

export function installChooser(root:HTMLElement,open:(id:Tool,file?:File,command?:string)=>void,current:ActiveDocument|undefined,
  busy:(enabled:boolean)=>void,report:(s:string,bad?:boolean)=>void){
  const field=root.querySelector<HTMLInputElement>('#studio-search')!;
  const list=root.querySelector<HTMLDivElement>('#studio-results')!;
  const groups=root.querySelectorAll<HTMLElement>('[data-group]');
  const kinds=root.querySelectorAll<HTMLButtonElement>('[data-kind]');
  let kind='all';
  const details=root.querySelector<HTMLElement>('#studio-details');
  function describe(id:Tool){
    if(!details||details.dataset.tool===id&&details.lang===language())return;
    details.lang=language();
    const tool=toolHelp(id);
    details.dataset.tool=id;
    details.querySelector('div')!.innerHTML=xpPicture(id);
    details.querySelector('b')!.textContent=tool.title;
    details.querySelector('p')!.textContent=tool.tip;
  }
  for(const b of root.querySelectorAll<HTMLButtonElement>('[data-studio]')){
    b.onfocus=b.onpointerenter=()=>describe(b.dataset.studio as Tool);
  }
  for(const b of root.querySelectorAll<HTMLButtonElement>('.xp-fold')){
    b.onclick=()=>{
      const body=b.closest('section')!.querySelector<HTMLElement>('.xp-links')!;
      body.hidden=!body.hidden;b.setAttribute('aria-expanded',String(!body.hidden));
    };
  }
  const view=root.querySelector<HTMLButtonElement>('#studio-list');
  if(view)view.onclick=()=>{
    const list=root.dataset.view!=='list';
    root.dataset.view=list?'list':'icons';
    view.setAttribute('aria-pressed',String(list));
    view.textContent=list?'아이콘':'목록';
    view.title=list?'큰 아이콘으로 보기':'간단히 보기';
  };
  for(const button of kinds)button.onclick=()=>{
    kind=button.dataset.kind||'all';field.value='';
    kinds.forEach(b=>b.setAttribute('aria-current',String(button===b)));
    refresh();field.focus();
  };
  const currentButton=root.querySelector<HTMLButtonElement>('#studio-active-document')!;
  function setDocument(next?:ActiveDocument){
    current=next;
    currentButton.onclick=null;
    currentButton.textContent='';currentButton.removeAttribute('title');
    currentButton.hidden=!current;
    if(next){
      currentButton.textContent=language()==='en'
        ? (next.textOnly?'Open a text copy in ':'Open a copy in ')+toolHelp(next.id).title+'  ·  '+next.name
        : tools[next.id].title+'에서 '+(next.textOnly?'본문 사본 열기 (서식 제외)':'현재 사본 열기')+'  ·  '+next.name;
      currentButton.title=uiLabel(next.textOnly?'글과 표 안의 텍스트를 복사합니다. 그림과 서식은 제외합니다.':'원본과 저장 상태를 유지하며 현재 내용을 별도 탭에 복사합니다.');
      currentButton.onclick=async()=>{
        busy(true);root.inert=true;report('사본을 준비하고 있습니다…');
        try{const file=await next.copy();if(root.isConnected)open(next.id,file);}
        catch(e){report(e instanceof Error?e.message:String(e),true);}
        finally{root.inert=false;busy(false);}
      };
    }
  }
  setDocument(current);
  let selected=0,items:Entry[]=[];
  const mark=()=>{
    [...list.children].forEach((item,i)=>item.setAttribute('aria-selected',String(i===selected)));
    const row=list.children[selected];
    if(row&&items.length){
      field.setAttribute('aria-activedescendant',row.id);
      describe(items[selected].id);
      row.scrollIntoView?.({block:'nearest'});
    }else field.removeAttribute('aria-activedescendant');
  };
  function refresh(){
    const search=!!field.value.trim();
    groups.forEach(el=>{el.hidden=search||(kind!=='all'&&el.dataset.group!==kind);});
    currentButton.hidden=search||!current||kind==='art';
    list.hidden=!search;list.replaceChildren();
    field.setAttribute('aria-expanded',String(search));
    selected=0;
    items=search?matchingEntries(field.value).filter(item=>kind==='all'||root.querySelector('[data-group="'+kind+'"] [data-studio="'+item.id+'"]')):[];
    items.forEach(({id,title,detail,command},i)=>{
      const button=document.createElement('button');
      button.type='button';button.id='studio-result-'+i;button.tabIndex=-1;button.setAttribute('role','option');
      const label=document.createElement('strong'),info=document.createElement('span');
      label.textContent=recipeLabel(title);info.textContent=uiLabel(detail)+(command?' · '+uiLabel('입력값 설정'):'');
      button.innerHTML=xpPicture(id);button.append(label,info);
      button.onclick=()=>open(id,undefined,command);
      list.append(button);
    });
    if(search&&!items.length)list.textContent='일치하는 도구가 없습니다. 다른 작업 이름이나 확장자로 찾아보세요.';
    mark();
  }
  field.addEventListener('input',refresh);
  field.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'&&field.value){e.preventDefault();e.stopPropagation();field.value='';refresh();return;}
    if(!items.length)return;
    if(e.key==='Enter'){e.preventDefault();if(!e.repeat)(list.children[selected] as HTMLButtonElement).click();}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();selected=(selected+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;mark();}
  });
  return Object.assign(()=>{field.focus();field.select();},{setDocument:(next?:ActiveDocument)=>{
    if(details?.dataset.tool)describe(details.dataset.tool as Tool);
    setDocument(next);refresh();
  }});
}

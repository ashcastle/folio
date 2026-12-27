import { english } from './ui-labels';
import { notices } from './ui-messages';
import { formatShortcut } from './studio/shortcuts';

export type Language = 'ko'|'en';
const key='folio.ui.language';
let active:Language='ko';
export const language=()=>active;
const valid=(v:unknown):v is Language=>v==='en'||v==='ko';
export function preferredLanguage(browser:string,stored?:string|null):Language{
  return valid(stored)?stored:/^ko(?:-|$)/i.test(browser)?'ko':'en';
}
export function initializeLanguage(){
  let stored:string|null=null;
  try{stored=localStorage.getItem(key);}catch{/* Private browsing may deny storage. */}
  setLanguage(preferredLanguage(navigator.language,stored),false);
}
export function setLanguage(next:Language,persist=true){
  if(!valid(next))return;
  if(persist)try{localStorage.setItem(key,next);}catch{/* Use the in-memory choice. */}
  document.documentElement.lang=next;
  if(active===next)return;
  active=next;
  window.dispatchEvent(new Event('folio:language'));
}

/** Only for text owned by the UI. Never pass file names, selections or document text. */
export function label(text:string):string{
  if(active==='ko'||!/[가-힣]/.test(text))return text;
  const base=text.trim();
  const exact=english[base]??notices[base];
  if(exact)return text.replace(base,()=>exact);
  const shortcut=base.match(/^(.+?)(\s+·\s+[⌘⇧⌥⌃]|[(]?[⌘⇧⌥⌃]|[ (]+(?:Ctrl|Alt|Esc|F\d)|\s*…)(.*)$/);
  if(shortcut&&english[shortcut[1].trim()]){
    return text.replace(shortcut[1],()=>english[shortcut[1].trim()]+(shortcut[1].endsWith(' ')?' ':''));
  }
  const mnemonic=base.match(/^(.+?)\($/);
  if(mnemonic&&english[mnemonic[1]])return text.replace(mnemonic[1],()=>english[mnemonic[1]]+' ');
  if(base.startsWith('Folio\\')&&english[base.slice(6)])return 'Folio\\'+english[base.slice(6)];
  if(base.endsWith(' - Folio')&&english[base.slice(0,-8)])return english[base.slice(0,-8)]+' - Folio';
  if(base.includes(' · ')){
    // Tooltips join a tool name to a tag which can itself contain a separator.
    // Reuse the full tag shown under the icon before trying individual words.
    const [title,...rest]=base.split(' · ');
    const tag=rest.join(' · ');
    const parts=Object.hasOwn(english,tag)?[title,tag]:[title,...rest];
    return parts.map(part=>Object.hasOwn(english,part)?english[part]:part).join(' · ');
  }
  return text;
}

/** Translate an app diagnostic at display time. A filename or error detail
 * can itself contain Korean labels, menu separators and substitution tokens.
 * Never split those fields or feed them back through the control translator. */
export function notice(text:string):string{
  if(active!=='en'||!/[가-힣]/.test(text))return text;
  const literal=(s:string)=>Object.hasOwn(notices,s)?notices[s]:Object.hasOwn(english,s)?english[s]:s;
  if(Object.hasOwn(notices,text)||Object.hasOwn(english,text))return literal(text);
  let m=text.match(/^파일 내용이 (\.[a-z0-9]{1,16}) 형식과 일치하지 않습니다\.$/i);
  if(m)return 'The file contents don’t match the '+m[1]+' format.';
  m=text.match(/^현재 문서는 (\.[a-z0-9]{1,16}) 확장자로 저장해 주세요\.$/i);
  if(m)return 'Save this document with the '+m[1]+' extension.';
  m=text.match(/^같은 이름의 문서가 있습니다\. 파일 이름에 (\.[a-z0-9]{1,16})를 포함해 다시 저장해 주세요\.$/i);
  if(m)return 'A document with that name already exists. Include '+m[1]+' in the filename and save again.';
  m=text.match(/^시트를 찾을 수 없습니다: (.+)$/s);
  if(m)return 'Sheet “'+m[1]+'” was not found.';
  m=text.match(/^(\d+)번째 문서 작업: (.+)$/s);
  if(m)return 'Document action '+m[1]+' failed. '+literal(m[2]);
  m=text.match(/^Excel XML을 읽을 수 없습니다\. \(([^)]+)\)\s*(.*)$/s);
  if(m)return 'Couldn’t read Excel XML ('+m[1]+').'+(m[2]?' '+m[2]:'');
  m=text.match(/^(.+): (XML이 너무 큽니다\.|외부 엔터티가 포함된 XML은 열 수 없습니다\.|XML 형식이 올바르지 않습니다\.)$/s);
  if(m)return m[1]+(m[2].startsWith('외부')?' contains external XML entities and can’t be opened.':
    m[2].includes('너무')?' exceeds the XML size limit.':' contains invalid XML.');
  m=text.match(/^ODS 압축 데이터가 손상되었습니다\.\s*(.*)$/s);
  if(m)return 'The ODS archive is damaged.'+(m[1]?' '+m[1]:'');
  m=text.match(/^PDF 글꼴이 “(.+)” \((U\+[0-9A-F]+)\) 문자를 지원하지 않습니다\. 다른 문자로 바꿔 주세요\.$/s);
  if(m)return 'The PDF font can’t display “'+m[1]+'” ('+m[2]+'). Choose another character.';
  m=text.match(/^(OpenRouter|AI 서버) 요청 실패 \((\d{3})\)\. 키·모델·잔액을 확인하세요\.$/);
  if(m)return (m[1]==='OpenRouter'?m[1]:'AI server')+' request failed ('+m[2]+'). Check the API key, model and account balance.';
  m=text.match(/^클립보드 작업을 완료하지 못했습니다\. 셀을 선택한 뒤 Cmd\/Ctrl\+([XCV])도 사용할 수 있습니다\.\s*(.*)$/s);
  if(m)return 'Couldn’t use the clipboard. Select a cell and press '+formatShortcut('Mod+'+m[1])+'.'+(m[2]?' '+m[2]:'');
  m=text.match(/^메모는 1~(\d+)자의 텍스트로 입력하세요\.$/);
  if(m)return 'Enter 1 to '+m[1]+' characters for the comment.';
  return text;
}


const attributes=['aria-label','title','placeholder','alt'];
// Restrict observation to controls chosen by their owner. User data is
// excluded even inside chrome (e.g. recent file names and the formula bar).
const untouched='svg,script,style,iframe,canvas,pre,code,bdi,[contenteditable],[data-user-content],'+
  '#startup-recent-list,#startup-drafts,#window-title:not(#officer-startup *),#studio-tabs,#studio-title-text,'+
  '#word-count,#page-caption,#status-message,#save-state,#studio-status,#studio-filename,#studio-close-title,#studio-warning,'+
  '#ai-messages,#ai-history,#ai-response,.ai-message,#ai-provider-label,#ai-attachments,#ai-profile,#ai-model-options,'+
  '#ai-document-summary,#ai-disclosure,#ai-changes,#ai-progress,#ai-change-detail,#ai-total-preview,'+
  '.ai-chat-toolbar option,.ai-chat-search [role=region] button,.ai-agent-runs>div,.ai-memory-list p,'+
  '.ProseMirror,.cm-editor,#editor,.md-preview,.md-source,.pdf-scroll,#pptx-host,#hwp-host,#spreadsheet-host';
// Format only explicit key chords in application controls. Leave arrow buttons,
// dual-platform help ("⌘/Ctrl") and all excluded document subtrees alone.
function shortcutHints(text:string){
  const platform=globalThis.navigator?.platform;
  if(!platform||/Mac|iPhone|iPad/i.test(platform)||!text.includes('⌘'))return text;
  return text.replace(/[⌃⌥⇧]*⌘[⌃⌥⇧]*(?!\/Ctrl)(?:Enter|Backspace|Tab|[A-Z0-9+?,.=\-])/g,
    chord=>formatShortcut(chord,false));
}

const originals=new WeakMap<Node,Map<string,[string,string]>>();
function translate(node:Node,field:string,value:string,apply:(s:string)=>void){
  const saved=originals.get(node);
  const last=saved?.get(field);
  const source=last&&value===last[1]?last[0]:value;
  const result=shortcutHints(label(source));
  if(result===value)return;
  if(result!==source){
    const map=saved??new Map();
    map.set(field,[source,result]); originals.set(node,map);
  }else saved?.delete(field);
  apply(result);
}
function paintNode(node:Node){
  if(node.nodeType===Node.TEXT_NODE){
    if(node.parentElement?.matches('option:not([value]),textarea'))return;
    translate(node,'text',node.nodeValue||'',value=>{node.nodeValue=value;});
  }else if(node instanceof HTMLElement){
    for(const attribute of attributes){
      const value=node.getAttribute(attribute);
      if(value)translate(node,attribute,value,next=>node.setAttribute(attribute,next));
    }
  }
}
export function localizeControls(root:Node){
  const element=root instanceof Element?root:root.parentElement;
  if(element?.closest(untouched))return;
  paintNode(root);
  const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT,{
    acceptNode(n){return n instanceof Element&&n.matches(untouched)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;}
  });
  while(walk.nextNode())paintNode(walk.currentNode);
}
/** Translate the names on editor containers without visiting document content. */
export function bindRegionNames(...regions:HTMLElement[]){
  const apply=()=>regions.forEach(region=>{
    const name=region.getAttribute('aria-label');
    if(name)translate(region,'aria-label',name,value=>region.setAttribute('aria-label',value));
  });
  apply();
  window.addEventListener('folio:language',apply);
  return ()=>window.removeEventListener('folio:language',apply);
}
export function bindControls(...elements:(Element|null)[]){
  const roots=elements.filter((e):e is Element=>!!e);
  const observer=new MutationObserver(changes=>{
    for(const change of changes){
      if(change.type==='childList'){
        for(const added of change.addedNodes)localizeControls(added);
      }else if(change.type==='characterData')localizeControls(change.target);
      else if(change.target instanceof HTMLElement&&!change.target.closest(untouched))paintNode(change.target);
    }
  });
  function apply(){
    observer.disconnect();
    for(const root of roots){
      localizeControls(root);
      if(active==='en')observer.observe(root,{subtree:true,characterData:true,childList:true,attributes:true,attributeFilter:attributes});
    }
  }
  apply();
  window.addEventListener('folio:language',apply);
  return ()=>{observer.disconnect();window.removeEventListener('folio:language',apply);};
}

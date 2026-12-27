import {disabledReason} from './feedback';
import {recipeLabel} from './recipe-labels';
import {label,language} from '../ui-language';
import {commandShortcut} from './shortcuts';
import {commandGroup} from './command-groups';
import type {Command,Step,Params} from './bridge';
import type {Tool} from './catalog';
import {recipes,validateFields,type Recipe,type Field,type Values} from './recipes';

const upper='ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
export const plain=(s:string)=>s.normalize('NFC').toLocaleLowerCase().replace(/[\s._·/…()\-]/g,'');
export const initials=(s:string)=>plain(s).replace(/[가-힣]/g,c=>upper[Math.floor((c.charCodeAt(0)-44032)/588)]);
export interface Action {
  id:string;title:string;group:string;tags:string;enabled:boolean;reason?:string;
  recipe?:Recipe;cmd?:Command;sequence?:Macro;shortcut?:string;
}
export interface Macro {id:string; title:string; steps:Step[]}
export interface Personal {favorites:string[]; recent:string[]; sequences:Macro[]}
const index=(...values:string[])=>values.map(plain).join(' ')+' '+initials(values[0]);
export function buildActions(id:Tool,rows:Command[],words:Record<string,string>,personal:Personal):Action[]{
  const all:Action[]=[];
  const byId=new Map(rows.map(row=>[row.id,row]));
  const promoted=new Set<string>();
  for(const r of recipes[id]){
    const cmd=r.anchor?byId.get(r.anchor):undefined;
    if(r.anchor&&(!cmd||cmd.restricted))continue;
    if(cmd&&r.id===cmd.id)promoted.add(cmd.id);
    const enabled=!cmd||!!(cmd.enabled||cmd.menuEnabled);
    const shortcut=cmd&&r.id===cmd.id?commandShortcut(cmd):'';
    all.push({id:r.id,title:recipeLabel(r.title),shortcut,group:cmd?commandGroup(id,cmd):'작업 순서',recipe:r,cmd,enabled,
      reason:enabled?undefined:disabledReason(cmd?.id??r.id,cmd?.reason),tags:index(recipeLabel(r.title),r.title,initials(r.title),r.id,cmd?.label??'',r.description??'',...(cmd?.aliases??[]),cmd?commandGroup(id,cmd):'',shortcut,shortcut?cmd?.shortcut??'':'')});
  }
  for(const c of rows){
    if(promoted.has(c.id))continue;
    // Upstream launcher, community and update links cannot be opened inside
    // a sandboxed document. Licenses and project links live under Help.
    if(c.restricted&&(/\b(?:[a-z]*craft|discord)\b/i.test(c.label)||/^(?:help|app)\.(?:website|github|app[_-]?page|artcraft|discord|update|about)/i.test(c.id)))continue;
    const localized=words[c.id]||c.local||c.label;
    const english=id==='texture'&&c.id==='material.link.cook'?'Recalculate procedural material':label(c.label||localized);
    const title=id==='texture'&&c.id==='ui.mode.bake'
      ?language()==='en'?'Open Bake Mode':'베이크 모드 열기'
      :language()==='en'?english:localized;
    const category=commandGroup(id,c);
    const shortcut=commandShortcut(c);
    all.push({id:c.id,title,shortcut,group:category,cmd:c,enabled:!c.restricted&&(!!c.enabled||!!c.menuEnabled),
      reason:c.restricted||disabledReason(c.id,c.reason),
      tags:index(title,c.id,c.label,localized,initials(localized),category,label(category),...c.menu,...c.aliases,shortcut,shortcut?c.shortcut??'':'')});
  }
  for(const s of personal.sequences){
    const ok=s.steps.every(x=>['officer.drawing','officer.sequence','officer.mesh','officer.story','officer.rise'].includes(x.id)||byId.has(x.id)&&!byId.get(x.id)?.restricted);
    all.push({id:s.id,title:s.title,sequence:s,group:'내 작업 순서',enabled:ok,reason:ok?'':'명령 구성이 바뀌었습니다.',tags:index(s.title,...s.steps.map(x=>x.id))});
  }
  return all;
}
// The quick list is a starting point for global searches. Scopes the user
// selects explicitly also constrain numerical shortcuts and Enter.
export function inSearchScope(action:Action,tab:string,favorites:Set<string>){
  if(tab==='favorites')return favorites.has(action.id);
  if(tab==='recorded')return !!action.sequence;
  return !tab.startsWith('group-')||action.group===tab.slice(6);
}
export function filterActions(actions:Action[],query:string,personal:Personal,tab:string){
  const exact=query.normalize('NFC').trim();
  const match=exact.toLowerCase().split(/\s+/).map(plain).filter(Boolean);
  const first=match.join(''),fav=new Set(personal.favorites);
  const scored:Array<[number,Action]>=[];
  for(const a of actions){
    if(!inSearchScope(a,tab,fav))continue;
    if(!match.length&&tab==='quick'&&!a.recipe&&!a.sequence)continue;
    if(!match.every(word=>a.tags.includes(word)))continue;
    let score=0;
    if(match.length){
      // "layer.effects" reads effects. "Layer Effects" can be the title of
      // a setter. Never let an enabled or favorite setter outrank the exact ID.
      if(a.id===exact)score=1200;
      else score=plain(a.title)===first||plain(a.id)===first?900:a.tags.startsWith(first)?500:a.tags.split(' ').some(s=>s===first)?380:0;
      if(a.recipe)score+=24;
    }
    if(a.enabled)score+=50;
    if(fav.has(a.id))score+=35;
    if(a.cmd?.restricted)score-=55;
    const last=personal.recent.indexOf(a.id);
    if(last>=0)score+=20-last;
    scored.push([score,a]);
  }
  return scored.sort((a,b)=>b[0]-a[0]).map(x=>x[1]);
}
function isStep(x:unknown):x is Step{
  if(!x||typeof x!=='object')return false;
  const s=x as Step;
  return typeof s.id==='string'&&/^[a-zA-Z0-9_.:-]{1,150}$/.test(s.id)&&!!s.params&&!Array.isArray(s.params)
    &&typeof s.params==='object'&&(s.menu===undefined||typeof s.menu==='boolean');
}
export function personalSettings(data:unknown):Personal{
  const obj=data as Partial<Personal>|null;
  const list=(v:unknown,n:number):string[]=>Array.isArray(v)?[...new Set(v.filter(x=>typeof x==='string'&&x.length<=150))].slice(0,n):[];
  const sequences=Array.isArray(obj?.sequences)?obj.sequences.filter(s=>s&&typeof s.id==='string'&&/^my-[\w-]{1,65}$/.test(s.id)
    &&typeof s.title==='string'&&s.title.trim().length>0&&s.title.length<=65&&Array.isArray(s.steps)&&s.steps.length>0&&s.steps.length<=32&&s.steps.every(isStep)).slice(0,48):[];
  return {favorites:list(obj?.favorites,28),recent:list(obj?.recent,12),sequences};
}
export function settingsFor(tool:Tool):Personal{
  try{
    const raw=localStorage.getItem('officer.studio.actions.'+tool);
    if(raw&&raw.length<512*1024)return personalSettings(JSON.parse(raw));
  }catch{/* Optional local preference storage. */}
  return personalSettings(null);
}
export function savePersonal(tool:Tool,p:Personal){
  const value=JSON.stringify(p);
  if(value.length>500*1024)throw Error('저장된 작업 순서가 너무 큽니다. 사용하지 않는 항목을 정리하세요.');
  localStorage.setItem('officer.studio.actions.'+tool,value);
}
export function stepsFor(a:Action,values:Values,mode:'form'|'menu'|'json'='form',raw='{}'):Step[]{
  if(!a.enabled)throw Error(a.reason||'현재 상태에서는 실행할 수 없습니다.');
  if(a.sequence)return a.sequence.steps;
  if(mode==='menu'&&a.cmd?.inMenu&&a.cmd.menuEnabled)return [{id:a.cmd.id,params:{},menu:true}];
  if(a.recipe&&mode==='form')return a.recipe.steps(validateFields(a.recipe.fields,values));
  if(!a.cmd||a.cmd.restricted)throw Error('실행할 명령을 선택하세요.');
  let params:Params={};
  if(mode==='json'){
    try{params=JSON.parse(raw);}catch{throw Error('입력한 JSON 문법을 확인하세요.');}
    if(!params||typeof params!=='object'||Array.isArray(params)||raw.length>65536)throw Error('입력값은 JSON 객체여야 합니다.');
  }
  return [{id:a.cmd.id,params,menu:!!a.cmd.menuOnly}];
}
// A typed sequence of values after the command name avoids moving focus
// through individual fields. Only fill forms whose arity and types match.
export function shorthand(query:string,actions:Action[]){
  const [name,...args]=query.normalize('NFC').trim().split(/\s+/);
  if(!name||!args.length||!args.every(v=>/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)))return;
  const matches=actions.filter(a=>{
    const fields=a.recipe?.fields;
    return !!fields&&fields.length===args.length&&fields.every(f=>typeof f.value==='number')&&
      (plain(a.title).includes(plain(name))||plain(a.id)===plain(name)||a.cmd?.aliases.some(alias=>plain(alias)===plain(name)));
  });
  const command=matches.length===1?matches[0]:matches.find(a=>plain(a.id)===plain(name));
  if(command?.recipe)return {command,values:Object.fromEntries(command.recipe.fields.map((f,i)=>[f.key,Number(args[i])])) as Values};
}
export function describeField(field:Field){
  return recipeLabel(field.title)+(field.unit?' ('+recipeLabel(field.unit)+')':'');
}

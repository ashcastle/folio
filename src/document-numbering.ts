import {Extension,type JSONContent} from '@tiptap/core';
import {Plugin,PluginKey} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import type {Node as ProseMirrorNode} from '@tiptap/pm/model';
import './document-numbering.css';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const child=(element:Element|undefined,name:string)=>Array.from(element?.children??[]).find(el=>el.namespaceURI===W&&el.localName===name);
const value=(element:Element|undefined,name='val')=>element?.getAttributeNS(W,name)??undefined;
const elements=(element:Element|Document|undefined,name:string)=>Array.from(element?.getElementsByTagNameNS(W,name)??[]);
export const numberingStart=(value:unknown,fallback=1)=>Number.isInteger(Number(value))&&value!==null&&value!==undefined&&value!==''?Math.max(0,Math.min(2147483647,Number(value))):fallback;
const boundedLevel=(value:unknown)=>Math.max(0,Math.min(8,Math.floor(Number(value)||0)));
const formats=new Set(['decimal','decimalZero','upperRoman','lowerRoman','upperLetter','lowerLetter','bullet','none']);
export const numberingHtmlType=(format:string)=>({upperRoman:'I',lowerRoman:'i',upperLetter:'A',lowerLetter:'a'}[format]??'1');
export const numberingFormat=(type:unknown)=>({I:'upperRoman',i:'lowerRoman',A:'upperLetter',a:'lowerLetter'}[String(type)]??'decimal');
export interface NumberingLevel {start:number;format:string;text:string;restart:number;legal:boolean;font?:string;paragraphStyle?:string}
export interface ListNumbering {id:string;level:number;depth:number;levels:(NumberingLevel|null)[]}
export interface NumberingInfo {id:string;level:number;ordered:boolean;start:number;numbering:ListNumbering}
const on=(element:Element|undefined)=>!!element&&!['0','false','off'].includes(value(element)??'');

/** Resolve a num instance once, including numbering-style links and complete level overrides. */
export function createNumberingReader(doc:XMLDocument|undefined,style:(id:string)=>Record<string,unknown>,warn:(message:string)=>void) {
  const abstracts=new Map(elements(doc,'abstractNum').map(el=>[value(el,'abstractNumId'),el]));
  const nums=new Map(elements(doc,'num').map(el=>[value(el,'numId'),el]));
  const cache=new Map<string,(NumberingLevel|null)[]>();
  function levels(id:string,seen=new Set<string>()):(NumberingLevel|null)[] {
    if(cache.has(id))return cache.get(id)!;
    if(seen.has(id)||seen.size>=16)return [];
    seen.add(id);
    const num=nums.get(id),abstract=abstracts.get(value(child(num,'abstractNumId')));
    const link=value(child(abstract,'numStyleLink'));
    const linked=link?levels(String(style(link).numberingId??''),seen):[];
    const result=Array.from({length:9},(_,level)=>{
      const override=elements(num,'lvlOverride').find(el=>value(el,'ilvl')===String(level));
      const definition=child(override,'lvl')??elements(abstract,'lvl').find(el=>value(el,'ilvl')===String(level));
      const inherited=linked[level];
      if(!definition&&!inherited)return null;
      const format=value(child(definition,'numFmt'))??inherited?.format??'decimal';
      if(!formats.has(format))warn(`번호 형식 ${format}의 원본은 보존합니다. 화면에서는 숫자로 표시합니다.`);
      if(child(definition,'lvlPicBulletId'))warn('그림 글머리표의 원본은 보존합니다. 화면에서는 문자 글머리표로 표시합니다.');
      const rawRestart=value(child(definition,'lvlRestart'));
      const restart=rawRestart!==undefined&&Number(rawRestart)>=0&&Number(rawRestart)<=level?Number(rawRestart):inherited?.restart??level;
      const fonts=child(child(definition,'rPr'),'rFonts');
      const font=value(fonts,'ascii')??value(fonts,'hAnsi')??inherited?.font;
      return {start:numberingStart(value(child(override,'startOverride')),numberingStart(value(child(definition,'start')),inherited?.start??0)),format,text:value(child(definition,'lvlText'))??inherited?.text??(format==='bullet'?'•':`%${level+1}.`),restart,legal:definition?on(child(definition,'isLgl')):inherited?.legal??false,...(font?{font}:{}),paragraphStyle:value(child(definition,'pStyle'))??inherited?.paragraphStyle};
    });
    cache.set(id,result);return result;
  }
  return (attrs:Record<string,unknown>,paragraphStyle?:string):NumberingInfo|undefined=>{
    const id=String(attrs.numberingId??'');
    if(!/^\d+$/.test(id)||id==='0'||!nums.has(id))return;
    const definitions=levels(id),bound=definitions.findIndex(def=>def?.paragraphStyle&&[paragraphStyle,attrs.numberingStyle].includes(def.paragraphStyle));
    const level=attrs.numberingLevel!==undefined?boundedLevel(attrs.numberingLevel):bound>=0?bound:0;
    const definition=definitions[level];
    if(!definition){warn('번호 목록의 단계 정의를 찾을 수 없어 본문으로 표시합니다.');return;}
    return {id,level,ordered:definition.format!=='bullet',start:definition.start,numbering:{id,level,depth:0,levels:definitions}};
  };
}

function validNumbering(raw:unknown):raw is ListNumbering {
  if(!raw||typeof raw!=='object')return false;
  const n=raw as ListNumbering;
  return typeof n.id==='string'&&/^\d+$/.test(n.id)&&Number.isInteger(n.level)&&n.level>=0&&n.level<9&&Number.isInteger(n.depth)&&n.depth>=0&&n.depth<9&&Array.isArray(n.levels)&&n.levels.length<=9&&n.levels.every(level=>!level||Number.isInteger(level.start)&&level.start>=0&&level.start<=2147483647&&typeof level.format==='string'&&level.format.length<100&&typeof level.text==='string'&&level.text.length<=2048&&Number.isInteger(level.restart)&&level.restart>=0&&level.restart<9);
}

export function formatListNumber(value:number,format:string):string {
  if(format==='none')return '';
  if(format==='decimalZero')return String(value).padStart(2,'0');
  if((format==='upperLetter'||format==='lowerLetter')&&value>0){
    let result='';for(let n=value;n>0;n=Math.floor((n-1)/26))result=String.fromCharCode(65+(n-1)%26)+result;
    return format==='lowerLetter'?result.toLowerCase():result;
  }
  if((format==='upperRoman'||format==='lowerRoman')&&value>0&&value<4000){
    let result='',remaining=value;
    for(const [amount,symbol]of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]as const)while(remaining>=amount){result+=symbol;remaining-=amount;}
    return format==='lowerRoman'?result.toLowerCase():result;
  }
  return String(value);
}

export interface NumberedItem {label:string;value:number;font?:string;fontSize?:string}
/** Pure walk shared by import, live decorations and export. Never edits document/history. */
export function documentNumbering(content:JSONContent) {
  const lists=new Map<JSONContent,ListNumbering>(),items:(NumberedItem|null)[]=[],starts=new Map<JSONContent,number>();
  const counters=new Map<string,(number|undefined)[]>();
  function walk(node:JSONContent,depth=0,parent?:ListNumbering) {
    if(node.type==='orderedList'||node.type==='bulletList'){
      let numbering:ListNumbering|undefined;
      const raw=node.attrs?.numbering;
      if(validNumbering(raw))numbering={...raw,level:boundedLevel(raw.level+depth-raw.depth)};
      else if(parent&&parent.level<8)numbering={...parent,level:parent.level+1,depth};
      const definition=numbering?.levels[numbering.level];
      if(!definition||(definition.format==='bullet')!==(node.type==='bulletList'))numbering=undefined;
      let values:(number|undefined)[]=[];
      if(numbering){
        lists.set(node,numbering);
        const key=numbering.id+JSON.stringify(numbering.levels);values=counters.get(key)??[];counters.set(key,values);
      }
      for(const item of node.content??[]){
        if(item.type!=='listItem'){walk(item,depth+1,numbering);continue;}
        let mark:NumberedItem|null=null;
        if(numbering){
          const {level,levels}=numbering,definition=levels[level]!;
          values[level]=values[level]===undefined?definition.start:values[level]!+1;
          // A higher level resets dependent levels; lvlRestart=0 never restarts.
          for(let next=level+1;next<levels.length;next++)if(levels[next]?.restart===level+1)values[next]=undefined;
          const label=definition.format==='none'?'':definition.format==='bullet'?definition.text:definition.text.replace(/%([1-9])/g,(_,part)=>{
            const index=Number(part)-1;if(index>level)return '';
            const target=levels[index];return formatListNumber(values[index]??target?.start??0,definition.legal?'decimal':target?.format??'decimal');
          });
          const paragraph=item.content?.[0],firstText=paragraph?.content?.find(part=>part.type==='text'),style=firstText?.marks?.find(mark=>mark.type==='textStyle')?.attrs;
          mark={label,value:values[level]!,font:definition.font??style?.fontFamily,fontSize:style?.fontSize};
          if(!starts.has(node))starts.set(node,mark.value);
        }
        items.push(mark);for(const part of item.content??[])walk(part,depth+1,numbering);
      }
    }else for(const part of node.content??[])walk(part,depth,parent);
  }
  walk(content);return {lists,items,starts};
}

function decorations(doc:ProseMirrorNode) {
  const {items}=documentNumbering(doc.toJSON()),result:Decoration[]=[];let index=0;
  doc.descendants((node,pos)=>{
    if(node.type.name!=='listItem')return;
    const item=items[index++];if(!item)return;
    result.push(Decoration.node(pos,pos+node.nodeSize,{'data-officer-number':item.label}));
    if(node.firstChild?.type.name!=='paragraph')return;
    result.push(Decoration.node(pos+1,pos+1+node.firstChild.nodeSize,{class:'officer-numbered-paragraph'}));
    result.push(Decoration.widget(pos+2,view=>{
      const marker=view.dom.ownerDocument.createElement('span');marker.className='officer-number-marker';marker.textContent=item.label;marker.contentEditable='false';marker.setAttribute('aria-hidden','true');
      if(item.font&&/^[\p{L}\p{N} _.,-]{1,100}$/u.test(item.font))marker.style.fontFamily=item.font;
      if(item.fontSize&&/^\d+(?:\.\d+)?(?:pt|px)$/.test(item.fontSize))marker.style.fontSize=item.fontSize;
      return marker;
    },{side:-1,ignoreSelection:true,key:`number-${pos}-${item.label}-${item.font}-${item.fontSize}`}));
  });
  return DecorationSet.create(doc,result);
}
const key=new PluginKey<DecorationSet>('documentNumbering');
export const DocumentNumbering=Extension.create({
  name:'documentNumbering',
  addGlobalAttributes:()=>[{types:['orderedList','bulletList'],attributes:{numbering:{default:null,rendered:false}}}],
  addProseMirrorPlugins:()=>[new Plugin({key,state:{init:(_,state)=>decorations(state.doc),apply:(tr,previous)=>tr.docChanged?decorations(tr.doc):previous},props:{decorations:state=>key.getState(state)}})],
});

import type {Tool} from './catalog';
import {language} from '../ui-language';

/** The engine owns tool availability. Folio owns the only menu strip. */
export interface Ribbon {
  tabs:string[];active:string;collapsed:boolean;backstage:boolean;status:boolean;standardViews?:boolean;fullModel?:boolean;
}
export function ribbonState(value:unknown):Ribbon|undefined {
  if(!value||typeof value!=='object')return;
  const {tabs,active,collapsed,backstage,status,standardViews,fullModel}=value as Ribbon;
  if(!Array.isArray(tabs)||tabs.length>160||typeof active!=='string'||typeof collapsed!=='boolean')return;
  const valid=(key:unknown):key is string=>typeof key==='string'&&key.length>0&&key.length<=180&&key===key.trim()&&
    !/^@|^(?:file|파일)(?:\s*\(&?f\))?$|[\u0000-\u001f\u007f]/i.test(key);
  const ids=[...new Set(tabs.filter(valid))];
  if(!ids.length||!valid(active))return;
  return {tabs:ids,active,collapsed,backstage:!!backstage,status:!!status,...(standardViews===true?{standardViews:true}:{}),
    ...(fullModel===true&&ids.includes('MODEL')?{fullModel:true}:{})};
}
export function hasBand(r?:Ribbon){return !!r&&!r.collapsed&&!r.backstage;}
const labels:Record<string,string>={
  Home:'서식',Insert:'삽입',Draw:'그리기','Page Layout':'쪽 설정',Formulas:'수식',Data:'데이터',Review:'검토',
  View:'보기',Automate:'자동화','Table Design':'표 디자인','Chart Design':'차트 디자인','Header & Footer':'머리글·바닥글',
  Design:'디자인',Layout:'레이아웃',References:'참조',Citations:'인용',Mailings:'편지',Developer:'개발 도구',
  Help:'도움말','Table Layout':'표 레이아웃','Picture Format':'그림 서식','Shape Format':'도형 서식',
  Equation:'수식',Outlining:'개요','SmartArt Design':'다이어그램',Transitions:'전환',Animations:'애니메이션',
  'Slide Show':'슬라이드 쇼',Record:'녹화','Handout Master':'유인물 마스터','Notes Master':'노트 마스터',
  'Slide Master':'슬라이드 마스터',Playback:'재생',
  ANNOTATE:'주석',FORM:'자유형','ASSEMBLE MODE':'조립 모드',
  'DRAWING LAYOUT':'도면 배치','DRAWING ANNOTATE':'도면 주석','DRAWING PARTS':'부품 및 표','DRAWING REVIEW':'도면 검토',
  'RENDER APPEARANCE':'표현','RENDER SCENE':'장면','RENDER CAMERA':'카메라',
  MODEL:'모델',SURFACE:'서피스',ASSEMBLE:'조립',INSERT:'삽입',INSPECT:'검사',MANAGE:'관리',VIEW:'보기',
  SKETCH:'스케치','SHEET METAL':'판금',WELDMENTS:'용접 구조물',WELDMENT:'용접 구조물',RENDER:'렌더링',
};
export function ribbonLabel(tab:string){
  if(!Object.hasOwn(labels,tab))return tab;
  return language()==='ko'?labels[tab]:tab===tab.toUpperCase()?tab[0]+tab.slice(1).toLowerCase():tab;
}
const prominent:Partial<Record<Tool,string[]>>={
  grid:['Insert','Home','Formulas','Data','Review','Draw','Page Layout','Automate'],
  deck:['Insert','Home','Design','Transitions','Animations','Slide Show','Draw','Record','Review'],
  word:['Insert','Home','Layout','Review','Design','Draw','References','Mailings','Citations','Developer'],
  solid:['MODEL','SURFACE','ASSEMBLE','INSERT','INSPECT','MANAGE','SHEET METAL','WELDMENTS'],
};
export function groupLayout(tool:Tool,ribbon:Ribbon,width:number){
  const base=prominent[tool]||[];
  const direct=ribbon.tabs.filter(tab=>!['View','Help','VIEW'].includes(tab));
  const priority=(id:string)=>base.includes(id)?base.indexOf(id)+1:0;
  const normal=direct.slice().sort((a,b)=>priority(a)-priority(b));
  const room=width>=1240?9:width>=1040?6:width>=868?4:width>=710?2:0;
  const visible=normal.slice(0,room);
  if(room&&direct.includes(ribbon.active)&&!visible.includes(ribbon.active))visible[room-1]=ribbon.active;
  return {
    direct:direct.filter(tab=>visible.includes(tab)),
    rest:direct.filter(tab=>!visible.includes(tab)),
    view:ribbon.tabs.find(tab=>tab==='View'||tab==='VIEW'),
    help:ribbon.tabs.includes('Help'),
  };
}

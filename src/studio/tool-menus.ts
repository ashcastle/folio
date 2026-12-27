import type {Action} from './actions';
import type {Tool} from './catalog';

// One Folio menubar, with stable access keys and a document-specific middle.
// Prefixes refer to the existing local command catalog. Titles and enabled
// state always come from the current document, never the previous tab.
type Category=[label:string,accessKey:string,prefixes:string];
const extra:Partial<Record<Tool,Category[]>>={
  cad:[['그리기','D','draw drawing sketch line circle polyline arc rectangle hatch text'],['수정','M','modify move rotate scale offset erase mirror trim fillet chamfer array copy'],['치수','I','dimension dim dimstyle measure'],['도면층','L','layer layers']],
  photo:[['이미지','I','image color channel'],['레이어','L','layer mask path type'],['선택','S','select selection'],['필터','R','filter']],
  vector:[['개체','O','object path arrange transform align'],['문자','Y','type text'],['선택','S','select selection'],['효과','C','effect filter appearance']],
  fig:[['개체','O','object node component frame group boolean'],['문자','Y','text type'],['정렬','A','arrange align layout'],['벡터','R','vector path']],
  design:[['레이아웃','L','layout page spread guide'],['개체','O','object path transform'],['문자','Y','type text style'],['표','B','table']],
  ani:[['수정','M','modify element arrange draw paint'],['타임라인','L','timeline keyframe frame layer'],['제어','C','control playback play']],
  sound:[['트랙','R','track session'],['클립','C','clip event'],['재생','P','transport playback mix']],
  film:[['클립','C','clip trim multicam'],['시퀀스','S','sequence timeline playhead markers'],['그래픽','G','graphics captions text']],
  effect:[['컴포지션','C','comp composition renderQueue'],['레이어','L','layer keys keyframe track'],['효과','R','effect animation']],
  texture:[['레이어','L','layer mask'],['효과','C','effect bake'],['페인팅','P','tool brush paint textureSet']],
  material:[['그래프','G','graph node folder']],
  light:[['사진','P','photo develop crop mask preset tool'],['패널','L','panel section']],
  pdf:[['쪽','P','page measure'],['주석','C','comment redact annotation'],['양식','O','form sign']],
};
export const menuCategories=(id?:Tool)=>id?extra[id]??[]:[];
export const hasAdditionalMenus=(id?:Tool)=>!!id&&!!extra[id];
export function matchingActions(tool:Tool,key:string,source:Action[]){
  const group=menuCategories(tool).find(row=>row[1]===key)??(
    key==='E'?['편집','E','edit']:key==='V'?['보기','V','view viewport camera']:undefined);
  if(!group)return [];
  const filter=new Set(group[2].toLowerCase().split(' '));
  const seen=new Set<string>();
  return source.filter(a=>{
    if(!a.cmd||a.cmd.restricted||!a.title||/^(?:file|document)\.new$/i.test(a.cmd.id))return false;
    // CAD exposes U and REDO, while other engines use edit.undo/edit.redo.
    // These all route through Folio's existing history actions.
    if([a.cmd.id,a.id].some(k=>/^(?:edit\.)?(?:undo|redo)$/i.test(k)||tool==='cad'&&/^u$/i.test(k)))return false;
    if(/^(?:실행\s*취소|다시\s*실행|undo|redo)$/i.test(a.title.trim()))return false;
    if(/(?:\b\w*craft\b|discord|github)/i.test(a.title))return false;
    const category=a.cmd.id.split('.')[0].toLowerCase();
    if(!filter.has(category)&&!filter.has(a.cmd.menu[0]?.toLowerCase())&&a.group!==group[0])return false;
    if(seen.has(a.id))return false;
    seen.add(a.id);return true;
  });
}

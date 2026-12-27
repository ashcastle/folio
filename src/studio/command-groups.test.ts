import {expect,it} from 'vitest';
import {buildActions,filterActions} from './actions';
import type {Tool} from './catalog';

const prefs={favorites:[],sequences:[],recent:[]};
const cases:[Tool,string,string[],string][]=[
  ['grid','sheet.moveColumns',[],'시트'],
  ['grid','sheet.read',['Sheet'],'시트'],
  ['solid','sheet.rules',[],'판금'],
  ['grid','formulas.autoSum',['Formulas','Function Library'],'수식'],
  ['word','table.viewGridlines',['Table Layout','Table'],'표 레이아웃'],
  ['word','view.commentsPane',['Review','Comments'],'검토'],
  ['word','view.commentsPane',['검토'.normalize('NFD')],'검토'],
  ['light','photo.copyMetadata',['Photo','Metadata'],'사진'],
  ['light','print.get',[''],'인쇄'],
  ['deck','shape.resize',['Shape Format','Size'],'도형 서식'],
  ['material','graph.templates',[],'그래프'],
  ['texture','shader.undo',[],'셰이더'],
  ['texture','shader.redo',[],'셰이더'],
  ['fig','board.sticky',[],'보드'],
  ['cad','dimstyle.saveas',[],'치수 스타일'],
  ['photo','file.new',['constructor'],'파일'],
];
it.each(cases)('%s의 %s를 한글로 분류하고 필터에서도 찾는다',(tool,id,menu,title)=>{
  const rows=buildActions(tool,[{id,menu,label:'Command',shortcut:'',enabled:true,aliases:[],params:'{}'}],{[id]:'예제'},prefs);
  const entry=rows.find(a=>a.id===id);
  expect(entry?.group).toBe(title);
  expect(filterActions(rows,title.normalize('NFD'),prefs,'group-'+title)).toContain(entry);
  if(tool==='grid')expect(filterActions(rows,'판금',prefs,'all')).not.toContain(entry);
});


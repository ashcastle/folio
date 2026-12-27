import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderFormattingToolbar } from './formatting-toolbar';
import { openDrawingDialog } from './drawing-dialog';
import { anchorAt, blankPicture, sheetSizes, type Drawing, type Sources } from './drawing-model';
import { chartFromRange } from './drawing-data';

afterEach(()=>{
  document.documentElement.lang='ko';
  document.body.replaceChildren();
});
it.each(['ko','en'])('shows matching %s formatting tooltips and accessible names without translating fonts or commands',lang=>{
  document.documentElement.lang=lang;
  const toolbar=document.createElement('div');
  renderFormattingToolbar(toolbar);
  expect(toolbar.getAttribute('aria-label')).toBe(lang==='en'?'Format':'서식');
  const controls=Array.from(toolbar.querySelectorAll<HTMLElement>('[data-format],[data-command]'));
  const names=lang==='en'
    ?['Font','Font size','Bold','Italic','Underline','Align left','Center','Align right','Wrap text','Merge cells','Percentage','Comma style','All borders','Fill color','Text color','Insert picture','Insert chart']
    :['글꼴','글자 크기','굵게','기울임','밑줄','왼쪽 정렬','가운데 정렬','오른쪽 정렬','자동 줄 바꿈','셀 병합','백분율','쉼표 스타일','모든 테두리','채우기 색','글자 색','그림 삽입','차트 삽입'];
  expect(controls.map(el=>el.getAttribute('aria-label'))).toEqual(names);
  expect(controls.map(el=>el.closest<HTMLElement>('[title]')?.title)).toEqual(names);
  expect(controls.map(el=>el.dataset.command??el.dataset.format)).toEqual([
    'font-family','font-size','bold','italic','underline','left','center','right','wrap-text','cell-merge','percent','comma','borders','fill-color','font-color','sheet-picture','sheet-chart',
  ]);
  expect(Array.from(toolbar.querySelectorAll('option'),o=>[o.text,o.value])).toEqual(
    ['Arial','굴림','돋움','바탕','맑은 고딕','Tahoma','Times New Roman','Courier New'].map(name=>[name,name])
  );
});

const grid=sheetSizes({});
const sources:Sources=new Map([['sheet',{id:'sheet',name:'서식',rows:20,cols:10,hidden:()=>false,
  cell:(row,col)=>({v:[['제목','삭제'],['차트',30],['그림',42]][row]?.[col]})}]]);
const base={id:'object',sheetId:'sheet',name:'그림 삽입',description:'차트 삽입',locked:false,
  anchor:anchorAt({x:12,y:80,w:320,h:180},grid,'oneCell',0)};
function open(item:Drawing,insert=false){
  for(const method of ['showModal','close'] as const){
    if(!HTMLDialogElement.prototype[method]){
      Object.defineProperty(HTMLDialogElement.prototype,method,{
        configurable:true,value(this:HTMLDialogElement){this.open=method==='showModal';},
      });
      onTestFinished(()=>{Reflect.deleteProperty(HTMLDialogElement.prototype,method);});
    }
  }
  const apply=vi.fn();
  const close=openDrawingDialog({item,grid,edits:[],sources,insert,apply,cancel:vi.fn(),chooseRange:vi.fn()});
  const dialog=document.querySelector<HTMLDialogElement>('.od-dialog')!;
  const field=(name:string)=>dialog.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  return {dialog,field,apply,close};
}
it.each(['ko','en'])('translates %s chart controls without changing sheet, object, series or axis names',lang=>{
  document.documentElement.lang=lang;
  const chart=chartFromRange({sheetId:'sheet',address:'A1:B3',header:true,labels:true,rows:false},sources,0);
  chart.title='서식';chart.xTitle='그림';chart.yTitle='위쪽';
  const item:Drawing={...base,kind:'chart',chart},before=structuredClone(item);
  const {dialog,field,apply}=open(item);
  expect(dialog.getAttribute('aria-label')).toBe(lang==='en'?'Edit chart':'차트 편집');
  expect(field('sheet').value).toBe('sheet');
  expect(field('sheet').textContent).toBe('서식');
  expect(['name','title','xTitle','yTitle'].map(key=>field(key).value)).toEqual(['그림 삽입','서식','그림','위쪽']);
  expect(dialog.querySelector('.od-colors label')?.getAttribute('title')).toBe('삭제');
  expect(field('type').value).toBe('column');
  expect(field('type').querySelector('option[value=column]')!.textContent).toBe(lang==='en'?'Column':'세로 막대');
  expect(field('header').nextSibling!.textContent).toBe(lang==='en'?'First row headers':'첫 행은 제목');
  dialog.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}));
  expect(apply).toHaveBeenCalledWith(before);
  expect(item).toEqual(before);
});
it('keeps editable drawing properties and localizes selection instructions and validation',()=>{
  document.documentElement.lang='en';
  const pic=open({...base,kind:'picture',picture:blankPicture('data:image/png;base64,AA==')});
  expect(pic.dialog.getAttribute('aria-label')).toBe('Edit picture');
  expect(pic.field('description').value).toBe('차트 삽입');
  expect(pic.field('placement').value).toBe('oneCell');
  expect(pic.dialog.querySelector('[data-dialog-action=reset]')!.textContent).toBe('Reset picture');
  pic.close();
  const {dialog,field,close}=open({...base,kind:'chart',chart:{kind:'column',series:[],title:'',labels:false,legend:'none',at:0}},true);
  expect(dialog.getAttribute('aria-label')).toBe('Insert chart');
  expect(field('range').placeholder).toBe('e.g. A1:B5');
  expect(dialog.querySelector('output')!.textContent).toBe('Select a data range.');
  field('direction').value='rows';
  field('direction').dispatchEvent(new Event('change',{bubbles:true}));
  expect(field('header').nextSibling!.textContent).toBe('First column headers');
  expect(field('categories').nextSibling!.textContent).toBe('First row labels');
  close();
});

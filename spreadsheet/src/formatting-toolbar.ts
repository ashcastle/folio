import { icon } from '../../src/xp-icons';
import { sheetLabel, type SheetLabel } from './sheet-labels';

const hints=(name:SheetLabel)=>{
  const label=sheetLabel(name);
  return `title="${label}" aria-label="${label}"`;
};
const tool=(id:string,name:SheetLabel,art:string)=>
  `<button type="button" data-command="${id}" ${hints(name)}>${art}</button>`;
const color=(id:string,name:SheetLabel,value:string,symbol:string)=>{
  const label=sheetLabel(name);
  return `<label class="color-tool" title="${label}"><span class="${id}-symbol">${symbol}</span><input type="color" value="${value}" data-format="${id}-color" aria-label="${label}"></label>`;
};
const divider='<span class="format-divider" aria-hidden="true"></span>';
const fonts=['Arial','굴림','돋움','바탕','맑은 고딕','Tahoma','Times New Roman','Courier New'];

export function renderFormattingToolbar(bar:HTMLElement){
  bar.setAttribute('aria-label',sheetLabel('서식'));
  bar.innerHTML='<span class="toolbar-grip" aria-hidden="true"></span>'
    +`<select data-format="font-family" ${hints('글꼴')}>`+fonts.map(font=>`<option>${font}</option>`).join('')+'</select>'
    +`<input data-format="font-size" type="number" min="6" max="96" value="10" ${hints('글자 크기')}>`+divider
    +tool('bold','굵게',icon('bold'))+tool('italic','기울임',icon('italic'))+tool('underline','밑줄',icon('underline'))+divider
    +tool('left','왼쪽 정렬',icon('align-left'))+tool('center','가운데 정렬',icon('align-center'))+tool('right','오른쪽 정렬',icon('align-right'))
    +tool('wrap-text','자동 줄 바꿈',icon('wrap-text'))+tool('cell-merge','셀 병합','<span class="merge-symbol">↔</span>')+divider
    +tool('percent','백분율','<b>%</b>')+tool('comma','쉼표 스타일','<b>,</b>')+divider+tool('borders','모든 테두리',icon('table-2'))
    +color('fill','채우기 색','#ffff00','▧')+color('font','글자 색','#000000','A')+divider
    +tool('sheet-picture','그림 삽입',icon('sheet-picture'))+tool('sheet-chart','차트 삽입',icon('sheet-chart'));
}

import type { JSONContent } from '@tiptap/core';
export type DocumentTemplate = {id:string;name:string;description:string;content:JSONContent};
const paragraph=(text='',attrs:Record<string,unknown>={}):JSONContent=>({type:'paragraph',attrs,content:text?[{type:'text',text}]:[]});
const heading=(text:string,level=1):JSONContent=>({type:'heading',attrs:{level,textAlign:level===1?'center':'left'},content:[{type:'text',text}]});
const table=(rows:string[][],header=true):JSONContent=>({type:'table',attrs:{alignment:'left'},content:rows.map((row,index)=>({type:'tableRow',content:row.map(text=>({type:header&&index===0?'tableHeader':'tableCell',attrs:{colspan:1,rowspan:1,backgroundColor:header&&index===0?'#e8e8e8':null},content:[paragraph(text)]}))}))});
const document=(...content:JSONContent[]):JSONContent=>({type:'doc',content});
// Original Folio layouts. Public Naver forms were reviewed for field grouping,
// not copied or bundled. Source analysis: docs/references.md.
export const documentTemplates:DocumentTemplate[]=[
  {id:'minutes',name:'회의록',description:'회의 정보 · 안건 · 논의 · 결정 사항과 담당/기한',content:document(
    heading('회의록'),paragraph(),table([['회의명',''],['일시 / 장소',''],['작성자 / 부서',''],['참석자','']],false),
    heading('1. 안건',2),paragraph(''),heading('2. 논의 내용',2),table([['안건','논의 내용'],['',''],['','']]),
    heading('3. 결정 및 후속 작업',2),table([['결정 사항','담당자','기한'],['','',''],['','','']]),heading('4. 특이 사항',2),paragraph())},
  {id:'weekly-report',name:'주간 업무보고서',description:'금주 실적 · 차주 계획 · 문제점과 요청 사항',content:document(
    heading('주간 업무보고서'),paragraph(),table([['보고 기간',''],['작성자 / 부서','']],false),
    heading('1. 금주 진행 업무',2),table([['업무','진행 상태','산출물','비고'],['','','',''],['','','','']]),
    heading('2. 차주 계획',2),table([['예정 업무','담당자','완료 예정일','예상 문제점'],['','','',''],['','','','']]),
    heading('3. 문제점 및 요청 사항',2),paragraph())},
  {id:'project-plan',name:'프로젝트 계획서',description:'목적 · 작업 범위 · 산출물 · 일정 · 검토 사항',content:document(
    heading('프로젝트 계획서'),paragraph(),table([['프로젝트명',''],['작성일 / 작성자','']],false),
    heading('1. 배경과 목적',2),paragraph(),heading('2. 작업 범위',2),table([['구분','내용','산출물'],['','',''],['','','']]),
    heading('3. 추진 일정',2),table([['단계','작업','담당자','시작일','완료일'],['','','','',''],['','','','','']]),
    heading('4. 검토 및 의사결정 사항',2),paragraph(),heading('5. 기대 효과',2),paragraph())},
];
export function getDocumentTemplate(id:string){const template=documentTemplates.find(item=>item.id===id);if(!template)throw new Error('양식을 찾을 수 없습니다.');return {...template,content:structuredClone(template.content)};}

/** Decide before switching documents or loading the full editor. */
export function selectDocumentTemplate(): Promise<string | undefined> {
  const document = window.document;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label','양식으로 새 문서');
  dialog.innerHTML = '<div class="dialog-title">양식으로 새 문서</div><div class="dialog-content"><div class="template-list"></div><div class="dialog-actions"><button type="button">취소</button></div></div>';
  const list = dialog.querySelector('.template-list')!;
  for (const template of documentTemplates) {
    const button = document.createElement('button');
    button.type = 'button';button.className = 'template-choice';
    const title = document.createElement('strong'), description = document.createElement('span');
    title.textContent = template.name;description.textContent = template.description;
    button.append(title,description);
    button.onclick = () => dialog.close(template.id);
    list.append(button);
  }
  dialog.querySelector<HTMLButtonElement>('.dialog-actions button')!.onclick = () => dialog.close();
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {dialog.remove();resolve(dialog.returnValue || undefined);};
    dialog.showModal();
  });
}

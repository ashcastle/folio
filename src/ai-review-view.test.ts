// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Editor,type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {TableKit} from '@tiptap/extension-table';
import {TextStyleKit} from '@tiptap/extension-text-style';
import {TextAlign} from '@tiptap/extension-text-align';
import {AiReviewDecorations,clearDocxReview,diffReviewText,renderReviewList,reviewCard,showDocxReview} from './ai-review-view';
import {buildAiReview,toggleAiReview} from './ai-review-model';
import type { ToolCall } from './ai-tool-types';
import {DocumentFormat} from './extensions';
import {undoDepth} from '@tiptap/pm/history';
import type {IWorkbookData} from '@univerjs/core';
import {language,setLanguage} from './ui-language';
const p=(text:string):JSONContent=>({type:'paragraph',content:text?[{type:'text',text}]:[]});
const doc=(...content:JSONContent[]):JSONContent=>({type:'doc',content});
const table=():JSONContent=>({type:'table',content:[['상품','금액'],['상자','100원']].map(row=>({type:'tableRow',content:row.map(text=>({type:'tableCell',attrs:{colspan:1,rowspan:1},content:[p(text)]}))}))});
const tool=(name:string,args:Record<string,unknown>):ToolCall=>({name,arguments:args});
let editor:Editor;
function setup(content:JSONContent){const host=document.createElement('div');document.body.append(host);editor=new Editor({element:host,extensions:[AiReviewDecorations,StarterKit,TableKit,TextStyleKit,TextAlign.configure({types:['paragraph','heading']}),DocumentFormat],content});editor.commands.setContent(content);return editor;}
afterEach(()=>{editor?.destroy();document.body.replaceChildren();});
const preview=()=>editor.view.dom.querySelector<HTMLElement>('.ai-inline-preview')!;
const rightClick=(target:Element)=>target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));

describe('인라인 변경 표시',()=>{
  it('서로 떨어진 숫자·한글 변경을 각각 표시하고 Unicode 문자를 보존한다',()=>{
    const before='상자 300개 배송비 10,000원 😊 완료',after='상자 500개 배송비 12,000원 😊 확정';
    const parts=diffReviewText(before,after);
    expect(parts.filter(part=>part.kind==='delete').map(part=>part.text).join('')).toBe('30010,000완료');
    expect(parts.filter(part=>part.kind==='insert').map(part=>part.text).join('')).toBe('50012,000확정');
    expect(parts.filter(part=>part.kind!=='insert').map(part=>part.text).join('')).toBe(before);
    expect(parts.filter(part=>part.kind!=='delete').map(part=>part.text).join('')).toBe(after);
  });
  it('날짜·가격·소수·퍼센트는 숫자 전체를 한 단위로 비교한다',()=>{
    const before='10월 20일, 10,000원, 3.5%, 100개',after='10월 25일, 12,000원, 4.5%, 200개';
    const parts=diffReviewText(before,after);expect(parts.filter(part=>part.kind==='delete').map(part=>part.text)).toEqual(['20','10,000','3.5%','100']);expect(parts.filter(part=>part.kind==='insert').map(part=>part.text)).toEqual(['25','12,000','4.5%','200']);
    setup(doc(p(before)));const entries=buildAiReview('document',editor.getJSON(),[tool('update_paragraph',{id:'block_1',text:after})]);showDocxReview(editor,entries,new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()},'diff');expect(preview().querySelectorAll('.ai-inline-number')).toHaveLength(8);
  });
  it('서로 다른 문장은 우연히 같은 글자를 섞지 않고 문장 전체 교체로 표시한다',()=>{
    const before='예시 공급자와 예시 구매자는 신의성실의 원칙에 따라 아래와 같이 계약을 체결한다.',after='문서일자: 2026-10-13';
    expect(diffReviewText(before,after)).toEqual([{kind:'delete',text:before},{kind:'insert',text:after}]);
  });
  it('본문 원래 글꼴·정렬 안에 삭제와 추가만 보이고 JSON·HTML·undo는 변하지 않는다',()=>{
    setup(doc({...p('납품 300개, 100원'),attrs:{textAlign:'center'},content:[{type:'text',text:'납품 300개, 100원',marks:[{type:'textStyle',attrs:{fontFamily:'Batang',fontSize:'10pt'}},{type:'bold'}]}]}));
    const original=editor.getJSON(),html=editor.getHTML(),depth=undoDepth(editor.state),update=vi.fn();editor.on('update',update);
    const entries=buildAiReview('document',original,[tool('update_paragraph',{id:'block_1',text:'납품 500개, 200원'})]);
    showDocxReview(editor,entries,new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()},'diff');
    expect(preview().tagName).toBe('P');expect(preview().style.textAlign).toBe('center');expect(preview().querySelector('strong')).not.toBeNull();expect(preview().querySelector('[style*="Batang"]')).not.toBeNull();
    expect([...preview().querySelectorAll('del')].map(node=>node.textContent)).toEqual(['300','100']);
    expect([...preview().querySelectorAll('ins')].map(node=>node.textContent)).toEqual(['500','200']);
    expect(editor.view.dom.querySelector('.ai-review-card')).toBeNull();expect(editor.getJSON()).toEqual(original);expect(editor.getHTML()).toBe(html);expect(undoDepth(editor.state)).toBe(depth);expect(update).not.toHaveBeenCalled();
    clearDocxReview(editor);expect(editor.view.dom.querySelector('.ai-inline-preview')).toBeNull();expect(editor.getHTML()).toBe(html);
  });
  it('같은 문단의 연속 변경은 원본→최종 내용만 보이고 우클릭으로 모두 제외·복원한다',()=>{
    setup(doc(p('기존 내용')));const original=editor.getJSON(),entries=buildAiReview('document',original,[tool('update_paragraph',{id:'block_1',text:'중간 내용'}),tool('update_paragraph',{id:'block_1',text:'최종 내용'})]);let selected=new Set([0,1]);
    const handlers={focus:vi.fn(),toggle:vi.fn((index:number,checked:boolean)=>{selected=toggleAiReview(entries,selected,index,checked);showDocxReview(editor,entries,selected,index,handlers);})};
    showDocxReview(editor,entries,selected,1,handlers);expect(preview().textContent).not.toContain('중간');expect(preview().textContent).toContain('최종');
    expect(rightClick(preview().querySelector('.ai-inline-insert')!)).toBe(false);expect(selected.size).toBe(0);expect(preview().querySelector('.ai-inline-insert')).toBeNull();expect(preview().textContent).toContain('기존 내용');
    rightClick(preview());expect(selected).toEqual(new Set([0,1]));expect(preview().textContent).toContain('최종');expect(editor.getJSON()).toEqual(original);
  });
  it('같은 표의 독립 셀은 거절한 값을 끼워 넣지 않고 원래 행·열 안에서 비교한다',()=>{
    setup(doc(table()));const original=editor.getJSON(),entries=buildAiReview('document',original,[tool('set_table_cell',{id:'block_1',row:2,column:1,text:'봉투'}),tool('set_table_cell',{id:'block_1',row:2,column:2,text:'300원'})]);
    const toggle=vi.fn();showDocxReview(editor,entries,new Set([1]),1,{toggle,focus:vi.fn()});
    expect(preview().tagName).toBe('TABLE');const cells=preview().querySelectorAll('tr:nth-child(2) td');expect(cells[0].textContent).toContain('상자');expect(cells[0].textContent).not.toContain('봉투');expect(cells[1].querySelector('.ai-inline-insert')?.textContent).toBe('300');
    rightClick(cells[1].querySelector('.ai-inline-insert')!);expect(toggle).toHaveBeenLastCalledWith(1,false);rightClick(cells[0].querySelector('[data-ai-review-ids]')!);expect(toggle).toHaveBeenLastCalledWith(0,true);expect(editor.getJSON()).toEqual(original);
  });
  it('미리보기 셀의 우클릭은 일반 표 메뉴까지 전달되지 않는다',()=>{
    setup(doc(table()));const entries=buildAiReview('document',editor.getJSON(),[tool('set_table_cell',{id:'block_1',row:2,column:2,text:'500원'})]),toggle=vi.fn(),nativeMenu=vi.fn();
    editor.view.dom.addEventListener('contextmenu',nativeMenu);showDocxReview(editor,entries,new Set([0]),0,{toggle,focus:vi.fn()});rightClick(preview().querySelector('.ai-inline-insert')!);expect(toggle).toHaveBeenCalledWith(0,false);expect(nativeMenu).not.toHaveBeenCalled();
  });
  it('새 표와 이어지는 셀 변경은 완성된 표 한 번만 삽입 위치에 표시한다',()=>{
    setup(doc(p('앞 문단'),p('뒷 문단')));const entries=buildAiReview('document',editor.getJSON(),[tool('insert_table',{afterId:'block_1',id:'new_table',rows:[['상품','가격'],['상자','100원']]}),tool('set_table_cell',{id:'new_table',row:2,column:2,text:'500원'})]);
    showDocxReview(editor,entries,new Set([0,1]),1,{toggle:vi.fn(),focus:vi.fn()});expect(editor.view.dom.querySelectorAll('.ai-inline-preview')).toHaveLength(1);expect(preview().tagName).toBe('TABLE');expect(preview().textContent).toContain('500원');expect(preview().textContent).not.toContain('100원');expect(preview().previousElementSibling?.textContent).toBe('앞 문단');expect(preview().nextElementSibling?.textContent).toBe('뒷 문단');
  });
  it('새 행을 삽입하면 뒤쪽 기존 행을 변경으로 표시하지 않는다',()=>{
    setup(doc(table()));const entries=buildAiReview('document',editor.getJSON(),[tool('insert_table_row',{id:'block_1',index:2,values:['봉투','200원']})]);showDocxReview(editor,entries,new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()});
    const rows=preview().querySelectorAll('tr');expect(rows).toHaveLength(3);expect(rows[1].textContent).toBe('봉투200원');expect(rows[1].querySelectorAll('.ai-inline-insert')).toHaveLength(2);expect(rows[2].textContent).toBe('상자100원');expect(rows[2].querySelector('.ai-inline-insert,.ai-inline-delete')).toBeNull();
  });
  it('변경이 없는 작업은 아무 곳도 강조하지 않고 후속 작업 번호는 유지한다',()=>{
    setup(doc(p('원문'),p('다른 원문')));const entries=buildAiReview('document',editor.getJSON(),[tool('update_paragraph',{id:'block_1',text:'원문'}),tool('update_paragraph',{id:'block_2',text:'다른 수정'})]);expect(entries.map(entry=>entry.index)).toEqual([1]);showDocxReview(editor,entries,new Set([1]),1,{toggle:vi.fn(),focus:vi.fn()});expect(editor.view.dom.querySelectorAll('.ai-inline-preview')).toHaveLength(1);expect(editor.view.dom.firstElementChild?.textContent).toBe('원문');expect(editor.view.dom.firstElementChild?.classList.contains('ai-inline-original')).toBe(false);
  });
  it('원문을 직접 편집하면 인라인 미리보기는 즉시 제거된다',()=>{
    setup(doc(p('원문')));const entries=buildAiReview('document',editor.getJSON(),[tool('update_paragraph',{id:'block_1',text:'수정'})]);showDocxReview(editor,entries,new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()});editor.commands.insertContent('직접 편집');expect(editor.view.dom.querySelector('.ai-inline-preview')).toBeNull();expect(editor.view.dom.querySelector('.ai-inline-original')).toBeNull();
  });
  it('거절한 새 문단은 실제 내용 대신 작은 위치 표시를 통해 다시 포함할 수 있다',()=>{
    setup(doc(p('원문')));const entries=buildAiReview('document',editor.getJSON(),[tool('insert_paragraph',{afterId:'block_1',id:'new',text:'새 내용'})]),toggle=vi.fn();showDocxReview(editor,entries,new Set(),0,{toggle,focus:vi.fn()});expect(preview().textContent).not.toContain('새 내용');expect(preview().textContent).toContain('제외됨');rightClick(preview());expect(toggle).toHaveBeenCalledWith(0,true);
  });
  it('목록과 다른 엔진의 비교도 한 줄 흐름으로 표시하고 우클릭을 지원한다',()=>{
    const entry={index:0,label:'본문 수정',before:'배송 300개',after:'배송 500개',dependsOn:[],anchorCall:tool('hwp_replace_paragraph',{id:'p1',text:'배송 500개'})},handlers={toggle:vi.fn(),focus:vi.fn()};
    const card=reviewCard(entry,true,handlers);expect(card.querySelectorAll('.ai-review-column')).toHaveLength(0);expect(card.querySelector('del')?.textContent).toBe('300');expect(card.querySelector('ins')?.textContent).toBe('500');rightClick(card);expect(handlers.toggle).toHaveBeenCalledWith(0,false);
    const list=document.createElement('ol');renderReviewList(list,[entry],new Set([0]),0,handlers);rightClick(list.firstElementChild!);expect(handlers.toggle).toHaveBeenCalledTimes(2);
  });
  it.each(['ko','en'] as const)('빈 값·신규·삭제 안내문은 비교에서 빼고 같은 원문은 유지한다 (%s)',locale=>{
    const initial=language(),handlers={toggle:vi.fn(),focus:vi.fn()};
    try{
      setLanguage(locale,false);
      const added=[
        buildAiReview('document',doc(p('')),[tool('update_paragraph',{id:'block_1',text:'주간 회의록'})])[0],
        buildAiReview('document',doc(p('본문')),[tool('insert_paragraph',{id:'new',text:'주간 회의록'})])[0],
        buildAiReview('document',doc(table()),[tool('insert_table_row',{id:'block_1',index:2,values:['주간 회의록','추가']})])[0],
      ];
      for(const entry of added){
        const card=reviewCard(entry,true,handlers);
        expect(card.querySelector('del')).toBeNull();expect(card.querySelector('ins')?.textContent).toBe(entry.after);
      }
      const workbook={sheetOrder:['s'],sheets:{s:{name:'표 삭제',rowCount:10,columnCount:8}}} as unknown as IWorkbookData;
      const cell=reviewCard(buildAiReview('spreadsheet',workbook,[tool('set_cells',{sheet:'표 삭제',startCell:'B2',values:[['주간 회의록']]})])[0],true,handlers);
      expect(cell.querySelector('.ai-inline-comparison')?.textContent).toBe('B2: 주간 회의록');expect(cell.querySelector('del')).toBeNull();
      for(const original of ['기존 내용','(삭제)','(비어 있음)','(empty)','(deleted)','B2: (비어 있음)']){
        const [entry]=buildAiReview('document',doc(p(original),p('남길 내용')),[tool('delete_block',{id:'block_1'})]);
        const deletion=reviewCard(entry,true,handlers);
        expect(deletion.querySelector('del')?.textContent).toBe(original);expect(deletion.querySelector('ins')).toBeNull();
      }
    }finally{setLanguage(initial,false);}
  });
  it('영어 검토 도구와 접근성 이름만 번역하고 직접 지정한 제목과 본문은 유지한다',()=>{
    const initial=language(),handlers={toggle:vi.fn(),focus:vi.fn()};
    try{
      setLanguage('en',false);
      setup(doc(p('삭제'),p('기존 문단')));
      const source=editor.getJSON(),entries=buildAiReview('document',source,[tool('delete_block',{id:'block_1'})]);
      showDocxReview(editor,entries,new Set([0]),0,handlers);
      expect(preview().textContent).toBe('1 Deleted');
      expect(preview().querySelector('[role=button]')?.getAttribute('aria-label')).toContain('Right-click to exclude');
      const own={...entries[0],label:'문단 수정 · 적용'};
      const card=reviewCard(own,true,handlers);
      expect(card.querySelector('input')?.getAttribute('aria-label')).toBe('Apply change 1 · 문단 수정 · 적용');
      expect(card.querySelector('del')?.textContent).toBe('삭제');
      const list=document.createElement('ol');renderReviewList(list,[own],new Set(),0,handlers);
      expect(list.querySelector('button')?.getAttribute('aria-label')).toBe('Go to change 1');
      expect(list.querySelector('button')?.textContent).toContain(own.label);
      expect(list.querySelector('.ai-review-choice')?.textContent).toBe('Exclude');
      expect(editor.getJSON()).toEqual(source);
    }finally{setLanguage(initial,false);}
  });

  it('기본 결과 보기에는 삭제 원문 없이 선택한 최종 문장만 표시한다',()=>{
    setup(doc(p('10월 20일에 10,000원을 지급한다.')));const original=editor.getJSON(),entries=buildAiReview('document',original,[tool('update_paragraph',{id:'block_1',text:'10월 25일에 12,000원을 지급한다.'})]);
    showDocxReview(editor,entries,new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()});expect(preview().textContent).toBe('10월 25일에 12,000원을 지급한다.');expect(preview().querySelector('del,ins')).toBeNull();expect([...preview().querySelectorAll('.ai-inline-clean-change')].map(node=>node.textContent)).toEqual(['25','12,000']);expect(editor.getJSON()).toEqual(original);
  });
  it('원문 보기에는 추가된 문구가 끼어들지 않고 원래 내용만 표시한다',()=>{
    setup(doc(p('기존 문장'),table()));const original=editor.getJSON(),entries=buildAiReview('document',original,[tool('update_paragraph',{id:'block_1',text:'완전히 새로운 문장'}),tool('insert_table_row',{id:'block_2',index:2,values:['추가 상품','500원']})]),toggle=vi.fn();
    showDocxReview(editor,entries,new Set([0,1]),0,{toggle,focus:vi.fn()},'original');expect(preview().textContent).toBe('기존 문장');expect(editor.view.dom.querySelector('table.ai-inline-preview')?.querySelectorAll('tr')).toHaveLength(2);expect(editor.view.dom.querySelector('table.ai-inline-preview')?.textContent).not.toContain('추가 상품');rightClick(preview());expect(toggle).toHaveBeenCalledWith(0,false);expect(editor.getJSON()).toEqual(original);
  });
  it('삭제한 문단·표 행의 긴 원문은 결과에서 사라지고 번호 표시로 되돌릴 수 있다',()=>{
    setup(doc(p('이 문단은 전체 삭제할 긴 내용이다.'),table()));const original=editor.getJSON(),entries=buildAiReview('document',original,[tool('delete_block',{id:'block_1'}),tool('delete_table_row',{id:'block_2',index:2})]),toggle=vi.fn();
    showDocxReview(editor,entries,new Set([0,1]),0,{toggle,focus:vi.fn()});const previews=[...editor.view.dom.querySelectorAll('.ai-inline-preview')];expect(previews.map(node=>node.textContent).join('')).not.toContain('전체 삭제할');expect(previews.map(node=>node.textContent).join('')).not.toContain('상자');expect(previews[0].textContent).toBe('1 삭제');rightClick(previews[0].querySelector('.ai-inline-change-marker')!);expect(toggle).toHaveBeenCalledWith(0,false);expect(editor.getJSON()).toEqual(original);
  });
  it('목록은 삭제 원문과 최종 내용을 섞지 않고 결과 요약만 보여 준다',()=>{
    const entry={index:0,label:'본문 수정',before:'오래된 긴 계약서 원문',after:'새 계약 내용',dependsOn:[],anchorCall:tool('update_paragraph',{id:'block_1',text:'새 계약 내용'})},list=document.createElement('ol');
    renderReviewList(list,[entry],new Set([0]),0,{toggle:vi.fn(),focus:vi.fn()});expect(list.querySelector('.ai-inline-list-summary')?.textContent).toBe('새 계약 내용');expect(list.querySelector('del,ins')).toBeNull();
  });

});

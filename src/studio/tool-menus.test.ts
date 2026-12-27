import {expect,it} from 'vitest';
import type {Action} from './actions';
import {ids} from './catalog';
import {matchingActions,menuCategories} from './tool-menus';

function action(id:string,title:string):Action{
  return {id,title,enabled:true,group:'편집',tags:title,cmd:{id,label:title,menu:['Edit'],enabled:true,
    shortcut:'',aliases:[],params:'',reason:''}};
}
it('CAD 기록 명령과 같은 역할의 별칭을 편집 메뉴에 다시 넣지 않는다',()=>{
  const items=[action('U','이전'),action('undo','되돌리기'),action('REDO','다시'),action('edit.undo','Undo'),
    action('history.back','실행취소'),action('edit.redo','Redo'),action('cut','잘라내기'),action('cut','잘라내기'),
    action('redo.all','전체 다시 실행')];
  expect(matchingActions('cad','E',items).map(i=>i.id)).toEqual(['cut','redo.all']);
});
it.each(ids)('%s 편집기의 메뉴와 단축문자가 공통 메뉴와 겹치지 않는다',id=>{
  const base=['파일','편집','보기','도구','창','도움말'];
  const names=[...base,...menuCategories(id).map(group=>group[0])];
  const shortcuts=[...'FEVTWH',...menuCategories(id).map(group=>group[1])];
  expect(new Set(names).size).toBe(names.length);
  expect(new Set(shortcuts).size).toBe(shortcuts.length);
});

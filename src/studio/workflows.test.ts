import {afterEach,expect,it,vi} from 'vitest';
import {installChooser,matchingEntries} from './chooser';
import {autoMap,copiesFor,fieldList,maxData,parseTable,tableOf} from './table';
import type {Template} from './bridge';

afterEach(()=>document.body.replaceChildren());

it('영문 확장자, 한국어 초성, macOS에서 분해된 글자로 같은 도구를 찾는다',()=>{
  for(const name of ['입장권','ㅇㅈㄱ','입장권'.normalize('NFD'),'입장권 vectorcraft']){
    expect(matchingEntries(name)[0]).toMatchObject({id:'vector',command:'vector.pass'});
  }
  expect(matchingEntries(' .XLSX ')[0].id).toBe('grid');
  expect(matchingEntries('   ')).toEqual([]);
});

it('한글 조합을 확정하는 Enter와 Escape가 검색 결과를 실행하거나 초기화하지 않는다',()=>{
  const open=vi.fn(),root=document.body.appendChild(document.createElement('section'));
  root.innerHTML='<input id="studio-search"><div id="studio-results"></div><button id="studio-active-document"></button><div class="studio-choices"></div>';
  installChooser(root,open,undefined,vi.fn(),vi.fn())();
  const field=root.querySelector('input')!;
  const key=(key:string,options:KeyboardEventInit={})=>field.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
  field.value='입장권';field.dispatchEvent(new Event('input'));
  key('Enter',{isComposing:true});key('Enter',{keyCode:229});key('Escape',{isComposing:true});
  key('Enter',{repeat:true});
  expect(open).not.toHaveBeenCalled();
  expect(field.value).toBe('입장권');
  key('Enter');
  expect(open).toHaveBeenCalledExactlyOnceWith('vector',undefined,'vector.pass');
  expect(key('Escape')).toBe(false);
  expect(field.value).toBe('');
  expect(field.getAttribute('aria-expanded')).toBe('false');
  expect(field.hasAttribute('aria-activedescendant')).toBe(false);
  expect(root.querySelector('button')!.hidden).toBe(true);
  expect(key('Escape')).toBe(true);
});

const template:Template={
  id:1,width:1080,height:600,name:'초대장',revision:5,
  fields:['받는 사람','메모','메모','name','__proto__','constructor','prototype'].map(name=>({name,fit:true,multiline:true,example:''}))
};
it('표에서 열 이름을 맞추고 줄바꿈, 분해형 제목과 0으로 시작하는 값을 보존한다',()=>{
  const bits=new TextEncoder().encode('\uFEFF메모,받는_사람,번 호\r\n"꽃잎,\n겨울",민수,001\r\n,효진,002\r\n'.replace('받는','받는'.normalize('NFD')));
  const {data}=parseTable(bits);
  const fields=fieldList(template),mapping=autoMap(fields,data.headers);
  expect(mapping).toEqual([1,0]);
  expect(copiesFor(data,template,mapping,2)).toEqual([
    {name:'001 001',fields:[['받는 사람','민수'],['메모','꽃잎,\n겨울']]},
    {name:'002 002',fields:[['받는 사람','효진'],['메모','']]}
  ]);
  expect(copiesFor(data,template,[1,-1],-1)[1]).toEqual({name:'002 초대장',fields:[['받는 사람','효진']]});
});
it('열을 잘못 매칭하거나 상한을 넘겼을 때 일부 시안만 생성하는 일을 막는다',()=>{
  const table=tableOf([['금액','담당'],['1'],...Array.from({length:199},()=>['2','김'])]);
  expect(table.rows).toHaveLength(200);
  expect(table.rows[0]).toEqual(['1','']);
  expect(()=>tableOf([['금액','금 액'.normalize('NFD')],['2','4']])).toThrow(/중복/);
  expect(()=>tableOf([['메모'],['안녕','추가']])).toThrow(/더 많/);
  expect(()=>tableOf([table.headers,...table.rows,['3','박']])).toThrow(/200/);
  expect(()=>copiesFor(table,template,[-1,-1],0)).toThrow(/한 개/);
  expect(()=>copiesFor(table,template,[2,1],0)).toThrow(/열/);
  expect(()=>parseTable(new Uint8Array(maxData+1))).toThrow(/1MB/);
});

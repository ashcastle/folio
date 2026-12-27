import {expect,it} from 'vitest';
import {composeHangul,displayHangulRuns} from '../hangul-display';
import {recipes,validateFields,valuesOf} from './recipes';
import {autoMap,copiesFor,tableOf} from './table';
import type {Template} from './bridge';

it('현대 한글 11,172자와 낱자로 나뉜 받침만 합친다',()=>{
  const syllables=String.fromCodePoint(...Array.from({length:11172},(_,i)=>0xac00+i));
  expect(composeHangul(syllables.normalize('NFD'))).toBe(syllables);
  expect(composeHangul('닭값 ㄱㅏ ᄫᅡ A\u030A \u1100 \u1161 👩🏻‍💻')).toBe('닭값 ㄱㅏ ᄫᅡ A\u030A \u1100 \u1161 👩🏻‍💻');
});

it('슬라이드 서식 경계의 받침은 앞 글자와 붙이고 강제 줄바꿈은 지킨다',()=>{
  const pieces=[{text:'첫 ᄃ',bold:true},{text:'ᅡ'},{text:'ᆰ가'},{text:'ᆹ ᄀ'},{text:'',isBreak:true},{text:'ᅡ'}];
  const shown=displayHangulRuns(pieces);
  expect(shown.map(p=>p.text)).toEqual(['첫 닭','','값',' ᄀ','','ᅡ']);
  expect(shown[0].bold).toBe(true);
  expect(pieces[0].text).toBe('첫 ᄃ');
  expect(shown[4]).toBe(pieces[4]);
  expect(displayHangulRuns(shown)).toBe(shown);
});

it('편집 도구의 측정과 명령에 같은 표시 문자열을 전달한다',()=>{
  let count=0;
  for(const r of Object.values(recipes).flat()){
    if(!r.fields.some(f=>f.displayText))continue;
    const inputs=valuesOf(r.fields);
    const decomposed=Object.fromEntries(r.fields.map(f=>[f.key,f.displayText?String(f.value).normalize('NFD'):f.value]));
    const normal=validateFields(r.fields,inputs),mixed=validateFields(r.fields,decomposed);
    expect(mixed,r.id).toEqual(normal);
    expect(r.steps(mixed),r.id).toEqual(r.steps(normal));
    count++;
  }
  expect(count).toBeGreaterThan(30);
});

it('입장권 글자 크기와 길이 한도는 자모 수가 아닌 음절 수로 계산한다',()=>{
  const r=recipes.vector.find(r=>r.id==='vector.pass')!;
  const steps=(title:string)=>r.steps(validateFields(r.fields,{...valuesOf(r.fields),title}));
  const title='닭값'.repeat(16);
  expect(steps(title.normalize('NFD'))).toEqual(steps(title));
  expect(()=>steps((title+'나').normalize('NFD'))).toThrow('32자');
});

it('셀 내용·검색어·원본 데이터와 레이어 키를 변경하지 않는다',()=>{
  const phrase='꽃잎'.normalize('NFD');
  for(const [id,k] of [['cell.set','input'],['grid.report','data'],['edit.find','text'],['edit.replaceAll','with']]){
    const r=Object.values(recipes).flat().find(r=>r.id===id)!;
    expect(validateFields(r.fields,{...valuesOf(r.fields),[k]:phrase})[k]).toBe(phrase);
  }
  const name='이름'.normalize('NFD');
  const t:Template={id:1,width:100,height:100,name:'초대장',revision:5,
    fields:[{name,fit:true,multiline:true,example:''}]};
  const data=tableOf([['이름'],[phrase]]);
  expect(copiesFor(data,t,autoMap(t.fields,data.headers),0)).toEqual([{name:'001 꽃잎',fields:[[name,'꽃잎']]}]);
  expect(data.rows).toEqual([[phrase]]);
});

it('새 도안과 텍스트에 내장 글꼴의 실제 패밀리 이름을 지정하고 가져온 이름은 유지한다',()=>{
  const types=['vector','fig','design','ani','film','photo'] as const;
  for(const type of types){
    const templates=recipes[type]??[];
    const labels=templates.flatMap(r=>r.steps(valuesOf(r.fields))).flatMap(({params})=>{
      const family=(v:unknown)=>v&&typeof v==='object'&&'fontFamily' in v?v.fontFamily:undefined;
      return [params.font,params.fontFamily,family(params.props),family(params.attrs)]
        .filter((v):v is string=>typeof v==='string');
    });
    expect(labels.length,type).toBeGreaterThan(0);
    expect([...new Set(labels)],type).toEqual(['Folio Sans']);
  }
  const type=recipes.design!.find(r=>r.id==='type.char')!;
  const supplied='Noto Sans KR';
  expect(type.steps({...valuesOf(type.fields),fontFamily:supplied})[0].params).toMatchObject({attrs:{fontFamily:supplied}});
});


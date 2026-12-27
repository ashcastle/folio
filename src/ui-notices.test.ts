// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {notice,setLanguage} from './ui-language';
import {english} from './ui-labels';
import {notices} from './ui-messages';

afterEach(()=>setLanguage('ko',false));

it('localizes only Folio messages, preserving sheet names, filenames and user text',()=>{
  const cases=[
    ['파일 내용이 .xlsx 형식과 일치하지 않습니다.','The file contents don’t match the .xlsx format.'],
    ['현재 문서는 .docx 확장자로 저장해 주세요.','Save this document with the .docx extension.'],
    ['같은 이름의 문서가 있습니다. 파일 이름에 .hwpx를 포함해 다시 저장해 주세요.',
      'A document with that name already exists. Include .hwpx in the filename and save again.'],
    ['시트를 찾을 수 없습니다: 파일 · 저장','Sheet “파일 · 저장” was not found.'],
    ['12번째 문서 작업: 셀을 찾을 수 없습니다.','Document action 12 failed. Couldn’t find the cell.'],
    ['Excel XML을 읽을 수 없습니다. (xl/시트.xml) Invalid token','Couldn’t read Excel XML (xl/시트.xml). Invalid token'],
    ['PDF 글꼴이 “힣” (U+D7A3) 문자를 지원하지 않습니다. 다른 문자로 바꿔 주세요.',
      'The PDF font can’t display “힣” (U+D7A3). Choose another character.'],
    ['OpenRouter 요청 실패 (403). 키·모델·잔액을 확인하세요.',
      'OpenRouter request failed (403). Check the API key, model and account balance.'],
    ['파일 · 저장 · 내 의견입니다.','파일 · 저장 · 내 의견입니다.'],
  ];
  for(const [ko,en] of cases){
    setLanguage('en',false);
    expect(notice(ko)).toBe(en);
    setLanguage('ko',false);
    expect(notice(ko)).toBe(ko);
  }
});

it('keeps translated diagnostics separate from tool results and short control labels',()=>{
  setLanguage('en',false);
  for(const [message,translation] of Object.entries(notices)){
    expect(Object.hasOwn(english,message),message).toBe(false);
    expect(translation.trim(),message).not.toMatch(/[가-힣]|^$/);
    expect(notice(message),message).toBe(translation);
  }
  const diagnostic={message:'저장하지 못했습니다. 원본은 그대로입니다.'};
  expect(notice(diagnostic.message)).toMatch(/original is unchanged/);
  expect(diagnostic.message).toBe('저장하지 못했습니다. 원본은 그대로입니다.');
  expect(notice('ABC: custom diagnostic')).toBe('ABC: custom diagnostic');
});

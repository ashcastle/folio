import { expect, it } from 'vitest';
import { findPdfText, pdfSearchQuery } from './pdf-search';

it('finds Korean phrases across PDF runs and wrapped lines with original offsets', () => {
  const items = [{str:'앞 수정',hasEOL:true},{str:'확인 뒤'}];
  expect(findPdfText(items,'수정 확인')).toEqual([{segments:[{item:0,from:2,to:4},{item:1,from:0,to:2}]}]);
});
it('matches decomposed Hangul, accents, ligatures and case without changing copy text', () => {
  const items=[{str:'한글 A\u030A ﬃ OFFICER 😀'}],original=structuredClone(items);
  expect(findPdfText(items,'한글')).toEqual([{segments:[{item:0,from:0,to:6}]}]);
  expect(findPdfText(items,'å')).toEqual([{segments:[{item:0,from:7,to:9}]}]);
  expect(findPdfText(items,'FFI')).toContainEqual({segments:[{item:0,from:10,to:11}]});
  expect(findPdfText(items,'FFI')).toHaveLength(2);
  expect(findPdfText(items,'officer')).toHaveLength(1);expect(findPdfText(items,'😀')).toHaveLength(1);
  expect(items).toEqual(original);
});
it('collapses whitespace and soft hyphens, bounds results and handles empty/no matches', () => {
  expect(pdfSearchQuery('  수정\n\t확인  ')).toBe('수정 확인');
  expect(findPdfText([{str:'of\u00adfice office office'}],'office',2)).toHaveLength(2);
  expect(findPdfText([{str:'한글'}],' ')).toEqual([]);expect(findPdfText([{str:'한글'}],'없음')).toEqual([]);
});

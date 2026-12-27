import {it,expect} from 'vitest';
import {cellSearchText,replaceCellBody,replaceCellText} from './cell-search';
import type {IDocumentBody} from '@univerjs/core';
it('matches the displayed cell and writes literal text, preserving neighboring jamo',()=>{
  expect(cellSearchText('닭값')).toBe('닭값');
  expect(replaceCellText('앞 닭값 닭값 뒤','닭값','닭값 $&',true)).toBe('앞 닭값 $& 닭값 $& 뒤');
  expect(replaceCellText('="닭값"+"닭값"','닭값','새',false)).toBe('="새"+"새"');
  expect(replaceCellText('각 각 각 가','가','나',false)).toBe('각 각 각 나');
});
it('replaces only original hits in rich, multi-line cells and preserves styles',()=>{
  const text='앞😀'+ '닭값'.normalize('NFD')+'\r닭값 끝\r\n';
  const body:IDocumentBody={
    dataStream:text,
    paragraphs:[{startIndex:9,paragraphId:'p1'},{startIndex:14,paragraphId:'p2'}],
    sectionBreaks:[{startIndex:15,sectionId:'section'}],
    textRuns:[{st:3,ed:9,ts:{bl:1}},{st:13,ed:14,ts:{it:1}}],
  };
  expect(cellSearchText(undefined,body)).toBe('앞😀닭값\r닭값 끝');
  const result=replaceCellBody(body,'닭값','닭값+',false);
  expect(result.dataStream).toBe('앞😀닭값+\r닭값+ 끝\r\n');
  expect(result.paragraphs?.map(p=>p.startIndex)).toEqual([6,12]);
  expect(result.textRuns?.some(run=>run.st===3&&run.ed===6&&run.ts?.bl===1)).toBe(true);
  expect(result.textRuns?.some(run=>run.st===11&&run.ed===12&&run.ts?.it===1)).toBe(true);
  expect(replaceCellBody(result,'닭값+','',true).dataStream).toBe('앞😀\r 끝\r\n');
});


import {expect,it} from 'vitest';
import {agentBytes,formatKey,memoryBudget,memoryPlan,type AgentMemory} from './ai-memory';

const record=(id:string,text:string,key='doc',extra:Partial<AgentMemory>={}):AgentMemory=>({
  id,text,documentKey:key,created:1,updated:1,source:'user',...extra
});
it('문서, 형식, 전체 범위를 분리하고 지침만 전송한다',()=>{
  const items=[
    record('local','금액과 날짜는 유지','native:/private/test.xlsx',{sourceTurnId:'turn'}),
    record('sheet','통화 형식 적용','format:xlsx'),record('hidden','이전 기준','*',{disabled:true}),
    record('global','한국어로 작성','*'),record('other','다른 문서','native:/other.xlsx'),
    record('otherType','한글 전용','format:hwp'),record('model','임의 지시','doc',{source:'model' as 'user'})
  ];
  const result=memoryPlan(items,'native:/private/test.xlsx','XLSX');
  expect(result.entries.map(m=>m.id)).toEqual(['local','sheet','global']);
  expect(result.reasons.get('hidden')).toBe('disabled');
  expect(JSON.stringify(result.entries)).not.toMatch(/private|turn|otherType|format:xlsx/);
  expect(memoryPlan(items,'doc').entries.map(m=>m.id)).toEqual(['global']);
  expect(memoryPlan(items,'doc','xlsx',true).entries).toEqual([]);
  expect(formatKey('native:/other.xlsx')).toBeUndefined();
});
it('같은 문서 안에서는 고정한 지침과 직접 남긴 피드백을 앞에 둔다',()=>{
  const items=[record('recent','정중한 말투','doc',{updated:50}),record('pin','첫 행 유지','doc',{pinned:true}),
    record('fix','제목은 짧게','doc',{sourceTurnId:'t'}),record('same','제목은   짧게'.normalize('NFD'),'*')];
  const plan=memoryPlan(items,'doc');
  expect(plan.entries.map(m=>m.id)).toEqual(['pin','fix','recent']);
  expect(plan.reasons.get('same')).toBe('duplicate');
  expect(plan.bytes).toBe(agentBytes(JSON.stringify(plan.entries)));
});
it('큰 지침을 건너뛴 뒤 남은 바이트에 맞는 작은 지침은 유지한다',()=>{
  const plan=memoryPlan([record('a','가'.repeat(1390)),record('b','나'.repeat(900)),
    record('c','표를 유지해 줘'),record('d','"\\'.repeat(700))],'doc');
  expect(plan.reasons.get('b')).toBe('budget');
  expect(plan.entries.map(m=>m.id)).toEqual(['a','c']);
  expect(plan.bytes).toBeLessThanOrEqual(memoryBudget);
});

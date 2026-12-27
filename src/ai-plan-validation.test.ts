// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { requestValidatedAiPlan, type PlanAttempt } from './ai-plan-validation';
import { applyDocumentTools, readDocument } from './document-tools';
import type { ToolCall } from './ai-tool-types';
import type { AiRequest } from './ai';
import type { JSONContent } from '@tiptap/core';
const ai=vi.hoisted(()=>vi.fn());
vi.mock('./ai',()=>({requestAiPlan:ai}));
const doc:JSONContent={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'원문'}]}]};
const request:AiRequest={provider:'codex',model:'test',endpoint:'',apiKey:'',mode:'document',instruction:'본문 수정',context:JSON.stringify(readDocument(doc))};
const valid:ToolCall[]=[{name:'update_paragraph',arguments:{id:'block_1',text:'수정'}}];
const invalid:ToolCall[]=[{name:'update_paragraph',arguments:{id:'missing',text:'수정'}}];
const validate=(calls:ToolCall[])=>{applyDocumentTools(doc,calls);};
beforeEach(()=>ai.mockReset());
it('retries invalid plans against the untouched original and returns validator feedback',async()=>{
 const original=structuredClone(doc), attempts:PlanAttempt[]=[];
 ai.mockResolvedValueOnce({calls:invalid}).mockResolvedValueOnce({calls:valid});
 const result=await requestValidatedAiPlan(request,{validate,onAttempt:a=>attempts.push(a)});
 expect(result.calls).toEqual(valid);expect(doc).toEqual(original);
 expect(JSON.parse(ai.mock.calls[1][0].context)).toMatchObject({...JSON.parse(request.context),toolPlanFeedback:{calls:invalid,error:expect.any(String)}});
 expect(attempts.map(a=>!!a.error)).toEqual([true,false]);
});
it('caps repairs and leaves the original unchanged',async()=>{
 const original=structuredClone(doc);ai.mockResolvedValue({calls:invalid});
 await expect(requestValidatedAiPlan(request,{validate})).rejects.toThrow('2회 보정');
 expect(ai).toHaveBeenCalledTimes(3);expect(doc).toEqual(original);
});
it('does not retry transport failures or cancellation',async()=>{
 ai.mockRejectedValueOnce(Error('연결 실패'));await expect(requestValidatedAiPlan(request,{validate})).rejects.toThrow('연결 실패');expect(ai).toHaveBeenCalledOnce();
 ai.mockReset().mockResolvedValueOnce({calls:invalid});const controller=new AbortController();
 await expect(requestValidatedAiPlan(request,{validate,signal:controller.signal,onRepair:()=>controller.abort()})).rejects.toThrow('취소');expect(ai).toHaveBeenCalledOnce();
});

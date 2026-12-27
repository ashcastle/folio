import { requestAiPlan, type AiRequest, type AiRequestOptions, type AiResponse } from './ai';
import { AiToolError, type ToolCall } from './ai-tool-types';

export type PlanAttempt = { attempt:number; calls:ToolCall[]; error?:string; failedIndex?:number };
type Options = AiRequestOptions & {
  validate:(calls:ToolCall[])=>void;
  onAttempt?:(attempt:PlanAttempt)=>void;
  onRepair?:()=>void;
};

/** Validate against one immutable document snapshot. Failed attempts never mutate it. */
export async function requestValidatedAiPlan(request:AiRequest, options:Options):Promise<AiResponse> {
  const original=JSON.parse(request.context), id=options.requestId??crypto.randomUUID();
  let context=request.context;
  for(let attempt=1;attempt<=3;attempt++){
    if(options.signal?.aborted)throw new Error('AI 요청을 취소했습니다. 변경안은 적용하지 않았습니다.');
    const response=await requestAiPlan({...request,context},{signal:options.signal,requestId:attempt===1?id:crypto.randomUUID(),onProgress:options.onProgress});
    if(options.signal?.aborted)throw new Error('AI 요청을 취소했습니다. 변경안은 적용하지 않았습니다.');
    try{
      options.validate(response.calls);
    }catch(error){
      const message=error instanceof Error?error.message:'변경안 검증에 실패했습니다.';
      const diagnostic=error instanceof AiToolError?error.diagnostic:undefined;
      options.onAttempt?.({attempt,calls:response.calls,error:message,failedIndex:diagnostic?.failedIndex});
      if(attempt===3)throw new Error(`도구 변경안을 2회 보정했지만 검증하지 못했습니다. ${message} 문서는 변경하지 않았습니다.`);
      // Re-send the original request and attachments, plus actual validator feedback.
      // Do not guess IDs, silently drop operations, or append to a partly applied document.
      context=JSON.stringify({...original,toolPlanFeedback:{attempt,calls:response.calls,error:message,...diagnostic}});
      if(new TextEncoder().encode(context).length>200000)throw new Error(`${message} 보정에 필요한 데이터가 200 KB를 넘습니다. 문서는 변경하지 않았습니다.`);
      options.onRepair?.();
      options.onProgress?.({phase:'validating',detail:`변경안 검증 결과를 AI에 돌려보내 보정합니다 (${attempt}/2). ${message}`});
      continue;
    }
    options.onAttempt?.({attempt,calls:response.calls});
    return response;
  }
  throw new Error('변경안 검증에 실패했습니다.');
}

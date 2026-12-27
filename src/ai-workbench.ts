export type AiIntent='edit'|'ask';
export type AiScope='document'|'selection';
/** User-entered preferences are distinct from document/attachment content. */
export function aiWorkbenchInstruction(request:string,intent:AiIntent,rules:string,language:'ko'|'en'='ko'):string{
  if(language==='en'){
    const preference=rules.trim()?`\n\nWriting preferences set by the user:\n${rules.trim()}`:'';
    const task=intent==='ask'
      ?'Answer in English unless the user requests another language. Use read-only tools. Do not modify the document. Return an empty calls array and put your response in message.'
      :'Propose the requested changes using tools. Respond in English unless asked otherwise. Preserve the language of the document unless asked to translate. Do not claim that changes have been applied before review.';
    return `${task}${preference}\n\nCurrent request:\n${request}`;
  }
  const preference=rules.trim()?`\n\n사용자가 직접 설정한 작성 지침:\n${rules.trim()}`:'';
  const task=intent==='ask'?'질문 모드입니다. 문서는 수정하지 말고 질문에 한국어로 답하세요. 조회 도구만 사용할 수 있습니다. 최종 calls는 빈 배열로 반환하고 답변은 message에 넣으세요.':'수정 모드입니다. 요청한 변경을 도구로 제안하고 검토 전에는 적용했다고 말하지 마세요.';
  return `${task}${preference}\n\n사용자의 현재 요청:\n${request}`;
}
export const aiQuickRequests={
  polish:{english:'Make the writing clearer and more natural while preserving its meaning and facts.',intent:'edit' as const,text:'뜻과 사실을 유지하면서 문장을 자연스럽고 읽기 쉽게 다듬어 줘.'},
  proofread:{english:'Correct spelling and spacing only. Keep the meaning and structure intact.',intent:'edit' as const,text:'맞춤법과 띄어쓰기만 교정해 줘. 문서 구조와 의미는 유지해 줘.'},
  summarize:{english:'Summarize the main points, decisions and open tasks.',intent:'ask' as const,text:'핵심 내용을 짧게 요약하고, 결정 사항과 남은 할 일을 정리해 줘.'},
  explain:{english:'Explain this in plain language and point out anything unclear.',intent:'ask' as const,text:'이 내용의 의미를 알기 쉽게 설명하고 불명확한 부분을 알려 줘.'},
};

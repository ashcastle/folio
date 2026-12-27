import type { ToolCall } from './ai-tool-types';
import type { ReviewEntry } from './ai-review-model';

export const MAX_MARKDOWN_BYTES = 32 * 1024 * 1024;
export type MarkdownScope = { from:number; to:number };
export type MarkdownSnapshot = { source:string; scope:MarkdownScope };
export type MarkdownFile = { source:string; original:Uint8Array; encoding:'utf-8'|'utf-16le'|'utf-16be'|'euc-kr'; bom:boolean; newline:string; warning?:string };
export function decodeMarkdown(bytes:Uint8Array):MarkdownFile {
  if(bytes.length>MAX_MARKDOWN_BYTES)throw new Error('32 MB 이하의 Markdown을 선택하세요.');
  let encoding:MarkdownFile['encoding']='utf-8',source:string;
  if(bytes[0]===255&&bytes[1]===254)encoding='utf-16le';
  else if(bytes[0]===254&&bytes[1]===255)encoding='utf-16be';
  try{source=new TextDecoder(encoding,{fatal:true}).decode(bytes);}catch{
    if(encoding!=='utf-8')throw new Error('Markdown 인코딩을 읽을 수 없습니다.');
    encoding='euc-kr';try{source=new TextDecoder(encoding,{fatal:true}).decode(bytes);}catch{throw new Error('UTF-8 또는 UTF-16 텍스트를 선택하세요.');}
  }
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(source))throw new Error('Markdown에 바이너리 또는 제어 문자가 있습니다.');
  return {source:source.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n'),original:bytes.slice(),encoding,bom:bytes[0]===255||bytes[0]===254||bytes[0]===239&&bytes[1]===187&&bytes[2]===191,newline:source.includes('\r\n')?'\r\n':source.includes('\r')?'\r':'\n',...(encoding==='euc-kr'?{warning:'한국어 인코딩으로 읽었습니다. 편집 후 저장하면 UTF-8로 저장됩니다.'}:{})};
}
export function encodeMarkdown(file:MarkdownFile,source:string):Uint8Array {
  if(source===file.source)return file.original.slice();
  const text=source.replace(/\n/g,file.newline);
  let result:Uint8Array;
  if(file.encoding.startsWith('utf-16')){
    result=new Uint8Array(2+text.length*2);const view=new DataView(result.buffer),le=file.encoding==='utf-16le';view.setUint16(0,0xfeff,le);
    for(let i=0;i<text.length;i++)view.setUint16(2+i*2,text.charCodeAt(i),le);
  }else result=new TextEncoder().encode((file.encoding==='utf-8'&&file.bom?'\ufeff':'')+text);
  if(result.length>MAX_MARKDOWN_BYTES)throw new Error('Markdown 저장 크기가 32 MB를 넘습니다.');
  return result;
}
export function markdownContext(snapshot:MarkdownSnapshot){
  const {source,scope}=snapshot;
  // Offsets are UTF-16 offsets, matching browser selectionStart/End. Only the
  // explicitly selected text is sent when a selection is used.
  return {format:'markdown',offsetUnit:'UTF-16',scope:{...scope},text:source.slice(scope.from,scope.to)};
}
export function applyMarkdownTools(snapshot:MarkdownSnapshot,calls:ToolCall[]):string {
  if(calls.length>40)throw new Error('변경은 최대 40개입니다.');
  const {source,scope}=snapshot;let last=scope.from;
  const operations=calls.map(call=>{
    let {from,to}=call.arguments;
    const {expected,text}=call.arguments;
    if(from===undefined&&to===undefined&&typeof expected==='string'){
      const part=source.slice(scope.from,scope.to),at=part.indexOf(expected);
      if(!expected&&scope.from===scope.to){from=scope.from;to=scope.to;}
      else if(!expected||at<0||part.indexOf(expected,at+1)>=0)throw new Error('수정할 원문이 없거나 여러 곳에 있습니다. expected에 주변 문장까지 포함해 한 곳을 지정하세요.');
      else{from=scope.from+at;to=(from as number)+expected.length;}
    }
    if(call.name!=='replace_markdown'||!Number.isInteger(from)||!Number.isInteger(to)||typeof expected!=='string'||typeof text!=='string'||(from as number)<scope.from||(to as number)>scope.to||(to as number)<(from as number))throw new Error('Markdown 변경이 전송한 범위를 벗어났습니다.');
    if(source.slice(from as number,to as number)!==expected)throw new Error('수정할 원문과 위치가 일치하지 않습니다. 원문을 그대로 expected에 넣으세요.');
    if(text.length>100000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))throw new Error('Markdown 변경 내용이 너무 길거나 제어 문자가 있습니다.');
    for(const offset of [from as number,to as number])if(offset>0&&/[\ud800-\udbff]/.test(source[offset-1])&&/[\udc00-\udfff]/.test(source[offset]??''))throw new Error('문자 중간을 수정할 수 없습니다.');
    return {from:from as number,to:to as number,text,expected};
  }).sort((a,b)=>a.from-b.from||a.to-b.to);
  for(let i=0;i<operations.length;i++){
    const op=operations[i];if(op.from<last||i>0&&op.from===operations[i-1].from)throw new Error('변경 영역이 겹칩니다. 같은 부분은 하나의 변경으로 합치세요.');last=op.to;
  }
  let result=source;for(const op of operations.reverse())result=result.slice(0,op.from)+op.text+result.slice(op.to);
  if(new TextEncoder().encode(result).length>MAX_MARKDOWN_BYTES)throw new Error('수정 후 Markdown이 32 MB를 넘습니다.');
  return result;
}
export function markdownReview(snapshot:MarkdownSnapshot,calls:ToolCall[]):ReviewEntry[]{
  applyMarkdownTools(snapshot,calls);
  return calls.flatMap((call,index)=>{
    if(call.arguments.expected===call.arguments.text)return [];
    const from=call.arguments.from as number|undefined??snapshot.scope.from+snapshot.source.slice(snapshot.scope.from,snapshot.scope.to).indexOf(String(call.arguments.expected));
    const to=call.arguments.to as number|undefined??from+String(call.arguments.expected).length;
    return [{index,label:`Markdown ${from+1}–${to}자`,before:String(call.arguments.expected),after:String(call.arguments.text),dependsOn:[],anchorCall:{...call,arguments:{...call.arguments,from,to}}}];
  });
}

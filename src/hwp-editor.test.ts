// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HwpEditor, type HwpState } from './hwp-editor';
import { setLanguage } from './ui-language';
import type { HwpAiDocument } from './hwp-tools';
import type { ToolCall } from './ai-tool-types';
const state:HwpState={dirty:false,revision:4,pageCount:1,sourceFormat:'hwpx',canUndo:false,canRedo:false,hasSelection:false,inTable:false,zoom:1};
const document:HwpAiDocument={kind:'hwp',paragraphs:[{id:'s0:p0',kind:'paragraph',text:'본문',editable:true,section:0,paragraph:0}],tables:[],warnings:[]};
const calls:ToolCall[]=[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'수정'}}];
function deferred<T>() { let resolve!: (value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return{promise,resolve}; }
function bridge(){return{version:1,ready:Promise.resolve(),subscribe:vi.fn(()=>vi.fn()),context:vi.fn(async()=>({...state})),load:vi.fn(async()=>({...state})),setAiReviewActive:vi.fn(async(_active:boolean)=>{}),focusAiChange:vi.fn(async(_call:ToolCall,_revision:number)=>{}),capture:vi.fn(async()=>({document:structuredClone(document),state:{...state}})),applyTools:vi.fn(async(_calls:ToolCall[],_revision:number)=>({state:{...state,revision:5,dirty:true},changes:['문단 변경']}))};}
let editor:HwpEditor,host:HTMLElement;
function mount(frame:HTMLIFrameElement,api:ReturnType<typeof bridge>){Object.defineProperty(frame.contentWindow!,'officerHwp',{value:api});frame.dispatchEvent(new Event('load'));}
async function start(){const api=bridge();editor=new HwpEditor(host);mount(host.querySelector('iframe')!,api);await editor.ready;return api;}
async function replace(){const next=bridge(),opening=editor.load(new Uint8Array([1,2,3]),'새 문서.hwpx');await vi.waitFor(()=>expect(host.querySelectorAll('iframe')).toHaveLength(2));mount(host.querySelectorAll('iframe')[1],next);await opening;return next;}
beforeEach(()=>{vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});host=globalThis.document.createElement('div');globalThis.document.body.append(host);});
afterEach(()=>{editor?.destroy();host.remove();vi.clearAllTimers();vi.useRealTimers();setLanguage('ko',false);});
describe('HWP AI host revision bridge',()=>{
  it.each([['ko','textarea'],['en','textarea'],['en','div']] as const)('한글 편집기와 %s 입력란(%s)의 이름만 번역한다',async(lang,tag)=>{
    setLanguage(lang,false);
    editor=new HwpEditor(host);
    const frame=host.querySelector('iframe')!,doc=globalThis.document.implementation.createHTMLDocument();
    Object.defineProperty(frame,'contentDocument',{value:doc});
    doc.body.innerHTML=`<main id="editor-area"><${tag} ${tag==='div'?'contenteditable="true"':''} aria-label="문서 편집 입력">저장</${tag}></main>
      <textarea aria-label="문서 편집 입력">저장</textarea>`;
    mount(frame,bridge());await editor.ready;
    expect(new URL(frame.src).searchParams.get('lang')).toBe(lang);
    expect(frame.title).toBe(lang==='en'?'Hangul document editor':'한글 문서 편집기');
    const input=doc.querySelector('main > *')!;
    expect(input.getAttribute('aria-label')).toBe(lang==='en'?'Document text input':'문서 편집 입력');
    expect(input.textContent).toBe('저장');
    expect(doc.body.lastElementChild!.getAttribute('aria-label')).toBe('문서 편집 입력');
  });
  it('첫 파일은 준비된 엔진에서 열고 이후 파일만 별도로 준비한다',async()=>{
    const api=await start(),firstFrame=host.querySelector('iframe');
    await editor.load(new Uint8Array([1]),'처음.hwpx');
    expect(api.load).toHaveBeenCalledOnce();expect(host.querySelectorAll('iframe')).toHaveLength(1);
    expect(host.querySelector('iframe')).toBe(firstFrame);expect(host.dataset.officerLoadKind).toBe('first');
    await replace();expect(host.querySelector('iframe')).not.toBe(firstFrame);expect(host.dataset.officerLoadKind).toBe('staged');
  });

  it('첫 파일의 초기화 실패 후 새 엔진에서 다시 연다',async()=>{
    const api=await start(),firstFrame=host.querySelector('iframe');api.load.mockRejectedValue(new Error('문서 초기화 실패'));
    await expect(editor.load(new Uint8Array([0]),'깨진.hwpx')).rejects.toThrow('문서 초기화 실패');
    const frame=host.querySelector('iframe')!;expect(frame).not.toBe(firstFrame);
    const next=bridge();mount(frame,next);await editor.load(new Uint8Array([1]),'정상.hwpx');
    expect(next.load).toHaveBeenCalledOnce();expect(host.querySelectorAll('iframe')).toHaveLength(1);
  });

  it('캡처 버전을 문서 epoch와 결합하고 같은 문서 적용에는 원래 엔진 버전을 전달한다',async()=>{
    const api=await start(),snapshot=await editor.capture();
    expect(snapshot.document).toEqual(document);expect(snapshot.state.revision).toBeGreaterThan(1_000_000_000);expect(snapshot.state.revision%1_000_000_000).toBe(4);
    const applied=await editor.applyTools(calls,snapshot.state.revision);
    expect(api.applyTools).toHaveBeenCalledWith(calls,4);expect(applied.state.revision).toBe(snapshot.state.revision+1);expect(applied.changes).toEqual(['문단 변경']);
  });
  it('다른 문서로 바뀌면 같은 raw revision이라도 이전 변경안을 실행하지 않는다',async()=>{
    await start();const snapshot=await editor.capture(),next=await replace();
    await expect(editor.applyTools(calls,snapshot.state.revision)).rejects.toThrow('변경안 이후 한글 문서가 바뀌었습니다');expect(next.applyTools).not.toHaveBeenCalled();
  });
  it('변경 위치 확인은 엔진 버전만 전달하고 교체된 문서에는 전달하지 않는다',async()=>{
    const api=await start(),snapshot=await editor.capture();
    await editor.setAiReviewActive(true);expect(api.setAiReviewActive).toHaveBeenCalledWith(true);
    await editor.focusAiChange(calls[0],snapshot.state.revision);
    expect(api.focusAiChange).toHaveBeenCalledWith(calls[0],4);expect(api.applyTools).not.toHaveBeenCalled();
    expect((await editor.context()).revision).toBe(snapshot.state.revision);
    const next=await replace();
    await expect(editor.focusAiChange(calls[0],snapshot.state.revision)).rejects.toThrow('변경안 이후');
    expect(next.focusAiChange).not.toHaveBeenCalled();
  });
  it('문서 전환 도중 끝난 위치 확인도 이전 문서의 결과로 반환하지 않는다',async()=>{
    const api=await start(),snapshot=await editor.capture(),pending=deferred<void>();api.focusAiChange.mockReturnValue(pending.promise);
    const focused=editor.focusAiChange(calls[0],snapshot.state.revision),rejected=expect(focused).rejects.toThrow('확인하는 동안 문서가 바뀌었습니다');
    await vi.waitFor(()=>expect(api.focusAiChange).toHaveBeenCalledOnce());await replace();pending.resolve();await rejected;
  });
  it('문서 전환 전 시작한 AI 캡처 응답이 나중에 도착하면 폐기한다',async()=>{
    const api=await start(),pending=deferred<Awaited<ReturnType<typeof api.capture>>>();api.capture.mockReturnValue(pending.promise);
    const operation=editor.capture(),rejected=expect(operation).rejects.toThrow('AI 요청 중 한글 문서가 바뀌었습니다');
    await vi.waitFor(()=>expect(api.capture).toHaveBeenCalledOnce());await replace();pending.resolve({document,state});await rejected;
  });
  it('같은 문서의 stale revision 오류를 전달하며 닫힌 편집기에는 적용하지 않는다',async()=>{
    const api=await start(),snapshot=await editor.capture();api.applyTools.mockRejectedValue(new Error('변경안 이후 한글 문서가 바뀌었습니다.'));
    await expect(editor.applyTools(calls,snapshot.state.revision)).rejects.toThrow('변경안 이후');
    editor.destroy();await expect(editor.capture()).rejects.toThrow('닫혔습니다');
  });
});

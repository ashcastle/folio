// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IWorkbookData } from '@univerjs/core';
import type { ToolCall } from './ai-tool-types';
import { SpreadsheetEditor, type SpreadsheetState, type SpreadsheetExport } from './spreadsheet-editor';
import { setLanguage } from './ui-language';

const state = (revision=4): SpreadsheetState => ({dirty:false,revision,zoom:1,sheetCount:1,activeSheetName:'작업',canUndo:false,canRedo:false});
const workbook = {id:'book',name:'통합 문서',appVersion:'1.0.4',locale:'koKR',sheetOrder:['sheet'],sheets:{sheet:{id:'sheet',name:'작업',rowCount:20,columnCount:10,cellData:{0:{0:{v:'원래 내용'}}}}},styles:{}} as IWorkbookData;
const calls: ToolCall[] = [{name:'set_cells',arguments:{sheet:'작업',startCell:'A1',values:[['수정']]}}];
function deferred<T>() { let resolve!: (value:T)=>void; let reject!: (error:Error)=>void; const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject}; }
function bridge() {
  const listeners=new Set<(type:string,payload:unknown)=>void>();
  const unsubscribe=vi.fn();
  return {
    version:1,ready:Promise.resolve(),unsubscribe,refreshLayout:vi.fn(),
    subscribe:vi.fn((listener:(type:string,payload:unknown)=>void)=>{listeners.add(listener);return ()=>{unsubscribe();listeners.delete(listener);};}),
    emit:(type:string,payload:unknown)=>{for(const listener of listeners)listener(type,payload);},
    load:vi.fn(async (_bytes:Uint8Array,_name:string)=>state()),newDocument:vi.fn(async()=>state()),
    export:vi.fn(async ():Promise<SpreadsheetExport>=>({bytes:new Uint8Array([80,75,3,4]),revision:4})),
    notifySaved:vi.fn(async (_revision:number,_name?:string)=>true),
    context:vi.fn(async()=>state()),command:vi.fn(async (_id:string,_params?:Record<string,unknown>)=>true),
    setZoom:vi.fn(async (_value:number)=>{}),printHtml:vi.fn(async()=>'<html><body>시트</body></html>'),
    capture:vi.fn(async()=>({workbook:structuredClone(workbook),state:state()})),
    setAiReviewActive:vi.fn(async(_active:boolean)=>{}),focusAiChange:vi.fn(async (_call:ToolCall,_revision:number)=>{}),
    applyTools:vi.fn(async (_calls:ToolCall[],_revision:number)=>({state:{...state(5),dirty:true},changes:['A1 변경']})),
  };
}
type FakeBridge=ReturnType<typeof bridge>;
let host:HTMLElement;
let editor:SpreadsheetEditor;
function mount(frame:HTMLIFrameElement,api:FakeBridge) {
  Object.defineProperty(frame.contentWindow!,'officerSheets',{configurable:true,value:api});
  // jsdom does not load the bundled iframe. A real document keeps the inert
  // transaction boundary testable while the public bridge is supplied below.
  Object.defineProperty(frame,'contentDocument',{configurable:true,value:document.implementation.createHTMLDocument()});
  frame.dispatchEvent(new Event('load'));
}
async function start(options:ConstructorParameters<typeof SpreadsheetEditor>[1]={}) {
  const api=bridge();editor=new SpreadsheetEditor(host,options);const frame=host.querySelector('iframe')!;mount(frame,api);await editor.ready;return{api,frame};
}
async function stage(api=bridge()) {
  await vi.waitFor(()=>expect(host.querySelectorAll('iframe')).toHaveLength(2));
  const frame=host.querySelectorAll('iframe')[1];mount(frame,api);return{api,frame};
}
beforeEach(()=>{vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});host=document.createElement('div');document.body.append(host);});
afterEach(()=>{editor?.destroy();host.remove();vi.clearAllTimers();vi.useRealTimers();setLanguage('ko',false);});

describe('SpreadsheetEditor transactional iframe bridge',()=>{
  it.each(['ko','en'] as const)('스프레드시트 프레임 이름과 내부 언어를 %s로 일치시킨다',async lang=>{
    setLanguage(lang,false);
    const {frame}=await start();
    expect(new URL(frame.src).searchParams.get('lang')).toBe(lang);
    expect(frame.title).toBe(lang==='en'?'Spreadsheet editor':'스프레드시트 편집기');
    expect((await editor.capture()).workbook).toEqual(workbook);
  });
  it('retries first paint when the host is ready before its inner renderer and stops on success',async()=>{
    vi.useFakeTimers({toFake:['requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout']});
    const {api}=await start();
    api.refreshLayout.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true);
    editor.refreshLayout();editor.refreshLayout();
    vi.advanceTimersByTime(4000);
    expect(api.refreshLayout).toHaveBeenCalledTimes(3);
    expect(api.command).not.toHaveBeenCalled();
  });
  it('bounds first-paint retries and cancels queued timers on close',async()=>{
    vi.useFakeTimers({toFake:['requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout']});
    const {api}=await start();
    api.refreshLayout.mockReturnValue(false);
    editor.refreshLayout();vi.advanceTimersByTime(10000);
    expect(api.refreshLayout).toHaveBeenCalledTimes(7);
    editor.refreshLayout();vi.advanceTimersToNextFrame();
    editor.destroy();vi.advanceTimersByTime(10000);
    expect(api.refreshLayout).toHaveBeenCalledTimes(8);
  });
  it('refreshes the visible workbook once after staging and cancels obsolete work on close',async()=>{
    vi.useFakeTimers({toFake:['requestAnimationFrame','cancelAnimationFrame','setTimeout','clearTimeout']});
    const {api}=await start();
    host.classList.add('sheet-loading');
    await editor.newDocument();
    vi.advanceTimersToNextFrame();
    expect(api.refreshLayout).not.toHaveBeenCalled();
    host.classList.remove('sheet-loading');
    editor.refreshLayout();editor.refreshLayout();
    vi.advanceTimersToNextFrame();
    expect(api.refreshLayout).toHaveBeenCalledOnce();
    expect(api.newDocument).toHaveBeenCalledOnce();
    host.hidden=true;
    editor.refreshLayout();vi.advanceTimersToNextFrame();
    host.hidden=false;
    editor.refreshLayout();editor.destroy();vi.advanceTimersToNextFrame();
    expect(api.refreshLayout).toHaveBeenCalledOnce();
    expect(api.command).not.toHaveBeenCalled();
  });
  it('AI 변경 위치 확인은 버전을 해석하고 재사용된 다른 문서의 변경안은 거절한다',async()=>{
    const {api}=await start();Object.assign(api,{atomicLoad:true});const snapshot=await editor.capture();
    await editor.setAiReviewActive(true);expect(api.setAiReviewActive).toHaveBeenCalledWith(true);
    await editor.focusAiChange(calls[0],snapshot.state.revision);
    expect(api.focusAiChange).toHaveBeenCalledWith(calls[0],4);expect(api.applyTools).not.toHaveBeenCalled();
    await editor.newDocument();api.focusAiChange.mockClear();
    await expect(editor.focusAiChange(calls[0],snapshot.state.revision)).rejects.toThrow('변경안 이후');
    expect(api.focusAiChange).not.toHaveBeenCalled();
  });
  it('같은 문서의 위치 확인도 엔진에서 stale이면 거절하고 aiApply 단축키를 전달한다',async()=>{
    const shortcut=vi.fn(),{api}=await start({onShortcut:shortcut}),snapshot=await editor.capture();
    api.focusAiChange.mockRejectedValue(new Error('제안 이후 시트가 바뀌었습니다.'));
    await expect(editor.focusAiChange(calls[0],snapshot.state.revision)).rejects.toThrow('제안 이후');
    api.emit('shortcut','aiApply');expect(shortcut).toHaveBeenCalledWith('aiApply');
  });

  it('첫 문서는 준비된 엔진을 한 번만 사용하고 원자적 엔진은 다음 문서에도 재사용한다',async()=>{
    const {api,frame}=await start();Object.assign(api,{atomicLoad:true});
    const first=await editor.load(new Uint8Array([1]),'첫 문서.xls');
    expect(host.querySelectorAll('iframe')).toHaveLength(1);expect(host.querySelector('iframe')).toBe(frame);
    expect(host.dataset.officerLoadKind).toBe('first');expect(api.load).toHaveBeenCalledOnce();
    const second=await editor.newDocument();
    expect(host.querySelector('iframe')).toBe(frame);expect(api.unsubscribe).not.toHaveBeenCalled();
    expect(host.dataset.officerLoadKind).toBe('reused');expect(second.revision).not.toBe(first.revision);
    await expect(editor.applyTools(calls,first.revision)).rejects.toThrow('변경안 이후');
    expect(await editor.notifySaved(first.revision)).toBe(false);
  });

  it('원자적 재사용 실패는 이전 문서 버전과 구독을 유지하며 잠금을 해제한다',async()=>{
    const {api,frame}=await start();Object.assign(api,{atomicLoad:true});
    const first=await editor.newDocument();api.load.mockRejectedValue(new Error('잘못된 XLS 파일'));
    await expect(editor.load(new Uint8Array([0]),'깨진.xls')).rejects.toThrow('잘못된 XLS');
    expect(await editor.context()).toEqual(first);expect(host.querySelector('iframe')).toBe(frame);
    expect(frame.contentDocument!.body.inert).toBe(false);expect(api.unsubscribe).not.toHaveBeenCalled();
  });

  it('첫 열기 실패 후에는 새 엔진으로 재시도한다',async()=>{
    const {api,frame}=await start();api.load.mockRejectedValue(new Error('파일 손상'));
    await expect(editor.load(new Uint8Array([0]),'깨진.xls')).rejects.toThrow('파일 손상');
    const fresh=host.querySelector('iframe')!;expect(fresh).not.toBe(frame);expect(frame.isConnected).toBe(false);
    const retry=bridge();mount(fresh,retry);await editor.newDocument();
    expect(host.querySelectorAll('iframe')).toHaveLength(1);expect(retry.newDocument).toHaveBeenCalledOnce();
  });

  it('원자적 엔진도 실행 중인 저장이 있으면 별도 엔진으로 열어 이전 응답을 폐기한다',async()=>{
    const {api}=await start();Object.assign(api,{atomicLoad:true});await editor.newDocument();
    const pending=deferred<SpreadsheetExport>();api.export.mockReturnValue(pending.promise);
    const saving=editor.export(),rejected=expect(saving).rejects.toThrow('저장 중 문서가 바뀌었습니다');
    await vi.waitFor(()=>expect(api.export).toHaveBeenCalledOnce());
    const opening=editor.newDocument();await stage();await opening;
    expect(host.dataset.officerLoadKind).toBe('staged');pending.resolve({bytes:new Uint8Array([1]),revision:4});await rejected;
  });

  it('문서 열기 실패는 이전 시트와 이벤트 구독을 유지하고 편집 잠금을 해제한다',async()=>{
    const onState=vi.fn(),onShortcut=vi.fn(),onError=vi.fn();
    const original=await start({onState,onShortcut,onError});const originalState=await editor.context();
    const incoming=bridge();incoming.load.mockRejectedValue(new Error('암호 문서를 열 수 없습니다.'));
    const operation=editor.load(new Uint8Array([1,2,3]),'보호.xlsx');const rejected=expect(operation).rejects.toThrow('암호 문서');
    const candidate=await stage(incoming);
    expect(original.frame.contentDocument!.body.inert).toBe(true);
    await rejected;
    expect(candidate.frame.isConnected).toBe(false);
    expect(host.querySelector('iframe')).toBe(original.frame);
    expect(original.frame.style.visibility).toBe('visible');
    expect(original.frame.contentDocument!.body.inert).toBe(false);
    expect(original.api.unsubscribe).not.toHaveBeenCalled();
    expect(incoming.unsubscribe).toHaveBeenCalledOnce();
    expect(await editor.context()).toEqual(originalState);
    original.api.emit('shortcut','save');original.api.emit('error','예시 오류');original.api.emit('state',state(6));
    expect(onShortcut).toHaveBeenCalledWith('save');expect(onError).toHaveBeenCalledWith('예시 오류');
    expect(onState).toHaveBeenLastCalledWith({...state(6),revision:originalState.revision+2});
  });

  it('성공한 파일 교체에서 새 시트만 노출하고 이전 구독을 해제하며 입력 바이트를 복사한다',async()=>{
    const onState=vi.fn();const original=await start({onState});const previous=await editor.context();
    const bytes=new Uint8Array([80,75,3,4]);const operation=editor.load(bytes,'새 파일.xlsx');
    const candidate=await stage();const opened=await operation;
    expect(candidate.api.load).toHaveBeenCalledWith(bytes,'새 파일.xlsx');
    expect(candidate.api.load.mock.calls[0][0]).not.toBe(bytes);
    expect(original.frame.isConnected).toBe(false);expect(original.api.unsubscribe).toHaveBeenCalledOnce();
    expect(candidate.frame.style.visibility).toBe('visible');expect(host.querySelectorAll('iframe')).toHaveLength(1);
    expect(opened.revision).not.toBe(previous.revision);expect(opened.revision%1_000_000_000).toBe(4);
    expect(onState).toHaveBeenLastCalledWith(opened);
    const count=onState.mock.calls.length;original.api.emit('state',state(99));expect(onState).toHaveBeenCalledTimes(count);
  });

  it('같은 문서의 AI·저장 버전만 전달하며 다른 문서의 이전 변경안과 저장 완료는 거절한다',async()=>{
    const original=await start();const snapshot=await editor.capture();
    expect(snapshot.workbook).toEqual(workbook);expect(snapshot.state.revision%1_000_000_000).toBe(4);
    const result=await editor.applyTools(calls,snapshot.state.revision);
    expect(original.api.applyTools).toHaveBeenCalledWith(calls,4);
    expect(result.state.revision).toBe(snapshot.state.revision+1);
    expect(result.changes).toEqual(['A1 변경']);
    const exported=await editor.export();
    expect(exported.revision).toBe(snapshot.state.revision);expect(exported.bytes).toEqual(new Uint8Array([80,75,3,4]));
    expect(await editor.notifySaved(exported.revision,'저장.xlsx')).toBe(true);
    expect(original.api.notifySaved).toHaveBeenCalledWith(4,'저장.xlsx');
    const opened=editor.newDocument();const replacement=await stage();await opened;
    await expect(editor.applyTools(calls,snapshot.state.revision)).rejects.toThrow('변경안 이후 통합 문서가 바뀌었습니다');
    expect(await editor.notifySaved(exported.revision)).toBe(false);
    expect(replacement.api.applyTools).not.toHaveBeenCalled();expect(replacement.api.notifySaved).not.toHaveBeenCalled();
  });

  it('같은 시트의 변경 버전 검증 오류는 적용 성공으로 바꾸지 않고 그대로 전달한다',async()=>{
    const {api}=await start();const snapshot=await editor.capture();
    api.applyTools.mockRejectedValue(new Error('변경안 이후 셀이 수정되었습니다.'));
    await expect(editor.applyTools(calls,snapshot.state.revision)).rejects.toThrow('셀이 수정되었습니다');
    expect(api.applyTools).toHaveBeenCalledWith(calls,4);
  });

  it('AI 캡처·저장 응답을 기다리는 동안 다른 문서가 열리면 이전 응답을 폐기한다',async()=>{
    const {api}=await start();
    const capture=deferred<Awaited<ReturnType<FakeBridge['capture']>>>(),save=deferred<SpreadsheetExport>();
    api.capture.mockReturnValue(capture.promise);api.export.mockReturnValue(save.promise);
    const snapshot=editor.capture(),exported=editor.export();
    const snapshotRejected=expect(snapshot).rejects.toThrow('AI 요청 중 통합 문서가 바뀌었습니다');
    const exportRejected=expect(exported).rejects.toThrow('저장 중 문서가 바뀌었습니다');
    await vi.waitFor(()=>expect(api.capture).toHaveBeenCalledOnce());
    const opening=editor.newDocument();await stage();await opening;
    capture.resolve({workbook,state:state()});save.resolve({bytes:new Uint8Array([1]),revision:4});
    await Promise.all([snapshotRejected,exportRejected]);
  });

  it('AI 적용 도중 열린 다른 문서에는 이전 적용 결과를 전달하지 않는다',async()=>{
    const {api}=await start();const snapshot=await editor.capture();const pending=deferred<Awaited<ReturnType<FakeBridge['applyTools']>>>();
    api.applyTools.mockReturnValue(pending.promise);
    const applying=editor.applyTools(calls,snapshot.state.revision);const rejected=expect(applying).rejects.toThrow('AI 적용 중 통합 문서가 바뀌었습니다');
    await vi.waitFor(()=>expect(api.applyTools).toHaveBeenCalledOnce());
    const opening=editor.newDocument();await stage();await opening;
    pending.resolve({state:{...state(5),dirty:true},changes:['이전 문서 변경']});await rejected;
  });

  it('닫힌 편집기는 이벤트 구독과 프레임을 정리하고 후속 명령을 차단한다',async()=>{
    const {api}=await start();editor.destroy();editor.destroy();
    expect(api.unsubscribe).toHaveBeenCalledOnce();expect(host.querySelector('iframe')).toBeNull();
    await expect(editor.capture()).rejects.toThrow('닫혔습니다');
    await expect(editor.command('undo')).rejects.toThrow('닫혔습니다');
    expect(api.command).not.toHaveBeenCalled();
  });
});

it('notifies the launcher after import and before rendering, never after an import failure',async()=>{
  const events:string[]=[];
  const {api}=await start({onImported:()=>events.push('render')});
  api.load.mockImplementationOnce(async(_bytes,_name,done?:()=>void)=>{
    events.push('read');done?.();events.push('ready');return state();
  });
  await editor.load(new Uint8Array([1]),'시트.xlsx');
  expect(events).toEqual(['read','render','ready']);
  const failure=bridge();
  failure.load.mockImplementationOnce(async()=>{throw Error('broken input');});
  const failed=expect(editor.load(new Uint8Array([2]),'다음.xlsx')).rejects.toThrow('broken input');
  await stage(failure);
  await failed;
  expect(events).toEqual(['read','render','ready']);
});

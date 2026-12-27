import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installOfficerBridge } from './studio/src/officer-bridge';
import { EventBus } from './studio/src/core/event-bus';
import JSZip from 'jszip';

const events=new EventBus(), seen:Array<[string,unknown]>=[];
const saved=vi.fn(async()=>undefined), execute=vi.fn(()=>({ok:true})), zoom=vi.fn();
let dirty=true, loss=0;
const scrollTop=vi.fn();
const host={ready:Promise.resolve(),eventBus:events,
  wasm:{withPortableMetrics:<T>(operation:()=>T)=>operation(),pageCount:1,fileName:'견적.hwpx',requiresPasswordForSave:false,getDocumentInfo:()=>({encrypted:false}),getSourceFormat:()=> 'hwpx',getPageInfo:()=>({width:1122.52,height:793.70}),renderPageSvgWithProfile:()=>'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><text onclick="bad()" font-family="Noto Sans KR">견적</text><image href="https://invalid.example/pixel"/></svg>',exportHwpxWithReport:vi.fn(()=>({bytes:new Uint8Array([1,2]),contentLoss:{count:loss,losses:loss?[{}]:[]}})),exportHwpWithReport:vi.fn(()=>({bytes:new Uint8Array([3,4]),contentLoss:{count:0,losses:[]}}))},
  getContext:()=>({isDirty:dirty,canUndo:true,canRedo:false,hasSelection:false,inTable:false,zoom:1}),
  input:()=>({getCharProperties:()=>({bold:true}),getParaProperties:()=>({}),flushDeferredPaginationIfNeeded:()=>{},hasDeferredPaginationPending:()=>false}),
  viewport:()=>({setZoom:zoom,setScrollTop:scrollTop}),automation:{execute},load:vi.fn(),create:vi.fn(),saved,refreshDocumentStatus:vi.fn()};
let bridge: ReturnType<typeof installOfficerBridge>;
beforeAll(async()=>{
  bridge=installOfficerBridge(host as unknown as Parameters<typeof installOfficerBridge>[0]);bridge.subscribe((event,payload)=>seen.push([event,payload]));await bridge.ready;
});
beforeEach(()=>{dirty=true;loss=0;seen.length=0;saved.mockClear();execute.mockReset().mockReturnValue({ok:true});zoom.mockClear();host.load.mockReset();host.create.mockReset();host.wasm.exportHwpWithReport.mockClear();host.wasm.exportHwpxWithReport.mockClear();document.body.replaceChildren();});
describe('Officer 로컬 HWP 브리지',()=>{
  it('가로 용지의 실제 mm 크기를 전달한다',async()=>{expect((await bridge.context()).page).toEqual({width:297,height:210});});
  it('내보낸 뒤 편집한 버전에는 저장 완료를 적용하지 않는다',async()=>{
    const result=await bridge.export('hwpx');events.emit('document-changed');expect(await bridge.notifySaved(result.revision)).toBe(false);expect(saved).not.toHaveBeenCalled();
    expect(await bridge.notifySaved((await bridge.context()).revision)).toBe(true);expect(saved).toHaveBeenCalledOnce();
  });
  it('내용 손실 보고가 있으면 바이트를 반환하지 않는다',async()=>{loss=2;await expect(bridge.export('hwpx')).rejects.toThrow('2건');});
  it('실행 불가능한 명령을 호출자에게 오류로 전달한다',async()=>{execute.mockReturnValue({ok:false,message:'표 밖에서는 실행할 수 없습니다.'} as never);await expect(bridge.command('table:merge')).rejects.toThrow('표 밖');});
  it('Ctrl+S와 숫자패드 확대를 전달하고 대화상자가 열리면 막는다',()=>{
    const key=(code:string,key:string)=>document.dispatchEvent(new KeyboardEvent('keydown',{code,key,ctrlKey:true,cancelable:true,bubbles:true}));
    expect(key('KeyS','s')).toBe(false);expect(key('NumpadAdd','+')).toBe(false);expect(seen).toContainEqual(['shortcut','save']);expect(seen).toContainEqual(['shortcut','zoomIn']);
    const dialog=document.createElement('div');dialog.className='modal-overlay';document.body.append(dialog);seen.length=0;key('KeyO','o');expect(seen.filter(([event])=>event==='shortcut')).toHaveLength(0);
  });
  it('Cmd Enter는 변경 적용으로 전달하되 IME와 대화상자에서는 가로채지 않는다',async()=>{
    const before=(await bridge.context()).revision;
    const key=(options:KeyboardEventInit={})=>{const event=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',metaKey:true,cancelable:true,bubbles:true,...options});document.dispatchEvent(event);return event;};
    expect(key().defaultPrevented).toBe(false);expect(seen.filter(([event])=>event==='shortcut')).toHaveLength(0);
    await bridge.setAiReviewActive(true);
    expect(key().defaultPrevented).toBe(true);expect(seen).toContainEqual(['shortcut','aiApply']);seen.length=0;
    expect(key({isComposing:true}).defaultPrevented).toBe(false);
    document.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));expect(key().defaultPrevented).toBe(false);
    document.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    document.body.innerHTML='<dialog open></dialog>';expect(key().defaultPrevented).toBe(false);
    expect(seen.filter(([event])=>event==='shortcut')).toHaveLength(0);expect((await bridge.context()).revision).toBe(before);await bridge.setAiReviewActive(false);
  });
  it('문서 드롭을 막되 PNG 드롭은 내부 편집기로 통과시킨다',()=>{
    const drop=(name:string)=>{const event=new Event('drop',{cancelable:true,bubbles:true});Object.defineProperty(event,'dataTransfer',{value:{files:[new File(['data'],name)]}});document.dispatchEvent(event);return event;};
    expect(drop('other.hwpx').defaultPrevented).toBe(true);expect(seen).toContainEqual(['error','문서는 파일 > 열기로 여세요.']);expect(drop('pixel.png').defaultPrevented).toBe(false);
  });
  it('확대는 10~500% 범위로 제한한다',async()=>{await bridge.setZoom(100);await bridge.setZoom(.001);await bridge.setZoom(NaN);expect(zoom.mock.calls).toEqual([[5],[.1]]);});
  it('처음만 첫 줄을 보이고 이후 확대는 읽던 위치를 기준으로 한다',async()=>{
    await bridge.newDocument('hwpx');
    scrollTop.mockClear();
    await bridge.setZoom(.9);await bridge.setZoom(1.1);
    expect(zoom.mock.calls).toEqual([[.9,{x:.5,y:0}],[1.1]]);
    expect(scrollTop).toHaveBeenCalledExactlyOnceWith(0);
  });
  it.each(['hwp','hwpx'] as const)('새 %s 문서는 한 번 생성하고 첫 저장까지 재변환·재파싱하지 않는다',async format=>{
    const state=await bridge.newDocument(format);
    expect(state.sourceFormat).toBe(format);expect(host.wasm.fileName).toBe(`문서1.${format}`);
    expect(host.refreshDocumentStatus).toHaveBeenCalled();
    expect(host.create).toHaveBeenCalledOnce();expect(host.load).not.toHaveBeenCalled();
    expect(host.wasm.exportHwpWithReport).not.toHaveBeenCalled();expect(host.wasm.exportHwpxWithReport).not.toHaveBeenCalled();
    const saved=await bridge.export(format);expect(saved.format).toBe(format);
    expect(saved.bytes).toEqual(new Uint8Array(format==='hwp'?[3,4]:[1,2]));
  });
  it('새 문서 이후 파일을 열면 실제 원본 형식과 로딩 시간을 보고한다',async()=>{
    await bridge.newDocument('hwp');const zip=new JSZip();zip.file('Contents/section0.xml','<section/>');const bytes=await zip.generateAsync({type:'uint8array'});
    const state=await bridge.load(bytes,'실제 원본.hwpx');
    expect(state.sourceFormat).toBe('hwpx');expect(host.load).toHaveBeenCalledWith(bytes,'실제 원본.hwpx');
    expect(Number(document.documentElement.getAttribute('data-officer-load-ms'))).toBeGreaterThanOrEqual(0);
    const phases=JSON.parse(document.documentElement.getAttribute('data-officer-load-phases')!);
    expect(phases).toEqual({protectionMs:expect.any(Number),parseRenderMs:expect.any(Number)});
  });
  it('생성·렌더링 실패를 숨기거나 성공 시간으로 기록하지 않는다',async()=>{
    await bridge.newDocument('hwpx');const time=document.documentElement.getAttribute('data-officer-load-ms');
    host.create.mockRejectedValueOnce(new Error('페이지 렌더링 실패'));
    await expect(bridge.newDocument('hwp')).rejects.toThrow('페이지 렌더링 실패');
    expect((await bridge.context()).sourceFormat).toBe('hwpx');expect(document.documentElement.getAttribute('data-officer-load-ms')).toBe(time);
    const zip=new JSZip();zip.file('Contents/section0.xml','<section/>');host.load.mockRejectedValueOnce(new Error('문서 초기화 실패'));
    await expect(bridge.load(await zip.generateAsync({type:'uint8array'}),'other.hwpx')).rejects.toThrow('문서 초기화 실패');
    expect(document.documentElement.getAttribute('data-officer-load-ms')).toBe(time);
  });
  it('인쇄 HTML은 폰트를 data URI로 포함하고 원격 이미지 및 스크립트를 제거한다',async()=>{
    const fetcher=vi.fn(async()=>({ok:true,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer}));vi.stubGlobal('fetch',fetcher);
    try {const html=await bridge.printHtml();expect(fetcher).toHaveBeenCalledTimes(4);expect(html).toContain('data:font/woff2;base64,AQID');expect(html).toContain('297mm 210mm');expect(html).not.toContain('<script>');expect(html).not.toContain('onclick');expect(html).not.toContain('invalid.example');} finally {vi.unstubAllGlobals();}
  });
});

it('파일 단축키의 Shift를 보존하고 길게 누른 키와 조합 중 입력을 넘기지 않는다',()=>{
  const send=(key:string,code:string,options:KeyboardEventInit={})=>{
    const e=new KeyboardEvent('keydown',{key,code,metaKey:true,shiftKey:true,cancelable:true,bubbles:true,...options});
    document.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(send('ㅔ','KeyP')).toBe(true);
  expect(send('P','KeyP',{repeat:true})).toBe(true);
  expect(send('ㅐ','KeyO',{metaKey:false,ctrlKey:true})).toBe(true);
  expect(send('ㄴ','KeyS')).toBe(true);
  expect(send('p','KeyP',{shiftKey:false})).toBe(true);
  expect(send('N','KeyN')).toBe(false);
  expect(send('ㅔ','KeyP',{isComposing:true})).toBe(false);
  expect(send(')','Digit0')).toBe(false);
  expect(seen.filter(([event])=>event==='shortcut').map(([,value])=>value)).toEqual(['studio','recent','saveAs','print']);
});
it('표 계산용 보조 키는 저장과 인쇄를 실행하지 않는다',()=>{
  const send=(code:string,options:KeyboardEventInit={})=>{
    const e=new KeyboardEvent('keydown',{code,key:'ㄴ',metaKey:true,altKey:true,bubbles:true,cancelable:true,...options});
    document.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(send('KeyS')).toBe(true);
  expect(send('KeyP')).toBe(true);
  expect(send('KeyP',{repeat:true})).toBe(true);
  expect(execute.mock.calls).toEqual([['table:block-sum'],['table:block-product']]);
  execute.mockReturnValue({ok:false});
  expect(send('KeyS')).toBe(false);
  expect(send('KeyP',{isComposing:true})).toBe(false);
  expect(execute).toHaveBeenCalledTimes(3);
  expect(seen.filter(([e])=>e==='shortcut')).toHaveLength(0);
});

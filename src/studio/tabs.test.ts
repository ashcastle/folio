import {expect,it,vi} from 'vitest';
import {projectLabel} from './catalog';
import {archiveBytes,archiveFiles} from './archive';
import {activeName,documentTabs,workspaceTabs,type State,StudioBridge} from './bridge';
import {tabAfterClose,photoTabPrefix,pendingRecovery,snapshotTabs,snapshotWorkspace,suggestedName,tabName,tabOutput,vectorCloseName} from './tabs';

it('suggests the source of a closing vector tab only for an unnamed native export',()=>{
  const placeholder='Untitled-1.vectorcraft';
  expect(vectorCloseName(placeholder,'진주.2.vectorcraft')).toBe('진주.2.vectorcraft');
  expect(vectorCloseName('제목 없음.vectorcraft','/a/folder/진주.svg')).toBe('진주.vectorcraft');
  expect(vectorCloseName(placeholder,'Untitled-9.vectorcraft')).toBe('Untitled-9.vectorcraft');
  expect(vectorCloseName(placeholder)).toBe(placeholder);
  expect(vectorCloseName('Untitled-1.svg','도면.vectorcraft')).toBe('Untitled-1.svg');
  expect(vectorCloseName('지정한 제목.vectorcraft','도면.vectorcraft')).toBe('지정한 제목.vectorcraft');
});
function multiple():State{
  return {active:true,name:'변경 내역.pdf',count:2,dirty:true,documentId:17,
    tabs:[{id:14,name:'변경 내역.pdf',revision:1,dirty:true},{id:17,name:'변경 내역.pdf',revision:1,dirty:true}]};
}

it('각 엔진의 새 문서 제목만 한글로 제안하고 실제 파일 이름과 다른 도구의 제목을 보존한다',()=>{
  const tab=multiple().tabs![0];
  for(const [tool,engine,title,ext] of [
    ['word','Document2','문서 교정 2','docx'],
    ['deck','Presentation11','슬라이드 디자인 11','pptx'],
    ['grid','Book1','데이터 분석 1','xlsx'],
  ] as const){
    expect(tabName(tool,{...tab,name:engine})).toBe(title+'.'+ext);
    expect(tabName(tool,{...tab,name:engine+'.'+ext})).toBe(engine+'.'+ext);
  }
  expect(tabName('word',{...tab,name:'Book1'})).toBe('Book1.docx');
  expect(tabName('word',{...tab,name:'Documentary'})).toBe('Documentary.docx');
});

it('제안 제목은 새 문서에서만 사용하고 직접 고친 파일명은 되돌리지 않는다',async()=>{
  const state=multiple();
  const port={postMessage:({op,seq}:{op:string;seq:number})=>queueMicrotask(()=>{
    api.reply({seq,value:op==='state'?structuredClone(state):{}});
  })} as MessagePort;
  const api=new StudioBridge(port,new AbortController().signal);
  await api.execute([{id:'file.new',params:{},suggestedTitle:'겨울 전시 2.1'.normalize('NFD')}]);
  const renamed=await api.state();
  expect(renamed.name).toBe('겨울 전시 2.1');
  expect(renamed.tabs!.map(t=>t.name)).toEqual(['변경 내역.pdf','겨울 전시 2.1']);
  state.documentId=14;
  expect((await api.state()).name).toBe('변경 내역.pdf');
  state.documentId=17;
  state.name=state.tabs![1].name='직접 저장.pdf';
  expect((await api.state()).name).toBe('직접 저장.pdf');
  state.name=state.tabs![1].name='변경 내역.pdf';
  expect((await api.state()).name).toBe('변경 내역.pdf');
});

it('이름과 수정 횟수가 같아도 열린 문서마다 다른 자동 복구 슬롯을 쓴다',()=>{
  const state=multiple(),saved=new Map<number,number>([[99,1]]);
  expect(pendingRecovery(state,saved)?.map(t=>t.id)).toEqual([17,14]);
  expect(saved.has(99)).toBe(false);
  saved.set(17,1);
  expect(pendingRecovery(state,saved)?.map(t=>t.id)).toEqual([14]);
  state.tabs![0].revision=null;
  expect(pendingRecovery(state,saved)).toEqual([]);
  state.tabs![1].revision=2;
  expect(pendingRecovery(state,saved)?.map(t=>t.id)).toEqual([17]);
});

it('내보내기 이름은 마지막에 읽은 파일과 현재 탭을 구별하고 경로를 노출하지 않는다',()=>{
  const state=multiple();
  expect(suggestedName(state,'금액.pdf','문서')).toBe('변경 내역.pdf');
  expect(activeName({name:'폴더\\초안\\입력.docx'.normalize('NFD')})).toBe('입력.docx');
  expect(tabName('word',{...state.tabs![0],name:'개인/작업 2.1'})).toBe('작업 2.1.docx');
  expect(tabName('pdf',{...state.tabs![0],name:'초안/추출 2-2.pdf'})).toBe('추출 2-2.pdf');
  expect(suggestedName({active:true,name:'Untitled'},'','3D 설계')).toBe('3D 설계');
  expect(suggestedName({active:true,name:'Untitled'},'Untitled','3D 설계')).toBe('3D 설계');
  expect(suggestedName({active:true,name:'Untitled'},'Untitled.sc','3D 설계')).toBe('Untitled.sc');
  const scene={active:true,workspace:{id:8,items:[{id:7,name:'이전',dirty:false},{id:8,name:'Untitled',dirty:true}]}};
  expect(suggestedName(scene,'이전.sc','3D 설계')).toBe('3D 설계');
  expect(suggestedName(scene,'이전.sc','3D 설계',(id,name)=>id===8&&name==='Untitled'?'장착판.sc':undefined)).toBe('장착판.sc');
  expect(suggestedName({active:true,name:'Untitled'},'영상.mp4','영상')).toBe('영상.mp4');
  expect(suggestedName({active:{id:1,name:'사진 2.psd',dirty:true,revision:2,width:1,height:1}},'사진.psd','사진')).toBe('사진 2.psd');
});

it('문서 번호가 잘못되거나 보관 중에 내용이 바뀌면 전체 작업을 중단한다',async()=>{
  const state=multiple();
  expect(()=>documentTabs({...state,documentId:42})).toThrow();
  expect(()=>documentTabs({...state,count:3})).toThrow();
  expect(()=>documentTabs({...state,tabs:[state.tabs![0],state.tabs![0]],documentId:14})).toThrow();
  const capture=vi.fn(async (_f:string,_include:boolean,id:number)=>({bytes:Uint8Array.of(id).buffer,sources:[]}));
  const after=vi.fn(async()=>structuredClone(state));
  const api={capture,state:after} as unknown as StudioBridge;
  const outputs=await snapshotTabs('pdf',api,state,vi.fn());
  expect(outputs.map(o=>new Uint8Array(o.bytes)[0])).toEqual([14,17]);
  expect(outputs.map(o=>o.name)).toEqual(['변경 내역.pdf','변경 내역.pdf']);
  const zip=archiveFiles(outputs);
  expect(zip.map(o=>o.name)).toEqual(['001 변경 내역.pdf','002 변경 내역.pdf']);
  expect(zip[1].bytes).toBe(outputs[1].bytes);
  expect(()=>archiveFiles([{name:'비었음.pdf',bytes:new ArrayBuffer(0)}])).toThrow(/빈 문서/);
  expect(()=>archiveFiles([])).toThrow(/100개/);
  const updated=multiple();
  updated.tabs![1].revision=2;
  after.mockResolvedValueOnce(updated);
  await expect(snapshotTabs('pdf',api,state,vi.fn())).rejects.toThrow(/바뀌었습니다/);
  capture.mockRejectedValueOnce(Error('두 번째 문서가 닫혔습니다.'));
  await expect(snapshotTabs('pdf',api,state,vi.fn())).rejects.toThrow(/닫혔습니다/);
  await tabOutput('pdf',api,state.tabs![1],true);
  expect(capture).toHaveBeenLastCalledWith('pdf',false,17,true);
  capture.mockClear();
  await expect(tabOutput('word',api,{...state.tabs![0],revision:null})).rejects.toThrow(/보호된/);
  expect(capture).not.toHaveBeenCalled();
});

it('ZIP의 상대 경로, 정규화된 한글 중복과 최종 크기를 작업자 실행 전에 검사한다',async()=>{
  const row=(name:string)=>({name,bytes:new ArrayBuffer(8)});
  const {signal}=new AbortController();
  for(const name of ['../보고서.pdf','/다른.pdf','사진/이름.jpg','640px/../다른.jpg','640px/자료/이름.jpg','Original/../사진.png','Original/폴더/사진.png','Originalx/사진.png']){
    await expect(archiveBytes([row(name)],signal,2048)).rejects.toThrow(/이름/);
  }
  const korean='1920px/한글.jpeg';
  await expect(archiveBytes([row(korean),row(korean.normalize('NFD'))],signal,2048)).rejects.toThrow(/이름/);
  await expect(archiveBytes([row(korean)],signal,40)).rejects.toThrow(/용량/);
});

it('일괄 저장 중 창을 닫으면 ZIP 작업자를 즉시 정리한다',async()=>{
  const job=new AbortController(),terminate=vi.fn(),postMessage=vi.fn();
  vi.stubGlobal('Worker',class {terminate=terminate;postMessage=postMessage;});
  try{
    const bytes=new ArrayBuffer(128),copy=new ArrayBuffer(32),files=[{name:'원본/장면.jpg',bytes},{name:'Original/장면.jpg',bytes:copy}];
    const result=archiveBytes(files,job.signal,4096);
    expect(postMessage).toHaveBeenCalledWith(files,[bytes,copy]);
    job.abort();
    await expect(result).rejects.toMatchObject({name:'AbortError'});
    expect(terminate).toHaveBeenCalledTimes(1);
    await expect(archiveBytes(files,job.signal,4096)).rejects.toMatchObject({name:'AbortError'});
    expect(postMessage).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllGlobals();}
});

it('창작 도구는 포커스가 없거나 식별자가 겹치는 탭 목록을 신뢰하지 않는다',()=>{
  const item={name:'같은 이름',id:9,dirty:false};
  expect(workspaceTabs({workspace:{id:9,items:[]}})).toBeUndefined();
  for(const data of [{id:5,items:[item]},{id:9,items:[item,item]},{id:-1,items:[{...item,id:-1}]}])
    expect(()=>workspaceTabs({workspace:data})).toThrow();
});
it.each([false,true])('일괄 보관은 이름이 같은 시안도 구분하고 오류가 나도 원래 탭을 복원한다 (오류 %s)',async fail=>{
  const items=[9,3,15].map(id=>({name:'같은 이름.svg',id,dirty:true}));
  let selected=3;
  const state=()=>({workspace:{id:selected,items},active:true,revision:1});
  const api={
    tab:vi.fn(async(action:string,id:number)=>{expect(action).toBe('select');selected=id;return state();}),
    capture:vi.fn(async()=>{
      if(fail&&selected===15)throw Error('capture error');
      return {bytes:Uint8Array.of(selected).buffer,sources:[]};
    }),
    state:vi.fn(async()=>state())
  } as unknown as StudioBridge;
  const result=snapshotWorkspace('vector',api,state(),vi.fn());
  if(fail)await expect(result).rejects.toThrow('capture error');
  else{
    const files=await result;
    expect(files.map(f=>new Uint8Array(f.bytes)[0])).toEqual([9,3,15]);
    expect(files.map(f=>f.name)).toEqual(Array(3).fill('같은 이름.vectorcraft'));
  }
  expect(selected).toBe(3);
});

it('uses the same readable project name for a restored tab, shelf row and status message',()=>{
  for(const suffix of ['pcraft','tcraft','mcraft','figcraft','designcraft','vectorcraft','anicraft','scraftz','scraft','deckcraft','solidcraft']){
    expect(projectLabel('2026.12. 제안서.'+suffix.toUpperCase())).toBe('2026.12. 제안서');
  }
  for(const name of ['Craft 노트.pdf','2026.12.xlsx','명함.figcraft.png','craft','보고서.artcraft','.pcraft','file.sc']){
    expect(projectLabel(name)).toBe(name);
  }
});

it('마스크·채널 편집 대상은 사진 탭의 표시명에만 붙는다',()=>{
  for(const [target,caption]of [['quickMask','빠른 마스크'],['color','색상 채널'],['alpha','알파 채널'],
    ['filterMask','필터 마스크'],['layerMask','레이어 마스크'],['vectorMask','벡터 마스크']]as const){
    const workspace={id:8,paintTarget:target,items:[{id:8,name:'홍보 시안.psd',dirty:true}]};
    expect(photoTabPrefix('photo',workspaceTabs({workspace})?.paintTarget)).toBe(caption+' · ');
    expect(photoTabPrefix('vector',target)).toBe('');
    expect(workspace.items[0].name).toBe('홍보 시안.psd');
  }
  expect(photoTabPrefix('photo',null)).toBe('');
});

it('retains the active document after a position-based tab is removed, but never reuses a missing UID',()=>{
  const set=(id:number,...ids:number[])=>({id,items:ids.map(id=>({id,name:'Design',dirty:false}))});
  for(const tool of ['cad','solid'] as const){
    expect(tabAfterClose(tool,set(2,0,1,2),set(0,0,1),0,false)).toEqual({closed:true,dismissed:false,restore:1});
    expect(tabAfterClose(tool,set(0,0,1,2),set(1,0,1),2,false)).toEqual({closed:true,dismissed:false,restore:0});
    expect(tabAfterClose(tool,set(1,0,1,2),set(1,0,1),1,false)).toEqual({closed:true,dismissed:false});
    expect(tabAfterClose(tool,set(2,0,1,2),set(1,0,1),0,false)).toEqual({closed:true,dismissed:false});
  }
  expect(tabAfterClose('word',set(14,11,14,13),set(12,11,12),13,false)).toEqual({closed:false,dismissed:false});
  expect(tabAfterClose('photo',set(14,11,14,13),set(11,11,14,13),13,true)).toEqual({closed:false,dismissed:false});
  expect(tabAfterClose('grid',set(31,31,7,16),set(7,31,7),16,true)).toEqual({closed:true,dismissed:false,restore:31});
  expect(tabAfterClose('vector',set(31,31,7,16),set(16,31,7,16),16,true)).toEqual({closed:false,dismissed:true,restore:31});
  expect(tabAfterClose('deck',set(31,31,7,16),set(16,31,7,16),16,false)).toEqual({closed:false,dismissed:false});
});

// @vitest-environment jsdom
import {afterEach,describe,expect,it,onTestFinished,vi} from 'vitest';
import {decodeMarkdown,encodeMarkdown,applyMarkdownTools,markdownContext,markdownReview} from './markdown-model';
import {MarkdownEditor,markdownHtml} from './markdown-editor';
import {setLanguage} from './ui-language';
import {aiWorkbenchInstruction} from './ai-workbench';
import {requestAiPlan,aiToolDefinitions} from './ai';
import {saveBrowserFile} from './browser-files';
const bytes=(s:string)=>new TextEncoder().encode(s);
const tool=(from:number,to:number,expected:string,text:string)=>({name:'replace_markdown',arguments:{from,to,expected,text}});
function make(source=''){
 const host=document.createElement('section');document.body.append(host);const onState=vi.fn(),onError=vi.fn(),onAi=vi.fn();const editor=new MarkdownEditor(host,{onState,onError,onAi});onTestFinished(()=>editor.destroy());editor.load(bytes(source));return {editor,host,onState,onError,onAi};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();document.body.replaceChildren();});
describe('Markdown 원문과 AI 범위',()=>{
 it('이전 문서가 제거된 뒤 도착한 선택 이벤트를 무시한다',()=>{
   const {host,onState}=make('한글');
   const input=host.querySelector('textarea')!;
   onState.mockClear();
   input.dispatchEvent(new Event('select'));
   expect(onState).toHaveBeenCalledTimes(1);
   host.remove();
   input.dispatchEvent(new Event('select'));
   expect(onState).toHaveBeenCalledTimes(1);
 });
 it('수정하지 않은 원본 BOM과 혼합 개행을 바이트 그대로 저장한다',()=>{const original=bytes('\ufeff# 제목\r\n\r\n본문  \n');const file=decodeMarkdown(original);expect(encodeMarkdown(file,file.source)).toEqual(original);expect(new TextDecoder().decode(encodeMarkdown(file,file.source+'추가'))).toContain('# 제목\r\n');});
 it.each(['utf-16le','utf-16be'] as const)('%s 한글과 emoji를 편집 저장하고 다시 읽는다',encoding=>{const f=decodeMarkdown(bytes('안녕 😀'));f.encoding=encoding;const encoded=encodeMarkdown(f,f.source+'!');expect(decodeMarkdown(encoded).source).toBe('안녕 😀!');});
 it('선택한 부분 밖의 비공개 내용은 전송하지 않는다',()=>{const s={source:'비공개\n다듬을 부분\n뒤의 비공개',scope:{from:4,to:10}};const c=markdownContext(s);expect(c.text).toBe('다듬을 부분');expect(JSON.stringify(c)).not.toContain('비공개');});
 it('여러 교체를 원래 위치 기준으로 적용하고 나머지 문법을 보존한다',()=>{const snapshot={source:'# 제목\n\n**원문**과 `코드`\n끝',scope:{from:0,to:22}};const from=snapshot.source.indexOf('원문'),end=snapshot.source.indexOf('끝');expect(applyMarkdownTools(snapshot,[tool(from,from+2,'원문','수정된 원문'),tool(end,end+1,'끝','마침')])).toBe('# 제목\n\n**수정된 원문**과 `코드`\n마침');expect(markdownReview(snapshot,[tool(from,from+2,'원문','교정')])[0].before).toBe('원문');});
 it('범위 이탈, 틀린 원문, 겹친 수정, emoji 분할을 거부한다',()=>{const s={source:'앞문😀뒤문',scope:{from:2,to:6}};expect(()=>applyMarkdownTools(s,[tool(0,1,'앞','a')])).toThrow('범위');expect(()=>applyMarkdownTools(s,[tool(2,4,'다름','a')])).toThrow('원문');expect(()=>applyMarkdownTools(s,[tool(2,4,'😀','a'),tool(3,4,'\ude00','b')])).toThrow();expect(()=>applyMarkdownTools(s,[tool(3,4,'\ude00','a')])).toThrow('문자');});
 it('AI 스키마와 질문 모드 지시가 일치하고 원문 지시는 자동 승격하지 않는다',()=>{expect(aiToolDefinitions('markdown').map(t=>t.function.name)).toEqual(['replace_markdown','read_document','search_document','recall_memory']);expect(aiWorkbenchInstruction('설명해 줘','ask','금액 유지')).toContain('calls는 빈 배열');expect(aiWorkbenchInstruction('교정','edit','')).toContain('검토 전');});
 it('브라우저에서 .md 원본 핸들에 원문 바이트를 저장한다',async()=>{const stream={write:vi.fn(),close:vi.fn(),abort:vi.fn()};const handle={name:'readme.md',getFile:vi.fn(),createWritable:vi.fn(async()=>stream)};await saveBrowserFile(bytes('# 한글'),{handle,suggestedName:'readme.md'});expect(stream.write).toHaveBeenCalledWith(bytes('# 한글'));expect(stream.close).toHaveBeenCalledOnce();});
 it('AI Markdown 요청은 허용된 도구만 전송하며 반환된 교체를 검증한다',async()=>{const call=tool(0,2,'문장','수정');const fetch=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>new Response(JSON.stringify({choices:[{message:{tool_calls:[{type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}]}}]}),{headers:{'Content-Type':'application/json'}}));vi.stubGlobal('fetch',fetch);const result=await requestAiPlan({endpoint:'https://example.com/v1',model:'test',apiKey:'test',instruction:'교정',context:JSON.stringify({text:'문장',scope:{from:0,to:2}}),mode:'markdown'});expect(result.calls).toEqual([call]);expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).tools[0].function.name).toBe('replace_markdown');});
});
describe('Markdown 읽기와 편집',()=>{
 it.each(['Win32','Linux x86_64','MacIntel'])('%s에서 같은 Markdown 편집기의 언어를 왕복해도 문서와 선택을 보존한다',async platform=>{
   const mocked=vi.spyOn(navigator,'platform','get').mockReturnValue(platform);
   onTestFinished(()=>{mocked.mockRestore();setLanguage('ko',false);});
   const source='# 저장\n\n## 읽기\n\n[편집](https://example.com "다음 찾기") · ⌘K\n\n- [ ] 닫기';
   const {host,editor}=make(source);
   const outline=host.querySelector<HTMLElement>('.md-outline')!;
   const search=host.querySelector<HTMLInputElement>('.md-search')!;
   const prev=host.querySelector<HTMLButtonElement>('[data-md-command=prev]')!;
   const next=host.querySelector<HTMLButtonElement>('[data-md-command=find]')!;
   const ai=host.querySelector<HTMLButtonElement>('[data-md-command=ai]')!;
   const modifier=platform==='MacIntel'?'⌘':'Ctrl+';
   const check=(en:boolean)=>{
     expect(host.querySelector('[data-md-view=read]')!.textContent).toBe(en?'Read':'읽기');
     expect(host.querySelector('[data-md-view=split]')!.textContent).toBe(en?'Split':'나란히');
     expect(ai.textContent).toBe((en?'Ask AI about selection':'선택한 부분 AI')+' · '+modifier+'K');
     expect([prev.title,next.title]).toEqual(en?['Find previous (Shift+Enter)','Find next (Enter)']:['이전 찾기 (Shift+Enter)','다음 찾기 (Enter)']);
     expect(search.placeholder).toBe(en?'Search document':'문서에서 찾기');
     expect(host.querySelector('.md-note')!.textContent).toBe(en
       ?'Saves as Markdown. Remote images open as links.':'Markdown 원문으로 저장됩니다. 외부 그림은 링크로 엽니다.');
     expect([host.querySelector('[role=group]')!,prev,next,search,editor.input,editor.preview,outline].map(el=>el.getAttribute('aria-label')))
       .toEqual(en?['Markdown view','Find previous','Find next','Find in Markdown','Markdown source','Markdown preview','Markdown outline']
         :['Markdown 보기','이전 찾기','다음 찾기','Markdown에서 찾기','Markdown 원문','Markdown 읽기','Markdown 목차']);
   };
   editor.focusRange(2,4);search.value='저장';
   const state=editor.state,heading=editor.preview.querySelector('h1'),preview=editor.preview.innerHTML,toc=outline.innerHTML;
   check(false);
   for(const lang of ['en','ko'] as const){
     setLanguage(lang,false);await Promise.resolve();
     check(lang==='en');
     expect(editor.input.value).toBe(source);expect(editor.export().bytes).toEqual(bytes(source));
     expect(editor.state).toEqual(state);expect(search.value).toBe('저장');
     expect(editor.preview.querySelector('h1')).toBe(heading);expect(editor.preview.innerHTML).toBe(preview);
     expect(outline.innerHTML).toBe(toc);
   }
   for(const lang of ['en','ko'] as const){
     editor.load(new Uint8Array());setLanguage(lang,false);editor.load(bytes(source));
     check(lang==='en');
     expect(editor.preview.innerHTML).toBe(preview);expect(outline.innerHTML).toBe(toc);
   }
 });
 it('영문에서 시작한 모바일 Markdown도 검색 결과와 도구의 언어를 되돌리고 메타데이터는 원문으로 둔다',async()=>{
   document.documentElement.classList.add('android');
   onTestFinished(()=>{document.documentElement.classList.remove('android');setLanguage('ko',false);});
   setLanguage('en',false);
   const source='---\ntitle: 문서 정보\n---\n# 목차';
   const {host,editor}=make(source);
   expect(host.querySelector('[data-md-command=ai]')!.textContent).toBe('Ask AI');
   expect(host.querySelector('.md-metadata summary')!.textContent).toBe('Document info');
   const metadata=host.querySelector('.md-metadata pre')!,copy=metadata.querySelector<HTMLButtonElement>('.md-copy')!;
   expect(metadata.firstChild!.textContent).toBe('title: 문서 정보');
   const writeText=vi.fn().mockResolvedValue(undefined);
   vi.stubGlobal('navigator',{platform:navigator.platform,clipboard:{writeText}});
   expect(copy.textContent).toBe('Copy');copy.click();await Promise.resolve();
   expect(writeText).toHaveBeenCalledExactlyOnceWith('title: 문서 정보');
   expect(copy.textContent).toBe('Copied');
   const search=host.querySelector<HTMLInputElement>('.md-search')!;
   search.value='열기';host.querySelector<HTMLButtonElement>('[data-md-command=find]')!.click();
   expect(host.querySelector('.md-matches')!.textContent).toBe('No results');
   setLanguage('ko',false);
   expect(host.querySelector('.md-matches')!.textContent).toBe('결과 없음');
   expect(host.querySelector('[data-md-command=ai]')!.textContent).toBe('선택 영역 AI');
   expect(host.querySelector('.md-note')!.textContent).toBe('Markdown 원문으로 저장됩니다. 외부 그림은 링크로 엽니다.');
   expect(search.value).toBe('열기');expect(editor.export().bytes).toEqual(bytes(source));
   expect(host.querySelector('.md-metadata pre')).toBe(metadata);
   expect(copy.textContent).toBe('복사됨');
   expect(host.querySelector('.md-metadata summary')!.textContent).toBe('문서 정보');
 });
 it('읽기와 원문에서 자모가 분리된 한글을 찾고 실행 취소 후 범위를 다시 계산한다',()=>{
   const raw='닭값'.normalize('NFD');
   const {host,editor}=make('앞😀'+raw+' 뒤 닭값');
   const field=host.querySelector<HTMLInputElement>('.md-search')!;
   const next=()=>host.querySelector<HTMLButtonElement>('[data-md-command=find]')!.click();
   field.value='닭값';field.dispatchEvent(new Event('input'));next();
   expect(host.querySelector('.md-matches')?.textContent).toBe('1 / 2');
   editor.setView('edit');next();
   expect(editor.selection()).toEqual({from:3,to:9});
   next();expect(editor.selection()).toEqual({from:12,to:14});
   editor.apply('닭값');next();expect(editor.selection()).toEqual({from:0,to:2});
   editor.command('undo');next();
   expect(host.querySelector('.md-matches')?.textContent).toBe('1 / 2');
   expect(editor.selection()).toEqual({from:3,to:9});
   expect(editor.export().bytes).toEqual(bytes('앞😀'+raw+' 뒤 닭값'));
 });
 it('읽기 중 굵은 글자 경계를 넘어 검색해도 보기 방식과 원문은 그대로 유지된다',()=>{
   const original='# 회의**자료**\n\n회의자료를 확인합니다.';
   const {host,editor}=make(original);
   const search=host.querySelector<HTMLInputElement>('.md-search')!;
   const step=(shiftKey=false)=>search.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey,bubbles:true}));
   search.value='회의자료';search.dispatchEvent(new Event('input'));
   step();
   expect(host.querySelector('.md-matches')?.textContent).toBe('1 / 2');
   step(true);
   expect(host.querySelector('.md-matches')?.textContent).toBe('2 / 2');
   expect(host.dataset.view).toBe('read');
   expect(editor.source).toBe(original);
   expect(editor.state.dirty).toBe(false);
   editor.load(bytes('바뀐 파일'));
   expect(host.querySelector('.md-matches')?.textContent).toBe('');
 });
 it('원문 편집 중에는 문자를 그대로 검색하고 찾은 위치를 선택한다',()=>{
   const {host,editor}=make('앞 [A] 뒤 [a]');
   editor.setView('edit');
   const field=host.querySelector<HTMLInputElement>('.md-search')!;
   field.value='[a]';field.dispatchEvent(new Event('input'));
   host.querySelector<HTMLButtonElement>('[data-md-command=find]')!.click();
   expect(editor.selection()).toEqual({from:2,to:5});
   host.querySelector<HTMLButtonElement>('[data-md-command=prev]')!.click();
   expect(editor.selection()).toEqual({from:8,to:11});
   expect(host.dataset.view).toBe('edit');
 });
 it('인쇄본의 할 일에는 글머리표와 버튼 없이 체크 상태를 한 번만 표시한다',async()=>{
   const {editor,host}=make('- [x] 확인\n- [ ] 전달\n- 일반 항목');
   const doc=new DOMParser().parseFromString(await editor.printHtml(),'text/html');
   expect(doc.querySelector('input,button')).toBeNull();
   expect([...doc.querySelectorAll('li.md-task')].map(item=>item.textContent?.trim())).toEqual(['☑ 확인','☐ 전달']);
   expect(doc.querySelector('li:not(.md-task)')?.textContent).toBe('일반 항목');
   expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(2);
 });
 it('읽기 화면에서 고유한 문구를 선택하면 정확한 원문 범위를 AI에 연결한다',()=>{
   const {editor,host,onAi}=make('앞의 내용\n\n**선택할 문장**\n\n뒤의 내용');
   const range=document.createRange();range.selectNodeContents(editor.preview.querySelector('strong')!);
   window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
   host.querySelector<HTMLButtonElement>('[data-md-command=ai]')!.click();
   const {from,to}=editor.selection();
   expect(editor.source.slice(from,to)).toBe('선택할 문장');expect(onAi).toHaveBeenCalledOnce();
 });
 it('반복되는 미리보기 선택은 임의로 원문 범위를 지정하지 않는다',()=>{
   const {editor,host,onAi,onError}=make('반복\n\n반복');
   const range=document.createRange();range.selectNodeContents(editor.preview.querySelector('p')!);
   window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
   host.querySelector<HTMLButtonElement>('[data-md-command=ai]')!.click();
   expect(onAi).not.toHaveBeenCalled();expect(onError).toHaveBeenCalledOnce();expect(host.dataset.view).toBe('split');
 });
 it('작은 화면에서 목차를 여닫고 문서를 바꾸면 이전 검색어와 빈 목차를 숨긴다',()=>{
   vi.stubGlobal('innerWidth',390);
   const {editor,host}=make('# 시작');
   const button=host.querySelector<HTMLButtonElement>('[data-md-command=outline]')!;
   const nav=host.querySelector('nav')!,search=host.querySelector<HTMLInputElement>('.md-search')!;
   expect(nav.hidden).toBe(true);button.click();expect(nav.hidden).toBe(false);
   const heading=editor.preview.querySelector('h1')!;heading.scrollIntoView=vi.fn();
   nav.querySelector('button')!.click();expect(nav.hidden).toBe(true);expect(heading.scrollIntoView).toHaveBeenCalled();
   search.value='이전 검색';editor.load(bytes('제목 없는 문서'));
   expect(search.value).toBe('');expect(button.disabled).toBe(true);expect(nav.hidden).toBe(true);
 });
 it('표·체크리스트·코드·인용문·front matter를 렌더링하고 원문을 유지한다',()=>{const source='---\ntitle: 문서\n---\n\n# 제목\n\n> 인용\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- [ ] 할 일\n\n```ts\nconst x=1;\n```';const {host,editor}=make(source);expect(host.querySelector('h1')?.textContent).toBe('제목');expect(host.querySelector('table')).not.toBeNull();expect(host.querySelector('.md-metadata')?.textContent).toContain('title: 문서');expect(host.querySelector('blockquote')?.textContent).toContain('인용');expect(host.querySelector('pre code')?.textContent).toContain('const x=1');expect(editor.source).toBe(source);});
 it('스크립트·이벤트·외부 그림을 실행하거나 자동으로 요청하지 않는다',()=>{const {host}=make('<img src="https://evil.example/x" onerror="alert(1)">\n\n![밖](https://example.com/a.png)\n\n[나쁜 링크](javascript:alert(1))\n\n<script>alert(1)</script>');expect(host.querySelector('article img')).toBeNull();expect(host.querySelector('script')).toBeNull();expect(host.querySelector('[onerror]')).toBeNull();expect(host.querySelector('a[href^="javascript"]')).toBeNull();expect(host.querySelector('article')?.textContent).toContain('외부 그림 열기');});
 it('코드 안의 가짜 체크박스는 건드리지 않고 실제 할 일만 수정한다',()=>{const original='```md\n- [ ] 가짜\n```\n\n- [ ] 진짜\n';const {editor,host}=make(original);const checkbox=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;checkbox.checked=true;checkbox.dispatchEvent(new Event('change'));expect(editor.source).toBe(original.replace('- [ ] 진짜','- [x] 진짜'));editor.command('undo');expect(editor.source).toBe(original);editor.command('redo');expect(editor.source).toContain('- [x] 진짜');});
 it('한글 조합 중에는 Enter·Tab·실행취소를 가로채거나 복구 저장하지 않는다',()=>{const {editor}=make('한');editor.input.dispatchEvent(new CompositionEvent('compositionstart'));editor.input.value='한글';editor.input.dispatchEvent(new Event('input'));const enter=new KeyboardEvent('keydown',{key:'Enter',isComposing:true,cancelable:true});editor.input.dispatchEvent(enter);expect(enter.defaultPrevented).toBe(false);expect(editor.recovery()).toBeNull();expect(()=>editor.export()).toThrow('입력');editor.input.dispatchEvent(new CompositionEvent('compositionend'));expect(editor.state.dirty).toBe(true);editor.command('undo');expect(editor.source).toBe('한');});
 it('나란히 보기 전환이 선택을 보존하고 AI를 한 번에 실행 취소한다',()=>{const {editor}=make('문서 앞\n선택\n문서 뒤');editor.input.setSelectionRange(5,7);editor.setView('split');expect(editor.selection()).toEqual({from:5,to:7});editor.apply('수정된 내용');editor.command('undo');expect(editor.source).toBe('문서 앞\n선택\n문서 뒤');editor.command('redo');expect(editor.source).toBe('수정된 내용');});
 it('저장 중 새 입력이 있으면 수정됨을 유지하고 복구 문서는 별도로 저장해야 한다',()=>{const {editor}=make('원문');const first=editor.export();editor.apply('수정');expect(editor.notifySaved(first.revision)).toBe(false);editor.markRecovered();editor.command('undo');expect(editor.state.dirty).toBe(true);expect(editor.notifySaved(editor.state.revision)).toBe(true);expect(editor.state.dirty).toBe(false);});
 it('실제로 쓴 원문을 실행 취소와 다시 실행의 기준으로 삼고 다른 문서의 저장 완료는 무시한다',()=>{
   const {editor}=make('원문');
   editor.apply('수정');const saved=editor.export();editor.command('undo');
   expect(editor.notifySaved(saved.revision)).toBe(false);
   expect(editor.state.dirty).toBe(true);
   editor.command('redo');expect(editor.state.dirty).toBe(false);
   const next=editor.export();editor.command('undo');editor.command('redo');
   expect(editor.notifySaved(next.revision)).toBe(true);
   const prior=editor.export();editor.load(bytes('다른 문서'));
   expect(editor.notifySaved(prior.revision)).toBe(false);
   expect(editor.state.dirty).toBe(false);
 });
 it('목록 Enter는 다음 항목을 만들고 빈 항목 Enter는 목록을 끝낸다',()=>{const {editor}=make('1. 항목');editor.input.setSelectionRange(5,5);editor.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true}));expect(editor.source).toBe('1. 항목\n2. ');editor.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true}));expect(editor.source).toBe('1. 항목\n');});
 it('큰 내장 그림 다음의 한글과 할 일을 읽고 인쇄하며 원본 바이트를 보존한다',async()=>{
   const payload='data:image/png;base64,'+'aB21'.repeat(160000);
   const source='![겨울 풍경]('+payload+')\n\n- [ ] 인쇄 확인\n\n# 보고서 끝';
   const {host,editor}=make(source);
   const picture=host.querySelector('img');
   expect(picture?.getAttribute('src')?.length).toBe(payload.length);
   expect(picture?.getAttribute('alt')).toBe('겨울 풍경');
   expect(host.querySelector('h1')?.textContent).toBe('보고서 끝');
   const checkbox=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
   checkbox.click();
   const html=await editor.printHtml();
   expect(html.includes(payload)).toBe(true);
   expect(html).toContain('보고서 끝');
   expect(new TextDecoder().decode(editor.export().bytes)===source.replace('[ ]','[x]')).toBe(true);
 });
 it('코드 블록 속 이미지 표기를 실행하거나 큰 일반 텍스트의 인쇄 제한을 우회하지 않는다',async()=>{
   const src='![테스트](data:image/png;base64,'+'aB21'.repeat(2048)+')';
   const {host}=make('```\n'+src+'\n```');
   expect(host.querySelector('img')).toBeNull();
   expect(host.querySelector('code')?.textContent).toContain(src);
   await expect(make('가'.repeat(500001)).editor.printHtml()).rejects.toThrow('50만');
 });
 it('이전 문서에서 늦게 도착한 그림이 새 문서에 붙지 않는다',async()=>{let resolve:(s:string)=>void=()=>{};const host=document.createElement('div');const editor=new MarkdownEditor(host,{onState:()=>{},onError:()=>{},onAi:()=>{},resolveImage:()=>new Promise(r=>resolve=r)});onTestFinished(()=>editor.destroy());editor.load(bytes('![사진](old.png)'));editor.load(bytes('# 새 문서'));resolve('data:image/png;base64,aGVsbG8=');await Promise.resolve();expect(host.querySelector('img')).toBeNull();expect(host.querySelector('h1')?.textContent).toBe('새 문서');});
 it('읽기에서 편집한 체크리스트는 다시 열어도 보존된다',()=>{const {editor}=make('- [ ] 확인');editor.apply('- [x] 확인');const saved=editor.export();editor.load(saved.bytes);expect(editor.source).toBe('- [x] 확인');expect(editor.state.dirty).toBe(false);});
});

describe('원문 검색으로 지정하는 AI 변경',()=>{
 it('위치를 세지 않아도 고유한 원문을 교체하고 검토 위치를 찾는다',()=>{const s={source:'앞의 비공개\n고유한 문장\n뒤의 비공개',scope:{from:7,to:13}},calls=[{name:'replace_markdown',arguments:{expected:'고유한 문장',text:'교정한 문장'}}];expect(applyMarkdownTools(s,calls)).toBe('앞의 비공개\n교정한 문장\n뒤의 비공개');expect(markdownReview(s,calls)[0].anchorCall.arguments.from).toBe(7);});
 it('반복되는 문구는 임의로 첫 번째만 바꾸지 않는다',()=>{const s={source:'같은 문장\n같은 문장',scope:{from:0,to:11}};expect(()=>applyMarkdownTools(s,[{name:'replace_markdown',arguments:{expected:'같은 문장',text:'교정'}}])).toThrow('여러 곳');});
 it('빈 Markdown을 작성할 수 있고 다른 문서에는 빈 원문으로 삽입하지 않는다',()=>{expect(applyMarkdownTools({source:'',scope:{from:0,to:0}},[{name:'replace_markdown',arguments:{expected:'',text:'# 시작'}}])).toBe('# 시작');expect(()=>applyMarkdownTools({source:'본문',scope:{from:0,to:2}},[{name:'replace_markdown',arguments:{expected:'',text:'추가'}}])).toThrow();});
});

describe('원문에서 키보드로 편집하기',()=>{
  const key=(editor:MarkdownEditor,value:string,shiftKey=false)=>{
    const event=new KeyboardEvent('keydown',{key:value,shiftKey,cancelable:true,bubbles:true});
    editor.input.dispatchEvent(event);return event.defaultPrevented;
  };
  it('여러 줄을 선택하고 Tab을 눌러도 한글과 다음 줄을 남기고 한 번에 들여쓴다',()=>{
    const source='첫째\n- 한글\n- 두번째\n끝', {editor}=make(source);
    editor.focusRange(3,source.indexOf('끝'));
    expect(key(editor,'Tab')).toBe(true);
    expect(editor.source).toBe('첫째\n  - 한글\n  - 두번째\n끝');
    editor.command('undo');expect(editor.source).toBe(source);
    expect(editor.selection()).toEqual({from:3,to:source.indexOf('끝')});
    editor.command('redo');key(editor,'Tab',true);
    expect(editor.source).toBe(source);
    expect(new TextDecoder().decode(editor.export().bytes)).toBe(source);
  });
  it('Shift+Tab으로 현재 줄의 한 단계만 내어쓰고 들여쓰기가 없는 줄은 유지한다',()=>{
    const {editor}=make('\t닭값\n  다음');editor.focusRange(2,2);
    key(editor,'Tab',true);expect(editor.source).toBe('닭값\n  다음');
    expect(editor.selection()).toEqual({from:1,to:1});
    key(editor,'Tab',true);expect(editor.source).toBe('닭값\n  다음');
  });
  it('코드 안의 목록 모양 텍스트나 줄 중간에서는 Enter가 원문을 지우지 않는다',()=>{
    const {editor}=make('~~~md\n- 코드');editor.focusRange(editor.source.length,editor.source.length);
    expect(key(editor,'Enter')).toBe(false);
    editor.load(bytes('- 항목'));editor.focusRange(2,2);
    expect(key(editor,'Enter')).toBe(false);
    expect(editor.source).toBe('- 항목');
  });
});

describe('Markdown 미리보기의 원문 보존',()=>{
 const preview=(s:string)=>{
   const section=document.createElement('section');section.innerHTML=markdownHtml(s);return section;
 };
 it('제목 사이의 줄바꿈 없는 공백을 빈 문단으로 바꾸지 않는다 (marked #4251)',()=>{
   const heading='위\n\u00a0\n아래';
   expect(preview(heading+'\n---\n').querySelector('h2')?.textContent).toBe(heading);
 });
 it('인용문의 코드에 들여쓴 탭을 보존한다 (marked #4217)',()=>{
   const source='> ```python\n> if ok:\n> \t검토()\n> ```';
   expect(preview(source).querySelector('blockquote pre code')?.textContent).toBe('if ok:\n\t검토()\n');
 });
 it('굵은 글자 앞의 짝이 없는 별표를 그대로 표시한다 (marked #4390)',()=>{
   const p=preview('*가**나**').querySelector('p');
   expect(p?.textContent).toBe('*가나');
   expect(p?.querySelector('strong')?.textContent).toBe('나');
 });
 it('여러 단계 목록 안의 코드에서도 들여쓴 탭을 보존한다 (marked #4525)',()=>{
   const source='- 설명\n  - ```\n    \t들여쓰기\n    ```\n';
   expect(preview(source).querySelector('li li pre code')?.textContent).toBe('\t들여쓰기\n');
 });
 it('목록을 만드는 탭과 코드에 들어간 탭을 구분하고 인접한 글에는 영향이 없다',()=>{
   const source='- 검토\n\t- 조건\n\n\t\t~~~\n\t\t순서\n\t\t\t다음 <예시>\n\t\t~~~\n\n마침';
   const dom=preview(source);
   expect(dom.querySelector('pre code')?.textContent).toBe('순서\n\t다음 <예시>\n');
   expect(dom.lastElementChild?.textContent).toBe('마침');
 });
 it('괄호로 둘러싼 주소와 경로·쿼리의 대괄호를 구분한다 (marked #4516)',()=>{
   const source='[[https://example.com/안내[3]]] ([http://example.net/?a[]=1&b=2]) [www.example.org]';
   const doc=preview(source);
   expect(doc.textContent?.trim()).toBe(source);
   const links=[...doc.querySelectorAll('a')];
   expect(links.map(a=>a.textContent)).toEqual(['https://example.com/안내[3]','http://example.net/?a[]=1&b=2','www.example.org']);
   expect(decodeURI(links[0].getAttribute('href')!)).toBe('https://example.com/안내[3]');
   expect(decodeURI(links[1].getAttribute('href')!)).toBe('http://example.net/?a[]=1&b=2');
   expect(links[2].getAttribute('href')).toBe('http://www.example.org');
 });
 it('받는 사람 주소 앞의 밑줄을 잃지 않고 강조와 구분한다 (marked #4456, #4521)',()=>{
   const doc=preview('담당 _user@example.com 및 __ops@example.com, ____@example.com. _user@example.net_ **__ok@example.net**');
   expect([...doc.querySelectorAll('a')].map(a=>a.getAttribute('href'))).toEqual([
     'mailto:_user@example.com','mailto:__ops@example.com','mailto:____@example.com','mailto:user@example.net','mailto:__ok@example.net',
   ]);
   expect(doc.querySelector('em')?.textContent).toBe('user@example.net');
 });
 it('한글과 한글 자모로 시작하는 도메인도 표·제목·목록에서 연다 (marked #4400)',()=>{
   const nfd='한글.한국'.normalize('NFD');
   const doc=preview('# [https://한글.한국/안녕]\n\n| 주소 |\n| --- |\n| www.'+nfd+' |\n\n- **https://例え.jp**\n\nhttps://“인용” http://—대시');
   expect([...doc.querySelectorAll('a')].map(a=>decodeURI(a.getAttribute('href')!))).toEqual(['https://한글.한국/안녕','http://www.'+nfd,'https://例え.jp']);
 });
 it('코드·명시적 링크·일반 밑줄과 버전을 자동 링크로 바꾸지 않는다',()=>{
   const doc=preview('`_ops@example.com` [**https://한글.한국**](https://example.com/) _일반 표시_ react@18.2.0 root@192.168.0.1 <react@18.2.0>');
   expect(doc.querySelectorAll('a')).toHaveLength(2);
   expect(doc.querySelector('a')?.getAttribute('href')).toBe('https://example.com/');
   expect(doc.querySelector('a:last-child')?.getAttribute('href')).toBe('mailto:react@18.2.0');
   expect(doc.querySelector('code')?.textContent).toBe('_ops@example.com');
 });
});

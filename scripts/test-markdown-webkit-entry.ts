import {MarkdownEditor,markdownHtml} from '../src/markdown-editor';
import {applyMarkdownTools,markdownContext} from '../src/markdown-model';
import {saveDraft,loadDraft,clearDraft,listDrafts} from '../src/storage';
export async function run(){
 const errors:string[]=[],checks:string[]=[];const assert=(ok:unknown,label:string)=>{if(!ok)throw new Error(label);checks.push(label);};
 try{
  const host=document.createElement('section');document.body.append(host);const opened:string[]=[];
  const editor=new MarkdownEditor(host,{openLink:async href=>{opened.push(href);},onState:()=>{},onError:e=>{throw Error(e);},onAi:()=>{}});
  const original='# 문서 제목\n\n| 항목 | 상태 |\n|---|---|\n| 한글 | 준비 |\n\n- [ ] 확인\n\n```ts\nconst message = "안녕";\n```\n\n비공개 앞\n다듬을 문장\n비공개 뒤';editor.load(new TextEncoder().encode(original));
  assert(host.querySelector('table')&&host.querySelector('pre code')&&host.querySelector('h1')?.textContent==='문서 제목','Korean headings, table and fenced code render in WebKit');
  const box=host.querySelector<HTMLInputElement>('input[type=checkbox]')!;box.checked=true;box.dispatchEvent(new Event('change'));assert(editor.source.includes('- [x] 확인'),'Preview checkbox edits only the source marker');editor.command('undo');assert(editor.source===original,'Checkbox undo restores exact source');
  const blockStart=original.indexOf('비공개 앞'), blockEnd=original.indexOf('비공개 뒤');
  editor.focusRange(blockStart,blockEnd);
  const tab=(shiftKey:boolean)=>editor.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey,bubbles:true,cancelable:true}));
  const indented=original.replace('비공개 앞\n다듬을 문장','  비공개 앞\n  다듬을 문장');
  assert(!tab(false)&&editor.source===indented,'Tab indents selected Korean lines without replacing text or indenting the next line');
  assert(new TextDecoder().decode(editor.export().bytes)===indented,'Saved Markdown preserves every indented line');
  assert(!tab(true)&&editor.source===original,'Shift Tab returns the same lines to their original columns');
  editor.command('undo');assert(editor.source===indented,'Undo restores the indentation');
  editor.command('undo');assert(editor.source===original&&editor.selection().from===blockStart&&editor.selection().to===blockEnd,'Undo restores the original text and exact selection');
  const from=original.indexOf('다듬을'),to=from+'다듬을 문장'.length,snapshot={source:original,scope:{from,to}};
  assert(markdownContext(snapshot).text==='다듬을 문장'&&!JSON.stringify(markdownContext(snapshot)).includes('비공개'),'Selected context excludes surrounding private text');
  editor.apply(applyMarkdownTools(snapshot,[{name:'replace_markdown',arguments:{from,to,expected:'다듬을 문장',text:'다듬은 문장'}}]));assert(editor.source===original.replace('다듬을 문장','다듬은 문장'),'AI edit preserves source outside selected range');editor.command('undo');assert(editor.source===original,'AI edit is one undo action');
  editor.input.dispatchEvent(new CompositionEvent('compositionstart'));editor.input.value=original+'\n조합 중';editor.input.dispatchEvent(new Event('input'));assert(editor.recovery()===null,'Recovery is deferred during Korean composition');editor.input.dispatchEvent(new CompositionEvent('compositionend'));const bytes=editor.export().bytes;assert(new TextDecoder().decode(bytes).endsWith('조합 중'),'Composition end is included in saved Markdown');
  const draft={content:{type:'doc',content:[{type:'paragraph'}]},name:'문서.md',format:'md' as const,markdownBytes:bytes,time:Date.now(),dirty:true,page:{width:210,height:297,marginTop:12,marginBottom:12,marginLeft:12,marginRight:12}};
  await saveDraft({...draft,id:'current'});
  await saveDraft({...draft,id:'other',time:draft.time+1,markdownBytes:new Uint8Array([65])});
  const list=await listDrafts();
  assert(list.length===2&&list[0].id==='other'&&list[1].id==='current'&&!('markdownBytes' in list[0]),'Recovery lists both the legacy and current session by recency, without sharing payloads');
  await saveDraft({...draft,id:'other',dirty:false});
  assert((await listDrafts()).length===1&&!(await loadDraft('other')),'Saving a document clears only its own recovery slot');
  const restored=await loadDraft('current');
  assert(restored?.format==='md'&&new TextDecoder().decode(restored.markdownBytes)===editor.source,'IndexedDB recovery retains original Markdown');
  await clearDraft('current');
  assert(!(await listDrafts()).length,'Clearing a legacy draft removes it from the list');
  const bad=document.createElement('div');bad.innerHTML=markdownHtml('<script>window.bad=1</script>\n\n![remote](https://example.invalid/a.png)\n\n[bad](javascript:alert(1))');assert(!bad.querySelector('script,img,a[href^="javascript:"]'),'Preview does not execute HTML or request remote images');
  const html=await editor.printHtml();assert(html.includes('<table>')&&html.includes('문서 제목'),'Markdown print retains rendered headings and table');
  const links='[https://한글.한국/안내[1]]\n\n문의 __ops@example.com\n\n`https://한글.한국`\n\nreact@18.2.0';
  editor.load(new TextEncoder().encode(links));
  editor.setView('read');
  const anchors=host.querySelectorAll<HTMLAnchorElement>('article a[href]');
  assert(anchors.length===2,'Only an address and a mailbox become clickable');
  for(const a of anchors)a.click();
  assert(opened.length===2&&decodeURI(opened[0])==='https://한글.한국/안내[1]'&&opened[1]==='mailto:__ops@example.com','Click keeps international host, balanced brackets and the exact recipient');
  assert(editor.source===links,'Navigating the preview preserves the original Markdown');
 }catch(e){errors.push(e instanceof Error?e.stack??e.message:String(e));}
 return {checks,errors,artifacts:{}};
}

import {inGpui,notifyGpui} from './gpui';
import {notice as uiNotice,bindControls,initializeLanguage,label as uiLabel,language,setLanguage} from './ui-language';
import { hasStudio, isAndroid, installMobileLayout, useDesktopCtrlQuit } from './platform';
import { dismissMobileLayer } from './mobile-back';
import './mobile.css';
import {ids, studioChoices, toolFor, tools, type Tool} from './studio/catalog';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openBrowserFile, supportsOpenFilePicker, type BrowserFileHandle } from './browser-files';
import { documentFormat, DOCUMENT_ACCEPT, allowsEmptyDocument, validateDocumentSize } from './document-format';
import { listenForOpenedDocuments } from './native-open';
import { documentBytes, openNativeDocument } from './document-ipc';
import { clearDraft, listDrafts, type DraftInfo } from './storage';
import { selectDocumentTemplate } from './templates';
import { startupSession, showStudioResume } from './startup-session';
import { installWindowTitlebar } from './window-titlebar';
import { icon } from './xp-icons';
import { installExplorer } from './startup-explorer';
import { installLegalNotices } from './legal-notices';
import './style.css';
// Keep the document's essential display rules in the initial stylesheet.
// Native WebKit must not show an unstyled document during the editor handoff.
import './pagination.css';
import './document-numbering.css';
import './ai-inline-review.css';
import { fileRow, recentName, recentList, type Recent } from './recent-documents';
import './startup.css';

type EditorModule = typeof import('./main');
type StartupDocument = { bytes: Uint8Array; name: string; path: string | null; version?: string; handle?: BrowserFileHandle };
initializeLanguage();
installMobileLayout();
const mobile = isAndroid();
const withStudio = hasStudio();
const native = isTauri(), app = document.querySelector<HTMLDivElement>('#app')!;
startupSession.ownsNativeOpen = native;
startupSession.atLauncher = true;
const modifier = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+';
const desktop = native && !mobile;
app.innerHTML = `<div class="window" id="officer-startup">
  <header class="titlebar" ${mobile?'':'data-tauri-drag-region="deep"'}>
    <span class="appmark"><img src="/document-icon-32.png" width="16" height="16" alt=""></span><span id="window-title">Folio</span>
    <button type="button" hidden class="resume-studio" data-tauri-drag-region="false"></button>
    <div class="window-buttons" data-tauri-drag-region="false"><button type="button" id="startup-minimize" aria-label="최소화" title="최소화">${icon('minus')}</button><button type="button" id="startup-maximize" aria-label="최대화" title="최대화">${icon('square')}</button><button type="button" id="startup-close" class="close-window" aria-label="닫기" title="닫기">${icon('x')}</button></div>
  </header>
  <main class="startup-main">
    <div class="startup-heading"><img src="/document-icon-128.png" width="48" height="48" alt=""><h1>Folio</h1><div class="startup-menu"></div></div>
    <section id="startup-recovery" class="startup-recovery" aria-labelledby="startup-recovery-title" hidden>
      <h2 id="startup-recovery-title">저장하지 않은 작업</h2><div id="startup-drafts"></div>
    </section>
    <div class="startup-desk">
    <div class="startup-create">
    <section class="startup-open" aria-labelledby="startup-open-title">
      <div><h2 id="startup-open-title">${mobile?'문서 열기':'파일을 여기에 끌어 놓으세요'}</h2><p>Word · 한글 · Excel · PowerPoint · PDF · Markdown</p></div>
      <button type="button" id="startup-open" class="primary">${icon('folder-open')}파일 열기… <kbd>${modifier}O</kbd></button>
      <input type="file" id="startup-file" accept="${DOCUMENT_ACCEPT}" hidden>
    </section>
    <section class="startup-new" aria-labelledby="startup-new-title">
      <div class="startup-section-title"><h2 id="startup-new-title">새로 만들기</h2><button type="button" data-startup-action="new-hwp" title="이전 한글 형식으로 새 문서 만들기">HWP로 만들기</button></div>
      <div class="startup-choices">
        <button type="button" data-startup-action="new-docx">${icon('file-text')}<strong>Word 문서</strong><small>DOCX</small></button>
        <button type="button" data-startup-action="new-hwpx">${icon('hwp-document')}<strong>한글 문서</strong><small>HWPX</small></button>
        <button type="button" data-startup-action="new-xlsx">${icon('sheet-document')}<strong>스프레드시트</strong><small>XLSX</small></button>
        <button type="button" data-startup-action="new-pptx">${icon('presentation')}<strong>프레젠테이션</strong><small>PPTX</small></button>
        <button type="button" data-startup-action="new-md">${icon('markdown')}<strong>Markdown</strong><small>MD</small></button>
        <button type="button" data-startup-action="new-template">${icon('table-2')}<strong>양식 선택</strong><small>회의록 · 보고서 등</small></button>
      </div>
    </section>
    </div>
    <section id="startup-recent" aria-labelledby="startup-recent-title" hidden>
      <div class="startup-section-title"><h2 id="startup-recent-title">최근 문서</h2><button type="button" id="startup-clear-recent">목록 비우기</button></div>
      <div id="startup-recent-list"></div>
    </section>
    </div>
    ${!withStudio?'':`<section class="startup-studio" aria-labelledby="studio-title">
      <div class="startup-section-title"><h2 id="studio-title">창작 도구</h2>
      <span><button type="button" id="startup-studio-search" title="창작 도구와 빠른 작업 찾기">작업 찾기 ⌘K</button><button type="button" id="startup-studio-shelf">작업 보관함</button><button type="button" id="startup-studio-pick">사진·영상·설계 파일 열기…</button></span></div>
      <div class="studio-choices">${studioChoices()}<button type="button" id="startup-batch" title="사진 일괄 처리 · 여러 장을 시작 화면에 끌어 놓아도 됩니다"><svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="#14528a" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="M6 4h15v12H6z M3 8v12h14 M9 13l3-3 2 2 2-2 2 3 M10 7h1"/></svg><span><strong>사진 일괄 처리</strong><small>여러 크기 · ZIP</small></span></button></div>
      <div class="studio-choices studio-docs" aria-label="고급 문서 작업">${studioChoices(true)}</div>
      <input type="file" id="startup-studio-file" hidden accept="${[...new Set(ids.flatMap(id=>tools[id].formats.split(' ')))].map(s=>'.'+s).join(',')}">
    </section>`}
  </main>
  <dialog id="startup-confirm" aria-labelledby="startup-confirm-text">
    <div class="dialog-title">Folio</div>
    <form method="dialog" class="dialog-content"><p id="startup-confirm-text" data-user-content></p>
      <div class="dialog-actions"><button value="cancel" autofocus>취소</button><button id="startup-confirm-yes" value="yes">삭제</button></div>
    </form>
  </dialog>
  <footer class="startup-status" id="startup-status" role="status" aria-live="polite" data-user-content></footer>
</div>`;
const screen = document.querySelector<HTMLElement>('#officer-startup')!;
installLegalNotices();
const explorer=mobile?undefined:installExplorer(screen,withStudio);
const localeSelector=document.createElement('select');
localeSelector.id='folio-language';
localeSelector.setAttribute('aria-label','언어');
localeSelector.innerHTML='<option lang="ko" value="ko">한국어</option><option lang="en" value="en">English</option>';
localeSelector.value=language();
const mark=screen.querySelector('.explorer-mark');
if(mark)mark.before(localeSelector);
else screen.querySelector('.startup-heading')?.append(localeSelector);
const releaseLabels=bindControls(screen);
localeSelector.onchange=()=>{
  setLanguage(localeSelector.value==='en'?'en':'ko');
  showStatus();
  historyList.refresh();
  void listDrafts().then(renderDrafts).catch(showError);
  explorer?.refresh();
  showStudioResume();
  if(native)void getCurrentWindow().emit('folio:language',language()).catch(showError);
};
const status = document.querySelector<HTMLElement>('#startup-status')!;
// Only translate UI strings. Render dynamic messages directly so filenames
// and diagnostics containing menu separators or keyboard shortcuts stay intact.
type StatusMessage = string | (() => string);
let currentStatus: StatusMessage = '준비됨';
function showStatus(message:StatusMessage=currentStatus) {
  currentStatus=message;
  status.textContent=typeof message==='string'?uiLabel(message):message();
}
showStatus();
const fileInput = document.querySelector<HTMLInputElement>('#startup-file')!;
// The editor replaces #app before its document engine is ready. Keep the
// handoff outside that node so the temporary blank Word document never flashes.
let handoff: HTMLElement | undefined;
function opening(value:string){
  const name=recentName(value);
  return ()=>language()==='en'?`Opening ${name}…`:`${name} 여는 중…`;
}
function showHandoff(label: StatusMessage) {
  if (editor || !screen.isConnected || handoff) return;
  handoff = document.createElement('div');
  handoff.className = 'startup-handoff';
  handoff.setAttribute('role', 'status');
  const summary=document.createElement('span'),detail=document.createElement('small');
  summary.textContent=typeof label==='string'?label:label();
  summary.append(detail);handoff.append(summary);
  document.body.append(handoff);
  // The launcher disappears before its first document is usable. Report
  // real transitions without guessing a percentage or replacing the filename.
  startupSession.sheetProgress=stage=>{
    if(!detail.isConnected)return;
    const messages=language()==='en'
      ? {engine:'Starting the spreadsheet editor…',read:'Reading the workbook…',render:'Displaying cells…'}
      : {engine:'시트 편집기 시작 중…',read:'통합 문서 읽는 중…',render:'셀을 표시하는 중…'};
    detail.textContent=messages[stage];
  };
}
let busy = false, disposed = false, editor: EditorModule | undefined, editorPromise: Promise<EditorModule> | undefined;
let stopNative: (() => void) | undefined, stopMenu: (() => void) | undefined;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
function showError(error: unknown) {
  if (editor) editor.reportStartupError(error);
  else {
    const detail=errorText(error);
    showStatus(() => `${uiNotice(detail)} ${uiLabel("다시 시도해 주세요.")}`);
    status.classList.add('error');
  }
}
// About moves between the launcher and the document menu while a file
// loads. Restore the same controls, including any that changed parents.
const pausedButtons=new Set<HTMLButtonElement>();
function setBusy(value: boolean, message:StatusMessage = '편집기를 준비하는 중…') {
  busy = value;
  if (!value) { handoff?.remove(); handoff = undefined; startupSession.sheetProgress=undefined; }
  screen.setAttribute('aria-busy', String(value));
  screen.querySelector<HTMLElement>('.startup-main')!.inert=value;
  if(value){
    screen.querySelectorAll<HTMLButtonElement>('.startup-main button:enabled').forEach(button=>{
      pausedButtons.add(button);
      button.disabled=true;
    });
  }else{
    for(const button of pausedButtons)button.disabled=false;
    pausedButtons.clear();
  }
  if (value) { status.classList.remove('error'); showStatus(message); }
}
const titlebar = installWindowTitlebar({ titlebar: screen.querySelector('.titlebar')!, maximizeButton: screen.querySelector('#startup-maximize')!, fullscreenTarget: app, nativeWindow: native && !mobile ? getCurrentWindow() : undefined, onError: showError });
screen.querySelector<HTMLButtonElement>('#startup-minimize')!.onclick = () => { if (native) void getCurrentWindow().minimize().catch(showError); };
screen.querySelector<HTMLButtonElement>('#startup-maximize')!.onclick = () => { void titlebar.toggle().catch(showError); };
function closeStartWindow(){
  if(busy||disposed)return;
  if(desktop&&/Mac/i.test(navigator.platform)){
    // Restoring the window from the Dock also restores suspended projects.
    if(!document.querySelector('dialog[open]'))void getCurrentWindow().hide().catch(showError);
  }else if(native)void startupSession.requestQuit?.().catch(showError);
  else showStatus('브라우저 탭을 닫으면 종료됩니다.');
}
screen.querySelector<HTMLButtonElement>('#startup-close')!.onclick=inGpui?()=>void notifyGpui('home'):closeStartWindow;

async function loadEditor() {
  startupSession.atLauncher=false;
  if(editorPromise&&!editor){
    screen.remove();
    app.style.removeProperty('display');app.inert=false;
    removeHomeListeners();
    editor=await editorPromise;
    await editor.reopenEditor();
    showStudioResume();
    return editor;
  }
  if (!editorPromise) editorPromise = import('./main').then(async module => {
    editor = module;
    removeHomeListeners();
    await module.editorReady;
    showStudioResume();
    return module;
  }).catch(error => { editorPromise = undefined; throw error; });
  return editorPromise;
}
async function openFile(file: StartupDocument, androidIntent=false) {
  validateDocumentSize(file.bytes, allowsEmptyDocument(documentFormat(file.name)));
  showHandoff(opening(file.name));
  const module = await loadEditor();
  if(androidIntent)await module.openStartupDocument(file,true);
  else await module.openStartupDocument(file);
}
async function create(action: string, recoveryId?: string) {
  if (busy || disposed) return;
  setBusy(true);
  startupSession.recoveryId = recoveryId;
  try {
    if(action==='new-template'){
      showStatus('양식을 선택하세요.');
      const id=await selectDocumentTemplate();
      if(!id){showStatus('준비됨');return;}
      setBusy(true);
      await (await loadEditor()).runStartupAction(action,id);
    }else{
      const label = screen.querySelector<HTMLElement>(`[data-startup-action="${action}"] strong`)?.textContent;
      showHandoff(action==='recover'?uiLabel('문서 복구 중…'):language()==='en'
        ? `Preparing ${label||'new document'}…`:`${label||'새 문서'} 준비 중…`);
      const module=await loadEditor();
      if(action!=='recover')await module.runStartupAction(action);
    }
  }
  catch (error) { showError(error); }
  finally { startupSession.recoveryId = undefined; setBusy(false); }
}
screen.querySelectorAll<HTMLButtonElement>('[data-startup-action]').forEach(button => { button.onclick = () => { void create(button.dataset.startupAction!); }; });
async function chooseFile() {
  if (busy || disposed) return;
  // Open the picker in the click's user activation, before downloading the editor.
  if (!native && !supportsOpenFilePicker()) { fileInput.click(); return; }
  setBusy(true, '파일을 선택하세요…');
  try {
    if (native) {
      const file = await openNativeDocument();
      if (file) { setBusy(true); await openFile({ ...file, bytes: documentBytes(file.bytes) }); }
    } else {
      const file = await openBrowserFile();
      if (file) { setBusy(true); await openFile({ ...file, path: null }); }
    }
    if (screen.isConnected) showStatus('준비됨');
  } catch (error) { showError(error); }
  finally { setBusy(false); }
}
screen.querySelector<HTMLButtonElement>('#startup-open')!.onclick = () => { void chooseFile(); };
async function launchStudio(id?:Tool, file?: File,batch?:File[],shelf=false) {
  if(!withStudio || busy || disposed || document.querySelector('dialog[open]')) return;
  try {
    if(inGpui && id==='solid' && !file && !shelf && !batch){await notifyGpui('solid');return;}
    const {openStudio}=await import('./studio/workspace');
    if(!busy && screen.isConnected)openStudio(id,file,'home',undefined,shelf,batch);
  } catch(error){showError(error);}
}
if(withStudio){
  screen.querySelectorAll<HTMLButtonElement>('[data-studio]').forEach(b=>b.onclick=()=>void launchStudio(b.dataset.studio as Tool));
  screen.querySelector<HTMLButtonElement>('#startup-studio-search')!.onclick=()=>void launchStudio();
  screen.querySelector<HTMLButtonElement>('#startup-studio-shelf')!.onclick=()=>void launchStudio(undefined,undefined,undefined,true);
  screen.querySelector<HTMLButtonElement>('#startup-batch')!.onclick=()=>void launchStudio('photo',undefined,[]);
  const media=screen.querySelector<HTMLInputElement>('#startup-studio-file')!;
  screen.querySelector<HTMLButtonElement>('#startup-studio-pick')!.onclick=()=>media.click();
  media.onchange=()=>{
    const file=media.files?.[0];media.value='';
    if(file)void importFile(file);
  };
}
async function importFile(file: File) {
  if (busy || disposed) return;
  const tool=toolFor(file.name);
  if(withStudio&&tool)return launchStudio(tool,file);
  setBusy(true, opening(file.name));
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error('32MB 이하 문서를 선택하세요.');
    await openFile({ bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, path: null });
  } catch (error) { showError(error); }
  finally { setBusy(false); }
}
fileInput.onchange = () => { const file = fileInput.files?.[0]; fileInput.value = ''; if (file) void importFile(file); };
const keydown = (event: KeyboardEvent) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing || event.keyCode === 229 || busy || document.querySelector('dialog[open]')) return;
  const key = /^Key[NOF]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
  if(event.shiftKey&&key==='o')explorer?.recent();
  if ((!event.shiftKey&&key==='f'||event.shiftKey&&key==='o') && !screen.querySelector<HTMLElement>('#startup-recent')!.hidden) {
    event.preventDefault();historyList.input.focus();historyList.input.select();return;
  }
  if(withStudio&&event.shiftKey&&event.code==='KeyP'){
    event.preventDefault();if(!event.repeat)void launchStudio();return;
  }
  if (event.shiftKey||event.repeat) return;
  if(withStudio&&event.code==='KeyK'){event.preventDefault();void launchStudio();return;}
  if (key === 'o' || key === 'n') { event.preventDefault(); if (key === 'o') void chooseFile(); else void create('new-docx'); }
};
const dragover = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) {
    event.preventDefault(); screen.classList.add('dragging');
  } };
const dragleave = (event: DragEvent) => { if (!event.relatedTarget) screen.classList.remove('dragging'); };
const drop = (event: DragEvent) => {
  screen.classList.remove('dragging');
  const files=Array.from(event.dataTransfer?.files??[]);
  if(!files.length)return;
  event.preventDefault();
  if(withStudio&&files.length>1&&files.every(file=>['photo','light'].includes(toolFor(file.name)||'')&&/\.(?:png|webp|jpe?g|tiff?|heic|heif|bmp|psd|pcraft|ora|avif|gif|cr[23]|arw|raf|dng|nef)$/i.test(file.name))){
    void launchStudio('photo',undefined,files);return;
  }
  void importFile(files[0]);
};
function onStartupBack(event: Event) {
  if (dismissMobileLayer() || busy) event.preventDefault();
}
function removeHomeListeners() {
  document.removeEventListener('keydown', keydown);
  document.removeEventListener('dragover', dragover);
  document.removeEventListener('drop', drop);
  document.removeEventListener('dragleave', dragleave);
  window.removeEventListener('officer:android-back', onStartupBack);
}
function listenAtHome(){
  if (mobile) window.addEventListener('officer:android-back', onStartupBack);
  document.addEventListener('keydown', keydown);document.addEventListener('dragover', dragover);
  document.addEventListener('drop', drop);document.addEventListener('dragleave', dragleave);
}
listenAtHome();
screen.querySelector<HTMLButtonElement>('.resume-studio')!.onclick=()=>void launchStudio();

// Reuse the launcher instead of reloading WebKit. A reload would destroy
// the parked Studio iframes and their independent undo stacks.
startupSession.home=()=>{
  editor=undefined;startupSession.atLauncher=true;
  app.inert=true;app.style.display='none';
  const caption=screen.querySelector('#window-title');
  if(caption)caption.id='startup-window-title';
  document.body.prepend(screen);
  document.title='Folio';startupSession.setTitle?.('Folio');startupSession.menuMode?.('home');
  showStatus('준비됨');status.classList.remove('error');
  setBusy(false);listenAtHome();showStudioResume();
  void listDrafts().then(renderDrafts).catch(showError);
  if(desktop)void invoke<Recent[]>('list_recent_documents').then(renderHistory).catch(showError);
};

function confirmRemoval(message:string, label:string) {
  const dialog=screen.querySelector<HTMLDialogElement>('#startup-confirm')!;
  dialog.querySelector('#startup-confirm-text')!.textContent=message;
  dialog.querySelector('#startup-confirm-yes')!.textContent=label;
  dialog.returnValue='cancel';
  dialog.showModal();
  return new Promise<boolean>(resolve=>{ dialog.onclose=()=>resolve(dialog.returnValue==='yes'); });
}
async function withLauncher(message:StatusMessage, work:()=>Promise<void>) {
  if (busy || disposed || !screen.isConnected) return;
  setBusy(true,message);
  try { await work(); if(screen.isConnected)showStatus('준비됨'); }
  catch(error) { showError(error); }
  finally { setBusy(false); }
}
function renderDrafts(drafts:DraftInfo[]) {
  if (!screen.isConnected || disposed) return;
  screen.querySelector<HTMLElement>('#startup-recovery')!.hidden=!drafts.length;
  screen.querySelector('#startup-drafts')!.replaceChildren(...drafts.map(draft=>fileRow(draft,
    ()=>void create('recover',draft.id),
    ()=>void withLauncher('복구 사본 확인 중…',async()=>{
      const title=recentName(draft.name);
      if(!await confirmRemoval(language()==='en'?`Delete the recovery copy of “${title}”? You will lose unsaved changes.`:`“${title}”의 복구 사본을 삭제할까요? 저장하지 않은 변경은 되돌릴 수 없습니다.`,'사본 삭제'))return;
      await clearDraft(draft.id);
      renderDrafts(await listDrafts());
    })
  )));
}
const historyList=recentList(screen.querySelector('#startup-recent-list')!,
  entry=>void withLauncher(opening(entry.name),async()=>{
    const file=await openNativeDocument(entry.path);
    if(!file)return;
    await openFile({...file,bytes:documentBytes(file.bytes)});
  }),
  entry=>void withLauncher('목록 갱신 중…',async()=>{
    renderHistory(await invoke<Recent[]>('update_recent_documents',{action:'forget',path:entry.path}));
  })
);
function renderHistory(entries:Recent[]) {
  if (!screen.isConnected || disposed) return;
  screen.querySelector<HTMLElement>('#startup-recent')!.hidden=!entries.length;
  screen.querySelector('.startup-desk')!.classList.toggle('with-recent',!!entries.length);
  historyList.update(entries);
}
void listDrafts().then(renderDrafts).catch(()=>{ if(!busy)showStatus('복구 목록을 불러오지 못했습니다.'); });
let stopClose:(()=>void)|undefined;
// Include Android, even on a cold start from a file or a share intent.
if (native) void getCurrentWindow().emit('folio:language',language()).catch(showError);
// Ctrl+Q must use the same review of dirty documents, parked tabs and
// pending writes as the native close button. macOS owns Cmd+Q itself.
function desktopQuitKey(event: KeyboardEvent) {
  if (event.defaultPrevented || !event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
      event.isComposing || event.keyCode === 229 || !useDesktopCtrlQuit()) return;
  // Prefer Latin key labels on remapped layouts. Use the physical key for Korean jamo.
  if (/^[a-z]$/i.test(event.key) ? event.key.toLowerCase() !== 'q' : event.code !== 'KeyQ') return;
  if (document.querySelector('dialog[open]:not(#studio)')) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) void startupSession.requestQuit?.().catch(showError);
}
if (desktop || inGpui) {
  window.addEventListener('keydown', desktopQuitKey, true);
  // One native close listener owns startup, suspended canvases and the editor.
  startupSession.requestQuit=async(studioApproved)=>{
    if(disposed)return;
    if(busy){showStatus('파일 작업이 끝나면 종료할 수 있습니다.');return;}
    // A PDF annotation, comment or Studio sheet may contain edits that have
    // not reached the document yet. Only the user can apply or cancel them.
    // Leave the focused field and any in-progress composition untouched.
    if(document.querySelector('dialog[open]:not(#studio)'))return;
    const studio=document.querySelector<HTMLDialogElement>('#studio');
    if(studio&&!studioApproved){
      // Cancelling Quit can leave Studio visible. Use the current document
      // to restore the correct destination for Back, copy and paste.
      if(!studio.open){
        if(editor)await editor.runStartupAction('studio');
        else await launchStudio();
        if(!studio.open)return;
      }
      studio.dispatchEvent(new CustomEvent('studio-command',{detail:'quit'}));return;
    }
    // Saving a host document can take long enough for a parked canvas to
    // change. Validate the reviewed pages again at the point of closing.
    if(editor)await editor.quitEditor(studioApproved??(()=>!document.getElementById('studio')));
    else if(!studioApproved||studioApproved()){
      if(inGpui)await notifyGpui('closed');
      else await getCurrentWindow().destroy();
    }
    else showError(new Error(uiLabel('열어 둔 작업이 바뀌었습니다. 변경 내용을 확인하고 다시 종료하세요.')));
  };
}
if (desktop) {
  const win=getCurrentWindow();
  if(win.onCloseRequested)void win.onCloseRequested(event=>{
    event.preventDefault();
    if(/Mac/i.test(navigator.platform)){
      const studio=document.querySelector('#studio[open]');
      if(studio){studio.dispatchEvent(new CustomEvent('studio-command',{detail:'home'}));return;}
      if(editor){void editor.runStartupAction('home').catch(showError);return;}
      closeStartWindow();return;
    }
    void startupSession.requestQuit?.().catch(showError);
  }).then(stop=>{if(disposed)stop();else stopClose=stop;}).catch(showError);
  startupSession.setTitle = title => { void getCurrentWindow().setTitle(title).catch(() => {}); };
  startupSession.setTitle('Folio');
  if (/Mac/.test(navigator.platform)) {
    startupSession.menuMode = mode => { void getCurrentWindow().emit('officer:menu-mode',mode).catch(showError); };
    startupSession.menuMode('home');
  }
  startupSession.remember=async path=>{
    try { await invoke('update_recent_documents',{action:'record',path}); }
    catch { editor?.reportStartupError('최근 문서 목록에 기록하지 못했습니다.'); }
  };
  void invoke<Recent[]>('list_recent_documents').then(renderHistory).catch(showError);
  screen.querySelector<HTMLButtonElement>('#startup-clear-recent')!.onclick=()=>void withLauncher('목록 확인 중…',async()=>{
    if (await confirmRemoval(uiLabel('최근 문서 목록을 비울까요? 원본 파일은 그대로 유지됩니다.'),'목록 비우기'))
      renderHistory(await invoke<Recent[]>('update_recent_documents',{action:'clear',path:null}));
  });
  void getCurrentWindow().listen<string>('officer:file-action',({payload})=>{
    if(payload==='quit'){void startupSession.requestQuit?.().catch(showError);return;}
    const studio=document.querySelector('#studio[open]');
    if(studio){studio.dispatchEvent(new CustomEvent('studio-command',{detail:payload}));return;}
    if (busy || disposed || document.querySelector('dialog[open]')) return;
    if (payload==='notices') { document.querySelector<HTMLButtonElement>('#officer-legal-button')?.click(); return; }
    if (editor) { void editor.runStartupAction(payload).catch(showError); return; }
    if (withStudio && payload==='studio') {void import('./studio/workspace').then(m=>m.openStudio()).catch(showError);return;}
    if (payload==='recent') {
      explorer?.recent();
      if(screen.querySelector<HTMLElement>('#startup-recent')!.hidden)showStatus('아직 최근 문서가 없습니다.');
      else {historyList.input.focus();historyList.input.select();}
    }
    if (payload==='open') void chooseFile();
    if (payload==='new') void create('new-docx');
    if (payload==='home') screen.querySelector<HTMLButtonElement>('#startup-close')!.click();
  }).then(stop=>{if(disposed)stop();else stopMenu=stop;}).catch(showError);
}
if (native) void listenForOpenedDocuments({
  busy: () => busy || !!document.querySelector('dialog[open]') || (editor?.editorIsBusy() ?? false),
  open: async file => { setBusy(true, opening(file.name)); try { await openFile({ ...file, bytes: documentBytes(file.bytes) },mobile); } finally { setBusy(false); } },
  error: showError,
}).then(stop => { if (disposed) stop(); else stopNative = stop; }).catch(showError);

export function disposeStartup() { disposed = true; window.removeEventListener('keydown', desktopQuitKey, true); handoff?.remove(); startupSession.sheetProgress=undefined; releaseLabels(); removeHomeListeners(); explorer?.destroy(); titlebar.destroy(); stopNative?.(); stopMenu?.(); stopClose?.(); startupSession.requestQuit=undefined; startupSession.remember=undefined; startupSession.menuMode=undefined; startupSession.setTitle=undefined; }
if (import.meta.hot) import.meta.hot.dispose(disposeStartup);
window.dispatchEvent(new Event('officer-startup-ready'));

// A native tab can be activated repeatedly. Preserve the current document,
// undo stacks and parked Studio frames when a new tool is requested.
type ToolRequest={action:string;url?:string;name?:string};
async function handleToolRequest({action,url,name}:ToolRequest) {
  if(busy||disposed||document.querySelector('dialog[open]:not(#studio)'))return;
  const workspace=document.querySelector<HTMLDialogElement>('#studio[open]');
  if(action==='quit'){await startupSession.requestQuit?.();return;}
  if(['save','save-as','open','home','print','new-tab','undo','redo'].includes(action)){
    if(workspace)workspace.dispatchEvent(new CustomEvent('studio-command',{detail:action}));
    else if(editor)await editor.runStartupAction(action);
    else if(action==='open')await chooseFile();
    else if(action==='home')await notifyGpui('home');
    return;
  }
  if(workspace){
    workspace.dispatchEvent(new CustomEvent('studio-command',{detail:'return'}));
    if(workspace.open)return;
  }
  if(url && name && /^\/_file\/[a-f0-9-]{36}$/i.test(url)){
    const response=await fetch(url);
    if(!response.ok)throw Error('파일을 열지 못했습니다.');
    const file=new File([await response.blob()],name);
    // GPUI recognises versioned assemblies (e.g. frame.asm.12) and preflights
    // legacy Word snapshots before issuing a single-use loopback grant.
    const target=action==='solid'?'solid':
      action==='word'&&/\.(?:doc|rtf|odt)$/i.test(name)?'word':toolFor(name);
    if(!target)return importFile(file);
    const {openStudio}=await import('./studio/workspace');
    openStudio(target,file);
  }else if(action==='templates'){
    if(editor)await editor.runStartupAction('new-template');
    else await create('new-template');
  }else if(action==='chooser'||action==='batch'||ids.includes(action as Tool)){
    const {openStudio}=await import('./studio/workspace');
    openStudio(action==='chooser'?undefined:action==='batch'?'photo':action as Tool,undefined,'home',undefined,false,action==='batch'?[]:undefined);
  }
}
if(inGpui){
  document.documentElement.classList.add('gpui-host');
  let pending=Promise.resolve();
  Object.assign(window,{folioCommand:(request:ToolRequest)=>{
    pending=pending.then(()=>handleToolRequest(request)).catch(showError);
    return pending;
  }});
  void notifyGpui('ready')?.catch(showError);
}else if(location.hostname==='127.0.0.1' && location.hash.startsWith('#folio=')){
  // GPUI on Linux/Windows serves the static tools privately on loopback.
  const query=new URLSearchParams(location.hash.slice(1));
  history.replaceState(null,'',location.pathname);
  void handleToolRequest({action:query.get('folio')||'editor',url:query.get('url')||undefined,name:query.get('name')||undefined}).catch(showError);
}

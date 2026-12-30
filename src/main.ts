import {inGpui, gpuiSave, notifyGpui} from './gpui';
import {notice as uiNotice,bindControls,bindRegionNames,language,label as uiLabel,localizeControls} from './ui-language';
import { installLegalNotices } from './legal-notices';
import { hasStudio, isAndroid, installMobileLayout } from './platform';
import { dismissMobileLayer } from './mobile-back';
import './mobile.css';
import { Editor, type JSONContent } from '@tiptap/core';
import { paragraphDefaults } from './document-typography';
import { Pagination, setPaginationPage, setPaginationZoom, paginationLayout } from './pagination';
import { EditorState, NodeSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { TextStyleKit } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ZOOM_STEPS, clampZoom, stepZoom, documentViewAction, prepareDocxPrint } from './document-view';
import { HwpEditor, type HwpState } from './hwp-editor';
import { SpreadsheetEditor, type SpreadsheetState, type SpreadsheetExport } from './spreadsheet-editor';
import type { PdfEditor } from './pdf-editor';
import type { PdfState, PdfExport } from './pdf-types';
import type { PptxEditor } from './pptx-editor';
import type { PptxState, PptxExport } from './pptx-types';
import { documentFormat, suggestedCopyName, DOCUMENT_MIME, DOCUMENT_ACCEPT, validateDocumentSize, allowsEmptyDocument, isImportFormat, isTextImportFormat, isPresentationImportFormat, isDocumentName, isHwpFormat, isSpreadsheetFormat, type DocumentFormat as FileFormat } from './document-format';
import { type DocumentTemplate, getDocumentTemplate, selectDocumentTemplate } from './templates';
import { type AiMode } from './ai';
import { ConnectionView, connectionControls, connectionFooter } from './ai-connection-view';
import { services } from './ai-connections';
import { runDocumentAgent } from './ai-agent';
import { AgentWorkspace, type AgentRun } from './ai-agent-store';
import { AgentWorkspaceView } from './ai-agent-view';
import { AiAttachments } from './ai-attachments';
import { AiProgressView } from './ai-progress';
import { buildAiReview, toggleAiReview, reviewComparison, type ReviewEntry } from './ai-review-model';
import { AiReviewDecorations, showDocxReview, clearDocxReview, scrollToDocxReview, renderReviewList, reviewCard } from './ai-review-view';
import type { HwpAiDocument } from './hwp-tools';
import type { IWorkbookData } from '@univerjs/core';
import { CodexModelPicker, type CodexModel } from './codex-models';
import { readHwpContext, validateHwpTools } from './hwp-tools';
import type { ToolCall } from './ai-tool-types';
import { readDocument, applyDocumentTools } from './document-tools';
import { readSpreadsheet, validateSpreadsheetTools } from './spreadsheet-tools';
import { importDocx, exportDocx, DEFAULT_PAGE } from './docx';
import { rememberDocxLayout } from './docx-text-edits';
import { sectionAt, validatedSectionPage, writeSectionProperties } from './section-layout';
import { importTextDocument } from './text-import';
import { PageBreak, DocumentFormat, setDocumentContent } from './extensions';
import { ObjectExtensions } from './objects';
import { createImageInput, hasPendingImageInput, insertImageFiles } from './image-input';
import { EstimateTableView, TableLayout } from './table-editing';
import { installContextEditing } from './context-editing';
import { ReviewExtensions, setTracking, isTracking, REVIEW_SKIP } from './review';
import { installAdvancedEditing, exportWithParts } from './advanced-ui';
import { loadDraft, saveDraft, clearDraft, type Page } from './storage';
import { icon } from './xp-icons';
import { installWordSearch } from './word-search';
import { chooseRecent, saveLocation, type Recent } from './recent-documents';
import { installWindowTitlebar } from './window-titlebar';
import { listenForOpenedDocuments } from './native-open';
import { documentBytes, importNativeDocument, openNativeDocument, printNativePdf, saveNativeDocument, type SaveRequest } from './document-ipc';
import { startupSession } from './startup-session';
import {installProjectLinks} from './project-links';
import { openBrowserFile, saveBrowserFile, supportsOpenFilePicker, supportsSaveFilePicker, type BrowserFileHandle } from './browser-files';
import { openPrintPreview, type PrintPreviewDocument, type PrintChoices } from './print-preview';
import './style.css';
import { AiConversations, type TurnRef } from './ai-conversations';
import { AiConversationView } from './ai-conversation-view';
import { MarkdownEditor, type MarkdownState } from './markdown-editor';
import { applyMarkdownTools, markdownContext, type MarkdownSnapshot } from './markdown-model';
import { aiQuickRequests, aiWorkbenchInstruction, type AiIntent } from './ai-workbench';

installMobileLayout();
const mobile = isAndroid();
// Back follows the last successful open, including SEND imports with no path.
let androidReturnToCaller=false;
const appleShortcuts = !mobile && /Mac|iPhone|iPad/i.test(navigator.platform);
const aiShortcut = appleShortcuts ? '⌘Enter' : 'Ctrl+Enter';
const withStudio = hasStudio();
const native = isTauri();
const button = (action:string,label:string,ico?:string,extra='') => `<button type="button" data-action="${action}" title="${label}" aria-label="${label}" ${extra}>${ico?icon(ico):''}${ico?'':label}</button>`;
const app=document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML=`
<div class="window docx-mode">
  <header class="titlebar" ${mobile?'':'data-tauri-drag-region="deep"'}>
    <span class="appmark"><img src="/document-icon-32.png" width="16" height="16" alt=""></span><span id="window-title">문서1 - Folio</span>
    <button type="button" hidden class="resume-studio" data-tauri-drag-region="false" data-action="studio"></button>
    <div class="window-buttons" data-tauri-drag-region="false">${button('minimize','최소화','minus')}${button('maximize','최대화','square')}${button('close','닫기','x','class="close-window"')}</div>
  </header>
  <nav class="menubar" aria-label="메뉴">
    <button data-menu="file">파일(<span>F</span>)</button><button data-menu="edit">편집(<span>E</span>)</button><button data-menu="view">보기(<span>V</span>)</button><button data-menu="insert">삽입(<span>I</span>)</button><button class="sheet-only" data-menu="format">서식(<span>O</span>)</button><button class="sheet-only" data-menu="tools">도구(<span>T</span>)</button><button class="sheet-only" data-menu="data">데이터(<span>D</span>)</button><button class="sheet-only" data-menu="window">창(<span>W</span>)</button><button class="sheet-only" data-menu="help">도움말(<span>H</span>)</button>
    <div class="embedded-document-actions">${button('save','저장','save')}${button('sidebar','AI 작업창','panel-right-close','class="embedded-ai-toggle"')}</div>
  <div class="toolbar" aria-label="문서 도구">
    <span class="toolbar-grip" aria-hidden="true"></span>
    <div class="tool-group">${button('new','새 문서 · ⌘N','file-text')}${button('open','문서 열기 · ⌘O','folder-open')}${button('save','저장 · ⌘S','save')}${button('print','인쇄 · ⌘P','printer')}</div>
    <div class="tool-group">${button('undo','실행 취소 · ⌘Z','undo-2')}${button('redo','다시 실행 · ⌘⇧Z','redo-2')}</div>
    <div class="tool-group">${button('table','표 삽입','table-2')}${button('search','찾기 및 바꾸기 · ⌘F','search')}</div>
    <div class="tool-group sheet-only">${button('sort-asc','오름차순 정렬','sort-asc')}${button('sort-desc','내림차순 정렬','sort-desc')}${button('filter','자동 필터','filter')}</div><div id="project-space" hidden><div id="project-links" role="group" data-tauri-drag-region="false" data-user-content></div></div><div class="toolbar-end"><button type="button" id="fit-width" data-action="fit-width" title="쪽 너비에 맞춤" aria-pressed="false">쪽 너비</button><select id="zoom" aria-label="확대 비율"><option value="0.65">65%</option><option value="0.75">75%</option><option value="0.9" selected>90%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option></select>${button('sidebar','작업창 표시 전환','panel-right-close')}</div>
  </div>
    <div class="menubar-right"><span class="save-dot" id="save-dot"></span><span id="save-state">문서 준비 중</span></div>
  </nav>
  <div class="toolbar format-toolbar" aria-label="서식 도구">
    <span class="toolbar-grip" aria-hidden="true"></span>
    <select id="block-style" aria-label="문단 스타일"><option value="p">본문</option><option value="1">제목 1</option><option value="2">제목 2</option><option value="3">제목 3</option></select>
    <select id="toolbar-font" aria-label="도구 모음 글꼴"><option value="Arial">Arial</option><option value="Malgun Gothic">맑은 고딕</option><option value="Apple SD Gothic Neo">Apple SD 산돌고딕 Neo</option><option value="Times New Roman">Times New Roman</option></select>
    <input id="toolbar-size" type="number" min="6" max="96" value="11" aria-label="도구 모음 글자 크기">
    <div class="tool-group">${button('bold','굵게','bold')}${button('italic','기울임','italic')}${button('underline','밑줄','underline')}</div>
    <div class="tool-group">${button('left','왼쪽 정렬','align-left')}${button('center','가운데 정렬','align-center')}${button('right','오른쪽 정렬','align-right')}${button('justify','양쪽 정렬','rows-3')}</div>
  </div>
  <main class="workspace">
    <section class="canvas" aria-label="문서 작업 영역"><div id="ai-review-toolbar" hidden><span id="ai-review-caption">AI 변경 검토</span><div role="group" aria-label="변경 보기"><button type="button" data-ai-view="original" aria-pressed="false">원문</button><button type="button" data-ai-view="result" aria-pressed="true">수정 후</button><button type="button" data-ai-view="diff" aria-pressed="false">변경 표시</button></div><button type="button" id="ai-review-prev" aria-label="이전 변경">◀</button><button type="button" id="ai-review-next" aria-label="다음 변경">▶</button><button type="button" id="ai-review-commit">선택 적용 · ${aiShortcut}</button></div><div class="ruler"><span>0</span><span>2</span><span>4</span><span>6</span><span>8</span><span>10</span><span>12</span><span>14</span><span>16</span><span>18</span></div><div class="document-wrap"><div id="editor"></div></div><div class="page-caption" id="page-caption">문서 · DOCX</div></section>
    <section id="hwp-host" aria-label="한글 문서 작업 영역" hidden></section><section id="spreadsheet-host" aria-label="스프레드시트 작업 영역" hidden></section><section id="pdf-host" aria-label="PDF 작업 영역" hidden></section><section id="pptx-host" aria-label="프레젠테이션 작업 영역" hidden></section><section id="markdown-host" aria-label="Markdown 작업 영역" hidden></section><div id="ai-document-overlay" hidden></div><aside class="inspector"><div class="tabs" role="tablist"><button class="active" data-tab="format" role="tab" aria-selected="true">서식</button><button data-tab="ai" role="tab" aria-selected="false">AI</button></div>
    <div id="panel-format" class="panel">
      <div class="panel-heading">서식 설정<span id="selection-kind">본문</span></div>
      <section class="control-section"><label class="field-label" for="font-family">서체</label><select id="font-family"><option value="Arial">Arial</option><option value="Malgun Gothic">맑은 고딕</option><option value="Apple SD Gothic Neo">Apple SD 산돌고딕 Neo</option><option value="Noto Sans KR">Noto Sans KR</option><option value="Times New Roman">Times New Roman</option><option value="Georgia">Georgia</option></select><div class="split-fields"><label>크기<input id="font-size" type="number" min="6" max="96" value="11" aria-label="글자 크기"></label><label>색상<input type="color" id="font-color" value="#222222" aria-label="글자 색상"></label></div><div class="segmented wide">${button('bold','굵게','bold')}${button('italic','기울임','italic')}${button('underline','밑줄','underline')}<button type="button" data-action="strike" aria-label="취소선" title="취소선"><s>S</s></button></div><div class="segmented wide">${button('superscript','위 첨자')}${button('subscript','아래 첨자')}</div></section>
      <section class="control-section"><div class="field-label">문단</div><div class="segmented wide">${button('left','왼쪽 정렬','align-left')}${button('center','가운데 정렬','align-center')}${button('right','오른쪽 정렬','align-right')}${button('justify','양쪽 정렬','rows-3')}</div><div class="split-fields"><label>줄 간격<select id="line-height"><option value="1">1.0</option><option value="1.15" selected>1.15</option><option value="1.5">1.5</option><option value="2">2.0</option></select></label><label>문단 뒤<input id="paragraph-space" type="number" min="0" max="72" value="6" aria-label="문단 뒤 간격"></label></div><div class="text-actions"><button data-action="bullet">• 글머리표</button><button data-action="ordered">1. 번호 목록</button></div></section>
      <section class="control-section"><div class="section-title">표 <span id="table-context">셀을 선택하세요</span></div><div class="table-actions"><button data-action="row-add" data-table-only>${icon('plus')}행 추가</button><button data-action="row-delete" data-table-only>${icon('minus')}행 삭제</button><button data-action="col-add" data-table-only>${icon('plus')}열 추가</button><button data-action="col-delete" data-table-only>${icon('minus')}열 삭제</button><button data-action="cell-merge" data-table-only>셀 병합</button><button data-action="cell-split" data-table-only>병합 해제</button></div><div class="split-fields"><label>셀 배경<input id="cell-color" type="color" value="#ffffff" aria-label="셀 배경색" data-table-only></label><button class="quiet" data-action="table-delete" data-table-only>표 삭제</button></div></section>
      <section class="control-section page-settings"><div class="field-label">현재 구역</div><div class="split-fields"><label>용지<select id="paper"><option value="letter">Letter</option><option value="a4">A4</option><option value="custom">사용자 지정</option></select></label><label>방향<select id="orientation"><option value="portrait">세로</option><option value="landscape">가로</option></select></label></div><div class="margin-fields"><label>위<input id="margin-top" type="number" min="0" max="1000" step="0.01" aria-label="위쪽 여백"></label><label>아래<input id="margin-bottom" type="number" min="0" max="1000" step="0.01" aria-label="아래쪽 여백"></label><label>왼쪽<input id="margin-left" type="number" min="0" max="1000" step="0.01" aria-label="왼쪽 여백"></label><label>오른쪽<input id="margin-right" type="number" min="0" max="1000" step="0.01" aria-label="오른쪽 여백"></label></div><span class="field-note" id="page-setting-scope">현재 구역 · 여백 단위 mm</span></section>
      <button class="panel-bottom" data-action="clear-format">서식 지우기</button>
    </div>
    <div id="panel-ai" class="panel" hidden><div class="panel-heading"><span id="ai-heading">AI 문서 에이전트</span><span id="ai-provider-label">OpenRouter</span></div><section class="control-section"><div class="ai-status"><span class="status-led"></span><span id="ai-connection">연결 설정 필요</span><button class="text-button" data-action="ai-settings">설정</button></div><div class="field-label">현재 문서</div><div id="ai-document-summary" class="ai-document-summary">문서 확인 중</div><div class="ai-workbench"><select id="ai-intent" aria-label="AI 작업"><option value="edit">수정하기</option><option value="ask">질문하기</option></select><select id="ai-scope" aria-label="AI 전송 범위"><option value="document">문서 전체</option><option value="selection">선택한 부분</option></select></div><div class="ai-quick-requests"><button type="button" data-ai-quick="polish">다듬기</button><button type="button" data-ai-quick="proofread">맞춤법</button><button type="button" data-ai-quick="summarize">요약</button><button type="button" data-ai-quick="explain">설명</button></div><label class="field-label" for="ai-prompt">요청</label><textarea id="ai-prompt" rows="4" placeholder="예: 회의 내용을 정리하고, 결정 사항과 담당자를 표로 만들어 줘."></textarea><details class="ai-rules"><summary>나의 작성 지침</summary><textarea id="ai-writing-rules" rows="3" maxlength="3000" aria-label="AI 작성 지침" placeholder="예: 자연스러운 한국어. 금액·날짜·이름은 유지."></textarea><p>이 기기에 저장하며, AI 요청에 함께 보냅니다.</p></details><div id="ai-attachment-area"></div><section id="ai-progress" hidden></section><button class="primary full" id="ai-submit" data-action="ai-generate">${icon('sparkles')}변경안 만들기</button><p id="ai-disclosure" class="field-note">문서 내용과 요청을 선택한 AI 서비스에 전송합니다.</p></section><section id="ai-result-section" class="control-section" hidden><div class="section-title">변경안<button class="text-button" data-action="ai-dismiss">닫기</button></div><div id="ai-message" class="ai-message" hidden></div><div id="ai-review-selection" class="ai-review-selection" hidden><label><input type="checkbox" id="ai-select-all" checked> 전체 선택</label><span id="ai-selection-count"></span></div><ol id="ai-changes" class="tool-preview ai-review-list"></ol><div id="ai-total-preview" class="ai-summary"></div><button class="primary full" id="ai-apply" data-action="ai-apply">${icon('check')}선택한 변경 적용 · ${aiShortcut}</button><p id="ai-preview-note" class="field-note">체크한 항목만 적용합니다. 실행 취소로 되돌릴 수 있습니다.</p></section></div>
    </aside>
  </main>
  <footer class="statusbar"><span id="status-message">준비</span><span class="status-right"><span id="word-count">0자</span><span id="page-size">Letter</span><button data-action="shortcuts">단축키</button></span></footer>
</div><div id="menu-popup" class="menu-popup" role="menu" hidden></div><div id="toast" hidden><span role="status"></span><button type="button" aria-label="알림 닫기">${icon('x')}</button></div><input id="file-input" type="file" accept="${DOCUMENT_ACCEPT}" hidden>
<dialog id="confirm-dialog" aria-labelledby="confirm-text"><div class="dialog-title">Folio</div><div class="dialog-content"><p id="confirm-text"></p><div class="dialog-actions"><button id="confirm-no">취소</button><button id="confirm-yes" class="primary">계속</button><button id="confirm-save" class="primary" hidden>저장</button></div></div></dialog>
<dialog id="search-dialog"></dialog>
<dialog id="ai-settings-dialog"><div class="dialog-title">AI 연결 설정<button data-action="dialog-close" aria-label="닫기">${icon('x')}</button></div><form id="ai-settings-form" class="dialog-content">${connectionControls}<div id="codex-settings" hidden><p id="codex-status" class="field-note">데스크톱 앱의 공식 Codex CLI 로그인을 사용합니다.</p><div class="split-fields"><button type="button" data-action="codex-login">Codex 로그인</button><button type="button" data-action="codex-status">상태 확인</button></div><div><button type="button" data-action="codex-cancel" hidden>로그인 취소</button></div><label>모델<select id="codex-model" disabled><option value="">Codex 기본 모델</option></select></label><label>Thinking · 추론 강도<select id="codex-effort" disabled><option value="">모델 기본값</option></select></label><p id="codex-model-note" class="field-note" role="status">로그인 후 모델 목록을 불러옵니다.</p></div>${connectionFooter}</form></dialog>`;
const $ = <T extends HTMLElement=HTMLElement>(selector:string) => document.querySelector<T>(selector)!;
// Bind only Folio-owned controls. The document, previews and conversation
// are separate surfaces. They must retain their exact original text.
bindRegionNames(...app.querySelectorAll<HTMLElement>('.workspace > section[aria-label],#ai-review-toolbar [role=group]'));
bindControls(...app.querySelectorAll('.window>.titlebar,.window>.menubar,.window>.toolbar,.statusbar,#menu-popup,#confirm-dialog .dialog-actions,#toast button,#search-dialog,.workspace .tabs,#panel-format,#ai-review-toolbar button,#panel-ai,#ai-settings-dialog'));
const aiRequestDetails=document.createElement('details');aiRequestDetails.id='ai-request-details';aiRequestDetails.open=true;
const aiRequestSummary=document.createElement('summary');aiRequestSummary.textContent='요청·참고 자료';aiRequestDetails.append(aiRequestSummary);
const aiRequestForm=$('#panel-ai > .control-section');aiRequestForm.before(aiRequestDetails);aiRequestDetails.append(aiRequestForm);
aiRequestDetails.after($('#ai-progress'));
const aiExplanation=document.createElement('details');aiExplanation.id='ai-explanation';aiExplanation.hidden=true;
const aiExplanationSummary=document.createElement('summary');aiExplanationSummary.textContent='AI 설명';aiExplanation.append(aiExplanationSummary,$('#ai-message'));$('#ai-result-section').append(aiExplanation);
const aiChangeDetail=document.createElement('section');aiChangeDetail.id='ai-change-detail';$('#ai-changes').before(aiChangeDetail);
function blankName(ext:string){
  const base=language()==='ko'?(ext==='xlsx'?'통합 문서':ext==='pptx'?'프레젠테이션':'문서')
    :(ext==='xlsx'?'Book':ext==='pptx'?'Presentation':'Document');
  return base+'1.'+ext;
}
let fileName=blankName('docx'), filePath:string|null=null, source:Uint8Array|undefined;
let nativeVersion:string|undefined;
let browserFileHandle:BrowserFileHandle|null=null;
let fileFormat:FileFormat='docx', hwp:HwpEditor|undefined, hwpState:HwpState|undefined;
let spreadsheet:SpreadsheetEditor|undefined, spreadsheetState:SpreadsheetState|undefined, spreadsheetRecovery:Uint8Array|undefined, spreadsheetRecoveredDirty=false;
let pdf:PdfEditor|undefined, pdfState:PdfState|undefined, pdfRecovery:Uint8Array|undefined, pdfRecoveredDirty=false;
let pptx:PptxEditor|undefined, pptxState:PptxState|undefined, pptxRecovery:Uint8Array|undefined, pptxRecoveredDirty=false;
let hwpRecovery:Uint8Array|undefined, hwpRecoveredDirty=false, recoveryWriting=false, recoveryAgain=false;
// Adopt an existing slot only after its document has been successfully restored.
let draftId:string=crypto.randomUUID();
let page:Page={width:215.9,height:279.4,marginTop:10.9,marginBottom:10.9,marginLeft:16.51,marginRight:16.51};
let dirty=false, revision=0, ready=false, saving=false, loading=false, picking=false, initializing=true, closing=false, recoveryTimer:ReturnType<typeof setTimeout>, toastTimer:ReturnType<typeof setTimeout>;
type AiProposalBase={conversation?:TurnRef;revision:number;calls:ToolCall[];entries:ReviewEntry[];selected:Set<number>;active:number;stale?:boolean;selectionError?:string;pending?:boolean};
type AiProposal=AiProposalBase&({mode:'document';snapshot:JSONContent}|{mode:'spreadsheet';snapshot:IWorkbookData;sheetRevision:number}|{mode:'hwp';snapshot:HwpAiDocument;hwpRevision:number}|{mode:'markdown';snapshot:MarkdownSnapshot});
let markdownState:MarkdownState|undefined;
let markdown:MarkdownEditor|undefined;
let aiReviewDisplay:'original'|'result'|'diff'='result';
let aiRequest: {id:string;controller:AbortController;revision?:number;mode:AiMode;conversation?:TurnRef}|undefined;
let aiBusy=false,aiApplying=false,aiProposal:AiProposal|null=null,codexLoggedIn=false,codexAuthBusy=false;
const codexPicker=new CodexModelPicker($<HTMLSelectElement>('#codex-model'),$<HTMLSelectElement>('#codex-effort'),$('#codex-model-note'));
const connections=new ConnectionView({native,mobile,picker:codexPicker,
  refreshCodex:()=>{void codexAuth().catch(error=>toast(errorMessage(error),true));},
  changed:message=>{updateAiSummary();toast(message);}
});
const editorExtensions=()=>[Pagination,AiReviewDecorations,StarterKit.configure({link:{openOnClick:false}}),TableKit.configure({table:{resizable:true,allowTableNodeSelection:true,View:EstimateTableView}}),TextStyleKit,TextAlign.configure({types:['heading','paragraph']}),PageBreak,DocumentFormat,...ObjectExtensions,...ReviewExtensions,TableLayout,createImageInput({onError:message=>toast(message,true)})];
const editor=new Editor({element:$('#editor'),extensions:editorExtensions(),content:{type:'doc',content:[{type:'paragraph'}]},editorProps:{attributes:{'aria-label':uiLabel('문서 본문'),role:'textbox','aria-multiline':'true',spellcheck:'false'}},onUpdate:({transaction})=>{if(!ready||fileFormat!=='docx'||!transaction.docChanged)return;dirty=true;revision++;syncPageControls();updateStatus();if(!$('#panel-ai').hidden)updateAiSummary();scheduleRecovery();},onSelectionUpdate:()=>syncControls(),onTransaction:()=>syncButtons()});
// Pagination, the status bar and the AI panel share a single pass over text.
let lastCounts:{doc:typeof editor.state.doc;letters:number;length:number}|undefined;
function documentCounts(){
  const doc=editor.state.doc;
  if(lastCounts?.doc!==doc){
    const value=editor.getText();
    lastCounts={doc,length:value.length,letters:value.replace(/\s/g,'').length};
  }
  return lastCounts;
}
editor.view.dom.addEventListener('pagination-change',()=>{syncWordZoom();if(fileFormat==='docx')$('#word-count').textContent=wordCount();});
editor.view.dom.addEventListener('pagination-error',(event)=>toast((event as CustomEvent<string>).detail,true));
const text = (id:string,value:string)=>{$(id).textContent=id==='#status-message'||id==='#save-state'?uiLabel(value):value;};
const toastBox=$('#toast'),toastText=$('#toast span');
function closeToast(){
  clearTimeout(toastTimer);toastBox.hidden=true;
  if($('#status-message').textContent===toastText.textContent&&toastBox.classList.contains('error'))
    text('#status-message','준비됨');
}
$('#toast button').onclick=closeToast;
function toast(message:string,error=false){
  showMessage(error?uiNotice(message):uiLabel(message),error);
}
function savedMessage(name:string){
  showMessage(language()==='en'?`Saved “${name}”`:`${name} 저장 완료`);
}
function showMessage(message:string,error=false){
  toastText.textContent=message;
  toastBox.classList.toggle('error',error);toastBox.hidden=false;toastText.scrollTop=0;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(closeToast,error?8000:4000);
  $('#status-message').textContent=message;
}
function errorMessage(error:unknown){
  // Errors created by the editor iframe have a different Error constructor.
  if(error && typeof error==='object' && 'message' in error && typeof error.message==='string')return error.message;
  return String(error);
}
const rulesInput=$<HTMLTextAreaElement>('#ai-writing-rules');
try{rulesInput.value=localStorage.getItem('officer-writing-rules')??'';}catch{}
rulesInput.addEventListener('input',()=>{try{localStorage.setItem('officer-writing-rules',rulesInput.value);}catch{toast('작성 지침을 이 기기에 저장하지 못했습니다.',true);}});
function setAiAction(){
  const ask=$<HTMLSelectElement>('#ai-intent').value==='ask';
  $('#ai-submit').innerHTML=icon('sparkles')+uiLabel(ask?'답변 받기':'변경안 만들기');
}
function changeAiRequest(){
  if(aiBusy)return;
  dismissAiReview();updateAiSummary();setAiAction();
}
for(const id of ['#ai-intent','#ai-scope'])$(id).addEventListener('change',changeAiRequest);
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-ai-quick]'))b.onclick=()=>{
  if(aiBusy)return;
  const preset=aiQuickRequests[b.dataset.aiQuick as keyof typeof aiQuickRequests];
  $<HTMLSelectElement>('#ai-intent').value=preset.intent;
  $<HTMLTextAreaElement>('#ai-prompt').value=language()==='en'?preset.english:preset.text;
  changeAiRequest();$('#ai-prompt').focus();
};
const aiConversationHost=document.createElement('section');aiConversationHost.id='ai-conversations';aiRequestDetails.before(aiConversationHost);
const aiAgentHost=document.createElement('section');aiAgentHost.id='ai-agent-workspace';aiRequestDetails.after(aiAgentHost);
let aiAgentView:AgentWorkspaceView|undefined;
const agentWorkspace=new AgentWorkspace(()=>{aiAgentView?.render();});
aiAgentView=new AgentWorkspaceView(aiAgentHost,agentWorkspace,e=>toast(errorMessage(e),true));
let aiConversationView:AiConversationView|undefined;
const aiConversations=new AiConversations(savedFrom=>{
  if(!aiConversationHost.isConnected)return;
  aiConversationView?.render();
  const key=aiConversations.documentKey;
  if(key&&agentWorkspace.key!==key)void agentWorkspace.bind(key,fileFormat,savedFrom);
  updateAiSummary();
});
aiConversationView=new AiConversationView(aiConversationHost,aiConversations,{
  newThread:()=>{if(aiBusy||aiConversations.loading)return;dismissAiReview();resetAiInput();aiConversations.newThread();$('#ai-prompt').focus();},
  select:id=>{if(aiBusy||aiConversations.loading||aiConversations.active?.id===id)return;dismissAiReview();resetAiInput();aiConversations.select(id);},
  reuse:value=>{if(aiBusy)return;$<HTMLTextAreaElement>('#ai-prompt').value=value;aiRequestDetails.open=true;$('#ai-prompt').focus();},
  feedback:turnId=>aiAgentView?.feedback(turnId),
});
function resetAiInput(){
  $<HTMLTextAreaElement>('#ai-prompt').value='';
  $<HTMLSelectElement>('#ai-scope').value='document';
  aiAttachments.reset();
  aiProgress.hide();
  text('#ai-message','');
  $('#ai-changes').replaceChildren();
}
function notifyDocumentLoaded(){
  if(aiRequest){
    aiRequest.controller.abort();
    if(aiRequest.conversation)aiConversations.status(aiRequest.conversation,'cancelled','문서를 전환해 요청을 종료했습니다.');
  }
  resetAiInput();
  closeMenu();
  // Native paths identify saved documents; untitled/recovered documents use a
  // separate local key. Never join unrelated files merely because names match.
  void aiConversations.bind(filePath?`native:${filePath}`:`untitled:${crypto.randomUUID()}`,fileName);
  document.dispatchEvent(new Event('document-loaded'));
  if(isHwpFormat(fileFormat)){
    if(hwpState)setZoomSelector(hwpState.zoom);
    // During replacement both the frame and host can still be inert. Restore
    // the input after they become interactive, unless another field took focus.
    const opened=hwp;
    requestAnimationFrame(()=>{if(opened===hwp&&isHwpFormat(fileFormat))opened?.focusAfterOpen?.();});
  }
}
async function finishAiConversation(){
  aiRequest?.controller.abort();if(aiRequest?.conversation)aiConversations.status(aiRequest.conversation,'cancelled','앱을 닫아 요청을 종료했습니다.');await aiConversations.flush();await agentWorkspace.flush();
}
let pendingDocumentSave:{finished:Promise<boolean>;written:boolean}|undefined;
async function saveDocument(saveAs=false){
  if(saving)return false;
  const pending={finished:saveDocumentAndHistory(saveAs),written:false};
  pendingDocumentSave=pending;
  try{return await pending.finished;}
  finally{if(pendingDocumentSave===pending)pendingDocumentSave=undefined;}
}
async function saveDocumentAndHistory(saveAs:boolean){
  const key=aiConversations.documentKey;
  const saved=await saveDocumentContent(saveAs);
  if(!saved||key!==aiConversations.documentKey)return false;
  if(filePath&&`native:${filePath}`!==key){const proposal=aiProposal;aiRequest?.controller.abort();await aiConversations.savedAs(`native:${filePath}`,fileName);if(proposal?.conversation&&!proposal.pending&&aiProposal===proposal&&aiConversations.active)proposal.conversation={...proposal.conversation,threadId:aiConversations.active.id};else if(proposal?.pending)dismissAiReview();scheduleRecovery();}
  else if(aiConversations.active)await aiConversations.savedAs(key,fileName);
  return true;
}
const aiAttachments=new AiAttachments($('#ai-attachment-area'),()=>updateAiSummary());
const aiProgress=new AiProgressView($('#ai-progress'),()=>aiRequest?.controller.abort(),()=>{void aiGenerate().catch(error=>toast(errorMessage(error),true));});
function updateWindowTitle(){
  const title=`${fileName.replace(/\.(docx|hwp|hwpx|xlsx|xls|csv|pdf|pptx|md)$/i,'')}${dirty?' *':''} - Folio`;
  text('#window-title',title);
  if(!document.querySelector('#studio[open]')&&document.title!==title){
    document.title=title;
    startupSession.setTitle?.(title);
  }
}
function wordCount(){
  const pages=paginationLayout(editor.view.dom)?.count??1, chars=documentCounts().letters;
  return language()==='ko'?`${pages}쪽 · ${chars.toLocaleString('ko-KR')}자`
    :`${pages} ${pages===1?'page':'pages'} · ${chars.toLocaleString('en-US')} chars`;
}
function documentStatus(){
  const en=language()==='en';
  if(fileFormat==='docx')return wordCount();
  if(fileFormat==='md'){
    const lines=markdownState?.lines??0, chars=(markdownState?.length??0).toLocaleString();
    return en?`${lines} ${lines===1?'line':'lines'} · ${chars} chars`:`${lines}줄 · ${chars}자`;
  }
  if(fileFormat==='pptx')return en?`Slide ${pptxState?.currentPage??1} of ${pptxState?.pageCount??0}`:`${pptxState?.currentPage??1} / ${pptxState?.pageCount??0}장`;
  if(fileFormat==='pdf')return en?`Page ${pdfState?.currentPage??1} of ${pdfState?.pageCount??0}`:`${pdfState?.currentPage??1} / ${pdfState?.pageCount??0}쪽`;
  if(isHwpFormat(fileFormat)){
    const pages=hwpState?.pageCount??0;
    return en?pages+(pages===1?' page':' pages'):pages+'쪽';
  }
  const count=spreadsheetState?.sheetCount??0;
  return count+(en?(count===1?' sheet':' sheets'):'개 시트')+' · '+(spreadsheetState?.activeSheetName??'');
}
function updateStatus(){invalidateAiReview();updateWindowTitle();text('#save-state',saving?'저장 중…':dirty?'수정됨':filePath||browserFileHandle?'저장됨':'새 문서');$('#save-dot').classList.toggle('dirty',dirty);$('#save-state').title=filePath?saveLocation(filePath):browserFileHandle?.name??uiLabel('아직 저장 위치를 지정하지 않았습니다.');text('#word-count',documentStatus());text('#page-caption',`${fileName} · ${fileFormat.toUpperCase()}`);}
function draft(){return {id:draftId,content:fileFormat==='docx'?editor.getJSON():{type:'doc'},source: fileFormat==='docx'?source:undefined,page:{...page},name:fileName,time:Date.now(),dirty,format:fileFormat,hwpBytes:isHwpFormat(fileFormat)?hwpRecovery:undefined,spreadsheetBytes:isSpreadsheetFormat(fileFormat)?spreadsheetRecovery:undefined,pdfBytes:fileFormat==='pdf'?pdfRecovery:undefined,pptxBytes:fileFormat==='pptx'?pptxRecovery:undefined,aiConversationDocumentKey:aiConversations.documentKey,markdownBytes:fileFormat==='md'?markdown?.recovery()??undefined:undefined};}
async function persistRecovery(cachedSheet?:SpreadsheetExport){
  if(loading||closing||initializing)return;
  if(recoveryWriting){recoveryAgain=true;return;}
  recoveryWriting=true;
  const expectedRevision=revision;
  try {
    if(fileFormat==='md'&&markdown?.inComposition){recoveryAgain=true;return;}
    if(fileFormat==='pptx'&&pptx&&dirty){
      const result=await pptx.export({recovery:true});
      if(result===null||revision!==expectedRevision){recoveryAgain=true;return;}
      pptxRecovery=result.bytes;
    }
    if(fileFormat==='pdf'&&pdf&&dirty){
      const result=await pdf.export({recovery:true});
      if(result===null||revision!==expectedRevision){recoveryAgain=true;return;}
      pdfRecovery=result.bytes;
    }
    if(isSpreadsheetFormat(fileFormat)&&spreadsheet&&dirty){
      const result=cachedSheet&&spreadsheetState?.revision===cachedSheet.revision?cachedSheet:await spreadsheet.export({recovery:true});
      if(result===null||revision!==expectedRevision){recoveryAgain=true;return;}
      spreadsheetRecovery=result.bytes;
    }
    if(isHwpFormat(fileFormat)&&hwp&&dirty){
      const result=await hwp.export(fileFormat,{recovery:true});
      if(result===null||revision!==expectedRevision){recoveryAgain=true;return;}
      hwpRecovery=result.bytes;
    }
    if(closing||loading||expectedRevision!==revision)return;
    await saveDraft(draft());
  } finally {
    recoveryWriting=false;
    if(recoveryAgain&&!closing){recoveryAgain=false;scheduleRecovery();}
  }
}
function scheduleRecovery(){if(initializing||closing)return;clearTimeout(recoveryTimer);recoveryTimer=setTimeout(()=>{void persistRecovery().catch(()=>toast('복구 사본을 저장하지 못했습니다. 문서를 저장해 주세요.',true));},1500);}
function chooseConfirmation(message:string,yes:string,offerSave=false){
  text('#confirm-text',message);text('#confirm-yes',uiLabel(yes));
  const dlg=$<HTMLDialogElement>('#confirm-dialog'),save=$<HTMLButtonElement>('#confirm-save');
  save.hidden=!offerSave;$('#confirm-yes').classList.toggle('primary',!offerSave);
  dlg.showModal();
  return new Promise<'yes'|'save'|'cancel'>(resolve=>{
    let settled=false;
    const finish=(answer:'yes'|'save'|'cancel')=>{
      if(settled)return;settled=true;dlg.close();save.hidden=true;save.onclick=null;
      $('#confirm-yes').classList.add('primary');resolve(answer);
    };
    $('#confirm-yes').onclick=()=>finish('yes');$('#confirm-no').onclick=()=>finish('cancel');
    save.onclick=()=>finish('save');dlg.oncancel=e=>{e.preventDefault();finish('cancel');};
  });
}
async function confirmAction(message:string,yes='계속'){return await chooseConfirmation(uiLabel(message),yes)==='yes';}
const imagePendingMessage='이미지를 넣고 있습니다. 완료 후 다시 시도하세요.';
function insertingImages(){return fileFormat==='docx'&&hasPendingImageInput(editor);}
function deferForImages(){
  if(!insertingImages())return false;
  toast(imagePendingMessage);
  return true;
}
async function canDiscard(){
  if(saving||loading||picking||initializing||closing||aiApplying||printing){toast('파일 작업이 끝난 뒤 다시 시도하세요.');return false;}
  if($<HTMLDialogElement>('#confirm-dialog').open||deferForImages())return false;
  if(!dirty)return true;
  const prompt=language()==='en'?`Save changes to “${fileName}”?`:`“${fileName}”의 변경 내용을 저장할까요?`;
  const prompted=revision;
  const choice=await chooseConfirmation(prompt,'변경 버리기',true);
  if(choice==='yes'){
    if(deferForImages())return false;
    if(revision===prompted)return true;
    toast('확인하는 동안 문서가 바뀌었습니다. 변경 내용을 확인하세요.',true);
    return false;
  }
  if(choice!=='save')return false;
  try{
    // Undo can clear the dirty bit even if the user cancels the picker.
    const saved=await saveDocument();
    return saved&&!dirty&&!document.querySelector('dialog[open]')&&!deferForImages();
  }catch(error){toast(errorMessage(error),true);return false;}
}
function resetHistory(){editor.view.updateState(EditorState.create({doc:editor.state.doc,schema:editor.schema,plugins:editor.state.plugins}));}
function currentSection(){
  const selection=editor.state.selection;
  return sectionAt(editor.state.doc,selection instanceof NodeSelection?selection.from:selection.head,page);
}
function syncPageControls(force=false){
  if(fileFormat!=='docx')return;
  const section=currentSection(),current=section.page;
  const short=Math.min(current.width,current.height),long=Math.max(current.width,current.height);
  const paper=Math.abs(short-210)<.1&&Math.abs(long-297)<.1?'a4':Math.abs(short-215.9)<.1&&Math.abs(long-279.4)<.1?'letter':'custom';
  $<HTMLSelectElement>('#paper').value=paper;
  $<HTMLSelectElement>('#orientation').value=current.width>current.height?'landscape':'portrait';
  for(const [key,id]of [['marginTop','top'],['marginBottom','bottom'],['marginLeft','left'],['marginRight','right']]as const){
    const input=$<HTMLInputElement>(`#margin-${id}`);
    if(force||document.activeElement!==input)input.value=String(Math.round(current[key]*100)/100);
  }
  const label=paper==='a4'?'A4':paper==='letter'?'Letter':`${Math.round(current.width*100)/100} × ${Math.round(current.height*100)/100}mm`;
  text('#page-size',language()==='en'?`Section ${section.index+1} · ${label} · ${current.width>current.height?'Landscape':'Portrait'}`:`구역 ${section.index+1} · ${label} · ${current.width>current.height?'가로':'세로'}`);
  text('#page-setting-scope',language()==='en'?`Section ${section.index+1} · Margins in mm`:`현재 구역 ${section.index+1}에 적용 · 여백 단위 mm`);
  const ruler=$('.ruler'),signature=`${current.width}/${current.marginLeft}/${current.marginRight}`;
  ruler.style.width=`${current.width}mm`;
  ruler.style.setProperty('--ruler-margin-left',`${current.marginLeft}mm`);
  ruler.style.setProperty('--ruler-margin-right',`${current.marginRight}mm`);
  ruler.setAttribute('aria-label',language()==='en'?`Section ${section.index+1} ruler in centimeters`:`구역 ${section.index+1} 눈금자 · 단위 cm`);
  if(ruler.dataset.geometry!==signature){
    ruler.dataset.geometry=signature;ruler.replaceChildren();
    for(let mm=0;mm<=current.width-current.marginLeft-current.marginRight+.01;mm+=20){
      const tick=document.createElement('span');tick.textContent=String(mm/10);tick.style.left=`${current.marginLeft+mm}mm`;ruler.append(tick);
    }
  }
}
function setPage(){
  setPaginationPage(editor.view.dom,page);
  syncWordZoom(true);
  syncPageControls(true);
}

type DocumentFile={bytes:Uint8Array;name:string;path:string|null;version?:string;handle?:BrowserFileHandle};
type Replacement=DocumentFile|{create:'pptx'|'xlsx'|'hwp'|'hwpx'};
async function loadDocumentContent({bytes,name,path}:DocumentFile,verify:()=>void){
  if(loading||saving)return false;
  const format=documentFormat(name);validateDocumentSize(bytes,allowsEmptyDocument(format));
  if(isSpreadsheetFormat(format))return loadSpreadsheetDocument(bytes,name,path,verify);
  if(isHwpFormat(format))return loadHwpDocument(bytes,name,path,format,verify);
  if(format==='pdf')return loadPdfDocument(bytes,name,path,verify);
  if(format==='pptx')return loadPptxDocument(bytes,name,path,false,verify);
  if(format==='md')return loadMarkdownDocument(bytes,name,path);
  if(isPresentationImportFormat(format))return loadPresentationImport(bytes,name,format,verify);
  loading=true;text('#status-message','문서를 여는 중…');
  try{
    const converted=isImportFormat(format);
    let imported:Awaited<ReturnType<typeof importDocx>>;
    if(isTextImportFormat(format)){
      const textDocument=importTextDocument(bytes,format);
      // Serialize before replacing the current editor so conversion failures are atomic.
      imported={...textDocument,source:await exportDocx(textDocument.content),page:{...DEFAULT_PAGE}};
    }else if(converted){
      if(!native)throw new Error('DOC·RTF·ODT 가져오기는 macOS Folio 앱에서 지원합니다.');
      text('#status-message','문서를 DOCX로 변환하는 중…');
      const convertedDocument=await importNativeDocument(bytes,format,mobile);
      imported=await importDocx(convertedDocument.bytes);
      imported.warnings.unshift(...convertedDocument.warnings,'변환된 문서의 표·그림·쪽 배치를 확인해 주세요. 복잡한 서식은 달라질 수 있습니다.');
    }else imported=await importDocx(bytes);
    verify();
    ready=false;setDocumentMode('docx');setTracking(editor,false);editor.commands.command(setDocumentContent(imported.content));resetHistory();
    source=imported.source;page=imported.page;fileName=converted?name.replace(/\.[^.]+$/,'.docx'):name;filePath=converted?null:path;browserFileHandle=null;
    dismissAiReview();
    if(!converted)rememberDocxLayout(source,editor.getJSON(),page);
    dirty=converted;revision++;ready=true;setPage();updateStatus();syncControls();updateAiSummary();scheduleRecovery();
    notifyDocumentLoaded();
    const message=converted?'원본은 유지됩니다. 편집한 내용은 새 DOCX로 저장하세요.':'문서를 열었습니다.';
    text('#status-message',message);
    if(converted||imported.warnings.length)showWarnings([...(converted?[message]:[]),...imported.warnings]);
    return true;
  }finally{loading=false;scheduleRecovery();}
}
function showWarnings(warnings:string[]){toast(warnings.map(uiLabel).join(' · '));}
// A new engine can take several seconds to start. Keep listening to the
// outgoing editor for IME commits and other edits queued before it became inert.
let outgoingFormat:FileFormat|undefined;
function loadingIncomingEditor(){return loading&&outgoingFormat!==fileFormat;}
async function replaceDocument(select:()=>Replacement|Promise<Replacement|null>,androidIntent=false){
  if(document.querySelector('dialog[open]')||!await canDiscard()||picking||loading||closing)return;
  picking=true;
  const approved=revision,wasDirty=dirty,wasEditable=editor.isEditable;
  const focused=document.activeElement;
  const controls=Array.from(app.querySelectorAll<HTMLElement>('.window>.menubar,.window>.format-toolbar,.workspace>*,#menu-popup'))
    .filter(control=>!control.inert);
  const overlay=document.createElement('div');
  overlay.className='document-opening';overlay.setAttribute('role','status');
  const timer=setTimeout(()=>{
    overlay.textContent=uiLabel('편집기를 준비하는 중…');
    $('.workspace').append(overlay);
  },150);
  let opened=false,remember:string|null=null,focusMarkdown=false;
  function verify(){
    if(revision!==approved||!wasDirty&&dirty||insertingImages()||document.querySelector('dialog[open]'))
      throw new Error(uiLabel('확인하는 동안 문서가 바뀌었습니다. 변경 내용을 확인하세요.'));
  }
  try{
    controls.forEach(control=>{control.inert=true;});
    editor.setEditable(false,false);
    verify();
    const incoming=await select();
    if(!incoming)return;
    verify();
    // A replacement in the same engine sends its own initial state before
    // load resolves. The engine stages that replacement internally.
    const format='create' in incoming?incoming.create:documentFormat(incoming.name);
    const target=isSpreadsheetFormat(format)?'xlsx':isPresentationImportFormat(format)?'pptx':isImportFormat(format)?'docx':format;
    const sameEditor=target===fileFormat||isHwpFormat(target)&&isHwpFormat(fileFormat);
    outgoingFormat=sameEditor?undefined:fileFormat;
    // Word still has the original document until setDocumentContent. The
    // embedded engines have already swapped their own document when load()
    // returns. Rolling back only the filename would redirect the next save.
    const verifySwitch=()=>{if(!sameEditor||target==='docx')verify();};
    if('create' in incoming){
      if(incoming.create==='pptx')await newPptxDocument(verifySwitch);
      else if(incoming.create==='xlsx')await loadSpreadsheetDocument(undefined,blankName('xlsx'),null,verifySwitch);
      else await newHwpDocument(incoming.create,verifySwitch);
    }else{
      if(!await loadDocumentContent(incoming,verifySwitch))return;
      nativeVersion=filePath===incoming.path?incoming.version:undefined;
      if(incoming.handle&&format===fileFormat){browserFileHandle=incoming.handle;updateStatus();}
      remember=incoming.path;
      focusMarkdown=fileFormat==='md'&&!incoming.bytes.length;
    }
    if(mobile)androidReturnToCaller=androidIntent;
    opened=true;
  }finally{
    outgoingFormat=undefined;picking=false;
    clearTimeout(timer);overlay.remove();
    editor.setEditable(wasEditable,false);
    controls.forEach(control=>{control.inert=false;});
    if(isSpreadsheetFormat(fileFormat))refreshVisibleSheet();
    if(!document.querySelector('dialog[open]')){
      // WebKitGTK can keep the old contenteditable focused across the inert
      // transition while detaching its input context. Reattach it only after
      // a successful desktop import, without stealing focus from another field.
      const active=document.activeElement;
      if(opened&&!mobile&&fileFormat==='docx'&&wasEditable&&active===editor.view.dom)editor.view.dom.blur();
      if(document.activeElement===document.body){
        if(!opened&&focused instanceof HTMLElement&&focused.isConnected&&!focused.closest('[hidden],[inert]'))focused.focus({preventScroll:true});
        if(opened&&!mobile&&fileFormat==='docx'&&wasEditable)editor.view.focus();
        if(focusMarkdown)markdown?.input.focus({preventScroll:true});
      }
    }
  }
  // Do not keep the new renderer inert while recording the recent file.
  if(remember)await startupSession.remember?.(remember);
}
async function newDocument(format:FileFormat=fileFormat){
  if(format==='pptx'||isHwpFormat(format)||isSpreadsheetFormat(format)){
    const create=isSpreadsheetFormat(format)?'xlsx':format;
    return replaceDocument(()=>({create}));
  }
  if(document.querySelector('dialog[open]')||!await canDiscard())return;
  if(format==='md'){
    const opened=await loadMarkdownDocument(new Uint8Array(),blankName('md'),null);
    if(mobile&&opened)androidReturnToCaller=false;
    return opened;
  }
  loadBlank();
}
async function chooseTemplate(selectedId?:string){
  const id=selectedId??await selectDocumentTemplate();
  if(id&&await canDiscard())loadBlank(getDocumentTemplate(id));
}
function loadBlank(template?:DocumentTemplate){
  clearTimeout(recoveryTimer);ready=false;setDocumentMode('docx');
  setTracking(editor,false);editor.commands.command(setDocumentContent(template?.content??{type:'doc',content:[{type:'paragraph'}]}));resetHistory();
  source=undefined;fileName=template?template.name+'.docx':blankName('docx');filePath=null;browserFileHandle=null;
  page={width:210,height:297,marginTop:20,marginBottom:20,marginLeft:20,marginRight:20};
  dirty=!!template;revision++;ready=true;
  dismissAiReview();
  setPage();updateStatus();syncControls();updateAiSummary();scheduleRecovery();
  notifyDocumentLoaded();text('#status-message','새 문서');editor.commands.focus('start');
  if(mobile)androidReturnToCaller=false;
}
async function openRecent(){
  if(!native||mobile||document.querySelector('dialog[open]'))return;
  picking=true;
  let item:Recent|undefined;
  try{
    item=await chooseRecent(await invoke<Recent[]>('list_recent_documents'));
  }finally{picking=false;}
  if(!item)return;
  if(filePath===item.path){toast('이미 열려 있는 문서입니다.');return;}
  await openDocument(false,item.path);
}
async function openDocument(importCopy=false,recentPath?:string){
  if(deferForImages())return;
  if(importCopy||(!native&&!supportsOpenFilePicker())){if(saving||loading||picking){toast('파일 작업을 마친 뒤 열어 주세요.');return;}$<HTMLInputElement>('#file-input').click();return;}
  await replaceDocument(async()=>{
    if(native){
      // Re-read the verified path after Save As or the discard prompt has completed.
      const result=await openNativeDocument(recentPath);
      return result&&{...result,bytes:documentBytes(result.bytes)};
    }
    const result=await openBrowserFile();
    return result&&{...result,path:null};
  });
}
async function copyDocumentBytes(currentFormat:FileFormat){
  return currentFormat==='md'?markdown!.export().bytes:currentFormat==='pptx'?(await pptx!.export()).bytes:
    currentFormat==='pdf'?(await pdf!.export()).bytes:isSpreadsheetFormat(currentFormat)?(await spreadsheet!.export()).bytes:
    isHwpFormat(currentFormat)?(await hwp!.export(currentFormat)).bytes:
    await exportWithParts(editor.getJSON(),{source,page:{...page}});
}
async function downloadCopy(){
  if(loading||saving||picking||deferForImages())return;
  const currentName=fileName,currentFormat=fileFormat;
  const bytes=await copyDocumentBytes(currentFormat);
  if(inGpui){await gpuiSave(currentName,bytes);return;}
  const url=URL.createObjectURL(new Blob([bytes.slice().buffer],{type:DOCUMENT_MIME[currentFormat]}));
  const link=document.createElement('a');link.href=url;link.download=currentName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  toast('현재 내용의 사본을 다운로드했습니다. 원본 저장 위치와 수정 상태는 유지됩니다.');
}
async function saveNative(request:SaveRequest){
  type Destination={path:string;name:string;version?:string};
  let result:Destination|null;
  try{
    result=await saveNativeDocument(request.path&&nativeVersion?{...request,expectedVersion:nativeVersion}:request,mobile);
  }catch(error){
    if(!request.path||errorMessage(error)!=='OFFICER_DOCUMENT_CHANGED')throw error;
    if(!await confirmAction('원본이 다른 곳에서 변경되었거나 이동되어 저장을 멈췄습니다. 현재 편집 내용을 다른 이름으로 저장할까요?','사본 저장'))return null;
    const suggestedName=suggestedCopyName(request.suggestedName,'conflict');
    result=await saveNativeDocument({bytes:request.bytes,path:null,suggestedName},mobile);
  }
  if(result){
    // A clean document may still be waiting in Save As. Only an acknowledged
    // write allows a close request to wait for recovery and history updates.
    if(pendingDocumentSave)pendingDocumentSave.written=true;
    nativeVersion=result.version;
    await startupSession.remember?.(result.path);
  }
  return result;
}
async function saveDocumentContent(saveAs=false){
  if(saving||loading||deferForImages())return;
  if(fileFormat==='md')return saveMarkdownDocument(saveAs);
  if(fileFormat==='pdf')return savePdfDocument(saveAs);
  if(fileFormat==='pptx')return savePptxDocument(saveAs);
  if(isSpreadsheetFormat(fileFormat))return saveSpreadsheetDocument(saveAs);if(isHwpFormat(fileFormat))return saveHwpDocument(saveAs);
  saving=true;updateStatus();
  const savedRevision=revision,savePath=filePath,saveName=fileName,saveSource=source,savePage={...page},saveHandle=browserFileHandle;
  const snap=editor.getJSON();
  let bytes:Uint8Array|undefined,savedToDestination=false;
  const serialize=async()=>bytes=await exportWithParts(snap,{source:saveSource,page:savePage});
  try{
    if(native){
      const data=await serialize();
      const result=await saveNative({bytes:data,path:saveAs?null:savePath,suggestedName:saveName});
      if(!result)return;fileName=result.name;filePath=result.path;savedToDestination=true;
    }else if(supportsSaveFilePicker()||(!saveAs&&saveHandle)){
      const result=await saveBrowserFile(serialize,{handle:saveHandle,saveAs,suggestedName:saveName});
      if(!result)return;fileName=result.name;browserFileHandle=result.handle;savedToDestination=true;
    }else{
      const data=await serialize();
      const blob=new Blob([data.slice().buffer],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=saveName;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    if(savedToDestination&&revision===savedRevision)dirty=false;
    await saveDraft(draft()).catch(()=>toast('DOCX는 저장했지만 복구 사본을 갱신하지 못했습니다.',true));
    if(savedToDestination)savedMessage(fileName);else toast('이 브라우저는 원본 덮어쓰기를 지원하지 않아 사본을 다운로드합니다. 데스크톱 앱에서는 원래 위치에 저장됩니다.');
    return savedToDestination;
  }finally{saving=false;updateStatus();}
}

let wordSidebarHidden=mobile;
let wordTab='format';
function setDocumentMode(format:FileFormat){
  closeToast();
  const ws=$('.workspace');
  if(fileFormat==='docx'&&format!=='docx'){
    wordSidebarHidden=ws.classList.contains('hide-sidebar');
    wordTab=$<HTMLElement>('[data-tab].active')?.dataset.tab??'format';
  }
  if(fileFormat==='docx'&&format!=='docx'&&typeof wordZoom!=='number')setZoomSelector(.9);
  if(!['md','docx'].includes(format))ws.classList.remove('hide-sidebar');
  const enteringWord=format==='docx'&&fileFormat!=='docx';
  const enteringMarkdown=format==='md'&&fileFormat!=='md';
  const enteringSheet=isSpreadsheetFormat(format)&&!isSpreadsheetFormat(fileFormat);
  if(isHwpFormat(format)&&!isHwpFormat(fileFormat))$('.workspace').classList.remove('hwp-ai-open');
  // WebKit can send text to a hidden contenteditable via the last DOM range,
  // even after focus has moved to the body. Keep the Word editor inactive
  // across the temporary workspace lock used while a file is loading.
  const wordHost=$('#editor');
  if(fileFormat==='docx'&&format!=='docx'){
    const active=document.activeElement;
    if(active instanceof HTMLElement&&wordHost.contains(active))active.blur();
    const selection=document.getSelection();
    if(selection)for(let i=selection.rangeCount-1;i>=0;i--){
      const range=selection.getRangeAt(i);
      if(wordHost.contains(range.startContainer)||wordHost.contains(range.endContainer))selection.removeRange(range);
    }
  }
  wordHost.toggleAttribute('inert',format!=='docx');
  fileFormat=format;
  startupSession.menuMode?.(isSpreadsheetFormat(format)?'sheet':format);
  $('.window').classList.toggle('docx-mode',format==='docx');
  $('.window').classList.toggle('markdown-mode',format==='md');$('#markdown-host').hidden=format!=='md';
  if(enteringWord){ws.classList.toggle('hide-sidebar',wordSidebarHidden);activateTab(wordTab);}
  if(enteringMarkdown){ws.classList.add('hide-sidebar');activateTab('ai');}
  if(enteringSheet)$('.workspace').classList.remove('sheet-ai-open');
  const fileIcon=isSpreadsheetFormat(format)?'sheet-document':isHwpFormat(format)?'hwp-document':
    format==='pptx'?'presentation':format==='md'?'markdown':format==='pdf'?'pdf-document':'file-text';
  $('.appmark').innerHTML=icon(fileIcon);
  $('.window').classList.toggle('pptx-mode',format==='pptx');
  $('#pptx-host').hidden=format!=='pptx';
  if(format!=='pptx'){pptxRecoveredDirty=false;pptxRecovery=undefined;pptxState=undefined;}
  $('.window').classList.toggle('pdf-mode',format==='pdf');
  $('#pdf-host').hidden=format!=='pdf';
  if(format!=='pdf'){pdfRecoveredDirty=false;pdfRecovery=undefined;pdfState=undefined;}
  $('.window').classList.toggle('hwp-mode',isHwpFormat(format));
  $('.window').classList.toggle('spreadsheet-mode',isSpreadsheetFormat(format));
  $('#spreadsheet-host').hidden=!isSpreadsheetFormat(format);
  $('#hwp-host').hidden=!isHwpFormat(format);
  if(!isSpreadsheetFormat(format)){spreadsheetRecoveredDirty=false;spreadsheetRecovery=undefined;spreadsheetState=undefined;}
  if(!isHwpFormat(format)){hwpRecoveredDirty=false;hwpRecovery=undefined;hwpState=undefined;}
}
function ensureMarkdown(){
  if(!markdown)markdown=new MarkdownEditor($('#markdown-host'),{
    onState:state=>{const changed=markdownState?.revision!==state.revision;markdownState=state;if(fileFormat!=='md'||loadingIncomingEditor()||closing)return;if(changed){revision++;dirty=state.dirty;scheduleRecovery();updateStatus();syncButtons();}if(!$('#panel-ai').hidden)updateAiSummary();},
    onError:message=>toast(message,true),onAi:()=>{activateTab('ai');$('.workspace').classList.remove('hide-sidebar');$<HTMLSelectElement>('#ai-scope').value='selection';updateAiSummary();$('#ai-prompt').focus();},
    resolveImage:native?async href=>{if(!filePath)throw new Error('저장된 Markdown의 폴더가 필요합니다.');return invoke<string>('read_markdown_image',{path:filePath,href:decodeURIComponent(href)});}:undefined,
    openLink:native?async href=>{await invoke('open_markdown_link',{href});}:undefined,
  });return markdown;
}
async function loadMarkdownDocument(bytes:Uint8Array,name:string,path:string|null){
  loading=true;const previousFormat=fileFormat;try{
    const instance=ensureMarkdown();instance.load(bytes,false);setDocumentMode('md');fileName=name;filePath=path;browserFileHandle=null;source=undefined;dirty=false;revision++;ready=true;dismissAiReview();
    // Resolve relative resources only after the new document path is installed.
    instance.render();instance.setZoom(Number($<HTMLSelectElement>('#zoom').value));updateStatus();syncButtons();updateAiSummary();text('#page-size','Markdown');text('#status-message','Markdown을 열었습니다. 읽기·편집·나란히 보기를 선택하세요.');notifyDocumentLoaded();
    if(!bytes.length){instance.setView('edit');instance.input.focus();text('#status-message','새 Markdown 문서');}
    return true;
  }catch(error){setDocumentMode(previousFormat);throw error;}finally{loading=false;scheduleRecovery();}
}
async function saveMarkdownDocument(saveAs=false){
  if(!markdown)return;const exported=markdown.export(),name=fileName,path=filePath,handle=browserFileHandle;let saved=false;saving=true;updateStatus();
  try{
    if(native){const result=await saveNative({bytes:exported.bytes,path:saveAs?null:path,suggestedName:name});if(!result)return;fileName=result.name;filePath=result.path;saved=true;}
    else if(supportsSaveFilePicker()||(!saveAs&&handle)){const result=await saveBrowserFile(exported.bytes,{handle,saveAs,suggestedName:name});if(!result)return;fileName=result.name;browserFileHandle=result.handle;saved=true;}
    else{const url=URL.createObjectURL(new Blob([exported.bytes.slice().buffer],{type:DOCUMENT_MIME.md})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    if(saved)dirty=!markdown.notifySaved(exported.revision);
    await persistRecovery().catch(()=>toast('Markdown 복구 사본을 갱신하지 못했습니다.',true));if(saved)savedMessage(fileName);else toast('Markdown 사본을 다운로드했습니다.');
    return saved;
  }finally{saving=false;updateStatus();}
}
async function ensurePptx(){
  if(!pptx){
    const { PptxEditor }=await import('./pptx-editor');
    const instance=new PptxEditor($('#pptx-host'),{
      chrome:embeddedChrome,
      onState:state=>{
        const changed=pptxState?.revision!==state.revision;pptxState=state;
        if(fileFormat!=='pptx'||loadingIncomingEditor())return;
        const nextDirty=state.dirty||pptxRecoveredDirty;
        if(changed)revision++;
        if(changed||dirty!==nextDirty)scheduleRecovery();
        dirty=nextDirty;setZoomSelector(state.zoom);updateStatus();syncButtons();
      },
      onError:message=>toast(message,true),
      onShortcut:action=>{void runAction(action).catch(error=>toast(errorMessage(error),true));},
    });
    pptx=instance;
    try{await instance.ready;}catch(error){instance.destroy();pptx=undefined;throw error;}
  }
  return pptx;
}
async function loadPresentationImport(bytes:Uint8Array,name:string,format:'ppt'|'odp',verify:()=>void){
  if(!native)throw new Error('PPT·ODP 가져오기는 LibreOffice가 설치된 macOS Folio 앱에서 지원합니다.');
  loading=true;text('#status-message','프레젠테이션을 PPTX로 변환하는 중…');
  try{
    const converted=await importNativeDocument(bytes,format,mobile);
    verify();
    return await loadPptxDocument(converted.bytes,name.replace(/\.(ppt|odp)$/i,'.pptx'),null,true,verify);
  }finally{loading=false;scheduleRecovery();}
}
async function loadPptxDocument(bytes:Uint8Array,name:string,path:string|null,imported=false,verify?:()=>void){
  loading=true;const previousFormat=fileFormat;
  text('#status-message','PPTX 여는 중…');
  try{
    const instance=await ensurePptx();const state=await instance.load(bytes,name);
    verify?.();
    ready=false;setDocumentMode('pptx');pptxState=state;pptxRecoveredDirty=imported;pptxRecovery=bytes.slice();
    fileName=name;filePath=path;browserFileHandle=null;source=undefined;dirty=imported;revision++;ready=true;
    dismissAiReview();updateStatus();syncButtons();updateAiSummary();text('#page-size','PPTX');
    const warning=imported?'원본은 유지됩니다. 새 PPTX로 저장하세요. 변환 시 배치·애니메이션·일부 개체와 차트의 포함 데이터가 달라지거나 제외될 수 있습니다.':'';
    text('#status-message',warning||'프레젠테이션을 열었습니다.');
    if(imported||state.warnings.length)showWarnings([...(warning?[warning]:[]),...state.warnings]);
    // Both new and reopened decks use the slide editor's fit-to-window mode.
    // A zoom value inherited from Word can crop a wide presentation.
    setZoomSelector(state.zoom);
    notifyDocumentLoaded();
    return true;
  }catch(error){setDocumentMode(previousFormat);throw error;}
  finally{loading=false;scheduleRecovery();}
}
async function savePptxDocument(saveAs=false){
  if(!pptx||fileFormat!=='pptx')return;
  saving=true;updateStatus();
  const instance=pptx,saveName=fileName,savePath=filePath,saveHandle=browserFileHandle;
  let exported:PptxExport|undefined,savedToDestination=false;
  const serialize=async()=>{exported=await instance.export();return exported.bytes;};
  try{
    if(native){
      const bytes=await serialize();
      const result=await saveNative({bytes,path:saveAs?null:savePath,suggestedName:saveName});
      if(!result)return;fileName=result.name;filePath=result.path;savedToDestination=true;
    }else if(supportsSaveFilePicker()||(!saveAs&&saveHandle)){
      const result=await saveBrowserFile(serialize,{handle:saveHandle,saveAs,suggestedName:saveName});
      if(!result)return;fileName=result.name;browserFileHandle=result.handle;savedToDestination=true;
    }else{
      const bytes=await serialize();const url=URL.createObjectURL(new Blob([bytes.slice().buffer],{type:DOCUMENT_MIME.pptx}));
      const link=document.createElement('a');link.href=url;link.download=saveName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    if(savedToDestination&&exported){
      const clean=await instance.notifySaved(exported.revision,fileName);
      if(clean){pptxRecoveredDirty=false;dirty=false;pptxRecovery=exported.bytes;}
    }
    await persistRecovery().catch(()=>toast('PPTX는 저장했지만 복구 사본을 갱신하지 못했습니다.',true));
    if(savedToDestination)savedMessage(fileName);else toast('PPTX 사본을 다운로드했습니다.');
    return savedToDestination;
  }finally{saving=false;updateStatus();}
}
async function newPptxDocument(verify:()=>void){
  loading=true;const previousFormat=fileFormat;
  try{
    const instance=await ensurePptx();const state=await instance.newDocument();
    verify();
    ready=false;setDocumentMode('pptx');pptxState=state;pptxRecoveredDirty=false;pptxRecovery=undefined;
    fileName=blankName('pptx');filePath=null;browserFileHandle=null;source=undefined;dirty=false;revision++;ready=true;
    dismissAiReview();updateStatus();syncButtons();updateAiSummary();text('#page-size','PPTX');
    text('#status-message','새 프레젠테이션');notifyDocumentLoaded();
  }catch(error){setDocumentMode(previousFormat);throw error;}
  finally{loading=false;scheduleRecovery();}
}
async function ensurePdf(){
  if(!pdf){
    const { PdfEditor }=await import('./pdf-editor');
    const instance=new PdfEditor($('#pdf-host'),{
      onState:state=>{
        const changed=pdfState?.revision!==state.revision;pdfState=state;
        if(fileFormat!=='pdf'||loadingIncomingEditor())return;
        const nextDirty=state.dirty||pdfRecoveredDirty;
        if(changed)revision++;
        if(changed||dirty!==nextDirty)scheduleRecovery();
        dirty=nextDirty;setZoomSelector(state.zoom);updateStatus();syncButtons();
      },
      onProgress:message=>{if(loading)text('#status-message',message);},
      onError:message=>toast(message,true),
    });
    pdf=instance;
    try{await instance.ready;}catch(error){instance.destroy();pdf=undefined;throw error;}
  }
  return pdf;
}
async function loadPdfDocument(bytes:Uint8Array,name:string,path:string|null,verify?:()=>void){
  loading=true;const previousFormat=fileFormat;
  text('#status-message','PDF 여는 중…');
  try{
    const instance=await ensurePdf();const state=await instance.load(bytes,name);
    verify?.();
    ready=false;setDocumentMode('pdf');pdfState=state;pdfRecoveredDirty=false;pdfRecovery=bytes.slice();
    fileName=name;filePath=path;browserFileHandle=null;source=undefined;dirty=false;revision++;ready=true;
    dismissAiReview();updateStatus();syncButtons();updateAiSummary();text('#page-size','PDF');
    if(state.warnings.length)showWarnings(state.warnings);
    await instance.setZoom(.9,true).catch(error=>toast(errorMessage(error),true));
    setZoomSelector(instance.context().zoom);
    text('#status-message',state.readOnly?'읽기 전용 PDF':'PDF를 열었습니다.');
    notifyDocumentLoaded();
    return true;
  }catch(error){setDocumentMode(previousFormat);throw error;}
  finally{loading=false;scheduleRecovery();}
}
async function savePdfDocument(saveAs=false){
  if(!pdf||fileFormat!=='pdf')return;
  saving=true;updateStatus();
  const instance=pdf,saveName=fileName,savePath=filePath,saveHandle=browserFileHandle;
  let exported:PdfExport|undefined,savedToDestination=false;
  const serialize=async()=>{exported=await instance.export();return exported.bytes;};
  try{
    if(native){
      const bytes=await serialize();
      const result=await saveNative({bytes,path:saveAs?null:savePath,suggestedName:saveName});
      if(!result)return;fileName=result.name;filePath=result.path;savedToDestination=true;
    }else if(supportsSaveFilePicker()||(!saveAs&&saveHandle)){
      const result=await saveBrowserFile(serialize,{handle:saveHandle,saveAs,suggestedName:saveName});
      if(!result)return;fileName=result.name;browserFileHandle=result.handle;savedToDestination=true;
    }else{
      const bytes=await serialize();const url=URL.createObjectURL(new Blob([bytes.slice().buffer],{type:DOCUMENT_MIME.pdf}));
      const link=document.createElement('a');link.href=url;link.download=saveName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    if(savedToDestination&&exported){
      const clean=await instance.notifySaved(exported.revision,fileName);
      pdfRecoveredDirty=false;dirty=!clean;
      if(clean)pdfRecovery=exported.bytes;
    }
    await persistRecovery().catch(()=>toast('PDF는 저장했지만 복구 사본을 갱신하지 못했습니다.',true));
    if(savedToDestination)savedMessage(fileName);else toast('PDF 사본을 다운로드했습니다.');
    return savedToDestination;
  }finally{saving=false;updateStatus();}
}
function ensureHwp(){
  if(!hwp){
    const instance=new HwpEditor($('#hwp-host'),{
      chrome:embeddedChrome,
      onState:state=>{const changed=hwpState?.revision!==state.revision;hwpState=state;if(!isHwpFormat(fileFormat)||loadingIncomingEditor())return;setZoomSelector(state.zoom);const dirtyChanged=dirty!==(state.dirty||hwpRecoveredDirty);dirty=state.dirty||hwpRecoveredDirty;if(changed)revision++;if(changed||dirtyChanged)scheduleRecovery();updateStatus();syncButtons();updateAiSummary();},
      onShortcut:action=>{const mapped:Record<string,string>={saveAs:'save-as',zoomIn:'zoom-in',zoomOut:'zoom-out',zoomReset:'zoom-reset',aiApply:'ai-apply'};void runAction(mapped[action]??action).catch(error=>toast(errorMessage(error),true));},
      onError:message=>toast(message,true),
    });
    hwp=instance;
    void instance.ready.catch(()=>{if(hwp===instance){instance.destroy();hwp=undefined;}});
  }
  return hwp;
}
async function newHwpDocument(format:'hwp'|'hwpx',verify:()=>void){
  loading=true;const previousFormat=fileFormat;$('#hwp-host').classList.add('hwp-loading');$('#hwp-host').hidden=false;
  try{
    const instance=ensureHwp();await instance.ready;const state=await instance.newDocument(format);
    verify();
    setDocumentMode(format);hwpRecoveredDirty=false;hwpState=state;hwpRecovery=undefined;fileName=blankName(format);filePath=null;browserFileHandle=null;source=undefined;dirty=false;revision++;
    dismissAiReview();updateStatus();syncButtons();activateTab('ai');updateAiSummary();text('#page-size',format.toUpperCase());text('#status-message','새 한글 문서');
    await instance.setZoom(Number($<HTMLSelectElement>('#zoom').value)).catch(error=>toast(errorMessage(error),true));notifyDocumentLoaded();
  }
  catch(error){setDocumentMode(previousFormat);throw error;}
  finally{loading=false;$('#hwp-host').classList.remove('hwp-loading');scheduleRecovery();}
}
async function loadHwpDocument(bytes:Uint8Array,name:string,path:string|null,format:'hwp'|'hwpx',verify?:()=>void){
  loading=true;const previousFormat=fileFormat;$('#hwp-host').classList.add('hwp-loading');$('#hwp-host').hidden=false;
  text('#status-message','한글 문서 여는 중…');
  try{
    const instance=ensureHwp();await instance.ready;const state=await instance.load(bytes,name);
    verify?.();
    ready=false;setDocumentMode(format);hwpRecoveredDirty=false;hwpState=state;hwpRecovery=bytes.slice();
    fileName=name;filePath=path;browserFileHandle=null;source=undefined;
    dirty=false;revision++;ready=true;dismissAiReview();
    updateStatus();syncButtons();activateTab('ai');updateAiSummary();text('#page-size',format.toUpperCase());text('#status-message','한글 문서를 열었습니다.');
    await instance.setZoom(Number($<HTMLSelectElement>('#zoom').value)).catch(error=>toast(errorMessage(error),true));
    notifyDocumentLoaded();return true;
  }catch(error){setDocumentMode(previousFormat);throw error;}
  finally{loading=false;$('#hwp-host').classList.remove('hwp-loading');scheduleRecovery();}
}
async function saveHwpDocument(saveAs=false){
  if(!hwp||!isHwpFormat(fileFormat))return;
  saving=true;updateStatus();
  const format=fileFormat, instance=hwp, savedRevision=revision, saveName=fileName, savePath=filePath, saveHandle=browserFileHandle;
  let exported:Awaited<ReturnType<HwpEditor['export']>>|undefined,savedToDestination=false;
  const serialize=async()=>{exported=await instance.export(format);return exported.bytes;};
  try{
    if(native){const bytes=await serialize();const result=await saveNative({bytes,path:saveAs?null:savePath,suggestedName:saveName});if(!result)return;fileName=result.name;filePath=result.path;savedToDestination=true;}
    else if(supportsSaveFilePicker()||(!saveAs&&saveHandle)){const result=await saveBrowserFile(serialize,{handle:saveHandle,saveAs,suggestedName:saveName});if(!result)return;fileName=result.name;browserFileHandle=result.handle;savedToDestination=true;}
    else{const bytes=await serialize();const url=URL.createObjectURL(new Blob([bytes.slice().buffer],{type:DOCUMENT_MIME[format]}));const link=document.createElement('a');link.href=url;link.download=saveName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    if(savedToDestination&&exported&&revision===savedRevision){const clean=await instance.notifySaved(exported.revision,fileName);if(clean){hwpRecoveredDirty=false;dirty=false;hwpRecovery=exported.bytes;}}
    await persistRecovery().catch(()=>toast('문서는 저장했지만 복구 사본을 갱신하지 못했습니다.',true));
    if(savedToDestination)savedMessage(fileName);else toast('문서 사본을 다운로드했습니다.');
    return savedToDestination;
  }finally{saving=false;updateStatus();}
}
function ensureSpreadsheet(){
  if(!spreadsheet){
    const instance=new SpreadsheetEditor($('#spreadsheet-host'),{
      onImported:()=>startupSession.sheetProgress?.('render'),
      onState:state=>{const changed=spreadsheetState?.revision!==state.revision;spreadsheetState=state;if(!isSpreadsheetFormat(fileFormat)||loadingIncomingEditor())return;setZoomSelector(state.zoom);const nextDirty=state.dirty||spreadsheetRecoveredDirty;if(changed)revision++;if(changed||dirty!==nextDirty)scheduleRecovery();dirty=nextDirty;updateStatus();syncButtons();updateAiSummary();},
      onShortcut:action=>{const mapped:Record<string,string>={saveAs:'save-as',zoomIn:'zoom-in',zoomOut:'zoom-out',zoomReset:'zoom-reset',aiApply:'ai-apply'};void runAction(mapped[action]??action).catch(error=>toast(errorMessage(error),true));},
      onError:message=>toast(message,true),
    });
    spreadsheet=instance;void instance.ready.catch(()=>{if(spreadsheet===instance){instance.destroy();spreadsheet=undefined;}});
  }
  return spreadsheet;
}
let spreadsheetMustSaveCopy=false;
async function loadSpreadsheetDocument(bytes:Uint8Array|undefined,name:string,path:string|null,verify?:()=>void){
  loading=true;const previousFormat=fileFormat;$('#spreadsheet-host').classList.add('sheet-loading');$('#spreadsheet-host').hidden=false;
  text('#status-message','통합 문서 여는 중…');
  try{
    if(bytes)startupSession.sheetProgress?.('engine');
    const instance=ensureSpreadsheet();
    await instance.ready;
    startupSession.sheetProgress?.(bytes?'read':'render');
    const state=bytes?await instance.load(bytes,name):await instance.newDocument();
    verify?.();
    const converted=!/\.xlsx$/i.test(name);
    ready=false;setDocumentMode('xlsx');spreadsheetRecoveredDirty=false;spreadsheetState=state;spreadsheetRecovery=converted?undefined:bytes?.slice();
    fileName=name.replace(/\.(xls|csv|ods|tsv)$/i,'.xlsx');filePath=converted?null:path;browserFileHandle=null;source=undefined;
    spreadsheetMustSaveCopy=!converted&&(state.requiresCopy??!!state.warnings?.length);
    dirty=converted;spreadsheetRecoveredDirty=converted;revision++;ready=true;dismissAiReview();
    updateStatus();syncButtons();activateTab('ai');updateAiSummary();text('#page-size','XLSX');text('#status-message',converted?'원본은 유지됩니다. 편집한 내용은 XLSX로 저장하세요.':bytes?'통합 문서를 열었습니다.':'새 통합 문서');
    await instance.setZoom(Number($<HTMLSelectElement>('#zoom').value)).catch(error=>toast(errorMessage(error),true));
    notifyDocumentLoaded();return true;
  }catch(error){setDocumentMode(previousFormat);throw error;}
  finally{
    loading=false;
    $('#spreadsheet-host').classList.remove('sheet-loading');
    // Interactive opens refresh after the outer input lock is released.
    // Recovery has no picker or lock and can refresh immediately.
    if(!picking)refreshVisibleSheet();
    scheduleRecovery();
  }
}
async function saveSpreadsheetDocument(saveAs=false){
  if(!spreadsheet||!isSpreadsheetFormat(fileFormat))return;
  if(spreadsheetMustSaveCopy){if(!await confirmAction('편집한 내용을 사본으로 저장할까요?','사본 저장'))return;saveAs=true;}
  const instance=spreadsheet,saveName=spreadsheetMustSaveCopy?suggestedCopyName(fileName,'edit'):fileName,savePath=filePath,saveHandle=browserFileHandle;
  saving=true;updateStatus();
  let exported:SpreadsheetExport|undefined,savedToDestination=false;
  const serialize=async()=>{exported=await instance.export();return exported.bytes;};
  try{
    if(native){const bytes=await serialize();const result=await saveNative({bytes,path:saveAs?null:savePath,suggestedName:saveName});if(!result)return;fileName=result.name;filePath=result.path;savedToDestination=true;}
    else if(supportsSaveFilePicker()||(!saveAs&&saveHandle)){const result=await saveBrowserFile(serialize,{handle:saveHandle,saveAs,suggestedName:saveName});if(!result)return;fileName=result.name;browserFileHandle=result.handle;savedToDestination=true;}
    else{const bytes=await serialize();const url=URL.createObjectURL(new Blob([bytes.slice().buffer],{type:DOCUMENT_MIME.xlsx}));const link=document.createElement('a');link.href=url;link.download=saveName;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    if(savedToDestination)spreadsheetMustSaveCopy=false;
    if(savedToDestination&&exported){const clean=await instance.notifySaved(exported.revision,fileName);if(clean){spreadsheetRecoveredDirty=false;dirty=false;spreadsheetRecovery=exported.bytes;}}
    await persistRecovery(exported).catch(()=>toast('통합 문서는 저장했지만 복구 사본은 갱신하지 못했습니다.',true));
    if(savedToDestination)savedMessage(fileName);else toast('XLSX 사본을 다운로드했습니다.');
    return savedToDestination;
  }finally{saving=false;updateStatus();}
}
async function printHtmlInBrowser(html:string){
  const frame=document.createElement('iframe');frame.style.cssText='position:fixed;left:-10000px;width:1px;height:1px';
  const loaded=new Promise<void>(resolve=>frame.onload=()=>resolve());frame.srcdoc=html;document.body.append(frame);await loaded;await frame.contentDocument?.fonts.ready;
  frame.contentWindow?.addEventListener('afterprint',()=>frame.remove(),{once:true});frame.contentWindow?.focus();frame.contentWindow?.print();
}

async function editSheetProperty(action:string){
  const rename=action==='sheet-rename',title=rename?'시트 이름 바꾸기':action==='row-height'?'행 높이':'열 너비';
  const dialog=document.createElement('dialog');dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<div class="dialog-title"></div><form class="dialog-content"><label class="field-label"></label><input name="value" required><div class="dialog-actions"><button type="button">취소</button><button class="primary">확인</button></div></form>';
  dialog.querySelector('.dialog-title')!.textContent=title;
  const input=dialog.querySelector('input')!,label=dialog.querySelector('label')!;
  input.id='sheet-property-value';label.htmlFor=input.id;label.textContent=rename?(language()==='en'?'Sheet name':'시트 이름'):'크기 (px)';
  localizeControls(dialog);
  if(rename){input.maxLength=31;input.value=spreadsheetState?.activeSheetName??'';}
  else{input.type='number';input.min='4';input.max='1000';input.step='1';input.value=action==='row-height'?'20':'64';}
  dialog.querySelector('button[type=button]')!.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>dialog.remove());
  dialog.querySelector('form')!.onsubmit=event=>{event.preventDefault();const value=input.value;void spreadsheet?.command(action,rename?{name:value}:{value:Number(value)}).then(()=>dialog.close()).catch(error=>toast(errorMessage(error),true));};
  document.body.append(dialog);dialog.showModal();input.select();
}

async function runAction(action:string){
  // A frame can acknowledge the saved revision before the recovery write ends.
  if(action==='close'&&saving&&!dirty&&pendingDocumentSave?.written&&!closing)return actions.close();
  if(closing||(loading||saving||picking||printing)&&!['minimize','maximize','sidebar'].includes(action))return;
  if(action==='studio')return withStudio ? actions.studio() : undefined;
  if(action==='home')return actions.home();
  if(action==='recent')return openRecent();
  if(fileFormat==='md'){
    if(['md-read','md-edit','md-split'].includes(action)){
      markdown?.setView(action.slice(3));if(action==='md-edit')markdown?.input.focus();return;
    }
    if(['undo','redo','select-all','search'].includes(action))return markdown?.command(action);
    if(!['new','new-docx','new-hwp','new-hwpx','new-xlsx','new-pptx','new-md','new-template','open','import-file','download-copy','save','save-as','print-preview','print','zoom-in','zoom-out','zoom-reset','sidebar','shortcuts','minimize','maximize','close','dialog-close','ai-settings','ai-generate','ai-apply','ai-dismiss','ai-clear-key','codex-login','codex-status','codex-cancel'].includes(action))return toast('Markdown 서식은 편집 화면의 원문에서 바꿀 수 있습니다.');
  }
  if(fileFormat==='pptx'){
    const fileCommand:Record<string,string>={'pptx-compress':'file/compress-pictures','pptx-setup':'file/page-setup','pptx-properties':'file/properties'};
    if(fileCommand[action])return pptx?.command(fileCommand[action]);
    if(['undo','redo','select-all','search','pptx-add-slide'].includes(action))return pptx?.command(action);
    if(!['new','new-docx','new-hwp','new-hwpx','new-xlsx','new-pptx','new-md','new-template','open','import-file','download-copy','save','save-as','print-preview','print','zoom-in','zoom-out','zoom-reset','shortcuts','minimize','maximize','close','dialog-close'].includes(action))return toast('슬라이드의 도구 모음에서 편집하세요.');
  }
  if(fileFormat==='pdf'){
    const commands:Record<string,string>={image:'image','pdf-ink':'ink','pdf-stamps':'stamps','pdf-select':'select',undo:'undo',redo:'redo',search:'search','pdf-text':'text','pdf-highlight':'highlight','pdf-rotate':'rotate'};
    if(commands[action])return pdf?.command(commands[action]);
    if(!['new','new-docx','new-hwp','new-hwpx','new-xlsx','new-pptx','new-md','new-template','open','import-file','download-copy','save','save-as','print-preview','print','zoom-in','zoom-out','zoom-reset','shortcuts','minimize','maximize','close','dialog-close'].includes(action))return toast('PDF는 문서 위 도구 모음에서 글자와 강조 표시를 편집하세요.');
  }
  if(isSpreadsheetFormat(fileFormat)){
    if(action==='sheet-picture'||action==='sheet-chart')return spreadsheet?.command(action);
    if(['row-height','col-width','sheet-rename'].includes(action))return editSheetProperty(action);
    if(action==='sheet-delete'){if(await confirmAction('현재 시트를 삭제할까요?','시트 삭제'))return spreadsheet?.command(action);return;}
    if(['row-auto-height','col-auto-width','cut','copy','paste','paste-values','clear-contents','sheet-duplicate','sort-custom','undo','redo','search','replace','select-all','row-add','row-before','row-delete','col-add','col-before','col-delete','cell-merge','cell-split','sheet-add','freeze','unfreeze','sort-asc','sort-desc','filter','recalculate','bold','italic','underline','left','center','right','format-cells','data-validation','conditional-formatting','wrap-text','clear-format'].includes(action))return spreadsheet?.command(action);
    if(!['new','new-docx','new-hwp','new-hwpx','new-xlsx','new-pptx','new-md','new-template','open','import-file','download-copy','save','save-as','print-preview','print','zoom-in','zoom-out','zoom-reset','sidebar','shortcuts','minimize','maximize','close','dialog-close','ai-settings','ai-generate','ai-apply','ai-dismiss','ai-clear-key','codex-login','codex-status','codex-cancel'].includes(action))return toast('셀 서식은 시트 위 도구 모음에서 편집하세요.');
  }
  if(isHwpFormat(fileFormat)){
    const commands:Record<string,string>={'hwp-setup':'file:page-setup','hwp-about':'file:about',undo:'edit:undo',redo:'edit:redo',search:'edit:find-replace','select-all':'edit:select-all',table:'table:create',image:'insert:image',equation:'insert:equation',shape:'insert:shape','row-add':'table:insert-row-below','row-delete':'table:delete-row','col-add':'table:insert-col-right','col-delete':'table:delete-col','cell-merge':'table:cell-merge','cell-split':'table:cell-split','table-delete':'table:delete'};
    if(commands[action])return hwp?.command(commands[action]);
    if(!['new','new-docx','new-hwp','new-hwpx','new-xlsx','new-pptx','new-md','new-template','open','import-file','download-copy','save','save-as','print-preview','print','zoom-in','zoom-out','zoom-reset','sidebar','shortcuts','minimize','maximize','close','dialog-close','ai-settings','ai-generate','ai-apply','ai-dismiss','ai-clear-key','codex-login','codex-status','codex-cancel'].includes(action))return toast('한글 문서의 서식은 문서 위 도구 모음에서 편집하세요.',true);
  }
  return actions[action]?.();
}
function syncButtons(){if(fileFormat==='md'){for(const action of ['undo','redo'])document.querySelectorAll<HTMLButtonElement>(`[data-action="${action}"]`).forEach(b=>b.disabled=!(action==='undo'?markdownState?.canUndo:markdownState?.canRedo));return;}if(fileFormat!=='docx'){for(const action of ['undo','redo'])document.querySelectorAll<HTMLButtonElement>(`[data-action="${action}"]`).forEach(b=>b.disabled=!(action==='undo'?(fileFormat==='pptx'?pptxState?.canUndo:fileFormat==='pdf'?pdfState?.canUndo:isHwpFormat(fileFormat)?hwpState?.canUndo:spreadsheetState?.canUndo):(fileFormat==='pptx'?pptxState?.canRedo:fileFormat==='pdf'?pdfState?.canRedo:isHwpFormat(fileFormat)?hwpState?.canRedo:spreadsheetState?.canRedo)));return;}document.querySelectorAll<HTMLButtonElement>('[data-action="undo"]').forEach(b=>b.disabled=!editor.can().undo());document.querySelectorAll<HTMLButtonElement>('[data-action="redo"]').forEach(b=>b.disabled=!editor.can().redo());for(const name of ['bold','italic','underline','strike','superscript','subscript'])document.querySelectorAll<HTMLButtonElement>(`[data-action="${name}"]`).forEach(b=>{b.classList.toggle('selected',editor.isActive(name));b.setAttribute('aria-pressed',String(editor.isActive(name)));});document.querySelectorAll<HTMLButtonElement>('[data-table-only]').forEach(b=>b.disabled=!editor.isActive('table'));text('#table-context',editor.isActive('table')?'표 편집 중':'셀을 선택하세요');}
function syncControls(){
  syncPageControls();syncButtons();const style=editor.getAttributes('textStyle');
  const heading=editor.getAttributes('heading').level,defaults=paragraphDefaults(heading);
  for(const id of ['#font-family','#toolbar-font']){
    const select=$<HTMLSelectElement>(id),family=style.fontFamily||'Arial';
    if(!Array.from(select.options).some(o=>o.value===family))select.add(new Option(family,family));
    select.value=family;
  }
  for(const id of ['#font-size','#toolbar-size'])$<HTMLInputElement>(id).value=String(parseFloat(style.fontSize||String(defaults.fontSize)));
  $<HTMLInputElement>('#font-color').value=/^#[a-f\d]{6}$/i.test(style.color)?style.color:'#222222';
  const paragraph=editor.getAttributes(heading?'heading':'paragraph');
  $<HTMLInputElement>('#paragraph-space').value=String(paragraph.spacingAfter??defaults.spacingAfter);
  const line=String(paragraph.lineHeight??defaults.lineHeight),lineSelect=$<HTMLSelectElement>('#line-height');
  if(!Array.from(lineSelect.options).some(option=>option.value===line))lineSelect.add(new Option(line,line));
  lineSelect.value=line;
  $<HTMLSelectElement>('#block-style').value=heading?String(heading):'p';
  text('#selection-kind',editor.isActive('table')?'표 안의 텍스트':heading?`제목 ${heading}`:'본문');
}
function activateTab(tab:string){if(fileFormat==='pdf'||fileFormat==='pptx')return;if((isSpreadsheetFormat(fileFormat)||isHwpFormat(fileFormat))&&tab!=='ai')tab='ai';document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(b=>{const on=b.dataset.tab===tab;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));});for(const name of ['format','ai','review'])$(`#panel-${name}`).hidden=name!==tab;}
const menus:Record<string,[string,string,string?][]>={file:[['new','새 문서','⌘N'],['new-docx','새 Word 문서 (DOCX)'],['new-hwpx','새 한글 문서 (HWPX)'],['new-hwp','새 한글 문서 (HWP)'],['new-xlsx','새 Excel 통합 문서 (XLSX)'],['new-md','새 Markdown 문서'],['new-pptx','새 프레젠테이션 (PPTX)'],['new-template','양식으로 새 문서…'],['open','문서 열기…','⌘O'],['save','저장','⌘S'],['save-as','다른 이름으로 저장…','⌘⇧S'],['print-preview','인쇄 미리보기…'],['print','인쇄 및 PDF 저장…','⌘P'],['home','문서 닫고 시작 화면으로','⌘W']],edit:[['undo','실행 취소','⌘Z'],['redo','다시 실행','⌘⇧Z'],['search','찾기 및 바꾸기','⌘F'],['select-all','전체 선택','⌘A'],['clear-format','서식 지우기']],insert:[['image','그림…'],['equation','수식…'],['shape','도형…'],['object-edit','선택한 개체 속성…'],['header','머리말…'],['footer','꼬리말…'],['comment','메모…'],['table','표 삽입…'],['row-add','아래에 행 추가'],['col-add','오른쪽에 열 추가'],['page-break','페이지 나누기'],['section','구역 나누기…']],view:[['sidebar','사이드바 표시 전환'],['zoom-in','확대','⌘+'],['zoom-out','축소','⌘−'],['zoom-reset','100% 보기','⌘0'],['shortcuts','단축키 안내']]};
if(native&&!mobile)menus.file.splice(menus.file.findIndex(([id])=>id==='open')+1,0,['recent','최근 문서 열기…','⌘⇧O']);
menus.edit.splice(4,0,['superscript','위 첨자'],['subscript','아래 첨자']);
if(!native)menus.file.splice(menus.file.findIndex(([action])=>action==='save'),0,['import-file','파일 가져오기…'],['download-copy','사본 다운로드…']);
if(withStudio)menus.file.splice(menus.file.findIndex(([id])=>id==='open'),0,['studio','창작 도구…','⌘⇧P']);
const sheetMenus:Record<string,[string,string,string?][]>={
  file:menus.file.filter(([action])=>action!=='print-preview'),
  edit:[['undo','실행 취소','⌘Z'],['redo','다시 실행','⌘⇧Z'],['cut','잘라내기','⌘X'],['copy','복사','⌘C'],['paste','붙여넣기','⌘V'],['paste-values','값만 붙여넣기'],['clear-contents','내용 지우기','Delete'],['search','찾기…','⌘F'],['replace','바꾸기…'],['select-all','모두 선택','⌘A'],['row-delete','선택한 행 삭제'],['col-delete','선택한 열 삭제']],
  view:[['sidebar','AI 작업창'],['zoom-in','확대','⌘+'],['zoom-out','축소','⌘−'],['zoom-reset','100% 보기','⌘0']],
  insert:[['row-before','위에 행 삽입'],['row-add','아래에 행 삽입'],['col-before','왼쪽에 열 삽입'],['col-add','오른쪽에 열 삽입'],['sheet-add','워크시트'],['sheet-picture','그림…'],['sheet-chart','차트…']],
  format:[['format-cells','셀 서식…'],['row-height','행 높이…'],['col-width','열 너비…'],['row-auto-height','행 높이 자동 맞춤'],['col-auto-width','열 너비 자동 맞춤'],['sheet-rename','시트 이름 바꾸기…'],['sheet-duplicate','시트 복제'],['sheet-delete','시트 삭제…'],['bold','굵게','⌘B'],['italic','기울임','⌘I'],['underline','밑줄','⌘U'],['left','왼쪽 맞춤'],['center','가운데 맞춤'],['right','오른쪽 맞춤'],['wrap-text','자동 줄 바꿈'],['clear-format','서식 지우기'],['cell-merge','셀 병합'],['cell-split','병합 해제']],
  tools:[['recalculate','다시 계산'],['sidebar','AI 작업창']],
  data:[['sort-custom','정렬…'],['sort-asc','오름차순 정렬'],['sort-desc','내림차순 정렬'],['filter','자동 필터 켜기/끄기'],['data-validation','유효성 검사…'],['conditional-formatting','조건부 서식…']],
  window:[['freeze','틀 고정'],['unfreeze','틀 고정 취소'],['maximize','최대화 / 이전 크기로'],['minimize','최소화']],
  help:[['shortcuts','단축키 안내']],
};
const pdfMenus:Record<string,[string,string,string?][]>= {
  file:menus.file.filter(([action])=>action!=='print-preview'),
  edit:[['undo','실행 취소','⌘Z'],['redo','다시 실행','⌘⇧Z'],['search','찾기','⌘F'],['pdf-select','선택 도구','Esc']],
  insert:[['image','사진…'],['pdf-stamps','인감…'],['pdf-ink','그리기'],['pdf-text','글자 추가'],['pdf-highlight','강조 표시']],
  view:[['pdf-rotate','현재 쪽 회전'],['zoom-in','확대','⌘+'],['zoom-out','축소','⌘−'],['zoom-reset','100% 보기','⌘0']],
};
const pptxMenus:Record<string,[string,string,string?][]>= {file:menus.file,edit:[['undo','실행 취소','⌘Z'],['redo','다시 실행','⌘⇧Z'],['search','찾기','⌘F'],['select-all','전체 선택','⌘A']],insert:[['pptx-add-slide','슬라이드 추가']],view:[['zoom-in','확대','⌘+'],['zoom-out','축소','⌘−'],['zoom-reset','100% 보기','⌘0']]};
const markdownMenus:typeof menus={
  file:menus.file,edit:[['undo','실행 취소','⌘Z'],['redo','다시 실행','⌘⇧Z'],['search','찾기','⌘F'],['select-all','원문 전체 선택','⌘A']],
  view:[['md-read','읽기'],['md-edit','원문 편집'],['md-split','나란히 보기'],...menus.view],
};
const hwpMenus:typeof menus={
  ...menus,
  edit:menus.edit.filter(([action])=>['undo','redo','search','select-all'].includes(action)),
  insert:menus.insert.filter(([action])=>['image','equation','shape','table','row-add','col-add'].includes(action)),
};
const embeddedChrome={
  file:(button:HTMLButtonElement,keyboard:boolean)=>{
    showMenu('file',button);
    if(!$('#menu-popup').hidden){
      const entry=$('#menu-popup').querySelector<HTMLButtonElement>('button:enabled');
      // Focus leaves an iframe when its menu opens. Keep Esc and arrows in Folio.
      if(keyboard||button.ownerDocument!==document)entry?.focus({preventScroll:true});
    }
  },
  close:()=>{if(menuAnchor?.classList.contains('folio-file'))closeMenu();},
  command:(action:string)=>{void runAction(action).catch(error=>toast(errorMessage(error),true));},
};
let menuAnchor:HTMLElement|undefined;
function closeMenu(restoreFocus=false){
  const previous=menuAnchor;
  menuAnchor=undefined;$('#menu-popup').hidden=true;
  previous?.setAttribute('aria-expanded','false');
  if(restoreFocus)previous?.focus();
}
function showMenu(name:string,anchor:HTMLElement){
  const popup=$('#menu-popup');
  if(!popup.hidden&&menuAnchor===anchor){closeMenu();return;}
  closeMenu();
  const available=fileFormat==='md'?markdownMenus:fileFormat==='pptx'?pptxMenus:fileFormat==='pdf'?pdfMenus:isSpreadsheetFormat(fileFormat)?sheetMenus:isHwpFormat(fileFormat)?hwpMenus:menus;
  let entries:typeof menus[string]=name==='view'&&fileFormat==='docx'
    ?[...menus.view,['fit-width','쪽 너비에 맞춤']]
    :available[name];
  if(!entries?.length)return;
  if(name==='file'&&(isHwpFormat(fileFormat)||fileFormat==='pptx')){
    const extra:typeof entries=fileFormat==='pptx'
      ?[['pptx-compress','그림 압축…'],['pptx-setup','페이지 설정…'],['pptx-properties','프레젠테이션 속성…']]
      :[['hwp-setup','편집 용지…','F7'],['hwp-about','한글 편집기 정보']];
    entries=[...entries];
    entries.splice(entries.findIndex(([id])=>id==='print-preview'),0,...extra);
    entries.push(['shortcuts','단축키 안내']);
  }
  menuAnchor=anchor;anchor.setAttribute('aria-expanded','true');popup.dataset.menu=name;
  const startGroup=['open','save','print-preview','search','cut','home'];
  const icons:Record<string,string>={open:'folder-open',new:'file-new','new-docx':'file-text','new-hwp':'hwp-document','new-hwpx':'hwp-document','new-xlsx':'sheet-document','new-pptx':'presentation','new-md':'markdown','new-template':'table-2',save:'save','save-as':'save','print-preview':'search',print:'printer',undo:'undo-2',redo:'redo-2',search:'search',table:'table-2',sidebar:'panel-right-close',recent:'search'};
  popup.innerHTML=entries.map(([action,title,shortcut],index)=>{
    const label=uiLabel(title);
    const group=index>0&&(startGroup.includes(action)||action==='print'&&!entries.some(([id])=>id==='print-preview'));
    const keys=mobile?'':/Mac/i.test(navigator.platform)?shortcut:shortcut?.replace('⌘','Ctrl+').replace('⇧','Shift+');
    return `<button type="button" role="menuitem" class="${group?'menu-start':''}" data-action="${action}"><i>${icon(icons[action]??action)}</i>${label}<span>${keys??''}</span></button>`;
  }).join('');
  if(name==='edit')syncButtons();
  popup.hidden=false;popup.scrollTop=0;
  positionMenu(anchor,popup);
}
function positionMenu(anchor:HTMLElement,popup:HTMLElement){
  const local=anchor.getBoundingClientRect();
  const frame=anchor.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
  const rect={left:local.left+(frame?.left??0),bottom:local.bottom+(frame?.top??0)};
  const height=window.visualViewport?.height??innerHeight;
  popup.style.maxHeight=`${Math.max(50,height-rect.bottom-5)}px`;
  popup.style.left=`${Math.max(4,Math.min(rect.left,document.documentElement.clientWidth-popup.offsetWidth-4))}px`;
  popup.style.top=`${rect.bottom}px`;
}
for(const button of document.querySelectorAll<HTMLElement>('button[data-menu]')){
  button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');
  button.addEventListener('keydown',event=>{
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();if(menuAnchor!==button)showMenu(button.dataset.menu!,button);
    const available=$('#menu-popup').querySelectorAll<HTMLButtonElement>('button:enabled');
    available[event.key==='ArrowDown'?0:available.length-1]?.focus();
  });
}
$('#menu-popup').addEventListener('keydown',event=>{
  if(event.key==='Tab'){closeMenu(true);return;}
  if((event.key==='ArrowLeft'||event.key==='ArrowRight')&&menuAnchor){
    if(menuAnchor.classList.contains('folio-file'))return;
    const anchors=Array.from(menuAnchor.closest('.menubar')?.querySelectorAll<HTMLElement>('button[data-menu]')??[])
      .filter(button=>getComputedStyle(button).display!=='none');
    if(anchors.length>1){
      event.preventDefault();
      const next=anchors[(anchors.indexOf(menuAnchor)+(event.key==='ArrowRight'?1:-1)+anchors.length)%anchors.length];
      showMenu(next.dataset.menu!,next);
      $('#menu-popup').querySelector<HTMLButtonElement>('button:enabled')?.focus();
    }
    return;
  }
  const items=Array.from($('#menu-popup').querySelectorAll<HTMLButtonElement>('button:enabled'));
  const index=items.indexOf(event.target as HTMLButtonElement);
  const next=({ArrowDown:index+1,ArrowUp:index-1,Home:0,End:items.length-1} as Record<string,number>)[event.key];
  if(next===undefined||!items.length)return;
  event.preventDefault();items[(next+items.length)%items.length].focus();
});
window.addEventListener('blur',()=>closeMenu());
// Tapping File in an editor dismisses the Android keyboard. The WebView
// grows after the click, sometimes in several steps. Moving the menu keeps
// that first tap useful and the next one off the document underneath.
function resizeMenu(){
  if(!menuAnchor)return;
  if(!mobile||!menuAnchor.isConnected||
      (menuAnchor.ownerDocument!==document&&!menuAnchor.ownerDocument.defaultView?.frameElement?.isConnected)){
    closeMenu();return;
  }
  positionMenu(menuAnchor,$('#menu-popup'));
}
window.addEventListener('resize',resizeMenu);
if(mobile)window.visualViewport?.addEventListener('resize',resizeMenu);
const wordSearch=installWordSearch(editor,$<HTMLDialogElement>('#search-dialog'));
function aiMode():AiMode{return fileFormat==='md'?'markdown':isHwpFormat(fileFormat)?'hwp':isSpreadsheetFormat(fileFormat)?'spreadsheet':'document';}
function aiDocumentSummary(mode:AiMode){
  const count=(n:number,unit:string)=>n.toLocaleString('en')+' '+unit+(n===1?'':'s');
  if(mode==='markdown'){
    if($<HTMLSelectElement>('#ai-scope').value==='selection'){
      const scope=markdown?.selection(),length=Math.max(0,(scope?.to??0)-(scope?.from??0));
      return {ko:`선택한 ${length.toLocaleString()}자 (이전 대화 별도)`,en:count(length,'character')+' selected, plus chat history'};
    }
    const length=markdownState?.length??0;
    return {ko:`Markdown · ${length.toLocaleString()}자 전체`,en:'Markdown · '+count(length,'character')};
  }
  if(mode==='hwp'){
    const name=fileFormat.toUpperCase(),pages=hwpState?.pageCount??0;
    return {ko:`${name} · ${pages}쪽`,en:name+' · '+count(pages,'page')};
  }
  if(mode==='spreadsheet'){
    const sheets=spreadsheetState?.sheetCount??0,name=spreadsheetState?.activeSheetName??'';
    return {ko:`${sheets}개 시트 · ${name}`,en:count(sheets,'sheet')+' · '+name};
  }
  const blocks=editor.state.doc.childCount,length=documentCounts().length;
  return {ko:`${blocks}개 문단·표 · ${length.toLocaleString()}자`,en:count(blocks,'block')+' · '+count(length,'character')};
}
function updateAiSummary(){
  if(fileFormat==='pdf'||fileFormat==='pptx'){$<HTMLButtonElement>('#ai-submit').disabled=true;return;}
  const mode=aiMode();$<HTMLSelectElement>('#ai-scope').options[1].disabled=mode!=='markdown';if(mode!=='markdown')$<HTMLSelectElement>('#ai-scope').value='document';text('#ai-heading',mode==='markdown'?'AI Markdown 에이전트':mode==='hwp'?'AI 한글 에이전트':mode==='spreadsheet'?'AI 시트 에이전트':'AI 문서 에이전트');
  const aiConfig=connections.current,codex=aiConfig.provider==='codex';
  text('#ai-provider-label',aiConfig.name);
  $('#ai-provider-label').title=codex?aiConfig.codexModel||'Codex':`${aiConfig.model} · ${aiConfig.endpoint}`;
  text('#ai-connection',codex?(codexLoggedIn?'Codex 로그인됨':'Codex 로그인 확인'):connections.detail);
  const destination=aiConfig.provider==='custom'?new URL(aiConfig.endpoint).host:uiLabel(services[aiConfig.provider].label);
  const english=language()==='en';
  text('#ai-disclosure',english
    ?`Your ${mode==='spreadsheet'?'spreadsheet':'document'}, request, attachments, chat history and selected memories will be sent to ${destination}. Review changes before applying them.`
    :`${mode==='spreadsheet'?'시트 내용':'문서 내용'}과 요청·첨부 자료를 ${destination}에 보냅니다. 이전 대화와 선택한 기억도 포함됩니다. 변경안을 확인한 뒤 적용하세요.`);
  $<HTMLButtonElement>('#ai-submit').disabled=aiBusy||aiAttachments.busy||aiConversations.loading;
  const prompt=$<HTMLTextAreaElement>('#ai-prompt');
  text('#ai-document-summary',aiDocumentSummary(mode)[language()]);
  if(mode==='markdown')prompt.placeholder=english?'Example: Polish the selection. Keep lists and code blocks intact.':'예: 선택한 부분을 다듬고 목록과 코드 블록은 유지해 줘.';
  else if(mode==='hwp')prompt.placeholder=english?'Example: Revise the title and add a progress update to the next paragraph.':'예: 제목을 바꾸고 다음 문단에 진행 상황을 추가해 줘.';
  else if(mode==='spreadsheet')prompt.placeholder=english?'Example: Put items, quantities and prices in columns A–C. Calculate totals in column D.':'예: A열에 항목, B열에 수량, C열에 단가를 넣고 D열에 금액 수식을 만들어 줘.';
  else prompt.placeholder=english?'Example: Summarize the meeting. Put decisions and owners in a table.':'예: 회의 내용을 정리하고, 결정 사항과 담당자를 표로 만들어 줘.';
}
window.addEventListener('folio:language',()=>{editor.view.dom.setAttribute('aria-label',uiLabel('문서 본문'));syncPageControls();updateAiSummary();if(!aiBusy)setAiAction();aiAgentView?.render();aiConversationView?.render();});
function openAiSettings(){connections.open();}
async function codexAuth(login=false){
  if(codexAuthBusy)return;
  if(!native||mobile){text('#codex-status','Codex 로그인은 Folio 데스크톱 앱에서 사용할 수 있습니다.');codexPicker.unavailable('모델과 Thinking 선택은 데스크톱 앱에서 사용할 수 있습니다.');return;}
  codexAuthBusy=true;codexPicker.loading();$('[data-action=codex-cancel]').hidden=!login;text('#codex-status',login?'브라우저에서 Codex 로그인을 완료하세요…':'로그인 상태 확인 중…');
  document.querySelectorAll<HTMLButtonElement>('[data-action="codex-login"],[data-action="codex-status"]').forEach(b=>b.disabled=true);
  try{const state=await invoke<{installed:boolean;loggedIn:boolean;message:string}>(login?'codex_login':'codex_status');codexLoggedIn=state.loggedIn;text('#codex-status',state.message);updateAiSummary();if(state.loggedIn){try{codexPicker.setModels(await invoke<CodexModel[]>('codex_models'));}catch(error){codexPicker.unavailable(errorMessage(error));}}else codexPicker.unavailable('Codex 로그인 후 모델을 선택할 수 있습니다.');}
  catch(error){codexLoggedIn=false;codexPicker.unavailable('상태 확인을 눌러 다시 시도해 주세요.');text('#codex-status',errorMessage(error));updateAiSummary();throw error;}
  finally{codexAuthBusy=false;$('[data-action=codex-cancel]').hidden=true;document.querySelectorAll<HTMLButtonElement>('[data-action="codex-login"],[data-action="codex-status"]').forEach(b=>b.disabled=false);}
}
function waitForAiCapture<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new Error('AI 요청을 취소했습니다. 변경안은 적용하지 않았습니다.'));
    signal.addEventListener('abort',abort,{once:true});
    work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
    if(signal.aborted)abort();
  });
}
async function aiGenerate(){
  if(fileFormat==='pdf'||fileFormat==='pptx')return;
  if(aiBusy||aiAttachments.busy||loading||saving||aiConversations.loading)return;
  if(connections.pending&&!await connections.pending)return;
  if(aiBusy||loading||saving)return;
  if(!connections.ready){openAiSettings();return;}
  const aiConfig=connections.current,route=connections.request;
  if(aiConfig.provider==='codex'&&!native)return toast('Codex 로그인은 Folio 데스크톱 앱에서 사용할 수 있습니다.',true);
  const rawInstruction=$<HTMLTextAreaElement>('#ai-prompt').value.trim();if(!rawInstruction)return toast('변경할 내용을 입력하세요.',true);
  const intent=$<HTMLSelectElement>('#ai-intent').value as AiIntent,instruction=aiWorkbenchInstruction(rawInstruction,intent,$<HTMLTextAreaElement>('#ai-writing-rules').value,language());
  const mode=aiMode(),request={id:crypto.randomUUID(),controller:new AbortController(),mode,revision:undefined as number|undefined,conversation:undefined as TurnRef|undefined};
  const documentKey=aiConversations.documentKey;
  aiBusy=true;dismissAiReview();aiReviewDisplay='result';aiRequestDetails.open=true;aiRequest=request;aiAttachments.lock(true);aiConversations.lock(true);agentWorkspace.locked=true;aiAgentView?.render();text('#ai-message','');$('#ai-message').hidden=true;aiProgress.start();updateAiSummary();text('#ai-submit',intent==='ask'?'답변 작성 중…':'변경안 작성 중…');
  try{
    await aiConversations.ready();await agentWorkspace.ready();await agentWorkspace.flush();if(agentWorkspace.warning)throw new Error(agentWorkspace.warning);
    if(documentKey!==aiConversations.documentKey)throw new Error('문서가 바뀌었습니다. 현재 문서에서 다시 요청하세요.');
    const attachment=aiAttachments.snapshot();
    const captured=mode==='spreadsheet'?await waitForAiCapture(spreadsheet!.capture(),request.controller.signal):undefined;
    const hwpCaptured=mode==='hwp'?await waitForAiCapture(hwp!.capture(),request.controller.signal):undefined;
    if(request.controller.signal.aborted)throw new Error('AI 요청을 취소했습니다.');
    if(aiMode()!==mode)throw new Error('문서가 바뀌었습니다. 현재 문서로 다시 요청해 주세요.');
    const snapshot=editor.getJSON(),requestedRevision=revision;
    const mdSelection=markdown?.selection(),mdSnapshot:MarkdownSnapshot|undefined=mode==='markdown'?{source:markdown!.source,scope:$<HTMLSelectElement>('#ai-scope').value==='selection'?mdSelection!:{from:0,to:markdown!.source.length}}:undefined;
    if(mdSnapshot&&$<HTMLSelectElement>('#ai-scope').value==='selection'&&mdSnapshot.scope.from===mdSnapshot.scope.to)throw new Error('Markdown 편집 화면에서 보낼 부분을 선택하세요.');request.revision=requestedRevision;
    const documentContext=mdSnapshot?markdownContext(mdSnapshot):hwpCaptured?readHwpContext(hwpCaptured.document):captured?readSpreadsheet(captured.workbook):readDocument(snapshot);
    const context=JSON.stringify(aiConversations.context({...documentContext,...(attachment.referenceAttachments.length?{referenceAttachments:attachment.referenceAttachments}:{})}));
    if(new TextEncoder().encode(context).length>200000)throw new Error('문서와 참고 자료가 200 KB를 넘습니다. 첨부 자료나 문서 범위를 줄여 주세요.');
    request.conversation=aiConversations.begin(rawInstruction,intent,$('#ai-document-summary').textContent??'',aiAttachments.names);
    // Keep a snapshot of what this request included. A language change must
    // neither rewrite identifiers and excerpts nor read a later document.
    const turns=Math.max(0,(aiConversations.active?.turns.length??1)-1);
    const submittedName=fileName,submittedSummary=aiDocumentSummary(mode),references=[...aiAttachments.names];
    const excerpts='blocks' in documentContext?documentContext.blocks.map(block=>`${block.id} · ${block.text.slice(0,70)||block.type}`):[];
    aiProgress.sent(()=>language()==='en'?[
      `Previous turns: ${turns} (recent messages take priority in longer chats)`,
      'Document: '+submittedName,'Content sent: '+submittedSummary.en,...references.map(name=>'Reference: '+name),...excerpts,
      'This is what the AI receives. The service does not report the order in which it reads paragraphs.',
    ]:[
      `이전 대화: ${turns}회 (긴 대화는 최근 내용 위주)`,`편집 대상: ${submittedName}`,`전송한 문서: ${submittedSummary.ko}`,
      ...references.map(name=>`참고 자료: ${name}`),...excerpts,
      '위 범위를 AI에 제공합니다. 개별 문단을 실제로 읽는 순서는 AI 서비스에서 제공하지 않습니다.',
    ]);
    const current=()=>aiRequest===request&&!request.controller.signal.aborted&&revision===requestedRevision&&aiMode()===mode&&aiConversations.active?.id===request.conversation?.threadId;
    const publish=(calls:ToolCall[],pending:boolean)=>{
      if(!current())return;
      const entries=buildAiReview(mode,mdSnapshot??hwpCaptured?.document??captured?.workbook??snapshot,calls),previous=aiProposal;
      if(!entries.length){if(previous)dismissAiReview();return;}
      const selected=new Set(entries.filter(entry=>!previous||JSON.stringify(previous.calls[entry.index])!==JSON.stringify(calls[entry.index])||previous.selected.has(entry.index)).map(entry=>entry.index));
      // Keep exclusions made while earlier operations were arriving, including their dependants.
      let accepted=selected;
      for(const entry of entries)if(previous?.entries.some(old=>old.index===entry.index)&&!selected.has(entry.index))accepted=toggleAiReview(entries,accepted,entry.index,false);
      const base={conversation:request.conversation,revision:requestedRevision,calls:structuredClone(calls),entries,selected:accepted,active:previous?.active??entries[0].index,pending};
      if(mdSnapshot)aiProposal={...base,mode:'markdown',snapshot:mdSnapshot};
      else if(hwpCaptured)aiProposal={...base,mode:'hwp',snapshot:hwpCaptured.document,hwpRevision:hwpCaptured.state.revision};
      else if(captured)aiProposal={...base,mode:'spreadsheet',snapshot:captured.workbook,sheetRevision:captured.state.revision};
      else aiProposal={...base,mode:mode as 'document',snapshot};
      $('#ai-result-section').hidden=false;$('#ai-apply').hidden=false;$('#ai-preview-note').hidden=false;$('#ai-review-selection').hidden=false;
      renderAiReview();aiProgress.preview(()=>aiProposal?.entries.at(-1)?.label??'',entries.length);
      if(!previous){aiRequestDetails.open=false;void setAiReviewActive(aiProposal,true).catch(()=>{});void focusAiReview(entries[0].index).catch(()=>{});}
    };
    const response=await runDocumentAgent({...route,mode,instruction,context,images:attachment.images.length?attachment.images:undefined},{requestId:request.id,signal:request.controller.signal,
      run:{id:request.id,documentKey,threadId:request.conversation!.threadId,turnId:request.conversation!.turnId,request:rawInstruction,model:route.model,revision:requestedRevision,created:Date.now(),updated:Date.now(),status:'running',events:[],memoryIds:[]} satisfies AgentRun,
      memories:agentWorkspace.paused?[]:agentWorkspace.memories,memoryFormat:agentWorkspace.format,save:run=>agentWorkspace.saveRun(run),isCurrent:current,
      onEvent:event=>{if(current())aiProgress.agent(event);},
      validate:calls=>{if(intent==='ask'&&calls.length)throw new Error('질문 모드에서는 문서를 수정할 수 없습니다. calls를 비우고 message로 답하세요.');buildAiReview(mode,mdSnapshot??hwpCaptured?.document??captured?.workbook??snapshot,calls);},
      onAttempt:attempt=>{if(current())aiProgress.attempt(attempt);},onRepair:()=>{if(current())dismissAiReview();},onProgress:progress=>{
      if(!current())return;aiProgress.progress(progress);
      if(intent!=='ask'&&progress.calls?.length){try{publish(progress.calls,true);}catch{/* A structural operation may need later calls to form a valid batch. */}}
    }});
    if(!current())throw new Error(request.controller.signal.aborted?'AI 요청을 취소했습니다. 변경안은 적용하지 않았습니다.':'요청 중 문서가 변경되었습니다. 현재 문서로 다시 요청해 주세요.');
    publish(response.calls,false);
    if(request.conversation)aiConversations.complete(request.conversation,response.message??(response.calls.length?'현재 문서와 달라지는 변경은 없습니다.':''),aiProposal?.entries??[]);
    if($<HTMLTextAreaElement>('#ai-prompt').value.trim()===rawInstruction)$<HTMLTextAreaElement>('#ai-prompt').value='';
    $('#ai-result-section').hidden=false;text('#ai-message',response.message??'');$('#ai-message').hidden=!response.message;aiExplanation.hidden=!response.message;aiExplanation.open=!aiProposal;
    $('#ai-apply').hidden=!aiProposal;$('#ai-preview-note').hidden=!aiProposal;$('#ai-review-selection').hidden=!aiProposal;
    if(!aiProposal){$('#ai-changes').replaceChildren();$('#ai-total-preview').hidden=true;}
    const changes=aiProposal?.entries.length??0,hadCalls=response.calls.length>0;
    const message=()=>changes?aiReviewMessage(changes):uiLabel(hadCalls?'실제 내용이 달라지는 변경은 없습니다.':'AI가 확인할 내용을 응답했습니다.');
    aiProgress.finish(message);showMessage(message());
  }catch(error){
    if(documentKey!==aiConversations.documentKey)return;
    const detail=errorMessage(error);
    if(request.conversation)aiConversations.status(request.conversation,request.controller.signal.aborted?'cancelled':'failed',detail);
    dismissAiReview();aiProgress.finish(()=>uiNotice(detail),true);throw error;}
  finally{aiConversations.lock(false);agentWorkspace.locked=false;aiAgentView?.render();if(aiRequest===request)aiRequest=undefined;aiBusy=false;aiAttachments.lock(false);setAiAction();updateAiSummary();if(aiProposal&&!aiProposal.stale)renderAiReview();}
}
async function setAiReviewActive(proposal:AiProposal,active:boolean){
  if(proposal.mode==='hwp')await hwp?.setAiReviewActive(active);
  else if(proposal.mode==='spreadsheet')await spreadsheet?.setAiReviewActive(active);
}
function dismissAiReview(){
  if(aiProposal?.conversation&&!aiProposal.pending&&!aiApplying){aiConversations.status(aiProposal.conversation,'dismissed');void agentWorkspace.outcome(aiProposal.conversation.threadId,aiProposal.conversation.turnId,'dismissed').catch(()=>{});}
  $<HTMLButtonElement>('#ai-apply').disabled=true;
  if(!aiBusy)aiProgress.hide();$('#ai-review-toolbar').hidden=true;aiRequestDetails.open=true;aiChangeDetail.replaceChildren();
  if(aiProposal)void setAiReviewActive(aiProposal,false).catch(()=>{});
  aiProposal=null;$('#ai-result-section').hidden=true;$('#ai-document-overlay').hidden=true;$('#ai-document-overlay').replaceChildren();
  clearDocxReview(editor);
}
function invalidateAiReview(){
  if(aiRequest?.revision!==undefined&&aiRequest.revision!==revision)aiRequest.controller.abort();
  const proposal=aiProposal;if(!proposal||proposal.stale||proposal.revision===revision)return;
  if(proposal.conversation&&!proposal.pending&&!aiApplying){aiConversations.status(proposal.conversation,'stale');void agentWorkspace.outcome(proposal.conversation.threadId,proposal.conversation.turnId,'stale').catch(()=>{});}
  if(proposal.conversation&&!aiApplying&&!$<HTMLTextAreaElement>('#ai-prompt').value.trim()){const turn=aiConversations.active?.turns.find(t=>t.id===proposal.conversation?.turnId);if(turn)$<HTMLTextAreaElement>('#ai-prompt').value=turn.request;}
  proposal.stale=true;$('#ai-review-toolbar').hidden=true;void setAiReviewActive(proposal,false).catch(()=>{});clearDocxReview(editor);$('#ai-document-overlay').hidden=true;
  text('#ai-preview-note',uiLabel('제안 이후 문서가 바뀌었습니다. 현재 문서로 변경안을 다시 만들어 주세요.'));
  $<HTMLButtonElement>('#ai-apply').disabled=true;
  $('#ai-result-section').querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach(input=>input.disabled=true);
}
function selectedAiCalls(proposal:AiProposal){return proposal.calls.filter((_,index)=>proposal.selected.has(index));}
function validateAiSelection(proposal:AiProposal):{content?:JSONContent;summary:string}{
  const calls=selectedAiCalls(proposal);if(!calls.length)return {summary:''};
  if(proposal.mode==='markdown'){applyMarkdownTools(proposal.snapshot,calls);return {summary:''};}
  if(proposal.mode==='hwp'){validateHwpTools(proposal.snapshot,calls);return {summary:''};}
  if(proposal.mode==='spreadsheet'){validateSpreadsheetTools(proposal.snapshot,calls);return {summary:''};}
  return {content:applyDocumentTools(proposal.snapshot,calls).document,summary:''};
}
const aiReviewHandlers={
  toggle(index:number,checked:boolean){
    const proposal=aiProposal;if(!proposal||proposal.stale||aiApplying)return;
    const prior=proposal.selected;proposal.selected=toggleAiReview(proposal.entries,prior,index,checked);proposal.active=index;
    renderAiReview();void focusAiReview(index).catch(error=>toast(errorMessage(error),true));
    if([...proposal.selected].filter(i=>!prior.has(i)).length>1||[...prior].filter(i=>!proposal.selected.has(i)).length>1)toast('서로 연결된 변경의 선택도 함께 바뀌었습니다.');
  },
  focus(index:number){void focusAiReview(index).catch(error=>toast(errorMessage(error),true));},
};
function aiReviewMessage(count:number){
  return language()==='en'
    ?`${count} ${count===1?'change':'changes'} ready. Right-click a change to exclude it. Press ${aiShortcut} to apply.`
    :`${count}개 변경을 표시했습니다. 우클릭으로 제외하고 ${aiShortcut}로 적용하세요.`;
}
function updateAiReviewLabels(proposal:AiProposal){
  const en=language()==='en',count=proposal.selected.size,total=proposal.entries.length;
  text('#ai-selection-count',en?`${count} / ${total} selected`:`${count} / ${total} 선택`);
  text('#ai-review-caption',en?`${count}/${total} selected`:`${count}/${total}개 선택`);
  text('#ai-apply',en?`Apply ${count} selected ${count===1?'change':'changes'} · ${aiShortcut}`:`선택한 ${count}개 변경 적용 · ${aiShortcut}`);
  text('#ai-review-commit',proposal.pending?uiLabel('변경 받는 중…'):`${uiLabel('선택 적용')} · ${aiShortcut}`);
  if(proposal.stale){
    text('#ai-preview-note',uiLabel('제안 이후 문서가 바뀌었습니다. 현재 문서로 변경안을 다시 만들어 주세요.'));
    return;
  }
  const note=proposal.pending?uiLabel('변경안을 받는 중입니다. 본문의 변경을 우클릭하면 제외할 수 있습니다.'):
    en?`Right-click a change to include or exclude it. Press ${aiShortcut} to apply selected changes.`:
       `본문의 변경을 우클릭하면 제외/포함합니다. ${aiShortcut}로 선택한 변경을 적용합니다.`;
  text('#ai-preview-note',proposal.selectionError?uiNotice(proposal.selectionError):note);
}
window.addEventListener('folio:language',()=>{
  const proposal=aiProposal;
  if(!proposal)return;
  // Rebuild display labels from the original snapshot, never from translated
  // text. Keep the selected indices and leave stale suggestions disabled.
  proposal.entries=buildAiReview(proposal.mode,proposal.snapshot,proposal.calls);
  if(proposal.stale||aiApplying){
    updateAiReviewLabels(proposal);
    renderAiReviewDetail(proposal,proposal.entries.find(entry=>entry.index===proposal.active));
  }else renderAiReview();
});
function renderAiReview(){
  const proposal=aiProposal;if(!proposal)return;
  let summary='';proposal.selectionError=undefined;
  try{summary=validateAiSelection(proposal).summary;}catch(error){proposal.selectionError=errorMessage(error);}
  renderReviewList($('#ai-changes'),proposal.entries,proposal.selected,proposal.active,aiReviewHandlers);
  const all=$<HTMLInputElement>('#ai-select-all');all.disabled=aiApplying||!!proposal.stale;all.checked=proposal.selected.size===proposal.entries.length;all.indeterminate=!!proposal.selected.size&&!all.checked;
  updateAiReviewLabels(proposal);
  text('#ai-total-preview',summary);$('#ai-total-preview').hidden=!summary;
  const apply=$<HTMLButtonElement>('#ai-apply');apply.disabled=aiBusy||aiApplying||!!proposal.pending||!!proposal.stale||!proposal.selected.size||!!proposal.selectionError;
  const inline=proposal.mode==='document'&&showDocxReview(editor,proposal.entries,proposal.selected,proposal.active,aiReviewHandlers,aiReviewDisplay);
  const overlay=$('#ai-document-overlay'),entry=proposal.entries.find(entry=>entry.index===proposal.active);
  const toolbar=$('#ai-review-toolbar');toolbar.hidden=!inline||!!proposal.stale;
  toolbar.querySelectorAll<HTMLButtonElement>('[data-ai-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.aiView===aiReviewDisplay)));
  $<HTMLButtonElement>('#ai-review-commit').disabled=apply.disabled;
  const position=proposal.entries.findIndex(value=>value.index===proposal.active);$<HTMLButtonElement>('#ai-review-prev').disabled=position<=0;$<HTMLButtonElement>('#ai-review-next').disabled=position>=proposal.entries.length-1;
  renderAiReviewDetail(proposal,entry);
  overlay.hidden=!!inline||!entry;overlay.replaceChildren(...(!inline&&entry?[reviewCard(entry,proposal.selected.has(entry.index),aiReviewHandlers)]:[]));
}
function renderAiReviewDetail(proposal:AiProposal,entry:ReviewEntry|undefined){
  aiChangeDetail.replaceChildren();
  if(entry){
    const included=proposal.selected.has(entry.index);
    const pair=reviewComparison(proposal.entries,included?proposal.selected:toggleAiReview(proposal.entries,proposal.selected,entry.index,true),entry.index)??entry;
    const title=document.createElement('div');title.className='ai-detail-title';title.textContent=`${entry.index+1}. ${entry.label}${included?'':' · '+uiLabel('제외됨')}`;aiChangeDetail.append(title);
    for(const [label,value] of [['원문',pair.before],[included?'수정 후':'다시 포함하면',pair.after]]){
      const section=document.createElement('div'),heading=document.createElement('strong'),content=document.createElement('div');section.className=label==='원문'?'ai-detail-before':'ai-detail-after';heading.textContent=uiLabel(label);content.textContent=value||uiLabel('(없음)');section.append(heading,content);aiChangeDetail.append(section);
    }
    const toggle=document.createElement('button');toggle.type='button';toggle.className='ai-detail-toggle';toggle.textContent=uiLabel(included?'이 변경 제외':'이 변경 다시 포함');toggle.disabled=!!proposal.stale||aiApplying;toggle.onclick=()=>aiReviewHandlers.toggle(entry.index,!proposal.selected.has(entry.index));aiChangeDetail.append(toggle);
  }
}
async function focusAiReview(index:number){
  const proposal=aiProposal;if(!proposal||proposal.stale||aiApplying)return;
  const entry=proposal.entries.find(entry=>entry.index===index);if(!entry)return;
  proposal.active=index;renderAiReview();
  if(proposal.mode==='hwp')await hwp!.focusAiChange(entry.anchorCall,proposal.hwpRevision);
  else if(proposal.mode==='spreadsheet')await spreadsheet!.focusAiChange(entry.anchorCall,proposal.sheetRevision);
  else if(proposal.mode==='markdown')markdown?.focusRange(Number(entry.anchorCall.arguments.from),Number(entry.anchorCall.arguments.to));
  else scrollToDocxReview(editor,index);
}
async function applyAI(){
  if(fileFormat==='pdf'||fileFormat==='pptx')return;
  const proposal=aiProposal;if(!proposal||aiApplying||aiBusy||loading||saving)return;
  if(proposal.revision!==revision||proposal.mode!==aiMode())return toast('제안 이후 문서가 바뀌었습니다. 현재 문서로 변경안을 다시 만들어 주세요.',true);
  const calls=selectedAiCalls(proposal);if(!calls.length)return toast('적용할 변경을 하나 이상 선택하세요.');
  const result=validateAiSelection(proposal);aiApplying=true;$<HTMLButtonElement>('#ai-apply').disabled=true;
  try{
    if(proposal.mode==='markdown')markdown!.apply(applyMarkdownTools(proposal.snapshot,calls));
    else if(proposal.mode==='hwp')await hwp!.applyTools(calls,proposal.hwpRevision);
    else if(proposal.mode==='spreadsheet')await spreadsheet!.applyTools(calls,proposal.sheetRevision);
    else{
      setTracking(editor,false);clearDocxReview(editor);editor.view.dispatch(closeHistory(editor.state.tr));editor.chain().focus().command(setDocumentContent(result.content!)).run();editor.view.dispatch(closeHistory(editor.state.tr));
    }
    if(proposal.conversation)aiConversations.status(proposal.conversation,proposal.selected.size<proposal.entries.length?'partial':'applied',undefined,calls.length,[...proposal.selected]);
    if(proposal.conversation)await agentWorkspace.applied(proposal.conversation.threadId,proposal.conversation.turnId,proposal.selected.size<proposal.entries.length).catch(()=>toast('문서는 적용했지만 에이전트 기록을 저장하지 못했습니다.',true));
    updateAiSummary();scheduleRecovery();dismissAiReview();
    const count=calls.length,applied=`Applied ${count} selected ${count===1?'change':'changes'}`;
    aiProgress.finish(()=>language()==='en'?applied:`선택한 ${count}개 변경 적용 완료`);
    showMessage(language()==='en'?applied+'. Use Undo to revert '+(count===1?'it.':'all of them at once.')
      :`선택한 ${count}개 변경을 적용했습니다. 실행 취소로 한 번에 되돌릴 수 있습니다.`);
  }finally{aiApplying=false;if(aiProposal&&!aiProposal.stale)renderAiReview();}
}

async function insertTable(){
  const dlg=document.createElement('dialog');
  dlg.setAttribute('aria-label','표 삽입');
  dlg.innerHTML='<div class="dialog-title">표 삽입</div><form class="dialog-content"><div class="split-fields"><label>행<input name="rows" type="number" value="3" min="1" max="100" required></label><label>열<input name="cols" type="number" value="3" min="1" max="20" required></label></div><div class="dialog-actions"><button type="button">취소</button><button class="primary">삽입</button></div></form>';
  localizeControls(dlg);
  document.body.append(dlg);dlg.showModal();
  dlg.querySelector('button[type=button]')!.addEventListener('click',()=>dlg.close());dlg.onclose=()=>dlg.remove();
  dlg.querySelector('form')!.onsubmit=e=>{
    e.preventDefault();
    const form=new FormData(e.currentTarget as HTMLFormElement);
    editor.chain().focus().insertTable({rows:Number(form.get('rows')),cols:Number(form.get('cols')),withHeaderRow:true}).run();dlg.close();
  };
}
function showShortcuts(){
  const mod=appleShortcuts?'⌘':'Ctrl + ',shift=appleShortcuts?'⇧':'Shift + ';
  const entries=[
    ['새 문서',mod+'N'],['열기',mod+'O'],['저장',mod+'S'],['다른 이름으로 저장',mod+shift+'S'],
    ['문서 닫고 시작 화면으로',mod+'W'],['찾기',mod+'F'],['인쇄',mod+'P'],
    ['실행 취소',mod+'Z'],['다시 실행',mod+shift+'Z'],['확대 및 축소',mod+'+ / −'],['100% 보기',mod+'0'],
  ];
  if(withStudio)entries.push(['창작 도구와 빠른 작업',mod+shift+'P']);
  if(native&&!mobile)entries.splice(2,0,['최근 문서 열기',mod+shift+'O']);
  if(fileFormat==='pdf')entries.push(['선택 도구로 돌아가기','Esc'],['선택한 표시 삭제','Delete']);
  if(fileFormat==='md')entries.push(['선택 영역으로 AI 열기',mod+'K']);
  if(fileFormat!=='pdf'&&fileFormat!=='pptx')entries.push(['AI 요청 전송 또는 변경 적용',mod+'Enter']);
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label','단축키');
  dialog.innerHTML='<div class="dialog-title">단축키</div><form method="dialog" class="dialog-content"><dl class="shortcut-list"></dl><div class="dialog-actions"><button>닫기</button></div></form>';
  const list=dialog.querySelector('dl')!;
  for(const [description,keys] of entries){
    const label=document.createElement('dt'),shortcut=document.createElement('dd');
    label.textContent=description;shortcut.textContent=keys;list.append(label,shortcut);
  }
  const release=bindControls(dialog);
  dialog.onclose=()=>{release();dialog.remove();};document.body.append(dialog);dialog.showModal();
}
const actions:Record<string,()=>unknown>={home:()=>leaveDocument('home'),new:newDocument,recent:openRecent,'fit-width':()=>{wordZoom=wordZoom==='width'?'auto':'width';syncWordZoom(true);},
  'new-docx':()=>newDocument('docx'),'new-hwpx':()=>newDocument('hwpx'),'new-hwp':()=>newDocument('hwp'),
  'new-xlsx':()=>newDocument('xlsx'),'new-pptx':()=>newDocument('pptx'),'new-md':()=>newDocument('md'),
  'new-template':chooseTemplate,open:()=>openDocument(),'import-file':()=>openDocument(true),'download-copy':downloadCopy,'print-preview':previewPrint,save:()=>saveDocument(), 'save-as':()=>saveDocument(true),undo:()=>editor.chain().focus().undo().run(),redo:()=>editor.chain().focus().redo().run(),bold:()=>editor.chain().focus().toggleBold().run(),superscript:()=>editor.chain().focus().toggleScriptPosition('superscript').run(),subscript:()=>editor.chain().focus().toggleScriptPosition('subscript').run(),italic:()=>editor.chain().focus().toggleItalic().run(),underline:()=>editor.chain().focus().toggleUnderline().run(),strike:()=>editor.chain().focus().toggleStrike().run(),left:()=>editor.chain().focus().setParagraphFormat({textAlign:'left'}).run(),center:()=>editor.chain().focus().setParagraphFormat({textAlign:'center'}).run(),right:()=>editor.chain().focus().setParagraphFormat({textAlign:'right'}).run(),justify:()=>editor.chain().focus().setParagraphFormat({textAlign:'justify'}).run(),bullet:()=>editor.chain().focus().toggleBulletList().run(),ordered:()=>editor.chain().focus().toggleOrderedList().run(),table:insertTable,'row-add':()=>editor.chain().focus().addRowAfter().run(),'row-delete':()=>editor.chain().focus().deleteRow().run(),'col-add':()=>editor.chain().focus().addColumnAfter().run(),'col-delete':()=>editor.chain().focus().deleteColumn().run(),'cell-merge':()=>editor.chain().focus().mergeCells().run(),'cell-split':()=>editor.chain().focus().splitCell().run(),'table-delete':async()=>{if(await confirmAction('선택한 표를 삭제할까요?','표 삭제'))editor.chain().focus().deleteTable().run();},'page-break':()=>editor.chain().focus().insertContent({type:'pageBreak'}).run(),'clear-format':()=>editor.chain().focus().clearDocumentFormatting().run(),'select-all':()=>editor.chain().focus().selectAll().run(),...wordSearch,'dialog-close':()=>document.querySelector<HTMLDialogElement>('dialog[open]')?.close(),sidebar:()=>{$('.workspace').classList.toggle(isHwpFormat(fileFormat)?'hwp-ai-open':isSpreadsheetFormat(fileFormat)?'sheet-ai-open':'hide-sidebar');if(isSpreadsheetFormat(fileFormat)||isHwpFormat(fileFormat))updateAiSummary();},'zoom-in':()=>applyZoom(stepZoom(Number($<HTMLSelectElement>('#zoom').value),'in')),'zoom-out':()=>applyZoom(stepZoom(Number($<HTMLSelectElement>('#zoom').value),'out')),'zoom-reset':()=>applyZoom(1),print:printDocument,'ai-settings':openAiSettings,'codex-login':()=>codexAuth(true),'codex-status':()=>codexAuth(),'codex-cancel':()=>native?invoke('codex_cancel_login'):undefined,'ai-clear-key':()=>connections.clearKey(),'ai-generate':aiGenerate,'ai-apply':applyAI,'ai-dismiss':()=>{aiRequest?.controller.abort();dismissAiReview();},minimize:()=>native?getCurrentWindow().minimize():toast('데스크톱 앱에서 사용할 수 있습니다.'),maximize:()=>native?getCurrentWindow().toggleMaximize():document.fullscreenElement?document.exitFullscreen():app.requestFullscreen(),close:()=>!native||/Mac/i.test(navigator.platform)?leaveDocument('home'):startupSession.requestQuit?.()??leaveDocument('quit'),shortcuts:showShortcuts};
if(mobile)$('.workspace').classList.add('hide-sidebar');
const windowTitlebar=installWindowTitlebar({titlebar:$('.titlebar'),maximizeButton:$<HTMLButtonElement>('[data-action="maximize"]'),fullscreenTarget:app,nativeWindow:native&&!mobile?getCurrentWindow():undefined,onError:error=>toast(errorMessage(error),true)});
actions.maximize=windowTitlebar.toggle;
if(withStudio)actions.studio=async()=>{
  const {openStudio}=await import('./studio/workspace');
  const target=isHwpFormat(fileFormat)?hwp:fileFormat==='pdf'?pdf:fileFormat==='pptx'?pptx:undefined;
  const insert=fileFormat==='docx' ? (file:File)=>insertImageFiles(editor,[file],editor.state.selection.to,'paragraph')
    :target?(file:File)=>target.insertStudioImage(file):undefined;
  const active=isSpreadsheetFormat(fileFormat)?spreadsheet:undefined;
  openStudio(undefined,undefined,isSpreadsheetFormat(fileFormat)?'sheet':fileFormat,insert,false,undefined,
    active?()=>active.command('studio-table'):undefined,{
      id:active?'grid':fileFormat==='pptx'?'deck':fileFormat==='pdf'?'pdf':'word',
      name:fileName,textOnly:isHwpFormat(fileFormat),
      copy:async()=>{
        if(loading||saving||picking)throw Error('현재 작업이 끝나면 다시 시도하세요.');
        if(insertingImages())throw Error(uiLabel(imagePendingMessage));
        const kind=fileFormat,name=fileName,origin=draftId;
        const textOnly=isHwpFormat(kind);
        const bytes=textOnly?new TextEncoder().encode(await hwp!.studioText()):await copyDocumentBytes(kind);
        if(origin!==draftId||kind!==fileFormat)throw Error('문서가 바뀌었습니다. 다시 시도하세요.');
        if(!bytes.byteLength)throw Error('보낼 내용이 없습니다.');
        return new File([bytes.slice().buffer],textOnly?name.replace(/\.hwpx?$/i,'.txt'):name);
      }
    });
};
for(const command of ['pptx-compress','pptx-setup','pptx-properties','hwp-setup','hwp-about','md-read','md-edit','md-split','pptx-add-slide','pdf-text','pdf-highlight','pdf-rotate','pdf-ink','pdf-stamps','pdf-select','sheet-picture','sheet-chart'])actions[command]=()=>undefined;
for(const command of ['cut','copy','paste','paste-values','clear-contents','row-height','col-width','row-auto-height','col-auto-width','sheet-rename','sheet-duplicate','sheet-delete','sort-custom','replace','row-before','col-before','sheet-add','freeze','unfreeze','sort-asc','sort-desc','filter','format-cells','data-validation','conditional-formatting','wrap-text'])actions[command]=()=>spreadsheet?.command(command);
if(import.meta.hot)import.meta.hot.dispose(()=>windowTitlebar.destroy());
if(withStudio){
  const release=installProjectLinks($('#project-links'),$<HTMLButtonElement>('.resume-studio[data-action="studio"]'),async()=>{
    closeMenu();
    try{await runAction('studio');}catch(error){toast(errorMessage(error),true);}
  });
  if(import.meta.hot)import.meta.hot.dispose(release);
}
Object.assign(actions,installAdvancedEditing(editor,{getSource:()=>source,getPage:()=>currentSection().page,extensions:editorExtensions,toast}));
installContextEditing(editor,{toast,editObject:()=>actions['object-edit'](),pageWidth:()=>{const current=currentSection().page;return (current.width-current.marginLeft-current.marginRight)*96/25.4;}});
app.addEventListener('pointerdown',e=>{const target=(e.target as HTMLElement).closest<HTMLElement>('[data-action]');if(target&&['bold','italic','underline','strike','superscript','subscript','left','center','right','justify','row-add','row-delete','col-add','col-delete','cell-merge','cell-split'].includes(target.dataset.action!))e.preventDefault();});
document.addEventListener('click',async e=>{const el=(e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-menu],[data-tab]');if(!el){closeMenu();return;}if(el.dataset.menu){showMenu(el.dataset.menu,el);return;}closeMenu();if(el.dataset.tab){activateTab(el.dataset.tab);if(el.dataset.tab==='ai')updateAiSummary();return;}const action=el.dataset.action;if(action&&actions[action])try{await runAction(action);}catch(error){toast(errorMessage(error),true);}});
function bindChange(id:string,fn:(value:string)=>void){$(id).addEventListener('change',e=>fn((e.target as HTMLInputElement).value));}
for(const id of ['#font-family','#toolbar-font'])bindChange(id,value=>{editor.chain().focus().setFontFamily(value).run();syncControls();});for(const id of ['#font-size','#toolbar-size'])bindChange(id,value=>{const n=Number(value);if(n>=6&&n<=96)editor.chain().focus().setFontSize(`${n}pt`).run();syncControls();});bindChange('#font-color',value=>editor.chain().focus().setColor(value).run());bindChange('#block-style',value=>value==='p'?editor.chain().focus().setParagraph().run():editor.chain().focus().setHeading({level:Number(value) as 1|2|3}).run());bindChange('#line-height',value=>editor.chain().focus().setParagraphFormat({lineHeight:value}).run());bindChange('#paragraph-space',value=>{const n=Number(value);if(n>=0&&n<=72)editor.chain().focus().setParagraphFormat({spacingAfter:n}).run();});bindChange('#cell-color',value=>editor.chain().focus().setCellAttribute('backgroundColor',value).run());
// Resetting ProseMirror history recreates its pagination controller. Keep the
// zoom choice outside that controller so the paper, ruler and selector agree.
let wordZoom:'auto'|'width'|number='auto';
function setZoomSelector(ratio:number){
  if(!Number.isFinite(ratio)||ratio<=0)return;
  const select=$<HTMLSelectElement>('#zoom');
  if(select.value===String(ratio))return;
  select.querySelector('option[data-custom]')?.remove();
  if(!Array.from(select.options).some(option=>Number(option.value)===ratio)){
    const option=new Option(`${Math.round(ratio*100)}%`,String(ratio));
    option.dataset.custom='';
    const before=Array.from(select.options).find(item=>Number(item.value)>ratio);
    select.add(option,before??null);
  }
  select.value=String(ratio);
}
function syncWordZoom(force=false){
  if(fileFormat!=='docx')return;
  const canvas=$('.canvas'),wrap=$('.document-wrap');
  let ratio:number;
  if(typeof wordZoom==='number')ratio=wordZoom;
  else{
    const styles=getComputedStyle(canvas);
    const room=canvas.clientWidth-parseFloat(styles.paddingLeft||'0')-parseFloat(styles.paddingRight||'0')-4;
    const paper=paginationLayout(editor.view.dom)?.width??page.width*96/25.4;
    const fit=room>0?Math.floor(room/paper*100)/100:.9;
    ratio=clampZoom(wordZoom==='width'?fit:Math.min(.9,fit));
  }
  $('#fit-width').setAttribute('aria-pressed',String(wordZoom==='width'));
  if(!force&&wrap.style.getPropertyValue('--page-zoom')===String(ratio))return;
  const old=Number(wrap.style.getPropertyValue('--page-zoom'))||ratio;
  const top=canvas.scrollTop;
  setZoomSelector(ratio);
  setPaginationZoom(editor.view.dom,ratio);
  $('.ruler').style.zoom=String(ratio);
  if(top&&ratio!==old)canvas.scrollTop=top*ratio/old;
}
function applyZoom(value:number){
  const ratio=clampZoom(value);
  if(fileFormat==='docx'){wordZoom=ratio;syncWordZoom(true);return;}
  setZoomSelector(ratio);
  const report=(error:unknown)=>toast(errorMessage(error),true);
  if(isSpreadsheetFormat(fileFormat))void spreadsheet?.setZoom(ratio).catch(report);
  if(isHwpFormat(fileFormat))void hwp?.setZoom(ratio).catch(report);
  if(fileFormat==='pptx')void pptx?.setZoom(ratio).catch(report);
  if(fileFormat==='md')markdown?.setZoom(ratio);
  if(fileFormat==='pdf')void pdf?.setZoom(ratio).catch(report);
}
$<HTMLSelectElement>('#zoom').replaceChildren(...ZOOM_STEPS.map(value=>new Option(`${Math.round(value*100)}%`,String(value))));
bindChange('#zoom',value=>applyZoom(Number(value)));setZoomSelector(.9);
if(typeof ResizeObserver!=='undefined'){
  let zoomFrame=0;
  const observer=new ResizeObserver(()=>{
    if(!zoomFrame&&fileFormat==='docx')zoomFrame=requestAnimationFrame(()=>{zoomFrame=0;syncWordZoom();});
  });
  observer.observe($('.canvas'));
  if(import.meta.hot)import.meta.hot.dispose(()=>{observer.disconnect();cancelAnimationFrame(zoomFrame);});
}

let printing=false;
async function preparePrint(choices:PrintChoices={scope:'active',orientation:'landscape',gridlines:true,sheetNames:true}):Promise<PrintPreviewDocument>{
  if(fileFormat==='md'&&markdown)return {html:await markdown.printHtml(),page:{width:210,height:297,marginTop:16,marginBottom:16,marginLeft:16,marginRight:16}};
  if(fileFormat==='pptx'&&pptx){
    const {bytes}=await pptx.export();
    const {safePrintPptx}=await import('./pptx-codec');
    return safePrintPptx(bytes);
  }
  if(isSpreadsheetFormat(fileFormat)&&spreadsheet){
    const html=await spreadsheet.printHtml(choices);
    const dimensions=choices.orientation==='landscape'?{width:297,height:210}:{width:210,height:297};
    return {html,page:{...dimensions,marginTop:12,marginBottom:12,marginLeft:12,marginRight:12}};
  }
  if(isHwpFormat(fileFormat)&&hwp)return hwp.printDocument();
  return prepareDocxPrint({root:$('.document-wrap'),page,title:fileName,source});
}

async function printDocument(preview?:PrintPreviewDocument){
  if(printing||loading||saving||closing)return;
  // The active-sheet and cell-range choices must be made before handing the
  // workbook to the OS. Every entry point uses the same prepared snapshot.
  if(!preview&&isSpreadsheetFormat(fileFormat))return previewPrint();
  printing=true;
  const title=fileName;
  const status=$('#status-message'),previous=status.textContent;
  const pending=uiLabel('인쇄 창을 준비하고 있습니다…');
  const busy=setTimeout(()=>{status.textContent=pending;},250);
  try{
    if(fileFormat==='pdf'&&pdf){
      if(!native)return toast('PDF를 저장한 후 PDF 뷰어에서 인쇄하세요. 데스크톱 앱에서는 바로 인쇄할 수 있습니다.');
      const {bytes,paper}=await pdf.export({androidPrint:mobile});
      return await printNativePdf(bytes,title,mobile,paper);
    }
    const prepared=preview??await preparePrint();
    if(!preview&&prepared.warnings?.length)toast(prepared.warnings.join(' · '));
    if(!native)return await printHtmlInBrowser(prepared.html);
    const {width,height}=prepared.page;
    return await invoke<boolean>('print_document',{html:prepared.html,title,page:{width,height},...(prepared.pages?{pages:prepared.pages}:{})});
  }finally{
    printing=false;
    clearTimeout(busy);
    if(status.textContent===pending)status.textContent=previous;
  }
}

async function previewPrint():Promise<void>{
  if(printing||loading||saving||closing)return;
  if(fileFormat==='pdf'){await printDocument();return;}
  await openPrintPreview({
    name:fileName,spreadsheet:isSpreadsheetFormat(fileFormat),activeSheetName:spreadsheetState?.activeSheetName,
    prepare:preparePrint,print:printDocument,
  });
}
for(const id of ['#paper','#orientation','#margin-top','#margin-bottom','#margin-left','#margin-right'])bindChange(id,value=>{
  if(fileFormat!=='docx'||!editor.isEditable||!ready)return;
  try{
    const section=currentSection(),next={...section.page};
    if(id==='#paper'){
      if(value==='custom'){syncPageControls(true);return;}
      const [short,long]=value==='a4'?[210,297]:[215.9,279.4];
      [next.width,next.height]=next.width>next.height?[long,short]:[short,long];
    }else if(id==='#orientation'){
      const short=Math.min(next.width,next.height),long=Math.max(next.width,next.height);
      [next.width,next.height]=value==='landscape'?[long,short]:[short,long];
    }else{
      const key=({'#margin-top':'marginTop','#margin-bottom':'marginBottom','#margin-left':'marginLeft','#margin-right':'marginRight'} as const)[id as '#margin-top'];
      if(!value.trim())throw new Error('여백을 숫자로 입력하세요.');
      next[key]=Number(value);
    }
    validatedSectionPage(next);
    if((Object.keys(next) as (keyof Page)[]).every(key=>Math.abs(next[key]-section.page[key])<.001)){syncPageControls(true);return;}
    let tr=editor.state.tr;
    if(section.endBreakPos!==undefined){
      const node=editor.state.doc.nodeAt(section.endBreakPos);
      if(node?.type.name!=='sectionBreak')throw new Error('구역이 바뀌었습니다. 다시 선택하세요.');
      tr=tr.setNodeMarkup(section.endBreakPos,undefined,{...node.attrs,xml:writeSectionProperties(node.attrs.xml,next),page:next});
    }else tr=tr.setDocAttribute('sectionPage',next);
    editor.view.dispatch(closeHistory(tr.setMeta(REVIEW_SKIP,true)));
    editor.view.dispatch(closeHistory(editor.state.tr));
    syncPageControls(true);
  }catch(error){toast(errorMessage(error),true);syncPageControls(true);}
});
document.querySelectorAll<HTMLButtonElement>('[data-ai-view]').forEach(button=>button.onclick=()=>{aiReviewDisplay=button.dataset.aiView as typeof aiReviewDisplay;renderAiReview();});
$('#ai-review-commit').onclick=()=>{void applyAI().catch(error=>toast(errorMessage(error),true));};
for(const [id,direction] of [['#ai-review-prev',-1],['#ai-review-next',1]] as const)$(id).onclick=()=>{const proposal=aiProposal;if(!proposal)return;const position=proposal.entries.findIndex(entry=>entry.index===proposal.active),entry=proposal.entries[position+direction];if(entry)void focusAiReview(entry.index).catch(error=>toast(errorMessage(error),true));};
$<HTMLInputElement>('#ai-select-all').addEventListener('change',e=>{if(!aiProposal||aiProposal.stale||aiApplying)return;aiProposal.selected=(e.target as HTMLInputElement).checked?new Set(aiProposal.entries.map(entry=>entry.index)):new Set();renderAiReview();});
async function loadSelectedFile(file:File){
  await replaceDocument(async()=>{
    if(file.size>32*1024*1024)throw new Error('32MB 이하 문서를 선택하세요.');
    return {bytes:new Uint8Array(await file.arrayBuffer()),name:file.name,path:null};
  });
}
$<HTMLInputElement>('#file-input').onchange=async e=>{const input=e.target as HTMLInputElement;const file=input.files?.[0];try{if(file)await loadSelectedFile(file);}catch(error){toast(errorMessage(error),true);}input.value='';};
// Images are handled by the editor; document files follow the same guarded open path.
document.addEventListener('dragover',event=>{if(Array.from(event.dataTransfer?.items??[]).some(item=>item.kind==='file'))event.preventDefault();});
document.addEventListener('drop',event=>{
  if(startupSession.atLauncher||document.querySelector('#studio[open]'))return;
  if(event.target instanceof Element&&event.target.closest('#panel-ai'))return;
  const files=Array.from(event.dataTransfer?.files??[]),file=files.find(file=>isDocumentName(file.name));
  if(!file)return;event.preventDefault();event.stopPropagation();
  void loadSelectedFile(file).catch(error=>toast(errorMessage(error),true));
},true);

// Capture before ProseMirror's Mod+Enter inserts a hard break.
let aiReviewComposing=false;
document.addEventListener('compositionstart',()=>{aiReviewComposing=true;});
document.addEventListener('compositionend',()=>{aiReviewComposing=false;});
document.addEventListener('keydown',e=>{
  if(startupSession.atLauncher||document.querySelector('#studio[open]'))return;
  if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&!e.isComposing&&!aiReviewComposing&&e.keyCode!==229&&e.key.toLowerCase()==='enter'&&e.target===$('#ai-prompt')&&$<HTMLTextAreaElement>('#ai-prompt').value.trim()&&!document.querySelector('dialog[open]')){e.preventDefault();e.stopImmediatePropagation();void aiGenerate().catch(error=>toast(errorMessage(error),true));return;}
  if(!aiProposal||!(e.metaKey||e.ctrlKey)||e.shiftKey||e.altKey||e.isComposing||aiReviewComposing||e.keyCode===229||e.key.toLowerCase()!=='enter'||document.querySelector('dialog[open]')||(e.target instanceof Element&&e.target.closest('#ai-agent-workspace')))return;
  e.preventDefault();e.stopImmediatePropagation();void applyAI().catch(error=>toast(errorMessage(error),true));
},true);
// File shortcuts must run before editor keymaps: Mod+Shift+S is also Tiptap's strike shortcut.
document.addEventListener('keydown',async e=>{
  if(startupSession.atLauncher||e.defaultPrevented||document.querySelector('#studio[open]'))return;
  if(withStudio&&(e.metaKey||e.ctrlKey)&&e.shiftKey&&!e.altKey&&(e.code==='KeyP'||e.key.toLowerCase()==='p')
    &&!e.isComposing&&!aiReviewComposing&&e.keyCode!==229&&!document.querySelector('dialog[open]')){
    e.preventDefault();e.stopPropagation();
    if(!e.repeat){closeMenu();try{await runAction('studio');}catch(error){toast(errorMessage(error),true);}}
    return;
  }
  if(native&&!mobile&&(e.metaKey||e.ctrlKey)&&e.shiftKey&&!e.altKey&&(e.code==='KeyO'||e.key.toLowerCase()==='o')&&!e.isComposing&&!aiReviewComposing&&e.keyCode!==229){
    e.preventDefault();e.stopPropagation();
    if(!e.repeat){closeMenu();try{await runAction('recent');}catch(error){toast(errorMessage(error),true);}}
    return;
  }
  if(e.composedPath().some(node=>node instanceof Element&&node.localName==='office-kit-pptx-editor'))return;
  if(e.key==='Escape'&&menuAnchor){e.preventDefault();e.stopPropagation();closeMenu(true);return;}
  if(!(e.metaKey||e.ctrlKey)||e.altKey||document.querySelector('dialog[open]')||e.isComposing||aiReviewComposing||e.keyCode===229)return;
  const key=/^Key[SONFWZP]$/.test(e.code)&&!/^[a-z]$/i.test(e.key)?e.code.slice(3).toLowerCase():e.key.toLowerCase();
  // Undo in the PDF finder belongs to the text field, not the document history.
  if(key==='z'&&e.target instanceof HTMLElement&&(e.target.matches('input,textarea')||e.target.isContentEditable))return;
  const action=((fileFormat==='pdf'||fileFormat==='pptx'||fileFormat==='md')&&key==='z'?(e.shiftKey?'redo':'undo'):null)??documentViewAction(e)??((e.shiftKey?{s:'save-as'}:{s:'save',o:'open',n:'new',f:'search',w:'home'})as Record<string,string>)[key];
  if(action){e.preventDefault();e.stopPropagation();closeMenu();if(e.repeat&&!['zoom-in','zoom-out','undo','redo'].includes(action))return;try{await runAction(action);}catch(error){toast(errorMessage(error),true);}}
},true);
function refreshVisibleSheet(){
  if(!document.hidden&&ready&&isSpreadsheetFormat(fileFormat))spreadsheet?.refreshLayout();
}
window.addEventListener('folio:document-visible',refreshVisibleSheet);
window.addEventListener('pageshow',refreshVisibleSheet);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&ready&&!initializing&&!closing)void persistRecovery().catch(()=>{});
  else refreshVisibleSheet();
});
window.addEventListener('beforeunload',e=>{if(dirty||insertingImages()){e.preventDefault();e.returnValue='';}});
async function leaveDocument(destination:'home'|'quit'|'external',studioApproved?:()=>boolean){
  // Wait for this save only. A pending dialog, a failed write or a later
  // edit must never turn an earlier shortcut into approval to discard.
  if(destination!=='external'&&pendingDocumentSave?.written&&!dirty&&!closing){
    const pending=pendingDocumentSave, savedSlot=draftId, savedRevision=revision;
    if(!await pending.finished.catch(()=>false)||dirty||draftId!==savedSlot||revision!==savedRevision||
       (pendingDocumentSave&&pendingDocumentSave!==pending))return;
  }
  const requestedRevision=revision,requestedDirty=dirty;
  if(closing||document.querySelector('dialog[open]')||!await canDiscard()||closing)return;
  const wasDirty=dirty,approvedRevision=dirty?requestedRevision:revision,slot=draftId;
  function verifyDecision(){
    if(insertingImages())throw Error(uiLabel(imagePendingMessage));
    // A sheet opened during a slow save or cleanup may still hold unapplied input.
    if(document.querySelector('dialog[open]'))
      throw Error(language()==='en'?'Finish the open dialog before closing.':'열린 대화상자를 마친 후 다시 닫아 주세요.');
    // HWP can deliver the dirty bit after the revision notification. Neither
    // an earlier clean state nor a completed save covers that later edit.
    if(revision!==approvedRevision||draftId!==slot||(dirty&&(!requestedDirty||!wasDirty)))
      throw Error('확인하는 동안 문서가 바뀌었습니다. 변경 내용을 확인하세요.');
    if(studioApproved&&!studioApproved())
      throw Error('열어 둔 작업이 바뀌었습니다. 변경 내용을 확인하고 다시 종료하세요.');
  }
  closing=true;clearTimeout(recoveryTimer);app.inert=true;
  try{
    verifyDecision();
    await finishAiConversation();
    // A write already inside IndexedDB must finish before this slot is deleted.
    while(recoveryWriting)await new Promise(resolve=>setTimeout(resolve,20));
    verifyDecision();
    await clearDraft(slot);
    verifyDecision();
    dirty=false;
    if(destination==='home'){
      ready=false;
      // Release the document's renderers, never the parked creative tabs.
      spreadsheet?.destroy();spreadsheet=undefined;spreadsheetState=undefined;spreadsheetRecovery=undefined;
      pdf?.destroy();pdf=undefined;pdfState=undefined;pdfRecovery=undefined;
      pptx?.destroy();pptx=undefined;pptxState=undefined;pptxRecovery=undefined;
      hwp?.destroy();hwp=undefined;hwpState=undefined;hwpRecovery=undefined;
      hwpRecoveredDirty=spreadsheetRecoveredDirty=pdfRecoveredDirty=pptxRecoveredDirty=false;
      // The shell also hosts suspended projects. Discard editor history and
      // selections here, even if the next file uses a different editor.
      setTracking(editor,false);
      editor.commands.command(setDocumentContent({type:'doc',content:[{type:'paragraph'}]}));
      resetHistory();
      markdown?.load(new Uint8Array());markdownState=undefined;
      dismissAiReview();resetAiInput();
      filePath=null;source=undefined;nativeVersion=undefined;browserFileHandle=null;draftId=crypto.randomUUID();
      startupSession.home();
    }
    else if(destination==='external')await invoke('leave_android_editor');
    else if(inGpui)await notifyGpui('closed');
    else await getCurrentWindow().destroy();
  }catch(error){
    closing=false;app.inert=false;dirty=wasDirty||dirty;
    // Restore a recovery copy immediately if an edit raced the delete.
    if(dirty)void persistRecovery().catch(()=>scheduleRecovery());
    updateStatus();toast(errorMessage(error),true);
  }
}
if(mobile)window.addEventListener('officer:android-back',event=>{
  if(startupSession.atLauncher)return;
  event.preventDefault();
  if(!$('#menu-popup').hidden){closeMenu();return;}
  if(dismissMobileLayer())return;
  const workspace=$('.workspace');
  if(workspace.classList.contains('hwp-ai-open')){workspace.classList.remove('hwp-ai-open');return;}
  if(workspace.classList.contains('sheet-ai-open')){workspace.classList.remove('sheet-ai-open');return;}
  if((fileFormat==='docx'||fileFormat==='md')&&!workspace.classList.contains('hide-sidebar')){workspace.classList.add('hide-sidebar');return;}
  const finder=document.querySelector<HTMLButtonElement>('.pdf-find:not([hidden]) [data-find="close"]');
  if(finder){finder.click();return;}
  void leaveDocument(androidReturnToCaller?'external':'home');
});
export async function reopenEditor(){
  closing=false;initializing=true;
  await init();
}
export async function quitEditor(studioApproved?:()=>boolean){
  await leaveDocument('quit',studioApproved);
}
if(native&&!mobile&&!startupSession.ownsNativeOpen)void getCurrentWindow().onCloseRequested(async event=>{
  event.preventDefault();
  if(/Mac/i.test(navigator.platform))await leaveDocument('home');
  else await leaveDocument('quit');
});
async function init(){
  const recoveryId=startupSession.recoveryId;
  try{
    loadBlank();
    if(recoveryId){
      const previous=await loadDraft(recoveryId);
      if(!previous?.dirty)throw new Error('복구 사본을 찾을 수 없습니다.');
      let recoveredLabel='DOCX';
      if(previous.format==='md'){
        if(!previous.markdownBytes)throw new Error('Markdown 복구 데이터가 없습니다.');await loadMarkdownDocument(previous.markdownBytes,previous.name,null);markdown!.markRecovered();recoveredLabel='Markdown';
      }else if(previous.format==='pptx'){
        if(!previous.pptxBytes)throw new Error('PPTX 복구 데이터가 없습니다.');
        await loadPptxDocument(previous.pptxBytes,previous.name,null);pptxRecoveredDirty=true;recoveredLabel='프레젠테이션';
      }else if(previous.format==='pdf'){
        if(!previous.pdfBytes)throw new Error('PDF 복구 데이터가 없습니다.');
        await loadPdfDocument(previous.pdfBytes,previous.name,null);pdfRecoveredDirty=true;recoveredLabel='PDF';
      }else if(previous.format&&isSpreadsheetFormat(previous.format)){
        if(!previous.spreadsheetBytes)throw new Error('통합 문서 복구 데이터가 없습니다.');
        await loadSpreadsheetDocument(previous.spreadsheetBytes,previous.name,null);spreadsheetRecoveredDirty=true;recoveredLabel='통합 문서';
      }else if(previous.format&&isHwpFormat(previous.format)){
        if(!previous.hwpBytes)throw new Error('한글 문서 복구 데이터가 없습니다.');
        await loadHwpDocument(previous.hwpBytes,previous.name,null,previous.format);hwpRecoveredDirty=true;recoveredLabel='한글 문서';
      }else{
        clearTimeout(recoveryTimer);ready=false;editor.commands.command(setDocumentContent(previous.content));resetHistory();source=previous.source;page=previous.page;fileName=previous.name;filePath=null;browserFileHandle=null;revision++;ready=true;
        setPage();notifyDocumentLoaded();
      }
      if(previous.aiConversationDocumentKey)await aiConversations.bind(previous.aiConversationDocumentKey,previous.name);
      draftId=recoveryId;dirty=true;updateStatus();
      toast(language()==='en'?`Recovered ${uiLabel(recoveredLabel)}. Save it as a new file.`:`${recoveredLabel} 복구 사본을 열었습니다. 새 파일로 저장하세요.`);
    }
    syncControls();
  }catch(error){
    ready=true;updateStatus();
    const failure=recoveryId?(language()==='en'?'Recovery failed. Your recovery copy is unchanged. ':'복구하지 못했습니다. 기존 사본은 그대로 보관합니다. '):'';
    showMessage(failure+uiNotice(errorMessage(error)),true);
  }finally{initializing=false;scheduleRecovery();}
}
export const editorReady = init().then(async()=>{
  if(!native||startupSession.ownsNativeOpen)return;
  try{await listenForOpenedDocuments({
    busy:editorIsBusy,
    open:file=>replaceDocument(()=>({...file,bytes:documentBytes(file.bytes)}),mobile),
    error:error=>toast(errorMessage(error),true),
  });}catch(error){toast(errorMessage(error),true);}
});

/** Launcher and OS opens share the same discard and save-location rules. */
export function editorIsBusy(){return initializing||loading||saving||picking||closing||printing||insertingImages()||!!document.querySelector('dialog[open]');}
export function reportStartupError(error:unknown){toast(errorMessage(error),true);}
export async function runStartupAction(action:string,templateId?:string){
  await editorReady;
  if(action==='new-template'&&templateId)await chooseTemplate(templateId);
  else await runAction(action);
}
export async function openStartupDocument(file:DocumentFile,androidIntent=false){
  await editorReady;
  await replaceDocument(()=>file,androidIntent);
}

installLegalNotices();

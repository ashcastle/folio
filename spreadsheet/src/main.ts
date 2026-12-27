import coreEnglish from '@univerjs/preset-sheets-core/locales/en-US';
import filterEnglish from '@univerjs/preset-sheets-filter/locales/en-US';
import sortEnglish from '@univerjs/preset-sheets-sort/locales/en-US';
import findEnglish from '@univerjs/preset-sheets-find-replace/locales/en-US';
import validationEnglish from '@univerjs/preset-sheets-data-validation/locales/en-US';
import conditionEnglish from '@univerjs/preset-sheets-conditional-formatting/locales/en-US';
import { createUniver, LocaleType, mergeLocales, IUndoRedoService, IUniverInstanceService, defaultTheme, type IWorkbookData } from '@univerjs/presets';
import { DeviceType, IRenderManagerService, PointerInput } from '@univerjs/engine-render';
import { IEditorBridgeService, ISheetSelectionRenderService, SetScrollRelativeCommand, SHEET_VIEW_KEY } from '@univerjs/sheets-ui';
import { DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService } from '@univerjs/core';
import { IContextMenuService } from '@univerjs/ui';
import { SheetInterceptorService, SheetsSelectionsService } from '@univerjs/sheets';
import { ISuperTableService } from '@univerjs/engine-formula';
import { installDeletionAxes } from './visible-row-deletion';
import { installTableGrowth } from './table-expand';
import { installTableCalculations } from './table-engine';
import { installDrawingHistory } from './drawing-commands';
import { DrawingEditor } from './drawing-editor';
import './drawing.css';
import { renderFormattingToolbar } from './formatting-toolbar';
import { sheetLabel } from './sheet-labels';
import { UniverSheetsCorePreset, CalculationMode } from '@univerjs/preset-sheets-core';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import { SheetsFindReplaceController, UniverSheetsFindReplacePreset } from '@univerjs/preset-sheets-find-replace';
import { UniverSheetsDataValidationPreset } from '@univerjs/preset-sheets-data-validation';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import filterLocale from '@univerjs/preset-sheets-filter/locales/ko-KR';
import sortLocale from '@univerjs/preset-sheets-sort/locales/ko-KR';
import findLocale from '@univerjs/preset-sheets-find-replace/locales/ko-KR';
import validationLocale from '@univerjs/preset-sheets-data-validation/locales/ko-KR';
import conditionLocale from '@univerjs/preset-sheets-conditional-formatting/locales/ko-KR';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
import '@univerjs/preset-sheets-find-replace/lib/index.css';
import '@univerjs/preset-sheets-data-validation/lib/index.css';
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css';
import { importSpreadsheet, exportSpreadsheet } from './codec';
import { spreadsheetPrintHtml, type SpreadsheetPrintOptions } from './print';
import { applySpreadsheetTools } from './apply-tools';
import { focusSpreadsheetAiChange, forwardSpreadsheetShortcut } from './ai-review';
import { executeSpreadsheetCommand } from './commands';
import { markPreservationStructureChange, restoreAfterStructureUndo } from './structure-guard';
import { hasSpreadsheetPreservation, SpreadsheetPreservationError } from './preservation';
import { replaceWorkbookAtomically, waitForFormulaBar, waitForSheetRenderer } from './workbook-lifecycle';
import { commitCellEditing, hasPendingCellEdit, isLiveCellMutation, isSheetContentMutation } from './cell-editing';
import { guardCanvasSelection, guardCanvasPointerLifecycle } from './canvas-selection';
import { guardSheetKeyboard, installSheetTouch } from './mobile-gesture';
import type { ToolCall } from '../../src/ai-tool-types';
import './officer.css';

const startedAt=performance.now();
const mobileSheet=new URLSearchParams(location.search).get('layout')==='mobile';
if(mobileSheet)document.documentElement.classList.add('officer-mobile');
guardCanvasSelection(document.getElementById('sheet-app')!);
const englishUI=new URLSearchParams(location.search).get('lang')==='en';
document.documentElement.lang=englishUI?'en':'ko';
document.title=sheetLabel('Folio 스프레드시트');
const { univer, univerAPI }=createUniver({
  locale:englishUI?LocaleType.EN_US:LocaleType.KO_KR,
  theme:{...defaultTheme,primary:{...defaultTheme.primary,50:'#f1efe2',100:'#e4e0cf',200:'#d4d0c8',300:'#b0ada4',400:'#808080',500:'#404040',600:'#000000',700:'#000000',800:'#000000',900:'#000000'},gray:{...defaultTheme.gray,50:'#ece9d8',100:'#e5e2d4',200:'#d4d4d4',900:'#000000'}},
  locales:{
    [LocaleType.KO_KR]:mergeLocales(coreLocale,filterLocale,sortLocale,findLocale,validationLocale,conditionLocale),
    [LocaleType.EN_US]:mergeLocales(coreEnglish,filterEnglish,sortEnglish,findEnglish,validationEnglish,conditionEnglish),
  },
  presets:[
    UniverSheetsCorePreset({container:'sheet-app',header:true,toolbar:false,formulaBar:true,
      menu:Object.fromEntries(['sheet-permission.operation.openPanel','sheet.command.add-range-protection-from-toolbar','sheet.command.add-range-protection-from-context-menu','sheet.command.view-sheet-permission-from-context-menu','sheet.command.add-range-protection-from-sheet-bar','sheet.command.view-sheet-permission-from-sheet-bar'].map(id=>[id,{hidden:true}])),formula:{initialFormulaComputing:CalculationMode.FORCED},footer:{sheetBar:true,statisticBar:true,menus:false,zoomSlider:false,addSheetButtonConfig:{show:true,defaultRowCount:1000,defaultColumnCount:26}},sheets:{autoHeightForMergedCells:true,scrollConfig:{barSize:16,barBorder:1,thumbMargin:1,thumbBackgroundColor:'#d4d0c8',thumbHoverBackgroundColor:'#e4e0d8',thumbActiveBackgroundColor:'#b8b4a8',trackBackgroundColor:'#f1efe2',trackBorderColor:'#808080'}}}),
    UniverSheetsFilterPreset(),UniverSheetsSortPreset(),UniverSheetsFindReplacePreset(),UniverSheetsDataValidationPreset(),UniverSheetsConditionalFormattingPreset(),
  ],
});
const history=univer.__getInjector().get(IUndoRedoService);
const instances=univer.__getInjector().get(IUniverInstanceService);
let syncTables:ReturnType<typeof installTableCalculations>;
let drawings:DrawingEditor|undefined;
if (mobileSheet) {
  document.addEventListener('folio:dismiss-menu', event => {
    if (!univerAPI.getActiveWorkbook()) return;
    const menu = univer.__getInjector().get(IContextMenuService);
    if (!menu.visible) return;
    menu.hideContextMenu();
    event.preventDefault();
  });
  const renders = univer.__getInjector().get(IRenderManagerService);
  const commands = univer.__getInjector().get(ICommandService);
  const activeRender = () => {
    const book = univerAPI.getActiveWorkbook();
    return book && renders.getRenderUnitById(book.getId());
  };
  installSheetTouch(window, () => activeRender()?.engine.getCanvasElement(), (dx, dy) => {
    const scene = activeRender()?.scene;
    if (!scene) return;
    void commands.executeCommand(SetScrollRelativeCommand.id, {
      offsetX: dx / (Math.abs(scene.scaleX) || 1),
      offsetY: dy / (Math.abs(scene.scaleY) || 1),
    }).catch(fail);
  });
}
guardCanvasPointerLifecycle(document.getElementById('sheet-app')!, event => {
  const book=univerAPI.getActiveWorkbook();
  if(!book)return;
  const render=univer.__getInjector().get(IRenderManagerService).getRenderUnitById(book.getId());
  const release=event instanceof PointerEvent && event.type==='pointerup' && event.button===0 && !event.buttons;
  render?.scene.onPointerUp$.emitEvent(Object.assign(new PointerEvent('pointerup',{button:0,buttons:0,
    clientX:release?event.clientX:0,clientY:release?event.clientY:0,
    pointerId:release?event.pointerId:0,pointerType:release?event.pointerType:'mouse'}),{
    officerCancelled:!release,
    deviceType:DeviceType.Mouse,inputIndex:PointerInput.LeftClick,previousState:1,currentState:0,
  }));
});
const listeners=new Set<(type:string,payload:unknown)=>void>();
const emit=(type:string,payload:unknown)=>{for(const listener of listeners)try{listener(type,payload);}catch{}};
let revision=0,dirty=false,loading=true,applying=false,opening=false,fileName='통합 문서1.xlsx',requiresCopy=false;
let sourceBytes:Uint8Array|undefined,exported:{bytes:Uint8Array;revision:number}|undefined;
let stateScheduled=false,selectionSubscribed=false,composing=false,aiReviewActive=false;
document.addEventListener('compositionstart',()=>{composing=true;stateChanged();},true);
document.addEventListener('compositionend',()=>{composing=false;stateChanged();},true);
const workbook=()=>{const value=univerAPI.getActiveWorkbook();if(!value)throw new Error('열린 스프레드시트가 없습니다.');return value;};
const cellEditor=()=>univerAPI.getActiveWorkbook()?univer.__getInjector().get(IEditorBridgeService):undefined;
const pendingCellEdit=()=>hasPendingCellEdit(cellEditor(),univerAPI.getActiveWorkbook()?.getId());
function context(){const book=univerAPI.getActiveWorkbook(),sheet=book?.getActiveSheet(),status=book?history.getUndoRedoStatus(book.getId()):undefined;return {dirty:dirty||pendingCellEdit(),revision,zoom:sheet?.getZoom()??1,sheetCount:book?.getSheets().length??0,activeSheetName:sheet?.getSheetName()??'',canUndo:!!status?.undos,canRedo:!!status?.redos,requiresCopy,name:fileName};}
function stateChanged(){if(loading||stateScheduled)return;stateScheduled=true;queueMicrotask(()=>{stateScheduled=false;if(loading)return;syncFormatting();emit('state',context());});}
const fail=(error:unknown)=>emit('error',error instanceof Error?error.message:String(error));
function assertAvailable(){if(opening)throw new Error('문서를 여는 중입니다. 잠시 후 다시 시도하세요.');}
async function settle(){await commitCellEditing(univerAPI,workbook(),composing);await univerAPI.getFormula().onCalculationResultApplied(15000);}
async function replace(data:Partial<IWorkbookData>){
  const started=performance.now(),phases:Record<string,number>={};
  // Subscribe before creating the model: waiting after a paint misses a fast
  // calculation and unnecessarily enters Univer's 500ms idle watchdog. On the
  // very first document, sheet-scoped plugins register only during creation.
  const calculated=univerAPI.getActiveWorkbook()?univerAPI.getFormula().onCalculationResultApplied(15000):undefined;
  calculated?.catch(()=>{});
  let formulaBarReady=false;
  await replaceWorkbookAtomically(univerAPI,instances,history,data,async candidate=>{
    const renderManager=univer.__getInjector().get(IRenderManagerService);
    if(!selectionSubscribed){
      if (mobileSheet) {
        const editor = univer.__getInjector().get(IEditorBridgeService);
        const keyboard = guardSheetKeyboard(document, `__editor_${DOCS_NORMAL_EDITOR_UNIT_ID_KEY}`,
          () => editor.isVisible().visible);
        editor.visible$.subscribe(keyboard.refresh);
      }
      installDeletionAxes(univer.__getInjector().get(SheetInterceptorService));
      syncTables=installTableCalculations(univer.__getInjector().get(ISuperTableService),univer.__getInjector().get(SheetInterceptorService),instances);
      installTableGrowth(univer.__getInjector(),()=>loading?null:univerAPI.getActiveWorkbook(),syncTables);
      // Univer normally registers the sheet search provider three seconds
      // after rendering. Early Find commands otherwise succeed without a UI.
      univer.__getInjector().get(SheetsFindReplaceController);
      univer.__getInjector().get(SheetsSelectionsService).selectionChanged$.subscribe(()=>{queueMicrotask(styleSelection);drawings?.selectionChanged();stateChanged();});
      selectionSubscribed=true;
    }
    syncTables(candidate);
    const calculation=calculated??univerAPI.getFormula().onCalculationResultApplied(15000);
    phases.create=Math.round(performance.now()-started);
    await Promise.all([
      calculation.then(()=>{phases.calculation=Math.round(performance.now()-started);}),
      waitForSheetRenderer(()=>{const render=renderManager.getRenderUnitById(candidate.getId());return !!render?.components.has(SHEET_VIEW_KEY.COLUMN)&&render.components.has(SHEET_VIEW_KEY.ROW);}).then(()=>{phases.renderer=Math.round(performance.now()-started);}),
    ]);
    const headerStyle={fontFamily:'Tahoma, Gulim, AppleGothic, sans-serif',fontSize:11,fontColor:'#000000',backgroundColor:'#d4d0c8',borderColor:'#aca899'};
    candidate.customizeColumnHeader({headerStyle:{...headerStyle,size:20}});
    candidate.customizeRowHeader({headerStyle:{...headerStyle,size:36}});
    styleSelection(candidate);
    formulaBarReady=await waitForFormulaBar(document.getElementById('sheet-app')!);
  });
  if(!drawings){
    const manager=univer.__getInjector().get(IRenderManagerService);
    drawings=new DrawingEditor({
      live:()=>{
        const book=univerAPI.getActiveWorkbook(),render=book&&manager.getRenderUnitById(book.getId());
        if(book&&render&&!render.isDisposed())return {book,render};
      },
      commit:installDrawingHistory(univer.__getInjector().get(ICommandService),history,instances),
      command,fail,busy:()=>loading||opening||applying||composing,
      finishCell:()=>commitCellEditing(univerAPI,workbook(),composing),
    });
  }
  drawings.refresh();
  // Formula and address controls mount after the initial selection event.
  // Re-publish the actual ranges after activation without changing cells,
  // moving the viewport, or collapsing a multi-range selection.
  if(formulaBarReady){
    const selections=univer.__getInjector().get(SheetsSelectionsService);
    const current=selections.getCurrentSelections();
    if(current.length) selections.setSelections([...current]);
  }
  phases.total=Math.round(performance.now()-started);
  document.documentElement.dataset.loadPhases=JSON.stringify(phases);
}
const blank=():Partial<IWorkbookData>=>({name:englishUI?'Book1':'통합 문서1',locale:englishUI?LocaleType.EN_US:LocaleType.KO_KR,appVersion:'1.7.0',defaultStyle:{ff:'Arial',fs:10},sheetOrder:['sheet1'],sheets:{sheet1:{id:'sheet1',name:englishUI?'Sheet1':'시트1',rowCount:1000,columnCount:26,defaultColumnWidth:64,defaultRowHeight:20,rowHeader:{width:46},columnHeader:{height:22},cellData:{},zoomRatio:1}}});
const ready=(async()=>{
  if(!new URLSearchParams(location.search).has('defer-document')){await replace(blank());revision++;}
  loading=false;document.documentElement.dataset.readyMs=String(Math.round(performance.now()-startedAt));stateChanged();
})();
function styleSelection(book=univerAPI.getActiveWorkbook()){
  if(!book)return;
  const render=univer.__getInjector().get(IRenderManagerService).getRenderUnitById(book.getId());
  if(!render)return;
  const service=render.with(ISheetSelectionRenderService);
  for(const control of service.getSelectionControls())control.updateStyle({stroke:'#000000',strokeWidth:2,fill:'rgba(0,0,0,0.08)',autofillStroke:'#ffffff',rowHeaderStroke:'#808080',columnHeaderStroke:'#808080',rowHeaderFill:'rgba(0,0,0,0.12)',columnHeaderFill:'rgba(0,0,0,0.12)'});
}
function syncFormatting(){
  const sheet=univerAPI.getActiveWorkbook()?.getActiveSheet(),range=sheet?.getActiveRange();if(!range)return;
  const style=range.getCellStyleData(),toolbar=document.querySelector('#sheet-formatting');if(!toolbar)return;
  for(const [id,active] of Object.entries({bold:!!style?.bl,italic:!!style?.it,underline:!!style?.ul?.s,left:style?.ht===1,center:style?.ht===2,right:style?.ht===3,'wrap-text':style?.tb===univerAPI.Enum.WrapStrategy.WRAP}))toolbar.querySelector(`[data-command="${id}"]`)?.setAttribute('aria-pressed',String(active));
  const font=toolbar.querySelector<HTMLSelectElement>('[data-format="font-family"]')!,size=toolbar.querySelector<HTMLInputElement>('[data-format="font-size"]')!;
  if(document.activeElement!==font){const value=range.getFontFamily()??'Arial';if(!Array.from(font.options).some(option=>option.value===value))font.add(new Option(value,value));font.value=value;}
  if(document.activeElement!==size)size.value=String(range.getFontSize()??10);
  for(const [id,value] of [['font-color',style?.cl?.rgb??'#000000'],['fill-color',style?.bg?.rgb??'#ffff00']]){
    if(!/^#[a-f0-9]{6}$/i.test(value))continue;
    const input=toolbar.querySelector<HTMLInputElement>(`[data-format="${id}"]`)!;input.value=value;(input.previousElementSibling as HTMLElement).style.borderBottomColor=value;
  }
}
// Formula result mutations are not user edits. View-only commands never dirty a workbook.
univerAPI.addEvent(univerAPI.Event.CommandExecuted,event=>{
  const book=univerAPI.getActiveWorkbook(),contentMutation=isSheetContentMutation(event,book?.getId());
  if((!loading||applying)&&contentMutation&&book&&markPreservationStructureChange(book,event.id,event.params))syncTables(book);
  if(!loading&&(contentMutation||event.id==='sheet.mutation.set-range-values'))drawings?.invalidate();
  if(!loading&&contentMutation) {dirty=true;revision++;aiReviewActive=false;}
  else if(!loading&&isLiveCellMutation(event,cellEditor(),univerAPI.getActiveWorkbook()?.getId())){revision++;aiReviewActive=false;}
  stateChanged();
});
// Univer excludes Undo and Redo from CommandExecuted. Only a completed
// undo can put the originating action at the top of the redo history.
univerAPI.addEvent(univerAPI.Event.Undo,()=>{
  const book=univerAPI.getActiveWorkbook();
  if(book&&!loading&&restoreAfterStructureUndo(book,history)){syncTables(book);drawings?.invalidate();}
});
univerAPI.addEvent(univerAPI.Event.ActiveSheetChanged,()=>{drawings?.invalidate();stateChanged();});
history.undoRedoStatus$.subscribe(stateChanged);

async function command(id:string,params:Record<string,unknown>={}){
  await ready;assertAvailable();await commitCellEditing(univerAPI,workbook(),composing);
  univer.__getInjector().get(IUniverInstanceService).focusUnit(workbook().getId());
  if(drawings?.handle(id))return context();
  const result=await executeSpreadsheetCommand(univerAPI,id,params);
  if(id==='studio-table')return result;
  stateChanged();return context();
}

const bridge={
  version:1,atomicLoad:true,ready,
  // The embedding window can have a different final size from the loading surface.
  // Univer's idle resize may be delayed indefinitely on a busy WebView.
  refreshLayout(){
    const book=univerAPI.getActiveWorkbook();
    if(!book||loading||opening)return false;
    const render=univer.__getInjector().get(IRenderManagerService).getRenderUnitById(book.getId());
    if(!render||render.isDisposed())return false;
    const container=render.engine.getCanvasElement().parentElement;
    if(!container?.clientWidth||!container.clientHeight)return false;
    render.engine.resize();
    render.scene.makeDirty();
    drawings?.refresh();
    return true;
  },
  subscribe(listener:(type:string,payload:unknown)=>void){listeners.add(listener);return()=>listeners.delete(listener);},
  async load(bytes:Uint8Array,name:string,onImported?:()=>void){return openDocument(async()=>{
    bytes=new Uint8Array(bytes);
    const started=performance.now(),result=await importSpreadsheet(bytes,name);
    document.documentElement.dataset.importMs=String(Math.round(performance.now()-started));
    onImported?.();
    await replace(result.workbook);
    fileName=name.replace(/\.(xls|csv|ods|tsv)$/i,'.xlsx');
    // The host needs the save policy only. Keep codec diagnostics out of state,
    // recovery, and the worksheet so they can never turn into a UI banner.
    requiresCopy=hasSpreadsheetPreservation(result.workbook)||result.warnings.length>0;
    sourceBytes=/\.xlsx$/i.test(name)?bytes.slice():undefined;
  });},
  async newDocument(){return openDocument(async()=>{await replace(blank());fileName='통합 문서1.xlsx';requiresCopy=false;sourceBytes=undefined;document.documentElement.dataset.importMs='0';});},
  async export({recovery=false}:{recovery?:boolean}={}){
    await ready;
    if(recovery){
      // Background recovery must never commit the live editor: Univer treats
      // endEditingAsync(true) as Enter and moves the selection to the next row.
      if(opening||loading||applying||composing)return null;
      const book=workbook();
      if(book.isCellEditing())return null;
      await univerAPI.getFormula().onCalculationResultApplied(15000);
      // Editing or document replacement may have started while calculating.
      if(opening||loading||applying||composing||univerAPI.getActiveWorkbook()?.getId()!==book.getId()||book.isCellEditing())return null;
    }else{
      assertAvailable();
      if(applying)throw new Error('AI 변경안을 적용 중입니다. 잠시 후 저장하세요.');
      await settle();
    }
    const current=revision;
    let bytes:Uint8Array;
    try{
      bytes=sourceBytes&&!dirty?sourceBytes.slice():await exportSpreadsheet(structuredClone(workbook().save()));
    }catch(error){
      if(error instanceof SpreadsheetPreservationError)throw new Error('저장하지 못했습니다. 원본은 그대로입니다.');
      throw error;
    }
    if(!recovery)exported={bytes:bytes.slice(),revision:current};
    return {bytes,revision:current,name:fileName};
  },
  notifySaved(savedRevision:number,name?:string){if(savedRevision!==revision||composing||pendingCellEdit())return false;dirty=false;if(name)fileName=name;if(exported?.revision===revision)sourceBytes=exported.bytes.slice();stateChanged();return true;},
  command,
  async setZoom(ratio:number){await ready;assertAvailable();if(!Number.isFinite(ratio))throw new Error('확대 비율이 올바르지 않습니다.');workbook().getActiveSheet().zoom(Math.max(.25,Math.min(4,ratio)));stateChanged();return context();},
  async printHtml(options:SpreadsheetPrintOptions={}){await ready;assertAvailable();await settle();const sheet=workbook().getActiveSheet();return spreadsheetPrintHtml(workbook().save(),{...options,activeSheetId:sheet.getSheetId(),selection:sheet.getActiveRange()?.getRange()});},
  async snapshot(){await ready;assertAvailable();await settle();return structuredClone(workbook().save());},
  async capture(){await ready;assertAvailable();await settle();return {workbook:structuredClone(workbook().save()),state:context()};},
  async setAiReviewActive(active:boolean){await ready;aiReviewActive=active;},
  async focusAiChange(call:ToolCall,expectedRevision:number){
    await ready;assertAvailable();
    if(applying)throw new Error('다른 변경안을 적용 중입니다.');
    if(composing||workbook().isCellEditing())throw new Error('셀 입력을 완료한 뒤 변경 위치를 확인하세요.');
    if(revision!==expectedRevision)throw new Error('제안 이후 시트가 바뀌었습니다. 변경안을 다시 만들어 주세요.');
    focusSpreadsheetAiChange(workbook(),call);
    stateChanged();
  },
  async applyTools(calls:ToolCall[],expectedRevision:number){
    await ready;assertAvailable();if(applying)throw new Error('다른 변경안을 적용 중입니다.');await settle();
    if(revision!==expectedRevision)throw new Error('제안 이후 시트가 바뀌었습니다. 변경안을 다시 만들어 주세요.');
    applying=true;loading=true;const previousDirty=dirty;let committed=false;
    const shell=document.querySelector<HTMLElement>('#sheet-shell')!;shell.inert=true;
    try{
      univer.__getInjector().get(IUniverInstanceService).focusUnit(workbook().getId());
      const changes=applySpreadsheetTools(workbook(),history,calls);
      committed=true;dirty=true;revision++;aiReviewActive=false;
      await univerAPI.getFormula().onCalculationResultApplied(15000);
      return {state:context(),changes};
    }catch(error){if(!committed)syncTables(workbook());dirty=committed||previousDirty;revision++;aiReviewActive=false;throw error;}
    finally{loading=false;applying=false;shell.inert=false;drawings?.invalidate();stateChanged();}
  },
  context,
};
async function openDocument(open:()=>Promise<void>){
  await ready;assertAvailable();if(applying)throw new Error('AI 변경안을 적용 중입니다. 잠시 후 문서를 여세요.');
  const started=performance.now(),shell=document.querySelector<HTMLElement>('#sheet-shell')!;
  opening=true;shell.inert=true;
  try{
    // Count a committed live cell edit before suppressing replacement mutations.
    const active=univerAPI.getActiveWorkbook();if(active)await commitCellEditing(univerAPI,active,composing);
    loading=true;await open();dirty=false;revision++;aiReviewActive=false;exported=undefined;return context();
  }
  finally{opening=false;loading=false;shell.inert=false;drawings?.invalidate();document.documentElement.dataset.loadMs=String(Math.round(performance.now()-started));stateChanged();}
}
Object.assign(window,{officerSheets:bridge});
ready.catch(fail);
const formatting=document.querySelector<HTMLElement>('#sheet-formatting')!;
renderFormattingToolbar(formatting);
formatting.addEventListener('mousedown',event=>{if((event.target as Element).closest('button'))event.preventDefault();});
formatting.addEventListener('click',event=>{const id=(event.target as Element).closest<HTMLElement>('[data-command]')?.dataset.command;if(id)void command(id).catch(fail);});
formatting.addEventListener('change',event=>{const target=event.target as HTMLInputElement,id=target.dataset.format;if(id)void command(id,{value:target.value}).catch(fail);});
formatting.addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.target as HTMLElement).matches('input[data-format]')){event.preventDefault();const target=event.target as HTMLInputElement;void command(target.dataset.format!,{value:target.value}).catch(fail);}});
document.addEventListener('keydown',event=>{
  if((event.target as Element)?.closest?.('.od-dialog'))return;
  forwardSpreadsheetShortcut(event,action=>emit('shortcut',action),composing,aiReviewActive);
},true);
document.addEventListener('click',event=>{if((event.target as Element).closest('a[href]')){event.preventDefault();event.stopImmediatePropagation();}},true);
document.addEventListener('drop',event=>{if(event.dataTransfer?.files.length){event.preventDefault();event.stopImmediatePropagation();emit('error','스프레드시트 파일은 파일 > 열기로 여세요.');}},true);

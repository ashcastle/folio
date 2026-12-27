import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { Univer,LocaleType,IUniverInstanceService,IUndoRedoService,UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverDocsPlugin } from '@univerjs/docs';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import { replaceWorkbookAtomically,waitForFormulaBar,waitForSheetRenderer } from './workbook-lifecycle';

let univer:Univer,api:FUniver,instances:IUniverInstanceService,history:IUndoRedoService;
const data=(id='candidate')=>({id,name:'검증',sheetOrder:['sheet'],sheets:{sheet:{id:'sheet',name:'시트1',rowCount:30,columnCount:10,cellData:{}}}});
beforeEach(()=>{
  univer=new Univer({locale:LocaleType.KO_KR,locales:{[LocaleType.KO_KR]:coreLocale}});
  for(const plugin of [UniverRenderEnginePlugin,UniverFormulaEnginePlugin,UniverDocsPlugin,UniverSheetsPlugin,UniverSheetsFormulaPlugin])univer.registerPlugin(plugin);
  api=FUniver.newAPI(univer);instances=univer.__getInjector().get(IUniverInstanceService);history=univer.__getInjector().get(IUndoRedoService);
});
afterEach(()=>{univer.dispose();vi.restoreAllMocks();vi.useRealTimers();});

describe('formula bar readiness',()=>{
  it('observes a late mount without polling or waiting for a paint',async()=>{
    const root=document.createElement('div');
    const pending=waitForFormulaBar(root);
    root.innerHTML='<div data-u-comp="defined-name"><input></div>';
    expect(await pending).toBe(true);
    expect(await waitForFormulaBar(root)).toBe(true);
  });
  it('allows opening a workbook without the optional formula bar',async()=>{
    expect(await waitForFormulaBar(document.createElement('div'),1)).toBe(false);
  });
});

describe('atomic spreadsheet workbook replacement',()=>{
  it('retains the previous model, active selection and undo history when preparing a candidate fails',async()=>{
    const old=api.createWorkbook(data('original')),sheet=old.getActiveSheet();
    sheet.getRange('A1').setValue('저장하지 않은 내용');sheet.setActiveRange(sheet.getRange('C5'));
    const before=old.save(),undo=history.getUndoRedoStatus(old.getId());
    await expect(replaceWorkbookAtomically(api,instances,history,data(),async candidate=>{
      expect(api.getActiveWorkbook()!.getId()).toBe('original');
      candidate.getActiveSheet().getRange('A1').setValue('새 문서');
      expect(api.getWorkbook('original')).not.toBeNull();
      throw new Error('계산 실패');
    })).rejects.toThrow('계산 실패');
    expect(api.getActiveWorkbook()!.getId()).toBe('original');
    expect(api.getWorkbook('candidate')).toBeNull();
    expect(old.save()).toEqual(before);
    expect(old.getActiveSheet().getActiveRange()!.getA1Notation()).toBe('C5');
    expect(history.getUndoRedoStatus(old.getId())).toEqual(undo);
    old.undo();expect(sheet.getRange('A1').getValue()).toBeNull();
  });
  it('does not dispose the previous workbook until the candidate calculation has applied',async()=>{
    const old=api.createWorkbook(data('original'));
    old.getActiveSheet().getRange('A1').setValue('이전');
    const pending=api.getFormula().onCalculationResultApplied(5000);
    const candidate=await replaceWorkbookAtomically(api,instances,history,{...data(),sheets:{sheet:{...data().sheets.sheet,cellData:{0:{0:{v:7},1:{v:4},2:{f:'=A1*B1'}}}}}},async next=>{
      await pending;
      expect(next.getActiveSheet().getRange('C1').getRawValue()).toBe(28);
      expect(api.getActiveWorkbook()!.getId()).toBe('original');
      expect(api.getWorkbook('original')!.getActiveSheet().getRange('A1').getValue()).toBe('이전');
    });
    expect(api.getActiveWorkbook()!.getId()).toBe(candidate.getId());
    expect(api.getWorkbook('original')).toBeNull();
    expect(history.getUndoRedoStatus(candidate.getId()).undos).toBe(0);
    expect(instances.getAllUnitsForType(UniverInstanceType.UNIVER_SHEET)).toHaveLength(1);
  });
  it('remaps a duplicate workbook ID instead of aliasing or deleting the live workbook',async()=>{
    const old=api.createWorkbook(data('shared'));
    old.getActiveSheet().getRange('B2').setValue('기존');
    const next=await replaceWorkbookAtomically(api,instances,history,data('shared'),async candidate=>{
      expect(candidate.getId()).not.toBe('shared');
      expect(old.getActiveSheet().getRange('B2').getValue()).toBe('기존');
    });
    expect(api.getWorkbook('shared')).toBeNull();expect(api.getActiveWorkbook()!.getId()).toBe(next.getId());
  });
  it('cleans a partially registered candidate if a plugin throws during creation',async()=>{
    api.createWorkbook(data('original'));const create=api.createWorkbook.bind(api);
    vi.spyOn(api,'createWorkbook').mockImplementation((...args)=>{create(...args);throw new Error('plugin failed');});
    await expect(replaceWorkbookAtomically(api,instances,history,data(),async()=>{})).rejects.toThrow('plugin failed');
    expect(api.getActiveWorkbook()!.getId()).toBe('original');expect(api.getWorkbook('candidate')).toBeNull();
    expect(instances.getAllUnitsForType(UniverInstanceType.UNIVER_SHEET)).toHaveLength(1);
  });
  it('creates the first requested workbook without an intermediate blank document',async()=>{
    expect(api.getActiveWorkbook()).toBeNull();
    const created=vi.spyOn(api,'createWorkbook');
    const next=await replaceWorkbookAtomically(api,instances,history,data(),async candidate=>{expect(api.getActiveWorkbook()!.getId()).toBe(candidate.getId());});
    expect(created).toHaveBeenCalledTimes(1);expect(next.getId()).toBe('candidate');
  });
  it('leaves an initially empty engine reusable after a failed first load',async()=>{
    await expect(replaceWorkbookAtomically(api,instances,history,data(),async()=>{throw new Error('invalid render');})).rejects.toThrow('invalid render');
    expect(api.getActiveWorkbook()).toBeNull();
    await replaceWorkbookAtomically(api,instances,history,data(),async()=>{});
    expect(api.getActiveWorkbook()!.getId()).toBe('candidate');
  });
});

describe('hidden iframe render readiness',()=>{
  it('resolves from renderer readiness without requesting an animation frame',async()=>{
    vi.useFakeTimers();const frame=vi.spyOn(window,'requestAnimationFrame');let ready=false;
    const pending=waitForSheetRenderer(()=>ready);
    setTimeout(()=>{ready=true;},20);await vi.advanceTimersByTimeAsync(30);await pending;
    expect(frame).not.toHaveBeenCalled();
  });
  it('bounds a missing renderer and reports a recoverable error',async()=>{
    vi.useFakeTimers();const pending=waitForSheetRenderer(()=>false,30);
    const rejected=expect(pending).rejects.toThrow('기존 문서는 유지됩니다');
    await vi.advanceTimersByTimeAsync(40);await rejected;
  });
});

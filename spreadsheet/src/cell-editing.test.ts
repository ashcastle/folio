import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandType, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, DocumentDataModel, ICommandService, IUniverInstanceService, LocaleService, LocaleType, Univer } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverRenderEnginePlugin } from '@univerjs/engine-render';
import { IFunctionService, LexerTreeBuilder, UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverDocsPlugin } from '@univerjs/docs';
import { SheetInterceptorService, SheetsSelectionsService, UniverSheetsPlugin } from '@univerjs/sheets';
import { EditingRenderController, IEditorBridgeService, SetCellEditVisibleOperation } from '@univerjs/sheets-ui';
import '@univerjs/sheets/facade';
import coreLocale from '@univerjs/preset-sheets-core/locales/ko-KR';
import { commitCellEditing, hasPendingCellEdit, isLiveCellMutation, isSheetContentMutation } from './cell-editing';
import { executeSpreadsheetCommand } from './commands';

let univer: Univer, api: FUniver;
beforeEach(() => {
  univer = new Univer({ locale: LocaleType.KO_KR, locales: { [LocaleType.KO_KR]: coreLocale } });
  for (const plugin of [UniverRenderEnginePlugin, UniverFormulaEnginePlugin, UniverDocsPlugin, UniverSheetsPlugin]) univer.registerPlugin(plugin);
  api = FUniver.newAPI(univer);
  api.createWorkbook({ id: 'edit-test', name: '입력', sheetOrder: ['one'], sheets: { one: { id: 'one', name: '시트1', rowCount: 20, columnCount: 10, cellData: {} } } });
  univer.__getInjector().get(IUniverInstanceService).focusUnit('edit-test');
});
afterEach(() => { univer.dispose(); vi.restoreAllMocks(); });

describe('cell editing without synthetic Enter', () => {
  it('counts user cell edits, styles and undo mutations but excludes calculation results and other workbooks',()=>{
    const change={id:'sheet.mutation.set-range-values',type:CommandType.MUTATION,params:{unitId:'edit-test'}};
    expect(isSheetContentMutation(change,'edit-test')).toBe(true);
    expect(isSheetContentMutation({...change,options:{onlyLocal:true}},'edit-test')).toBe(true);
    expect(isSheetContentMutation({...change,options:{fromFormula:true,applyFormulaCalculationResult:true}},'edit-test')).toBe(false);
    expect(isSheetContentMutation({...change,id:'sheet.mutation.set-worksheet-row-height'},'edit-test')).toBe(true);
    expect(isSheetContentMutation({...change,id:'sheet.mutation.remove-rows'},'edit-test')).toBe(true);
    expect(isSheetContentMutation({...change,type:CommandType.OPERATION},'edit-test')).toBe(false);
    expect(isSheetContentMutation(change,'previous-workbook')).toBe(false);
    expect(isSheetContentMutation(change,undefined)).toBe(false);
    expect(isSheetContentMutation({...change,id:'formula.mutation.set-formula-calculation-result'},'edit-test')).toBe(false);
  });
  it('uses the real close operation and edit submission, keeping formatting on the edited cell', async () => {
    const book = api.getActiveWorkbook()!, sheet = book.getActiveSheet(), injector = univer.__getInjector();
    sheet.setActiveRange(sheet.getRange('B2'));
    const model = new DocumentDataModel({ id: DOCS_NORMAL_EDITOR_UNIT_ID_KEY, body: { dataStream: '한글 입력\r\n' } });
    let visible = true;
    const editState = { unitId: book.getId(), sheetId: sheet.getSheetId(), row: 1, column: 1, documentLayoutObject: { documentModel: model } };
    let submitted: Promise<void> | undefined;
    const editor = {
      isVisible: () => ({ visible }), getEditorDirty: () => true, getEditCellState: () => editState,
      changeVisible: (params: { visible: boolean }) => { visible = params.visible; submitted = controller._handleEditorInvisible(params); submitted!.catch(() => {}); },
    };
    // Keep Univer's actual submission/validation and visibility handler. Only
    // canvas cleanup and the editor service are substituted in this headless test.
    const instances = injector.get(IUniverInstanceService);
    const controller = Object.assign(Object.create(EditingRenderController.prototype), {
      _editingUnit: book.getId(), _selectionManagerService: injector.get(SheetsSelectionsService),
      _editorBridgeService: editor,
      _univerInstanceService: { getUnit: (id: string) => id === DOCS_NORMAL_EDITOR_UNIT_ID_KEY ? model : instances.getUnit(id) },
      _commandService: injector.get(ICommandService),
      _sheetInterceptorService: injector.get(SheetInterceptorService),
      _lexerTreeBuilder: injector.get(LexerTreeBuilder),
      _functionService: injector.get(IFunctionService),
      _localService: injector.get(LocaleService),
      _exitInput: vi.fn(), _moveSelection: vi.fn(),
    });
    injector.add([IEditorBridgeService, { useValue: editor as unknown as IEditorBridgeService }]);
    injector.get(ICommandService).registerCommand(SetCellEditVisibleOperation);
    const dispatch = vi.spyOn(api, 'executeCommand');
    await commitCellEditing(api, { getId: () => book.getId(), isCellEditing: () => visible }, false);
    await submitted;
    await executeSpreadsheetCommand(api, 'center');
    expect(dispatch).toHaveBeenCalledWith(SetCellEditVisibleOperation.id, expect.not.objectContaining({ keycode: expect.anything() }));
    expect(controller._moveSelection).not.toHaveBeenCalled();
    expect(sheet.getActiveRange()!.getA1Notation()).toBe('B2');
    expect(sheet.getRange('B2').getValue()).toBe('한글 입력');
    expect(sheet.getRange('B2').getCellStyleData()?.ht).toBe(2);
    expect(sheet.getRange('B3').getCellStyleData()?.ht).not.toBe(2);
  });

  it('refuses a commit during Korean composition and does nothing when already closed', async () => {
    const dispatch = vi.spyOn(api, 'executeCommand');
    const book = { getId: () => 'edit-test', isCellEditing: () => true };
    await expect(commitCellEditing(api, book, true)).rejects.toThrow('한글 입력을 완료');
    expect(dispatch).not.toHaveBeenCalled();
    await commitCellEditing(api, { ...book, isCellEditing: () => false }, false);
    expect(dispatch).not.toHaveBeenCalled();
    dispatch.mockResolvedValue(false);
    await expect(commitCellEditing(api, book, false)).rejects.toThrow('셀 입력을 완료하지');
  });

  it('tracks actual live text mutations, excluding inspection, unrelated editors, and canceled input', () => {
    let visible = true, changed = false;
    const editor = { isVisible: () => ({ visible }), getEditorDirty: () => changed, getEditCellState: () => ({ unitId: 'edit-test' }) };
    const mutation = { id: 'doc.mutation.rich-text-editing', type: CommandType.MUTATION, params: { unitId: DOCS_NORMAL_EDITOR_UNIT_ID_KEY } };
    expect(hasPendingCellEdit(editor as never, 'edit-test')).toBe(false);
    expect(isLiveCellMutation({ ...mutation, id: 'doc.operation.set-text-selections', type: CommandType.OPERATION }, editor as never, 'edit-test')).toBe(false);
    expect(isLiveCellMutation(mutation, editor as never, 'edit-test')).toBe(true);
    changed = true;
    expect(hasPendingCellEdit(editor as never, 'edit-test')).toBe(true);
    expect(isLiveCellMutation({ ...mutation, params: { unitId: 'search-dialog' } }, editor as never, 'edit-test')).toBe(false);
    expect(isLiveCellMutation(mutation, editor as never, 'other-book')).toBe(false);
    visible = false;
    expect(hasPendingCellEdit(editor as never, 'edit-test')).toBe(false);
    expect(isLiveCellMutation(mutation, editor as never, 'edit-test')).toBe(false);
  });
});

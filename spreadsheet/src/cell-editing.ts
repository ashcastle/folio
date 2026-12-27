import { CommandType, SHEET_EDITOR_UNITS, type IExecutionOptions } from '@univerjs/core';
import type { FUniver } from '@univerjs/core/facade';
import { RichTextEditingMutation } from '@univerjs/docs';
import { DeviceInputEventType } from '@univerjs/engine-render';
import { SetCellEditVisibleOperation, type IEditorBridgeService } from '@univerjs/sheets-ui';

type CellEditor = Pick<IEditorBridgeService, 'isVisible' | 'getEditorDirty' | 'getEditCellState'>;
type EditingWorkbook = { getId(): string; isCellEditing(): boolean };

/** Formula results reuse the cell mutation but are derived values, not edits. */
export function isSheetContentMutation(event:{id:string;type:CommandType;params?:unknown;options?:IExecutionOptions},workbookId:string|undefined):boolean{
  if(!workbookId||event.type!==CommandType.MUTATION||!event.id.startsWith('sheet.mutation.'))return false;
  if((event.params as {unitId?:string}|undefined)?.unitId!==workbookId)return false;
  return !(event.id==='sheet.mutation.set-range-values'&&event.options?.applyFormulaCalculationResult===true);
}

export function hasPendingCellEdit(editor: CellEditor | undefined, workbookId: string | undefined): boolean {
  return !!editor && !!workbookId && editor.isVisible().visible && editor.getEditorDirty()
    && editor.getEditCellState()?.unitId === workbookId;
}

/** Live cell and formula-bar edits use doc mutations until the cell is committed. */
export function isLiveCellMutation(event: { id: string; type: CommandType; params?: unknown }, editor: CellEditor | undefined, workbookId: string | undefined): boolean {
  if (!editor || !workbookId || !editor.isVisible().visible || editor.getEditCellState()?.unitId !== workbookId) return false;
  const unitId = (event.params as { unitId?: string } | undefined)?.unitId;
  return event.type === CommandType.MUTATION && event.id === RichTextEditingMutation.id
    && typeof unitId === 'string' && SHEET_EDITOR_UNITS.includes(unitId);
}

export async function commitCellEditing(api: Pick<FUniver, 'executeCommand'>, book: EditingWorkbook, composing: boolean): Promise<void> {
  if (composing) throw new Error('한글 입력을 완료한 뒤 다시 시도하세요.');
  if (!book.isCellEditing()) return;
  // endEditingAsync(true) synthesizes Enter. The engine's own toolbar closes
  // through this operation without a keycode, committing without moving cells.
  const committed = await api.executeCommand(SetCellEditVisibleOperation.id, {
    visible: false, eventType: DeviceInputEventType.PointerDown, unitId: book.getId(),
  });
  if (!committed) throw new Error('셀 입력을 완료하지 못했습니다. 다시 시도하세요.');
  // Match the facade's edit-completion turn before reading selection or values.
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

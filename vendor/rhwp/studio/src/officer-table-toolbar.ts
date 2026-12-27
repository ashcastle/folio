import type { CommandServices, CommandDef } from './command/types';
import type { CommandDispatcher } from './command/dispatcher';
import { showToast } from './ui/toast';

function currentTable(services: CommandServices) {
  const input = services.getInputHandler();
  if (!input) return null;
  const selected = input.getSelectedTableRef();
  if (selected) return selected;
  const pos = input.getCursorPosition();
  if (!input.isInTable() || (pos.cellPath?.length ?? 0) > 1 || pos.parentParaIndex === undefined || pos.controlIndex === undefined) return null;
  return { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex };
}

export const officerTableCommands: CommandDef[] = [
  ...(['row', 'column', 'table'] as const).map(axis => ({
    id: `officer:select-${axis}`,
    label: { row: '행 선택', column: '열 선택', table: '표 전체 선택' }[axis],
    canExecute: (ctx: ReturnType<CommandServices['getContext']>) => ctx.inTable && ctx.isEditable && !ctx.isFormMode,
    execute: (services: CommandServices) => { services.getInputHandler()?.selectTableCells(axis); },
  })),
  {
    id: 'officer:table-inline', label: '글자처럼 취급',
    canExecute: ctx => (ctx.inTable || ctx.inTableObjectSelection) && ctx.isEditable && !ctx.isFormMode,
    execute(services, params) {
      const input = services.getInputHandler(), ref = currentTable(services);
      if (!input || !ref) throw new Error('중첩 표의 배치는 바깥 표 속성에서 조절하세요.');
      const value = typeof params?.value === 'boolean' ? params.value : !services.wasm.getTableProperties(ref.sec, ref.ppi, ref.ci).treatAsChar;
      input.executeOperation({ kind: 'snapshot', operationType: 'tableInline', operation: wasm => {
        const result = wasm.setTableProperties(ref.sec, ref.ppi, ref.ci, { treatAsChar: value });
        if (!result.ok) throw new Error('표 배치를 변경하지 못했습니다.');
        return input.getCursorPosition();
      } });
    },
  },
];

/** A compact contextual strip; all mutations use the existing undoable dispatcher. */
export function installOfficerTableToolbar(after: HTMLElement, services: CommandServices, dispatcher: CommandDispatcher) {
  const english = document.documentElement.lang === 'en';
  const bar = document.createElement('div');
  bar.id = 'officer-table-toolbar'; bar.hidden = true;
  bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', english ? 'Edit table' : '표 편집');
  const status = document.createElement('span'); status.className = 'officer-table-status'; bar.append(status);
  const groups = [
    [['officer:select-row','행 선택','Select row'],['officer:select-column','열 선택','Select column'],['officer:select-table','전체 선택','Select table'],['table:delete','표 삭제','Delete table']],
    [['table:insert-row-above','위에 행','Insert row above'],['table:insert-row-below','아래에 행','Insert row below'],['table:delete-row','행 삭제','Delete row']],
    [['table:insert-col-left','왼쪽 열','Insert column left'],['table:insert-col-right','오른쪽 열','Insert column right'],['table:delete-col','열 삭제','Delete column']],
    [['table:cell-merge','셀 병합','Merge cells'],['table:cell-split','셀 나누기','Split cells'],['table:border-each','테두리·배경','Borders and fill'],['table:cell-props','표/셀 속성','Table and cell properties']],
  ];
  const buttons: HTMLButtonElement[] = [];
  const run = (id: string, params?: Record<string, unknown>) => {
    const result = dispatcher.dispatchWithResult(id, params);
    if (!result.ok) showToast({ message: result.message ?? (english ? 'Unavailable for the current selection.' : '현재 선택에서는 사용할 수 없습니다.'), durationMs: 4000 });
    update();
  };
  for (const group of groups) {
    const container = document.createElement('span'); container.className = 'officer-table-group';
    for (const [id, ko, en] of group) {
      const label = english ? en : ko;
      const button = document.createElement('button'); button.type = 'button'; button.dataset.tableCommand = id;
      button.textContent = label; button.title = label; button.setAttribute('aria-label', label);
      // Keep canvas text/cell selection when operating with the mouse.
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => run(id));
      buttons.push(button); container.append(button);
    }
    bar.append(container);
  }
  const label = document.createElement('label'), inline = document.createElement('input');
  inline.type = 'checkbox'; inline.id = 'officer-table-inline'; label.append(inline, english ? 'In line with text' : '글자처럼 취급'); bar.append(label);
  inline.addEventListener('change', () => run('officer:table-inline', { value: inline.checked }));
  after.after(bar);
  function update() {
    const ctx = services.getContext();
    bar.hidden = !ctx.hasDocument || !(ctx.inTable || ctx.inCellSelectionMode || ctx.inTableObjectSelection);
    if (bar.hidden) return;
    for (const button of buttons) button.disabled = !dispatcher.isEnabled(button.dataset.tableCommand!);
    const ref = currentTable(services);
    inline.disabled = !ref || !dispatcher.isEnabled('officer:table-inline');
    status.textContent = english ? 'Table' : '표';
    if (ref) {
      try {
        const dims = services.wasm.getTableDimensions(ref.sec, ref.ppi, ref.ci);
        status.textContent = english ? `Table ${dims.rowCount} × ${dims.colCount}` : `표 ${dims.rowCount}행 × ${dims.colCount}열`;
        inline.checked = services.wasm.getTableProperties(ref.sec, ref.ppi, ref.ci).treatAsChar;
      } catch { inline.disabled = true; }
    }
  }
  let queued = false;
  const refresh = () => { if (queued) return; queued = true; queueMicrotask(() => { queued = false; update(); }); };
  const off = ['command-state-changed','cursor-format-changed','document-changed','document-swapped','table-object-selection-changed'].map(event => services.eventBus.on(event, refresh));
  update();
  return () => { off.forEach(unsubscribe => unsubscribe()); bar.remove(); };
}

import { DOCS_FORMULA_BAR_EDITOR_UNIT_ID_KEY as formula, DOCS_NORMAL_EDITOR_UNIT_ID_KEY as cell, IUniverInstanceService } from '@univerjs/core';
import { IEditorService } from '@univerjs/docs-ui';
import { IRenderManagerService } from '@univerjs/engine-render';

// A physical keyboard can start the first syllable before Univer has handed
// focus from its formula controller to the in-cell controller. Exercise the
// real controller and DOM focus events. A final focus check alone would miss
// the blur -> focus pair that cancels an in-progress Android composition.
export async function checkSpreadsheetComposition(univer, { bridge, api, wait }) {
  await bridge.newDocument();
  const book = api.getActiveWorkbook(), sheet = book.getActiveSheet();
  sheet.setActiveRange(sheet.getRange('B3'));
  if (!book.startEditing()) throw Error('Cannot start IME regression edit');
  await wait(80);
  const editors = univer.__getInjector().get(IEditorService);
  const input = document.getElementById('__editor_' + cell);
  if (!input || !editors.getEditor(formula) || !editors.getEditor(cell)) throw Error('Missing spreadsheet IME surface');
  editors.focus(formula);
  if (editors.getFocusId() !== formula) throw Error('Formula editor did not get focus');
  // Android may focus the tapped canvas again after the touches and their
  // compatibility mouse events have finished. Both editors share a canvas id.
  const injector = univer.__getInjector();
  const renders = injector.get(IRenderManagerService);
  const instances = injector.get(IUniverInstanceService);
  for (const id of [formula, cell, formula]) {
    editors.focus(id);
    await wait(80);
    instances.focusUnit(book.getId());
    renders.getRenderUnitById(id).engine.getCanvasElement().focus({ preventScroll: true });
    // Check the layout service's queued handoff before a later repaint
    // can hide a temporary trip to the wrong editable.
    await Promise.resolve();
    if (document.activeElement !== document.getElementById('__editor_' + id)) {
      throw Error('Late canvas focus for ' + id + ' went to ' + document.activeElement?.id);
    }
    await wait(32);
    if (document.activeElement !== document.getElementById('__editor_' + id)) {
      throw Error('Lost ' + id + ' after repaint to ' + document.activeElement?.id);
    }
  }
  input.focus({ preventScroll: true });
  let lost = 0;
  const blur = () => { lost++; };
  const compose = (type, data) => input.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
  input.addEventListener('blur', blur);
  try {
    compose('compositionstart', '');
    editors.focus(cell);
    if (lost || document.activeElement !== input || editors.getFocusId() !== cell) {
      throw Error('Formula handoff interrupted the first syllable (' + lost + ' blurs)');
    }
  } finally {
    input.removeEventListener('blur', blur);
    compose('compositionend', '');
    await book.endEditingAsync(false);
  }
  await wait(60);
  if (book.isCellEditing()) throw Error('Editor could not exit after composition');
  return { lostFocusDuringComposition: lost, canvasFocus: true, exitEditing: true };
}

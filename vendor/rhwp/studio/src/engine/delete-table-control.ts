import type { CellPathEntry, DocumentPosition } from '../core/types';
import type { WasmBridge } from '../core/wasm-bridge';

/** The last path entry addresses a cell IN the selected table, not its owner. */
export function deleteTableControlAt(
  wasm: WasmBridge,
  ref: { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] },
  current: DocumentPosition,
): DocumentPosition {
  const path = ref.cellPath ?? [];
  if (path.length > 1) {
    const owner = path.slice(0, -1).map(entry => ({ ...entry }));
    const parent = owner[owner.length - 1];
    const result = wasm.deleteCellTableControlByPath(ref.sec, ref.ppi, owner, path[path.length - 1].controlIndex);
    if (!result.ok) throw new Error('안쪽 표를 삭제하지 못했습니다.');
    return {
      sectionIndex: ref.sec, parentParaIndex: ref.ppi, paragraphIndex: parent.cellParaIndex,
      controlIndex: owner[0].controlIndex, cellIndex: parent.cellIndex,
      cellParaIndex: parent.cellParaIndex, cellPath: owner, charOffset: 0,
      isTextBox: current.isTextBox && owner.length === 1 ? true : undefined,
    };
  }
  if (!wasm.deleteTableControl(ref.sec, ref.ppi, ref.ci).ok) throw new Error('표를 삭제하지 못했습니다.');
  return { sectionIndex: ref.sec, paragraphIndex: ref.ppi, charOffset: 0 };
}

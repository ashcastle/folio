import type { JSONContent } from '@tiptap/core';
export const nodeText = (node: JSONContent): string => node.text ?? (node.content ?? []).map(nodeText).join(node.type === 'paragraph' ? '' : ' ');
// Expand cell spans into logical columns, including cells inherited from earlier rows.
export function tableGrid(table: JSONContent) {
  const grid: (JSONContent | undefined)[][] = [];
  for (const [r, row] of (table.content ?? []).entries()) {
    grid[r] ??= [];
    let col = 0;
    for (const cell of row.content ?? []) {
      while (grid[r][col]) col++;
      const width = Number(cell.attrs?.colspan || 1), height = Number(cell.attrs?.rowspan || 1);
      for (let dy = 0; dy < height; dy++) {
        grid[r + dy] ??= [];
        for (let dx = 0; dx < width; dx++) grid[r + dy][col + dx] = cell;
      }
      col += width;
    }
  }
  return grid;
}

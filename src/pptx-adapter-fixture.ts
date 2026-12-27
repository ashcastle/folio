import { readFileSync } from 'node:fs';

// Follow the same entry as PptxEditor. Incremental builds may still contain
// obsolete chunks, which must never satisfy the current editor's checks.
export function activePptxAdapterSource() {
  const root = 'node_modules/@officer/pptx-editor/';
  const entry = readFileSync(root + 'index.js', 'utf8');
  const chunks = [...entry.matchAll(/import\s*\{[^}]*\bmountEditor\b[^}]*\}\s*from\s*["']\.\/(src-[\w-]+\.js)["']/g)];
  if (chunks.length !== 1) throw new Error('Expected a single mountEditor import in the generated PPTX entry');
  return readFileSync(root + chunks[0][1], 'utf8');
}

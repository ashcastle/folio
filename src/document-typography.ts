/** Defaults for newly authored content, matching the editor and print CSS.
 * Imported DOCX paragraphs receive their own resolved OOXML spacing instead. */
export function paragraphDefaults(level = 0) {
  const heading = Math.max(0, Math.min(6, level));
  return {
    fontSize: [11, 24, 18, 14, 12, 11, 11][heading],
    spacingBefore: [0, 0, 12, 10, 8, 6, 6][heading],
    spacingAfter: [6, 12, 8, 6, 6, 6, 6][heading],
    lineHeight: heading === 1 ? '1.25' : '1.2',
  };
}

export interface PdfTextFragment { str: string; hasEOL?: boolean }
export interface PdfTextMatch { segments: { item: number; from: number; to: number }[] }
const graphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' });

/** Keep original UTF-16 offsets while matching composed Hangul, ligatures and
 * phrases across text runs/line breaks. These offsets address PDF.js textDivs. */
function normalized(value: string) {
  let text = ''; const starts: number[] = [], ends: number[] = [];
  for (const { segment, index } of graphemes.segment(value)) {
    for (const character of segment.normalize('NFKC').toLowerCase()) {
      if (character === '\u00ad' || character === '\u200b') continue;
      const next = /\s/u.test(character) ? ' ' : character;
      if (next === ' ' && text.endsWith(' ')) { ends[ends.length - 1] = index + segment.length; continue; }
      text += next;
      for (let offset = 0; offset < next.length; offset++) { starts.push(index); ends.push(index + segment.length); }
    }
  }
  return { text, starts, ends };
}

export function pdfSearchQuery(value: string): string { return normalized(value).text.trim(); }

export function findPdfText(items: readonly PdfTextFragment[], query: string, limit = 10_001): PdfTextMatch[] {
  const needle = pdfSearchQuery(query); if (!needle || limit < 1) return [];
  const ranges: { from: number; to: number }[] = []; let source = '';
  for (const item of items) { const from = source.length; source += item.str; ranges.push({ from, to: source.length }); if (item.hasEOL) source += '\n'; }
  const haystack = normalized(source), matches: PdfTextMatch[] = [];
  let offset = 0;
  while (matches.length < limit) {
    const found = haystack.text.indexOf(needle, offset); if (found < 0) break;
    const start = haystack.starts[found], end = haystack.ends[found + needle.length - 1];
    let lo = 0, hi = ranges.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (ranges[mid].to <= start) lo = mid + 1; else hi = mid; }
    const segments: PdfTextMatch['segments'] = [];
    for (let item = lo; item < ranges.length && ranges[item].from < end; item++) {
      const range = ranges[item], from = Math.max(start, range.from) - range.from, to = Math.min(end, range.to) - range.from;
      if (to > from) segments.push({ item, from, to });
    }
    if (segments.length) matches.push({ segments });
    offset = found + needle.length;
  }
  return matches;
}

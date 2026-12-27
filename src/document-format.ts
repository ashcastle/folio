export type DocumentFormat = 'docx' | 'hwp' | 'hwpx' | 'xlsx' | 'xls' | 'csv' | 'ods' | 'tsv' | 'pdf' | 'pptx' | 'md';
export type ImportFormat = 'txt' | 'html' | 'htm' | 'doc' | 'rtf' | 'odt' | 'ppt' | 'odp';
export type OpenDocumentFormat = DocumentFormat | ImportFormat;
export const OPEN_DOCUMENT_FORMATS: readonly OpenDocumentFormat[] = ['docx', 'hwp', 'hwpx', 'xlsx', 'xls', 'csv', 'ods', 'tsv', 'pdf', 'pptx', 'ppt', 'odp', 'txt', 'md', 'html', 'htm', 'doc', 'rtf', 'odt'];
export const DOCUMENT_ACCEPT = OPEN_DOCUMENT_FORMATS.map(format => `.${format}`).join(',');
export const isSpreadsheetFormat = (format: OpenDocumentFormat): format is 'xlsx'|'xls'|'csv'|'ods'|'tsv' => ['xlsx','xls','csv','ods','tsv'].includes(format);
export const isHwpFormat = (format: OpenDocumentFormat): format is 'hwp'|'hwpx' => format === 'hwp' || format === 'hwpx';
export const isImportFormat = (format: OpenDocumentFormat): format is ImportFormat => ['txt', 'html', 'htm', 'doc', 'rtf', 'odt', 'ppt', 'odp'].includes(format);
export const isPresentationImportFormat = (format: OpenDocumentFormat): format is 'ppt'|'odp' => format === 'ppt' || format === 'odp';
export const isTextImportFormat = (format: OpenDocumentFormat): format is 'txt'|'md'|'html'|'htm' => ['txt', 'md', 'html', 'htm'].includes(format);
export const allowsEmptyDocument = (format: OpenDocumentFormat): boolean => isTextImportFormat(format) || format === 'tsv' || format === 'csv';
export const isDocumentName = (name: string): boolean => OPEN_DOCUMENT_FORMATS.some(format => name.toLowerCase().endsWith(`.${format}`));
export const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;

// Limit suggested names, never a path/handle chosen by the user. Leave
// room for the extension, our copy suffix and the system picker's counter.
export function suggestedCopyName(name: string, reason: 'edit' | 'conflict'): string {
  const leaf = name.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f]/g, '').trim().normalize('NFC');
  const split = leaf.lastIndexOf('.');
  if (split < 1 || !isDocumentName(leaf)) throw new Error('문서 형식을 확인해 주세요.');
  const ext = leaf.slice(split);
  let stem = leaf.slice(0, split);
  const suffix = reason === 'edit' ? ' - 편집 사본' : ' (사본)';
  const pattern = reason === 'edit' ? / - 편집 사본(?: \((\d{1,9})\))?$/ : / \(사본\)(?: \((\d{1,9})\))?$/;
  let next = 0;
  // Also collapse names made by older versions, e.g. "… 사본 (1) - 편집 사본".
  for (let match; (match = pattern.exec(stem)) && match.index > 0;) {
    next = Math.max(next + 1, Number(match[1] ?? 0) + 1);
    stem = stem.slice(0, match.index);
  }
  const end = suffix + (next ? ' (' + next + ')' : '') + ext;
  const encoder = new TextEncoder();
  let available = 240 - encoder.encode(end).length;
  let prefix = '';
  for (const ch of Array.from(stem).slice(0, 120 - end.length)) {
    available -= encoder.encode(ch).length;
    if (available < 0) break;
    prefix += ch;
  }
  return prefix + end;
}
export const DOCUMENT_MIME: Record<OpenDocumentFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  hwp: 'application/x-hwp',
  hwpx: 'application/vnd.hancom.hwpx',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  tsv: 'text/tab-separated-values',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  doc: 'application/msword',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
};

export function documentFormat(name: string): OpenDocumentFormat {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension && OPEN_DOCUMENT_FORMATS.includes(extension as OpenDocumentFormat)) return extension as OpenDocumentFormat;
  throw new Error('DOCX, HWP/HWPX, XLSX/XLS/CSV/ODS/TSV, PDF, PPTX/PPT/ODP, TXT/MD, HTML 또는 DOC/RTF/ODT 파일을 선택하세요.');
}

export function validateDocumentSize(bytes: Uint8Array, allowEmpty = false): void {
  if (!bytes.length && !allowEmpty) throw new Error('빈 파일은 열 수 없습니다.');
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new Error('32MB 이하 문서를 선택하세요.');
}

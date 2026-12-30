import {inGpui, gpuiSave} from './gpui';
import { documentFormat, DOCUMENT_MIME, MAX_DOCUMENT_BYTES, OPEN_DOCUMENT_FORMATS, isImportFormat, isSpreadsheetFormat, isPresentationImportFormat, type OpenDocumentFormat } from './document-format';
/** Narrow File System Access types, without requiring experimental lib.dom declarations. */
export interface BrowserWritableFile {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

export interface BrowserFileHandle {
  readonly name: string
  getFile(): Promise<{ readonly name: string; readonly size?: number; arrayBuffer(): Promise<ArrayBuffer> }>
  createWritable(options?: { keepExistingData?: boolean }): Promise<BrowserWritableFile>
}

interface PickerType { description: string; accept: Record<string, string[]> }
interface PickerHost {
  showOpenFilePicker?: (options: { multiple: false; excludeAcceptAllOption: true; types: PickerType[] }) => Promise<BrowserFileHandle[]>
  showSaveFilePicker?: (options: { suggestedName: string; excludeAcceptAllOption: true; types: PickerType[] }) => Promise<BrowserFileHandle>
}

export type OpenedBrowserFile = { bytes: Uint8Array; name: string; handle: BrowserFileHandle }
export type SavedBrowserFile = { name: string; handle: BrowserFileHandle | null }
export type BrowserSaveOptions = { handle?: BrowserFileHandle | null; saveAs?: boolean; suggestedName?: string }

export class BrowserFileAccessUnsupportedError extends Error {
  constructor(operation: 'open' | 'save') {
    super(operation === 'open' ? '이 브라우저는 파일 열기 선택기를 지원하지 않습니다.' : '이 브라우저는 파일 저장 선택기를 지원하지 않습니다.')
    this.name = 'BrowserFileAccessUnsupportedError'
  }
}

const host = () => globalThis as unknown as PickerHost
const types = (format?: OpenDocumentFormat): PickerType[] => (format ? [format] : OPEN_DOCUMENT_FORMATS).map(format => ({ description: `${format.toUpperCase()} 문서`, accept: { [DOCUMENT_MIME[format]]: [`.${format}`] } }))
const cancelled = (error: unknown) => !!error && typeof error === 'object' && 'name' in error && error.name === 'AbortError'

export function supportsOpenFilePicker(): boolean { return typeof host().showOpenFilePicker === 'function' }
export function supportsSaveFilePicker(): boolean { return inGpui || typeof host().showSaveFilePicker === 'function' }

/** Returns null only when the picker was cancelled. Permission and read errors propagate. */
export async function openBrowserFile(): Promise<OpenedBrowserFile | null> {
  const browser = host()
  if (typeof browser.showOpenFilePicker !== 'function') throw new BrowserFileAccessUnsupportedError('open')
  let handles: BrowserFileHandle[]
  try { handles = await browser.showOpenFilePicker({ multiple: false, excludeAcceptAllOption: true, types: types() }) }
  catch (error) { if (cancelled(error)) return null; throw error }
  const handle = handles[0]
  if (!handle) return null
  const file = await handle.getFile()
  if (file.size !== undefined && file.size > MAX_DOCUMENT_BYTES) throw new Error('32MB 이하 문서를 선택하세요.')
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name || handle.name, handle }
}

function suggestedName(value?: string): string {
  const name = (value?.split(/[\\/]/).at(-1) ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!name) return '문서.docx'
  return /\.(docx|hwp|hwpx|xlsx|xls|csv|ods|tsv|pdf|pptx|ppt|odp|md)$/i.test(name) ? name : `${name}.docx`
}

/**
 * Reuses the in-memory handle for Save and picks another handle for Save As.
 * Null means the picker was cancelled; callers must retain their previous handle.
 * A byte producer lets callers show the picker immediately inside the user's click,
 * before DOCX serialization consumes the browser's transient user activation.
 */
export async function saveBrowserFile(
  data: Uint8Array | (() => Promise<Uint8Array>),
  options: BrowserSaveOptions = {},
): Promise<SavedBrowserFile | null> {
  if (inGpui) {
    const name = await gpuiSave(suggestedName(options.suggestedName), typeof data === 'function' ? await data() : data)
    return name ? {name, handle:null} : null
  }
  let handle = options.saveAs ? undefined : options.handle ?? undefined
  if (!handle) {
    const browser = host()
    if (typeof browser.showSaveFilePicker !== 'function') throw new BrowserFileAccessUnsupportedError('save')
    try {
      const name = suggestedName(options.suggestedName ?? options.handle?.name)
      handle = await browser.showSaveFilePicker({ suggestedName: name, excludeAcceptAllOption: true, types: types(documentFormat(name)) })
    } catch (error) { if (cancelled(error)) return null; throw error }
  }
  const expected = documentFormat(suggestedName(options.suggestedName ?? options.handle?.name))
  const destinationFormat = documentFormat(handle.name)
  if (isPresentationImportFormat(destinationFormat)) throw new Error('가져온 프레젠테이션은 새 PPTX 파일로 저장해 주세요.')
  if (isImportFormat(destinationFormat)) throw new Error('가져온 문서는 새 DOCX 파일로 저장해 주세요.')
  if (isSpreadsheetFormat(destinationFormat) && destinationFormat !== 'xlsx') throw new Error('가져온 스프레드시트는 새 XLSX 파일로 저장해 주세요.')
  if (destinationFormat !== expected) throw new Error('문서 형식을 바꾸려면 해당 형식으로 내보내기를 사용하세요. 파일 확장자는 그대로 유지해야 합니다.')
  // The writable's temporary data is committed by close(). A failed write must never be closed.
  const writable = await handle.createWritable({ keepExistingData: false })
  try {
    const bytes = typeof data === 'function' ? await data() : data
    await writable.write(bytes)
    await writable.close()
  } catch (error) {
    // Cleanup can itself fail after a stream error; the original error remains actionable.
    try { await writable.abort(error) } catch { /* Preserve the original write/close error. */ }
    throw error
  }
  return { name: handle.name, handle }
}

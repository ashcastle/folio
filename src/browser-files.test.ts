// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserFileAccessUnsupportedError, openBrowserFile, saveBrowserFile, supportsOpenFilePicker, supportsSaveFilePicker, type BrowserFileHandle } from './browser-files'
import { exportDocx, importDocx, DEFAULT_PAGE } from './docx'
import JSZip from 'jszip'
import { DOCUMENT_MIME } from './document-format'

const bytes = new Uint8Array([1, 2, 3])
const abortError = () => new DOMException('선택 취소', 'AbortError')
function fakeHandle(name = '열린 문서.docx') {
  const stream = { write: vi.fn(async (_data: Uint8Array) => {}), close: vi.fn(async () => {}), abort: vi.fn(async (_reason?: unknown) => {}) }
  const handle: BrowserFileHandle = { name, getFile: vi.fn(async () => ({ name, arrayBuffer: async () => bytes.slice().buffer })), createWritable: vi.fn(async () => stream) }
  return { handle, stream }
}
afterEach(() => vi.unstubAllGlobals())

describe('브라우저 DOCX 파일 접근', () => {
  it('큰 파일은 메모리로 읽기 전에 파일 크기로 거부한다', async () => {
    const read=vi.fn(), {handle}=fakeHandle('큰 문서.txt');
    vi.mocked(handle.getFile).mockResolvedValue({name:handle.name,size:33*1024*1024,arrayBuffer:read});
    vi.stubGlobal('showOpenFilePicker',vi.fn(async()=>[handle]));
    await expect(openBrowserFile()).rejects.toThrow('32MB');
    expect(read).not.toHaveBeenCalled();
  });
  it('지원 여부를 구분하여 상위 UI가 입력·다운로드 대체 동작을 선택하게 한다', async () => {
    vi.stubGlobal('showOpenFilePicker', undefined); vi.stubGlobal('showSaveFilePicker', undefined)
    expect(supportsOpenFilePicker()).toBe(false)
    expect(supportsSaveFilePicker()).toBe(false)
    await expect(openBrowserFile()).rejects.toBeInstanceOf(BrowserFileAccessUnsupportedError)
    await expect(saveBrowserFile(bytes)).rejects.toBeInstanceOf(BrowserFileAccessUnsupportedError)
    vi.stubGlobal('showOpenFilePicker', vi.fn()); vi.stubGlobal('showSaveFilePicker', vi.fn())
    expect(supportsOpenFilePicker()).toBe(true)
    expect(supportsSaveFilePicker()).toBe(true)
  })

  it('선택한 DOCX의 바이트·이름·메모리 핸들을 반환한다', async () => {
    const { handle } = fakeHandle(), picker = vi.fn(async () => [handle])
    vi.stubGlobal('showOpenFilePicker', picker)
    expect(await openBrowserFile()).toEqual({ bytes, name: handle.name, handle })
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ multiple: false, excludeAcceptAllOption: true, types: expect.arrayContaining([expect.objectContaining({ accept: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'] } }),expect.objectContaining({ accept: { 'application/x-hwp': ['.hwp'] } }),expect.objectContaining({ accept: { 'application/vnd.hancom.hwpx': ['.hwpx'] } })]) }))
  })

  it('열기 선택 취소만 null로 처리하고 권한·읽기 오류를 숨기지 않는다', async () => {
    vi.stubGlobal('showOpenFilePicker', vi.fn().mockRejectedValue(abortError()))
    expect(await openBrowserFile()).toBeNull()
    const denied = new DOMException('권한 거부', 'NotAllowedError')
    vi.stubGlobal('showOpenFilePicker', vi.fn().mockRejectedValue(denied))
    await expect(openBrowserFile()).rejects.toBe(denied)
    const { handle } = fakeHandle(), readError = abortError()
    vi.mocked(handle.getFile).mockRejectedValue(readError)
    vi.stubGlobal('showOpenFilePicker', vi.fn(async () => [handle]))
    await expect(openBrowserFile()).rejects.toBe(readError)
  })

  it('일반 저장은 열린 핸들에 덮어쓰고 선택기를 다시 열지 않는다', async () => {
    const { handle, stream } = fakeHandle(), picker = vi.fn()
    vi.stubGlobal('showSaveFilePicker', picker)
    expect(await saveBrowserFile(bytes, { handle })).toEqual({ handle, name: handle.name })
    expect(picker).not.toHaveBeenCalled()
    expect(handle.createWritable).toHaveBeenCalledWith({ keepExistingData: false })
    expect(stream.write).toHaveBeenCalledWith(bytes)
    expect(stream.close).toHaveBeenCalledOnce()
    expect(stream.write.mock.invocationCallOrder[0]).toBeLessThan(stream.close.mock.invocationCallOrder[0])
    expect(stream.abort).not.toHaveBeenCalled()
  })

  it('저장 선택기 API가 없어도 이미 허가된 핸들로 저장할 수 있다', async () => {
    vi.stubGlobal('showSaveFilePicker', undefined)
    const { handle } = fakeHandle()
    expect(await saveBrowserFile(bytes, { handle })).toEqual({ handle, name: handle.name })
  })

  it('다른 이름으로 저장은 새 핸들에만 쓰고 기존 핸들을 바꾸지 않는다', async () => {
    const old = fakeHandle(), next = fakeHandle('새 문서.docx'), picker = vi.fn(async () => next.handle)
    vi.stubGlobal('showSaveFilePicker', picker)
    const options = { handle: old.handle, saveAs: true, suggestedName: '새 문서.docx' }
    expect(await saveBrowserFile(bytes, options)).toEqual({ handle: next.handle, name: '새 문서.docx' })
    expect(old.handle.createWritable).not.toHaveBeenCalled()
    expect(next.stream.write).toHaveBeenCalledWith(bytes)
    expect(options.handle).toBe(old.handle)
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: '새 문서.docx' }))
  })

  it('다른 이름 저장 취소는 기존 핸들을 유지하고 쓰지 않는다', async () => {
    const old = fakeHandle(), producer = vi.fn(async () => bytes), options = { handle: old.handle, saveAs: true }
    vi.stubGlobal('showSaveFilePicker', vi.fn().mockRejectedValue(abortError()))
    expect(await saveBrowserFile(producer, options)).toBeNull()
    expect(options.handle).toBe(old.handle)
    expect(old.handle.createWritable).not.toHaveBeenCalled()
    expect(producer).not.toHaveBeenCalled()
  })

  it('새 문서는 DOCX 확장자가 있는 이름으로 선택한 뒤 생성하고 저장한다', async () => {
    const { handle, stream } = fakeHandle('새로.docx'), picker = vi.fn(async () => handle), producer = vi.fn(async () => bytes)
    vi.stubGlobal('showSaveFilePicker', picker)
    await saveBrowserFile(producer, { suggestedName: '/임시/새로' })
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: '새로.docx' }))
    expect(picker.mock.invocationCallOrder[0]).toBeLessThan(producer.mock.invocationCallOrder[0])
    expect(producer.mock.invocationCallOrder[0]).toBeLessThan(stream.write.mock.invocationCallOrder[0])
  })

  it.each(['hwp', 'hwpx', 'pdf', 'pptx'] as const)('%s 저장은 해당 확장자와 MIME을 유지하고 이후 같은 핸들을 쓴다', async format => {
    const { handle, stream } = fakeHandle(`한글문서.${format}`), picker = vi.fn(async () => handle)
    vi.stubGlobal('showSaveFilePicker', picker)
    const saved = await saveBrowserFile(bytes, { suggestedName: `한글문서.${format}` })
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: handle.name, types: [expect.objectContaining({ accept: expect.objectContaining({ [DOCUMENT_MIME[format]]: [`.${format}`] }) })] }))
    await saveBrowserFile(bytes, { handle: saved!.handle })
    expect(picker).toHaveBeenCalledOnce()
    expect(stream.write).toHaveBeenCalledTimes(2)
  })

  it('PPTX 열기 선택기에 매크로 파일을 포함하지 않고 매크로 확장자 저장도 쓰기 전에 거부한다', async () => {
    const { handle } = fakeHandle('발표.pptx'), picker = vi.fn(async () => [handle])
    vi.stubGlobal('showOpenFilePicker', picker)
    expect(await openBrowserFile()).toEqual({ bytes, name: handle.name, handle })
    const options = picker.mock.calls[0] as unknown as [{ types: { accept: Record<string, string[]> }[] }]
    const extensions = options[0].types.flatMap(type => Object.values(type.accept).flat())
    expect(extensions).toContain('.pptx')
    expect(extensions).not.toContain('.pptm')
    const macro = fakeHandle('발표.pptm')
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => macro.handle))
    await expect(saveBrowserFile(bytes, { suggestedName: handle.name, saveAs: true })).rejects.toThrow('PPTX')
    expect(macro.handle.createWritable).not.toHaveBeenCalled()
  })

  it('다른 형식 확장자로 저장하려면 원본 스트림을 열지 않고 거부한다', async () => {
    const { handle } = fakeHandle('잘못된.docx')
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => handle))
    await expect(saveBrowserFile(bytes, { suggestedName: '문서.hwp' })).rejects.toThrow('확장자는 그대로')
    expect(handle.createWritable).not.toHaveBeenCalled()
  })

  it.each(['ods', 'tsv', 'xls', 'csv'])('%s 원본 핸들에는 XLSX 바이트를 덮어쓰지 않는다', async extension => {
    const { handle, stream } = fakeHandle(`원본.${extension}`)
    await expect(saveBrowserFile(bytes, { handle, suggestedName: '편집 사본.xlsx' })).rejects.toThrow('새 XLSX')
    expect(handle.createWritable).not.toHaveBeenCalled()
    expect(stream.write).not.toHaveBeenCalled()
  })

  it.each(['ppt', 'odp'])('%s 원본 핸들에는 PPTX 바이트를 덮어쓰지 않는다', async extension => {
    const { handle, stream } = fakeHandle(`원본.${extension}`)
    await expect(saveBrowserFile(bytes, { handle, suggestedName: '편집 사본.pptx' })).rejects.toThrow('새 PPTX')
    expect(handle.createWritable).not.toHaveBeenCalled()
    expect(stream.write).not.toHaveBeenCalled()
  })

  it('권한 거부는 호출자에게 전달하고 원본을 건드리지 않는다', async () => {
    const { handle, stream } = fakeHandle(), denied = new DOMException('수정 권한이 없습니다.', 'NotAllowedError')
    vi.mocked(handle.createWritable).mockRejectedValue(denied)
    await expect(saveBrowserFile(bytes, { handle })).rejects.toBe(denied)
    expect(stream.write).not.toHaveBeenCalled()
    expect(stream.close).not.toHaveBeenCalled()
  })

  it.each(['write', 'close', 'produce'] as const)('%s 실패 시 임시 쓰기를 중단하고 원래 오류를 알린다', async stage => {
    const { handle, stream } = fakeHandle(), failure = new Error(`${stage} failed`)
    if (stage === 'write') stream.write.mockRejectedValue(failure)
    if (stage === 'close') stream.close.mockRejectedValue(failure)
    const producer = async () => { if (stage === 'produce') throw failure; return bytes }
    await expect(saveBrowserFile(producer, { handle })).rejects.toBe(failure)
    expect(stream.abort).toHaveBeenCalledWith(failure)
    if (stage !== 'close') expect(stream.close).not.toHaveBeenCalled()
  })

  it('abort 정리도 실패해도 최초 쓰기 오류를 유지한다', async () => {
    const { handle, stream } = fakeHandle(), failure = new Error('디스크 공간 부족')
    stream.write.mockRejectedValue(failure); stream.abort.mockRejectedValue(new Error('stream is closed'))
    await expect(saveBrowserFile(bytes, { handle })).rejects.toBe(failure)
    expect(stream.close).not.toHaveBeenCalled()
  })
})

describe('원본 없는 새 DOCX 저장', () => {
  it('빈 문서를 독립 DOCX 패키지로 저장하고 기본 용지의 빈 문서로 다시 연다', async () => {
    const saved = await exportDocx({ type: 'doc', content: [{ type: 'paragraph' }] })
    const zip = await JSZip.loadAsync(saved), imported = await importDocx(saved)
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']) expect(zip.file(part)).not.toBeNull()
    expect(imported.content.content).toHaveLength(1)
    expect(imported.content.content![0].type).toBe('paragraph')
    expect(imported.content.content![0].content ?? []).toEqual([])
    expect(imported.page.width).toBeCloseTo(DEFAULT_PAGE.width, 1)
    expect(imported.page.height).toBeCloseTo(DEFAULT_PAGE.height, 1)
    expect(imported.warnings).toEqual([])
    expect(zip.file('word/header1.xml')).toBeNull()
    expect(zip.file('word/footer1.xml')).toBeNull()
    expect(await zip.file('word/document.xml')!.async('string')).not.toContain('ESTIMATE')
  })
})

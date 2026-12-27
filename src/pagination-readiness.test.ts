import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { DEFAULT_PAGE } from './docx'
import { Pagination, flushPagination, setPaginationPage, setPaginationParts, type PaginationParts } from './pagination'

const editors: Editor[] = []
const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts')
afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
  if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor)
  else Reflect.deleteProperty(document, 'fonts')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const emptyParts = (): PaginationParts => ({ catalog: { parts: [], relationships: {}, evenAndOddHeaders: false, warnings: [] }, elements: new Map() })

it('waits for replacement stories registered while print preparation awaits fonts', async () => {
  const fonts = deferred<void>(), fontsRequested = deferred<void>()
  Object.defineProperty(document, 'fonts', { configurable: true, value: {
    get ready() { fontsRequested.resolve(); return fonts.promise },
    addEventListener() {}, removeEventListener() {},
  } })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const host = document.createElement('div'); host.className = 'document-wrap'; document.body.append(host)
  const editor = new Editor({ element: host, extensions: [StarterKit, Pagination], content: '<p></p>' }); editors.push(editor)
  const root = editor.view.dom
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, DEFAULT_PAGE.width * 96 / 25.4, DEFAULT_PAGE.height * 96 / 25.4))
  setPaginationPage(root, DEFAULT_PAGE)
  setPaginationParts(root, Promise.resolve(emptyParts()))
  let settled = false
  const printing = flushPagination(root).finally(() => { settled = true })
  await fontsRequested.promise
  const replacement = deferred<PaginationParts>()
  setPaginationParts(root, replacement.promise)
  fonts.resolve()
  // Drain the old resource chain; the new catalog must still hold printing.
  for (let step = 0; step < 12; step++) await Promise.resolve()
  expect(settled).toBe(false)
  replacement.resolve(emptyParts())
  expect((await printing)?.partsResolved).toBe(true)
})

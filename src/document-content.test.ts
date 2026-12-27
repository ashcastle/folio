import { afterEach, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { DocumentFormat, setDocumentContent } from './extensions'

let editor: Editor | undefined
afterEach(() => editor?.destroy())
it('replaces document metadata and body together, supports undo, and clears stale metadata for a new document', () => {
  editor = new Editor({ extensions: [StarterKit, DocumentFormat], content: '<p>기존</p>' })
  const attributes = { sectionXml: '<w:sectPr/>', sectionPage: { width: 210 }, parts: [{ path: 'word/header1.xml', content: { type: 'doc', content: [{ type: 'paragraph' }] } }] }
  const before = editor.getJSON(), changes: unknown[] = []
  editor.on('update', () => changes.push(editor!.getJSON()))
  editor.commands.command(setDocumentContent({ type: 'doc', attrs: attributes, content: [{ type: 'paragraph', content: [{ type: 'text', text: '새 내용' }] }] }))
  expect(editor.state.doc.attrs).toEqual(attributes)
  expect(editor.state.doc.textContent).toBe('새 내용')
  expect(changes).toHaveLength(1)
  editor.commands.undo(); expect(editor.getJSON()).toEqual(before)
  editor.commands.redo(); expect(editor.state.doc.attrs).toEqual(attributes)
  editor.commands.command(setDocumentContent({ type: 'doc', content: [{ type: 'paragraph' }] }))
  expect(editor.state.doc.attrs).toEqual({ sectionXml: null, sectionPage: null, parts: null })
})

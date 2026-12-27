import type { JSONContent } from '@tiptap/core';
import type { DocumentFormat } from './document-format';
export type Page = {width:number;height:number;marginTop:number;marginBottom:number;marginLeft:number;marginRight:number};
export type Draft = {content:JSONContent;source?:Uint8Array;page:Page;name:string;time:number;dirty:boolean;format?:DocumentFormat;hwpBytes?:Uint8Array;spreadsheetBytes?:Uint8Array;pdfBytes?:Uint8Array;pptxBytes?:Uint8Array;markdownBytes?:Uint8Array;aiConversationDocumentKey?:string};

export type DraftInfo = { id: string; name: string; time: number };

// Keep the v1 database readable. The old single "current" slot is still
// recoverable, while each new session uses its own id. Commit the lightweight
// index together with the payload so the launcher needn't read every document.
function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, set: (value: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open('estimate-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('drafts', mode);
      let result: T;
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error ?? new Error('복구 사본을 처리하지 못했습니다.')); };
      try { work(tx.objectStore('drafts'), value => { result = value; }); }
      catch (error) { tx.abort(); reject(error); }
    };
  });
}

export function listDrafts() {
  return transact<DraftInfo[]>('readonly', (store, set) => {
    const list: DraftInfo[] = [];
    const index = store.getAll(IDBKeyRange.bound('info:', 'info:\uffff'));
    index.onsuccess = () => list.push(...index.result);
    const legacy = store.get('current');
    legacy.onsuccess = () => {
      const draft: Draft | undefined = legacy.result;
      if (draft?.dirty) list.push({id: 'current', name: draft.name, time: draft.time});
      set(list.sort((a,b) => b.time - a.time));
    };
  });
}

export function loadDraft(id: string) {
  return transact<Draft | undefined>('readonly', (store, set) => {
    const item = store.get(id);
    item.onsuccess = () => set(item.result);
  });
}

export function saveDraft(draft: Draft & {id: string}) {
  const {id, name, time} = draft;
  if (!draft.dirty) return clearDraft(id);
  return transact<void>('readwrite', store => {
    store.put(draft, id);
    if (id !== 'current') store.put({id, name, time}, 'info:' + id);
  });
}

export function clearDraft(id: string) {
  return transact<void>('readwrite', store => {
    store.delete(id);
    store.delete('info:' + id);
  });
}

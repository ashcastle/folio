import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import {receiveDocument, type DocumentResponse, type OpenedDocument} from './document-ipc';
export type {OpenedDocument} from './document-ipc';

/** Subscribe before draining: cold-start and in-flight OS events cannot race app boot. */
export async function listenForOpenedDocuments(options: {
  busy(): boolean;
  open(document: OpenedDocument): Promise<void>;
  error(error: unknown): void;
}) {
  let running = false, pending = false, disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drain = async () => {
    if (disposed) return;
    pending = true;
    if (running || timer) return;
    if (options.busy()) {
      timer = setTimeout(() => { timer = undefined; void drain(); }, 200);
      return;
    }
    running = true;
    try {
      do {
        pending = false;
        // The native queue is bounded to 64. Also bound retries if IPC itself fails.
        for (let consumed = 0; consumed < 65 && !disposed; consumed++) {
          if (options.busy()) { pending = true; break; }
          let document: OpenedDocument | null;
          try { document = await receiveDocument(await invoke<DocumentResponse>('take_opened_document')); }
          catch (error) { options.error(error); continue; } // Rust consumes an invalid request.
          if (!document) break;
          try { await options.open(document); }
          catch (error) { options.error(error); }
        }
      } while (pending && !disposed && !options.busy());
    } finally {
      running = false;
      if (pending && !disposed) void drain();
    }
  };
  const unlisten = await listen('officer:documents-opened', () => { void drain(); });
  const androidOpened = () => { void drain(); };
  window.addEventListener('officer:android-opened', androidOpened);
  void drain();
  return () => { window.removeEventListener('officer:android-opened', androidOpened); disposed = true; clearTimeout(timer); unlisten(); };
}

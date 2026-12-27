import {language} from './ui-language';
/** The launcher owns OS opens, native history and an explicitly selected recovery copy. */
export const startupSession: {
  ownsNativeOpen: boolean;
  recoveryId?: string;
  sheetProgress?: (stage: 'engine'|'read'|'render') => void;
  remember?: (path: string) => Promise<void>;
  // A document's own save prompt can outlive Studio's close review.
  requestQuit?: (studioApproved?: () => boolean) => Promise<void>;
  atLauncher?: boolean;
  resumeCount?: number;
  syncProjectLinks?: (count: number) => void;
  setTitle?: (title: string) => void;
  menuMode?: (mode: string) => void;
  home: () => void;
} = { ownsNativeOpen: false, home: () => window.location.reload() };

/** Resuming uses the current document's own open action. No file handle,
 * export callback, or path is stored in the launcher button. */
export function showStudioResume(count = startupSession.resumeCount ?? 0) {
  startupSession.resumeCount = count;
  for (const button of document.querySelectorAll<HTMLButtonElement>('.resume-studio')) {
    button.hidden = !count;
    if(count){
      button.textContent = language()==='en'?`Resume projects (${count})`:`창작 도구 ${count}개로 돌아가기`;
      button.title = language()==='en'?'Resume open projects (⌘⇧P)':'열어 둔 작업으로 돌아가기 (⌘⇧P)';
    }
  }
  startupSession.syncProjectLinks?.(count);
}

import { icon } from './xp-icons';

interface NativeWindow {
  toggleMaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(handler: () => void): Promise<() => void>;
}

const restoreIcon = '<svg class="xp-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="M5 2H14V11H11V14H2V5H5ZM6 4V5H11V10H13V4ZM3 8V13H10V8Z"/></svg>';

/** Native dragging/double-clicks stay owned by Tauri's drag-region script. */
export function installWindowTitlebar(options: {
  titlebar: HTMLElement;
  maximizeButton: HTMLButtonElement;
  fullscreenTarget: HTMLElement;
  nativeWindow?: NativeWindow;
  onError(error: unknown): void;
}) {
  const { titlebar, maximizeButton, fullscreenTarget, nativeWindow, onError } = options;
  const doc = titlebar.ownerDocument;
  let disposed = false, toggling = false, sequence = 0;
  let unlisten: (() => void) | undefined;

  function render(maximized: boolean) {
    if (disposed) return;
    const label = maximized ? '이전 크기로 복원' : '최대화';
    maximizeButton.title = label;
    maximizeButton.setAttribute('aria-label', label);
    maximizeButton.setAttribute('aria-pressed', String(maximized));
    maximizeButton.innerHTML = maximized ? restoreIcon : icon('square');
  }

  async function sync() {
    const current = ++sequence;
    const maximized = nativeWindow ? await nativeWindow.isMaximized() : doc.fullscreenElement === fullscreenTarget;
    if (current === sequence) render(maximized);
  }

  async function toggle() {
    if (disposed || toggling) return;
    toggling = true;
    try {
      if (nativeWindow) await nativeWindow.toggleMaximize();
      else if (doc.fullscreenElement) await doc.exitFullscreen();
      else if (typeof fullscreenTarget.requestFullscreen === 'function') await fullscreenTarget.requestFullscreen();
      else throw new Error('이 브라우저에서는 전체 화면을 지원하지 않습니다. Folio 앱에서 사용하세요.');
      await sync();
    } finally { toggling = false; }
  }

  const syncFromEvent = () => { void sync().catch(onError); };
  const onDoubleClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.button !== 0 || !target || target.closest('.window-buttons,button,a,input,select,textarea,[role="button"],[contenteditable="true"]')) return;
    event.preventDefault();
    void toggle().catch(onError);
  };

  render(false);
  if (nativeWindow) {
    // Tauri includes its own platform-specific mouseup/mousedown handling;
    // adding a native dblclick listener would maximize and restore immediately.
    void nativeWindow.onResized(syncFromEvent).then(stop => {
      if (disposed) stop(); else unlisten = stop;
    }).catch(onError);
  } else {
    titlebar.addEventListener('dblclick', onDoubleClick);
    doc.addEventListener('fullscreenchange', syncFromEvent);
  }
  syncFromEvent();

  return {
    toggle,
    destroy() {
      disposed = true;
      sequence++;
      unlisten?.();
      titlebar.removeEventListener('dblclick', onDoubleClick);
      doc.removeEventListener('fullscreenchange', syncFromEvent);
    },
  };
}

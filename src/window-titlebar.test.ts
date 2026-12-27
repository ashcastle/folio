import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installWindowTitlebar } from './window-titlebar';

let titlebar: HTMLElement, target: HTMLElement, button: HTMLButtonElement;
let fullscreen: Element | null;
let current: ReturnType<typeof installWindowTitlebar> | undefined;
let requestFullscreen: ReturnType<typeof vi.fn>, exitFullscreen: ReturnType<typeof vi.fn>;
const onError = vi.fn();

beforeEach(() => {
  document.body.innerHTML = '<main id="app"><header class="titlebar" data-tauri-drag-region="deep"><span class="appmark"><img alt=""></span><span id="window-title">Folio</span><div class="window-buttons" data-tauri-drag-region="false"><button><svg><path></path></svg></button></div></header></main>';
  target = document.querySelector('#app')!;
  titlebar = document.querySelector('.titlebar')!;
  button = document.querySelector('button')!;
  fullscreen = null;
  Object.defineProperty(document, 'fullscreenElement', { configurable:true, get:()=>fullscreen });
  requestFullscreen = vi.fn(async () => { fullscreen = target; document.dispatchEvent(new Event('fullscreenchange')); });
  exitFullscreen = vi.fn(async () => { fullscreen = null; document.dispatchEvent(new Event('fullscreenchange')); });
  Object.defineProperty(target, 'requestFullscreen', { configurable:true, value:requestFullscreen });
  Object.defineProperty(document, 'exitFullscreen', { configurable:true, value:exitFullscreen });
  onError.mockClear();
});

afterEach(() => { current?.destroy(); current=undefined; vi.restoreAllMocks(); });

function install(nativeWindow?: Parameters<typeof installWindowTitlebar>[0]['nativeWindow']) {
  return current=installWindowTitlebar({titlebar,maximizeButton:button,fullscreenTarget:target,nativeWindow,onError});
}
function doubleClick(element:Element=titlebar, mouseButton=0) {
  element.dispatchEvent(new MouseEvent('dblclick', {bubbles:true,cancelable:true,button:mouseButton,detail:2}));
}

describe('Folio titlebar', () => {
  it.each(['.titlebar','#window-title','.appmark img'])('toggles browser full screen from %s and restores the old size', async selector => {
    install();
    doubleClick(document.querySelector(selector)!);
    await vi.waitFor(() => expect(button.title).toBe('이전 크기로 복원'));
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    const restore = button.innerHTML;
    await new Promise(resolve=>setTimeout(resolve,0));
    doubleClick(document.querySelector(selector)!);
    await vi.waitFor(() => expect(button.title).toBe('최대화'));
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(button.innerHTML).not.toBe(restore);
  });

  it('excludes window buttons, nested SVGs, and non-left double clicks', async () => {
    install();
    doubleClick(button);
    doubleClick(button.querySelector('path')!);
    doubleClick(document.querySelector('.window-buttons')!);
    doubleClick(titlebar, 2);
    await Promise.resolve();
    expect(requestFullscreen).not.toHaveBeenCalled();
  });

  it('updates after leaving browser full screen with Escape', async () => {
    const controls=install();
    await controls.toggle();
    expect(button.title).toBe('이전 크기로 복원');
    fullscreen=null;
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(button.title).toBe('최대화');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('preserves Tauri native double click handling and syncs the button on resize', async () => {
    let resized=()=>{};
    let maximized=true;
    const stop=vi.fn();
    const nativeWindow={
      isMaximized:vi.fn(async()=>maximized),
      toggleMaximize:vi.fn(async()=>{maximized=!maximized;}),
      onResized:vi.fn(async(handler:()=>void)=>{resized=handler;return stop;}),
    };
    const controls=install(nativeWindow);
    await vi.waitFor(()=>expect(button.title).toBe('이전 크기로 복원'));
    doubleClick();
    expect(nativeWindow.toggleMaximize).not.toHaveBeenCalled();
    await controls.toggle();
    expect(nativeWindow.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(button.title).toBe('최대화');
    maximized=true;resized();
    await vi.waitFor(()=>expect(button.title).toBe('이전 크기로 복원'));
    controls.destroy();
    expect(stop).toHaveBeenCalledTimes(1);
    current=undefined;
  });

  it('does not request duplicate transitions while the first toggle is pending', async () => {
    let finish=()=>{};
    requestFullscreen.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const controls=install();
    const pending=controls.toggle();
    await controls.toggle();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    finish();await pending;
  });

  it('reports denied fullscreen requests and allows a retry', async () => {
    const denied=new Error('Denied by browser');
    requestFullscreen.mockRejectedValueOnce(denied);
    install();doubleClick();
    await vi.waitFor(()=>expect(onError).toHaveBeenCalledWith(denied));
    expect(button.title).toBe('최대화');
    doubleClick();
    await vi.waitFor(()=>expect(button.title).toBe('이전 크기로 복원'));
  });
});

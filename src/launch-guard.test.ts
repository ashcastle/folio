import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const source = readFileSync('public/launch-guard.js', 'utf8');
const page = readFileSync('index.html', 'utf8');
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = new DOMParser().parseFromString(page, 'text/html').body.innerHTML;
});
function launch(language = 'ko-KR', stored: string | null | Error = null) {
  vi.stubGlobal('localStorage', { getItem(key: string) {
    if (stored instanceof Error) throw stored;
    return key === 'folio.ui.language' ? stored : null;
  } });
  new Function('window', 'document', 'navigator', source)(window, document, { language, userAgent: navigator.userAgent });
}
afterEach(() => {
  window.dispatchEvent(new Event('officer-startup-ready'));
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});
it('declares both interface languages for macOS language selection', () => {
  const plist = new DOMParser().parseFromString(readFileSync('src-tauri/Info.plist', 'utf8'), 'application/xml');
  const list = Array.from(plist.querySelectorAll('key')).find(key => key.textContent === 'CFBundleLocalizations')!.nextElementSibling!;
  expect(Array.from(list.querySelectorAll('string'), item => item.textContent)).toEqual(expect.arrayContaining(['en', 'ko']));
});
it.each([
  ['en-US', null], ['ko-KR', 'en'], ['de-DE', 'invalid'], ['en-GB', new Error('storage blocked')],
] as const)('uses English before modules load for %s with preference %s', (browser, stored) => {
  launch(browser, stored);
  expect(document.documentElement.lang).toBe('en');
  expect(document.querySelector('#app p')!.textContent).toBe('Starting Folio…');
  vi.advanceTimersByTime(30000);
  const details = document.querySelector('textarea')!;
  expect(details.getAttribute('aria-label')).toBe('Startup error details');
  expect(details.value).toContain('timed out');
  expect(document.body.textContent).not.toMatch(/[가-힣]/);
  expect(Array.from(document.querySelectorAll('button'), button => button.textContent)).toEqual(['Copy error details', 'Try again']);
  document.querySelector('button')!.click();
  expect(document.querySelector('button')!.textContent).toBe('Copy the selected text');
});
it('shows a copyable error when an entry module fails, without interpreting its text as HTML', () => {
  launch('en-US', 'ko');
  expect(document.documentElement.lang).toBe('ko');
  expect(document.querySelector('#app p')!.textContent).toBe('실행 준비 중…');
  window.dispatchEvent(new ErrorEvent('error', { message: '<img src=x onerror=alert(1)> syntax failure' }));
  const details = document.querySelector('textarea')!;
  expect(details.value).toContain('<img src=x onerror=alert(1)> syntax failure');
  expect(details.readOnly).toBe(true);
  expect(document.querySelector('img')).toBeNull();
  expect(document.querySelectorAll('button')).toHaveLength(2);
});
it('reports a stalled launch and ignores missing images', () => {
  launch();
  const image = document.createElement('img');
  document.body.append(image);
  image.dispatchEvent(new Event('error', { bubbles: false }));
  expect(document.querySelector('textarea')).toBeNull();
  vi.advanceTimersByTime(30000);
  expect(document.querySelector('textarea')!.value).toContain('시간이 초과');
});
it('leaves the running editor and unsaved content untouched after startup succeeds', () => {
  launch();
  window.dispatchEvent(new Event('officer-startup-ready'));
  document.querySelector('#app')!.textContent = '저장하지 않은 사용자 문서';
  window.dispatchEvent(new ErrorEvent('error', { message: 'later unrelated error' }));
  vi.advanceTimersByTime(60000);
  expect(document.querySelector('#app')!.textContent).toBe('저장하지 않은 사용자 문서');
});

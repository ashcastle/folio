import { isTauri } from '@tauri-apps/api/core';
export function isAndroid(): boolean { return isTauri() && /Android/i.test(navigator.userAgent); }
// Native macOS owns Cmd+Q. Browsers and mobile apps keep their own shortcuts.
export function useDesktopCtrlQuit(): boolean {
  return isTauri() && !/Mac|iPad|iPhone/i.test(navigator.platform) && !isAndroid() &&
    !document.documentElement.classList.contains('android');
}
// Set once by the build. A source checkout without engine packs still supports all document editors.
declare const __OFFICER_STUDIO__: boolean;
export function hasStudio(packed = __OFFICER_STUDIO__): boolean { return packed && !isAndroid(); }
export function installMobileLayout(): void {
  if (!isAndroid()) return;
  document.documentElement.classList.add('android');
  const viewport = window.visualViewport;
  const resize = () => document.documentElement.style.setProperty('--viewport-height', `${viewport?.height ?? window.innerHeight}px`);
  viewport?.addEventListener('resize', resize);
  resize();
}

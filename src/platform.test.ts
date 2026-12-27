// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
const native=vi.hoisted(()=>({value:true}));
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>native.value}));
import { hasStudio, isAndroid, installMobileLayout } from './platform';
afterEach(()=>{native.value=true;vi.restoreAllMocks();document.documentElement.className='';document.documentElement.removeAttribute('style');});
describe('Android platform boundaries',()=>{
  it('offers Studio only in a complete desktop or web build',()=>{
    vi.spyOn(navigator,'userAgent','get').mockReturnValue('Macintosh');
    expect(hasStudio(false)).toBe(false);
    expect(hasStudio(true)).toBe(true);
    vi.spyOn(navigator,'userAgent','get').mockReturnValue('Android');
    expect(hasStudio(true)).toBe(false);
    native.value=false;
    expect(hasStudio(true)).toBe(true);
  });
  it('does not disable desktop features for a mobile browser preview',()=>{
    vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 Android');native.value=false;
    expect(isAndroid()).toBe(false);installMobileLayout();expect(document.documentElement.classList.contains('android')).toBe(false);
  });
  it('uses the visible keyboard viewport for native Android',()=>{
    vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 16)');
    const viewport=new EventTarget() as EventTarget & {height:number};viewport.height=420;
    vi.stubGlobal('visualViewport',viewport);installMobileLayout();expect(isAndroid()).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--viewport-height')).toBe('420px');
    viewport.height=260;viewport.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--viewport-height')).toBe('260px');vi.unstubAllGlobals();
  });
  it('leaves the desktop layout untouched',()=>{
    vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Macintosh)');
    installMobileLayout();expect(isAndroid()).toBe(false);expect(document.documentElement.className).toBe('');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordOfficerTiming, yieldForLoadProgress } from './studio/src/core/load-progress';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();document.documentElement.removeAttribute('data-officer-load-ms');document.documentElement.removeAttribute('data-officer-load-phases');});

describe('Officer HWP loading progress',()=>{
  it('embedded loading does not wait for offscreen animation frames or timeout fallbacks',async()=>{
    vi.useFakeTimers();const raf=vi.fn();vi.stubGlobal('requestAnimationFrame',raf);
    for(let stage=0;stage<10;stage++)await yieldForLoadProgress(true);
    expect(raf).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });

  it('standalone loading paints twice and cancels its fallback when visible',async()=>{
    vi.useFakeTimers();const frames:FrameRequestCallback[]=[];
    vi.stubGlobal('requestAnimationFrame',vi.fn((callback:FrameRequestCallback)=>{frames.push(callback);return frames.length;}));
    const cancel=vi.fn();vi.stubGlobal('cancelAnimationFrame',cancel);
    let finished=false;const pending=yieldForLoadProgress(false).then(()=>{finished=true;});
    frames[0](0);await Promise.resolve();expect(finished).toBe(false);
    frames[1](16);await pending;
    expect(finished).toBe(true);expect(vi.getTimerCount()).toBe(0);expect(cancel.mock.calls).toEqual([[1],[2]]);
  });

  it('standalone loading remains bounded when a hidden document receives no frames',async()=>{
    vi.useFakeTimers();vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));const cancel=vi.fn();vi.stubGlobal('cancelAnimationFrame',cancel);
    let finished=false;const pending=yieldForLoadProgress(false).then(()=>{finished=true;});
    await vi.advanceTimersByTimeAsync(49);expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);await pending;
    expect(finished).toBe(true);expect(vi.getTimerCount()).toBe(0);expect(cancel).toHaveBeenCalledWith(1);
  });

  it('records millisecond phases without storing a document name or document content',()=>{
    recordOfficerTiming('load',125.789,{protectionMs:5.15,parseRenderMs:120.639});
    expect(document.documentElement.getAttribute('data-officer-load-ms')).toBe('125.8');
    expect(JSON.parse(document.documentElement.getAttribute('data-officer-load-phases')!)).toEqual({protectionMs:5.2,parseRenderMs:120.6});
  });
});

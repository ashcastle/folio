import { afterEach, expect, it, vi } from 'vitest';
import { dismissMobileLayer } from './mobile-back';

afterEach(() => document.body.replaceChildren());
it('lets a visible child editor dismiss its own canvas menu on Android Back', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const rects = vi.spyOn(frame, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
  const hide = vi.fn((event: Event) => event.preventDefault());
  frame.contentDocument!.addEventListener('folio:dismiss-menu', hide, {once:true});
  expect(dismissMobileLayer()).toBe(false);
  expect(hide).not.toHaveBeenCalled();
  rects.mockReturnValue([new DOMRect(0,0,390,600)] as unknown as DOMRectList);
  expect(dismissMobileLayer()).toBe(true);
  expect(hide).toHaveBeenCalledTimes(1);
  expect(dismissMobileLayer()).toBe(false);
});

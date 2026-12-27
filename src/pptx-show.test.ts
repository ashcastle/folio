import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPresentation, addTitleSlide, getSlides, getSlideShapes, setCustomShows, getSlideShowProperties,
  setSlideHidden, setSlideNotes, setSlideShowProperties, setSlideTransition, setShapeAnimation,
} from '@office-kit/pptx';
import { openSlideShow, showClock, slideGraphic, slideShowPlan, type SlideShowMode } from './pptx-show';
import { pptxCommandFields, pptxGeometryOption } from './pptx-command-fields';

function deckOf(...titles: string[]) {
  const deck = createPresentation();
  for (const title of titles) addTitleSlide(deck, title);
  return deck;
}
const key = (key: string, code = '') => window.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles:true, cancelable:true }));

describe('슬라이드 쇼', () => {
  const done = vi.fn(), error = vi.fn();
  let cancel: (() => void) | undefined;
  beforeEach(({onTestFinished}) => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      font: '12px sans-serif', measureText: (text:string) => ({width: text.length * 6, actualBoundingBoxAscent: 9, actualBoundingBoxDescent: 3}),
    } as unknown as CanvasRenderingContext2D);
    const proto = HTMLDialogElement.prototype;
    for (const method of ['showModal','close'] as const) {
      if (proto[method]) continue;
      Object.defineProperty(proto, method, {configurable:true, value(this:HTMLDialogElement) { this.open = method === 'showModal'; }});
      onTestFinished(() => { Reflect.deleteProperty(proto, method); });
    }
  });
  afterEach(() => {
    cancel?.(); cancel = undefined;
    expect(error).not.toHaveBeenCalled();
    // jsdom queues a paint on focus. Let it finish before testing the
    // presentation's timeouts (minimum 100 ms) and 500 ms clock.
    vi.advanceTimersByTime(40);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });
  function show(deck: ReturnType<typeof createPresentation>, mode: SlideShowMode = 'start', index = 0) {
    cancel = openSlideShow(deck, mode, index, done, error);
    expect(error).not.toHaveBeenCalled();
    return document.querySelector<HTMLDialogElement>('.pptx-show')!;
  }
  function text(dialog: HTMLDialogElement, selector='.pptx-screen') {
    return dialog.querySelector(selector)!.shadowRoot!.textContent;
  }
  it('uses 1-based inclusive bounds, skips hidden slides and retains custom order including repeats', () => {
    const deck = deckOf('가','나','다','라');
    const [s1, s2, s3] = getSlides(deck);
    setSlideHidden(s2, true);
    setSlideShowProperties(deck, {...getSlideShowProperties(deck), slides:{ kind:'range', start:2, end:4 }});
    expect(slideShowPlan(deck, 'current', 1)).toMatchObject({sequence:[2,3],start:0});
    expect(slideShowPlan(deck, 'current', 3).start).toBe(1);
    setCustomShows(deck,[{id:7, name:'발표',slides:[s3,s1,s2,s3]}]);
    setSlideShowProperties(deck, {...getSlideShowProperties(deck), slides:{kind:'customShow',id:7}, loop:true});
    expect(slideShowPlan(deck, 'presenter', 0)).toMatchObject({sequence:[2,0,2],start:1,loop:true});
    expect(slideShowPlan(deck,'rehearse',0).loop).toBe(false);
    setSlideHidden(s1,true); setSlideHidden(s3,true);
    expect(() => slideShowPlan(deck,'start',0)).toThrow('재생할 슬라이드');
  });
  it('shows the current and next slides, renders plain notes, and retains the deck on exit', () => {
    const deck = deckOf('하나','둘','셋');
    const [a,b] = getSlides(deck);
    setSlideNotes(b, '검토 <b>안전</b> & 확인');
    const dialog = show(deck, 'presenter', 1);
    expect(text(dialog)).toContain('둘');
    expect(text(dialog,'.pptx-next-slide')).toContain('셋');
    expect(dialog.querySelector('.pptx-notes')?.textContent).toBe('검토 <b>안전</b> & 확인');
    expect(dialog.querySelector('.pptx-notes b')).toBeNull();
    key('Home'); expect(text(dialog)).toContain('하나');
    key('End'); expect(text(dialog)).toContain('셋');
    key('PageUp'); expect(text(dialog)).toContain('둘');
    key('b','KeyB'); expect(dialog.classList.contains('blank')).toBe(true);
    key(' '); expect(text(dialog)).toContain('둘');
    key('Escape'); expect(dialog.isConnected).toBe(false);
    expect(done).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(getSlides(deck)[0]).toBe(a);
    expect(key('PageDown')).toBe(true);
  });
  it('respects click and timing settings and cancels a pending advance on disposal', () => {
    const deck = deckOf('첫 장','다음 장');
    const [first] = getSlides(deck);
    setSlideShowProperties(deck,{...getSlideShowProperties(deck),useTimings:true,loop:true});
    setSlideTransition(first,{effect:'none',advanceOnClick:false,advanceAfterMs:1200});
    const dialog=show(deck);
    dialog.querySelector<HTMLElement>('.pptx-screen')!.click();
    vi.advanceTimersByTime(1199);
    expect(text(dialog)).toContain('첫 장');
    vi.advanceTimersByTime(1); expect(text(dialog)).toContain('다음 장');
    key('ArrowRight'); expect(text(dialog)).toContain('첫 장');
    cancel?.();
    vi.advanceTimersByTime(2400);
    expect(dialog.isConnected).toBe(false);
    expect(done).not.toHaveBeenCalled();
  });
  it('steps through slide builds before moving; reverses with the left arrow', () => {
    const deck=deckOf('단계','끝');
    const first=getSlides(deck)[0];
    setShapeAnimation(getSlideShapes(first)[0], {effect:'appear'});
    setSlideShowProperties(deck, {...getSlideShowProperties(deck),showAnimation:true});
    const dialog=show(deck);
    expect(dialog.querySelector('.pptx-screen')!.shadowRoot!.querySelector('[data-pptx-shape-id]')).toBeTruthy();
    key('ArrowRight'); expect(text(dialog)).toContain('단계');
    key('ArrowLeft'); key('ArrowRight'); expect(text(dialog)).toContain('단계');
    key('ArrowRight'); expect(text(dialog)).toContain('끝');
    key(' '); expect(done).toHaveBeenCalledTimes(1);
  });
  it('sums time across revisits and returns original slide indices to the confirmation dialog', () => {
    const deck = deckOf('도입','생략','본론');
    const [first,hidden] = getSlides(deck);
    setSlideHidden(hidden,true);
    setSlideTransition(first,{effect:'none',advanceAfterMs:500});
    const dialog=show(deck,'rehearse');
    vi.advanceTimersByTime(1050);
    key('PageDown'); expect(text(dialog)).toContain('본론');
    vi.advanceTimersByTime(520);
    key('ArrowLeft'); vi.advanceTimersByTime(300); key('Escape');
    expect(done).toHaveBeenCalledExactlyOnceWith([{slide:0,ms:1350},{slide:2,ms:520}]);
    expect(showClock(3661000)).toBe('01:01:01');
  });
  it('keeps local paint and rejects embedded content, external URLs, and events', () => {
    const {graphic} = slideGraphic('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><defs><linearGradient id="here"/></defs><rect fill="url(#here)" onclick="x()"/><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">gone</div></foreignObject><image href="https://example.invalid/pic"/><script>gone</script><text>한글</text></svg>');
    expect(graphic.textContent).toBe('한글');
    expect(graphic.querySelector('rect')?.getAttribute('fill')).toBe('url(#here)');
    expect(graphic.querySelector('foreignObject,script,[onclick],[href]')).toBeNull();
  });
});
describe('도형과 글상자 입력', () => {
  const definition = {params:[{name:'slide'},{name:'opts',kind:'unknown'}]};
  it('uses the existing gallery order, Korean field names, and correct initial EMUs', () => {
    const shapes = pptxCommandFields('addSlideShape',definition,[{shapes:['rect','ellipse','rect']}]);
    expect(shapes?.params[1]).toMatchObject({label:'도형 설정',initialValue:{preset:'rect',x:360000,w:1800000}});
    const fields=(shapes?.params[1] as {fields?:Array<{label:string;enumValues?:string[]}>}).fields!;
    expect(fields.every(f=>/[가-힣]/.test(f.label))).toBe(true);
    expect(fields[0].enumValues).toEqual(['rect','ellipse']);
    expect(pptxGeometryOption('textAnchor','ctr',()=> '')).toBe('가운데');
    expect(pptxCommandFields('addSlideTextBox',definition,[])?.params[1]).toMatchObject({label:'텍스트 상자 설정',initialValue:{w:2880000}});
    expect(pptxCommandFields('addSlideImage',definition,[])).toBe(definition);
    expect(definition.params[1]).toEqual({name:'opts',kind:'unknown'});
  });
});

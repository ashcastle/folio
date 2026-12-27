import {label as uiLabel,language} from './ui-language';
import DOMPurify from 'dompurify';
import {
  getCustomShows, getSlideAnimations, getSlideNotes, getSlideShowProperties,
  getSlideTransition, getSlides, isSlideHidden, type PresentationData, type SlideData,
} from '@office-kit/pptx';
import { createAnimationPlayer } from '@office-kit/pptx-editor/internal/animation-player';
import { prepareSlideSvg } from './pptx-codec';
import { renderSlideToSvg } from './pptx-render';
import './pptx-show.css';

export type SlideShowMode = 'start' | 'current' | 'presenter' | 'rehearse' | 'reading';
export type SlideTiming = { slide: number; ms: number };

export function slideShowPlan(deck: PresentationData, mode: SlideShowMode, current: number) {
  const slides = getSlides(deck), settings = getSlideShowProperties(deck);
  const choice = settings.slides;
  let sequence = slides.map((_, index) => index);
  if (choice.kind === 'range') {
    sequence = sequence.filter(i => i + 1 >= choice.start && i + 1 <= choice.end);
  } else if (choice.kind === 'customShow') {
    const show = getCustomShows(deck).find(entry => entry.id === choice.id);
    const positions = new Map(slides.map((slide, i) => [slide, i]));
    // Repeated slides in a custom show are distinct stops.
    sequence = show?.slides.map(slide => positions.get(slide) ?? -1) ?? [];
  }
  sequence = sequence.filter(i => i >= 0 && !isSlideHidden(slides[i]));
  if (!sequence.length) throw Error(uiLabel('재생할 슬라이드가 없습니다. 슬라이드 쇼 범위와 숨김 설정을 확인하세요.'));
  const fromCurrent = mode === 'current' || mode === 'presenter' || mode === 'reading';
  let start = fromCurrent ? sequence.indexOf(current) : 0;
  if (start < 0 && choice.kind !== 'customShow') start = sequence.findIndex(i => i > current);
  return {
    slides, sequence, start: Math.max(0, start), settings,
    loop: mode !== 'rehearse' && (settings.loop || settings.mode.kind === 'kiosk'),
  };
}

// Only renderer-generated SVG goes into each shadow tree. Apply the print
// allowlist to URLs first, then strip non-SVG markup before attaching any nodes.
export function slideGraphic(source: string) {
  const { root, fallback } = prepareSlideSvg(source);
  const graphic = document.importNode(root, true);
  DOMPurify.sanitize(graphic, {
    IN_PLACE: true, USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['a', 'style', 'foreignObject', 'animate', 'animateMotion', 'animateTransform', 'set'],
    FORBID_ATTR: ['tabindex', 'autofocus'],
  });
  graphic.setAttribute('width', '100%');
  graphic.setAttribute('height', '100%');
  graphic.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  return { graphic, fallback };
}

const pad = (v: number) => String(v).padStart(2, '0');
export function showClock(elapsedMs: number) {
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':');
}

export function openSlideShow(deck: PresentationData, mode: SlideShowMode, index: number,
  onExit: (timings?: SlideTiming[]) => void, onFailure: (error: unknown) => void) {
  const { slides, sequence, start, settings, loop } = slideShowPlan(deck, mode, index);
  const rehearsal = mode === 'rehearse', presenter = mode === 'presenter' || rehearsal;
  const dialog = document.createElement('dialog');
  dialog.className = 'pptx-show';
  dialog.dataset.mode = mode;
  dialog.setAttribute('aria-label', uiLabel(rehearsal ? '예행 연습' : presenter ? '발표자 보기' : '슬라이드 쇼'));
  function node<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, cls: string, text = '') {
    const el = document.createElement(tag);
    el.className = 'pptx-' + cls;
    el.textContent = uiLabel(text);
    parent.append(el);
    return el;
  }
  const stage = node(dialog, 'div', 'screen');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'img');
  const screen = stage.attachShadow({ mode: 'open' });
  const aside = node(dialog, 'aside', 'speaker');
  aside.hidden = !presenter;
  const clock = node(aside, 'div', 'clock');
  clock.setAttribute('role', 'timer');
  const nextLabel = node(aside, 'strong', 'next-label');
  const preview = node(aside, 'div', 'next-slide').attachShadow({ mode: 'open' });
  node(aside, 'strong', 'notes-label', '발표자 노트');
  const notes = node(aside, 'div', 'notes');
  notes.tabIndex = 0;
  const controls = node(dialog, 'footer', 'show-controls');
  const counter = node(controls, 'span', 'position');
  counter.setAttribute('aria-live', 'polite');
  const message = node(controls, 'span', 'playback-status');
  function button(id: string, label: string, title: string, fn: () => void) {
    const control = node(controls, 'button', 'show-button', label);
    control.type = 'button';
    control.dataset.show = id;
    control.title = uiLabel(title);
    control.addEventListener('click', fn);
    return control;
  }
  const previous = button('previous', '이전', '이전 단계 (←)', () => move(-1));
  const next = button('next', '다음', '다음 단계 (→)', () => move(1));
  const black = button('blank', '화면 끄기', '검은 화면 전환 (B)', toggleBlack);
  black.setAttribute('aria-pressed', 'false');
  button('close', rehearsal ? '연습 종료' : '종료', '편집 화면으로 돌아가기 (Esc)', () => finish());
  let position = start, closed = false, blank = false, timer = 0, automatic = 0, idle = 0;
  let player: ReturnType<typeof createAnimationPlayer> | undefined;
  let began = performance.now(), entered = began;
  const durations = new Map<number, number>();
  const following = () => position + 1 < sequence.length ? position + 1 : loop ? 0 : -1;
  const current = () => slides[sequence[position]];
  const render = (slide: SlideData) => slideGraphic(renderSlideToSvg(deck, slide));
  function updateClock() {
    const now = performance.now();
    clock.textContent = language()==='en'?`Total ${showClock(now - began)} · Slide ${showClock(now - entered)}`:`전체 ${showClock(now - began)} · 현재 ${showClock(now - entered)}`;
  }
  function record() {
    if (!rehearsal) return;
    const slide = sequence[position];
    durations.set(slide, (durations.get(slide) ?? 0) + performance.now() - entered);
  }
  function finish(cancel = false) {
    if (closed) return;
    closed = true;
    clearInterval(timer); clearTimeout(automatic); clearTimeout(idle);
    player?.dispose();
    window.removeEventListener('keydown', keydown, true);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (cancel) return;
    record();
    onExit(rehearsal ? [...durations].map(([slide, ms]) => ({ slide, ms: Math.max(1, Math.round(ms)) })) : undefined);
  }
  function wake() {
    clearTimeout(idle);
    dialog.classList.remove('quiet');
    if (!presenter && mode !== 'reading') idle = window.setTimeout(() => dialog.classList.add('quiet'), 2400);
  }
  function schedule() {
    clearTimeout(automatic);
    if (closed || blank || rehearsal || !settings.useTimings || player?.pending || player?.running || following() < 0) return;
    const delay = getSlideTransition(current())?.advanceAfterMs;
    if (delay != null && Number.isFinite(delay) && delay >= 0) {
      automatic = window.setTimeout(() => go(following()), Math.min(2147483647, Math.max(100, delay)));
    }
  }
  function toggleBlack() {
    blank = !blank;
    dialog.classList.toggle('blank', blank);
    black.textContent = uiLabel(blank ? '화면 켜기' : '화면 끄기');
    black.setAttribute('aria-pressed', String(blank));
    wake(); schedule();
  }
  function go(to: number, backwards = false) {
    if (closed || to >= sequence.length || to < 0) return;
    try {
      if (screen.childElementCount) record();
      position = to;
      clearTimeout(automatic);
      player?.dispose(); player = undefined;
      const slide = current();
      const { graphic, fallback } = render(slide);
      screen.replaceChildren(graphic);
      const number = sequence[position] + 1;
      counter.textContent = `${position + 1} / ${sequence.length}`;
      stage.setAttribute('aria-label', language()==='en'?`Slide ${number}`:`슬라이드 ${number}`);
      if (presenter) {
        notes.textContent = getSlideNotes(slide)?.trim() || uiLabel('작성된 노트가 없습니다.');
        notes.scrollTop = 0;
        const after = following();
        nextLabel.textContent = after < 0 ? uiLabel('마지막 슬라이드') : `${uiLabel('다음 슬라이드')} · ${sequence[after] + 1}`;
        preview.host.toggleAttribute('hidden', after < 0);
        preview.replaceChildren();
        if (after >= 0) preview.append(render(slides[sequence[after]]).graphic);
      }
      function update() {
        previous.disabled = !loop && !position && !player?.cursor;
        next.textContent = uiLabel(following() < 0 && !player?.pending ? '마침' : '다음');
        schedule();
      }
      if (settings.showAnimation) {
        const steps = getSlideAnimations(slide);
        if (steps.length) {
          player = createAnimationPlayer({
            root: screen, steps, reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches, onChange: update,
          });
          if (backwards) player.finish(); else player.reset();
        }
      }
      message.textContent = [fallback && uiLabel('일부 개체를 간단히 표시합니다.'), player?.unsupported.length && uiLabel('일부 효과를 건너뜁니다.')].filter(Boolean).join(' ');
      entered = performance.now();
      if (presenter) updateClock();
      update();
    } catch (error) {
      finish(true); onFailure(error);
    }
  }
  function move(step: -1 | 1) {
    if (closed) return;
    if (blank) { toggleBlack(); return; }
    if (step === 1) {
      if (player?.advance()) return;
      if (following() < 0) finish(); else go(following());
    } else if (!player?.back() && (loop || position > 0)) {
      go(position ? position - 1 : sequence.length - 1, true);
    }
  }
  function keydown(event: KeyboardEvent) {
    if (closed || !dialog.open || event.isComposing || event.keyCode === 229) return;
    const key = event.key;
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (key === 'Tab') { wake(); return; }
    if ((key === 'Enter' || key === ' ') && event.target instanceof HTMLButtonElement) return;
    if (event.target === notes && ['PageUp', 'PageDown', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    const action: (() => void) | undefined =
      key === 'Escape' ? () => finish() :
      key === 'Home' ? () => go(0) : key === 'End' ? () => go(sequence.length - 1) :
      event.code === 'KeyB' ? toggleBlack :
      ['PageDown','ArrowRight','ArrowDown','Enter',' '].includes(key) ? () => move(1) :
      ['PageUp','ArrowLeft','ArrowUp','Backspace'].includes(key) ? () => move(-1) : undefined;
    if (action) {
      event.stopImmediatePropagation(); event.preventDefault();
      if (!event.repeat || key.startsWith('Arrow')) action();
    }
  }
  let swipe: { x: number; y: number; id: number } | undefined;
  let ignoreClickUntil = 0;
  stage.onpointerdown = e => {
    if (e.isPrimary && e.pointerType === 'touch') swipe = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  stage.onpointercancel = () => { swipe = undefined; };
  stage.onpointerup = e => {
    if (swipe?.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    swipe = undefined;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      ignoreClickUntil = performance.now() + 420;
      move(dx < 0 ? 1 : -1);
    }
  };
  stage.onclick = () => {
    if (performance.now() >= ignoreClickUntil && (blank || getSlideTransition(current())?.advanceOnClick !== false)) move(1);
  };
  dialog.onpointermove = wake;
  dialog.oncancel = e => { e.preventDefault(); finish(); };
  dialog.onclose = () => finish();
  document.body.append(dialog);
  try {
    dialog.showModal();
    stage.focus();
    window.addEventListener('keydown', keydown, true);
    go(start);
    if (!closed) {
      began = entered;
      if (presenter) { updateClock(); timer = window.setInterval(updateClock, 500); }
      wake();
    }
  } catch (error) { finish(true); throw error; }
  return () => finish(true);
}

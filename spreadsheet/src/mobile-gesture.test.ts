import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {installSheetTouch, guardSheetKeyboard} from './mobile-gesture';

let grid: HTMLCanvasElement, other: HTMLCanvasElement;
let stop: () => void;
const events: string[] = [];
const scroll = vi.fn();
beforeEach(() => {
  grid = document.createElement('canvas');
  other = document.createElement('canvas');
  document.body.append(grid, other);
  vi.spyOn(grid, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 20, 360, 500));
  events.length = 0;
  scroll.mockClear();
  for (const el of [grid, other]) {
    for (const type of ['pointerdown','pointermove','pointerup','pointercancel']) {
      el.addEventListener(type, e => {
        const p = e as PointerEvent;
        events.push([p.type, p.button, p.clientX, p.clientY].join(' '));
      });
    }
  }
  stop = installSheetTouch(window, () => grid, scroll);
});
afterEach(() => {
  stop();
  grid.remove();
  other.remove();
  vi.restoreAllMocks();
});

function fire(type: string, x: number, y: number, time: number, options: PointerEventInit = {}, target: HTMLElement = grid) {
  const e = new PointerEvent(type, {pointerType:'touch', pointerId:8, isPrimary:true,
    bubbles:true, cancelable:true, clientX:x, clientY:y, button: type === 'pointermove' ? -1 : 0,
    buttons: type==='pointerdown'||type==='pointermove'?1:0, ...options});
  Object.defineProperty(e, 'timeStamp', {value:time});
  target.dispatchEvent(e);
}

it('scrolls a finger swipe without activating, editing or expanding the selected cells', () => {
  fire('pointerdown',110,300,10);
  fire('pointermove',112,297,25);
  expect(scroll).not.toHaveBeenCalled();
  fire('pointermove',113,260,85);
  fire('pointermove',117,216,540);
  fire('pointerup',116,216,610);
  expect(scroll.mock.calls).toEqual([[0,40],[0,44]]);
  expect(events).toEqual([]);
});
it('retains horizontal swipes and deliberate diagonal movement', () => {
  fire('pointerdown',203,301,0);
  fire('pointermove',134,305,81);
  fire('pointerup',134,305,112);
  fire('pointerdown',138,305,311);
  fire('pointermove',184,355,400);
  fire('pointerup',184,355,501);
  expect(scroll.mock.calls).toEqual([[69,0],[-46,-50]]);
  expect(events).toEqual([]);
});
it('delivers a single matching press and release for each tap, including a double tap', () => {
  for (const t of [0,201]) {
    fire('pointerdown',121,141,t);
    fire('pointermove',122,142,t+35);
    fire('pointerup',121,141,t+64);
  }
  expect(events).toEqual(['pointerdown 0 121 141','pointerup 0 121 141','pointerdown 0 121 141','pointerup 0 121 141']);
  expect(scroll).not.toHaveBeenCalled();
});
it('starts selection at the original cell when moving after a hold', () => {
  fire('pointerdown',70,111,5);
  fire('pointermove',71,114,340);
  fire('pointermove',71,199,482);
  fire('pointerup',71,199,559);
  expect(events).toEqual(['pointerdown 0 70 111','pointermove -1 71 199','pointerup 0 71 199']);
  expect(scroll).not.toHaveBeenCalled();
});
it('opens the cell menu with a stationary long press, never after a swipe', () => {
  fire('pointerdown',125,309,0);
  fire('pointerup',125,309,580);
  expect(events).toEqual(['pointerdown 2 125 309','pointerup 2 125 309']);
  expect(scroll).not.toHaveBeenCalled();
});
it('ignores cancellation and a second finger without synthesizing a tap', () => {
  fire('pointerdown',70,111,1);
  fire('pointercancel',70,111,100);
  fire('pointerdown',70,111,301);
  fire('pointerdown',140,199,340,{pointerId:9,isPrimary:false});
  fire('pointermove',170,222,395);
  fire('pointerup',140,199,402,{pointerId:9,isPrimary:false});
  fire('pointerup',170,222,410);
  expect(events).toEqual([]);
  expect(scroll).not.toHaveBeenCalled();
});
it('consumes the rest of a second contact when the first finger lifts first', () => {
  const second = {pointerId:9,isPrimary:false};
  fire('pointerdown',70,111,1);
  fire('pointerdown',140,199,34,second);
  fire('pointerup',70,111,59);
  fire('pointermove',140,222,75,second);
  fire('pointerup',140,222,95,second);
  expect(events).toEqual([]);
  expect(scroll).not.toHaveBeenCalled();
});
it('cancels the pending cell press when a second finger lands on the toolbar', () => {
  const button = document.createElement('button');
  document.body.append(button);
  try {
    const second = {pointerId:9,isPrimary:false};
    const press = vi.fn();
    button.addEventListener('pointerdown',press);
    fire('pointerdown',70,111,1);
    fire('pointerdown',140,8,120,second,button);
    fire('pointerup',70,111,541);
    fire('pointerup',140,8,596,second,button);
    expect(press).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
    expect(scroll).not.toHaveBeenCalled();
  } finally { button.remove(); }
});
it('discards late releases after losing focus and permits a fresh tap with the same ID', () => {
  fire('pointerdown',70,111,1);
  window.dispatchEvent(new Event('blur'));
  fire('pointerup',70,111,90);
  fire('pointerdown',141,200,205);
  fire('pointerup',141,200,264);
  expect(events).toEqual(['pointerdown 0 141 200','pointerup 0 141 200']);
});
it('does not reroute mouse, pen, scrollbar, other canvases or post-disposal events', () => {
  for (const pointerType of ['mouse','pen']) fire('pointerdown',120,200,0,{pointerType});
  fire('pointerdown',349,200,5);
  fire('pointerdown',107,511,12);
  fire('pointerdown',110,110,22,{},other);
  expect(events.length).toBe(5);
  stop();
  fire('pointerdown',120,200,30);
  expect(events.length).toBe(6);
});


it('gives two taps to the sheet before a touch leave resets its double-click detector', () => {
  vi.useFakeTimers();
  try {
    const leave = vi.fn();
    grid.addEventListener('pointerleave', leave);
    fire('pointerdown',109,121,0);
    fire('pointerup',109,121,86);
    fire('pointerleave',109,121,87,{buttons:0});
    vi.advanceTimersByTime(140);
    expect(leave).not.toHaveBeenCalled();
    fire('pointerdown',109,121,215);
    fire('pointerup',109,121,279);
    fire('pointerleave',109,121,280,{buttons:0});
    vi.advanceTimersByTime(400);
    expect(leave).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(leave).toHaveBeenCalledTimes(1);
    fire('pointerleave',109,121,920,{pointerType:'mouse',buttons:0});
    expect(leave).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
it('keeps the hidden sheet input focusable without opening the keyboard for a selection', () => {
  const normal = document.createElement('div'), formula = document.createElement('div');
  normal.id = '__editor_cell';
  formula.id = '__editor_formula';
  formula.inputMode = 'decimal';
  normal.tabIndex=0;
  let state = false;
  const cleanup = guardSheetKeyboard(document, normal.id, () => state);
  document.body.append(normal,formula);
  try {
    normal.focus();
    expect(normal.inputMode).toBe('none');
    expect(document.activeElement).toBe(normal);
    state = true;
    cleanup.refresh();
    expect(normal.hasAttribute('inputmode')).toBe(false);
    expect(formula.inputMode).toBe('decimal');
    state = false;
    cleanup.refresh();
    expect(normal.inputMode).toBe('none');
  } finally {
    cleanup.dispose();
    expect(normal.hasAttribute('inputmode')).toBe(false);
    normal.remove();
    formula.remove();
  }
});

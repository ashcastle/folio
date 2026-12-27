import { afterEach, expect, it, vi } from 'vitest';
import { guardCanvasSelection, guardCanvasPointerLifecycle } from './canvas-selection';
import { readFileSync } from 'node:fs';

it('gives the mobile formula and cell editors a nonzero IME caret box without changing the desktop',()=>{
  const style=document.createElement('style');
  style.textContent=readFileSync('spreadsheet/src/officer.css','utf8');
  document.body.append(style);
  const host=document.createElement('section');
  host.innerHTML='<div id="formula"><div data-u-comp="editor" contenteditable="true"></div></div>'+
    '<div id="sheet-app"><div data-u-comp="editor" contenteditable="true"></div></div>';
  document.body.append(host);
  const inputs=Array.from(host.querySelectorAll('[contenteditable]'));
  for(const input of inputs)expect(getComputedStyle(input).minWidth).not.toBe('1px');
  host.className='officer-mobile';
  for(const input of inputs){
    expect(getComputedStyle(input).minWidth).toBe('1px');
    expect(getComputedStyle(input).minHeight).toBe('1px');
  }
});

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); document.getSelection()?.removeAllRanges(); document.body.innerHTML=''; });
function setup() {
  document.body.innerHTML='<div id="sheet"><canvas data-u-comp="render-canvas"></canvas><input value="한글 수식"><div contenteditable="true">한글 입력</div><button>메뉴</button></div>';
  const root=document.getElementById('sheet')!;
  cleanup=guardCanvasSelection(root);
  return {root,canvas:root.querySelector('canvas')!};
}
it('blocks native canvas selection and secondary-click defaults while preserving engine events', () => {
  const {root,canvas}=setup(); let received=0;
  root.addEventListener('pointerdown',()=>received++);
  for(const type of ['pointerdown','mousedown','contextmenu']) {
    const event=new MouseEvent(type,{button:2,bubbles:true,cancelable:true});
    canvas.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
  }
  expect(received).toBe(1);
  const primary=new MouseEvent('pointerdown',{button:0,bubbles:true,cancelable:true});
  canvas.dispatchEvent(primary);expect(primary.defaultPrevented).toBe(false);
  for(const type of ['selectstart','dragstart']) {
    const event=new Event(type,{bubbles:true,cancelable:true});
    canvas.dispatchEvent(event);expect(event.defaultPrevented).toBe(true);
  }
});
it('finishes canvas gestures outside the canvas, on cancellation, menus, blur and hover without a held button', () => {
  const { root, canvas } = setup(), finish = vi.fn();
  const oldCleanup = cleanup!, release = guardCanvasPointerLifecycle(root, finish);
  cleanup = () => { oldCleanup(); release(); };
  const down = () => canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, buttons: 1, bubbles: true }));
  const endings = [
    () => root.querySelector('button')!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })),
    () => document.dispatchEvent(new Event('pointercancel')),
    () => canvas.dispatchEvent(new Event('lostpointercapture', { bubbles: true })),
    () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    () => canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 3, bubbles: true })),
    () => canvas.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true })),
    () => window.dispatchEvent(new Event('blur')),
    () => canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 0, bubbles: true })),
  ];
  for (const end of endings) { finish.mockClear(); down(); end(); end(); expect(finish).toHaveBeenCalledTimes(1); }
  finish.mockClear(); down();
  canvas.dispatchEvent(new MouseEvent('pointermove', { buttons: 1, bubbles: true }));
  canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
  window.dispatchEvent(new Event('blur'));
  expect(finish).not.toHaveBeenCalled();
  for (const gesture of [{ button: 2, buttons: 2 }, { button: 0, buttons: 1, ctrlKey: true }, {button:0, buttons:3}]) {
    canvas.dispatchEvent(new MouseEvent('pointerdown', { ...gesture, bubbles: true }));
    window.dispatchEvent(new Event('blur'));
  }
  expect(finish).not.toHaveBeenCalled();
  release(); down(); window.dispatchEvent(new Event('blur')); expect(finish).not.toHaveBeenCalled();
});
it('clears an accidental canvas-node selection without clearing editable text selections', () => {
  const {root,canvas}=setup(),selection=document.getSelection()!,range=document.createRange();
  range.selectNode(canvas);selection.addRange(range);
  canvas.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  expect(selection.rangeCount).toBe(0);
  range.selectNodeContents(root.querySelector('[contenteditable]')!);selection.addRange(range);
  canvas.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  expect(selection.toString()).toBe('한글 입력');
  for(const target of [root.querySelector('input')!,root.querySelector('[contenteditable]')!,root.querySelector('button')!]) {
    for(const type of ['pointerdown','contextmenu','selectstart']) {
      const event=new MouseEvent(type,{button:2,bubbles:true,cancelable:true});
      target.dispatchEvent(event);expect(event.defaultPrevented).toBe(false);
    }
  }
});
it('cancels a drag released on the Folio toolbar without committing host coordinates', () => {
  const frame=document.createElement('iframe'); document.body.append(frame);
  const root=frame.contentDocument!.body;
  root.innerHTML='<canvas data-u-comp="render-canvas"></canvas>';
  const canvas=root.querySelector('canvas')!, finish=vi.fn();
  cleanup=guardCanvasPointerLifecycle(root,finish);
  for (const event of [
    new MouseEvent('pointerup',{button:0,buttons:0}),new MouseEvent('pointerdown',{button:2,buttons:2}),
    new MouseEvent('pointermove',{buttons:0}),new Event('blur'),new Event('contextmenu'),
    new KeyboardEvent('keydown',{key:'Escape'}),
  ]) {
    finish.mockClear();
    canvas.dispatchEvent(new MouseEvent('pointerdown',{button:0,buttons:1,bubbles:true}));
    window.dispatchEvent(new MouseEvent('pointermove',{buttons:1}));
    expect(finish).not.toHaveBeenCalled();
    window.dispatchEvent(event);
    window.dispatchEvent(new Event('blur'));
    expect(finish).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0][0].type).not.toBe('pointerup');
  }
});
it('rejects a release from another pointer even on the same canvas', () => {
  const {root,canvas}=setup(), finish=vi.fn(), oldCleanup=cleanup!;
  const release=guardCanvasPointerLifecycle(root,finish);
  cleanup=()=>{oldCleanup();release();};
  for (const [type,id,buttons] of [['pointerdown',7,1],['pointerup',8,0]] as const) {
    canvas.dispatchEvent(Object.assign(new MouseEvent(type,{button:0,buttons,bubbles:true}),{pointerId:id,pointerType:'mouse'}));
  }
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0].type).toBe('pointercancel');
});
it('keeps the first pressed pointer when focus enters the spreadsheet frame from its host', () => {
  const field = document.createElement('input'), frame = document.createElement('iframe');
  document.body.append(field, frame);
  const doc = frame.contentDocument!, root = doc.body;
  root.innerHTML = '<canvas data-u-comp="render-canvas"></canvas>';
  const canvas = root.querySelector('canvas')!, finish = vi.fn();
  const focus = vi.spyOn(doc, 'hasFocus').mockReturnValue(false);
  const release = guardCanvasPointerLifecycle(root, finish);
  cleanup = () => { release(); focus.mockRestore(); };
  const press = () => canvas.dispatchEvent(new MouseEvent('pointerdown', {button:0, buttons:1, bubbles:true}));
  press();
  field.dispatchEvent(new Event('blur'));
  expect(finish).not.toHaveBeenCalled();
  // WebKitGTK blurs the host window before delivering focus to the canvas.
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('blur'));
  canvas.dispatchEvent(new MouseEvent('pointermove', {buttons:1, bubbles:true}));
  expect(finish).not.toHaveBeenCalled();
  canvas.dispatchEvent(new MouseEvent('pointerup', {button:0, buttons:0, bubbles:true}));
  expect(finish).not.toHaveBeenCalled();
  // Real loss of application focus must still balance the next gesture once.
  press();
  focus.mockReturnValue(false);
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('blur'));
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0].type).toBe('pointercancel');
});

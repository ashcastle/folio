import { expect, it } from 'vitest';
import { isPrimarySheetPress, commitsSheetDrag, hasSheetDragDistance, isHeldSheetPointer } from './header-gesture';

function pointer(type: string, options: Partial<PointerEvent> = {}) {
  return { type, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 7, isPrimary: true, pointerType: 'mouse', ...options } as PointerEvent;
}

it('행·열 머리글은 우클릭, Control 클릭, 복수 버튼, 두 번째 터치로 이동하지 않는다', () => {
  for (const options of [{button: 2, buttons: 2}, {button: 1, buttons: 4}, {ctrlKey: true},
    {buttons: 3}, {buttons: 0}, {isPrimary: false, pointerType: 'touch'}]) {
    expect(isPrimarySheetPress(pointer('pointerdown', options))).toBe(false);
  }
});

it.each(['mouse','touch','pen'])('%s로 시작해 같은 포인터를 정상적으로 뗄 때만 이동한다', pointerType => {
  const down = pointer('pointerdown', {pointerType});
  expect(isPrimarySheetPress(down)).toBe(true);
  expect(isHeldSheetPointer(down, pointer('pointermove', {pointerType}))).toBe(true);
  expect(commitsSheetDrag(down, pointer('pointerup', {pointerType}))).toBe(true);
  for (const options of [{buttons: 0}, {buttons: 3}, {pointerId: 9}]) {
    expect(isHeldSheetPointer(down, pointer('pointermove', {pointerType, ...options}))).toBe(false);
  }
  for (const event of [pointer('pointerup', {button: 2}), pointer('pointerup', {pointerId: 8}),
    pointer('pointermove', {button: 0, buttons: 0}), pointer('pointercancel', {buttons: 0}),
    Object.assign(pointer('pointerup', {pointerType}), {officerCancelled: true}), undefined]) {
    expect(commitsSheetDrag(down, event)).toBe(false);
  }
});

it('구획 경계에서 클릭할 때의 미세한 흔들림과 시작점 복귀를 구분한다', () => {
  const down = pointer('pointerdown', {clientX: 100, clientY: 50});
  const at = (x: number, y: number) => pointer('pointermove', {clientX: x, clientY: y});
  expect(hasSheetDragDistance(down, at(99, 50))).toBe(false);
  expect(hasSheetDragDistance(down, at(103, 53))).toBe(false);
  expect(hasSheetDragDistance(down, at(96, 50))).toBe(true);
  expect(hasSheetDragDistance(down, at(100, 54))).toBe(true);
  expect(hasSheetDragDistance(down, at(600, 51), 'row')).toBe(false);
  expect(hasSheetDragDistance(down, at(101, 500), 'column')).toBe(false);
  expect(hasSheetDragDistance(down, at(100, 50))).toBe(false);
  expect(hasSheetDragDistance(pointer('pointerdown', {offsetX:0,offsetY:0}),pointer('pointermove',{offsetX:8,offsetY:0}))).toBe(true);
});

// Adapted from edwardkim/rhwp#10695 (MIT). Work only within the same page.
export interface PageRect {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const SLACK = 0.5;

function covers(a: PageRect, b: PageRect): boolean {
  return a.x <= b.x + SLACK && a.y <= b.y + SLACK
    && a.x + a.width >= b.x + b.width - SLACK
    && a.y + a.height >= b.y + b.height - SLACK;
}

/** 같은 표의 안쪽 표와 중복 상자로 선택 음영이 여러 번 칠해지지 않게 한다. */
export function dropCoveredRects<T extends PageRect>(rects: readonly T[]): T[] {
  const pages = new Map<number, number[]>();
  rects.forEach(({ pageIndex }, i) => {
    const page = pages.get(pageIndex);
    if (page) page.push(i);
    else pages.set(pageIndex, [i]);
  });
  const hidden = new Set<number>();
  for (const page of pages.values()) {
    if (page.length < 2) continue;
    // Compare with retained outer boxes only. Tolerances must not accumulate across a chain.
    page.sort((i, j) => rects[j].width * rects[j].height - rects[i].width * rects[i].height);
    const visible: T[] = [];
    for (const i of page) {
      if (visible.some(outer => covers(outer, rects[i]))) hidden.add(i);
      else visible.push(rects[i]);
    }
  }
  return rects.filter((_, i) => !hidden.has(i));
}

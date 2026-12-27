import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Bundled files are loaded by relative path. Exercise the supply logic without
// requiring a platform font installation or making actual network requests.
const fonts = new Set<FontFace>();
const oldFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  vi.stubGlobal('FontFace', class {
    constructor(readonly name: string, readonly bytes: ArrayBuffer) {}
    async load() { return this; }
  });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:local-font'; }
    static revokeObjectURL() {}
  });
});

afterEach(() => {
  fonts.clear();
  if (oldFonts) Object.defineProperty(document, 'fonts', oldFonts);
  else Reflect.deleteProperty(document, 'fonts');
  document.getElementById('rhwp-web-font-faces')?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('글꼴 별칭은 번들 파일을 한 번만 읽고 외부 주소를 요청하지 않는다 (#8637)', async () => {
  const fetchFile = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }));
  vi.stubGlobal('fetch', fetchFile);
  const { loadWebFonts, getWebFontSupplySnapshot } = await import('./studio/src/core/font-loader');
  await Promise.all([
    loadWebFonts(['함초롬돋움', 'HY그래픽', 'HY중고딕']),
    loadWebFonts(['HY중고딕'], undefined, { disableExternalWebFonts: false }),
  ]);
  expect(fetchFile).toHaveBeenCalledExactlyOnceWith('fonts/NotoSansKR-Regular.woff2', {signal: expect.any(AbortSignal)});
  for (const name of ['HY그래픽', 'HY중고딕']) expect(getWebFontSupplySnapshot(name).status).toBe('loaded');
  expect(getWebFontSupplySnapshot('함초롬돋움').status).not.toBe('loaded');
  expect(fonts.size).toBe(2);
  const style = document.getElementById('rhwp-web-font-faces')?.textContent;
  expect(style).toContain('blob:local-font');
  expect(style).not.toContain('https:');
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('지연된 글꼴은 열기를 멈추지 않고 실패한 별칭도 뒤늦게 등록하지 않는다 (#8637)', async () => {
  let complete!: (value: unknown) => void;
  let signal!: AbortSignal;
  const fetchFile = vi.fn((_file: string, init: {signal: AbortSignal}) => {
    signal = init.signal;
    return new Promise(resolve => { complete = resolve; });
  });
  vi.stubGlobal('fetch', fetchFile);
  const { loadWebFonts, getWebFontSupplySnapshot } = await import('./studio/src/core/font-loader');
  const progress = vi.fn();
  const pending = loadWebFonts(['HY헤드라인M'], progress);
  await vi.advanceTimersByTimeAsync(5001);
  await pending;
  expect(signal.aborted).toBe(true);
  expect(progress).toHaveBeenCalledExactlyOnceWith(1, 1);
  complete({ok: true, arrayBuffer: async () => new ArrayBuffer(4)});
  await vi.advanceTimersByTimeAsync(10);
  await loadWebFonts(['HY견고딕']);
  expect(fetchFile).toHaveBeenCalledTimes(1);
  expect(getWebFontSupplySnapshot('HY헤드라인M').status).toBe('catalogued');
  expect(fonts.size).toBe(0);
});

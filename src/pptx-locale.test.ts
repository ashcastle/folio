import { describe, expect, it } from 'vitest';
import { activePptxAdapterSource } from './pptx-adapter-fixture';
import { localizePptxMenus, pptxFieldLabel, pptxKo, pptxOptionLabel, pptxSearchText, translatePptxKo, translatePptxTableStyle } from './pptx-locale';

describe('PPTX Korean UI vocabulary', () => {
  it('translates known UI labels and ellipses without rewriting unknown strings', () => {
    expect(translatePptxKo('Save As...')).toBe('다른 이름으로 저장…');
    expect(translatePptxKo('New\nSlide')).toBe('새 슬라이드');
    expect(translatePptxKo('font size')).toBe('글자 크기');
    expect(translatePptxKo('Slide {n} of {count}')).toBe('{count}장 중 {n}장');
    expect(translatePptxKo('Draw')).toBe('그리기');
    expect(translatePptxKo('Mixed or inherited')).toBe('혼합 또는 상속');
    expect(translatePptxKo('Font options')).toBe('글꼴 선택');
    expect(translatePptxKo('Line spacing:')).toBe('줄 간격:');
    expect(translatePptxKo('Latin text font')).toBe('영문 글꼴');
    expect(translatePptxKo('Normal')).toBe('기본 보기');
    expect(translatePptxKo('Normal spacing')).toBe('보통');
    expect(translatePptxKo('Aptos')).toBe('Aptos');
    expect(translatePptxKo('My customer document')).toBe('My customer document');
  });
  it('covers the pinned source catalogue, literal translation calls and command labels', () => {
    // The digest is pinned by the adapter. Read only the source keys, never
    // evaluate editor code or treat serialized slide content as a UI string.
    const source = activePptxAdapterSource();
    const block = source.split('\nconst ja = {\n')[1].split('\n};')[0];
    const keys = new Set<string>();
    for (const match of block.matchAll(/^\s*(?:"((?:[^"\\]|\\.)*)"|(\w+)):\s*"/gm)) {
      keys.add(match[2] ?? JSON.parse(`"${match[1]}"`));
    }
    expect(keys.size).toBeGreaterThanOrEqual(2000);
    for (const match of source.matchAll(/\bt\(("(?:[^"\\]|\\.)*")\)/g)) keys.add(JSON.parse(match[1]));
    for (const match of source.matchAll(/\b(?:labelEn|accessibleLabel): ("(?:[^"\\]|\\.)*")/g)) keys.add(JSON.parse(match[1]));
    expect([...keys].filter(key => /[a-z]/i.test(key) && !/[가-힣]/.test(translatePptxKo(key)))).toEqual([]);
    const tokens = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();
    const invalid = Object.entries(pptxKo).filter(([k, v]) => !v.trim() || tokens(k).join() !== tokens(v).join());
    expect(invalid).toEqual([]);
  });
  it('localizes generated captions and ignores unknown labels and inherited object properties', () => {
    expect(translatePptxKo('Insert Row\nAbove')).toBe('위에 행 삽입');
    expect(translatePptxKo('Insert Column Right')).toBe('오른쪽에 열 삽입');
    expect(translatePptxKo('Full Reflection: 8 point offset')).toBe('전체 반사 · 8pt 간격');
    expect(translatePptxKo('Glow: 11 point; Accent color 4')).toBe('네온 11pt · 강조 4');
    expect(translatePptxKo('2.5 Point')).toBe('2.5포인트');
    expect(translatePptxKo('To Bottom-Right')).toBe('오른쪽 아래로');
    for (const key of ['__proto__', 'constructor', 'toString', 'unknown command']) expect(translatePptxKo(key)).toBe(key);
    expect(pptxSearchText('슬라이드에 표 추가'.normalize('NFD'))).toBe('슬라이드에표추가');
    expect(pptxFieldLabel({name: 'x'})).toBe('가로 위치');
    expect(pptxFieldLabel({name: 'x', label: 'Width'})).toBe('너비');
    expect(pptxOptionLabel('x')).toBe('가로축');
    expect(pptxOptionLabel('normal')).toBe('보통');
    expect(pptxOptionLabel('withPrevious')).toBe('이전 효과와 함께');
    expect(pptxOptionLabel('unknownOption')).toBe('unknownOption');
  });
  it('preserves menu IDs, shortcuts and enabled state without mutating upstream trees', () => {
    const original = [{ id: 'file', label: 'File', items: [{ id: 'file/save', label: 'Save', shortcut: '⌘S', disabled: false }, '-', { id: 'nested', label: 'View', children: [{ id: 'zoom', label: 'Zoom...' }] }] }];
    const copy = localizePptxMenus(original);
    expect(original[0].label).toBe('File'); expect(copy[0].label).toBe('파일');
    expect(copy[0].items?.[0]).toEqual({ id: 'file/save', label: '저장', shortcut: '⌘S', disabled: false });
    expect(copy[0].items?.[1]).toBe('-'); expect(localizePptxMenus(original)).toBe(copy);
  });
  it('localizes generated table style names without using the Japanese branch', () => {
    expect(translatePptxTableStyle('Light Style 2 - Accent 3/Accent 4')).toBe('밝게 스타일 2 · 강조 3/4');
    expect(translatePptxTableStyle('No Style, No Grid')).toBe('스타일 없음, 눈금선 없음');
  });
});

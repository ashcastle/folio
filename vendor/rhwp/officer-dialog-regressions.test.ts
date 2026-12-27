import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from './studio/src/core/event-bus';
import { CharShapeDialog } from './studio/src/ui/char-shape-dialog';
import { buildTabSettingsTab, type TabState } from './studio/src/ui/para-shape-tab-builders';
import { ParaShapeDialog } from './studio/src/ui/para-shape-dialog';
import { SectionSettingsDialog } from './studio/src/ui/section-settings-dialog';
import { PageBorderDialog } from './studio/src/ui/page-border-dialog';
import { FormulaDialog } from './studio/src/ui/formula-dialog';
import { CellBorderBgDialog } from './studio/src/ui/cell-border-bg-dialog';
import { TableCellPropsDialog } from './studio/src/ui/table-cell-props-dialog';
import { CanvasKitLayerRenderer } from './studio/src/view/canvaskit-renderer';

// This unit exercises drawing commands before CanvasKit loads its binary.
vi.mock('@/view/canvaskit-wasm-url', () => ({ default: 'canvaskit.wasm' }));

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('한글 편집 도구 회귀', () => {
  const edge = { type: 1, width: 14, color: '#423456' };

  it.each(['image', 'gradient', 'solid', 'none'])('쪽 테두리 편집은 원래 %s 배경과 여백, 첫 쪽 적용 범위를 보존한다 (#10702)', fillType => {
    vi.useFakeTimers();
    const settings = {
      borderFillId: 7, borderLeft: edge, borderTop: edge, borderBottom: edge, borderRight: edge,
      spacingTop: 1234, spacingLeft: 1417, spacingRight: 1418, spacingBottom: 1416, basis: 'paper',
      hideBorder: true, hideFill: false, fillArea: 'border', fillType, fillColor: '#ffffff',
      patternType: 0, patternColor: '#336699',
    };
    const setPageBorderFill = vi.fn();
    const dialog = new PageBorderDialog({getPageBorderFill: () => settings, setPageBorderFill} as never, new EventBus(), 0);
    dialog.show();
    dialog['lineWidthSelect'].value = '15';
    dialog['applyToSides'](['Top']);
    dialog['onConfirm']();
    expect(setPageBorderFill).toHaveBeenLastCalledWith(0, expect.objectContaining({...settings, borderTop: {...edge, width: 15}}));
    expect(document.querySelector<HTMLInputElement>('input[name="page-border-bg"]:checked')?.value).toBe(fillType);
    expect(dialog['bgPatternSelect'].selectedOptions[0].textContent).toBe('가로선');
    expect(dialog['bgPatternSelect'].options[0].value).toBe('-1');
    expect(document.querySelectorAll('input[name$="-kind"]:checked')).toHaveLength(2);
    document.querySelector<HTMLInputElement>('input[name="page-border-apply"][value="all"]')!.click();
    document.querySelector<HTMLInputElement>('input[name="page-fill-apply"][value="exceptFirst"]')!.click();
    dialog['bgNoneRadio'].click();
    dialog['onConfirm']();
    expect(setPageBorderFill).toHaveBeenLastCalledWith(0, expect.objectContaining({fillType: 'none', hideBorder: false, hideFill: true}));
    dialog['bgPatternSelect'].value = '-1';
    dialog['bgPatternSelect'].dispatchEvent(new Event('change'));
    dialog['onConfirm']();
    expect(setPageBorderFill).toHaveBeenLastCalledWith(0, expect.objectContaining({fillType: 'solid', patternType: -1}));
    dialog.hide();
  });

  it.each([CellBorderBgDialog, TableCellPropsDialog])('표의 16단계 테두리 굵기를 기존 선 굵기부터 다시 적용한다 (#10730) %s', type => {
    vi.useFakeTimers();
    const props = {borderLeft: edge, borderRight: edge, borderTop: edge, borderBottom: edge, fillType: 'none'};
    const dialog = new type({getCellOwnProperties: () => props} as never,
      new EventBus(), {sec: 0, ppi: 0, ci: 0}, 0);
    if (dialog instanceof CellBorderBgDialog) {
      dialog.show();
    } else {
      const pane = dialog as TableCellPropsDialog;
      pane['tableProps'] = props as never;
      pane['cellProps'] = props as never;
      pane['buildBorderTab']();
      pane['populateBorderFromTarget']();
    }
    const choices = dialog instanceof CellBorderBgDialog ? dialog['borderWidthSelect'] : dialog['borderWidthSelect'];
    expect(choices.options).toHaveLength(16);
    expect(choices.value).toBe('14');
    expect(choices.options[15].textContent).toBe('5.0mm');
    choices.value = '15';
    if (dialog instanceof CellBorderBgDialog) {
      dialog['applyBorderDir'](0);
      expect(dialog['borderEdits'][0]).toEqual({...edge, width: 15});
      dialog.hide();
    }
  });

  const tableContext = {sec: 0, ppi: 0, ci: 0};
  const borderProps = {borderFillId: 23, borderLeft: edge, borderRight: edge, borderTop: edge, borderBottom: edge,
    fillType: 'image', width: 4000, height: 2000};
  function borderFixture() {
    vi.useFakeTimers();
    const mock = {
      getCellOwnProperties: () => borderProps, getCellProperties: () => borderProps, getTableProperties: () => borderProps,
      getTableDimensions: () => ({rowCount: 2, colCount: 2, cellCount: 3}),
      getCellInfo: (_s: number, _p: number, _c: number, i: number) =>
        ({row: i ? 1 : 0, col: i === 2 ? 1 : 0, rowSpan: 1, colSpan: i === 0 ? 2 : 1}),
      setCellProperties: vi.fn(), setTableProperties: vi.fn(), runInBatch: (run: () => void) => run(),
    };
    return mock;
  }

  it.each(['바깥쪽', '안쪽', '모두'])('병합된 셀을 포함한 모든 셀의 %s에만 선을 적용하고 나머지 서식은 건드리지 않는다', preset => {
    const api = borderFixture();
    const dialog = new CellBorderBgDialog(api as never, new EventBus(), tableContext, 0);
    dialog.show();
    dialog['borderScopeRadios'].find(r => r.value === 'all')!.click();
    dialog['borderWidthSelect'].value = '15';
    Array.from(document.querySelectorAll('button')).find(b => b.textContent === preset)!.click();
    dialog['onConfirm']();
    const outer = [['Left','Right','Top'], ['Left','Bottom'], ['Right','Bottom']];
    expect(api.setCellProperties).toHaveBeenCalledTimes(3);
    api.setCellProperties.mock.calls.forEach((args, i) => {
      const props = args[4];
      expect(args[3]).toBe(i);
      for (const side of ['Left', 'Right', 'Top', 'Bottom']) {
        if (preset === '모두' || (preset === '바깥쪽') === outer[i].includes(side)) {
          expect(props['border' + side]).toEqual({...edge, width: 15});
        } else expect(props).not.toHaveProperty('border' + side);
      }
      for (const key of ['fillType','borderFillId','diagonalLine']) expect(props).not.toHaveProperty(key);
    });
    dialog.hide();
  });

  it('표 속성에서 크기만 수정할 때 표와 셀의 배경·선을 다시 지정하지 않는다', () => {
    const api = borderFixture();
    const dialog = new TableCellPropsDialog(api as never, new EventBus(), tableContext, 0, 'table');
    dialog.show();
    dialog['onConfirm']();
    const written = [api.setTableProperties.mock.calls[0][3], api.setCellProperties.mock.calls[0][4]];
    for (const props of written) {
      for (const key of ['borderLeft', 'borderTop', 'fillType', 'borderFillId']) expect(props).not.toHaveProperty(key);
    }
    dialog.hide();
  });

  it('셀의 선 모양 바로 적용은 활성 방향만 갱신하고 가로선은 숨기지 않는다', () => {
    const api = borderFixture();
    const dialog = new CellBorderBgDialog(api as never, new EventBus(), tableContext, 0);
    dialog.show();
    expect(dialog['bgPatternTypeSelect'].options[1].value).toBe('0');
    expect(dialog['bgPatternTypeSelect'].options[1].hidden).toBe(false);
    dialog['applyBorderDir'](2);
    dialog['borderApplyImmediateCheck'].click();
    dialog['borderWidthSelect'].value = '15';
    dialog['borderWidthSelect'].dispatchEvent(new Event('change'));
    dialog['onConfirm']();
    const props = api.setCellProperties.mock.calls[0][4];
    expect(props.borderTop.width).toBe(15);
    expect(props).not.toHaveProperty('borderBottom');
    dialog.hide();
  });

  it('탭 40pt를 조판 좌표 8000으로 읽고 중복 없이 12.5pt를 추가한다 (#7670)', () => {
    const state: TabState = {currentTabStops: [{position: 8000, type: 0, fill: 0}], deletedTabStops: [], selectedTabIndex: -1};
    const panel = buildTabSettingsTab(state);
    panel.renderTabList();
    expect(panel.tabListBody.textContent).toContain('40.0 pt');
    for (const value of ['12.5', '40', '0', '-1']) {
      panel.tabPositionInput.value = value;
      panel.tabPositionInput.parentElement!.querySelector('button')!.click();
    }
    expect(state.currentTabStops.map(t => t.position)).toEqual([2500, 8000]);
  });

  it('구역 기본 탭의 pt를 단 간격과 구분하고 첫 쪽의 개별 표시 상태를 유지한다', () => {
    vi.useFakeTimers();
    const section = {defaultTabSpacing: 8000, columnSpacing: 1250, hideHeader: true, hideFooter: false,
      hideBorder: false, hideFill: true, pageNum: 0, pageNumType: 0, tableNum: 1, pictureNum: 1, equationNum: 1};
    const setSectionDef = vi.fn(() => ({ok: true, pageCount: 1}));
    const events = new EventBus();
    const changed = vi.fn();
    events.on('document-changed', changed);
    const dialog = new SectionSettingsDialog({getSectionDef: () => section, setSectionDef} as never, events, 0);
    dialog.show();
    expect(dialog['defaultTabSpacingInput'].value).toBe('40.0');
    expect(dialog['columnSpacingInput'].value).toBe('12.5');
    dialog['defaultTabSpacingInput'].value = '20.5';
    expect(dialog['onConfirm']()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(setSectionDef).toHaveBeenCalledWith(0, expect.objectContaining({
      columnSpacing: 1250, defaultTabSpacing: 4100, hideHeader: true, hideFooter: false, hideFill: true, hideBorder: false,
    }));
    dialog.hide();
  });

  it.each(['solid', 'image', 'gradient'])('문단 %s 배경의 무늬와 원본 간격을 확인만으로 바꾸지 않는다', fillType => {
    vi.useFakeTimers();
    const dialog = new ParaShapeDialog({} as never, new EventBus());
    dialog.show({fillType, borderFillId: 33, patternType: 0, borderSpacing: [1416, 1417, 1418, 1234]} as never);
    expect(dialog['borderResult'].bgPatShapeSelect.value).toBe('0');
    const patch = dialog['collectMods']();
    for (const key of ['fillType', 'patternType', 'borderSpacing']) expect(patch).not.toHaveProperty(key);
    dialog['borderStates'].left = {...edge};
    expect(dialog['collectMods']()).toMatchObject({borderFillId: 33, borderLeft: edge});
    dialog.hide();
  });

  it('목록에 없는 선 모양은 굵게를 바꿔도 그대로 둔다 (#10390)', () => {
    vi.useFakeTimers();
    const dialog = new CharShapeDialog({} as never, new EventBus());
    const current = {
      fontSize: 1000, underlineShape: 15, strikeShape: 15, underline: true, strikethrough: true,
    };
    dialog.show(current as never);
    expect(dialog['strikeShapeSelect'].value).toBe('');
    dialog['attrBtns'].bold.classList.add('active');
    const changes = dialog['collectMods']();
    expect(changes.bold).toBe(true);
    expect(changes).not.toHaveProperty('underlineShape');
    expect(changes).not.toHaveProperty('strikeShape');
    dialog['strikeShapeSelect'].value = '7';
    expect(dialog['collectMods']().strikeShape).toBe(7);
    dialog.hide();
  });

  it('계산식에서 자연로그와 상용로그를 구별하고 커서에 넣는다 (#8484)', () => {
    const dialog = new FormulaDialog({}, new EventBus(), {} as never);
    dialog['createBody']();
    const list = dialog['funcSelect'];
    expect(list.querySelector('option[value="LN"]')?.textContent).toContain('자연로그');
    expect(list.querySelector('option[value="LOG"]')?.textContent).toContain('상용로그');
    list.value = 'LN';
    list.dispatchEvent(new Event('change'));
    expect(dialog['formulaInput'].value).toContain('LN()');
  });

  it.each([CellBorderBgDialog, TableCellPropsDialog])('단색 -1과 기존 가로 무늬 0을 구별한다 (#8738) %s', type => {
    const pane = Object.create(type.prototype);
    pane.cellProps = {fillType: 'solid', fillColor: '#c0ffee', patternType: 0};
    pane.tableProps = {fillType: 'solid', fillColor: '#222222'};
    pane.buildBackgroundTab();
    const choices = pane.bgPatternTypeSelect as HTMLSelectElement;
    expect(choices.options[0].value).toBe('-1');
    choices.value = '0';
    expect(choices.value).toBe('0');
    if (type === TableCellPropsDialog) {
      pane.bgTarget = 'cell';
      pane.populateBgFromTarget();
      expect(choices.value).toBe('0');
      pane.bgTarget = 'table';
      pane.populateBgFromTarget();
      expect(choices.value).toBe('-1');
    }
  });

  it.each([['dyad', 5], ['vec', 3]] as const)('수식 %s의 실제 선분과 화살촉 방향을 확인한다 (#7600)', (kind, count) => {
    const drawEquationLine = vi.fn(() => true);
    const renderer = Object.create(CanvasKitLayerRenderer.prototype);
    renderer.drawEquationLine = drawEquationLine;
    expect(renderer.drawEquationDecoration({}, kind, 60, 10, 40, '#000000', 20)).toBe(true);
    expect(drawEquationLine).toHaveBeenCalledTimes(count);
    expect(drawEquationLine.mock.calls[0]).toMatchObject([{}, 40, 11, 80, 11, '#000000', 0.6]);
    if (kind === 'dyad') expect(drawEquationLine.mock.calls[3]).toMatchObject([{}, 42, 9.8, 40, 11, '#000000', 0.6]);
  });
});


describe('HWP document style labels', () => {
  it('uses the supplied English field without renaming user content or merging two styles', async () => {
    const {styleLabels} = await import('./studio/src/ui/style-label');
    const styles = [
      {id: 3, name: '바탕글', englishName: 'Normal'},
      {id: 1, name: '가제', englishName: 'Draft'},
      {id: 8, name: '시안', englishName: 'Draft'},
      {id: 5, name: '나의 스타일', englishName: ''},
      {id: 4, name: '세부', englishName: 'Fine'},
      {id: 2, name: 'Fine'},
    ];
    const source = structuredClone(styles);
    expect([...styleLabels(styles, 'en')]).toEqual([
      [3, 'Normal'], [1, '가제'], [8, '시안'], [5, '나의 스타일'], [4, '세부'], [2, 'Fine'],
    ]);
    expect([...styleLabels(styles, 'ko').values()]).toEqual(styles.map(s => s.name));
    expect(styles).toEqual(source);
  });
});

import type { BorderLineInfo, CellInfo, CellProperties } from '@/core/types';
import { t } from '../i18n/index.ts';

export const EDGE_KEYS = ['borderLeft', 'borderRight', 'borderTop', 'borderBottom'] as const;
export type BorderRegion = 'all' | 'outer' | 'inner';
type Bounds = { startRow: number; startCol: number; endRow: number; endCol: number };

/** Keep intent separate from the preview. A mixed selection has no single original fill or border. */
export class BorderEdits {
  private outer: Partial<CellProperties> = {};
  private inner: Partial<CellProperties> = {};
  private region: BorderRegion = 'all';
  private direction = 4;
  private separate = false;

  paint(direction: number, edge: BorderLineInfo, region: BorderRegion = 'all') {
    this.direction = direction;
    this.region = region;
    if (region !== 'all') this.separate = true;
    EDGE_KEYS.forEach((key, i) => {
      if (direction !== 4 && i !== direction) return;
      if (region !== 'inner') this.outer[key] = edge;
      if (region !== 'outer') this.inner[key] = edge;
    });
  }

  update(edge: BorderLineInfo) {
    this.paint(this.direction, edge, this.region);
  }

  get borders() { return this.outer; }
  get innerBorders() { return this.inner; }
  get needsBounds() { return this.separate; }

  forCell(cell: CellInfo, range: Bounds) {
    const outside = [
      cell.col <= range.startCol,
      cell.col + Math.max(1, cell.colSpan) > range.endCol,
      cell.row <= range.startRow,
      cell.row + Math.max(1, cell.rowSpan) > range.endRow,
    ];
    const patch: Partial<CellProperties> = {};
    EDGE_KEYS.forEach((key, i) => {
      const value = (outside[i] ? this.outer : this.inner)[key];
      if (value) patch[key] = value;
    });
    return patch;
  }
}

// Same indices as the HWP HatchStyle enum. -1 is an unpatterned fill.
export function hatchOptions() {
  return [
    ['-1', t('dialog.cellBorderBg.selectOptions.label')],
    ['0', t('dialog.cellBorderBg.selectOptions.label.xd965c1')],
    ['1', t('dialog.cellBorderBg.selectOptions.label.x7842b4')],
    ['2', t('dialog.cellBorderBg.selectOptions.label.xf14cb1')],
    ['3', t('dialog.cellBorderBg.selectOptions.label.xcf200e')],
    ['4', t('dialog.cellBorderBg.buildBackgroundTab.label')],
    ['5', t('dialog.cellBorderBg.buildBackgroundTab.label.x432dc9')],
  ];
}

export function hatchPreview(type: number, face: string, ink: string) {
  const directions = [[0], [90], [45], [135], [0, 90], [45, 135]][type] ?? [];
  const strokes = directions.map(angle =>
    `repeating-linear-gradient(${angle}deg,${ink} 0px,${ink} 1px,transparent 1px,transparent 5px)`);
  return [...strokes, face].join(',');
}


/** Omit a fill until the user edits it. This also preserves other cells' images and gradients. */
export class FillEdit {
  private touched = false;
  private keep = document.createElement('input');
  private keepLabel = document.createElement('label');
  private keepText = document.createTextNode('');

  constructor(
    private none: HTMLInputElement, private solid: HTMLInputElement,
    private face: HTMLInputElement, private ink: HTMLInputElement, private pattern: HTMLSelectElement,
    refresh: () => void,
  ) {
    this.keep.type = 'radio';
    this.keep.name = none.name;
    this.keepLabel.hidden = true;
    this.keepLabel.append(this.keep, this.keepText);
    none.parentElement!.before(this.keepLabel);
    this.keep.addEventListener('change', refresh);
    const touch = () => { this.touched = true; };
    for (const radio of [none, solid]) {
      radio.addEventListener('click', touch);
      radio.addEventListener('change', touch);
    }
    face.addEventListener('input', touch);
    ink.addEventListener('input', touch);
    pattern.addEventListener('change', touch);
  }

  load(props: Partial<CellProperties>) {
    this.touched = false;
    const original = props.fillType === 'image' || props.fillType === 'gradient';
    this.keepLabel.hidden = !original;
    this.keepText.data = props.fillType === 'image' ? '기존 그림 유지' : '기존 그라데이션 유지';
    this.keep.checked = original;
    this.solid.checked = props.fillType === 'solid';
    this.none.checked = !original && !this.solid.checked;
    this.face.value = props.fillColor ?? '#ffffff';
    this.ink.value = props.patternColor ?? '#000000';
    this.pattern.value = String(props.patternType ?? -1);
  }

  patch(): Partial<CellProperties> {
    if (!this.touched || this.keep.checked) return {};
    if (!this.solid.checked) return {fillType: 'none'};
    return {
      fillType: 'solid', fillColor: this.face.value, patternColor: this.ink.value,
      patternType: this.pattern.value === '' ? -1 : Number(this.pattern.value),
    };
  }
}


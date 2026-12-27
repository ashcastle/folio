import { parseSpreadsheetXml } from './xml-compat';

/** SpreadsheetML theme indexes differ from the order of DrawingML clrScheme children. */
const THEME_SLOTS = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const DEFAULT_THEME = ['FFFFFF', '000000', 'EEECE1', '1F497D', '4F81BD', 'C0504D', '9BBB59', '8064A2', '4BACC6', 'F79646', '0000FF', '800080'];
const INDEXED_COLORS = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
];
export interface SpreadsheetColors { theme: string[]; indexed: string[] }
interface Color { argb?: string; theme?: number; indexed?: number; auto?: boolean; tint?: number }
const rgbHex = (value: string | null | undefined) => value && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(value) ? value.slice(-6).toUpperCase() : undefined;
const parse = (source: string) => parseSpreadsheetXml(source, '색상 정보');

export function spreadsheetColors(themeXml?: string, stylesXml?: string): SpreadsheetColors {
  const theme = [...DEFAULT_THEME], indexed = [...INDEXED_COLORS];
  if (themeXml) {
    const scheme = parse(themeXml).getElementsByTagNameNS('*', 'clrScheme')[0];
    for (const entry of Array.from(scheme?.children ?? [])) {
      const index = THEME_SLOTS.indexOf(entry.localName), color = entry.firstElementChild;
      const value = rgbHex(color?.getAttribute('lastClr') ?? color?.getAttribute('val'));
      if (index >= 0 && value) theme[index] = value;
    }
  }
  if (stylesXml) {
    const colors = parse(stylesXml).getElementsByTagNameNS('*', 'indexedColors')[0];
    Array.from(colors?.children ?? []).slice(0, 64).forEach((entry, index) => {
      const value = rgbHex(entry.getAttribute('rgb'));
      if (value) indexed[index] = value;
    });
  }
  return { theme, indexed };
}

/** Excel tint changes HSL luminance, keeping hue and saturation unchanged. */
function tintColor(rgb: string, tint: number): string {
  if (!Number.isFinite(tint) || tint < -1 || tint > 1 || tint === 0) return rgb;
  const [r, g, b] = rgb.match(/../g)!.map(hex => parseInt(hex, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, light = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
  const hue = delta === 0 ? 0 : max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  const luminance = tint < 0 ? light * (1 + tint) : light * (1 - tint) + tint;
  const chroma = (1 - Math.abs(2 * luminance - 1)) * saturation, x = chroma * (1 - Math.abs(hue % 2 - 1)), offset = luminance - chroma / 2;
  const channels = hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0] : hue < 3 ? [0, chroma, x] : hue < 4 ? [0, x, chroma] : hue < 5 ? [x, 0, chroma] : [chroma, 0, x];
  return channels.map(channel => Math.round((channel + offset) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function spreadsheetColor(value: Color | undefined, colors: SpreadsheetColors): string | undefined {
  if (!value) return;
  const rgb = rgbHex(value.argb)
    ?? (Number.isInteger(value.theme) ? colors.theme[value.theme!] : undefined)
    ?? (Number.isInteger(value.indexed) ? value.indexed === 64 ? '000000' : value.indexed === 65 ? 'FFFFFF' : colors.indexed[value.indexed!] : undefined)
    ?? (value.auto ? '000000' : undefined);
  return rgb ? `#${tintColor(rgb, value.tint ?? 0)}` : undefined;
}

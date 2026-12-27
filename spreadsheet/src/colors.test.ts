import { describe, expect, it } from 'vitest';
import { spreadsheetColor, spreadsheetColors } from './colors';

describe('SpreadsheetML colors', () => {
  it('maps light/dark theme roles by name rather than DrawingML child order', () => {
    const colors = spreadsheetColors('<a:theme xmlns:a="urn:theme"><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="123456"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FEDCBA"/></a:lt1><a:dk2><a:srgbClr val="112233"/></a:dk2><a:lt2><a:srgbClr val="DDEEFF"/></a:lt2><a:accent1><a:srgbClr val="ABCDEF"/></a:accent1></a:clrScheme></a:theme>');
    expect([0, 1, 2, 3, 4].map(theme => spreadsheetColor({ theme }, colors))).toEqual(['#FEDCBA', '#123456', '#DDEEFF', '#112233', '#ABCDEF']);
  });
  it('uses the same light/dark theme order when a workbook omits its theme', () => {
    const colors = spreadsheetColors();
    expect(spreadsheetColor({ theme: 0 }, colors)).toBe('#FFFFFF');
    expect(spreadsheetColor({ theme: 1 }, colors)).toBe('#000000');
    expect(spreadsheetColor({ auto: true }, colors)).toBe('#000000');
    expect(spreadsheetColor({ argb: 'FFFFFFFF' }, colors)).toBe('#FFFFFF');
    expect(spreadsheetColor({ theme: 200 }, colors)).toBeUndefined();
  });
  it('resolves standard indexed colors and reserved foreground/background colors', () => {
    const colors = spreadsheetColors();
    expect([0, 1, 22, 64, 65].map(indexed => spreadsheetColor({ indexed }, colors))).toEqual(['#000000', '#FFFFFF', '#C0C0C0', '#000000', '#FFFFFF']);
  });
  it('reads the workbook indexed palette without overriding reserved system colors', () => {
    const colors = spreadsheetColors(undefined, '<styleSheet><colors><indexedColors><rgbColor rgb="FF112233"/><rgbColor rgb="FFAABBCC"/></indexedColors></colors></styleSheet>');
    expect(spreadsheetColor({ indexed: 0 }, colors)).toBe('#112233');
    expect(spreadsheetColor({ indexed: 1 }, colors)).toBe('#AABBCC');
    expect(spreadsheetColor({ indexed: 64 }, colors)).toBe('#000000');
  });
  it('tints luminance to retain themed hues and gray heading backgrounds', () => {
    const colors = spreadsheetColors();
    expect(spreadsheetColor({ theme: 0, tint: -0.14999847407452621 }, colors)).toBe('#D9D9D9');
    expect(spreadsheetColor({ theme: 4, tint: 0.4 }, colors)).toBe('#95B3D7');
    expect(spreadsheetColor({ theme: 4, tint: -0.25 }, colors)).toBe('#376092');
    expect(spreadsheetColor({ theme: 4, tint: 1 }, colors)).toBe('#FFFFFF');
    expect(spreadsheetColor({ theme: 4, tint: -1 }, colors)).toBe('#000000');
  });
});

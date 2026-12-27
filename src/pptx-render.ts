import {
  renderSlideToSvg as renderSlide, renderSlideLayoutToSvg as renderLayout,
  type RenderSlideOptions, type TextMeasurer,
} from '@office-kit/pptx-preview';
import type { PresentationData, SlideData, SlideLayoutData } from '@office-kit/pptx';

const genericFamily = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i;
const authoredFamily = (family: string | null) => family && !family.startsWith('+') ? family : 'Calibri';
const fontStack = (family: string) => genericFamily.test(family) ? family : `${JSON.stringify(family)}, Calibri, "Helvetica Neue", Arial, sans-serif`;
const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeXml = (value: string) => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Measure the exact browser font stack used by the SVG, including CJK fallback. */
function browserMeasurer(): TextMeasurer | undefined {
  if (typeof document === 'undefined') return undefined;
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return undefined;
  const letterSpacingSupported = 'letterSpacing' in context;
  return (text, spec) => {
    context.font = `${spec.italic ? 'italic' : 'normal'} ${spec.bold ? 'bold' : 'normal'} ${spec.sizePx}px ${fontStack(spec.family)}`;
    context.fontKerning = spec.kerning === false ? 'none' : 'normal';
    if (letterSpacingSupported) context.letterSpacing = `${spec.letterSpacingPx}px`;
    const metrics = context.measureText(text);
    return {
      widthPx: metrics.width + (letterSpacingSupported ? 0 : Math.max(0, [...text].length - 1) * spec.letterSpacingPx),
      ascentPx: metrics.fontBoundingBoxAscent, descentPx: metrics.fontBoundingBoxDescent, lineGapPx: 0,
      inkAscentPx: metrics.actualBoundingBoxAscent, inkDescentPx: metrics.actualBoundingBoxDescent,
    };
  };
}

function optionsForBrowser(options: RenderSlideOptions): RenderSlideOptions {
  return { ...options, textLayout: 'svg', resolveFamily: authoredFamily, measureText: browserMeasurer() ?? options.measureText };
}
function useMatchingFontStacks(svg: string): string {
  return svg.replace(/font-family="([^"]*)"/g, (_match, encoded: string) => {
    let family = unescapeXml(encoded);
    // The SVG renderer quotes a single family containing spaces or punctuation.
    if (family.startsWith('"') && family.endsWith('"')) family = family.slice(1, -1).replace(/\\(["\\])/g, '$1');
    return `font-family="${escapeXml(fontStack(family))}"`;
  });
}

/** WebKit mis-scales HTML inside transformed foreignObject; use SVG text throughout. */
export function renderSlideToSvg(presentation: PresentationData, slide: SlideData, options: RenderSlideOptions = {}): string {
  return useMatchingFontStacks(renderSlide(presentation, slide, optionsForBrowser(options)));
}
export function renderSlideLayoutToSvg(presentation: PresentationData, layout: SlideLayoutData, options: RenderSlideOptions & { master?: boolean } = {}): string {
  return useMatchingFontStacks(renderLayout(presentation, layout, { ...optionsForBrowser(options), master: options.master }));
}

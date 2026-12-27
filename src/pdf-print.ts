import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream, degrees } from 'pdf-lib';
import type { PDFDocument, PDFPage } from 'pdf-lib';
import { viewSize } from './pdf-geometry';
import type { PdfPageInfo, PdfPaper } from './pdf-types';

const key = (s:string) => PDFName.of(s);
type Transform = [number, number, number, number, number, number];
const literal = (n:number) => PDFNumber.of(n).toString();

export function printPaper(pages: PdfPageInfo[]): PdfPaper {
  const first = pages[0];
  return { ...viewSize(first, first.rotation), pages: pages.length };
}

// Android's print spooler can apply /Rotate a second time after changing the
// media box. Express the rotation once, in the page content of a print copy.
function placement(page: PdfPageInfo, sheet: PdfPaper): Transform {
  const {x,y,width,height,rotation} = page;
  const size = viewSize(page,rotation);
  const s = Math.min(1, sheet.width / size.width, sheet.height / size.height);
  const dx = (sheet.width-size.width*s)/2, dy = (sheet.height-size.height*s)/2;
  switch (rotation) {
    case 90: return [0,-s,s,0,dx-y*s,dy+(x+width)*s];
    case 180: return [-s,0,0,-s,dx+(x+width)*s,dy+(y+height)*s];
    case 270: return [0,s,-s,0,dx+(y+height)*s,dy-x*s];
    default: return [s,0,0,s,dx-x*s,dy-y*s];
  }
}

function numbers(dict: PDFDict, field: string, count: number) {
  const values = dict.lookup(key(field));
  if (!(values instanceof PDFArray) || values.size() !== count) return;
  const coords = Array.from({length: count}, (_,i) => values.lookup(i));
  if (coords.every(value => value instanceof PDFNumber && Number.isFinite(value.asNumber()))) {
    return coords.map(v => (v as PDFNumber).asNumber());
  }
}

function bounds(rect: number[], [a,b,c,d,e,f]: number[]) {
  const [l,bottom,r,t] = rect;
  const corners = [[l,bottom],[l,t],[r,bottom],[r,t]];
  const xs = corners.map(([x,y])=>a*x+c*y+e), ys = corners.map(([x,y])=>b*x+d*y+f);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
}

// Place an annotation's normal appearance as a vector Form XObject. A form may
// have its own matrix, e.g. for a rotated stamp or a checked form control.
function drawAppearance(page: PDFPage, note: PDFDict, rect: number[]) {
  const ap = note.lookup(key('AP'));
  if (!(ap instanceof PDFDict)) return;
  let form = ap.lookup(key('N'));
  if (form instanceof PDFDict) {
    const state = note.lookup(key('AS'));
    if (!(state instanceof PDFName)) return;
    form = form.lookup(state);
  }
  if (!(form instanceof PDFStream)) return;
  const box = numbers(form.dict, 'BBox', 4);
  if (!box) return;
  const [x,y,right,top] = bounds(box, numbers(form.dict,'Matrix',6) ?? [1,0,0,1,0,0]);
  if (!(right > x && top > y)) return;
  const sx = Math.abs(rect[2]-rect[0])/(right-x), sy = Math.abs(rect[3]-rect[1])/(top-y);
  const matrix = [sx,0,0,sy,Math.min(rect[0],rect[2])-x*sx,Math.min(rect[1],rect[3])-y*sy];
  if (!matrix.every(Number.isFinite)) return;
  const ctx = page.doc.context;
  const id = page.node.newXObject('OfficerPrint', ctx.getObjectRef(form) ?? ctx.register(form));
  return 'q ' + matrix.map(literal).join(' ') + ' cm ' + id.toString() + ' Do Q';
}

function preparePage(page: PDFPage, info: PdfPageInfo, sheet: PdfPaper) {
  const ctx = page.doc.context, node = page.node;
  const matrix = placement(info, sheet);
  // Resources and stream arrays may be shared by several pages.
  const resources = node.Resources()?.clone() ?? ctx.obj({});
  const forms = resources.lookup(key('XObject'));
  if (forms instanceof PDFDict) resources.set(key('XObject'), forms.clone());
  node.set(key('Resources'), resources);
  const original = node.Contents();
  if (original instanceof PDFArray) node.set(key('Contents'), original.clone());
  node.normalize();
  const overlay: string[] = [];
  const notes = node.Annots();
  if (notes) {
    const retained = ctx.obj([]);
    for (let i=0; i<notes.size(); i++) {
      const note = notes.lookup(i);
      if (!(note instanceof PDFDict)) continue;
      const flags = note.lookup(key('F'));
      if (!(flags instanceof PDFNumber) || !(flags.asNumber() & 4) || (flags.asNumber() & 2)) continue;
      const rect = numbers(note, 'Rect', 4);
      if (!rect) continue;
      const drawing = drawAppearance(page, note, rect);
      if (drawing) overlay.push(drawing);
      else {
        // Leave native annotations without a normal appearance to the viewer.
        note.set(key('Rect'), ctx.obj(bounds(rect, matrix)));
        retained.push(notes.get(i));
      }
    }
    node.set(key('Annots'),retained);
  }
  const crop = [info.x,info.y,info.width,info.height].map(literal).join(' ');
  const start = 'q ' + matrix.map(literal).join(' ') + ' cm ' + crop + ' re W n q' + '\n';
  const end = '\nQ\n' + overlay.join('\n') + '\nQ\n';
  const streams = node.Contents();
  const contents = streams instanceof PDFArray ? streams : ctx.obj([]);
  contents.insert(0,ctx.register(ctx.stream(start)));
  contents.push(ctx.register(ctx.stream(end)));
  node.set(key('Contents'),contents);
  page.setRotation(degrees(0));
  page.setMediaBox(0,0,sheet.width,sheet.height);
  page.setCropBox(0,0,sheet.width,sheet.height);
  for (const box of ['BleedBox','TrimBox','ArtBox']) node.delete(key(box));
}

/** Only mutate the short-lived print document. Keep saved PDFs editable. */
export function prepareAndroidPrint(document: PDFDocument, pages: PdfPageInfo[]) {
  const paper = printPaper(pages);
  for (const info of pages) preparePage(document.getPage(info.sourceIndex), info, paper);
}

import { markMatrix, viewSize } from './pdf-geometry';
import { prepareAndroidPrint } from './pdf-print';
import { renderMissingFields } from './pdf-form-display';
import { composeHangul } from './hangul-display';
import {
  PDFArray, PDFDict, PDFDocument, PDFFont, PDFHexString, PDFName, PDFNumber,
  PDFObject, PDFRawStream, PDFString, PDFRef, degrees,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import {imageBytes} from './pdf-image';
import { sha256 } from '@noble/hashes/sha2.js';
import type { PdfDocumentModel, PdfEdits, PdfMark, PdfPageInfo, PdfRotation } from './pdf-types';

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_PAGES = 200;
const MAX_MARKS = 1_000;
const MAX_TEXT = 10_000;
const MAX_TOTAL_TEXT = 100_000;
const PREFIX = 'officer-mark:';
const META = PDFName.of('OfficerMark');
const name = (value: string) => PDFName.of(value);
const encoder = new TextEncoder();
const retainedWarning = '다른 프로그램에서 바뀌었거나 지원하지 않는 Folio 표식은 원본 그대로 표시합니다. 해당 표식은 Folio에서 수정할 수 없습니다.';
const signatureWarning = '서명된 PDF는 서명을 보존하기 위해 읽기 전용으로 엽니다. 저장하면 원본 바이트를 그대로 복사합니다.';
const number = (value: number) => Number(value.toFixed(6)).toString();
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function checkBytes(bytes: Uint8Array): void {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('PDF는 32MB 이하의 비어 있지 않은 파일로 열어 주세요.');
  if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('올바른 PDF 파일이 아닙니다.');
}

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  checkBytes(bytes);
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true, ignoreEncryption: false });
  } catch (error) {
    if (/encrypt|password/i.test(error instanceof Error ? error.message : String(error))) throw new Error('암호로 보호된 PDF는 열 수 없습니다. 암호를 해제한 사본으로 다시 열어 주세요.');
    throw new Error('PDF를 읽을 수 없습니다. 파일이 손상되었거나 지원하지 않는 구조입니다.');
  }
}

function string(value: PDFObject | undefined): string | undefined {
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;
}

function signed(document: PDFDocument): boolean {
  if (document.catalog.has(name('Perms'))) return true;
  // Also inspect direct dictionaries nested in fields; signatures need not be indirect objects.
  const pending: PDFObject[] = [document.catalog, ...document.context.enumerateIndirectObjects().map(([, object]) => object)];
  const seen = new Set<PDFObject>();
  while (pending.length) {
    const object = pending.pop()!;
    if (seen.has(object)) continue;
    seen.add(object);
    if (object instanceof PDFDict) {
      if (object.get(name('Type'))?.toString() === '/Sig' || object.has(name('ByteRange')) || (object.get(name('FT'))?.toString() === '/Sig' && object.has(name('V')))) return true;
      pending.push(...object.values().filter(value => value instanceof PDFDict || value instanceof PDFArray));
    } else if (object instanceof PDFArray) pending.push(...object.asArray().filter(value => value instanceof PDFDict || value instanceof PDFArray));
  }
  return false;
}

function pages(document: PDFDocument): PdfPageInfo[] {
  const source = document.getPages();
  if (!source.length || source.length > MAX_PAGES) throw new Error('PDF는 1~200쪽까지 열 수 있습니다.');
  return source.map((page, sourceIndex) => {
    const crop = page.getCropBox(), media = page.getMediaBox();
    const x = Math.max(crop.x, media.x), y = Math.max(crop.y, media.y);
    const width = Math.min(crop.x + crop.width, media.x + media.width) - x;
    const height = Math.min(crop.y + crop.height, media.y + media.height) - y;
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0 || width > 100_000 || height > 100_000 || Math.abs(x) > 1_000_000 || Math.abs(y) > 1_000_000) throw new Error('PDF의 용지 경계가 올바르지 않습니다.');
    if (![0, 90, 180, 270].includes(rotation)) throw new Error('PDF의 회전 값이 올바르지 않습니다. 90도 단위의 회전만 지원합니다.');
    return { sourceIndex, x, y, width, height, rotation: rotation as PdfRotation };
  });
}

function cleanMark(value: unknown, pageList: PdfPageInfo[]): PdfMark {
  if (!value || typeof value !== 'object') throw new Error('PDF 표식 정보가 올바르지 않습니다.');
  const mark = value as PdfMark, page = pageList[mark.sourceIndex];
  if (typeof mark.id !== 'string' || !/^[a-z\d_-]{1,128}$/i.test(mark.id) || !Number.isInteger(mark.sourceIndex) || !page || !['text', 'highlight', 'image', 'ink'].includes(mark.kind)) throw new Error('PDF 표식의 대상이나 종류가 올바르지 않습니다.');
  if (![mark.x, mark.y, mark.width, mark.height, mark.fontSize].every(value => typeof value === 'number' && Number.isFinite(value)) || mark.width <= 0 || mark.height <= 0 || mark.fontSize < 4 || mark.fontSize > 144) throw new Error('PDF 표식의 위치·크기·글자 크기를 확인해 주세요.');
  const tolerance = 0.01;
  if (mark.x < page.x - tolerance || mark.y < page.y - tolerance || mark.x + mark.width > page.x + page.width + tolerance || mark.y + mark.height > page.y + page.height + tolerance) throw new Error('PDF 표식은 용지의 표시 영역 안에 놓아 주세요.');
  if (typeof mark.text !== 'string' || mark.text.length > MAX_TEXT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(mark.text) || (mark.kind === 'text' && !mark.text.trim())) throw new Error('PDF 글상자에는 10,000자 이하의 텍스트를 입력해 주세요.');
  if (typeof mark.color !== 'string' || !/^#[a-f\d]{6}$/i.test(mark.color)) throw new Error('PDF 표식 색상이 올바르지 않습니다.');
  if(mark.counterRotation!==undefined&&(!['image','text'].includes(mark.kind)||![0,90,180,270].includes(mark.counterRotation)))throw new Error('PDF 표식 회전을 확인하세요.');
  if(mark.kind==='image')imageBytes(mark.imageData??'');
  if(mark.kind==='ink'&&(!Array.isArray(mark.points)||!mark.points.length||mark.points.length>5000||!Number.isFinite(mark.lineWidth)||mark.lineWidth!<.5||mark.lineWidth!>24||mark.points.some(p=>!Array.isArray(p)||p.length!==2||p.some(n=>!Number.isFinite(n)||n<0||n>1))))throw new Error('그리기 선의 점과 두께를 확인하세요.');
  return { ...(mark.counterRotation?{counterRotation:mark.counterRotation}:{}),...(mark.kind==='image'?{imageData:mark.imageData}:{}),...(mark.kind==='ink'?{points:mark.points!.map(p=>[...p] as [number,number]),lineWidth:mark.lineWidth}:{}),id: mark.id, sourceIndex: mark.sourceIndex, kind: mark.kind, x: mark.x, y: mark.y, width: mark.width, height: mark.height, text: mark.text, fontSize: mark.fontSize, color: mark.color.toLowerCase() };
}

function cleanEdits(edits: PdfEdits, original: PdfPageInfo[]): PdfEdits {
  if (!Array.isArray(edits.pages) || edits.pages.length !== original.length) throw new Error('PDF 쪽 수와 순서는 변경할 수 없습니다.');
  const normalizedPages = edits.pages.map((page, index) => {
    const source = original[index];
    if (page.sourceIndex !== source.sourceIndex || !['x', 'y', 'width', 'height'].every(key => page[key as keyof PdfPageInfo] === source[key as keyof PdfPageInfo]) || ![0, 90, 180, 270].includes(page.rotation)) throw new Error('PDF 쪽 경계와 순서는 유지하고 회전만 변경할 수 있습니다.');
    return { ...source, rotation: page.rotation };
  });
  if (!Array.isArray(edits.marks) || edits.marks.length > MAX_MARKS) throw new Error('PDF 표식은 문서당 1,000개까지 지원합니다.');
  const marks = edits.marks.map(mark => cleanMark(mark, normalizedPages)), ids = new Set(marks.map(mark => mark.id));
  if (ids.size !== marks.length) throw new Error('PDF 표식 ID가 중복되었습니다.');
  if (marks.reduce((count, mark) => count + mark.text.length, 0) > MAX_TOTAL_TEXT) throw new Error('PDF 표식의 전체 텍스트는 100,000자까지 지원합니다.');
  if(marks.reduce((n,m)=>n+(m.imageData?.length??0),0)>16_000_000||marks.reduce((n,m)=>n+(m.points?.length??0),0)>50_000)throw new Error('사진이나 그리기가 너무 많습니다. 크기를 줄이거나 문서를 나누어 주세요.');
  return { pages: normalizedPages, marks };
}

function appearance(dict: PDFDict): PDFRawStream | undefined {
  const ap = dict.lookup(name('AP'));
  const normal = ap instanceof PDFDict ? ap.lookup(name('N')) : undefined;
  return normal instanceof PDFRawStream ? normal : undefined;
}

/** Detect changed annotation fields or appearance bytes before treating a saved mark as editable. */
function fingerprint(dict: PDFDict, deep=false): string | undefined {
  const stream = appearance(dict);
  if (!stream) return undefined;
  const hasher = sha256.create();
  const keys = dict.keys().filter(key => !['/OfficerMark', '/P', '/M', '/CreationDate'].includes(key.toString())).sort((a, b) => a.toString().localeCompare(b.toString()));
  for (const key of keys) {
    if (key.toString() === '/AP') continue;
    hasher.update(encoder.encode(`${key.toString()}=${dict.get(key)?.toString()}\n`));
  }
  for (const key of stream.dict.keys().filter(key => key.toString() !== '/Length').sort((a, b) => a.toString().localeCompare(b.toString()))) hasher.update(encoder.encode(`${key.toString()}=${stream.dict.get(key)?.toString()}\n`));
  hasher.update(stream.getContents());
  if(deep){
    const seen=new Set<PDFObject>();let count=0;
    const visit=(object:PDFObject|undefined):void=>{
      if(!object||seen.has(object))return;seen.add(object);if(++count>10000)throw new Error('PDF 표식 리소스가 너무 많습니다.');
      if(object instanceof PDFRef){visit(dict.context.lookup(object));return;}
      if(object instanceof PDFRawStream){visit(object.dict);hasher.update(object.getContents());}
      else if(object instanceof PDFDict)for(const k of object.keys().filter(k=>k.toString()!=='/Length').sort((a,b)=>a.toString().localeCompare(b.toString()))){hasher.update(encoder.encode(k.toString()));visit(object.get(k));}
      else if(object instanceof PDFArray)for(const item of object.asArray())visit(item);
      else hasher.update(encoder.encode(object.toString()));
    };const resources=stream.dict.lookup(name('Resources'));if(resources instanceof PDFDict)visit(resources.get(name('XObject')));
  }
  return Array.from(hasher.digest(), byte => byte.toString(16).padStart(2, '0')).join('');
}

function extractMark(dict: PDFDict, sourceIndex: number, pageList: PdfPageInfo[]): PdfMark | undefined {
  const id = string(dict.lookup(name('NM'))), metadata = string(dict.lookup(META));
  if (!id?.startsWith(PREFIX) || !metadata || metadata.length > 6_200_000) return undefined;
  const data = JSON.parse(metadata) as { version?: number; mark?: unknown; fingerprint?: string };
  if (![1,2,3].includes(data.version??0) || typeof data.fingerprint !== 'string') return undefined;
  const mark = cleanMark(data.mark, pageList);
  if (id !== `${PREFIX}${mark.id}` || mark.sourceIndex !== sourceIndex || dict.get(name('Subtype'))?.toString() !== (mark.kind === 'text' ? '/FreeText' : mark.kind==='image'?'/Stamp':mark.kind==='ink'?'/Ink':'/Square') || !!mark.counterRotation !== (data.version===3) || data.fingerprint !== fingerprint(dict,data.version!==1)) return undefined;
  return mark;
}

async function embedDisplayFont(document: PDFDocument, fontBytes?: Uint8Array): Promise<PDFFont> {
  if (!fontBytes?.length) throw new Error('PDF 텍스트 저장에 필요한 글꼴을 불러오지 못했습니다. 다시 시도해 주세요.');
  if (fontBytes.length > 16 * 1024 * 1024) throw new Error('PDF 글꼴 파일이 너무 큽니다.');
  // fontkit 1.1.1 subsets raw glyf bytes; WOFF2 transformed glyf is not a TTF stream.
  // Use the bundled, losslessly decoded TTF rather than producing invisible glyphs.
  if (new TextDecoder('latin1').decode(fontBytes.subarray(0, 4)).startsWith('wOF')) throw new Error('PDF 저장에는 TrueType/OpenType 글꼴이 필요합니다. PDF 전용 글꼴을 다시 불러와 주세요.');
  document.registerFontkit(fontkit);
  try { return await document.embedFont(fontBytes, { subset: true, customName: 'FolioSans' }); }
  catch { throw new Error('PDF 글꼴을 읽을 수 없습니다.'); }
}

export async function openPdf(bytes: Uint8Array, loadFont?: () => Promise<Uint8Array>): Promise<PdfDocumentModel> {
  const source = new Uint8Array(bytes), document = await load(source), pageList = pages(document), warnings = new Set<string>();
  if (signed(document)) return { source, renderBytes: source.slice(), pages: pageList, marks: [], warnings: [signatureWarning], readOnly: true };
  const marks: PdfMark[] = [], ids = new Set<string>();
  for (const [sourceIndex, page] of document.getPages().entries()) {
    const annotations = page.node.lookup(name('Annots'));
    if (!annotations) continue;
    if (!(annotations instanceof PDFArray)) { warnings.add('일부 PDF 주석 구조를 해석할 수 없어 원본으로 유지합니다.'); continue; }
    if (annotations.size() > 100_000) throw new Error('PDF 주석 수가 너무 많습니다. 문서를 나누어 열어 주세요.');
    const remove: number[] = [];
    for (let index = 0; index < annotations.size(); index++) {
      const annotation = annotations.lookup(index);
      if (!(annotation instanceof PDFDict)) continue;
      let owned = annotation.has(META);
      try {
        owned ||= string(annotation.lookup(name('NM')))?.startsWith(PREFIX) ?? false;
        if (!owned) continue;
        const mark = extractMark(annotation, sourceIndex, pageList);
        if (!mark || ids.has(mark.id)) { warnings.add(retainedWarning); continue; }
        marks.push(mark); ids.add(mark.id); remove.push(index);
        if (marks.length > MAX_MARKS) throw new Error('PDF 표식은 문서당 1,000개까지 지원합니다.');
      } catch (error) {
        if (marks.length > MAX_MARKS) throw error;
        if (owned) warnings.add(retainedWarning);
      }
    }
    for (const index of remove.reverse()) annotations.remove(index);
  }
  const forms = loadFont && await renderMissingFields(document, false, async () => embedDisplayFont(document, await loadFont()));
  if (forms?.skipped) warnings.add('일부 입력란을 표시하지 못했습니다.');
  const renderBytes = marks.length || forms?.drawn ? await document.save({ updateFieldAppearances: false, addDefaultPage: false }) : source.slice();
  if (renderBytes.length > MAX_BYTES) throw new Error('편집용 PDF가 32MB를 초과합니다. 문서를 나누어 열어 주세요.');
  return { source, renderBytes, pages: pageList, marks, warnings: [...warnings], readOnly: false,
    ...(forms?.drawn ? { generatedFields: true } : {}) };
}

function rgb(color: string): number[] { return [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16) / 255); }

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const widths = new Map<string, number>(), lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
    let current = '', used = 0;
    for (const character of paragraph) {
      const advance = widths.get(character) ?? font.widthOfTextAtSize(character, size); widths.set(character, advance);
      if (advance > width + 0.01) throw new Error('글상자가 너무 좁습니다. 너비를 늘리거나 글자 크기를 줄여 주세요.');
      if (current && used + advance > width) { lines.push(current); current = ''; used = 0; }
      current += character; used += advance;
    }
    lines.push(current);
  }
  return lines;
}

async function addMark(document: PDFDocument, mark: PdfMark, font?: PDFFont, images=new Map<string,import('pdf-lib').PDFImage>()): Promise<void> {
  const context = document.context, page = document.getPage(mark.sourceIndex), color = rgb(mark.color), pad = Math.min(2, mark.width / 20, mark.height / 20);
  const content=viewSize(mark, mark.counterRotation??0);
  let operators: string, resources: Record<string, unknown>;
  if(mark.kind==='image'){
    let image=images.get(mark.imageData!);
    if(!image){const bytes=imageBytes(mark.imageData!);image=await(mark.imageData!.startsWith('data:image/png;')?document.embedPng(bytes):document.embedJpg(bytes));if(image.width*image.height>4_000_000)throw new Error('사진 해상도가 너무 큽니다.');await image.embed();images.set(mark.imageData!,image);}
    operators=`q ${number(content.width)} 0 0 ${number(content.height)} 0 0 cm /OffImage Do Q`;
    resources={XObject:{OffImage:image.ref}};
  }else if(mark.kind==='ink'){
    const points=mark.points!.map(p=>`${number(p[0]*mark.width)} ${number(p[1]*mark.height)}`);
    operators=`q ${color.map(number).join(' ')} RG ${number(mark.lineWidth!)} w 1 J 1 j ${points[0]} m ${points.length===1?points[0]+' l':points.slice(1).map(p=>p+' l').join(' ')} S Q`;
    resources={};
  }else if (mark.kind === 'text') {
    if (!font) throw new Error('PDF 글꼴을 불러오지 못했습니다.');
    // Draw composed glyphs while retaining the editable original in /Contents.
    const lines = wrap(composeHangul(mark.text), font, mark.fontSize, content.width - pad * 2), leading = mark.fontSize * 1.2;
    const ascent = font.heightAtSize(mark.fontSize, { descender: false }), fullHeight = font.heightAtSize(mark.fontSize);
    if (fullHeight + (lines.length - 1) * leading > content.height - pad * 2 + 0.01) throw new Error('글상자 높이가 부족합니다. 높이를 늘리거나 글자 크기를 줄여 주세요.');
    const baseline = content.height - pad - ascent;
    operators = `q\nBT\n/OffFont ${number(mark.fontSize)} Tf\n${color.map(number).join(' ')} rg\n${lines.map((line, index) => `1 0 0 1 ${number(pad)} ${number(baseline - index * leading)} Tm\n${font.encodeText(line).toString()} Tj`).join('\n')}\nET\nQ\n`;
    resources = { Font: { OffFont: font.ref } };
  } else {
    operators = `q\n/OffAlpha gs\n${color.map(number).join(' ')} rg\n0 0 ${number(mark.width)} ${number(mark.height)} re f\nQ\n`;
    resources = { ExtGState: { OffAlpha: { Type: 'ExtGState', ca: 0.25, CA: 0.25, BM: 'Multiply' } } };
  }
  if(mark.counterRotation)operators=`q ${markMatrix(mark).map(number).join(' ')} cm\n${operators}\nQ`;
  const stream = context.flateStream(operators, { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, mark.width, mark.height], Matrix: [1, 0, 0, 1, 0, 0], Resources: resources as never });
  const annotation = context.obj({
    Type: 'Annot', Subtype: mark.kind === 'text' ? 'FreeText' : mark.kind==='image'?'Stamp':mark.kind==='ink'?'Ink':'Square',
    Rect: [mark.x, mark.y, mark.x + mark.width, mark.y + mark.height],
    F: 4, NM: PDFString.of(`${PREFIX}${mark.id}`), T: PDFHexString.fromText('Folio'),
    Contents: PDFHexString.fromText(mark.text), C: color, Border: [0, 0, 0],
    ...(mark.kind === 'text' ? { DA: PDFString.of(`/OffFont ${number(mark.fontSize)} Tf ${color.map(number).join(' ')} rg`), Q: 0 } : mark.kind==='highlight' ? { IC: color, CA: 0.25 } : {}),
    ...(mark.kind==='ink'?{InkList:[mark.points!.flatMap(p=>[mark.x+p[0]*mark.width,mark.y+p[1]*mark.height])],BS:{W:mark.lineWidth}}:{}),
    AP: { N: context.register(stream) }, P: page.ref,
  });
  annotation.set(META, PDFHexString.fromText(JSON.stringify({ version: mark.counterRotation?3:2, mark, fingerprint: fingerprint(annotation,true) })));
  let annotations = page.node.lookup(name('Annots'));
  if (!annotations) { annotations = context.obj([]); page.node.set(name('Annots'), annotations); }
  if (!(annotations instanceof PDFArray)) throw new Error('이 쪽의 기존 주석 구조가 올바르지 않아 표식을 추가할 수 없습니다.');
  annotations.push(context.register(annotation));
}

export async function exportPdf(model: PdfDocumentModel, edits: PdfEdits, fontBytes?: Uint8Array, androidPrint = false, forPrint = androidPrint): Promise<Uint8Array> {
  const normalized = cleanEdits(edits, model.pages), original = cleanEdits(model, model.pages);
  const first = normalized.pages[0];
  const layout = androidPrint && !model.readOnly && (normalized.marks.length > 0 || normalized.pages.some(
    p => p.rotation !== 0 || p.x !== 0 || p.y !== 0 || p.width !== first.width || p.height !== first.height));
  if (same(normalized, original)) {
    const restoreFields = forPrint && model.generatedFields && !model.readOnly;
    if (!layout && !restoreFields) return model.source.slice();
    const copy = await load(model.source);
    if (restoreFields) await printFields(copy, () => embedDisplayFont(copy, fontBytes));
    return writePdf(copy, normalized.pages, layout);
  }
  if (model.readOnly) throw new Error('서명된 PDF는 읽기 전용입니다. 원본 사본만 저장할 수 있습니다.');
  // Reopen the source to bind edits to the actual pages and derive a trustworthy base.
  const current = await openPdf(model.source);
  if (current.readOnly) throw new Error('서명된 PDF는 수정할 수 없습니다.');
  cleanEdits(normalized, current.pages);
  const document = await load(current.renderBytes);
  for (const page of normalized.pages) document.getPage(page.sourceIndex).setRotation(degrees(page.rotation));
  let font: PDFFont | undefined;
  const textMarks = normalized.marks.filter(mark => mark.kind === 'text');
  if (textMarks.length) {
    font = await embedDisplayFont(document, fontBytes);
    const supported = new Set(font.getCharacterSet());
    for (const mark of textMarks) {
      for (const character of composeHangul(mark.text).replace(/[\r\n\t]/g, '')) {
        const point = character.codePointAt(0)!;
        if (!supported.has(point)) throw new Error(`PDF 글꼴이 “${character}” (U+${point.toString(16).toUpperCase()}) 문자를 지원하지 않습니다. 다른 문자로 바꿔 주세요.`);
      }
    }
  }
  const images=new Map<string,import('pdf-lib').PDFImage>();
  for (const mark of normalized.marks) await addMark(document, mark, font,images);
  if (forPrint && model.generatedFields) await printFields(document, async () => font ?? embedDisplayFont(document, fontBytes));
  return writePdf(document, normalized.pages, layout);
}

async function printFields(document: PDFDocument, getFont: () => Promise<PDFFont>) {
  const result = await renderMissingFields(document, true, getFont);
  if (result.skipped) throw new Error('인쇄할 입력란을 모두 표시할 수 없습니다. 원본 양식을 확인해 주세요.');
}

async function writePdf(document: PDFDocument, pages: PdfPageInfo[], androidPrint: boolean) {
  if (androidPrint) prepareAndroidPrint(document, pages);
  const bytes = await document.save({ updateFieldAppearances: false, addDefaultPage: false });
  if (bytes.length > MAX_BYTES) throw new Error('저장할 PDF가 32MB를 초과합니다. 표식을 줄이거나 문서를 나누어 주세요.');
  return bytes;
}

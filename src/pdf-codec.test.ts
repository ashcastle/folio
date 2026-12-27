// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream,
  PDFString, StandardFonts, decodePDFRawStream, degrees, rgb,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { openPdf, exportPdf } from './pdf-codec';
import type { PdfDocumentModel, PdfMark, PdfRotation } from './pdf-types';

const key = (value: string) => PDFName.of(value);
const font = new Uint8Array(readFileSync(join(process.cwd(), 'public/pdfjs/fonts/FolioSans-Regular.ttf')));
const pdftoppm = ['/usr/bin/pdftoppm', '/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm']
  .find(path => existsSync(path));
const output = mkdtempSync(join(tmpdir(), 'officer-pdf-test-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));
const rotations: PdfRotation[] = [0, 90, 180, 270];
const mark = (sourceIndex = 0, overrides: Partial<PdfMark> = {}): PdfMark => ({ id: `text-${sourceIndex}`, sourceIndex, kind: 'text', x: 80, y: 120, width: 220, height: 70, text: '한글 메모 테스트\nOfficer 123', fontSize: 14, color: '#cc0000', ...overrides });
let source: Uint8Array, model: PdfDocumentModel;

async function fixture(): Promise<Uint8Array> {
  const document = await PDFDocument.create(), face = await document.embedFont(StandardFonts.Helvetica);
  for (const rotation of rotations) {
    const page = document.addPage([500, 400]); page.setCropBox(40, 70, 400, 250); page.setRotation(degrees(rotation));
    page.drawText(`Original ${rotation} degrees`, { x: 80, y: 280, size: 16, font: face, color: rgb(0, 0, 0) });
    const appearance = document.context.flateStream('q 0 0 1 rg 0 0 20 20 re f Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] });
    const external = document.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [400, 80, 420, 100], NM: PDFString.of('external-note'), Contents: PDFHexString.fromText('다른 앱 주석'), F: 4, C: [0, 0, 1], AP: { N: document.context.register(appearance) } });
    page.node.addAnnot(document.context.register(external));
  }
  return document.save({ updateFieldAppearances: false });
}

async function annotations(bytes: Uint8Array, pageIndex = 0): Promise<PDFDict[]> {
  const document = await PDFDocument.load(bytes), values = document.getPage(pageIndex).node.Annots();
  return values ? Array.from({ length: values.size() }, (_, index) => values.lookup(index, PDFDict)) : [];
}

async function contents(bytes: Uint8Array): Promise<string[]> {
  const document = await PDFDocument.load(bytes);
  return document.getPages().flatMap(page => {
    const values = page.node.Contents();
    if (values instanceof PDFRawStream) return [Buffer.from(values.getContents()).toString('base64')];
    if (values instanceof PDFArray) return Array.from({ length: values.size() }, (_, index) => Buffer.from(values.lookup(index, PDFRawStream).getContents()).toString('base64'));
    return [];
  });
}

beforeAll(async () => { source = await fixture(); model = await openPdf(source); });

describe('PDF 원본 보존과 주석 저장', () => {
  it('crop offset과 모든 직각 회전을 읽고 수정하지 않은 파일은 바이트 그대로 반환한다', async () => {
    expect(model.pages.map(page => page.rotation)).toEqual(rotations);
    expect(model.pages[0]).toEqual({ sourceIndex: 0, x: 40, y: 70, width: 400, height: 250, rotation: 0 });
    expect(model.marks).toEqual([]);
    expect(await exportPdf(model, { pages: model.pages, marks: [] })).toEqual(source);
    expect(model.renderBytes).toEqual(source);
  });

  it('분리된 한글은 같은 모양과 줄 수로 저장하고 편집용 원문을 남긴다', async () => {
    const text = '한글 닭값 꽃잎 읽기';
    const forms = [text, text.normalize('NFD'), text.replace('닭값', '닭값')];
    const marks = forms.map((value, i) => mark(i, { text: value, height: 36, width: 160 }));
    const bytes = await exportPdf(model, { pages: model.pages, marks }, font);
    const appearances = [];
    for (const [i, value] of forms.entries()) {
      const entry = (await annotations(bytes, i))[1];
      expect(entry.lookup(key('Contents'), PDFHexString).decodeText()).toBe(value);
      const stream = entry.lookup(key('AP'), PDFDict).lookup(key('N'));
      if (!(stream instanceof PDFRawStream)) throw new Error('PDF 주석의 표시 스트림이 없습니다.');
      appearances.push(new TextDecoder().decode(decodePDFRawStream(stream).decode()));
    }
    expect(appearances[0]).toMatch(/<[0-9a-f]+> Tj/i);
    expect(new Set(appearances).size).toBe(1);
    expect((await openPdf(bytes)).marks).toEqual(marks);
  });

  it('한국어 FreeText와 하이라이트 AP를 저장하고 원래 stream·외부 주석·crop을 보존한다', async () => {
    const marks = rotations.flatMap((_, index) => [mark(index), mark(index, { id: `highlight-${index}`, kind: 'highlight', x: 100, y: 80, width: 100, height: 25, text: '', color: '#ffff00' })]);
    const saved = await exportPdf(model, { pages: model.pages, marks }, font);
    const reopened = await openPdf(saved);
    expect(reopened.marks).toEqual(marks);
    expect(reopened.pages).toEqual(model.pages);
    expect(await contents(saved)).toEqual(await contents(source));
    expect(await contents(reopened.renderBytes)).toEqual(await contents(source));
    for (const pageIndex of rotations.keys()) {
      const all = await annotations(saved, pageIndex), base = await annotations(reopened.renderBytes, pageIndex);
      expect(all.map(value => value.get(key('Subtype'))?.toString())).toEqual(['/Square', '/FreeText', '/Square']);
      expect(base).toHaveLength(1);
      expect(base[0].toString()).toBe((await annotations(source, pageIndex))[0].toString());
      expect(all[1].lookup(key('Contents'), PDFHexString).decodeText()).toBe(marks[pageIndex * 2].text);
      expect(all[1].lookup(key('AP'), PDFDict).lookup(key('N'))).toBeInstanceOf(PDFRawStream);
    }
    expect(await exportPdf(reopened, { pages: reopened.pages, marks: reopened.marks })).toEqual(saved);
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'officer-pdf-source.pdf'), source);
    writeFileSync(join(output, 'officer-pdf-annotations.pdf'), saved);
    writeFileSync(join(output, 'officer-pdf-preview-base.pdf'), reopened.renderBytes);
  });

  it('표식을 수정·삭제하고 회전해 저장해도 원래 본문을 평탄화하지 않는다', async () => {
    const first = await exportPdf(model, { pages: model.pages, marks: [mark()] }, font), loaded = await openPdf(first);
    const edits = { pages: loaded.pages.map((page, index) => ({ ...page, rotation: (index === 0 ? 90 : page.rotation) as PdfRotation })), marks: [mark(0, { text: '수정한 내용', x: 100, color: '#008000' })] };
    const second = await exportPdf(loaded, edits, font), reopened = await openPdf(second);
    expect(reopened.marks).toEqual(edits.marks);
    expect(reopened.pages[0].rotation).toBe(90);
    expect(await contents(second)).toEqual(await contents(source));
    const deleted = await exportPdf(reopened, { pages: reopened.pages, marks: [] });
    expect((await openPdf(deleted)).marks).toEqual([]);
    expect(await annotations(deleted)).toHaveLength(1);
  });

  it.each(['Subtype', 'Contents', 'Rect', 'AP', 'metadata'] as const)('외부에서 %s가 변경된 Folio 주석은 제거하지 않는다', async changed => {
    const first = await exportPdf(model, { pages: model.pages, marks: [mark()] }, font), document = await PDFDocument.load(first);
    const note = document.getPage(0).node.Annots()!.lookup(1, PDFDict);
    if (changed === 'Subtype') note.set(key('Subtype'), key('Text'));
    if (changed === 'Contents') note.set(key('Contents'), PDFHexString.fromText('외부에서 편집'));
    if (changed === 'Rect') note.set(key('Rect'), document.context.obj([90, 120, 310, 190]));
    if (changed === 'AP') note.set(key('AP'), document.context.obj({ N: document.context.register(document.context.flateStream('q Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 220, 70] })) }));
    if (changed === 'metadata') note.set(key('OfficerMark'), PDFHexString.fromText('{bad json'));
    const modified = await document.save({ updateFieldAppearances: false }), reopened = await openPdf(modified);
    expect(reopened.marks).toEqual([]);
    expect(reopened.renderBytes).toEqual(modified);
    expect(reopened.warnings.join(' ')).toContain('원본 그대로');
    expect(await annotations(await exportPdf(reopened, { pages: reopened.pages.map((page, index) => ({ ...page, rotation: (index === 0 ? 90 : page.rotation) as PdfRotation })), marks: [] }))).toHaveLength(2);
  });
});

describe('PDF 편집 경계', () => {
  it('서명 사전이 있는 PDF는 원본 사본만 허용한다', async () => {
    const document = await PDFDocument.load(source);
    const signature = document.context.obj({ Type: 'Sig', ByteRange: [0, 100, 200, 100], Contents: PDFHexString.of('0000') });
    document.catalog.set(key('Perms'), document.context.obj({ DocMDP: document.context.register(signature) }));
    const bytes = await document.save(), signed = await openPdf(bytes);
    expect(signed.readOnly).toBe(true);
    expect(signed.renderBytes).toEqual(bytes);
    expect(await exportPdf(signed, signed)).toEqual(bytes);
    await expect(exportPdf(signed, { pages: signed.pages, marks: [mark()] }, font)).rejects.toThrow('읽기 전용');
  });

  it('암호화 선언 PDF에는 명확한 오류를 반환한다', async () => {
    const document = await PDFDocument.load(source);
    document.context.trailerInfo.Encrypt = document.context.register(document.context.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)), P: -4 }));
    await expect(openPdf(await document.save())).rejects.toThrow('암호');
  });

  it('page reorder·crop 편집·중복 표식·잘못된 위치·누락 글리프·overflow는 거부한다', async () => {
    await expect(exportPdf(model, { pages: [...model.pages].reverse(), marks: [] })).rejects.toThrow('순서');
    await expect(exportPdf(model, { pages: model.pages.map(page => ({ ...page, width: page.width - 1 })), marks: [] })).rejects.toThrow('경계');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark(), mark()] }, font)).rejects.toThrow('중복');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark(0, { x: 0 })] }, font)).rejects.toThrow('표시 영역');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark(0, { text: '한글\u{10ffff}' })] }, font)).rejects.toThrow('지원하지 않습니다');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark(0, { height: 10 })] }, font)).rejects.toThrow('높이');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark()] })).rejects.toThrow('글꼴');
    await expect(exportPdf(model, { pages: model.pages, marks: [mark()] }, new Uint8Array(readFileSync('vendor/rhwp/studio/public/fonts/NotoSansKR-Regular.woff2')))).rejects.toThrow('TrueType');
    await expect(exportPdf(model, { pages: model.pages, marks: Array.from({ length: 1_001 }, (_, index) => mark(0, { id: String(index) })) }, font)).rejects.toThrow('1,000');
  });

  it('입력 32MB와 200쪽 제한을 적용한다', async () => {
    await expect(openPdf(new Uint8Array(32 * 1024 * 1024 + 1))).rejects.toThrow('32MB');
    const document = await PDFDocument.create();
    for (let page = 0; page < 201; page++) document.addPage();
    await expect(openPdf(await document.save())).rejects.toThrow('200쪽');
  });
});

describe('실제 PDF 렌더러 검증', () => {
  it.each(['Folio 12345', '문서 漢字 ぼく', '분리 한글'.normalize('NFD')])('표시 정보가 없는 양식만 화면과 인쇄에서 복구한다 (%s)', async value => {
    const document = await PDFDocument.create(), page = document.addPage([420, 320]);
    const field = document.getForm().createTextField('budget');
    field.addToPage(page, { x: 40, y: 210, width: 300, height: 50, borderWidth: 0 });
    field.addToPage(page, { x: 40, y: 135, width: 300, height: 50, borderWidth: 0 });
    field.addToPage(page, { x: 40, y: 60, width: 300, height: 50, borderWidth: 0 });
    field.setText(value);
    field.enableReadOnly();
    const widgets = field.acroField.getWidgets();
    widgets[0].dict.delete(key('AP'));
    widgets[1].dict.set(key('AP'), PDFString.of(''));
    const appearance = (widget: PDFDict) => widget.lookup(key('AP'), PDFDict).lookup(key('N')) as PDFRawStream;
    const source = await document.save({ updateFieldAppearances: false });
    const original = await annotations(source), opened = await openPdf(source, async () => font);
    const printed = await exportPdf(opened, {pages: opened.pages, marks: []}, font, false, true);
    expect(await exportPdf(opened, {pages: opened.pages, marks: []})).toEqual(source);
    const added = await exportPdf(opened, {pages: opened.pages, marks: [mark(0, {kind:'highlight',text:''})]});
    expect((await annotations(added))[0].has(key('AP'))).toBe(false);
    expect((await PDFDocument.load(added)).getForm().getTextField('budget').getText()).toBe(value);
    const canvas = await import('@napi-rs/canvas');
    Object.assign(globalThis, { DOMMatrix: canvas.DOMMatrix, Path2D: canvas.Path2D, ImageData: canvas.ImageData });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    for (const bytes of [opened.renderBytes, printed]) {
      const widgets = await annotations(bytes);
      expect(appearance(widgets[2]).getContents()).toEqual(appearance(original[2]).getContents());
      expect((await PDFDocument.load(bytes)).getForm().getTextField('budget').getText()).toBe(value);
      const task = pdfjs.getDocument({data:bytes.slice(),useSystemFonts:false,
        standardFontDataUrl:join(process.cwd(),'node_modules/pdfjs-dist/standard_fonts')+'/'});
      try {
        const page = await (await task.promise).getPage(1), surface = canvas.createCanvas(420,320), ctx = surface.getContext('2d');
        await page.render({canvas:surface as never,canvasContext:ctx as never,viewport:page.getViewport({scale:1})}).promise;
        const ink = (y:number) => ctx.getImageData(42,y,296,44).data.filter((n,i)=>i%4===0&&n<120).length;
        expect(ink(63)).toBeGreaterThan(100);
        expect(ink(138)).toBe(ink(63));
        expect(ink(213)).toBe(0); // Existing, intentionally empty appearance is authoritative.
      } finally { await task.destroy(); }
    }
  });

  it.each([false,true])('양식을 초기화하지 않고 중복된 선택지의 정확한 행을 출력한다 (혼합 %s)', async mixed => {
    const doc=await PDFDocument.create(), page=doc.addPage([420,320]), form=doc.getForm();
    const face=await doc.embedFont(StandardFonts.Helvetica);
    form.acroForm.dict.set(key('NeedAppearances'),PDFBool.True);
    form.acroForm.dict.set(key('DR'),doc.context.obj({Font:{Helvetica:face.ref}}));
    const rect={x:40,width:300,height:44,borderWidth:0,font:face};
    const blank=form.createTextField('paid');
    blank.addToPage(page,{...rect,y:232});
    blank.acroField.dict.set(key('DV'),PDFString.of('PAID'));
    blank.acroField.dict.delete(key('V'));
    blank.acroField.getWidgets()[0].dict.delete(key('AP'));
    for (const [name,y,index] of [['first',158,0],['second',86,1],['reference',14,1]] as const) {
      const field=form.createDropdown(name), ref=field.acroField;
      field.addToPage(page,{...rect,y});
      ref.setOptions(['I','WWWWWW'].map((v,i)=>({
        value:PDFString.of(!i&&name==='reference'?'A':'B'), display:PDFString.of(v),
      })));
      ref.dict.set(key('V'),PDFString.of('B'));
      ref.dict.set(key('I'),doc.context.obj([index]));
      ref.getWidgets()[0].dict.delete(key('AP'));
    }
    if(mixed){
      const other=form.createCheckBox('confirmed');
      other.addToPage(doc.addPage([420,320]));
      other.check();
    }
    const source=await doc.save({updateFieldAppearances:false});
    const loaded=await openPdf(source,async()=>font);
    const original={pages:loaded.pages,marks:[]};
    expect(await exportPdf(loaded,original)).toEqual(source);
    const withMark=await exportPdf(loaded,{...original,marks:[mark(0,{kind:'highlight',text:''})]});
    const before=await annotations(withMark);
    for(const w of before.slice(0,4))for(const name of ['AP','V','Opt'])expect(w.has(key(name))).toBe(false);
    const canvas=await import('@napi-rs/canvas');
    Object.assign(globalThis,{DOMMatrix:canvas.DOMMatrix,Path2D:canvas.Path2D,ImageData:canvas.ImageData});
    const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
    for(const bytes of [loaded.renderBytes,await exportPdf(loaded,original,font,false,true),await exportPdf(loaded,original,font,true,true)]){
      const out=(await PDFDocument.load(bytes)).getForm();
      const paid=out.getTextField('paid').acroField.dict;
      expect(paid.has(key('V'))).toBe(false);
      expect(paid.lookup(key('DV'),PDFString).decodeText()).toBe('PAID');
      const combo=out.getDropdown('second').acroField;
      expect(combo.getOptions().map(o=>o.display?.decodeText())).toEqual(['I','WWWWWW']);
      expect(combo.dict.lookup(key('V'),PDFString).decodeText()).toBe('B');
      expect(combo.dict.lookup(key('I'),PDFArray).toString()).toBe('[ 1 ]');
      if(mixed)expect(out.getCheckBox('confirmed').isChecked()).toBe(true);
      const task=pdfjs.getDocument({data:bytes.slice(),useSystemFonts:false,disableFontFace:true,useWasm:false,
        standardFontDataUrl:join(process.cwd(),'node_modules/pdfjs-dist/standard_fonts')+'/'});
      try {
        const rendered=await (await task.promise).getPage(1);
        const surface=canvas.createCanvas(420,320),ctx=surface.getContext('2d');
        await rendered.render({canvas:surface as never,canvasContext:ctx as never,viewport:rendered.getViewport({scale:1})}).promise;
        const ink=(y:number)=>ctx.getImageData(40,320-y-44,300,44).data.filter((v,i)=>i%4===0&&v<128).length;
        expect(ink(232)).toBe(0);
        expect(ink(158)).toBeGreaterThan(5);
        expect(ink(86)).toBeGreaterThan(ink(158)*2);
        expect(ink(86)).toBe(ink(14));
      } finally { await task.destroy(); }
    }
  },30000);

  it('암호·숨김·빈 입력란은 표시용 글꼴을 불러오거나 값을 그리지 않는다', async () => {
    const document = await PDFDocument.create(), page = document.addPage();
    for (const kind of ['password','hidden','blank']) {
      const field = document.getForm().createTextField(kind);
      field.addToPage(page); const widget = field.acroField.getWidgets()[0].dict;
      widget.delete(key('AP'));
      if (kind!=='blank') field.setText('비공개');
      if (kind==='password') field.enablePassword();
      if (kind==='hidden') widget.set(key('F'), document.context.obj(2));
    }
    const source = await document.save({updateFieldAppearances:false});
    let loaded=0;
    const opened=await openPdf(source, async () => { loaded++; return font; });
    expect(loaded).toBe(0);
    expect(opened.renderBytes).toEqual(source);
  });


  it('PDF.js가 한국어 annotation contents와 내장된 appearance를 읽는다', async () => {
    const canvas = await import('@napi-rs/canvas');
    Object.assign(globalThis, { DOMMatrix: canvas.DOMMatrix, Path2D: canvas.Path2D, ImageData: canvas.ImageData });
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const bytes = await exportPdf(model, { pages: model.pages, marks: [mark()] }, font);
    const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, standardFontDataUrl: join(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')+'/' });
    const document = await task.promise;
    try {
      const page = await document.getPage(1), notes = await page.getAnnotations();
      expect(notes.find(note => note.subtype === 'FreeText')?.contentsObj.str).toBe(mark().text);
      const viewport = page.getViewport({ scale: 1 }), surface = canvas.createCanvas(viewport.width, viewport.height);
      await page.render({ canvas: surface as never, canvasContext: surface.getContext('2d') as never, viewport }).promise;
      mkdirSync(output, { recursive: true }); writeFileSync(join(output, 'officer-pdf-korean-pdfjs.png'), surface.toBuffer('image/png'));
    } finally { await task.destroy(); }
  });

  it.each([mark().text, '한글과 漢字·顔顏颜\n東京 ぼくの本 ✦✧ ქართული·韓國'])('PDF를 다시 열어 글자와 내장 윤곽을 보존한다 (%s)', async text => {
    const marks = [mark(0, { text, width: 320 })];
    const bytes = await exportPdf(model, { pages: model.pages, marks }, font);
    expect((await openPdf(bytes)).marks).toEqual(marks);
    const note = (await annotations(bytes))[1], ap = note.lookup(key('AP'), PDFDict).lookup(key('N')) as PDFRawStream;
    const fontDictionary = ap.dict.lookup(key('Resources'), PDFDict).lookup(key('Font'), PDFDict).lookup(key('OffFont'), PDFDict);
    const descriptor = fontDictionary.lookup(key('DescendantFonts'), PDFArray).lookup(0, PDFDict).lookup(key('FontDescriptor'), PDFDict);
    const subset = fontkit.create(decodePDFRawStream(descriptor.lookup(key('FontFile2')) as PDFRawStream).decode());
    const original = fontkit.create(font), operators = new TextDecoder().decode(decodePDFRawStream(ap).decode());
    const encoded = Array.from(operators.matchAll(/<([A-F\d]+)> Tj/g), match => match[1].match(/.{4}/g)!.map(cid => Number.parseInt(cid, 16)));
    const lines = text.split('\n');
    expect(encoded).toHaveLength(lines.length);
    for (let line = 0; line < lines.length; line++) {
      const expected = original.layout(lines[line]).glyphs;
      expect(encoded[line]).toHaveLength(expected.length);
      expect(expected.every(glyph => glyph.id !== 0)).toBe(true);
      for (let glyph = 0; glyph < expected.length; glyph++) expect(subset.getGlyph(encoded[line][glyph]).path.toSVG()).toEqual(expected[glyph].path.toSVG());
    }
  });

  it.skipIf(!pdftoppm)('Poppler 렌더링의 네 회전에서 텍스트와 강조가 crop 좌표 안에 표시된다', async () => {
    const marks = rotations.flatMap((_, index) => [mark(index), mark(index, { id: `highlight-${index}`, kind: 'highlight', x: 100, y: 80, width: 100, height: 25, text: '', color: '#ffff00' })]);
    const bytes = await exportPdf(model, { pages: model.pages, marks }, font);
    mkdirSync(output, { recursive: true }); const path = join(output, 'officer-pdf-annotations.pdf'); writeFileSync(path, bytes);
    for (const [index, rotation] of rotations.entries()) {
      const prefix = join(output, `officer-pdf-rotation-${rotation}`);
      execFileSync(pdftoppm!, ['-f', String(index + 1), '-l', String(index + 1), '-singlefile', '-r', '72', '-cropbox', path, prefix], { timeout: 30_000, stdio: 'pipe' });
      const ppm = readFileSync(`${prefix}.ppm`), header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 100).toString())!;
      const width = Number(header[1]), height = Number(header[2]), pixels = ppm.subarray(header[0].length);
      expect([width, height]).toEqual(rotation % 180 ? [250, 400] : [400, 250]);
      let redPixels = 0, yellowPixels = 0;
      const bounds = rotation === 0 ? [40, 130, 260, 200] : rotation === 90 ? [50, 40, 120, 260] : rotation === 180 ? [140, 50, 360, 120] : [130, 140, 200, 360];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 3, [r, g, b] = pixels.subarray(offset, offset + 3);
        if (r > 100 && r > g * 1.5 && r > b * 1.5) {
          redPixels++;
          expect(x).toBeGreaterThanOrEqual(bounds[0] - 1); expect(x).toBeLessThanOrEqual(bounds[2] + 1);
          expect(y).toBeGreaterThanOrEqual(bounds[1] - 1); expect(y).toBeLessThanOrEqual(bounds[3] + 1);
        }
        if (r > 240 && g > 240 && b < 230) yellowPixels++;
      }
      expect(redPixels).toBeGreaterThan(100); expect(yellowPixels).toBeGreaterThan(1_000);
    }
  });
});

describe('사진·그리기의 PDF 저장',()=>{
 it('embeds transparent images and vector ink on every rotation, preserving original contents and editable metadata',async()=>{
  const canvas=await import('@napi-rs/canvas'),surface=canvas.createCanvas(30,20),ctx=surface.getContext('2d');ctx.fillStyle='#cc0000';ctx.fillRect(8,4,12,12);
  const imageData=surface.toDataURL('image/png');
  const marks=rotations.flatMap((_,sourceIndex)=>[
   mark(sourceIndex,{id:`photo-${sourceIndex}`,kind:'image',text:'',width:90,height:60,imageData}),
   mark(sourceIndex,{id:`pen-${sourceIndex}`,kind:'ink',text:'',x:190,width:90,height:60,points:[[.1,.1],[.5,.9],[.9,.2]],lineWidth:3}),
  ]);
  const saved=await exportPdf(model,{pages:model.pages,marks}),reopened=await openPdf(saved);
  expect(reopened.warnings).toEqual([]);expect(reopened.marks).toEqual(marks);expect(await contents(saved)).toEqual(await contents(source));
  expect(await exportPdf(reopened,reopened)).toEqual(saved);
  const notes=await annotations(saved);expect(notes.map(n=>n.get(key('Subtype'))?.toString())).toEqual(['/Square','/Stamp','/Ink']);
  const appearance=notes[1].lookup(key('AP'),PDFDict).lookup(key('N')) as PDFRawStream;
  const image=appearance.dict.lookup(key('Resources'),PDFDict).lookup(key('XObject'),PDFDict).lookup(key('OffImage')) as PDFRawStream;
  expect(image.dict.get(key('SMask'))).toBeTruthy();
  const doc=await PDFDocument.load(saved);const note=doc.getPage(0).node.Annots()!.lookup(1,PDFDict);const ap=note.lookup(key('AP'),PDFDict).lookup(key('N')) as PDFRawStream;
  const changed=ap.dict.lookup(key('Resources'),PDFDict).lookup(key('XObject'),PDFDict).lookup(key('OffImage')) as PDFRawStream;changed.dict.set(key('Width'),doc.context.obj(99));
  const externallyChanged=await openPdf(await doc.save());expect(externallyChanged.marks.some(m=>m.id==='photo-0')).toBe(false);expect(externallyChanged.warnings.join()).toContain('원본 그대로');
  writeFileSync(join(output,'transparent-photo.png'),surface.toBuffer('image/png'));writeFileSync(join(output,'photos-ink.pdf'),saved);
 });
 it('rejects malformed image data, oversized drawings and invalid stroke coordinates',async()=>{
  for(const props of [{kind:'image',imageData:'data:image/svg+xml;base64,AAAA'},{kind:'ink',points:[[0,2]],lineWidth:2},{kind:'ink',points:[[0,0]],lineWidth:100}])await expect(exportPdf(model,{pages:model.pages,marks:[mark(0,{text:'',...props} as Partial<PdfMark>)]})).rejects.toThrow();
 });
});

describe('Android print copy', () => {
  it('fits mixed crop boxes on a single size and leaves the original annotation objects editable', async () => {
    const marks = rotations.map((_, i) => mark(i));
    const saved = await exportPdf(model, { pages: model.pages, marks }, font);
    const reopened = await openPdf(saved);
    const printed = await exportPdf(reopened, reopened, undefined, true);
    const copy = await PDFDocument.load(printed);
    for (const page of copy.getPages()) {
      expect(page.getRotation().angle).toBe(0);
      expect(page.getCropBox()).toEqual({ x: 0, y: 0, width: 400, height: 250 });
      expect(page.node.Annots()?.size() ?? 0).toBe(0);
    }
    expect(await exportPdf(reopened, reopened)).toEqual(saved);
    expect(reopened.marks).toEqual(marks);
    expect((await annotations(saved)).length).toBe(2);
    expect((await openPdf(printed)).marks).toEqual([]);
  });

  it('prints the selected state of a form with no content stream and no nonprinting annotations', async () => {
    const document = await PDFDocument.create(), ctx = document.context;
    const page = document.addPage([240, 350]);
    page.setRotation(degrees(270));
    const appearance = ctx.flateStream('0 0 20 20 re f', {
      Type:'XObject', Subtype:'Form', BBox:[0,0,20,20], Matrix:[0,-1,1,0,0,20],
    });
    const stream = ctx.register(appearance);
    for (const flags of [0, 2, 4, 6]) {
      page.node.addAnnot(ctx.register(ctx.obj({
        Type:'Annot', Subtype:'Widget', Rect:[20,30,60,70], AS:'Yes', F:flags, AP:{N:{Yes:stream}}
      })));
    }
    const opened = await openPdf(await document.save({updateFieldAppearances:false}));
    const copy = await exportPdf(opened, opened, undefined, true);
    const layers = (await contents(copy)).map(s => Buffer.from(s, 'base64').toString()).join(' ');
    expect(layers.match(/ Do Q/g)).toHaveLength(1);
    expect(layers).toContain('2 0 0 2 20 30 cm');
    expect((await annotations(opened.source)).length).toBe(4);
  });

  it.skipIf(!pdftoppm)('renders Korean type, a stamp and printed external notes in place at every right angle', async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const stamp = createCanvas(45, 30), g = stamp.getContext('2d');
    g.fillStyle = '#00ac14'; g.fillRect(5, 4, 32, 21);
    const imageData = stamp.toDataURL('image/png');
    const render = (bytes: Uint8Array, tag: string) => {
      const stem = join(output, 'print-' + tag);
      writeFileSync(stem+'.pdf', bytes);
      execFileSync(pdftoppm!, ['-singlefile', '-f','1','-cropbox','-r','72',stem+'.pdf',stem]);
      const ppm = readFileSync(stem+'.ppm');
      const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0,100).toString())!;
      return {width:+header[1],height:+header[2],pixels:ppm.subarray(header[0].length)};
    };
    for (const rotation of rotations) {
      const pages = model.pages.map(p => ({...p, rotation}));
      const marks = [mark(0), mark(0,{id:'stamp', kind:'image', x:285, y:200, width:90, height:60, text:'', imageData})];
      const saved = await exportPdf(model,{pages,marks},font);
      const printed = await exportPdf(model,{pages,marks},font,true);
      const a = render(saved,rotation+'-saved'), b = render(printed,rotation+'-printed');
      expect([b.width,b.height]).toEqual([a.width,a.height]);
      let diff=0, red=0, green=0, blue=0;
      for(let k=0;k<b.pixels.length;k+=3) {
        const r=b.pixels[k],g=b.pixels[k+1],v=b.pixels[k+2];
        if(r>130&&g<70&&v<70) red++;
        if(g>135&&r<60&&v<60) green++;
        if(v>200&&g<60&&r<60) blue++;
        if(Math.max(Math.abs(r-a.pixels[k]),Math.abs(g-a.pixels[k+1]),Math.abs(v-a.pixels[k+2]))>40) diff++;
      }
      expect(red).toBeGreaterThan(100);
      expect(green).toBeGreaterThan(1800);
      expect(blue).toBeGreaterThan(250);
      expect(diff, 'rotation '+rotation).toBeLessThan(a.width*a.height*.004);
    }
  });
});

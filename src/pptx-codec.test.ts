// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import * as P from '@office-kit/pptx';
import { inspectPptx, safePrintPptx } from './pptx-codec';

vi.mock('./pptx-render', async importOriginal => {
  const original = await importOriginal<typeof import('./pptx-render')>();
  return { ...original, renderSlideToSvg: vi.fn(original.renderSlideToSvg) };
});

const output = mkdtempSync(join(tmpdir(), 'officer-pptx-test-'));
const reference = join(process.cwd(), 'tests/fixtures/presentation-independent-reference.pptx');
afterAll(() => rmSync(output, { recursive: true, force: true }));
const bytes = (value: string) => new TextEncoder().encode(value);
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
let source: Uint8Array;
// jsdom has no canvas metrics. The renderer uses its own documented fallback.
const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
afterAll(() => canvas.mockRestore());

async function mutate(input: Uint8Array, change: (zip: JSZip) => Promise<void> | void): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(input); await change(zip);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
async function replacePart(input: Uint8Array, path: string, transform: (xml: string) => string) {
  return mutate(input, async zip => { zip.file(path, transform(await zip.file(path)!.async('string'))); });
}
async function payloadChanges(before: Uint8Array, after: Uint8Array): Promise<string[]> {
  const a = await JSZip.loadAsync(before), b = await JSZip.loadAsync(after), changes: string[] = [];
  for (const [name, entry] of Object.entries(a.files)) if (!entry.dir) {
    const saved = b.file(name);
    if (!saved || !Buffer.from(await entry.async('uint8array')).equals(Buffer.from(await saved.async('uint8array')))) changes.push(name);
  }
  return changes;
}
function patchCentral(input: Uint8Array, change: (data: DataView, at: number, name: string) => void): Uint8Array {
  const result = input.slice(), view = new DataView(result.buffer);
  const end = result.length - 22, count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index++) {
    const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
    change(view, at, new TextDecoder().decode(result.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + extra + comment;
  }
  return result;
}

beforeAll(async () => {
  const pres = P.createPresentation(), slide = P.addTitleSlide(pres, 'Folio 한글 편집');
  const title = P.getSlideShapes(slide)[0];
  P.setShapeParagraphs(title, [{ runs: [
    { text: '앞 ', format: { bold: true } }, { text: '내용', format: { italic: true } }, { text: ' 뒤', format: { underline: true } },
  ] }]);
  P.setShapeRunHyperlink(title, 0, 2, 'https://example.invalid/keep');
  P.setSlideNotes(slide, '발표자 메모 한글 보존');
  const next = P.addTitleSlide(pres, '표와 그림');
  P.addSlideTable(next, { x: P.inches(.5), y: P.inches(2), w: P.inches(5), h: P.inches(2), rows: [['항목', '값'], ['한글', '42']], firstRow: true });
  P.addSlideImage(next, png, { x: P.inches(7), y: P.inches(2), w: P.inches(2), h: P.inches(2) });
  source = await mutate(await P.savePresentation(pres), async zip => {
    zip.file('customXml/item1.xml', '<?xml version="1.0"?><custom xmlns="urn:officer">  공백과 줄바꿈\r\n보존 </custom>');
    zip.file('ppt/embeddings/opaque.bin', new Uint8Array([0, 1, 2, 255, 0, 9]));
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>', '<Default Extension="bin" ContentType="application/octet-stream"/><!--원본 주석--></Types>'));
    const slideXml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    zip.file('ppt/slides/slide1.xml', slideXml.replace('</p:sld>', '<p:extLst><p:ext uri="officer-opaque"><z:data xmlns:z="urn:officer" foo="bar">미지원 확장 보존</z:data></p:ext></p:extLst></p:sld>'));
  });
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'officer-pptx-source.pptx'), source);
});

describe('PPTX 원본 보존과 편집', () => {
  it('텍스트와 셀 편집 후 미수정 XML·그림·메모·임베디드 데이터를 그대로 보존한다', async () => {
    const opened = await inspectPptx(source), [first, second] = P.getSlides(opened.presentation);
    expect(opened.slideCount).toBe(2);
    P.setShapeText(P.getSlideShapes(first)[0], '앞 수정 뒤', { preserveFormatting: true });
    const table = P.getSlideShapes(second).find(shape => P.isTableShape(shape))!;
    P.setTableCellText(P.getTableCells(table)[1][1], '43', { preserveFormatting: true });
    const saved = await P.savePresentation(opened.presentation), reopened = await inspectPptx(saved);
    expect((await payloadChanges(source, saved)).sort()).toEqual(['[Content_Types].xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml']);
    const shape = P.getSlideShapes(P.getSlides(reopened.presentation)[0])[0];
    expect(P.getShapeText(shape)).toBe('앞 수정 뒤');
    expect(P.getShapeRunFormat(shape, 0, 0)?.bold).toBe(true);
    expect(P.getShapeRunFormat(shape, 0, 2)?.underline).toBe(true);
    expect(P.getShapeRunHyperlink(shape, 0, 2)).toBe('https://example.invalid/keep');
    expect(P.getSlideXmlString(P.getSlides(reopened.presentation)[0])).toContain('미지원 확장 보존');
    writeFileSync(join(output, 'officer-pptx-edited.pptx'), saved);
  });

  it('새 슬라이드를 추가해도 기존 슬라이드와 관계·미지원 parts를 재생성하지 않는다', async () => {
    const opened = await inspectPptx(source);
    P.addTitleSlide(opened.presentation, '추가한 슬라이드');
    const saved = await P.savePresentation(opened.presentation), reopened = await inspectPptx(saved);
    expect(reopened.slideCount).toBe(3);
    expect(await payloadChanges(source, saved)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels']));
    expect((await payloadChanges(source, saved)).filter(name => /slides\/|notesSlides\/|media\/|embeddings\/|customXml\//.test(name))).toEqual([]);
    writeFileSync(join(output, 'officer-pptx-added-slide.pptx'), saved);
  });

  it('정렬은 slide 파일명이 아닌 presentation의 관계 순서를 따른다', async () => {
    const input = await replacePart(source, 'ppt/presentation.xml', xml => xml.replace(/(<p:sldId [^>]+\/>)(<p:sldId [^>]+\/>)/, '$2$1'));
    const opened = await inspectPptx(input);
    expect(P.getSlideText(P.getSlides(opened.presentation)[0])).toContain('표와 그림');
  });

  it.skipIf(!existsSync(reference))('독립 python-pptx 생산 문서의 차트·embedded workbook·그림·메모를 보존한다', async () => {
    const path = reference;
    const input = new Uint8Array(readFileSync(path)), opened = await inspectPptx(input);
    const target = P.getSlideShapes(P.getSlides(opened.presentation)[0]).find(shape => P.hasShapeText(shape))!;
    P.setShapeText(target, P.getShapeText(target) + ' 수정', { preserveFormatting: true });
    const saved = await P.savePresentation(opened.presentation);
    expect((await inspectPptx(saved)).slideCount).toBe(3);
    expect((await payloadChanges(input, saved)).filter(name => /charts\/|embeddings\/|media\/|notesSlides\//.test(name))).toEqual([]);
    writeFileSync(join(output, 'independent-edited.pptx'), saved);
  });
});

describe('PPTX 입력 경계', () => {
  it('일반 ZIP·Word·암호화 Office 파일과 32MB 초과 입력을 거부한다', async () => {
    await expect(inspectPptx(new Uint8Array())).rejects.toThrow('ZIP');
    await expect(inspectPptx(new Uint8Array(32 * 1024 * 1024 + 1))).rejects.toThrow('32MB');
    await expect(inspectPptx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).rejects.toThrow('암호화');
    await expect(inspectPptx(await mutate(source, zip => { zip.remove('ppt/presentation.xml'); }))).rejects.toThrow('본문');
  });

  it.each(['ppt/vbaProject.bin', '_xmlsignatures/sig1.xml'])('%s를 열기 전에 명시적으로 거부한다', async name => {
    await expect(inspectPptx(await mutate(source, zip => { zip.file(name, '<x/>'); }))).rejects.toThrow(/매크로|서명/);
  });

  it('매크로 content type과 서명 relationship으로 표시된 문서도 거부한다', async () => {
    await expect(inspectPptx(await replacePart(source, '[Content_Types].xml', xml => xml.replace('application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml', 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml')))).rejects.toThrow('매크로');
    await expect(inspectPptx(await replacePart(source, '_rels/.rels', xml => xml.replace('</Relationships>', '<Relationship Id="sig" Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="origin.sigs"/></Relationships>')))).rejects.toThrow('서명');
  });

  it('ZIP 암호화 flags, ZIP64, 중복 이름과 선언된 압축 해제 한도를 검사한다', async () => {
    await expect(inspectPptx(patchCentral(source, (view, at) => { view.setUint16(at + 8, 1, true); }))).rejects.toThrow('암호화');
    await expect(inspectPptx(patchCentral(source, (view, at) => { view.setUint32(at + 24, 0xffffffff, true); }))).rejects.toThrow('ZIP64');
    await expect(inspectPptx(await mutate(source, zip => { zip.file('PPT/PRESENTATION.XML', '<x/>'); }))).rejects.toThrow('중복');
    await expect(inspectPptx(patchCentral(source, (view, at, name) => { if (name === 'ppt/embeddings/opaque.bin') view.setUint32(at + 24, 129 * 1024 * 1024, true); }))).rejects.toThrow('128MB');
    await expect(inspectPptx(patchCentral(source, (view, at, name) => { if (name === '[Content_Types].xml') view.setUint32(at + 24, 17 * 1024 * 1024, true); }))).rejects.toThrow('16MB');
    await expect(inspectPptx(patchCentral(source, (view, at, name) => { if (name.endsWith('.xml')) view.setUint32(at + 24, 16 * 1024 * 1024, true); }))).rejects.toThrow('64MB');
    const many = source.slice(), data = new DataView(many.buffer), end = many.length - 22;
    data.setUint16(end + 8, 5001, true); data.setUint16(end + 10, 5001, true);
    await expect(inspectPptx(many)).rejects.toThrow('5000');
  });

  it('실제 inflate가 선언 크기를 넘으면 파싱 전에 중단한다', async () => {
    const under = patchCentral(source, (view, at, name) => { if (name === '[Content_Types].xml') view.setUint32(at + 24, 1, true); });
    await expect(inspectPptx(under)).rejects.toThrow('실제 압축 해제');
  });

  it('XML 깊이·요소·병합 범위·인코딩·문자 참조를 제한한다', async () => {
    for (const xml of ['<x>'.repeat(129) + '</x>'.repeat(129), '<x>' + '<a/>'.repeat(100001) + '</x>', '<x gridSpan="10000000"/>', '<x>&#0;</x>', '<!DOCTYPE x [<!ENTITY a "test">]><x>&a;</x>', `<x>${'가'.repeat(2_000_001)}</x>`]) {
      await expect(inspectPptx(await mutate(source, zip => { zip.file('customXml/item1.xml', xml); }))).rejects.toThrow(/XML|DTD|병합/);
    }
    await expect(inspectPptx(await mutate(source, zip => { zip.file('customXml/item1.xml', new Uint8Array([0xff])); }))).rejects.toThrow('인코딩');
    expect((await inspectPptx(await mutate(source, zip => { zip.file('customXml/item1.xml', '<x><![CDATA[ & literal ]]><a v="&amp;">&#x1f600;</a></x>'); }))).slideCount).toBe(2);
  });

  it('Strict namespace, 201슬라이드와 외부 본문 관계를 명확히 거부한다', async () => {
    await expect(inspectPptx(await replacePart(source, 'ppt/presentation.xml', xml => xml.replaceAll('http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main')))).rejects.toThrow('Strict');
    await expect(inspectPptx(await replacePart(source, 'ppt/presentation.xml', xml => xml.replace('</p:sldIdLst>', '<p:sldId id="999" r:id="extra"/>'.repeat(199) + '</p:sldIdLst>')))).rejects.toThrow('200');
    await expect(inspectPptx(await replacePart(source, '_rels/.rels', xml => xml.replace('Target="ppt/presentation.xml"', 'Target="https://example.invalid/p.pptx" TargetMode="External"')))).rejects.toThrow('외부 파일');
  });
});

describe('PPTX 인쇄 미리보기', () => {
  it('실제 공유 renderer로 한글·표·그림을 SVG 배율이 유지되는 슬라이드별 인쇄 HTML에 담는다', async () => {
    const printed = await safePrintPptx(source), doc = new DOMParser().parseFromString(printed.html, 'text/html');
    expect(printed.pageCount).toBe(2);
    expect(printed.page.width).toBeCloseTo(338.666, 2);
    expect(doc.querySelectorAll('.officer-print-page')).toHaveLength(2);
    expect(doc.body.textContent).toContain('내용');
    expect(doc.body.textContent).toContain('한글');
    expect(doc.querySelector('foreignObject')).toBeNull();
    expect(doc.querySelector('svg text')).not.toBeNull();
    expect(doc.querySelector('image')?.getAttribute('href')).toMatch(/^data:image\/png;base64,/);
    expect(doc.querySelector('[href="https://example.invalid/keep"]')).toBeNull();
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toContain("default-src 'none'");
    writeFileSync(join(output, 'officer-pptx-print.html'), printed.html);
  });

  it('원격 이미지를 가져오지 않고 원본 관계를 유지하며 대체 표시를 알린다', async () => {
    const linked = await mutate(source, async zip => {
      zip.file('ppt/slides/slide2.xml', (await zip.file('ppt/slides/slide2.xml')!.async('string')).replace('r:embed=', 'r:link='));
      zip.file('ppt/slides/_rels/slide2.xml.rels', (await zip.file('ppt/slides/_rels/slide2.xml.rels')!.async('string')).replace(/Target="\.\.\/media\/image1.png"/, 'Target="https://example.invalid/tracker.png" TargetMode="External"'));
    });
    const opened = await inspectPptx(linked);
    expect(opened.warnings.join(' ')).toContain('외부 파일');
    const printed = await safePrintPptx(linked);
    expect(printed.warnings!.join(' ')).toContain('대체 표시');
    const doc = new DOMParser().parseFromString(printed.html, 'text/html');
    expect(doc.querySelector('[href^="https:"]')).toBeNull();
    expect((await payloadChanges(linked, await P.savePresentation(opened.presentation))).filter(name => name.endsWith('.rels'))).toEqual([]);
  });

  it('renderer 출력에 실행 코드·원격 CSS·SVG 리소스가 있어도 인쇄 HTML에서 제거한다', async () => {
    const renderer = await import('./pptx-render');
    const mock = vi.mocked(renderer.renderSlideToSvg).mockReturnValue('<svg xmlns="http://www.w3.org/2000/svg" onload="bad()"><script>bad()</script><g style="background:url(https://example.invalid/track)"><image href="https://example.invalid/a.png"/><image href="data:image/svg+xml;base64,PHN2Zy8+"/><a href="javascript:bad()"><text>유지할 한글</text></a><rect fill="url(#local)"/></g><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://example.invalid"/><span onclick="bad()">본문</span></div></foreignObject></svg>');
    try {
      const printed = await safePrintPptx(source), doc = new DOMParser().parseFromString(printed.html, 'text/html');
      expect(doc.querySelector('script,iframe,[onload],[onclick],[href^="https:"],[href^="javascript:"],[href^="data:image/svg"]')).toBeNull();
      expect(doc.querySelector('svg [style*="url("]')).toBeNull();
      expect(doc.querySelector('rect')?.getAttribute('fill')).toBe('url(#local)');
      expect(doc.body.textContent).toContain('유지할 한글');
      expect(printed.warnings!.join(' ')).toContain('제외');
    } finally { mock.mockRestore(); }
  });
});

describe('PPTX 호환성 회귀', () => {
  it('삭제한 슬라이드를 가리키는 확장만 제거한다 (office-kit/pptx #500)', async () => {
    const input = await replacePart(source, 'ppt/presentation.xml', xml => {
      const ids = Array.from(xml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g), m => m[1]);
      expect(ids).toHaveLength(2);
      return xml.replace('</p:presentation>', `<p:extLst xmlns:z="urn:folio:test">
        <p:ext uri="retained"><z:keep r:id="${ids[0]}"/></p:ext>
        <p:ext uri="removed"><z:ref r:id="${ids[1]}"/></p:ext>
        <p:ext uri="opaque"><z:other>그대로</z:other></p:ext>
      </p:extLst></p:presentation>`);
    });
    const {presentation} = await inspectPptx(input);
    P.removeSlide(presentation, P.getSlides(presentation)[1]);
    const saved = await P.savePresentation(presentation);
    const xml = await (await JSZip.loadAsync(saved)).file('ppt/presentation.xml')!.async('string');
    expect(xml).not.toContain('uri="removed"');
    expect(xml).toContain('uri="retained"');
    expect(xml).toContain('그대로');
    expect((await inspectPptx(saved)).slideCount).toBe(1);
  });

  it('생성일과 변경일의 W3CDTF 형식을 선언한다 (office-kit/pptx #499)', async () => {
    const {presentation} = await inspectPptx(source);
    const created='2026-12-24T00:00:00Z',modified='2026-12-24T01:00:00Z';
    P.setCoreProperties(presentation,{created,modified});
    const saved = await P.savePresentation(presentation);
    const xml = await (await JSZip.loadAsync(saved)).file('docProps/core.xml')!.async('string');
    const core = new DOMParser().parseFromString(xml,'application/xml');
    for (const name of ['created','modified']) {
      const dt = core.getElementsByTagNameNS('http://purl.org/dc/terms/',name)[0];
      expect(dt.getAttributeNS('http://www.w3.org/2001/XMLSchema-instance','type')).toBe('dcterms:W3CDTF');
      expect(dt.textContent).toBe(name==='created'?created:modified);
    }
  });

  it.each([false,true])('수식과 대체 그림을 중복 없이 표시하고 보존한다 (office-kit/pptx #491, #496 · 감싸기 %s)', async wrapped => {
    const fresh=P.createPresentation();
    P.addTitleSlide(fresh,'발표용 수식');
    const input = await replacePart(await P.savePresentation(fresh),'ppt/slides/slide1.xml',xml=>
      xml.replace(/<p:sp>[\s\S]*?<\/p:sp>/,shape=>{
        const math=shape.replace('</a:p>',`<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"
          xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath>
          <m:r><m:t>721+82</m:t></m:r></m:oMath></a14:m></a:p>`);
        return wrapped?`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
          xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><mc:Choice Requires="a14">${math}</mc:Choice>
          <mc:Fallback>${shape.replace('발표용 수식','대체 그림')}</mc:Fallback></mc:AlternateContent>`:math;
      }));
    const verify = async (bytes:Uint8Array) => {
      const {presentation} = await inspectPptx(bytes);
      const slide=P.getSlides(presentation)[0];
      const titles=P.getSlideShapes(slide).filter(s=>P.getShapeText(s).includes('발표용 수식'));
      expect(titles).toHaveLength(1);
      expect(P.getShapeParagraphElements(titles[0],0).filter(e=>e.kind==='math')).toHaveLength(1);
      const svg=(await import('./pptx-render')).renderSlideToSvg(presentation,slide);
      const text=new DOMParser().parseFromString(svg,'image/svg+xml').documentElement.textContent;
      expect(text).toContain('721');
      expect(text).not.toContain('대체 그림');
      return presentation;
    };
    const checked=await verify(input);
    P.setSlideNotes(P.getSlides(checked)[0],'한글 메모');
    const saved=await P.savePresentation(checked);
    await verify(saved);
    if(wrapped)expect(await (await JSZip.loadAsync(saved)).file('ppt/slides/slide1.xml')!.async('string')).toContain('대체 그림');
  });
});


it.each(['','<p:defaultTextStyle/>','<p:defaultTextStyle><a:lvl1pPr><a:defRPr kern="8800"/></a:lvl1pPr></p:defaultTextStyle>'])('PPTX 기본 글자 서식 %s을 빈 값과 지정한 값으로 구분한다 (#2368)',async style=>{
  const path='ppt/presentation.xml',def=/<p:defaultTextStyle(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/p:defaultTextStyle>)/;
  let file=await mutate(source,async zip=>{
    const xml=(await zip.file(path)!.async('string')).replace(def,'');
    zip.file(path,xml.replace('</p:presentation>',style+'</p:presentation>'));
  });
  for(let i=0;i<2;i++) {
    const opened=await inspectPptx(file);
    file=await P.savePresentation(opened.presentation);
    const xml=await (await JSZip.loadAsync(file)).file(path)!.async('string');
    const saved=xml.match(def)?.[0]??'';
    if(style.includes('kern'))expect(saved).toContain('kern="8800"');
    else expect(saved).not.toMatch(/lvl[1-9]pPr|defRPr/);
  }
});

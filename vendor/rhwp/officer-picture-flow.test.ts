// @vitest-environment node
import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { inflateRawSync, deflateRawSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import init, { HwpDocument } from './core/rhwp.js';
import { consumeWasmDocumentExport } from './studio/src/core/export-content-loss';

beforeAll(async () => { await init({ module_or_path: readFileSync(new URL('./core/rhwp_bg.wasm', import.meta.url)) }); });
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWBQAAAAASUVORK5CYII=', 'base64'));
async function fixture() {
  const d = HwpDocument.createEmpty(); d.createBlankDocument();
  try {
    const t = JSON.parse(d.createTable(0, 0, 0, 1, 1));
    for (let p = 0; p < 4; p++) d.splitParagraphInCell(0, t.paraIdx, t.controlIdx, 0, p, 0);
    for (const [p, text] of [[0, '첫 번째 설명'], [2, '두 번째 설명'], [4, '그림 아래 본문']] as const) {
      d.insertTextInCell(0, t.paraIdx, t.controlIdx, 0, p, 0, text);
    }
    for (const p of [1, 3]) d.insertPicture(0, t.paraIdx, 0, JSON.stringify([{ controlIndex: t.controlIdx, cellIndex: 0, cellParaIndex: p }]), png, 12000, 7200, 1, 1, 'png', 'test');
    const zip = await JSZip.loadAsync(d.exportHwpx());
    const section = await zip.file('Contents/section0.xml')!.async('string');
    // Build genuine inline pictures in distinct cell paragraphs. insertPicture's
    // public API creates floating siblings of the table, so relocate them here.
    const xml = new JSDOM(section, { contentType: 'text/xml' }).window.document;
    const hp = 'http://www.hancom.co.kr/hwpml/2011/paragraph';
    const paragraphs = [...xml.getElementsByTagNameNS(hp, 'tc')[0].getElementsByTagNameNS(hp, 'p')];
    [...xml.getElementsByTagNameNS(hp, 'pic')].forEach((pic, i) => {
      const pos = pic.getElementsByTagNameNS(hp, 'pos')[0];
      for (const [name, value] of Object.entries({ treatAsChar: '1', affectLSpacing: '1', vertRelTo: 'PARA', horzRelTo: 'PARA', vertOffset: '0', horzOffset: '0' })) pos.setAttribute(name, value);
      paragraphs[i * 2 + 1].getElementsByTagNameNS(hp, 'run')[0].appendChild(pic);
    });
    for (const lines of [...xml.getElementsByTagNameNS(hp, 'linesegarray')]) lines.remove();
    zip.file('Contents/section0.xml', xml.documentElement.outerHTML);
    const converted = new HwpDocument(await zip.generateAsync({ type: 'uint8array' }));
    try {
      const cfb = XLSX.CFB.read(converted.exportHwp(), { type: 'array' });
      const body = cfb.FileIndex[cfb.FullPaths.findIndex(path => path.endsWith('/BodyText/Section0'))];
      const raw = inflateRawSync(body.content), records: Buffer[] = [];
      for (let at = 0; at < raw.length;) {
        const start = at, header = raw.readUInt32LE(at); at += 4;
        let size = header >>> 20;
        if (size === 4095) { size = raw.readUInt32LE(at); at += 4; }
        at += size;
        // HWP import, unlike HWPX, leaves these absent picture line records
        // for the renderer to compose. This is the reported document shape.
        if ((header & 1023) !== 69) records.push(raw.subarray(start, at));
      }
      body.content = deflateRawSync(Buffer.concat(records)); body.size = body.content.length;
      return new Uint8Array(XLSX.CFB.write(cfb, { type: 'buffer' }));
    } finally { converted.free(); }
  } finally { d.free(); }
}
function assertNoOverlap(d: HwpDocument) {
  const svg = d.renderPageSvg(0);
  const images = [...svg.matchAll(/<image\b[^>]*>/g)].map(([tag]) => ({
    y: Number(tag.match(/\by="([^"]+)"/)![1]), height: Number(tag.match(/\bheight="([^"]+)"/)![1]),
  }));
  expect(images).toHaveLength(2);
  expect(images[1].y).toBeGreaterThanOrEqual(images[0].y + images[0].height);
  const xml = new JSDOM(svg, { contentType: 'image/svg+xml' }).window.document;
  const body = [...xml.getElementsByTagName('text')].find(node => node.textContent?.includes('그'));
  expect(body).toBeTruthy();
  expect(Number(body!.getAttribute('y'))).toBeGreaterThanOrEqual(images[1].y + images[1].height);
}
it.each(['hwp', 'hwpx'] as const)('%s: caption replacement preserves picture flow through undo and save/reopen', async format => {
  const d = new HwpDocument(await fixture());
  try {
    const t = JSON.parse(d.getControls()).find((c: { ctrlId: string }) => c.ctrlId === 'tbl');
    assertNoOverlap(d);
    const before = d.saveSnapshot();
    d.deleteTextInCell(0, t.para, t.controlIndex, 0, 2, 0, 4);
    d.insertTextInCell(0, t.para, t.controlIndex, 0, 2, 0, '정산');
    d.deleteTextInCell(0, t.para, t.controlIndex, 0, 0, 0, 4);
    // The same atomic replacement used by Korean IME composition.
    d.insertTextInCellDeferredPagination(0, t.para, t.controlIndex, 0, 0, 0, 'ㄱ');
    d.replaceTextInCellDeferredPagination(0, t.para, t.controlIndex, 0, 0, 0, 1, '결제');
    d.flushDeferredPagination();
    assertNoOverlap(d);
    const result = consumeWasmDocumentExport(format === 'hwp' ? d.exportHwpWithReport() : d.exportHwpxWithReport());
    expect(result.contentLoss.count).toBe(0);
    const reopened = new HwpDocument(result.bytes);
    try { assertNoOverlap(reopened); } finally { reopened.free(); }
    const after = d.saveSnapshot();
    d.restoreSnapshot(before); assertNoOverlap(d);
    d.restoreSnapshot(after); assertNoOverlap(d);
    d.discardSnapshot(before); d.discardSnapshot(after);
  } finally { d.free(); }
});

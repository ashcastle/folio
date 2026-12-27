import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Synthetic interoperability fixtures; no claim of Excel/Hancom provenance.
const destination = 'output/xlsx-encoding';
await mkdir(destination, { recursive: true });
const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('인코딩');
sheet.getCell('A1').value = 'Excel XML 인코딩';
sheet.getCell('A2').value = '한글\uFEFF🙂 � 원본';
sheet.getCell('A2').note = '메모 한글\uFEFF🙂';
sheet.getCell('A2').font = { name: 'Arial', bold: true, color: { theme: 1 } };
sheet.getCell('B2').value = 12; sheet.getCell('B2').numFmt = '#,##0.00';
sheet.getCell('C2').value = { formula: 'B2*2', result: 24 };
sheet.getCell('A3').value = { text: '공식 페이지', hyperlink: 'https://example.com/' };
sheet.getColumn(1).width = 36; sheet.getRow(2).height = 32;
sheet.addTable({ name: 'Table1', ref: 'A5', headerRow: true, columns: [{ name: '항목' }, { name: '금액' }], rows: [['한글 자료', 10], ['두 번째', 20]] });
const image = book.addImage({ base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3eoAAAAASUVORK5CYII=', extension: 'png' });
sheet.addImage(image, { tl: { col: 4, row: 1 }, ext: { width: 32, height: 32 } });
book.addWorksheet('보존 시트').getCell('A1').value = '두 번째 한글\uFEFF🙂';
const original = await JSZip.loadAsync(await book.xlsx.writeBuffer());
original.file('customXml/item1.xml', '<custom xmlns="urn:officer:encoding">원본 한글\uFEFF🙂</custom>');
for (const file of Object.values(original.files)) {
  if (/^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(file.name)) original.file(file.name, (await file.async('string')).replace(/Target="\.\.\//g, 'Target="/xl/'));
}
const reference = await original.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
await writeFile(`${destination}/reference.xlsx`, reference);
const fixtures = [];
for (const encoding of ['utf8-bom', 'utf16le', 'utf16be', 'mixed']) {
  const zip = await JSZip.loadAsync(reference);
  let index = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir || !/\.(?:xml|rels|vml)$/.test(file.name)) continue;
    const kind = encoding === 'mixed' ? ['utf8', 'utf16le', 'utf16be'][index++ % 3] : encoding === 'utf8-bom' ? 'utf8' : encoding;
    const source = (await file.async('string')).replace(/encoding="UTF-8"/i, `encoding="${kind === 'utf8' ? 'UTF-8' : 'UTF-16'}"`);
    const bytes = Buffer.from('\uFEFF' + source, kind === 'utf16be' ? 'utf16le' : kind);
    zip.file(file.name, kind === 'utf16be' ? bytes.swap16() : bytes);
  }
  const path = `${destination}/${encoding}.xlsx`, bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await writeFile(path, bytes);
  await writeFile(`${destination}/${encoding}.json`, JSON.stringify({ reference: `${destination}/reference.xlsx`, edits: [{ sheet: 0, r: 1, c: 0, v: '수정 한글\uFEFF🙂 � 확인' }], output: `${destination}/${encoding}-saved.xlsx` }, null, 2) + '\n');
  fixtures.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
}
await writeFile(`${destination}/fixtures.json`, JSON.stringify(fixtures, null, 2) + '\n');
console.log(JSON.stringify(fixtures));

import { build } from 'vite';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'darwin') throw new Error('This regression check requires macOS WebKit and Swift.');
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'officer-webkit-'));
try {
  let bytes;
  if (process.argv[2]) bytes = await readFile(resolve(process.argv[2]));
  else {
    const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('BOM 회귀 검사');
    sheet.getCell('A1').value = '한글 & <태그> · 앞\uFEFF뒤';
    sheet.getCell('B2').value = 46320; sheet.getCell('B2').numFmt = 'yyyy-mm-dd';
    sheet.getCell('C2').value = { formula: 'B2+1', result: 46321 };
    sheet.views = [{ state: 'frozen', ySplit: 1, topLeftCell: 'A2' }];
    book.addWorksheet('두 번째').getCell('A1').value = '두 번째 시트';
    const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
    for (const file of Object.values(zip.files)) {
      if (!/\.(?:xml|rels)$/.test(file.name)) continue;
      let xml = await file.async('string');
      if (xml.includes('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')) {
        xml = xml.replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
          .replace(/(<\/?)([A-Za-z][\w]*)(?=[\s/>])/g, '$1x:$2');
      }
      zip.file(file.name, '\uFEFF' + xml);
    }
    bytes = await zip.generateAsync({ type: 'uint8array' });
  }
  // An optional scenario supplies a UTF-8 reference for fixtures in encodings
  // SheetJS cannot decode, and explicit cell edits to verify the save overlay.
  const scenario = process.argv[3] ? JSON.parse(await readFile(resolve(process.argv[3]), 'utf8')) : {};
  const reference = XLSX.read(scenario.reference ? await readFile(resolve(scenario.reference)) : bytes, { type: 'array', cellNF: true });
  const expected = reference.SheetNames.map(name => ({ name, cells: Object.entries(reference.Sheets[name])
    .filter(([address, cell]) => !address.startsWith('!') && cell.v !== undefined)
    .map(([address, cell]) => ({ ...XLSX.utils.decode_cell(address), v: cell.v, f: cell.f, z: cell.z })) }));
  await build({ configFile: false, root, logLevel: 'error', build: { target: 'es2022', outDir: join(temp, 'bundle'), emptyOutDir: true,
    lib: { entry: join(root, 'spreadsheet/src/codec.ts'), name: 'OfficerCodec', formats: ['iife'], fileName: () => 'codec.js' } } });
  const input = join(temp, 'input.json');
  await writeFile(input, JSON.stringify({ bytes: Array.from(bytes), expected, edits: scenario.edits ?? [], returnBytes: !!scenario.output }));
  const result = spawnSync('swift', [join(root, 'scripts/test-spreadsheet-webkit.swift'), join(temp, 'bundle/codec.js'), input, ...(scenario.output ? [resolve(scenario.output)] : [])], { stdio: 'inherit', timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Native WebKit regression failed (${result.status ?? result.signal}).`);
} finally { await rm(temp, { recursive: true, force: true }); }

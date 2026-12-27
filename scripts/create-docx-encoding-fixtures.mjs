import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

// Run create-page-field-fixtures.mjs first. These are synthetic OPC documents,
// not files saved by Word or Hancom. Package contents differ only in encoding
// and the Unicode text added explicitly below.
const directory = 'output/docx-encoding';
await mkdir(directory, { recursive: true });
const manifest = JSON.parse(await readFile('output/document-fields/expected.json', 'utf8'));
const original = manifest.fixtures.find(item => item.id === 'page-fields-sections');
if (!original) throw new Error('Run scripts/create-page-field-fixtures.mjs first.');
const input = await readFile('output/document-fields/' + original.file);
const suffix = ' · 한글\uFEFF🙂';
function expectedText(value) {
  if (typeof value === 'string') {
    if (/^(HEADER|FOOTER) /.test(value)) return value.replace(/^(.*?)( \||$)/, '$1' + suffix + '$2');
    if (/^BODY S\d PAGE \d$/.test(value)) return value + suffix;
    return value;
  }
  if (Array.isArray(value)) return value.map(expectedText);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expectedText(item)]));
  return value;
}
const fixtures = [];
for (const encoding of ['utf8-bom', 'utf16le', 'utf16be', 'mixed']) {
  const zip = await JSZip.loadAsync(input), parts = {};
  let index = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !/\.(xml|rels)$/.test(entry.name)) continue;
    const kind = encoding === 'mixed' ? ['utf8-bom', 'utf16le', 'utf16be'][index++ % 3] : encoding;
    const xml = (await entry.async('string')).replace(/^\uFEFF/, '').replace(/^<\?xml[^?]*\?>/, '')
      .replace(/BODY S\d PAGE \d(?=<)/g, '$&' + suffix)
      .replace(/(?:HEADER|FOOTER) [^<|]*(?=<)/g, '$&' + suffix);
    const declaration = `<?xml version="1.0" encoding="${kind === 'utf8-bom' ? 'UTF-8' : 'UTF-16'}" standalone="yes"?>`;
    const encoded = Buffer.from('\uFEFF' + declaration + xml, kind === 'utf8-bom' ? 'utf8' : 'utf16le');
    if (kind === 'utf16be') encoded.swap16();
    zip.file(entry.name, encoded); parts[entry.name] = kind;
  }
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), file = encoding + '.docx';
  await writeFile(directory + '/' + file, bytes);
  fixtures.push({ ...expectedText(original), id: 'encoding-' + encoding, file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), description: 'Synthetic seven-page DOCX with ' + encoding + ' XML parts and Korean/non-BMP text.', encodings: parts });
}
await writeFile(directory + '/expected.json', JSON.stringify({ description: 'DOCX XML encoding regression fixtures', generator: 'scripts/create-docx-encoding-fixtures.mjs', fixtures }, null, 2) + '\n');
console.log(fixtures.map(item => `${item.file}: ${item.bytes} bytes, ${item.pageCount} pages`).join('\n'));

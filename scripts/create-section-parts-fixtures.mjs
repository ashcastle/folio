// Synthetic OOXML regression inputs, not output captured from Word or Hancom.
// Run: node scripts/create-section-parts-fixtures.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const output = fileURLToPath(new URL('../output/section-parts/', import.meta.url));
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const P = 'http://schemas.openxmlformats.org/package/2006/relationships';
const fixedDate = new Date('2026-01-01T00:00:00Z');
const xml = body => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`;
const escapeXml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const mm = twips => Math.round(twips * 25.4 / 1440 * 1000) / 1000;
const paragraph = text => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>${escapeXml(text)}</w:t></w:r></w:p>`;
const portrait = { width: 11906, height: 16838 };
const landscape = { width: 16838, height: 11906 };
const margins = (header, footer, left = 1200, right = 1200) => ({ top: 1440, bottom: 1440, left, right, header, footer, gutter: 0 });
const section = (id, pageCount, options = {}) => ({ id, pageCount, titlePg: false, start: 1, size: portrait, margins: margins(400, 450), refs: {}, ...options });

const cases = [
  {
    id: 'section-variants',
    description: 'Three sections and seven pages; first/even/default selection, independent type inheritance, numbering restart, historical references and landscape page geometry.',
    evenAndOddHeaders: true,
    sections: [
      section('S1', 3, { titlePg: true, refs: { first: 'S1 FIRST', even: 'S1 EVEN', default: 'S1 ODD' } }),
      section('S2', 2, { start: 8, margins: margins(600, 660, 1440, 1080), refs: { even: 'S2 EVEN' }, historical: true }),
      section('S3', 2, { titlePg: true, size: landscape, margins: margins(500, 720, 1080, 1080), refs: { first: 'S3 FIRST' } }),
    ],
    expectedLabels: ['S1 FIRST', 'S1 EVEN', 'S1 ODD', 'S2 EVEN', 'S1 ODD', 'S3 FIRST', 'S2 EVEN'],
  },
  {
    id: 'missing-variants-blank',
    description: 'In the first section, enabled but undefined first/even stories are blank; they must not fall back to the default story.',
    evenAndOddHeaders: true,
    sections: [section('MISSING', 3, { titlePg: true, refs: { default: 'MISSING ODD' } })],
    expectedLabels: [null, null, 'MISSING ODD'],
  },
  {
    id: 'disabled-variants-ignored',
    description: 'Explicit false titlePg and evenAndOddHeaders make existing first/even stories inactive on all three pages.',
    evenAndOddHeaders: false,
    sections: [section('DISABLED', 3, { refs: { first: 'DISABLED FIRST MUST NOT SHOW', even: 'DISABLED EVEN MUST NOT SHOW', default: 'DISABLED DEFAULT' } })],
    expectedLabels: ['DISABLED DEFAULT', 'DISABLED DEFAULT', 'DISABLED DEFAULT'],
  },
];

async function build(testCase) {
  const zip = new JSZip();
  const put = (name, content) => zip.file(name, content, { date: fixedDate, createFolders: false });
  const relationships = [
    { id: 'rStyles', type: 'styles', target: 'styles.xml' },
    { id: 'rSettings', type: 'settings', target: 'settings.xml' },
  ];
  const storyParts = [];
  const refsBySection = new Map();
  function story(kind, variant, label, sectionId, historical = false) {
    const suffix = historical ? 'historical' : variant;
    const path = `word/${kind}-${sectionId.toLowerCase()}-${suffix}.xml`;
    const relationshipId = `r${kind}${sectionId}${suffix}`;
    const text = `${kind.toUpperCase()} ${label}`;
    const root = kind === 'header' ? 'hdr' : 'ftr';
    put(path, xml(`<w:${root} xmlns:w="${W}">${paragraph(text)}</w:${root}>`));
    relationships.push({ id: relationshipId, type: kind, target: path.slice(5) });
    const result = { path, relationshipId, text, variant, sectionId, historical };
    storyParts.push({ kind, ...result });
    return result;
  }
  for (const item of testCase.sections) {
    const refs = { header: {}, footer: {}, historical: {} };
    for (const [variant, label] of Object.entries(item.refs)) {
      for (const kind of ['header', 'footer']) refs[kind][variant] = story(kind, variant, label, item.id);
    }
    if (item.historical) {
      for (const kind of ['header', 'footer']) refs.historical[kind] = story(kind, 'default', 'HISTORICAL MUST NOT SHOW', item.id, true);
    }
    refsBySection.set(item.id, refs);
  }
  function references(refs) {
    return ['header', 'footer'].map(kind => Object.entries(refs[kind]).map(([variant, part]) => `<w:${kind}Reference w:type="${variant}" r:id="${part.relationshipId}"/>`).join('')).join('');
  }
  function sectionProperties(item) {
    const refs = refsBySection.get(item.id);
    const size = `<w:pgSz w:w="${item.size.width}" w:h="${item.size.height}"${item.size.width > item.size.height ? ' w:orient="landscape"' : ''}/>`;
    const margin = `<w:pgMar ${Object.entries(item.margins).map(([key, value]) => `w:${key}="${value}"`).join(' ')}/>`;
    const history = item.historical ? `<w:sectPrChange w:id="1" w:author="Officer synthetic fixture" w:date="2026-01-01T00:00:00Z"><w:sectPr><w:headerReference w:type="default" r:id="${refs.historical.header.relationshipId}"/><w:footerReference w:type="default" r:id="${refs.historical.footer.relationshipId}"/><w:type w:val="nextPage"/>${size}${margin}<w:titlePg/></w:sectPr></w:sectPrChange>` : '';
    return `<w:sectPr>${references(refs)}<w:type w:val="nextPage"/>${size}${margin}<w:pgNumType w:start="${item.start}"/><w:titlePg w:val="${item.titlePg ? 'true' : 'false'}"/>${history}</w:sectPr>`;
  }
  const body = [];
  const pages = [];
  const inherited = { header: {}, footer: {} };
  for (const [sectionIndex, item] of testCase.sections.entries()) {
    const refs = refsBySection.get(item.id);
    for (const kind of ['header', 'footer']) Object.assign(inherited[kind], refs[kind]);
    for (let sectionPage = 1; sectionPage <= item.pageCount; sectionPage++) {
      const bodyMarker = `BODY ${item.id} PAGE ${sectionPage}`;
      const pageNumber = item.start + sectionPage - 1;
      const variant = item.titlePg && sectionPage === 1 ? 'first' : testCase.evenAndOddHeaders && pageNumber % 2 === 0 ? 'even' : 'default';
      body.push(paragraph(bodyMarker));
      if (sectionPage < item.pageCount) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      const header = inherited.header[variant] ?? null;
      const footer = inherited.footer[variant] ?? null;
      const label = testCase.expectedLabels[pages.length];
      // The independently written label list catches accidental expectation drift.
      assert.equal(header?.text ?? null, label === null ? null : `HEADER ${label}`);
      assert.equal(footer?.text ?? null, label === null ? null : `FOOTER ${label}`);
      pages.push({
        physicalPage: pages.length + 1, sectionIndex, sectionId: item.id, sectionPage, pageNumber, bodyMarker, variant,
        headerText: header?.text ?? null, footerText: footer?.text ?? null,
        headerPath: header?.path ?? null, footerPath: footer?.path ?? null,
        headerSourceSection: header?.sectionId ?? null, footerSourceSection: footer?.sectionId ?? null,
        page: {
          width: mm(item.size.width), height: mm(item.size.height),
          marginTop: mm(item.margins.top), marginBottom: mm(item.margins.bottom),
          marginLeft: mm(item.margins.left), marginRight: mm(item.margins.right),
          headerDistance: mm(item.margins.header), footerDistance: mm(item.margins.footer),
        },
      });
    }
    const sectPr = sectionProperties(item);
    body.push(sectionIndex === testCase.sections.length - 1 ? sectPr : `<w:p><w:pPr>${sectPr}</w:pPr></w:p>`);
  }
  put('word/document.xml', xml(`<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}</w:body></w:document>`));
  put('word/settings.xml', xml(`<w:settings xmlns:w="${W}"><w:evenAndOddHeaders w:val="${testCase.evenAndOddHeaders ? 'true' : 'false'}"/></w:settings>`));
  put('word/styles.xml', xml(`<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`));
  put('_rels/.rels', xml(`<Relationships xmlns="${P}"><Relationship Id="rDocument" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`));
  put('word/_rels/document.xml.rels', xml(`<Relationships xmlns="${P}">${relationships.map(rel => `<Relationship Id="${rel.id}" Type="${R}/${rel.type}" Target="${rel.target}" TargetMode="Internal"/>`).join('')}</Relationships>`));
  const contentTypes = [
    ['/word/document.xml', 'document.main'], ['/word/styles.xml', 'styles'], ['/word/settings.xml', 'settings'],
    ...storyParts.map(part => [`/${part.path}`, part.kind]),
  ];
  put('[Content_Types].xml', xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${contentTypes.map(([path, type]) => `<Override PartName="${path}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join('')}</Types>`));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'DOS' });
  const file = `${testCase.id}.docx`;
  await writeFile(`${output}/${file}`, bytes);
  // Reopen the exact output, verify ZIP CRC and every relationship target.
  const reopened = await JSZip.loadAsync(await readFile(`${output}/${file}`), { checkCRC32: true });
  for (const rel of relationships) assert.ok(reopened.file(`word/${rel.target}`), `missing ${rel.target}`);
  const main = await reopened.file('word/document.xml').async('string');
  assert.equal((main.match(/<w:br w:type="page"\/>/g) ?? []).length, pages.length - testCase.sections.length);
  for (const page of pages) assert.equal(main.split(page.bodyMarker).length - 1, 1);
  return {
    id: testCase.id, file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    description: testCase.description, pageCount: pages.length, evenAndOddHeaders: testCase.evenAndOddHeaders,
    sections: testCase.sections.map((item, sectionIndex) => ({ sectionIndex, id: item.id, pageCount: item.pageCount, titlePg: item.titlePg, pageNumberStart: item.start, sizeTwips: item.size, marginsTwips: item.margins, explicitReferences: refsBySection.get(item.id), hasHistoricalSectPrChange: !!item.historical })),
    pages,
    inactiveStoryTexts: storyParts.filter(part => !pages.some(page => page.headerPath === part.path || page.footerPath === part.path)).map(part => part.text),
    allStoryParts: storyParts,
  };
}

await mkdir(output, { recursive: true });
const fixtures = [];
for (const testCase of cases) fixtures.push(await build(testCase));
const manifest = {
  schemaVersion: 1,
  description: 'Synthetic OOXML inputs with explicit requested expectations; not an observed Word or Hancom reference rendering.',
  generator: 'scripts/create-section-parts-fixtures.mjs',
  coordinateUnits: { sectionIndex: 'zero-based', physicalPage: 'one-based', sectionPage: 'one-based', pageNumber: 'display number after pgNumType start', page: 'millimetres', sizeTwips: 'twips', marginsTwips: 'twips' },
  rules: [
    'First story takes precedence only on sectionPage 1 with titlePg=true.',
    'When enabled, even/default selection follows the requested displayed page number contract, including a first page numbered 8.',
    'Missing story references inherit by kind and variant from previous live sections; with no prior definition the result is blank, represented by null.',
    'titlePg=false and evenAndOddHeaders=false ignore the corresponding first/even references.',
    'References inside historical sectPrChange are not live definitions.',
  ],
  sources: [
    { url: 'https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.wordprocessing.headerreference?view=openxml-3.0.1', purpose: 'Per-type inheritance and blank first-section stories.' },
    { url: 'https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.wordprocessing.evenandoddheaders', purpose: 'Enabled/disabled story semantics. Its reproduced ISO wording counts section-relative pages independently of pgNumType; this fixture intentionally tests the requested displayed-number contract instead.' },
    { url: 'https://officeprotocoldoc.z19.web.core.windows.net/files/MS-OE376/%5BMS-OE376%5D-140210.pdf', purpose: 'MS-OE376 2.1.302(a) documents Word using pgNumType.start parity on the first page when titlePg is absent; cited as compatibility context, not a renderer validation.' },
  ],
  validation: { zipCrcAndRelationshipTargets: 'verified by generator', bodyMarkersAndManualBreaks: 'verified by generator', nativeWkRendering: 'pending parent harness', referenceWordOrHancomRendering: 'not performed' },
  fixtures,
};
await writeFile(`${output}/expected.json`, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(fixtures.map(item => `${item.file}: ${item.pageCount} expected pages; ${item.bytes} bytes; ${item.sha256}`).join('\n'));

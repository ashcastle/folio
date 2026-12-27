/** Test-only OOXML fixture and inventory reader; never imported by the application. */
import JSZip from 'jszip';

export const ADVANCED_MARKERS = {
  title: 'Advanced DOCX preservation fixture',
  original: 'EDIT_ME: Original project description.',
  edited: 'EDIT_ME: Updated project description.',
  image: 'IMAGE: embedded application icon.',
  textbox: 'TEXTBOX: preserve this floating shape.',
  commentAnchor: 'COMMENTED: quoted scope note.',
  comment: 'COMMENT: clarify acceptance criteria.',
  inserted: 'INSERTED: revised feature.',
  deleted: 'DELETED: retired feature.',
  footnote: 'FOOTNOTE: supporting detail must survive.',
  header: 'HEADER: advanced fixture',
  footer: 'FOOTER: preservation check',
  landscape: 'LANDSCAPE: second section.',
} as const;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const V = 'urn:schemas-microsoft-com:vml';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const textRun = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const paragraph = (value: string) => `<w:p>${textRun(value)}</w:p>`;
const relation = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
const relationships = (content: string) => `${declaration}<Relationships xmlns="${REL}">${content}</Relationships>`;
const section = (landscape: boolean) => `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/><w:type w:val="nextPage"/><w:pgSz w:w="${landscape ? 15840 : 12240}" w:h="${landscape ? 12240 : 15840}"${landscape ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/><w:cols w:space="720"/></w:sectPr>`;

/** Build a small, valid OPC package using an existing PNG as its embedded image. */
export async function createAdvancedFixture(png: Uint8Array): Promise<Uint8Array> {
  const zip = new JSZip();
  const image = `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="609600" cy="609600"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="101" name="Fixture image" descr="Embedded 32 pixel application icon"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="101" name="fixture-icon.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="609600" cy="609600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const textbox = `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>2286000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="2743200" cy="685800"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="201" name="Fixture floating text box"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2743200" cy="685800"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="17375E"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent>${paragraph(ADVANCED_MARKERS.textbox)}</w:txbxContent></wps:txbx><wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="ctr"><a:spAutoFit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype><v:shape id="FixtureTextbox" type="#_x0000_t202" style="position:absolute;margin-left:180pt;margin-top:0;width:216pt;height:54pt;z-index:251658240" fillcolor="#fff2cc" strokecolor="#17375e"><v:textbox><w:txbxContent>${paragraph(ADVANCED_MARKERS.textbox)}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  const equation = `<w:p>${textRun('EQUATION: ')}<m:oMath><m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>${textRun(' is one half.')}</w:p>`;
  const comment = `<w:p><w:commentRangeStart w:id="0"/>${textRun(ADVANCED_MARKERS.commentAnchor)}<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r></w:p>`;
  const revisions = `<w:p>${textRun('TRACKED: ')}<w:ins w:id="11" w:author="Fixture Author" w:date="2026-10-13T00:00:00Z">${textRun(ADVANCED_MARKERS.inserted)}</w:ins>${textRun(' ')}<w:del w:id="12" w:author="Fixture Author" w:date="2026-10-13T00:01:00Z"><w:r><w:delText>${escape(ADVANCED_MARKERS.deleted)}</w:delText></w:r></w:del></w:p>`;
  const footnoteReference = `<w:p>${textRun('Footnote reference follows this sentence.')}<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="14400" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:color="17375E"/>`).join('')}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="7200"/><w:gridCol w:w="7200"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="7200" w:type="dxa"/></w:tcPr>${paragraph('Wide section left cell')}</w:tc><w:tc><w:tcPr><w:tcW w:w="7200" w:type="dxa"/></w:tcPr>${paragraph('Wide section right cell')}</w:tc></w:tr></w:tbl>`;
  zip.file('word/document.xml', `${declaration}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:m="${M}" xmlns:wps="${WPS}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="${V}" xmlns:o="urn:schemas-microsoft-com:office:office" mc:Ignorable="wps"><w:body><w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${textRun(ADVANCED_MARKERS.title)}</w:p>${paragraph(ADVANCED_MARKERS.original)}${paragraph(ADVANCED_MARKERS.image)}${image}${textbox}${equation}${comment}${revisions}${footnoteReference}<w:p><w:pPr>${section(false)}</w:pPr></w:p>${paragraph(ADVANCED_MARKERS.landscape)}${table}${paragraph('The first section is portrait; this section is landscape.')}${section(true)}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', relationships([
    relation('rIdStyles', 'styles', 'styles.xml'), relation('rIdSettings', 'settings', 'settings.xml'), relation('rIdImage', 'image', 'media/fixture-icon.png'),
    relation('rIdHeader', 'header', 'header1.xml'), relation('rIdFooter', 'footer', 'footer1.xml'), relation('rIdComments', 'comments', 'comments.xml'), relation('rIdFootnotes', 'footnotes', 'footnotes.xml'),
  ].join('')));
  zip.file('word/header1.xml', `${declaration}<w:hdr xmlns:w="${W}" xmlns:r="${R}">${paragraph(ADVANCED_MARKERS.header)}</w:hdr>`);
  zip.file('word/footer1.xml', `${declaration}<w:ftr xmlns:w="${W}" xmlns:r="${R}"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${textRun(`${ADVANCED_MARKERS.footer} · `)}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${textRun('1')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`);
  zip.file('word/comments.xml', `${declaration}<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="Fixture Reviewer" w:initials="FR" w:date="2026-10-13T00:00:00Z">${paragraph(ADVANCED_MARKERS.comment)}</w:comment></w:comments>`);
  zip.file('word/footnotes.xml', `${declaration}<w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${textRun(` ${ADVANCED_MARKERS.footnote}`)}</w:p></w:footnote></w:footnotes>`);
  zip.file('word/styles.xml', `${declaration}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Malgun Gothic"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:color w:val="17375E"/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="18"/></w:rPr></w:style><w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style><w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/></w:style></w:styles>`);
  zip.file('word/settings.xml', `${declaration}<w:settings xmlns:w="${W}"><w:zoom w:percent="100"/><w:proofState w:spelling="clean" w:grammar="clean"/><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  zip.file('word/media/fixture-icon.png', png);
  zip.file('_rels/.rels', `${declaration}<Relationships xmlns="${REL}"><Relationship Id="rIdDocument" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rIdCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `${declaration}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${ADVANCED_MARKERS.title}</dc:title><dc:creator>Estimate Editor QA</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2026-10-13T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-10-13T00:00:00Z</dcterms:modified></cp:coreProperties>`);
  const types: Record<string, string> = { '/word/document.xml': 'document.main', '/word/header1.xml': 'header', '/word/footer1.xml': 'footer', '/word/comments.xml': 'comments', '/word/footnotes.xml': 'footnotes', '/word/styles.xml': 'styles', '/word/settings.xml': 'settings' };
  zip.file('[Content_Types].xml', `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${Object.entries(types).map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export type AdvancedInventory = Awaited<ReturnType<typeof inspectAdvancedFixture>>;

/** Inspect features by relationships and semantic content; export may rename package parts/IDs. */
export async function inspectAdvancedFixture(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const documents = new Map<string, XMLDocument>();
  const parse = async (name: string): Promise<XMLDocument> => {
    if (documents.has(name)) return documents.get(name)!;
    const part = zip.file(name);
    if (!part) throw new Error(`Missing package part: ${name}`);
    const doc = new DOMParser().parseFromString(await part.async('string'), 'application/xml');
    if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error(`Malformed XML: ${name}`);
    documents.set(name, doc);
    return doc;
  };
  const all = (root: Document | Element, namespace: string, localName: string) => Array.from(root.getElementsByTagNameNS(namespace, localName));
  const attr = (node: Element, name: string) => node.getAttributeNS(W, name);
  const wordText = (root: Document | Element) => all(root, W, 't').map(node => node.textContent ?? '').join('');
  const main = await parse('word/document.xml');
  const rels = all(await parse('word/_rels/document.xml.rels'), REL, 'Relationship').map(el => ({ id: el.getAttribute('Id')!, type: el.getAttribute('Type')!.split('/').at(-1)!, target: el.getAttribute('Target')!, external: el.getAttribute('TargetMode') === 'External' }));
  const target = (value: string) => new URL(value, 'https://package.invalid/word/document.xml').pathname.slice(1);
  const related = async (kind: string) => Promise.all(rels.filter(rel => rel.type === kind && !rel.external).map(rel => parse(target(rel.target))));
  const headers = await related('header'), footers = await related('footer'), commentParts = await related('comments'), footnoteParts = await related('footnotes');
  const comments = commentParts.flatMap(part => all(part, W, 'comment').map(el => ({ id: attr(el, 'id'), author: attr(el, 'author'), text: wordText(el) })));
  const footnotes = footnoteParts.flatMap(part => all(part, W, 'footnote').filter(el => !attr(el, 'type')).map(el => ({ id: attr(el, 'id'), text: wordText(el) })));
  const textboxes = [...all(main, WPS, 'txbx'), ...all(main, V, 'textbox')].map(wordText);
  const images: { relationId: string; target: string; bytes: Uint8Array }[] = [];
  for (const blip of all(main, A, 'blip')) {
    const id = blip.getAttributeNS(R, 'embed'), relationship = rels.find(rel => rel.id === id && rel.type === 'image');
    if (!relationship) throw new Error(`Image relationship missing: ${id}`);
    const partName = target(relationship.target), part = zip.file(partName);
    if (!part) throw new Error(`Image part missing: ${partName}`);
    images.push({ relationId: id!, target: partName, bytes: await part.async('uint8array') });
  }
  const missingTargets = rels.filter(rel => !rel.external && !zip.file(target(rel.target))).map(rel => target(rel.target));
  return {
    text: wordText(main), textboxes, images, missingTargets,
    headerTexts: headers.map(wordText), footerTexts: footers.map(wordText),
    footerPageFields: footers.flatMap(footer => all(footer, W, 'instrText').map(el => el.textContent?.trim())).filter(text => text === 'PAGE'),
    commentStarts: all(main, W, 'commentRangeStart').map(el => attr(el, 'id')),
    commentEnds: all(main, W, 'commentRangeEnd').map(el => attr(el, 'id')),
    commentReferences: all(main, W, 'commentReference').map(el => attr(el, 'id')), comments,
    insertions: all(main, W, 'ins').map(el => ({ author: attr(el, 'author'), text: wordText(el) })),
    deletions: all(main, W, 'del').map(el => ({ author: attr(el, 'author'), text: all(el, W, 'delText').map(text => text.textContent ?? '').join('') })),
    footnoteReferences: all(main, W, 'footnoteReference').map(el => attr(el, 'id')), footnotes,
    fractions: all(main, M, 'f').map(el => ({ numerator: all(el, M, 'num').flatMap(part => all(part, M, 't')).map(text => text.textContent).join(''), denominator: all(el, M, 'den').flatMap(part => all(part, M, 't')).map(text => text.textContent).join('') })),
    floatingObjects: all(main, WP, 'anchor').length,
    sections: all(main, W, 'sectPr').map(el => {
      const size = all(el, W, 'pgSz')[0];
      return { width: Number(size ? attr(size, 'w') : 0), height: Number(size ? attr(size, 'h') : 0), orientation: size ? attr(size, 'orient') || 'portrait' : 'portrait', headers: all(el, W, 'headerReference').map(ref => ref.getAttributeNS(R, 'id')), footers: all(el, W, 'footerReference').map(ref => ref.getAttributeNS(R, 'id')) };
    }),
  };
}

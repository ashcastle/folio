import JSZip from 'jszip';

/** Independent OOXML input: deliberately does not use Folio's DOCX writer. */
export async function numberingFixture() {
  const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const zip=new JSZip();
  const paragraph=(text:string,properties='')=>`<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const num=(id:string,level=0)=>`<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
  const body=[paragraph('번호 목록 검증'),paragraph('첫 항목',num('44')),paragraph('하위 항목',num('44',1)),paragraph('둘째 하위 항목',num('44',1)),paragraph('중간 설명'),paragraph('이어지는 항목',num('44')),paragraph('다시 시작한 하위 항목',num('44',1)),paragraph('스타일로 연결한 항목','<w:pStyle w:val="ListDerived"/>'),paragraph('번호 없는 본문','<w:pStyle w:val="ListDerived"/>'+num('0')),paragraph('별도 목록',num('45'))].join('');
  zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`);
  zip.file('_rels/.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`);
  zip.file('word/document.xml',`<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`);
  zip.file('word/styles.xml',`<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="Apple SD Gothic Neo"/><w:sz w:val="28"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="ListBase"><w:pPr>${num('44')}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="ListDerived"><w:basedOn w:val="ListBase"/></w:style></w:styles>`);
  zip.file('word/numbering.xml',`<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="7"><w:multiLevelType w:val="multilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum><w:num w:numId="44"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride></w:num><w:num w:numId="45"><w:abstractNumId w:val="7"/></w:num></w:numbering>`);
  return zip.generateAsync({type:'uint8array'});
}

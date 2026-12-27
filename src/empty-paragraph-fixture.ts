import JSZip from 'jszip';

/** Independent OOXML input; never goes through Folio's DOCX writer. */
export async function emptyParagraphFixture(){
 const zip=new JSZip(),W='http://schemas.openxmlformats.org/wordprocessingml/2006/main',R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const paragraph=(text='',properties='')=>`<w:p><w:pPr>${properties}</w:pPr>${text?`<w:r><w:t>${text}</w:t></w:r>`:''}</w:p>`;
 const entry='<w:pStyle w:val="Entry"/>',direct='<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:sz w:val="40"/><w:i/><w:color w:val="990000"/><w:lang w:val="ko-KR"/></w:rPr>';
 zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>`);
 zip.file('_rels/.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`);
 zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/header" Target="header1.xml"/></Relationships>`);
 zip.file('word/styles.xml',`<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="28"/><w:color w:val="222222"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Entry"><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:sz w:val="36"/><w:b/><w:color w:val="17375E"/></w:rPr></w:style></w:styles>`);
 zip.file('word/header1.xml',`<w:hdr xmlns:w="${W}">${paragraph('',entry)}</w:hdr>`);
 zip.file('word/document.xml',`<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${[
  paragraph('스타일 18pt 빈 줄'),paragraph('',entry),
  paragraph('직접 지정 20pt 빈 줄'),paragraph('',direct),
  paragraph('본문은 14pt',direct),
  paragraph('기본 14pt 빈 줄'),paragraph(),
  '<w:tbl><w:tblPr><w:tblW w:w="7000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="7000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="7000" w:type="dxa"/></w:tcPr>'+paragraph('',entry)+'</w:tc></w:tr></w:tbl>',
  paragraph('검증 문서 끝'),
 ].join('')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`);
 return zip.generateAsync({type:'uint8array'});
}

import {strToU8,zipSync} from 'fflate';

// An inherited table indent, a continued list, an explicit restart and a Unicode bullet.
// A second numId using the same abstractNum is not itself an explicit restart.
export function wordStyleFixture() {
  const rel='http://schemas.openxmlformats.org/package/2006/relationships';
  const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const parts={};
  const add=(path,body)=>{parts[path]=strToU8('<?xml version="1.0" encoding="UTF-8"?>'+body);};
  const link=(i,type,path)=>`<Relationship Id="rId${i}" Type="${office}/${type}" Target="${path}"/>`;
  add('_rels/.rels',`<Relationships xmlns="${rel}">${link(1,'officeDocument','word/document.xml')}</Relationships>`);
  add('word/_rels/document.xml.rels',`<Relationships xmlns="${rel}">${link(1,'styles','styles.xml')}${link(2,'numbering','numbering.xml')}</Relationships>`);
  add('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
    ['document','styles','numbering'].map(name=>`<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name==='document'?'document.main':name}+xml"/>`).join('')+'</Types>');
  add('word/styles.xml',`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:styleId="Review"><w:name w:val="검토표"/><w:tblPr><w:tblInd w:w="720" w:type="dxa"/></w:tblPr></w:style></w:styles>`);
  const style=(id,format,label)=>`<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${label}"/></w:lvl></w:abstractNum>`;
  const list=(id,abstract,restart=false)=>`<w:num w:numId="${id}"><w:abstractNumId w:val="${abstract}"/>${restart?'<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>':''}</w:num>`;
  add('word/numbering.xml',`<w:numbering xmlns:w="${ns}">${style(1,'lowerRoman','%1.')}${style(2,'bullet','★')}${list(1,1)}${list(2,1)}${list(3,2)}${list(4,1,true)}</w:numbering>`);
  const item=(id,title)=>`<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>`;
  const table='<w:tbl><w:tblPr><w:tblStyle w:val="Review"/></w:tblPr><w:tblGrid><w:gridCol w:w="4200"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>검토 결과</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  add('word/document.xml',`<w:document xmlns:w="${ns}"><w:body>${item(1,'서울')}${item(1,'부산')}${item(2,'대전')}${item(4,'인천')}${item(3,'검토')}${table}<w:p/><w:sectPr/></w:body></w:document>`);
  return zipSync(parts);
}

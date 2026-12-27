"""Generate independent OOXML table regression data; contains no user documents."""
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
def p(t):return f'<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="222222"/><w:sz w:val="22"/></w:rPr></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="222222"/><w:sz w:val="22"/></w:rPr><w:t>{t}</w:t></w:r></w:p>'
def cell(t,span=1,merge=''):
 return f'<w:tc><w:tcPr><w:tcW w:w="{span*1200}" w:type="dxa"/>'+ (f'<w:gridSpan w:val="{span}"/>' if span>1 else '')+(f'<w:vMerge w:val="{merge}"/>' if merge else '')+'</w:tcPr>'+p(t)+'</w:tc>'
def row(cells):return '<w:tr><w:tblPrEx><w:shd w:val="clear" w:fill="FFFFFF"/></w:tblPrEx><w:trPr><w:trHeight w:val="360" w:hRule="atLeast"/></w:trPr>'+cells+'</w:tr>'
def table(n,rows):return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>'+('<w:gridCol w:w="1200"/>'*n)+'</w:tblGrid>'+''.join(rows)+'</w:tbl>'
t1=table(4,[row(''.join(cell(f'정보 {r+1}-{c+1}') for c in range(4))) for r in range(2)]+[row(cell('설명')+cell('일반 문서 시험 자료',3))])
rows=[]
for r in range(26):
 cells=''
 for c in range(6):
  merge='restart' if (c in (0,1) and r==1) else 'continue' if (c==0 and 2<=r<=10) or(c==1 and r==2) else ''
  cells+=cell('' if merge=='continue' else f'행 {r+1} 열 {c+1}',merge=merge)
 rows.append(row(cells))
t2=table(6,rows)
body='<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="222222"/><w:sz w:val="22"/></w:rPr></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:color w:val="17375E"/><w:sz w:val="34"/></w:rPr><w:t>OFFICER TABLE TEST</w:t></w:r></w:p>'+t1+p('병합 표 편집 시험')+t2+'<w:sectPr><w:headerReference w:type="default" r:id="h"/><w:footerReference w:type="default" r:id="f"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="936" w:right="936" w:bottom="936" w:left="936"/></w:sectPr>'
parts={'word/document.xml':f'<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>{body}</w:body></w:document>','word/header1.xml':f'<w:hdr xmlns:w="{W}">{p("OFFICER TEST HEADER")}</w:hdr>','word/footer1.xml':f'<w:ftr xmlns:w="{W}">{p("OFFICER TEST FOOTER")}</w:ftr>','word/styles.xml':f'<w:styles xmlns:w="{W}"/>','word/theme/theme1.xml':'<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Officer test"/>','word/_rels/document.xml.rels':f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="{R}/header" Target="header1.xml"/><Relationship Id="f" Type="{R}/footer" Target="footer1.xml"/><Relationship Id="s" Type="{R}/styles" Target="styles.xml"/></Relationships>','_rels/.rels':f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="{R}/officeDocument" Target="word/document.xml"/></Relationships>'}
overrides={'document':'document.main','header1':'header','footer1':'footer','styles':'styles'}
parts['[Content_Types].xml']='<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+''.join(f'<Override PartName="/word/{file}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml"/>' for file,kind in overrides.items())+'</Types>'
with ZipFile('tests/fixtures/office-tables.docx','w',ZIP_DEFLATED) as z:
 for n,c in parts.items():
  entry=ZipInfo(n,(2026,1,1,0,0,0))
  entry.create_system=3
  entry.external_attr=0o100644<<16
  z.writestr(entry,'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+c,compress_type=ZIP_DEFLATED)

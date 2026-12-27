import ExcelJS from 'exceljs';
import JSZip from 'jszip';
export const IMAGE='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
export const REL='http://schemas.openxmlformats.org/package/2006/relationships';
export const OFFICE='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const S='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const C='http://schemas.openxmlformats.org/drawingml/2006/chart';
export async function packageFixture(){
 const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Data');
 sheet.getCell('A1').value='항목';sheet.getCell('B1').value='금액';sheet.getCell('A2').value='기존';sheet.getCell('B2').value=12;sheet.getCell('C2').value={formula:'B2*2',result:24};
 sheet.getCell('B2').style={font:{name:'Gulim',size:10,color:{argb:'FF123456'}},fill:{type:'pattern',pattern:'darkVertical',fgColor:{argb:'FF0000FF'},bgColor:{argb:'FFFFFFFF'}},numFmt:'#,##0.00'};
 sheet.getColumn(2).width=14;sheet.getRow(2).height=24;
 const image=book.addImage({base64:IMAGE,extension:'png'});sheet.addImage(image,{tl:{col:4,row:1},ext:{width:32,height:32}});
 const zip=await JSZip.loadAsync(await book.xlsx.writeBuffer());
 // Keep a chart and pivot graph that the current cell editor does not interpret.
 zip.file('xl/charts/chart1.xml',`<c:chartSpace xmlns:c="${C}"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>Data!$B$2</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`);
 const drawing=await zip.file('xl/drawings/drawing1.xml')!.async('string');
 zip.file('xl/drawings/drawing1.xml',drawing.replace('</xdr:wsDr>',`<xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>15</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" x="0" y="0"/><a:ext xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" cx="0" cy="0"/></xdr:xfrm><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="${C}"><c:chart xmlns:c="${C}" xmlns:r="${OFFICE}" r:id="rIdChart"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`));
 const rels=await zip.file('xl/drawings/_rels/drawing1.xml.rels')!.async('string');zip.file('xl/drawings/_rels/drawing1.xml.rels',rels.replace('</Relationships>',`<Relationship Id="rIdChart" Type="${OFFICE}/chart" Target="../charts/chart1.xml"/></Relationships>`));
 zip.file('xl/pivotTables/pivotTable1.xml',`<pivotTableDefinition xmlns="${S}" name="Pivot1" cacheId="0" dataCaption="합계"><location ref="A10:B11" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/><pivotFields count="2"><pivotField/><pivotField dataField="1"/></pivotFields></pivotTableDefinition>`);
 zip.file('xl/pivotTables/_rels/pivotTable1.xml.rels',`<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/pivotCacheDefinition" Target="../pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
 zip.file('xl/pivotCache/pivotCacheDefinition1.xml',`<pivotCacheDefinition xmlns="${S}" xmlns:r="${OFFICE}" r:id="rId1" recordCount="1"><cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="Data"/></cacheSource><cacheFields count="2"><cacheField name="항목"><sharedItems><s v="기존"/></sharedItems></cacheField><cacheField name="금액"><sharedItems containsNumber="1"/></cacheField></cacheFields></pivotCacheDefinition>`);
 zip.file('xl/pivotCache/pivotCacheRecords1.xml',`<pivotCacheRecords xmlns="${S}" count="1"><r><x v="0"/><n v="12"/></r></pivotCacheRecords>`);
 zip.file('xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels',`<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/pivotCacheRecords" Target="pivotCacheRecords1.xml"/></Relationships>`);
 const wb=await zip.file('xl/workbook.xml')!.async('string');zip.file('xl/workbook.xml',wb.replace('<calcPr',`<pivotCaches><pivotCache cacheId="0" r:id="rIdPivot"/></pivotCaches><calcPr`));
 const wr=await zip.file('xl/_rels/workbook.xml.rels')!.async('string');zip.file('xl/_rels/workbook.xml.rels',wr.replace('</Relationships>',`<Relationship Id="rIdPivot" Type="${OFFICE}/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/><Relationship Id="rIdCalc" Type="${OFFICE}/calcChain" Target="calcChain.xml"/></Relationships>`));
 const sx=await zip.file('xl/worksheets/sheet1.xml')!.async('string');zip.file('xl/worksheets/sheet1.xml',sx.replace('</worksheet>','<pivotTableParts count="1"><pivotTablePart r:id="rIdPivot"/></pivotTableParts></worksheet>'));
 const sr=await zip.file('xl/worksheets/_rels/sheet1.xml.rels')!.async('string');zip.file('xl/worksheets/_rels/sheet1.xml.rels',sr.replace('</Relationships>',`<Relationship Id="rIdPivot" Type="${OFFICE}/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>`));
 zip.file('xl/calcChain.xml',`<calcChain xmlns="${S}"><c r="C2" i="1"/></calcChain>`);
 zip.file('customXml/item1.xml','<preserve xmlns="urn:officer:test" vendor="original">알 수 없는 원본 파트</preserve>');
 const types=await zip.file('[Content_Types].xml')!.async('string');zip.file('[Content_Types].xml',types.replace('</Types>','<Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>'));
 return zip;
}

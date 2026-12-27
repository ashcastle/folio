import JSZip from 'jszip';

// A local snapshot only. Column IDs deliberately differ from position and field IDs.
export async function queryTableFixture() {
  const zip = new JSZip();
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rels = (file:string, parts:string[][]) => zip.file(file,
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${parts.map(
      ([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${office}/${type}" Target="${target}"/>`
    ).join('')}</Relationships>`);
  const types = [
    ['workbook','sheet.main'],['worksheets/sheet1','worksheet'],['connections','connections'],
    ['tables/table1','table'],['queryTables/queryTable3','queryTable'],
  ];
  zip.file('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types.map(([part,type])=>`<Override PartName="/xl/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`).join('')}</Types>`);
  rels('_rels/.rels',[['officeDocument','xl/workbook.xml']]);
  rels('xl/_rels/workbook.xml.rels',[['worksheet','worksheets/sheet1.xml'],['connections','connections.xml']]);
  rels('xl/worksheets/_rels/sheet1.xml.rels',[['table','../tables/table1.xml']]);
  rels('xl/tables/_rels/table1.xml.rels',[['queryTable','../queryTables/queryTable3.xml']]);
  zip.file('xl/workbook.xml',`<workbook xmlns="${ns}" xmlns:r="${office}"><sheets><sheet name="재고" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  const cols = ['제품','수량','금액'];
  const names = cols.map((name,i)=>`<c r="${'ABC'[i]}1" t="inlineStr"><is><t>${name}</t></is></c>`).join('');
  zip.file('xl/worksheets/sheet1.xml',`<worksheet xmlns="${ns}" xmlns:r="${office}"><sheetData><row r="1">${names}</row><row r="2"><c r="A2" t="inlineStr"><is><t>연필</t></is></c><c r="B2"><v>5</v></c><c r="C2"><v>1500</v></c></row></sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`);
  const fields = cols.map((name,i)=>`<tableColumn id="${10+i}" name="${name}" queryTableFieldId="${40+i}"/>`).join('');
  zip.file('xl/tables/table1.xml',`<table xmlns="${ns}" id="1" name="Stock" displayName="Stock" ref="A1:C2" tableType="queryTable" connectionId="2" totalsRowShown="0"><tableColumns count="3">${fields}</tableColumns><tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>`);
  const targets = cols.map((name,i)=>`<queryTableField id="${40+i}" name="${name}" tableColumnId="${10+i}"/>`).join('');
  zip.file('xl/queryTables/queryTable3.xml',`<queryTable xmlns="${ns}" name="StockData" connectionId="2"><queryTableRefresh nextId="43"><queryTableFields count="3">${targets}</queryTableFields></queryTableRefresh></queryTable>`);
  zip.file('xl/connections.xml',`<connections xmlns="${ns}"><connection id="2" name="StockData" type="5" refreshedVersion="8" refreshOnLoad="0"><dbPr connection="Provider=Example;Data Source=stock.xlsx" command="Stock" commandType="3"/></connection></connections>`);
  return zip.generateAsync({type:'uint8array'});
}

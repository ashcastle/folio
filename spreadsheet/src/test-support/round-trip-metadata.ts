import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { IMAGE, OFFICE } from './object-book.ts';

export const pictureName = '판매량 요약 그림';
export const vector = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="red"/></svg>';
export const formula = 'SUM(_xlfn.BYROW($A$1:$B$2,_xleta.SUM))';
export const numberCodes = ['#,##0 ;(#,##0)','#,##0 ;[Red](#,##0)','#,##0.00;(#,##0.00)','#,##0.00;[Red](#,##0.00)'];

// One unrelated edit exercises five independent XLSX round-trip boundaries.
// The first table needs sanitizing on a full rewrite. A_b, A_b2 and A_b3
// are taken by tables on another sheet and a workbook defined name.
export async function metadataWorkbook() {
  const book = new ExcelJS.Workbook();
  const one = book.addWorksheet('지출1'), two = book.addWorksheet('지출2');
  for (const [sheet, ref, name] of [[one,'A1','Source'],[two,'A1','A_b'],[two,'C1','A_b2']] as const) {
    sheet.addTable({name,ref,headerRow:true,columns:[{name:'분류'}],rows:[[1]]});
  }
  book.definedNames.add("'지출2'!$A$2",'A_b3');
  one.getCell('D2').value = {formula,result:1};
  one.getCell('E1').value = '수량';
  for (let i=0; i<8; i++) {
    const cell = one.getCell('F'+(i+1));
    cell.value = -5;
    cell.numFmt = '0.0"수량'+i+'"';
  }
  const image = book.addImage({base64:'data:image/png;base64,'+IMAGE,extension:'png'});
  one.addImage(image,'G1:J9');
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  const part = (path: string) => zip.file(path)!.async('string');
  const table='xl/tables/table1.xml', styles='xl/styles.xml', drawing='xl/drawings/drawing1.xml';
  zip.file(table,(await part(table)).replaceAll('"Source"','"A b"'));
  const codes = numberCodes.map((code,i)=>`<numFmt numFmtId="${170+i}" formatCode="${code}"/>`);
  // Equal strings have different meaning for built-ins 37–40 and custom
  // entries. A reader in another locale resolves built-ins using that locale.
  zip.file(styles,(await part(styles))
    .replace(/<numFmts[^>]+>.*?<\/numFmts>/,`<numFmts count="4">${codes.join('')}</numFmts>`)
    .replace(/<xf numFmtId="(16[4-9]|17[01])"/g,(_,x:string)=>`<xf numFmtId="${+x<168 ? +x-164+37 : +x-168+170}"`));
  const extension = '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">'+
    '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId900"/></a:ext></a:extLst>';
  zip.file(drawing,(await part(drawing))
    .replace(/(<xdr:cNvPr [^>]*?name=")[^"]+/,`$1${pictureName}" descr="대체 문구`)
    .replace(/(<a:blip [^<>]+)\/>/,`$1>${extension}</a:blip>`));
  const rel='xl/drawings/_rels/drawing1.xml.rels';
  zip.file(rel,(await part(rel)).replace('</Relationships>',
    `<Relationship Id="rId900" Type="${OFFICE}/image" Target="../media/header.svg"/></Relationships>`));
  zip.file('xl/media/header.svg',vector);
  const types='[Content_Types].xml';
  zip.file(types,(await part(types)).replace('</Types>','<Default Extension="svg" ContentType="image/svg+xml"/></Types>'));
  return zip.generateAsync({type:'uint8array'});
}

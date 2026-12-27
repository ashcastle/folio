import { expect, it } from 'vitest';
import { projectChart } from './xlsx-charts';
import { WorkbookEdits, type AxisEdit } from './xlsx-coordinates';
import { projectDrawing } from './xlsx-drawings';
import { child, descendants, NS, serialize } from './xlsx-parts';
import { projectWorksheet } from './xlsx-worksheet';
import { engineTableFormula, projectedTable, type TableDefinition } from './xlsx-tables';

const sheet = {id:'s', name:'Sales', rowCount:100, columnCount:26};
const changes = (...edits:Omit<AxisEdit,'sheetId'>[]) => new WorkbookEdits([sheet],edits.map(e => ({sheetId:'s',...e})));
const parse = (xml:string) => new DOMParser().parseFromString(xml,'application/xml');
const texts = (root:Element|Document, name:string) => descendants(root,name).map(e => e.textContent);
const anchor = (mode:string) => `<x:twoCellAnchor ${mode ? 'editAs="'+mode+'"' : ''}>
  <x:from><x:col>1</x:col><x:row>3</x:row><x:rowOff>100</x:rowOff></x:from>
  <x:to><x:col>5</x:col><x:row>8</x:row><x:rowOff>34</x:rowOff></x:to>
  <x:pic/><x:clientData/></x:twoCellAnchor>`;

it('moves, stretches or fixes each picture according to its placement settings',()=>{
  const doc = parse(`<x:wsDr xmlns:x="urn:test">${['','oneCell','absolute'].map(anchor).join('')}</x:wsDr>`);
  const book = changes({kind:'insert',axis:'row',at:5,count:2},{kind:'delete',axis:'col',at:0,count:1});
  expect(projectDrawing(doc.documentElement,book.sheets.get('s')!,book)).toBe(true);
  expect(texts(doc,'col')).toEqual(['0','4','0','4','1','5']);
  expect(texts(doc,'row')).toEqual(['3','10','3','8','3','8']);
  expect(texts(doc,'rowOff')).toEqual(['100','34','100','34','100','34']);
});
it('keeps a visible footprint even when every row and column under a picture was removed',()=>{
  const doc = parse(`<x:wsDr xmlns:x="urn:test">${anchor('')}</x:wsDr>`);
  const book = changes({kind:'delete',axis:'row',at:2,count:9},{kind:'delete',axis:'col',at:0,count:7});
  projectDrawing(doc.documentElement,book.sheets.get('s')!,book);
  expect(texts(doc,'row')).toEqual(['2','7']);
  expect(texts(doc,'col')).toEqual(['0','4']);
});

const points = (values:string[]) => values.map((v,i)=>`<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');
const chart = () => parse(`<c:chart xmlns:c="urn:chart"><c:ser>
  <c:dPt><c:idx val="1"/><c:spPr/></c:dPt><c:dLbls><c:dLbl><c:idx val="0"/></c:dLbl></c:dLbls>
  <c:cat><c:strRef><c:f>Sales!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/>${points(['1월','2월','3월'])}</c:strCache></c:strRef></c:cat>
  <c:val><c:numRef><c:f>Sales!$B$2:$B$4</c:f><c:numCache><c:formatCode>#,##0</c:formatCode><c:ptCount val="3"/>${points(['10','20','30'])}</c:numCache></c:numRef></c:val>
  </c:ser></c:chart>`);
const source = (values:(number|string)[]) => ({s:{cells:Object.fromEntries(['A2','A3','A4','B2','B3','B4'].map((a,i)=>[a,{value:{v:values[i]}}]))}});
const old = source([45658,45689,45717,10,20,30]);
it('projects chart labels and individual formats even for a delete and insert with unchanged dimensions',()=>{
  const original = chart(), now = source([45689,'신규',45717,20,25,30]);
  const book = changes({kind:'delete',axis:'row',at:1,count:1},{kind:'insert',axis:'row',at:2,count:1});
  expect(projectChart(original.documentElement,undefined,book,now,old)).toBe(true);
  expect(texts(original,'v')).toEqual(['2월','신규','3월','20','25','30']);
  expect(descendants(original,'idx').map(n=>n.getAttribute('val'))).toEqual(['0']);
  expect(descendants(original,'dLbl')).toHaveLength(0);
  expect(descendants(original,'pt').map(n=>n.getAttribute('idx'))).toEqual(['0','1','2','0','1','2']);
});
it('preserves the chart but removes invalid points when its entire value source was deleted',()=>{
  const doc=chart(), book=changes({kind:'delete',axis:'col',at:1,count:1});
  expect(projectChart(doc.documentElement,undefined,book,old,old)).toBe(true);
  expect(descendants(doc,'ser')).toHaveLength(1);
  expect(descendants(doc,'dPt')).toHaveLength(0);
  expect(texts(doc,'f')).toEqual(['Sales!$A$2:$A$4']);
  expect(texts(doc,'formatCode')).toEqual(['#,##0']);
  expect(child(descendants(doc,'numLit')[0],'ptCount')?.getAttribute('val')).toBe('0');
  expect(serialize(doc)).not.toContain('#REF!');
});
it('does not reserialize a chart when an unrelated region moved',()=>{
  const doc=chart(), original=serialize(doc), book=changes({kind:'insert',axis:'row',at:20,count:2});
  expect(projectChart(doc.documentElement,undefined,book,old,old)).toBe(false);
  expect(serialize(doc)).toEqual(original);
});

it('uses the original shared formula master even if its own row was deleted',()=>{
  const doc=parse(`<worksheet xmlns="${NS}"><sheetData>
    <row r="3"><c r="C3"><f t="shared" ref="C3:C5" si="3">B3+$F$1</f></c></row>
    <row r="4"><c r="C4"><f t="shared" si="3"/></c></row>
    <row r="5"><c r="C5"><f t="shared" si="3"/></c></row></sheetData></worksheet>`);
  const book=changes({kind:'delete',axis:'row',at:2,count:1});
  projectWorksheet(doc.documentElement,descendants(doc,'sheetData')[0],book.sheets.get('s')!,book,{cells:{}},{cells:{}});
  expect(texts(doc,'f')).toEqual(['B3+$F$1','B4+$F$1']);
  expect(serialize(doc)).not.toContain('shared');
});
it('blocks replacing part of an array even when its bounding rectangle is unchanged',()=>{
  const doc=parse(`<worksheet xmlns="${NS}"><sheetData><row r="2"><c r="C2"><f t="array" ref="C2:C4">B2:B4</f></c></row></sheetData></worksheet>`);
  const book=changes({kind:'delete',axis:'row',at:2,count:1},{kind:'insert',axis:'row',at:2,count:1});
  expect(()=>projectWorksheet(doc.documentElement,descendants(doc,'sheetData')[0],book.sheets.get('s')!,book,{cells:{}},{cells:{}})).toThrow('배열 수식');
});

const table:TableDefinition = {name:'Items',sheetId:'s',range:{s:{r:2,c:1},e:{r:6,c:2}},header:true,totals:false,
  fields:[{name:'단가'},{name:'금액',formula:'B4*$F$2'}]};
it('keeps A1 calculated-column templates relative to the new first data row',()=>{
  for (const kind of ['insert','delete'] as const) {
    const book=changes({kind,axis:'row',at:3,count:2},{kind:'insert',axis:'col',at:0,count:1});
    expect(projectedTable(table,book.sheets.get('s')!,book)?.fields[1].formula).toBe('C4*$G$2');
  }
});
it('qualifies implicit Excel table operands for the engine without touching literals or other tables',()=>{
  expect(engineTableFormula('=SUBTOTAL(109,[금액])',table)).toBe('=SUBTOTAL(109,Items[금액])');
  expect(engineTableFormula('=IF([@단가]>0,[@[단가]]*2,"[@단가]")',table)).toBe('=IF(Items[[#This Row],[단가]]>0,Items[[#This Row],[단가]]*2,"[@단가]")');
  expect(engineTableFormula("=Other[@단가]+'[단가]가'!D5+[@기타]",table)).toBe("=Other[@단가]+'[단가]가'!D5+[@기타]");
});

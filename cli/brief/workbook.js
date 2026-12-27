import {chartXML,formatCode} from './chart.js';
import {actionRows,comparison,font,headers,matrixRow,themeOf} from './model.js';
import {a,c,draw,esc,officePackage,pack,rel,relationships,x,xml} from './opc.js';

export const sheetTitle='실적';
export const positions=n=>({first:7,last:6+n,total:7+n,caption:9+n,chart:10+n,tasks:25+n,source:30+n});
const letters='ABCDEFG';
function cell(addr,v,style=0,formula=''){
  const start='<c r="'+addr+'" s="'+style+'"';
  if(formula)return start+(v==null?' t="str"':'')+'><f>'+esc(formula)+'</f><v>'+esc(v??'')+'</v></c>';
  if(typeof v==='number')return start+' t="n"><v>'+v+'</v></c>';
  return start+' t="inlineStr"><is><t xml:space="preserve">'+esc(v)+'</t></is></c>';
}
function row(n,cells,height=22){
  return '<row r="'+n+'" ht="'+height+'" customHeight="1">'+cells.join('')+'</row>';
}
function styles(m){
  const {base,accent,pale,danger}=themeOf(m);
  const fmt=formatCode(m.places);
  const formats=[fmt,'+'+fmt+';-'+fmt+';0','0.0%'];
  const fonts=[
    ['20364C',11],['FFFFFF',18,true],['FFFFFF',11,true],[base,11,true],
    ['144BA2',11],['536677',10],[accent,12,true],[base,12,true]
  ].map(([color,size,bold])=>'<font>'+(bold?'<b/>':'')+'<sz val="'+size+'"/><color rgb="FF'+color+'"/><name val="'+font+'"/><family val="2"/></font>');
  const fills=['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>',
    ...[base,accent,'F3F7FA',pale,'FFFFFF'].map(color=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+color+'"/><bgColor indexed="64"/></patternFill></fill>')];
  const borders=['','DCE5EC',accent].map((color,i)=>'<border><left/><right/>'+
    (i===2?'<top style="thin"><color rgb="FF'+color+'"/></top>':'<top/>')+
    (i===1?'<bottom style="hair"><color rgb="FF'+color+'"/></bottom>':'<bottom/>')+'<diagonal/></border>');
  // [font, fill, number format, horizontal alignment, border, wrap]
  const formatsByCell=[
    [0,0],[1,2],[3,4],[5,4,0,'right'],[0,6,0,'left',0,true],
    [2,3],[2,3,0,'right'],[0,6,0,'left',1],[4,6,164,'right',1],
    [0,6,165,'right',1],[0,6,166,'right',1],[3,5,0,'left',2],
    [7,5,164,'right',2],[7,5,165,'right',2],[6,5,166,'right',2],
    [6,6],[5,6,0,'left',0,true],[0,6,0,'right',1],[3,4,0,'right'],[0,6,0,'left',1,true]
  ].map(([f,b,n=0,align='left',border=0,wrap=false])=>
    '<xf fontId="'+f+'" fillId="'+b+'" borderId="'+border+'" numFmtId="'+n+'" xfId="0" applyAlignment="1" applyFont="1" applyBorder="1" applyFill="1" applyNumberFormat="1">'+
    '<alignment horizontal="'+align+'" vertical="center" indent="1" '+(wrap?'wrapText="1"':'shrinkToFit="1"')+'/></xf>');
  const combine=(k,v)=>'<'+k+' count="'+v.length+'">'+v.join('')+'</'+k+'>';
  return xml+'<styleSheet xmlns="'+x+'">'+combine('numFmts',formats.map((code,i)=>'<numFmt numFmtId="'+(164+i)+'" formatCode="'+esc(code)+'"/>'))+
    combine('fonts',fonts)+combine('fills',fills)+combine('borders',borders)+
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+combine('cellXfs',formatsByCell)+
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'+
    combine('dxfs',[danger,accent].map(color=>'<dxf><font><b/><color rgb="FF'+color+'"/></font></dxf>'))+
    '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>';
}
function namedTable(ref,columns,name){
  return xml+'<table xmlns="'+x+'" id="1" name="'+name+'" displayName="'+name+'" ref="'+ref+'" totalsRowShown="0"><autoFilter ref="'+ref+'"/>'+
    '<tableColumns count="'+columns.length+'">'+columns.map((label,i)=>'<tableColumn id="'+(i+1)+'" name="'+esc(label)+'"/>').join('')+'</tableColumns>'+
    '<tableStyleInfo name="TableStyleLight1" showFirstColumn="0" showLastColumn="0" showRowStripes="0" showColumnStripes="0"/></table>';
}
// Fit-to-width can ignore manual page breaks. Separate print areas keep the
// total, chart, actions and source together and avoid a one-line final page.
function printAreas(name,count,last){
  const starts=[1];
  if(count>12){
    const pages=Math.ceil(count/26);
    for(let i=1;i<=pages;i++)starts.push(7+Math.round(count*i/pages));
  }
  return starts.map((start,i)=>"'"+name+"'!$A$"+start+':$G$'+((starts[i+1]??last+1)-1)).join(',');
}
function book(name,m,embedded,last){
  const out=officePackage('xl/workbook.xml',embedded?null:m);
  out.put('xl/workbook.xml',xml+'<workbook xmlns="'+x+'" xmlns:r="'+rel+'"><bookViews><workbookView activeTab="0"/></bookViews>'+
    '<sheets><sheet name="'+name+'" sheetId="1" r:id="rId1"/></sheets>'+
    (embedded?'':'<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'+printAreas(name,m.rows.length,last)+'</definedName>'+
    (m.rows.length>12?'<definedName name="_xlnm.Print_Titles" localSheetId="0">\''+name+'\'!$2:$6</definedName>':'')+'</definedNames>')+
    '<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1"/></workbook>','spreadsheetml.sheet.main+xml');
  out.put('xl/_rels/workbook.xml.rels',relationships([['worksheet','worksheets/sheet1.xml'],['styles','styles.xml']]));
  out.put('xl/styles.xml',styles(m),'spreadsheetml.styles+xml');
  return out;
}
const cols=widths=>'<cols>'+widths.map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('')+'</cols>';
export function dataBook(m,rows){
  const out=book('자료',m,true);
  const range='A1:C'+(rows.length+1);
  const cells=[m.labels,...rows.map(r=>matrixRow(r).slice(0,3))].map((items,i)=>
    row(i+1,items.map((v,j)=>cell(letters[j]+(i+1),v,i?(j?8:7):(j?6:5))))).join('');
  out.put('xl/worksheets/sheet1.xml',xml+'<worksheet xmlns="'+x+'" xmlns:r="'+rel+'"><dimension ref="'+range+'"/>'+
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    cols([25,20,20])+'<sheetData>'+cells+'</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>','spreadsheetml.worksheet+xml');
  out.put('xl/worksheets/_rels/sheet1.xml.rels',relationships([['table','../tables/table1.xml']]));
  out.put('xl/tables/table1.xml',namedTable(range,m.labels,'ChartData'),'spreadsheetml.table+xml');
  return pack(out.finish());
}
function drawing(slot){
  const anchor=(name,col,r)=>'<xdr:'+name+'><xdr:col>'+col+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+(r-1)+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:'+name+'>';
  return xml+'<xdr:wsDr xmlns:xdr="'+draw+'spreadsheetDrawing" xmlns:a="'+a+'" xmlns:r="'+rel+'">'+
    '<xdr:twoCellAnchor editAs="oneCell">'+anchor('from',1,slot.chart)+anchor('to',6,slot.tasks-1)+
    '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="목표와 실적"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>'+
    '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="'+c+'"><c:chart xmlns:c="'+c+'" r:id="rId1"/></a:graphicData></a:graphic>'+
    '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>';
}
export function formulas(n,k){
  const total=n===k.total;
  const add=col=>'SUM('+col+k.first+':'+col+k.last+')';
  return ['',total?add('C'):'',total?add('D'):'','ROUND(D'+n+'-C'+n+',2)','IF(C'+n+'=0,"",D'+n+'/C'+n+')'];
}
export function spreadsheet(m){
  const k=positions(m.rows.length);
  const end=m.source?k.source:k.tasks+(m.actions.length||-1);
  const out=book(sheetTitle,m,false,end+1);
  const range='B6:F'+k.last;
  const merges=['B2:F2','B3:D3','B4:F4','B'+k.caption+':F'+k.caption];
  const rows=[
    row(1,[],10),
    row(2,[cell('B2',m.title,1)],38),
    row(3,[cell('B3',m.period,2),cell('E3','단위',3),cell('F3',m.unit,18)],24),
    row(4,[cell('B4',m.comment,4)],m.comment.length>47?40:m.comment?26:8),
    row(5,[],5),
    row(6,headers(m).map((v,i)=>cell(letters[i+1]+'6',v,i?6:5)),25)
  ];
  for(const [i,r] of [...m.rows,m.total].entries()){
    const n=k.first+i,f=formulas(n,k),styles=n===k.total?[11,12,12,13,14]:[7,8,8,9,10];
    rows.push(row(n,matrixRow(r).map((v,j)=>cell(letters[j+1]+n,v,styles[j],f[j])),n===k.total?27:23));
  }
  rows.push(row(k.total+1,[],9),row(k.caption,[cell('B'+k.caption,comparison(m)+'  ('+m.unit+')',15)],24));
  if(m.rows.length>12){
    const height=Math.min(27,15+Math.ceil((m.rows.length-12)/3));
    for(let n=k.chart;n<k.tasks-1;n++)rows.push(row(n,[],height));
  }
  if(m.actions.length)actionRows(m).forEach(([s,who,due],i)=>{
    const n=k.tasks+i;
    merges.push('B'+n+':D'+n);
    rows.push(row(n,[cell('B'+n,s,i?19:2),cell('E'+n,who,i?17:18),cell('F'+n,due,i?17:18)],i&&s.length>25?38:22));
  });
  if(m.source){
    merges.push('C'+k.source+':F'+k.source);
    rows.push(row(k.source,[cell('B'+k.source,'자료',16),cell('C'+k.source,m.source,16)],m.source.length>42?34:23));
  }
  const cond='<conditionalFormatting sqref="E7:E'+k.total+'">'+['lessThan','greaterThan'].map((op,i)=>
    '<cfRule type="cellIs" dxfId="'+i+'" priority="'+(i+1)+'" operator="'+op+'"><formula>0</formula></cfRule>').join('')+'</conditionalFormatting>';
  const sheet=xml+'<worksheet xmlns="'+x+'" xmlns:r="'+rel+'"><sheetPr><tabColor rgb="FF'+themeOf(m).accent+'"/><pageSetUpPr fitToPage="1"/></sheetPr>'+
    '<dimension ref="B2:F'+end+'"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/>'+
    '<selection pane="bottomLeft" activeCell="C7" sqref="C7"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>'+
    cols([3,25,19,19,19,18,3])+'<sheetData>'+rows.join('')+'</sheetData><mergeCells count="'+merges.length+'">'+merges.map(ref=>'<mergeCell ref="'+ref+'"/>').join('')+'</mergeCells>'+
    cond+'<printOptions horizontalCentered="1"/><pageMargins left="0.28" right="0.28" top="0.32" bottom="0.35" header="0.12" footer="0.12"/>'+
    '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="1"/>'+
    '<drawing r:id="rId1"/><tableParts count="1"><tablePart r:id="rId2"/></tableParts></worksheet>';
  out.put('xl/worksheets/sheet1.xml',sheet,'spreadsheetml.worksheet+xml');
  out.put('xl/worksheets/_rels/sheet1.xml.rels',relationships([['drawing','../drawings/drawing1.xml'],['table','../tables/table1.xml']]));
  out.put('xl/tables/table1.xml',namedTable(range,headers(m),'OfficerResults'),'spreadsheetml.table+xml');
  out.put('xl/drawings/drawing1.xml',drawing(k),'drawing+xml');
  out.put('xl/drawings/_rels/drawing1.xml.rels',relationships([['chart','../charts/chart1.xml']]));
  out.put('xl/charts/chart1.xml',chartXML(m,m.rows,'xlsx'),'drawingml.chart+xml');
  return out.finish();
}

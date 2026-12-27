import {embedChart} from './chart.js';
import {font,themeOf} from './model.js';
import {a,c,draw,emu,esc,officePackage,rel,relationships,w,xml} from './opc.js';
import {dataBook} from './workbook.js';
import {fit,ink,rule,tableCell,wordPages,wordSize} from './layout.js';

const dxa=points=>Math.round(20*points);
const width=wordSize.w-2*wordSize.x;
const fonts='<w:rFonts w:ascii="'+font+'" w:hAnsi="'+font+'" w:eastAsia="'+font+'" w:cs="'+font+'"/>';
function rPr(size,color,bold){
  const sz=Math.round(size*2);
  return '<w:rPr>'+fonts+(bold?'<w:b/><w:bCs/>':'')+'<w:color w:val="'+color+'"/><w:sz w:val="'+sz+'"/><w:szCs w:val="'+sz+'"/>'+
    '<w:lang w:val="ko-KR" w:eastAsia="ko-KR"/></w:rPr>';
}
function run(s,size,color,bold){
  return '<w:r>'+rPr(size,color,bold)+'<w:t xml:space="preserve">'+esc(s)+'</w:t></w:r>';
}
function spacing(before,after,line){
  return '<w:spacing w:before="'+dxa(before)+'" w:after="'+dxa(after)+'" w:line="'+dxa(line)+'" w:lineRule="exact"/>';
}
function styles(m){
  const {base}=themeOf(m);
  return xml+'<w:styles xmlns:w="'+w+'"><w:docDefaults><w:rPrDefault>'+rPr(10.5,ink,false)+'</w:rPrDefault><w:pPrDefault><w:pPr>'+spacing(0,0,16)+'</w:pPr></w:pPrDefault></w:docDefaults>'+
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'+
    ['Title','Heading1'].map((name,i)=>'<w:style w:type="paragraph" w:styleId="'+name+'"><w:name w:val="'+(i?'heading 1':'Title')+'"/>'+
      '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>'+(i?'<w:outlineLvl w:val="0"/>':'')+
      '</w:pPr>'+rPr(i?12.5:24,base,true)+'</w:style>').join('')+'</w:styles>';
}
function paragraph(t,id,pageBreak){
  return '<w:p><w:pPr>'+(t.style?'<w:pStyle w:val="'+t.style+'"/>':'')+(pageBreak?'<w:pageBreakBefore/>':'')+
    '<w:widowControl w:val="0"/><w:snapToGrid w:val="0"/>'+spacing(t.before,t.after,t.line)+'<w:jc w:val="'+(t.align||'left')+'"/></w:pPr>'+
    '<w:bookmarkStart w:id="'+id+'" w:name="Officer'+t.id+id+'"/>'+run(t.s,t.size,t.color,t.bold)+'<w:bookmarkEnd w:id="'+id+'"/></w:p>';
}
function wordTable(m,t){
  const full=dxa(width),cols=t.widths.map(k=>Math.round(k*full));
  cols[0]+=full-cols.reduce((a,b)=>a+b,0);
  const borders=['top','left','bottom','right','insideH','insideV'].map(name=>
    '<w:'+name+(['bottom','insideH'].includes(name)?' w:val="single" w:sz="4" w:color="'+rule+'"':' w:val="nil"')+'/>').join('');
  const margins=['top','left','bottom','right'].map(name=>'<w:'+name+' w:w="'+(name==='left'||name==='right'?112:0)+'" w:type="dxa"/>').join('');
  const body=t.rows.map((row,i)=>'<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="'+dxa(t.rowH)+'" w:hRule="atLeast"/>'+(i===0?'<w:tblHeader/>':'')+'</w:trPr>'+
    row.map((_,j)=>{
      const {s,fill,color,align,bold}=tableCell(m,t,i,j);
      const size=Math.floor(fit(s,t.size,cols[j]/20-14,6)*2)/2;
      return '<w:tc><w:tcPr><w:tcW w:w="'+cols[j]+'" w:type="dxa"/><w:shd w:val="clear" w:fill="'+fill+'"/><w:vAlign w:val="center"/></w:tcPr>'+
        '<w:p><w:pPr><w:snapToGrid w:val="0"/>'+spacing(0,0,Math.ceil(1.42*size))+'<w:jc w:val="'+align+'"/></w:pPr>'+
        run(s,size,color,bold)+'</w:p></w:tc>';
    }).join('')+'</w:tr>').join('');
  return '<w:tbl><w:tblPr><w:tblW w:w="'+full+'" w:type="dxa"/><w:jc w:val="center"/>'+
    '<w:tblBorders>'+borders+'</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>'+margins+'</w:tblCellMar><w:tblCaption w:val="Officer'+t.id+'"/></w:tblPr>'+
    '<w:tblGrid>'+cols.map(n=>'<w:gridCol w:w="'+n+'"/>').join('')+'</w:tblGrid>'+body+'</w:tbl>';
}
function inlineChart(t){
  return '<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'+
    '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="'+emu(width)+'" cy="'+emu(t.height)+'"/>'+
    '<wp:docPr id="'+t.chart+'" name="목표와 실적 '+t.chart+'"/><wp:cNvGraphicFramePr/>'+
    '<a:graphic><a:graphicData uri="'+c+'"><c:chart r:id="rId'+(t.chart+1)+'"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}
export function documentParts(m){
  const out=officePackage('word/document.xml',m),links=[['styles','styles.xml']];
  let id=0;
  const body=wordPages(m).map(({items},i)=>items.map((t,j)=>{
    if(t.kind==='table')return wordTable(m,t);
    if(t.kind==='chart'){
      embedChart(out.put,m,t.rows,t.chart,'docx',dataBook(m,t.rows));
      links.push(['chart','charts/chart'+t.chart+'.xml']);
      return inlineChart(t);
    }
    return paragraph(t,++id,i>0&&j===0);
  }).join('')).join('');
  const {x,y,w:pw,h:ph}=wordSize;
  const section='<w:sectPr><w:pgSz w:w="'+dxa(pw)+'" w:h="'+dxa(ph)+'"/><w:pgMar w:top="'+dxa(y)+'" w:bottom="'+dxa(y)+'" w:left="'+dxa(x)+'" w:right="'+dxa(x)+'" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>';
  out.put('word/document.xml',xml+'<w:document xmlns:w="'+w+'" xmlns:r="'+rel+'" xmlns:wp="'+draw+'wordprocessingDrawing" xmlns:a="'+a+'" xmlns:c="'+c+'"><w:body>'+body+section+'</w:body></w:document>','wordprocessingml.document.main+xml');
  out.put('word/_rels/document.xml.rels',relationships(links));
  out.put('word/styles.xml',styles(m),'wordprocessingml.styles+xml');
  return out.finish();
}

import {font,themeOf} from './model.js';
import {a,c,esc,rel,xml,relationships} from './opc.js';

export const formatCode=places=>'#,##0'+(places?'.'+'0'.repeat(places):'');
const fill=color=>'<a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill>';
const none='<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>';
function textStyle(size,color='364E61'){
  return '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="'+Math.round(size*100)+'">'+
    fill(color)+'<a:latin typeface="'+font+'"/><a:ea typeface="'+font+'"/></a:defRPr></a:pPr><a:endParaRPr lang="ko-KR"/></a:p></c:txPr>';
}
export function cache(values,prefix,type,format){
  return (type==='num'?'<'+prefix+'formatCode>'+esc(format)+'</'+prefix+'formatCode>':'')+
    '<'+prefix+'ptCount val="'+values.length+'"/>'+values.map((v,i)=>v==null?'':'<'+prefix+'pt idx="'+i+'"><'+prefix+'v>'+esc(v)+'</'+prefix+'v></'+prefix+'pt>').join('');
}
function reference(range,values,format){
  const type=format?'num':'str',tag='c:'+type;
  return '<'+tag+'Ref><c:f>'+esc(range)+'</c:f><'+tag+'Cache>'+cache(values,'c:',type,format)+'</'+tag+'Cache></'+tag+'Ref>';
}
export function chartXML(m,rows,host){
  const {compare,accent}=themeOf(m);
  const workbook=host==='xlsx',deck=host==='pptx';
  const type=m.chart,line=type==='line',horizontal=type==='bar',tag=line?'lineChart':'barChart';
  const labelSize=deck?14:workbook?10:8.5;
  const addr=(col,row)=>"'"+(workbook?'실적':'자료')+"'!$"+col+'$'+row;
  const head=workbook?6:1,first=head+1,last=head+rows.length;
  const col=workbook?['B','C','D']:['A','B','C'];
  const column=k=>addr(k,first)+':$'+k+'$'+last;
  const format=formatCode(m.places);
  const all=rows.flatMap(r=>[r.target,r.actual]);
  const span=Math.max(0,...all)-Math.min(0,...all);
  const ticks=span<1?'0.00#':span<8?'0.0#':format;
  const empty=span===0;
  // Keep every data point, but reserve enough space between long category
  // names on a single worksheet chart. Word and slides use short batches.
  const maxLabel=Math.max(...rows.map(r=>r.label.length));
  const legend=host==='docx'&&!horizontal&&maxLabel>10?'t':'b';
  const labels=horizontal?18:Math.max(3,Math.min(12,Math.floor(60/(maxLabel+1))));
  const skip=workbook&&rows.length>12?'<c:tickLblSkip val="'+Math.ceil(rows.length/labels)+'"/>':'';
  function series(field,i){
    const color=i?accent:compare,letter=col[i+1];
    return '<c:ser><c:idx val="'+i+'"/><c:order val="'+i+'"/><c:tx>'+reference(addr(letter,head),[m.labels[i+1]])+'</c:tx>'+
      '<c:spPr>'+(line?'<a:ln w="31750">'+fill(color)+'<a:round/></a:ln>':fill(color)+'<a:ln><a:noFill/></a:ln>')+'</c:spPr>'+
      (line?'<c:marker><c:symbol val="'+(i?'circle':'square')+'"/><c:size val="6"/><c:spPr>'+fill(color)+'<a:ln><a:noFill/></a:ln></c:spPr></c:marker>':'')+
      '<c:cat>'+reference(column(col[0]),rows.map(r=>r.label))+'</c:cat><c:val>'+reference(column(letter),rows.map(r=>r[field]),format)+'</c:val>'+
      (line?'<c:smooth val="0"/>':'')+'</c:ser>';
  }
  const graph='<c:'+tag+'>'+(line?'<c:grouping val="standard"/>':'<c:barDir val="'+(horizontal?'bar':'col')+'"/><c:grouping val="clustered"/>')+
    '<c:varyColors val="0"/>'+series('target',0)+series('actual',1)+
    (line?'<c:marker val="1"/><c:smooth val="0"/>':'<c:gapWidth val="75"/><c:overlap val="0"/>')+
    '<c:axId val="1"/><c:axId val="2"/></c:'+tag+'>';
  const axis=(category)=>{
    const kind=category?'catAx':'valAx',position=horizontal?(category?'l':'b'):(category?'b':'l');
    return '<c:'+kind+'><c:axId val="'+(category?1:2)+'"/><c:scaling><c:orientation val="'+(category&&horizontal?'maxMin':'minMax')+'"/>'+
      (!category&&empty?'<c:max val="1"/>':'')+(!category&&rows.every(r=>r.actual>=0)?'<c:min val="0"/>':'')+'</c:scaling><c:delete val="0"/><c:axPos val="'+position+'"/>'+
      (category?'':'<c:majorGridlines><c:spPr><a:ln w="8255">'+fill('DCE5EA')+'</a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="'+ticks+'" sourceLinked="0"/>')+
      '<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>'+none+textStyle(labelSize)+
      '<c:crossAx val="'+(category?2:1)+'"/><c:crosses val="'+(!category&&horizontal?'max':'autoZero')+'"/>'+
      (category?'<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>'+skip:'<c:crossBetween val="'+(line?'midCat':'between')+'"/>')+'</c:'+kind+'>';
  };
  return xml+'<c:chartSpace xmlns:c="'+c+'" xmlns:r="'+rel+'" xmlns:a="'+a+'"><c:lang val="ko-KR"/><c:roundedCorners val="0"/>'+
    '<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>'+graph+axis(true)+axis(false)+none+'</c:plotArea>'+
    '<c:legend><c:legendPos val="'+legend+'"/><c:layout/><c:overlay val="0"/>'+textStyle(labelSize+0.5)+'</c:legend>'+
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>'+none+textStyle(labelSize)+
    (workbook?'':'<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData>')+'</c:chartSpace>';
}
export function embedChart(put,m,rows,i,host,bytes){
  const root=host==='docx'?'word/':'ppt/',name='chart'+i+'.xml',book='data'+i+'.xlsx';
  put(root+'charts/'+name,chartXML(m,rows,host),'drawingml.chart+xml');
  put(root+'charts/_rels/'+name+'.rels',relationships([['package','../embeddings/'+book]]));
  put(root+'embeddings/'+book,bytes,'spreadsheetml.sheet');
}

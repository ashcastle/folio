import {strToU8} from 'fflate';
import {embedChart} from './chart.js';
import {font,themeOf} from './model.js';
import {a,c,emu,esc,officePackage,p,rel,relationships,xml} from './opc.js';
import {dataBook} from './workbook.js';
import {deckPages,deckSize,fit,rule,tableCell} from './layout.js';

const xmlns=' xmlns:p="'+p+'" xmlns:r="'+rel+'" xmlns:a="'+a+'" xmlns:c="'+c+'"';
const clear='<a:noFill/>';
const solid=v=>'<a:solidFill><a:srgbClr val="'+v+'"/></a:solidFill>';
const typeface='<a:latin typeface="'+font+'"/><a:ea typeface="'+font+'"/><a:cs typeface="'+font+'"/>';
const colorMap='bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
const inherit='<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
function theme(m,name='Folio'){
  const {base,accent,pale,compare,danger}=themeOf(m);
  const palette={dk1:'162936',lt1:'FFFFFF',dk2:base,lt2:pale,accent1:accent,accent2:compare,accent3:'BD7031',accent4:'346BAC',accent5:'625295',accent6:danger,hlink:'265B92',folHlink:'705691'};
  const fill='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return xml+'<a:theme xmlns:a="'+a+'" name="'+name+'"><a:themeElements><a:clrScheme name="'+name+'">'+
    Object.entries(palette).map(([k,v])=>'<a:'+k+'><a:srgbClr val="'+v+'"/></a:'+k+'>').join('')+'</a:clrScheme>'+
    '<a:fontScheme name="'+name+'">'+['majorFont','minorFont'].map(k=>'<a:'+k+'>'+typeface+'<a:font script="Hang" typeface="'+font+'"/></a:'+k+'>').join('')+'</a:fontScheme>'+
    '<a:fmtScheme name="'+name+'"><a:fillStyleLst>'+fill.repeat(3)+'</a:fillStyleLst>'+
    '<a:lnStyleLst>'+[6350,12700,19050].map(w=>'<a:ln w="'+w+'">'+fill+'<a:prstDash val="solid"/></a:ln>').join('')+'</a:lnStyleLst>'+
    '<a:effectStyleLst>'+'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)+'</a:effectStyleLst><a:bgFillStyleLst>'+fill.repeat(3)+'</a:bgFillStyleLst></a:fmtScheme>'+
    '</a:themeElements></a:theme>';
}
function xy({x,y,w,h}){
  return '<a:off x="'+emu(x)+'" y="'+emu(y)+'"/><a:ext cx="'+emu(w)+'" cy="'+emu(h)+'"/>';
}
function scene(body='',bg){
  return '<p:cSld>'+(bg?'<p:bg><p:bgPr>'+solid(bg)+'<a:effectLst/></p:bgPr></p:bg>':'')+
    '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'+
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'+body+'</p:spTree></p:cSld>';
}
function paragraph({align='left',size,bold,color,s}){
  const direction={left:'l',center:'ctr',right:'r'}[align],pt=Math.round(size*100);
  return '<a:p><a:pPr algn="'+direction+'"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:buNone/></a:pPr>'+
    '<a:r><a:rPr lang="ko-KR" sz="'+pt+'" b="'+(bold?1:0)+'">'+solid(color)+typeface+'</a:rPr><a:t>'+esc(s)+'</a:t></a:r>'+
    '<a:endParaRPr lang="ko-KR" sz="'+pt+'"/></a:p>';
}
function textBox(t,nv){
  return '<p:sp><p:nvSpPr>'+nv+'<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm>'+xy(t)+'</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'+clear+'<a:ln>'+clear+'</a:ln></p:spPr>'+
    '<p:txBody><a:bodyPr wrap="'+(t.wrap?'square':'none')+'" lIns="0" rIns="0" tIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>'+
    paragraph(t)+'</p:txBody></p:sp>';
}
function pptTable(m,t){
  const widths=t.widths.map(k=>Math.round(emu(t.w)*k));
  widths[0]+=emu(t.w)-widths.reduce((a,b)=>a+b,0);
  const grid=widths.map(w=>'<a:gridCol w="'+w+'"/>').join('');
  const edges=['lnL','lnR','lnT','lnB'].map(k=>'<a:'+k+' w="6350">'+(k==='lnB'?solid(rule):clear)+'</a:'+k+'>').join('');
  return '<a:tbl><a:tblPr firstRow="1" bandRow="0"/><a:tblGrid>'+grid+'</a:tblGrid>'+
    t.rows.map((v,i)=>'<a:tr h="'+emu(t.rowH)+'">'+v.map((s,j)=>{
      const style=tableCell(m,t,i,j),size=fit(s,t.size,widths[j]/12700-23,8.5);
      return '<a:tc><a:txBody><a:bodyPr wrap="none" anchor="ctr"/><a:lstStyle/>'+paragraph({...style,size})+'</a:txBody>'+
        '<a:tcPr marL="127000" marR="127000" marT="0" marB="0" anchor="ctr">'+edges+solid(style.fill)+'</a:tcPr></a:tc>';
    }).join('')+'</a:tr>').join('')+'</a:tbl>';
}
function frame(m,t,index){
  const nv='<p:cNvPr id="'+(index+2)+'" name="Officer'+t.id+'"/>';
  if(t.kind==='text')return textBox(t,nv);
  const chart=t.kind==='chart';
  return '<p:graphicFrame><p:nvGraphicFramePr>'+nv+'<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm>'+xy(t)+'</p:xfrm>'+
    '<a:graphic><a:graphicData uri="'+(chart?c:'http://schemas.openxmlformats.org/drawingml/2006/table')+'">'+
    (chart?'<c:chart r:id="rId2"/>':pptTable(m,t))+'</a:graphicData></a:graphic></p:graphicFrame>';
}
export function slides(m,original){
  const out=officePackage('ppt/presentation.xml',m);
  const base=[['slideMaster','slideMasters/slideMaster1.xml']];
  // A previous build used a different theme name. Accept that exact generated
  // part only, so even a single custom color still blocks a destructive rewrite.
  const key='ppt/theme/theme1.xml',previous=original?.[key];
  const legacy=previous&&strToU8(theme(m,'Officer'));
  const matches=legacy&&legacy.length===previous.length&&legacy.every((byte,i)=>byte===previous[i]);
  out.put(key,matches?legacy:theme(m),'theme+xml');
  out.put('ppt/slideMasters/slideMaster1.xml',xml+'<p:sldMaster'+xmlns+'>'+scene()+'<p:clrMap '+colorMap+'/>'+
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>','presentationml.slideMaster+xml');
  out.put('ppt/slideMasters/_rels/slideMaster1.xml.rels',relationships([['slideLayout','../slideLayouts/slideLayout1.xml'],['theme','../theme/theme1.xml']]));
  out.put('ppt/slideLayouts/slideLayout1.xml',xml+'<p:sldLayout'+xmlns+' type="blank" preserve="1">'+scene()+inherit+'</p:sldLayout>','presentationml.slideLayout+xml');
  out.put('ppt/slideLayouts/_rels/slideLayout1.xml.rels',relationships([['slideMaster','../slideMasters/slideMaster1.xml']]));
  const ids=deckPages(m).map(({items,background},index)=>{
    const file='slide'+(index+1)+'.xml';
    const links=[['slideLayout','../slideLayouts/slideLayout1.xml']];
    base.push(['slide','slides/'+file]);
    const body=items.map((t,i)=>{
      if(t.kind==='chart'){
        embedChart(out.put,m,t.rows,t.chart,'pptx',dataBook(m,t.rows));
        links.push(['chart','../charts/chart'+t.chart+'.xml']);
      }
      return frame(m,t,i);
    }).join('');
    out.put('ppt/slides/'+file,xml+'<p:sld'+xmlns+'>'+scene(body,background)+inherit+'</p:sld>','presentationml.slide+xml');
    out.put('ppt/slides/_rels/'+file+'.rels',relationships(links));
    return '<p:sldId id="'+(256+index)+'" r:id="rId'+(2+index)+'"/>';
  }).join('');
  out.put('ppt/presentation.xml',xml+'<p:presentation'+xmlns+'><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'+
    '<p:sldIdLst>'+ids+'</p:sldIdLst><p:sldSz cx="'+emu(deckSize.w)+'" cy="'+emu(deckSize.h)+'" type="screen16x9"/>'+
    '<p:notesSz cx="6858000" cy="9144000"/></p:presentation>','presentationml.presentation.main+xml');
  out.put('ppt/_rels/presentation.xml.rels',relationships(base));
  return out.finish();
}

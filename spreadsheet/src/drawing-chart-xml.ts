import { absoluteRef, isRound, numberValue, palette, validColor, vectorValues, vectorSize, type Chart, type Series, type Vector } from './drawing-data';
import { escapeMarkup as esc, type Drawing, type Sources } from './drawing-model';
import { CHART, ART, REL } from './drawing-import';
import { child, children, descendants, invalid } from './xlsx-parts';
import { parseSpreadsheetXml } from './xml-compat';

const fill=(hex:string)=>'<a:solidFill><a:srgbClr val="'+(validColor(hex)??palette[0]).slice(1)+'"/></a:solidFill>';
const attr=(tag:string,v:string|number)=>'<c:'+tag+' val="'+esc(v)+'"/>';
const titleXml=(title:string,axis=false)=>'<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="'+(axis?1050:1400)+'" b="1"/><a:t>'+esc(title)+'</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>';
const legendXml=(c:Chart)=>'<c:legend>'+attr('legendPos',c.legend)+'<c:layout/><c:overlay val="0"/></c:legend>';
const labelsXml=(show:boolean)=>'<c:dLbls><c:showLegendKey val="0"/>'+attr('showVal',Number(show))+'<c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>';
const xml=(content:string)=>'<c:chartSpace xmlns:c="'+CHART+'" xmlns:a="'+ART+'" xmlns:r="'+REL+'">'+content+'</c:chartSpace>';
function dataXml(v:Vector,sources:Sources,numeric:boolean,label=false) {
  const ref=absoluteRef(v,sources),tag=numeric?'num':'str';
  const data=vectorValues(numeric?{...v,numeric:true}:v,sources,50000);
  if(!ref&&label)return '<c:v>'+esc(data[0]??'')+'</c:v>';
  if(!ref&&!data.length&&!numeric)return '';
  const content=(numeric?'<c:formatCode>'+esc(v.pattern||'General')+'</c:formatCode>':'')+attr('ptCount',data.length)+data.map((value,i)=>{
    const n=numeric?numberValue(value):value;
    return n==null?'':'<c:pt idx="'+i+'"><c:v>'+esc(n)+'</c:v></c:pt>';
  }).join('');
  if(!ref)return '<c:'+tag+'Lit>'+content+'</c:'+tag+'Lit>';
  const large=v.ref&&vectorSize(v.ref.range)>data.length;
  return '<c:'+tag+'Ref><c:f>'+esc(ref)+'</c:f>'+(large?'':'<c:'+tag+'Cache>'+content+'</c:'+tag+'Cache>')+'</c:'+tag+'Ref>';
}
function makeSeries(s:Series,index:number,chart:Chart,book:Sources) {
  const type=chart.kind,scatter=type==='scatter',line=type==='line'||type==='radar';
  const title=s.label.ref||s.label.formula||s.label.cached?.length?'<c:tx>'+dataXml(s.label,book,false,true)+'</c:tx>':'';
  const solid=fill(s.color);
  const style=line?'<a:ln w="25400">'+solid+'</a:ln>':scatter?'<a:ln><a:noFill/></a:ln>':solid+'<a:ln><a:noFill/></a:ln>';
  const marker=line||scatter?'<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>'+solid+'<a:ln><a:noFill/></a:ln></c:spPr></c:marker>':'';
  const pointColors={...s.points};
  if(isRound(type)&&!pointColors[0])pointColors[0]=s.color;
  const individual=Object.entries(pointColors).map(([i,c])=>'<c:dPt>'+attr('idx',i)+'<c:spPr>'+fill(c)+'</c:spPr></c:dPt>').join('');
  let categories=s.categories;
  if(scatter&&(!categories.ref&&!categories.formula&&!categories.cached?.length)){
    categories={numeric:true,cached:vectorValues(s.values,book).map((_,i)=>i+1)};
  }
  const x=dataXml(categories,book,scatter),y=dataXml(s.values,book,true);
  return '<c:ser>'+attr('idx',index)+attr('order',index)+title+'<c:spPr>'+style+'</c:spPr>'+marker+individual+
    (scatter?'<c:xVal>'+x+'</c:xVal><c:yVal>'+y+'</c:yVal>':(x?'<c:cat>'+x+'</c:cat>':'')+'<c:val>'+y+'</c:val>')+'</c:ser>';
}
function axis(c:Chart,first:boolean) {
  const cat=first&&c.kind!=='scatter',tag=cat?'catAx':'valAx';
  const side=c.kind==='bar'?(first?'l':'b'):(first?'b':'l');
  const title=side==='b'?c.xTitle:c.yTitle;
  return '<c:'+tag+'>'+attr('axId',first?1:2)+'<c:scaling>'+attr('orientation',c.kind==='bar'&&first?'maxMin':'minMax')+'</c:scaling>'+
    attr('delete',0)+attr('axPos',side)+(first?'':'<c:majorGridlines/>')+(title?titleXml(title,true):'')+
    (cat?'':'<c:numFmt formatCode="'+(c.group==='percentStacked'?'0%':'General')+'" sourceLinked="0"/>')+
    attr('majorTickMark','none')+attr('minorTickMark','none')+attr('tickLblPos','low')+attr('crossAx',first?2:1)+
    attr('crosses',!first&&c.kind==='bar'?'max':'autoZero')+(cat?attr('auto',1)+attr('lblAlgn','ctr')+attr('lblOffset',100):attr('crossBetween',c.kind==='line'?'midCat':'between'))+'</c:'+tag+'>';
}
function plotXml(c:Chart,book:Sources){
  const bar=c.kind==='column'||c.kind==='bar',pie=isRound(c.kind),tag=bar?'barChart':c.kind+'Chart';
  const settings=bar?attr('barDir',c.kind==='bar'?'bar':'col')+attr('grouping',c.group??'clustered'):
    c.kind==='radar'?attr('radarStyle','marker'):c.kind==='scatter'?attr('scatterStyle','marker'):pie?'':attr('grouping',c.group??'standard');
  if(c.kind==='pie'&&c.series.length>1)invalid('원형 차트에는 한 계열을 선택하세요.');
  return '<c:plotArea><c:layout/><c:'+tag+'>'+settings+attr('varyColors',Number(pie))+
    c.series.map((s,i)=>makeSeries(s,i,c,book)).join('')+(c.labels?labelsXml(true):'')+
    (bar?attr('gapWidth',70)+attr('overlap',c.group?100:0):c.kind==='doughnut'?attr('holeSize',55):'')+
    (pie?'':attr('axId',1)+attr('axId',2))+'</c:'+tag+'>'+(pie?'':axis(c,true)+axis(c,false))+'</c:plotArea>';
}
export function chartXml(chart:Chart,book:Sources) {
  const title=chart.titleRef?'<c:title><c:tx>'+dataXml(chart.titleRef,book,false,true)+'</c:tx><c:overlay val="0"/></c:title>':
    chart.title?titleXml(chart.title):'';
  return xml('<c:lang val="ko-KR"/><c:chart>'+title+attr('autoTitleDeleted',title?0:1)+plotXml(chart,book)+
    (chart.legend==='none'?'':legendXml(chart))+attr('plotVisOnly',Number(chart.visibleOnly!==false))+'<c:dispBlanksAs val="gap"/></c:chart>');
}

// For an existing chart only patch the properties the user touched. In
// particular a title or palette edit must not flatten a combo/3D chart.
function put(parent:Element,tag:string,body:string,before:string[]=[]){
  const old=child(parent,tag);
  if(!body){old?.remove();return;}
  const node=parseSpreadsheetXml(xml(body),'차트').documentElement.firstElementChild!;
  const inserted=parent.ownerDocument.importNode(node,true);
  if(old)old.replaceWith(inserted);
  else parent.insertBefore(inserted,Array.from(parent.children).find(item=>before.includes(item.localName))??null);
  return inserted;
}
function setFill(sp:Element,color:string){
  for(const n of Array.from(sp.children))if(['solidFill','noFill','gradFill','pattFill','blipFill','grpFill'].includes(n.localName))n.remove();
  put(sp,'solidFill',fill(color),['ln','prstDash','custDash','round','bevel','miter','headEnd','tailEnd','effectLst','effectDag','scene3d','sp3d','extLst']);
}
function setColor(ser:Element,color:string,kind:string){
  const sp=child(ser,'spPr')??put(ser,'spPr','<c:spPr/>',['invertIfNegative','marker','dPt','dLbls','trendline','errBars','cat','val','xVal','yVal','extLst'])!;
  if(/line|scatter|radar/i.test(kind)){
    const line=child(sp,'ln')??put(sp,'ln','<a:ln w="25400"/>',['effectLst','effectDag','extLst'])!;
    if(!child(line,'noFill')||!/scatter/i.test(kind))setFill(line,color);
    const marker=child(ser,'marker');
    if(marker)setFill(child(marker,'spPr')??put(marker,'spPr','<c:spPr/>',['extLst'])!,color);
  }else setFill(sp,color);
  if(/pie|doughnut/i.test(kind))setPointColor(ser,0,color);
}
function setPointColor(ser:Element,index:number,color:string){
  const p=children(ser,'dPt').find(pt=>Number(child(pt,'idx')?.getAttribute('val'))===index)??
    put(ser,'newPoint','<c:dPt>'+attr('idx',index)+'</c:dPt>',['dLbls','trendline','errBars','cat','val','xVal','yVal','extLst'])!;
  setFill(child(p,'spPr')??put(p,'spPr','<c:spPr/>',['pictureOptions','extLst'])!,color);
}
function setSeriesSource(ser:Element,style:Series,book:Sources){
  const xy=!!child(ser,'yVal'),x=xy?'xVal':'cat',y=xy?'yVal':'val';
  const tx=dataXml(style.label,book,false,true);
  put(ser,'tx','<c:tx>'+tx+'</c:tx>',Array.from(ser.children).map(n=>n.localName).filter(name=>name!=='idx'&&name!=='order'));
  let categories=style.categories;
  if(xy&&!categories.ref&&!categories.cached?.length&&!categories.formula){
    categories={numeric:true,cached:vectorValues(style.values,book).map((_,i)=>i+1)};
  }
  const data=dataXml(categories,book,xy);
  put(ser,x,data?'<c:'+x+'>'+data+'</c:'+x+'>':'',[y,'bubbleSize','shape','smooth','extLst']);
  put(ser,y,'<c:'+y+'>'+dataXml(style.values,book,true)+'</c:'+y+'>',['bubbleSize','shape','smooth','extLst']);
  const count=style.values.ref?vectorSize(style.values.ref.range):undefined;
  if(count!==undefined)for(const pt of [...children(ser,'dPt'),...descendants(ser,'dLbl')]){
    if(Number(child(pt,'idx')?.getAttribute('val'))>=count)pt.remove();
  }
}
export function patchChart(doc:Document,chart:Chart,changes:NonNullable<Drawing['changes']>,book:Sources){
  const root=child(doc.documentElement,'chart');
  if(!root)invalid('차트의 정보를 확인할 수 없습니다.');
  if(changes.title){
    const current=child(root,'title'),text=current?descendants(current,'t'):[];
    if(chart.title&&text.length&&current&&!descendants(current,'f').length){
      text[0].textContent=chart.title;
      for(const other of text.slice(1))other.textContent='';
    }else put(root,'title',chart.title?titleXml(chart.title):'',Array.from(root.children).map(n=>n.localName));
    put(root,'autoTitleDeleted',attr('autoTitleDeleted',chart.title?0:1),['pivotFmts','view3D','floor','sideWall','backWall','plotArea','legend','extLst']);
  }
  if(changes.legend){
    const legend=child(root,'legend');
    if(chart.legend==='none')legend?.remove();
    else if(legend){
      put(legend,'legendPos',attr('legendPos',chart.legend),['legendEntry','layout','overlay','spPr','txPr','extLst']);
      child(legend,'layout')?.remove();
    }else put(root,'legend',legendXml(chart),['plotVisOnly','dispBlanksAs','showDLblsOverMax','extLst']);
  }
  const plot=child(root,'plotArea');
  if(!plot)invalid('차트의 영역을 확인할 수 없습니다.');
  if(changes.plot){
    put(root,'plotArea',plotXml(chart,book));
    for(const name of ['view3D','floor','sideWall','backWall'])child(root,name)?.remove();
    return;
  }
  const updated=new Set<string>();
  for(const axis of Array.from(plot.children).filter(n=>['catAx','dateAx','valAx'].includes(n.localName))){
    const side=child(axis,'axPos')?.getAttribute('val'),key=side==='b'||side==='t'?'xTitle':'yTitle';
    if(updated.has(key)||!changes[key])continue;
    updated.add(key);
    const existing=child(axis,'title'),title=chart[key];
    const text=existing&&descendants(existing,'t');
    if(title&&text?.length){
      text[0].textContent=title;
      for(const rest of text.slice(1))rest.textContent='';
    }else put(axis,'title',title?titleXml(title,true):'', ['numFmt','majorTickMark','minorTickMark','tickLblPos','spPr','txPr','crossAx','extLst']);
  }
  const selective=chart.series.some(s=>s.colorEdited||s.pointsEdited?.length);
  let i=0;
  for(const group of Array.from(plot.children).filter(n=>n.localName.endsWith('Chart'))){
    const series=children(group,'ser');
    if(changes.labels){
      if(!child(group,'dLbls'))put(group,'dLbls',labelsXml(chart.labels),['dropLines','hiLowLines','upDownBars','gapWidth','overlap','gapDepth','serLines','firstSliceAng','holeSize','marker','smooth','axId','extLst']);
      for(const labels of [...descendants(group,'dLbls'),...descendants(group,'dLbl')]){
        put(labels,'showVal',attr('showVal',Number(chart.labels)),['showCatName','showSerName','showPercent','showBubbleSize','separator','showLeaderLines','leaderLines','extLst']);
      }
    }
    for(const ser of series){
      const style=chart.series[i++];
      if(changes.source&&style)setSeriesSource(ser,style,book);
      if(changes.colors&&style&&(!selective||style.colorEdited))setColor(ser,style.color,group.localName);
      if(changes.colors&&style)for(const idx of style.pointsEdited??[]){
        const value=style.points?.[idx];
        if(value)setPointColor(ser,idx,value);
      }
    }
  }
}

import type JSZip from 'jszip';
import type { IWorkbookData } from '@univerjs/core';
import { spreadsheetColor,type SpreadsheetColors } from './colors';
import { blankPicture, clamp, EMU, type Anchor, type Marker, type Drawing } from './drawing-model';
import { inferRange, legends, palette, validColor, type Chart, type ChartType, type Legend, type Series, type Vector } from './drawing-data';
import { readPart, child, children, descendants, relatedParts, relativePart } from './xlsx-parts';
import { WorkbookEdits, type SheetEdits } from './xlsx-coordinates';

export const REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const XDR='http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
export const CHART='http://schemas.openxmlformats.org/drawingml/2006/chart';
export const ART='http://schemas.openxmlformats.org/drawingml/2006/main';
export const PACKAGE='http://schemas.openxmlformats.org/package/2006/relationships';
export const relPath=(path:string)=>path.replace(/([^/]+)$/,'_rels/$1.rels');
const value=(node:Element|undefined,fallback='')=>node?.getAttribute('val')??fallback;
const on=(node:Element|undefined,fallback=false)=>node?!['0','false','off'].includes(value(node)):fallback;
const number=(source:unknown,fallback=0)=>source==null||!Number.isFinite(Number(source))?fallback:Number(source);
const pixels=(s?:string|null)=>number(s)/EMU;
export const imageFormat=(bytes:Uint8Array)=>{
  const starts=(...seq:number[])=>seq.every((v,i)=>bytes[i]===v);
  return starts(137,80,78,71,13,10,26,10)?'png':starts(255,216,255)?'jpeg':starts(71,73,70,56)?'gif':
    starts(66,77)?'bmp':starts(82,73,70,70)&&String.fromCharCode(...bytes.subarray(8,12))==='WEBP'?'webp':'';
};
export function dataUrl(bytes:Uint8Array) {
  const ext=imageFormat(bytes);
  if(!ext)return '';
  let binary='';
  for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return 'data:image/'+ext+';base64,'+btoa(binary);
}
function readMarker(node:Element):Marker {
  return {row:Math.trunc(clamp(number(child(node,'row')?.textContent),0,1048575)),
    col:Math.trunc(clamp(number(child(node,'col')?.textContent),0,16383)),
    x:pixels(child(node,'colOff')?.textContent),y:pixels(child(node,'rowOff')?.textContent)};
}
function readAnchor(node:Element):Anchor|undefined {
  const ext=child(node,'ext'),from=child(node,'from'),to=child(node,'to'),pos=child(node,'pos');
  const w=pixels(ext?.getAttribute('cx')),h=pixels(ext?.getAttribute('cy'));
  if(node.localName==='absoluteAnchor'&&pos&&ext)return {mode:'absolute',from:{col:0,row:0,x:pixels(pos.getAttribute('x')),y:pixels(pos.getAttribute('y'))},w,h,at:0};
  if(!from||(!to&&!ext))return;
  const mode=node.getAttribute('editAs');
  return {mode:!to?'oneCell':mode==='absolute'||mode==='oneCell'?mode:'twoCell',from:readMarker(from),to:to&&readMarker(to),w,h,at:0};
}

function seriesColor(ser:Element,colors:SpreadsheetColors){
  const sp=child(ser,'spPr');if(!sp)return;
  const fill=child(sp,'solidFill')??child(child(sp,'ln')??sp,'solidFill');
  if(!fill)return;
  const raw=value(child(fill,'srgbClr'));
  if(raw)return validColor('#'+raw);
  const scheme=child(fill,'schemeClr'),accent=/^accent([1-6])$/.exec(value(scheme));
  if(!scheme||!accent)return;
  const tint=number(value(child(scheme,'lumOff')))/100000||number(value(child(scheme,'lumMod'),'100000'))/100000-1;
  return spreadsheetColor({theme:3+Number(accent[1]),tint},colors);
}

// Document previews use only the cached series in a chart part. An external
// workbook reference is data, never a request to load the linked file.
export function readCachedChart(root:Element,colors:SpreadsheetColors){
  return readChart(root,undefined,undefined,colors);
}
function readChart(root:Element,changes:WorkbookEdits|undefined,grid:SheetEdits|undefined,colors:SpreadsheetColors):Chart|undefined {
  const chart=child(root,'chart'),plot=chart&&child(chart,'plotArea');
  if(!chart||!plot)return;
  function data(node:Element|undefined,numeric=false):Vector {
    if(!node)return {};
    const v:Vector={numeric},formula=descendants(node,'f')[0]?.textContent?.trim();
    if(formula){
      v.formula=formula;
      if(changes&&grid)try{
        const ref=changes.simpleSource(formula.replace(/^=/,''),grid);
        if(ref)v.ref={sheetId:ref.grid.id,range:ref.range};
      }catch{/* Keep external or nonrectangular expressions as native XML. */}
    }
    v.pattern=descendants(node,'formatCode')[0]?.textContent??undefined;
    const points=descendants(node,'pt');
    if(points.length){
      const cached:NonNullable<Vector['cached']>=[];
      for(const p of points){
        const idx=Number(p.getAttribute('idx'));
        if(!Number.isInteger(idx)||idx<0||idx>=5000)continue;
        const content=child(p,'v')?.textContent;
        if(content!=null)cached[idx]=numeric&&Number.isFinite(Number(content))?Number(content):content;
      }
      v.cached=cached;
    }else if(child(node,'v'))v.cached=[child(node,'v')!.textContent];
    return v;
  }
  const title=child(chart,'title'),ref=title&&child(title,'tx'),titleRef=ref&&descendants(ref,'f').length?data(ref):undefined;
  const legend=child(chart,'legend'),pos=legend?value(child(legend,'legendPos'),'r'):'none';
  const series:Series[]=[],paletteColors=colors.theme.slice(4,10).map(c=>'#'+c);
  const result:Chart={kind:'column',title:ref?descendants(ref,'t').map(t=>t.textContent).join('')||String(titleRef?.cached?.[0]??''):'',
    titleRef,legend:Object.hasOwn(legends,pos)?pos as Legend:'r',at:0,labels:false,series,
    palette:paletteColors,visibleOnly:on(child(chart,'plotVisOnly'),true)};
  const groups=Array.from(plot.children).filter(g=>g.localName.endsWith('Chart'));
  for(const axis of Array.from(plot.children).filter(n=>['catAx','dateAx','valAx'].includes(n.localName))){
    const position=value(child(axis,'axPos')),label=child(axis,'title');
    if(!label)continue;
    const text=descendants(label,'t').map(t=>t.textContent).join('')||descendants(label,'v')[0]?.textContent;
    if(position==='b'||position==='t')result.xTitle??=text??'';
    else result.yTitle??=text??'';
  }
  for(const group of groups){
    const map:Record<string,ChartType>={barChart:value(child(group,'barDir'))==='bar'?'bar':'column',pieChart:'pie',doughnutChart:'doughnut',ofPieChart:'pie',areaChart:'area',lineChart:'line',scatterChart:'scatter',radarChart:'radar',bubbleChart:'scatter',stockChart:'line'};
    const tag=group.localName.replace('3D','');
    const kind=map[tag];
    if(!kind)continue;
    if(groups.length>1)result.special='혼합형';
    else if(tag!==group.localName||['ofPieChart','bubbleChart','stockChart'].includes(tag))result.special=tag!==group.localName?'3차원':tag==='bubbleChart'?'거품형':tag==='stockChart'?'주식형':'보조 원형';
    if(!series.length)result.kind=kind;
    if(descendants(group,'showVal').some(n=>on(n)))result.labels=true;
    const grouping=value(child(group,'grouping'));
    if(grouping==='stacked'||grouping==='percentStacked')result.group=grouping;
    for(const ser of children(group,'ser')){
      const points:Record<number,string>={};
      for(const p of children(ser,'dPt')){
        const color=seriesColor(p,colors),idx=Number(value(child(p,'idx')));
        if(color&&Number.isSafeInteger(idx)&&idx>=0)points[idx]=color;
      }
      const color=seriesColor(ser,colors)??validColor(paletteColors[series.length%6])??palette[series.length%palette.length];
      series.push({label:data(child(ser,'tx')),categories:data(child(ser,'cat')??child(ser,'xVal'),kind==='scatter'),
        values:data(child(ser,'val')??child(ser,'yVal'),true),color,points,kind:groups.length>1?kind:undefined});
    }
  }
  if(!series.length)return;
  result.data=inferRange(series);
  return result;
}

export async function importDrawings(zip:JSZip,paths:string[],book:IWorkbookData,colors:SpreadsheetColors) {
  if(!Object.keys(zip.files).some(path=>/^xl\/drawings\/.+\.xml$/i.test(path)))return;
  const drawings:Drawing[]=[],sources=new Map<string,string>();
  const changes=new WorkbookEdits(book.sheetOrder.map(id=>({id,name:book.sheets[id].name??id,rowCount:book.sheets[id].rowCount??1000,columnCount:book.sheets[id].columnCount??26})),[]);
  for(const [i,sheetId] of book.sheetOrder.entries()){
    const grid=changes.sheets.get(sheetId)!;
    for(const {path:drawing} of await relatedParts(zip,paths[i],['drawing'])){
      const rels=relPath(drawing);
      if(!zip.file(rels)||!zip.file(drawing))continue;
      const links=new Map<string,string>();
      for(const rel of children((await readPart(zip,rels)).documentElement,'Relationship')){
        const target=rel.getAttribute('Target')??'';
        if(!target||/^(?:\/\/|[a-z]+:)/i.test(target)||rel.getAttribute('TargetMode')==='External')continue;
        if(!/\/(?:image|chart)$/.test(rel.getAttribute('Type')??''))continue;
        const path=relativePart(drawing,target);
        if(zip.file(path))links.set(rel.getAttribute('Id')??'',path);
      }
      const root=(await readPart(zip,drawing)).documentElement;
      for(const [index,node] of Array.from(root.children).entries()){
        const pic=child(node,'pic'),frame=child(node,'graphicFrame');
        if(!pic&&!frame)continue;
        const anchor=readAnchor(node);if(!anchor)continue;
        const info=descendants(pic??frame!,'cNvPr')[0];
        if(['1','true'].includes(info?.getAttribute('hidden')??''))continue;
        const rel=pic?descendants(pic,'blip')[0]?.getAttributeNS(REL,'embed'):descendants(frame!,'chart')[0]?.getAttributeNS(REL,'id');
        const part=rel&&links.get(rel);if(!part||!rel)continue;
        const common={id:drawing+'#'+index,sheetId,anchor,origin:{drawing,index,part,relation:rel},
          name:info?.getAttribute('name')||(pic?'그림 ':'차트 ')+(index+1),description:info?.getAttribute('descr')??''};
        if(pic){
          // A chart or picture may be referenced from multiple locations. Never
          // fetch external resources or insert raw DrawingML/SVG into the DOM.
          if(!sources.has(part))sources.set(part,dataUrl(await zip.file(part)!.async('uint8array')));
          const picture=blankPicture(sources.get(part)!);
          const rect=descendants(pic,'srcRect')[0],xfrm=descendants(pic,'xfrm')[0];
          // A two-cell container can still have a fixed physical size. In that
          // case prefer the actual transform over estimating across column
          // boundaries (which depends on Excel's default font metrics).
          if(anchor.to&&anchor.mode!=='twoCell'&&xfrm){
            const ext=child(xfrm,'ext'),off=child(xfrm,'off');
            const w=pixels(ext?.getAttribute('cx')),h=pixels(ext?.getAttribute('cy'));
            if(w>0&&h>0&&(anchor.mode==='oneCell'||off)){
              delete anchor.to;anchor.w=w;anchor.h=h;
              if(anchor.mode==='absolute')anchor.from={row:0,col:0,x:pixels(off!.getAttribute('x')),y:pixels(off!.getAttribute('y'))};
            }
          }
          picture.crop=['l','t','r','b'].map(key=>number(rect?.getAttribute(key))/1000) as typeof picture.crop;
          picture.opacity=clamp(number(descendants(pic,'alphaModFix')[0]?.getAttribute('amt'),100000)/1000,0,100);
          picture.angle=number(xfrm?.getAttribute('rot'))/60000;
          picture.flipH=['1','true'].includes(xfrm?.getAttribute('flipH')??'');
          picture.flipV=['1','true'].includes(xfrm?.getAttribute('flipV')??'');
          const locks=descendants(pic,'picLocks')[0];
          drawings.push({...common,kind:'picture',picture,locked:!['0','false'].includes(locks?.getAttribute('noChangeAspect')??'')});
        }else{
          const chart=readChart((await readPart(zip,part)).documentElement,changes,grid,colors);
          const lock=descendants(frame!,'graphicFrameLocks')[0]?.getAttribute('noChangeAspect');
          if(chart)drawings.push({...common,kind:'chart',chart,locked:lock==='1'||lock==='true'});
        }
        const sheet=book.sheets[sheetId],end=anchor.to??anchor.from;
        sheet.columnCount=Math.min(16384,Math.max(sheet.columnCount??26,end.col+6));
        sheet.rowCount=Math.min(1048576,Math.max(sheet.rowCount??1000,end.row+10));
      }
    }
  }
  if(drawings.length)book.custom={...book.custom,officer:{...book.custom?.officer,drawings}};
}

import type JSZip from 'jszip';
import type { IWorkbookData } from '@univerjs/core';
import { child, children, descendants, invalid, NS, readPart, relativePart, serialize } from './xlsx-parts';
import { parseSpreadsheetXml } from './xml-compat';
import { anchorBox, drawingData, EMU, pictureSource, projectedAnchor, sheetSizes, sourcesFor, type Anchor, type Box, type Drawing, type Marker, type Picture } from './drawing-model';
import { projectedChart } from './drawing-data';
import { ART, CHART, PACKAGE, REL, relPath, XDR } from './drawing-import';
import { chartXml, patchChart } from './drawing-chart-xml';

const emu=(v:number)=>String(Math.round(v*EMU));
const attrs=(node:Element,values:Record<string,string>)=>{
  for(const [key,value] of Object.entries(values))node.setAttribute(key,value);
  return node;
};
function add(parent:Element,tag:string,values:Record<string,string>={},before?:string[]){
  const ns=tag.startsWith('a:')?ART:tag.startsWith('c:')?CHART:tag.startsWith('xdr:')?XDR:parent.namespaceURI;
  const element=parent.ownerDocument.createElementNS(ns,tag);
  const next=before&&Array.from(parent.children).find(n=>before.includes(n.localName));
  parent.insertBefore(element,next??null);
  return attrs(element,values);
}
function relative(from:string,to:string){
  const a=from.split('/').slice(0,-1),b=to.split('/');
  while(a.length&&a[0]===b[0]){a.shift();b.shift();}
  return '../'.repeat(a.length)+b.join('/');
}
function unused(zip:JSZip,base:string,suffix:string) {
  let n=1;
  while(zip.file(base+n+suffix)||zip.file(relPath(base+n+suffix)))n++;
  return base+n+suffix;
}
function link(parent:Element,path:string,type:string,target:string){
  const ids=new Set(children(parent,'Relationship').map(el=>el.getAttribute('Id')));
  let n=1;while(ids.has('rId'+n))n++;
  add(parent,'Relationship',{Id:'rId'+n,Type:REL+'/'+type,Target:relative(path,target)});
  return 'rId'+n;
}
async function relations(zip:JSZip,path:string){
  const file=relPath(path);
  return zip.file(file)?readPart(zip,file):parseSpreadsheetXml('<Relationships xmlns="'+PACKAGE+'"/>',file);
}
function anchorNode(root:Element,anchor:Anchor,previous?:Element){
  const kind=anchor.to?'twoCellAnchor':anchor.mode==='absolute'?'absoluteAnchor':'oneCellAnchor';
  const node=root.ownerDocument.createElementNS(XDR,'xdr:'+kind);
  if(previous){
    for(const attr of Array.from(previous.attributes))if(attr.localName!=='editAs'&&attr.namespaceURI!=='http://www.w3.org/2000/xmlns/')
      node.setAttributeNS(attr.namespaceURI,attr.name,attr.value);
  }
  const write=(tag:string,p:Marker)=>{
    const parent=add(node,'xdr:'+tag);
    for(const [key,raw] of [['col',String(p.col)],['colOff',emu(p.x)],['row',String(p.row)],['rowOff',emu(p.y)]])
      add(parent,'xdr:'+key).textContent=raw;
  };
  if(kind==='absoluteAnchor')add(node,'xdr:pos',{x:emu(anchor.from.x),y:emu(anchor.from.y)});
  else write('from',anchor.from);
  if(anchor.to){write('to',anchor.to);node.setAttribute('editAs',anchor.mode);}
  else add(node,'xdr:ext',{cx:emu(anchor.w),cy:emu(anchor.h)});
  if(previous){
    for(const el of Array.from(previous.children))if(!['from','to','pos','ext'].includes(el.localName))node.appendChild(el);
    previous.replaceWith(node);
  }else root.insertBefore(node,child(root,'extLst')??null);
  return node;
}
function editPicture(pic:Element,picture:Picture,box:Box,position:boolean,format:boolean){
  const sp=child(pic,'spPr')??add(pic,'xdr:spPr',{},['style','extLst']);
  const transform=child(sp,'xfrm')??add(sp,'a:xfrm',{},Array.from(sp.children,n=>n.localName));
  if(position||!child(transform,'off')){
    attrs(child(transform,'off')??add(transform,'a:off',{},['ext']),{x:emu(box.x),y:emu(box.y)});
    attrs(child(transform,'ext')??add(transform,'a:ext'),{cx:emu(box.w),cy:emu(box.h)});
  }
  if(!format)return;
  const {crop,angle,flipH,flipV,opacity}=picture;
  attrs(transform,{rot:String(Math.round(angle*60000)),flipH:flipH?'1':'0',flipV:flipV?'1':'0'});
  const fill=child(pic,'blipFill'),blip=fill&&child(fill,'blip');
  if(!fill||!blip)invalid('그림의 정보를 찾을 수 없습니다.');
  const rect=child(fill,'srcRect')??add(fill,'a:srcRect',{},['tile','stretch']);
  ['l','t','r','b'].forEach((key,i)=>rect.setAttribute(key,String(Math.round(crop[i]*1000))));
  const alpha=child(blip,'alphaModFix');
  if(opacity===100)alpha?.remove();
  else (alpha??add(blip,'a:alphaModFix',{},['extLst'])).setAttribute('amt',String(Math.round(opacity*1000)));
}
function createShape(node:Element,item:Drawing,id:number,relation:string) {
  if(item.kind==='picture'){
    const pic=add(node,'xdr:pic'),nv=add(pic,'xdr:nvPicPr');
    add(nv,'xdr:cNvPr',{id:String(id),name:item.name});
    add(nv,'xdr:cNvPicPr');
    const fill=add(pic,'xdr:blipFill');
    add(fill,'a:blip').setAttributeNS(REL,'r:embed',relation);
    add(add(fill,'a:stretch'),'a:fillRect');
    add(add(add(pic,'xdr:spPr'),'a:prstGeom',{prst:'rect'}),'a:avLst');
  }else{
    const frame=add(node,'xdr:graphicFrame',{macro:''}),nv=add(frame,'xdr:nvGraphicFramePr');
    add(nv,'xdr:cNvPr',{id:String(id),name:item.name});
    add(nv,'xdr:cNvGraphicFramePr');
    const xfrm=add(frame,'xdr:xfrm');
    add(xfrm,'a:off',{x:'0',y:'0'});add(xfrm,'a:ext',{cx:'0',cy:'0'});
    const data=add(add(frame,'a:graphic'),'a:graphicData',{uri:CHART});
    add(data,'c:chart').setAttributeNS(REL,'r:id',relation);
  }
  add(node,'xdr:clientData');
}
function lockRatio(node:Element,item:Drawing){
  const pic=item.kind==='picture',nv=descendants(node,pic?'cNvPicPr':'cNvGraphicFramePr')[0];
  if(!nv)return;
  const key=pic?'picLocks':'graphicFrameLocks';
  const locks=child(nv,key)??add(nv,'a:'+key,{},['extLst']);
  locks.setAttribute('noChangeAspect',item.locked?'1':'0');
}
function override(types:Element,path:string,mime:string){
  const old=children(types,'Override').find(n=>n.getAttribute('PartName')==='/'+path);
  if(!old)add(types,'Override',{PartName:'/'+path,ContentType:mime});
}
async function createDrawing(zip:JSZip,worksheet:string,types:Element){
  const path=unused(zip,'xl/drawings/drawing','.xml');
  const doc=await readPart(zip,worksheet),rels=await relations(zip,worksheet);
  const id=link(rels.documentElement,worksheet,'drawing',path);
  if(child(doc.documentElement,'drawing'))invalid('시트의 기존 그림 연결을 확인하지 못했습니다.');
  const drawing=add(doc.documentElement,'drawing',{},['legacyDrawing','legacyDrawingHF','picture','oleObjects','controls','webPublishItems','tableParts','extLst']);
  drawing.setAttributeNS(REL,'r:id',id);
  zip.file(worksheet,serialize(doc));zip.file(relPath(worksheet),serialize(rels));
  override(types,path,'application/vnd.openxmlformats-officedocument.drawing+xml');
  const root='<xdr:wsDr xmlns:xdr="'+XDR+'" xmlns:a="'+ART+'" xmlns:r="'+REL+'" xmlns:c="'+CHART+'"/>';
  zip.file(path,root);return path;
}
function addImage(zip:JSZip,types:Element,src:string){
  if(!pictureSource(src))invalid('그림 형식을 확인해 주세요.');
  const comma=src.indexOf(','),format=src.slice('data:image/'.length,src.indexOf(';'));
  const target=unused(zip,'xl/media/image','.'+format);
  zip.file(target,src.slice(comma+1),{base64:true});
  const known=children(types,'Default').find(n=>n.getAttribute('Extension')?.toLowerCase()===format);
  if(!known)add(types,'Default',{Extension:format,ContentType:'image/'+format},['Override']);
  else if(known.getAttribute('ContentType')!=='image/'+format)override(types,target,'image/'+format);
  return target;
}
const chartMime='application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

// Pictures can share a single media part, even across worksheets. Remove
// obsolete relationships first and garbage-collect just those parts whose
// last owner disappeared. Leave all other producers' package parts untouched.
async function cleanOrphans(zip:JSZip,types:Element,candidates:Set<string>){
  if(!candidates.size)return;
  for(const file of Object.values(zip.files)){
    if(!file.name.endsWith('.rels'))continue;
    const source=file.name.replace(/(^|\/)_rels\/([^/]*)\.rels$/,'$1$2');
    for(const r of children((await readPart(zip,file.name)).documentElement,'Relationship')){
      if(r.getAttribute('TargetMode')==='External')continue;
      const target=r.getAttribute('Target');
      if(target)candidates.delete(relativePart(source,target));
    }
    if(!candidates.size)return;
  }
  for(const path of candidates){
    if(!/^xl\/(?:media\/[^/]+|charts\/chart\d+\.xml)$/.test(path))continue;
    zip.remove(path);
    if(zip.file(relPath(path)))zip.remove(relPath(path));
    children(types,'Override').find(n=>n.getAttribute('PartName')==='/'+path)?.remove();
  }
}

export async function writeDrawings(zip:JSZip,book:IWorkbookData,paths:Record<string,string>):Promise<boolean>{
  const {items,edits}=drawingData(book.custom);
  const dirty=(d:Drawing)=>d.origin?!!(d.deleted||d.changes):!d.deleted;
  if(!items.some(dirty))return false;
  const content=await readPart(zip,'[Content_Types].xml'),types=content.documentElement,initialTypes=serialize(content);
  const sources=sourcesFor(book),orphans=new Set<string>();
  const images=new Map<string,string>(),templates=new Map<string,Document>(),references=new Map<string,number>();
  for(const item of items){
    const part=item.origin?.part;
    if(item.kind==='picture'){
      if(part&&item.picture.src&&!item.changes?.replace&&zip.file(part))images.set(item.picture.src,part);
    }else if(part)references.set(part,(references.get(part)??0)+1);
  }
  // Snapshot the native parts before applying any edits. Editing the
  // original after duplicating it must not also change the copy.
  for(const item of items){
    if(item.kind!=='chart'||item.deleted)continue;
    const path=item.template??item.origin?.part;
    if(path&&(item.template||references.get(path)!>1)&&!templates.has(path))templates.set(path,await readPart(zip,path));
  }
  function imagePart(src:string){
    let path=images.get(src);
    if(!path){path=addImage(zip,types,src);images.set(src,path);}
    return path;
  }
  async function chartPart(item:Extract<Drawing,{kind:'chart'}>,source?:string){
    const path=unused(zip,source?source.slice(0,source.lastIndexOf('/')+1)+'chart':'xl/charts/chart','.xml');
    const model=projectedChart(item.chart,edits),template=source&&templates.get(source);
    if(template){
      const doc=template.cloneNode(true) as Document;
      patchChart(doc,model,item.changes??{},sources);
      zip.file(path,serialize(doc));
      const links=zip.file(relPath(source!));
      if(links)zip.file(relPath(path),await links.async('uint8array'));
    }else zip.file(path,chartXml(model,sources));
    override(types,path,chartMime);
    return path;
  }
  let changed=false;
  for(const sheetId of book.sheetOrder){
    const local=items.filter(d=>d.sheetId===sheetId);
    if(!local.some(dirty))continue;
    const sheet=paths[sheetId],grid=sheetSizes(book.sheets[sheetId]);
    if(!sheet)invalid('개체가 속한 시트를 찾을 수 없습니다.');
    const existing=(await importRelations(zip,sheet));
    const path=existing??await createDrawing(zip,sheet,types);
    const doc=await readPart(zip,path),root=doc.documentElement,nodes=Array.from(root.children);
    const rels=await relations(zip,path),links=rels.documentElement,initialLinks=serialize(rels);
    const obsolete=new Set<string>(),ordered:Element[]=[];
    let id=descendants(root,'cNvPr').reduce((i,n)=>Math.max(i,Number(n.getAttribute('id'))||0),0);
    let drawingChanged=false;
    for(const item of local){
      const {origin,changes={}}=item;
      let node=origin?nodes[origin.index]:undefined;
      if(origin&&(origin.drawing!==path||!node||!child(node,item.kind==='picture'?'pic':'graphicFrame')))
        invalid('원본 개체 위치를 확인하지 못했습니다.');
      if(item.deleted){
        if(node){node.remove();drawingChanged=true;if(origin?.relation)obsolete.add(origin.relation);}
        continue;
      }
      const anchor=projectedAnchor(item,edits);
      const box=anchorBox(anchor,grid);
      if(!origin||changes.position){
        node=anchorNode(root,anchor,node);drawingChanged=true;
      }
      if(!node)invalid('그림 또는 차트가 없습니다.');
      if(!origin){
        const part=item.kind==='picture'?imagePart(item.picture.src):await chartPart(item,item.template);
        const relation=link(links,path,item.kind==='picture'?'image':'chart',part);
        createShape(node,item,++id,relation);
      }
      ordered.push(node);
      if(!dirty(item))continue;
      changed=true;
      if(!origin||changes.name){
        const info=descendants(node,'cNvPr')[0];
        if(info){attrs(info,{name:item.name,descr:item.description});drawingChanged=true;}
      }
      if(!origin||changes.ratio){lockRatio(node,item);drawingChanged=true;}
      if(item.kind==='picture'){
        const pic=child(node,'pic')!;
        if(origin&&changes.replace){
          const target=imagePart(item.picture.src);
          const blip=descendants(pic,'blip')[0];
          if(!blip)invalid('원본 그림을 확인하지 못했습니다.');
          blip.setAttributeNS(REL,'r:embed',link(links,path,'image',target));
          blip.removeAttributeNS(REL,'link');
          // The SVG extension otherwise overrides the new raster in Excel.
          for(const svg of descendants(blip,'svgBlip')){
            const old=svg.getAttributeNS(REL,'embed');if(old)obsolete.add(old);
            svg.parentElement?.remove();
          }
          if(origin.relation)obsolete.add(origin.relation);
        }
        if(!origin||changes.position||changes.picture||changes.replace){
          editPicture(pic,item.picture,box,!origin||!!changes.position,!origin||!!changes.picture||!!changes.replace);
          drawingChanged=true;
        }
      }else if(origin?.part&&(changes.title||changes.xTitle||changes.yTitle||changes.plot||changes.source||changes.legend||changes.colors||changes.labels)){
        if((references.get(origin.part)??0)>1){
          const chart=descendants(node,'chart')[0],part=await chartPart(item,origin.part);
          if(!chart)invalid('원본 차트의 연결을 확인하지 못했습니다.');
          chart.setAttributeNS(REL,'r:id',link(links,path,'chart',part));
          if(origin.relation)obsolete.add(origin.relation);
          drawingChanged=true;
        }else {
          const chart=await readPart(zip,origin.part);
          patchChart(chart,projectedChart(item.chart,edits),changes,sources);
          zip.file(origin.part,serialize(chart));
        }
      }
    }
    if(local.some(item=>item.changes?.order)){
      // Leave unhandled shapes at their own z positions.
      const movable=new Set(ordered),slots=Array.from(root.children).filter(e=>movable.has(e)).map(n=>{
        const slot=doc.createComment('slot');n.replaceWith(slot);return slot;
      });
      slots.forEach((slot,i)=>slot.replaceWith(ordered[i]));drawingChanged=true;
    }
    if(drawingChanged){zip.file(path,serialize(doc));changed=true;}
    if(obsolete.size){
      const used=new Set(descendants(root,'*').flatMap(el=>Array.from(el.attributes).filter(a=>a.namespaceURI===REL).map(a=>a.value)));
      for(const r of children(links,'Relationship')){
        const id=r.getAttribute('Id')??'';
        if(!obsolete.has(id)||used.has(id))continue;
        const target=r.getAttribute('Target');
        if(target&&r.getAttribute('TargetMode')!=='External')orphans.add(relativePart(path,target));
        r.remove();
      }
    }
    if(initialLinks!==serialize(rels))zip.file(relPath(path),serialize(rels));
  }
  await cleanOrphans(zip,types,orphans);
  if(serialize(content)!==initialTypes)zip.file('[Content_Types].xml',serialize(content));
  return changed;
}
async function importRelations(zip:JSZip,sheet:string){
  const rels=await relations(zip,sheet);
  const found=children(rels.documentElement,'Relationship').find(r=>r.getAttribute('Type')===REL+'/drawing'&&r.getAttribute('TargetMode')!=='External');
  if(found)return relativePart(sheet,found.getAttribute('Target')!);
}

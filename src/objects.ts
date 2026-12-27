import { Node, type JSONContent } from '@tiptap/core';
import { label as uiLabel } from './ui-language';
import { renderDocumentField } from './document-fields';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MN = 'http://www.w3.org/1998/Math/MathML';
const SN = 'http://www.w3.org/2000/svg';
const esc = (v: string) => v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const children = (el: Element, name?: string) => Array.from(el.children).filter(e=>!name||e.localName===name);
const all = (el: Element | Document, name: string) => Array.from(el.getElementsByTagNameNS('*',name));
export function objectDocument(value: unknown): XMLDocument | null {
  if(typeof value!=='string'||value.length>4*1024*1024||/<!DOCTYPE|<!ENTITY/i.test(value))return null;
  const doc = new DOMParser().parseFromString(value,'application/xml');
  return all(doc,'parsererror').length?null:doc;
}
const mathElement = (name: string, nodes: globalThis.Node[] = []) => {
  const el = document.createElementNS(MN,name); el.append(...nodes); return el;
};
function renderMath(el: Element): globalThis.Node {
  const parts = () => children(el).filter(c=>!c.localName.endsWith('Pr')).map(renderMath);
  const part = (name: string) => mathElement('mrow',children(el,name).flatMap(c=>children(c).map(renderMath)));
  if(el.localName==='t'){const token=mathElement('mtext');token.textContent=el.textContent;return token;}
  if(el.localName==='f')return mathElement('mfrac',[part('num'),part('den')]);
  if(el.localName==='sSup')return mathElement('msup',[part('e'),part('sup')]);
  if(el.localName==='sSub')return mathElement('msub',[part('e'),part('sub')]);
  if(el.localName==='sSubSup')return mathElement('msubsup',[part('e'),part('sub'),part('sup')]);
  if(el.localName==='rad')return all(children(el,'deg')[0]??el,'t').length&&children(el,'deg').length?mathElement('mroot',[part('e'),part('deg')]):mathElement('msqrt',[part('e')]);
  if(el.localName==='m')return mathElement('mtable',children(el,'mr').map(row=>mathElement('mtr',children(row,'e').map(cell=>mathElement('mtd',children(cell).map(renderMath))))));
  if(el.localName==='d')return mathElement('mrow',[Object.assign(mathElement('mo'),{textContent:'('}),...children(el,'e').map(renderMath),Object.assign(mathElement('mo'),{textContent:')'})]);
  return mathElement('mrow',parts());
}
function renderShape(doc: XMLDocument): HTMLElement | SVGSVGElement | null {
  const preset = all(doc,'prstGeom')[0]?.getAttribute('prst');
  const vShape = all(doc,'shape')[0]??all(doc,'rect')[0]??all(doc,'oval')[0];
  if(!preset&&!vShape)return null;
  const extent = all(doc,'extent')[0]??all(doc,'ext')[0];
  const width = Math.min(700,Math.max(24,Number(extent?.getAttribute('cx')||1905000)/9525));
  const height = Math.min(700,Math.max(24,Number(extent?.getAttribute('cy')||952500)/9525));
  const svg = document.createElementNS(SN,'svg');
  svg.setAttribute('width',String(width));svg.setAttribute('height',String(height));svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  const shape = document.createElementNS(SN,preset==='ellipse'||vShape?.localName==='oval'?'ellipse':'rect');
  if(shape.localName==='rect'){shape.setAttribute('x','1');shape.setAttribute('y','1');shape.setAttribute('width',String(width-2));shape.setAttribute('height',String(height-2));}
  else {shape.setAttribute('cx',String(width/2));shape.setAttribute('cy',String(height/2));shape.setAttribute('rx',String(width/2-1));shape.setAttribute('ry',String(height/2-1));}
  const fill=all(doc,'solidFill')[0];const color=fill?all(fill,'srgbClr')[0]?.getAttribute('val'):null;
  shape.setAttribute('fill',color&&/^[\da-f]{6}$/i.test(color)?`#${color}`:'#e8edf5');shape.setAttribute('stroke','#385d8a');svg.append(shape);
  const label = document.createElementNS(SN,'text');label.setAttribute('x',String(width/2));label.setAttribute('y',String(height/2));label.setAttribute('text-anchor','middle');label.setAttribute('dominant-baseline','middle');label.setAttribute('font-size','14');label.setAttribute('font-family','sans-serif');label.setAttribute('fill','#000');label.textContent=all(all(doc,'txbxContent')[0]??doc,'t').map(t=>t.textContent).join('');svg.append(label);
  return svg;
}
// Previews can also come from a recovered session. Rebuild only the drawing
// primitives used by chartSvg. Do not mount arbitrary markup, links or CSS.
// A native SVG stays sharp at high zoom and survives the print sanitizer.
const chartElements=new Set(['svg','g','rect','circle','path','text','title']);
const chartAttributes=new Set('viewBox preserveAspectRatio x y width height cx cy r d transform fill fill-opacity stroke stroke-width stroke-linejoin text-anchor font-size font-weight'.split(' '));
function chartPreview(source:unknown,doc:XMLDocument):SVGElement|null{
  if(typeof source!=='string'||source.length>2*1024*1024||!source.startsWith('<svg ')||/<!|<\?/i.test(source))return null;
  const root=new DOMParser().parseFromString(source,'image/svg+xml').documentElement;
  if(root.namespaceURI!==SN||root.localName!=='svg')return null;
  function copy(el:Element,depth:number):SVGElement|null{
    if(depth>8||el.namespaceURI!==SN||!chartElements.has(el.localName))return null;
    const node=document.createElementNS(SN,el.localName);
    for(const {name,value} of Array.from(el.attributes)){
      if(!chartAttributes.has(name))continue;
      if(name==='fill'||name==='stroke'){
        if(!/^(?:#[\da-f]{3,8}|none|white|black)$/i.test(value))continue;
      }else if(!/^[a-zA-Z0-9.,#%+() \-]+$/.test(value)||/url\s*\(/i.test(value))continue;
      node.setAttribute(name,value);
    }
    if(el.getAttribute('style')==='paint-order:stroke fill')node.setAttribute('paint-order','stroke fill');
    for(const c of Array.from(el.childNodes)){
      if(c.nodeType===3){node.append(c.textContent??'');continue;}
      const child=c.nodeType===1?copy(c as Element,depth+1):null;
      if(!child)return null;
      node.append(child);
    }
    return node;
  }
  const svg=copy(root,0);
  if(!svg)return null;
  const extent=all(doc,'extent')[0];
  const dim=(key:string,otherwise:number)=>String(Math.max(1,Math.min(3000,Math.round(Number(extent?.getAttribute(key))/9525)||otherwise)));
  svg.setAttribute('width',dim('cx',480));svg.setAttribute('height',dim('cy',260));
  svg.setAttribute('font-family','Arial,Apple SD Gothic Neo,sans-serif');
  svg.setAttribute('role','img');
  svg.setAttribute('aria-label',all(doc,'docPr')[0]?.getAttribute('descr')||uiLabel('차트'));
  return svg;
}
function objectDOM(attrs: Record<string,unknown>, block: boolean): HTMLElement {
  const dom=document.createElement(block?'div':'span');dom.className='ooxml-object';dom.contentEditable='false';dom.dataset.objectKind=String(attrs.kind||'object');
  if(['bookmarkStart','bookmarkEnd','permStart','permEnd'].includes(String(attrs.kind))){
    // These boundaries are preserved in the model for round-trip export.
    // They are not document text and must not alter line wrapping or print.
    dom.hidden=true;dom.style.display='none';dom.setAttribute('aria-hidden','true');
    return dom;
  }
  dom.title=uiLabel('두 번 클릭하여 개체 편집');
  if(attrs.kind==='field'){renderDocumentField(dom,attrs.xml,String(attrs.preview??attrs.label??'필드'));return dom;}
  const doc=objectDocument(attrs.xml);
  if(doc&&attrs.kind==='chart'){
    const chart=chartPreview(attrs.preview,doc);
    if(chart){dom.append(chart);return dom;}
  }
  if(doc&&(doc.documentElement.namespaceURI===M||all(doc,'oMath').length)){
    const math=mathElement('math',[renderMath(doc.documentElement)]);dom.append(math);
  }else if(doc){const shape=renderShape(doc);if(shape)dom.append(shape);else dom.textContent=uiLabel(String(attrs.label||'원본 개체'));}
  else dom.textContent=uiLabel(String(attrs.label||'원본 개체'));
  return dom;
}
const opaque = (name: string, block: boolean) => Node.create({
  name, group:block?'block':'inline',inline:!block,atom:true,selectable:true,draggable:true,
  addAttributes(){return Object.fromEntries(['xml','label','kind','preview'].map(k=>[k,{default:null,rendered:false}]));},
  parseHTML:()=>[],
  renderHTML:({node})=>objectDOM(node.attrs,block),
  addNodeView(){return ({node,getPos,editor})=>{const dom=objectDOM(node.attrs,block);dom.ondblclick=()=>{const pos=getPos();if(typeof pos==='number'){editor.commands.setNodeSelection(pos);document.dispatchEvent(new CustomEvent('edit-document-object',{detail:{editor,pos}}));}};return {dom};};},
});
export const DocumentImage = Node.create({
  name:'image',group:'inline',inline:true,atom:true,draggable:true,
  addAttributes(){return {src:{default:null},alt:{default:''},width:{default:240},height:{default:160},rawXml:{default:null,rendered:false},originalSrc:{default:null,rendered:false},wrap:{default:'inline'},originalWrap:{default:null,rendered:false}};},
  parseHTML(){return [{tag:'img[src^="data:image/png;base64,"]'},{tag:'img[src^="data:image/jpeg;base64,"]'}];},
  renderHTML({node}){const a=node.attrs,w=Math.max(1,Number(a.width)||240),h=Math.max(1,Number(a.height)||160);return ['img',{src:/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(a.src??'')?a.src:'',alt:a.alt,width:w,height:h,'data-document-image':'','data-wrap':a.wrap||'inline','style':`width:${w}px;max-width:100%;height:auto;aspect-ratio:${w} / ${h}`}];},
  addNodeView(){return ({node,getPos,editor})=>{const dom=document.createElement('img');const a=node.attrs;dom.src=/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(a.src??'')?a.src:'';dom.alt=a.alt;dom.width=Math.max(1,Number(a.width)||240);dom.height=Math.max(1,Number(a.height)||160);dom.className='document-image';dom.dataset.wrap=a.wrap||'inline';dom.style.width=`${dom.width}px`;dom.style.aspectRatio=`${dom.width} / ${dom.height}`;dom.ondblclick=()=>{const pos=getPos();if(typeof pos==='number'){editor.commands.setNodeSelection(pos);document.dispatchEvent(new CustomEvent('edit-document-object',{detail:{editor,pos}}));}};return {dom};};},
});
export const SectionBreak = Node.create({
  name:'sectionBreak',group:'block',atom:true,
  addAttributes(){return {xml:{default:null,rendered:false},page:{default:null,rendered:false}};},
  parseHTML:()=>[],renderHTML:()=>['div',{'class':'section-break',contenteditable:'false'},'구역 나누기'],
  addNodeView(){return ({getPos,editor})=>{const dom=document.createElement('div');dom.className='section-break';dom.textContent='구역 나누기 · 두 번 클릭하여 구역 설정';dom.ondblclick=()=>{const pos=getPos();if(typeof pos==='number'){editor.commands.setNodeSelection(pos);document.dispatchEvent(new CustomEvent('edit-document-object',{detail:{editor,pos}}));}};return {dom};};},
});
export const ObjectExtensions=[DocumentImage,opaque('ooxmlInline',false),opaque('ooxmlBlock',true),SectionBreak];
export function createEquation(kind: 'text'|'fraction'|'superscript'|'sqrt',first: string,second = ''): JSONContent {
  const run=(text:string)=>`<m:r><m:t>${esc(text)}</m:t></m:r>`;
  const expression=kind==='fraction'?`<m:f><m:num>${run(first)}</m:num><m:den>${run(second)}</m:den></m:f>`:kind==='superscript'?`<m:sSup><m:e>${run(first)}</m:e><m:sup>${run(second)}</m:sup></m:sSup>`:kind==='sqrt'?`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run(first)}</m:e></m:rad>`:run(first);
  return {type:'ooxmlInline',attrs:{kind:'math',label:'수식',xml:`<m:oMath xmlns:m="${M}" xmlns:w="${W}">${expression}</m:oMath>`}};
}
export function createShape(kind: 'rect'|'ellipse',label: string,width: number,height: number,fill: string): JSONContent {
  const cx=Math.round(width*9525),cy=Math.round(height*9525);const id=Math.floor(Math.random()*100000000)+1000;
  return {type:'ooxmlInline',attrs:{kind:'shape',label:'도형',xml:`<w:r xmlns:w="${W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="도형 ${id}"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="${kind}"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${/^#[\da-f]{6}$/i.test(fill)?fill.slice(1):'e8edf5'}"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>${esc(label)}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`}};
}

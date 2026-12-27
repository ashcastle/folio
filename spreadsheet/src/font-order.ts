import {NS} from './xlsx-parts';

// CT_Font and CT_RPrElt use the same sequence. A run spells "name" as "rFont".
// ExcelJS serializes its property map in insertion order, which can put the
// size after the scheme and cause a repair warning in strict consumers.
const sequence='b i strike condense extend outline shadow u vertAlign sz color name family charset scheme'.split(' ');
function rank(key:string){
  return sequence.indexOf(key==='rFont'?'name':key);
}

// Use only on ExcelJS output. It emits compact, empty font properties and
// escapes '<' in cell text. Leave any unrecognized fragment untouched. This
// avoids parsing the entire shared string table or normalizing CR/CRLF.
export function orderGeneratedFonts(xml:string):string{
  return xml.replace(/<(font|rPr)>([^]*?)<\/\1>/g,(source:string,tag:string,body:string)=>{
    const fields=Array.from(body.matchAll(/<([a-zA-Z]+)(?:\s+[^<>]*)?\/>/g),m=>({text:m[0],index:rank(m[1])}));
    if(fields.length<2||fields.some(f=>f.index<0)||fields.reduce((n,f)=>n+f.text.length,0)!==body.length)return source;
    if(!fields.some((f,i)=>i>0&&fields[i-1].index>f.index))return source;
    return '<'+tag+'>'+fields.sort((a,b)=>a.index-b.index).map(f=>f.text).join('')+'</'+tag+'>';
  });
}

// The preservation writer only calls this on a new, edited font. Keep the
// source styles, indexes, extension children, prefixes and attributes intact.
export function orderEditedFont(font:Element){
  const properties=Array.from(font.children).filter(node=>node.namespaceURI===NS&&rank(node.localName)>=0);
  const sorted=[...properties].sort((a,b)=>rank(a.localName)-rank(b.localName));
  if(properties.every((node,i)=>sorted[i]===node))return;
  const slots=properties.map(node=>{
    const slot=font.ownerDocument.createTextNode('');
    font.replaceChild(slot,node);
    return slot;
  });
  slots.forEach((slot,i)=>font.replaceChild(sorted[i],slot));
}

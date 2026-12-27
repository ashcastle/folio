// Check with a local copy of edwardkim/rhwp samples/issue10678.
// Text and layout are checked directly. No fonts or reference PDFs are needed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {initSync,HwpDocument} from '../vendor/rhwp/core/rhwp.js';
const samples=process.argv[2];
if(!samples)throw Error('Pass the directory of the upstream issue10678 HWPX samples.');
initSync({module:readFileSync(new URL('../vendor/rhwp/core/rhwp_bg.wasm',import.meta.url))});
const examples={
  'leading-space-box':[['X'],[' X'],[' o'],[' i'],[' y']],
  'grouped-leading-space-box':[['X'],[' X'],[' o']],
  'textbox-single-line-boundaries':[[' X'],[' X'],[' X'],[' X',1166],[' X',2005],[' X',2006],[' X',2007],[' y'],[' XYZ',3566]]
};
function* boxes(node){
  for(const child of node.children||[]){
    if(child.type==='TextBox')yield [node,child];
    yield* boxes(child);
  }
}
function close(actual,expected,context){
  assert(Math.abs(actual-expected)<0.11,context+' expected '+expected+' got '+actual);
}
for(const [name,expected] of Object.entries(examples)){
  const doc=new HwpDocument(readFileSync(join(samples,name+'.hwpx')));
  try{
    const found=Array.from(boxes(JSON.parse(doc.getPageRenderTree(0))));
    assert.equal(found.length,expected.length,name);
    found.forEach(([shape,box],i)=>{
      const [text,width=1356]=expected[i],context=name+' #'+(i+1);
      const lines=box.children.filter(n=>n.type==='TextLine');
      assert.equal(lines.length,1,context);
      const [line]=lines;
      assert.equal(line.children.filter(n=>n.type==='TextRun').map(n=>n.text).join(''),text,context);
      close(shape.bbox.w,width/75,context+' width');
      close(shape.bbox.h,1356/75,context+' height');
      close(box.bbox.w,Math.max(width-566,1440)/75,context+' text width');
      assert(line.bbox.y>=shape.bbox.y-0.1&&line.bbox.y+line.bbox.h<=shape.bbox.y+shape.bbox.h+0.11,context+' clipped');
    });
    console.log(name,found.length,'OK');
  }finally{doc.free();}
}

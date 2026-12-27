// Verify the painted text, independently of the language reported by the engine.
// Use two fresh --language-paint sessions of the same size, started in opposite languages.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import upng from '@pdf-lib/upng';
const png=upng.default??upng;

// Fixed UI in fresh blank fixtures. Never compare user names, project contents,
// selected rows, page/slide text, filenames, tab titles, menus, or sheet names.
// The Deck note and Film bin labels require the unchanged empty test fixture.
const boxes = {
  word: { paste:[17,91,60,18], replace:[965,78,70,18] },
  deck: { cut:[111,57,67,18], format:[112,101,57,18], newSlide:[27,272,75,19], notes:[251,669,157,22] },
  grid: { wrap:[531,57,96,21], merge:[538,85,126,19], insert:[1065,59,65,18] },
  fig:  { variables:[7,233,48,17], panels:[970,114,111,17], profile:[969,234,94,20] },
  film: { sources:[13,95,154,17], properties:[875,95,183,17], search:[34,488,62,17], bin:[8,518,129,20], timeline:[406,433,154,17] },
};

// The runner uses NSBitmapImageRep's non-interlaced, truecolor PNG output.
function pixels(path){
  const data=readFileSync(path);
  const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
  const dpr=width/1200;
  assert.ok([1,2,3].includes(dpr)&&height===760*dpr,'Use the 1200 x 760 WebKit fixture');
  const input=png.decode(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
  const rgba=new Uint8Array(png.toRGBA8(input)[0]);
  assert.equal(width*height*4,rgba.length,'PNG dimensions');
  // Average backing pixels, never the bounding boxes of the labels.
  const luminance=new Float32Array(1200*760);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const offset=(y*width+x)*4;
    const index=Math.floor(y/dpr)*1200+Math.floor(x/dpr);
    luminance[index]+=(rgba[offset]+2*rgba[offset+1]+rgba[offset+2])/(4*dpr*dpr);
  }
  return {at:(x,y)=>luminance[y*1200+x]};
}

// Match independently rendered text against each language. A score of 1 means the
// luminance pattern agrees exactly after translation. Ignore flat or low-contrast
// regions and require a clear separation from the opposite language.
function matchTemplate(name,rect,control) {
  const [x,y,w,h]=rect,n=w*h;
  const ref=new Float32Array(n);
  let sum=0,energy=0;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const v=control.at(x+i,y+j);
    ref[j*w+i]=v;sum+=v;energy+=v*v;
  }
  const variance=energy-sum*sum/n;
  assert.ok(variance/n>8**2,name+' reference has too little detail');
  for(let i=0;i<n;i++)ref[i]-=sum/n;
  // Deck's Format label shares a column with Cut. Its origin can move 14px.
  // The first thumbnail's height determines the New Slide button's y position.
  const dxMax=name==='format'?16:2,dyMax=name==='newSlide'?12:5;
  return frame=>{
    let best=0;
    for(let dy=-dyMax;dy<=dyMax;dy++)for(let dx=-dxMax;dx<=dxMax;dx++){
      let s=0,sq=0,dot=0;
      for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const v=frame.at(x+i+dx,y+j+dy);
        s+=v;sq+=v*v;dot+=v*ref[j*w+i];
      }
      const q=sq-s*s/n;
      if(q>=variance*.4&&q<=variance*2.5)best=Math.max(best,dot/Math.sqrt(q*variance));
      if(best>=.99999)return 1;
    }
    return best;
  };
}
function reference(regions,ko,en) {
  return Object.entries(regions).map(([name,rect])=>{
    const kr=matchTemplate(name,rect,ko),us=matchTemplate(name,rect,en);
    assert.ok(kr(en)<.75&&us(ko)<.75,name+' does not distinguish the controls');
    return (frame)=>{
      const k=kr(frame),e=us(frame), score=Math.max(k,e);
      const lang=score>=.90&&Math.abs(k-e)>.25?(k>e?'ko':'en'):'?';
      return {name,lang,score:Math.round(100*score)};
    };
  });
}

const [id,korean,english,...other]=process.argv.slice(2);
assert.ok(Object.hasOwn(boxes,id)&&korean&&english&&!other.length,
  'Usage: node scripts/check-studio-language.mjs <word|deck|grid|fig|film> <Korean-start directory> <English-start directory>');
const shot=(dir,label)=>pixels(join(dir,id+'-'+label+'.png'));
const readLabels=reference(boxes[id],shot(korean,'cold-ko'),shot(english,'cold-en'));
let samples=0,failed=0;
function check(dir,phase,lang){
  const frame=shot(dir,phase);
  const wrong=readLabels.map(read=>read(frame)).filter(region=>region.lang!==lang);
  samples++;
  if(wrong.length){
    failed++;
    console.error(id,dir,phase,'expected',lang,wrong);
  }
}
for(const [dir,start] of [[korean,'ko'],[english,'en']]){
  for(const lang of ['ko','en']){
    for(const phase of ['early','language','settled','move','resize'])check(dir,phase+'-'+lang,lang);
  }
  check(dir,'mixed',start);
}
console.log(id,samples-failed,'of',samples,'screens matched in',readLabels.length,'regions each');
if(failed)process.exitCode=1;

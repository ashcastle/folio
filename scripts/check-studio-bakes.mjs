// Compare the output of --paint-bake in a fresh Folio test project with the
// synchronous command in the same build. The fixture has two texture sets.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {unzipSync} from 'fflate';

const [sizeArg,referenceDir,editorDir,...cancellations]=process.argv.slice(2);
assert.ok(['64','256'].includes(sizeArg)&&referenceDir&&editorDir,
  'Usage: node scripts/check-studio-bakes.mjs <64|256> <reference directory> <interactive directory> [canceled directories…]');
const size=Number(sizeArg);
const maps={normal:3,worldNormal:3,id:3,ambientOcclusion:1,curvature:1,position:3,thickness:1};
const expected=new Map([0,1].flatMap(set=>Object.entries(maps).map(([map,n])=>['baked/'+set+'_'+map+'.bin',n])));
function read(folder,index,complete){
  const path=join(folder,'texture-'+index+'.tcraft'),seen=new Set();
  const files=unzipSync(readFileSync(path),{filter({name,originalSize}){
    if(!/^baked\/.*\.bin$/.test(name))return false;
    assert.ok(expected.has(name)&&!seen.has(name),path+' unexpected map '+name);
    seen.add(name);
    assert.equal(originalSize,24+size*size*4*expected.get(name),path+' wrong length '+name);
    return true;
  }});
  if(complete)assert.equal(seen.size,expected.size,path+' incomplete bake');
  else assert.ok(seen.size<expected.size,path+' canceled after completion');
  for(const [key,data] of Object.entries(files)){
    const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
    assert.equal(bytes.toString('ascii',0,4),'TCTX',key);
    assert.deepEqual([4,8,12,16].map(p=>bytes.readUInt32LE(p)),[1,size,size,expected.get(key)],key);
  }
  return files;
}
const control=read(referenceDir,0,true);
for(const [kind,dir,index] of [['saved',editorDir,0],['reopened',editorDir,1],...cancellations.map(d=>['canceled',d,0])]){
  const actual=read(dir,index,kind!=='canceled');
  let total=0;
  for(const [key,bytes] of Object.entries(actual)){
    assert.equal(Buffer.compare(control[key],bytes),0,kind+' changed '+key);
    total+=bytes.length;
  }
  console.log(size,kind,Object.keys(actual).length,'maps',total,'bytes match');
}

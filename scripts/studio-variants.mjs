// The published beta archive remains usable offline. Both generations have
// identical JS bindings. Pin the whole pack set from one manifest.
// A file size is just a quick hint. All accepted bytes are checked against the
// pinned SHA-256 values before they can be packaged or executed.
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {digest,expected,root} from './studio-pins.mjs';

const previous=join(root,'engines/studio/compatibility');
const betaDigest='467edfd6e5f4318a033fb693170a1702af5dadd03cc0c6920394380193573277';
const currentManifest=async()=>JSON.parse(await readFile(join(root,'vendor/studio.json'),'utf8'));
export async function installedStudio(folder=join(root,'vendor/studio')) {
  const current=await currentManifest();
  // Keep the selector aligned with compatibility/build.rs and studio_archive.py.
  const file=join(folder,'solid.ofw');
  const info=await stat(file).catch(error=>{
    if(error.code!=='ENOENT')throw error;
  });
  if(info?.size!==70_115_351)return {manifest:current,beta:false};
  const archive=await readFile(join(previous,'beta-1.json'));
  if(digest(archive)!==betaDigest)throw Error('Unexpected beta engine manifest');
  const legacy=JSON.parse(archive.toString());
  const key='vendor/studio/solid.ofw';
  if(legacy.files[key]===current.files[key])return {manifest:current,beta:false};
  if(digest(await readFile(file))!==legacy.files[key])throw Error('Unexpected engine digest: solid');
  return {manifest:legacy,beta:true};
}

// A partial update keeps every unselected pack. Check those against the
// target manifest before compiling or overwriting anything in a beta install.
export async function checkStudioBuild(tools,{folder,files}={}) {
  const keep=expected.filter(id=>!tools.includes(id));
  if(!keep.length)return;
  const {manifest,beta}=await installedStudio(folder);
  if(!beta&&!files)return;
  files??=(await currentManifest()).files;
  const missing=keep.filter(id=>{
    const key='vendor/studio/'+id+'.ofw';
    return manifest.files[key]!==files[key];
  });
  if(missing.length)throw Error('To upgrade Studio, also build '+missing.join(' ')+
    ' or use --compile to test without replacing installed packs.');
}

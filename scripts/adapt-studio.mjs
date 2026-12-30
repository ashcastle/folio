// Repackage Folio's source-built engines. See engines/studio/README.md.
// Build products are inputs, never unzipped or loaded at runtime from the network.
import {pins,expected,digest,engineStamp,extraFiles,checkStudioBindings} from './studio-pins.mjs';
import {readFile,writeFile,rename,stat,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {packStudio} from './studio-pack.mjs';
import {checkStudioBuild} from './studio-variants.mjs';
import {checkModule} from './module-privacy.mjs';
import {build} from 'esbuild';

const root=resolve(import.meta.dirname,'..'),dir=process.argv[2];
if(!dir)throw Error('Supply the wasm-bindgen output directory for the source-built engines.');
const manifest=resolve(root,'vendor/studio.json'),meta=JSON.parse(await readFile(manifest,'utf8'));
const tools=process.argv.length===3?expected:process.argv.slice(3);
await checkStudioBuild(tools,{files:meta.files});
const files=new Map();
const flags=Object.fromEntries(expected.map(id=>[id,pins[id].abi]));
const base='public/studio/';
const adapted=meta.adapted??{};
for(const id of tools){
  if(!expected.includes(id))throw Error('Unknown engine: '+id);
  const folder=resolve(dir,id);
  const names=await readdir(folder);
  const glueFiles=names.filter(n=>/craft[-_]web\.js$/.test(n));
  const modules=names.filter(n=>/craft[-_]web_bg\.wasm$/.test(n));
  const [js]=glueFiles,[wasm]=modules;
  if(glueFiles.length!==1||modules.length!==1||js.slice(0,-3)+'_bg.wasm'!==wasm){
    throw Error('Missing, ambiguous or mismatched wasm-bindgen pair for '+id);
  }
  const raw=await readFile(join(folder,js),'utf8');
  checkStudioBindings(id,raw);
  const source='https://github.com/'+pins[id].repo+'/tree/'+pins[id].revision;
  // Keep generated bindings byte-identical inside and outside a TypeScript project.
  const result=await build({tsconfigRaw:{},entryPoints:[join(folder,js)],write:false,bundle:true,format:'iife',globalName:'OfficerEngine',
    target:'es2022',minify:true,legalComments:'inline',logOverride:{'duplicate-object-key':'silent'},define:{'import.meta.url':'location.href'},
    banner:{js:'/* '+source+' · MIT · adapted for Folio. See NOTICE.txt */'}});
  const glue=result.outputFiles[0].text;
  if(id==='effect'){
    const worker=await readFile(join(root,base+'effect-worker.js'),'utf8');
    const marker='const ec=OfficerEngine, init=ec.default;';
    const i=worker.indexOf(marker);
    if(i<0||i!==worker.lastIndexOf(marker))throw Error('Unknown worker entry');
    const original=await readFile(join(root,base+'effect.js'),'utf8');
    if(!worker.startsWith(original))throw Error('Effect worker does not match the installed glue');
    const start='      ec.workerInit();';
    const init='      if(m.officerFont)ec.officerLoadFont(new Uint8Array(m.officerFont));';
    const source=worker.slice(original.length);
    if(!source.includes(start))throw Error('Unknown worker boot');
    files.set(base+'effect-worker.js',glue+(source.includes(init)?source:source.replace(start,init+'\n'+start)));
  }
  // The pinned optimizer emits a stripped .wasm; .small is an optional build artifact.
  const path=join(folder,wasm);
  const optimized=await stat(path+'.small').catch(()=>null);
  if(optimized && optimized.mtimeMs < (await stat(path)).mtimeMs)throw Error('Stale optimized binary: '+id);
  const bytes=await readFile(optimized?path+'.small':path);
  if(!names.includes('officer-build.json'))throw Error('Missing build provenance for '+id);
  {
    const stamp=JSON.parse(await readFile(join(folder,'officer-build.json'),'utf8'));
    if(stamp.id!==id||stamp.bindgen!==pins[id].bindgen||stamp.inputs!==await engineStamp(id)||
      stamp.glue!==digest(raw)||stamp.wasm!==digest(bytes))throw Error('Changed build inputs for '+id);
  }
  const exports=WebAssembly.Module.exports(new WebAssembly.Module(bytes));
  if(!exports.some(e=>e.kind==='function'&&e.name==='officerSetLanguage')){
    throw Error('Missing live language support in '+id);
  }
  checkModule(id,bytes);
  const compressed=await packStudio(bytes);
  files.set('vendor/studio/'+id+'.ofw',compressed);
  files.set(base+id+'.js',glue);
  adapted[id]={version:pins[id].version,revision:pins[id].revision,inputs:await engineStamp(id),abi:flags[id],wasm:digest(bytes),bytes:bytes.length};
  console.log(id,bytes.length,'→',compressed.length);
}
const intro='Folio in-process editing extensions';
const noticePath=base+'NOTICE.txt';
const original=(await readFile(join(root,noticePath),'utf8')).split(/\n\n(?:Officer|Folio) in-process editing extensions/)[0]
  .replace(/^(?:Officer|Folio) 창작 도구.*\n\nCopyright[^\n]+\n[^\n]+/,
    'Folio 창작 도구 · 원본 출처와 라이선스\n\nCopyright (c) 2026 ArtCraft Team, SolidCraft contributors and the respective projects’ contributors.\n'+
    'Folio builds adapted engines from the pinned source revisions listed in the in-process editing extensions section. The original release references and notices below document earlier integration inputs. They are not the installed binary versions. Data files and artwork retain their respective terms. No affiliation or endorsement is implied.');
files.set(noticePath,original+'\n\n'+intro+'\n'+
  'The following Folio builds use pinned upstream sources and local patches: '+expected.filter(id=>adapted[id]).join(', ')+'.\n'+
  'Changes include shared project tabs and menus, direct drawing commands, in-memory project snapshots and exports, photo and texture menu and editing access, and optional local data transfer. The scripts and patches are in engines/studio. The original attributions apply.\n'+
  'Additional Rust runtime licenses and corresponding sources are listed in runtime-notices.txt.\n\n'+
  await readFile(resolve(root,'engines/studio/translations.txt'),'utf8')+'\n'+
  await readFile(resolve(root,'engines/studio/credits.txt'),'utf8')+'\n'+
  await readFile(resolve(root,'engines/studio/dependency-notices.txt'),'utf8'));
for(const [name,data] of files){
  meta.files[name]=digest(data);
  const path=join(root,name);
  await writeFile(path+'.officer-staged',data);await rename(path+'.officer-staged',path);
}
if(expected.every(id=>adapted[id]?.inputs)){
  for(const name of await extraFiles())meta.files[name]=digest(await readFile(join(root,name)));
}
meta.adapted=adapted;
await writeFile(manifest,JSON.stringify(meta,null,2)+'\n');

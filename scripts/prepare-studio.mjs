// Rebuild only when updating an engine. Regular builds verify the pinned local packs offline.
import {expected,pins,engineStamp,digest as hash,extraFiles,checkStudioBindings} from './studio-pins.mjs';
import {mkdir,readFile,writeFile,mkdtemp,rm,readdir,lstat} from 'node:fs/promises';
import {installedStudio} from './studio-variants.mjs';
import {verifyStudioSources} from './studio-sources.mjs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync,gunzipSync} from 'node:zlib';
import {unzipSync} from 'fflate';
import {unpackStudio} from './studio-pack.mjs';
import {build} from 'esbuild';

const app=resolve(import.meta.dirname,'..');
const engines={
  solid:['0.30.1','acaa73a5638206cf123c56b4c0a5113c83a8bf0149dee6a66b929b00fe444403'],
  photo:['0.24.6','70021a1f6c209a2aed6f408faa65baafe6c84981c2ad9200513ebeefaa9348d8'],
  cad:['0.22.1','822b417c3f4b176cdff55dbd35748d801ac70863cdfaf99ae61c6c3df490267c'],
  film:['0.21.1','76ac2218397c3a1452dd3b9c7f434be1040820e9d4eff0d6c25f272276200854'],
  texture:['0.7.4','a3e9927b5a2dd6300a9a847c2fddf391c42ce369cb29d1bd953a4c3f77eb7d58'],
  sound:['0.21.0','ab702786b24d2fcfde729825b606500f7ff602bd5c41552599e052a82eadd4e7'],
  effect:['0.26.0','90a61a506926a33ea283c4949bbb3eb0856373e91dae989dd5ce2b213e663c9a'],
};
const dest='public/studio/', packs='vendor/studio/';
if(process.argv[2]!=='--from'){
  const root=app;
  const args=process.argv.slice(2);
  if(args.some(arg=>!['--allow-missing','--full'].includes(arg)))throw Error('Unknown Studio check option');
  const folder=join(root,packs);
  if(!(await lstat(folder)).isDirectory())throw Error('Invalid Studio directory');
  const entries=await readdir(folder,{withFileTypes:true});
  for(const file of entries){
    if(!file.isFile()||!['.DS_Store','README.md',...expected.map(id=>id+'.ofw')].includes(file.name))
      throw Error('Unexpected Studio resource. Review vendor/studio before bundling.');
  }
  const present=entries.filter(f=>f.name.endsWith('.ofw')).length;
  const documentsOnly=present===0&&args.includes('--allow-missing');
  if(!documentsOnly&&present!==expected.length)
    throw Error('Expected all '+expected.length+' Studio packs. Run npm run studio:install -- /path/to/archive.zip');
  await verifyStudioSources();
  const {manifest:{sources,files,adapted},beta}=await installedStudio(folder);
  if(JSON.stringify(sources)!==JSON.stringify(engines))throw Error('Studio manifest and engine versions disagree');
  if(!adapted||Object.keys(adapted).length!==expected.length)throw Error('Incomplete source-built studio');
  for(const id of expected){
    if(!files[packs+id+'.ofw']||!files[dest+id+'.js'])throw Error('Missing engine '+id);
    const info=adapted[id],pin=pins[id];
    const stamps={solidPipelines:!beta,texturePipelines:!beta,effectPipelines:!beta,filmPipelines:!beta};
    if(info?.abi!==pin.abi||info.version!==pin.version||info.revision!==pin.revision||info.inputs!==await engineStamp(id,stamps))
      throw Error('Engine patch or version changed. Rebuild and repackage '+id);
    const glue=await readFile(join(root,dest+id+'.js'),'utf8');
    checkStudioBindings(id,glue);
    if(!documentsOnly&&args.includes('--full')){
      const bytes=await readFile(join(root,packs+id+'.ofw'));
      if(hash(bytes)!==files[packs+id+'.ofw'])throw Error('Unexpected pack digest: '+id);
      const data=unpackStudio(bytes);
      if(data.length!==info.bytes||hash(data)!==info.wasm||!WebAssembly.validate(data))throw Error('Invalid module '+id);
      const {checkModule}=await import('./module-privacy.mjs');
      checkModule(id,data);
    }
  }
  for(const name of [...await extraFiles(),...['film-audio.js','effect-audio.js','effect-worker.js','NOTICE.txt','Phosphor.ttf','studio_small_09_512.hdr','BIZUDPGothic-Regular.ttf'].map(f=>dest+f)]){
    if(!files[name])throw Error('Missing runtime file '+name);
  }
  if(!files[dest+'NOTICE.txt'])throw Error('Missing studio notices');
  for(const [path,digest] of Object.entries(files)){
    if(!/^(?:public\/studio\/(?:ko\/)?[\w.-]+|vendor\/studio\/[a-z]+\.ofw)$/.test(path))throw Error('Unexpected runtime path');
    if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid Studio checksum: '+path);
    if(path.startsWith(packs)){
      if(!expected.includes(path.slice(packs.length,-4)))throw Error('Unexpected Studio pack: '+path);
      if(documentsOnly||args.includes('--full'))continue;
    }
    if(hash(await readFile(join(root,path)))!==digest)throw Error('Studio verification failed: '+path);
  }
  console.log(documentsOnly?'Document-only build. Verified Studio pins and notices.':
    'Verified offline Studio engines and notices: '+expected.length);
  process.exit(0);
}

// Use a separate directory for the upstream comparison. A missing or
// invalid archive may fail late, after several large packs were written.
const input=process.argv[3];
if(!input||process.argv.length!==4)throw Error('Use --from with one folder of release archives');
const reference=await mkdtemp(join(tmpdir(),'folio-upstream-'));
console.error('Temporary comparison directory:',reference);
try{
  await writeReference(input,reference);
}catch(error){
  await rm(reference,{recursive:true,force:true});
  throw error;
}
console.log('Pristine upstream reference only:',reference);

// Keep all executable, data and linking sections. Only strip the optional debug name table.
function withoutNames(bytes){
  const parts=[bytes.subarray(0,8)];
  let i=8;
  function u32(){let n=0,shift=0,b;do{if(shift>28||i>=bytes.length)throw Error('Invalid Wasm section');b=bytes[i++];n+=(b&127)*2**shift;shift+=7;}while(b&128);return n;}
  while(i<bytes.length){
    const start=i,id=bytes[i++],length=u32(),end=i+length;
    if(end>bytes.length)throw Error('Truncated Wasm section');
    let name;
    if(id===0){const size=u32();name=bytes.toString('utf8',i,i+size);}
    if(name!=='name')parts.push(bytes.subarray(start,end));
    i=end;
  }
  return Buffer.concat(parts);
}

async function writeReference(input,root){
  const manifest=join(root,'vendor/studio.json');
  const out={}, notes=['Folio 창작 도구 · ArtCraft 구성 요소\n\nCopyright (c) 2026 ArtCraft Team, SolidCraft contributors and the respective projects’ contributors.\nThe following independent web engines are used under their MIT licenses. Folio replaces the web loaders, bundles the JS glue, removes optional symbol names and hosts the engines with its own file, keyboard and workspace controls. No affiliation or endorsement is implied. Upstream licenses, notices and asset attributions follow.'];
  async function emit(path,data){
    out[path]=hash(data);await writeFile(join(root,path),data);
  }
  await mkdir(join(root,dest),{recursive:true});await mkdir(join(root,packs),{recursive:true});
  for(const [id,[version,digest]] of Object.entries(engines)){
    const name=id+'craft',dir=name+'-web-'+version;
    const zip=await readFile(join(input,dir+'.zip'));
    if(hash(zip)!==digest)throw Error('Release checksum mismatch for '+name);
    const files=Object.fromEntries(Object.entries(unzipSync(zip)).filter(([p])=>p.startsWith(dir+'/')&&!p.endsWith('/')).map(([p,b])=>[p.slice(dir.length+1),Buffer.from(b)]));
    const keys=Object.keys(files).sort();
    const owner=id==='solid'?'tangency-labs':'storytold';
    const url='https://github.com/'+owner+'/'+name+'/releases/download/v'+version+'/'+dir+'.zip';
    notes.push(url+'\nSHA-256 '+digest);
    for(const item of ['LICENSE-MIT','LICENSE-APACHE','NOTICE'])if(!files[item])throw Error(name+' '+item);
    for(const item of keys.filter(k=>/LICENSE|NOTICE|OFL|ATTRIBUTION|ASSETS\.md/.test(k)))notes.push(name+' / '+item+'\n\n'+files[item].toString('utf8'));
    const work=await mkdtemp(join(tmpdir(),'folio-studio-'));
    try{
      for(const key of keys.filter(p=>p.endsWith('.js'))){
        if(!/^[\w./-]+$/.test(key)||key.includes('..')||key.startsWith('/'))throw Error(key);
        await mkdir(resolve(work,key,'..'),{recursive:true});await writeFile(join(work,key),files[key]);
      }
      const entry=id==='photo'?'app/photocraft-web.js':keys.find(k=>k.startsWith(name)&&k.endsWith('.js')&&!k.includes('worker'));
      // PhotoCraft's glue imports siblings of its bootstrap, not of its split payload.
      if(id==='photo')await writeFile(join(work,'photo.js'),files[entry]);
      const js=await build({entryPoints:[join(work,id==='photo'?'photo.js':entry)],bundle:true,write:false,format:'iife',globalName:'OfficerEngine',target:'es2022',minify:true,legalComments:'inline',logOverride:{'duplicate-object-key':'silent'},define:{'import.meta.url':'location.href'},banner:{js:'/* '+url+' • MIT • bundled by Officer. See NOTICE.txt */'}});
      await emit(dest+id+'.js',js.outputFiles[0].contents);
      if(id==='effect'){
        const worker=files['worker.js'].toString('utf8');
        const boot='import init, * as ec from "./effectcraft_web.js";';
        if(!worker.includes(boot))throw Error('Unknown EffectCraft worker');
        await emit(dest+'effect-worker.js',js.outputFiles[0].text+'\n'+worker.replace(boot,'const ec=OfficerEngine, init=ec.default;'));
      }
    }finally{await rm(work,{recursive:true,force:true});}
    let bytes=id==='photo'?Buffer.concat(files['app/parts.txt'].toString().trim().split(/\r?\n/).slice(1).map(n=>files['app/'+n])):files[keys.find(k=>k.endsWith('.wasm')&&!k.includes('worker'))];
    if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes);
    const wasm=withoutNames(bytes);
    if(!WebAssembly.validate(wasm))throw Error('Invalid engine '+id);
    const compressed=gzipSync(wasm,{level:9});
    await emit(packs+id+'.gz',compressed);
    for(const k of ['Phosphor.ttf','studio_small_09_512.hdr','fonts/BIZUDPGothic-Regular.ttf'])if(files[k])await emit(dest+k.split('/').pop(),files[k]);
    // Keep the upstream mixer available when cross-origin AudioWorklets are blocked.
    if(files['audio-worklet.js']){
      const source=files['audio-worklet.js'].toString('utf8').replaceAll('currentTime','context.currentTime');
      await emit(dest+id+'-audio.js', '/* Adapted for Folio from '+url+' • MIT • see NOTICE.txt */\n'+
        'window.installProcessor = function(context,AudioWorkletProcessor,registerProcessor){\n'+source+'\n};\n');
    }
    console.log(id,bytes.length,compressed.length);
  }
  await emit(dest+'NOTICE.txt',notes.join('\n\n====================\n\n'));
  await writeFile(manifest,JSON.stringify({sources:engines,files:out},null,2)+'\n');
}

import {installedStudio} from './studio-variants.mjs';
// Run from the project root on Apple Silicon. No user documents, credentials,
// production app data directory, network, or foreground window are used.
import {copyFile,mkdtemp,mkdir,readFile,writeFile,rm,symlink,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {gzipSync} from 'node:zlib';
import {digest,expected} from './studio-pins.mjs';
import {unpackStudio} from './studio-pack.mjs';

if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Use an Apple Silicon Mac');
const trials=Number(process.env.STUDIO_COMPARE||0);
const selected=process.env.STUDIO_TOOLS?.split(/\s+/).filter(Boolean)??expected;
if(!Number.isInteger(trials)||trials<0||trials>10||!selected.length||selected.some(id=>!expected.includes(id)))throw Error('Check STUDIO_TOOLS and STUDIO_COMPARE');
const source=resolve(process.env.STUDIO_ENGINE_DIR||'vendor/studio');
const {manifest}=await installedStudio(source);
const dir=await realpath(await mkdtemp(join(tmpdir(),'officer-native-')));
const native=join(dir,'src-tauri'),web=join(dir,'www'),src=join(native,'src');
const bundle=join(dir,'OfficerProbe.app/Contents'),bin=join(bundle,'MacOS/engine-probe');
const resources=join(bundle,'Resources'),reference=join(resources,'reference');
const target=resolve(process.env.CARGO_TARGET_DIR||join(dir,'target'));
const median=values=>{const a=values.toSorted((a,b)=>a-b);return (a[(a.length-1)>>1]+a[a.length>>1])/2;};
try {
  for(const path of [src,web,reference,join(bundle,'MacOS'),join(dir,'vendor')])await mkdir(path,{recursive:true});
  await symlink(resolve('engines'),join(dir,'engines'));
  // Match the app's relative Cargo patch and build-time pack detection.
  // Only the engines selected for this test are copied into the probe app.
  await symlink(resolve('vendor/native'),join(dir,'vendor/native'));
  await symlink(source,join(dir,'vendor/studio'));
  await mkdir(join(resources,'studio'));
  await writeFile(join(bundle,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.estimate.test.probe</string>
<key>CFBundleExecutable</key><string>engine-probe</string><key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/></dict></plist>`);
  await symlink(resolve('src-tauri/icons'),join(native,'icons'));
  for(const id of selected){
    const packed=await readFile(join(source,id+'.ofw'));
    const raw=unpackStudio(packed),key='vendor/studio/'+id+'.ofw';
    if(digest(raw)!==manifest.adapted[id].wasm||!WebAssembly.validate(raw))throw Error('Wasm mismatch '+id);
    if(process.env.STUDIO_ENGINE_DIR)manifest.files[key]=digest(packed);
    if(manifest.files[key]!==digest(packed))throw Error('Pack mismatch '+id);
    await writeFile(join(resources,'studio',id+'.ofw'),packed);
    if(trials)await writeFile(join(reference,id+'.gz'),gzipSync(raw,{level:9}));
  }
  await writeFile(join(dir,'vendor/studio.json'),JSON.stringify(manifest));
  for(const name of ['Cargo.lock','Cargo.toml']){
    const data=await readFile('src-tauri/'+name,'utf8');
    await writeFile(join(native,name),data.replace('name = "estimate-editor"','name = "officer-probe"')
      .replace(/\[lib\][\s\S]*?\[build-dependencies\]/,'[build-dependencies]'));
  }
  await copyFile('src-tauri/build.rs',join(native,'build.rs'));
  await copyFile('src-tauri/src/studio.rs',join(src,'studio.rs'));
  await copyFile('tests/native-studio/main.rs',join(src,'main.rs'));
  await copyFile('tests/native-studio/measure.js',join(web,'measure.js'));
  await writeFile(join(web,'index.html'),'<!doctype html><meta charset=utf-8><script src="./measure.js" defer></script>');
  const {app:{security:{csp}}}=JSON.parse(await readFile('src-tauri/tauri.conf.json','utf8'));
  await writeFile(join(native,'tauri.conf.json'),JSON.stringify({
    productName:'OfficerProbe',identifier:'com.estimate.test.probe',version:'0.0.1',
    build:{frontendDist:'../www'},app:{windows:[{visible:false,focus:false}],security:{csp}},
    bundle:{active:false,icon:['icons/32x32.png']}
  }));
  execFileSync('cargo',['build','--locked','--offline','--release','--features','tauri/custom-protocol'],
    {cwd:native,env:{...process.env,CARGO_TARGET_DIR:target},stdio:'inherit'});
  await copyFile(join(target,'release/officer-probe'),bin);
  const run=(id,legacy)=>{
    const raw=execFileSync(bin,[id,legacy?'legacy':'current'],{cwd:dir,encoding:'utf8',timeout:90000});
    const line=raw.split('\n').find(s=>s.startsWith('RESULT '));
    if(!line)throw Error('No result for '+id);
    const report=JSON.parse(line.slice(7));
    if(report.error||report.id!==id||report.legacy!==legacy||(!legacy&&report.bytes!==manifest.adapted[id].bytes))
      throw Error(JSON.stringify(report));
    console.log(report.id,legacy?'gzip':'native',report.ipc,report.compile,report.total,'ms',report.bytes,'bytes');
    return report;
  };
  for(const id of selected){
    if(!trials){run(id,false);continue;}
    const results=[[],[]];
    for(let i=-1;i<trials;i++){
      const pair=(i%2?[false,true]:[true,false]).map(legacy=>run(id,legacy));
      if(pair[0].exports!==pair[1].exports)throw Error('Exports differ '+id);
      if(i>=0)for(const result of pair)results[Number(result.legacy)].push(result.total);
    }
    console.log('SUMMARY',JSON.stringify({id,current:results[0],gzip:results[1],
      currentMedian:median(results[0]),gzipMedian:median(results[1])}));
  }
}finally{await rm(dir,{recursive:true,force:true});}

import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';

// Pin the complete tree including tests and the upstream MIT notice. The
// manifest records the original crates.io digest and the one backported file.
export function verifyNativeSources(root){
  const directory=resolve(root,'vendor/native');
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const manifest=readFileSync(resolve(directory,'glib.json'));
  if(digest(manifest)!=='50e7ca4e7071dcc0cf4de4691949f52732353df0cbaf2b8100f101a99bef844f')
    throw Error('Review glib source manifest changes');
  const {files}=JSON.parse(manifest);
  const pending=new Set(Object.keys(files));
  const check=(dir,prefix='')=>{
    if(!lstatSync(dir).isDirectory())throw Error('Invalid glib source directory');
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=resolve(dir,entry.name),name=prefix+entry.name;
      if(entry.isDirectory())check(path,name+'/');
      else if(!entry.isFile()||!pending.delete(name)||digest(readFileSync(path))!==files[name])
        throw Error('Unexpected glib source file: '+name);
    }
  };
  check(resolve(directory,'glib-0.18.5'));
  if(pending.size)throw Error('Incomplete glib sources');
}

export function cargoPackages(root,target){
  verifyNativeSources(root);
  if(!/^[a-zA-Z0-9_-]+$/.test(target))throw Error('Expected a Rust target triple');
  return JSON.parse(execFileSync('cargo',['metadata','--locked','--offline','--format-version','1',
    '--manifest-path',resolve(root,'src-tauri/Cargo.toml'),'--filter-platform',target],
  {cwd:root,encoding:'utf8',maxBuffer:48*1024*1024})).packages.filter(p=>{
    if(p.source)return true;
    const file=resolve(p.manifest_path);
    if(file===resolve(root,'src-tauri/Cargo.toml'))return false;
    if(file===resolve(root,'vendor/native/glib-0.18.5/Cargo.toml')&&p.name==='glib'&&p.version==='0.18.5')return true;
    throw Error('Unreviewed path dependency: '+p.name);
  });
}

export const identifier=value=>value.replace(/[^a-zA-Z0-9._-]/g,'_');
export const packageKey=(ecosystem,name,version)=>ecosystem+'/'+identifier(name)+'-'+identifier(version);

// Platform binaries share the license of the *same version* of the workspace.
// Check the wrapper's locked optional-dependency edge, not a package-name prefix.
export function linkPlatformNotices(provenance,lock){
  const result={...provenance};
  for(const record of Object.values(provenance)){
    if(!record.platformParent)continue;
    const parent=record.platformParent;
    const pkg=lock.packages['node_modules/'+parent];
    if(!pkg || provenance[packageKey('npm',parent+'-darwin-arm64',pkg.version)]!==record)
      throw Error('Review the pinned platform family: '+parent);
    for(const [name,version] of Object.entries(pkg.optionalDependencies??{})){
      if(!name.startsWith(parent+'-'))continue;
      const child=lock.packages['node_modules/'+name];
      if(!child?.optional||!child.os?.length||!child.cpu?.length||version!==pkg.version||
        child.version!==version||child.license!==pkg.license||!child.integrity)
        throw Error('Unexpected optional package: '+name);
      result[packageKey('npm',name,version)]??=record;
    }
  }
  return result;
}

export function reviewKeys(targets,inventory,cargo,lock){
  const expected=new Set(cargo.map(p=>packageKey('cargo',p.name,p.version)));
  const actual=new Set(inventory.entries.map(e=>e.key));
  for(const key of expected)if(!actual.has(key))throw Error('Missing target dependency: '+key);
  const resvg=lock.packages['node_modules/@resvg/resvg-js'];
  const optional=new Set(Object.entries(resvg.optionalDependencies||{}).map(([name,v])=>packageKey('npm',name,v)));
  const accepted=new Set();
  for(const key of targets.keys){
    if(optional.has(key))continue; // Selected from installed packages below.
    if(key.startsWith('cargo/')&&!expected.has(key)){
      if(actual.has(key))throw Error('Unexpected dependency outside target: '+key);
      if(!targets.appleOnly.includes(key)||inventory.target.endsWith('-apple-darwin'))throw Error('Unexpected missing review target: '+key);
      continue;
    }
    if(!actual.has(key))throw Error('Missing reviewed package: '+key);
    accepted.add(key);
  }
  for(const e of inventory.entries){
    if(e.ecosystem==='cargo'&&!expected.has(e.key))throw Error('Stale Cargo entry: '+e.key);
    if(optional.has(e.key))accepted.add(e.key);
    if((e.noticeReview||e.review||e.selectedLicense==='MPL-2.0')&&!accepted.has(e.key))
      throw Error('Unreviewed license flag: '+e.key);
  }
  for(const [name,v] of Object.entries(resvg.optionalDependencies||{})){
    if(!actual.has(packageKey('npm',name,v))&&!inventory.omitted.some(o=>o.optional&&o.path==='node_modules/'+name&&o.version===v))
      throw Error('Unaccounted platform package: '+name);
  }
  return [...accepted].sort();
}

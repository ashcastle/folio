// The same gates run for local checks and for creating the review folder.
// This script has no network, Git remote or installer step.
import {execFileSync} from 'node:child_process';
import {readFile,lstat} from 'node:fs/promises';
import {resolve,relative,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {python} from './python.mjs';

const root=resolve(import.meta.dirname,'..');
const args=process.argv.slice(2);
const run=(file,...params)=>execFileSync(process.execPath,[resolve(root,'scripts',file),...params],
  {cwd:root,stdio:'inherit'});
python('rebuild-rhwp-core.py',['--verify']);
run('prepare-studio.mjs','--full',...(args.includes('--source-only')?['--allow-missing']:[]));
run('audit-distribution-licenses.mjs','--verify');
const folder=resolve(root,'public/third-party');
const inventory=JSON.parse(await readFile(resolve(folder,'inventory.json'),'utf8'));
if(inventory.gaps.length)throw Error('Unresolved third-party inventory gaps');
const digest=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
for(const [path,hash] of [['package-lock.json',inventory.packageLockSha256],['src-tauri/Cargo.lock',inventory.cargoLockSha256]]){
  if(await digest(resolve(root,path))!==hash)throw Error('Stale inventory: '+path);
}
for(const entry of inventory.entries){
  for(const file of entry.files){
    const path=resolve(folder,file.path),rel=relative(folder,path);
    if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||!(await lstat(path)).isFile())
      throw Error('Unsafe license path');
    if(await digest(path)!==file.sha256)throw Error('License notice changed: '+file.path);
  }
}
console.log('Verified '+inventory.entries.length+' inventory entries for '+inventory.target+'.');
python('public_source.py',args);

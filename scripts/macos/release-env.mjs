// Map compile-time file!() paths in both native targets. No changes to the
// user's Rust configuration or to the locations used for runtime file access.
import {homedir,tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';

export function releaseEnvironment(input=process.env,extraPrefixes=[]){
  const home=homedir(),dir=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
  const prefixes=new Map();
  const add=(from,to)=>{
    if(!from)return;
    const path=resolve(from);
    if(path==='/')return;
    prefixes.set(path,to);
    try{prefixes.set(realpathSync(path),to);}catch{/* New build directories may not exist yet. */}
  };
  add(home,'/build/home');
  add(input.CARGO_HOME||resolve(home,'.cargo'),'/build/cargo');
  add(input.RUSTUP_HOME||resolve(home,'.rustup'),'/build/rust');
  add(dir,'/build/officer');
  add(tmpdir(),'/build/tmp');
  for(const [path,replacement] of extraPrefixes)add(path,replacement);
  add(input.CARGO_TARGET_DIR,'/build/target');
  // rustc uses the last matching prefix. Preserve caller flags and use
  // Cargo's encoded form to keep spaces in a local home or build path.
  const flags=input.CARGO_ENCODED_RUSTFLAGS!==undefined
    ? input.CARGO_ENCODED_RUSTFLAGS.split('\x1f').filter(Boolean)
    : (input.RUSTFLAGS||'').split(/\s+/).filter(Boolean);
  for(const [prefix,to] of [...prefixes].sort(([a],[b])=>a.length-b.length))
    flags.push('--remap-path-prefix='+prefix+'='+to);
  return {...input,CARGO_ENCODED_RUSTFLAGS:flags.join('\x1f')};
}

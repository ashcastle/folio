// Build only the bundled in-memory page adapter. No CLI runtime lookup of Rust
// dependencies, fonts belonging to the user, external programs or servers.
import {releaseEnvironment} from './release-env.mjs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {readdir,readFile} from 'node:fs/promises';

export async function buildPages(work){
  const target='aarch64-apple-darwin';
  const base=resolve(process.env.CARGO_TARGET_DIR||join(work,'target'));
  const env=releaseEnvironment({...process.env,CARGO_TARGET_DIR:base,MACOSX_DEPLOYMENT_TARGET:'11.0'});
  const args=['--locked','--manifest-path','cli/print/Cargo.toml'];
  execFileSync('cargo',['build',...args,'--release','--target',target],{env,stdio:'inherit'});
  const meta=JSON.parse(execFileSync('cargo',['metadata',...args,'--format-version=1','--filter-platform',target],{env,encoding:'utf8',maxBuffer:12*1024*1024}));
  const notes=[];
  for(const p of meta.packages)if(p.source){
    const dir=dirname(p.manifest_path);
    const filenames=(await readdir(dir,{withFileTypes:true})).filter(f=>f.isFile()&&/^(LICEN[CS]E|NOTICE|COPYING|PATENTS|UNLICENSE|COPYRIGHT|CREDITS)/i.test(f.name)).map(f=>f.name).sort();
    // Some crates omit the workspace LICENSE when publishing a subcrate.
    // Reuse the app's audited copy only for the exact upstream source commit.
    if(!filenames.length){
      const base='public/third-party/upstream/';
      const pins=JSON.parse(await readFile(base+'provenance.json','utf8'));
      const files=pins['cargo/'+p.name+'-'+p.version]?.files;
      if(!files?.length)throw Error('Missing print license: '+p.name);
      const vcs=JSON.parse(await readFile(join(dir,'.cargo_vcs_info.json'),'utf8'));
      for(const item of files){
        if(!/^[\w.-]+$/.test(item.path)||!item.commit||item.commit!==vcs.git?.sha1)throw Error('Unverified license: '+p.name);
        const bytes=await readFile(base+item.path);
        if(createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('License checksum: '+p.name);
        notes.push(p.name+' '+p.version+' · '+p.license+' · '+item.url+'\n'+bytes.toString('utf8'));
      }
      continue;
    }
    notes.push(p.name+' '+p.version+' · '+p.license+' · https://crates.io/crates/'+p.name+'/'+p.version);
    for(const file of filenames)notes.push(file+'\n'+await readFile(join(dir,file),'utf8'));
  }
  return {library:join(base,target,'release','libofficer_page.a'),notice:notes.join('\n\n')};
}

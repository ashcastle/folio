// The dependency inventory is resolved for the actual target. Include shared
// repository licenses for workspace crates, deduplicated by digest.
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {dirname,join,resolve,relative,sep} from 'node:path';
import {digest,root} from './studio-pins.mjs';

function sources(pkg,inputs) {
  const dir=dirname(pkg.manifest_path);
  let workspace=dir, repo=pkg.repository, revision;
  if (pkg.source?.startsWith('git+')) {
    const url=new URL(pkg.source.slice(4));
    repo??=url.origin+url.pathname;
    revision=url.hash.slice(1);
    while (!existsSync(join(workspace,'.git')) && dirname(workspace)!==workspace) {
      workspace=dirname(workspace);
    }
    if (dirname(workspace)===workspace) workspace=dir;
  } else if (!pkg.source) {
    const deps=join(root,'native/.deps');
    const [group,id]=relative(deps,dir).split(sep);
    if (group==='studio' && Object.hasOwn(inputs,id)) {
      workspace=join(deps,group,id);
      repo??='https://github.com/'+inputs[id].repo;
      revision=inputs[id].revision;
    } else if (group==='rhwp') workspace=join(deps,group);
  }
  return {repo,revision,dir,workspace};
}

export async function nativeNotices(output,env) {
  const run=(program,args)=>execFileSync(program,args,{
    env,cwd:join(root,'native'),encoding:'utf8',maxBuffer:64*1024*1024,
  });
  const host=env.CARGO_BUILD_TARGET || run('rustc',['-vV']).match(/^host: (.+)$/m)?.[1];
  if (!host) throw Error('Rust host triple missing');
  const {packages,resolve:graph}=JSON.parse(run('cargo',['metadata','--format-version','1',
    '--locked','--offline','--filter-platform',host]));
  const {inputs}=JSON.parse(await readFile(join(root,'engines/studio/provenance.json'),'utf8'));
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  const runtime=new Set([graph.root]);
  for (const id of runtime) {
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(d=>d.kind===null)) runtime.add(dep.pkg);
    }
  }
  const records=[];
  const saved=new Set();
  const folders=new Map();
  const files=new Map();
  const folder=join(output,'native-notices');
  await mkdir(folder,{recursive:true});
  async function noticesAt(dir) {
    if (!folders.has(dir)) {
      const names=(await readdir(dir,{withFileTypes:true})).filter(f =>
        f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense|attribution)(?:[._-]|$)/i.test(f.name)
        && !/\.(rs|c|h|cpp|m|py)$/i.test(f.name)).map(f=>join(dir,f.name)).sort();
      folders.set(dir,names);
    }
    return folders.get(dir);
  }
  for (const pkg of packages) {
    if (pkg.id===graph.root || !runtime.has(pkg.id)) continue;
    const {dir,workspace,repo,revision}=sources(pkg,inputs);
    const notices=new Set();
    const names=new Set([...await noticesAt(dir),...await noticesAt(workspace)]);
    if (pkg.license_file) names.add(resolve(dir,pkg.license_file));
    for (const file of names) {
      if (!files.has(file)) {
        const bytes=await readFile(file);
        const name=digest(bytes)+'.txt';
        if (!saved.has(name)) {
          await writeFile(join(folder,name),bytes);
          saved.add(name);
        }
        files.set(file,name);
      }
      notices.add(files.get(file));
    }
    records.push({name:pkg.name,version:pkg.version,license:pkg.license,repository:repo,revision,notices:[...notices].sort()});
  }
  records.sort((a,b)=>a.name.localeCompare(b.name,'en') || a.version.localeCompare(b.version,'en') ||
    (a.revision??'').localeCompare(b.revision??'','en'));
  await writeFile(join(folder,'index.json'),JSON.stringify(records,null,2)+'\n');
  console.log('GPUI native dependencies:',records.length,'packages,',saved.size,'distinct license and notice files.');
}

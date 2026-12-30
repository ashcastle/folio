// Keep the offline web-component notices alongside the actual native dependency
// inventory. Identical upstream license texts are stored once by digest.
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {digest, root} from './studio-pins.mjs';

export async function nativeNotices(output, env) {
  const run = (program, args) => execFileSync(program, args, {
    env, cwd:join(root,'native'), encoding:'utf8', maxBuffer:64*1024*1024,
  });
  const host = env.CARGO_BUILD_TARGET || run('rustc',['-vV']).match(/^host: (.+)$/m)?.[1];
  if (!host) throw Error('Rust host triple missing');
  const {packages, resolve} = JSON.parse(run('cargo',['metadata','--format-version','1',
    '--locked','--offline','--filter-platform',host]));
  const records = [];
  const saved = new Set();
  const folder = join(output,'native-notices');
  await mkdir(folder,{recursive:true});
  for (const pkg of packages) {
    if (pkg.id === resolve.root) continue;
    const dir = dirname(pkg.manifest_path);
    const names = (await readdir(dir,{withFileTypes:true})).filter(f =>
      f.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)(?:[._-]|$)/i.test(f.name)
      && !/\.(rs|c|h|cpp|m|py)$/i.test(f.name)).map(f => f.name).sort();
    const notices = [];
    for (const file of new Set([...names, ...pkg.license_file ? [pkg.license_file] : []])) {
      const bytes = await readFile(join(dir,file));
      const name = digest(bytes)+'.txt';
      if (!saved.has(name)) {
        await writeFile(join(folder,name),bytes);
        saved.add(name);
      }
      notices.push(name);
    }
    records.push({name:pkg.name, version:pkg.version, license:pkg.license, repository:pkg.repository, notices});
  }
  records.sort((a,b)=>a.name.localeCompare(b.name,'en') || a.version.localeCompare(b.version,'en'));
  await writeFile(join(folder,'index.json'),JSON.stringify(records,null,2)+'\n');
  console.log('GPUI native dependencies:', records.length, 'packages,', saved.size, 'distinct license and notice files.');
}

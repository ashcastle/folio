// Build the headless SolidCraft kernel used by GPUI on macOS, Linux and
// Windows. Only the private adapter and model libraries are compiled.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {digest, pins, root} from '../studio-pins.mjs';
import {python} from '../python.mjs';
import {desktopEnvironment} from '../desktop-environment.mjs';
import {desktopBuildArgs, stripDesktop} from '../desktop-strip.mjs';
import {releaseEnvironment} from './release-env.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => !['--verify', '--prepare'].includes(arg))) {
  throw Error('Usage: node scripts/macos/build-solid.mjs [--verify | --prepare]');
}
const target = join(resolve(process.env.CARGO_TARGET_DIR || join(root, 'native/target')), 'solid');
const triple = process.env.CARGO_BUILD_TARGET || '';
const mingw = /^(x86_64|i686)-pc-windows-gnu$/.test(triple) || /^(x86_64|aarch64)-pc-windows-gnullvm$/.test(triple);
const platform = mingw ? 'win32' : process.platform;
if (triple && !mingw && !({
  darwin: /^(aarch64|x86_64)-apple-darwin$/,
  win32: /^(aarch64|x86_64|i686)-pc-windows-msvc$/,
  linux: /^(aarch64|x86_64)-unknown-linux-(gnu|musl)$/,
}[platform]?.test(triple))) throw Error('Unsupported native 3D target: ' + triple);
const build = join(target, triple);
const release = join(build, 'release');
const engine = join(root, 'engines/studio');
const adapter = join(engine, 'native-solid');
const nativePatches = [
  join(adapter, 'large-designs.patch'),
  join(adapter, 'cache-digests.patch'),
  join(adapter, 'share-states.patch'),
  join(adapter, 'reopen.patch'),
  join(adapter, 'cold-open.patch'),
  join(adapter, 'feature-bodies.patch'),
  // QuickJS ships bindings for Windows MSVC and x64 GNU. LLVM-MinGW
  // derives its own bindings from the same pinned C headers.
  ...(triple.endsWith('-pc-windows-gnullvm') ? [join(adapter, 'quickjs-gnullvm.patch')] : []),
];
const name = 'folio-solid' + (platform === 'win32' ? '.exe' : '');
const notices = 'folio-solid-notices';
const receipt = join(release, 'folio-solid.json');
const pin = pins.solid;
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const info = (await readJson(join(engine, 'provenance.json'))).inputs.solid;
const runtime = await readJson(join(engine, 'runtime-dependencies.json'));
const deps = runtime.engines.solid;
const patch = join(engine, 'dependencies/solid.patch');
const licenseText = join(root, 'public/studio/runtime-notices.txt');
if (!/^[a-f0-9]{40}$/.test(pin.revision) || pin.revision !== info.revision ||
    pin.revision !== deps.revision || pin.repo !== info.repo || pin.repo !== 'tangency-labs/solidcraft' ||
    info.license.path !== 'LICENSE-MIT' || deps.patchSha256 !== digest(await readFile(patch)) ||
    runtime.noticeSha256 !== digest(await readFile(licenseText))) {
  throw Error('Unexpected 3D source or runtime dependency metadata');
}
const inputFiles = [
  fileURLToPath(import.meta.url), join(import.meta.dirname, 'release-env.mjs'), join(root, 'scripts/desktop-strip.mjs'),
  join(adapter, 'desktop.py'), join(adapter, 'worker.rs'), join(adapter, 'folio/loading.rs'),
  join(adapter, 'folio/updates.rs'), join(adapter, 'folio/display.rs'), join(adapter, 'folio/preview.rs'),
  join(adapter, 'reuse.py'), ...nativePatches,
];
const inputs = digest(JSON.stringify({
  host: [process.platform, process.arch], target: triple, macOS: process.env.MACOSX_DEPLOYMENT_TARGET,
  version: pin.version, info, deps, licenses: runtime.noticeSha256, registry:digest(JSON.stringify(runtime.registry)),
  files: await Promise.all(inputFiles.map(async file => digest(await readFile(file)))),
}));
if (!args.includes('--verify')) Object.assign(process.env, desktopEnvironment());
const env = releaseEnvironment({
  ...process.env, CARGO_TARGET_DIR: target, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '4',
  CARGO_PROFILE_RELEASE_DEBUG: '0', CARGO_PROFILE_RELEASE_STRIP: 'debuginfo',
  CARGO_PROFILE_RELEASE_LTO: 'false', RUST_MIN_STACK: process.env.RUST_MIN_STACK || '8388608',
  GIT_TERMINAL_PROMPT: '0',
});
const run = (cwd, exe, argv) => execFileSync(exe, argv, {cwd, env, stdio:'inherit'});
async function hashFile(file) {
  if (!(await lstat(file)).isFile()) throw Error('Expected a regular file: ' + file);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

async function filesIn(dir) {
  const folder = join(dir, notices);
  if (!(await lstat(folder)).isDirectory()) throw Error('Invalid 3D notices directory');
  const files = [name, ...(await readdir(folder)).sort().map(file => notices + '/' + file)];
  return Object.fromEntries(await Promise.all(files.map(async file => [file, await hashFile(join(dir, file))])));
}

async function verified() {
  try {
    const meta = await readJson(receipt);
    if (meta?.inputs !== inputs || meta.revision !== pin.revision) return false;
    if (platform !== 'win32' && ((await lstat(join(release, name))).mode & 0o111) === 0) return false;
    return JSON.stringify(meta.files) === JSON.stringify(await filesIn(release));
  } catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return false;
    throw e;
  }
}

// Only a new, private checkout is patched. Cached or explicitly supplied
// upstream trees contribute Git objects only, never working files or hooks.
async function prepare() {
  const cached = join(target, 'upstream-' + pin.revision);
  const local = process.env.FOLIO_SOLID_SOURCE;
  if (!local && !existsSync(cached)) {
    if (env.CARGO_NET_OFFLINE === 'true') throw Error('Set FOLIO_SOLID_SOURCE to a checkout of ' + pin.revision);
    const scratch = await mkdtemp(join(target, '.fetch-'));
    try {
      const fresh = join(scratch, 'solid');
      run(scratch, 'git', ['init', '--bare', '--template=', '-q', fresh]);
      run(fresh, 'git', ['-c', 'credential.helper=', 'fetch', '-q', '--no-tags', '--depth=1',
        'https://github.com/' + pin.repo + '.git', pin.revision + ':refs/heads/pinned']);
      try {
        await rename(fresh, cached);
      } catch (e) {
        if (!existsSync(cached)) throw e; // Another target fetched the same pin.
      }
    } finally {
      await rm(scratch, {recursive:true, force:true});
    }
  }
  // Keep the path stable across builds because Cargo tracks the absolute
  // paths printed by build.rs. Never modify or remove an existing checkout.
  const scratch = resolve(process.env.FOLIO_SOLID_BUILD_ROOT || build);
  await mkdir(scratch, {recursive:true});
  let work = join(scratch, 'work');
  if (args.includes('--prepare') || existsSync(work)) {
    work = await mkdtemp(join(scratch, '.build-'));
  } else {
    await mkdir(work);
  }
  const git = (...argv) => run(work, 'git', ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true',
    '-c', 'credential.helper=', '-c', 'advice.detachedHead=false', ...argv]);
  try {
    git('init', '-q', '--template=');
    git('fetch', '-q', '--no-tags', '--depth=1', local ? resolve(local) : cached, pin.revision);
    git('checkout', '-q', '--detach', pin.revision);
    for (const [file, sha] of [[info.license.path, info.license.sha256],
      ['Cargo.toml', info.cargoSha256], ['Cargo.lock', info.lockSha256]]) {
      if (await hashFile(join(work, file)) !== sha) throw Error('3D source mismatch: ' + file);
    }
    git('apply', '--whitespace=error', patch);
    if (await hashFile(join(work, 'Cargo.lock')) !== deps.lockSha256) throw Error('Native 3D dependency lock mismatch');
    for (const file of nativePatches) git('apply', '--whitespace=error', file);
    python(join(adapter, 'desktop.py'), [work]);
    return work;
  } catch (error) {
    await rm(work, {recursive:true, force:true});
    throw error;
  }
}

async function stage(work, dir) {
  const binary = join(dir, name);
  const exe = 'folio-solid-worker' + (platform === 'win32' ? '.exe' : '');
  await copyFile(join(release, exe), binary);
  stripDesktop(binary, env, triple, platform);
  if (platform === 'darwin') {
    if (triple) run(dir, 'lipo', [binary, '-verify_arch', triple.startsWith('aarch64') ? 'arm64' : 'x86_64']);
    run(dir, 'codesign', ['--force', '--sign', '-', '--timestamp=none', binary]);
    run(dir, 'codesign', ['--verify', '--strict', binary]);
  }
  const texts = join(dir, notices);
  await mkdir(texts);
  for (const file of ['LICENSE-MIT', 'LICENSE-APACHE', 'LICENSE-BRAND', 'NOTICE', 'ATTRIBUTION.md',
    'THIRD-PARTY-LICENSES.txt', 'solidcore/LICENSE', 'solidcore/NOTICE', 'solidcore/ATTRIBUTION.md']) {
    await copyFile(join(work, file), join(texts, file.replace('/', '-')));
  }
  await writeNotices(work, texts);
  const meta = {inputs, revision:pin.revision, version:pin.version, files:await filesIn(dir)};
  await writeFile(join(dir, basename(receipt)), JSON.stringify(meta, null, 2) + '\n');
  // Publish the receipt last. A partial or stale build never passes --verify.
  const dest = join(release, notices);
  if (existsSync(dest)) await rename(dest, join(dir, 'old-notices'));
  await rename(texts, dest);
  await rename(binary, join(release, name));
  await rename(join(dir, basename(receipt)), receipt);
}

// Serialize publishers targeting the same release directory. Cargo locks its
// own output, but does not lock our staged executable, notices or receipt.
async function publish() {
  const lock = join(build, '.folio-solid.lock');
  let owner;
  while (!owner) {
    try {
      owner = await open(lock, 'wx');
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(await readFile(lock, 'utf8').catch(() => ''));
      if (pid > 0) {
        try { process.kill(pid, 0); } catch (error) {
          if (error.code === 'ESRCH') throw Error('Interrupted build. Remove stale lock ' + lock);
        }
      }
      await delay(1000);
    }
  }
  try {
    await owner.writeFile(String(process.pid));
    if (await verified()) return;
    const work = await prepare();
    try {
      python(join(adapter, 'reuse.py'), [work, join(build, 'source-times.json')]);
      run(root, 'cargo', desktopBuildArgs('folio-solid-worker', cargoArgs(work), env));
      const dir = await mkdtemp(join(build, '.stage-'));
      try {
        await stage(work, dir);
        if (!await verified()) throw Error('3D build changed before verification');
        console.log('Built Folio 3D ' + pin.version, join(release, name));
      } finally {
        await rm(dir, {recursive:true, force:true});
      }
    } finally {
      await rm(work, {recursive:true, force:true});
    }
  } finally {
    await owner.close();
    await rm(lock, {force:true});
  }
}

function cargoArgs(work) {
  return ['--manifest-path', join(work, 'Cargo.toml'), ...(triple ? ['--target', triple] : []),
    '--locked', '-p', 'solidcraft-engine-app'];
}

// Audit the actual target tree, not the upstream workspace lock (which also
// lists UI applications). Keep original notices alongside the adapted versions.
// Reuse the reviewed, deduplicated license texts for the shared Rust crates.
async function writeNotices(work, texts) {
  const tree = execFileSync('cargo', ['tree', ...cargoArgs(work), '--offline',
    '--edges', 'normal', '--prefix', 'none', '--format', '{p}|{l}|{r}', '--color', 'never'],
    {cwd: root, env, encoding:'utf8', maxBuffer:32*1024*1024});
  const packages = new Map();
  for (const row of tree.trim().split(/\r?\n/)) {
    const match = /^(\S+) v([^ |]+)(?: \(.+\))?\|([^|]*)\|(.*)$/.exec(row.replace(/ \(\*\)$/, ''));
    if (!match) throw Error('Unexpected Cargo package row: ' + row);
    const [,pkg,version,license,source] = match;
    if (/^(?:egui|eframe|tauri|wry|wgpu|winit|web-sys|wasm-bindgen|wasmtime)$/.test(pkg)) {
      throw Error('UI or web runtime unexpectedly linked into 3D worker: ' + pkg);
    }
    const location = row.split('|')[0];
    if (!location.includes(' (') || location.includes(' (https://')) {
      packages.set(pkg+'-'+version, {pkg,version,license,source});
    }
  }
  const blocks = (await readFile(licenseText, 'utf8')).split(/^---- \[([a-f0-9]{16})\] ----\r?$/m);
  const reviewed = new Map();
  for (let i=1; i<blocks.length; i+=2) reviewed.set(blocks[i], blocks[i+1].trim());
  const upstream = await readFile(join(texts,'THIRD-PARTY-LICENSES.txt'),'utf8');
  // Do not duplicate upstream entries. This also gives the two macOS
  // architectures a single set of installable license files.
  const listed = new Set([...upstream.matchAll(/^([\w-]+) ([\w.+-]+)  \(/gm)].map(m => m[1]+'-'+m[2]));
  const entries = ['Folio 3D • SolidCraft '+pin.version+' ('+pin.revision+')',
    'Additional Rust packages used by the native modeling kernel and Folio pipe adapter.',
    'See THIRD-PARTY-LICENSES.txt for the matching upstream versions.'];
  const used = new Map();
  for (const key of [...packages.keys()].sort()) {
    if (listed.has(key)) continue;
    const {license,source} = packages.get(key);
    const item = runtime.registry[key];
    entries.push('', key + ' • ' + license, item?.source || source);
    if (item) {
      for (const [file, sha] of Object.entries(item.notices)) {
        const id = sha.slice(0,16);
        if (!reviewed.get(id) || digest(reviewed.get(id)) !== sha) throw Error('Missing 3D dependency license: ' + key);
        entries.push('  '+file+' ['+id+']');
        used.set(id, reviewed.get(id));
      }
    } else {
      // Native-only crates with a newer version than the upstream notice.
      const dir = join(env.CARGO_HOME || join(homedir(),'.cargo'),'registry/src');
      const registry = (await readdir(dir)).sort().find(r => existsSync(join(dir,r,key)));
      if (!registry) throw Error('Missing crate source for notices: '+key);
      const crate = join(dir,registry,key);
      for (const file of (await readdir(crate)).sort()) {
        if (!/^(licen[cs]e|copying|copyright|notice|unlicense)(?:[._-]|$)/i.test(file) ||
            !(await lstat(join(crate,file))).isFile()) continue;
        const bytes = await readFile(join(crate,file));
        const id = digest(bytes).slice(0,16);
        entries.push('  '+file+' ['+id+']');
        used.set(id, bytes.toString('utf8').trim());
      }
    }
  }
  for (const [id, text] of used) entries.push('', '---- ['+id+'] ----', text);
  await writeFile(join(texts,'runtime-notices.txt'),entries.join('\n')+'\n');
}

if (!args.includes('--prepare') && await verified()) {
  console.log('Verified Folio 3D ' + pin.version, join(release, name));
} else if (args.includes('--verify')) {
  throw Error('Missing or stale native 3D engine. Run node scripts/macos/build-solid.mjs.');
} else {
  await mkdir(build, {recursive:true});
  if (args.includes('--prepare')) console.log(await prepare());
  else await publish();
}

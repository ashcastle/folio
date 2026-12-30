// Build the full native modeling window for the host platform. The GPUI app
// never downloads an engine at launch. No npm packages or WASM tools required.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest, engineStamp, pins, root} from '../studio-pins.mjs';
import {verifyStudioSources} from '../studio-sources.mjs';
import {python} from '../python.mjs';
import {desktopEnvironment} from '../desktop-environment.mjs';
import {stripDesktop} from '../desktop-strip.mjs';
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
const pipelines = join(engine, 'solid-pipelines');
// QuickJS 0.15 ships bindings for Windows MSVC and x64 GNU, but LLVM-MinGW
// needs to derive the FFI for its own target from the same pinned C headers.
const platformPatches = [
  ...(triple.endsWith('-pc-windows-gnullvm') ? [join(adapter, 'quickjs-gnullvm.patch')] : []),
  ...(platform === 'win32' ? [join(adapter, 'windows-graphics.patch')] : []),
];
const name = 'folio-solid' + (platform === 'win32' ? '.exe' : '');
const notices = 'folio-solid-notices';
const receipt = join(release, 'folio-solid.json');
const pin = pins.solid;
const inputFiles = [
  fileURLToPath(import.meta.url), join(import.meta.dirname, 'release-env.mjs'), join(root, 'scripts/desktop-strip.mjs'),
  join(adapter, 'desktop.py'), join(adapter, 'capture.rs'), join(adapter, 'parallel.py'), join(adapter, 'reuse.py'),
  ...platformPatches,
  ...(await readdir(pipelines)).filter(file => /\.(py|rs)$/.test(file)).sort().map(file => join(pipelines, file)),
  ...['src-tauri/icons/icon.ico', 'src-tauri/icons/128x128@2x.png',
    'public/pdfjs/fonts/FolioSans-Regular.ttf', 'public/pdfjs/fonts/FolioSans-NOTICE.txt',
    'public/pdfjs/fonts/NotoSans-OFL.txt', 'public/studio/NOTICE.txt',
    'public/studio/runtime-notices.txt'].map(file => join(root, file)),
];
const inputs = digest(JSON.stringify({
  // Hash the native pipelines directly, independently of browser pack rollout.
  host: [process.platform, process.arch], target: triple,
  macOS: process.env.MACOSX_DEPLOYMENT_TARGET,
  studio: await engineStamp('solid', {solidPipelines:false}),
  files: await Promise.all(inputFiles.map(async file => digest(await readFile(file)))),
}));
const features = ['solidcore', 'mesh-convert', 'cadir', 'raytrace-cpu', 'bundled-render-library', 'profile'];
// The host-side lighting generator also needs rustc when this file is run
// directly. Keep the desktop toolchain local to this script and its children.
if (!args.includes('--verify')) Object.assign(process.env, desktopEnvironment());
const env = releaseEnvironment({
  ...process.env, CARGO_TARGET_DIR: target, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '4',
  CARGO_PROFILE_RELEASE_DEBUG: '0', CARGO_PROFILE_RELEASE_STRIP: 'debuginfo',
  CARGO_PROFILE_RELEASE_LTO: 'false', RUST_MIN_STACK: process.env.RUST_MIN_STACK || '8388608',
  GIT_TERMINAL_PROMPT: '0',
});
const run = (cwd, exe, argv) => execFileSync(exe, argv, {cwd, env, stdio:'inherit'});
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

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
  await verifyStudioSources();
  const cached = join(target, 'upstream-' + pin.revision);
  const local = process.env.FOLIO_SOLID_SOURCE;
  if (!local && !existsSync(cached)) {
    if (env.CARGO_NET_OFFLINE === 'true') throw Error('Set FOLIO_SOLID_SOURCE to a checkout of ' + pin.revision);
    const scratch = await mkdtemp(join(target, '.fetch-'));
    try {
      const fresh = join(scratch, 'solid');
      run(root, process.execPath, ['scripts/studio-sources.mjs', '--fetch', fresh, 'solid']);
      await rename(join(fresh, 'repos/solid'), cached);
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
    const info = (await readJson(join(engine, 'provenance.json'))).inputs.solid;
    for (const [file, sha] of [[info.license.path, info.license.sha256],
      ['Cargo.toml', info.cargoSha256], ['Cargo.lock', info.lockSha256]]) {
      if (await hashFile(join(work, file)) !== sha) throw Error('3D source mismatch: ' + file);
    }
    // Share the pinned model, translations, motion fixes, replacement icons
    // and dependency lock with the browser engine. Restore the native menus last.
    for (const file of ['adapt.py', 'solid-web.py', 'shell.py', 'solid-icons.py']) {
      const params = ['adapt.py', 'shell.py'].includes(file) ? ['solid', work] : [work];
      python(join(engine, file), params);
    }
    git('apply', '--whitespace=error', join(engine, 'dependencies/solid.patch'));
    const lock = (await readJson(join(engine, 'runtime-dependencies.json'))).engines.solid.lockSha256;
    if (await hashFile(join(work, 'Cargo.lock')) !== lock) throw Error('Native 3D dependency lock mismatch');
    for (const patch of platformPatches) git('apply', '--whitespace=error', patch);
    python(join(pipelines, 'apply.py'), [work]);
    python(join(pipelines, 'bake.py'), [work]);
    python(join(adapter, 'parallel.py'), [work]);
    python(join(adapter, 'desktop.py'), [work]);
    return work;
  } catch (error) {
    await rm(work, {recursive:true, force:true});
    throw error;
  }
}

async function stage(work, dir) {
  const binary = join(dir, name);
  const exe = 'solidcraft' + (platform === 'win32' ? '.exe' : '');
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
  for (const file of ['public/studio/NOTICE.txt', 'public/studio/runtime-notices.txt',
    'public/pdfjs/fonts/FolioSans-NOTICE.txt', 'public/pdfjs/fonts/NotoSans-OFL.txt']) {
    await copyFile(join(root, file), join(texts, basename(file)));
  }
  const meta = {inputs, revision:pin.revision, version:pin.version, files:await filesIn(dir)};
  await writeFile(join(dir, basename(receipt)), JSON.stringify(meta, null, 2) + '\n');
  // Publish the receipt last. A partial or stale build never passes --verify.
  const dest = join(release, notices);
  if (existsSync(dest)) await rename(dest, join(dir, 'old-notices'));
  await rename(texts, dest);
  await rename(binary, join(release, name));
  await rename(join(dir, basename(receipt)), receipt);
}

if (!args.includes('--prepare') && await verified()) {
  console.log('Verified Folio 3D ' + pin.version, join(release, name));
} else if (args.includes('--verify')) {
  throw Error('Missing or stale native 3D engine. Run node scripts/macos/build-solid.mjs.');
} else {
  await mkdir(build, {recursive:true});
  const work = await prepare();
  if (args.includes('--prepare')) {
    console.log(work);
  } else {
    const dir = await mkdtemp(join(build, '.stage-'));
    try {
      python(join(adapter, 'reuse.py'), [work, join(build, 'source-times.json')]);
      // Keep Folio's Rust toolchain. Running rustup inside the upstream repo
      // also installs web-development components that this build never uses.
      run(root, 'cargo', ['build', '--manifest-path', join(work, 'Cargo.toml'), ...(triple ? ['--target', triple] : []),
        '--release', '--locked', '-p', 'solidcraft', '--bin', 'solidcraft',
        '--no-default-features', '--features', features.join(',')]);
      await stage(work, dir);
      if (!await verified()) throw Error('3D build changed before verification');
      console.log('Built Folio 3D ' + pin.version, join(release, name));
    } finally {
      await rm(dir, {recursive:true, force:true});
      await rm(work, {recursive:true, force:true});
    }
  }
}

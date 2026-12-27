// Keep the first run usable on an extracted source ZIP with only Node and npm.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const npm = process.env.npm_execpath;
const desktop = process.argv.includes('--desktop');
const [major, minor, patch] = process.versions.node.split('.').map(Number);
if (!(major >= 26 || major === 24 && minor >= 15 ||
  major === 22 && (minor > 22 || minor === 22 && patch >= 2))) {
  throw Error('Install Node.js 24.15 or a later 24.x release, then run npm start again.');
}
if (!npm) throw Error('Use npm start or npm run desktop.');
const run = (args, cwd = root) => execFileSync(process.execPath, args, {cwd, stdio:'inherit'});
const script = name => join(root, 'scripts', name);

function prepare(name, args = [], cwd = root) {
  const result = spawnSync(process.execPath, [script(name), ...args], {
    cwd, encoding:'utf8', maxBuffer:8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(result.stdout, result.stderr);
    process.exit(result.status || 1);
  }
}

if (desktop) {
  console.log('Preparing desktop dependencies…');
  if (spawnSync('cargo', ['--version']).error) {
    throw Error('Install Rust and the Tauri prerequisites from the README, or use npm start for the browser preview.');
  }
  execFileSync('cargo', ['fetch', '--locked', '--manifest-path', 'src-tauri/Cargo.toml'], {cwd:root, stdio:'inherit'});
}
if (!existsSync(join(root, 'node_modules'))) {
  console.log('Installing locked dependencies for the first run…');
  run([npm, 'ci', '--include=dev', '--no-audit', '--no-fund']);
} else if (!existsSync(join(root, 'node_modules/vite/package.json'))) {
  throw Error('Incomplete dependencies. Run npm ci in the project folder, then try again.');
}
if (desktop) {
  run([npm, 'run', 'tauri', '--', 'dev']);
} else {
  await startBrowser();
}

async function startBrowser() {
  const {build, preview} = await import('vite');
  prepare('prepare-studio.mjs', ['--allow-missing']);
  for (const [name, label] of Object.entries({
    'pptx-editor':'presentations', rhwp:'documents', spreadsheet:'spreadsheets', 'pdf-assets':'PDF tools',
  })) {
    console.log('Preparing ' + label + '…');
    prepare('build-' + name + '.mjs');
  }

  // Serve only compiled files on loopback. Never expose the checkout or replace dist.
  const cache = join(root, 'node_modules/.cache');
  await mkdir(cache, {recursive:true});
  const outDir = await mkdtemp(join(cache, 'folio-preview-'));
  process.once('exit', () => rmSync(outDir, {recursive:true, force:true, maxRetries:3}));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(0));
  console.log('Building the local preview…');
  await build({
    root, envFile:false, logLevel:'error',
    define:{__OFFICER_STUDIO__:'false'},
    build:{outDir, copyPublicDir:false},
  });
  for (const name of ['fonts', 'licenses', 'native', 'pdfjs', 'pptx', 'rhwp', 'spreadsheet',
    'studio', 'launch-guard.js', 'document-icon.png', 'document-icon-32.png', 'document-icon-128.png']) {
    await cp(join(root, 'public', name), join(outDir, name), {recursive:true});
  }
  prepare('build-third-party-notices.mjs', ['--strict', '--browser-preview'], outDir);
  await copyMplSources(outDir);
  const server = await preview({
    configFile:false, envFile:false, publicDir:false, build:{outDir},
    preview:{host:'127.0.0.1', port:4173, cors:false, open:process.env.BROWSER !== 'none'},
  });
  console.log('Folio is ready. Press Ctrl+C to stop.');
  server.printUrls();
}

async function copyMplSources(outDir) {
  const source = join(root, 'vendor/compliance/mpl');
  const dest = join(outDir, 'compliance/mpl');
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  await mkdir(join(dest, 'sources'), {recursive:true});
  async function verifiedCopy(file, expected) {
    const data = await readFile(join(source, file));
    if (createHash('sha256').update(data).digest('hex') !== expected) throw Error('MPL checksum mismatch');
    await writeFile(join(dest, file), data);
  }
  await verifiedCopy('MPL-2.0.txt', manifest.licenseSha256);
  await verifiedCopy('NOTICE.txt', manifest.noticeSha256);
  const links = ['<a href="MPL-2.0.txt">MPL 2.0</a>'];
  for (const item of manifest.crates) {
    const path = item.sourceArchive;
    if (!/^sources\/[\w.+-]+\.crate$/.test(path)) throw Error('Invalid MPL source path');
    await verifiedCopy(path, item.crateSha256);
    links.push('<a download href="' + path + '">' + path.slice(8) + '</a>');
  }
  await writeFile(join(dest, 'index.html'), '<!doctype html><meta charset="utf-8"><title>MPL sources</title>' + links.join('<br>'));
}

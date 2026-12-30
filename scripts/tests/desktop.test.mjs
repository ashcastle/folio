import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, utimes, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {desktopPlatform} from '../desktop-environment.mjs';
import {addDesktopInput,desktopFrame} from '../desktop-assets.mjs';
import {stripDesktop} from '../desktop-strip.mjs';
import {installedStudio} from '../studio-variants.mjs';
import {digest, root} from '../studio-pins.mjs';

test('cross builds strip static PE symbols with the target tool only', {skip:process.platform==='win32'}, async t => {
  const dir=await mkdtemp(join(tmpdir(),'folio strip-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const binary=join(dir,'folio-solid.exe');
  const log=join(dir,'commands');
  const env={PATH:dir,LOG:log};
  await writeFile(join(dir,'rustc'),'#!/bin/sh\necho "host: aarch64-unknown-linux-gnu"\n',{mode:0o755});
  const stub='#!/bin/sh\necho "${0##*/} $1 $2" >> "$LOG"\n';
  for(const name of ['x86_64-w64-mingw32-strip','aarch64-w64-mingw32-strip','strip']) {
    await writeFile(join(dir,name),stub,{mode:0o755});
  }
  for(const triple of ['x86_64-pc-windows-gnu','aarch64-pc-windows-gnullvm','x86_64-pc-windows-msvc']) {
    stripDesktop(binary,env,triple,'win32');
  }
  stripDesktop(binary,env,'aarch64-unknown-linux-gnu','linux');
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),[
    'x86_64-w64-mingw32-strip --strip-all '+binary,
    'aarch64-w64-mingw32-strip --strip-all '+binary,
    'strip --strip-unneeded '+binary,
  ]);
});

test('a second architecture can regenerate panel assets without invalidating the first GPUI build', async t => {
  const dir=await mkdtemp(join(tmpdir(),'gpui-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const stamp=()=>{
    const hash=createHash('sha256');
    addDesktopInput(hash,dir,'public');
    return hash.digest('hex');
  };
  const generated=['pdfjs/wasm/image.wasm','pptx/NOTICE','compliance/mpl/index.html'];
  const upstream='third-party/upstream/NOTICE';
  for (const name of [...generated,upstream]) {
    const file=join(dir,'public',name);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,'old');
  }
  const first=stamp();
  for (const name of generated) {
    const file=join(dir,'public',name);
    await writeFile(file,'old');
    await utimes(file,1,1);
    assert.equal(stamp(),first,name);
    await writeFile(file,'new');
    await utimes(file,1,1);
    assert.notEqual(stamp(),first,name);
    await writeFile(file,'old');
  }
  await writeFile(join(dir,'public/third-party/index.html'),'browser only');
  assert.equal(stamp(),first);
  await writeFile(join(dir,'public',upstream),'changed');
  assert.notEqual(stamp(),first);
});

test('desktop commands start GPUI and the legacy CLI is explicitly named', async () => {
  const {scripts}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  assert.equal(scripts.desktop,'node scripts/start.mjs --desktop');
  for(const entry of ['build:native','build:desktop']) assert.equal(scripts[entry],'node scripts/build-desktop.mjs');
  assert.equal(scripts['tauri:compat'],'tauri');
  assert.equal(scripts.tauri,undefined);
  const start=await readFile(join(root,'scripts/start.mjs'),'utf8');
  assert.match(start,/script\('build-desktop\.mjs'\), '--run'/);
  const mac=await readFile(join(root,'scripts/macos/build-app.mjs'),'utf8');
  assert.match(mac,/build-desktop\.mjs/);
  const lock=await readFile(join(root,'native/Cargo.lock'),'utf8');
  assert.match(lock,/^name = "gpui"$/m);
  assert.doesNotMatch(lock,/^name = "(?:tauri|tauri-runtime|wry)"$/m);
});

test('Mac exports publish complete chunks and preserve concurrent edits', {skip:process.platform!=='darwin'}, async t => {
  const folder=await mkdtemp(join(tmpdir(),'folio-panel-save-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const program=join(folder,'test-writer');
  execFileSync('xcrun',['clang','-fobjc-arc','-Wall','-Wextra','-Werror','-mmacosx-version-min=11.0',
    '-Inative/src','native/src/panel_export.m','scripts/tests/panel-export.m','-framework','Foundation',
    '-o',program],{cwd:root});
  execFileSync(program,[folder],{cwd:folder});
});

test('desktop staging follows the target system, including explicit native triples', () => {
  for (const cpu of ['x86_64','aarch64']) {
    assert.equal(desktopPlatform('linux',cpu+'-unknown-linux-gnu'),'linux');
    assert.equal(desktopPlatform('win32',cpu+'-pc-windows-msvc'),'windows');
    for (const host of ['win32','linux','darwin']) {
      assert.equal(desktopPlatform(host,cpu+'-pc-windows-gnullvm'),'windows');
    }
    assert.equal(desktopPlatform('darwin',cpu+'-apple-darwin'),'macos');
  }
  assert.equal(desktopPlatform('linux','x86_64-pc-windows-gnu'),'windows');
  assert.equal(desktopPlatform('win32',''),'windows');
  for (const invalid of ['../../tmp','wasm32-unknown-unknown','x86_64-apple-darwin','x86_64-pc-windows-msvc']) {
    assert.throws(()=>desktopPlatform('linux',invalid),/Unsupported Folio desktop target/);
  }
  assert.throws(()=>desktopPlatform('other',''),/Unsupported Folio desktop target/);
});

test('only the macOS scheme handler is listed in the embedded frame', async () => {
  const src=await readFile(join(root,'public/studio/frame.html'),'utf8');
  const mac=desktopFrame(src,'macos');
  assert.ok(mac.includes("script-src 'self' folio://localhost 'wasm-unsafe-eval'"));
  assert.ok(!mac.includes('tauri://'));
  for (const platform of ['linux','windows',desktopPlatform('darwin','aarch64-pc-windows-gnullvm')]) {
    const browser=desktopFrame(src,platform);
    assert.ok(browser.includes("script-src 'self' 'wasm-unsafe-eval'"));
    assert.doesNotMatch(browser,/(?:tauri|folio):\/\//);
  }
  assert.throws(()=>desktopFrame(mac,'windows'),/Review/);
  assert.throws(()=>desktopFrame(src+src,'linux'),/Review/);
});

test('document-only builds always use current bindings', async t => {
  const folder=await mkdtemp(join(tmpdir(),'folio-no-engines-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const {manifest,beta}=await installedStudio(folder);
  assert.equal(beta,false);
  assert.deepEqual(manifest,JSON.parse(await readFile(join(root,'vendor/studio.json'),'utf8')));
});

test('published and current packs use the same bindings, workers, fonts and locales', async () => {
  const directory=join(root,'engines/studio/compatibility');
  const bytes=await readFile(join(directory,'beta-1.json'));
  assert.equal(digest(bytes),'467edfd6e5f4318a033fb693170a1702af5dadd03cc0c6920394380193573277');
  const previous=JSON.parse(bytes);
  const current=JSON.parse(await readFile(join(root,'vendor/studio.json')));
  for (const [path,hash] of Object.entries(previous.files)) {
    if (!path.startsWith('public/studio/')) continue;
    assert.equal(current.files[path],hash,path);
    assert.equal(digest(await readFile(join(root,path))),hash,path);
  }
});

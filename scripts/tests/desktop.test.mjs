import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {desktopPlatform} from '../desktop-environment.mjs';
import {addDesktopInput,desktopFontEnvironment,installFonts} from '../desktop-assets.mjs';
import {desktopBuildArgs,stripDesktop} from '../desktop-strip.mjs';
import {installedStudio} from '../studio-variants.mjs';
import {digest, root} from '../studio-pins.mjs';

test('align Windows image sections for both executables without changing dependency flags', () => {
  for (const bin of ['folio-desktop','folio-solid-worker']) {
    const options=['--locked','--manifest-path','project/Cargo.toml'];
    const args=[...options,'--release','--bin',bin];
    const build=target=>desktopBuildArgs(bin,options,{CARGO_BUILD_TARGET:target});
    for (const target of ['aarch64-apple-darwin','x86_64-unknown-linux-gnu']) {
      assert.deepEqual(build(target),['build',...args]);
    }
    for (const cpu of ['x86_64','aarch64']) {
      assert.deepEqual(build(cpu+'-pc-windows-msvc'),['rustc',...args,'--','-Clink-arg=/FILEALIGN:4096']);
    }
    for (const target of ['x86_64-pc-windows-gnu','aarch64-pc-windows-gnullvm']) {
      assert.deepEqual(build(target),['rustc',...args,'--','-Clink-arg=-Wl,--file-alignment,4096']);
    }
  }
});

test('the default Windows toolchain emits a runnable page-aligned executable',
  {skip:process.platform!=='win32'}, async t => {
    const dir=await mkdtemp(join(tmpdir(),'folio pages-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
    const env={...process.env,CARGO_TARGET_DIR:join(dir,'target')};
    delete env.CARGO_BUILD_TARGET;
    await mkdir(join(dir,'src'));
    await writeFile(join(dir,'Cargo.toml'),'[package]\nname="page-test"\nversion="0.1.0"\nedition="2021"\n[workspace]\n');
    await writeFile(join(dir,'src/main.rs'),'fn main(){print!("ready");}');
    execFileSync('cargo',desktopBuildArgs('page-test',['--offline'],env),{cwd:dir,env});
    const file=join(env.CARGO_TARGET_DIR,'release','page-test.exe');
    stripDesktop(file,env,'');
    const image=await readFile(file);
    const header=image.readUInt32LE(60)+24;
    assert.equal(image.readUInt32LE(header+32),4096);
    assert.equal(image.readUInt32LE(header+36),4096);
    assert.equal(execFileSync(file,{encoding:'utf8'}),'ready');
  });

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

test('the desktop ships the pinned vector fonts and all their notices', async t => {
  const dir=await mkdtemp(join(tmpdir(),'folio vector-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const env={CRAFT_FONTS_DIR:dir,craft_fonts_required:'1',VECTORCRAFT_EMBED_FONTS:'0',VectorCraft_Packaged:'0',PATH:'path'};
  assert.deepEqual(desktopFontEnvironment(env),{PATH:'path',VECTORCRAFT_EMBED_FONTS:'1',VECTORCRAFT_PACKAGED:'1'});
  assert.equal(env.CRAFT_FONTS_DIR,dir);
  const deps=join(dir,'deps'),resources=join(dir,'app');
  const vector=join(deps,'studio/vector/assets/fonts');
  await mkdir(vector,{recursive:true});
  await mkdir(join(deps,'folio-font'));
  await writeFile(join(deps,'folio-font/OFL.txt'),'Gothic A1');
  const families=['Inter','JetBrainsMono','SourceSans3','SourceSerif4'];
  for (const name of families) await writeFile(join(vector,'OFL-'+name+'.txt'),name);
  await installFonts(resources,deps);
  const notice=file=>readFile(join(resources,'fonts',file),'utf8');
  for (const name of families) assert.equal(await notice('OFL-'+name+'.txt'),name);
  assert.equal(await notice('GothicA1-OFL.txt'),'Gothic A1');
  await rm(join(vector,'OFL-Inter.txt'));
  await assert.rejects(installFonts(resources,deps),{code:'ENOENT'});
});

test('the GPUI build tracks native and Korean font inputs independently from browser assets', async t => {
  const dir=await mkdtemp(join(tmpdir(),'gpui-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entries=['native/src','public/pdfjs/fonts'];
  const stamp=()=>{
    const hash=createHash('sha256');
    for (const entry of entries) addDesktopInput(hash,dir,entry);
    return hash.digest('hex');
  };
  for (const item of ['native/src/main.rs','public/pdfjs/fonts/FolioSans-Regular.ttf','public/studio/frame.html']) {
    const file=join(dir,item);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,'old');
  }
  const first=stamp();
  await writeFile(join(dir,'public/studio/frame.html'),'browser only');
  assert.equal(stamp(),first);
  await writeFile(join(dir,'native/src/main.rs'),'changed');
  const second=stamp();
  assert.notEqual(second,first);
  await writeFile(join(dir,'public/pdfjs/fonts/FolioSans-Regular.ttf'),'changed');
  assert.notEqual(stamp(),second);
});

test('desktop commands start GPUI and the legacy CLI is explicitly named', async () => {
  const {scripts}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
  assert.equal(scripts.desktop,'node scripts/start.mjs --desktop');
  assert.equal(scripts.start,scripts.desktop);
  assert.equal(scripts.dev,scripts.desktop);
  for(const cmd of ['dev','start','desktop']) assert.equal(scripts['pre'+cmd],undefined);
  assert.equal(scripts.web,'node scripts/start.mjs --web');
  assert.equal(scripts['preweb:dev'],'npm run build:assets');
  const {build}=JSON.parse(await readFile(join(root,'src-tauri/tauri.conf.json'),'utf8'));
  assert.equal(build.beforeDevCommand,'npm run web:dev');
  assert.equal(build.beforeBuildCommand,'npm run build:frontend');
  assert.match(scripts['build:frontend'],/\bvite build\b/);
  assert.match(scripts['build:web'],/npm run build:frontend &&/);
  assert.match(scripts['web:dev'],/^vite .*--port 1420\b/);
  for(const entry of ['build','build:native','build:desktop']) assert.equal(scripts[entry],'node scripts/build-desktop.mjs');
  assert.equal(scripts['tauri:compat'],'tauri');
  assert.equal(scripts.tauri,undefined);
  const start=await readFile(join(root,'scripts/start.mjs'),'utf8');
  assert.match(start,/script\('build-desktop\.mjs'\), '--run'/);
  const mac=await readFile(join(root,'scripts/macos/build-app.mjs'),'utf8');
  assert.match(mac,/build-desktop\.mjs/);
  const lock=await readFile(join(root,'native/Cargo.lock'),'utf8');
  assert.match(lock,/^name = "gpui"$/m);
  const shared=[...lock.matchAll(/^source = "git\+https:\/\/github.com\/storytold\/craft-libs[^#"]*#([a-f0-9]{40})"$/gm)];
  assert.ok(shared.length > 0);
  assert.equal(new Set(shared.map(match=>match[1])).size,1, 'link a single revision of craft-libs');
  assert.doesNotMatch(lock,/^name = "(?:tauri|tauri-runtime|wry)"$/m);
});

test('the default launcher forwards project names to GPUI without a web install',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'folio launch-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const start=join(dir,'scripts','start.mjs');
  await mkdir(dirname(start));
  await writeFile(start,await readFile(join(root,'scripts/start.mjs')));
  await writeFile(join(dirname(start),'build-desktop.mjs'),
    'console.log(JSON.stringify(process.argv.slice(2)))');
  const names=['조립품 설계.solidcraft','도면 (1).dxf'];
  for (const args of [names,['--desktop',...names]]) {
    const received=execFileSync(process.execPath,[start,...args],{cwd:dir,encoding:'utf8'});
    assert.deepEqual(JSON.parse(received),['--run',...names]);
  }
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

test('desktop builds only the native editors and headless worker', async () => {
  const build=await readFile(join(root,'scripts/build-desktop.mjs'),'utf8');
  assert.match(build,/installFonts\(resources\)/);
  const validation=build.indexOf("python('check-installer.py'");
  assert.ok(validation>=0 && validation<build.indexOf('await rename(app,previous)'));
  assert.match(build,/LSBackgroundOnly:true/);
  assert.doesNotMatch(build,/wasm-only|[.]ofw|installedStudio|prepare-studio[.]mjs|buildPanels|web\/index/);
  const lock=await readFile(join(root,'native/Cargo.lock'),'utf8');
  for(const id of ['cad','vector','design','fig','grid','word','deck','pdf']){
    assert.ok(lock.includes('name = "'+id+'craft-engine"'));
  }
  assert.doesNotMatch(lock,/^name = "(?:eframe|egui|webkit2gtk|tauri|wry|wasmer|wasmtime)"$/m);
});

test('browser builds without installed packs use current bindings', async t => {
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

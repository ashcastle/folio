import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {checkModule} from '../module-privacy.mjs';
import {linkPlatformNotices,packageKey,reviewKeys,verifyNativeSources} from '../license-targets.mjs';
import {verifyStudioRuntime} from '../studio-runtime.mjs';
import {checkStudioBindings,expected,pins} from '../studio-pins.mjs';
import {verifyStudioSources} from '../studio-sources.mjs';
import {releaseEnvironment} from '../macos/release-env.mjs';

const root=resolve(import.meta.dirname,'../..');

test('Studio comparison cleans up only its own failed preparation',async t=>{
  const tmp=await mkdtemp(resolve(tmpdir(),'folio-compare-test-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const input=resolve(tmp,'inputs');
  const sentinel=resolve(tmp,'folio-upstream-keep');
  await mkdir(input);
  await mkdir(sentinel);
  await writeFile(resolve(input,'keep.txt'),'original');
  const result=spawnSync(process.execPath,[resolve(root,'scripts/prepare-studio.mjs'),'--from',input],{
    encoding:'utf8',env:{...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp}
  });
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/ENOENT.*\.zip/);
  assert.deepEqual((await readdir(tmp)).filter(n=>n.includes('upstream-')),['folio-upstream-keep']);
  assert.equal(await readFile(resolve(input,'keep.txt'),'utf8'),'original');
});

test('Studio bindings retain live language switching and headless access',async()=>{
  for(const id of expected){
    const glue=await readFile(resolve(root,'public/studio',id+'.js'),'utf8');
    checkStudioBindings(id,glue);
    assert.throws(()=>checkStudioBindings(id,pins[id].abi+' officerHeadless'),/officerSetLanguage/);
  }
  assert.throws(()=>checkStudioBindings('grid',pins.grid.abi+' officerSetLanguage'),/officerHeadless/);
  assert.throws(()=>checkStudioBindings('photo',pins.photo.abi+' officerSetLanguage'),/officerRepaint/);
});
const readJSON=async path=>JSON.parse(await readFile(resolve(root,path),'utf8'));

test('the GTK dependency uses the reviewed source and the upstream iterator fix',async()=>{
  verifyNativeSources(root);
  const manifest=await readJSON('vendor/native/glib.json');
  assert.equal(manifest.advisory,'RUSTSEC-2024-0429');
  assert.notEqual(manifest.originalFileSha256,manifest.files[manifest.patchedFile]);
  const cargo=await readFile(resolve(root,'src-tauri/Cargo.toml'),'utf8');
  assert.ok(cargo.includes('glib = { path = "../vendor/native/glib-0.18.5" }'));
  const lock=await readFile(resolve(root,'src-tauri/Cargo.lock'),'utf8');
  const candidates=lock.split('[[package]]').filter(s=>s.includes('name = "glib"'));
  assert.equal(candidates.length,1);
  assert.match(candidates[0],/version = "0\.18\.5"/);
  assert.doesNotMatch(candidates[0],/source = /);
});

test('examine decoded binary strings without reporting the credential',()=>{
  const bad=['/'+'Users/'+'reviewer'+'/work', '/'+'home/'+'builduser'+'/docs',
    '/'+'root/'+'checkout', '/'+'private/'+'tmp/'+'checkout',
    '/'+'tmp/'+'checkout','/'+'var/folders/'+'random','npm'+'_'+'x'.repeat(36),
    'xox'+'b-'+'s'.repeat(24),
    'C:'+'\\Users\\'+'sample\\source','gh'+'p_'+'s'.repeat(34),'sk-'+'proj-'+'z'.repeat(60)];
  for(const item of bad){
    const payload=Buffer.concat([Buffer.from([0,97,115,109,0]),Buffer.from(item),Buffer.from([0])]);
    assert.throws(()=>checkModule('photo',payload),err=>!err.message.includes(item)&&err.message.includes('photo'));
  }
  checkModule('photo',Buffer.from('crates/engine/src/home/view.rs\0quick-mask-'+'x'.repeat(112)));
  checkModule('photo',Buffer.from('greek/root/arg'));
});

test('the public notice summary matches the HWP and optional Studio runtime inventories',async()=>{
  const [notices,hwp]=await Promise.all(['THIRD_PARTY_NOTICES.md','vendor/rhwp/RUNTIME-NOTICES.txt'].map(name=>readFile(resolve(root,name),'utf8')));
  const [sources,licenses]=hwp.split('License and attribution texts');
  const packages=sources.split('Registry packages').at(-1).split('https://static.crates.io/crates/').length-1;
  const texts=licenses.match(/^---- \[[0-9a-f]{16}\] ----$/gm)?.length;
  assert.ok(packages>0 && texts>0);
  assert.ok(notices.includes(`cover ${packages} registry versions`));
  assert.ok(notices.includes(`${texts} distinct texts`));
  const counts=await verifyStudioRuntime();
  assert.ok(notices.includes(`${counts.crates} locked registry package versions, ${counts.vendored} embedded records and ${counts.texts} distinct notice texts`));
  assert.ok(notices.includes(`${counts.mpl} MPL source archives`));
});

test('encoded Rust mappings keep spaces, original flags and the disposable checkout',()=>{
  const checkout=resolve(root,'work area');
  const env=releaseEnvironment({CARGO_ENCODED_RUSTFLAGS:'-C\x1flink-args=-w'},[[checkout,'/build/sources']]);
  const args=env.CARGO_ENCODED_RUSTFLAGS.split('\x1f');
  assert.deepEqual(args.slice(0,2),['-C','link-args=-w']);
  assert.ok(args.includes('--remap-path-prefix='+checkout+'=/build/sources'));
});

test('Korean TSV labels use only escapes the packaged readers accept',async()=>{
  // Check the JSON strings after decoding. A Rust source spelling such as
  // \" is invalid in the TSV. Quotation marks must appear unescaped there.
  const field=/^(?:[^\\\t\n\r]|\\[nt\\])+$/u;
  for(const id of ['ani','cad','deck','film','pdf','photo','texture']){
    const catalog=await readJSON('engines/studio/frame/ko/'+id+'.json');
    for(const [source,label] of Object.entries(catalog)){
      assert.match(source,field,id+' source '+source);
      assert.match(label,field,id+' translation of '+source);
    }
  }
});

test('Studio evidence is complete even when no packs are installed',async()=>{
  assert.deepEqual(await verifyStudioSources(),{inputs:25,dependencies:50,texts:28});
});

test('verify selected Rust crates, license texts and corresponding source files',async()=>{
  const book=await readJSON('engines/studio/runtime-dependencies.json');
  assert.deepEqual(await verifyStudioRuntime(book),{engines:17,crates:762,vendored:17,texts:379,mpl:36});
  const badPatch=structuredClone(book);
  badPatch.engines.pdf.patchSha256='0'.repeat(64);
  await assert.rejects(verifyStudioRuntime(badPatch),/pdf/);
  const badMpl=structuredClone(book);
  delete badMpl.mpl['imbl-7.0.2.crate'];
  await assert.rejects(verifyStudioRuntime(badMpl),/MPL/);
  const badNotice=structuredClone(book);
  badNotice.registry['serde-1.0.230'].notices={};
  await assert.rejects(verifyStudioRuntime(badNotice),/serde/);
});

test('use only version-matched optional platform license texts',async()=>{
  const lock=await readJSON('package-lock.json'),upstream=await readJSON('public/third-party/upstream/provenance.json');
  const supplements=linkPlatformNotices(upstream,lock);
  const parent='@resvg/resvg-js';
  const pkg=lock.packages['node_modules/'+parent];
  for(const platform of ['darwin-x64','linux-x64-gnu','win32-x64-msvc']){
    assert.equal(supplements[packageKey('npm',parent+'-'+platform,pkg.version)].platformParent,parent);
  }
  lock.packages['node_modules/'+parent+'-win32-x64-msvc'].version='9.9.9';
  assert.throws(()=>linkPlatformNotices(upstream,lock),/Unexpected optional package/);
});

test('keep review mandatory for eligible targets and every new flag',()=>{
  const resvg='@resvg/resvg-js',variant=resvg+'-win32-x64-msvc',version='2.6.2';
  const lock={packages:{['node_modules/'+resvg]:{optionalDependencies:{[variant]:version}}}};
  const apple=packageKey('cargo','objc2','0.6.5');
  const common=packageKey('cargo','selectors','0.38.0');
  const pending={keys:[apple,common],appleOnly:[apple]};
  const cargo=[{name:'selectors',version:'0.38.0'}];
  const report={entries:[{key:common,ecosystem:'cargo'}],target:'x86_64-pc-windows-msvc',
    omitted:[{optional:true,path:'node_modules/'+variant,version}]};
  assert.deepEqual(reviewKeys(pending,report,cargo,lock),[common]);
  assert.throws(()=>reviewKeys(pending,{...report,target:'aarch64-apple-darwin'},cargo,lock),/missing review/);
  assert.throws(()=>reviewKeys(pending,{...report,entries:[]},cargo,lock),/Missing target/);
  assert.throws(()=>reviewKeys(pending,{...report,omitted:[]},cargo,lock),/Unaccounted platform/);
  assert.throws(()=>reviewKeys(pending,{...report,entries:[...report.entries,{key:'npm/unreviewed-1',noticeReview:'new'}]},cargo,lock),/Unreviewed/);
  assert.throws(()=>reviewKeys(pending,{...report,entries:[...report.entries,{key:apple,ecosystem:'cargo'}]},cargo,lock),/outside target/);
});

test('CI stays read-only with immutable actions and no release or secret step',async()=>{
  const workflow=await readFile(resolve(root,'.github/workflows/ci.yml'),'utf8');
  assert.match(workflow,/permissions:\s+contents: read/);
  assert.match(workflow,/persist-credentials: false/);
  assert.doesNotMatch(workflow,/pull_request_target|secrets\.|write-all|gh release|actions\/upload-artifact/);
  const actions=[...workflow.matchAll(/^\s*-\s+uses:\s*(\S+)/gm)].map(m=>m[1]);
  assert.ok(actions.length>=3);
  for(const action of actions)assert.match(action,/^actions\/[\w-]+@[0-9a-f]{40}$/);
});

test('a preview build cannot replace the license evidence of the release it is testing',async t=>{
  const dir=await mkdtemp(resolve(tmpdir(),'folio-build-evidence-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(resolve(dir,'scripts'));
  const plugin=resolve(dir,'scripts/runtime-license-evidence.mjs');
  await copyFile(resolve(root,'scripts/runtime-license-evidence.mjs'),plugin);
  await writeFile(resolve(dir,'package-lock.json'),'{}');
  const {runtimeLicenseEvidence}=await import(pathToFileURL(plugin).href);
  for(const [surface,target] of Object.entries({app:'dist',hwp:'public/rhwp',spreadsheet:'public/spreadsheet'})){
    const path='compliance/runtime-'+surface+'.json';
    const evidence=resolve(dir,'public',path);
    const build=async (out,source)=>{
      const dest=resolve(dir,out);
      const output={dir:dest},bundle={'main.js':{type:'asset',source}};
      await mkdir(resolve(dest,'compliance'),{recursive:true});
      const instance=runtimeLicenseEvidence(surface);
      instance.generateBundle.call({emitFile:item=>{bundle[item.fileName]=item;}},output,bundle);
      await writeFile(resolve(dest,'main.js'),source);
      instance.writeBundle(output,bundle);
      return readFile(resolve(dest,path),'utf8');
    };
    const release=await build(target,'original');
    assert.equal(await readFile(evidence,'utf8'),release);
    assert.notEqual(await build('preview','changed'),release);
    assert.equal(await readFile(evidence,'utf8'),release);
  }
});

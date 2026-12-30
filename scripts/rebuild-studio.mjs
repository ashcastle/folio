// Developer build for the pinned *source* tree, never run during installation.
// Uses disposable checkouts under <work>/repos. Ordinary app builds are offline
// and verify the shipped packs through prepare-studio.mjs instead.
import {execFileSync} from 'node:child_process';
import {cp,mkdir,stat,writeFile,readFile,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pins,expected,backported,integratedChrome,digest,engineStamp,root} from './studio-pins.mjs';
import {checkStudioBuild} from './studio-variants.mjs';
import {releaseEnvironment} from './macos/release-env.mjs';

const [mode,scratch,...selected]=process.argv.slice(2);
if(!['--check','--prepare','--build','--compile'].includes(mode)||!scratch)throw Error('Usage: node scripts/rebuild-studio.mjs --check|--prepare|--compile|--build WORK [word photo ...]');
const work=resolve(scratch),repos=join(work,'repos');
const tools=selected.length?selected:expected;
if(!tools.every(n=>expected.includes(n))||new Set(tools).size!==tools.length)throw Error('Expected distinct engine names from engines/studio/sources.json');
if(mode==='--build')await checkStudioBuild(tools);
const env=releaseEnvironment({
  ...process.env,RUSTUP_TOOLCHAIN:'1.100.0',CARGO_PROFILE_RELEASE_OPT_LEVEL:'s',
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS:'16',CARGO_PROFILE_RELEASE_DEBUG:'0',
  CARGO_TARGET_DIR:resolve(process.env.CARGO_TARGET_DIR||join(work,'targets')),
  CARGO_BUILD_JOBS:process.env.CARGO_BUILD_JOBS||'3',PYTHONDONTWRITEBYTECODE:'1',
  BINARYEN_CORES:process.env.BINARYEN_CORES||'2'
},[[work,'/build/engines']]);
for(const k of ['CRAFT_I18N_DIR','CRAFT_I18N_REQUIRED','CRAFT_FONTS_DIR','CRAFT_FONTS_REQUIRED'])delete env[k];
const capture=(exe,...args)=>execFileSync(exe,args,{encoding:'utf8',env}).trim();
const run=(exe,args,options={})=>execFileSync(exe,args,{cwd:root,stdio:'inherit',env,...options});
// Keep Python and the host-side lighting generator under the same pinned environment.
const python=env.OFFICER_PYTHON||(process.platform==='win32'?'python':'python3');
const patch=(name,...args)=>run(python,['-X','utf8','-B',join(root,'engines/studio',name),...args]);
const binaryen=process.env.WASM_OPT||join(work,'binaryen-version_134.a/bin/wasm-opt');
// Preparing native tests applies the same reviewed source changes without compiling WASM.
if(mode!=='--prepare'){
  if(!capture('rustc','--version').startsWith('rustc 1.100.0 '))throw Error('Install Rust 1.100.0');
  if(!capture(binaryen,'--version').startsWith('wasm-opt version 134 '))throw Error('Expected Binaryen 134');
  if(!capture('rustup','target','list','--installed').split('\n').includes('wasm32-unknown-unknown'))throw Error('Install wasm32-unknown-unknown');
}
const adapters={
  'adapt.py':['photo','texture','film','effect','sound','cad','solid'],
  'extend.py':['vector','fig','design','ani','material','light'],
  'documents.py':['word','grid','deck','pdf'],
};
const checkTree=(repo,rev,clean)=>{
  if(capture('git','-C',repo,'rev-parse','HEAD')!==rev)throw Error('Wrong commit at '+repo);
  if(clean&&capture('git','-C',repo,'status','--porcelain','--untracked-files=normal'))throw Error('Use a new disposable clean checkout at '+repo);
};
const plan=[];
for(const id of tools){
  const pin=pins[id],repo=join(repos,id);
  const adapter=Object.keys(adapters).find(a=>adapters[a].includes(id));
  if(!adapter)throw Error('No adapter for '+id);
  checkTree(repo,pin.revision,true);
  const bindgen=join(work,'bindgen-'+pin.bindgen);
  if(mode!=='--prepare'&&capture(bindgen,'--version')!=='wasm-bindgen '+pin.bindgen)throw Error('Wrong wasm-bindgen for '+id);
  const extra={};
  // Solid's embedded QuickJS requires a C compiler with a WASM backend.
  // Respect explicit cross tools. Do not replace the host compiler for Cargo.
  if(id==='solid' && process.platform==='darwin' && (mode==='--compile'||mode==='--build')){
    // A system clang can advertise wasm32 while llvm-ar on PATH is an
    // unusable shim. Prefer a working LLVM pair, scoped to the WASM target.
    const llvm=['/opt/homebrew/opt/llvm/bin/','/usr/local/opt/llvm/bin/'];
    let cc=env['CC_wasm32-unknown-unknown']||env.CC_wasm32_unknown_unknown||env.TARGET_CC;
    if(!cc){
      cc=[env.CC,...llvm.map(dir=>dir+'clang'),'clang'].filter(Boolean).find(bin=>{
        try{return /\bwasm32\b/.test(capture(bin,'--print-targets'));}catch{return false;}
      });
      if(!cc)throw Error('Solid requires Clang with wasm32 support. Set CC_wasm32_unknown_unknown to a suitable LLVM clang.');
      extra.CC_wasm32_unknown_unknown=cc;
    }
    if(!env.AR_wasm32_unknown_unknown&&!env['AR_wasm32-unknown-unknown']&&!env.TARGET_AR){
      const local=cc.endsWith('/clang')?[cc.slice(0,-5)+'llvm-ar']:[];
      // rustup's llvm-tools-preview also supplies a matching archiver.
      const rustAr=join(capture('rustc','--print','target-libdir'),'..','bin','llvm-ar');
      const ar=[...local,...llvm.map(dir=>dir+'llvm-ar'),rustAr,'llvm-ar'].find(bin=>{
        try{return /\bLLVM\b/i.test(capture(bin,'--version'));}catch{return false;}
      });
      if(ar)extra.AR_wasm32_unknown_unknown=ar;
    }
  }
  if(pin.pkcs7)checkTree(join(repos,'pkcs7'),pin.pkcs7,true);
  if(pin.dwg)checkTree(join(repos,'dwg'),pin.dwg,true);
  if(pin.translations){
    const translations=join(repos,'lang-'+id);
    checkTree(translations,pin.translations,true);
    if((await readFile(join(repo,'craft-i18n.rev'),'utf8')).trim()!==pin.translations)throw Error('Wrong translation revision for '+id);
    // Deck ships only the shared Korean catalog at this revision. Folio
    // contributes the product catalog in the disposable translation tree.
    await stat(join(translations,'locales/ko',id==='deck'?'common.tsv':id+'craft.tsv'));
    extra.CRAFT_I18N_REQUIRED='1';extra.CRAFT_I18N_DIR=translations;
  }
  const profile=pin.profile??(['photo','texture'].includes(id)?'wasm-release':'release');
  if(!['release','web-release','wasm-release'].includes(profile))throw Error('Unknown WebAssembly profile for '+id);
  const source=id+'craft'+(id==='ani'?'':['effect','film','light'].includes(id)?'_web':'-web');
  const target=id+'craft-web';
  const pkg=id==='ani'?['-p','anicraft','--bin','anicraft']:['-p',target];
  plan.push({id,pin,repo,adapter,extra,profile,source,target,pkg,bindgen});
  console.log(id,pin.version,pin.revision,adapter,profile);
}
if(mode==='--check')process.exit(0);
const out=join(work,'bindgen');
await mkdir(out,{recursive:true});
for(const {id,pin,repo,adapter,extra,profile,source,target,pkg,bindgen} of plan){
  const dest=join(out,id);
  // Never mix two generations of glue or optimizer output.
  if(mode!=='--prepare')await mkdir(dest);
  const inputs=await engineStamp(id);
  // Backports include the native regression cases. Apply to the exact pin,
  // before any Folio-specific command or window integration alters the context.
  if(backported.includes(id))run('git',['apply','--whitespace=error',join(root,'engines/studio/backports',id+'.patch')],{cwd:repo});
  patch(adapter,id,repo);
  if(['word','pdf','grid'].includes(id))patch('office-ui.py',id,repo);
  if(id==='word'||id==='deck')patch(id+'-shape.py',repo);
  if(id==='solid'){
    patch('solid-web.py',repo);
    patch('solid-pipelines/apply.py',repo);
    patch('solid-pipelines/bake.py',repo);
    patch('solid-web-oit.py',repo);
  }
  if(id==='texture'){
    patch('texture-pipelines/apply.py',repo);
    patch('texture-icons.py',repo);
  }
  if(id==='effect'||id==='film')patch(id+'-pipelines/apply.py',repo);
  if(id==='deck')patch('deck-panels.py',repo);
  if(pin.panels)patch('panels.py',id,repo);
  if(integratedChrome.includes(id))patch('shell.py',id,repo);
  if(id==='solid')patch('solid-icons.py',repo);
  if(pin.dwg)patch('cad-dwg.py',repo,join(repos,'dwg'));
  if(pin.pkcs7){
    // A second manifest in the same revision pins the same dependency to a
    // pre-release. Apply both dependency updates to the isolated build only.
    const tree=join(repos,'pkcs7');
    const dest=join(repo,'crates/officer-pkcs7');
    await cp(join(tree,'crates/pkcs7'),dest,{recursive:true,force:false,errorOnExist:true});
  }
  // Keep the pinned source revision and record the reviewed WASM dependencies separately.
  // The CAD adapter rewrites the DWG workspace first. All updates must apply without fuzz.
  run('git',['apply','--whitespace=error',join(root,'engines/studio/dependencies',id+'.patch')],{cwd:repo});
  // Verify that adapters extended the backported sources. A hook that
  // rebuilds one of these files from HEAD would silently remove prior fixes.
  if(backported.includes(id))run('git',['apply','--reverse','--check',join(root,'engines/studio/backports',id+'.patch')],{cwd:repo});
  if(mode==='--prepare')continue;
  run('cargo',['build','--locked','--profile',profile,'--target','wasm32-unknown-unknown',...pkg],{cwd:repo,env:{...env,...extra}});
  run(bindgen,['--target','web','--no-typescript','--out-name',target,'--out-dir',dest,join(env.CARGO_TARGET_DIR,'wasm32-unknown-unknown',profile,source+'.wasm')]);
  const wasm=join(dest,target+'_bg.wasm');
  run(binaryen,[wasm,'-Os','--strip-debug','--strip-producers','-o',wasm+'.optimizing']);
  await rename(wasm+'.optimizing',wasm+'.small');
  if(inputs!==await engineStamp(id))throw Error('Adapter changed while building '+id);
  const result={id,inputs,bindgen:pin.bindgen,wasm:digest(await readFile(wasm+'.small')),glue:digest(await readFile(join(dest,target+'.js')))};
  await writeFile(join(dest,'officer-build.json'),JSON.stringify(result,null,2)+'\n');
}
if(mode==='--compile'||mode==='--prepare')process.exit(0);
run(process.execPath,['scripts/adapt-studio.mjs',out,...tools]);
run(process.execPath,['scripts/prepare-studio.mjs','--full']);

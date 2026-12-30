// Every desktop entry point builds the GPUI binary. The browser and Android
// builds have their own asset pipelines and do not participate in this bundle.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {root, expected, digest} from './studio-pins.mjs';
import {installedStudio} from './studio-variants.mjs';
import {desktopEnvironment,desktopPlatform} from './desktop-environment.mjs';
import {nativeNotices} from './desktop-notices.mjs';
import {stripDesktop} from './desktop-strip.mjs';
import {addDesktopInput,buildPanels} from './desktop-assets.mjs';
import {releaseEnvironment} from './macos/release-env.mjs';
import {python} from './python.mjs';

const os = desktopPlatform();
const mac = os==='macos';
const args = process.argv.slice(2);
const start = args.includes('--run');
const wasmOnly = args.includes('--wasm-only');
const paths = args.filter(s=>s!=='--run' && s!=='--wasm-only');
if (paths.some(s=>s.startsWith('-')) || (paths.length && !start)) {
  throw Error('Usage: node scripts/build-desktop.mjs [--wasm-only] [--run [files…]]');
}
const native = join(root,'native');
const target = resolve(process.env.CARGO_TARGET_DIR || join(native,'target'));
const architecture = process.env.CARGO_BUILD_TARGET || '';
if (start && os==='windows' && process.platform!=='win32') {
  throw Error('Use npm run build:desktop to stage Windows files when cross-compiling.');
}
const release = join(target,architecture,'release');
const location = join(release,'bundle',os);
const app = join(location,mac ? 'Folio.app' : 'Folio');
const ext = os==='windows' ? '.exe' : '';
const binary = 'folio-desktop'+ext;
const helper = 'folio-solid'+ext;
const binDir = dir => mac ? join(dir,'Contents/MacOS') : dir;
const resourceDir = dir => mac ? join(dir,'Contents/Resources') : join(dir,'resources');
const modelerBundle = dir => mac ? join(dir,'Contents/Helpers/Folio 3D.app') : dir;
const modelerPath = dir => join(binDir(modelerBundle(dir)),helper);
const env = {...desktopEnvironment(), CARGO_TARGET_DIR:target, PYTHONDONTWRITEBYTECODE:'1'};
if (mac && (architecture==='x86_64-apple-darwin' || process.arch==='x64')) {
  env.MACOSX_DEPLOYMENT_TARGET ??= '11.0';
}
const releaseEnv = releaseEnvironment(env);
const run = (exe,argv,environment=env,cwd=root) =>
  execFileSync(exe,argv,{env:environment,cwd,stdio:'inherit'});
const script = (file,...flags) => run(process.execPath,[join(root,'scripts',file),...flags]);
const json = async file=>JSON.parse(await readFile(file,'utf8'));
const {version,desktopBuild:build} = await json(join(root,'package.json'));
const {identifier,fileAssociations} = await json(join(native,'desktop.json'));
const packs = join(root,'vendor/studio');
const studio = (await readdir(packs)).some(file=>file.endsWith('.ofw'));
const solid = studio && !wasmOnly;
const stamp = join(location,'gpui-inputs.txt');

// Only the interactive launcher can reuse a completed local bundle. Release
// builds always check sources and engine bytes, and always stage a new bundle.
function inputs() {
  const hash=createHash('sha256').update(JSON.stringify([os,process.arch,architecture,solid,process.versions.node]));
  const visit=name=>addDesktopInput(hash,root,name);
  for (const item of ['package.json','package-lock.json','index.html','vite.config.ts','LICENSE','THIRD_PARTY_NOTICES.md','src','public',
    'scripts','spreadsheet','native/src','native/art','native/build.rs','native/Cargo.toml','native/Cargo.lock',
    'native/desktop.json','src-tauri/icons','engines/studio','vendor/compliance/mpl','vendor/native/gpui','vendor/rhwp','vendor/studio','vendor/studio.json']) {
    visit(item);
  }
  // The GPUI and compatibility hosts share these Rust import validators.
  for (const name of ['document_import','document_import/legacy','native_conversion','office_package','presentation_import']) {
    visit('src-tauri/src/' + name + '.rs');
  }
  return hash.digest('hex');
}
async function cached() {
  if (!start || !existsSync(stamp) || !existsSync(join(binDir(app),binary))
    || !existsSync(join(resourceDir(app),'web/index.html'))
    || (solid && !existsSync(modelerPath(app)))) return false;
  return await readFile(stamp,'utf8')===inputs();
}
async function signMacApp(dir,meta) {
  await mkdir(resourceDir(dir),{recursive:true});
  await copyFile(join(root,'src-tauri/icons/icon.icns'),join(resourceDir(dir),'Folio.icns'));
  const plist=join(dir,'Contents/Info.plist');
  await writeFile(plist,JSON.stringify(meta));
  run('plutil',['-convert','xml1',plist]);
  run('codesign',['--force','--sign','-','--timestamp=none',dir]);
  run('codesign',['--verify','--deep','--strict','-R=identifier "'+meta.CFBundleIdentifier+'"',dir]);
}

async function macBundle(dir) {
  const program=join(binDir(dir),binary);
  const info=execFileSync('xcrun',['vtool','-show-build',program],{encoding:'utf8',env});
  const minimum=/\bminos\s+(\d+(?:\.\d+){1,2})/.exec(info)?.[1];
  if (!minimum || !/^\d+\.\d+\.\d+$/.test(version) || !/^\d+(?:\.\d+){0,2}$/.test(build)) {
    throw Error('Invalid Folio version or macOS deployment target');
  }
  const meta = {
    CFBundleIconFile:'Folio.icns', CFBundlePackageType:'APPL',
    CFBundleDevelopmentRegion:'ko', CFBundleLocalizations:['ko','en'], CFBundleInfoDictionaryVersion:'6.0',
    CFBundleShortVersionString:version, CFBundleVersion:build, LSMinimumSystemVersion:minimum,
    NSHighResolutionCapable:true, NSPrincipalClass:'NSApplication',
  };
  // Verify the staged engine before signing the nested app. Keep file
  // associations on the GPUI host so Finder never opens a second handler.
  if (solid) {
    run('codesign',['--verify','--strict',modelerPath(dir)]);
    await signMacApp(modelerBundle(dir),{
      ...meta, CFBundleDisplayName:'Folio 3D', CFBundleName:'Folio 3D',
      CFBundleExecutable:helper, CFBundleIdentifier:identifier+'.model',
    });
  }
  await signMacApp(dir,{
    ...meta, CFBundleDisplayName:'Folio', CFBundleName:'Folio', CFBundleExecutable:binary,
    CFBundleIdentifier:identifier,
    CFBundleDocumentTypes:fileAssociations.map(item=>({
      CFBundleTypeName:item.name, CFBundleTypeExtensions:item.ext, CFBundleTypeRole:item.role,
      LSHandlerRank:item.rank,
      ...(item.mimeTypes || item.mimeType) && {CFBundleTypeMIMETypes:item.mimeTypes ?? [item.mimeType]},
    })),
  });
}

async function assemble() {
  run('cargo',['--version']);
  script('native-art.mjs','--check');
  python('prepare-native.py');
  script('prepare-studio.mjs',studio?'--full':'--allow-missing');
  // The installer job exercises the same release build on older CPUs.
  // Keep the test executable out of the distributed application.
  const targets = ['--bin','folio-desktop'];
  if (env.FOLIO_BUILD_LOAD_PROBE === '1') targets.push('--example','studio_load');
  run('cargo',['build','--locked','--release',...targets],releaseEnv,native);
  if (solid) script('macos/build-solid.mjs');
  const panels = join(target,architecture,'panels');
  await buildPanels(panels);
  await mkdir(location,{recursive:true});
  const stage=await mkdtemp(join(location,'.gpui-'));
  const dir=join(stage,basename(app)), resources=resourceDir(dir), bin=binDir(dir);
  try {
    await mkdir(bin,{recursive:true});
    await mkdir(resources,{recursive:true});
    await copyFile(join(release,binary),join(bin,binary));
    stripDesktop(join(bin,binary),env,architecture,mac?'darwin':os==='windows'?'win32':'linux');
    for (const name of ['LICENSE','THIRD_PARTY_NOTICES.md']) await copyFile(join(root,name),join(resources,name));
    await cp(join(panels,'web'),join(resources,'web'),{recursive:true});
    await nativeNotices(resources,env);
    if (solid) {
      const source=join(target,'solid',architecture,'release');
      script('macos/build-solid.mjs','--verify');
      const dest=modelerPath(dir);
      await mkdir(dirname(dest),{recursive:true});
      await copyFile(join(source,helper),dest);
      await cp(join(source,'folio-solid-notices'),join(resources,'folio-solid-notices'),{recursive:true});
    }
    if (studio) {
      const {manifest:{files}}=await installedStudio();
      await mkdir(join(resources,'studio'));
      for (const id of expected) {
        const name=id+'.ofw';
        const data=await readFile(join(packs,name));
        if (digest(data)!==files['vendor/studio/'+name]) throw Error('Unexpected engine: '+id);
        await writeFile(join(resources,'studio',name),data);
      }
    }
    if (mac) await macBundle(dir);
    else await copyFile(join(root,os==='windows'?'src-tauri/icons/icon.ico':'src-tauri/icons/128x128@2x.png'),
      join(resources,os==='windows'?'Folio.ico':'Folio.png'));
    const previous=join(stage,'previous');
    const stampValue=inputs();
    if (existsSync(app)) {
      if (!(await lstat(app)).isDirectory() || !(await lstat(join(binDir(app),binary))).isFile()) {
        throw Error('Unexpected existing build destination: '+app);
      }
      await rename(app,previous);
    }
    try {await rename(dir,app);}
    catch (error) {
      if (existsSync(previous)) await rename(previous,app);
      throw error;
    }
    await writeFile(stamp,stampValue);
  } finally {
    await rm(stage,{recursive:true,force:true,maxRetries:3});
  }
}
if (!await cached()) await assemble();
console.log('Folio GPUI',app);
if (start) run(join(binDir(app),binary),paths.map(file=>resolve(file)),env,dirname(app));

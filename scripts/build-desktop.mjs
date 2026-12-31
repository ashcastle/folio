// Every desktop entry point builds the GPUI binary. The browser and Android
// builds have their own asset pipelines and do not participate in this bundle.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile, cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {root} from './studio-pins.mjs';
import {desktopEnvironment,desktopPlatform} from './desktop-environment.mjs';
import {nativeNotices} from './desktop-notices.mjs';
import {desktopBuildArgs,stripDesktop} from './desktop-strip.mjs';
import {addDesktopInput,desktopFontEnvironment,installFonts} from './desktop-assets.mjs';
import {releaseEnvironment} from './macos/release-env.mjs';
import {python} from './python.mjs';

const os = desktopPlatform();
const mac = os==='macos';
const args = process.argv.slice(2);
const start = args.includes('--run');
const paths = args.filter(s=>s!=='--run');
if (paths.some(s=>s.startsWith('-')) || (paths.length && !start)) {
  throw Error('Usage: node scripts/build-desktop.mjs [--run [files…]]');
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
// Give the vector editor its bundled fonts on other machines, too. A
// development font directory under Cargo's OUT_DIR is private to the builder.
const releaseEnv = releaseEnvironment(desktopFontEnvironment(env));
const run = (exe,argv,environment=env,cwd=root) =>
  execFileSync(exe,argv,{env:environment,cwd,stdio:'inherit'});
const script = (file,...flags) => run(process.execPath,[join(root,'scripts',file),...flags]);
const json = async file=>JSON.parse(await readFile(file,'utf8'));
const {version,desktopBuild:build} = await json(join(root,'package.json'));
const {identifier,fileAssociations} = await json(join(native,'desktop.json'));
const stamp = join(location,'gpui-inputs.txt');

// Only the interactive launcher can reuse a completed local bundle. Release
// builds always check sources and engine bytes, and always stage a new bundle.
function inputs() {
  const hash=createHash('sha256').update(JSON.stringify([os,process.arch,architecture,process.versions.node]));
  const visit=name=>addDesktopInput(hash,root,name);
  for (const item of ['package.json','LICENSE','THIRD_PARTY_NOTICES.md','scripts','public/pdfjs/fonts',
    'native/src','native/art','engines/studio/dependencies/solid-icons.json','native/patches','native/build.rs','native/Cargo.toml','native/Cargo.lock',
    'src/ui-labels.ts','src/ui-messages.ts',
    'native/desktop.json','src-tauri/icons','engines/studio/native-solid','engines/studio/provenance.json',
    'engines/studio/sources.json','vendor/native/gpui','vendor/rhwp']) {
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
    || !existsSync(join(resourceDir(app),'fonts/FolioSans-Regular.ttf'))
    || !existsSync(modelerPath(app))) return false;
  return await readFile(stamp,'utf8')===inputs();
}
async function signMacApp(dir,meta) {
  await mkdir(resourceDir(dir),{recursive:true});
  await copyFile(join(root,'src-tauri/icons/icon.icns'),join(resourceDir(dir),'Folio.icns'));
  const plist=join(dir,'Contents/Info.plist');
  await writeFile(plist,JSON.stringify(meta));
  run('plutil',['-convert','xml1',plist]);
  const signature=['--force','--sign','-','--timestamp=none'];
  // Only the host can start an explicit recording. The modeler never requests input.
  if (meta.NSMicrophoneUsageDescription) {
    const rights=join(dirname(dir),'audio-input.plist');
    await writeFile(rights,JSON.stringify({'com.apple.security.device.audio-input':true}),{flag:'wx'});
    try {
      run('plutil',['-convert','xml1',rights]);
      run('codesign',[...signature,'--entitlements',rights,dir]);
    } finally { await rm(rights,{force:true}); }
  } else run('codesign',[...signature,dir]);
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
  {
    run('codesign',['--verify','--strict',modelerPath(dir)]);
    await signMacApp(modelerBundle(dir),{
      ...meta, CFBundleDisplayName:'Folio 3D', CFBundleName:'Folio 3D',
      CFBundleExecutable:helper, CFBundleIdentifier:identifier+'.model', LSBackgroundOnly:true,
    });
  }
  await signMacApp(dir,{
    ...meta, CFBundleDisplayName:'Folio', CFBundleName:'Folio', CFBundleExecutable:binary,
    CFBundleIdentifier:identifier,
    NSMicrophoneUsageDescription:'오디오 편집에서 녹음 버튼을 눌렀을 때 소리를 새 트랙에 녹음합니다.',
    CFBundleDocumentTypes:fileAssociations.map(item=>({
      CFBundleTypeName:item.name, CFBundleTypeExtensions:item.ext, CFBundleTypeRole:item.role,
      LSHandlerRank:item.rank,
      ...(item.mimeTypes || item.mimeType) && {CFBundleTypeMIMETypes:item.mimeTypes ?? [item.mimeType]},
    })),
  });
}

async function assemble() {
  // A checkout may change while compiling a cold build. A later launch must
  // see that change even if the previous build happened to finish successfully.
  const stampValue=inputs();
  run('cargo',['--version']);
  script('native-art.mjs','--check');
  python('prepare-native.py');
  run('cargo',desktopBuildArgs('folio-desktop',['--locked'],releaseEnv),releaseEnv,native);
  script('macos/build-solid.mjs');
  await mkdir(location,{recursive:true});
  const stage=await mkdtemp(join(location,'.gpui-'));
  const dir=join(stage,basename(app)), resources=resourceDir(dir), bin=binDir(dir);
  try {
    await mkdir(bin,{recursive:true});
    await mkdir(resources,{recursive:true});
    await copyFile(join(release,binary),join(bin,binary));
    stripDesktop(join(bin,binary),env,architecture,mac?'darwin':os==='windows'?'win32':'linux');
    for (const name of ['LICENSE','THIRD_PARTY_NOTICES.md']) await copyFile(join(root,name),join(resources,name));
    await installFonts(resources);
    await nativeNotices(resources,env);
    {
      const source=join(target,'solid',architecture,'release');
      script('macos/build-solid.mjs','--verify');
      const dest=modelerPath(dir);
      await mkdir(dirname(dest),{recursive:true});
      await copyFile(join(source,helper),dest);
      await cp(join(source,'folio-solid-notices'),join(resources,'folio-solid-notices'),{recursive:true});
    }
    if (mac) await macBundle(dir);
    else {
      await copyFile(join(root,os==='windows'?'src-tauri/icons/icon.ico':'src-tauri/icons/128x128@2x.png'),
        join(resources,os==='windows'?'Folio.ico':'Folio.png'));
      // Inspect the actual linked binaries, including optional Windows
      // print imports, before replacing a working local installation.
      const cpu=architecture ? architecture.split('-')[0] : process.arch;
      const arch=({x86_64:'x64',aarch64:'arm64'})[cpu] || cpu;
      python('check-installer.py',[dir,'--platform',os,'--arch',arch]);
    }
    const previous=join(stage,'previous');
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

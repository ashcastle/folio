// Build the standalone GPUI editor without replacing Folio or its file associations.
import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {root} from '../studio-pins.mjs';
import {releaseEnvironment} from './release-env.mjs';

if(process.platform!=='darwin')throw Error('네이티브 편집기는 macOS에서 빌드하세요.');
const cwd=join(root,'native');
const target=resolve(process.env.CARGO_TARGET_DIR||join(cwd,'target'));
const env={...releaseEnvironment({...process.env,CARGO_TARGET_DIR:target}),PYTHONDONTWRITEBYTECODE:'1'};
const run=(cmd,args)=>execFileSync(cmd,args,{env,cwd,stdio:'inherit'});
run(process.execPath,[join(root,'scripts/native-art.mjs'),'--check']);
run('python3',['-B',join(root,'scripts/prepare-native.py')]);
run('cargo',['build','--locked','--release','--bin','folio-desktop']);
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const build=JSON.parse(readFileSync(join(root,'src-tauri/tauri.conf.json'),'utf8')).bundle.macOS.bundleVersion;
if(!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+(?:\.\d+){0,2}$/.test(build))throw Error('배포 버전을 확인하세요.');
const binary=join(target,'release/folio-desktop');
const info=execFileSync('xcrun',['vtool','-show-build',binary],{encoding:'utf8',env});
const minimum=/\bminos\s+(\d+(\.\d+){1,2})/.exec(info)?.[1];
if(!minimum)throw Error('macOS 최소 버전을 확인하지 못했습니다.');
const parent=join(target,'release/bundle/macos'),destination=join(parent,'Folio Rust.app');
mkdirSync(parent,{recursive:true});
const dir=mkdtempSync(join(parent,'.folio-native-'));
try{
  const app=join(dir,basename(destination)),contents=join(app,'Contents');
  mkdirSync(join(contents,'MacOS'),{recursive:true});mkdirSync(join(contents,'Resources'));
  copyFileSync(binary,join(contents,'MacOS/folio-desktop'));
  copyFileSync(join(root,'src-tauri/icons/icon.icns'),join(contents,'Resources/Folio.icns'));
  for(const name of ['LICENSE','THIRD_PARTY_NOTICES.md'])copyFileSync(join(root,name),join(contents,'Resources',name));
  const meta={
    CFBundleDisplayName:'Folio Rust', CFBundleName:'Folio Rust', CFBundleExecutable:'folio-desktop',
    CFBundleIdentifier:'com.estimate.folio.native', CFBundleIconFile:'Folio.icns',
    CFBundlePackageType:'APPL',CFBundleDevelopmentRegion:'ko',CFBundleInfoDictionaryVersion:'6.0',
    CFBundleShortVersionString:version,CFBundleVersion:build,LSMinimumSystemVersion:minimum,
    NSHighResolutionCapable:true,NSPrincipalClass:'NSApplication',
  };
  const plist=join(contents,'Info.plist');
  writeFileSync(plist,JSON.stringify(meta));
  run('plutil',['-convert','xml1',plist]);
  run('codesign',['--force','--sign','-','--timestamp=none',app]);
  run('codesign',['--verify','--deep','--strict',app]);
  const previous=join(dir,'previous');
  if(existsSync(destination)){
    const executable=join(destination,'Contents/MacOS/folio-desktop');
    if(!existsSync(executable)||!statSync(executable).isFile())throw Error('기존 빌드 폴더를 확인하세요.');
    renameSync(destination,previous);
  }
  try{renameSync(app,destination);}
  catch(error){if(existsSync(previous))renameSync(previous,destination);throw error;}
  console.log(destination);
}finally{rmSync(dir,{recursive:true,force:true});}

import { freshAndroidApk } from './android-package.mjs';
import { existsSync, mkdtempSync, renameSync, readdirSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, join, relative, dirname, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
const root=resolve(import.meta.dirname,'..');
const versionCode=JSON.parse(readFileSync(join(root,'src-tauri/tauri.android.conf.json'),'utf8')).bundle.android.versionCode;
const sdk=process.env.ANDROID_HOME||join(homedir(),'Library/Android/sdk');
const java=process.env.JAVA_HOME||'/Applications/Android Studio.app/Contents/jbr/Contents/Home';
const ndk=process.env.NDK_HOME||join(sdk,'ndk','28.2.13676358');
for(const p of [join(java,'bin/java'),join(sdk,'platform-tools/adb'),join(ndk,'source.properties')])if(!existsSync(p))throw new Error(`Android 빌드 도구가 없습니다: ${p}. JAVA_HOME, ANDROID_HOME, NDK_HOME을 설정하세요.`);
const debug=process.argv.includes('--debug');
const env={...process.env,OFFICER_LICENSE_TARGET:'aarch64-linux-android',...(process.platform==='darwin'&&!process.env.DEVELOPER_DIR&&existsSync('/Library/Developer/CommandLineTools')?{DEVELOPER_DIR:'/Library/Developer/CommandLineTools'}:{}),JAVA_HOME:java,ANDROID_HOME:sdk,NDK_HOME:ndk,CARGO_TARGET_DIR:process.env.CARGO_TARGET_DIR||join(root,'src-tauri/target'),PATH:`${java}/bin:${sdk}/platform-tools:${process.env.PATH}`};
// Tauri's Cargo build script writes Kotlin and ProGuard inputs into the checkout.
// A cache hit from a different checkout leaves this one without TauriActivity.
// Keep the default local target unchanged. Scope shared targets to their source tree.
if(process.env.CARGO_TARGET_DIR){
  const target=resolve(root,process.env.CARGO_TARGET_DIR);
  const rel=relative(root,target);
  if(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)){
    env.CARGO_TARGET_DIR=join(target,'officer-android',createHash('sha256').update(root).digest('hex').slice(0,16));
  }else{
    env.CARGO_TARGET_DIR=target;
  }
}
// Android release only: reduce native code and symbols without duplicating the
// library through legacy APK extraction or removing offline document assets.
if(!debug)Object.assign(env,{CARGO_PROFILE_RELEASE_OPT_LEVEL:'s',CARGO_PROFILE_RELEASE_LTO:'thin',CARGO_PROFILE_RELEASE_CODEGEN_UNITS:'1',CARGO_PROFILE_RELEASE_STRIP:'symbols'});
function run(command,args){const r=spawnSync(command,args,{cwd:root,env,stdio:'inherit'});if(r.status!==0)throw new Error(`${command} 실패 (${r.status})`);}
// Android init copies template icons once; subsequent builds do not refresh them.
// Keep the native launcher/adaptive resources in sync with Folio's icon set.
const iconSource=join(root,'src-tauri/icons/android');
const androidResources=join(root,'src-tauri/gen/android/app/src/main/res');
for(const source of files(iconSource)){
  const destination=join(androidResources,relative(iconSource,source));
  if(existsSync(destination)&&readFileSync(destination).equals(readFileSync(source)))continue;
  mkdirSync(dirname(destination),{recursive:true});copyFileSync(source,destination);
}
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]);}
const mode=debug?'debug':'release';
const apk=freshAndroidApk(join(root,'src-tauri/gen/android/app/build'),mode,versionCode,()=>{
  run(join(root,'node_modules/.bin/tauri'),['android','build','--apk','--target','aarch64','--ci',...(debug?['--debug']:[])]);
});
const output=join(root,'outputs/android');mkdirSync(output,{recursive:true});
const destination=join(output,`Folio-Android-arm64-${mode}.apk`);
const buildTools=readdirSync(join(sdk,'build-tools')).filter(v=>existsSync(join(sdk,'build-tools',v,'apksigner'))).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).at(-1);
if(!buildTools)throw new Error('Android SDK Build Tools가 필요합니다.');
const signer=join(sdk,'build-tools',buildTools,'apksigner');
// Verify the entire package before replacing a known working artifact.
const scratch=mkdtempSync(join(output,'.folio-sign-'));
try {
  const target=join(scratch,'candidate.apk');
  if(debug)copyFileSync(apk,target);
  else {
    // Personal sideload signing identity stays outside the repository and APK.
    // Preserve this directory to be able to update installed copies later.
    const keys=process.env.OFFICER_ANDROID_SIGNING_DIR||join(homedir(),'.local/share/officer/android-signing');
    mkdirSync(keys,{recursive:true,mode:0o700});
    const key=join(keys,'release.jks'),password=join(keys,'password');
    if(!existsSync(key)){
      if(!existsSync(password))writeFileSync(password,randomBytes(32).toString('hex'),{mode:0o600});
      run(join(java,'bin/keytool'),['-genkeypair','-keystore',key,'-alias','officer','-storepass:file',password,'-keypass:file',password,'-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Folio Personal Distribution','-noprompt']);
      chmodSync(key,0o600);
    }
    if(!existsSync(password))throw new Error('기존 Folio Android 서명 키의 password 파일이 없습니다. 키를 교체하지 마세요.');
    const aligned=join(scratch,'aligned.apk');
    run(join(sdk,'build-tools',buildTools,'zipalign'),['-f','-P','16','4',apk,aligned]);
    run(signer,['sign','--ks',key,'--ks-key-alias','officer','--ks-pass',`file:${password}`,'--out',target,aligned]);
  }
  run(signer,['verify',target]);
  run(join(sdk,'build-tools',buildTools,'zipalign'),['-c','-P','16','4',target]);
  const sha256=createHash('sha256').update(readFileSync(target)).digest('hex');
  renameSync(target,destination);
  writeFileSync(join(output,'build.json'),JSON.stringify({file:destination,sha256,mode,versionCode,builtAt:new Date().toISOString(),deviceValidated:false},null,2)+'\n');
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
console.log(`APK: ${destination}`);

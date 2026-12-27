import {existsSync,lstatSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';

// Android's incremental packager can leave a hole as large as the entire
// previous Rust library. Recreate just the Gradle APK, keeping its other
// caches and the independently signed copy in outputs/android intact.
export function freshAndroidApk(build,mode,versionCode,compile) {
  if(!['debug','release'].includes(mode))throw new Error('알 수 없는 APK 빌드 유형입니다.');
  const dir=resolve(build,'outputs/apk/universal',mode);
  const metadata=join(dir,'output-metadata.json');
  const variant=mode==='debug'?'universalDebug':'universalRelease';
  function generatedApk(current) {
    if(!existsSync(metadata))return;
    const info=JSON.parse(readFileSync(metadata,'utf8'));
    const element=info.elements?.[0];
    const name=element?.outputFile;
    if(info.applicationId!=='com.estimate.editor'||info.variantName!==variant||
        info.artifactType?.type!=='APK'||info.elements?.length!==1||
        (name!==`app-universal-${mode}.apk`&&!(mode==='release'&&name==='app-universal-release-unsigned.apk'))||
        (current&&element.versionCode!==versionCode)){
      throw new Error('Folio APK의 버전과 빌드 정보를 확인해 주세요.');
    }
    const path=join(dir,name);
    if(!existsSync(path))return;
    if(!lstatSync(path).isFile()||realpathSync(path)!==join(realpathSync(build),'outputs/apk/universal',mode,name)){
      throw new Error('APK 빌드 결과 경로를 확인해 주세요.');
    }
    return path;
  }
  const previous=generatedApk(false);
  const temp=previous&&mkdtempSync(join(build,'.folio-apk-'));
  const backup=temp&&join(temp,'previous.apk');
  if(previous)renameSync(previous,backup);
  let clean=false;
  try {
    compile();
    const result=generatedApk(true);
    if(!result)throw new Error('새 Folio APK를 찾지 못했습니다.');
    clean=true;
    return result;
  } catch(error) {
    if(backup)renameSync(backup,previous);
    clean=true;
    throw error;
  } finally {
    // If restoring a previous build failed, leave its backup recoverable.
    if(temp&&clean)rmSync(temp,{recursive:true,force:true});
  }
}

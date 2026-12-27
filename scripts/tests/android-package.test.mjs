import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {freshAndroidApk} from '../android-package.mjs';

function fixture(t,mode='debug'){
  const root=mkdtempSync(join(tmpdir(),'folio-debug-work-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'outputs/apk/universal',mode);
  mkdirSync(dir,{recursive:true});
  const name=mode==='debug'?'app-universal-debug.apk':'app-universal-release-unsigned.apk';
  const file=join(dir,name);
  const metadata=join(dir,'output-metadata.json');
  function write(value,versionCode=2,outputFile=name){
    writeFileSync(metadata,JSON.stringify({applicationId:'com.estimate.editor',variantName:mode==='debug'?'universalDebug':'universalRelease',
      artifactType:{type:'APK'},elements:[{versionCode,outputFile}]}));
    writeFileSync(file,value);
  }
  return {root,dir,file,write};
}

for(const mode of ['debug','release'])test(`${mode} only rebuilds the requested APK, including when the checkout path contains debug`,t=>{
  const {root,dir,file,write}=fixture(t,mode);
  const old=join(dir,'a-stale-other.apk');
  writeFileSync(old,'keep');
  assert.equal(freshAndroidApk(root,mode,2,()=>write('first')),file);
  assert.equal(freshAndroidApk(root,mode,2,()=>{
    assert.equal(existsSync(file),false);
    write('second');
  }),file);
  assert.equal(readFileSync(file,'utf8'),'second');
  assert.equal(readFileSync(old,'utf8'),'keep');
  assert.deepEqual(readdirSync(root),['outputs']);
});

test('missing or wrong-version APK and failed rebuilds preserve the previous Gradle archive',t=>{
  const {root,file,write}=fixture(t);
  for(const bad of [()=>{},()=>write('wrong',1),()=>{write('partial');throw Error('failed');}]){
    write('old',1);
    assert.throws(()=>freshAndroidApk(root,'debug',2,bad));
    assert.equal(readFileSync(file,'utf8'),'old');
  }
});

test('do not move unrelated files from a path supplied by APK metadata or a symlink',t=>{
  const {root,file,write}=fixture(t);
  const other=join(root,'other.apk');
  writeFileSync(other,'keep');
  write('old',1,'../../../../other.apk');
  let built=false;
  assert.throws(()=>freshAndroidApk(root,'debug',2,()=>{built=true;}));
  if(process.platform!=='win32'){
    write('old',1);
    rmSync(file);symlinkSync(other,file);
    assert.throws(()=>freshAndroidApk(root,'debug',2,()=>{built=true;}));
  }
  assert.equal(built,false);
  assert.equal(readFileSync(other,'utf8'),'keep');
});

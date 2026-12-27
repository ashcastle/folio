import { runtimeLicenseEvidence } from './runtime-license-evidence.mjs';
import { build } from 'vite';
import { spreadsheetRenderCompat } from './spreadsheet-render-compat.mjs';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile, readdir, stat, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),source=resolve(root,'spreadsheet'),output=resolve(root,'public/spreadsheet');
async function files(path){const result=[];for(const item of await readdir(path,{withFileTypes:true})){const p=resolve(path,item.name);result.push(...item.isDirectory()?await files(p):[p]);}return result.sort();}
const hash=createHash('sha256');
for(const path of [...await files(source),resolve(root,'src/spreadsheet-tools.ts'),resolve(root,'src/document-frame-shortcuts.ts'),resolve(root,'src/ooxml-xml.ts'),resolve(root,'src/xp-icons.ts'),resolve(root,'scripts/build-spreadsheet.mjs'),resolve(root,'scripts/spreadsheet-render-compat.mjs'),resolve(root,'scripts/spreadsheet-data-compat.mjs'),resolve(root,'scripts/runtime-license-evidence.mjs'),resolve(root,'package-lock.json')])hash.update(relative(root,path)).update(await readFile(path));
const sourceSha256=hash.digest('hex'),manifestPath=resolve(output,'build-manifest.json');
let cached=false;
try{const previous=JSON.parse(await readFile(manifestPath,'utf8'));cached=previous.sourceSha256===sourceSha256&&previous.files.length>3;if(cached)for(const item of previous.files)if((await stat(resolve(output,item.path))).size!==item.size){cached=false;break;}}catch{}
if(cached&&!process.argv.includes('--force'))console.log('Local spreadsheet bundle unchanged.');
else{
  const packagePaths=new Set();
  await build({configFile:false,root:source,base:'./',publicDir:false,build:{target:'es2022',outDir:output,emptyOutDir:true,sourcemap:false,chunkSizeWarningLimit:9000},plugins:[runtimeLicenseEvidence('spreadsheet'),spreadsheetRenderCompat(),{name:'officer-licenses',generateBundle(){for(const id of this.getModuleIds()){const normalized=id.replaceAll('\\','/'),offset=normalized.lastIndexOf('/node_modules/');if(offset<0)continue;const parts=normalized.slice(offset+14).split('/');packagePaths.add(normalized.slice(0,offset+14)+parts.slice(0,parts[0].startsWith('@')?2:1).join('/'));}}}]});
  await mkdir(resolve(output,'licenses'),{recursive:true});
  const notices=[];
  for(const path of [...packagePaths].sort()){
    let pkg;try{pkg=JSON.parse(await readFile(resolve(path,'package.json'),'utf8'));}catch{continue;}
    const licenseFiles=(await readdir(path)).filter(name=>/^(license|licence|copying|notice)(\.|$)/i.test(name));
    const saved=[];
    for(const name of licenseFiles){if(!(await stat(resolve(path,name))).isFile())continue;const destination=`${pkg.name.replaceAll('/','__')}--${name}`;await copyFile(resolve(path,name),resolve(output,'licenses',destination));saved.push(destination);}
    notices.push({name:pkg.name,version:pkg.version,license:pkg.license,files:saved});
  }
  await writeFile(resolve(output,'licenses/NOTICE.json'),JSON.stringify(notices,null,2)+'\n');
  const entries=[];for(const path of await files(output))if(path!==manifestPath)entries.push({path:relative(output,path).split(sep).join('/'),size:(await stat(path)).size});
  await writeFile(manifestPath,JSON.stringify({univerVersion:'1.7.0',sourceSha256,files:entries},null,2)+'\n');
}

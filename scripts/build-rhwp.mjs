import { runtimeLicenseEvidence } from './runtime-license-evidence.mjs';
import { build } from 'vite';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))), vendor=resolve(root,'vendor/rhwp'), output=resolve(root,'public/rhwp');
const core=JSON.parse(await readFile(resolve(vendor,'core/package.json'),'utf8'));
if(core.version!=='0.9.3')throw new Error('Pinned rhwp core version mismatch');
async function files(directory){const result=[];for(const item of await readdir(directory,{withFileTypes:true})){const p=resolve(directory,item.name);result.push(...item.isDirectory()?await files(p):[p]);}return result.sort();}
const hash=createHash('sha256');
for(const p of [...await files(vendor),resolve(root,'src/hwp-tools.ts'),resolve(root,'src/document-frame-shortcuts.ts'),resolve(root,'scripts/build-rhwp.mjs'),resolve(root,'scripts/runtime-license-evidence.mjs'),resolve(root,'package-lock.json')])hash.update(relative(root,p)).update(await readFile(p));
const sourceSha256=hash.digest('hex'), manifestPath=resolve(output,'build-manifest.json');
let cached=false;
try {const previous=JSON.parse(await readFile(manifestPath,'utf8'));cached=previous.sourceSha256===sourceSha256&&previous.files.length>3; if(cached)for(const item of previous.files)if((await stat(resolve(output,item.path))).size!==item.size){cached=false;break;}}catch{}
if(cached&&!process.argv.includes('--force'))console.log('Local HWP bundle unchanged.');
else {
await build({plugins:[runtimeLicenseEvidence('hwp')],configFile:false,root:resolve(vendor,'studio'),base:'./',publicDir:resolve(vendor,'studio/public'),
  define:{__APP_VERSION__:JSON.stringify('0.9.3-folio'),__RHWP_DISABLE_EXTERNAL_WEBFONTS__:'true',__RHWP_HWPCTRL__:'false'},
  resolve:{alias:{'@':resolve(vendor,'studio/src'),'@wasm/rhwp.js':resolve(vendor,'core/rhwp.js'),'@wasm':resolve(vendor,'core')}},
  build:{target:'es2022',outDir:output,emptyOutDir:true,sourcemap:false,chunkSizeWarningLimit:2500}
});
await mkdir(resolve(output,'licenses'),{recursive:true});
for(const name of ['LICENSE','THIRD_PARTY_LICENSES.md','RUNTIME-NOTICES.txt'])await copyFile(resolve(vendor,name),resolve(output,'licenses',name));
await copyFile(resolve(vendor,'core/LICENSE'),resolve(output,'licenses/RHWP-CORE-LICENSE'));
for(const [from,to] of [['canvaskit-wasm/LICENSE','CANVASKIT-LICENSE'],['@noble/hashes/LICENSE','NOBLE-HASHES-LICENSE'],['jszip/LICENSE.markdown','JSZIP-LICENSE']])await copyFile(resolve(root,'node_modules',from),resolve(output,'licenses',to));
const entries=[];for(const p of await files(output))if(p!==manifestPath)entries.push({path:relative(output,p),size:(await stat(p)).size});
await writeFile(manifestPath,JSON.stringify({version:'0.9.3',upstreamCommit:'d531bd3723897b2af82651c234dfa8f78dc98f2e',studioBaseCommit:'1a76570e833917d15817415a53c09ad61ab3203f',sourceSha256,files:entries},null,2)+'\n');
}

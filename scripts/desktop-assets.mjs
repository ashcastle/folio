// Build the optional layout and WASM panels without compiling another desktop host.
import {execFileSync} from 'node:child_process';
import {cp, mkdir, mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {existsSync,lstatSync,readdirSync,readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {root} from './studio-pins.mjs';
import {desktopPlatform} from './desktop-environment.mjs';
import {python} from './python.mjs';

// The interactive launcher checks thousands of files. Use metadata for source
// files and large packs. The PDF, PPTX and MPL generators rewrite a small set
// of files even in identical builds (including builds for a second CPU).
export function addDesktopInput(hash,base,name) {
  const file=join(base,name);
  const stat=lstatSync(file);
  if (stat.isDirectory()) {
    for (const child of readdirSync(file).sort()) {
      if (['.git','node_modules','dist','target','__pycache__'].includes(child)) continue;
      // buildPanels generates its own browser notices from upstream sources.
      if (name==='public/third-party' && child!=='upstream') continue;
      addDesktopInput(hash,base,name+'/'+child);
    }
  } else if (stat.isFile() && (
    (name.startsWith('public/pdfjs/') && !name.startsWith('public/pdfjs/fonts/'))
    || name.startsWith('public/compliance/') || name==='public/pptx/NOTICE'
  )) {
    hash.update(JSON.stringify([name,stat.size])).update(readFileSync(file));
  } else {
    hash.update(JSON.stringify([name,stat.size,stat.mtimeMs,stat.ctimeMs]));
  }
}

// Only the embedded WebKit view needs the private scheme. Cross-compiled
// Windows builds serve this frame in the user's browser over loopback.
export function desktopFrame(source, platform=desktopPlatform()){
  const anchor="script-src 'self' tauri://localhost ";
  if(source.split(anchor).length!==2) throw Error('Review the Studio frame policy');
  return source.replace(anchor,platform==='macos'?"script-src 'self' folio://localhost ":"script-src 'self' ");
}

export async function buildPanels(destination){
  const run=(name, args=[],cwd=root)=>execFileSync(process.execPath,[join(root,'scripts',name+'.mjs'),...args],{cwd,stdio:'inherit'});
  run('prepare-studio',['--allow-missing']);
  for(const name of ['pptx-editor','rhwp','spreadsheet','pdf-assets'])run('build-'+name);
  python('prepare-compliance.py');
  const {build}=await import('vite');
  const target=resolve(destination);
  await mkdir(target,{recursive:true});
  const stage=await mkdtemp(join(target,'.panels-'));
  const next=join(stage,'web');
  try {
    await build({
      root,envFile:false,logLevel:'error',
      resolve:{alias:[{
        find:/^@tauri-apps\/api\/(core|event|window)$/,
        replacement:join(root,'scripts/panel-platform.mjs'),
      }]},
      build:{outDir:next,copyPublicDir:false},
    });
    const report=JSON.parse(await readFile(join(next,'compliance/runtime-app.json'),'utf8'));
    if(report.modules.some(item=>item.package?.name.startsWith('@tauri-apps/'))){
      throw Error('The GPUI panel must not include the legacy desktop runtime');
    }
    for(const name of ['fonts','licenses','native','pdfjs','pptx','rhwp','spreadsheet','studio',
        'launch-guard.js','document-icon.png','document-icon-32.png','document-icon-128.png']){
      await cp(join(root,'public',name),join(next,name),{recursive:true});
    }
    const frame=join(next,'studio/frame.html');
    await writeFile(frame,desktopFrame(await readFile(frame,'utf8')));
    await cp(join(root,'public/compliance/mpl'),join(next,'compliance/mpl'),{recursive:true});
    for(const surface of ['spreadsheet','hwp']){
      const name='runtime-'+surface+'.json';
      await cp(join(root,'public/compliance',name),join(next,'compliance',name));
    }
    run('build-third-party-notices',['--strict','--browser-preview'],next);
    const dest=join(target,'web'),previous=join(stage,'previous');
    if(existsSync(dest)){
      await readFile(join(dest,'index.html'));
      await rename(dest,previous);
    }
    try{await rename(next,dest);}
    catch(error){if(existsSync(previous))await rename(previous,dest);throw error;}
    console.log('Prepared Folio editor assets:',dest);
  } finally {await rm(stage,{recursive:true,force:true});}
}

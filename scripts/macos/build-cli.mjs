// The optional, windowless command owns its engines. Launching the GPUI
// application never requires the CLI component or any of its resources.
import {build} from 'esbuild';
import {buildPages} from './cli-print.mjs';
import {execFileSync} from 'node:child_process';
import {resolve,join,dirname} from 'node:path';
import {mkdir,readFile,writeFile,mkdtemp,rm,copyFile,chmod} from 'node:fs/promises';
import {constants} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {tmpdir} from 'node:os';
import {installedStudio} from '../studio-variants.mjs';
import {root,digest} from '../studio-pins.mjs';
import {verifyStudioSources} from '../studio-sources.mjs';

process.chdir(root);
const dev=process.argv.includes('--development');
const option=(flag,fallback)=>process.argv.includes(flag)?process.argv[process.argv.indexOf(flag)+1]:fallback;
const out=resolve(option('--out','outputs/folio'));
const app=option('--app',null);
const dir=await mkdtemp(join(tmpdir(),'officer-cli-'));
const write=(name,data)=>writeFile(join(dir,name),data);
const run=(exe,...args)=>execFileSync(exe,args,{stdio:'inherit'});
const engines=['word','grid','deck','photo','cad','solid','vector'];
const {manifest}=await installedStudio();
const version=JSON.parse(await readFile('package.json','utf8')).desktopBuild;
try {
  if (app) {
    const info = join(app,'Contents/Info.plist');
    const field = key => execFileSync('plutil',['-extract',key,'raw','-o','-',info],{encoding:'utf8'}).trim();
    if (field('CFBundleIdentifier') !== 'com.estimate.editor' || field('CFBundleVersion') !== String(version)
        || field('CFBundleExecutable') !== 'folio-desktop') throw Error('Check the matching GPUI build for this installer');
  }
  await verifyStudioSources();
  const rhwpInputs=JSON.parse(await readFile('vendor/rhwp/source/manifest.json','utf8'));
  if(digest(await readFile('vendor/rhwp/RUNTIME-NOTICES.txt'))!==rhwpInputs.verification.runtimeNoticesSha256)
    throw Error('Review CLI HWP runtime notices');
  const sections=['__offruntime','__offrhwp','__offfont','__offnotice','__offpdf'];
  const hashes=[],factories=[];
  for(const id of engines){
    const glue='public/studio/'+id+'.js',pack='vendor/studio/'+id+'.ofw';
    const js=await readFile(glue,'utf8'),bytes=await readFile(pack),hash=digest(bytes);
    if(manifest.files[glue]!==digest(js)||manifest.files[pack]!==hash)throw Error('Check CLI engine files: '+id);
    if(!dev){
      if(!js.includes(id==='photo'?'officerBatch':'officerHeadless'))throw Error('Missing headless support: '+id);
    }
    await write('__ofw'+id,bytes);
    hashes.push(JSON.stringify(id)+':'+JSON.stringify(hash));
    factories.push(id+':function(){\n'+js+'\nreturn OfficerEngine;}');
  }
  const cfg='enum OfficerBuild {\nstatic let engines = ['+hashes.join(',')+']\nstatic let version = '+JSON.stringify(version)+
    '\n}\n';
  await write('CLIConfig.swift',cfg);
  const rhwp=await build({entryPoints:['vendor/rhwp/core/rhwp.js'],write:false,bundle:true,format:'iife',globalName:'OfficerRhwp',target:'es2020',
    define:{'import.meta.url':'"about:blank"'},minify:true});
  factories.push('rhwp:function(){\n'+rhwp.outputFiles[0].text+'\nreturn OfficerRhwp;}');
  // PDF editing is signed into a separate compressed section and never
  // parsed or instantiated by the other CLI operations.
  const pdf=await build({entryPoints:['cli/pdf.js'],write:false,bundle:true,format:'iife',globalName:'OfficerPDF',
    target:'es2020',minify:!dev,legalComments:'inline',metafile:true,
    banner:{js:'(function(){const setTimeout=fn=>Promise.resolve().then(fn); const atob=s=>new TextDecoder("latin1").decode(_unbase64(s));'},
    footer:{js:'return OfficerPDF;})()'}});
  await write('__offpdf',gzipSync(pdf.outputFiles[0].contents,{level:9}));
  const runtime=await build({entryPoints:['cli/index.js'],write:false,bundle:true,format:'iife',globalName:'OfficerTools',
    target:'es2020',define:{'import.meta.url':'"about:blank"'},minify:!dev,legalComments:'inline',
    // Install before fflate caches its encoder. Its no-TextEncoder fallback
    // corrupts supplementary characters (including some CJK names).
    banner:{js:'if(!globalThis.TextEncoder)globalThis.TextEncoder=class{encode(s=""){return _encode(String(s))}};\nvar _engines={'+factories.join(',')+'};'}});
  await write('__offruntime',runtime.outputFiles[0].contents);
  await write('__offrhwp',gzipSync(await readFile('vendor/rhwp/core/rhwp_bg.wasm'),{level:9}));
  await write('__offfont',gzipSync(await readFile('public/pdfjs/fonts/FolioSans-Regular.ttf'),{level:9}));
  const pages=await buildPages(dir);
  let notice='Folio CLI · '+version+'\n\n'+pages.notice+'\n';
  for(const path of ['LICENSE','vendor/rhwp/core/LICENSE','public/pdfjs/fonts/NotoSans-OFL.txt','public/pdfjs/fonts/FolioSans-NOTICE.txt','node_modules/fflate/LICENSE','node_modules/xmlchars/LICENSE','cli/saxes-LICENSE',
    'node_modules/@noble/hashes/LICENSE','node_modules/tslib/LICENSE.txt','public/pdfjs/licenses/pdf-lib--LICENSE.md',
    'public/pdfjs/licenses/@pdf-lib__fontkit--README.md','public/pdfjs/licenses/@pdf-lib__upng--LICENSE',
    'public/pdfjs/licenses/@pdf-lib__standard-fonts--LICENSE.md','public/pdfjs/licenses/pako--LICENSE',
    'public/third-party/embedded/npm___pdf-lib_fontkit-1.1.1/EMBEDDED-NOTICES.txt',
    'vendor/rhwp/THIRD_PARTY_LICENSES.md','vendor/rhwp/RUNTIME-NOTICES.txt',
    'public/studio/NOTICE.txt','public/studio/runtime-notices.txt'])
    notice+='\n'+path+'\n'+await readFile(path,'utf8')+'\n';
  await write('__offnotice',gzipSync(notice,{level:9}));
  const target='arm64-apple-macos11.0';
  run('xcrun','clang','-target',target,'-O2','-c','cli/macos/Embedded.c','-o',join(dir,'Embedded.o'));
  const staged=join(dir,'officer');
  run('xcrun','swiftc','-target',target,dev?'-Onone':'-O','-whole-module-optimization',
    ...['main','Files','Media','Clips','Raster','Print','Runtime'].map(n=>'cli/macos/'+n+'.swift'),join(dir,'CLIConfig.swift'),join(dir,'Embedded.o'),pages.library,'-Xlinker','-dead_strip','-lz','-lcompression',
    ...sections.flatMap(name=>['-sectcreate','__TEXT',name,join(dir,name)].flatMap(v=>['-Xlinker',v])),
    ...engines.flatMap(id=>['-sectcreate','__FOLIO','__ofw'+id,join(dir,'__ofw'+id)].flatMap(v=>['-Xlinker',v])),
    ...['-segprot','__FOLIO','r--','r--'].flatMap(v=>['-Xlinker',v]),'-o',staged);
  if(!dev)run('xcrun','strip','-S',staged);
  run('codesign','--force','--sign','-','--identifier','com.estimate.editor.cli',staged);
  run('codesign','--verify','--strict',staged);
  const check=JSON.parse(execFileSync(staged,['doctor'],{encoding:'utf8'}));
  if (!check.ok || !engines.every(id=>check.engines[id]===true)) throw Error('Embedded CLI data failed verification');
  const catalog=JSON.parse(execFileSync(staged,['tools','--format','mcp'],{encoding:'utf8'}));
  if(!catalog.tools?.length)throw Error('CLI tools missing');
  const embedded=execFileSync(staged,['--licenses'],{encoding:'utf8',maxBuffer:24*1024*1024});
  if(embedded.trimEnd()!==notice.trimEnd())throw Error('CLI third-party notice mismatch');
  await mkdir(dirname(out),{recursive:true});
  await copyFile(staged,out,constants.COPYFILE_EXCL);
  await chmod(out,0o755);
  console.log('Folio CLI',version,dev?'(development)':'',catalog.tools.length,'tools',out);
}finally{await rm(dir,{force:true,recursive:true});}

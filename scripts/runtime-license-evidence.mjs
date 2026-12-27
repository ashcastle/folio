import { readFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
const root=resolve(import.meta.dirname,'..');
export function runtimeLicenseEvidence(surface){let report;return {name:'officer-runtime-license-evidence',generateBundle(_options,bundle){
 const artifacts=[],modules=[];
 for(const [fileName,item] of Object.entries(bundle)){
  const bytes=item.type==='chunk'?item.code:item.source;
  artifacts.push({path:fileName,sha256:createHash('sha256').update(bytes).digest('hex')});
  if(item.type!=='chunk')continue;
  for(const [id,info] of Object.entries(item.modules)){
   if(!info.renderedLength)continue;
   const physical=resolve(root,id.replace(/^\0/,'').split('?')[0]);let directory=dirname(physical),pkg;
   while(directory.startsWith(root)&&directory!==root){const path=resolve(directory,'package.json');if(existsSync(path)){try{const p=JSON.parse(readFileSync(path));if(p.name){pkg={name:p.name,version:p.version};break;}}catch{}}directory=dirname(directory);}
   modules.push({path:relative(root,physical).replaceAll('\\','/'),chunk:fileName,renderedLength:info.renderedLength,...(pkg?{package:pkg}:{}),...(existsSync(physical)?{sourceSha256:createHash('sha256').update(readFileSync(physical)).digest('hex')}:{})});
  }
 }
 report={surface,scope:'Rendered Rollup modules; prebundled package internals require separate upstream audit. Asset hashes exclude this report.',packageLockSha256:createHash('sha256').update(readFileSync(resolve(root,'package-lock.json'))).digest('hex'),artifacts,modules};
 const data=JSON.stringify(report,null,2)+'\n';const fileName=`compliance/runtime-${surface}.json`;
 this.emitFile({type:'asset',fileName,source:data});
},writeBundle(options,bundle){
 const fileName=`compliance/runtime-${surface}.json`,dir=resolve(options.dir);
 report.artifacts=Object.keys(bundle).filter(p=>p!==fileName).map(path=>({path,sha256:createHash('sha256').update(readFileSync(resolve(dir,path))).digest('hex')}));
 const data=JSON.stringify(report,null,2)+'\n';
 writeFileSync(resolve(dir,fileName),data);
 // A preview or integration test can have its own --outDir. Publish the
 // canonical report only once the corresponding release output was written.
 const target={app:'dist',hwp:'public/rhwp',spreadsheet:'public/spreadsheet'}[surface];
 if(target&&realpathSync(dir)===resolve(root,target)){
  mkdirSync(resolve(root,'public/compliance'),{recursive:true});
  writeFileSync(resolve(root,'public',fileName),data);
 }
}}}

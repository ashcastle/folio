import {cargoPackages,reviewKeys} from './license-targets.mjs';
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {python} from './python.mjs';
const root=resolve(import.meta.dirname,'..'),hash=x=>createHash('sha256').update(x).digest('hex');
const json=async p=>JSON.parse(await readFile(join(root,p),'utf8'));
const digest=async p=>hash(await readFile(join(root,p)));
const inventory=await json('public/third-party/inventory.json'),notices=await json('docs/license-notice-review.json'),native=await json('docs/mpl-review.json'),targets=await json('scripts/license-review-targets.json');
for(const [path,value]of [['package-lock.json',notices.basis.packageLockSha256],['src-tauri/Cargo.lock',native.cargoLockSha256],['src-tauri/Cargo.toml',native.cargoTomlSha256],['vendor/compliance/mpl/manifest.json',native.sourceManifestSha256]])if(await digest(path)!==value)throw Error('Stale review: '+path);
python('collect-mpl-sources.py',['--verify']);
const reports=[];
for(const surface of ['app','hwp','spreadsheet']){
 const path=`public/compliance/runtime-${surface}.json`,r=await json(path),base=surface==='app'?'dist':`public/${surface==='hwp'?'rhwp':surface}`;
 if(r.packageLockSha256!==await digest('package-lock.json'))throw Error('Stale runtime lock: '+surface);
 for(const f of r.artifacts)if(await digest(`${base}/${f.path}`)!==f.sha256)throw Error(`Stale artifact: ${base}/${f.path}`);
 for(const m of r.modules)if(m.sourceSha256&&await digest(m.path)!==m.sourceSha256)throw Error('Stale rendered source: '+m.path);
 reports.push({path,sha256:await digest(path),surface,modules:r.modules});
}
const mpl=await json('vendor/compliance/mpl/manifest.json');
for(const c of mpl.crates)if(await digest('public/compliance/mpl/'+c.sourceArchive)!==c.crateSha256)throw Error('Public MPL source mismatch');
const excelEvidence=notices.basis.exceljsBrowserBundleExclusion;
if(await digest(excelEvidence.path)!==excelEvidence.sha256)throw Error('Stale prebundled ExcelJS review');
if (inventory.gaps.length) throw Error('Resolve third-party notice gaps before checking distribution');
const lock=await json('package-lock.json');
if(inventory.cargoLockSha256!==native.cargoLockSha256||inventory.packageLockSha256!==notices.basis.packageLockSha256)
  throw Error('Stale license inventory');
for (const r of reports) for(const {package:p} of r.modules) {
  if(p && (p.name==='@resvg/resvg-js'||p.name.startsWith('@resvg/resvg-js-')))
    throw Error('Unexpected native resvg module in browser bundle '+r.surface);
}
const keys=reviewKeys(targets,inventory,cargoPackages(root,inventory.target),lock);
const rows=keys.map(key=>{
 const e=inventory.entries.find(e=>e.key===key);if(!e)throw Error('Missing reviewed package '+key);
 const n=notices.entries.find(n=>n.key===key),c=native.entries.find(c=>c.name===e.name&&c.version===e.version);
 if(e.noticeReview&&!n)throw Error('Missing notice disposition '+key);
 if(e.ecosystem==='cargo'&&e.review&&!mpl.crates.some(c=>c.name===e.name&&c.version===e.version))throw Error('Missing exact MPL source '+key);
 const rendered=reports.flatMap(r=>r.modules.filter(m=>m.package?.name===e.name&&m.package.version===e.version).map(m=>({surface:r.surface,path:m.path,chunk:m.chunk})));
 if(n?.distribution?.classification==='not-rendered-as-this-package-version'&&rendered.length)throw Error('Previously excluded package now rendered: '+key);
 if(n?.distribution?.classification==='rendered-package-module'&&!rendered.length)throw Error('Runtime scope changed; refresh notice review: '+key);
 const isMpl=!!e.review;
 const mplOutcome=isMpl?(e.ecosystem==='cargo'?'exact-source-and-notices-bundled':'node-only-not-in-rendered-browser-artifacts'):null;
 if(e.ecosystem==='npm'&&isMpl&&rendered.length)throw Error('Resvg unexpectedly shipped; review source requirements');
 return {key,name:e.name,version:e.version,noticeTrigger:!!e.noticeReview,mplTrigger:isMpl,noticeOutcome:n?.status??null,mplOutcome,rendered,distribution:n?.distribution??null,nativeTargets:c?Object.fromEntries(Object.entries(c.targets).map(([t,v])=>[t,v.classification])):null,remainingRiskRefs:n?.remainingRiskRefs??[]};
});
const summary={uniquePackages:rows.length,originalNoticeFlags:rows.filter(x=>x.noticeTrigger).length,originalMplFlags:rows.filter(x=>x.mplTrigger).length,mplSourcesBundled:rows.filter(x=>x.mplOutcome==='exact-source-and-notices-bundled').length,mplNodePackagesNotShipped:rows.filter(x=>x.mplOutcome==='node-only-not-in-rendered-browser-artifacts').length,noticeActionsAddressed:rows.filter(x=>['notice_obligations_addressed','notice_obligations_addressed_embedded_identity_limit','notice_text_addressed_mpl_sources_bundled'].includes(x.noticeOutcome)).length,outsideSelectedNativeGraph:rows.filter(x=>x.noticeOutcome==='not_in_selected_runtime_graph_notices_retained').length,objcRowsWithSharedRightsQuestions:rows.filter(x=>x.noticeOutcome==='notice_text_addressed_rights_question_open').length,sharedUnresolvedRightsQuestions:Object.values(notices.risks).filter(x=>x.blockingRightsQuestion).length};
const report={schemaVersion:2,target:inventory.target,inventorySha256:await digest('public/third-party/inventory.json'),scope:'Local frontend build and the current Cargo target graph. Native redistribution is a separate review.',summary,inputs:await Promise.all(['docs/license-notice-review.json','docs/mpl-review.json','package-lock.json','src-tauri/Cargo.lock','src-tauri/Cargo.toml',...reports.map(r=>r.path)].map(async path=>({path,sha256:await digest(path)}))),rows,remainingRisks:notices.risks};
const text=JSON.stringify(report,null,2)+'\n';
if(process.argv.includes('--verify')){
 const current=await readFile(join(root,'public/compliance/distribution-review.json'),'utf8');if(current!==text)throw Error('Distribution review stale; run npm run licenses:audit');
 console.log(`Verified ${rows.length} package dispositions, current artifact hashes and MPL source availability.`);
}else{
 await writeFile(join(root,'public/compliance/distribution-review.json'),text);
 console.log('Verified target-specific notices for '+inventory.target+' ('+rows.length+' reviewed entries).');
}
if(!process.argv.includes('--verify')){
 await mkdir(join(root,'dist/compliance'),{recursive:true});await copyFile(join(root,'public/compliance/distribution-review.json'),join(root,'dist/compliance/distribution-review.json'));
}

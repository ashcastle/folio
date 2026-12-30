// Offline notice and provenance check. Only --fetch contacts upstream, using pinned commits.
import {verifyStudioRuntime} from './studio-runtime.mjs';
import {execFileSync} from 'node:child_process';
import {readFile, mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,pins,expected,digest} from './studio-pins.mjs';

const dir=join(root,'engines/studio');
const {schema,inputs,dependencies}=JSON.parse(await readFile(join(dir,'provenance.json'),'utf8'));
const revision=/^[a-f0-9]{40}$/;
const safeRepo=/^[a-z0-9-]+\/[a-z0-9][a-z0-9._-]*$/i;
const validHash=value=>/^[a-f0-9]{64}$/.test(value);
const requireMatch=(ok,message)=>{if(!ok)throw Error(message);};
const checkouts=ids=>ids.flatMap(id=>{
  const pin=pins[id];
  return [[id,pin.repo,pin.revision],
    ...pin.translations?[[ 'lang-'+id,'storytold/craft-i18n',pin.translations ]]:[],
    ...pin.pkcs7?[[ 'pkcs7','storytold/craft-libs',pin.pkcs7 ]]:[],
    ...pin.dwg?[[ 'dwg','storytold/craft-libs',pin.dwg ]]:[]];
});

export async function verifyStudioSources(){
  await verifyStudioRuntime();
  const notice=await readFile(join(root,'public/studio/NOTICE.txt'));
  const appendix=await Promise.all(['translations.txt','credits.txt','dependency-notices.txt']
    .map(file=>readFile(join(dir,file),'utf8')));
  requireMatch(notice.toString('utf8').endsWith(appendix.join('\n')),'Stale Studio attribution appendix');
  const seen=new Set();
  function checkText(id,license){
    const {path,sha256,noticeSha256,noticeBytes,startsWith}=license;
    requireMatch(/^(?:LICENSE(?:-MIT|\.MIT|\.md)?|COPYING)$/.test(path) && validHash(sha256) &&
      validHash(noticeSha256) && startsWith?.length>12 && Number.isSafeInteger(noticeBytes) &&
      noticeBytes>500 && noticeBytes<=notice.length,'Review Studio license metadata: '+id);
    if(seen.has(noticeSha256))return;
    for(let i=notice.indexOf(startsWith);i>=0;i=notice.indexOf(startsWith,i+1)){
      if(digest(notice.subarray(i,i+noticeBytes))===noticeSha256){seen.add(noticeSha256);return;}
    }
    throw Error('Missing upstream license text: '+id);
  }
  const references=new Set(),plan=checkouts(expected);
  requireMatch(schema===1 && Object.keys(inputs).length===plan.length,'Review Studio source list');
  for(const [id,repo,rev] of plan){
    const item=inputs[id];
    requireMatch(safeRepo.test(repo)&&revision.test(rev)&&item?.repo===repo&&item.revision===rev,'Stale source pin: '+id);
    if(pins[id]){
      requireMatch(validHash(item.cargoSha256)&&validHash(item.lockSha256)&&Array.isArray(item.git),'Missing build evidence: '+id);
      for(const commit of item.git)references.add(commit);
    }
    checkText(id,item.license);
  }
  requireMatch(references.size===Object.keys(dependencies).length,'Review Studio dependency list');
  for(const commit of references){
    const dep=dependencies[commit];
    requireMatch(revision.test(commit)&&safeRepo.test(dep?.repo)&&appendix[2].includes('/'+dep.repo+'/tree/'+commit),
      'Missing dependency source: '+commit);
    checkText(commit,dep.license);
  }
  return {inputs:plan.length,dependencies:references.size,texts:seen.size};
}

async function fetchSources(work,ids){
  requireMatch(work && ids.length>0 && ids.every(id=>expected.includes(id)) && ids.length===new Set(ids).size,
    'Usage: npm run studio:fetch -- NEW_DIRECTORY [photo cad ...]');
  const git=(cwd,...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','core.eol=lf','-c','credential.helper=',...args],{
    cwd,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},encoding:'utf8'
  }).trim();
  const target=resolve(work),repos=join(target,'repos');
  await mkdir(target); // Never change an existing directory.
  await mkdir(repos);
  for(const [id,repo,rev] of checkouts(ids)){
    const cwd=join(repos,id),record=inputs[id];
    await mkdir(cwd);
    git(cwd,'init','-q','--template=');
    git(cwd,'fetch','-q','--no-tags','--depth=1','https://github.com/'+repo+'.git',rev);
    git(cwd,'checkout','-q','--detach',rev);
    requireMatch(git(cwd,'rev-parse','HEAD')===rev,'Wrong checkout: '+id);
    for(const [path,hash] of [[record.license.path,record.license.sha256],['Cargo.toml',record.cargoSha256],['Cargo.lock',record.lockSha256]]){
      if(hash)requireMatch(digest(await readFile(join(cwd,path)))===hash,'Input mismatch: '+id+'/'+path);
    }
    console.log('Verified',id,rev);
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [mode,work,...ids]=process.argv.slice(2);
  console.log('Studio upstream evidence',await verifyStudioSources());
  if(mode==='--fetch')await fetchSources(work,ids.length?ids:expected);
  else if(mode!=='--verify')throw Error('Expected --verify or --fetch NEW_DIRECTORY [engine names]');
}

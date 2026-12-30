import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

export const root=resolve(import.meta.dirname,'..');
export const pins=JSON.parse(await readFile(resolve(root,'engines/studio/sources.json'),'utf8'));
export const expected=Object.keys(pins);
export const integratedChrome=expected;
export const collapsibleMenus=['cad','photo','vector','ani','sound','film','effect','material','texture','design','light','pdf'];
const patches=resolve(root,'engines/studio');
// One inventory drives both the compile step and the recorded input hash.
const patchFiles=await readdir(resolve(patches,'backports'));
export const backported=expected.filter(id=>patchFiles.includes(id+'.patch'));
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Check each adapter against the same UI and headless contract at build and install time.
export function checkStudioBindings(id,glue){
  const required=[pins[id].abi,'officerSetLanguage'];
  if(id==='photo')required.push('officerRepaint');
  if(['word','grid','deck','vector','cad','solid'].includes(id))required.push('officerHeadless');
  for(const name of required){
    if(!glue.includes(name))throw Error('Missing '+name+' binding for '+id);
  }
}
export async function engineStamp(id,{solidPipelines=true,texturePipelines=true,effectPipelines=true,filmPipelines=true}={}){
  const extended=['light','vector','design','fig','material','ani'].includes(id);
  const docs=['grid','word','deck','pdf'].includes(id);
  const files=[...(collapsibleMenus.includes(id)?['frame/menus.py']:[]),...(integratedChrome.includes(id)?['shell.py','frame/'+id+'.py']:[]),'dependencies/'+id+'.patch',...(docs?['documents.py','live.rs']:extended?['extend.py','live.rs']:['adapt.py','shared_fonts.py']),
    ...(['word','grid','deck','cad','solid','vector'].includes(id)?['headless.rs']:[]),
    ...(id==='solid'?['frame/ko/solid-locale.json','solid-web.py','solid-icons.py','dependencies/solid-icons.json']:[]),
    ...(id==='solid'&&solidPipelines?['solid-pipelines/apply.py','solid-pipelines/pipeline.rs','solid-pipelines/solid.rs','solid-pipelines/bake.py',
      'solid-pipelines/bake.rs','solid-pipelines/lighting.rs','solid-web-oit.py']:[]),
    ...(id==='texture'&&texturePipelines?['solid-pipelines/pipeline.rs','texture-pipelines/apply.py','texture-pipelines/texture.rs','texture-icons.py']:[]),
    ...(id==='effect'&&effectPipelines?['effect-pipelines/apply.py']:[]),
    ...(id==='film'&&filmPipelines?['solid-pipelines/pipeline.rs','film-pipelines/apply.py']:[]),
    ...(id==='material'?['frame/ko/material-library.json','dependencies/FolioKeys.ttf','dependencies/FolioKeys-OFL.txt']:[]),
    ...(id==='light'?['frame/ko/light-library.json']:[]),
    ...((await readdir(resolve(patches,'frame/captions'))).includes(id+'.json')?['frame/captions.py','frame/captions/'+id+'.json']:[]),
    ...(id==='word'?['word-shape.py']:[]),
    ...(id==='deck'?['deck-shape.py','word-hangul.rs','dependencies/FolioKeys.ttf','dependencies/FolioKeys-OFL.txt']:[]),
    ...(id==='cad'?['cad-dwg.py']:[]),
    ...(['word','grid','pdf'].includes(id)?['office-ui.py']:[]),
    ...(pins[id].panels||id==='deck'?[id==='deck'?'deck-panels.py':'panels.py','panels-ko.json','interface-ko.json','commands-ko.json']:[]),
    ...(['design','fig','material'].includes(id)?['korean.py','interface-ko.json']:[]),
    ...(['deck','texture'].includes(id)?['korean.py']:[]),
    ...(['ani','texture','deck'].includes(id)?['frame/pointer.rs']:[]),
    ...(id==='grid'?['frame/grid_clipboard.rs']:[]),
    ...(id!=='photo'?['frame/host_language.py']:[]),
    ...(backported.includes(id)?['backports/'+id+'.patch']:[]),
    ...((await readdir(resolve(patches,'frame/ko'))).includes(id+'.json')?['frame/labels.py','frame/ko/'+id+'.json']:[]),
    ...(await readdir(patches)).filter(f=>f.endsWith('.rs')&&(f===id+'.rs'||f.startsWith(id+'-')))].sort();
  if(!files.includes(id+'.rs'))throw Error('Missing source patch for '+id);
  const bytes=await Promise.all(files.map(f=>readFile(resolve(patches,f))));
  return digest(JSON.stringify({pin:pins[id],patches:files.map((n,i)=>[n,digest(bytes[i])])}));
}
export async function extraFiles(){
  const assets=['runtime-notices.txt','frame.html','frame.js','commands.js','photo-job.js'];
  const dir=resolve(root,'public/studio/ko');
  const labels=(await readdir(dir)).filter(n=>n.endsWith('.json')).sort();
  for(const id of expected)if(!labels.includes(id+'.json'))throw Error('Missing Korean command labels for '+id);
  return [...assets,...labels.map(f=>'ko/'+f)].map(n=>'public/studio/'+n);
}

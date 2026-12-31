// Regenerate the small native resources when the shared pixel drawings change.
import {writeFile,readFile,mkdir} from 'node:fs/promises';
import {icon} from '../src/xp-icons.ts';
const destination=new URL('../native/art/',import.meta.url);
await mkdir(destination,{recursive:true});
for(const name of ['file-new','folder-open','save','printer','search','undo-2','redo-2','markdown','file-text',
                   'hwp-document','pdf-document','presentation','sheet-document','panel-right-close','bold','italic','table-2','plus','minus',
                   'underline','align-left','align-center','align-right','rows-3','sort-asc','sort-desc','filter',
                   'sheet-chart','sheet-picture','wrap-text','x','return-home','check','sparkles']){
  const svg=icon(name);
  if(!svg)throw Error('No artwork for '+name);
  const file=new URL(name+'.svg',destination);
  if(await readFile(file,'utf8').catch(()=>'')!==svg+'\n'){
    if(process.argv.includes('--check'))throw Error('Run node scripts/native-art.mjs to update '+name);
    await writeFile(file,svg+'\n');
  }
}

// Use the same drawings at launcher size on every GPUI platform.
const {xpPicture}=await import('../src/xp-art.ts');
for(const name of ['new-docx','new-hwpx','new-xlsx','new-pptx','new-md','new-template','folder',
                   'solid','cad','texture','material','photo','light','vector','fig','design','film',
                   'ani','effect','sound','word','grid','deck','pdf','batch']){
  const svg=xpPicture(name);
  if(!svg)throw Error('No launcher artwork for '+name);
  const file=new URL('home-'+name+'.svg',destination);
  if(await readFile(file,'utf8').catch(()=>'')!==svg+'\n'){
    if(process.argv.includes('--check'))throw Error('Run node scripts/native-art.mjs to update '+name);
    await writeFile(file,svg+'\n');
  }
}

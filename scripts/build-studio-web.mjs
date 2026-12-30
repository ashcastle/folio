// Native builds use the embedded parallel decoder. Generate regular gzip for
// static hosting, so the web client needs neither native code nor plugins.
import {mkdir,writeFile} from 'node:fs/promises';
import {expected} from './studio-pins.mjs';
import {webEngine} from './studio-pack.mjs';
import {installedStudio} from './studio-variants.mjs';
const {manifest:{files}}=await installedStudio();
await mkdir('dist/vendor/studio',{recursive:true});
for(const id of expected)await writeFile('dist/vendor/studio/'+id+'.gz',await webEngine(id,9,{files}));

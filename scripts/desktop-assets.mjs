// The native desktop includes the Korean fallback font and its notices.
// Web, Android and desktop build inputs are intentionally independent.
import {lstatSync,readdirSync} from 'node:fs';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {root,digest} from './studio-pins.mjs';

export function addDesktopInput(hash,base,name) {
  const file=join(base,name);
  const stat=lstatSync(file);
  if (stat.isDirectory()) {
    for (const child of readdirSync(file).sort()) {
      if (['.git','node_modules','dist','target','__pycache__'].includes(child)) continue;
      addDesktopInput(hash,base,name+'/'+child);
    }
  } else {
    hash.update(JSON.stringify([name,stat.size,stat.mtimeMs,stat.ctimeMs]));
  }
}

export async function installFonts(resources) {
  const folder=join(resources,'fonts');
  await mkdir(folder,{recursive:true});
  const source=join(root,'public/pdfjs/fonts');
  const manifest=JSON.parse(await readFile(join(source,'conversion.json'),'utf8'));
  const name='FolioSans-Regular.ttf';
  const bytes=await readFile(join(source,name));
  if (manifest.output!==name || digest(bytes)!==manifest.output_sha256) {
    throw Error('Unexpected Folio Sans input');
  }
  await writeFile(join(folder,name),bytes);
  for (const file of ['conversion.json','NotoSans-OFL.txt','FolioSans-NOTICE.txt']) {
    await copyFile(join(source,file),join(folder,file));
  }
  // Gothic A1 is compiled into the PDF editor.
  await copyFile(join(root,'native/.deps/folio-font/OFL.txt'),join(folder,'GothicA1-OFL.txt'));
}

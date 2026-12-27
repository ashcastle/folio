// Synthetic OOXML cases, not Word/Hancom reference output.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

const output=new URL('../output/document-fields/',import.meta.url),base=new URL('../output/section-parts/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('expected.json',base),'utf8'));
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run=text=>`<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const simple=(code,value='99',attrs='')=>`<w:fldSimple w:instr="${code}" ${attrs}><w:r><w:rPr><w:b/><w:color w:val="164990"/></w:rPr><w:t>${value}</w:t></w:r></w:fldSimple>`;
const complex=code=>`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
await mkdir(output,{recursive:true});const fixtures=[];
async function save(zip,expected){
 const bytes=await zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
 expected.bytes=bytes.length;expected.sha256=createHash('sha256').update(bytes).digest('hex');fixtures.push(expected);
 await writeFile(new URL(expected.file,output),bytes);
}

const sections=structuredClone(manifest.fixtures[0]),zip=await JSZip.loadAsync(await readFile(new URL(sections.file,base)));
let count=0;const formats=['lowerRoman','decimal','upperLetter'];
zip.file('word/document.xml',(await zip.file('word/document.xml').async('string')).replace(/<w:pgNumType\b[^>]*\/>/g,tag=>tag.replace('/>',` w:fmt="${formats[count++]}"/>`)));
for(const file of Object.values(zip.files).filter(file=>/^word\/(header|footer)-[^/]+\.xml$/.test(file.name))){
 const header=file.name.includes('/header-'),field=header?simple('PAGE'):complex('PAGE \\* Arabic');
 const suffix=run(' | ')+field+run(' / ')+complex('NUMPAGES \\* MERGEFORMAT')+run(' | ')+simple('PAGE','77','w:fldLock="true"');
 zip.file(file.name,(await file.async('string')).replace('</w:p>',suffix+'</w:p>'));
}
sections.id='page-fields-sections';sections.file=sections.id+'.docx';sections.description='Shared first/even/default fields; section restart, roman/letter formatting, complex/simple fields and locked cached values.';
const headerNumbers=['i','ii','iii','8','9','A','B'];
sections.pages.forEach((page,index)=>{page.headerText+=` | ${headerNumbers[index]} / 7 | 77`;page.footerText+=` | ${page.pageNumber} / 7 | 77`;});
await save(zip,sections);

const twelve=structuredClone(manifest.fixtures[2]),twelveZip=await JSZip.loadAsync(await readFile(new URL(twelve.file,base)));
const main=await twelveZip.file('word/document.xml').async('string'),section=main.match(/<w:sectPr>[\s\S]*?<\/w:sectPr>/g).at(-1);
const body=Array.from({length:12},(_,i)=>`<w:p>${run('BODY COUNT PAGE '+(i+1))}</w:p>`+(i<11?'<w:p><w:r><w:br w:type="page"/></w:r></w:p>':'')).join('');
twelveZip.file('word/document.xml',main.replace(/<w:body>[\s\S]*<\/w:body>/,`<w:body>${body}${section}</w:body>`));
const story=kind=>`<w:${kind==='header'?'hdr':'ftr'} xmlns:w="${W}"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('PAGE ')}${simple('PAGE')}${run(' / ')}${complex('NUMPAGES')}</w:p></w:${kind==='header'?'hdr':'ftr'}>`;
twelveZip.file('word/header-disabled-default.xml',story('header'));twelveZip.file('word/footer-disabled-default.xml',story('footer'));
twelve.id='page-fields-count';twelve.file=twelve.id+'.docx';twelve.pageCount=12;twelve.sections[0].pageCount=12;
twelve.description='Twelve pages, stale cached 99, and total count changes after a manual page is added and undone.';
twelve.pages=Array.from({length:12},(_,i)=>({...twelve.pages[0],physicalPage:i+1,sectionPage:i+1,pageNumber:i+1,bodyMarker:'BODY COUNT PAGE '+(i+1),headerText:`PAGE ${i+1} / 12`,footerText:`PAGE ${i+1} / 12`}));
await save(twelveZip,twelve);
await writeFile(new URL('expected.json',output),JSON.stringify({description:'Synthetic page field regression fixtures',generator:'scripts/create-page-field-fixtures.mjs',fixtures},null,2)+'\n');
console.log(fixtures.map(({id,pageCount,sha256})=>({id,pageCount,sha256})));

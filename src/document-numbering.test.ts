// @vitest-environment jsdom
import {expect,it} from 'vitest';
import JSZip from 'jszip';
import {Editor,type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {TextStyleKit} from '@tiptap/extension-text-style';
import {DocumentFormat} from './extensions';
import {exportDocx,importDocx} from './docx';
import {importTextDocument} from './text-import';
import {numberingFixture} from './numbering-fixture';
import {documentNumbering,formatListNumber} from './document-numbering';
import {prepareDocxPrint} from './document-view';
import {DEFAULT_PAGE} from './docx';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const nodes=(n:JSONContent,type:string):JSONContent[]=>[...(n.type===type?[n]:[]),...(n.content??[]).flatMap(c=>nodes(c,type))];
const text=(n:JSONContent):string=>n.text??(n.content??[]).map(text).join('');
const create=(content:JSONContent)=>new Editor({extensions:[StarterKit,TextStyleKit,DocumentFormat],content});
const labels=(editor:Editor)=>[...editor.view.dom.querySelectorAll('[data-officer-number]')].map(n=>n.getAttribute('data-officer-number'));
const expected=['III.','III.a)','III.b)','IV.','IV.a)','V.','I.'];

async function changedFixture(change:(zip:JSZip)=>Promise<void>) {
 const zip=await JSZip.loadAsync(await numberingFixture());await change(zip);return zip.generateAsync({type:'uint8array'});
}

it('imports inherited numbering and continues a list across intervening body text',async()=>{
 const imported=await importDocx(await numberingFixture());
 const lists=nodes(imported.content,'orderedList');
 expect(lists.map(n=>n.attrs?.start)).toEqual([3,1,4,1,1]);
 expect(lists[2].content?.map(text)).toEqual(['이어지는 항목다시 시작한 하위 항목','스타일로 연결한 항목']);
 expect(lists[0].attrs?.type).toBe('I');
 expect(lists[1].attrs?.type).toBe('a');
 expect(imported.content.content?.find(n=>text(n)==='번호 없는 본문')?.type).toBe('paragraph');
});

it('preserves the original numbering definitions and references through an edit and save',async()=>{
 const imported=await importDocx(await numberingFixture());
 nodes(imported.content,'text').find(n=>n.text==='첫 항목')!.text='첫 항목 수정';
 const saved=await JSZip.loadAsync(await exportDocx(imported.content,{source:imported.source}));
 const original=await JSZip.loadAsync(imported.source);
 expect(await saved.file('word/numbering.xml')!.async('string')).toBe(await original.file('word/numbering.xml')!.async('string'));
 const xml=new DOMParser().parseFromString(await saved.file('word/document.xml')!.async('string'),'application/xml');
 expect([...xml.getElementsByTagNameNS(W,'numId')].map(n=>n.getAttributeNS(W,'val')).filter(n=>n!=='0')).toEqual(['44','44','44','44','44','44','45']);
});

it('keeps HTML alphabetic and Roman list types when saving as DOCX',async()=>{
 const imported=importTextDocument(new TextEncoder().encode('<ol type="A" start="26"><li>알파벳</li><li>다음</li></ol><ol style="list-style-type:lower-roman"><li>로마</li></ol>'),'html');
 const editor=create(imported.content);
 try{
  const saved=await importDocx(await exportDocx(editor.getJSON()));
  expect(nodes(saved.content,'orderedList').map(n=>({start:n.attrs?.start,type:n.attrs?.type}))).toEqual([{start:26,type:'A'},{start:1,type:'i'}]);
 }finally{editor.destroy();}
});

it('recalculates continuation after adding an item, supports undo/redo, and saves the same sequence',async()=>{
 const imported=await importDocx(await numberingFixture()),editor=create(imported.content);
 try{
  expect(labels(editor)).toEqual(expected);
  editor.view.dispatch(editor.state.tr.setMeta('addToHistory',false));
  const before=editor.getJSON();let insert=0;
  editor.state.doc.descendants((node,pos)=>{if(node.type.name==='listItem'&&node.textContent.startsWith('첫 항목'))insert=pos+node.nodeSize;});
  editor.commands.insertContentAt(insert,{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'추가 항목'}]}]});
  const changed=['III.','III.a)','III.b)','IV.','V.','V.a)','VI.','I.'];
  expect(labels(editor)).toEqual(changed);
  expect(editor.commands.undo()).toBe(true);expect(labels(editor)).toEqual(expected);expect(editor.getJSON()).toEqual(before);
  expect(editor.commands.redo()).toBe(true);expect(labels(editor)).toEqual(changed);
  const saved=await importDocx(await exportDocx(editor.getJSON(),{source:imported.source}));
  expect(documentNumbering(saved.content).items.filter(Boolean).map(i=>i!.label)).toEqual(changed);
 }finally{editor.destroy();}
});

it('cancels inherited numbering when lifting a list item into ordinary text',async()=>{
 const imported=await importDocx(await numberingFixture()),editor=create(imported.content);
 try{
  editor.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&node.textContent==='스타일로 연결한 항목')editor.commands.setTextSelection(pos+1);});
  expect(editor.commands.liftListItem('listItem')).toBe(true);
  const reopened=await importDocx(await exportDocx(editor.getJSON(),{source:imported.source}));
  expect(reopened.content.content?.find(n=>text(n)==='스타일로 연결한 항목')?.type).toBe('paragraph');
  expect(documentNumbering(reopened.content).items.filter(Boolean).map(i=>i!.label)).toEqual(['III.','III.a)','III.b)','IV.','IV.a)','I.']);
 }finally{editor.destroy();}
});

it('retains list definitions without a source package and does not grow numbering on repeated saves',async()=>{
 const imported=await importDocx(await numberingFixture());let current=await exportDocx(imported.content);
 for(let count=0;count<3;count++){
  const reopened=await importDocx(current);
  expect(documentNumbering(reopened.content).items.filter(Boolean).map(i=>i!.label)).toEqual(expected);
  const zip=await JSZip.loadAsync(current),xml=await zip.file('word/numbering.xml')!.async('string');
  expect(new DOMParser().parseFromString(xml,'application/xml').getElementsByTagNameNS(W,'num')).toHaveLength(2);
  current=await exportDocx(reopened.content,{source:current});
 }
});

it('handles never-restart, legal numbering and complete level overrides',async()=>{
 const data=await changedFixture(async zip=>{
  let xml=await zip.file('word/numbering.xml')!.async('string');
  xml=xml.replace('<w:numFmt w:val="lowerLetter"/>','<w:numFmt w:val="lowerLetter"/><w:lvlRestart w:val="0"/><w:isLgl/>');
  xml=xml.replace('<w:num w:numId="45"><w:abstractNumId w:val="7"/></w:num>','<w:num w:numId="45"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="26"/><w:lvl w:ilvl="0"><w:start w:val="2"/><w:numFmt w:val="upperLetter"/><w:lvlText w:val="(%1)"/></w:lvl></w:lvlOverride></w:num>');
  zip.file('word/numbering.xml',xml);
 });
 const imported=await importDocx(data);
 expect(documentNumbering(imported.content).items.filter(Boolean).map(i=>i!.label)).toEqual(['III.','3.1)','3.2)','IV.','4.3)','V.','(Z)']);
});

it('does not invent empty parent items when the first paragraph starts at a deeper level',async()=>{
 const data=await changedFixture(async zip=>{
  zip.file('word/document.xml',(await zip.file('word/document.xml')!.async('string')).replace(/<w:body>[\s\S]*<w:sectPr>/,'<w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="44"/></w:numPr></w:pPr><w:r><w:t>깊은 단계</w:t></w:r></w:p><w:sectPr>'));
 });
 const imported=await importDocx(data);
 expect(nodes(imported.content,'listItem')).toHaveLength(1);
 expect(documentNumbering(imported.content).items.filter(Boolean).map(i=>i!.label)).toEqual(['III.a)']);
 const reopened=await importDocx(await exportDocx(imported.content,{source:data}));
 expect(nodes(reopened.content,'listItem')).toHaveLength(1);
});

it('keeps zero and large starts, custom bullets, and warns on unfamiliar formats',async()=>{
 const data=await changedFixture(async zip=>{
  zip.file('word/numbering.xml',(await zip.file('word/numbering.xml')!.async('string')).replace('w:val="upperRoman"','w:val="decimal"').replace('w:val="lowerLetter"','w:val="bullet"').replace('w:val="%1.%2)"','w:val="◆"').replace('w:val="3"','w:val="2026"'));
 });
 const imported=await importDocx(data);
 expect(documentNumbering(imported.content).items.filter(Boolean).map(i=>i!.label)).toEqual(['2026.','◆','◆','2027.','◆','2028.','1.']);
 const zero=await importDocx(await exportDocx({type:'doc',content:[{type:'orderedList',attrs:{start:0},content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'제로'}]}]}]}]}));
 expect(nodes(zero.content,'orderedList')[0].attrs?.start).toBe(0);
 const unknown=await changedFixture(async zip=>{zip.file('word/numbering.xml',(await zip.file('word/numbering.xml')!.async('string')).replace('w:val="upperRoman"','w:val="koreanCounting"'));});
 expect((await importDocx(unknown)).warnings.join(' ')).toContain('koreanCounting');
 expect(formatListNumber(27,'upperLetter')).toBe('AA');expect(formatListNumber(0,'upperRoman')).toBe('0');
});

it('retains visible marker labels in sanitized print HTML without modifying document state',async()=>{
 const imported=await importDocx(await numberingFixture()),editor=create(imported.content);
 try{
  const root=document.createElement('div');root.className='document-wrap';root.append(editor.view.dom);document.body.append(root);
  const before=JSON.stringify(editor.getJSON());
  const print=await prepareDocxPrint({root,page:DEFAULT_PAGE});
  const html=new DOMParser().parseFromString(print.html,'text/html');
  expect([...html.querySelectorAll('[data-officer-number]')].map(n=>n.getAttribute('data-officer-number'))).toEqual(expected);
  expect([...html.querySelectorAll('.officer-number-marker')].map(n=>n.textContent)).toEqual(expected);
  expect(JSON.stringify(editor.getJSON())).toBe(before);root.remove();
 }finally{editor.destroy();}
});

it('uses the numbering-level paragraph-style binding instead of ilvl inherited from a style',async()=>{
 const data=await changedFixture(async zip=>{
  zip.file('word/numbering.xml',(await zip.file('word/numbering.xml')!.async('string')).replace('<w:numFmt w:val="lowerLetter"/>','<w:numFmt w:val="lowerLetter"/><w:pStyle w:val="ListBase"/>'));
 });
 const imported=await importDocx(data);
 expect(documentNumbering(imported.content).items.filter(Boolean).map(i=>i!.label)).toEqual(['III.','III.a)','III.b)','IV.','IV.a)','IV.b)','I.']);
});

it('toggles an imported ordered list to bullets without reusing its numeric definition',async()=>{
 const imported=await importDocx(await numberingFixture()),editor=create(imported.content);
 try{
  let position=0;editor.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&node.textContent==='별도 목록')position=pos+1;});
  editor.commands.setTextSelection(position);expect(editor.commands.toggleBulletList()).toBe(true);
  const saved=await importDocx(await exportDocx(editor.getJSON(),{source:imported.source}));
  expect(nodes(saved.content,'bulletList').map(text)).toContain('별도 목록');
  expect(documentNumbering(saved.content).items.filter(Boolean).at(-1)?.label).toBe('•');
 }finally{editor.destroy();}
});

it('resets a third level only when its configured restart level occurs',async()=>{
 const source=await importDocx(await numberingFixture());
 const data=structuredClone(nodes(source.content,'orderedList')[0].attrs!.numbering);
 data.levels[2]={start:1,format:'decimal',text:'%3.',restart:2,legal:false};
 const list=(level:number,title:string):JSONContent=>({type:'orderedList',attrs:{numbering:{...data,level,depth:0}},content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:title}]}]}]});
 const content:JSONContent={type:'doc',content:[list(0,'상위'),list(2,'깊은'),list(0,'상위 다음'),list(2,'깊은 계속'),list(1,'중간'),list(2,'깊은 재시작')]};
 expect(documentNumbering(content).items.filter(Boolean).map(i=>i!.label)).toEqual(['III.','1.','IV.','2.','IV.a)','1.']);
});

it('keeps zero and large HTML list starts without treating them as table dimensions',async()=>{
 const imported=importTextDocument(new TextEncoder().encode('<ol start="0"><li>제로</li></ol><ol start="25000"><li>큰 번호</li></ol>'),'html');
 expect(nodes((await importDocx(await exportDocx(imported.content))).content,'orderedList').map(n=>n.attrs?.start)).toEqual([0,25000]);
});

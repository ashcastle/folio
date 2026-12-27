import {afterEach,describe,expect,it} from 'vitest';
import {Editor,type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {TextStyleKit} from '@tiptap/extension-text-style';
import {closeHistory} from '@tiptap/pm/history';
import JSZip from 'jszip';
import {DocumentFormat} from './extensions';
import {exportDocx,importDocx} from './docx';
import {importTextDocument} from './text-import';
import {readDocumentPartCatalog} from './document-parts';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const editors:Editor[]=[];
afterEach(()=>{editors.splice(0).forEach(editor=>editor.destroy());document.body.replaceChildren();});
const leaves=(node:JSONContent):JSONContent[]=>node.type==='text'?[node]:(node.content??[]).flatMap(leaves);
const position=(node:JSONContent)=>node.marks?.find(mark=>['superscript','subscript'].includes(mark.type))?.type;
const editorFor=(content:JSONContent|string)=>{const editor=new Editor({element:document.body.appendChild(document.createElement('div')),extensions:[StarterKit,TextStyleKit,DocumentFormat],content});editors.push(editor);return editor;};
async function fixture(){
 const zip=await JSZip.loadAsync(await exportDocx({type:'doc',content:[{type:'paragraph'}]}));
 zip.file('word/styles.xml',`<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="32"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Raised"><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style><w:style w:type="character" w:styleId="Lowered"><w:rPr><w:vertAlign w:val="subscript"/></w:rPr></w:style></w:styles>`);
 zip.file('word/document.xml',`<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:pStyle w:val="Raised"/></w:pPr><w:r><w:t>상속</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="baseline"/></w:rPr><w:t>기준</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Lowered"/><w:b/></w:rPr><w:t>아래</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Lowered"/><w:vertAlign w:val="superscript"/><w:lang w:val="ko-KR"/></w:rPr><w:t>위</w:t></w:r></w:p></w:body></w:document>`);
 return zip.generateAsync({type:'uint8array'});
}

describe('DOCX and HTML superscript/subscript editing',()=>{
 it('resolves paragraph/character inheritance and explicit baseline without changing font size',async()=>{
  const loaded=await importDocx(await fixture()),texts=leaves(loaded.content);
  expect(texts.map(position)).toEqual(['superscript',undefined,'subscript','superscript']);
  for(const node of texts)expect(node.marks?.find(mark=>mark.type==='textStyle')?.attrs?.fontSize).toBe('16pt');
  expect(loaded.warnings.some(warning=>warning.includes('첨자'))).toBe(false);
  const editor=editorFor(loaded.content);
  expect(editor.view.dom.querySelectorAll('sup')).toHaveLength(2);expect(editor.view.dom.querySelectorAll('sub')).toHaveLength(1);
  expect(editor.view.dom.querySelector('sup')!.parentElement!.style.fontSize).toBe('16pt');
  const saved=await importDocx(await exportDocx(editor.getJSON(),{source:loaded.source}));
  expect(leaves(saved.content).map(position)).toEqual(texts.map(position));
 });
 it('switches position exclusively, undoes/redoes, and writes baseline when removing inherited or direct formatting',async()=>{
  const loaded=await importDocx(await fixture()),editor=editorFor(loaded.content);
  editor.commands.setTextSelection({from:1,to:3});
  expect(editor.commands.toggleScriptPosition('subscript')).toBe(true);
  expect(position(leaves(editor.getJSON())[0])).toBe('subscript');
  expect(leaves(editor.getJSON())[0].marks?.filter(mark=>['superscript','subscript'].includes(mark.type))).toHaveLength(1);
  expect(editor.commands.undo()).toBe(true);expect(position(leaves(editor.getJSON())[0])).toBe('superscript');
  expect(editor.commands.redo()).toBe(true);expect(position(leaves(editor.getJSON())[0])).toBe('subscript');
  editor.view.dispatch(closeHistory(editor.state.tr));editor.commands.unsetMark('subscript');
  editor.commands.setTextSelection({from:7,to:8});editor.commands.unsetMark('superscript');
  const bytes=await exportDocx(editor.getJSON(),{source:loaded.source}),zip=await JSZip.loadAsync(bytes);
  const doc=new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'),'application/xml');
  const runs=Array.from(doc.getElementsByTagNameNS(W,'r'));
  for(const text of ['상속','위']){
   const run=runs.find(run=>run.getElementsByTagNameNS(W,'t')[0]?.textContent===text)!;
   expect(run.getElementsByTagNameNS(W,'vertAlign')[0].getAttributeNS(W,'val')).toBe('baseline');
   expect(run.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val')).toBe('32');
  }
  expect(doc.getElementsByTagNameNS(W,'lang')[0].getAttributeNS(W,'val')).toBe('ko-KR');
  expect(leaves((await importDocx(bytes)).content).map(position)).toEqual([undefined,undefined,'subscript',undefined]);
 });
 it('supports typing with active script formatting and clears it using ordinary clear-format',async()=>{
  const editor=editorFor('<p>면적 m</p>');editor.commands.setTextSelection(5);
  editor.commands.toggleScriptPosition('superscript');editor.commands.insertContent('2');
  expect(editor.view.dom.querySelector('sup')?.textContent).toBe('2');
  editor.commands.selectAll();editor.commands.unsetAllMarks();
  expect(editor.view.dom.querySelector('sup,sub')).toBeNull();
  expect(leaves((await importDocx(await exportDocx(editor.getJSON()))).content).every(node=>!position(node))).toBe(true);
 });
 it('retains HTML tags and CSS positions through sanitizing, the editor and DOCX saving',async()=>{
  const input='<p>m<sup>2</sup> H<sub>2</sub>O <span style="vertical-align:super;color:#123456">위</span><span style="vertical-align:sub">아래</span></p>';
  const loaded=importTextDocument(new TextEncoder().encode(input),'html'),editor=editorFor(loaded.content);
  const scripts=leaves(editor.getJSON()).filter(position);
  expect(scripts.map(node=>[node.text,position(node)])).toEqual([['2','superscript'],['2','subscript'],['위','superscript'],['아래','subscript']]);
  expect(leaves((await importDocx(await exportDocx(editor.getJSON()))).content).filter(position).map(node=>[node.text,position(node)])).toEqual(scripts.map(node=>[node.text,position(node)]));
 });
 it('removes inherited HTML script marks for a nested baseline span',()=>{
  const editor=editorFor('<p><sup>위<span style="vertical-align:baseline">기준</span></sup><sub>아래</sub></p>');
  expect(leaves(editor.getJSON()).map(position)).toEqual(['superscript',undefined,'subscript']);
 });
 it.each(['header','footer'])('imports the same positions in %s story content',async kind=>{
  const zip=await JSZip.loadAsync(await fixture()),R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const root=kind==='header'?'hdr':'ftr';
  zip.file(`word/${kind}-script.xml`,`<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>m</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r></w:p></w:${root}>`);
  zip.file('word/_rels/document.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${R}/${kind}" Target="${kind}-script.xml"/></Relationships>`);
  zip.file('word/document.xml',(await zip.file('word/document.xml')!.async('string')).replace('</w:body>',`<w:sectPr xmlns:r="${R}"><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body>`));
  const catalog=await readDocumentPartCatalog(await zip.generateAsync({type:'uint8array'}));
  expect(position(leaves(catalog.parts[0].content).find(node=>node.text==='2')!)).toBe('superscript');
  expect(editorFor(catalog.parts[0].content).view.dom.querySelector('sup')?.textContent).toBe('2');
 });
});

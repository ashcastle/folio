// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import JSZip from 'jszip';
import {Editor,type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {TextStyleKit} from '@tiptap/extension-text-style';
import {TableKit} from '@tiptap/extension-table';
import TextAlign from '@tiptap/extension-text-align';
import {closeHistory} from '@tiptap/pm/history';
import {DocumentFormat} from './extensions';
import {exportDocx,importDocx} from './docx';
import {numberingFixture} from './numbering-fixture';

const pasteText=(editor:Editor,text:string)=>editor.view.pasteText(text,new Event('paste') as ClipboardEvent);
const pasteHTML=(editor:Editor,html:string)=>editor.view.pasteHTML(html,new Event('paste') as ClipboardEvent);
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const editors:Editor[]=[];
afterEach(()=>editors.splice(0).forEach(editor=>editor.destroy()));
const create=(content:JSONContent)=>{const editor=new Editor({extensions:[StarterKit,TextStyleKit,TableKit,TextAlign.configure({types:['paragraph','heading']}),DocumentFormat],content});editors.push(editor);return editor;};
const nodes=(node:JSONContent,type:string):JSONContent[]=>[...(node.type===type?[node]:[]),...(node.content??[]).flatMap(child=>nodes(child,type))];
const leaf=(editor:Editor,text:string)=>nodes(editor.getJSON(),'text').find(node=>node.text===text)!;
const style=(node:JSONContent)=>node.marks?.find(mark=>mark.type==='textStyle')?.attrs;
function atEnd(editor:Editor,text:string){
 let position=-1;editor.state.doc.descendants((node,pos)=>{if(node.isText&&node.text===text)position=pos+node.nodeSize;});
 expect(position).toBeGreaterThan(0);editor.commands.setTextSelection(position);
}
async function importedEditor(){return create((await importDocx(await numberingFixture())).content);}
async function changedFixture(change:(zip:JSZip)=>Promise<void>){const zip=await JSZip.loadAsync(await numberingFixture());await change(zip);return zip.generateAsync({type:'uint8array'});}

it('keeps the active 14pt typing style when pasting into an Enter-created list item, including undo/redo',async()=>{
 const editor=await importedEditor();atEnd(editor,'첫 항목');
 expect(editor.commands.splitListItem('listItem')).toBe(true);
 expect(editor.getAttributes('textStyle').fontSize).toBe('14pt');
 editor.commands.toggleBold();editor.commands.setColor('#123456');
 editor.view.dispatch(closeHistory(editor.state.tr));
 expect(pasteText(editor,'추가 번호 항목')).toBe(true);
 expect(style(leaf(editor,'추가 번호 항목'))).toMatchObject({fontSize:'14pt',fontFamily:'Arial',color:'#123456'});
 expect(leaf(editor,'추가 번호 항목').marks?.some(mark=>mark.type==='bold')).toBe(true);
 expect(editor.commands.undo()).toBe(true);expect(leaf(editor,'추가 번호 항목')).toBeUndefined();
 expect(editor.commands.redo()).toBe(true);expect(style(leaf(editor,'추가 번호 항목'))?.fontSize).toBe('14pt');
 const saved=await importDocx(await exportDocx(editor.getJSON()));
 expect(style(nodes(saved.content,'text').find(node=>node.text==='추가 번호 항목')!)?.fontSize).toBe('14pt');
});

it('pastes with a font explicitly chosen for an empty paragraph and honors explicit clearing',async()=>{
 const editor=await importedEditor();atEnd(editor,'중간 설명');editor.commands.splitBlock();
 editor.commands.setFontSize('18pt');pasteText(editor,'새 크기');
 expect(style(leaf(editor,'새 크기'))?.fontSize).toBe('18pt');
 editor.commands.splitBlock();editor.commands.clearDocumentFormatting();pasteText(editor,'서식 없음');
 expect(leaf(editor,'서식 없음').marks).toBeUndefined();
});

it('preserves blank lines, tabs, paragraph spacing and active text style in multiline plain paste',async()=>{
 const editor=await importedEditor();atEnd(editor,'중간 설명');editor.commands.splitBlock();
 editor.commands.setParagraphFormat({spacingAfter:9,lineHeight:'1.5',textAlign:'center'});
 pasteText(editor,'첫째\r\n\r\n둘째\t칸');
 const paragraphs=nodes(editor.getJSON(),'paragraph'),index=paragraphs.findIndex(node=>node.content?.[0]?.text==='첫째');
 expect(paragraphs[index+1].content).toBeUndefined();
 for(const node of paragraphs.slice(index,index+3))expect(node.attrs).toMatchObject({spacingAfter:9,lineHeight:'1.5',textAlign:'center'});
 expect(style(leaf(editor,'둘째\t칸'))?.fontSize).toBe('14pt');
});

it('keeps the pending font when a paragraph is aligned by its keyboard shortcut',async()=>{
 const editor=await importedEditor();atEnd(editor,'중간 설명');editor.commands.splitBlock();
 // Tiptap keyboardShortcut() replays only document steps, dropping stored
 // marks from the captured transaction. Exercise the real keymap path.
 const mac=/Mac|iPhone|iPad/.test(navigator.platform);
 editor.view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'e',code:'KeyE',keyCode:69,metaKey:mac,ctrlKey:!mac,shiftKey:true,bubbles:true,cancelable:true}));
 expect(editor.state.selection.$from.parent.attrs.textAlign).toBe('center');
 pasteText(editor,'가운데 입력');
 expect(style(leaf(editor,'가운데 입력'))?.fontSize).toBe('14pt');
});

it('keeps rich paste formatting and code-block literal newlines on their existing paths',async()=>{
 const editor=await importedEditor();atEnd(editor,'중간 설명');editor.commands.splitBlock();
 pasteHTML(editor,'<p><span style="font-size:20pt;color:#ff0000">외부 서식</span></p>');
 expect(style(leaf(editor,'외부 서식'))).toMatchObject({fontSize:'20pt',color:'#ff0000'});
 editor.commands.setContent({type:'doc',content:[{type:'codeBlock'}]});editor.commands.setTextSelection(1);
 pasteText(editor,'const x = 1;\n\n  x < 2');
 expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock');
 expect(editor.state.doc.firstChild?.textContent).toBe('const x = 1;\n\n  x < 2');
});

it('resolves unspecified DOCX spacing before display, without applying new-document gaps',async()=>{
 const imported=await importDocx(await numberingFixture());
 for(const paragraph of nodes(imported.content,'paragraph'))expect(paragraph.attrs).toMatchObject({spacingBefore:0,spacingAfter:0,lineHeight:'1'});
 const editor=create(imported.content);
 expect(editor.view.dom.querySelector('p')?.style.marginBottom).toBe('0pt');
 const reopened=await importDocx(await exportDocx(editor.getJSON(),{source:imported.source}));
 for(const paragraph of nodes(reopened.content,'paragraph').slice(0,10))expect(paragraph.attrs).toMatchObject({spacingBefore:0,spacingAfter:0,lineHeight:'1'});
});

it.each([
 {direct:'',height:'22pt',rule:'exact'},
 {direct:' w:line="480"',height:'24pt',rule:'exact'},
 {direct:' w:lineRule="auto"',height:'1.833',rule:'auto'},
])('keeps inherited spacing, direct zero and partial line overrides: $direct',async({direct,height,rule})=>{
 const data=await changedFixture(async zip=>{
  const styles=await zip.file('word/styles.xml')!.async('string');
  zip.file('word/styles.xml',styles.replace('</w:docDefaults>','<w:pPrDefault><w:pPr><w:spacing w:before="80" w:after="160" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>').replace('<w:style w:type="paragraph" w:styleId="ListBase"><w:pPr>','<w:style w:type="paragraph" w:styleId="ListBase"><w:pPr><w:spacing w:after="200" w:line="440" w:lineRule="exact"/>'));
  zip.file('word/document.xml',(await zip.file('word/document.xml')!.async('string')).replace('<w:pStyle w:val="ListDerived"/>',`<w:pStyle w:val="ListDerived"/><w:spacing w:after="0"${direct}/>`));
 });
 let imported=await importDocx(data);
 for(let cycle=0;cycle<2;cycle++){
  const paragraph=nodes(imported.content,'paragraph').find(node=>node.content?.[0]?.text==='스타일로 연결한 항목')!;
  expect(paragraph.attrs).toMatchObject({spacingBefore:4,spacingAfter:0,lineHeight:height,lineHeightRule:rule});
  const saved=await exportDocx(create(imported.content).getJSON(),{source:imported.source});
  const zip=await JSZip.loadAsync(saved),xml=new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'),'application/xml');
  const savedParagraph=[...xml.getElementsByTagNameNS(W,'p')].find(node=>node.textContent==='스타일로 연결한 항목')!;
  expect(savedParagraph.getElementsByTagNameNS(W,'spacing')[0].getAttributeNS(W,'lineRule')).toBe(rule);
  imported=await importDocx(saved);
 }
});

it('saves new body and heading defaults at their displayed sizes and gaps',async()=>{
 const content:JSONContent={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'본문'}]},...[1,2,3,4,5,6].map(level=>({type:'heading',attrs:{level},content:[{type:'text',text:`제목 ${level}`}]}))]};
 const reopened=await importDocx(await exportDocx(create(content).getJSON()));
 const paragraphs=reopened.content.content!.slice(0,7);
 expect(paragraphs.map(node=>[node.attrs?.spacingBefore,node.attrs?.spacingAfter,node.attrs?.lineHeight])).toEqual([[0,6,'1.2'],[0,12,'1.25'],[12,8,'1.2'],[10,6,'1.2'],[8,6,'1.2'],[6,6,'1.2'],[6,6,'1.2']]);
 expect(paragraphs.map(node=>style(node.content![0])?.fontSize)).toEqual(['11pt','24pt','18pt','14pt','12pt','11pt','11pt']);
 expect(style(paragraphs[0].content![0])).toMatchObject({fontFamily:'Arial',color:'#222222'});
});

it('does not add a default gap to a table cell final paragraph, but retains explicit spacing',async()=>{
 const paragraph=(text:string,spacingAfter?:number):JSONContent=>({type:'paragraph',attrs:{spacingAfter},content:[{type:'text',text}]});
 const content:JSONContent={type:'doc',content:[{type:'table',content:[{type:'tableRow',content:[{type:'tableCell',content:[paragraph('첫 문단'),paragraph('셀 끝')]},{type:'tableCell',content:[paragraph('명시한 간격',9)]}]}]}]};
 const reopened=await importDocx(await exportDocx(create(content).getJSON()));
 const paragraphs=nodes(reopened.content,'paragraph');
 expect(paragraphs.slice(0,3).map(node=>node.attrs?.spacingAfter)).toEqual([6,0,9]);
});

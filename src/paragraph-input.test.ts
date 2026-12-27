// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import JSZip from 'jszip';
import {Editor,type JSONContent} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {TextStyleKit} from '@tiptap/extension-text-style';
import {TableKit} from '@tiptap/extension-table';
import {closeHistory,undoDepth} from '@tiptap/pm/history';
import {DocumentFormat,setDocumentContent} from './extensions';
import {importDocx,exportDocx} from './docx';
import {readDocumentPartCatalog} from './document-parts';
import {emptyParagraphFixture} from './empty-paragraph-fixture';

const editors:Editor[]=[];
afterEach(()=>editors.splice(0).forEach(editor=>editor.destroy()));
function create(content:JSONContent){
 const editor=new Editor({extensions:[StarterKit,TextStyleKit,TableKit,DocumentFormat]});editors.push(editor);
 editor.commands.command(setDocumentContent(content));return editor;
}
async function fixture(){const imported=await importDocx(await emptyParagraphFixture());return {...imported,editor:create(imported.content)};}
function emptyPositions(editor:Editor){const positions:number[]=[];editor.state.doc.descendants((node,pos)=>{if(node.type.name==='paragraph'&&!node.content.size)positions.push(pos+1);});return positions;}
function selectEmpty(editor:Editor,index:number){editor.commands.setTextSelection(emptyPositions(editor)[index]);}
function endOf(editor:Editor,text:string){let position=0;editor.state.doc.descendants((node,pos)=>{if(node.isText&&node.text===text)position=pos+node.nodeSize;});expect(position).toBeGreaterThan(0);editor.commands.setTextSelection(position);}
const nodes=(node:JSONContent,type:string):JSONContent[]=>[...(node.type===type?[node]:[]),...(node.content??[]).flatMap(child=>nodes(child,type))];
const textStyle=(node:JSONContent)=>node.marks?.find(mark=>mark.type==='textStyle')?.attrs;
const leaf=(editor:Editor,text:string)=>nodes(editor.getJSON(),'text').find(node=>node.text===text)!;
const paste=(editor:Editor,text:string)=>editor.view.pasteText(text,new Event('paste') as ClipboardEvent);

it('keeps paragraph-mark formatting separate from actual body runs, including roundtrip',async()=>{
 const imported=await fixture();let content=imported.content;
 for(let cycle=0;cycle<2;cycle++){
  const paragraph=nodes(content,'paragraph').find(node=>node.content?.[0]?.text==='본문은 14pt')!;
  expect(textStyle(paragraph.content![0])).toMatchObject({fontSize:'14pt',fontFamily:'Arial'});
  expect(paragraph.content![0].marks?.some(mark=>mark.type==='italic')).toBe(false);
  expect(paragraph.attrs?.paragraphMarks).toContainEqual({type:'textStyle',attrs:{fontSize:'20pt',fontFamily:'Georgia',color:'#990000'}});
  content=(await importDocx(await exportDocx(create(content).getJSON(),{source:imported.source}))).content;
 }
});

it('restores inherited, direct, default and table-cell fonts without changing document or undo history',async()=>{
 const {editor}=await fixture(),before=editor.getJSON(),depth=undoDepth(editor.state);let updates=0;editor.on('update',()=>updates++);
 for(const [index,fontSize] of ['18pt','20pt','14pt','18pt'].entries()){
  selectEmpty(editor,index);expect(editor.getAttributes('textStyle').fontSize).toBe(fontSize);
  expect(editor.isActive('bold')).toBe(index===0||index===3);expect(editor.isActive('italic')).toBe(index===1);
 }
 expect(editor.getJSON()).toEqual(before);expect(undoDepth(editor.state)).toBe(depth);expect(updates).toBe(0);
});

it('types and pastes using an empty paragraph font and preserves it on save/reopen',async()=>{
 const {editor,source}=await fixture();const positions=emptyPositions(editor);
 selectEmpty(editor,1);editor.view.dispatch(editor.state.tr.insertText('직접 입력'));
 editor.commands.setTextSelection(positions[0]);paste(editor,'붙여넣기');
 expect(textStyle(leaf(editor,'직접 입력'))).toMatchObject({fontSize:'20pt',fontFamily:'Georgia'});
 expect(textStyle(leaf(editor,'붙여넣기'))).toMatchObject({fontSize:'18pt',fontFamily:'Georgia'});
 expect(leaf(editor,'붙여넣기').marks).toContainEqual({type:'bold'});
 const reopened=create((await importDocx(await exportDocx(editor.getJSON(),{source}))).content);
 expect(textStyle(leaf(reopened,'직접 입력'))?.fontSize).toBe('20pt');expect(textStyle(leaf(reopened,'붙여넣기'))?.fontSize).toBe('18pt');
});

it('saves a font chosen on a still-empty line across selection changes, with one undo/redo',async()=>{
 const {editor,source}=await fixture();selectEmpty(editor,0);editor.view.dispatch(closeHistory(editor.state.tr));
 editor.commands.setFontSize('24pt');selectEmpty(editor,2);selectEmpty(editor,0);
 expect(editor.getAttributes('textStyle').fontSize).toBe('24pt');
 expect(editor.commands.undo()).toBe(true);selectEmpty(editor,0);expect(editor.getAttributes('textStyle').fontSize).toBe('18pt');
 expect(editor.commands.redo()).toBe(true);selectEmpty(editor,0);expect(editor.getAttributes('textStyle').fontSize).toBe('24pt');
 const reopened=create((await importDocx(await exportDocx(editor.getJSON(),{source}))).content);
 selectEmpty(reopened,0);expect(reopened.getAttributes('textStyle').fontSize).toBe('24pt');expect(reopened.isActive('bold')).toBe(true);
});

it('keeps cleared empty-line formatting cleared after moving and saving',async()=>{
 const {editor,source}=await fixture();selectEmpty(editor,1);editor.commands.clearDocumentFormatting();selectEmpty(editor,0);selectEmpty(editor,1);
 expect(editor.state.storedMarks).toEqual([]);editor.view.dispatch(closeHistory(editor.state.tr));paste(editor,'서식 없음');expect(leaf(editor,'서식 없음').marks).toBeUndefined();editor.commands.undo();
 const saved=await exportDocx(editor.getJSON(),{source}),reopened=create((await importDocx(saved)).content);selectEmpty(reopened,1);
 expect(reopened.getAttributes('textStyle').fontSize).toBe('11pt');expect(reopened.isActive('italic')).toBe(false);
});

it('keeps unknown paragraph-mark properties while changing a blank line font',async()=>{
 const {editor,source}=await fixture();selectEmpty(editor,1);editor.commands.setFontSize('24pt');
 const zip=await JSZip.loadAsync(await exportDocx(editor.getJSON(),{source})),doc=new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'),'application/xml');
 const paragraph=doc.getElementsByTagNameNS('*','p')[3],W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 expect(paragraph.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val')).toBe('48');
 expect(paragraph.getElementsByTagNameNS(W,'lang')[0].getAttributeNS(W,'val')).toBe('ko-KR');
});

it('keeps blank lines in multiline plain paste at the selected typing size',async()=>{
 const {editor}=await fixture();endOf(editor,'검증 문서 끝');editor.commands.setFontSize('22pt');paste(editor,'첫 줄\n\n끝 줄');
 const empty=emptyPositions(editor).at(-1)!;editor.commands.setTextSelection(empty);
 expect(editor.getAttributes('textStyle').fontSize).toBe('22pt');paste(editor,'빈 줄 입력');expect(textStyle(leaf(editor,'빈 줄 입력'))?.fontSize).toBe('22pt');
});

it('retains the last run font in an Enter-created empty line after moving away and returning',async()=>{
 const {editor}=await fixture();endOf(editor,'검증 문서 끝');editor.commands.setFontSize('22pt');editor.commands.toggleItalic();paste(editor,' 새 글자');editor.commands.splitBlock();
 const position=editor.state.selection.from;selectEmpty(editor,0);editor.commands.setTextSelection(position);
 expect(editor.getAttributes('textStyle').fontSize).toBe('22pt');expect(editor.isActive('italic')).toBe(true);
 paste(editor,'이어 쓰기');expect(textStyle(leaf(editor,'이어 쓰기'))?.fontSize).toBe('22pt');
});

it('does not propagate hyperlinks or preserved run XML as blank-line typing metadata',async()=>{
 const content:JSONContent={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'링크',marks:[{type:'link',attrs:{href:'https://example.com'}},{type:'textStyle',attrs:{fontSize:'16pt',ooxmlRPr:'<w:rPr/>'}}]}]}]};
 const editor=create(content);endOf(editor,'링크');editor.commands.splitBlock();
 expect(editor.state.selection.$from.parent.attrs.paragraphMarks).toEqual([{type:'textStyle',attrs:{fontSize:'16pt'}}]);
});

it('uses the same inherited blank-line font when editing a document header',async()=>{
 const source=await emptyParagraphFixture(),catalog=await readDocumentPartCatalog(source),header=catalog.parts.find(part=>part.kind==='header')!;
 const editor=create(header.content);selectEmpty(editor,0);expect(editor.getAttributes('textStyle').fontSize).toBe('18pt');paste(editor,'머리말');
 expect(textStyle(leaf(editor,'머리말'))).toMatchObject({fontSize:'18pt',fontFamily:'Georgia'});
});

it('saves the displayed fallback size of an empty heading without forcing bold on its paragraph mark',async()=>{
 const editor=create({type:'doc',content:[{type:'heading',attrs:{level:2,paragraphMarks:[]}}]});
 expect(editor.view.dom.querySelector('h2')?.style.fontSize).toBe('18pt');
 const reopened=create((await importDocx(await exportDocx(editor.getJSON()))).content);reopened.commands.setTextSelection(1);
 expect(reopened.getAttributes('textStyle').fontSize).toBe('18pt');expect(reopened.state.storedMarks?.some(mark=>mark.type.name==='bold')).toBe(false);
});

it('목록의 코드 블록을 나누지 못할 때 선택한 문자를 지우지 않는다 (Tiptap #8548)',()=>{
  const list={type:'listItem',content:[
    {type:'paragraph',content:[{type:'text',text:'항목'}]},
    {type:'codeBlock',content:[{type:'text',text:'가나다'}]},
  ]};
  const editor=create({type:'doc',content:[{type:'bulletList',content:[list]}]});
  let at=0;
  editor.state.doc.descendants((node,pos)=>{if(node.type.name==='codeBlock')at=pos+2;});
  editor.commands.setTextSelection({from:at,to:at+1});
  const before=editor.state;
  expect(before.doc.textBetween(at,at+1)).toBe('나');
  expect(editor.commands.splitListItem('listItem')).toBe(false);
  expect(editor.state.doc.eq(before.doc)).toBe(true);
  expect(editor.state.selection.eq(before.selection)).toBe(true);
});

it('서식 중간의 선택에만 색상을 적용하고 글꼴과 범위 밖 글자는 남긴다 (Tiptap #9067)',()=>{
  const editor=create({type:'doc',content:[{type:'paragraph',content:[
    {type:'text',text:'연간예산안',marks:[{type:'textStyle',attrs:{fontSize:'16px',color:'#112233'}}]},
    {type:'text',text:'원본'},
  ]}]});
  editor.commands.setTextSelection({from:3,to:5});
  expect(editor.commands.updateAttributes('textStyle',{color:'#2255aa'})).toBe(true);
  const text=editor.getJSON().content![0].content!;
  expect(text.map(n=>'text' in n?n.text:undefined)).toEqual(['연간','예산','안','원본']);
  expect(text.map(n=>n.marks?.[0].attrs?.color)).toEqual(['#112233','#2255aa','#112233',undefined]);
  expect(text[1].marks?.[0].attrs?.fontSize).toBe('16px');
});

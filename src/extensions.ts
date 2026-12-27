import { Extension, Mark, Node, type Command, type JSONContent } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import {toggleCellLists,updateRangeAttributes} from './document-commands';
import {DocumentNumbering} from './document-numbering';
import {ParagraphInput,paragraphInputMarks,paragraphMarks} from './paragraph-input';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    scriptPosition: { toggleScriptPosition: (position:'superscript'|'subscript')=>ReturnType };
    documentFormatting: {
      setParagraphFormat: (attributes: Record<string, unknown>)=>ReturnType;
      clearDocumentFormatting: ()=>ReturnType;
    };
  }
}

// TextStyle has priority 101; these marks stay inside its font-size span so
// script rendering scales the displayed glyph without changing the saved size.
const scriptPosition=(name:'superscript'|'subscript',tag:'sup'|'sub',align:'super'|'sub')=>Mark.create({
  name,excludes:'superscript subscript',
  parseHTML:()=>[{tag},{style:`vertical-align=${align}`},{style:'vertical-align=baseline',clearMark:mark=>mark.type.name===name}],
  renderHTML:()=>[tag,{style:`font-size:0.75em;vertical-align:${align}`},0],
});

/** Tiptap setContent replaces the body's nodes but keeps the old document attrs.
 * Import, recovery and whole-document edits must replace both in one transaction. */
export function setDocumentContent(content: JSONContent): Command {
  return ({ editor, commands, tr }) => {
    const document = editor.schema.nodeFromJSON(content);
    if (document.type !== editor.schema.topNodeType) throw new Error('문서 전체 내용이 필요합니다.');
    if (!commands.setContent(content)) return false;
    for (const [name, value] of Object.entries(document.attrs)) tr.setDocAttribute(name, value);
    return true;
  };
}
export const PageBreak = Node.create({name:'pageBreak',group:'block',atom:true,parseHTML:()=>[{tag:'div[data-page-break]'}],renderHTML:()=>['div',{'data-page-break':'','class':'page-break','contenteditable':'false'},'페이지 나누기']});
export const DocumentFormat = Extension.create({name:'documentFormat',addExtensions:()=>[DocumentNumbering,ParagraphInput,scriptPosition('superscript','sup','super'),scriptPosition('subscript','sub','sub')],addProseMirrorPlugins(){
  return [new Plugin({props:{clipboardTextParser(text,context,_plain,view){
    // After Enter, the empty paragraph has no inline marks yet. The active
    // typing style lives in storedMarks; an explicit [] also means clear it.
    // Rich HTML paste and code blocks keep ProseMirror's separate paths.
    const marks=paragraphInputMarks(view.state,context);
    const paragraphs=text.split(/\r\n?|\n/).map(line=>view.state.schema.nodes.paragraph.create(
      {...(context.parent.isTextblock?context.parent.attrs:{}),paragraphMarks:paragraphMarks(marks.map(mark=>mark.toJSON()))},
      line?view.state.schema.text(line,marks):undefined,
    ));
    return Slice.maxOpen(Fragment.from(paragraphs));
  }}})];
},addKeyboardShortcuts(){
  return Object.fromEntries([['l','left'],['e','center'],['r','right'],['j','justify']].map(([key,textAlign])=>[
    `Mod-Shift-${key}`,()=>this.editor.commands.setParagraphFormat({textAlign}),
  ]));
},addCommands(){
  return {
    toggleList:toggleCellLists,
    updateAttributes:updateRangeAttributes,
    toggleScriptPosition:position=>({chain})=>chain().unsetMark(position==='superscript'?'subscript':'superscript').toggleMark(position).run(),
    setParagraphFormat:attributes=>({commands,tr})=>{
      const marks=tr.storedMarks;
      const paragraph=commands.updateAttributes('paragraph',attributes);
      const heading=commands.updateAttributes('heading',attributes);
      // Updating a block's attrs clears storedMarks in ProseMirror. Paragraph
      // alignment/spacing must not reset a font just chosen at an empty cursor.
      if((paragraph||heading)&&marks!==null)tr.ensureMarks(marks);
      return paragraph||heading;
    },
    clearDocumentFormatting:()=>({commands,tr})=>{
      commands.unsetAllMarks();commands.clearNodes();
      // unsetAllMarks intentionally does nothing at a cursor; clear the active
      // typing style too, so the next paste/keystroke starts without marks.
      if(tr.selection.empty)tr.setStoredMarks([]);
      return true;
    },
  };
},addGlobalAttributes(){
  const cssAttrs=(names:string[])=>Object.fromEntries(names.map(name=>[name,{default:null,parseHTML:(el:HTMLElement)=>el.style[name as any]||null,renderHTML:(attrs:Record<string,unknown>)=>attrs[name]?{style:`${name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())}: ${attrs[name]}`}:{}}]));
  return [
    {types:['doc'],attributes:{parts:{default:null,rendered:false},sectionXml:{default:null,rendered:false},sectionPage:{default:null,rendered:false}}},
    ...([['paragraph','heading','ooxmlPPr'],['textStyle','ooxmlRPr'],['table','ooxmlTblPr'],['tableRow','ooxmlTrPr'],['tableRow','ooxmlTblPrEx'],['tableCell','tableHeader','ooxmlTcPr']].map(names=>({types:names.slice(0,-1),attributes:{[names.at(-1)!]:{default:null,rendered:false}}}))),
    {types:['paragraph','heading'],attributes:Object.fromEntries([['indentLeft','margin-left'],['indentRight','margin-right'],['firstLinePt','text-indent']].map(([name,css])=>[name,{default:null,parseHTML:(el:HTMLElement)=>parseFloat(el.style.getPropertyValue(css))||0,renderHTML:(a:any)=>a[name]!=null?{style:`${css}:${Number(a[name])}pt`}:{}}]))},
    {types:['table'],attributes:{tableAlign:{default:'left',rendered:false},tableWrap:{default:'inline',rendered:false}}},
    {types:['paragraph','heading'],attributes:{...cssAttrs(['lineHeight']),lineHeightRule:{default:null,rendered:false},spacingBefore:{default:null,renderHTML:(a:any)=>a.spacingBefore!=null?{style:`margin-top:${a.spacingBefore}pt`}:{}},spacingAfter:{default:null,renderHTML:(a:any)=>a.spacingAfter!=null?{style:`margin-bottom:${a.spacingAfter}pt`}:{}}}},
    {types:['tableCell','tableHeader'],attributes:cssAttrs(['backgroundColor','borderTop','borderRight','borderBottom','borderLeft','verticalAlign','padding'])},
    {types:['tableRow'],attributes:{minHeight:{default:null,parseHTML:(el:HTMLElement)=>el.style.height||null,renderHTML:(a:any)=>a.minHeight?{style:`height:${a.minHeight}`}:{}}}},
    {types:['table'],attributes:{width:{default:null,renderHTML:(a:any)=>a.width?{style:`width:${a.width}px`}:{}},layout:{default:null},borders:{default:null}}},
  ];
}});

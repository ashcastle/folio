import {Extension,type JSONContent} from '@tiptap/core';
import {Mark,type ResolvedPos,type Schema} from '@tiptap/pm/model';
import {Plugin,PluginKey,type EditorState} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
import {isHistoryTransaction} from '@tiptap/pm/history';
import {paragraphDefaults} from './document-typography';

type MarkJSON=NonNullable<JSONContent['marks']>[number];
const visualMarks=new Set(['bold','italic','underline','strike','superscript','subscript']);
const textAttributes=['fontFamily','fontSize','color','backgroundColor'];
const key=new PluginKey('paragraphInput');

/** Keep only visual typing properties, never links, review anchors or raw run XML. */
export function paragraphMarks(marks:readonly MarkJSON[]):MarkJSON[] {
  return marks.flatMap(mark=>{
    if(visualMarks.has(mark.type))return [{type:mark.type}];
    if(mark.type!=='textStyle')return [];
    const attrs=Object.fromEntries(textAttributes.flatMap(name=>typeof mark.attrs?.[name]==='string'&&mark.attrs[name]?[ [name,mark.attrs[name]] ]:[]));
    return Object.keys(attrs).length?[{type:'textStyle',attrs}]:[];
  }).sort((a,b)=>a.type.localeCompare(b.type));
}

function readMarks(schema:Schema,value:unknown):readonly Mark[] {
  if(!Array.isArray(value))return [];
  return Mark.setFrom(paragraphMarks(value).filter(mark=>schema.marks[mark.type]).map(mark=>schema.marks[mark.type].create(mark.attrs)));
}
function emptyParagraph(state:EditorState){
  const cursor=state.selection.$from,node=cursor.parent;
  return state.selection.empty&&['paragraph','heading'].includes(node.type.name)&&node.content.size===0&&cursor.depth>0?{node,pos:cursor.before()}:undefined;
}
export function paragraphInputMarks(state:EditorState,context:ResolvedPos=state.selection.$from):readonly Mark[] {
  if(context.pos===state.selection.from&&state.storedMarks!==null)return state.storedMarks;
  if(context.parent.content.size===0&&Array.isArray(context.parent.attrs.paragraphMarks))return readMarks(state.schema,context.parent.attrs.paragraphMarks);
  return context.marks();
}
function restoreMarks(state:EditorState){
  const block=emptyParagraph(state);
  if(!block||state.storedMarks!==null||!Array.isArray(block.node.attrs.paragraphMarks))return null;
  return state.tr.setStoredMarks(readMarks(state.schema,block.node.attrs.paragraphMarks)).setMeta(key,'restore').setMeta('addToHistory',false);
}
function emptyDecorations(state:EditorState){
  const result:Decoration[]=[];
  state.doc.descendants((node,pos)=>{
    if(!['paragraph','heading'].includes(node.type.name)||node.content.size||!Array.isArray(node.attrs.paragraphMarks))return;
    const marks=paragraphMarks(node.attrs.paragraphMarks),font=marks.find(mark=>mark.type==='textStyle')?.attrs??{};
    const style=document.createElement('span').style;
    style.fontFamily=font.fontFamily??'Arial';
    style.fontSize=font.fontSize??`${paragraphDefaults(node.type.name==='heading'?node.attrs.level:0).fontSize}pt`;
    style.fontWeight=marks.some(mark=>mark.type==='bold')?'700':'400';
    style.fontStyle=marks.some(mark=>mark.type==='italic')?'italic':'normal';
    result.push(Decoration.node(pos,pos+node.nodeSize,{style:style.cssText}));
  });
  return DecorationSet.create(state.doc,result);
}

export const ParagraphInput=Extension.create({
  name:'paragraphInput',
  addGlobalAttributes:()=>[{types:['paragraph','heading'],attributes:{paragraphMarks:{default:null,rendered:false}}}],
  onCreate(){const tr=restoreMarks(this.editor.state);if(tr)this.editor.view.dispatch(tr);},
  addProseMirrorPlugins:()=>[new Plugin({
    key,
    state:{init:(_,state)=>emptyDecorations(state),apply:(tr,previous,_,state)=>tr.docChanged?emptyDecorations(state):previous},
    props:{decorations:state=>key.getState(state)},
    appendTransaction(transactions,_previous,state){
      const block=emptyParagraph(state);
      if(!block||transactions.some(tr=>tr.getMeta(key)))return null;
      if(state.storedMarks!==null&&transactions.some(tr=>tr.storedMarksSet&&!isHistoryTransaction(tr))){
        const marks=paragraphMarks(state.storedMarks.map(mark=>mark.toJSON()));
        if(JSON.stringify(marks)!==JSON.stringify(block.node.attrs.paragraphMarks)){
          // Choosing a font on a blank line changes that paragraph's saved
          // formatting. Keep it in the same undo group as the user's action.
          return state.tr.setNodeMarkup(block.pos,undefined,{...block.node.attrs,paragraphMarks:marks}).setStoredMarks(state.storedMarks).setMeta(key,'persist');
        }
      }
      return restoreMarks(state);
    },
  })],
});

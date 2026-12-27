import {label as uiLabel} from './ui-language';
import { type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { setTableWidth, setTableAlignment, setTableWrap } from './table-editing';

function selectedTable(editor:Editor){
  const selection=editor.state.selection;
  if(selection instanceof NodeSelection&&selection.node.type.name==='table')return {node:selection.node,pos:selection.from};
  for(let depth=selection.$from.depth;depth>0;depth--)if(selection.$from.node(depth).type.name==='table')return {node:selection.$from.node(depth),pos:selection.$from.before(depth)};
  return null;
}
export function installContextEditing(editor:Editor,options:{toast:(message:string,error?:boolean)=>void;editObject:()=>unknown;pageWidth:()=>number}){
  const popup=document.createElement('div');popup.className='menu-popup editor-context-menu';popup.hidden=true;popup.setAttribute('role','menu');document.body.append(popup);
  const close=()=>popup.hidden=true;
  const run=(fn:()=>unknown)=>{close();if(!editor.isEditable)return;try{const result=fn();if(result===false)options.toast('현재 선택에서는 실행할 수 없습니다. 셀 또는 표를 확인하세요.');}catch(error){options.toast(String(error),true);}};
  const menuButton=(label:string,fn:()=>unknown,enabled=true)=>{const button=document.createElement('button');button.type='button';button.role='menuitem';button.textContent=uiLabel(label);button.disabled=!enabled;button.onpointerdown=e=>e.preventDefault();button.onclick=()=>run(fn);popup.append(button);};
  const separator=()=>popup.append(document.createElement('hr'));
  const selectObject=(object:Element)=>{let pos=editor.view.posAtDOM(object,0);if(!['image','ooxmlInline','ooxmlBlock','sectionBreak'].includes(editor.state.doc.nodeAt(pos)?.type.name??''))pos--;if(pos>=0)editor.commands.setNodeSelection(pos);};
  const selectTable=()=>{const table=selectedTable(editor);if(table){editor.commands.setNodeSelection(table.pos);return true;}return false;};
  editor.view.dom.addEventListener('contextmenu',e=>{
    if(!editor.isEditable){close();return;}
    const target=e.target as HTMLElement,cell=target.closest('td,th'),object=target.closest('img,.ooxml-object,.section-break'),tableDOM=target.closest('.tableWrapper,table');
    if(!cell&&!object&&!tableDOM)return;e.preventDefault();popup.replaceChildren();
    if(object&&!cell){selectObject(object);
      menuButton('개체 속성…',options.editObject);separator();menuButton('삭제',()=>editor.chain().focus().deleteSelection().run());
    }else{
      if(cell&&!cell.classList.contains('selectedCell')){const pos=editor.view.posAtDOM(cell,0);editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(pos))));}
      if(!selectedTable(editor))return;
      if(object){menuButton('개체 속성…',()=>{selectObject(object);return options.editObject();});menuButton('개체 삭제',()=>{selectObject(object);return editor.chain().focus().deleteSelection().run();});separator();}
      menuButton('표 전체 선택',selectTable);separator();
      menuButton('위에 행 추가',()=>editor.chain().focus().addRowBefore().run());menuButton('아래에 행 추가',()=>editor.chain().focus().addRowAfter().run());menuButton('행 삭제',()=>editor.chain().focus().deleteRow().run());separator();
      menuButton('왼쪽에 열 추가',()=>editor.chain().focus().addColumnBefore().run());menuButton('오른쪽에 열 추가',()=>editor.chain().focus().addColumnAfter().run());menuButton('열 삭제',()=>editor.chain().focus().deleteColumn().run());separator();
      menuButton('셀 병합',()=>editor.chain().focus().mergeCells().run(),editor.can().mergeCells());menuButton('병합 해제',()=>editor.chain().focus().splitCell().run(),editor.can().splitCell());menuButton('제목 행 전환',()=>editor.chain().focus().toggleHeaderRow().run());separator();
      menuButton('표 너비를 본문에 맞춤',()=>setTableWidth(editor,options.pageWidth()));menuButton('글자처럼 배치',()=>setTableWrap(editor,'inline'));menuButton('왼쪽에 배치 · 글 둘러싸기',()=>setTableWrap(editor,'left'));menuButton('오른쪽에 배치 · 글 둘러싸기',()=>setTableWrap(editor,'right'));separator();menuButton('표 삭제',()=>editor.chain().focus().deleteTable().run());
    }
    popup.hidden=false;const rect=popup.getBoundingClientRect();popup.style.left=`${Math.max(2,Math.min(e.clientX,innerWidth-rect.width-4))}px`;popup.style.top=`${Math.max(2,Math.min(e.clientY,innerHeight-rect.height-4))}px`;
    popup.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true});
  });
  popup.addEventListener('keydown',e=>{if(e.key==='Escape'){close();editor.commands.focus();return;}if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();const buttons=Array.from(popup.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));const index=buttons.indexOf(document.activeElement as HTMLButtonElement);const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();});
  document.addEventListener('pointerdown',e=>{if(!popup.contains(e.target as Node))close();});document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});document.querySelector('.canvas')?.addEventListener('scroll',close);
  const tableControls=document.createElement('div');tableControls.className='table-layout-controls';
  tableControls.innerHTML='<div class="split-fields"><label>표 너비 (px)<input id="table-width" type="number" min="50" max="2400" data-table-only></label><label>정렬<select id="table-alignment" data-table-only><option value="left">왼쪽</option><option value="center">가운데</option><option value="right">오른쪽</option></select></label></div><label>배치<select id="table-wrapping" data-table-only><option value="inline">글자처럼</option><option value="left">왼쪽 · 글 둘러싸기</option><option value="right">오른쪽 · 글 둘러싸기</option></select></label><div class="split-fields"><label>셀 세로 정렬<select id="cell-vertical" data-table-only><option value="top">위</option><option value="middle">가운데</option><option value="bottom">아래</option></select></label><label>셀 테두리<select id="cell-borders" data-table-only><option value="keep">현재 유지</option><option value="all">모든 테두리</option><option value="none">없음</option></select></label></div>';
  document.querySelector('.table-actions')!.after(tableControls);
  const field=<T extends HTMLInputElement|HTMLSelectElement>(name:string)=>tableControls.querySelector<T>(`#${name}`)!;
  field('table-width').onchange=e=>run(()=>{const width=Number((e.target as HTMLInputElement).value);if(width<50||width>2400||!Number.isFinite(width))throw new Error('표 너비는 50~2400px로 입력하세요.');return setTableWidth(editor,width);});
  field('table-alignment').onchange=e=>run(()=>setTableAlignment(editor,(e.target as HTMLSelectElement).value as 'left'));
  field('table-wrapping').onchange=e=>run(()=>setTableWrap(editor,(e.target as HTMLSelectElement).value as 'inline'));
  field('cell-vertical').onchange=e=>run(()=>editor.chain().focus().setCellAttribute('verticalAlign',(e.target as HTMLSelectElement).value).run());
  field('cell-borders').onchange=e=>{const value=(e.target as HTMLSelectElement).value;if(value==='keep')return;run(()=>{let chain=editor.chain().focus();for(const side of ['Top','Right','Bottom','Left'])chain=chain.setCellAttribute(`border${side}`,value==='none'?'none':'1px solid #000000');return chain.run();});};
  const indents=document.createElement('div');indents.className='paragraph-indents';indents.innerHTML='<div class="split-fields"><label>왼쪽 들여쓰기<input data-indent="indentLeft" type="number" min="0" max="300" step="1" value="0"></label><label>첫 줄<input data-indent="firstLinePt" type="number" min="-100" max="300" step="1" value="0"></label></div>';
  document.querySelector('#paragraph-space')!.closest('.split-fields')!.after(indents);
  indents.addEventListener('change',e=>{const input=e.target as HTMLInputElement;const value=Number(input.value);if(!Number.isFinite(value)||value<Number(input.min)||value>300)return;editor.chain().focus().updateAttributes(editor.isActive('heading')?'heading':'paragraph',{[input.dataset.indent!]:value}).run();});
  const refresh=()=>{const table=selectedTable(editor);for(const el of Array.from(tableControls.querySelectorAll<HTMLInputElement|HTMLSelectElement>('input,select')))el.disabled=!table;
    if(table){field('table-width').value=String(Math.round(Number(table.node.attrs.width)||options.pageWidth()));field('table-alignment').value=table.node.attrs.tableAlign||'left';field('table-wrapping').value=table.node.attrs.tableWrap||'inline';field('cell-vertical').value=editor.getAttributes(editor.isActive('tableHeader')?'tableHeader':'tableCell').verticalAlign||'top';}
    const attrs=editor.getAttributes(editor.isActive('heading')?'heading':'paragraph');for(const input of Array.from(indents.querySelectorAll<HTMLInputElement>('input')))if(document.activeElement!==input)input.value=String(attrs[input.dataset.indent!]||0);
  };
  editor.on('selectionUpdate',refresh);editor.on('update',refresh);refresh();
}

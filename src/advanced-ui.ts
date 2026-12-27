import {bindControls,language,label as uiLabel,notice as uiNotice} from './ui-language';
import { EditorState, NodeSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { Editor, type Extensions, type JSONContent } from '@tiptap/core';
import { exportDocx, DEFAULT_PAGE, type PageSettings } from './docx';
import { createEquation, createShape, objectDocument } from './objects';
import { createPageField } from './document-fields';
import { insertImageFiles } from './image-input';
import { addComment, updateComment, deleteComment, listComments, listRevisions, acceptRevision, rejectRevision, isTracking, setTracking, REVIEW_SKIP } from './review';
import { readDocumentPartCatalog, writeDocumentPart, type DocumentPart } from './document-parts';
import { resolveDocumentSectionParts, resolveDocumentPageParts, type DocumentPartType } from './document-part-layout';
import { flushPagination, paginationPartContext, setPaginationParts, type PaginationParts } from './pagination';
import { serializeXml } from './ooxml-preservation';
import { documentSections, sectionAt, readSectionProperties, validatedSectionPage, writeSectionProperties } from './section-layout';

type PartOverride={path:string;content:JSONContent};
const failure=(error:unknown)=>uiNotice(error instanceof Error?error.message:String(error));
export async function exportWithParts(content:JSONContent,options:Parameters<typeof exportDocx>[1]) {
  let result=await exportDocx(content,options);
  for(const part of (content.attrs?.parts??[]) as PartOverride[])result=await writeDocumentPart(result,part.path,part.content);
  return result;
}
function dialog(title:string) {
  const dlg=document.createElement('dialog');dlg.className='advanced-dialog';
  const heading=document.createElement('div');heading.className='dialog-title';heading.textContent=title;
  const form=document.createElement('form');form.className='dialog-content';
  const body=document.createElement('div');body.className='advanced-fields';
  const controls=document.createElement('div');controls.className='dialog-actions';
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='취소';cancel.onclick=()=>dlg.close();
  const submit=document.createElement('button');submit.className='primary';submit.textContent='적용';
  controls.append(cancel,submit);form.append(body,controls);dlg.append(heading,form);document.body.append(dlg);
  const unbind=bindControls(dlg);
  dlg.addEventListener('close',()=>{unbind();dlg.remove();},{once:true});dlg.showModal();
  return {dlg,form,body,submit};
}
function field(host:HTMLElement,label:string,value:string,type='text') {
  const row=document.createElement('label');row.textContent=label;
  const input=document.createElement('input');input.type=type;input.value=value;row.append(input);host.append(row);return input;
}
function choice(host:HTMLElement,label:string,items:[string,string][]) {
  const row=document.createElement('label');row.textContent=label;const input=document.createElement('select');
  for(const [v,t]of items)input.add(new Option(t,v));row.append(input);host.append(row);return input;
}
function actionButton(label:string,run:()=>void) {const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=run;return b;}
const descendants=(doc:Document|Element,name:string)=>Array.from(doc.getElementsByTagNameNS('*',name));
export function installAdvancedEditing(editor:Editor,options:{getSource:()=>Uint8Array|undefined;getPage?:()=>PageSettings;extensions:()=>Extensions;toast:(message:string,error?:boolean)=>void}) {
  const {toast}=options;
  const tab=document.createElement('button');tab.dataset.tab='review';tab.role='tab';tab.textContent='검토';tab.setAttribute('aria-selected','false');document.querySelector('.tabs')!.append(tab);
  const panel=document.createElement('div');panel.id='panel-review';panel.className='panel';panel.hidden=true;
  panel.innerHTML='<div class="panel-heading">메모 및 변경 내역</div><section class="control-section"><button class="full" data-advanced="tracking">변경 추적 켜기</button><p class="field-note">같은 문단 안의 텍스트 삽입·삭제를 기록합니다.</p><button class="full" data-advanced="comment">선택한 텍스트에 메모</button></section><section class="control-section"><div class="field-label">메모</div><div id="document-comments"></div></section><section class="control-section"><div class="field-label">변경 내역</div><div id="document-revisions"></div></section>';
  document.querySelector('.inspector')!.append(panel);
  const unbindPanel=bindControls(panel);
  const imageInput=document.createElement('input');imageInput.type='file';imageInput.accept='image/png,image/jpeg';imageInput.hidden=true;document.body.append(imageInput);
  const bank=document.createElement('div');bank.className='document-part-bank';bank.setAttribute('aria-hidden','true');bank.setAttribute('inert','');
  editor.view.dom.closest('.document-wrap')!.append(bank);
  // A part is measured as ordinary content, never as another paginated document.
  const partExtensions=()=>options.extensions().filter(extension=>extension.name!=='officerPagination');
  let previewEditors:Editor[]=[],previewVersion=0,previousParts:unknown,baseSource:Uint8Array|undefined,baseCatalog:ReturnType<typeof readDocumentPartCatalog>|undefined,partsReady:Promise<PaginationParts>|undefined,disposed=false;
  function refreshParts(force=false):Promise<PaginationParts>{
    const overrides=(editor.state.doc.attrs.parts??[]) as PartOverride[];const source=options.getSource();
    if(!force&&previousParts===editor.state.doc.attrs.parts&&baseSource===source&&partsReady)return partsReady;
    previousParts=editor.state.doc.attrs.parts;const version=++previewVersion;
    if(source!==baseSource||!baseCatalog){baseSource=source;baseCatalog=readDocumentPartCatalog(source);}
    const pending=baseCatalog.then(catalog=>{
      if(disposed)return {catalog,elements:new Map<string,HTMLElement>()};
      if(version!==previewVersion)return partsReady!;
      const parts=new Map(catalog.parts.map(part=>[part.path,part]));
      for(const override of overrides){
        const original=parts.get(override.path);
        const kind=original?.kind??(override.path==='word/header1.xml'?'header':override.path==='word/footer1.xml'?'footer':undefined);
        if(!kind)throw new Error(language()==='en'?'Unknown header or footer path: '+override.path:`원본에 없는 머리말·꼬리말 경로입니다: ${override.path}`);
        parts.set(override.path,{...(original??{path:override.path,kind,type:'default',warnings:[]}),content:override.content});
      }
      const staged=document.createDocumentFragment(),views:Editor[]=[],elements=new Map<string,HTMLElement>();
      try{for(const part of parts.values()){
        const host=document.createElement('div');host.className='document-part';host.dataset.partPath=part.path;host.dataset.partKind=part.kind;staged.append(host);
        const view=new Editor({element:host,extensions:partExtensions(),content:part.content,editable:false,editorProps:{attributes:{'aria-label':part.kind==='header'?'머리말 미리보기':'꼬리말 미리보기'}}});
        views.push(view);elements.set(part.path,view.view.dom);
      }}catch(error){views.forEach(view=>view.destroy());throw error;}
      previewEditors.forEach(view=>view.destroy());previewEditors=views;bank.replaceChildren(staged);
      document.dispatchEvent(new Event('document-parts-updated'));
      return {catalog,elements};
    });
    partsReady=pending;setPaginationParts(editor.view.dom,pending);
    void pending.catch(error=>{
      if(disposed||version!==previewVersion)return;
      toast(uiLabel('머리말·꼬리말 미리보기를 준비하지 못했습니다.')+' '+failure(error),true);
    });
    return pending;
  }
  imageInput.multiple=true;
  imageInput.onchange=async()=>{try{await insertImageFiles(editor,imageInput.files??[]);}catch(error){toast(failure(error),true);}finally{imageInput.value='';}};
  function editObject(pos=editor.state.selection.from) {
    const node=editor.state.doc.nodeAt(pos);if(node?.type.name==='sectionBreak'){sectionDialog(pos);return;}if(!node||!['image','ooxmlInline','ooxmlBlock'].includes(node.type.name)){toast('그림·수식·도형·구역 나누기를 먼저 선택하세요.');return;}
    const original=node;const {dlg,body,form}=dialog(node.type.name==='image'?'그림 속성':'개체 편집');
    const attrs={...node.attrs};let apply:()=>void;
    if(node.type.name==='image'){
      const width=field(body,'너비 (px)',String(Math.round(attrs.width)),'number');width.min='1';width.max='3000';width.required=true;
      const height=field(body,'높이 (px)',String(Math.round(attrs.height)),'number');height.min='1';height.max='3000';height.required=true;
      const alt=field(body,'대체 텍스트',attrs.alt??'');
      const wrap=choice(body,'배치',[['inline','글자처럼'],['left','왼쪽 · 글 둘러싸기'],['right','오른쪽 · 글 둘러싸기']]);wrap.value=attrs.wrap||'inline';
      apply=()=>{attrs.width=Number(width.value);attrs.height=Number(height.value);attrs.alt=alt.value;attrs.wrap=wrap.value;};
    }else{
      const xml=objectDocument(attrs.xml);if(!xml){dlg.close();return;}
      const texts=descendants(xml,'t');
      const inputs=texts.map((t,i)=>field(body,texts.length===1?'내용':`${uiLabel('내용')} ${i+1}`,t.textContent??''));
      if(!texts.length){const p=document.createElement('p');p.textContent='이 개체는 원본 형식으로 보존됩니다. 세부 속성은 원래 문서 앱에서 편집하세요.';body.append(p);}
      const sizes=descendants(xml,'extent').concat(descendants(xml,'ext')).filter(e=>e.hasAttribute('cx'));
      const width=sizes.length?field(body,'너비 (px)',String(Math.round(Number(sizes[0].getAttribute('cx'))/9525)),'number'):null;
      const height=sizes.length?field(body,'높이 (px)',String(Math.round(Number(sizes[0].getAttribute('cy'))/9525)),'number'):null;
      for(const input of [width,height])if(input){input.min='1';input.max='3000';input.required=true;}
      apply=()=>{texts.forEach((t,i)=>t.textContent=inputs[i].value);if(width&&height)for(const size of sizes){size.setAttribute('cx',String(Math.round(Number(width.value)*9525)));size.setAttribute('cy',String(Math.round(Number(height.value)*9525)));}attrs.xml=serializeXml(xml.documentElement);};
    }
    form.onsubmit=e=>{e.preventDefault();if(editor.state.doc.nodeAt(pos)!==original){toast('편집 중 개체가 바뀌었습니다. 다시 선택하세요.',true);dlg.close();return;}apply();editor.view.dispatch(editor.state.tr.setNodeMarkup(pos,undefined,attrs));dlg.close();editor.commands.focus();};
  }
  function sectionDialog(pos?:number){
    const original=pos===undefined?undefined:editor.state.doc.nodeAt(pos);
    const fallback=options.getPage?.()??DEFAULT_PAGE;
    const page={...fallback,...readSectionProperties(original?.attrs.xml).page};
    const originalXml=original?.attrs.xml??'<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:type w:val="nextPage"/></w:sectPr>';
    const {dlg,body,form}=dialog(pos===undefined?'구역 나누기 삽입':'이 나누기 앞의 구역 설정');
    const fields=[['폭','width'],['높이','height'],['위 여백','marginTop'],['아래 여백','marginBottom'],['왼쪽 여백','marginLeft'],['오른쪽 여백','marginRight']] as const;
    const inputs=fields.map(([label,name])=>{const input=field(body,`${uiLabel(label)} (mm)`,String(Math.round(page[name]*100)/100),'number');input.min='0';input.max='1000';input.step='0.01';input.required=true;return input;});
    form.onsubmit=e=>{
      e.preventDefault();
      try{
        const next={...page};fields.forEach(([,name],i)=>{if(!inputs[i].value.trim())throw new Error('용지 크기와 여백을 숫자로 입력하세요.');next[name]=Number(inputs[i].value);});
        validatedSectionPage(next);
        if(pos!==undefined){
          if(editor.state.doc.nodeAt(pos)!==original)throw new Error('문서가 바뀌었습니다. 다시 선택하세요.');
          // Unchanged rounded display values must not rewrite the source XML.
          if(fields.every(([,name],i)=>Number(inputs[i].value)===Math.round(page[name]*100)/100)){dlg.close();return;}
          const attrs={...original!.attrs,xml:writeSectionProperties(originalXml,next),page:next};
          editor.view.dispatch(closeHistory(editor.state.tr.setNodeMarkup(pos,undefined,attrs).setMeta(REVIEW_SKIP,true)));
          editor.view.dispatch(closeHistory(editor.state.tr));
        }else editor.chain().focus().insertContent({type:'sectionBreak',attrs:{xml:writeSectionProperties(originalXml,next),page:next}}).run();
        dlg.close();
      }catch(error){toast(failure(error),true);}
    };
  }
  function insertEquation() {
    const {dlg,body,form}=dialog('수식 삽입');const kind=choice(body,'형식',[['text','일반 수식'],['fraction','분수'],['superscript','거듭제곱'],['sqrt','제곱근']]);
    const first=field(body,'내용 / 분자 / 밑','x');const second=field(body,'분모 / 지수','2');
    form.onsubmit=e=>{e.preventDefault();editor.chain().focus().insertContent(createEquation(kind.value as 'text',first.value,second.value)).run();dlg.close();};
  }
  function insertShape() {
    const {dlg,body,form}=dialog('도형 삽입');const kind=choice(body,'모양',[['rect','사각형'],['ellipse','타원']]);
    const label=field(body,'내용','');const width=field(body,'너비 (px)','200','number');const height=field(body,'높이 (px)','100','number');const fill=field(body,'채우기 색','#e8edf5','color');
    for(const input of [width,height]){input.min='24';input.max='700';input.required=true;}
    form.onsubmit=e=>{e.preventDefault();editor.chain().focus().insertContent(createShape(kind.value as 'rect',label.value,Number(width.value),Number(height.value),fill.value)).run();dlg.close();};
  }
  function commentDialog(id?:string,text='') {
    const {dlg,body,form}=dialog(id?'메모 편집':'메모 추가');const input=document.createElement('textarea');input.rows=5;input.value=text;input.required=true;input.setAttribute('aria-label','메모 내용');body.append(input);
    const selection={from:editor.state.selection.from,to:editor.state.selection.to};
    form.onsubmit=e=>{e.preventDefault();try{if(id)updateComment(editor,id,input.value);else addComment(editor,{text:input.value,author:uiLabel('작성자'),...selection});dlg.close();refresh();}catch(error){toast(failure(error),true);}};
  }
  function refresh(){
    panel.querySelector('[data-advanced="tracking"]')!.textContent=isTracking(editor)?'변경 추적 끄기':'변경 추적 켜기';
    const comments=panel.querySelector('#document-comments')!;comments.replaceChildren();
    for(const c of listComments(editor)){const row=document.createElement('div');row.className='review-entry';const p=document.createElement('p');p.dataset.userContent='';p.textContent=`${c.author||uiLabel('작성자')}: ${c.text}`;row.append(p,actionButton('편집',()=>commentDialog(c.id,c.text)),actionButton('삭제',()=>{deleteComment(editor,c.id);refresh();}));comments.append(row);}
    if(!comments.childNodes.length)comments.textContent='메모 없음';
    const revisions=panel.querySelector('#document-revisions')!;revisions.replaceChildren();
    for(const r of listRevisions(editor)){const row=document.createElement('div');row.className='review-entry';const p=document.createElement('p');p.dataset.userContent='';p.textContent=`${uiLabel(r.type==='insertion'?'추가':'삭제')}: ${r.text}`;row.append(p,actionButton('수락',()=>{acceptRevision(editor,r.id);refresh();}),actionButton('거절',()=>{rejectRevision(editor,r.id);refresh();}));revisions.append(row);}
    if(!revisions.childNodes.length)revisions.textContent='변경 내역 없음';
  }
  const partDialogs=new Set<HTMLDialogElement>();
  async function editPart(kind:'header'|'footer') {
    const initial=editor.state.doc,source=options.getSource();
    const position=editor.state.selection instanceof NodeSelection?editor.state.selection.from:editor.state.selection.head;
    const {catalog}=await refreshParts();if(disposed)return;await flushPagination(editor.view.dom);
    if(disposed)return;
    if(editor.state.doc!==initial||options.getSource()!==source){toast('본문이 바뀌었습니다. 영역을 다시 열어주세요.',true);return;}
    const originalOverrides:PartOverride[]=structuredClone(initial.attrs.parts??[]);
    const overrides=Object.fromEntries(originalOverrides.map(part=>[part.path,part.content]));
    const sections=documentSections(initial,options.getPage?.()??DEFAULT_PAGE);
    const resolved=resolveDocumentSectionParts(catalog,sections.map(section=>section.xml),overrides);
    const current=paginationPartContext(editor.view.dom,position);
    const sectionIndex=current?.sectionIndex??sectionAt(initial,position,options.getPage?.()??DEFAULT_PAGE).index;
    const section=resolved[sectionIndex];
    const page=current??{firstPage:true,pageNumber:section.pageNumberStart??1};
    const applied=resolveDocumentPageParts(section,page),currentPart=applied[kind];
    const english=language()==='en';
    const label=uiLabel(kind==='header'?'머리말':'꼬리말'),variants:DocumentPartType[]=['default','first','even'];
    const typeLabels:Record<DocumentPartType,string>={default:uiLabel('기본'),first:uiLabel('첫 페이지'),even:uiLabel('짝수 페이지')};
    const parts=new Map<string,DocumentPart>(catalog.parts.filter(part=>part.kind===kind).map(part=>[part.path,part]));
    const usage=new Map<string,string[]>();
    for(const entry of resolved)for(const type of variants){
      const part=(kind==='header'?entry.headers:entry.footers)[type];if(!part)continue;
      parts.set(part.path,part);
      const enabled=type==='default'||type==='first'&&entry.titlePage||type==='even'&&entry.evenAndOddHeaders;
      if(enabled)usage.set(part.path,[...(usage.get(part.path)??[]),`${english?'Section':'구역'} ${entry.index+1} · ${typeLabels[type]}`]);
    }
    const defaultPath=`word/${kind}1.xml`;
    const canCreateDefault=!parts.has(defaultPath)&&!resolved.some(entry=>(kind==='header'?entry.headers:entry.footers).default);
    const items:[string,string][]=Array.from(parts.values(),part=>[part.path,`${(usage.get(part.path)??[uiLabel('현재 사용되지 않는 영역')]).join(' / ')} · ${part.path.split('/').at(-1)}`]);
    if(canCreateDefault)items.push([defaultPath,english?`Create default ${kind} for all sections`:`모든 구역 · 기본 ${label} 만들기`]);
    let selected=currentPart?.path??(canCreateDefault&&applied.type==='default'?defaultPath:'');
    if(!selected)items.unshift(['',english?`No ${typeLabels[applied.type].toLowerCase()} ${kind} for this section`:`현재 구역 · ${typeLabels[applied.type]} ${label} 없음`]);
    const {dlg,body,form}=dialog(english?`Edit ${kind}`:`${label} 편집`);dlg.classList.add('part-dialog');partDialogs.add(dlg);
    const context=document.createElement('p');context.className='field-note';context.textContent=english?`Section ${sectionIndex+1} · Page ${page.pageNumber} · ${typeLabels[applied.type]} ${kind}`:`현재 구역 ${sectionIndex+1} · ${page.pageNumber}쪽 · ${typeLabels[applied.type]} ${label}`;body.append(context);
    const select=choice(body,'편집할 문서 영역',items);select.value=selected;
    const notice=document.createElement('p');notice.className='field-note';notice.dataset.partImpact='';notice.setAttribute('aria-live','polite');body.append(notice);
    const toolbar=document.createElement('div');toolbar.className='part-toolbar';const host=document.createElement('div');host.className='part-editor';body.append(toolbar,host);
    const edits=new Map<string,JSONContent>(),baselines=new Map<string,string>();
    const getContent=(path:string):JSONContent=>edits.get(path)??overrides[path]??parts.get(path)?.content??{type:'doc',content:[{type:'paragraph'}]};
    const partEditor=new Editor({element:host,extensions:partExtensions(),content:getContent(selected),editable:!!selected,editorProps:{attributes:{'aria-label':english?label+' text':`${label} 본문`,spellcheck:'false'}}});
    toolbar.append(actionButton('굵게',()=>partEditor.chain().focus().toggleBold().run()),actionButton('기울임',()=>partEditor.chain().focus().toggleItalic().run()),actionButton('위 첨자',()=>partEditor.chain().focus().toggleScriptPosition('superscript').run()),actionButton('아래 첨자',()=>partEditor.chain().focus().toggleScriptPosition('subscript').run()),actionButton('왼쪽',()=>partEditor.chain().focus().setParagraphFormat({textAlign:'left'}).run()),actionButton('가운데',()=>partEditor.chain().focus().setParagraphFormat({textAlign:'center'}).run()),actionButton('오른쪽',()=>partEditor.chain().focus().setParagraphFormat({textAlign:'right'}).run()),actionButton('실행 취소',()=>partEditor.chain().focus().undo().run()),actionButton('다시 실행',()=>partEditor.chain().focus().redo().run()));
    toolbar.append(actionButton('쪽 번호',()=>partEditor.chain().focus().insertContent(createPageField('PAGE')).run()),actionButton('전체 쪽 수',()=>partEditor.chain().focus().insertContent(createPageField('NUMPAGES')).run()));
    if(selected)baselines.set(selected,JSON.stringify(partEditor.getJSON()));
    const updateNotice=()=>{
      partEditor.setEditable(!!selected);toolbar.querySelectorAll('button').forEach(button=>button.disabled=!selected);
      const uses=usage.get(selected)??[];
      if(english){
        notice.textContent=!selected?'No linked part. Choose an existing one to edit.'
          :canCreateDefault&&selected===defaultPath?`The new ${kind} applies to all sections. First and even page settings are preserved.`
          :uses.length>1?'Changes affect these linked parts: '+uses.join(', ')
          :uses.length?'Applies to '+uses[0]:'No pages display this part. Its links and contents are preserved.';
        return;
      }
      notice.textContent=!selected?'이 페이지에는 연결된 영역이 없습니다. 목록에서 기존 영역을 선택해 편집할 수 있습니다.':canCreateDefault&&selected===defaultPath?`새 기본 ${label}은 모든 구역에 적용됩니다. 첫 페이지·짝수 페이지 전용 영역은 그대로 유지됩니다.`:uses.length>1?`연결된 영역을 함께 바꿉니다: ${uses.join(', ')}.`:uses.length?`적용 영역: ${uses[0]}.`:'현재 표시하는 페이지가 없는 영역입니다. 기존 연결과 내용을 보존합니다.';
    };
    const capture=()=>{if(!selected)return;const content=partEditor.getJSON();if(JSON.stringify(content)===baselines.get(selected))edits.delete(selected);else edits.set(selected,content);};
    let composing=false;
    form.addEventListener('compositionstart',()=>{composing=true;});form.addEventListener('compositionend',()=>{composing=false;});
    // The embedded editor can consume Escape as a selection shortcut. Give
    // the dialog priority, leaving an active IME to handle its own cancellation.
    host.addEventListener('keydown',event=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.keyCode===229
        ||composing||partEditor.view.composing||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
      event.preventDefault();event.stopPropagation();dlg.close();
    },true);
    select.onchange=()=>{
      if(composing||partEditor.view.composing){select.value=selected;toast('한글 입력을 마친 뒤 영역을 바꿔주세요.');return;}
      capture();selected=select.value;partEditor.commands.setContent(getContent(selected));
      partEditor.view.updateState(EditorState.create({doc:partEditor.state.doc,schema:partEditor.schema,plugins:partEditor.state.plugins}));
      if(selected&&!baselines.has(selected))baselines.set(selected,JSON.stringify(partEditor.getJSON()));updateNotice();
    };
    updateNotice();
    dlg.addEventListener('close',()=>{partDialogs.delete(dlg);partEditor.destroy();},{once:true});
    form.onsubmit=e=>{
      e.preventDefault();if(composing||partEditor.view.composing){toast('한글 입력을 마친 뒤 적용하세요.');return;}
      if(editor.state.doc!==initial||options.getSource()!==source){toast('본문이 바뀌었습니다. 영역을 다시 열어주세요.',true);dlg.close();return;}
      capture();if(!edits.size){dlg.close();return;}
      const next=originalOverrides.map(part=>edits.has(part.path)?{path:part.path,content:edits.get(part.path)!}:part);
      for(const [path,content]of edits)if(!next.some(part=>part.path===path))next.push({path,content});
      editor.view.dispatch(closeHistory(editor.state.tr.setDocAttribute('parts',next).setMeta(REVIEW_SKIP,true)));
      editor.view.dispatch(closeHistory(editor.state.tr));dlg.close();toast('적용했습니다. 실행 취소로 되돌릴 수 있습니다.');
    };
  }
  const editDocumentObject=((e:CustomEvent)=>{if(e.detail.editor===editor)editObject(e.detail.pos);}) as EventListener;
  document.addEventListener('edit-document-object',editDocumentObject);
  const toggleTracking=()=>{setTracking(editor,!isTracking(editor),'작성자',message=>toast(message,true));refresh();};
  panel.addEventListener('click',e=>{const action=(e.target as HTMLElement).closest<HTMLElement>('[data-advanced]')?.dataset.advanced;if(action==='tracking')toggleTracking();if(action==='comment')commentDialog();});
  const update=()=>{refresh();void refreshParts();},loaded=()=>{refresh();void refreshParts(true);};
  editor.on('update',update);document.addEventListener('document-loaded',loaded);refresh();void refreshParts(true);
  editor.on('destroy',()=>{unbindPanel();disposed=true;previewVersion++;previewEditors.forEach(view=>view.destroy());for(const dlg of partDialogs)dlg.close();bank.remove();imageInput.remove();tab.remove();panel.remove();document.removeEventListener('document-loaded',loaded);document.removeEventListener('edit-document-object',editDocumentObject);editor.off('update',update);});
  return {'image':()=>imageInput.click(),'object-edit':()=>editObject(),'equation':insertEquation,'shape':insertShape,'header':()=>editPart('header'),'footer':()=>editPart('footer'),'comment':()=>commentDialog(),'tracking':toggleTracking,'section':()=>sectionDialog()};
}

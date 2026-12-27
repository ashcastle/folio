import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import init, { HwpDocument } from './core/rhwp.js';
import { captureHwpDocument, applyHwpTools, focusHwpAiChange } from './studio/src/officer-ai';
import { SnapshotCommand } from './studio/src/engine/command';
import { CommandHistory } from './studio/src/engine/history';
import { consumeWasmDocumentExport } from './studio/src/core/export-content-loss';
import type { WasmBridge } from './studio/src/core/wasm-bridge';
import { InputHandler } from './studio/src/engine/input-handler';
import type { DocumentPosition } from './studio/src/core/types';
import { readHwpContext, validateHwpTools } from '../../src/hwp-tools';
import { installOfficerBridge } from './studio/src/officer-bridge';
import { EventBus } from './studio/src/core/event-bus';
import { CursorState } from './studio/src/engine/cursor';

beforeAll(async()=>{await init({module_or_path:readFileSync('vendor/rhwp/core/rhwp_bg.wasm')});});
function fixture(){
  const doc=HwpDocument.createEmpty();doc.createBlankDocument();doc.insertText(0,0,0,'원래 제목');
  doc.splitParagraph(0,0,5);doc.insertText(0,1,0,'보존할 문단');
  const table=JSON.parse(doc.createTable(0,1,7,2,2));doc.insertTextInCell(0,table.paraIdx,table.controlIdx,0,0,0,'원래 셀');
  const history=new CommandHistory();let pos:DocumentPosition={sectionIndex:0,paragraphIndex:0,charOffset:0};
  const wasm=new Proxy({
    requiresPasswordForSave:false,
    exportHwpxWithReport:()=>consumeWasmDocumentExport(doc.exportHwpxWithReport()),
    exportHwpWithReport:()=>consumeWasmDocumentExport(doc.exportHwpWithReport()),
  },{get(target,key){if(key in target)return Reflect.get(target,key);return(...args:unknown[])=>{const out=(doc as unknown as Record<PropertyKey,(...args:unknown[])=>unknown>)[key](...args);return typeof out==='string'&&!['getTextRange','getTextInCell'].includes(String(key))?JSON.parse(out):out;};}}) as unknown as WasmBridge;
  const input={executeOperation:vi.fn((desc:{operationType:string;operation:(wasm:WasmBridge)=>DocumentPosition})=>{pos=history.execute(new SnapshotCommand(desc.operationType,pos,pos,desc.operation),wasm);}),exitCellSelectionMode:vi.fn()} as unknown as InputHandler;
  return {doc,wasm,input,history,table,pos:()=>pos,free:()=>doc.free()};
}

describe('HWP AI 실제 WASM 트랜잭션',()=>{
  it('변경 위치 선택은 실제 WASM 본문·셀 내용을 보존하고 실행 취소를 만들지 않는다',async()=>{
    const f=fixture();try{
      const before=await captureHwpDocument(f.wasm),cursor=new CursorState(f.wasm);
      const container={scrollTop:0,scrollHeight:3000,clientHeight:500};
      const input={wasm:f.wasm,cursor,isComposing:false,active:false,container,virtualScroll:{getPageOffset:()=>1000},viewportManager:{getZoom:()=>1},cellSelectionRenderer:{clear:vi.fn()},exitFootnoteModeForBodyNavigation:vi.fn(),updateCaret:vi.fn(),focusTextarea:vi.fn(),focusBodyParagraph:InputHandler.prototype.focusBodyParagraph,focusCellParagraph:InputHandler.prototype.focusCellParagraph} as unknown as InputHandler;
      focusHwpAiChange(f.wasm,input,before,{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'새 제목'}});
      expect(cursor.getSelection()).toMatchObject({anchor:{sectionIndex:0,paragraphIndex:0,charOffset:0},focus:{sectionIndex:0,paragraphIndex:0,charOffset:5}});
      const cell=before.tables[0].cells[0].paragraphs[0];
      focusHwpAiChange(f.wasm,input,before,{name:'hwp_set_cell_text',arguments:{id:cell.id,text:'새 셀'}});
      expect(cursor.getSelection()).toMatchObject({anchor:{parentParaIndex:cell.paragraph,cellIndex:0,cellParaIndex:0,charOffset:0},focus:{parentParaIndex:cell.paragraph,cellIndex:0,cellParaIndex:0,charOffset:4}});
      expect(container.scrollTop).toBeGreaterThan(0);
      focusHwpAiChange(f.wasm,input,before,{name:'hwp_insert_paragraph',arguments:{afterId:'s0:p0',id:'new-paragraph',text:'추가'}});
      expect(cursor.getSelection()?.anchor).toMatchObject({paragraphIndex:0,charOffset:0});
      expect(await captureHwpDocument(f.wasm)).toEqual(before);expect(f.history.canUndo()).toBe(false);expect(f.input.executeOperation).not.toHaveBeenCalled();
      const selected=cursor.getSelection();
      expect(input.focusCellParagraph(0,cell.paragraph,cell.cell!.controlIndex,0,0,999)).toBe(false);
      expect(cursor.getSelection()).toEqual(selected);
    }finally{f.free();}
  });

  it('본문과 셀에 구조화 ID를 부여하고 표를 소유한 문단은 치환하지 못하게 표시한다',async()=>{
    const f=fixture();try{
      const document=await captureHwpDocument(f.wasm);
      expect(document.paragraphs[0]).toMatchObject({id:'s0:p0',text:'원래 제목',editable:true});
      expect(document.tables).toHaveLength(1);expect(document.tables[0].cells).toHaveLength(4);
      expect(document.tables[0].cells[0].paragraphs[0]).toMatchObject({kind:'cell',text:'원래 셀',editable:true});
      expect(document.paragraphs[f.table.paraIdx]).toMatchObject({editable:false});
      expect(readHwpContext(document).paragraphs[0]).not.toHaveProperty('section');
      expect(()=>validateHwpTools(document,[{name:'hwp_replace_paragraph',arguments:{id:`s0:p${f.table.paraIdx}`,text:'표를 지울 텍스트'}}])).toThrow('개체');
    }finally{f.free();}
  });

  it('제목·새 문단·셀·서식을 한 번에 적용하고 단 한 번의 실행 취소와 재실행으로 복구한다',async()=>{
    const f=fixture();try{
      const before=await captureHwpDocument(f.wasm),cell=before.tables[0].cells[0].paragraphs[0].id;
      const result=applyHwpTools(f.wasm,f.input,before,[
        {name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'수정된 제목 🧑'}},
        {name:'hwp_insert_paragraph',arguments:{afterId:'s0:p0',id:'new-intro',text:'새 소개 문단'}},
        {name:'hwp_format_paragraph',arguments:{id:'new-intro',bold:true,fontSize:18,color:'#123456',alignment:'center'}},
        {name:'hwp_set_cell_text',arguments:{id:cell,text:'수정 셀 😀'}},
      ]);
      const after=await captureHwpDocument(f.wasm);
      expect(result.changes).toHaveLength(4);expect(f.input.executeOperation).toHaveBeenCalledOnce();
      expect(after.paragraphs[0].text).toBe('수정된 제목 🧑');expect(after.paragraphs[1]).toMatchObject({text:'새 소개 문단',format:{bold:true,fontSize:18,color:'#123456',alignment:'center'}});
      expect(after.paragraphs[2].text).toBe('보존할 문단');expect(after.tables[0].cells[0].paragraphs[0].text).toBe('수정 셀 😀');
      f.history.undo(f.wasm);expect(await captureHwpDocument(f.wasm)).toEqual(before);expect(f.history.canUndo()).toBe(false);
      f.history.redo(f.wasm);expect(await captureHwpDocument(f.wasm)).toEqual(after);
    }finally{f.free();}
  });

  it('새 표 추가 후 기존 표 셀 ID가 같은 배치 안에서 이동된 주소를 정확히 가리킨다',async()=>{
    const f=fixture();try{
      const before=await captureHwpDocument(f.wasm),cell=before.tables[0].cells[0].paragraphs[0].id;
      applyHwpTools(f.wasm,f.input,before,[
        {name:'hwp_insert_table',arguments:{afterId:'s0:p0',id:'new-table',rows:[['항목','가격'],['개발','300,000']]}},
        {name:'hwp_set_cell_text',arguments:{id:cell,text:'원래 표도 수정'}},
        {name:'hwp_replace_paragraph',arguments:{id:'s0:p1',text:'뒤 문단 수정'}},
      ]);
      const after=await captureHwpDocument(f.wasm);expect(after.tables).toHaveLength(2);
      expect(after.tables[0].cells.map(cell=>cell.paragraphs[0].text)).toEqual(['항목','가격','개발','300,000']);
      expect(after.tables[1].cells[0].paragraphs[0].text).toBe('원래 표도 수정');expect(after.paragraphs.some(p=>p.text==='뒤 문단 수정')).toBe(true);
      f.history.undo(f.wasm);expect(await captureHwpDocument(f.wasm)).toEqual(before);
    }finally{f.free();}
  });

  it('배치 중간 엔진 실패는 먼저 바뀐 제목까지 복구하고 실행 취소 기록을 남기지 않는다',async()=>{
    const f=fixture();try{
      const before=await captureHwpDocument(f.wasm),cell=before.tables[0].cells[0].paragraphs[0].id;
      Object.defineProperty(f.wasm,'insertTextInCell',{value:()=>{throw new Error('fixture engine failure');}});
      expect(()=>applyHwpTools(f.wasm,f.input,before,[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'잠깐 변경'}},{name:'hwp_set_cell_text',arguments:{id:cell,text:'실패'}}])).toThrow('fixture engine failure');
      expect(await captureHwpDocument(f.wasm)).toEqual(before);expect(f.history.canUndo()).toBe(false);
    }finally{f.free();}
  });

  it('필드·보호 셀을 치환하지 않고 다른 문단 변경 및 저장에서 원본 개체를 보존한다',async()=>{
    const f=fixture();try{
      f.doc.insertClickHereField(0,1,0,'입력 안내','메모','서명란',true);
      f.doc.insertClickHereFieldInCell(0,f.table.paraIdx,f.table.controlIdx,0,0,0,false,'셀 필드','메모','셀필드',true);
      f.doc.setCellProperties(0,f.table.paraIdx,f.table.controlIdx,1,JSON.stringify({cellProtect:true}));
      const before=await captureHwpDocument(f.wasm),controls=JSON.parse(f.doc.getControls());
      // HWP's writer normalizes an empty table wrap value on every save. Compare
      // reopened object properties with the unedited file's own saved baseline.
      const baseline=new HwpDocument(f.wasm.exportHwpWithReport().bytes),savedControls=JSON.parse(baseline.getControls());baseline.free();
      expect(before.paragraphs[1].editable).toBe(false);
      expect(before.tables[0].cells[0].paragraphs[0].editable).toBe(false);
      expect(before.tables[0].cells[1].paragraphs[0]).toMatchObject({editable:false,reason:'보호된 셀입니다.'});
      for(const node of [before.paragraphs[1],...before.tables[0].cells.slice(0,2).map(cell=>cell.paragraphs[0])]){
        expect(()=>applyHwpTools(f.wasm,f.input,before,[{name:node.kind==='cell'?'hwp_set_cell_text':'hwp_replace_paragraph',arguments:{id:node.id,text:'삭제'}}])).toThrow();
      }
      expect(f.input.executeOperation).not.toHaveBeenCalled();
      applyHwpTools(f.wasm,f.input,before,[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'안전한 제목 수정'}}]);
      expect(JSON.parse(f.doc.getControls())).toEqual(controls);
      const exported=f.wasm.exportHwpWithReport();expect(exported.contentLoss.count).toBe(0);
      const reopened=new HwpDocument(exported.bytes);try{expect(JSON.parse(reopened.getControls())).toEqual(savedControls);expect(JSON.parse(reopened.getCellProperties(0,f.table.paraIdx,f.table.controlIdx,1))).toMatchObject({cellProtect:true});}finally{reopened.free();}
    }finally{f.free();}
  });

  it.each(['hwp','hwpx'] as const)('%s 저장·재열기 뒤에도 제목·표 수정과 서식이 유지된다',async type=>{
    const f=fixture();try{
      const before=await captureHwpDocument(f.wasm);
      applyHwpTools(f.wasm,f.input,before,[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'저장한 제목'}},{name:'hwp_format_paragraph',arguments:{id:'s0:p0',bold:true,fontSize:16}},{name:'hwp_set_cell_text',arguments:{id:before.tables[0].cells[0].paragraphs[0].id,text:'저장한 셀'}}]);
      const artifact=type==='hwp'?f.wasm.exportHwpWithReport():f.wasm.exportHwpxWithReport();expect(artifact.contentLoss.count).toBe(0);
      const reopened=new HwpDocument(artifact.bytes);try{expect(reopened.getTextRange(0,0,0,100)).toBe('저장한 제목');expect(JSON.parse(reopened.getCharPropertiesAt(0,0,0))).toMatchObject({bold:true,fontSize:1600});expect(reopened.getTextInCell(0,f.table.paraIdx,f.table.controlIdx,0,0,0,100)).toBe('저장한 셀');}finally{reopened.free();}
    }finally{f.free();}
  });

  it('iframe의 실제 브리지가 IME 조합·stale revision을 거부하고 단일 배치의 새 revision을 돌려준다',async()=>{
    const f=fixture(),events=new EventBus();try{
      Object.defineProperty(f.wasm,'pageCount',{get:()=>JSON.parse(f.doc.getDocumentInfo()).pageCount});
      Object.defineProperty(f.wasm,'getSourceFormat',{value:()=> 'hwpx'});
      Object.assign(f.input,{focusBodyParagraph:vi.fn(()=>true),focusCellParagraph:vi.fn(()=>true),getCharProperties:()=>({}),getParaProperties:()=>({}),flushDeferredPaginationIfNeeded:()=>{},hasDeferredPaginationPending:()=>false});
      const execute=f.input.executeOperation;
      f.input.executeOperation=(operation)=>{execute(operation);events.emit('document-changed');};
      const host={ready:Promise.resolve(),wasm:f.wasm,eventBus:events,input:()=>f.input,getContext:()=>({isDirty:f.history.canUndo(),canUndo:f.history.canUndo(),canRedo:f.history.canRedo(),hasSelection:false,inTable:false,zoom:1}),viewport:()=>undefined,automation:{execute:()=>({ok:true})},load:async()=>{},create:async()=>{},saved:async()=>{}};
      const api=installOfficerBridge(host as unknown as Parameters<typeof installOfficerBridge>[0]);await api.ready;
      document.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      await expect(api.capture()).rejects.toThrow('입력을 완료');
      document.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      const captured=await api.capture(),calls=[{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'브리지에서 수정'}}];
      const exporter=vi.spyOn(f.wasm,'exportHwpxWithReport');
      await api.focusAiChange(calls[0],captured.state.revision);
      const cell=captured.document.tables[0].cells[0].paragraphs[0];
      await api.focusAiChange({name:'hwp_set_cell_text',arguments:{id:cell.id,text:'수정안'}},captured.state.revision);
      expect(f.input.focusBodyParagraph).toHaveBeenCalledWith(0,0,5);
      expect(f.input.focusCellParagraph).toHaveBeenCalledWith(0,cell.paragraph,cell.cell!.controlIndex,0,0,4);
      expect(exporter).not.toHaveBeenCalled();expect(f.history.canUndo()).toBe(false);expect((await api.context()).revision).toBe(captured.state.revision);
      document.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      await expect(api.focusAiChange(calls[0],captured.state.revision)).rejects.toThrow('입력을 완료');
      document.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
      events.emit('document-changed');await expect(api.focusAiChange(calls[0],captured.state.revision)).rejects.toThrow('변경안 이후');
      events.emit('document-changed');await expect(api.applyTools(calls,captured.state.revision)).rejects.toThrow('변경안 이후');expect(f.history.canUndo()).toBe(false);
      const fresh=await api.capture(),result=await api.applyTools(calls,fresh.state.revision);
      expect(result.state.revision).toBe(fresh.state.revision+1);expect(result.state.dirty).toBe(true);expect(result.changes).toHaveLength(1);
      expect(f.doc.getTextRange(0,0,0,100)).toBe('브리지에서 수정');f.history.undo(f.wasm);expect(f.doc.getTextRange(0,0,0,100)).toBe('원래 제목');
    }finally{f.free();}
  });
});

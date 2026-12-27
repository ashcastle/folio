import { describe, expect, it } from 'vitest';
import { readHwpContext, validateHwpTools, type HwpAiDocument } from './hwp-tools';
import tools from './ai-hwp-tools.json';
const document:HwpAiDocument={kind:'hwp',paragraphs:[{id:'s0:p0',kind:'paragraph',text:'제목',section:0,paragraph:0,editable:true},{id:'s0:p1',kind:'paragraph',text:'보호',section:0,paragraph:1,editable:false,reason:'개체가 있습니다.'}],tables:[{id:'table',section:0,paragraph:2,controlIndex:0,rows:1,columns:1,cells:[{row:1,column:1,rowSpan:1,colSpan:1,paragraphs:[{id:'cell1',kind:'cell',text:'셀',section:0,paragraph:2,editable:true,cell:{controlIndex:0,cellIndex:0,cellParagraph:0}}]}]}],warnings:[]};
describe('HWP AI pure validation',()=>{
  it('새 문단 ID를 후속 서식에서 참조하고 원본 문서를 변경하지 않는다',()=>{
    const before=structuredClone(document);
    expect(validateHwpTools(document,[{name:'hwp_insert_paragraph',arguments:{afterId:'s0:p0',id:'new',text:'부제'}},{name:'hwp_format_paragraph',arguments:{id:'new',bold:true,fontSize:12}}]).changes).toHaveLength(2);
    expect(document).toEqual(before);expect(readHwpContext(document).tables[0].cells[0].paragraphs[0]).not.toHaveProperty('cell');
  });
  it.each([
    [{name:'execute_script',arguments:{id:'s0:p0'}}],
    [{name:'hwp_replace_paragraph',arguments:{id:'missing',text:'오류'}}],
    [{name:'hwp_replace_paragraph',arguments:{id:'s0:p1',text:'오류'}}],
    [{name:'hwp_replace_paragraph',arguments:{id:'cell1',text:'오류'}}],
    [{name:'hwp_set_cell_text',arguments:{id:'s0:p0',text:'오류'}}],
    [{name:'hwp_insert_paragraph',arguments:{afterId:'cell1',id:'new',text:'오류'}}],
    [{name:'hwp_insert_paragraph',arguments:{afterId:'s0:p0',id:'s0:p0',text:'오류'}}],
    [{name:'hwp_insert_table',arguments:{afterId:'s0:p0',id:'new',rows:[['a','b'],['c']]}}],
    [{name:'hwp_replace_paragraph',arguments:{id:'s0:p0',text:'새\n문단'}}],
    [{name:'hwp_format_paragraph',arguments:{id:'s0:p0',fontSize:1000}}],
    [{name:'hwp_format_paragraph',arguments:{id:'s0:p0',fontSize:12,script:'alert(1)'}}],
    [{name:'hwp_format_paragraph',arguments:{id:'s0:p0'}}],
  ])('지원하지 않는 대상·구조·인자 전체를 mutation 전에 거부한다 (%j)',calls=>{
    const before=structuredClone(document);expect(()=>validateHwpTools(document,[calls])).toThrow();expect(document).toEqual(before);
  });
  it('전송 도구 목록이 구현한 제한 도구와 일치한다',()=>{
    expect(tools.map(tool=>tool.function.name).sort()).toEqual(['hwp_format_paragraph','hwp_insert_paragraph','hwp_insert_table','hwp_replace_paragraph','hwp_set_cell_text']);
    expect(tools.every(tool=>tool.function.parameters.additionalProperties===false)).toBe(true);
  });
});

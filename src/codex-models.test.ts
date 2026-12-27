// @vitest-environment jsdom
import {describe,it,expect} from 'vitest';
import {CodexModelPicker,type CodexModel} from './codex-models';

const models:CodexModel[]=[
  {model:'capable',displayName:'Capable',description:'',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:['low','high','ultra'].map(reasoningEffort=>({reasoningEffort,description:''}))},
  {model:'quick',displayName:'Quick',description:'',isDefault:false,defaultReasoningEffort:'medium',supportedReasoningEfforts:['low','medium'].map(reasoningEffort=>({reasoningEffort,description:''}))},
];
function setup(){
  const model=document.createElement('select'),effort=document.createElement('select'),note=document.createElement('p');
  return {model,effort,note,picker:new CodexModelPicker(model,effort,note)};
}
function change(select:HTMLSelectElement,value:string){select.value=value;select.dispatchEvent(new Event('change'));}

describe('Codex model and Thinking picker',()=>{
  it('uses the live model catalog and only the selected model’s supported efforts',()=>{
    const {model,effort,picker}=setup();
    picker.setModels(models);
    expect(Array.from(model.options,o=>o.value)).toEqual(['','capable','quick']);
    expect(Array.from(effort.options,o=>o.value)).toEqual(['','low','high','ultra']);
    change(effort,'ultra');
    change(model,'quick');
    expect(Array.from(effort.options,o=>o.value)).toEqual(['','low','medium']);
    expect(picker.selection()).toEqual({codexModel:'quick',codexReasoningEffort:''});
    expect(effort.options[0].textContent).toContain('보통');
    change(effort,'low');change(model,'capable');
    expect(picker.selection().codexReasoningEffort).toBe('low');
  });
  it('restores saved choices after loading and blocks applying during failed refreshes',()=>{
    const {model,effort,picker}=setup();
    picker.setSelection('capable','high');picker.loading();
    expect(model.disabled&&effort.disabled).toBe(true);
    expect(()=>picker.selection()).toThrow('불러온 뒤');
    picker.setModels(models);
    expect(picker.selection()).toEqual({codexModel:'capable',codexReasoningEffort:'high'});
    picker.unavailable('재시도');expect(()=>picker.selection()).toThrow();
    picker.loading();picker.setModels(models);
    expect(picker.selection().codexReasoningEffort).toBe('high');
  });
  it('does not silently substitute a removed saved model or unsupported saved effort',()=>{
    const {model,effort,note,picker}=setup();
    picker.setSelection('removed','high');picker.setModels(models);
    expect(model.value).toBe('removed');expect(note.textContent).toContain('목록에 없습니다');
    expect(()=>picker.selection()).toThrow('모델');
    change(model,'quick');expect(picker.selection().codexReasoningEffort).toBe('');
    picker.setSelection('quick','ultra');expect(()=>picker.selection()).toThrow('Thinking');
    change(effort,'medium');expect(picker.selection().codexReasoningEffort).toBe('medium');
  });
  it('handles empty catalogs and displays model names as text',()=>{
    const {model,picker}=setup();picker.setModels([]);expect(model.disabled).toBe(true);
    picker.setModels([{...models[0],displayName:'<img src=x onerror=alert(1)>'}]);
    expect(model.querySelector('img')).toBeNull();expect(model.options[1].textContent).toContain('<img');
  });
});

import {describe,expect,it} from 'vitest';
import {groupLayout,hasBand,ribbonLabel,ribbonState} from './ribbon';

describe('Folio ribbon groups',()=>{
  it('rejects duplicate file menus, control commands, malformed engine state and unbounded keys',()=>{
    const value={tabs:['File','Home','FILE','파일',' 파일 ','파일(F)','File (&F)',' File',' @show','@hide','\nMenu','Home','Insert','x'.repeat(181)],active:'Home',collapsed:false};
    expect(ribbonState(value)?.tabs).toEqual(['Home','Insert']);
    for(const state of [null,{},true,{...value,collapsed:1},{...value,active:null},{...value,active:'@hide'},{...value,active:'xx\n'},
      {...value,tabs:Array(161).fill('Home')},{...value,tabs:['File','@show']}]){
      expect(ribbonState(state)).toBeUndefined();
    }
    expect(hasBand(ribbonState(value))).toBe(true);
    expect(hasBand(ribbonState({...value,backstage:true}))).toBe(false);
    expect(hasBand(ribbonState({...value,collapsed:true}))).toBe(false);
  });
  it('offers parallel views only when the installed engine implements them',()=>{
    const state={tabs:['MODEL','VIEW','@view-iso'],active:'MODEL',collapsed:false};
    for(const value of [undefined,false,1,'true',[]]){
      expect(ribbonState({...state,standardViews:value})?.standardViews).toBeUndefined();
    }
    expect(ribbonState({...state,fullModel:true})?.fullModel).toBe(true);
    expect(ribbonState({...state,fullModel:'true'})?.fullModel).toBeUndefined();
    expect(ribbonState({...state,tabs:['View'],fullModel:true})?.fullModel).toBeUndefined();
    expect(ribbonState({...state,standardViews:true})).toMatchObject({standardViews:true,tabs:['MODEL','VIEW']});
  });
  it('localizes the 3D design, drawing, sketch and rendering workspaces',()=>{
    for(const key of ['MODEL','SURFACE','ASSEMBLE','INSERT','INSPECT','ANNOTATE','MANAGE','VIEW',
      'SKETCH','FORM','ASSEMBLE MODE','SHEET METAL','WELDMENTS','DRAWING LAYOUT','DRAWING ANNOTATE',
      'DRAWING PARTS','DRAWING REVIEW','RENDER','RENDER APPEARANCE','RENDER SCENE','RENDER CAMERA']){
      expect(ribbonLabel(key),key).toMatch(/[가-힣]/);
    }
  });
  it.each(['word','grid','deck','solid'] as const)('keeps every tool group accessible at any width in %s',tool=>{
    const tabs=tool==='solid'?['MODEL','SURFACE','ASSEMBLE','INSERT','INSPECT','SHEET METAL','VIEW','SKETCH']
      :['Insert','Home','View','Review','Help','Design','Page Layout','Chart Design','Picture Format','Draw','Formulas'];
    const active=tabs.at(-1)!;
    const state=ribbonState({tabs,active,collapsed:false})!;
    for(const width of [380,690,760,818,1024,1120,1280,1800]){
      const {direct,rest,help,view}=groupLayout(tool,state,width);
      const all=[...direct,...rest,...(help?['Help']:[]),...(view?[view]:[])];
      expect(all.sort()).toEqual([...tabs].sort());
      expect(direct.map(ribbonLabel)).not.toContain('보기');
      if(direct.length)expect(direct).toContain(active);
      expect(new Set(direct.map(ribbonLabel)).size).toBe(direct.length);
      if(width<710)expect(direct).toHaveLength(0);
    }
  });
});

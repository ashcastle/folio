import {expect,it} from 'vitest';
import {setScrolledTransform,cancelRemovedSelection,formulaHangul,preserveSheetComposition,focusedSheetRender,spreadsheetRenderCompat,workbenchDelay} from './spreadsheet-render-compat.mjs';
import {readFileSync} from 'node:fs';

it('시트 본문과 렌더러가 모두 준비된 경우에만 첫 화면의 고정 대기를 생략한다',()=>{
  const path='node_modules/@univerjs/ui/lib/es/index.js',source=readFileSync(path,'utf8');
  const plugin=spreadsheetRenderCompat(),output=plugin.transform(source,path).code;
  expect(output).toContain('}, workbenchDelay(contentElement, this._renderManagerService.getRenderAll()));');
  expect(()=>plugin.transform(source.replace('this._changeRenderUnit(key, contentElement)','unknown()'),path)).toThrow('workbench mount');
  const content={isConnected:true,clientWidth:800,clientHeight:600},renders=new Map();
  expect(workbenchDelay(content,renders)).toBe(300);
  renders.set('input',{unitId:'editor',isMainScene:false});
  expect(workbenchDelay(content,renders)).toBe(300);
  renders.set('book',{unitId:'book',isMainScene:true});
  expect(workbenchDelay(content,renders)).toBe(0);
  for(const hidden of [{isConnected:false},{clientWidth:0},{clientHeight:0}]){
    expect(workbenchDelay({...content,...hidden},renders)).toBe(300);
  }
});

it('터치 뒤 늦게 온 포커스도 실제로 누른 수식 입력줄 캔버스에 전달한다',()=>{
  const surface=()=>({id:'univer-doc-main-canvas'});
  const cell=surface(),formula=surface(),units=new Map();
  const renders={getRenderUnitById:id=>units.get(id)};
  units.set('cell',{engine:{getCanvasElement:()=>cell}});
  const choose=target=>focusedSheetRender(renders,target,'cell','formula');
  expect(choose(formula)).toBe(units.get('cell'));
  units.set('formula',{engine:{getCanvasElement:()=>formula}});
  expect(choose(formula)).toBe(units.get('formula'));
  for(const other of [cell,surface(),null,undefined]){
    expect(choose(other)).toBe(units.get('cell'));
  }
  const path='node_modules/@univerjs/sheets-ui/lib/es/index.js';
  const source=readFileSync(path,'utf8');
  const plugin=spreadsheetRenderCompat();
  expect(plugin.transform(source,path).code).toContain(focusedSheetRender.toString());
  expect(()=>plugin.transform(source.replace('const cellEditorRender = this._injector.', 'const changed = this._injector.'),path)).toThrow('canvas focus');
});

it('수식 입력줄과 셀 사이에서 이미 조합을 시작한 대상만 일괄 포커스 해제에서 제외한다',()=>{
  for(const unit of ['cell','formula','comment']){
    for(const composing of [false,true])for(const active of [false,true]){
      const selection={_isIMEInputApply:composing,hasFocus:()=>active};
      expect(preserveSheetComposition(selection,unit,'cell','formula')).toBe(unit!=='comment'&&composing&&active);
    }
  }
  const path='node_modules/@univerjs/docs-ui/lib/es/index.js';
  const source=readFileSync(path,'utf8');
  const plugin=spreadsheetRenderCompat(),code=plugin.transform(source,path).code;
  expect(code).toContain(preserveSheetComposition.toString());
  expect(()=>plugin.transform(source.replace('this._isIMEInputApply = true;', ''),path)).toThrow('composition');
});

it('원래 수식의 UTF-16 인덱스와 받침 경계를 유지한다',()=>{
  const text='=「😀」'+ '닭'.normalize('NFD')+'값'+'가'+' +A1';
  const plan=formulaHangul(text);
  expect(plan.get(5)).toEqual({raw:'닭',display:'닭'});
  expect(plan.get(6)).toBeNull();
  expect(plan.get(7)).toBeNull();
  expect(plan.get(8)).toEqual({raw:'값',display:'값'});
  expect(plan.get(9)).toBeNull();
  expect(plan.get(10)).toEqual({raw:'가',display:'가'});
  expect(plan.get(12)).toBeUndefined();
  expect(formulaHangul('자모 없는 셀')).toBeUndefined();
  expect(formulaHangul('첫ᆨ ᅡ')).toEqual(new Map());
});

it('현대 한글 전체를 수식 입력줄에서 원문과 일대일로 대응시킨다',()=>{
  const full=String.fromCodePoint(...Array.from({length:11172},(_,i)=>0xac00+i));
  const raw=full.normalize('NFD'),plan=formulaHangul(raw);
  const heads=[...plan.values()].filter(Boolean);
  expect(heads.map(t=>t.display).join('')).toBe(full);
  expect(heads.map(t=>t.raw).join('')).toBe(raw);
  expect(plan.size).toBe(raw.length);
});

it('드래그 중 선택이 교체되면 포인터 입력을 복구하고 다른 선택을 정리할 때는 건드리지 않는다',()=>{
  const log=[];
  const scene={resetCursor:()=>log.push('cursor'),enableObjectsEvent:()=>log.push('enable')};
  const passive={_scene:scene,_scenePointerUpSub:null};
  const current={...passive,_scenePointerUpSub:{},_targetSelection:{startColumn:1}};
  cancelRemovedSelection(passive);
  expect(log).toEqual([]);
  cancelRemovedSelection(current);
  expect(current._targetSelection).toBeNull();
  expect(log).toEqual(['cursor','enable']);
  const path='node_modules/@univerjs/sheets-ui/lib/es/index.js',source=readFileSync(path,'utf8');
  const patched=spreadsheetRenderCompat().transform(source,path).code;
  const dispose=patched.slice(patched.indexOf('var SelectionShapeExtension = class'));
  expect(dispose.indexOf(cancelRemovedSelection.toString())).toBeGreaterThan(0);
  expect(dispose.indexOf(cancelRemovedSelection.toString())).toBeLessThan(dispose.indexOf('this._clearObserverEvent();'));
});

it('큰 행 번호에서 좌표가 단정도로 반올림되어도 현재 행의 위치를 보존한다',()=>{
  for(const ratio of [0.9,1,1.1,1.25,1.5,1.875]){
    const origin=999959*28;
    const offset=403-Math.round(origin*ratio);
    let scale=1,top=0;
    const ctx={
      setTransform(a,b,c,d,e,f){scale=Math.fround(d);top=Math.fround(f);},
      translate(x,y){top+=scale*y;},
    };
    setScrolledTransform(ctx,ratio,ratio,0,offset);
    for(const y of [origin,origin+28])expect(scale*y+top).toBeCloseTo(ratio*y+offset,3);
  }
});

it('창과 캔버스 배율이 다를 때도 복사된 격자가 스크롤 좌표와 일치한다',()=>{
  const path='node_modules/@univerjs/engine-render/lib/es/index.js';
  const code=spreadsheetRenderCompat().transform(readFileSync(path,'utf8'),path).code;
  // Exercise the transformed engine's own cache and blit expressions.
  const method=code.match(/\n\t(_getScrollCacheState\(mainCtx, viewportInfo\) \{[\s\S]*?\n\t\})/)[1];
  const stateOf=new Function('return ({'+method+'})._getScrollCacheState;')();
  const calculations=code.match(/const (?:bufferEdgeSize[XY]|cachePixelRatio|sourceLeft|sourceTop) = [^;]+;/g);
  expect(calculations).toHaveLength(5);
  const sourceOf=new Function('window','cacheCanvas','bufferEdgeX','bufferEdgeY','scaleX','scaleY',
    calculations.join('\n')+'\nreturn [sourceLeft,sourceTop];');
  for(const [windowDpr,canvasDpr] of [[1.5,1],[2,1],[1,1.5],[0.9,1],[1.25,1.25],[1.5,1.5],[2,2]]){
    const cacheCanvas={getWidth:()=>1460,getHeight:()=>1047,getPixelRatio:()=>canvasDpr};
    for(const zoom of [1.25,1.15,1.1,0.9,1]){
      const scale=zoom*canvasDpr;
      const viewPortPosition={left:56*zoom,top:22*zoom,right:1200,bottom:830};
      const viewport={cacheCanvas,viewPortPosition,leftOrigin:56,topOrigin:22,bufferEdgeX:100,bufferEdgeY:100};
      const [sx,sy]=sourceOf({devicePixelRatio:windowDpr},cacheCanvas,100,100,scale,scale);
      expect(Math.round(sx*canvasDpr)).toBe(Math.round(100*scale));
      expect(Math.round(sy*canvasDpr)).toBe(Math.round(100*scale));
      let displacement=0;
      for(const delta of [0,1,-1,9,-9,1,9,-11]){
        // The native test scrolls by delta / zoom / windowDpr in sheet units.
        displacement-=delta*canvasDpr/windowDpr;
        const e=Math.round(56*scale)-1536*scale+displacement;
        const f=Math.round(22*scale)-(999959*28+22-300)*scale+displacement;
        const state=stateOf({getTransform:()=>({a:scale,b:0,c:0,d:scale,e,f})},viewport);
        expect(state.left+Math.round(viewPortPosition.left*canvasDpr)-Math.round(sx*canvasDpr)).toBe(Math.round(e));
        expect(state.top+Math.round(viewPortPosition.top*canvasDpr)-Math.round(sy*canvasDpr)).toBe(Math.round(f));
      }
    }
  }
});

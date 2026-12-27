import { describe, expect, it } from 'vitest';
import type { IDefinedNamesServiceParam as Entry, IDescriptionService } from '@univerjs/engine-formula';
import { nameBoxAction, nameForDisplay, syncNameHints, visibleNames } from './defined-names';

const global: Entry = {id:'book',name:'Rate',formulaOrRefString:'Sheet1!$A$1'};
const local: Entry = {...global,id:'active',localSheetId:'sheet-2',formulaOrRefString:'Sheet2!$B$2'};
const shadow: Entry = {...local,hidden:true};

describe('정의된 이름의 표시 범위', () => {
  it('현재 시트에서만 같은 이름의 지역 참조가 우선한다', () => {
    const names = {global,local};
    expect(nameBoxAction(names,'sheet-2','rAtE')?.definedName).toBe(local);
    expect(nameBoxAction(names,'sheet-1','RATE')?.definedName).toBe(global);
    expect(nameBoxAction({local},'sheet-1','RATE')).toEqual({type:'reset'});
    expect(nameBoxAction({shadow},'sheet-2','Rate')).toEqual({type:'reset'});
    expect(nameBoxAction({shadow,global},'sheet-2','Rate')?.definedName).toBe(global);
    expect(nameBoxAction(names,'sheet-1','C10')).toBeUndefined();
    expect(nameForDisplay({shadow},'sheet-2',shadow.formulaOrRefString)).toBeUndefined();
    expect(nameForDisplay(names,'sheet-1',local.formulaOrRefString)).toBeUndefined();
    expect(nameForDisplay(names,'sheet-2',local.formulaOrRefString)).toBe(local);
    expect(visibleNames({global,shadow})).toEqual([global]);
  });

  it('시트 이동과 숨김 전환 후 예전 수식 제안이 남지 않고 기본 함수는 유지된다', () => {
    const active = new Map<string,Entry>(), hints = new Map<string,string>();
    const service = {
      hasDescription: (name:string) => name==='SUM' || hints.has(name),
      hasDefinedNameDescription: (name:string) => hints.has(name),
      registerDescriptions: (items:Array<{functionName:string;abstract:string}>) => {
        for (const item of items) hints.set(item.functionName,item.abstract);
      },
      unregisterDescriptions: (names:string[]) => names.forEach(name=>hints.delete(name)),
    } as unknown as IDescriptionService;
    const builtin = {...global,name:'SUM'};
    syncNameHints(service,active,{global,local,builtin},'sheet-1');
    expect([...hints]).toEqual([['Rate',global.formulaOrRefString]]);
    syncNameHints(service,active,{local,global,builtin},'sheet-2');
    expect([...hints]).toEqual([['Rate',local.formulaOrRefString]]);
    syncNameHints(service,active,{global,shadow,builtin},'sheet-2');
    expect(hints.size).toBe(0);
    syncNameHints(service,active,{global,shadow,builtin},'sheet-1');
    expect([...hints]).toEqual([['Rate',global.formulaOrRefString]]);
    syncNameHints(service,active);
    expect(hints.size).toBe(0);
  });
});

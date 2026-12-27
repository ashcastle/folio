// Exercise command, history and worksheet state together in a disposable WebKit instance.
import { ICommandService, IPermissionService, RANGE_TYPE, UndoCommandId, RedoCommandId } from '@univerjs/core';
import { UnitObject } from '@univerjs/protocol';
import {
  MoveRangeMutation, MoveColsCommand, SetRangeValuesMutation, SetRangeValuesCommand,
  EditStateEnum, ViewStateEnum, RangeProtectionRuleModel, RangeProtectionPermissionEditPoint,
} from '@univerjs/sheets';
import { SheetsFilterService, SetSheetsFilterRangeMutation, SetSheetsFilterCriteriaMutation } from '@univerjs/sheets-filter';

const cell = (row, col) => ({startRow:row,endRow:row,startColumn:col,endColumn:col});

export async function checkSpreadsheetData(univer, {bridge, api, wait}) {
  const injector = univer.__getInjector();
  const commands = injector.get(ICommandService);
  const report = {}, failures = [];
  const test = async (key, run) => {
    await bridge.newDocument();
    await wait(90);
    const book = api.getActiveWorkbook(), sheet = book.getActiveSheet();
    const target = {unitId:book.getId(), subUnitId:sheet.getSheetId()};
    const raw = sheet.getSheet();
    const require = (truth, message) => {if (!truth) throw Error(message);};
    const execute = (command, params={}) => commands.executeCommand(command.id ?? command, {...target, ...params});
    try {
      report[key] = await run({target,sheet,raw,require,execute});
    } catch (error) {
      failures.push([key, String(error), error?.stack?.slice(0,120)]);
    }
  };

  await test('moveCopies', async ({target,raw,require}) => {
    const from = {v:'원본', custom:{tags:['분기']}};
    const to = {v:'이동', s:{cl:{rgb:'#ff0000'}}};
    const moved = commands.syncExecuteCommand(MoveRangeMutation.id,{
      unitId:target.unitId, fromRange:cell(0,0), toRange:cell(1,1),
      from:{subUnitId:target.subUnitId,value:{0:{0:from}}},
      to:{subUnitId:target.subUnitId,value:{1:{1:to}}},
    });
    require(moved, 'move failed');
    const a = raw.getCellRaw(0,0), b = raw.getCellRaw(1,1);
    to.s.cl.rgb='#000000';
    from.custom.tags.push('추가');
    a.v='수정';
    require(from.v==='원본' && b.s.cl.rgb==='#ff0000' && a.custom.tags.length===1,'worksheet shares move history data');
    return true;
  });

  await test('anchor', async ({raw,execute,require}) => {
    const anchor = {f:'=SEQUENCE(3)',ref:'A1:A3',ft:2,fd:1};
    const change = value => execute(SetRangeValuesMutation, {cellValue:{0:{0:value}}});
    const replace = value => execute(SetRangeValuesCommand, {range:cell(0,0),value});
    const current = () => raw.getCellRaw(0,0) ?? {};
    const hasSpill = () => current().ref==='A1:A3' && current().ft===2 && current().fd===1;
    await change(anchor);
    await change({f:'=SEQUENCE(3)+0'});
    require(hasSpill(), 'internal offset edit lost array bounds');
    require(await replace({f:'=1+1'}), 'formula replace failed');
    require(current().f==='=1+1' && !current().ref && !current().ft && !current().fd,'old spill bounds survived replace');
    require(await execute(UndoCommandId) && hasSpill(), 'undo did not restore array bounds');
    require(await execute(RedoCommandId) && !current().ref, 'redo left an array reference');
    await execute(UndoCommandId);
    require(await replace({f:null, v:null, p:null, si:null}) && !current().ref && !current().f, 'clearing an array kept its anchor');
    return true;
  });

  for (const [from,to,start,end,expected] of [
    [1,3,0,1,['A2','C2',null]], [1,0,1,2,[null,'A2','C2']], [2,1,0,2,['A2','C2','B2']],
  ]) await test('filter'+from+'to'+to,async ({target,raw,sheet,execute,require}) => {
    const initial=['A2','B2','C2'];
    sheet.getRange('A1:C3').setValues([['A','B','C'],initial,['A3','B3','C3']]);
    const range = {startRow:0,endRow:2,startColumn:0,endColumn:2};
    require(await execute(SetSheetsFilterRangeMutation, {range}), 'filter setup failed');
    const filter = injector.get(SheetsFilterService).getFilterModel(target.unitId,target.subUnitId);
    for(const [col, v] of initial.entries()) await execute(SetSheetsFilterCriteriaMutation, {
      col, criteria:{colId:col, filters:{filters:[v]}},
    });
    function verify(stage, first, last, values) {
      const r = filter.getRange();
      const found = initial.map((_,i)=>filter.getFilterColumn(i)?.serialize().filters?.filters?.[0] ?? null);
      require(r?.startColumn===first && r?.endColumn===last && JSON.stringify(found)===JSON.stringify(values),
        stage+' '+JSON.stringify([r,found]));
      require(!raw.getRowFiltered(1) && raw.getRowFiltered(2),stage+' did not apply row filters');
    }
    verify('initial',0,2,initial);
    const column = col => ({rangeType:RANGE_TYPE.COLUMN,startRow:0,endRow:raw.getRowCount()-1,startColumn:col,endColumn:col});
    require(await execute(MoveColsCommand,{range:column(from),fromRange:column(from),toRange:column(to)}),'column move failed');
    verify('move',start,end,expected);
    require(await execute(UndoCommandId),'column undo failed');
    verify('undo',0,2,initial);
    require(await execute(RedoCommandId),'column redo failed');
    verify('redo',start,end,expected);
    return true;
  });

  await test('lockedCell', async ({target,raw,sheet,execute,require}) => {
    const range = cell(0,0), id='locked-test-cell';
    const {unitId,subUnitId} = target;
    await execute(SetRangeValuesCommand, {range,value:{v:'원본'}});
    const before = raw.getCellRaw(0,0)?.v;
    require(before==='원본', 'initial locked cell missing '+JSON.stringify(raw.getCellRaw(0,0)));
    injector.get(RangeProtectionRuleModel).addRule(unitId,subUnitId,{
      ...target,id,permissionId:id,ranges:[range],unitType:UnitObject.SelectRange,
      viewState:ViewStateEnum.OthersCanView,editState:EditStateEnum.OnlyMe,
    });
    // Wait for the preset's asynchronous owner permissions to initialize.
    await wait(180);
    const service = injector.get(IPermissionService);
    const edit = new RangeProtectionPermissionEditPoint(unitId,subUnitId,id);
    if (!service.getPermissionPoint(edit.id)) service.addPermissionPoint(edit);
    service.updatePermissionPoint(edit.id,false);
    const write = value => execute(SetRangeValuesCommand,{range,value});
    require(!(await write({v:5})), 'plain text overwrote protected target');
    require(service.getPermissionPoint(edit.id)?.value===false, 'test permission changed');
    const written = await write({f:'=1+1'});
    require(!written && raw.getCellRaw(0,0)?.v===before && !raw.getCellRaw(0,0)?.f,
      'formula overwrote protected target '+JSON.stringify([written,raw.getCellRaw(0,0),service.getPermissionPoint(edit.id)?.value]));
    service.updatePermissionPoint(edit.id,true);
    require(await write({f:'=1+1'}) && raw.getCellRaw(0,0)?.f==='=1+1','editable formula rejected');
    return true;
  });

  if (failures.length) throw Error('Worksheet data regression '+JSON.stringify({report, failures}));
  return report;
}

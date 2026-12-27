import { RANGE_TYPE, type IRange } from '@univerjs/core';
import { RemoveColCommand, RemoveRowCommand, type SheetInterceptorService } from '@univerjs/sheets';

// Univer 1.7 dispatches each visible band separately and groups its undo.
// Projecting a selection to those bands drops the axis, including when
// the facade is used. Restore it before the freeze and formula handlers.
export function installDeletionAxes(interceptors: SheetInterceptorService) {
  return interceptors.interceptCommand({
    priority: 1000,
    getMutations(command) {
      if (command.id === RemoveRowCommand.id || command.id === RemoveColCommand.id) {
        const params=command.params as {range?:IRange; ranges?:IRange[]};
        const rangeType=command.id===RemoveRowCommand.id ? RANGE_TYPE.ROW : RANGE_TYPE.COLUMN;
        if(params?.range)params.range={...params.range,rangeType};
        if(params?.ranges)params.ranges=params.ranges.map(r=>({...r,rangeType}));
      }
      return {redos:[],undos:[]};
    },
  });
}


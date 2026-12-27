import type { IUniverInstanceService, IUndoRedoService, IWorkbookData } from '@univerjs/core';
import type { FUniver } from '@univerjs/core/facade';
import type { FWorkbook } from '@univerjs/sheets/facade';

/** Keep the old model, selection and undo history alive until the replacement is ready. */
export async function replaceWorkbookAtomically(
  api:FUniver,instances:IUniverInstanceService,history:IUndoRedoService,data:Partial<IWorkbookData>,
  prepare:(candidate:FWorkbook)=>Promise<void>,
):Promise<FWorkbook>{
  const previous=api.getActiveWorkbook();
  // Imported files may reuse an ID. Never let creation alias the live model.
  const id=data.id&&!api.getWorkbook(data.id)?data.id:crypto.randomUUID();
  let candidate:FWorkbook|undefined;
  try{
    candidate=api.createWorkbook({...data,id},{makeCurrent:!previous});
    await prepare(candidate);
    history.clearUndoRedo(candidate.getId());
    instances.setCurrentUnitForType(candidate.getId());
    instances.focusUnit(candidate.getId());
  }catch(error){
    // Creation can register the unit before a plugin throws, leaving no facade.
    if(api.getWorkbook(id))api.disposeUnit(id);
    if(previous){instances.setCurrentUnitForType(previous.getId());instances.focusUnit(previous.getId());}
    throw error;
  }
  if(previous)api.disposeUnit(previous.getId());
  return candidate;
}

/** React subscribes to the selection after mounting the formula bar. Waiting
 * on iframe timers here can add a full second per tick in WebKit. */
export async function waitForFormulaBar(root:HTMLElement,timeout=750):Promise<boolean>{
  const mounted=()=>!!root.querySelector('[data-u-comp="defined-name"] input');
  if(!mounted()){
    await new Promise<void>(resolve=>{
      const done=()=>{observer.disconnect();clearTimeout(timer);resolve();};
      const observer=new MutationObserver(()=>{if(mounted())done();});
      const timer=setTimeout(done,timeout);
      observer.observe(root,{subtree:true,childList:true});
    });
  }
  if(!mounted())return false;
  // Let React finish installing its listeners in the current task.
  await new Promise<void>(resolve=>{
    const {port1,port2}=new MessageChannel();
    port1.onmessage=()=>{port1.close();port2.close();resolve();};
    port2.postMessage(null);
  });
  return mounted();
}

/** Rendering readiness must not depend on animation frames in a hidden iframe. */
export async function waitForSheetRenderer(isReady:()=>boolean,timeout=5000):Promise<void>{
  const start=performance.now();
  while(!isReady()){
    if(performance.now()-start>=timeout)throw new Error('스프레드시트 화면을 준비하지 못했습니다. 기존 문서는 유지됩니다.');
    await new Promise<void>(resolve=>setTimeout(resolve,10));
  }
}

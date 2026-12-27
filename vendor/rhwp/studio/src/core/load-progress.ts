/** Standalone windows paint their progress before synchronous parsing. In Officer's
 * staged iframe the host already owns the loading surface: waiting for ten hidden
 * progress paints serializes 10 × 2 frames (or the background timeout) for no benefit.
 */
export function yieldForLoadProgress(embedded:boolean):Promise<void>{
  if(embedded)return Promise.resolve();
  return new Promise(resolve=>{
    let done=false,first=0,second=0;
    const finish=()=>{if(done)return;done=true;clearTimeout(timer);cancelAnimationFrame(first);cancelAnimationFrame(second);resolve();};
    const timer=setTimeout(finish,50);
    first=requestAnimationFrame(()=>{second=requestAnimationFrame(finish);});
  });
}

/** Bounded numeric DOM diagnostics, with no file names or document content. */
export function recordOfficerTiming(kind:'ready'|'load',elapsedMs:number,phases?:Record<string,number>):void{
  const rounded=(value:number)=>Math.round(Math.max(0,value)*10)/10;
  document.documentElement.setAttribute(`data-officer-${kind}-ms`,String(rounded(elapsedMs)));
  if(phases)document.documentElement.setAttribute(`data-officer-${kind}-phases`,JSON.stringify(Object.fromEntries(Object.entries(phases).map(([key,value])=>[key,rounded(value)]))));
}

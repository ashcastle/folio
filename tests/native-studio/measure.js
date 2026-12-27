// Each run starts a fresh WebKit process to avoid retaining a previous module.
(async()=>{
  const invoke=window.__TAURI_INTERNALS__.invoke;
  try{
    const [id,legacy]=await invoke('job');
    const at=performance.now();
    const buffer=await invoke(legacy?'reference_gzip':'studio_engine',{id});
    const received=performance.now();
    if(!(buffer instanceof ArrayBuffer))throw Error('Expected raw IPC bytes');
    const module=legacy
      ? await WebAssembly.compileStreaming(new Response(
          new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip')),
          {headers:{'Content-Type':'application/wasm'}}))
      : await WebAssembly.compile(buffer);
    const end=performance.now(),exports=WebAssembly.Module.exports(module).length;
    if(!exports)throw Error('No module exports');
    await invoke('finish',{report:{id,legacy,exports,bytes:buffer.byteLength,
      ipc:Math.round(received-at),compile:Math.round(end-received),total:Math.round(end-at)}});
  }catch(e){await invoke('finish',{report:{error:String(e)}});}
})();

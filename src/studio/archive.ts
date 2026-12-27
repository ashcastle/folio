import {fileName,limit,type Output} from './files';

// Tab order is part of the export. An ordinal keeps equal, case-insensitive
// and canonically equivalent names distinct after extraction on macOS.
export function archiveFiles(files:Output[]){
  if(!files.length||files.length>100)throw Error('문서 1~100개를 함께 저장할 수 있습니다.');
  const encoder=new TextEncoder();
  let total=22;
  return files.map((f,i)=>{
    const name=String(i+1).padStart(3,'0')+' '+fileName(f.name);
    const len=encoder.encode(name).length;
    total+=f.bytes.byteLength+76+2*len;
    if(len>255||!f.bytes.byteLength||total>limit)throw Error('묶음 파일이 너무 크거나 빈 문서가 있습니다. 문서를 나누어 저장하세요.');
    return {name,bytes:f.bytes};
  });
}

// Archives are built from temporary snapshots. Transfer their backing stores
// once, do not retain a second 512 MB copy or compute checksums in the UI.
export async function tabArchive(files:Output[],signal:AbortSignal):Promise<Output>{
  const bytes=await archiveBytes(archiveFiles(files),signal,limit);
  return {name:'열린 문서.zip',bytes};
}

// Only the generated size folder of a photo batch may create a subdirectory.
// Transfer disposable output buffers. A caller needing a preview takes a Blob before this step.
export function archiveBytes(rows:Output[],signal:AbortSignal,maxBytes:number){
  return new Promise<ArrayBuffer>((resolve,reject)=>{
    const cancelled=()=>new DOMException('묶음 저장이 취소되었습니다.','AbortError');
    if(signal.aborted){reject(cancelled());return;}
    if(!rows.length||rows.length>2000||!Number.isSafeInteger(maxBytes)||maxBytes>limit)throw Error('묶을 파일 수와 용량을 확인하세요.');
    let size=22;
    const seen=new Set<string>(),encoder=new TextEncoder();
    for(const {name,bytes} of rows){
      const relative=name.replace(/^(?:\d{1,5}px|원본|Original)\//,'');
      const key=name.normalize('NFC').toLowerCase();
      if(!relative||relative[0]==='.'||/[\\/:\x00-\x1f\x7f]/.test(relative)
          ||encoder.encode(relative).length>255||seen.has(key)||!bytes.byteLength)
        throw Error('묶을 파일의 이름과 내용을 확인하세요.');
      size+=bytes.byteLength+76+2*encoder.encode(name).length;
      if(size>maxBytes)throw Error('ZIP 용량 제한을 넘었습니다. 더 작은 묶음으로 저장하세요.');
      seen.add(key);
    }
    const worker=new Worker(new URL('./archive-worker.ts',import.meta.url),{type:'module'});
    const cleanup=()=>{signal.removeEventListener('abort',abort);worker.terminate();};
    const abort=()=>{cleanup();reject(cancelled());};
    const fail=()=>{cleanup();reject(Error('파일을 묶지 못했습니다. 묶음 크기를 줄여 다시 시도하세요.'));};
    signal.addEventListener('abort',abort,{once:true});
    worker.onmessage=({data})=>{
      if(!(data instanceof ArrayBuffer)||data.byteLength<22||data.byteLength>maxBytes){fail();return;}
      cleanup();resolve(data);
    };
    worker.onerror=fail;
    worker.onmessageerror=fail;
    try{worker.postMessage(rows,[...new Set(rows.map(r=>r.bytes))]);}
    catch{fail();}
  });
}

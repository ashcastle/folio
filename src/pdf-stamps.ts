import {imageBytes,type PdfImageAsset} from './pdf-image';
export interface SavedStamp extends PdfImageAsset {id:string;name:string;createdAt:number}
function database(){return new Promise<IDBDatabase>((resolve,reject)=>{
 const request=indexedDB.open('officer-stamps',1);request.onupgradeneeded=()=>request.result.createObjectStore('stamps',{keyPath:'id'});request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(new Error('인감 보관함을 열 수 없습니다.'));request.onblocked=()=>reject(new Error('다른 Folio 창을 닫고 다시 시도하세요.'));
});}
async function transact<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('stamps',mode),request=run(tx.objectStore('stamps'));tx.oncomplete=()=>{db.close();resolve(request.result);};tx.onabort=tx.onerror=()=>{db.close();reject(new Error('인감을 저장하지 못했습니다. 기기 저장 공간을 확인하세요.'));};});
}
export async function savedStamps(){return (await transact('readonly',store=>store.getAll()) as SavedStamp[]).sort((a,b)=>b.createdAt-a.createdAt);}
export async function saveStamp(stamp:SavedStamp){
 imageBytes(stamp.data);if(!stamp.name.trim()||stamp.name.length>40)throw new Error('인감 이름은 1~40자로 입력하세요.');
 const db=await database();await new Promise<void>((resolve,reject)=>{const tx=db.transaction('stamps','readwrite'),store=tx.objectStore('stamps'),count=store.count();count.onsuccess=()=>{if(count.result>=20){tx.abort();return;}store.put(stamp);};tx.oncomplete=()=>{db.close();resolve();};tx.onabort=tx.onerror=()=>{db.close();reject(new Error('인감은 최대 20개까지 보관합니다. 저장 공간을 확인하거나 사용하지 않는 인감을 삭제하세요.'));};});
}
export async function deleteStamp(id:string){await transact('readwrite',store=>store.delete(id));}

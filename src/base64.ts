// Use the engine's byte encoder when available. Older WebKit and Android
// releases still need the bounded string conversion for btoa.
export function encodeBase64(bytes:Uint8Array):string {
  const native=bytes as Uint8Array & {toBase64?():string};
  if(typeof native.toBase64==='function')return native.toBase64();
  const parts:string[]=[];
  for(let at=0;at<bytes.length;at+=8192){
    parts.push(String.fromCharCode(...bytes.subarray(at,at+8192)));
  }
  return btoa(parts.join(''));
}

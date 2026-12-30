export function packStudio(raw:Buffer):Promise<Buffer>;
export function unpackStudio(pack:Buffer):Buffer;
export function unpackStudioAsync(pack:Buffer,signal?:AbortSignal):Promise<Buffer>;
type Options={signal?:AbortSignal,files?:Record<string,string>,folder?:string};
export function localEngine(id:string,options?:Options):Promise<Buffer>;
export function webEngine(id:string,level?:number,options?:Options):Promise<Buffer>;

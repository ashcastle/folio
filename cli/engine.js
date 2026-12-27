import {strFromU8} from 'fflate';
import {stripRasterTags} from '../src/studio/raster';
import {hwpContainer,hwpxMetadata,checkHwpxMetadata} from '../vendor/rhwp/studio/src/officer-container';
import {openPackage} from './package.js';
import {recipes, validateFields, valuesOf} from '../src/studio/recipes';

// JavaScriptCore is not a WebView. The compiled bindings only need UTF-8,
// a clock and ordinary typed arrays. No DOM or networking is exposed.
if (!globalThis.TextDecoder) globalThis.TextDecoder = class {
  constructor(encoding='utf-8', options={}) {
    this.encoding=encoding;
    this.ignoreBOM=!!options.ignoreBOM;
    this.fatal=!!options.fatal;
  }
  decode(input=new Uint8Array()) {
    const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
    if (!bytes.length) return '';
    if(this.encoding==='latin1'||this.encoding==='iso-8859-1')return strFromU8(bytes,true);
    const text=this.encoding==='utf-8'&&!this.fatal ? strFromU8(bytes) : _decode(bytes.buffer.byteLength===bytes.byteLength?bytes:bytes.slice(),this.encoding);
    return !this.ignoreBOM&&text[0]==='\ufeff'?text.slice(1):text;
  }
};
if (!globalThis.console) globalThis.console={log(){},warn(){},error(){},debug(){},info(){},trace(){}};
if (!globalThis.performance) globalThis.performance={now:()=>Date.now()};
if (!globalThis.self) globalThis.self=globalThis;
const instances = new Map();
function engine(id) {
  if (instances.has(id)) return instances.get(id);
  if (id!=='rhwp' && !globalThis.officerFont) globalThis.officerFont=_asset('font');
  // Don't retain all large editors after a long session. Hot repeated requests
  // re-use the current modules while unrelated ones can be garbage-collected.
  if(instances.size>=2)instances.delete(instances.keys().next().value);
  const api=_engines[id]();
  api.initSync({module:new WebAssembly.Module(_asset(id))});
  instances.set(id,api);
  return api;
}
export function recipe(id,values) {
  const e=recipes[id.split('.')[0]].find(r=>r.id===id);
  return e.steps(validateFields(e.fields,{...valuesOf(e.fields),...values}));
}
export function render(id,ext,steps,from='',data=new Uint8Array()) {
  try {
    const bytes=engine(id).officerHeadless(from?'Input.'+from:'',data,JSON.stringify(steps),ext);
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw Error('출력 파일이 비었습니다.');
    return bytes;
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) instances.delete(id);
    throw e;
  }
}
export function drawing(format,steps,from='',data){
  const bytes=render('cad',format,steps,from,data);
  const warnings=JSON.parse(engine('cad').officerCadWarnings());
  return warnings.length?{bytes,warnings}:{bytes};
}
export function photo(data, ext, format, options) {
  const steps=[];
  if (options.rotate) steps.push({id:'image.imageRotation.'+options.rotate,params:{}});
  if (options.adjust) steps.push({id:options.adjust,params:{}});
  // Match the studio batch exporter. Only flattened raster formats can have
  // their camera metadata removed without discarding editable project data.
  const editable=['psd','pcraft','ora'].includes(format);
  const params={steps,sizes:[options.edge??0],strip:!editable,format,quality:options.quality??90};
  const [[width,height,bytes,warning]]=engine('photo').officerBatch('Input.'+ext,data,JSON.stringify(params));
  const clean=format==='jpg'||format==='png'?stripRasterTags(bytes,format):bytes;
  return {width,height,bytes:clean,warning:[warning,editable?'편집 원본에는 메타데이터가 남을 수 있습니다.':''].filter(Boolean).join(' ')};
}
export function checkHangul(data,type) {
  const kind=hwpContainer(data,'Input.'+type);
  if(kind!==type)throw Error('한글 문서 형식과 확장자가 다릅니다.');
  if(kind==='hwpx')for(const [name,bytes] of Object.entries(openPackage(data,'hwpx'))){
    if(hwpxMetadata(name,bytes.length))checkHwpxMetadata(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }
}
export function printHangul(doc,page){
  const pages=doc.pageCount();
  if(page!==undefined&&page>pages)throw Error('한글 문서 쪽 번호가 범위를 벗어납니다.');
  const bytes=_pagePDF(i=>doc.renderPageSvg(page===undefined?i:page-1),page===undefined?pages:1);
  return {bytes,pages};
}
export function hangul(data, action, type) {
  if(data&&type)checkHangul(data,type);
  const {HwpDocument}=engine('rhwp');
  const doc=data?new HwpDocument(data):HwpDocument.createEmpty();
  try {
    if(!data)doc.createBlankDocument();
    return action(doc);
  }finally{doc.free();}
}
export function hwpText(doc) {
  return JSON.parse(doc.getTextFileUnicode());
}
export function hwpAdd(doc,body) {
  const lines=body.replace(/\r\n?/g,'\n').split('\n');
  if(lines.length>2000)throw Error('한글 문서의 문단을 2,000개 이내로 나누세요.');
  lines.forEach((s,i)=>{
    if(i)doc.splitParagraph(0,i-1,doc.getParagraphLength(0,i-1));
    if(s)doc.insertText(0,i,0,s);
  });
}
export function hwpSave(doc,ext) {
  const result=ext==='hwp'?doc.exportHwpWithReport():doc.exportHwpxWithReport();
  try {
    const report=JSON.parse(result.contentLoss());
    if (report.count) throw Error('저장 시 '+report.count+'개 항목이 손실될 수 있어 중단했습니다. Folio에서 원본을 확인하세요.');
    const bytes=result.takeBytes();
    const normalize=x=>x.replace(/\r\n?/g,'\n').normalize('NFC');
    const expected=normalize(hwpText(doc));
    const pages=hangul(bytes,reopened=>{
      if(normalize(hwpText(reopened))!==expected)throw Error('다시 읽은 한글 문서의 본문이 달라 저장하지 않았습니다.');
      return reopened.pageCount();
    });
    return {bytes,pages};
  } finally {result.free();}
}

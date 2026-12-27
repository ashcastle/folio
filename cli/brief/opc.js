// All relationship targets are constants or integer-indexed part names.
// Document text is never used as a path, a formula, or raw XML.
import {strToU8,zipSync} from 'fflate';
import {escapeText,parse,readXML} from '../package.js';
import {check,maxRows} from './model.js';

export const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const open='http://schemas.openxmlformats.org/';
export const rel=open+'officeDocument/2006/relationships',pkg=open+'package/2006/';
export const draw=open+'drawingml/2006/',a=draw+'main',c=draw+'chart';
export const x=open+'spreadsheetml/2006/main',w=open+'wordprocessingml/2006/main',p=open+'presentationml/2006/main';
export const content='application/vnd.openxmlformats-officedocument.';
export const esc=v=>escapeText(String(v)).replace(/"/g,'&quot;').replace(/'/g,'&apos;');
export const emu=points=>Math.round(points*12700);
export function relationships(targets){
  return xml+'<Relationships xmlns="'+pkg+'relationships">'+targets.map(([type,target],i)=>
    '<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+esc(target)+'"/>').join('')+'</Relationships>';
}
export const pack=files=>zipSync(files,{level:5,mtime:new Date(2000,0,1)});
export const marker='docProps/custom.xml';
export function officePackage(root,m){
  const files=Object.create(null),types=[];
  const put=(path,data,type)=>{
    files[path]=typeof data==='string'?strToU8(data):data;
    if(type)types.push('<Override PartName="/'+path+'" ContentType="'+content+type+'"/>');
  };
  const entries=[['officeDocument',root]];
  if(m){
    // This is a layout identifier only. Never keep a second, possibly stale
    // copy of customer data or narrative text in hidden document properties.
    const meta=['v1',m.rows.length,m.actions.length,m.chart,m.theme].join('/');
    entries.push(['custom-properties',marker]);
    put(marker,xml+'<Properties xmlns="'+open+'officeDocument/2006/custom-properties" xmlns:vt="'+open+'officeDocument/2006/docPropsVTypes">'+
      '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="OfficerBrief"><vt:lpwstr>'+meta+'</vt:lpwstr></property></Properties>','custom-properties+xml');
  }
  put('_rels/.rels',relationships(entries));
  return {put,finish(){
    put('[Content_Types].xml',xml+'<Types xmlns="'+pkg+'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+types.join('')+'</Types>');
    return files;
  }};
}
export function layout(parts){
  if(!parts[marker])return null;
  let prop=false,inside=false,key='';
  parse(readXML(parts[marker]),{
    open(t,a){if(t==='property')prop=a.name==='OfficerBrief';if(prop&&t==='lpwstr')inside=true;},
    close(t){if(t==='property')prop=false;if(t==='lpwstr')inside=false;},
    text(s){if(inside)key+=s;}
  });
  if(!key)return null;
  const v=/^v1\/([1-9]\d?)\/([0-3])\/(column|bar|line)\/(teal|blue|plum)$/.exec(key);
  check(v&&+v[1]<=maxRows,'보고서 버전을 확인하세요.');
  return {count:+v[1],tasks:+v[2],chart:v[3],theme:v[4]};
}

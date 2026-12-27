import {replaceReport} from './brief/report.js';
import {strToU8,zipSync} from 'fflate';
import {composeHangul} from '../src/hangul-display';
import {parseTable,tableOf} from '../src/studio/table';
import {openPackage,officeReplace,rosterSheet,matches} from './package.js';
import {hangul,hwpSave,hwpText,printHangul,render} from './engine.js';

const max=1024*1024;
const normalize=x=>x.replace(/\r\n?/g,'\n').normalize('NFC');

function mergeText(text,fields) {
  const pieces=[],tokens=new Map();
  let start=0,count=0,inserted=0;
  for(const {index,find,replace} of matches(text,{fields})){
    if(++count>10000||(inserted+=replace.length)>max)throw Error('문서 하나에 들어가는 글자가 너무 많습니다.');
    pieces.push(text.slice(start,index),replace);
    const key=composeHangul(find);
    const token=tokens.get(key)??{replace,count:0};
    token.count++;tokens.set(key,token);
    start=index+find.length;
  }
  if(!count)throw Error('양식 본문에 {{이름}}처럼 채울 항목을 표시하세요.');
  pieces.push(text.slice(start));
  return {count,tokens,text:pieces.join('')};
}

// Keep only one parsed template for this request. Restore a clean copy before
// the next recipient. hwpSave still verifies every export by reopening it.
function hangulRows(source,type,visit,pdf){
  return hangul(source,doc=>{
    const before=hwpText(doc),snapshot=doc.saveSnapshot();
    try{
      return visit((fields,i)=>{
        if(i){
          doc.restoreSnapshot(snapshot);
          if(hwpText(doc)!==before)throw Error('한글 양식 복원에 실패했습니다.');
        }
        const {count,tokens,text}=mergeText(before,fields);
        for(const [find,token] of tokens){
          const r=JSON.parse(doc.replaceAll(find,token.replace,true));
          if(!r.ok||r.count!==token.count)throw Error('양식 항목을 모두 바꾸지 못했습니다. '+find);
        }
        if(normalize(hwpText(doc))!==normalize(text))throw Error('치환 후 한글 본문이 예상과 달라 저장하지 않았습니다.');
        return {count,...(pdf?printHangul(doc):hwpSave(doc,type))};
      });
    }finally{doc.discardSnapshot(snapshot);}
  },type);
}

function filename(i,title,type){
  const safe=Array.from(title.trim().normalize('NFC').replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/gu,'_')).slice(0,44).join('').replace(/[. ]+$/,'');
  return String(i+1).padStart(3,'0')+'_'+(safe||'문서')+'.'+type;
}

// Both document templates and vector artwork use the same bounded roster.
function roster({table,sheet,range,nameColumn},format){
  if(format!=='xlsx'&&(sheet!==undefined||range!==undefined))throw Error('sheet와 range는 XLSX 명단에서만 사용합니다.');
  const data=_read(table);
  if(data.length>8*max)throw Error('명단은 8MB 이하여야 합니다.');
  let headers,rows,warning;
  if(format==='xlsx')({headers,rows}=tableOf(rosterSheet(openPackage(data,'xlsx'),sheet,range)));
  else {
    const decoded=parseTable(data,format==='tsv');
    ({headers,rows}=decoded.data);
    warning=decoded.warning;
  }
  if(rows.length>100)throw Error('명단은 최대 100행까지 가능합니다.');
  const index=nameColumn===undefined?-1:headers.indexOf(nameColumn.trim().normalize('NFC'));
  if(index===-1&&nameColumn!==undefined)throw Error('파일명에 지정한 열이 없습니다.');
  return {rows,headers,index,warning};
}

// Prepare the complete archive before writing a single file in the workspace.
export function fill(args,type,format,plain){
  const {path,format:target,joined}=args,pdf=joined||target==='pdf';
  const source=_read(path);
  if(source.length>8*max)throw Error('양식은 8MB 이하여야 합니다.');
  const {rows,headers,index,warning}=roster(args,format);
  if(source.length*rows.length>64*max)throw Error('원본 파일 크기와 인원수의 곱은 64MB 이내로 나누어 주세요.');
  const office=type==='docx'||type==='pptx',korean=type==='hwp'||type==='hwpx';
  const visit=merge=>packRows({rows,headers,index,type,korean,office,merge,warning,pdf,joined});
  if(korean)return hangulRows(source,type,visit,pdf);
  if(office){
    const parts=openPackage(source,type);
    return visit(fields=>replaceReport(parts,type,{fields})??officeReplace({...parts},type,{fields}));
  }
  const body=plain(source).text;
  return visit(fields=>{
    const {text,count}=mergeText(body,fields);
    return {count,bytes:strToU8(text)};
  });
}

export function passRows(args,sourceType,joined,type,make){
  const table=roster(args,sourceType);
  const key=name=>name.trim().normalize('NFC');
  const title=key(args.titleColumn),note=key(args.noteColumn);
  if(!table.headers.includes(title)||!table.headers.includes(note))throw Error('행사명과 안내 문구의 열 제목을 확인하세요.');
  const serial=args.serialColumn!==undefined?key(args.serialColumn):null;
  if(serial!==null&&!table.headers.includes(serial))throw Error('입장권 번호에 지정한 열이 없습니다.');
  const merge=(fields,i)=>{
    const values={title:fields.get(title),note:fields.get(note),serial:serial===null?String(i+1).padStart(2,'0'):fields.get(serial)};
    if(Object.values(values).some(v=>/[\r\n\t]/.test(v)))throw Error('입장권 한 칸에는 한 줄만 입력하세요.');
    return {count:0,bytes:make(values)};
  };
  const {replacements,...output}=packRows({...table,merge,joined,type});
  return output;
}

function packRows({rows,headers,index,type,korean,office,merge,warning,pdf,joined}){
  const archive={},prints=[];
  let replacements=0,total=0;
  for(const [i,row] of rows.entries())try{
    if(row.some(s=>/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFE\uFFFF]/u.test(s)))throw Error('셀의 제어 문자를 확인하세요.');
    if((korean||office)&&row.some(s=>/[\r\n\t]/.test(s)))throw Error('명단 한 칸의 내용은 한 줄로 입력하세요.');
    if(korean&&row.some(s=>/[{}]/.test(s)))throw Error('한글 문서에 넣을 값에서 중괄호를 빼 주세요.');
    const fields=new Map(headers.map((key,j)=>[key,row[j]]));
    const result=merge(fields,i);
    const bytes=pdf&&!korean
      ?render(type==='pptx'?'deck':'word','pdf',[],type==='markdown'?'md':type,result.bytes)
      :result.bytes;
    if((total+=bytes.length)>64*max)throw Error('결과 파일이 너무 큽니다. 명단을 나누세요.');
    replacements+=result.count;
    if(joined)prints.push(bytes);
    else archive[filename(i,row[index]??'',pdf?'pdf':type)]=bytes;
  }catch(e){throw Error('명단 '+(i+1)+'번째 데이터에서 중단했습니다. '+(e?.message??e));}
  const bytes=joined?_joinPDF(prints):zipSync(archive,{level:office||korean||pdf||['png','pdf','vectorcraft'].includes(type)?0:5});
  return {bytes,documents:rows.length,replacements,...(warning?{warning}:{})};
}


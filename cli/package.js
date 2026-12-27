import {SaxesParser} from 'saxes';
import {strToU8,unzipSync,zipSync} from 'fflate';

const MiB=1024*1024;
export const readXML=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export const escapeText=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const bad=message=>{throw Error(message);};
const crcTable=Uint32Array.from({length:256},(_,v)=>{
  for(let i=0;i<8;i++)v=(v&1)?0xedb88320^(v>>>1):v>>>1;
  return v;
});
function checksum(data){
  let v=0xffffffff;
  for(let i=0;i<data.length;i++)v=(v>>>8)^crcTable[(v^data[i])&255];
  return (~v)>>>0;
}

// Bound expansion before decoding. No paths from a document reach the host.
// Reject unsupported multi-volume, encrypted and ZIP64 packages up front.
function unpack(bytes){
  const fail=()=>bad('압축 문서가 손상되었거나 지원하지 않는 형식입니다.');
  if(bytes.length<22)fail();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=i=>view.getUint32(i,true),u16=i=>view.getUint16(i,true);
  let end=bytes.length-22;
  for(;end>=Math.max(0,bytes.length-65557);end--){
    if(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length)break;
  }
  if(end<0||end<bytes.length-65557||u32(end+4)!==0)fail();
  const count=u16(end+10);
  let pos=u32(end+16),budget=128*MiB;
  if(count<1||count>4096||count!==u16(end+8)||pos+u32(end+12)!==end)fail();
  const expected=new Map();
  for(let i=0;i<count;i++){
    if(pos+46>end||u32(pos)!==0x02014b50||u16(pos+8)&1)fail();
    const method=u16(pos+10),size=u32(pos+20),raw=u32(pos+24),length=u16(pos+28),local=u32(pos+42);
    if(![0,8].includes(method)||local+30>pos||u32(local)!==0x04034b50||u16(local+8)!==method||u16(local+6)&1)fail();
    if(pos+46+length>end||length>1024||u16(local+26)!==length)fail();
    const name=readXML(bytes.subarray(pos+46,pos+46+length));
    if(!name||/[\x00-\x1f\\:]/.test(name)||name.startsWith('/')||name.split('/').some(s=>['.','..','__proto__','constructor','prototype'].includes(s))||expected.has(name))fail();
    for(let j=0;j<length;j++)if(bytes[local+30+j]!==bytes[pos+46+j])fail();
    budget-=raw;
    if(budget<0||raw>64*MiB||local+30+length+u16(local+28)+size>u32(end+16)||(method===0&&size!==raw))fail();
    if(/(?:^|\/)(?:vbaProject\.bin|_xmlsignatures\/|macrosheets\/)/i.test(name))
      bad('매크로나 전자 서명이 들어 있는 파일은 지원하지 않습니다.');
    expected.set(name,{size:raw,crc:u32(pos+16)});
    pos+=46+length+u16(pos+30)+u16(pos+32);
  }
  if(pos!==end)fail();
  const files=unzipSync(bytes,{filter:f=>{
    if(expected.get(f.name)?.size!==f.originalSize)fail();
    return true;
  }});
  for(const [name,e] of expected){
    if(files[name]?.length!==e.size||checksum(files[name])!==e.crc)fail();
  }
  return files;
}
export function openPackage(bytes,ext){
  const parts=unpack(bytes);
  const main={docx:'word/document.xml',pptx:'ppt/presentation.xml',xlsx:'xl/workbook.xml',hwpx:'Contents/section0.xml'}[ext];
  if(!main||!parts[main])bad('파일 확장자와 실제 문서 형식이 일치하지 않습니다.');
  return parts;
}
export function parse(xml,visitor){
  if(xml.length>16*MiB)bad('XML 문서를 더 작은 파일로 나누세요.');
  const p=new SaxesParser();
  let depth=0,n=0;
  const local=name=>name.slice(name.lastIndexOf(':')+1);
  p.on('doctype',()=>bad('외부 선언이 포함된 XML은 처리할 수 없습니다.'));
  p.on('opentag',tag=>{
    if(++depth>128||++n>500000)bad('문서 구조가 너무 복잡합니다.');
    visitor.open?.(local(tag.name),tag.attributes,p.position,tag.isSelfClosing,tag.name);
  });
  p.on('closetag',tag=>{visitor.close?.(local(tag.name),p.position);depth--;});
  p.on('text',s=>visitor.text?.(s));
  p.on('cdata',s=>visitor.text?.(s));
  p.write(xml).close();
}
function relationships(parts,name) {
  const map=new Map();
  if(parts[name])parse(readXML(parts[name]),{open(tag,a){
    if(tag==='Relationship'&&a.TargetMode!=='External')map.set(a.Id,a.Target);
  }});
  return map;
}
export function ordered(parts,ext,view={}){
  if(ext==='docx')return [{name:'word/document.xml'}];
  const deck=ext==='pptx',base=deck?'ppt/':'xl/',main=deck?'presentation.xml':'workbook.xml';
  const rel=relationships(parts,base+'_rels/'+main+'.rels'),result=[];
  let index=0;
  parse(readXML(parts[base+main]),{open(t,a){
    if(!deck&&t==='workbookView'&&view.active===undefined)view.active=Number(a.activeTab??0);
    if(t!==(deck?'sldId':'sheet'))return;
    const tabIndex=index++;
    const key=Object.keys(a).find(k=>k.endsWith(':id'));
    const target=rel.get(a[key]);
    if(!target)return;
    const name=target.startsWith('/')?target.slice(1):base+target.replace(/^\.\//,'');
    if(parts[name])result.push({name,title:a.name,index:tabIndex,hidden:a.state==='hidden'||a.state==='veryHidden'});
  }});
  if(!result.length)bad('표 또는 슬라이드 목록을 읽지 못했습니다.');
  return result;
}

// Keep the original XML and all non-text ZIP parts. Matching spans consecutive
// text runs in one paragraph but cannot cross tabs, line breaks or table cells.
// Match against the original runs once. Inserted field values are never templates.
export function* matches(text,change) {
  if(change.fields){
    for(const match of text.matchAll(/\{\{([^{}\r\n\t]{1,128})\}\}/g)){
      const key=match[1].trim().normalize('NFC');
      if(!change.fields.has(key))bad('표에 열이 없습니다. '+key);
      yield {index:match.index,find:match[0],replace:change.fields.get(key)};
    }
  }else{
    const {find,replace}=change;
    const needle=find.normalize('NFC');
    if(!needle||!text.normalize('NFC').includes(needle))return;
    const ranges=_literalRanges(text,needle);
    for(let i=0;i<ranges.length;i+=2){
      const index=ranges[i],raw=text.slice(index,index+ranges[i+1]);
      if(raw.normalize('NFC')!==needle)throw Error('문자 범위를 확인할 수 없습니다.');
      yield {index,find:raw,replace};
    }
  }
}
function paragraphs(xml,change) {
  let current=null,group=[],count=0,skipSlideNumber=false;
  const output=[],patches=[];
  function flush(separator=''){
    const text=group.map(n=>n.text).join('');
    if(text)output.push(text);
    if(separator&&output.length&&output[output.length-1]!==separator)output.push(separator);
    if(change&&text&&(!change.fields||text.includes('{{'))){
      let cursor=0,index=0;
      for(const node of group){node.base=cursor;cursor+=node.text.length;node.parts=[];node.offset=0;}
      for(const {index:i,find,replace} of matches(text,change)){
        const end=i+find.length;
        change.inserted+=replace.length;
        count++;
        if(++change.count>50000||change.inserted>4*MiB)bad('한 번에 바꿀 수 있는 항목이 너무 많습니다.');
        while(index<group.length && group[index].base+group[index].text.length<=i)index++;
        for(let k=index;k<group.length&&group[k].base<end;k++){
          const n=group[k];
          n.parts.push(n.text.slice(n.offset,Math.max(0,i-n.base)),k===index?replace:'');
          n.offset=Math.min(n.text.length,end-n.base);
        }
      }
      for(const n of group){
        if(!n.parts.length)continue;
        const value=n.parts.join('')+n.text.slice(n.offset);
        if(value===n.text)continue;
        const start=xml.lastIndexOf('<',n.start-1);
        let opening=xml.slice(start,n.start);
        if(/^\s|\s$/.test(value))opening=/\bxml:space=/.test(opening)?
          opening.replace(/\bxml:space=(["'])[^"']*\1/,'xml:space="preserve"'):opening.slice(0,-1)+' xml:space="preserve">';
        patches.push({start,end:n.end,value:opening+escapeText(value)});
      }
    }
    group=[];
  }
  parse(xml,{
    open(tag,attrs,pos,self){
      if(tag==='fld'&&/^slidenum$/i.test(attrs.type??'')){flush();skipSlideNumber=true;}
      if(skipSlideNumber)return;
      if(tag==='t'&&!self)current={text:'',start:pos};
      else if(tag==='br'||tag==='cr'||tag==='p'||tag==='tc')flush('\n');
      else if(tag==='tab')flush('\t');
      else if(['fldChar','instrText','fld','drawing','object'].includes(tag))flush();
    },
    text(s){if(current)current.text+=s;},
    close(tag,pos){
      if(skipSlideNumber){if(tag==='fld')skipSlideNumber=false;return;}
      if(tag==='t'&&current){
        current.end=xml.lastIndexOf('</',pos-1);
        if(current.end<current.start)bad('잘못된 텍스트 범위입니다.');
        group.push(current);current=null;
      }
      if(tag==='p'||tag==='tc')flush('\n');
    }
  });
  flush();
  let start=0,parts=[];
  for(const p of patches){parts.push(xml.slice(start,p.start),p.value);start=p.end;}
  return {count,text:output.join('').replace(/\n$/,''),xml:parts.join('')+xml.slice(start)};
}

// Resolve the actual worksheet title once before handing it to the headless
// editor. A misspelling must never silently fall back to its active tab.
export function workbook(parts){
  const view={},items=ordered(parts,'xlsx',view);
  const names=items.map(i=>i.title);
  if(names.some(n=>!n||n.length>512)||new Set(names).size!==items.length)bad('시트 이름을 확인하세요.');
  const active=items.find(t=>t.index===(view.active??0));
  return {names,items,active};
}
function namedSheet(book,title) {
  if(title===undefined){
    if(!book.active)bad('활성 시트를 확인할 수 없습니다. 시트 이름을 지정하세요.');
    return book.active;
  }
  const needle=title.normalize('NFC');
  const hits=book.items.filter(t=>t.title.normalize('NFC')===needle);
  if(hits.length!==1)bad('시트 이름이 없거나 중복됩니다. officer_read의 sheets를 확인하세요.');
  return hits[0];
}
export function selectSheet(parts,title,book=workbook(parts)) {
  const tab=namedSheet(book,title);
  if(tab.hidden)bad('숨겨진 시트를 편집하거나 내보낼 수 없습니다.');
  return {name:tab.name,title:tab.title,active:book.active?.title};
}

export function coordinates(addr) {
  const match=/^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(addr??'');
  if(!match)bad('셀 주소를 A1 형식으로 지정하세요.');
  const letters=match[1].toUpperCase(),row=Number(match[2]);
  let col=0;
  for(const c of letters)col=col*26+c.charCodeAt(0)-64;
  if(row>1048576||col>16384)bad('셀 주소가 시트 범위를 벗어납니다.');
  return {row,col,address:letters+row};
}
function bounds(range){
  const pieces=range.split(':');
  const a=coordinates(pieces[0]),b=coordinates(pieces[1]??pieces[0]);
  if(pieces.length>2||b.row<a.row||b.col<a.col)bad('셀 범위는 왼쪽 위부터 오른쪽 아래 순서로 지정하세요.');
  return {anchor:a,range:a.address===b.address?a.address:a.address+':'+b.address,contains(addr){
    const {row,col}=coordinates(addr);
    return row>=a.row&&row<=b.row&&col>=a.col&&col<=b.col;
  }};
}
export function spreadsheetText(parts,sheet,range){
  const book=workbook(parts);
  const target=sheet!==undefined||range!==undefined?namedSheet(book,sheet):null;
  const window=range===undefined?null:bounds(range);
  const sections=sheetTexts(parts,target?[target]:book.items,null,window);
  return {sheets:book.names,activeSheet:book.active?.title,sheet:target?.title,range:window?.range,
    text:sections.map(s=>'['+s.sheet+']\n'+s.text).join('\n\n')};
}

export function sheetTexts(parts,items,cell,window) {
  const strings=[];
  if(parts['xl/sharedStrings.xml']){
    let val='',inside=false,phonetic=false;
    parse(readXML(parts['xl/sharedStrings.xml']),{
      open(t){if(t==='si')val='';if(t==='rPh')phonetic=true;if(t==='t')inside=true;},
      text(s){if(inside&&!phonetic)val+=s;},
      close(t){if(t==='t')inside=false;if(t==='rPh')phonetic=false;if(t==='si')strings.push(val);}
    });
  }
  let length=0;
  return items.map(({name,title},index)=>{
    let c=null,key=null;
    const rows=[];
    parse(readXML(parts[name]),{
      open(tag,a){
        if(tag==='c')c={addr:a.r,type:a.t,v:'',f:'',t:''};
        if(tag==='f'&&c)c.formula=true;
        if(c&&['v','f','t'].includes(tag))key=tag;
      },
      text(s){if(key&&c)c[key]+=s;},
      close(tag){
        if(key===tag)key=null;
        if(tag!=='c'||!c)return;
        if(window&&!window.contains(c.addr)){c=null;return;}
        if(c.type==='s'&&(!/^\d+$/.test(c.v)||!(c.v in strings)))bad('공유 문자열을 읽지 못했습니다.');
        const v=c.type==='s'?strings[Number(c.v)]??'':c.type==='inlineStr'?c.t:c.v;
        const line=(c.addr??'?')+'\t'+(c.f?'='+c.f+'\t':'')+v;
        if((length+=line.length)>8*MiB)bad('표의 텍스트가 너무 많습니다.');
        if(v!==''||c.formula){
          if(cell)cell(c.addr,v,c.formula,c.type,title);
          else rows.push(line);
        }
        c=null;
      }
    });
    return {sheet:title??String(index+1),text:rows.join('\n')};
  });
}
export function rosterSheet(parts,sheet,range) {
  const book=workbook(parts),window=range===undefined?null:bounds(range);
  const tab=sheet===undefined?book.items[0]:namedSheet(book,sheet);
  if(tab.hidden)bad('숨겨진 명단은 사용할 수 없습니다. 시트 이름을 확인하세요.');
  const cells=new Map();
  sheetTexts(parts,[tab],(addr,value,formula,type)=>{
    if(formula||type==='e')bad('명단의 수식과 오류를 값으로 바꾸고 다시 시도하세요.');
    const {row,col}=coordinates(addr);
    const x=col-(window?.anchor.col??1),y=row-(window?.anchor.row??1);
    if(x>=100||y>=5001)bad('명단은 100열 이내로 준비하거나 필요한 부분만 range로 지정하세요.');
    if(!cells.has(y))cells.set(y,[]);
    const line=cells.get(y);
    if(line[x]!=null)bad('명단에 같은 주소의 셀이 두 개 있습니다.');
    line[x]=type==='b'?(value==='1'?'TRUE':'FALSE'):value;
  },window);
  if(window&&!cells.has(0))bad('선택한 범위의 첫 행에 열 제목이 없습니다.');
  return [...cells].sort(([a],[b])=>a-b).map(([,values])=>Array.from(values,v=>v??''));
}
export function officeRead(parts,ext) {
  const items=ordered(parts,ext);
  return items.map(({name},i)=>({...(ext==='pptx'?{slide:i+1}:{}),text:paragraphs(readXML(parts[name])).text}));
}
export function officeReplace(parts,ext,change) {
  change={...change,count:0,inserted:0};
  let count=0;
  for(const {name} of ordered(parts,ext)){
    const next=paragraphs(readXML(parts[name]),change);
    if(!next.count)continue;
    parse(next.xml,{});
    parts[name]=strToU8(next.xml);
    count+=next.count;
  }
  if(!count)bad('본문에서 바꿀 문구를 찾지 못했습니다.');
  return {count,bytes:zipSync(parts,{level:5})};
}

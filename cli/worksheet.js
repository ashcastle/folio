// A value-only edit must not re-export drawings, rich styles, pivots, charts,
// comments or unknown OOXML extensions through a different spreadsheet engine.
// Splice the cells into the source XML. Only use Grid to refresh formula caches.
import {refreshCharts} from './chart-cache.js';
import {strToU8,zipSync} from 'fflate';
import {coordinates,escapeText,openPackage,parse,readXML,selectSheet,sheetTexts,workbook} from './package.js';

export function columnLabel(col){
  let label='';
  while(col>0){col--;label=String.fromCharCode(65+col%26)+label;col=Math.floor(col/26);}
  return label;
}
function rect(ref){
  const cells=ref.split(':');
  const a=coordinates(cells[0]),b=coordinates(cells[1]??cells[0]);
  if(cells.length>2||a.col>b.col||a.row>b.row)throw Error('워크시트의 셀 범위를 확인할 수 없습니다.');
  return {first:a.row,left:a.col,last:b.row,right:b.col};
}
function attribute(open,name,value){
  // Match the entire quoted attribute, including values that contain spaces.
  const pattern=/(\s+)([^\s=/>]+)\s*=\s*(?:"[^"]*"|'[^']*')/g;
  const replacement=value==null?'':' '+name+'="'+value+'"';
  let found=false;
  const text=open.replace(pattern,(token,_,key)=>{
    if(key!==name)return token;
    found=true;return replacement;
  });
  return found||!replacement?text:text.replace(/\/?>$/,end=>replacement+end);
}
function textValue(value){
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(value))throw Error('셀에 XML로 저장할 수 없는 제어 문자가 있습니다.');
  return escapeText(value).replace(/\r/g,'&#13;');
}
function literal(value,prefix){
  if(typeof value==='string')return {type:'inlineStr',body:'<'+prefix+'is><'+prefix+'t xml:space="preserve">'+textValue(value)+'</'+prefix+'t></'+prefix+'is>'};
  const flag=typeof value==='boolean';
  return {type:flag?'b':'n',body:'<'+prefix+'v>'+Number(value)+'</'+prefix+'v>'};
}
function tag(name,value){return '<'+name+'>'+value+'</'+name+'>';}
function element(node,open,body){return open.replace(/\/>$/,'>')+body+'</'+node.name+'>';}
function formulaValues(bytes) {
  const result=new Map(),parts=openPackage(bytes,'xlsx');
  const book=workbook(parts);
  sheetTexts(parts,book.items,(addr,value,isFormula,t,title)=>{
    if(!isFormula)return;
    const type=t==='s'||t==='inlineStr'?'str':t||'n';
    if(!['str','n','b','e','d'].includes(type)||(!value&&type!=='str'))return;
    if(!result.has(title))result.set(title,new Map());
    result.get(title).set(addr,{type,value});
  });
  return result;
}
function arrange(blocks){
  const rows=new Map(),bounds={left:Infinity,first:Infinity,right:0,last:0};
  for(const b of blocks){
    bounds.left=Math.min(bounds.left,b.left);bounds.first=Math.min(bounds.first,b.first);
    bounds.right=Math.max(bounds.right,b.right);bounds.last=Math.max(bounds.last,b.last);
    for(const [index,values] of b.values.entries()){
      const row=b.first+index;
      if(!rows.has(row))rows.set(row,[]);
      const cells=rows.get(row);
      for(const [i,value] of values.entries())cells.push({col:b.left+i,value});
    }
  }
  for(const cells of rows.values())cells.sort((a,b)=>a.col-b.col);
  return {bounds,rows,order:[...rows.keys()].sort((a,b)=>a-b)};
}

function changeSheet(xml,blocks,cache,hasChain) {
  const plan=blocks.length?arrange(blocks):null;
  const range=plan?.bounds;
  const patches=[];
  const stack=[];
  let seen=false,cursorRow=0,unresolved=0;
  function patch(start,end,value){patches.push({start,end,value});}
  const open=node=>xml.slice(node.start,node.after);
  function missingCells(row,limit,prefix){
    let result='';
    while(row.changes[row.cursor]?.col<limit){
      const {col,value}=row.changes[row.cursor++],addr=columnLabel(col)+row.index;
      const {type,body}=literal(value,prefix);
      result+='<'+prefix+'c r="'+addr+'" t="'+type+'">'+body+'</'+prefix+'c>';
    }
    return result;
  }
  function missingRows(limit,prefix){
    let result='';
    while(plan.order[cursorRow]<limit){
      const index=plan.order[cursorRow++];
      const cells=missingCells({index,changes:plan.rows.get(index),cursor:0},Infinity,prefix);
      result+='<'+prefix+'row r="'+index+'">'+cells+'</'+prefix+'row>';
    }
    return result;
  }
  function finishCell(node,end){
    if(!node.edit&&!node.formula)return;
    if(node.edit&&(node.metadata||node.formula&&(hasChain||node.special)))
      throw Error(node.addr+' 셀의 연결된 수식이나 메타데이터를 보호하기 위해 작업을 중단했습니다.');
    let type,body;
    if(node.edit)({type,body}=literal(node.value,node.prefix));
    else{
      const result=cache?.get(node.addr);
      if(!result)unresolved++;
      type=result?.type;
      body=result?tag(node.prefix+'v',textValue(result.value)):'';
      // Do not touch either the original formula or a matching cached value.
      if(result&&type===(node.type||'n')&&node.cached===result.value)return;
      if(!result&&!node.hasValue)return;
    }
    let opening=attribute(open(node),'t',type);
    // Values precede extLst. Keep the original formula and extension children.
    if(!node.edit&&node.formula)body=xml.slice(node.formula.start,node.formula.end)+body;
    if(node.ext!=null)body+=xml.slice(node.ext,node.close);
    patch(node.start,end,element(node,opening,body));
  }
  function checkBlock(ref,merge){
    const r=rect(ref);
    for(const b of blocks){
      if(!overlaps(b,r))continue;
      if(merge&&r.first>=b.first&&r.left>=b.left&&
         Math.min(b.last,r.last)===r.first&&Math.min(b.right,r.right)===r.left)continue;
      throw Error(merge?'병합 영역 '+ref+'은 왼쪽 위 셀에만 입력할 수 있습니다.':'연결된 수식 범위 '+ref+'에 값을 입력할 수 없습니다.');
    }
  }
  function finish(node,child){
    if(!child)return;
    if(node.self)patch(node.start,node.after,element(node,open(node),child));
    else patch(node.tail??node.close,node.tail??node.close,child);
  }
  const invalid=()=>{throw Error('워크시트 행과 셀의 경계를 확인하지 못했습니다.');};
  parse(xml,{
    open(local,a,pos,self,name){
      const parent=stack[stack.length-1],start=xml.lastIndexOf('<',pos-1);
      const node={start,after:pos,name,self,prefix:name.slice(0,name.length-local.length)};
      stack.push(node);
      if(!parent){
        if(local!=='worksheet')invalid();
        node.kind='worksheet';
      }else if(parent.kind==='worksheet'){
        if(local==='sheetData'){
          if(seen)invalid();
          seen=true;node.kind='sheetData';node.prev=0;
        }else if(local==='dimension'&&range){
          const d=a.ref?rect(a.ref):range;
          const min=columnLabel(Math.min(range.left,d.left))+Math.min(range.first,d.first);
          const max=columnLabel(Math.max(range.right,d.right))+Math.max(range.last,d.last);
          const ref=min===max?min:min+':'+max;
          if(a.ref!==ref)patch(start,pos,attribute(open(node),'ref',ref));
        }else if(local==='sheetProtection'&&range&&!['0','false'].includes(a.sheet)){
          throw Error('보호된 시트를 수정할 수 없습니다.');
        }else if(local==='mergeCells'&&range)node.kind='merges';
      }else if(parent.kind==='merges'&&local==='mergeCell')checkBlock(a.ref,true);
      else if(parent.kind==='sheetData'&&local==='row'){
        const index=Number(a.r??parent.prev+1);
        if(!Number.isInteger(index)||index<=parent.prev||index>1048576)invalid();
        parent.prev=index;
        node.kind='row';node.index=index;node.prev=0;
        if(!range)return;
        const rows=missingRows(index,parent.prefix);
        if(rows)patch(start,start,rows);
        if(index===plan.order[cursorRow]){
          cursorRow++;node.changes=plan.rows.get(index);node.cursor=0;
          if(a.spans!==undefined&&!self)patch(start,pos,attribute(open(node),'spans',null));
        }
      }else if(parent.kind==='row'&&local==='c'){
        const {row,col,address}=coordinates(a.r??columnLabel(parent.prev+1)+parent.index);
        if(row!==parent.index||col<=parent.prev)invalid();
        parent.prev=col;
        node.kind='c';node.addr=address;node.type=a.t;
        node.metadata=a.cm!==undefined||a.vm!==undefined;
        if(!parent.changes)return;
        const cells=missingCells(parent,col,parent.prefix);
        if(cells)patch(start,start,cells);
        if(parent.changes[parent.cursor]?.col===col){
          node.edit=true;node.value=parent.changes[parent.cursor++].value;
        }
      }else if(parent.kind==='row'&&local==='extLst')parent.tail=start;
      else if(parent.kind==='c'){
        if(local==='f'){
          node.kind='formula';parent.formula=node;
          parent.special=a.t!==undefined&&a.t!=='normal';
          if(range&&a.ref)checkBlock(a.ref,false);
        }else if(local==='v'){node.kind='value';parent.hasValue=true;parent.cached='';}
        else if(local==='extLst')parent.ext=start;
        else if(local!=='is'&&parent.edit)invalid();
      }
    },
    text(value){
      if(stack[stack.length-1]?.kind==='value')stack[stack.length-2].cached+=value;
    },
    close(_,end){
      const node=stack.pop();
      if(!node.kind)return;
      node.end=end;
      node.close=node.self?node.after:xml.lastIndexOf('</',end-1);
      if(node.kind==='c')finishCell(node,end);
      else if(node.kind==='row'&&node.changes)finish(node,missingCells(node,Infinity,node.prefix));
      else if(node.kind==='sheetData'&&range)finish(node,missingRows(Infinity,node.prefix));
    }
  });
  if(!seen)invalid();
  const result=[];let cursor=0;
  for(const {start,end,value} of patches){
    if(cursor>start||end<start)invalid();
    result.push(xml.slice(cursor,start),value);cursor=end;
  }
  result.push(xml.slice(cursor));
  const output=result.join('');
  if(patches.length)parse(output,{});
  return {output,unresolved};
}
function overlaps(a,b){
  return a.first<=b.last&&a.last>=b.first&&a.left<=b.right&&a.right>=b.left;
}
// Resolve and validate all ranges before calculating or writing anything.
// A missing title in additionalRanges always refers to the first block.
export function planChanges(parts,{start='A1',sheet,values,additionalRanges=[]}){
  const book=parts?workbook(parts):null,blocks=[];
  let cells=0;
  for(const b of [{sheet,start,values},...additionalRanges]){
    const title=b.sheet??sheet;
    if(!book&&title!==undefined)throw Error('sheet는 기존 XLSX를 수정할 때만 사용합니다.');
    const tab=book?selectSheet(parts,title,book):null;
    const {address,col,row}=coordinates(b.start),width=b.values[0].length;
    const right=col+width-1,last=row+b.values.length-1;
    if(right>16384||last>1048576)throw Error('셀 범위가 올바르지 않습니다.');
    cells+=width*b.values.length;
    if(cells>10000||b.values.some(r=>r.length!==width))throw Error('각 범위의 열 수를 맞추고 전체를 10,000셀 이하로 나누어 주세요.');
    const block={tab,address,first:row,left:col,right,last,values:b.values};
    if(blocks.some(other=>other.tab?.name===tab?.name&&overlaps(other,block)))throw Error('한 시트에 겹치는 입력 범위가 있습니다.');
    blocks.push(block);
  }
  const ranges=blocks.map(b=>({sheet:b.tab?.title??'active',start:b.address,cells:b.values.length*b.values[0].length}));
  const report={...ranges[0],cells,...(ranges.length>1?{ranges}:{})};
  return {blocks,book,report};
}
export function patchSheets(parts,plan,recalculate){
  const worksheets=plan.book.items;
  const formulas=new Set();
  for(const s of worksheets){
    if(/<(?:[\w.-]+:)?f[\s/>]/.test(readXML(parts[s.name])))formulas.add(s.name);
  }
  const results=formulas.size?formulaValues(recalculate()):null;
  let pending=0;
  for(const {name,title} of worksheets){
    const edits=plan.blocks.filter(b=>b.tab.name===name);
    if(!edits.length&&!formulas.has(name))continue;
    const xml=readXML(parts[name]);
    const {output,unresolved}=changeSheet(xml,edits,results?.get(title),!!parts['xl/calcChain.xml']);
    if(output!==xml)parts[name]=strToU8(output);
    pending+=unresolved;
  }
  const {chartsUpdated,warnings}=refreshCharts(parts,plan,formulas,columnLabel);
  if(pending)warnings.push('다시 계산이 필요한 수식 '+pending+'개의 이전 결과를 비웠습니다. 열어서 확인하세요.');
  return {bytes:zipSync(parts,{level:5}),...(chartsUpdated?{chartsUpdated}:{}),...(warnings.length?{warnings}:{})};
}

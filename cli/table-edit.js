import {strToU8,zipSync} from 'fflate';
import {escapeText,ordered,parse,readXML} from './package.js';
import {contentObjects} from './office-objects.js';
import {readBrief,updateReportCells} from './brief/report.js';
import {check} from './brief/model.js';

const same=(a,b)=>a.normalize('NFC')===b.normalize('NFC');
const location=c=>c.table+'/'+c.row+'/'+c.column;
const complex='병합된 셀, 여러 문단, 필드 또는 개체가 있는 셀은 직접 확인하세요.';
function readable(parts,ext){
  if(ext==='docx'&&parts['word/settings.xml'])parse(readXML(parts['word/settings.xml']),{open(t,a){
    if(t==='documentProtection'&&!['0','off','false'].includes(a['w:enforcement'])||t==='trackRevisions'&&!['0','off','false'].includes(a['w:val']))
      throw Error('보호 또는 변경 내용 추적이 켜진 문서는 수정하지 않습니다.');
  }});
  if(ext==='pptx')parse(readXML(parts['ppt/presentation.xml']),{open(t){
    if(t==='modifyVerifier')throw Error('수정 제한이 있는 프레젠테이션입니다.');
  }});
}
// A native table can contain many identical values. Restrict each patch to
// the selected physical cell. Keep unrelated runs, row properties and media.
export function tableEdit(parts,ext,cells){
  readable(parts,ext);
  const {tables}=contentObjects(parts,ext);
  const todo=new Map();
  for(const cell of cells){
    const tab=tables[cell.table-1],original=tab?.rows[cell.row-1]?.[cell.column-1];
    check(original!==undefined,'표 번호, 행과 열을 확인하세요. 번호는 1부터 시작합니다.');
    check(!tab.nested&&!/[\r\n\t]/.test(original+cell.value),complex);
    check(same(original,cell.expected),'표의 '+location(cell)+' 위치가 예상한 내용과 달라 저장하지 않았습니다.');
    check(!same(original,cell.value),'셀의 원문과 새 내용이 같습니다.');
    check(!todo.has(location(cell)),'같은 표의 같은 셀을 여러 번 지정할 수 없습니다.');
    todo.set(location(cell),cell);
  }
  const report=readBrief(parts,ext);
  if(report)return updateReportCells(parts,ext,report,tables,cells);
  let table=0,depth=0;
  for(const {name} of ordered(parts,ext)){
    const xml=readXML(parts[name]),patches=[];
    let row=0,column=0,target,run,merged=false,activeRow=false;
    const word=ext==='docx';
    parse(xml,{
      open(t,a,pos,self,qname){
        if(t==='tbl'){
          if(++depth===1){table++;row=0;}
          return;
        }
        if(depth!==1)return;
        if(t==='tr'){row++;column=0;merged=false;activeRow=false;}
        if(t==='tc'){
          column++;
          if(['rowSpan','gridSpan'].some(k=>a[k]!=null&&a[k]!=='1')||['hMerge','vMerge'].some(k=>['true','1'].includes(a[k])))merged=true;
          const key=location({table,row,column}),cell=todo.get(key);
          if(cell){
            todo.delete(key);
            activeRow=true;target={cell,paragraphs:0,runs:[]};
          }
        }
        if(['gridSpan','hMerge','vMerge','gridBefore','gridAfter'].includes(t))merged=true;
        if(!target)return;
        if(['br','cr','tab','drawing','pict','graphic','hyperlink','object','fld','fldChar','instrText','del','ins','sdt','sym','altChunk','AlternateContent','moveFrom','moveTo','hlinkClick','txbxContent'].includes(t))throw Error(complex);
        if(t==='p'){
          target.paragraphs++;
          target.p={qname,self,start:xml.lastIndexOf('<',pos-1),after:pos};
        }
        if(t==='t'){
          run={start:xml.lastIndexOf('<',pos-1),after:pos,qname,self,text:''};
          target.runs.push(run);
        }
      },
      text(s){if(run)run.text+=s;},
      close(t,pos){
        if(t==='tbl'){depth--;return;}
        if(depth!==1)return;
        if(t==='tr'&&activeRow&&merged)throw Error(complex);
        if(!target)return;
        if(t==='p')target.p.end=pos;
        if(t==='t'&&run){run.end=pos;run=null;}
        if(t!=='tc')return;
        const {cell,runs,p}=target;
        check(target.paragraphs===1&&same(runs.map(r=>r.text).join(''),cell.expected),complex);
        const {value}=cell;
        if(!runs.length){
          check(p.qname===(word?'w:p':'a:p'),complex);
          const body=xml.slice(p.after,p.end);
          check(!/<(?:w|a):(?:r|endParaRPr)\b/.test(body),complex);
          const r=word?'<w:r><w:t xml:space="preserve">'+escapeText(value)+'</w:t></w:r>':'<a:r><a:t>'+escapeText(value)+'</a:t></a:r>';
          const start=p.self?p.start:xml.lastIndexOf('</',p.end-1);
          patches.push({start,end:p.end,value:(p.self?xml.slice(p.start,p.after-2)+'>':'')+r+'</'+p.qname+'>'});
        }else{
          const chars=Array.from(value);
          let consumed=0;
          for(const [i,r] of runs.entries()){
            const end=i===runs.length-1?chars.length:consumed+Array.from(r.text).length;
            const v=chars.slice(consumed,end).join('');
            consumed=end;
            let tag=xml.slice(r.start,r.after).replace(/\/>$/,'>');
            if(word&&/^\s|\s$/.test(v)&&!tag.includes('xml:space='))tag=tag.slice(0,-1)+' xml:space="preserve">';
            patches.push({start:r.start,end:r.end,value:tag+escapeText(v)+'</'+r.qname+'>'});
          }
        }
        target=null;
      }
    });
    if(!patches.length)continue;
    let index=0;
    const output=[];
    for(const p of patches){
      check(p.start>=index,complex);
      output.push(xml.slice(index,p.start),p.value);index=p.end;
    }
    parts[name]=strToU8(output.join('')+xml.slice(index));
  }
  check(!todo.size,complex);
  const after=contentObjects(parts,ext).tables;
  for(const c of cells)check(after[c.table-1]?.rows[c.row-1]?.[c.column-1]===c.value,'수정한 표를 다시 읽을 수 없습니다.');
  return {bytes:zipSync(parts,{level:5}),cells:cells.length};
}

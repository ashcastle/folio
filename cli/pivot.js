// officer_report documents have a source table, a materialized pivot
// and several independent caches. Re-run the native recipe only for a proven
// match. Foreign pivots must not be flattened through a workbook re-export.
import {coordinates,openPackage,parse,readXML,rosterSheet} from './package.js';

const chart='xl/charts/chart1.xml',table='xl/tables/table1.xml',cache='xl/pivotCache/pivotCacheDefinition1.xml';
function description(parts){
  if(!parts[cache]||!parts[table]||!parts[chart])return null;
  let ref,source,type,title='',inTitle=false,inText=false;
  parse(readXML(parts[table]),{open(t,a){
    if(t==='table'&&(a.name==='FolioData'||a.name==='OfficerData')){
      ref=a.ref;
      source=a.name;
    }
  }});
  if(!/^A1:[A-Z]\d{1,3}$/.test(ref??''))return null;
  const {row,col}=coordinates(ref.split(':')[1]);
  if(row>201||row<2||col<2)return null;
  parse(readXML(parts[chart]),{
    open(t,a){
      if(t==='title')inTitle=true;
      if(t==='t'&&inTitle)inText=true;
      if(t==='barDir')type=a.val==='bar'?'bar':'column';
      if(t==='pieChart')type='pie';
      if(t==='lineChart')type='line';
    },
    text(s){if(inText)title+=s;},
    close(t){if(t==='t')inText=false;if(t==='title')inTitle=false;}
  });
  return type&&title?{type,title,ref,col,row,source}:null;
}
function encode(rows){
  return rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join('\t')).join('\n');
}
export function refreshPivot(parts,plan,create){
  if(plan.book.names.length!==2||plan.book.names.join('/')!=='Sheet2/Sheet1')return null;
  const spec=description(parts);
  if(!spec)return null;
  const {title,type,ref,col,row,source}=spec;
  // Recreate the original schema both for the byte comparison and the
  // edited workbook. A recognizable table name alone never permits a rewrite.
  const build=rows=>create({title,type,data:encode(rows)},source);
  let matrix;
  try{
    matrix=rosterSheet(parts,'Sheet1',ref);
    const expected=openPackage(build(matrix),'xlsx');
    if(Object.keys(expected).length!==Object.keys(parts).length||
        Object.keys(expected).some(k=>parts[k]?.length!==expected[k].length||!expected[k].every((v,i)=>parts[k][i]===v)))return null;
  }catch{return null;}
  for(const b of plan.blocks){
    if(b.tab.title!=='Sheet1'||b.right>col||b.last>201)
      throw Error('피벗 결과를 직접 바꿀 수 없습니다. Sheet1의 원자료 범위를 지정하세요.');
    for(const [i,values] of b.values.entries()){
      const n=b.first+i-1,line=matrix[n]??=Array(col).fill('');
      values.forEach((v,j)=>{
        const c=b.left+j-1;
        if(n&&c===1?typeof v!=='number':typeof v!=='string')throw Error('피벗 금액은 숫자로, 다른 셀은 문자로 입력하세요.');
        line[c]=v;
      });
    }
  }
  for(let n=0;n<matrix.length;n++){
    if(matrix[n]==null||matrix[n].length!==col||(!n&&matrix[n].some(v=>!v||v!==v.trim()))||
      (n&&(!matrix[n][0].trim()||matrix[n][1]==='')))throw Error('열 제목과 분류·금액을 빠짐없이 지정하세요.');
  }
  const bytes=build(matrix);
  const result=rosterSheet(openPackage(bytes,'xlsx'),'Sheet1','A1:'+String.fromCharCode(col+64)+matrix.length);
  if(result.length!==matrix.length||result.some((a,i)=>a.some((v,j)=>v!==String(matrix[i][j]))))
    throw Error('다시 집계한 피벗의 원자료를 확인할 수 없습니다.');
  return {bytes,pivotsUpdated:1,chartsUpdated:1,addedRows:matrix.length-row};
}

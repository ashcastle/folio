import {ordered,parse,readXML} from './package.js';

// Use the actual part order, including non-sequential slide filenames, and
// only extract text inside the relevant table cell, named shape or bookmark.
export function contentObjects(parts,ext){
  const tables=[],fields=new Map();
  let count=0,len=0;
  const limit=()=>{throw Error('표와 텍스트가 너무 많습니다. 내용을 나눠서 확인하세요.');};
  const retain=(k,v)=>{if(!fields.has(k))fields.set(k,v);};
  for(const [index,item] of ordered(parts,ext).entries()){
    const xml=readXML(parts[item.name]);
    let field=null,shape=null,table=null,row=null,cell=null,inText=false,depth=0;
    parse(xml,{
      open(t,a){
        if(t==='tbl'){
          if(++depth===1)table={...(ext==='pptx'?{slide:index+1}:{}),name:shape?.key||'',rows:[]};
          else if(table)table.nested=true;
        }
        if(depth>1)return;
        if(t==='bookmarkStart'&&a['w:name']?.startsWith('Officer'))field={key:a['w:name'].replace(/\d+$/,''),s:''};
        if(t==='sp'||t==='graphicFrame')shape={key:'',s:''};
        if(t==='cNvPr'&&shape)shape.key=a.name;
        if(t==='tblCaption'&&table)table.name=a['w:val']??'';
        if(t==='tr'&&table)row=[];
        if(t==='tc'&&row){
          if(++count>50000)limit();
          cell='';
        }
        if(t==='t')inText=true;
        if(t==='p'&&cell)cell+='\n';
      },
      text(s){
        if(!inText||depth>1)return;
        if((len+=s.length)>4000000)limit();
        if(cell!==null)cell+=s;
        if(field)field.s+=s;
        if(shape&&!table)shape.s+=s;
      },
      close(t){
        if(depth>1){if(t==='tbl')--depth;return;}
        if(t==='t')inText=false;
        if(t==='tc'&&cell!==null){row.push(cell);cell=null;}
        if(t==='tr'&&row){table.rows.push(row);row=null;}
        if(t==='tbl'&&table){tables.push(table);--depth;table=null;}
        if(t==='bookmarkEnd'&&field){retain(field.key,field.s);field=null;}
        if((t==='sp'||t==='graphicFrame')&&shape){
          if(shape.key?.startsWith('Officer'))retain(shape.key,shape.s);
          shape=null;
        }
      }
    });
  }
  return {tables,fields};
}
function chartSummary(xml,name){
  const info={name,series:[]};
  const stack=[];
  let series,section,txt='',idx;
  parse(xml,{
    open(t,a){
      if(/Chart$/.test(t)&&t!=='Chart')info.type??=t.slice(0,-5);
      if(t==='barDir')info.type=a.val==='col'?'column':'bar';
      if(t==='externalData')info.dataRelationship=a['r:id'];
      if(t==='ser'){
        series={};
        if(info.series.length<8)info.series.push(series);
        else info.truncated=true;
      }
      if(series&&['tx','cat','val','xVal','yVal'].includes(t)){
        section={};
        series[t]=section;
      }
      if(section&&t==='ptCount')section.count=Number(a.val);
      if(t==='pt')idx=Number(a.idx);
      if(t==='v'||t==='f')txt='';
      stack.push(t);
    },
    text(s){if(section&&txt.length<256)txt+=s.slice(0,256-txt.length);},
    close(t){
      stack.pop();
      if(section&&t==='f')section.range=txt;
      if(section&&t==='v'){
        if(idx==null)section.value=txt;
        else if(idx>=0&&idx<12&&Number.isInteger(idx))(section.values??=[])[idx]=txt;
        else section.truncated=true;
      }
      if(t==='pt')idx=null;
      if(section===series?.[t])section=null;
      if(t==='ser')series=null;
    }
  });
  return info;
}
export function objectSummary(parts,ext){
  const tables=[],charts=[];
  let seen=0,total=0,remaining=36000;
  const take=entry=>{
    const str=JSON.stringify(entry);
    if(remaining<str.length)return false;
    remaining-=str.length;
    return true;
  };
  for(const name of Object.keys(parts)){
    if(ext==='xlsx'&&/^xl\/tables\/[^/]+\.xml$/.test(name)){
      total++;
      if(tables.length>=20)continue;
      const table={columns:[]};
      parse(readXML(parts[name]),{open(t,a){
        if(t==='table'){table.name=a.displayName;table.range=a.ref;}
        if(t==='tableColumn'&&table.columns.length<20)table.columns.push(a.name?.slice(0,128));
      }});
      if(take(table))tables.push(table);
    }
    if(/^(?:ppt|xl|word)\/charts\/chart\d+\.xml$/.test(name)){
      seen++;
      if(charts.length>=12)continue;
      const entry=chartSummary(readXML(parts[name]),name);
      if(take(entry))charts.push(entry);
    }
  }
  if(ext!=='xlsx'){
    const data=contentObjects(parts,ext);
    total=data.tables.length;
    for(const [i,t] of data.tables.entries()){
      if(i>=20)break;
      const entry={...t,index:i+1,rowCount:t.rows.length,rows:t.rows.slice(0,12).map(r=>r.slice(0,12).map(s=>s.slice(0,128)))};
      if(take(entry))tables.push(entry);
    }
  }
  return {tableCount:total,chartCount:seen,tables,charts,...(seen>charts.length||total>tables.length?{truncated:true}:{})};
}

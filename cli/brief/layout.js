// Headless page proofs and Office documents use the same text, table rows,
// chart data and page breaks. All lengths here are typographic points.
import {actionRows,chunks,comparison,formatted,gapText,headline,headers,insight,number,rate,sourceText,themeOf,unitText} from './model.js';
export const wordSize={w:595.3,h:841.9,x:44,y:39};
export const deckSize={w:960,h:540};
export const muted='4C6374',ink='1F3546',paper='FFFFFF',rule='D9E5EB';

export function units(s){
  return Array.from(s).reduce((n,c)=>n+(c===' '?0.32:/[ilI.,:|'\-]/.test(c)?0.34:/[A-ZMW]/.test(c)?0.78:c.codePointAt(0)>255?1:0.59),0);
}
export function fit(s,max,width,min=7.5){
  return Math.max(min,Math.min(max,Math.floor(width*10/(units(s)+.35))/10));
}
export function wrap(s,size,width){
  const lines=[];
  let current='';
  for(const token of s.split(/(\s+)/u)){
    if(current&&units(current+token)*size>width){lines.push(current.trim());current='';}
    for(const char of token){
      if(current&&units(current+char)*size>width){lines.push(current.trim());current='';}
      if(current||char!==' ')current+=char;
    }
  }
  if(current.trim())lines.push(current.trim());
  return lines;
}
export function results(m,rows,last){
  const body=rows.map(r=>formatted(r,m));
  if(last)body.push([m.rows.length===rows.length?'합계':'전체 합계',...formatted(m.total,m).slice(1)]);
  return {role:'Results',rows:[headers(m),...body],widths:[.25,.19,.19,.19,.18],total:last};
}
export function tasks(m){
  return {role:'Tasks',rows:actionRows(m),widths:[.58,.21,.21],total:false};
}
export function tableCell(m,t,i,j){
  const {base,accent,pale,danger}=themeOf(m),last=t.total&&i===t.rows.length-1;
  const s=t.rows[i][j];
  const gap=i>0&&j===3;
  return {s,bold:i===0||last||gap,
    color:i===0?paper:gap&&s.startsWith('-')?danger:gap&&s.startsWith('+')?accent:last?base:ink,
    fill:i===0?base:last?pale:i%2?paper:'F3F7F9',
    align:j===0?'left':t.role==='Tasks'?'center':'right'};
}
export function wordPages(m){
  const {base,accent}=themeOf(m),width=wordSize.w-2*wordSize.x;
  const batches=chunks(m),pages=[];
  for(const [index,rows] of batches.entries()){
    const items=[],first=index===0,last=index===batches.length-1;
    const text=(id,s,size,before,after,color,extra={})=>{
      if(!s)return;
      const z=extra.wrap?size:fit(s,size,width);
      const lines=extra.wrap?wrap(s,z,width-4):[s];
      const line=Math.ceil(z*1.48);
      items.push({kind:'text',id,s,size:z,before,after,color,...extra,lines,line,height:line*lines.length});
    };
    const table=(data,id,rowH)=>items.push({kind:'table',id,...data,size:10,rowH,height:rowH*data.rows.length,before:0,after:0});
    const suffix=batches.length===1?'':'    '+(index+1)+' / '+batches.length;
    text('Period',m.period,10,0,3,accent,{bold:true});
    text('Title',m.title,24,0,8,base,{bold:true,style:'Title'});
    if(first){
      text('Headline',headline(m),14,0,4,accent,{bold:true});
      text('Comment',m.comment,10.5,1,3,ink,{wrap:true});
    }
    text('Unit',unitText(m)+suffix,9,3,4,muted,{align:'right'});
    table(results(m,rows,last),'Results'+(index+1),rows.length>6?19:22);
    text('Comparison',comparison(m),12.5,12,4,base,{style:'Heading1',bold:true});
    const tall=m.chart!=='bar'&&rows.some(r=>r.label.length>10);
    items.push({kind:'chart',id:'Chart'+(index+1),chart:index+1,rows,before:0,after:0,height:tall?210:rows.length>6?159:183});
    if(last&&m.actions.length){
      text('Plan','후속 조치',12.5,9,4,base,{style:'Heading1',bold:true});
      table(tasks(m),'Tasks',21);
    }
    if(last)text('Source',sourceText(m),8.5,12,0,muted);
    pages.push({items,background:paper,...wordSize});
  }
  return pages;
}
export function deckPages(m){
  const {base,accent}=themeOf(m),batches=chunks(m);
  const pages=[];
  let items;
  function page(background=paper){
    items=[];pages.push({items,background,...deckSize});
  }
  function text(id,s,x,y,w,h,max,color=base,opt={}){
    if(!s)return;
    const size=opt.wrap?max:fit(s,max,w-5,10);
    const lines=opt.wrap?wrap(s,max,w-16):[s];
    items.push({kind:'text',id,s,x,y,w,h,size,color,lines,...opt});
  }
  function heading(s,id='Heading'){
    text('Section',m.title,53,27,640,23,13,accent,{bold:true});
    text('Date',m.period,698,27,209,23,13,muted,{align:'right'});
    text(id,s,51,65,857,58,32,base,{bold:true});
  }
  function footer(){
    text('Folio',String(pages.length).padStart(2,'0'),862,491,45,22,12,muted,{align:'right'});
  }
  function table(id,data,y,available){
    const rowH=Math.min(data.role==='Tasks'?68:50,Math.floor(available/data.rows.length));
    items.push({kind:'table',id,...data,x:53,y,w:854,h:rowH*data.rows.length,rowH,size:rowH>36?17:15});
  }
  page(base);
  text('Period',m.period,58,48,840,32,18,'A7E8D9',{bold:true});
  text('Title',m.title,55,99,854,76,48,paper,{bold:true});
  const hero=m.total.rate==null?number(m.total.actual,m.places)+m.unit:rate(m.total.rate);
  text('Hero',hero,52,205,500,119,84,paper,{bold:true});
  text('HeroLabel',m.total.rate==null?'전체 실적':'전체 달성률',59,330,460,36,19,'C5D8E6');
  text('Gap',gapText(m.total,m),590,220,315,55,31,'A7E8D9',{bold:true});
  text('Baseline',m.labels[1]+'   '+number(m.total.target,m.places)+m.unit,590,287,315,36,19,paper);
  text('Result',m.labels[2]+'   '+number(m.total.actual,m.places)+m.unit,590,330,315,36,19,paper);
  text('Source',sourceText(m),58,466,845,38,14,'C5D8E6');
  for(const [index,rows] of batches.entries()){
    const n=index+1,last=n===batches.length;
    page();
    heading(insight(m,rows));
    text('Unit',unitText(m),53,132,840,24,14,muted);
    items.push({kind:'chart',id:'Chart'+n,chart:n,rows,x:49,y:168,w:861,h:313});
    footer();
    page();
    const suffix=batches.length>1?'   '+n+' / '+batches.length:'';
    heading(m.labels[0]+'별 '+m.labels[2]+(m.labels[2].endsWith('적')?'':' 현황')+suffix);
    text('TableUnit',unitText(m),53,130,840,23,14,muted);
    table('Results'+n,results(m,rows,last),168,310);
    footer();
  }
  if(m.actions.length||m.comment){
    page();
    heading(m.actions.length?'후속 조치':'검토 의견');
    if(m.comment){
      const z=m.actions.length?19:28;
      text('Comment',m.comment,53,143,854,m.actions.length?99:226,z,ink,{wrap:true});
    }
    if(m.actions.length)table('Tasks',tasks(m),m.comment?264:170,m.comment?211:288);
    footer();
  }
  return pages;
}

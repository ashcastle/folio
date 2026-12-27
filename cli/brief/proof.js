// Print from a validated, native Folio report. Text and chart geometry stay
// vector-based, with the application's bundled Korean typeface. No file URLs.
import {check,chunks,comparison,number,themeOf,unitText,sourceText} from './model.js';
import {esc} from './opc.js';
import {deckPages,fit,ink,muted,paper,results,rule,tableCell,tasks,units,wordPages,wordSize,wrap} from './layout.js';

const rect=(x,y,w,h,color)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="#'+color+'"/>';
const stroke=(x,y,x2,y2,color,width)=>'<path d="M'+x+' '+y+'L'+x2+' '+y2+'" fill="none" stroke="#'+color+'" stroke-width="'+width+'"/>';
function text(s,x,y,w,h,size,color,align='left',bold=false){
  const anchor={left:'start',center:'middle',right:'end'}[align];
  const left=align==='left'?x:align==='right'?x+w:x+w/2;
  return '<text x="'+left+'" y="'+(y+h/2+size*.35)+'" xml:space="preserve" text-anchor="'+anchor+'" font-size="'+size+'" fill="#'+color+'"'+
    (bold?' stroke="#'+color+'" stroke-width="'+Math.max(.22,size*.026)+'"':'')+'>'+esc(s)+'</text>';
}
function lines(s,x,y,w,h,size,color,align,bold){
  const parts=Array.isArray(s)?s:wrap(s,size,w),line=size*1.45;
  return parts.map((v,i)=>text(v,x,y+(h-parts.length*line)/2+i*line,w,line,fit(v,size,w,Math.min(7.5,size)),color,align,bold)).join('');
}
function categoryLabel(s,area,fs){
  // Word boundaries work for most names. Unbroken Korean labels can use
  // three lines. Do not fall back to a long line over adjacent categories.
  const size=fit(s,fs,area,fs*.78);
  const parts=wrap(s,size,area);
  if(parts.length<=2)return {size,parts};
  const letters=Array.from(s),n=Math.ceil(letters.length/3);
  const short=[];
  while(letters.length)short.push(letters.splice(0,n).join('').trim());
  return {size:Math.min(fs,...short.map(v=>fit(v,fs,area,5))),parts:short};
}
function table(m,t,deck,inputs=false){
  let svg='';
  const margin=deck?10:7;
  for(const [i,row] of t.rows.entries()){
    let x=t.x;
    const y=t.y+i*t.rowH;
    for(const [j,s] of row.entries()){
      const style=tableCell(m,t,i,j),width=t.w*t.widths[j],area=width-margin*2;
      const input=inputs&&t.role==='Results'&&i>0&&(!t.total||i<t.rows.length-1)&&(j===1||j===2);
      svg+=rect(x,y,width,t.rowH,style.fill)+text(s,x+margin,y,area,t.rowH,fit(s,t.size,area,5),input?'144BA2':style.color,style.align,style.bold);
      x+=width;
    }
    if(i)svg+=stroke(t.x,y+t.rowH,t.x+t.w,y+t.rowH,rule,.5);
  }
  return svg;
}
function axes(rows){
  const all=rows.flatMap(r=>[r.target,r.actual]);
  const min=Math.min(...all,0),max=Math.max(...all,0);
  const raw=(max-min||1)/4,power=10**Math.floor(Math.log10(raw));
  const step=Math.max(.01,[1,2,2.5,5,10].find(n=>n*power>=raw)*power);
  const low=Math.floor(min/step),high=Math.ceil(max/step)||(!low?1:0);
  return {min:low*step,max:high*step,ticks:Array.from({length:high-low+1},(_,i)=>Number(((low+i)*step).toFixed(4)))};
}
function chart(m,t,deck){
  const {accent,compare}=themeOf(m),{rows,x,y,w,h}=t;
  const colors=[compare,accent],horizontal=m.chart==='bar',line=m.chart==='line';
  const axis=axes(rows),fs=deck?14:9.5;
  const digits=axis.ticks.some(n=>Math.round(n*100)%10!==0)?2:axis.ticks.some(n=>n%1!==0)?1:0;
  const label=val=>number(val,digits);
  const gutter=horizontal?Math.min(w*.29,Math.max(45,...rows.map(r=>units(r.label)*fs+14))):
    Math.max(...axis.ticks.map(k=>units(label(k))*fs+16));
  const right=x+w-(horizontal?Math.max(25,gutter*.45,units(label(axis.max))*fs/2+6):8);
  const left=x+gutter,top=y+fs;
  const labels=horizontal?[]:rows.map(r=>categoryLabel(r.label,(right-left)/rows.length-4,fs));
  const labelH=Math.max(fs*2.1,...labels.map(v=>v.parts.length*v.size*1.45));
  const bottom=y+h-fs*2.9-labelH;
  const scale=v=>(v-axis.min)/(axis.max-axis.min);
  const pos=v=>horizontal?left+(right-left)*scale(v):bottom-(bottom-top)*scale(v);
  const stride=(horizontal?bottom-top:right-left)/rows.length;
  const track=i=>(horizontal?top:left)+stride*(i+.5);
  let svg='';
  for(const k of axis.ticks){
    const n=pos(k),color=k?rule:'8CA0AB';
    if(horizontal){
      const area=(right-left)/(axis.ticks.length-1)-5;
      svg+=stroke(n,top,n,bottom,color,.8)+text(label(k),n-area/2,bottom+3,area,fs*1.7,fit(label(k),fs,area,5),muted,'center');
    }else svg+=stroke(left,n,right,n,color,.8)+text(label(k),x,n-fs,gutter-8,2*fs,fs,muted,'right');
  }
  for(const [i,r] of rows.entries()){
    const center=track(i);
    if(horizontal)svg+=text(r.label,x,center-stride/2,gutter-9,stride,fit(r.label,fs,gutter-9,5),ink,'right');
    else{
      const {parts,size}=labels[i];
      svg+=lines(parts,center-stride/2+2,bottom+4,stride-4,labelH,size,ink,'center');
    }
  }
  for(const [j,k] of ['target','actual'].entries()){
    const color=colors[j],thick=stride*.31;
    for(const [i,r] of rows.entries()){
      const center=track(i),value=pos(r[k]),offset=center+(j-1)*thick;
      const origin=Math.min(value,pos(0)),length=Math.abs(value-pos(0));
      if(line){
        if(i)svg+=stroke(track(i-1),pos(rows[i-1][k]),center,value,color,fs*.2);
        svg+='<circle cx="'+center+'" cy="'+value+'" r="'+(fs*.24)+'" fill="#'+color+'"/>';
      }else if(length)svg+=horizontal?rect(origin,offset,length,thick,color):rect(offset,origin,thick,length,color);
    }
  }
  const group=fs*(Math.max(units(m.labels[1]),units(m.labels[2]))+3);
  for(let j=0;j<2;j++){
    const x0=x+w/2+(j-1)*group,mid=y+h-fs*1.1;
    svg+=rect(x0,mid-fs*.36,fs*.8,fs*.8,colors[j])+text(m.labels[j+1],x0+fs*1.25,mid-fs,group-fs*1.25,fs*2,fs,ink);
  }
  return svg;
}
function paperPage(w,h,svg){
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+(w*4/3)+'" height="'+(h*4/3)+'" viewBox="0 0 '+w+' '+h+'"><g font-family="Folio Sans">'+svg+'</g></svg>';
}
function worksheet(m,page,batch){
  const rows=batch[page],last=page===batch.length-1;
  const {w,h}=wordSize,x=29,width=w-2*x;
  const {base,accent}=themeOf(m);
  let svg=rect(0,0,w,h,paper)+rect(x,27,width,40,base);
  svg+=text(m.title,x+11,27,width-22,40,fit(m.title,19,width-22),paper,'left',true);
  svg+=rect(x,67,width,25,'F3F7FA')+text(m.period,x+11,67,width*.64,25,fit(m.period,11,width*.64),base,'left',true);
  svg+=text(unitText(m),x+width*.65,67,width*.35-11,25,10,base,'right');
  let y=106;
  if(m.comment&&page===0){
    const block=wrap(m.comment,11,width-22),height=block.length*16;
    svg+=lines(block,x+11,y,width-22,height,11,ink);
    y+=height+12;
  }
  const grid=results(m,rows,last),rowH=rows.length>6?22:25;
  svg+=table(m,{...grid,x,y,w:width,rowH,size:10.5},false,true);
  y+=rowH*grid.rows.length+12;
  const label=comparison(m)+'  ('+m.unit+')';
  svg+=text(label,x+5,y,width-10,24,12,accent,'left',true);
  y+=28;
  const tasksH=last&&m.actions.length?(m.actions.length+1)*23+10:0;
  const height=Math.min(270,760-y-tasksH);
  svg+=chart(m,{x:x+4,y,w:width-8,h:height,rows},false);
  y+=height+10;
  if(tasksH){
    svg+=table(m,{...tasks(m),x,y,w:width,rowH:23,size:10});
    y+=tasksH;
  }
  svg+=text(sourceText(m),x,y+6,width-36,20,fit(sourceText(m),9,width-36),muted);
  if(batch.length>1)svg+=text((page+1)+' / '+batch.length,x,y+6,width,20,9,muted,'right');
  return paperPage(w,h,svg);
}
function word(m,page){
  const {w,h,x}=page,width=w-2*x;
  let y=page.y,svg=rect(0,0,w,h,paper);
  for(const item of page.items){
    y+=item.before;
    if(item.kind==='chart')svg+=chart(m,{...item,x,y,w:width,h:item.height},false);
    else if(item.kind==='table')svg+=table(m,{...item,x,y,w:width},false);
    else svg+=lines(item.lines,x,y,width,item.height,item.size,item.color,item.align,item.bold);
    y+=item.height+item.after;
  }
  check(y<=h-12,'보고서의 내용이 용지를 벗어납니다. 설명이나 후속 조치를 줄여 주세요.');
  return paperPage(w,h,svg);
}
function slide(m,page){
  let svg=rect(0,0,page.w,page.h,page.background);
  for(const t of page.items){
    if(t.kind==='chart')svg+=chart(m,t,true);
    else if(t.kind==='table')svg+=table(m,t,true);
    else svg+=lines(t.lines,t.x,t.y,t.w,t.h,t.size,t.color,t.align,t.bold);
  }
  return paperPage(page.w,page.h,svg);
}
export function printReport(m,ext,page){
  check(m&&['docx','pptx','xlsx'].includes(ext),'officer_brief로 만든 보고서만 이 방식으로 인쇄할 수 있습니다.');
  const items=ext==='pptx'?deckPages(m):ext==='docx'?wordPages(m):chunks(m);
  const pages=items.length;
  check(page===undefined||page<=pages,'보고서 쪽 번호가 범위를 벗어납니다.');
  const svg=i=>ext==='pptx'?slide(m,items[i]):ext==='docx'?word(m,items[i]):worksheet(m,i,items);
  return {bytes:_pagePDF(i=>svg(page===undefined?i:page-1),page===undefined?pages:1),pages,renderer:'officer-brief'};
}

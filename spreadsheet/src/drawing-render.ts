import { cartesianAxes, chartValues, isRound, numberValue, palette, sliceColor, validColor, type Chart, type ChartValues, type Series, type V } from './drawing-data';
import { clamp, escapeMarkup as esc, pictureSource, type Picture, type Sources } from './drawing-model';

const ink='#26374c',axis='#526070',grid='#dce3eb';
const fmt=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:3});
const px=(n:number)=>Math.round(n*100)/100;
const numberText=(n:number)=>Math.abs(n)>=1e9||n!==0&&Math.abs(n)<0.001?n.toExponential(2):fmt.format(n);
function width(s:string,size:number){
  return Array.from(s).reduce((total,c)=>total+size*(c.charCodeAt(0)>255?1:/[. ,il]/.test(c)?.33:.58),0);
}
function text(x:number,y:number,input:unknown,limit:number,align='middle',size=11,color=axis,weight=400){
  if(limit<6)return '';
  const full=String(input??'').slice(0,500).replace(/\s+/g,' ');
  let label=full;
  if(width(full,size)>limit){
    label='';let left=limit-size;
    for(const ch of full){left-=width(ch,size);if(left<0)break;label+=ch;}
    label+='…';
  }
  return '<text x="'+px(x)+'" y="'+px(y)+'" font-size="'+size+'" fill="'+color+'" font-weight="'+weight+'" text-anchor="'+align+'">'+esc(label)+'</text>';
}
const line=(x:number,y:number,u:number,v:number,color=grid)=>'<path d="M'+px(x)+' '+px(y)+'L'+px(u)+' '+px(v)+'" stroke="'+color+'" stroke-width="1" fill="none"/>';
const title=(s:string)=>'<title>'+esc(s.slice(0,300))+'</title>';
const seriesColor=(s:Series,i:number)=>validColor(s.color)??palette[i%palette.length];
const pointColor=(s:Series,i:number,k:number,round?:Chart)=>round?sliceColor(round,s,i):validColor(s.points?.[i])??seriesColor(s,k);
const pct=(s:Series)=>!!s.values.pattern?.replace(/"[^"]*"|\\./g,'').includes('%');
const dataLabel=(s:Series,n:number)=>pct(s)?numberText(n*100)+'%':numberText(n);
const tip=(s:ChartValues['series'][number],i:number,n:number)=>title([s.label,s.categories[i],dataLabel(s.style,n)].filter(Boolean).join(' · '));
type Frame={x:number;y:number;w:number;h:number};

// Render labels last so that a later series cannot paint over the text.
// Prefer the outside of each mark, then the other side. In a crowded chart
// leave a value off rather than placing it on another label or an axis.
function annotations(frame:Frame){
  const taken:Frame[]=[], marks:Frame[]=[];
  const hits=(a:Frame,b:Frame)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
  const requests:{x:number;y:number;value:string;direction:number;horizontal:boolean}[]=[];
  return {
    add(x:number,y:number,value:string,direction=1,horizontal=false){
      if(requests.length>=500)return;
      marks.push({x:x-3,y:y-3,w:6,h:6});
      requests.push({x,y,value,direction,horizontal});
    },
    draw(){
      let output='';
      for(const {x,y,value,direction,horizontal} of requests){
        const w=width(value,10)+5,h=13;
        const dy=direction*11,dx=direction*(w/2+5);
        const vertical=[[0,-dy],[0,dy]],sides=[[dx,0],[-dx,0]];
        for(const [ox,oy] of horizontal?[...sides,...vertical]:[...vertical,...sides]){
          const box={x:x+ox-w/2,y:y+oy-h/2,w,h};
          if(box.x<frame.x||box.y<frame.y||box.x+box.w>frame.x+frame.w||box.y+box.h>frame.y+frame.h)continue;
          if(taken.some(a=>hits(a,box))||marks.some(a=>hits(a,box)))continue;
          taken.push(box);
          output+=text(x+ox,y+oy+3.5,value,w,'middle',10,ink,500);
          break;
        }
      }
      return output?'<g stroke="#fff" stroke-width="2.4" stroke-linejoin="round" style="paint-order:stroke fill">'+output+'</g>':'';
    },
  };
}

function legend(frame:Frame,chart:Chart,values:ChartValues) {
  if(chart.legend==='none')return '';
  const first=values.series[0],ring=isRound(chart.kind);
  const entries=ring&&first?first.categories.map((item,i)=>({name:String(item??''),color:pointColor(first.style,first.indices[i],0,chart)})):
    values.series.map((s,i)=>({name:s.label||'계열 '+(i+1),color:seriesColor(s.style,i)}));
  if(entries.length===0)return '';
  let result='';
  const vertical=chart.legend==='r'||chart.legend==='l';
  const max=Math.max(...entries.slice(0,80).map(e=>width(e.name,11)))+24;
  const span=vertical?Math.min(max,frame.w*.31):Math.min(max,frame.w);
  const cols=vertical?1:Math.max(1,Math.floor(frame.w/span));
  const rows=Math.min(Math.ceil(entries.length/cols),vertical?Math.max(1,Math.floor(frame.h/19)):frame.h>195?2:1);
  const n=Math.min(entries.length,cols*rows),box=rows*18+6;
  const startX=vertical?frame.x+(chart.legend==='r'?frame.w-span:0):frame.x+(frame.w-span*Math.min(n,cols))/2;
  const startY=frame.y+(vertical?(frame.h-box)/2:chart.legend==='b'?frame.h-box:0);
  if(vertical){frame.w-=span+4;if(chart.legend==='l')frame.x+=span+4;}
  else {frame.h-=box;if(chart.legend==='t')frame.y+=box;}
  for(let i=0;i<n;i++){
    const e=entries[i],x=startX+(i%cols)*span,y=startY+18*Math.floor(i/cols)+4;
    result+='<rect x="'+px(x)+'" y="'+px(y)+'" width="10" height="10" fill="'+e.color+'"/>'+
      text(x+15,y+9,i===n-1&&entries.length>n?'+'+(entries.length-n+1):e.name,span-18,'start');
  }
  return result;
}
const polar=(cx:number,cy:number,r:number,angle:number)=>[px(cx+r*Math.sin(angle)),px(cy-r*Math.cos(angle))];
function rings(frame:Frame,chart:Chart,values:ChartValues){
  const cx=frame.x+frame.w/2,cy=frame.y+frame.h/2,radius=Math.min(frame.w,frame.h)*.47;
  const series=values.series.slice(0,chart.kind==='pie'?1:16);
  const size=radius*(chart.kind==='pie'?1:.45)/series.length;
  let result='';
  series.forEach((s,k)=>{
    const total=s.values.reduce<number>((sum,n)=>sum+Math.abs(n??0),0);
    if(!total)return;
    const r=radius-size*(series.length-1-k),inner=Math.max(0,r-size);
    let a=0;
    s.values.forEach((n,i)=>{
      if(!n)return;
      const b=a+Math.abs(n)/total*2*Math.PI;
      const flag=b-a>Math.PI?'1':'0',color=pointColor(s.style,s.indices[i],k,chart);
      const arc='M'+polar(cx,cy,r,a)+'A'+r+','+r+' 0 '+flag+',1 '+polar(cx,cy,r,b)+
        (inner?'L'+polar(cx,cy,inner,b)+'A'+inner+','+inner+' 0 '+flag+',0 '+polar(cx,cy,inner,a):'L'+cx+','+cy)+'Z';
      if(Math.abs(n)===total){
        // An SVG arc with identical endpoints is empty, even for a full turn.
        result+='<circle cx="'+cx+'" cy="'+cy+'" r="'+(r+inner)/2+'" stroke="'+color+'" stroke-width="'+size+'" fill="none">'+tip(s,i,n)+'</circle>';
      }else result+='<path d="'+arc+'" fill="'+color+'" stroke="white" stroke-width=".8">'+tip(s,i,n)+'</path>';
      if(chart.labels&&size>15&&b-a>.32){
        const [x,y]=polar(cx,cy,inner+size*.63,(a+b)/2);
        result+=text(x,y+4,dataLabel(s.style,n),Math.min(84,r*(b-a)*.7),'middle',11,'#fff',600);
      }
      a=b;
    });
  });
  return result;
}
function radar(frame:Frame,values:ChartValues,showLabels:boolean){
  const n=Math.min(200,Math.max(...values.series.map(s=>s.values.length)));
  if(!n)return '';
  const cx=frame.x+frame.w/2,cy=frame.y+frame.h/2,r=Math.min(frame.w,frame.h)*.39;
  const max=Math.max(0,...values.series.map(s=>Math.max(...s.values.map(v=>v??0))));
  const min=Math.min(0,...values.series.map(s=>Math.min(...s.values.map(v=>v??0))));
  const notes=annotations(frame);
  const angles=Array.from({length:n},(_,i)=>i*2*Math.PI/n);
  const path=(ratios:number[])=>'M'+angles.map((a,i)=>polar(cx,cy,r*ratios[i],a)).join('L')+'Z';
  let result='';
  for(let i=1;i<=4;i++)result+='<path d="'+path(angles.map(()=>i/4))+'" stroke="'+grid+'" fill="none"/>';
  angles.forEach((a,i)=>{
    const [x,y]=polar(cx,cy,r,a),label=polar(cx,cy,r+12,a);
    result+=line(cx,cy,x,y);
    if(i%Math.ceil(n/12)===0)result+=text(label[0],label[1]+3,values.series[0].categories[i],58);
  });
  values.series.forEach((s,i)=>{
    const ratios=angles.map((_,j)=>((s.values[j]??0)-min)/(max-min||1));
    result+='<path d="'+path(ratios)+'" stroke="'+seriesColor(s.style,i)+'" fill="none" stroke-width="2"/>';
    if(n<=40)angles.forEach((a,j)=>{
      const v=s.values[j];if(v==null)return;
      const [x,y]=polar(cx,cy,r*ratios[j],a);
      result+='<circle cx="'+x+'" cy="'+y+'" r="2.6" fill="'+seriesColor(s.style,i)+'">'+tip(s,j,v)+'</circle>';
      if(showLabels)notes.add(x,y,dataLabel(s.style,v),Math.cos(a)>0?-1:1);
    });
  });
  return result+notes.draw();
}
function scale(lo:number,hi:number,steps:number){
  if(hi<=lo)hi=lo+1;
  const interval=(hi-lo)/steps;
  const power=Math.pow(10,Math.floor(Math.log10(interval)));
  const step=([1,2,2.5,5,10].find(v=>v*power>=interval)??10)*power;
  const min=Math.floor(lo/step+1e-10)*step,max=Math.ceil(hi/step-1e-10)*step;
  const ticks=Array.from({length:clamp(Math.round((max-min)/step)+1,2,12)},(_,i)=>Number((min+step*i).toPrecision(10)));
  return {ticks,f:(v:number)=>(v-min)/(max-min||1)};
}

function cartesian(frame:Frame,chart:Chart,values:ChartValues){
  const horizontal=chart.kind==='bar',scatter=chart.kind==='scatter';
  const {series}=values,n=Math.max(...series.map(s=>s.values.length));
  if(!(n>0))return '';
  const maxPoints=Math.max(60,Math.min(1800,Math.floor(4500/series.length)));
  const stride=Math.max(1,Math.ceil(n/maxPoints)),indices:number[]=[];
  for(let i=0;i<n;i+=stride)indices.push(i);
  if(indices.at(-1)!==n-1)indices.push(n-1);
  const percent=chart.group==='percentStacked',stack=!!chart.group;
  const normalized=(i:number,k:number)=>{
    const v=series[k].values[i]??0;
    const total=percent?series.reduce((sum,s)=>sum+Math.abs(s.values[i]??0),0):1;
    return v/(total||1);
  };
  let lo=0,hi=0,minX=Infinity,maxX=-Infinity;
  for(let i=0;i<n;i++){
    let pos=0,neg=0;
    series.forEach((s,k)=>{
      const v=normalized(i,k);
      if(v>0)pos=stack?pos+v:Math.max(pos,v);else neg=stack?neg+v:Math.min(neg,v);
      if(scatter){
        const x=numberValue(s.categories[i]??null)??i+1;
        minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      }
    });
    lo=Math.min(lo,neg);hi=Math.max(hi,pos);
  }
  const ticks=scale(lo,hi,clamp(Math.floor((horizontal?frame.w/82:frame.h/40)),2,7));
  const xScale=scatter?scale(minX,maxX,clamp(Math.floor(frame.w/70),2,7)):undefined;
  const usePercent=percent||series.every(s=>pct(s.style));
  const numberLabel=(n:number)=>usePercent?numberText(n*100)+'%':numberText(n);
  const cats=series.reduce((a,s)=>s.categories.length>a.length?s.categories:a,[] as V[]);
  const left=horizontal?clamp(Math.max(...cats.slice(0,60).map(v=>width(String(v),11)))+10,21,frame.w*.34):
    Math.min(frame.w*.32,Math.max(...ticks.ticks.map(v=>width(numberLabel(v),11)))+10);
  const margin=horizontal?26:scatter?26:10;
  const x=frame.x+left,y=frame.y+(chart.labels?15:6),w=Math.max(20,frame.w-left-margin),h=Math.max(22,frame.h-(chart.labels?38:29));
  const slot=(horizontal?h:w)/n;
  const vx=(v:number)=>x+w*ticks.f(v),vy=(v:number)=>y+h*(1-ticks.f(v));
  let result='';
  const labels=annotations({x,y:frame.y-3,w:w+margin-2,h:y+h-frame.y+6});
  for(const v of ticks.ticks){
    if(horizontal)result+=line(vx(v),y,vx(v),y+h,v===0?'#97a4b3':grid)+text(vx(v),y+h+16,numberLabel(v),w/ticks.ticks.length);
    else result+=line(x,vy(v),x+w,vy(v),v===0?'#97a4b3':grid)+text(x-6,vy(v)+4,numberLabel(v),left-8,'end');
  }
  if(xScale){
    for(const v of xScale.ticks)result+=text(x+xScale.f(v)*w,y+h+16,numberText(v),w/xScale.ticks.length);
  }else{
    const every=Math.max(1,Math.ceil((horizontal?17:44)/slot));
    for(let i=0;i<n;i+=every){
      const offset=slot*(i+.5),label=cats[i]??i+1;
      result+=horizontal?text(x-7,y+offset+4,label,left-8,'end'):text(x+offset,y+h+16,label,Math.min(slot*every-3,offset*2+8,(w-offset)*2+8));
    }
  }
  const bars=series.filter(s=>['column','bar'].includes(s.style.kind??chart.kind)).length;
  const positive=new Array(n).fill(0),negative=new Array(n).fill(0);
  let barIndex=0;
  series.forEach((s,k)=>{
    const kind=s.style.kind??chart.kind,bar=kind==='column'||kind==='bar',color=seriesColor(s.style,k);
    const span=Math.min(100,slot*.73)/(stack?1:bars||1);
    let curve='',points='',draw='',bottom:string[]=[];
    const flush=()=>{
      if(!curve)return;
      if(kind==='area')draw+='<path d="'+curve+'L'+bottom.reverse().join('L')+'Z" fill="'+color+'" fill-opacity=".55"/>';
      if(kind!=='scatter')draw+='<path d="'+curve+'" fill="none" stroke="'+color+'" stroke-width="2.2" stroke-linejoin="round"/>';
      curve='';bottom=[];
    };
    indices.forEach(i=>{
      const raw=s.values[i];
      if(raw==null){flush();return;}
      const v=normalized(i,k),band=v<0?negative:positive;
      const base=stack?band[i]:0,total=base+v;band[i]=total;
      const pos=(i+.5)*slot,point=pointColor(s.style,s.indices[i],k);
      let cx=x+pos,cy=vy(total);
      if(bar){
        const start=pos-span*(stack?.5:bars/2-barIndex);
        const side=Math.max(.6,span-1),bx=horizontal?vx(Math.min(base,total)):x+start,by=horizontal?y+start:vy(Math.max(base,total));
        const bw=horizontal?Math.abs(vx(total)-vx(base)):side,bh=horizontal?side:Math.abs(vy(total)-vy(base));
        draw+='<rect x="'+px(bx)+'" y="'+px(by)+'" width="'+px(bw)+'" height="'+px(bh)+'" fill="'+point+'">'+tip(s,i,raw)+'</rect>';
        if(horizontal){cx=vx(total);cy=by+bh/2;}else cx=bx+bw/2;
      }else{
        if(xScale)cx=x+xScale.f(numberValue(s.categories[i]??null)??i+1)*w;
        curve+=(curve?'L':'M')+px(cx)+','+px(cy);
        bottom.push(px(cx)+','+px(vy(base)));
        if(scatter||slot>=6)points+='<circle cx="'+px(cx)+'" cy="'+px(cy)+'" r="'+(slot<10?2:3.2)+'" fill="'+point+'" stroke="white" stroke-width=".8">'+tip(s,i,raw)+'</circle>';
      }
      if(chart.labels&&slot>(horizontal?14:24))labels.add(cx,cy,dataLabel(s.style,raw),v<0?-1:1,horizontal);
    });
    flush();
    result+=draw+points;
    if(bar)barIndex++;
  });
  return result+labels.draw();
}

export function chartSvg(chart:Chart,book:Sources,width:number,height:number,printing=false){
  const values=chartValues(chart,book,printing);
  const w=clamp(width,215,1600),h=clamp(height,138,1000);
  const frame={x:11,y:10,w:w-22,h:h-19};
  let content='';
  if(values.title){
    const size=h<190?13:16;
    content+=text(w/2,frame.y+size,values.title,frame.w,'middle',size,ink,600);
    frame.h-=size+12;frame.y+=size+12;
  }
  if(values.series.some(s=>s.values.some(v=>v!==null))){
    content+=legend(frame,chart,values);
    if(cartesianAxes(chart.kind)){
      if(chart.xTitle){
        content+=text(frame.x+frame.w/2,frame.y+frame.h-2,chart.xTitle,frame.w,'middle',11,ink,600);
        frame.h-=17;
      }
      if(chart.yTitle){
        content+='<g transform="translate('+px(frame.x+10)+' '+px(frame.y+frame.h/2)+') rotate(-90)">'+text(0,0,chart.yTitle,frame.h,'middle',11,ink,600)+'</g>';
        frame.x+=17;frame.w-=17;
      }
    }
    content+=isRound(chart.kind)?rings(frame,chart,values):chart.kind==='radar'?radar(frame,values,chart.labels):cartesian(frame,chart,values);
  }else content+=text(w/2,h/2+8,'표시할 데이터가 없습니다',frame.w);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'" width="100%" height="100%" preserveAspectRatio="none" style="display:block;font-family:Arial,Apple SD Gothic Neo,sans-serif">'+
    '<rect x=".5" y=".5" width="'+(w-1)+'" height="'+(h-1)+'" fill="white" stroke="#c0cad5"/>'+content+'</svg>';
}
export function pictureHtml(picture:Picture,description:string){
  const src=pictureSource(picture.src);
  if(!src)return '<span style="display:grid;place-content:center;width:100%;height:100%;background:white;color:#555">그림</span>';
  const [l,t,r,b]=picture.crop.map(v=>clamp(v,-1000,99.99));
  const w=100/Math.max(.01,100-l-r),h=100/Math.max(.01,100-t-b);
  const transform='rotate('+clamp(picture.angle,-3600,3600)+'deg) scale('+(picture.flipH?-1:1)+','+(picture.flipV?-1:1)+')';
  return '<div style="position:relative;overflow:hidden;width:100%;height:100%;transform:'+transform+';opacity:'+clamp(picture.opacity/100,0,1)+'">'+
    '<img draggable="false" alt="'+esc(description)+'" src="'+src+'" style="display:block;position:absolute;max-width:none;max-height:none;left:'+(-l*w)+'%;top:'+(-t*h)+'%;width:'+(100*w)+'%;height:'+(100*h)+'%"></div>';
}

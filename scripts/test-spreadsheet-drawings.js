import JSZip from 'jszip';

// Run only inside the disposable WKWebView. Platform clicks go to that
// window, and interrupted pointer sequences are reproducible DOM events.
export async function checkSpreadsheetDrawings({bridge,api,wait}){
  const $=s=>document.querySelector(s),all=s=>Array.from(document.querySelectorAll(s));
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const until=async(predicate,label)=>{
    for(let i=0;i<60;i++){if(predicate())return;await wait(35);}
    throw Error(label);
  };
  const native=(action,p)=>window.webkit.messageHandlers.headerClick.postMessage({action,...p});
  const center=el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return {clientX:x+width/2,clientY:y+height/2};
  };
  const key=(key,options={})=>(document.activeElement??document).dispatchEvent(
    new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,...options}));
  const pointer=(el,type,where,buttons=0,options={})=>el.dispatchEvent(new PointerEvent(type,{
    bubbles:true,cancelable:true,pointerType:'mouse',isPrimary:true,pointerId:20,
    button:type==='pointermove'?-1:0,buttons,...where,...options}));
  function drag(el,dx,dy,mode='normal'){
    const start=center(el),end={clientX:start.clientX+dx,clientY:start.clientY+dy};
    pointer(el,'pointerdown',start,1);
    pointer(el,'pointermove',end,1);
    if(mode==='escape')key('Escape');
    if(mode==='blur')window.dispatchEvent(new Event('blur'));
    if(mode==='lost')pointer(el,'pointermove',end);
    if(mode==='cancel')pointer(el,'pointercancel',end);
    if(mode==='other')pointer(el,'pointermove',end,1,{pointerId:42});
    pointer(el,'pointerup',mode==='return'?start:end);
  }
  const chart=()=>$('.od-object[data-kind="chart"]'),pic=()=>$('.od-object[data-kind="picture"]');
  const field=name=>$('.od-dialog [name="'+name+'"]');
  const action=name=>$('.od-tools [data-object-action="'+name+'"]').click();
  function set(name,value){
    const el=field(name);check(el,'missing control '+name);
    if(el.type==='checkbox')el.checked=Boolean(value);
    else el.value=String(value);
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const apply=async()=>{
    $('.od-dialog .od-primary').click();await wait(100);
    check(!$('.od-dialog'),'dialog failed '+$('.od-dialog output')?.textContent);
  };
  const rect=element=>element.getBoundingClientRect();
  const near=(a,b,label)=>check(Math.abs(a-b)<1.1,label+' ('+a+' vs '+b+')');
  const book=()=>api.getActiveWorkbook(),grid=()=>book().getActiveSheet();
  const items=()=>book().getCustomMetadata()?.officer?.drawings?.filter(i=>!i.deleted)??[];
  const select=address=>grid().setActiveRange(grid().getRange(address));
  const errors=[];
  bridge.subscribe((type,payload)=>{if(type==='error')errors.push(String(payload));});
  await bridge.newDocument();await wait(160);
  // Blank selection: offer a source picker, without making a phantom chart.
  await bridge.command('sheet-chart');
  check($('.od-dialog output')?.textContent,'empty selection feedback');
  $('.od-dialog [data-dialog-action=cancel]').click();await wait(60);
  check(!bridge.context().dirty&&items().length===0,'cancel dirtied file');
  grid().getRange('A1:C5').setValues([['월','온라인','매장'],['1월',100,210],['2월',200,270],['3월',320,310],['4월',590,450]]);
  await wait(130);
  select('A1:B5');
  $('[data-command=sheet-chart]').click();
  await until(()=>field('range'),'open chart');
  check(field('range').value==='A1:B5','selected range: '+field('range').value);
  set('title','매출 <상반기> & 비교');
  $('.od-dialog [data-dialog-action=range]').click();
  await wait(80);select('A1:C5');await wait(90);
  action('confirmRange');await wait(60);
  check(field('range').value==='A1:C5'&&field('title').value.includes('비교'),'source pick');
  set('type','line');set('legend','b');set('color0','#b12356');set('labels',true);
  await apply();
  check(chart()?.textContent.includes('온라인')&&chart().textContent.includes('매장'),'two series');
  action('done');select('B17');
  // Exercise the real file input and decoder but never open a system picker.
  async function insertFile(replace,color){
    const canvas=document.createElement('canvas');canvas.width=122;canvas.height=86;
    const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,122,86);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve));
    const transfer=new DataTransfer();
    transfer.items.add(new File([blob],'업무 그림.png',{type:'image/png'}));
    let input;
    const intercept=e=>{
      if(e.target.matches('input[type=file]')){input=e.target;e.preventDefault();}
    };
    document.addEventListener('click',intercept,true);
    try{
      if(replace)action('replace');else await bridge.command('sheet-picture');
    }finally{document.removeEventListener('click',intercept,true);}
    check(input,'open image picker');
    const before=bridge.context().revision;
    input.files=transfer.files;input.dispatchEvent(new Event('change'));
    await until(()=>pic()&&bridge.context().revision>before,'image import '+errors.join(','));
    await wait(100);
  }
  await insertFile(false,'#3077d9');
  const before=pic().querySelector('img').src;
  await insertFile(true,'#237b5e');
  check(pic().querySelector('img').src!==before,'replace shared asset');
  action('done');await wait(90);
  const original=rect(pic()),revision=bridge.context().revision;
  await native('left',center(pic()));await wait(90);
  check(pic().classList.contains('od-selected'),'platform click');
  await native('hover',{clientX:750,clientY:550});
  for(const mode of ['escape','blur','lost','cancel','other','return'])drag(pic(),120,20,mode);
  drag(pic(),2,2);
  for(const action of ['right','control']){
    await native(action,center(pic()));await wait(100);
    check($('.od-context'),'native '+action);
    await native('hover',{clientX:730,clientY:500});key('Escape');await wait(70);
    check(!$('.od-context'),'menu escape');
  }
  near(rect(pic()).x,original.x,'phantom drag');
  check(bridge.context().revision===revision,'aborted pointer dirtied file');
  drag(pic(),88,47);await wait(90);
  near(rect(pic()).x,original.x+88,'picture move');
  await bridge.command('undo');await wait(90);near(rect(pic()).x,original.x,'undo move');
  await bridge.command('redo');await wait(90);near(rect(pic()).x,original.x+88,'redo move');
  drag(pic().querySelector('[data-edge=se]'),61,12);await wait(90);
  near(rect(pic()).height,129,'aspect ratio');
  action('edit');set('angle',25);set('opacity',66);set('crop0',9);set('flipH',true);
  await apply();
  const savedImage=rect(pic());
  await native('left',center(chart()));await wait(80);
  const initial=rect(chart());
  drag(chart(),90,43);await wait(80);
  drag(chart().querySelector('[data-edge=e]'),66,2);await wait(110);
  near(rect(chart()).width,initial.width+66,'chart width');
  near(rect(chart()).x,initial.x+90,'chart move');
  action('edit');set('title','온라인과 매장');set('legend','r');await apply();
  action('done');grid().getRange('B2').setValue(3550);await wait(180);
  check(chart().textContent.includes('3,550'),'linked update');
  select('A3');await bridge.command('row-before');await wait(140);
  near(rect(pic()).y,savedImage.y+20,'insert row near anchor');
  await bridge.command('undo');await wait(120);near(rect(pic()).y,savedImage.y,'undo row');
  await bridge.command('redo');await wait(120);
  const beforeZoom=rect(chart());
  await bridge.setZoom(1.25);await wait(130);
  near(rect(chart()).width,beforeZoom.width*1.25,'zoom');
  await bridge.setZoom(1);await wait(140);
  const html=await bridge.printHtml({scope:'active'});
  const print=new DOMParser().parseFromString(html,'text/html');
  check(print.querySelectorAll('.sheet-object').length===2&&print.querySelector('img')&&print.querySelector('svg')?.textContent.includes('온라인과 매장'),'print objects');
  select('A1');check(!(await bridge.printHtml({scope:'selection'})).includes('class="sheet-object"'),'selection print');
  const saved=await bridge.export();
  const zip=await JSZip.loadAsync(saved.bytes),raw=await zip.file('xl/charts/chart1.xml').async('string');
  check(raw.includes('$B$2:$B$6')&&raw.includes('3550')&&raw.includes('b12356')&&raw.includes('lineChart'),'native chart XML');
  check(bridge.notifySaved(saved.revision),'notify saved');
  await bridge.load(saved.bytes,'검사.xlsx');await wait(190);
  check(!bridge.context().dirty&&items().length===2,'reopen');
  const image=items().find(i=>i.kind==='picture').picture;
  check(image.flipH&&image.angle===25&&image.opacity===66&&image.crop[0]===9,'image persistence');
  check(chart().textContent.includes('온라인과 매장')&&chart().textContent.includes('3,550'),'chart persistence');
  near(rect(pic()).y,savedImage.y+20,'reopen anchored picture');
  near(rect(chart()).width,beforeZoom.width,'reopened chart width');
  await native('left',center(chart()));await wait(80);
  key('d',{metaKey:true});await wait(80);
  check(items().length===3,'duplicate');
  action('edit');set('title','별도 복제');await apply();
  const twice=await bridge.export();
  await bridge.load(twice.bytes,'복제.xlsx');await wait(170);
  check(all('.od-object[data-kind=chart]').map(el=>el.textContent).some(s=>s.includes('별도 복제'))&&chart().textContent.includes('온라인과 매장'),'independent copies');
  await native('left',center(pic()));await wait(100);
  key('x',{metaKey:true});await wait(60);
  check(items().length===3&&pic().classList.contains('od-cut'),'cut before paste');
  action('done');select('H20');await bridge.command('paste');await wait(80);
  check(items().length===3&&items().find(i=>i.kind==='picture').anchor.from.col===7,'cut paste');
  action('remove');await wait(100);check(!pic(),'delete picture');
  await bridge.command('undo');await wait(100);check(pic(),'undo delete');
  check(!errors.length,'unexpected '+errors.join(','));
  return {engine:'macOS WKWebView',insert:true,platformClicks:true,interruptedDrags:true,editResize:true,rangeAndLinkedData:true,structureUndo:true,zoom:true,print:true,roundTrip:true,duplicateCutDelete:true};
}

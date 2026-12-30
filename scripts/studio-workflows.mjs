// Executed by the native WebKit test runner in a fresh, nonpersistent window.
// All calls cross the same public screen and file actions used in Folio.
export async function studioWorkflows(options,checkPresets,checkExports){
  const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
  const test=obj=>window.webkit.messageHandlers.studioTest.postMessage(obj);
  const log=(...a)=>test({log:a.join(' ')});
  if(options.trace){
    const trace=(...info)=>void log('trace',Math.round(performance.now()),...info,document.activeElement?.id||document.activeElement?.tagName,q('#studio-palette')?.open,state());
    window.addEventListener('message',e=>{if(e.source===q('#studio iframe')?.contentWindow&&Array.isArray(e.data?.studioEvent))trace('frame',...e.data.studioEvent);});
    window.addEventListener('keydown',e=>trace('key',e.code,e.keyCode,e.isComposing,e.repeat),true);
    for(const kind of ['close','focusin','cancel'])document.addEventListener(kind,e=>trace(kind,e.target.id),true);
  }
  const tick=(ms=50)=>new Promise(r=>setTimeout(r,ms));
  const state=()=>q('#studio-status')?.textContent;
  const error=()=>[q('#studio-progress.failed')?.innerText,q('#studio-status.warning')?.textContent,
    q('#studio-palette[open] .studio-error')?.innerText,q('#studio-delivery[open] .studio-error')?.innerText].filter(Boolean).join(' ');
  const check=(ok,n)=>{if(!ok)throw Error(n+' / '+(error()||state()));};
  const wait=async(fn,label,ms=28000)=>{
    const until=performance.now()+ms;
    while(!fn()){
      if(q('#studio-progress.failed')||performance.now()>until)throw Error(label+' / '+(error()||state()));
      await tick(32);
    }
  };
  const snap=async name=>{if(options.screens){await tick(240);await test({snapshot:name});}};
  let measure;
  const change=(node,v)=>{if(measure&&node?.value!==String(v))measure.field++;check(node,'field '+v);node.value=String(v);node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));};
  const click=async s=>{
    if(measure)measure.click++;
    let b=typeof s==='string'?q(s):s;
    if(b?.closest('#studio-bar')&&!b.getClientRects().length){
      const sameAction=q('[data-short="'+b.id.replace('studio-','')+'"]');
      if(sameAction?.getClientRects().length)b=sameAction;
      else await click('#studio-more');
    }
    check(b&&!b.disabled&&b.getClientRects().length,'click '+s);
    b.scrollIntoView({block:'nearest',inline:'nearest'});
    if(!options.native){b.click();return;}
    await tick(35);
    const rect=b.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    check(b.contains(document.elementFromPoint(x,y)),'obscured '+s+' by '+document.elementFromPoint(x,y)?.outerHTML.slice(0,80));
    await test({x,y});await tick(60);
  };
  // Run in a nonpersistent WKWebView. The second IndexedDB write is made
  // to fail once so the earlier successful version and first write can be
  // checked across an actual transaction abort, without a full user disk.
  async function verifyShelf(id){
    const shelf=()=>q('#studio-collection[open]');
    const versions=()=>all('.studio-shelf-item[data-kind=version] strong').map(n=>n.textContent);
    const dismiss=async()=>{await click('#studio-collection .dialog-title button');await wait(()=>!shelf(),'close shelf');};
    const open=async()=>{
      await click('#studio-shelf');
      await wait(()=>shelf()&&q('#studio-store-all')&&versions().length,'open shelf');
    };
    await open();
    const prior=versions(),title=q('#studio-filename').textContent;
    if(id==='pdf'){
      const put=IDBObjectStore.prototype.put;
      let writes=0;
      try{
        IDBObjectStore.prototype.put=function(...args){
          if(this.name==='content'&&++writes===2)throw new DOMException('공간 부족 검사','QuotaExceededError');
          return put.apply(this,args);
        };
        await click('#studio-store-all');
        await wait(()=>error()&&writes===2&&!q('#studio-store-all').disabled,'second write rejected');
      }finally{IDBObjectStore.prototype.put=put;}
      await dismiss();await open();
      check(JSON.stringify(versions())===JSON.stringify(prior),'failed checkpoint left a partial copy');
      await log('  storage abort retained',prior.length,'previous versions');
    }
    await click('#studio-store-all');
    await wait(()=>/문서 \d+개 보관 완료/.test(state())&&versions().length>prior.length||error(),'collect tabs');
    const n=Number(state()?.match(/문서 (\d+)개/)?.[1]);
    check(!error()&&n>=2&&versions().length===prior.length+n,'incorrect number of tabs '+n+' '+versions().join('|'));
    check(q('#studio-filename').textContent===title,'current tab changed during archive');
    if(id==='pdf')for(const name of ['원본.pdf','수정본.pdf','본문 변경 표시.pdf','추출 2-2.pdf'])check(versions().includes(name),'missing tab '+name+' / '+versions().join('|'));
    await log('  multi-document store OK',id,n);
    check(q('.studio-shelf-item[data-kind=version] small').textContent.includes('탭 1'),'tab order missing');
    await snap(id+'-tabs');await dismiss();
    const bundle=await exportTo('zip');
    const files=window.fflate.unzipSync(new Uint8Array(bundle.bytes)),entries=Object.entries(files);
    check(entries.length===n&&entries.every(([name,data],index)=>name===String(index+1).padStart(3,'0')+' '+versions()[index]&&
      (id==='pdf'?data[0]===37&&data[1]===80:data[0]===80&&data[1]===75)),'archive order or contents');
    check(q('#studio-filename').textContent===title,'ZIP changed the active tab');
    await log('  ZIP export OK',n,'tabs',Object.keys(files).join('|'));
    const tabs=all('#studio .studio-tabs [role=tab]'),selected=()=>all('#studio .studio-tabs [aria-selected=true]');
    const first=selected()[0],surface=q('#studio iframe:not([hidden])');
    check(tabs.length===n&&first&&surface&&selected().length===1,'one selected Folio tab per document');
    check(all('#studio .studio-navigation .menubar').length===1,'single application menubar');
    const strip=q('#studio .studio-tabs');
    if(strip.clientWidth>=250&&n===2){
      for(const tab of tabs){
        const r=tab.getBoundingClientRect(), bounds=strip.getBoundingClientRect();
        check(r.left>=bounds.left-1&&r.right<=bounds.right+1&&r.width>=80,'clipped tab '+tab.title);
        check(tab.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),'obscured tab '+tab.title);
      }
    }
    for(const tab of [...tabs.filter(t=>t!==first),first]){
      await click(tab);
      await wait(()=>tab.getAttribute('aria-selected')==='true'&&!q('#studio-save').disabled,'select '+tab.title);
      check(selected().length===1&&surface.isConnected&&!surface.hidden,'switch without destroying the workspace');
      check(q('#studio .studio-caption-text').textContent===tab.title,'active document caption');
      check(!/\\b(?:grid|word|deck|pdf)craft\\b/i.test(tab.title),'engine label exposed in title');
    }
    check(q('#studio-filename').textContent===title,'tab cycle changed active file');
    await log('  Folio tab cycle OK',n,'tabs');
  }
  async function enterField(node,value){
    if(!options.native||measure||!/[가-힣]/u.test(String(value))||!node?.matches('textarea,input[type=text]')){
      change(node,value);return;
    }
    await click(node);
    check(document.activeElement===node,'text field focus '+node.name);
    node.select();
    // Drive the native input service through a consonant, vowel, final
    // consonant and commit, even when the field has an existing selection.
    for(const part of String(value).split(/([가-힣])/u).filter(Boolean)){
      const point=part.codePointAt(0)-0xac00;
      if(point>=0&&point<=11171){
        const onset='ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'[Math.floor(point/588)];
        const base=String.fromCodePoint(0xac00+point-point%28);
        for(const v of new Set([onset,base,part])){
          await test({compose:v});await tick(10);
        }
      }
      await test({compose:part,commit:true});await tick(12);
    }
    check(document.activeElement===node&&node.value===String(value),'native composition '+node.name+' '+node.value.slice(0,90));
    await log('  IME',node.name,'OK',node.value.length);
  }
  async function shortcut(){
    if(measure)measure.shortcut++;
    if(options.native){await test({key:'P',code:35,command:true,shift:true});await tick(80);}
    else await click('#studio-palette-toggle');
    await wait(()=>q('#studio-palette[open] .studio-hit'),'palette '+q('#studio-hits')?.innerText,4800);
  }
  async function select(id,fields={},query=id){
    if(!q('#studio-palette[open]'))await shortcut();
    change(q('#studio-query'),query);
    const hit=q('.studio-hit[data-command="'+id+'"]');
    check(hit,'missing '+id+' in '+q('#studio-hits')?.innerText?.slice(0,80));
    if(hit.getAttribute('aria-selected')!=='true')await click(hit);
    check(!hit.matches('.unavailable'),'unavailable '+id+' '+q('#studio-detail')?.innerText);
    for(const [k,v] of Object.entries(fields)){
      const node=q('#studio-detail [name="'+k+'"]');
      const literal=id.startsWith('edit.')||k==='body'&&['body.rename','browser.visibility'].includes(id);
      if(options.decomposed&&typeof v==='string'&&/[가-힣]/.test(v)&&!literal){
        await click(node);node.select();
        const raw=v.normalize('NFD');await test({compose:raw,commit:true});await tick(65);
        check(node.value===raw,'NFD input '+node.name+' '+node.value.slice(0,60));
        await log('  NFD',id,k,node.value.length);
      }else await enterField(node,v);
    }
    check(q('#studio-detail').checkValidity(),'invalid '+id+' '+[...q('#studio-detail').elements].filter(el=>!el.checkValidity()).map(el=>el.name+' '+el.validationMessage));
  }
  const finish=async(id,details=false)=>{
    await wait(()=>!q('#studio-palette[open]')||error()||details&&q('#studio-detail pre')&&!q('#studio-detail .studio-primary'),'execute '+id);
    check(!error(),id);await log(' ',id,state());
  };
  async function run(id,fields={},query){
    await select(id,fields,query);
    const start=performance.now();
    if(options.native&&query&&document.activeElement===q('#studio-query'))await test({code:36,key:'\r'});
    else await click('#studio-detail button[type=submit]');
    await finish(id,id.endsWith('.inspect'));
    if(options.coverage)window.studioEvidence.completed(id);
    return Math.round(performance.now()-start);
  }
  async function runParams(id,params){
    await select(id);
    await click('#studio-detail .studio-params > summary');
    change(q('#studio-detail .studio-params textarea'),JSON.stringify(params));
    await click('#studio-detail button[type=submit]');
    await finish(id);
  }
  const closeDialog=async s=>{await click(s+' .dialog-title button');await wait(()=>!q(s)?.open,'dialog close');};
  async function file(...files){
    const input=q('#studio-input'),transfer=new DataTransfer();
    files.forEach(f=>transfer.items.add(f));input.files=transfer.files;input.dispatchEvent(new Event('change'));
    await wait(()=>error()||q('#studio-filename')?.textContent===files.at(-1).name,'file');
    await tick(950);
    check(!error(),'file '+files[0].name);
  }
  async function closeAllTasks(){
    const button=q('#studio .studio-navigation .menubar button[data-menu-key="F"]');
    check(button,'Studio File menu');
    await click(button);
    await click('.studio-popup [data-command="close-all"]');
  }
  const saved=[];
  let failNextDownload=false;
  const clickAnchor=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    if(failNextDownload&&this.download&&this.href.startsWith('blob:')){
      failNextDownload=false;
      throw new Error('Test download interrupted');
    }
    if(this.download&&this.href.startsWith('blob:'))fetch(this.href).then(r=>r.arrayBuffer()).then(bytes=>saved.push({name:this.download,bytes}));
    else if(options.internalTransfer)clickAnchor.call(this);
  };
  async function exportTo(fmt){
    await click('#studio-send');
    await wait(()=>q('#studio-delivery[open] #studio-format')||error(),'delivery '+fmt);
    change(q('#studio-format'),fmt);check(q('#studio-format').value===fmt,fmt);
    const count=saved.length;
    await click('#studio-delivery .studio-form-actions button:last-child');
    await wait(()=>saved.length>count||error(),'save '+fmt);
    const out=saved[count];check(out&&out.bytes.byteLength>(options.input?0:8),'output '+fmt);
    if(options.coverage)window.studioEvidence.output(fmt);
    if(!options.internalTransfer)await log('  saved',out.name,out.bytes.byteLength);
    if(!measure)await saveArtifact(out,q('#studio-switch').value+'-'+count+'.'+fmt);
    return out;
  }
  async function saveArtifact(out,name){
    if(options.artifacts&&out.bytes.byteLength<12000000){
      const b=new Uint8Array(out.bytes);let raw='';
      for(let i=0;i<b.length;i+=24576)raw+=btoa(String.fromCharCode(...b.subarray(i,i+24576)));
      await test({artifact:name,bytes:raw});
    }
  }
  async function productivity(){
    const rows=[
      // Same typographic constraints for every output. Mixed-length titles
      // are covered separately in cards() since auto-fitting differs there.
      {title:'서울 공예전',group:'공예 연구회',date:'12월 23일   오후 1시',location:'시민 전시장'},
      {title:'겨울 사진전',group:'사진 동아리',date:'12월 24일   오후 3시',location:'작은 전시장'},
      {title:'마을 회화전',group:'회화 연구소',date:'12월 25일   오전 9시',location:'마을 문화원'}
    ];
    const tsv=['행사명\t주최\t일정\t장소',...rows.map(row=>Object.values(row).join('\t').normalize('NFD'))].join('\n');
    const timings={single:[],batch:[],verified:0};
    const pixels=async bytes=>{
      const img=new Image(),url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
      try{
        img.src=url;await img.decode();
        check(img.naturalWidth===1080&&img.naturalHeight===1080,'unexpected card size '+img.naturalWidth+'x'+img.naturalHeight);
        const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1080;
        const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
        return ctx.getImageData(0,0,1080,1080).data;
      }finally{URL.revokeObjectURL(url);}
    };
    const single=async()=>{
      const out=[];
      for(const row of rows){
        await run('fig.cover',row);
        out.push((await exportTo('png')).bytes);
      }
      return out;
    };
    const batch=async()=>{
      // Same starting point as single(). Include creation of the template.
      await run('fig.cover',rows[0]);
      await click('#studio-cards-open');
      await wait(()=>q('#cards-body')&&!q('#cards-body').hidden,'text layers');
      change(q('#cards-table'),tsv);
      check(q('#cards-create').innerText.startsWith('3장'),'column mapping');
      const n=saved.length;
      await click('#cards-create');
      await wait(()=>!q('#cards-save').hidden||q('#cards-status.studio-error'),'generate variants');
      check(!q('#cards-save').hidden,q('#cards-status').textContent);
      await click('#cards-save');
      await wait(()=>saved.length>n,'archive');
      await closeDialog('#studio-cards');
      return saved[n].bytes;
    };
    for(let trial=-1;trial<3;trial++){
      const results={};
      for(const job of trial%2?[batch,single]:[single,batch]){
        const name=job===single?'single':'batch';
        const k={click:0,field:0,shortcut:0};
        measure=k;
        const start=performance.now();
        results[name]=await job();
        const ms=Math.round(performance.now()-start);
        measure=undefined;
        if(trial>=0)timings[name].push({...k,ms});
      }
      const zip=window.fflate.unzipSync(new Uint8Array(results.batch));
      const variants=Object.values(zip);
      check(variants.length===3,'export count '+Object.keys(zip));
      for(const [index,raw] of variants.entries()){
        const a=await pixels(raw),b=await pixels(results.single[index]);
        let mismatch=0;
        for(let n=0;n<a.length;n++)if(a[n]!==b[n])mismatch++;
        if(mismatch){
          await saveArtifact({bytes:raw.slice().buffer},'bench-variants'+index+'.png');
          await saveArtifact({bytes:results.single[index]},'bench-single'+index+'.png');
        }
        check(mismatch===0,'card '+index+' mismatch '+mismatch);
        if(trial>=0)timings.verified++;
      }
      await log('  productivity',trial,JSON.stringify(timings));
    }
    return JSON.stringify(timings);
  }
  async function cards(){
    await click('#studio-cards-open');
    await wait(()=>!q('#cards-body')?.hidden||q('#cards-start button'),'load table');
    if(q('#cards-body')?.hidden){
      await closeDialog('#studio-cards');
      await run('fig.cover',{title:'원본'});
      await click('#studio-cards-open');
      await wait(()=>!q('#cards-body')?.hidden||q('#cards-start button'),'select frame');
    }
    check(!q('#cards-body')?.hidden,'text layers '+q('#cards-start')?.innerText);
    await click('#cards-sample');
    check(q('#cards-fields').children.length===4&&q('#cards-create').innerText.startsWith('3장'),'missing text mappings');
    check(q('#cards-example').innerText.includes('겨울 디자인 워크숍'),'preview');
    await snap('fig-preview');
    const n=saved.length;
    await click('#cards-master');
    const start=performance.now();
    await click('#cards-create');
    await wait(()=>!q('#cards-save').hidden||q('#cards-status.studio-error'),'render cards');
    check(!q('#cards-save').hidden,'cards output '+q('#cards-status').textContent);
    await log('  3 frame export in',Math.round(performance.now()-start),'ms');
    await snap('fig-variants');
    await click('#cards-save');
    await wait(()=>saved.length>n,'download variants');
    check(saved[n].bytes.byteLength>30000,'unexpected archive size');
    await saveArtifact(saved[n],'fig-variants.zip');
    await closeDialog('#studio-cards');
    await snap('fig-filled');
    for(const action of ['undo','redo']){
      await click('#studio-'+action);
      await wait(()=>!q('#studio-save').disabled,action);
      check(!error(),action);
      await snap('fig-'+action);
      const index=saved.length;
      await click('#studio-save');
      await wait(()=>saved.length>index||error(),'save '+action);
      check(saved[index]?.name.endsWith('.figcraft'),'project '+action);
      await saveArtifact(saved[index],'fig-'+action+'.figcraft');
    }
    const doc=file=>{
      const json=window.fflate.unzipSync(new Uint8Array(file.bytes),{filter:f=>f.name==='document.json'})['document.json'];
      return JSON.parse(new TextDecoder().decode(json));
    };
    const undo=doc(saved[n+1]),redo=doc(saved[n+2]);
    check(Object.keys(redo.nodes).length>Object.keys(undo.nodes).length&&
      ['겨울 사진전','지역 창작 모임'].every(title=>!JSON.stringify(undo).includes(title)&&JSON.stringify(redo).includes(title)),
      'undo / redo did not change the design');
  }
  // Inspect exported pixels. All samples use flat backgrounds and one text
  // line. A valid string and even a byte-perfect round trip can hide tofu.
  async function checkHangul(bytes,label,ink,em=0,rowHeight=0){
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const width=bitmap.width,height=rowHeight||bitmap.height;
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=width;canvas.height=height;
    ctx.drawImage(bitmap,0,0);bitmap.close();
    const data=ctx.getImageData(0,0,width,height).data;
    let first=width,top=height,last=0,bottom=0;
    const mask=new Uint8Array(width*height);
    for(let i=0;i<mask.length;i++)if(ink(...data.subarray(i*4,i*4+4))){
      mask[i]=1;
      const x=i%width,y=Math.floor(i/width);
      first=Math.min(first,x);last=Math.max(last,x);
      top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    check(last>first&&bottom>top,'no '+label+' text');
    // Folio Sans has a cap height of about 90% of the em on this sample.
    em=em||Math.round((bottom-top+1)/.9);
    check(em>=12&&em<=120,label+' font scale '+em);
    const response=await fetch('/pdfjs/fonts/FolioSans-Regular.ttf');
    check(response.ok,'reference font');
    const face=await new FontFace('FolioSample',await response.arrayBuffer()).load();
    document.fonts.add(face);
    const scores=[];
    try{
      canvas.width=canvas.height=Math.ceil(2*em);
      ctx.font=em+'px FolioSample';
      let start=first;
      for(const letter of '한글값'){
        ctx.clearRect(0,0,canvas.width,canvas.height);
        ctx.fillText(letter,em/3,em*1.2);
        const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const points=[];
        let x0=canvas.width,y0=canvas.height,x1=0,y1=0;
        for(let i=3;i<rgba.length;i+=4)if(rgba[i]>123){
          const x=(i>>2)%canvas.width,y=Math.floor((i>>2)/canvas.width);
          points.push([x,y]);x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
        }
        check(points.length>em,'missing reference '+letter);
        // Align each glyph independently. Spacing depends on the active
        // Latin font and the two rasterizers use different hinting.
        const w=x1-x0+1,h=y1-y0+1,indices=points.map(([x,y])=>width*(y-y0)+x-x0);
        let best=0,next=start;
        for(let y=Math.max(0,top-4);y<=Math.min(height-h,bottom-h+5);y++){
          for(let x=Math.max(0,start-3);x<=Math.min(width-w,start+em*.78);x++){
            const at=y*width+x;
            let overlap=0,total=0;
            for(const index of indices)overlap+=mask[at+index];
            if(overlap*2/(indices.length+overlap)<=best)continue;
            for(let j=0;j<h;j++)for(let k=0;k<w;k++)total+=mask[at+width*j+k];
            const score=2*overlap/(indices.length+total);
            if(score>best){best=score;next=x+w;}
          }
        }
        start=next;scores.push(+best.toFixed(3));
      }
    }finally{document.fonts.delete(face);}
    await log('  glyph overlap',label,scores.join(','),width,height,last-first+1,bottom-top+1,em);
    check(scores.length===3&&scores.every(v=>v>.65),label+' missing Korean glyphs');
  }
  async function dimensions(image){
    const bitmap=await createImageBitmap(new Blob([image.bytes]));
    const size=bitmap.width+'x'+bitmap.height;bitmap.close();return size;
  }
  async function titleInk(image) {
    const bitmap=await createImageBitmap(new Blob([image.bytes]));
    const c=document.createElement('canvas'),ctx=c.getContext('2d');
    c.width=900;c.height=130;
    ctx.drawImage(bitmap,80,660,900,130,0,0,900,130);
    const data=ctx.getImageData(0,0,900,130).data;
    bitmap.close();
    let ink=0;
    for(let i=0;i<data.length;i+=4)if(data[i]>220&&data[i+1]>220&&data[i+2]>220&&data[i+3]>200)ink++;
    return ink;
  }
  async function pixel(image,x=1,y=1){
    const bitmap=await createImageBitmap(new Blob([image.bytes]));
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=1;canvas.height=1;ctx.drawImage(bitmap,x,y,1,1,0,0,1,1);bitmap.close();
    return [...ctx.getImageData(0,0,1,1).data];
  }
  const image=async (name='사진.png')=>{
    const c=document.createElement('canvas');c.width=320;c.height=180;
    const ctx=c.getContext('2d');ctx.fillStyle='#4288dd';ctx.fillRect(0,0,320,180);
    ctx.fillStyle='#dc6639';ctx.fillRect(60,40,125,72);
    if(name==='촬영 정보.jpg'){
      // Little-endian TIFF in APP1, one EXIF IFD. Exposure 1/125 s, aperture f/4, ISO 200.
      const jpeg=await new Promise(r=>c.toBlob(r,'image/jpeg',0.95));
      const prefix=new Uint8Array(94),t=new DataView(prefix.buffer,10);
      prefix.set([255,225,0,92,69,120,105,102,0,0,73,73,42,0,8,0,0,0]);
      const field=(at,tag,type,offset)=>{
        t.setUint16(at,tag,true);t.setUint16(at+2,type,true);t.setUint32(at+4,1,true);t.setUint32(at+8,offset,true);
      };
      t.setUint16(8,1,true);field(10,0x8769,4,26);t.setUint16(26,3,true);
      field(28,0x829a,5,68);field(40,0x829d,5,76);field(52,0x8827,3,200);
      [1,125,4,1].forEach((x,i)=>t.setUint32(68+4*i,x,true));
      return new File([jpeg.slice(0,2),prefix,jpeg.slice(2)],name,{type:'image/jpeg'});
    }
    return new File([await new Promise(r=>c.toBlob(r))],name,{type:'image/png'});
  };
  async function batchPhotos(){
    await click('#studio-batch-open');
    await wait(()=>q('#studio-batch[open]'),'batch');
    const files=new DataTransfer(),testPicture=await image('같은 이름.png');
    for(let i=0;i<12;i++)files.items.add(new File([testPicture],i%4?'제품'+i+'.png':testPicture.name,{type:'image/png'}));
    files.items.add(new File(['bad data'],'손상.png',{type:'image/png'}));
    const picker=q('#batch-input');picker.files=files.files;picker.dispatchEvent(new Event('change'));
    const macro=q('#batch-preset option[value^=my-]');
    if(options.batch){
      if(options.english)check(q('#batch-sizes').value==='Original'&&q('#batch-sizes').placeholder.startsWith('Original'),'localized size field');
      change(q('#batch-preset'),'none');
    }else{
      check(macro,'batch list');
      change(q('#batch-preset'),macro.value);
    }
    change(q('#batch-format'),'png');change(q('#batch-prefix'),'검사_');change(q('#batch-sizes'),options.english?'Original,128,64':'원본,128,64');
    const then=performance.now();
    await click('#batch-run');
    await wait(()=>!q('#batch-run').hidden||!q('#batch-save').hidden,'batch completion',125000);
    const status=q('#batch-status').textContent;
    await log('  batch',status,Math.round(performance.now()-then)+'ms',q('#batch-list small')?.textContent,q('#batch-list small')?.title);
    check(!q('#batch-save').hidden&&status.includes(options.english?'12 photos → 36 files':'12장 → 36개')&&status.includes(options.english?'1 failed':'1장 실패'),'batch '+status+' '+q('#batch-list small')?.textContent,q('#batch-list small')?.title);
    await snap('photo-batch');
    const index=saved.length;
    await click('#batch-save');
    await wait(()=>saved[index],'batch archive');
    let p=0;
    const paths=new Set(),bytes=saved[index].bytes,view=new DataView(bytes);
    while(view.getUint32(p,true)===0x04034b50){
      const start=p+30,len=view.getUint16(p+26,true),data=start+len+view.getUint16(p+28,true);
      const name=new TextDecoder().decode(bytes.slice(start,start+len));
      check(!paths.has(name)&&name.includes('검사_')&&/\.png$/.test(name),'duplicate or wrong name '+name);
      paths.add(name);p=data+view.getUint32(p+18,true);
      const [folder]=name.split('/');
      const expected={[options.english?'Original':'원본']:options.batch?'320x180':'160x90','128px':'128x72','64px':'64x36'}[folder];
      check(await dimensions({bytes:bytes.slice(data,p)})===expected,'batch size '+name);
    }
    check(paths.size===36&&view.getUint32(p,true)===0x02014b50,'ZIP entries');
    await closeDialog('#studio-batch');
    if(!options.batch)check(await dimensions(await exportTo('png'))==='80x45','batch modified live document');
  }
  async function originals(){
    const files=new DataTransfer(),canvas=document.createElement('canvas'),width=4032,height=3024;
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d'),sample=ctx.createImageData(width,height),data=sample.data;
    for(let y=0,p=0;y<height;y++){
      for(let x=0;x<width;x++){
        data[p++]=(x*3+y)&255;data[p++]=(x+(y>>2))&255;data[p++]=((x*y)>>8)&255;data[p++]=255;
      }
    }
    ctx.putImageData(sample,0,0);
    for(let i=0;i<4;i++){
      ctx.fillStyle=['#f53','#35f','#3f6','#333'][i];ctx.fillRect(0,0,360,360);
      const b=await new Promise(r=>canvas.toBlob(r,'image/jpeg',.93));
      files.items.add(new File([b],'원본 '+(i+1)+'.jpg',{type:'image/jpeg'}));
    }
    canvas.width=1;canvas.height=1;
    return files;
  }
  async function largeBatch(){
    await click('#studio-batch-open');await wait(()=>q('#studio-batch[open]'),'batch');
    const files=await originals();
    const picker=q('#batch-input');picker.files=files.files;picker.dispatchEvent(new Event('change'));
    change(q('#batch-preset'),'none');change(q('#batch-format'),'jpg');change(q('#batch-sizes'),'1920,640');
    await click('#batch-run');
    await wait(()=>!q('#batch-cancel').hidden,'cancel available');
    await click('#batch-cancel');await wait(()=>q('#batch-cancel').hidden,'batch stop',6000);
    check(q('#batch-status').textContent.includes('중단'),'cancellation failed');
    if(!q('#batch-reset').hidden){await click('#batch-reset');if(!q('#batch-reset').hidden)await click('#batch-reset');}
    const then=performance.now();
    await click('#batch-run');await wait(()=>!q('#batch-run').hidden||!q('#batch-save').hidden,'large batch completion',180000);
    const status=q('#batch-status').textContent;
    await log('  4 x 4032×3024 JPEG',status,Math.round(performance.now()-then)+'ms');
    check(status.includes('4장 → 8개')&&!q('#batch-save').hidden,'large photos '+status+' '+q('#batch-list small')?.title);
    await snap('photo-large');
    const index=saved.length;
    await click('#batch-save');await wait(()=>saved[index],'batch archive');
    const bytes=saved[index].bytes,view=new DataView(bytes);
    let p=0;
    const paths=new Set(),preview=document.createElement('canvas').getContext('2d');
    while(view.getUint32(p,true)===0x04034b50){
      const len=view.getUint16(p+26,true),start=p+30,pos=start+len+view.getUint16(p+28,true);
      const name=new TextDecoder().decode(bytes.slice(start,start+len));
      check(!paths.has(name)&&/\.(?:jpe?g)$/i.test(name),'duplicate or wrong name '+name);
      paths.add(name);p=pos+view.getUint32(p+18,true);
      const tags=new TextDecoder('latin1').decode(bytes.slice(pos,Math.min(p,pos+300)));
      check(!tags.includes('Exif\0\0')&&!tags.includes('Photoshop 3.0')&&!tags.includes('xap/1.0/'),'unexpected JPEG metadata');
      const bitmap=await createImageBitmap(new Blob([bytes.slice(pos,p)]));
      const w=name.startsWith('1920px/')?1920:640;
      check(bitmap.width===w&&bitmap.height===w*.75,'output dimensions '+name);
      preview.drawImage(bitmap,0,0,1,1,0,0,1,1);bitmap.close();
      const [r,g,b]=preview.getImageData(0,0,1,1).data;
      const n=Number(name.match(/([1234])\.jpe?g$/i)?.[1]);
      check([false,r>200&&b<100,b>200&&r<100,g>200&&r<100,r<90&&g<90&&b<90][n],'wrong pixels '+name+' '+[r,g,b]);
    }
    check(paths.size===8,'large entries');
    await closeDialog('#studio-batch');
    check(await dimensions(await exportTo('png'))==='80x45','large batch modified live document');
  }
  async function bench(){
    const originals4=await originals();
    const clock=performance.now();
    document.querySelector('.startup-main').dispatchEvent(new DragEvent('drop',{dataTransfer:originals4,bubbles:true,cancelable:true}));
    await wait(()=>q('#studio-batch[open] #batch-list')?.children.length===4,'drop batch');
    await log('Batch ready',Math.round(performance.now()-clock),'ms');
    await snap('photo-queue');
    const moduleLoaded=()=>performance.getEntriesByType('resource').some(e=>e.name.endsWith('/vendor/studio/photo.gz'));
    check(!moduleLoaded(),'full engine downloaded on drop');
    change(q('#batch-preset'),'none');change(q('#batch-format'),'jpg');change(q('#batch-sizes'),'1920,640');
    const trials=[],old=[],next=[];
    for(const [i,fast] of [true,false,false,true,true,false].entries()){
      const control=q('#batch-fast');
      if(control.checked!==fast)await click(control);
      const form=q('#batch-body'),save=q('#batch-save');
      let start;
      const done=new Promise((resolve,reject)=>{
        const submitted=()=>{start=performance.now();};
        form.addEventListener('submit',submitted,{once:true,capture:true});
        const watch=new MutationObserver(()=>{
          if(!start||!q('#batch-cancel').hidden)return;
          watch.disconnect();clearTimeout(timer);
          if(!save.hidden)resolve(performance.now()-start);
          else reject(Error(q('#batch-status').textContent));
        });
        const timer=setTimeout(()=>{watch.disconnect();reject(Error('batch timeout'));},128000);
        watch.observe(save,{attributes:true,attributeFilter:['hidden']});
      });
      await click('#batch-run');
      const elapsed=Math.round(await done),status=q('#batch-status').textContent;
      const result=[elapsed,status];trials.push(result);
      await log(fast?'  accelerated':'  normal',elapsed+'ms',status);
      check(status.includes('4장 → 8개')&&status.includes('4장 가속')===fast,'speed path');
      if(!i)check(!moduleLoaded(),'loaded engine for accelerated JPEG');
      if(!fast)check(moduleLoaded(),'missing render engine');
      const index=saved.length;
      await click(save);await wait(()=>saved[index],'batch archive');
      const bytes=saved[index].bytes,view=new DataView(bytes);
      let p=0,n=0;
      while(view.getUint32(p,true)===0x04034b50){
        const len=view.getUint16(p+26,true),at=p+30,pos=at+len+view.getUint16(p+28,true);
        const name=new TextDecoder().decode(bytes.slice(at,at+len));
        p=pos+view.getUint32(p+18,true);
        check(view.getUint16(pos)===0xffd8,'JPEG signature');
        const bmp=await createImageBitmap(new Blob([bytes.slice(pos,p)]));
        const w=name.startsWith('1920px/')?1920:640;
        check(bmp.width===w&&bmp.height===w*.75,'dimensions '+name);
        const mini=document.createElement('canvas');mini.width=96;mini.height=72;
        const ctx=mini.getContext('2d');
        ctx.imageSmoothingQuality='high';ctx.drawImage(bmp,0,0,96,72);bmp.close();
        const pixels=ctx.getImageData(0,0,96,72).data;
        if(i===0)next[n]=pixels;
        if(i===1)old[n]=pixels;
        const [r,g,b]=pixels,k=Number(name.match(/([1234])\.jpe?g$/i)?.[1]);
        check([false,r>200&&b<100,b>200&&r<100,g>200&&r<100,r<90&&g<90&&b<90][k],'wrong source '+name);
        n++;
      }
      check(n===8,'missing results');
      if(i<5)await click('#batch-reset');
    }
    const med=fast=>trials.filter(([,s])=>s.includes('가속')===fast).map(([t])=>t).sort((a,b)=>a-b)[1];
    const mae=old.map((a,i)=>a.reduce((s,b,j)=>s+Math.abs(b-next[i][j]),0)/(a.length*.75));
    await closeDialog('#studio-batch');
    await wait(()=>!q('#studio'),'return to launcher');
    return 'Median '+med(false)+' ms → '+med(true)+' ms, '+(med(false)/med(true)).toFixed(2)+'×; mean absolute RGB difference at 96×72 '+(mae.reduce((a,b)=>a+b)/mae.length).toFixed(2);
  }
  const logTimes=[];
  await wait(()=>q('[data-studio]'),'launcher');
  await snap('launcher');
  const buttons=all('[data-studio]');check(buttons.length===17,'editor count');
  check(!performance.getEntriesByType('resource').some(e=>e.name.includes('/studio/')),'unexpected startup load');
  if(options.internalTransfer){
    const id=options.only[0];
    check(options.native&&['fig','cad','light'].includes(id),'choose fig, light or cad for --internal-transfer');
    const frame=()=>q('#studio iframe:not([hidden])');
    const tab=key=>q('#studio .studio-tab[data-tool="'+key+'"]');
    const ready=key=>q('#studio-progress')?.hidden&&frame()&&tab(key)?.getAttribute('aria-selected')==='true';
    const png=async out=>{
      const image=await createImageBitmap(new Blob([out.bytes],{type:'image/png'}));
      const canvas=document.createElement('canvas');
      canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();
      return ctx.getImageData(0,0,canvas.width,canvas.height).data;
    };
    window.verifyStudioWindows();
    await click('[data-studio="'+id+'"]');
    await wait(()=>ready(id),'ready '+id,65000);
    await tick(700);
    const source=frame();
    window.verifyStudioWindows(source);
    if(id==='fig')await run('fig.cover',{title:'겨울 디자인 워크숍'});
    if(id==='cad')await run('cad.plate',{diameter:4});
    if(id==='light'){
      await file(await image('사진.png'));
      await run('light.balance',{exposure:.65});
    }
    const original=await exportTo('png'),size=await dimensions(original),before=await png(original);
    const title=tab(id).title;
    if(id==='fig')check(size==='1080x1080'&&await titleInk(original)>4000,'Korean source title');
    if(id==='light')check(size==='320x180'&&(await pixel(original))[0]>70,'source exposure');
    check(title.includes('*')&&before.some(v=>v!==before[0]),'changed source');
    await click('#studio-send');
    await wait(()=>q('#studio-delivery[open] #studio-format'),'transfer choices');
    change(q('#studio-format'),'png');
    change(q('#studio-output-name'),'작업 사진 12');
    check(!/\b\w*craft\b/i.test(q('#studio-delivery').textContent),'editor names in export options');
    await snap(id+'-send');
    const n=saved.length;
    await click('#studio-delivery [data-transfer="photo"]');
    await wait(()=>ready('photo')&&frame()!==source&&!q('#studio-delivery[open]'),'open photo copy',75000);
    const copy=frame();
    const retained=()=>source.isConnected&&copy.isConnected&&all('#studio iframe').length===2&&
      all('#studio .studio-tab').length===2&&[source,copy].every(f=>f.getAttribute('sandbox')==='allow-scripts');
    window.verifyStudioWindows(source,copy);
    check(saved.length===n&&retained(),'transfer should stay in the same window');
    check(tab('photo').title.includes('작업 사진 12')&&tab(id).title===title,'copy and original tab names');
    // Check multiple compositor frames. A successful export alone can hide
    // a stale start screen after the first imported image becomes active.
    const observe=async phase=>{
      const [black,distinct]=await test({surface:'transfer-'+phase+'-1'});
      check(black<1300&&distinct>850,'photo canvas '+phase+' ('+black+', '+distinct+')');
    };
    for(const phase of ['mounted','early','first','loaded','settled']){
      await observe(phase);
      await tick(140);
    }
    await snap(id+'-received');
    const received=await exportTo('png');
    await tick(550);await observe('output');
    const pixels=await png(received);
    check(await dimensions(received)===size&&pixels.length===before.length&&pixels.every((v,i)=>v===before[i]),'photo copy changed pixels');
    await run('image.imageSize',{percent:50});
    const half=size.split('x').map(v=>Math.round(Number(v)/2)).join('x');
    check(await dimensions(await exportTo('png'))===half,'photo copy resized independently');
    await click(tab(id));await wait(()=>ready(id)&&frame()===source,'return to original');
    const after=await png(await exportTo('png'));
    check(after.length===before.length&&after.every((v,i)=>v===before[i])&&tab(id).title===title,'original changed');
    check(retained()&&tab('photo').title.includes('*'),'edited photo tab lost');
    await snap(id+'-retained');
    await tick();
    window.verifyStudioWindows(source,copy);
    return id+' → photo, '+size+' exact RGBA, resized copy '+half+', original and both open tabs retained';
  }
  if(options.intro){
    const id=options.only[0];
    check(options.native&&['photo','solid','cad'].includes(id),'--intro needs a native photo, solid or cad test');
    await click('[data-studio="'+id+'"]');
    await wait(()=>q('#studio-progress')?.hidden,'open '+id,65000);
    await tick(900);
    const frame=()=>q('#studio iframe:not([hidden])').getBoundingClientRect();
    const press=async(x,y)=>{
      const r=frame();
      await test({x:r.x+x,y:r.y+y});await tick(950);
    };
    await snap(id+'-intro');
    const key=k=>q('.studio-navigation button[data-menu-key="'+k+'"]');
    if(id==='solid'){
      const full=()=>q('.studio-navigation button[data-group=MODEL]')?.title=== (options.english?'Quick modeling tools':'기본 모델 도구');
      check(!full(),'initial modeling toolbar');
      await press(29,20);
      await snap('solid-full-tools');
      await wait(full,'open full modeling toolset',5000);
      await click('.studio-navigation button[data-group=MODEL]');
      await wait(()=>!full(),'return to quick modeling tools');
      await snap('solid-quick-tools');
      await click(key('V'));
      check(q('.studio-popup [data-command="group:@view-front"]'),'standard view entry');
      check(!q('.studio-popup [data-command="group:MODEL"]'),'full ribbon is still open');
      await click(key('V'));
    }else if(id==='photo'){
      const r=frame(),wide=r.width>=585&&r.height>=246;
      // Center of New canvas on the empty workspace, away from native Open.
      await press(r.width/2+(wide?205:76),r.height/2+20);
      await snap('photo-new-dialog');
      await test({key:'\r',code:36});
      await tick(2100);
      await snap('photo-created');
      await click('#studio-palette-toggle');
      await wait(()=>q('#studio-palette[open] .studio-hit'),'photo commands');
      await snap('photo-created-commands');
      await closeDialog('#studio-palette');
      const png=await exportTo('png');
      check(png.bytes.byteLength>200&&new Uint8Array(png.bytes)[0]===137,'canvas PNG export');
      await snap('photo-ready');
      await log('New canvas exported',png.bytes.byteLength);
    }else{
      const r=frame();
      await press(90,16);
      await snap('cad-start-line');
      await press(r.width*.31,r.height*.38);await press(r.width*.65,r.height*.62);
      await test({key:'\u001b',code:53});
      await tick(1100);
      await snap('cad-first-line');
      const out=await exportTo('dxf');
      const raw=new TextDecoder().decode(out.bytes);
      check(/(?:^|\r?\n)\s*0\s*\r?\nLINE\s*\r?\n/.test(raw),'Line tool exported no entities');
      await log('Line exported',out.bytes.byteLength);
    }
    check(!error(),'intro controls '+id);
    return id+' intro';
  }
  if(options.upstream){
    const id=options.only[0];
    check(['cad','film','deck','grid','word','pdf','fig','photo','solid'].includes(id),'--upstream requires one supported STUDIO_TOOLS editor');
    await click('[data-studio="'+id+'"]');
    await wait(()=>q('#studio-progress')?.hidden,'open '+id,60000);
    await tick(650);
    if(id==='solid'){
      // A tall, narrow prism exposes both perspective drift and oversized
      // ground shadows. Check the exported vertices independently of the UI.
      await run('solid.box',{length:20,width:20,height:200});
      await run('document.inspect');
      const model=JSON.parse(q('#studio-detail pre').textContent);
      check(model.bodies?.length===1&&Math.abs(model.bodies[0].volume_mm3-80000)<0.01,'rectangular prism volume');
      await closeDialog('#studio-palette');
      const vertices=async()=>{
        const obj=new TextDecoder().decode((await exportTo('obj')).bytes);
        const points=obj.split(/\r?\n/).filter(line=>line.startsWith('v ')).map(line=>line.trim().split(/\s+/).slice(1,4).map(Number));
        check(points.length>=8&&points.every(row=>row.length===3&&row.every(Number.isFinite)),'box OBJ positions');
        const axes=[0,1,2].map(i=>[...new Set(points.map(row=>row[i]))].sort((a,b)=>a-b));
        await log('box coordinates',JSON.stringify(axes).slice(0,430));
        const ends=axes.map(v=>[v[0],v.at(-1)]);
        const corners=points.filter(p=>p.every((x,i)=>ends[i].includes(x)));
        check(new Set(corners.map(p=>p.join(','))).size===8,'eight distinct corners');
        check(points.every(p=>p.some((x,i)=>ends[i].includes(x))),'box surface');
        const lengths=ends.map(([a,b])=>b-a).sort((a,b)=>a-b);
        check(Math.abs(lengths[1]-lengths[0])<1e-6&&Math.abs(lengths[2]/lengths[0]-10)<1e-5,'box dimensions '+lengths);
        return JSON.stringify(axes);
      };
      const before=await vertices();
      await tick(400);
      // An OBJ check alone cannot detect perspective or a stretched canvas.
      const parallel=async name=>{
        const pairs=await test({prismRows:true});
        check(pairs.length===7&&pairs.every(([a,b])=>b-a>=12),name+' prism not visible '+JSON.stringify(pairs));
        const drift=column=>Math.max(...column)-Math.min(...column);
        const widths=pairs.map(([a,b])=>b-a+1);
        await log('prism',name,'widths (pixels)',widths.join(' '));
        check([0,1].every(i=>drift(pairs.map(p=>p[i]))<=2)&&drift(widths)<=2,name+' nonparallel sides '+JSON.stringify(pairs));
        return widths[0];
      };
      await snap('solid-box-initial');
      await parallel('initial');
      const widths={};
      const menubar='#studio .studio-navigation .menubar';
      const view=all(menubar+' button').find(b=>b.dataset.menuKey==='V');
      check(view,'model view menu');
      for(const name of ['front','right','top','iso']){
        await click(view);
        const btn=q('.studio-popup:not([hidden]) [data-command="group:@view-'+name+'"]');
        check(btn&&!btn.disabled,'parallel view '+name);
        if(name==='front')await snap('solid-box-menu');
        await click(btn);
        await tick(900);
        check(!error(),'camera '+name);
        await snap('solid-box-'+name);
        widths[name]=await parallel(name);
      }
      check(Math.abs(widths.front-widths.right)<=2&&widths.top>widths.front*5&&widths.iso>widths.front,
        'camera did not show the expected faces '+JSON.stringify(widths));
      check(before===await vertices(),'camera changed model coordinates');
      await log('parallel views and unchanged OBJ',before);

      // In the top view a blue cover hides the red prism. Transparency
      // must reveal red and retain blue, including on a first scene upload.
      const paint=(body,color,opacity)=>runParams('appearance.assign',{bodies:[body],color,opacity});
      const overhead=async()=>{
        await click(menubar+' button[data-menu-key="V"]');
        await click('.studio-popup:not([hidden]) [data-command="group:@view-top"]');
        await tick(900);
      };
      const sample=async(name,matches)=>{
        const end=performance.now()+10000;
        let rgb;
        do{
          await tick(200);
          rgb=await test({prismColor:true});
          if(matches(rgb)){
            await log('cover',name,rgb.join(' '));
            await snap('solid-cover-'+name);
            return rgb;
          }
        }while(performance.now()<end);
        throw Error('unexpected '+name+' cover color '+rgb);
      };
      const near=reference=>rgb=>rgb.every((channel,i)=>Math.abs(channel-reference[i])<=6);
      await paint(model.bodies[0].name,'#ce3621',1);
      await runParams('solid.box',{corner:[4,4,201],length:12,width:12,height:5,body_name:'Cover'});
      await paint('Cover','#287bea',1);
      await overhead();
      const blue=await sample('opaque',([r,,b])=>b>r+100);
      await paint('Cover','#287bea',.35);
      const mixed=await sample('glass',([r,,b])=>r>blue[0]+55&&b>100&&b<blue[2]-20);
      const glass=await exportTo('sc');
      await paint('Cover','#287bea',1);
      await sample('restored',near(blue));
      await closeAllTasks();
      if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
      await wait(()=>!q('#studio'),'close solid');
      await click('[data-studio="solid"]');
      await wait(()=>q('#studio-progress')?.hidden,'fresh solid',60000);
      await file(new File([glass.bytes],'glass.sc'));
      await overhead();
      await sample('reopened',near(mixed));
      return id+' upstream';
    }
    if(id==='film'||id==='photo')await file(await image());
    const frame=q('#studio iframe:not([hidden])');
    let r;
    const receive=e=>{if(e.source===frame.contentWindow&&e.data?.upstreamResult)r=e.data.upstreamResult;};
    window.addEventListener('message',receive);
    if(options.chartLanguage){
      check(['word','deck','grid'].includes(id),'--chart-language requires word, deck or grid');
      frame.contentWindow.postMessage({upstreamCheck:id,chartLanguage:true,english:options.english},'*');
      await wait(()=>r,id+' language-specific chart',30000);
      window.removeEventListener('message',receive);
      check(!r.error,id+' insert chart '+r.error);
      const labels=bytes=>{
        const parts=window.fflate.unzipSync(new Uint8Array(bytes));
        const names=Object.keys(parts).filter(n=>/^(word|ppt|xl)\/charts\/chart\d+\.xml$/.test(n));
        check(names.length===1,id+' chart in export '+names.join(' '));
        const xml=new DOMParser().parseFromString(window.fflate.strFromU8(parts[names[0]]),'application/xml');
        return [...xml.getElementsByTagName('*')].filter(n=>['v','t'].includes(n.localName)).map(n=>n.textContent);
      };
      const values=labels(r.original),after=labels(r.switched);
      const title=options.english?'Chart Title':'차트 제목';
      const generated=id==='grid'?[title,options.english?'Axis Title':'축 제목']:
        [title,...(options.english?['Series 1','Q1']:['계열 1','1분기'])];
      check(generated.every(s=>values.includes(s)),id+' chart labels '+JSON.stringify(values));
      check(JSON.stringify(values)===JSON.stringify(after),id+' existing chart text changed with the UI');
      await log('  chart',id,values.join(' · '));
      return id+' generated chart and preserved values';
    }
    if(id==='photo'){
      const probe=async data=>{
        r=null; frame.contentWindow.postMessage({upstreamCheck:id,...data},'*');
        await wait(()=>r,'channel selection',15000);
        await log('channel',JSON.stringify(r).slice(0,350));
        check(!r.error,r.error);return r;
      };
      const composite=async()=>{
        await test({key:String.fromCharCode(96),code:50,control:true});
        await tick(630);
        return (await probe({})).target;
      };
      const off=await probe({mode:'cmyk',legacy:false,focus:true});
      await tick(900);
      check(off.target==='color'&&await composite()==='color','disabled legacy key');
      for(const mode of ['cmyk','lab','grayscale','rgb']){
        const part=await probe({mode,legacy:true,focus:true});
        await tick(700);
        check(part.target===(mode==='grayscale'?'alpha':'color'),mode+' individual channel');
        check(await composite()==='composite',mode+' Control+grave composite');
      }
      await probe({legacy:false});
      removeEventListener('message',receive);
      return 'photo channel shortcuts';
    }
    if(id==='fig'){
      const probe=async params=>{
        r=null;frame.contentWindow.postMessage({upstreamCheck:id,...params},'*');
        await wait(()=>r,'style clipboard',11500);
        await log('FIG',JSON.stringify(r).slice(0,700));check(!r.error,r.error);return r;
      };
      const first=await probe({start:true});
      await tick(1300);await snap('fig-source');
      check(first.work.id!==first.target&&JSON.stringify(first.styles).includes('여름 바다'),'local paint style');
      await test({action:'right',track:[[1010,446],[1010,446]]});await tick(670);await snap('fig-style-menu');
      await test({x:1052,y:501});await tick(760);
      const read=await probe({});
      check(read.copied,'copy the selected style');
      await test({key:'\t',code:48,control:true});await tick(800);
      const target=await probe({});
      check(target.work.id===first.target&&!JSON.stringify(target.styles).includes('여름 바다'),'move to unmodified second file');
      await tick(130);
      const pasted=await probe({paste:true});await snap('fig-target');
      const paintOf=state=>state.styles.filter(style=>style.name==='여름 바다');
      const paint=paintOf(pasted);
      const color=paint[0]?.paints?.[0]?.color;
      check(pasted.handled&&pasted.hasStyle&&pasted.work.id===target.work.id&&paint.length===1,'paste style definition');
      check(color&&[color.r,color.g,color.b,color.a].map(v=>Math.round(255*v)).join(',')==='19,125,168,255','paste preserves exact RGBA');
      await test({key:'z',code:6,command:true});await tick(630);
      const undone=await probe({});
      check(undone.work.id===target.work.id&&JSON.stringify(undone.styles)===JSON.stringify(target.styles),'undo pasted style in target');
      await test({key:'\t',code:48,control:true,shift:true});await tick(710);
      const source=await probe({});
      check(source.work.id===first.work.id&&JSON.stringify(first.styles)===JSON.stringify(source.styles),'paste and undo leave original style unchanged');
      return 'Style copy, tab switch, exact RGBA paste, undo and original file';
    }
    if(id==='pdf'){
      const probe=async params=>{
        r=null;frame.contentWindow.postMessage({upstreamCheck:id,...params},'*');
        await wait(()=>r,'pdf clipboard',11000);
        await log('PDF',JSON.stringify(r));check(!r.error,r.error);return r;
      };
      if(options.pdfForm){
        await file(new File([await (await fetch('/fields.pdf')).arrayBuffer()],'첫 쪽과 마지막 쪽 확인란.pdf',{type:'application/pdf'}));
        await tick(670);await probe({action:'form.prepare'});await tick(910);
        const point=(view,shift=false)=>{
          const [x,y,w,h]=view.pageRect;
          const box=frame.getBoundingClientRect();
          return test({x:box.x+x+47*w/300,y:box.y+y+103*h/400,shift});
        };
        const initial=await probe({view:true});
        await snap('pdf-fields-initial');
        check(initial.page===1&&initial.pages===3,'three page form opens on page one');
        await point(initial);await tick(540);
        const picked=await probe({view:true});
        check(picked.selectedFields===1,'first checkbox selected in prepare mode');
        let scrolled=picked;
        for(let i=0;i<3&&scrolled.page!==3;i++)scrolled=await probe({wheel:210,view:true});
        await snap('pdf-fields-scroll');
        check(scrolled.page===3&&scrolled.selectedFields===1&&!scrolled.firstPageVisible,'first field selection survives scrolling');
        await point(scrolled,true);await tick(520);
        const both=await probe({view:true});await snap('pdf-fields-both');
        check(both.selectedFields===2,'shift selects across pages');
        await test({key:'\uf703',code:124});await tick(540);
        const after=await probe({view:true});
        check(after.dirty&&after.after!==both.after,'right arrow moves both checked fields');
        const checkFields=async expectedX=>{
          const result=await exportTo('pdf');
          const savedForm=await window.PDFLib.PDFDocument.load(result.bytes);
          check(savedForm.getPageCount()===3,'prepare preserves all pages');
          for(const [i,name] of ['first','second'].entries()){
            const widgets=savedForm.getForm().getCheckBox(name).acroField.getWidgets();
            const box=widgets[0].getRectangle();
            await log('  saved checkbox',name,JSON.stringify(box));
            check(widgets.length===1&&Math.abs(box.x-expectedX)<.001&&Math.abs(box.y-289.5)<.001
              &&Math.abs(box.width-15)<.001&&Math.abs(box.height-15)<.001,'saved bounds for '+name);
            check(savedForm.getPage(2*i).node.Annots()?.asArray().some(ref=>savedForm.context.lookup(ref)===widgets[0].dict),'checkbox stayed on its original page');
          }
        };
        await checkFields(40.5);
        await test({key:'z',code:6,command:true});await tick(640);
        await checkFields(39.5);
        await test({key:'Z',code:6,command:true,shift:true});await tick(640);
        await checkFields(40.5);
        window.removeEventListener('message',receive);
        return 'PDF form fields on separate pages, offscreen selection, nudge, undo and redo';
      }
      await file(new File([await (await fetch('/picture.pdf')).arrayBuffer()],'그림 문서.pdf',{type:'application/pdf'}));
      await tick(520);await snap('pdf-image-source');
      await test({x:611,y:463});await tick(490);await snap('pdf-image-pick');
      const clip=await probe({clip:true});
      await tick(690);await snap('pdf-image-paste');
      check(clip.copyable&&clip.copied&&clip.after!==clip.before&&clip.dirty&&clip.pages===3,'image copy and paste');
      const checkImages=async()=>{
        const {PDFDocument,PDFName,PDFRawStream,PDFArray,decodePDFRawStream}=window.PDFLib;
        const output=await exportTo('pdf');
        const pdf=await PDFDocument.load(output.bytes);
        check(pdf.getPageCount()===3,'copy keeps all pages');
        for(const [pageIndex,page] of pdf.getPages().entries()){
          const data=page.node.Contents();
          const streams=data instanceof PDFArray?data.asArray():[data];
          const content=streams.map(item=>new TextDecoder().decode(decodePDFRawStream(
            pdf.context.lookup(item,PDFRawStream)
          ).decode())).join('\n');
          const resources=page.node.Resources().lookup(PDFName.of('XObject'));
          const draws=[...content.matchAll(/\/([^\s]+)\s+Do\b/g)].map(m=>m[1]);
          check(draws.length===(pageIndex===0?2:0),'image count on page '+(pageIndex+1));
          if(pageIndex===0){
            check(new Set(draws).size===2&&draws.every(key=>resources.lookup(PDFName.of(key),PDFRawStream).dict
              .get(PDFName.of('Subtype'))?.toString()==='/Image'),'both image references resolve');
            check(content.includes('1 0 0 1 110 360 cm')&&content.includes('208 0 0 208 0 0 cm'),'source image transform unchanged');
            check(/128 0 0 128 \d+(\.\d+)? \d+(\.\d+)? cm \/[^ ]+ Do/.test(content),'inserted image retains its own dimensions');
          }
        }
      };
      await checkImages();
      const undo=await probe({action:'edit.undo'});await tick(450);
      check(undo.before!==undo.after,'image undo');
      const bytes=await (await fetch('/picture.png')).arrayBuffer();
      const bitmap=await probe({picture:bytes});await tick(610);await snap('pdf-event-paste');
      check(bitmap.accepted&&bitmap.before!==bitmap.after&&bitmap.pages===3,'picture from a paste event');
      await checkImages();
      window.removeEventListener('message',receive);
      return 'PDF copy, local paste, undo, paste event and two exports';
    }
    if(id==='word'){
      const wordStyle=new Uint8Array(await (await fetch('/style.docx')).arrayBuffer());
      frame.contentWindow.postMessage({upstreamCheck:id,wordStyle},'*');
      await wait(()=>r,'word style',12000);
      check(!r.error,r.error);
      const files=window.fflate,ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      for(const [i,[bytes,txt]] of r.saved.entries()){
        const style=files.unzipSync(bytes)['word/styles.xml'];
        const doc=new DOMParser().parseFromString(files.strFromU8(style),'application/xml');
        const review=[...doc.getElementsByTagNameNS(ns,'style')].find(el=>el.getAttributeNS(ns,'styleId')==='Review');
        const indent=review?.getElementsByTagNameNS(ns,'tblInd')[0]?.getAttributeNS(ns,'w');
        await log('word metadata '+(i+1),indent,JSON.stringify(txt.slice(0,77)));
        check(indent==='720','DOCX table style indent');
        check(txt.replaceAll('\r','').startsWith('i.\t서울\nii.\t부산\niii.\t대전\ni.\t인천\n★\t검토\n'),'TXT bullets and numbering');
      }
      r=null;
    }
    if(id==='grid'){
      const files=window.fflate, sheet='xl/worksheets/sheet1.xml';
      const post=async params=>{
        r=null;frame.contentWindow.postMessage({upstreamCheck:id,...params},'*');
        await wait(()=>r,'grid format',12000);
        check(!r.error,r.error);return r;
      };
      const fill=await post({fillAtDestination:true});
      const xmlCells=raw=>{
        const doc=new DOMParser().parseFromString(files.strFromU8(files.unzipSync(raw)[sheet]),'application/xml');
        return Array.from(doc.querySelectorAll('c')).filter(c=>c.querySelector('f')).map(c=>[
          c.getAttribute('r'),c.querySelector('f').textContent,c.querySelector('v')?.textContent
        ]).sort();
      };
      const first=xmlCells(fill.original),moved=xmlCells(fill.edited);
      await log('grid fill',JSON.stringify([fill.first,fill.reopened,fill.changed,fill.moved,first,moved]));
      for(const row of [fill.first,fill.reopened])
        check(String(row)==='=M5*N5,=M6*N6,3000,4500,7500','explicit fill keeps the first formula at O5');
      for(const row of [fill.changed,fill.moved])
        check(String(row)==='=M9*N9,=M10*N10,3000,5000,8000','total follows a moved fill across saves');
      check(JSON.stringify(first)===JSON.stringify([['O5','M5*N5','3000'],['O6','M6*N6','4500'],['P5','SUM(O5:O6)','7500']]),'original cached formula values');
      check(JSON.stringify(moved)===JSON.stringify([['O10','M10*N10','5000'],['O9','M9*N9','3000'],['P5','SUM(O9:O10)','8000']]),'moved cached formula values');
      const formulas=await post({namedAreas:true});
      await log('grid named references',JSON.stringify(formulas));
      check(String(formulas.before)==='2107,2107,2106,2107,2457,4212','named ranges at the area limit');
      check(String(formulas.after)==='2108,2108,2107,2110,2459,4214','name dependencies after edits');
      check(String(formulas.reopened)===String(formulas.after),'named references after xlsx round trip');
      const {original,chart,before,after,miss,same,redone}=await post({settings:true});
      const xml=files.strFromU8(files.unzipSync(chart)['xl/charts/chart1.xml']);
      const style=xml.match(/<(?:c:)?style\b[^>]*?val="(\d+)"/)?.[1];
      const xlsx=files.unzipSync(original);
      const withHeight=files.strFromU8(xlsx[sheet]).replace(/<row r="2"/,'<row ht="45" customHeight="0" r="2"');
      xlsx[sheet]=files.strToU8(withHeight);
      const heights=(await post({roundTrip:files.zipSync(xlsx)})).heights.map(raw=>{
        const root=new DOMParser().parseFromString(files.strFromU8(files.unzipSync(raw)[sheet]),'application/xml');
        return Number(root.querySelector('row[r="2"]')?.getAttribute('ht'));
      });
      await log('grid settings',JSON.stringify({before,after,miss,same,redone,style,heights}));
      check(JSON.stringify(before)===JSON.stringify(after)&&miss.replaced===0&&same.replaced===0&&redone===200,'no-op Replace cleared Redo');
      check(style==='48','XLSX chart style changed');
      check(heights.slice(0,-1).every(h=>h===45)&&heights.at(-1)!==45,'row height changed during alignment');
      const parse=bytes=>new DOMParser().parseFromString(files.strFromU8(bytes||new Uint8Array()),'application/xml');
      const fixture=new Uint8Array(await (await fetch('/metadata.xlsx')).arrayBuffer());
      const {saved:roundTrips}=await post({metadata:fixture});
      check(roundTrips.length===2,'two XLSX rewrites');
      for(const [i,bytes] of roundTrips.entries()){
        const z=files.unzipSync(bytes),get=path=>parse(z['xl/'+path+'.xml']);
        const drawing=get('drawings/drawing1'),first=(node,key)=>node.getElementsByTagNameNS('*',key)[0];
        const vector=first(drawing,'svgBlip')?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');
        const target=Array.from(parse(z['xl/drawings/_rels/drawing1.xml.rels']).querySelectorAll('Relationship')).find(e=>e.getAttribute('Id')===vector)?.getAttribute('Target');
        const vectorPath=target&&new URL(target,'https://example.invalid/xl/drawings/drawing1.xml').pathname.substring(1);
        const styles=get('styles');
        const custom=Object.fromEntries(Array.from(styles.querySelectorAll('numFmts numFmt'),node=>[node.getAttribute('numFmtId'),node.getAttribute('formatCode')]));
        const xf=Array.from(styles.querySelectorAll('cellXfs xf'),node=>node.getAttribute('numFmtId')||'0');
        const num=Array.from({length:8},(_,i)=>xf[Number(get('worksheets/sheet1').querySelector('c[r="F'+(i+1)+'"]')?.getAttribute('s'))]);
        const names=Object.keys(z).filter(path=>/^xl\/tables\/table\d+\.xml$/.test(path)).sort().map(path=>parse(z[path]).documentElement.getAttribute('displayName'));
        const fx=get('worksheets/sheet1').querySelector('c[r="D2"] f')?.textContent;
        const name=first(drawing,'cNvPr')?.getAttribute('name');
        const svg=!!vectorPath&&!!z[vectorPath]&&files.strFromU8(z[vectorPath])===files.strFromU8(files.unzipSync(fixture)['xl/media/header.svg']);
        await log('grid metadata '+(i+1),JSON.stringify({name,svg,fx,names,num}));
        check(name==='판매량 요약 그림'&&svg,'XLSX picture name or vector missing');
        check(fx==='SUM(_xlfn.BYROW($A$1:$B$2,_xleta.SUM))','XLSX named formula argument '+fx);
        check(names.join(',')==='A_b4,A_b,A_b2','XLSX table collision '+names);
        check(num.slice(0,4).join(',')==='37,38,39,40'&&num.slice(4).map(id=>custom[id]).join('|')==='#,##0 ;(#,##0)|#,##0 ;[Red](#,##0)|#,##0.00;(#,##0.00)|#,##0.00;[Red](#,##0.00)','XLSX custom number format lost');
      }
      const {pictures,tables}=await post({linkedTable:new Uint8Array(await (await fetch('/query.xlsx')).arrayBuffer())});
      const saved=pictures.map(([moved,value,bytes])=>{
        const cells=parse(files.unzipSync(bytes)[sheet]);
        return [moved,value,...['B2','D2'].map(c=>cells.querySelector('c[r="'+c+'"]')?.hasAttribute('vm')||false)];
      });
      const bindings=tables.map(bytes=>{
        const z=files.unzipSync(bytes);
        const cols=Array.from(parse(z['xl/tables/table1.xml']).querySelectorAll('tableColumn'));
        const q=Object.keys(z).find(k=>/^xl\/queryTables\/[^/]+\.xml$/.test(k));
        if(!q)return [];
        const fields=Array.from(parse(z[q]).querySelectorAll('queryTableField'));
        return fields.map(f=>cols.findIndex(c=>c.getAttribute('queryTableFieldId')===f.getAttribute('id')&&c.getAttribute('id')===f.getAttribute('tableColumnId')));
      });
      await log('grid picture source and query columns',JSON.stringify({saved,bindings}));
      check(saved[0][0]&&!saved[0][2]&&saved[0][3],'unchanged picture cut failed');
      check(!saved[1][0]&&saved[1][1]==='대상 유지'&&saved[1][2]&&!saved[1][3],'replacement picture overwrote a different cell');
      check(JSON.stringify(bindings)==='[[0,2,3],[0,2],[0,2]]','bound table lost a query field after moving columns');
      r=null;
    }
    frame.contentWindow.postMessage({upstreamCheck:id},'*');
    await wait(()=>r,'probe '+id,18000);
    window.removeEventListener('message',receive);
    await snap(id+'-upstream');
    await log(id+' upstream probe',JSON.stringify(r));
    check(!r.error,r.error);
    if(id==='word'){
      check(r.before==='기존 메모'&&r.limit&&r.unchanged&&r.edited==='작업\n확인'&&r.undo,'comment content or undo');
      check(r.reopened.length===1&&r.reopened[0]==='한글\n메모','DOCX hard line break');
    }else if(id==='grid'){
      const before=r;
      r=null;window.addEventListener('message',receive);
      await test({key:'\r',code:36});await tick(600);
      frame.contentWindow.postMessage({upstreamCheck:id,afterEnter:true},'*');
      await wait(()=>r,'check closed workbook',4000);window.removeEventListener('message',receive);
      await log('grid Enter after close',JSON.stringify(r));before.closedAfter=r;r=before;
      check(r.closedAfter[0][0]==='보존','Enter after closing the source overwrote the cell');
      for(const item of ['source','child','target','anchor']){
        check(r[item].stable&&r[item].error,'partial array move was not blocked '+item);
      }
      check(r.drag&&r.afterDrag[2][3]===46&&r.afterDrag[0][6]===101,'drag split array');
      check(r.copied===101&&r.cleared&&r.sourceNow[5]===null&&r.sourceNow[6]===432,'stale clipboard');
      check(!r.whole.error&&!r.whole.stable&&r.whole.after[2][7]===46,'whole array failed');
    }else if(id==='deck'){
      const start=r,shape=r.shape,p=[641,374],q=[716,425],end=[762,463];
      const info=async(name,history,typing)=>{
        r=null;window.addEventListener('message',receive);
        frame.contentWindow.postMessage({upstreamCheck:id,shape,history,typing},'*');
        await wait(()=>r,'slide position '+name,4500);window.removeEventListener('message',receive);
        await log(name,JSON.stringify(r));check(!r.error,r.error);
        await snap(id+'-'+name);return JSON.stringify(r.bounds);
      };
      const mouse=async(action,...track)=>{await test({track,action});await tick(240);};
      const initial=JSON.stringify(start.bounds);
      await test({x:p[0],y:p[1]});await tick(200);
      await mouse('move',q,end);
      const hover=await info('hover');
      // Clicking an already selected rectangle can enter text editing.
      await test({key:'\u001b',code:53});await tick(250);
      await mouse('hold',p,[666,390],q);
      const live=await info('moving');
      await test({key:'\u001b',code:53});await tick(220);
      const escaped=await info('escaped');
      await mouse('release',end);
      const after=await info('released');
      await mouse('drag',p,[662,392],q,q);
      const moved=await info('moved');
      const undone=await info('undone','edit.undo');
      await mouse('rapid',p,[662,392],q,q);
      const rapid=await info('rapid');
      check(initial===hover,'hover moved shape');
      check(live!==initial,'shape did not move during drag');
      check(escaped===initial&&after===initial,'Esc did not cancel the drag');
      check(moved!==initial&&undone===initial,'normal drag and undo');
      check(rapid===moved,'rapid drag changed destination');
      await info('typing',null,'start');await tick(400);
      check(r.text==='한글 파일','could not edit slide text');
      await test({key:'\uf702',code:123,option:true});await tick(220);
      await test({key:'x',code:7});await tick(250);
      await info('word-left',null,'read');
      check(r.text==='한글 x파일','Option+Left did not move one word: '+r.text);
      await test({key:'\uf702',code:123,command:true});await tick(220);
      await test({key:'y',code:16});await tick(250);
      await info('line-start',null,'read');
      check(r.text==='y한글 x파일','Command+Left did not move to start: '+r.text);
      await test({key:'\u001b',code:53});await tick(320);
      await info('copy',null,'copy');
      check(r.marker&&r.noStale&&r.after===r.before+1&&r.pasted,'paste must use the current clipboard');
      check(r.copied.preset==='ellipse'&&r.pasted.preset===r.copied.preset&&r.copied.kind===r.pasted.kind
        &&r.copied.box[2]===r.pasted.box[2]&&r.copied.box[3]===r.pasted.box[3]&&!r.pasted.text,
        'pasting an empty ellipse must retain its type and size');
      check(r.undone&&r.redone,'undo and redo of empty ellipse paste');
      check(r.external.length===1&&r.external[0]==='다른 앱에서 복사한 글','external text was replaced by a stale shape');
    }else if(id==='film'){
      check(r.out[0]===null&&r.out[1]>0&&r.in[0]>r.out[1]&&r.in[1]===null,'late in point');
      check(r.undo.join()===r.out.join()&&r.redo.join()===r.in.join(),'atomic undo/redo');
      check(r.early[0]===null&&r.early[1]>0&&r.early[1]<r.in[0],'early out point');
      check(r.equal[0]===r.equal[1]&&r.equal[0]===r.early[1],'equal points');
    }else{
      for(const [name,want] of Object.entries({first:34,outside:34,toOutside:24,toInside:10})){
        const [zoom,x,y]=r[name];
        check(Math.abs(zoom-1)<.0001&&Math.abs(x)<.1&&Math.abs(y-want)<.1,'shift wheel '+name);
      }
    }
    return id+' upstream';
  }
  if(options.paintBake){
    check(options.native&&options.coverage&&options.screens&&options.only.join(' ')==='texture','--paint-bake requires STUDIO_SNAPSHOTS and texture');
    await click('[data-studio="texture"]');
    const ready=()=>q('#studio-progress')?.hidden&&!q('#studio-save')?.disabled;
    await wait(ready,'texture launch',85000);
    await tick(1360);
    const title=()=>q('#studio .studio-caption-text').textContent;
    const shot=async name=>{await snap('texture-bake-'+name);await log('texture',name,title(),state());};
    const at=async(x,y)=>{await test({x,y});await tick(730)};
    await test({panelWidth:1600,panelHeight:900});
    await tick(830);
    await shot('clean');
    const {fixture}=window.studioEvidence;
    const size=options.paintSmall?64:256;
    let project;
    const capture=async label=>{
      const data=await exportTo('tcraft');
      project=data;
      const entries=window.fflate.unzipSync(new Uint8Array(data.bytes),{filter:f=>/^baked\/.*\.bin$/.test(f.name)});
      const keys=Object.keys(entries).sort();
      await log('  baked',label,keys.length,keys[0],keys.at(-1),keys.reduce((n,k)=>n+entries[k].length,0));
      return entries;
    };
    const checkMenus=async busy=>{
      const ch=new MessageChannel();
      const probe=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('no painting menu response')),10000);
        ch.port1.onmessage=({data})=>{clearTimeout(timer);ch.port1.close();resolve(data);};
        frame.contentWindow.postMessage('test:paintingMenus','*',[ch.port2]);
      });
      await log('  painting menus',JSON.stringify(probe));
      const {messages,before,after,duplicate}=probe;
      check(!probe.error&&before.active&&before.baking===busy&&JSON.stringify(before)===JSON.stringify(after),
        'file menu changed the project before the host replied');
      const expected=busy?['pick']:['save-as','save-as','save-project','pick','close'];
      check(JSON.stringify(messages)===JSON.stringify(expected),'unexpected file menu requests '+JSON.stringify(probe));
      if(busy)check(duplicate&&duplicate!=='accepted'&&/bake|bak[ie]ng|베이크/i.test(duplicate),'duplicate bake was not blocked');
      await tick(170);
      check(frame.isConnected&&saved.length===count,'unexpected close or file download');
    };
    const bake=async size=>{
      await log('  run synchronous control',size);
      await fixture('bake.run',{ts:'all',cpu:true,patch:{common:{resolution:'R'+size}}});
      await tick(510);
      return capture('reference '+size);
    };
    if(options.paintReference){
      const maps=await bake(size);
      check(Object.keys(maps).length===14,'control failed to produce 14 maps');
      return 'texture reference';
    }
    if(options.paintSearch){
      await select('bake.run');
      await tick(360);
      await shot('palette');
      const target=options.english?'Open Bake Mode':'베이크 모드 열기';
      const button=all('#studio-detail button').find(b=>b.textContent===target);
      check(button,'missing '+target+' '+q('#studio-detail').innerText.slice(0,240));
      await click(button);
      await wait(()=>!q('#studio-palette[open]')&&ready(),'open settings from command search');
    }else await test({key:'\uf70b',code:100});
    await tick(940);
    await shot('settings');
    if(options.paintSmall){
      await at(430,184);
      await at(338,240);
      await shot('small');
    }else{
      check(!title().includes('*'),'changing to bake mode dirtied the sample');
    }
    const frame=q('#studio iframe:not([hidden])'),start=performance.now(),count=saved.length;
    await test({x:818,y:847});
    await wait(()=>!ready(),'bake did not start',9600);
    await shot('start');
    if(!options.paintSmall){
      await click('.studio-tab-x');
      await tick(210);
      check(!ready()&&frame.isConnected&&!q('#studio-confirm[open]')&&saved.length===count,
        'the close action interrupted a bake or exported partial work');
      await shot('close-guard');
    }
    if(options.paintMenus)await checkMenus(true);
    if(options.paintCancel||options.paintCancelButton){
      if(options.paintCancelButton)await test({x:1049,y:847});
      else await test({key:'\u001b',code:53});
      await wait(ready,'cancel baking',12500);
      if(options.paintMenus)await checkMenus(false);
      await shot('canceled');
      const maps=await capture('canceled');
      check(Object.keys(maps).length<14,'cancel was ignored');
      return 'texture interrupted safely';
    }
    await wait(ready,'bake never finished',225000);
    if(options.paintMenus)await checkMenus(false);
    await shot('result');
    check(title().includes('*')&&frame.isConnected&&saved.length===count,'finished bake was not marked as modified');
    await log('  time to bake',size,Math.round(performance.now()-start));
    await click('.studio-tab-x');
    await wait(()=>q('#studio-confirm[open]'),'check before closing');
    await shot('confirm');
    await click('#studio-confirm button[value=stay]');
    await wait(()=>!q('#studio-confirm[open]'),'cancel close');
    const rendered=await capture('manual');
    check(Object.keys(rendered).length===14,'missing maps after baking');
    await file(new File([project.bytes],'금속 구체.tcraft'));
    await wait(ready,'load project',53000);
    await shot('reopened');
    const reread=await capture('reopened');
    check(Object.keys(reread).length===14&&Object.entries(rendered).every(([k,b])=>
      reread[k]?.length===b.length&&b.every((v,i)=>reread[k][i]===v)),'baked bytes differ after reload');
    return 'texture paint and bake';
  }
  if(options.materialPreview){
    const {fixture,current}=window.studioEvidence;
    await click('[data-studio="material"]');
    await wait(()=>q('#studio-progress')?.hidden,'start material',85000);
    await tick(900);
    const region=[316,519,164,149],capture=label=>test({snapshot:'material-'+label,region});
    const delta=(a,b)=>a.reduce((n,v,i)=>n+Number(v!==b[i]),0);
    const settled=async label=>{
      const start=performance.now();
      let s=await current(),polls=0;
      while(s.render3dBusy&&performance.now()-start<81000){
        polls++;
        await tick(130);
        s=await current();
      }
      check(s.render3dBusy===false&&s.render3dFrames>0,'preview did not finish '+label);
      await tick(380);
      await log('  settled',label,polls,Math.round(performance.now()-start),s.render3dFrames,s.render3dMs.toFixed(1));
      const still=await capture(label);
      // A finished job can leave its draft in WebKit's front buffer until
      // the next input. A harmless hover must not reveal a different image.
      await test({action:'move',track:[[325,644],[326,643],[325,644],[326,643],[325,644]]});
      await tick(460);
      const moved=await capture('hover-'+label);
      const drift=delta(still,moved);
      await log('  hover pixels',label,drift);
      check(drift<60,'material preview was stale before hover '+label);
      return still;
    };
    // Measure the longest pause in the page event loop. No snapshot or
    // output encoding during that interval. Compilation is already done.
    const measure=async (label,action)=>{
      const start=performance.now();
      let previous=start,gap=0;
      const heartbeat=()=>{const now=performance.now();gap=Math.max(gap,now-previous);previous=now};
      const timer=setInterval(heartbeat,24);
      try{
        await action();
        await tick(310);
        const info=await current();
        heartbeat();
        await log('  gesture',label,'span',Math.round(performance.now()-start),'max',Math.round(gap),'busy',String(info.render3dBusy));
        return {gap,pending:info.render3dBusy};
      }finally{clearInterval(timer)}
    };
    const create=()=>fixture('file.new',{name:'Surface',newPackage:true,template:'pbr',size:64});
    const turn=async yaw=>{
      const view=await fixture('view.3d',{yaw,pitch:58,samples:8});
      check(view?.yaw===yaw&&view.pitch===58&&view.samples===8,'camera or sampling changed');
    };
    const initial=await measure('new',create);
    const draft=await capture('draft');
    const full=await settled('full');
    const rotated=await measure('turn',()=>turn(6));
    const turned=await settled('turned');
    const firstDelta=delta(full,turned);
    await log('  preview pixels',new Set(draft).size,delta(draft,full),'turned',firstDelta,full.length);
    const interrupted=await measure('second',()=>turn(133));
    const returned=await measure('return',()=>turn(6));
    const back=await settled('returned');
    await log('  return pixels',delta(turned,back));
    check(full.length>9000&&firstDelta>1100,'view not redrawn');
    check(new Set(draft).size>30&&delta(draft,full)>100,'empty material preview');
    check(delta(turned,back)<60,'stale material frame after interruption');
    check(interrupted.pending===true,'did not interrupt an in-flight render');
    check([initial,rotated,interrupted,returned].every(x=>x.gap<1100),'blocked preview');
    return 'material preview and interruption';
  }
  if(options.fontSample){
    const id=options.only[0],{fixture}=window.studioEvidence,phrase='한글 값';
    check(options.only.length===1&&['solid','fig','cad','vector','design','texture','light','pdf','ani','film','effect'].includes(id),'one editor for --font-sample');
    await click('[data-studio="'+id+'"]');
    const ready=()=>q('#studio-progress')?.hidden&&!q('#studio-save')?.disabled;
    await wait(()=>q('#studio-progress')?.hidden,'font sample '+id,85000);
    await tick(900);
    // The document's text can be correct while its visible appearance
    // contains only question marks. Read the saved file in a second renderer.
    const pdfText=async(out,label,note=false)=>{
      const pdf=await import('/font-proof/pdf.mjs');
      pdf.GlobalWorkerOptions.workerSrc='/font-proof/pdf.worker.mjs';
      const options={
        data:new Uint8Array(out.bytes).slice(),
        cMapUrl:location.origin+'/pdfjs/cmaps/',cMapPacked:true,
        standardFontDataUrl:location.origin+'/pdfjs/standard_fonts/',
        wasmUrl:location.origin+'/pdfjs/wasm/',
        useSystemFonts:false,isEvalSupported:false
      };
      const task=pdf.getDocument(options);
      try{
        const doc=await task.promise;
        check(doc.numPages>0,'no PDF page');
        const page=await doc.getPage(1);
        const content=note?(await page.getAnnotations()).filter(a=>a.subtype==='FreeText').map(a=>a.contentsObj?.str).join(''):
          (await page.getTextContent()).items.map(item=>item.str??'').join('');
        await log('  PDF text',label,JSON.stringify(content).slice(0,64));
        check(content.normalize('NFC').replace(/\s/g,'')===phrase.replace(/\s/g,''),label+' text not extractable');
        const viewport=page.getViewport({scale:4}),canvas=document.createElement('canvas');
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        const canvasContext=canvas.getContext('2d');
        await page.render({canvas,canvasContext,viewport,annotationMode:pdf.AnnotationMode.ENABLE}).promise;
        const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        canvas.width=canvas.height=0;
        const bytes=await png.arrayBuffer();
        await saveArtifact({bytes},'proof-'+label+'.png');
        await checkHangul(bytes,label,(r,g,b,a)=>a>190&&Math.max(r,g,b)<132);
      }finally{await task.destroy();}
    };
    if(['ani','film','effect'].includes(id)){
      // Preserve advance widths and the space while exchanging the outer glyphs.
      const swapped='값글 한',frames=[];
      const ink=id==='ani'?(r,g,b,a)=>a>128&&b>r+70:(r,g,b,a)=>a>128&&Math.min(r,g,b)>135;
      if(id==='ani'){
        await run('doc.set_stage',{width:640,height:360,fps:12});
        for(const text of [phrase,swapped]){
          if(frames.length)await fixture('file.new',{width:640,height:360,fps:12});
          await run('ani.fly',{text,frames:16,size:48,rise:42});
          const output=await exportTo('png');
          check(await dimensions(output)==='640x360','animation frame');
          frames.push(output.bytes);
        }
      }else{
        // Sample the program/composition monitor, away from layer names and
        // project thumbnails. Deselect to exclude transform handles.
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        canvas.width=640;canvas.height=360;
        ctx.fillStyle='#173762';ctx.fillRect(0,0,640,360);
        await file(new File([await new Promise(r=>canvas.toBlob(r))],'바탕.png',{type:'image/png'}));
        if(id==='film'){
          await run('film.assemble');
          await run('graphics.newText',{text:phrase,size:64,seconds:1});
          await fixture('playhead.set',{seconds:.4});
        }else await run('effect.title',{text:phrase,width:640,height:360});
        const region=id==='film'?[540,142,210,88]:[496,220,210,88];
        canvas.width=region[2];canvas.height=region[3];
        for(const stage of ['original','swapped']){
          if(stage==='swapped'){
            if(id==='film')await fixture('graphics.set',{props:{text:swapped}});
            else await fixture('layer.setText',{layer:'#1',text:swapped});
          }
          await fixture('edit.deselectAll');
          await tick(1150);
          const pixels=await test({snapshot:id+'-'+stage,region});
          const image=ctx.createImageData(canvas.width,canvas.height);
          check(pixels.length*4===image.data.length,'monitor dimensions');
          for(let i=0;i<pixels.length;i++)image.data.set([pixels[i]>>16,pixels[i]>>8&255,pixels[i]&255,255],4*i);
          ctx.putImageData(image,0,0);
          const bytes=await (await new Promise(r=>canvas.toBlob(r))).arrayBuffer();
          await saveArtifact({bytes},id+'-ink'+stage+'.png');
          frames.push(bytes);
        }
      }
      await checkHangul(frames[0],id,ink,id==='ani'?48:0);
      // Three equal-advance syllables and one space: the outer glyphs take
      // just under 30% each. Compare strokes, not PNG size or changing UI.
      const glyphs=async bytes=>{
        const bmp=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        const w=canvas.width=bmp.width,h=canvas.height=bmp.height;
        ctx.drawImage(bmp,0,0);bmp.close();
        const data=ctx.getImageData(0,0,w,h).data,points=[];
        let left=w,right=-1;
        for(let i=0;i<data.length;i+=4)if(ink(data[i],data[i+1],data[i+2],data[i+3])){
          const p=i/4;points.push(p);left=Math.min(left,p%w);right=Math.max(right,p%w);
        }
        const edge=Math.round((right-left+1)*.30),groups=[[],[],[]];
        for(const p of points)groups[p%w-left<edge?0:right-p%w<edge?2:1].push(p);
        check(groups.every(g=>g.length>20),id+' empty glyph');
        return groups.map(g=>{
          const start=g.reduce((min,p)=>Math.min(min,p%w),w);
          return new Set(g.map(p=>p-start));
        });
      };
      const [a,b]=await Promise.all(frames.map(glyphs));
      const overlap=(p,q)=>Math.max(...[-2,-1,0,1,2].map(dx=>{
        let same=0;for(const i of p)if(q.has(i+dx))same++;
        return 2*same/(p.size+q.size);
      }));
      const moved=a.map((p,i)=>overlap(p,b[2-i])),fixed=a.map((p,i)=>overlap(p,b[i]));
      await log('  swapped glyphs',id,...[moved,fixed].map(scores=>scores.map(v=>v.toFixed(3)).join(',')));
      check(moved.every(v=>v>.65)&&[0,2].every(i=>moved[i]>fixed[i]+.05),id+' wrong title order');
      return 'Korean motion title';
    }
    if(id==='light'){
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      canvas.width=800;canvas.height=400;
      ctx.fillStyle='#172d47';ctx.fillRect(0,0,800,400);
      await file(new File([await new Promise(res=>canvas.toBlob(res))],'글꼴.png',{type:'image/png'}));
      await run('light.balance',{exposure:.1});
      const n=saved.length;
      const frame=q('#studio iframe:not([hidden])');
      const result=await new Promise((resolve,reject)=>{
        const ch=new MessageChannel();
        const timer=setTimeout(()=>reject(Error('no watermark response')),20000);
        ch.port1.onmessage=({data})=>{clearTimeout(timer);ch.port1.close();resolve(data)};
        frame.contentWindow.postMessage('test:watermark','*',[ch.port2]);
      });
      await log('  watermark',JSON.stringify(result)?.slice(0,480));
      check(!result.error,'watermark writer '+result.error);
      await wait(()=>saved.length===n+3,'watermark download',14600);
      await snap('light-fonts');
      const marks=saved.slice(n).sort((a,b)=>a.name.localeCompare(b.name));
      for(const [i,m] of marks.entries())await saveArtifact(m,'light-watermark'+i+'.png');
      const a=new Uint8Array(marks[0].bytes),b=new Uint8Array(marks[1].bytes);
      check(a.length!==b.length||a.some((x,i)=>b[i]!==x),'swapping Hangul had no effect on watermark');
      await checkHangul(a,'watermark',(r,g,b)=>Math.min(r,g,b)>152);
    }else if(id==='pdf'){
      const note=options.pdfNote;
      const tag=note?'note':'body';
      const shot=async phase=>{await tick(710);await snap('pdf-'+tag+'-'+phase)};
      await fixture('page.blank',{count:1,width:210,height:297});
      await shot('blank');
      await fixture(note?'comment.freetext':'edit.text');
      await shot('tool');
      if(note)await test({action:'drag',track:[[492,332],[540,350],[600,373],[650,391],[715,391],[715,391]]});
      else await test({x:492,y:332});
      await tick(600);
      await test({compose:phrase,commit:true});
      await shot('typed');
      await test(note?{x:529,y:468}:{x:659,y:523});
      await tick(670);
      await test({key:'\u001b',code:53});
      await shot('committed');
      const out=await exportTo('pdf');
      await pdfText(out,tag,note);
      await file(new File([out.bytes],'수정본.pdf',{type:'application/pdf'}));
      await shot('reopened');
      await pdfText(await exportTo('pdf'),tag+'2',note);
    }else if(id==='cad'){
      await run('drawing');
      await fixture('mtext',{at:[20,150],text:phrase,height:20,width:145});
      await fixture('zoom.extents');
      await tick(980);
      await snap('cad-fonts');
      await exportTo('dxf');
    }else if(id==='design'){
      await run('file.new');
      const item=await fixture('frame.create',{content:'text',text:phrase,rect:[52,50,490,140]});
      check((await fixture('story.get',{frame:item.id})).text===phrase,'wrong layout text');
      await tick(780);
      await snap('design-fonts');
      const initial=await exportTo('pdf');
      const prefs=await fixture('document.preferences',{glyphFallback:true});
      await log('  design fallback',JSON.stringify(prefs).slice(0,143));
      await tick(630);
      await snap('design-fallback');
      const explicit=await exportTo('pdf');
      await pdfText(explicit,'fallback');
      await pdfText(initial,'design');
    }else if(id==='vector'){
      await run('file.new',{width:320,height:180});
      await fixture('text.create',{x:55,y:110,text:phrase});
      await tick(780);
      await snap('vector-fonts');
      await exportTo('png');
    }else if(id==='texture'){
      await run('viewport.frame');
      const fonts=await fixture('text.fonts');
      await log('  text fonts',JSON.stringify(fonts).slice(0,440));
      const stamp=await fixture('resource.text',{text:phrase,size:80,name:'Hangul'});
      const ascii=await fixture('resource.text',{text:'AB cd 42',size:80,name:'Basic'});
      const mono=await fixture('resource.text',{text:'AB cd 42',size:80,name:'Mono',font:'Hack'});
      const mixed=await fixture('resource.text',{text:'A 한글 42 값',size:80,name:'Mixed',font:'Hack'});
      await log('  stamp',JSON.stringify(stamp).slice(0,386));
      await fixture('layer.add.decal',{image:stamp.name});
      await tick(740);
      await snap('texture-fonts');
      const read=out=>window.fflate.unzipSync(new Uint8Array(out.bytes),{filter:f=>/^resources\/.*\.png$/.test(f.name)});
      const project=await exportTo('tcraft');
      const entries=read(project);
      await log('  stamps',Object.keys(entries).join(','));
      for(const item of [stamp,ascii,mono,mixed]){
        const data=entries['resources/'+item.name];
        check(data?.length>80,'missing saved stamp '+item.name);
      }
      await file(new File([project.bytes],'글자 도장.tcraft'));
      await wait(ready,'stamps reopen',45000);
      const reread=read(await exportTo('tcraft'));
      check(Object.entries(entries).every(([key,data])=>data.length===reread[key]?.length&&data.every((v,i)=>v===reread[key][i])),
        'decal image resources changed on reopen');
      await checkHangul(entries['resources/'+stamp.name],'stamp',(r,g,b,a)=>a>125,80);
      check(fonts.builtIn.at(-1)==='Folio Sans','missing bundled stamp font');
    }else if(id==='fig'){
      await run('view.zoomFit');
      const frame=await fixture('frame.create',{name:'글꼴',width:400,height:300,props:{fill:'#ffffff'}});
      const rows=[];
      for(const [i,font] of [null,'Folio Sans'].entries()){
        const props={fill:'#000000',fontSize:50};
        if(font)props.fontFamily=font;
        const node=await fixture('text.create',{parent:frame.id,name:'검사'+i,x:20,y:20+i*150,width:360,text:phrase,props});
        rows.push(await fixture('node.get',{id:node.id}));
      }
      await log('  default fonts',JSON.stringify(rows.map(r=>[r.fontFamily,r.fontSize,r.characters])));
      await fixture('select.set',{ids:[frame.id]});
      await fixture('view.zoomSelection');
      await tick(770);
      await snap('fig-fonts');
      const png=await exportTo('png');
      await checkHangul(png.bytes,'frame',(r,g,b,a)=>a>200&&Math.max(r,g,b)<108,50,150);
    }else{
      await run('sketch.create',{plane:'XY'});
      const shaped=await fixture('sketch.text',{text:phrase,at:[0,0],height:10});
      await log('  sketch',shaped.created?.curves?.length,JSON.stringify(shaped.warnings),Object.keys(shaped).join(','));
      await tick(760);
      await snap('solid-fonts');
      await fixture('sketch.finish');
      await fixture('view.top');
      await tick(1360);
      await snap('solid-top-fonts');
      const project=await exportTo('sc');
      await file(new File([project.bytes],'글자 도형.sc'));
      await wait(ready,'sketch reopen',40000);
      await tick(950);
      await snap('solid-fonts-reopened');
      const sketch=out=>{
        const json=window.fflate.unzipSync(new Uint8Array(out.bytes),{filter:f=>f.name==='document.json'})['document.json'];
        return JSON.parse(new TextDecoder().decode(json)).features[0].sketch;
      };
      const initial=sketch(project),again=sketch(await exportTo('sc'));
      check(initial.links[0].source.text===phrase&&initial.curves.length>0,'lost text source or geometry');
      check(['curves','points','links'].every(k=>JSON.stringify(initial[k])===JSON.stringify(again[k])),
        'opening a sketch changed saved text outlines');
      check(!shaped.warnings?.length,'3D text warnings '+JSON.stringify(shaped.warnings));
    }
    return 'user text and font substitution';
  }
  if(options.photoActions){
    check(options.native&&options.screens&&options.coverage&&options.only.join(' ')==='photo',
      '--photo-actions requires --native, STUDIO_SNAPSHOTS and STUDIO_COVERAGE with photo');
    const ready=()=>q('#studio-progress')?.hidden&&!q('#studio-save')?.disabled;
    const title=()=>q('#studio .studio-caption-text').textContent;
    const {fixture}=window.studioEvidence;
    const layers=async()=> (await fixture('layer.list',{flat:true})).layers;
    const names=async()=> (await layers()).map(x=>x.name);
    const labels=async label=>{await snap('photo-'+label);await log('photo',label,JSON.stringify(await names()),title())};
    const text=(ko,en)=>options.english?en:ko;
    const picture=async(name)=>{
      const c=document.createElement('canvas'),g=c.getContext('2d');
      c.width=400;c.height=300;
      g.fillStyle='#1c68ce';g.fillRect(0,0,c.width,c.height);
      g.fillStyle='#d63b32';g.beginPath();g.arc(200,150,80,0,Math.PI*2);g.fill();
      return new File([await new Promise(r=>c.toBlob(r))],name,{type:'image/png'});
    };
    await click('[data-studio="photo"]');
    await wait(ready,'photo launch',83000);
    await tick(960);
    if(options.cutout){
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      canvas.width=200;canvas.height=160;
      const sample=ctx.createImageData(200,160);
      let seed=42;
      for(let y=0;y<160;y++)for(let x=0;x<200;x++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const offset=(x+y*200)*4,dx=x+.5-100,dy=y+.5-80;
        const noise=(seed/4294967296-.5)*22,t=.5+.5*Math.sin(x*.2)*Math.cos(y*.3);
        const rgb=dx*dx+dy*dy<=2025?[217+12*t,51+76*t,38]:[64,115,179];
        sample.data.set([...rgb.map(c=>c+noise),255],offset);
      }
      ctx.putImageData(sample,0,0);
      await file(new File([await new Promise(resolve=>canvas.toBlob(resolve))],'disc.png',{type:'image/png'}));
      await wait(ready,'photo opened');
      await run('layer.renameLayer',{name:'Photo'});
      await tick(690);
      await labels('cut-before');

      await test({x:651,y:510});
      await tick(1350);
      await labels('cut');
      const doc=async()=>fixture('document.inspect');
      const before=await doc(),subject=before.layers[0];
      check(before.layers.length===1&&subject.hasMask,'remove background did not create a layer mask');
      await fixture('tools.setColors',{foreground:'#ff8800'});
      const fill=async()=>{await test({x:659,y:511});await tick(840)};
      await fill();
      const shade=async part=>{
        await tick(240);
        const pixels=await test({snapshot:'photo-'+part,region:[659,295,7,7]});
        return pixels[24];
      };
      const orange=await shade('fill');
      await log('  foreground',orange.toString(16));
      check(orange===0xff8800,'picker did not start with the chosen foreground');
      await test({key:'\u001b',code:53});await tick(780);
      await labels('fill-cancel');
      const canceled=await doc();
      check(JSON.stringify(canceled.layers)===JSON.stringify(before.layers),'cancel changed masked layer');
      await fixture('tools.setColors',{foreground:'#3366cc'});
      await fill();
      check(await shade('fill-next')===0x3366cc,'second picker changed color');
      await test({key:'\r',code:36});await tick(820);
      await labels('fill-confirmed');
      const confirmed=(await doc()).layers;
      check(confirmed.length===2&&confirmed[0].id===subject.id&&confirmed[0].hasMask
        &&confirmed[1].kind==='Fill'&&confirmed[1].name===text('배경 1','Background 1'),'wrong background order');
      const pixel=async()=>{
        const {bytes}=await exportTo('png');
        const img=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
        check(img.width===200&&img.height===160,'wrong output dimensions');
        ctx.clearRect(0,0,200,160);ctx.drawImage(img,0,0);img.close();
        return [[4,4],[100,80]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data]);
      };
      const [background,center]=await pixel();
      await log('  background',background.join(),center.join());
      check(background.join()==='51,102,204,255'&&center[0]>175&&center[3]===255,'background color or subject lost');
      await fixture('edit.undo');
      await tick(690);
      await labels('fill-undo');
      const undone=await doc(),[clear,restored]=await pixel();
      check(undone.layers.length===1&&undone.layers[0].hasMask&&clear[3]===0&&restored.join()===center.join(),
        'one undo should remove the solid fill and preserve foreground pixels');
      return 'photo cutout';
    }
    await file(await picture('ch1-p01.png'));
    await wait(ready,'photo opened');
    await run('layer.renameLayer',{name:'Bottom'});
    await tick(660);
    await fixture('layer.new.layer');
    await tick(480);
    const draft=text('레이어 1','Layer 1');
    await labels('default-name');
    const stack=async()=>JSON.stringify(await layers());
    const initial=await stack(),original=title();
    check((await names()).join()===[draft,'Bottom'].join()&&original.includes('ch1-p01.png')&&original.includes('*'),
      'default name, filename and dirty indicator');
    for(const on of [true,false]){
      await fixture('select.editInQuickMaskMode',{on});
      await tick(530);
      await labels(on?'mask':'mask-off');
      check(Boolean((await fixture('channel.list')).quickMask)===on&&await stack()===initial&&title()===original,
        'quick mask toggle changed title or active layer');
    }
    await fixture('layer.newAdjustmentLayer.brightnessContrast');
    await tick(470);
    await labels('adjusted');
    check((await names())[0]===text('밝기/대비 1','Brightness/Contrast 1'),'default adjustment name');
    await fixture('edit.undo');
    check(await stack()===initial,'undo adjustment restores active layer');
    await fixture('layer.renameLayer',{name:'Top'});
    await tick(420);
    await labels('before-drag');
    const region=async(part,box)=>{
      await tick(240);
      const pixels=await test({snapshot:'photo-'+part,region:box});
      check(pixels.length===box[2]*box[3],'photo preview bounds');
      return pixels;
    };
    const difference=(a,b)=>a.filter((rgb,i)=>[0,8,16].some(n=>Math.abs((rgb>>n&255)-(b[i]>>n&255))>32)).length;
    const drag=async(y,option=false)=>{
      await test({action:'hold',track:[[89,y],[94,y+6],[115,y+14],[146,y+32]],option});
      await tick(200);
      await test({action:'move',track:[[190,539],[225,580],[245,595]],option});
      await tick(260);
      await test({action:'release',track:[[245,595]],option});
      await tick(420);
    };
    const dialog=part=>region(part,[429,298,299,72]);
    const closed=await dialog('resting');
    await drag(482,true);
    const opened=await dialog('option-dialog');
    check(difference(opened,closed)>4000,'option drop did not open the duplicate dialog');
    await test({key:'\u001b',code:53});
    await tick(430);
    await labels('option-cancel');
    check((await names()).join()==='Top,Bottom','cancel duplicated a layer');
    await drag(448);
    const duplicate=text('Top 복사본','Top copy');
    // Read the result without another pointer event. A slow GPU pass can
    // leave the drag preview on screen briefly after mouse-up.
    const releasedAt=performance.now();
    let namesAfterDrop=await names();
    while(namesAfterDrop.length===2&&performance.now()-releasedAt<3500){
      await tick(150);
      namesAfterDrop=await names();
    }
    await snap('photo-drag-end');await log('drop',namesAfterDrop,Math.round(performance.now()-releasedAt));
    check(namesAfterDrop.join()===[duplicate,'Top','Bottom'].join(),'one layer inserted after drop');
    await fixture('edit.undo');
    await tick(520);
    await labels('undo-drag');
    check((await names()).join()==='Top,Bottom','undo restored stack');
    // A short window wraps the tools automatically. Give one column
    // enough room, then require both directions of the width switch.
    await test({panelWidth:1200,panelHeight:1100});
    await wait(()=>innerHeight===1100,'resize for photo tools');
    await tick(1920);
    const tools=part=>region(part,[1111,124,82,194]);
    // A resize can briefly stretch the old bitmap. Check the selected tool
    // at its new top position before sending a click to the header.
    const blues=pixels=>pixels.filter(rgb=>(rgb&255)-(rgb>>16)>54).length;
    const left=pixels=>blues(pixels.slice(0,82*38).filter((_,i)=>i%82<45));
    const right=pixels=>blues(pixels.slice(0,82*38).filter((_,i)=>i%82>=45));
    const expectColumns=async(part,count)=>{
      let pixels;
      for(let i=0;i<15;i++){
        pixels=await tools(part);
        if(count===2?left(pixels)>300&&right(pixels)<200:right(pixels)>300&&left(pixels)<170)return pixels;
      }
      throw Error('Toolbar should have '+count+' columns, samples '+left(pixels)+','+right(pixels));
    };
    const wide=await expectColumns('two-columns',2);
    await test({x:1187,y:95});await tick(780);
    const narrow=await expectColumns('one-column',1);
    await test({x:1187,y:95});await tick(780);
    const again=await expectColumns('columns-return',2);
    await log('  columns',difference(wide,narrow),difference(wide,again));
    await test({panelWidth:1200,panelHeight:760});
    await tick(1780);
    check(difference(wide,narrow)>800&&difference(wide,again)<120,'tool column switch did not restore the toolbar');
    await test({key:'t',code:17});
    await tick(560);
    await snap('photo-type');
    await test({x:615,y:383});
    await tick(560);
    await snap('photo-type-on');
    const type=async value=>{await test({compose:value,commit:true});await tick(350)};
    await type('Hello');
    await snap('photo-draft');
    await test({key:'\r',code:36});
    await tick(350);
    await type('B CA');
    await snap('photo-two-lines');
    await test({key:'\r',code:36,command:true});
    await tick(700);
    await labels('typed');
    check((await names()).includes('HelloB CA'),'line break should not split layer name');
    await test({x:643,y:372,count:2});
    await tick(560);
    await test({key:'a',code:0,command:true,keyEquivalent:true});
    await tick(350);
    await snap('photo-reselect');
    await type('Goodbye');
    await tick(580);
    await snap('photo-goodbye');
    await test({key:'\r',code:36,command:true});
    await tick(640);
    await labels('edited');
    check((await names()).includes('Goodbye'),'text layer not renamed after commit');
    // Use the painted word outside the font popup, excluding the blinking caret.
    const letters=part=>region(part,[727,340,96,63]);
    await test({x:309,y:68});
    await tick(760);
    const normal=await letters('fonts');
    // The first face is Folio Sans in either locale. Hovering the current
    // face (Inter) would measure no preview. Recent faces add a row below.
    await test({action:'move',track:[[297,74],[339,205],[413,238],[416,246]]});
    await tick(780);
    const preview=await letters('fonts-hover');
    await test({action:'move',track:[[542,200],[844,261]]});
    await tick(680);
    const restored=await letters('fonts-away');
    await log('  preview',difference(normal,preview),difference(normal,restored));
    check(difference(normal,preview)>130&&difference(normal,restored)<52,'font hover should preview then restore');
    await test({key:'\u001b',code:53});
    await tick(620);
    await labels('font-cancel');
    check((await names()).includes('Goodbye')&&title()===original,'font menu dismissal changed the active document');
    if(options.photoKorean){
      // Retype in the same text layer, exercising AppKit's marked range,
      // including stacked final consonants and an inter-word space.
      await test({x:643,y:372,count:2});
      await tick(580);
      await test({key:'a',code:0,command:true,keyEquivalent:true});
      await tick(360);
      const parts=['ㅎ하한','ㄱ그글',' ','ㄱ가갑값'];
      for(const seq of parts){
        const glyphs=Array.from(seq);
        if(seq!==' '){
          for(const compose of glyphs){
            await test({compose});
            await tick(90);
          }
        }
        await type(glyphs.at(-1));
      }
      await snap('photo-korean-draft');
      await test({key:'\r',code:36,command:true});
      await tick(800);
      await labels('korean');
      const name='한글 값';
      const text=async()=>{
        const item=(await layers()).find(v=>v.name===name);
        check(item,'Korean layer name after composition '+JSON.stringify(await names()));
        const info=await fixture('type.info',{layer:item.id});
        check(info.text===name,'marked range produced extra text '+JSON.stringify(info.text));
        const runs=info.runs.map(({start,end,style:s})=>[start,end,s.font_family,s.font_style,s.postscript_name,
          s.weight,s.size_pt,s.leading_pt,s.baseline_shift_pt,s.language]);
        const {shape,orientation,transform,antialias,lines,bounds,pxPerPt,warnings}=info;
        await log('  typed layout',JSON.stringify({runs,autoLeading:info.paragraphs.map(p=>p.style.auto_leading),
          shape,orientation,transform,antialias,lines,bounds,pxPerPt,warnings}));
        return info;
      };
      const first=await text();
      const picture=await exportTo('png'),project=await exportTo('pcraft');
      await saveArtifact(picture,'photo-hangulinput.png');
      await file(new File([project.bytes],'합성 예시.pcraft'));
      await wait(ready,'reopen Korean text',53000);
      await tick(700);
      await labels('korean-reopened');
      await text();
      const reread=await exportTo('png');
      const a=new Uint8Array(picture.bytes),b=new Uint8Array(reread.bytes);
      check(a.length===b.length&&a.every((v,i)=>b[i]===v),'Korean layer pixels changed on reopen');
      const em=first.runs[0].style.size_pt*first.pxPerPt;
      await checkHangul(a,'photo',(r,g,b,a)=>a>200&&Math.max(r,g,b)<110,em);
      await test({key:'t',code:17});
      await tick(680);
      await test({x:643,y:372,count:2});
      await tick(690);
      await test({key:'a',code:0,command:true,keyEquivalent:true});
      await tick(360);
      await type('한글');
      await test({key:'\r',code:36,command:true});
      await tick(700);
      await labels('korean-edited');
      check((await names()).includes('한글')&&!(await names()).includes(name),'cannot edit after Korean reopen');
      await fixture('edit.undo');
      await tick(720);
      await labels('korean-undo');
      await text();
      const recovered=new Uint8Array((await exportTo('png')).bytes);
      check(a.length===recovered.length&&a.every((v,i)=>recovered[i]===v),'undo lost Korean text pixels');
    }
    return 'photo layer, mask and tool checks';
  }
  if(options.preferences){
    const id=options.only[0];
    check(options.native&&options.screens&&options.only.length===1&&['design','photo'].includes(id),
      '--preferences with STUDIO_SNAPSHOTS and one editor');
    await click('[data-studio="'+id+'"]');
    const ready=()=>q('#studio-progress')?.hidden&&!q('#studio-save')?.disabled;
    await wait(ready,'settings '+id,85000);
    await tick(950);
    if(id==='photo')await file(await image('그림.png'));
    else await run('file.new');
    await wait(ready,'settings document',15000);
    await tick(750);
    const surface=q('#studio iframe:not([hidden])');
    const title=()=>q('#studio .studio-caption-text').textContent;
    const before=title(),count=saved.length;
    const sample=async part=>{
      await tick(240);
      const values=await test({snapshot:id+'-preferences-'+part,compareSheet:true});
      check(values.length===2560,'settings screenshot size');
      return values;
    };
    const change=(a,b)=>a.filter((rgb,i)=>[16,8,0].some(n=>Math.abs((rgb>>n&255)-(b[i]>>n&255))>20)).length;
    const blankPage=pixels=>pixels.filter(rgb=>[16,8,0].every(n=>(rgb>>n&255)>226)).length>470;
    let first=await sample('before');
    if(id==='design'){
      for(let i=0;i<16&&!blankPage(first);i++)first=await sample('before');
      check(blankPage(first),'the first page did not paint before opening preferences');
    }
    await test({key:'k',code:40,command:true});
    await tick(1000);
    const opened=await sample('open');
    check(change(first,opened)>310,'the shortcut did not show preferences');
    check(innerWidth===1200&&innerHeight===760,'default settings test size');
    if(id==='photo'){
      // Switch through the photo settings, including plug-ins, then return to
      // General. These headings must not be inert or close the dialog.
      let previous=opened;
      for(const [label,x,y] of [['interface',138,195],['tools',130,264],['plugins',136,506],['type',135,529],['raw',155,577],['general',138,146]]){
        await test({x,y});
        await tick(465);
        const panel=await sample(label);
        check(change(previous,panel)>32&&change(first,panel)>250,'settings page '+label);
        previous=panel;
      }
      check(change(opened,previous)<70,'General settings were not restored');
    }else{
      await test({x:568,y:244});
      await tick(380);
      const menu=await sample('language');
      check(change(opened,menu)>20,'language list did not open');
      await test({action:'move',track:[[583,387],[583,389]]});
      await tick(360);
      await test({action:'drag',track:[[580,389],[580,409],[580,430],[580,471],[580,511],[580,521],[580,546],[580,546]]});
      await tick(650);
      const scrolled=await sample('language-end');
      check(change(menu,scrolled)>8&&change(opened,scrolled)>16,'language list did not scroll');
      await test({key:'\u001b',code:53});
      await tick(480);
      const dismissed=await sample('dismiss-list');
      check(change(opened,dismissed)<45,'Escape should dismiss only the list');
    }
    await test({key:'\u001b',code:53});
    await tick(620);
    const closed=await sample('closed');
    check(change(closed,opened)>310&&change(closed,first)<260,'Escape did not restore the document');
    check(ready()&&surface.isConnected&&!surface.hidden&&before===title()&&saved.length===count&&!error(),
      id+' opening and dismissing preferences changed documents '+error());
    return id+' settings shortcut snapshots';
  }
  if(options.siblingTabs){
    // Check the payload as well as the file name. A valid file can still
    // belong to the wrong sibling, especially with three identical inputs.
    const entry=(out,path)=>{
      const zip=window.fflate.unzipSync(new Uint8Array(out.bytes),{filter:f=>f.name===path});
      check(!!zip[path],'missing '+path+' in '+out.name);
      return new TextDecoder().decode(zip[path]);
    };
    const checkEditedTab=async(id,out)=>{
      if(id==='solid'){
        const parts=JSON.parse(entry(out,'document.json')).features;
        check(parts?.length===1&&parts[0].type==='box'&&Number(parts[0].length)===63&&
          Number(parts[0].width)===41&&Number(parts[0].height)===9,'wrong 3D box');
      }
      if(id==='cad'&&out.name.toLowerCase().endsWith('.dxf')){
        const pairs=new TextDecoder().decode(out.bytes).trim().split(/\r?\n/).map(x=>x.trim());
        const circles=[];
        let entity;
        for(let i=0;i<pairs.length-1;i+=2){
          if(pairs[i]==='0'){
            entity=pairs[i+1]==='CIRCLE'?{}:undefined;
            if(entity)circles.push(entity);
          }else if(entity)entity[pairs[i]]=Number(pairs[i+1]);
        }
        check(circles.length===1&&circles[0][10]===17&&circles[0][20]===23&&circles[0][40]===11,'wrong CAD circle');
      }
      if(id==='vector'){
        const layers=JSON.parse(new TextDecoder().decode(out.bytes)).document?.layers;
        const shape=layers?.[0]?.kind?.children?.[0]?.kind?.live;
        check(shape?.shape==='rectangle'&&shape.w===185&&shape.h===72,'wrong vector rectangle');
      }
      if(id==='fig'){
        const nodes=Object.values(JSON.parse(entry(out,'document.json')).nodes);
        check(nodes.some(n=>n.type==='rectangle'&&n.width===185&&n.height===72),'wrong board rectangle');
      }
      if(id==='grid'){
        const read=part=>new DOMParser().parseFromString(entry(out,'xl/'+part+'.xml'),'application/xml');
        const cell=read('worksheets/sheet1').querySelector('c[r="D5"]');
        const word=cell?.getAttribute('t')==='s'
          ?read('sharedStrings').querySelectorAll('si')[Number(cell.querySelector('v')?.textContent)]?.textContent
          :cell?.textContent;
        check(word==='다시 열기','wrong workbook or D5');
      }
      if(id==='design'){
        const spans=JSON.parse(entry(out,'document.json')).spreads;
        check(spans.flatMap(s=>s.pages).length===2,'missing new layout page');
      }
      if(id==='material'){
        const files=window.fflate.unzipSync(new Uint8Array(out.bytes),{filter:f=>/\.(mcraft|sbs|json)$/i.test(f.name)});
        check(Object.values(files).some(v=>new TextDecoder().decode(v).includes('SiblingGraph82')),'wrong material graph');
      }
      if(id==='pdf'){
        const doc=await window.PDFLib.PDFDocument.load(out.bytes);
        const angles=doc.getPages().map(p=>p.getRotation().angle);
        check(angles.length===3&&angles[0]===90,'wrong PDF page rotation '+angles);
      }
      if(id==='word')check(entry(out,'word/document.xml').includes('닫기 취소 후에도 남는 표제'),'missing paragraph');
      if(id==='deck')check(entry(out,'ppt/notesSlides/notesSlide1.xml').includes('사라지면 안 되는 메모'),'missing speaker note');
    };
    if(['cad','solid','ani','material'].includes(options.only[0])){
      const id=options.only[0],fmt={cad:'dxf',solid:'sc',ani:'anicraft',material:'mcraft'}[id];
      check(options.native&&options.only.length===1,'--flows --native --sibling-tabs with one editor');
      await click('[data-studio="'+id+'"]');
      await wait(()=>q('#studio-progress')?.hidden,'sibling '+id,80000);
      const tabs=()=>all('#studio .studio-tabs [role=tab]');
      const names=()=>tabs().map(t=>t.title);
      const dirty=t=>t.querySelector('.studio-tab-name').textContent.endsWith(' *');
      const ready=()=>q('#studio-save')?.disabled===false;
      const surface=q('#studio iframe:not([hidden])');
      const selected=t=>{
        const active=tabs().filter(b=>b.getAttribute('aria-selected')==='true');
        return surface?.isConnected&&!surface.hidden&&q('#studio iframe:not([hidden])')===surface&&
          active.length===1&&active[0]===t&&q('#studio .studio-caption-text')?.textContent===t.title;
      };
      const activate=async t=>{
        if(!selected(t))await click(t);
        await wait(()=>ready()&&selected(t),'switch sibling '+id,id==='material'?19000:5000);
      };
      const create=async name=>{
        if(id==='cad')return run('drawing');
        if(id==='ani')return run('file.new');
        const params=id==='material'?{name,newPackage:true,template:'pbr',size:64}:{name};
        await runParams('file.new',params);
      };
      await wait(()=>ready()&&tabs().length===1&&selected(tabs()[0]),'initial '+id);
      await tick(700);
      // New can consume Animation's untouched starter. Opening an external
      // project mounts a different iframe, so use only in-editor commands.
      if(id==='ani')await run('file.new');
      // New material packages start with a graph edit. Keep two such
      // siblings dirty and close the pristine starter from the last tab.
      const count=id==='material'?3:4;
      for(const name of ['SiblingB','SiblingC','SiblingD']){
        const n=tabs().length;
        if(n>=count)break;
        await create(name);
        await wait(()=>ready()&&tabs().length===n+1&&selected(tabs().at(-1)),'new '+id+' '+name,6500);
        if(id==='solid'||id==='material')check(tabs().at(-1).title.includes(name),'wrong new document '+names());
      }
      check(tabs().length===count&&tabs().every((t,i)=>t.dataset.tool===id&&dirty(t)===(id==='material'&&i>0)),
        'unexpected initial documents '+names());
      await log('  sibling documents',id,names());
      // CAD and 3D key their buttons by position. Closing the first item
      // moves the surviving names to other buttons. The others keep IDs.
      const indexed=id==='cad'||id==='solid';
      const closeClean=async(front,target,phase)=>{
        const before=tabs(),remaining=before.filter(t=>t!==target),titles=remaining.map(t=>t.title);
        const index=remaining.indexOf(front);
        await activate(front);
        await snap(id+'-before-'+phase);
        await click(target.querySelector('.studio-tab-x'));
        try{await wait(()=>tabs().length===remaining.length&&ready(),'close '+phase+' '+names(),id==='material'?21000:5200);}
        catch(e){await snap(id+'-blocked-'+phase);throw e;}
        await tick(460);
        await snap(id+'-after-'+phase);
        check(selected(tabs()[index])&&JSON.stringify(names())===JSON.stringify(titles)&&
          (indexed||tabs().every((t,i)=>t===remaining[i])),'wrong survivor '+phase+' '+names());
      };
      if(id!=='material')await closeClean(tabs()[0],tabs().at(-1),'background-close');
      await closeClean(tabs().at(-1),tabs()[0],'background-first');
      const active=tabs()[0],title=active.title;
      let other=tabs()[1];
      const edit=async()=>{
        await activate(other);
        if(id==='cad')await run('circle',{x:17,y:23,radius:11});
        if(id==='solid')await run('solid.box',{length:63,width:41,height:9});
        if(id==='ani')await run('doc.set_stage',{width:624,height:352,fps:12});
        if(id==='material')await run('graph.rename',{name:'SiblingGraph82'});
        await wait(()=>ready()&&selected(other)&&dirty(other),'sibling edit '+names(),5000);
        await activate(active);
      };
      await edit();
      const retained=()=>selected(active)&&active.title===title;
      const preserved=()=>tabs().length===2&&tabs()[0]===active&&tabs()[1]===other&&
        active.title===title&&dirty(other);
      const question=async()=>{
        check(ready()&&retained()&&preserved(),'before prompt '+names());
        await click(other.querySelector('.studio-tab-x'));
        await wait(()=>!ready()&&document.activeElement===surface,'prompt focus '+id,4200);
        await tick(620);
        check(!ready()&&preserved()&&document.activeElement===surface,'unguarded close '+names());
      };
      const issued=saved.length;
      await question();
      await snap(id+'-confirm-background-close');
      await test({key:'\u001b',code:53});
      await tick(600);
      await snap(id+'-cancel-background-close');
      await wait(()=>ready()&&retained(),'restore sibling after Esc '+names(),id==='material'?19000:5000);
      check(preserved()&&saved.length===issued,'lost changes or wrote on Esc '+names());
      await log('  after cancel',id,names());
      if(!options.siblingDelivery)return id+' retained the active sibling and cancelled a dirty close';

      // CAD has no Return binding. Animation has Return but no discard
      // shortcut. Only address their fixed-width centered egui dialogs.
      const modalClick=async(dx,dy)=>{
        const r=surface.getBoundingClientRect(),x=r.left+r.width/2+dx,y=r.top+r.height/2+dy;
        check(!ready()&&document.activeElement===surface&&document.elementFromPoint(x,y)===surface,'prompt hit '+id);
        await test({x,y});
      };
      await question();
      if(id==='cad')await modalClick(138,36);
      else await test({key:'\r',code:36});
      if(id==='ani'||id==='material'){
        // An untitled project needs a second confirmation for its name or
        // package format. Never send Return after the close guard releases.
        await tick(760);
        if(!ready()&&saved.length===issued&&preserved()){
          await snap(id+'-sibling-save-as');
          check(!ready()&&document.activeElement===surface&&saved.length===issued,'save-as focus '+id);
          await test({key:'\r',code:36});
        }
      }
      await tick(1450);
      await snap(id+'-background-delivery');
      await wait(()=>ready()&&saved.length>issued,'finish background save '+id+' '+names(),8500);
      await tick(460);
      const out=saved[issued];
      await log('  after save',id,out.name,out.bytes.byteLength,names());
      check(saved.length===issued+1&&out.bytes.byteLength>40,'missing or repeated output '+id);
      const decode=new TextDecoder(),ext=out.name.split('.').at(-1).toLowerCase();
      if(id==='cad'){
        const text=decode.decode(out.bytes);
        check(ext==='dxf'&&/\bCIRCLE\b/.test(text)||ext==='dwg'&&/^AC10\d\d/.test(text),'unexpected CAD output');
      }else if(id==='material'){
        check((ext==='mcraft'||ext==='zip')&&decode.decode(out.bytes.slice(0,2))==='PK','invalid material archive');
      }else{
        check(ext===fmt,'wrong output extension '+ext);
        if(id==='ani'){
          const stage=JSON.parse(decode.decode(out.bytes)).document?.stage;
          check(stage?.width===624&&stage.height===352&&stage.fps===12,'wrong animation dimensions');
        }
      }
      await checkEditedTab(id,out);
      await saveArtifact(out,id+'-close.'+ext);
      if(id==='solid'){
        // A completed 3D write closes the saved tab. Use a fresh edited
        // sibling for discard without loading another frame.
        await wait(()=>tabs().length===1&&ready()&&selected(active),'3D write did not close just its own tab',5200);
        check(active.title===title&&!dirty(active)&&out.name.includes('SiblingC'),'wrong 3D save or survivor '+names());
        await create('SiblingDiscard');
        await wait(()=>ready()&&tabs().length===2&&selected(tabs()[1])&&tabs()[1].title.includes('SiblingDiscard'),'3D discard fixture');
        other=tabs()[1];
        await edit();
      }else{
        check(preserved(),'lost edits after unacknowledged download '+names());
      }
      await activate(active);
      await question();
      await snap(id+'-before-sibling-discard');
      if(id==='cad')await modalClick(-46,36);
      else if(id==='ani')await modalClick(-191,22);
      else if(id==='solid'){
        for(let i=0;i<2;i++){await test({key:'\uf702',code:123});await tick(145);}
        await test({key:'\r',code:36});
      }else await test({key:'d',code:2,command:true});
      await tick(760);
      await snap(id+'-discard-background-close');
      await wait(()=>ready()&&tabs().length===1&&selected(active),'discard only the dirty sibling '+names(),5000);
      check(!other.isConnected&&active.title===title&&saved.length===issued+1,'wrong document or extra output after discard '+names());
      return id+' cancelled, delivered once and discarded only the edited sibling';
    }
    const id=options.only[0],fmt={pdf:'pdf',deck:'pptx',grid:'xlsx',word:'docx',photo:'png',vector:'vectorcraft',fig:'figcraft',design:'designcraft'}[id];
    check(options.native&&options.only.length===1&&fmt,'--flows --native --sibling-tabs with one editor');
    await click('[data-studio="'+id+'"]');
    await wait(()=>q('#studio-progress')?.hidden,'sibling '+id,80000);
    await tick(800);
    if(id==='vector'||id==='design')await run('file.new');
    const bytes=id==='pdf'?await (await fetch('/fixture.pdf')).arrayBuffer():id==='photo'?await (await image()).arrayBuffer():(await exportTo(fmt)).bytes;
    const tabs=()=>all('#studio .studio-tabs [role=tab]'),names=()=>tabs().map(b=>b.title);
    const pick=label=>tabs().find(b=>b.title.includes(label));
    const current=()=>tabs().filter(b=>b.getAttribute('aria-selected')==='true');
    const surface=q('#studio iframe:not([hidden])');
    for(const label of ['청록','진주','은빛']){
      await file(new File([bytes],label+'.'+fmt,{type:id==='pdf'?'application/pdf':id==='photo'?'image/png':''}));
      await wait(()=>pick(label)&&!q('#studio-save').disabled,'loaded '+label+' '+names());
    }
    await log('  sibling documents',id,names());
    const active=pick('청록');
    await click(active);
    await wait(()=>current().length===1&&current()[0]===active&&!q('#studio-save').disabled,'active first');
    const retained=()=>surface.isConnected&&!surface.hidden&&current().length===1&&current()[0]===active
      &&q('#studio .studio-caption-text').textContent===active.title;
    await snap(id+'-before-background-close');
    const count=tabs().length;
    await click(pick('은빛').querySelector('.studio-tab-x'));
    await wait(()=>tabs().length<count||error(),'close last tab '+names());
    await tick(640);
    await snap(id+'-after-background-close');
    check(tabs().length===count-1&&!pick('은빛')&&!!pick('진주')&&retained(),
      'closing a background document changed the active tab '+JSON.stringify(current().map(b=>b.title))+' / '+names());
    if(options.siblingDecisions){
      const other=pick('진주');
      const ready=()=>!q('#studio-save').disabled;
      await click(other);
      await wait(()=>current()[0]===other&&ready(),'switch for editing');
      if(id==='word')await run('text.insert',{text:'닫기 취소 후에도 남는 표제'});
      if(id==='grid')await run('cell.set',{cell:'D5',input:'다시 열기'});
      if(id==='deck')await run('slide.notes',{text:'사라지면 안 되는 메모'});
      if(id==='pdf')await run('page.rotate');
      if(id==='photo')await run('image.imageSize',{percent:50});
      if(id==='vector'||id==='fig')await run('shape.rectangle',{width:185,height:72});
      if(id==='design')await run('layout.pages.insert',{count:1});
      await tick(560);
      await log('  edited',id,names());
      await wait(()=>other.title.includes('*')&&ready(),'modified '+names(),4000);
      await click(active);
      await wait(()=>retained()&&ready(),'first document for cancel');
      const question=async()=>{
        await click(other.querySelector('.studio-tab-x'));
        await tick(690);
        check(tabs().length===count-1&&other.isConnected,'closed without asking '+names());
        check(!ready()&&document.activeElement===surface,'close question not receiving keyboard input: '+document.activeElement?.tagName);
      };
      await question();
      await snap(id+'-confirm-background-close');
      await test({key:'\u001b',code:53});
      await tick(500);
      await snap(id+'-cancel-background-close');
      await log('  after cancel',id,current().map(b=>b.title),names(),ready());
      await wait(()=>ready()&&retained(),'restore previous tab on cancel',4200);
      check(other.isConnected&&other.title.includes('*')&&tabs().length===count-1,'lost edits on cancel');
      if(options.siblingDelivery){
        const issued=saved.length;
        if(options.siblingRetry){
          check(id==='photo','--sibling-retry uses two distinct image sizes');
          await question();
          failNextDownload=true;
          await test({key:'\r',code:36});
          const retry=q('#studio-retry');
          await wait(()=>ready()&&!retry.hidden&&!failNextDownload,'interrupted download',7000);
          check(saved.length===issued&&other.title.includes('*')&&retry.title.includes('진주'),'missing original retry');
          await click(active);
          await wait(()=>retained()&&ready(),'switch after interrupted download');
          await click('#studio-save');
          const modal='#studio-replace-retry[open]';
          await wait(()=>q(modal),'saving a different tab replaced pending bytes');
          check(q(modal).textContent.includes('진주')&&q(modal).textContent.includes('청록'),'ambiguous retry');
          await snap('photo-replace-retry');
          await test({key:'\u001b',code:53});
          await wait(()=>ready()&&!q(modal),'escape from replacement question');
          check(!retry.hidden&&saved.length===issued,'previous copy lost');
          await click('#studio .menubar button');
          const previous='#studio .studio-popup button[data-command=retry]';
          await wait(()=>q(previous)&&!q(previous).disabled,'file menu retry');
          check(q(previous).textContent.includes('진주.png'),'the retry menu must name the original file');
          await snap('photo-retry-menu');
          await click(previous);
          await wait(()=>retry.hidden&&saved.length===issued+1&&ready(),'retry output');
          const previousCopy=saved[issued];
          check(retained()&&other.isConnected&&other.title.includes('*')&&previousCopy.name.includes('진주')
            &&await dimensions(previousCopy)==='160x90','retried the wrong file');
          return 'kept previous copy over tab switch and retried the correct PNG';
        }
        await question();
        await test({key:'\r',code:36});
        await tick(1400);
        await snap(id+'-background-delivery');
        await log('  after save',id,saved.slice(issued).map(f=>f.name+':'+f.bytes.byteLength),current().map(b=>b.title),names(),ready());
        await wait(()=>ready()&&saved.length>issued,'finish background save '+names(),4800);
        const out=saved[issued];
        check(saved.length===issued+1&&out.bytes.byteLength>40,'missing or repeated download');
        check(other.isConnected&&other.title.includes('*')&&tabs().length===count-1,'lost edits after an unacknowledged download');
        if(id==='photo')check(await dimensions(out)==='160x90','wrong image saved from the background');
        if(['vector','fig','word','grid','deck','photo'].includes(id)){
          check(out.name.normalize('NFC')==='진주.'+fmt,'wrong closing filename '+out.name);
        }
        if(['word','grid','deck','pdf'].includes(id)){
          const header=new TextDecoder().decode(out.bytes.slice(0,4));
          check(header.startsWith(id==='pdf'?'%PDF':'PK'),'wrong document format');
        }
        await checkEditedTab(id,out);
        await saveArtifact(out,id+'-close.'+fmt);
        await click(active);
        await wait(()=>retained()&&ready(),'first document after delivery');
        await question();
        await test({key:'d',command:true,code:2});
        await tick(780);
        await snap(id+'-discard-background-close');
        await log('  after discard',id,current().map(b=>b.title),names(),ready());
        await wait(()=>ready()&&retained()&&!other.isConnected&&tabs().length===count-2,'discard just the confirmed file',4600);
        check(saved.length===issued+1,'extra download after discard');
        return id+' kept all changes until explicit discard and retained the first tab';
      }
      return id+' kept the active tab on close and cancel, with all unsaved changes';
    }
    return id+' closed a background tab and kept the first document selected';
  }
  if(options.input){
    check(options.native&&window.innerWidth===1280&&window.innerHeight===900,'--flows --native --input');
    const id=options.only[0]||'word';
    await click('[data-studio="'+id+'"]');
    await wait(()=>q('#studio-progress')?.hidden,'input '+id,60000);
    await tick(900);
    await snap(id+'-open');
    if(id==='pdf')await file(new File([await (await fetch('/fixture.pdf')).arrayBuffer()],'세쪽.pdf',{type:'application/pdf'}));
    const dirty=()=>q('.studio-caption-text')?.textContent.includes('*');
    const point={word:[378,283],grid:[55,196],deck:[690,428],pdf:[75,287]}[id];
    if(!point)return 'start '+id;
    await test({x:point[0],y:point[1]});await tick(950);
    await snap(id+'-selection');
    await log('selection only',q('.studio-caption-text')?.textContent);
    const clean=!dirty();
    if(id==='pdf'){
      check(clean,'PDF navigation counted as an edit');
      return 'PDF page selection';
    }
    const frame=q('#studio iframe:not([hidden])');
    let target;
    window.addEventListener('message',e=>{if(e.source===frame.contentWindow&&e.data?.probeReply)target=e.data.probeReply;});
    const text='한글 입력 확인 721';
    frame.contentWindow.postMessage({probePaste:text},'*');
    await wait(()=>target,'paste target');await tick(400);
    // Programmatically constructed paste events are not trusted. A real End
    // key moves the cursor without writing any content and refreshes state.
    await test({key:'\uF72B',code:119});await tick(820);
    await log('paste',target,q('.studio-caption-text')?.textContent);
    await snap(id+'-pasted');
    if(['grid','word'].includes(id)){
      check(dirty(),id+' missing edit flag on paste');
      await test({key:'z',code:6,command:true});await tick(800);
      await log('undo',q('.studio-caption-text')?.textContent);
      await snap(id+'-undo');
      check(!dirty(),id+' still dirty after undo to empty');
      await test({key:'Z',code:6,command:true,shift:true});await tick(800);
      await log('redo',q('.studio-caption-text')?.textContent);
      check(dirty(),id+' still clean after redo');
      await test({key:'\uF72B',code:119});await tick(250);
    }
    if(id==='word'){
      await test({compose:'하'});await tick(100);
      await test({compose:'한'});await tick(100);
      await test({compose:'한',commit:true});await tick(720);
      await snap(id+'-ime');
    }
    const marked=dirty();
    const serialized=await exportTo(id==='grid'?'csv':'txt');
    const data=new TextDecoder().decode(serialized.bytes).normalize('NFC');
    await log('exported text',data.slice(0,200));
    check(data.split(text).length===2,'paste: expected one copy, got '+data.slice(0,128));
    check(id!=='word'||data.replace(text,'').trim()==='한','Korean IME commit '+data.slice(0,128));
    check(clean&&marked,'changed flag before and after edit: '+clean+'/'+marked);
    return 'text input '+id;
  }
  if(options.liquify){
    // PhotoCraft #26350. Two exports of the very same open sRGB JPEG isolate
    // any full-frame colour conversion caused by a local, non-smart warp.
    await click('[data-studio="photo"]');
    await wait(()=>q('#studio-progress')?.hidden,'photo',60000);
    const w=1280,h=1920;
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true,colorSpace:'srgb'});
    const field=ctx.createImageData(w,h);
    for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=4){
      field.data[i]=x*250/(w-1);
      field.data[i+1]=y*253/(h-1);
      field.data[i+2]=((x>>4)^(y>>4))&1?192:64;
      field.data[i+3]=255;
    }
    ctx.putImageData(field,0,0);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.93));
    check(jpeg?.type==='image/jpeg','test JPEG');
    await file(new File([jpeg],'색상 검사.jpg',{type:jpeg.type}));
    const pixels=async format=>{
      const output=await exportTo(format);
      const bitmap=await createImageBitmap(new Blob([output.bytes]));
      check(bitmap.width===w&&bitmap.height===h,'image size');
      ctx.drawImage(bitmap,0,0);bitmap.close();
      return ctx.getImageData(0,0,w,h).data;
    };
    const before={png:await pixels('png'),jpg:await pixels('jpg')};
    await snap('liquify-before');
    await select('filter.liquify');
    const details=q('#studio-detail .studio-params');
    check(details,'Liquify parameters '+q('#studio-detail').textContent.slice(0,160));
    details.open=true;
    change(details.querySelector('textarea'),JSON.stringify({strokes:[
      {tool:'forwardWarp',size:160,pressure:90,points:[[408,352],[446,387],[489,432],[533,480],[552,538]]}
    ]}));
    await click('#studio-detail button[type=submit]');await finish('filter.liquify');
    await tick(560);
    await snap('liquify-after');
    const errors=[];
    for(const format of ['png','jpg']){
      const src=before[format],dst=await pixels(format),sum=[0,0,0];
      let affected=0,outside=0,untouched=0,max=0;
      for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=4){
        if(x>=288&&x<672&&y>=224&&y<672){
          if(Math.abs(dst[i+2]-src[i+2])>20)affected++;
          continue;
        }
        untouched++;
        let diff=0;
        for(let c=0;c<3;c++){const d=dst[i+c]-src[i+c];sum[c]+=d;diff=Math.max(diff,Math.abs(d));}
        if(diff>0)outside++;
        max=Math.max(max,diff);
      }
      const means=sum.map(n=>n/untouched);
      await log(format,'changed',affected,'outside',outside,'of',untouched,'max',max,'meanRGB',means);
      if(affected<200||(outside>0&&(format==='png'||means.some(n=>Math.abs(n)>.02))))errors.push(format);
    }
    check(!errors.length,'Liquify changed untouched pixels or failed to deform '+errors.join(','));
    return 'local Liquify';
  }
  if(options.paint){
    check(options.native&&window.innerWidth===1280&&window.innerHeight===900,'--flows --native --paint');
    await click('[data-studio="texture"]');
    await wait(()=>q('#studio-progress')?.hidden,'3D paint',60000);
    await tick(900);
    await snap('paint-initial');
    const nameBefore=q('#studio-filename').textContent;
    const invalid=new DataTransfer();
    invalid.items.add(new File(['not a mesh'],'손상.obj'));
    q('#studio-input').files=invalid.files;
    q('#studio-input').dispatchEvent(new Event('change'));
    await wait(()=>error()||q('#studio-filename').textContent!==nameBefore,'invalid mesh');
    await log('invalid mesh',error());
    check(error().includes('3D 파일')&&q('#studio-filename').textContent===nameBefore,'invalid mesh changed the document');
    await snap('paint-rejected');
    await file(new File(['v -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3 4/4\n'],'모델.obj'));
    await tick(700);
    await snap('paint-plane');
    check(all('.studio-tab[data-tool=texture]').length===1,'starter left a second tab');
    await test({x:157,y:211});await tick(500);
    await snap('paint-brush');
    const colorCount=async()=>{
      const png=await exportTo('png');
      const image=await createImageBitmap(new Blob([png.bytes]));
      const canvas=document.createElement('canvas');
      canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let n=0;
      for(let i=0;i<data.length;i+=4)if(data[i]>data[i+1]+22&&data[i+1]>data[i+2]+4)n++;
      return n;
    };
    const amounts=[];
    for(const [name,action,track] of [
      ['move','move',[[625,357],[692,493],[846,578]]],
      ['quick','rapid',[[633,372],[673,393],[744,447],[813,488],[873,556]]],
      ['model','drag',[[310,503],[350,486],[383,461],[431,403],[491,372]]],
    ]){
      await test({action,track});await tick(550);
      await snap('paint-'+name);
      amounts.push(await colorCount());
      await log(name,amounts.at(-1));
      await tick(1100);
      await snap('paint-'+name+'-settled');
    }
    const [hover,quick,model]=amounts;
    check(hover===0&&quick>2200&&model>quick+650,'incomplete 3D brush strokes '+amounts.join(','));
    const project=await exportTo('tcraft');
    await file(new File([project.bytes],'다시 열기.tcraft'));
    await wait(()=>all('.studio-tab[data-tool=texture]').length===2,'preserve previous 3D work');
    check(await colorCount()>quick+650,'saved stroke lost on reload');
    const previous=all('.studio-tab[data-tool=texture]').find(el=>el.textContent.includes('모델.obj'));
    check(previous,'previous 3D tab absent');await click(previous);
    await wait(()=>q('#studio-filename').textContent==='모델.obj','3D restored');
    check(await colorCount()>quick+650,'original work lost after switching');
    return '3D paint';
  }
  if(options.draw){
    check(options.native&&window.innerWidth===1280&&window.innerHeight===900,'--flows --native --draw');
    await click('[data-studio="ani"]');
    await wait(()=>q('#studio-progress')?.hidden,'stage',60000);
    await tick(800);
    // The R tool shortcut selects Rectangle regardless of the toolbar layout.
    await test({key:'r',code:15});
    await tick(280);
    await snap('ani-rectangle');
    // Verify the saved pixels, not just a changed title or the temporary drag outline.
    const count=async()=>{
      const png=await exportTo('png');
      const image=await createImageBitmap(new Blob([png.bytes]));
      const canvas=document.createElement('canvas');
      canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let blue=0;
      for(let i=0;i<data.length;i+=4)if(data[i+3]>128&&data[i+2]>data[i]+70)blue++;
      return blue;
    };
    const list=[];
    for(const [action,track] of [
      ['move',[[236,160],[350,301],[530,375]]],
      ['right',[[280,220],[310,250]]],
      ['rapid',[[275,202],[345,264],[392,288],[478,365]]],
      ['drag',[[563,210],[651,275],[700,314],[746,365],[746,365]]],
    ]){
      await test({action,track});await tick(450);
      if(action==='right')await test({key:String.fromCharCode(27),code:53});
      await snap('ani-'+action);
      list.push(await count());await log('  '+action+' blue pixels',list.at(-1));
    }
    check(list[0]===0&&list[1]===0,'pointer moved without left button '+list);
    check(list[2]>80000&&list[3]>list[2]+68000,'lost shape at release '+list);
    return 'animation pointer';
  }
  if(options.cadDisplay){
    check(options.native,'use --flows --native --cad-display');
    await click('[data-studio="cad"]');
    const drawing=()=>q('#studio .studio-tab[data-tool=cad][aria-selected=true]')&&
      q('#studio-progress')?.hidden&&q('#studio iframe:not([hidden])');
    await wait(drawing,'initial CAD window',60000);
    const first=drawing();
    // No pointer events or commands before the first series. Older builds
    // drew two initial frames and every third capture had a black viewport.
    const samples=async phase=>{
      await tick(700);
      for(let i=0;i<9;i++){
        check(drawing()===first,'original drawing lost');
        const lit=await test({cadFrame:'cad-'+phase+'-'+i});
        check(lit>=65,'blank CAD frame '+phase+' '+i+' (visible samples '+lit+'/81)');
        await tick(105);
      }
      await log('CAD surface',phase,'9/9');
    };
    await samples('initial');
    for(const width of [780,1200]){
      await test({cadWidth:width});
      await wait(()=>window.innerWidth===width,'CAD width '+width);
      await samples(width===780?'narrow':'wide');
    }
    await click('#studio-new-tab');
    await wait(()=>q('#studio .studio-choices')?.getClientRects().length,'choose another tool');
    await click('#studio [data-studio="word"]');
    await wait(()=>q('#studio-progress')?.hidden&&q('#studio .studio-tab[data-tool=word][aria-selected=true]'),'word ready');
    await click('#studio .studio-tab[data-tool=cad]');
    await wait(drawing,'return to CAD');
    await samples('return');
    return 'CAD display';
  }
  if(options.switchTabs||options.display||options.languages){
    check(options.native,'use --flows --native --switch-tabs');
    const sets=[['grid','word','deck','pdf','grid'],['photo','vector','fig','design','light'],
      ['solid','cad','material','texture'],['film','sound','ani','effect']];
    check(new Set(sets.flat()).size===buttons.length,'cover all tools in tab switch tests');
    const tabs=()=>all('#studio .studio-tab');
    const selected=()=>q('#studio .studio-tab[aria-selected=true]');
    const frame=()=>q('#studio iframe:not([hidden])');
    async function key(key,code,extra={}){
      await test({key,code,...extra});await tick(150);
    }
    let tabPhase='opening';
    async function verify(count,id){
      const tab=selected();
      check(tabs().length===count&&all('#studio .studio-tab[aria-selected=true]').length===1,id+' tab count');
      check(tab.dataset.tool===id&&tab.title===q('#studio .studio-caption-text').textContent,id+' caption, selected '+tab.title);
      check(all('#studio .menubar').length===1&&all('#studio [role=tablist]').length===1&&
        all('#studio .menubar button').filter(b=>b.firstChild.textContent.trim()===(options.english?'File':'파일')).length===1,id+' duplicate menu');
      check(all('#studio iframe').filter(f=>f.getClientRects().length).length===Number(!!id),id+' surface');
      const hidden=all('#studio iframe[hidden]').filter(f=>!f.inert||f===document.activeElement);
      if(hidden.length){
        const detail=hidden.map(f=>f.title+' inert='+f.inert+' active='+(f===document.activeElement));
        throw Error(id+' hidden focus ('+count+' tabs, '+tabPhase+'): '+detail.join(', '));
      }
      const strip=q('#studio .studio-tabs');
      const label=tab.querySelector('.studio-tab-name');
      if(count>=3&&strip.clientWidth>=175)check(label.scrollWidth<=label.clientWidth+1,id+' untitled number clipped');
      await wait(()=>{
        const a=strip.getBoundingClientRect(),b=tab.getBoundingClientRect();
        return b.width>0&&b.left>=a.left-1&&b.right<=a.right+1;
      },id+' clipped active tab',1600);
    }
    const failures=[];
    async function verifyInactiveFocus(previous,id){
      let response;
      const receive=e=>{
        if(e.source===previous&&e.data?.inactiveFocusProbe)response=e.data;
      };
      window.addEventListener('message',receive);
      try{
        previous.postMessage({attemptInactiveFocus:true},'*');
        await wait(()=>response,id+' inactive focus probe',3000);
        const hidden=all('#studio iframe[hidden]').find(f=>f===document.activeElement);
        check(response.blocked&&!hidden,id+' lost input to a background editor, inert='+response.inert+
          ', canvas focused='+response.focused+', hidden frame='+(hidden?.title||'none'));
      }finally{window.removeEventListener('message',receive);}
    }
    async function inspectSurface(id,phase){
      await tick(600);
      if(phase==='initial'||phase==='return'){
        const active=frame();
        let info;
        const receive=e=>{if(e.source===active.contentWindow&&e.data?.canvasInfo)info=e.data.canvasInfo;};
        window.addEventListener('message',receive);
        try{
          active.contentWindow.postMessage({inspectCanvasName:true},'*');
          await wait(()=>info,id+' canvas accessibility',3000);
          check(active.title&&info.name===active.title+(options.english?' workspace':' 작업 영역')&&info.shortcut==='F10'
            &&info.help?.includes(options.english?'File menu':'파일 메뉴'),id+' canvas label for '+active.title+' '+JSON.stringify(info));
        }finally{window.removeEventListener('message',receive);}
      }
      const samples=[];
      for(let i=0;i<9;i++){
        check(selected()?.dataset.tool===id&&frame(),id+' surface lost');
        const name=id+'-'+phase+'-'+i;
        const [black,distinct,lightPanel]=await test({surface:name});
        if(black>2500||distinct<20)failures.push(name);
        if(lightPanel>20)failures.push(name+' light pixels behind the dark panel: '+lightPanel);
        samples.push([black,distinct,lightPanel]);
        await tick(105);
      }
      await log('  surface',id,phase,'black max',Math.max(...samples.map(a=>a[0])),
        'nonuniform min',Math.min(...samples.map(a=>a[1])),'of 2560',
        'light pixels in dark panel',Math.max(...samples.map(a=>a[2])));
    }
    // Switching away and back needs peers. A targeted run only opens the
    // relevant tab groups. The unfiltered release check still visits all 17.
    const groups=options.languages&&options.only.length?[options.only]:
      options.only.length?sets.filter(group=>group.some(id=>options.only.includes(id))):sets;
    check(groups.length&&options.only.every(id=>sets.flat().includes(id)),'unknown tab test editor');
    for(const pack of groups){
      const surfaces=[],wasReady=[],n=pack.length;
      for(const [i,id] of pack.entries()){
        if(i){
          if(i%2)await key('t',17,{command:true});else await click('#studio-new-tab');
          await wait(()=>q('#studio .studio-choices')?.getClientRects().length&&tabs().length===i+1,id+' choose');
          await verify(i+1,'');
        }
        await click((i?'#studio ':'')+'[data-studio="'+id+'"]');
        await wait(()=>q('#studio-progress')?.hidden&&selected()?.dataset.tool===id,id+' start',60000);
        if(id==='pdf'||id==='film')await wait(()=>!q('#studio-mode').hidden,id+' mode picker');
        await tick(350);await verify(i+1,id);
        check(new Set(tabs().map(b=>b.title)).size===i+1,id+' duplicate titles');
        surfaces.push(frame().contentWindow);
        wasReady.push(q('#studio-status')?.textContent===(options.english?'Ready':'준비됨'));
        if(options.display&&(!options.only.length||options.only.includes(id))){
          await inspectSurface(id,'initial');
          for(const width of [780,1200]){
            await test({cadWidth:width});
            await wait(()=>window.innerWidth===width,id+' width '+width);
            await inspectSurface(id,width===780?'narrow':'wide');
          }
        }
        if(id==='pdf')await snap('pdf-tabs');
      }
      if(options.languages){
        const start=options.english?'en':'ko';
        const original=await Promise.all(surfaces.map(surface=>{
          const f=all('#studio iframe').find(f=>f.contentWindow===surface);
          return window.readStudioLanguage(f,start);
        }));
        if(options.languagePaint){
          check(n===1&&innerWidth===1200&&innerHeight===760&&options.screens,'one tool and a standard 1200 x 760 viewport required');
          await tick(1540);
          await snap(pack[0]+'-cold-'+start);
        }
        for(const lang of [start==='en'?'ko':'en',start]){
          await click('#studio-back');
          await wait(()=>q('#officer-startup .resume-studio')?.getClientRects().length,'park projects');
          change(q('#folio-language'),lang);
          await click('#officer-startup .resume-studio');
          await wait(()=>tabs().length===n,'restore projects');
          for(const [i,id] of pack.entries()){
            await click(tabs()[i]);
            await wait(()=>selected()===tabs()[i]&&frame()?.contentWindow===surfaces[i],id+' original frame');
            const state=await window.readStudioLanguage(frame(),lang);
            if(wasReady[i]){
              const label=lang==='en'?'Ready':'준비됨',status=q('#studio-status');
              check(status.textContent===label&&status.title===label,id+' status in '+lang+' '+status.textContent);
            }
            check(state===original[i],id+' project state changed in '+lang+' '+original[i]+' to '+state);
            check(all('#studio .menubar button').filter(b=>b.firstChild.textContent.trim()===(lang==='en'?'File':'파일')).length===1,id+' translated menu');
            // The Rust locale switches before a parked canvas has a chance
            // to display the new labels on the compositor.
            if(options.languagePaint){
              // Observe idle paint before cursor motion and window resizing
              // can trigger a new render and mask an earlier stale surface.
              await tick(450);
              await test({snapshot:id+'-early-'+lang});
              await tick(730);
            }else await tick(1200);
            await snap(id+'-language-'+lang);
            if(options.languagePaint){
              await tick(2200);
              await snap(id+'-settled-'+lang);
              await test({action:'move',track:[[532,270],[550,276]]});
              await tick(760);
              await snap(id+'-move-'+lang);
              await test({panelWidth:1200,panelHeight:900});
              await tick(470);
              await test({panelWidth:1200,panelHeight:760});
              await tick(770);
              await snap(id+'-resize-'+lang);
            }
          }
          await log('  language',lang,pack.join(' '),'in place');
        }
      }
      await snap(pack[0]+'-mixed');
      const strip=q('#studio .studio-tabs').getBoundingClientRect();
      const edge=n>1&&tabs().find(t=>{
        const r=t.getBoundingClientRect();
        return r.left<strip.left-r.width*.15&&r.right>strip.left+20;
      });
      if(edge){
        const close=edge.querySelector('.studio-tab-x');
        await wait(()=>getComputedStyle(close).pointerEvents==='none','clipped tab close target',1400);
        const r=close.getBoundingClientRect();
        await test({x:r.x+r.width/2,y:r.y+r.height/2});
        await wait(()=>selected()===edge,'click left edge',1500);
        await verify(n,edge.dataset.tool);
        await click(tabs()[n-1]);await verify(n,pack[n-1]);
        await log('  edge selected without closing',pack[0]);
      }
      // Real key events must arrive at each new sandbox, including those
      // whose previous focused element was an editor-owned text input.
      for(const shift of n>1?[false,true]:[]){
        tabPhase=shift?'reverse':'forward';
        for(let i=0;i<n;i++){
          const to=shift?(2*n-i-2)%n:i;
          await key('\t',48,{control:true,shift});
          await wait(()=>selected()===tabs()[to],'Ctrl+Tab to '+pack[to],2200);
          await verify(n,pack[to]);
          check(frame().contentWindow===surfaces[to],pack[to]+' lost original canvas');
          if(options.display&&!shift&&(!options.only.length||options.only.includes(pack[to]))){
            await verifyInactiveFocus(surfaces[(to+n-1)%n],pack[to]);
            await inspectSurface(pack[to],'return');
          }
        }
      }
      tabPhase='arrow';
      selected().focus();
      await key('\uf703',124);await verify(n,pack[0]);
      check(document.activeElement===tabs()[0],pack[0]+' tab focus');
      await key('\uf702',123);await verify(n,pack[n-1]);
      tabPhase='closing';
      for(let i=n-1;i>=0;i--){
        await click(tabs()[i]);await verify(i+1,pack[i]);
        await key('w',13,{command:true});
        await wait(()=>tabs().length===i||q('#studio-confirm[open]'),'close '+pack[i],3000);
        if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
        await wait(()=>tabs().length===i,'closed '+pack[i]);
        if(i)await verify(i,pack[i-1]);
      }
      check(!q('#studio'),'return to launcher');
      await log('  tab cycle OK',pack.join(' '));
    }
    check(!failures.length,'editor surface failures '+failures.join(', '));
    return 'switched '+[...new Set(groups.flat())].join(' ');
  }
  if(options.relaunch){
    const targets=buttons.filter(b=>options.only.includes(b.dataset.studio));
    check(targets.length>0,'set STUDIO_TOOLS with --relaunch');
    const attempts=options.freshLaunch?2:15;
    for(let attempt=1;attempt<=attempts;attempt++){
      for(const b of targets){
        const id=b.dataset.studio,cold=performance.now();
        await click(b);
        await wait(()=>q('#studio-progress')?.hidden,id+' launch '+attempt,options.freshLaunch?120000:55000);
        const ready=Math.round(performance.now()-cold);
        if(options.freshLaunch)await log('renderer path',q('#studio iframe')?.src);
        await tick(400);
        check(q('#studio iframe')?.isConnected && q('#studio-progress')?.hidden,id+' initialized');
        await closeAllTasks();
        if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
        await wait(()=>!q('#studio'),id+' close '+attempt);
        await log(id,attempt,ready,'ms');
      }
    }
    return 'opened '+attempts+' times each '+options.only.join(' ');
  }
  if(options.batch){
    check(options.native,'batch check requires native input');
    await click('[data-studio="photo"]');
    await wait(()=>q('#studio-progress')?.hidden,'photo',65000);
    await batchPhotos();
    return 'batch export (12 photos at three sizes, one intentionally invalid input)';
  }
  if(options.bench)return bench();
  for(const b of buttons){
    saved.length=0;
    const id=b.dataset.studio;
    if(options.coverage)window.studioEvidence.start();
    if(options.cad?id!=='cad':options.only.length&&!options.only.includes(id))continue;
    const cold=performance.now();
    await log(id,'starting');
    await click(b);
    await wait(()=>q('#studio-progress')?.hidden,id+' init',55000);
    const ready=Math.round(performance.now()-cold);
    await log('  ready',ready,'ms');
    const frame=q('#studio iframe');
    check(frame.title&&frame.getAttribute('sandbox')==='allow-scripts'&&!frame.contentDocument,id+' isolation');
    await tick(450);
    let first=0, drawingCopy;
    try{
      if(options.chrome){
        const shown=el=>!!el?.getClientRects().length;
        const menuButtons=()=>all('#studio .menubar>button').filter(shown);
        const label=b=>b.firstChild.textContent;
        const bar=q('#studio .studio-navigation'),top=bar.getBoundingClientRect();
        const compact=()=>{
          const labels=menuButtons().map(label);
          check(new Set(labels).size===labels.length&&labels.filter(v=>v==='파일').length===1,id+' repeated menus '+labels);
          check(!shown(q('#studio-bar'))&&all('#studio [role=menubar]').filter(shown).length===1,id+' second toolbar');
          check(bar.scrollWidth<=bar.clientWidth+1&&q('#studio .studio-tabs').clientWidth>=100,id+' clipped tab strip');
          check(!menuButtons().some(b=>/craft\b|크래프트/i.test(b.textContent)),id+' imported menu title');
          check(all('#studio [role=tablist]').filter(shown).length===1&&all('#studio [role=tab][aria-selected=true]').length===1,id+' multiple tabs');
          for(const node of [...menuButtons(),q('#studio [role=tab][aria-selected=true]'),q('#studio-more')]){
            const r=node.getBoundingClientRect();
            check(r.top>=top.top-1&&r.bottom<=top.bottom+1&&r.height>0,id+' wrapped '+node.title);
          }
        };
        const commands=async()=>{
          for(const item of menuButtons().filter(b=>!b.dataset.group).map(label)){
            const button=menuButtons().find(b=>label(b)===item);
            await click(button);
            await wait(()=>!q('#studio .studio-popup').hidden&&!q('.studio-tool-actions[aria-busy=true]'),id+' open '+item,18000);
            check(q('.studio-popup button')&&!q('[data-command=toggle-menus]'),id+' empty menu '+item);
            const btns=all('.studio-popup button'),entries=btns.map(b=>b.dataset.command||b.dataset.toolAction).filter(Boolean);
            check(new Set(entries).size===entries.length,id+' repeated command '+item+' '+entries.filter((k,i)=>entries.indexOf(k)!==i));
            if(item==='편집')for(const word of ['실행 취소','다시 실행']){
              check(btns.filter(b=>b.querySelector('span:nth-child(2)')?.textContent?.trim()===word).length===1,id+' repeated '+word);
            }
            if(item==='파일'){
              check(entries.filter(k=>k==='open').length===1&&entries.filter(k=>k==='save').length===1,id+' open/save missing');
              check((id==='fig'?['mode:board','mode:templates','mode:history']:id==='pdf'?['mode:file.properties','mode:print.dialog']:[]).every(k=>entries.includes(k)),id+' file commands');
              await snap(id+'-file');
            }
            if(options.trace)await log('  menu',id,item,btns.length,all('.studio-popup [data-tool-action]').length);
            await click(button);check(q('.studio-popup').hidden,id+' toggle '+item);
          }
        };
        const categories=['grid','deck','word','solid'].includes(id);
        if(categories)await wait(()=>shown(q('#studio-fold')),id+' missing ribbon');
        await tick(1450);compact();await snap(id+'-main');
        await commands();
        if(categories){
          const current=()=>q('#studio .menubar .current-group')?.dataset.group;
          const to=menuButtons().find(b=>b.dataset.group&&b.dataset.group!==current());
          if(to){
            const key=to.dataset.group;
            await click(to);await wait(()=>current()===key,id+' group '+key,6000);
            await tick(700);compact();await snap(id+'-changed');
          }
          const visited=new Set();
          for(const b of menuButtons().filter(b=>b.dataset.group)) {
            const key=b.dataset.group;
            if(visited.has(key)||current()===key)continue;
            const visible=menuButtons().find(v=>v.dataset.group===key);
            if(!visible)continue;
            await click(visible);await wait(()=>current()===key,id+' group '+key,6000);compact();visited.add(key);
          }
          await log('  groups',id,visited.size+(to?1:0),'menus',menuButtons().length);
          const fold=q('#studio-fold');
          await click(fold);await wait(()=>fold.getAttribute('aria-expanded')==='false',id+' collapse',6000);
          await tick(700);compact();await snap(id+'-fold');
          await click(fold);await wait(()=>fold.getAttribute('aria-expanded')==='true',id+' expand',6000);
        }
        if(['pdf','film'].includes(id)){
          const picker=q('#studio-mode');
          await wait(()=>shown(picker),id+' modes');
          const keys=[...picker.options].map(o=>o.value),restart=picker.value;
          check(keys.length===(id==='pdf'?5:3),id+' mode count');
          for(const key of [...keys.filter(k=>k!==restart),restart]){
            change(picker,key);await tick(820);check(picker.value===key&&!error(),id+' switching mode '+key);
            compact();await snap(id+'-mode-'+key);
          }
        }
        if(options.tabs&&id==='deck'){
          const blank=await exportTo('pptx');
          const input=q('#studio-input'),dt=new DataTransfer();
          dt.items.add(new File(['not a presentation'],'깨진 파일.pptx'));
          input.files=dt.files;input.dispatchEvent(new Event('change'));
          await wait(()=>error()&&!q('#studio-save').disabled,'invalid deck');
          check(all('.studio-tab').length===1&&!q('.studio-tab').title.includes('깨진'),'blank lost after error');
          await file(new File([blank.bytes],'첫 문서.pptx'));
          check(all('.studio-tab').length===1&&q('.studio-tab').title.includes('첫 문서'),'spare automatic tab');
          await file(new File([blank.bytes],'둘째 문서.pptx'));
          check(all('.studio-tab').length===2,'missing named deck');compact();await snap('deck-named');
        }
        await click('#studio-more');check(shown(q('#studio-bar')),id+' quick panel');
        await snap(id+'-quick');
        await click('#studio-more');compact();
        await closeAllTasks();if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
        await wait(()=>!q('#studio'),id+' close');logTimes.push(id+' single');continue;
      }

      if(options.productivity&&id==='fig')return await productivity();
      if(options.cad){
        let result;
        window.addEventListener('message',e=>{if(e.source===frame.contentWindow&&(e.data?.benchResult||e.data?.benchError))result=e.data;});
        frame.contentWindow.postMessage('measure-commands','*');
        await wait(()=>result,'CAD benchmark',240000);
        check(!result.benchError,result.benchError);
        await snap('cad-timing');
        return JSON.stringify(result.benchResult);
      }
      if(options.catalog){
        window.recordedProblem=null;window.recordedCatalog=null;
        await snap(id+'-start');await click('#studio-palette-toggle');
        await wait(()=>window.recordedProblem||window.recordedCatalog?.id===id,'catalog '+id,18000);
        check(!window.recordedProblem,window.recordedProblem);
        const rows=window.recordedCatalog.rows;
        check(rows.length>1&&new Set(rows.map(x=>x.id)).size===rows.length,id+' command listing');
        // Inspect the catalogue from the running pack. An unavailable launch
        // action should not reach the palette even when the pack registers it.
        const external={
          fig:['image.editInPhotoCraft','image.syncEdits','collab.registerLinks'],
          light:['photo.editExternal','photo.editInPhotoCraft','photo.editInExternal','photo.openOriginalInExternal'],
          design:['links.editOriginal','links.reveal'],vector:['links.reveal']
        };
        for(const key of external[id]||[])check(!rows.some(row=>row.id===key),id+' external command '+key);
        await wait(()=>q('#studio-filter option[value="all"]')&&q('#studio-hits .studio-hit'),id+' command list ready');
        if(options.palette){
          // Exercise the real view, including rows beyond the first page. Do not invoke
          // a command for this check. The editing workflows report execution separately.
          const filter=q('#studio-filter'),query=q('#studio-query'),list=q('#studio-hits');
          const entries=new Map(rows.map(c=>[c.id,c]));
          change(filter,'all');
          const keyboard=k=>query.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
          const rendered=()=>q('#studio-hits .studio-hit[aria-selected=true]');
          const count=Number(q('#studio-count').textContent.split('개')[0].replaceAll(',',''));
          check(count>0&&Number.isSafeInteger(count),id+' no commands');
          const visited=new Set(),different=[],issues=[],groups=new Map(),uncategorized=[];
          const knownGroups=new Set([...filter.options].filter(x=>x.value.startsWith('group-')).map(x=>x.textContent));
          for(let i=0;i<count;i++){
            const hit=rendered(),key=hit?.dataset.command;
            check(hit?.id===query.getAttribute('aria-activedescendant')&&list.children[i]===hit,id+' keyboard position '+i);
            check(key&&!visited.has(key),id+' duplicate selection '+key);
            visited.add(key);
            const title=hit.querySelector('span').textContent,enabled=!hit.classList.contains('unavailable');
            check(title&&title===q('#studio-detail h3')?.textContent,id+' wrong detail '+key);
            check(enabled===!!q('#studio-detail button[type=submit]')&&enabled!==!!q('#studio-detail .studio-disabled'),id+' wrong availability '+key);
            const cmd=entries.get(key);
            if(cmd){
              const group=q('#studio-detail .studio-path')?.textContent.split(' · ')[0];
              check(group&&knownGroups.has(group),id+' unknown command group '+key+' '+group);
              if(!groups.has(group))groups.set(group,new Set());
              groups.get(group).add(key);
              if(group==='기타'||!/[가-힣]/.test(group))uncategorized.push([key,group]);
              const hint=hit.querySelector('small').textContent;
              const shortcut=hint===group?'':hint;
              if(options.strictPalette){
                check(!/\b(?:Mod|Cmd|Ctrl|Alt|Shift)\+/.test(hint),id+' raw shortcut '+key+' '+hint);
                check(!['⌘T','⇧⌘P','⌃⌘S'].includes(hint),id+' reserved shortcut '+key+' '+hint);
                check(q('#studio-detail .studio-path').textContent===[group,shortcut].filter(Boolean).join(' · '),id+' shortcut mismatch '+key);
              }
              cmd.palette={title,enabled,group,shortcut};
              if(!/[가-힣]/.test(title)||/[a-z]+craft\b/i.test(title))different.push([key,title]);
              check(!cmd.restricted||!enabled,id+' restricted action enabled '+key);
            }
            if(i+1<count)keyboard('ArrowDown');
            if(i%50===49)await tick(1);
          }
          change(filter,'all');
          // Check every command group in the actual drop-down, not just its label.
          for(const [group,expected] of groups){
            change(filter,'group-'+group);
            const seen=new Set();
            const size=Number(q('#studio-count').textContent.split('개')[0].replaceAll(',',''));
            for(let i=0;i<size;i++){
              const key=rendered()?.dataset.command;
              check(key&&!seen.has(key),id+' duplicate command in '+group);
              if(entries.has(key))check(expected.has(key),id+' stray command '+key+' in '+group);
              seen.add(key);
              if(i+1<size)keyboard('ArrowDown');
              if(i%50===49)await tick(1);
            }
            check([...expected].every(k=>seen.has(k)),id+' incomplete group '+group);
          }
          await log('  groups',groups.size,'unclassified',uncategorized.length,JSON.stringify(uncategorized.slice(0,4)));
          change(filter,'all');
          // Search command IDs verbatim, including an inactive command whose prefix
          // also matches an active one. This only tests what Enter would select.
          let searched=0;
          for(const cmd of rows){
            if(!cmd.palette)continue;
            change(query,cmd.id);
            cmd.palette.search=rendered()?.dataset.command===cmd.id;
            if(!cmd.palette.search)issues.push([cmd.id,rendered()?.dataset.command]);
            if(++searched%32===0)await tick(1);
          }
          change(filter,'quick');
          await log('  palette',id,visited.size,'visible',different.length,'review',issues.length,'search',JSON.stringify(issues.slice(0,6)));
          if(options.strictPalette){
            check(!issues.length,id+' exact command search');
            check(!uncategorized.length,id+' command groups '+JSON.stringify(uncategorized.slice(0,6)));
            check(!different.length,id+' command titles require Korean '+JSON.stringify(different.slice(0,6)));
          }
        }
        await test({catalog:id,rows:JSON.stringify(rows)});await snap(id+'-palette');
        await log(' ',id,rows.length,rows.filter(r=>!r.restricted).length);
        await closeDialog('#studio-palette');
        await closeAllTasks();if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
        await wait(()=>!q('#studio'),id+' close');logTimes.push(id+' '+rows.length);continue;
      }
      switch(id){
        case 'word':{
          first=await run('word.brief',{title:'겨울 전시 기획안',body:'첫 문단입니다.\n행사 장소  로비\n한글 닭값 꽃잎 읽기'});
          await run('edit.replaceAll',{text:'로비',with:'전시실'});
          const docx=await exportTo('docx');
          check(docx.name==='겨울 전시 기획안.docx','generated Word name '+docx.name);
          const doc=window.fflate.unzipSync(new Uint8Array(docx.bytes))['word/document.xml'];
          const xml=new TextDecoder().decode(doc).replace(/<[^>]*>/g,'');
          check(xml.includes('겨울 전시 기획안')&&xml.includes('전시실')&&xml.includes('한글 닭값 꽃잎 읽기')&&!xml.includes('로비'),'Word text '+xml.slice(0,160));
          const pdf=await exportTo('pdf');
          check(new TextDecoder().decode(pdf.bytes.slice(0,5))==='%PDF-','word PDF');
          await exportTo('txt');
          break;
        }
        case 'pdf':{
          for(const [url,f] of [['/fixture.pdf','원본.pdf'],['/revision.pdf','수정본.pdf']]){
            const a=await (await fetch(url)).arrayBuffer();await file(new File([a],f,{type:'application/pdf'}));
          }
          first=await run('page.compareCopy');await snap('pdf-diff');
          const annotated=await exportTo('pdf');
          check(annotated.name==='본문 변경 표시.pdf','compare name '+annotated.name);
          await run('page.copyRange',{first:2,last:2});
          const excerpt=await exportTo('pdf');
          check(excerpt.name==='추출 2-2.pdf'&&q('#studio-filename').textContent===excerpt.name,'excerpt name '+excerpt.name);
          check(new TextDecoder().decode(excerpt.bytes.slice(0,5))==='%PDF-','extracted PDF');
          if(options.tabs){
            await wait(()=>q('#studio-auto')?.textContent.includes('복구본'),'background tab recovery',26000);
            await click('#studio-shelf');
            await wait(()=>q('#studio-collection[open] .studio-section-actions button'),'recovery filters');
            const showAll=q('#studio-collection .studio-section-actions button');
            if(showAll.getAttribute('aria-pressed')!=='true')await click(showAll);
            await wait(()=>q('#studio-collection[open] .studio-shelf-item[data-kind=auto]'),'loaded recovery items');
            const auto=all('.studio-shelf-item[data-kind=auto] strong').map(n=>n.textContent);
            check(auto.includes('본문 변경 표시.pdf')&&!auto.includes(excerpt.name),'incorrect recovery items '+auto.join('|'));
            await log('  inactive tab recovery OK',auto.join('|'));
            await snap('pdf-recovery');await click('#studio-collection .dialog-title button');
            await wait(()=>!q('#studio-collection[open]'),'close recovery items');
          }
          break;
        }
        case 'grid':{
          first=await run('grid.report',{data:'분류\t금액\n상품\t120000\n배송\t1000\n상품\t5000\n인쇄\t36000',title:'비용 비교'});
          const book=await exportTo('xlsx');
          check(book.name==='비용 비교.xlsx','generated grid name '+book.name);
          check(new TextDecoder().decode(book.bytes.slice(0,2))==='PK','XLSX');
          const csv=await exportTo('csv');
          const report=new TextDecoder().decode(csv.bytes).normalize('NFC');
          check(['분류,금액 합계','상품,125000','총합계,162000'].every(x=>report.includes(x)),'pivot result '+report.slice(0,160));
          break;
        }
        case 'deck':{
          if(options.tabs){
            const blank=await exportTo('pptx');
            await run('slide.new',{title:'첫 문서 보존',body:'한글 수정본'});
            await file(new File([blank.bytes],'검토 자료.pptx'));
            const original=all('.studio-tab')[0];
            check(all('.studio-tab').length===2&&original.title.includes('*'),'original modified slides lost');
            await click(original);await wait(()=>original.getAttribute('aria-selected')==='true','return to original');
            const unpacked=window.fflate.unzipSync(new Uint8Array((await exportTo('pptx')).bytes));
            check(Object.entries(unpacked).some(([k,v])=>/^ppt\/slides\/slide\d+\.xml$/.test(k)&&
              new TextDecoder().decode(v).includes('첫 문서 보존')),'modified deck content');
            await log('  retained modified deck');
          }
          first=await run('deck.outline',{text:'# 겨울 전시\n- 서울 전시장\n- 행사 일정\n\n# 다음 순서\n- 참가 신청\n- 최종 확인'});
          await run('slide.notes',{text:'발표자 노트 보존 확인'});
          const slides=await exportTo('pptx');
          check(slides.name==='겨울 전시.pptx','generated slides name '+slides.name);
          check(new TextDecoder().decode(slides.bytes.slice(0,2))==='PK','slide PPTX');
          const page=window.fflate.unzipSync(new Uint8Array(slides.bytes))['ppt/slides/slide1.xml'];
          const xml=new TextDecoder().decode(page);
          check(xml.includes('겨울 전시')&&xml.includes('lang="ko-KR"'),'Korean title and proofing language '+(xml.match(/lang="[^"]*"/g)||[]).slice(0,10));
          const pdf=await exportTo('pdf');
          check(new TextDecoder().decode(pdf.bytes.slice(0,5))==='%PDF-','slide PDF');
          break;
        }
        case 'vector':{
          first=await run('vector.pass',{title:'겨울 기획전',note:'한글 닭값 꽃잎 읽기   ·   전시실'});
          const png=await exportTo('png');await log('  pass',await dimensions(png));
          await exportTo('svg');await exportTo('pdf');await exportTo('dxf');
          break;
        }
        case 'fig':{
          first=await run('fig.cover',{title:'겨울 디자인 워크숍'});
          const img=await exportTo('png');
          check(await dimensions(img)==='1080x1080','frame export bounds');
          check(await titleInk(img)>4000,'Korean title missing');
          const svg=await exportTo('svg');
          check(new TextDecoder().decode(svg.bytes).includes('<svg'),'card SVG');
          const pdf=await exportTo('pdf');
          check(new TextDecoder().decode(pdf.bytes.slice(0,5))==='%PDF-','card PDF');
          break;
        }
        case 'light':{
          await file(await image(options.presets?'촬영 정보.jpg':'사진.png'));
          first=await run('light.balance',{exposure:.65});
          const img=await exportTo('png');
          check(await dimensions(img)==='320x180','develop dimensions');
          const p=await pixel(img);
          check(p[0]>70&&p[3]===255,'develop exposure '+p);
          await log('  developed',String(p));
          const xml=await exportTo('xmp');
          check(new TextDecoder().decode(xml.bytes).includes('0.65'),'exposure metadata');
          await run('photo.virtualCopy');
          break;
        }
        case 'material':{
          first=await run('material.finish',{name:'황동 판재',size:'256'});
          const img=await exportTo('png');
          check(img.name.normalize('NFC')==='황동 판재.png','material project name: '+img.name);
          check(await dimensions(img)==='256x256','material size');
          const rgb=await pixel(img);
          check([180,132,89].every((v,i)=>Math.abs(rgb[i]-v)<=2),'material color '+rgb);
          const set=await exportTo('zip');
          check(new TextDecoder().decode(set.bytes.slice(0,2))==='PK','maps');
          check((await exportTo('mcmat')).bytes.byteLength>128,'smart material');
          break;
        }
        case 'design':{
          first=await run('design.brochure',{title:'겨울 디자인 워크숍',body:'일시 12월 20일\n장소 1층 전시실\n\n직접 작업물을 만들고 함께 살펴봅니다.',pages:2});
          await run('layout.pages.insert',{count:1});
          const pdf=await exportTo('pdf');
          check(new TextDecoder().decode(pdf.bytes.slice(0,5))==='%PDF-','brochure PDF');
          for(const type of ['pptx','epub']){
            const layout=await exportTo(type);
            check(new TextDecoder().decode(layout.bytes.slice(0,2))==='PK',type);
          }
          break;
        }
        case 'ani':{
          await run('doc.set_stage',{width:640,height:360,fps:12});
          first=await run('ani.fly',{text:'반가워요',frames:16,size:48,rise:42});
          const last=await exportTo('png');
          check(await dimensions(last)==='640x360','animation frame');
          const bitmap=await createImageBitmap(new Blob([last.bytes]));
          const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
          const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
          const px=ctx.getImageData(0,0,640,360).data,ys=new Set();
          for(let i=0;i<px.length;i+=4)if(px[i+3]>128&&px[i+2]>px[i]+70)ys.add(Math.floor(i/2560));
          check(ys.size>=28&&Math.min(...ys)>90&&Math.max(...ys)<275,'motion title clipped '+Math.min(...ys)+'…'+Math.max(...ys));
          await run('timeline.goto',{frame:1});
          const initial=await exportTo('png');
          check(initial.bytes.byteLength!==last.bytes.byteLength,'empty or frozen motion');
          await run('timeline.goto',{frame:11});
          const gif=await exportTo('gif');
          check(new TextDecoder().decode(gif.bytes.slice(0,3))==='GIF','animated gif');
          await exportTo('apng');await exportTo('svg');await exportTo('webp');await exportTo('lottie');break;
        }
        case 'photo':{
          await file(await image());
          await shortcut();await select('photo.pop');
          await snap('photo-commands');
          await click('#studio-record');
          first=await run('photo.pop');
          await run('image.imageSize',{percent:50});
          check(q('#studio-recording').textContent.includes('3단계'),'recording');
          await click('#studio-recording');
          change(q('#studio-detail [aria-label="작업 순서 이름"]'),'웹 이미지 만들기');
          await snap('photo-sequence');
          await click('#studio-detail button.studio-primary');
          await wait(()=>!q('#studio-palette[open]'),'save macro');
          const result=await exportTo('png');
          check(await dimensions(result)==='160x90','size after edit');
          await click('[data-quick^=my-]');
          await wait(()=>error()||state()?.includes('3단계 완료'),'run macro');
          check(!error()&&await dimensions(await exportTo('jpg'))==='80x45','replay dimensions');
          await batchPhotos();if(options.large)await largeBatch();
          const psd=await exportTo('psd');
          check(new TextDecoder().decode(psd.bytes.slice(0,4))==='8BPS','PSD');
          break;
        }
        case 'cad':{
          await run('drawing');
          await select('cad.plate',{diameter:4});
          await snap('cad-design');
          first=await run('cad.plate',{diameter:4});
          check(state().includes('8단계'),'plate');
          await run('circle',{},'circle 15 20 3');
          await run('text',{x:16,y:29,height:3,text:'한글 장착판'});await exportTo('png');
          const dxf=new TextDecoder().decode((await exportTo('dxf')).bytes);
          check((dxf.match(/\bCIRCLE\b/g)||[]).length>=5,'hole count');
          const dwg=await exportTo('dwg');drawingCopy=dwg.bytes;
          check(/^AC10\d\d/.test(new TextDecoder().decode(dwg.bytes.slice(0,6))),'DWG signature');
          const pdf=await exportTo('pdf');check(new TextDecoder().decode(pdf.bytes.slice(0,4))==='%PDF','PDF');
          break;
        }
        case 'solid':{
          first=await run('solid.plate',{bodyName:'한글 장착판'});
          await run('document.inspect');
          await snap('solid-measures');
          const o=JSON.parse(q('#studio-detail pre').textContent);
          check(o.bodies[0]?.name==='한글 장착판'&&o.bodies[0].visible,'Korean part '+JSON.stringify(o.bodies[0]));
          check(o.bodies.length===1&&Math.abs(o.bodies[0].volume_mm3-(80*50-25*Math.PI)*4)<2,'volume '+o.bodies[0]?.volume_mm3);
          await closeDialog('#studio-palette');
          const stl=await exportTo('stl');
          check(stl.bytes.byteLength>500,'stl');await exportTo('step');
          await run('body.rename',{body:'한글 장착판',name:'장착판 보강형'});
          await run('browser.visibility',{body:'장착판 보강형',state:'hide'});
          await exportTo('sc');
          break;
        }
        case 'texture':{
          const data='v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n';
          if(options.presets)await run('texture.start',{mesh:'cube',resolution:'512'});
          else await file(new File([data],'모델.obj'));
          first=await run('texture.coat');
          const preview=await exportTo('png');
          check(!/^(?:0x|.*x0$)/.test(await dimensions(preview)),'view size');
          const maps=await exportTo('zip'),glb=await exportTo('glb');
          check(new TextDecoder().decode(maps.bytes.slice(0,2))==='PK','material archive');
          check(new TextDecoder().decode(glb.bytes.slice(0,4))==='glTF','GLB');break;
        }
        case 'effect':{
          await file(await image());
          first=await run('effect.title',{text:'첫 번째 장면',width:640,height:360});
          break;
        }
        case 'film':{
          await file(options.film?new File([await (await fetch('/fixture.mp4')).blob()],'샘플.mp4',{type:'video/mp4'}):await image());
          first=await run('film.assemble');
          await run('film.splitAt',{seconds:.5});
          check(/분할한 트랙 [1-9]/.test(state()),'split');
          await run('graphics.newText',{text:'한글 닭값 꽃잎',size:32,seconds:1});await tick(420);break;
        }
        case 'sound':first=await run('sound.podcast');break;
      }
      const closeWorkspace=async()=>{
        const surfaces=all('#studio iframe').length;
        await closeAllTasks();
        // Each modified workspace is confirmed independently, including the
        // original when the restored copy is still open.
        for(let i=0;i<surfaces&&q('#studio');i++){
          await wait(()=>!q('#studio')||q('#studio-confirm[open]'),id+' confirm '+i);
          const confirmation=q('#studio-confirm[open]');
          if(!confirmation)break;
          await click(confirmation.querySelector('[value=leave]'));
          await wait(()=>!confirmation.open,id+' leave confirmed');
        }
        await wait(()=>!q('#studio'),id+' close');
      };
      if(options.formats){
        await checkExports({id,check,click,wait,q,error,closeDialog,exportTo,log,dimensions});
      }
      if(options.presets){
        check(options.coverage,'--presets requires STUDIO_COVERAGE');
        const {rows,failed}=await checkPresets({id,options,file,image,exportTo,select,click,wait,tick,q,error,log,closeDialog,snap,state,
          runFixture:window.studioEvidence.fixture});
        await test({coverage:id,rows:JSON.stringify(rows)});
        await closeWorkspace();
        check(!failed.length,'Failed presets '+failed.join(', '));
        logTimes.push(id+' presets '+rows.presets.length);
        continue;
      }
      if(options.cases||options.newTabs){
        check(options.coverage,'--cases requires STUDIO_COVERAGE');
        const rows=await window.studioEvidence[options.cases?'cases':'newTab'](id,options.trace?log:null,{
          editing: options.editCases,
          pdfPages:async()=>{
            const output=await exportTo('pdf')
            const doc=await window.PDFLib.PDFDocument.load(output.bytes)
            return doc.getPages().map(page=>({
              width:page.getWidth(),height:page.getHeight(),rotation:page.getRotation().angle
            }))
          },
          raster:async(format='png',x=1,y=1)=>{
            const image=await exportTo(format)
            return {size:await dimensions(image),rgba:await pixel(image,x,y)}
          },
          package:async fmt=>{
            const out=await exportTo(fmt)
            const zip=window.fflate.unzipSync(new Uint8Array(out.bytes))
            return {
              names:Object.keys(zip),
              xml(name){
                check(!!zip[name],'missing export member '+name)
                const xml=new DOMParser().parseFromString(new TextDecoder().decode(zip[name]),'application/xml')
                check(!xml.getElementsByTagName('parsererror').length,'malformed export member '+name)
                return xml
              }
            }
          },
          openPicture:async()=>file(await image('삽입 그림.png')),
          cycleTab:async shift=>{
            const tabs=()=>all('#studio .studio-tab')
            const selected=()=>q('#studio .studio-tab[aria-selected=true]')
            const n=tabs().length,at=tabs().indexOf(selected())
            check(n>1&&at>=0,'multiple workspaces available')
            const target=(at+(shift?-1:1)+n)%n
            await test({key:'\t',code:48,control:true,shift})
            await wait(()=>tabs().length===n&&tabs().indexOf(selected())===target,'switch document tabs with Ctrl+Tab',3600)
            await tick(150)
          },
          openBoard:async()=>{
            const count=()=>all('#studio .studio-tab[data-tool=fig]').length
            const was=count()
            const fileButton=all('#studio .menubar>button').find(b=>b.getClientRects().length&&b.dataset.menuKey==='F')
            check(fileButton,'board file menu')
            await click(fileButton)
            const entry='.studio-popup [data-command="mode:board"]'
            await wait(()=>q(entry),'new board in File menu')
            await click(entry)
            await wait(()=>count()===was+1,'new board beside original design')
          },
          video:options.film?async()=>{
            const result=await fetch('/fixture.mp4');
            check(result.ok,'silent video fixture');
            const bytes=new Uint8Array(await result.arrayBuffer());
            let binary='';
            for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
            return btoa(binary);
          }:null,
        });
        await test({coverage:id,rows:JSON.stringify(rows)});
        await log('  object checks',rows.cases.length,rows.checks.length);
        await closeWorkspace();
        logTimes.push(id+(options.cases?' objects':' new tabs'));
        continue;
      }
      if(options.coverage){
        const rows=await window.studioEvidence.inspect(id);
        await test({coverage:id,rows:JSON.stringify(rows)});
        await log('  completed steps',rows.steps.length,'queries',rows.queries.filter(x=>x[1]).length,'of',rows.queries.length);
      }
      const keepProject=async stage=>{
        const n=saved.length;
        await click('#studio-save');
        await wait(()=>saved.length>n||error(),'save media project');
        check(saved[n]&&!error(),'save '+stage);
        await saveArtifact(saved[n],id+'-'+stage+'.'+saved[n].name.split('.').pop());
        return saved[n];
      };
      if(id==='film'||id==='effect')await keepProject('prepared');
      await snap(id+'-active');
      if(options.checkpointKeys){
        const frame=q('#studio iframe:not([hidden])');
        const rect=frame.getBoundingClientRect();
        await test({x:Math.round(rect.x+rect.width*.53),y:Math.round(rect.y+rect.height*.48)});
        await tick(220);
        check(document.activeElement===frame,'shortcut focus '+id);
        // Keep the real picker closed and measure the workspace's own open request.
        const input=q('#studio-input');
        let opens=0;
        const observe=e=>{opens++;e.preventDefault();};
        input.addEventListener('click',observe);
        try{
          await test({key:'O',code:31,command:true,shift:true});await tick(180);
          check(!opens,id+' Cmd+Shift+O intercepted as open');
          await test({key:'o',code:31,command:true});
          await wait(()=>opens===1,id+' Cmd+O did not open a file',2000);
        }finally{input.removeEventListener('click',observe);}
        const downloads=saved.length;
        await test({key:'s',code:1,control:true,command:true});
        await wait(()=>state()?.includes('보관 완료')||error()||saved.length!==downloads,'checkpoint shortcut inside editor',6000);
        await tick(170);
        check(!error()&&state()?.includes('보관 완료')&&downloads===saved.length,id+' checkpoint shortcut / '+state());
      }else await click('#studio-store');
      await wait(()=>state()?.includes('보관 완료')||error(),'checkpoint');
      check(!error(),'checkpoint');
      await log(' ',state());await click('#studio-shelf');
      await wait(()=>q('.studio-shelf-item[data-kind=version]'),'shelf');
      await snap(id+'-shelf');
      const entry=q('.studio-shelf-item[data-kind=version]'),label=entry.querySelector('strong').textContent;
      const privateFormat={photo:'pcraft',texture:'tcraft',material:'mcraft',fig:'figcraft',design:'designcraft',
        vector:'vectorcraft',ani:'anicraft',sound:'scraftz'}[id];
      if(privateFormat){
        check(![label,entry.querySelector('strong').title,entry.querySelector('.studio-preview').textContent,state()]
          .some(text=>text.toLowerCase().includes(privateFormat)),id+' project suffix leaked into shelf '+label);
      }
      const name=label+(privateFormat?'.'+privateFormat:'');
      const beforeRestore=q('#studio-filename').textContent;
      await click(entry.querySelector('.studio-primary'));
      const tabs=['photo','design','fig','vector','pdf','grid','deck','word'].includes(id);
      // Project engines with a single working document open the restored copy
      // in a fresh tab. The original must remain intact, including unsaved edits.
      const activeSurface=()=>q('#studio iframe:not([hidden])');
      await wait(()=>q('#studio-progress')?.hidden&&(error()||
        (q('#studio-filename')?.textContent===name&&activeSurface()&&(tabs||frame.hidden))),
        id+' reopen '+name,55000);
      check(frame.isConnected&&all('#studio .studio-tabs [aria-selected=true]').length===1,id+' retained original tab');
      if(tabs)check(activeSurface()===frame,id+' reused multi-document editor');
      else check(frame.hidden&&activeSurface()!==frame,id+' retained edited project');
      await tick(1350);check(!error(),'restore '+name);
      if(id==='fig'||id==='design'){
        // An inbox may consume the file several frames later. A transient
        // filename while it is still in the queue does not prove it opened.
        const title=()=>q('#studio-filename').textContent;
        check(title()===name,id+' restored name changed after paint: '+title());
        const tabs=all('.studio-tab');
        check(tabs.length===2&&tabs[1].getAttribute('aria-selected')==='true',id+' new tab selected');
        await click(tabs[0]);
        await wait(()=>tabs[0].getAttribute('aria-selected')==='true',id+' return to source');
        check(title()===beforeRestore,id+' source renamed by pending import: '+title()+' / '+beforeRestore);
        await click(tabs[1]);
        await wait(()=>tabs[1].getAttribute('aria-selected')==='true',id+' return to restored tab');
        check(title()===name,id+' restored name missing after tab switch');
      }
      if(id==='photo')check(await dimensions(await exportTo('png'))==='80x45','restored dimensions');
      if(id==='word')check(new TextDecoder().decode((await exportTo('txt')).bytes).includes('전시실'),'restored Word');
      if(id==='pdf')check((await exportTo('pdf')).bytes.byteLength>900,'restored PDF');
      if(id==='grid')check(new TextDecoder().decode((await exportTo('csv')).bytes).includes('125000'),'restored pivot');
      if(id==='deck')check((await exportTo('pdf')).bytes.byteLength>500,'restored deck');
      if(id==='fig'){
        const orig=saved.filter(x=>x.name.endsWith('.png')).at(-1),reopened=await exportTo('png');
        check(await dimensions(reopened)==='1080x1080'&&await titleInk(reopened)>4000,'restored frame');
        check(orig&&new Uint8Array(reopened.bytes).every((value,i)=>new Uint8Array(orig.bytes)[i]===value),'restored pixels');
      }
      if(id==='light'){
        const a=await pixel(saved.find(x=>x.name.endsWith('.png'))),b=await pixel(await exportTo('png'));
        check(a.join()===b.join()&&b[3]===255,'restored photo '+a+' vs '+b);
      }
      if(id==='vector')check((await exportTo('png')).bytes.byteLength>1400,'restored vector');
      if(id==='material')check(await dimensions(await exportTo('png'))==='256x256','restored material');
      if(id==='design')check((await exportTo('pdf')).bytes.byteLength>500,'restored brochure');
      if(id==='ani')check((await exportTo('gif')).bytes.byteLength>500,'restored motion');
      if(id==='solid'){
        await run('document.inspect');
        const parts=JSON.parse(q('#studio-detail pre').textContent).bodies;
        check(parts[0]?.name==='장착판 보강형'&&parts[0].visible===false,'restored name/visibility '+JSON.stringify(parts[0]));
        await closeDialog('#studio-palette');
        await run('browser.visibility',{body:'장착판 보강형',state:'show'});
        check((await exportTo('stl')).bytes.byteLength>500,'restored solid');
        await snap('solid-restored');
      }
      if(id==='film'||id==='effect')check(state()?.includes('소스 1개'),'restored media '+name);
      if(id==='film'&&options.film){
        await wait(()=>!state()?.includes('미리보기 준비 중'),'decoding',15000);
        await log('  monitor',state());
        check(state()?.includes('미리보기 준비됨'),'first frame');
      }
      await snap(id+'-restored');
      if(options.tabs&&['word','grid','deck','pdf'].includes(id))await verifyShelf(id);
      if(id==='film'||id==='effect'){
        await keepProject('recovered');
        if(id==='film'){
          await tick(3700);await snap(id+'-settled');
          await run('playhead.set',{seconds:.4});await tick(1600);await snap(id+'-seek');
        }
      }
      if(id==='cad'){
        const input=q('#studio-input'),dt=new DataTransfer();
        dt.items.add(new File([drawingCopy],'다시 연 도면.dwg'));
        input.files=dt.files;input.dispatchEvent(new Event('change'));
        if(q('#studio-confirm[open]'))await click('#studio-confirm [value=leave]');
        await wait(()=>error()||q('#studio-filename')?.textContent==='다시 연 도면.dwg','reopen DWG');
        check(!error(),'open DWG');await snap('cad-dwg');
        const doc=new TextDecoder().decode((await exportTo('dxf')).bytes);
        check((doc.match(/\bCIRCLE\b/g)||[]).length===5&&doc.includes('한글 장착판'),'DWG labels and holes');
        await log('  DWG round trip OK');
      }
      if(id==='fig')await cards();
      if(id==='photo'){
        await run('file.new',{width:720,height:200,background:'white',resolution:72});
        await run('type.create',{text:'한글 닭값 꽃잎 읽기',x:60,y:118,size:54});
        await snap('photo-hangul');
        const result=await exportTo('png');
        check(await dimensions(result)==='720x200'&&result.bytes.byteLength>3900,'Korean photo layer');
        await saveArtifact(result,'photo-hangul.png');
        const project=await exportTo('pcraft');
        await file(new File([project.bytes],'글자.pcraft'));
        const restored=await exportTo('png');
        check(new Uint8Array(result.bytes).length===restored.bytes.byteLength&&new Uint8Array(result.bytes).every((v,i)=>new Uint8Array(restored.bytes)[i]===v),'Korean photo layer changed after reopen');
      }
      if(options.coverage)await test({coverage:id,rows:JSON.stringify(window.studioEvidence.summary())});
      await closeWorkspace();
      logTimes.push([id,ready,first].join(' '));
    }catch(e){
      await log(id+' failure',String(e),q('#studio-count')?.textContent||'',q('#studio-detail')?.innerText?.slice(0,220)||'');
      await snap(id+'-failure');throw e;
    }
  }
  check(logTimes.length,'no editors tested');
  return logTimes.join(', ');
}

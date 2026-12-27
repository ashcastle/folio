// Runs in WebKit against the built application. No product-only test APIs.
export async function officeWorkflows(options){
  const q=(s,d=document)=>d.querySelector(s);
  const visible=(s,d=document)=>[...d.querySelectorAll(s)].find(e=>e.getClientRects().length&&!e.disabled);
  const test=obj=>window.webkit.messageHandlers.studioTest.postMessage(obj);
  const log=(...a)=>test({log:a.join(' ')});
  const tick=(ms=50)=>new Promise(r=>setTimeout(r,ms));
  const type=options.only[0]||'docx',prefix='office'+type.replace(/[^a-z]/g,'');
  const snap=async name=>{if(options.screens){await tick(230);await test({snapshot:prefix+'-'+name});}};
  const fail=reason=>{throw Error(reason+' / '+[q('#toast:not([hidden])')?.innerText,q('#studio-status')?.textContent,q('dialog[open]')?.innerText?.slice(0,160),q('#status-message')?.textContent].filter(Boolean).join(' '));};
  const check=(v,s)=>{if(!v)fail(s)};
  const wait=async(fn,label,ms=20000)=>{
    const end=performance.now()+ms;
    while(!fn()){if(performance.now()>end)fail(label);await tick(25);}
  };
  const keys=async (key,code,command=false,shift=false)=>{await test({key,code,command,shift});await tick(65);};
  const point=async (x,y,count=1)=>{await test({x,y,count});await tick(90);};
  const click=async (node,fx=.5,fy=.5)=>{
    let b=typeof node==='string'?visible(node):node;
    if(!b&&typeof node==='string'){
      const tool=q(node);
      if(tool?.closest('#studio-bar')&&!tool.disabled){
        b=visible('[data-short="'+tool.id.replace('studio-','')+'"]');
        if(!b){await click('#studio-more');b=visible(node);}
      }
    }
    check(b&&b.getClientRects().length,'missing '+node);
    b.scrollIntoView({block:'nearest',inline:'nearest'});await tick(80);
    const rect=b.getBoundingClientRect(),x=rect.x+rect.width*fx,y=rect.y+rect.height*fy;
    const root=b.getRootNode();
    check(b.contains(root.elementFromPoint(x,y)),'blocked '+node+' '+root.elementFromPoint(x,y)?.outerHTML?.slice(0,120));
    const offset=b.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
    await point(x+(offset?.left||0),y+(offset?.top||0));
  };
  const saved=[];
  HTMLAnchorElement.prototype.click=function(){
    if(this.download&&this.href.startsWith('blob:'))fetch(this.href).then(r=>r.arrayBuffer()).then(bytes=>saved.push({name:this.download,bytes}));
  };
  const file=(target,f)=>{
    const dt=new DataTransfer();dt.items.add(f);
    q(target).files=dt.files;q(target).dispatchEvent(new Event('change',{bubbles:true}));
  };
  async function save(which='first'){
    const n=saved.length;
    const b=visible('[data-action=save]');
    if(b)await click(b);else await keys('s',1,true);
    await wait(()=>saved.length>n,'save '+type,13000);
    await wait(()=>q('#save-state')?.textContent!=='저장 중…','saving recovery copy');
    const out=saved[n];
    await artifact(out,which,type);
    await log('  saved',out.name,out.bytes.byteLength);return out;
  }
  async function artifact(out,which,ext){
    if(options.artifacts&&out.bytes.byteLength<12000000){
      const a=new Uint8Array(out.bytes);let raw='';
      for(let i=0;i<a.length;i+=24576)raw+=btoa(String.fromCharCode(...a.subarray(i,i+24576)));
      await test({artifact:prefix+'-'+which+'.'+ext,bytes:raw});
    }
  }
  async function transfer(expectedText){
    const title=()=>q('#window-title')?.textContent;
    const original=title();
    const error=()=>q('#studio-status.warning,#studio-progress.failed,#studio-delivery .studio-error')?.innerText;
    async function show(menu=true){
      const target=visible('button[data-menu=file]');
      if(target&&menu){await click(target);await click('#menu-popup [data-action=studio]');}
      else {
        if(q('iframe')&&document.activeElement?.tagName==='IFRAME')await click('#window-title');
        await keys('P',35,true,true);
      }
      if(!menu){
        await wait(()=>visible('#studio-new-tab'),'resume studio');
        check(q('#studio iframe:not([hidden])')===copyFrame,'working copy was replaced while parked');
        await click('#studio-new-tab');
      }
      await wait(()=>visible('#studio-active-document'),'choose document');
    }
    async function leave(){
      await click('#studio-back');
      check(!q('#studio-confirm[open]'),'back tried to close changes');
      await wait(()=>!q('#studio[open]'),'return from studio');
    }
    await show();await snap('chooser');
    const start=performance.now();
    await click('#studio-active-document');
    await wait(()=>error()||q('#studio-filename')?.textContent&&visible('#studio-more')&&q('#studio-save:enabled'),'working copy',60000);
    check(!error(),'copy '+error());
    await log('  copy ready',Math.round(performance.now()-start),'ms',q('#studio-filename').textContent);
    await tick(1100);await snap('copy');
    const copyFrame=q('#studio iframe:not([hidden])');check(copyFrame,'missing copy editor');
    const n=saved.length;
    await click('#studio-save');
    await wait(()=>error()||saved.length>n,'save copy',35000);
    check(!error(),'save copy '+error());
    const copy=saved[n],ext=copy.name.split('.').pop();
    await artifact(copy,'copy',ext);
    const expected=({hwp:'docx',hwpx:'docx',md:'docx'})[type]??type;
    check(ext===expected,'format '+ext+' '+expected);
    if(ext!=='pdf'){
      const contents=Object.entries(window.fflate.unzipSync(new Uint8Array(copy.bytes),{filter:f=>/(document|sharedStrings|slide\d+|sheet\d+)\.xml$/.test(f.name)}))
        .map(([,data])=>new TextDecoder().decode(data).replace(/<[^>]*>/g,'')).join(' ');
      check(semantic(contents).includes(expectedText),'text after transfer '+contents.slice(0,120));
    }
    await leave();
    check(title()===original,'source changed after copy');
    await log('  copy restored',copy.name,copy.bytes.byteLength);
    if(type==='xlsx'||type==='md')return;
    await show(false);
    const search=q('#studio-search');
    search.focus();search.value='입장권';search.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(()=>visible('#studio-results button'),'find pass');
    await keys('\r',36);
    await wait(()=>error()||visible('#studio-detail button[type=submit]'),'open pass',60000);
    check(!error(),'prepare '+error());
    await click('#studio-detail button[type=submit]');
    await wait(()=>error()||!q('#studio-palette[open]'),'create ticket',25000);
    check(!error(),'draw '+error());
    await click('#studio-send');
    await wait(()=>q('#studio-delivery[open] #studio-format')||error(),'open delivery');
    check(!error(),'open delivery '+error());
    const format=q('#studio-format');format.value='png';format.dispatchEvent(new Event('change'));
    await click('#studio-direct-place');
    await wait(()=>error()||!q('#studio-delivery[open]'),'insert',25000);
    check(!error(),'place '+error());
    await leave();await tick(650);await snap('placed');
    const placed=await save('placed');
    if(!['pdf','hwp'].includes(type)){
      const all=window.fflate.unzipSync(new Uint8Array(placed.bytes),{filter:f=>/(\/media\/|BinData\/)/i.test(f.name)});
      check(Object.values(all).some(bytes=>bytes.length>1000),'missing graphic');
    }
    if(type==='pptx'){
      // Check the embedded PNG and actual OOXML geometry, not just media bytes.
      const zip=window.fflate.unzipSync(new Uint8Array(placed.bytes),{filter:f=>/^ppt\/(?:presentation\.xml|slides\/slide1\.xml|slides\/_rels\/slide1\.xml\.rels|media\/.*\.png)$/i.test(f.name)});
      const parse=path=>new DOMParser().parseFromString(new TextDecoder().decode(zip[path]),'application/xml');
      const el=(node,name)=>node.getElementsByTagNameNS('*',name)[0];
      const size=el(parse('ppt/presentation.xml'),'sldSz');
      const slide=parse('ppt/slides/slide1.xml');
      const pic=el(slide,'pic'),xfrm=el(el(pic,'spPr'),'xfrm');
      const off=el(xfrm,'off'),ext=el(xfrm,'ext');
      const id=el(pic,'blip').getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');
      const rels=parse('ppt/slides/_rels/slide1.xml.rels');
      const target=[...rels.getElementsByTagNameNS('*','Relationship')].find(row=>row.getAttribute('Id')===id)?.getAttribute('Target');
      const media=zip['ppt/media/'+target?.split('/').pop()];
      check(media?.length>24,'PNG relationship');
      const pixels=new DataView(media.buffer,media.byteOffset,media.byteLength);
      const [x,y,w,h,sw,sh]=[[off,'x'],[off,'y'],[ext,'cx'],[ext,'cy'],[size,'cx'],[size,'cy']].map(([node,key])=>Number(node.getAttribute(key)));
      check([x,y,w,h,sw,sh].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>1000&&h>1000&&x+w<=sw&&y+h<=sh,'picture off slide');
      check(Math.abs(w-h*pixels.getUint32(16)/pixels.getUint32(20))<5,'picture aspect ratio');
      await log('  PPTX picture EMUs',x,y,w,h,'on',sw,sh);
    }
    await log('  ticket inserted',placed.bytes.byteLength);
    if(options.placedReopen&&['docx','hwpx','pptx'].includes(type)){
      const name='그림과본문';
      file('#file-input',new File([placed.bytes],name+'.'+type));
      await wait(()=>q('#confirm-dialog[open]')||title().includes(name),'reopen illustrated document');
      if(q('#confirm-dialog[open]'))await click('#confirm-yes');
      await wait(()=>title().includes(name),'illustrated document title');
      let bands=0;
      for(let attempt=0;attempt<12&&bands<4;attempt++){
        await tick(250);bands=await test({ticketVisible:true});
      }
      await snap('illustrated');
      check(bands>=4,'artwork invisible after reopening, color bands '+bands);
      let text;
      if(type==='hwpx')text=JSON.stringify((await q('.hwp-editor-frame').contentWindow.officerHwp.capture()).document);
      if(type==='docx'){
        text=q('.ProseMirror').textContent;
        check(!q('#toast:not([hidden])')?.innerText.includes('그림'),'plain inline PNG produced a warning');
      }
      if(type==='pptx')text=q('office-kit-pptx-editor').shadowRoot.textContent;
      check(semantic(text).includes(expectedText),'edited text missing after reopening with image');
      await log('  reopened with text and picture',bands);
    }
  }
  const phrase='한글 닭값 꽃잎 읽기';
  const semantic=text=>options.decomposed?text.normalize('NFC'):text;
  async function searchAfterReload(reference){
    const hangul=type==='hwpx'||type==='hwp';
    const frame=hangul?q('.hwp-editor-frame'):null;
    const root=hangul?frame.contentDocument:type==='pptx'?q('office-kit-pptx-editor').shadowRoot:document;
    async function press(b){
      if(!frame)return click(b);
      check(b?.getClientRects().length,'missing HWP control');
      const box=frame.getBoundingClientRect(),r=b.getBoundingClientRect();
      const x=r.x+r.width/2,y=r.y+r.height/2;
      check(b.contains(root.elementFromPoint(x,y)),'covered HWP control');
      await point(box.x+x*box.width/frame.clientWidth,box.y+y*box.height/frame.clientHeight);
    }
    async function fill(b,value){
      await press(b);await keys('a',0,true);
      await test({compose:value,commit:true});await tick(270);
      check(b.value===value,'search field '+b.value+' '+active());
    }
    const [query,replacement]=reference||['닭값','닭값 수정'];
    const expected=reference?replacement:phrase.replace(query,replacement);
    await keys('f',3,true);await tick(420);
    await snap('find');
    if(type==='md'){
      const field=visible('.md-search');
      await fill(field,query);await keys('\r',36);await tick(140);
      check(q('.md-matches').textContent==='1 / 1','Markdown reading search');
      await click('[data-md-view=edit]');
      await click('[data-md-command=find]');
      const a=q('#markdown-host textarea');
      check(semantic(a.value.slice(a.selectionStart,a.selectionEnd))===query,'Markdown selected raw span');
      await snap('match');
      await test({compose:replacement,commit:true});await tick(250);
      check(semantic(a.value)===expected,'Markdown selection lost source');
      await click('[data-md-view=read]');
    }else{
      const sel=hangul?'.find-dialog':type==='pptx'?'[data-officer-find]':'dialog[open]';
      const dialog=visible(sel,root);
      check(dialog,'find dialog '+active());
      if(hangul&&visible('.find-mode-toggle[aria-expanded=false]',dialog)){
        await fill(visible('.find-dialog-input',dialog),query);
        await press(q('.find-mode-toggle',dialog));await tick(180);
        check(q('.find-dialog-input',dialog).value===query,'lost search on mode switch');
      }
      const inputs=[...dialog.querySelectorAll('input')].filter(b=>b.getClientRects().length&&['text','search'].includes(b.type));
      check(inputs.length>=2,'replace inputs '+dialog.innerText.slice(0,80));
      if(inputs[0].value!==query)await fill(inputs[0],query);
      await fill(inputs[1],replacement);
      if(hangul){
        const toggle=q('.find-mode-toggle',dialog);
        await press(toggle);
        check(toggle.getAttribute('aria-expanded')==='false'&&!inputs[1].getClientRects().length,'collapse replace');
        await press(toggle);
        check(inputs[1].value===replacement&&inputs[0].value===query&&root.activeElement===inputs[1],'replace state on expand');
      }
      await snap('match');
      const replace=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='모두 바꾸기');
      check(replace&&!replace.disabled,'no replace control '+dialog.innerText.slice(0,180));
      await press(replace);await tick(470);
      await log('  replaced',dialog.innerText.replace(/\s+/g,' ').slice(-110));
      const close=q('button',dialog);
      await press(close);await tick(310);
      check(!visible(sel,root),'search modal still open');
    }
    await snap('replaced');
    const changed=await save(reference?'reference'+options.reference:'findedit');
    let value;
    if(hangul&&!reference)value=JSON.stringify((await frame.contentWindow.officerHwp.capture()).document);
    else if(type==='md')value=new TextDecoder().decode(changed.bytes);
    else value=Object.entries(window.fflate.unzipSync(new Uint8Array(changed.bytes),{filter:f=>/document\.xml|slide\d+\.xml|Contents\/section\d+\.xml/.test(f.name)}))
      .map(([,b])=>new TextDecoder().decode(b).replace(/<[^>]*>/g,'')).join(' ');
    check(semantic(value).includes(expected),'saved result '+value.slice(0,140));
    await log('  search and edit OK',expected);
    if(reference){
      file('#file-input',new File([changed.bytes],'Reference-edited.'+type));
      await wait(()=>q('#confirm-dialog[open]')||q('#window-title').textContent.includes('Reference-edited'),'reopen reference');
      if(q('#confirm-dialog[open]'))await click('#confirm-yes');
      await wait(()=>q('#window-title').textContent.includes('Reference-edited'),'restore reference');
      await tick(1350);
      await snap('reference-'+options.reference+'-after');
      const contents=hangul?JSON.stringify((await q('.hwp-editor-frame').contentWindow.officerHwp.capture()).document)
        :type==='pptx'?q('office-kit-pptx-editor').shadowRoot.textContent:q('.ProseMirror').textContent;
      check(semantic(contents).includes(expected),'Reference edit missing after reopening '+type);
    }
    return expected;
  }
  async function compose(){
    if(options.decomposed){
      // Paste an existing UTF-8 phrase through the input client. The default
      // exercise below independently covers marked-text composition.
      await test({compose:phrase.normalize('NFD'),commit:true});await tick(320);return;
    }
    // Native WKWebView text input, including a syllable changing when a
    // final consonant arrives. Never change the actual system input source.
    for(const s of ['ㅎ하한','ㄱ그글',' ','ㄷ다달닭','ㄱ가갑값',' ','ㄲ꼬꽃','ㅇ이잎',' ','ㅇ이일읽','ㄱ기']){
      if(s!==' ')for(const v of s){await test({compose:v});await tick(16);}
      await test({compose:s.at(-1),commit:true});await tick(38);
    }
    await tick(240);
  }
  const active=()=>{
    let el=document.activeElement;
    while(el?.contentDocument?.activeElement||el?.shadowRoot?.activeElement)el=el.contentDocument?.activeElement||el.shadowRoot.activeElement;
    return el?.outerHTML?.slice(0,152);
  };
  try{
    const mode=({xlsx:'spreadsheet',hwpx:'hwp',md:'markdown'})[type]||type;
    await wait(()=>visible('#startup-open'),'startup');
    const languageAudit=async(name,root=document)=>{
      const strings=new Set(),hints=new Set();
      const scan=scope=>{
        const walk=scope.ownerDocument.createTreeWalker(scope,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
        while(walk.nextNode()){
          const current=walk.currentNode;
          if(current.nodeType===1){
            if(current.shadowRoot)scan(current.shadowRoot);
            if(current.getClientRects().length&&!current.closest('script,style,svg,bdi,.startup-row,[data-user-content],[contenteditable]')){
              for(const attribute of ['title','aria-label','placeholder','alt']){
                const value=current.getAttribute(attribute)?.trim();
                if(value&&/[가-힣]/.test(value)&&value!=='한국어')hints.add(value.slice(0,110));
              }
            }
            continue;
          }
          const el=current.parentElement;
          if(!el?.getClientRects().length||el.closest('script,style,svg,[contenteditable],bdi,.startup-row,[data-user-content]'))continue;
          const text=current.nodeValue.trim();
          if(/[가-힣]/.test(text)&&text!=='한국어')strings.add(text.slice(0,110));
        }
      };
      scan(root.body||root);
      await log('UI '+name,JSON.stringify([...strings].slice(0,120)));
      if(hints.size)await log('HINTS '+name,JSON.stringify([...hints]));
      if(options.english&&options.details)
        check(!hints.size,name+' still contains Korean control labels: '+[...hints].slice(0,6).join(', '));
      // Scan only the known blank documents. The PDF fixture has deliberate
      // Korean text in its filename and on the page, never translate either.
      if(options.details&&options.english&&(!options.handoff||name==='library'||name.startsWith('export-'))){
        const ui=[...strings].filter(text=>type!=='pdf'||!['한글 검토 - Folio','한글 문서 검토 1쪽','수정 전 금액 125,000원','닭 값과 꽃잎, 읽기 좋은 글꼴 2026'].includes(text));
        check(!ui.length,name+' still contains Korean interface text: '+ui.slice(0,6).join(', '));
      }
    };
    if(options.english){
      const select=q('#folio-language');
      check(select?.value==='en'&&document.documentElement.lang==='en','English selection');
      const set=async value=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));await tick(110);};
      await set('ko');
      check(visible('#startup-open').textContent.includes('파일'),'Korean selection');
      await set('en');
      check(visible('#startup-open').textContent.includes('Open'),'restored English');
      const path=q('#xp-location');
      if(path){
        const go=async where=>{path.value=where;path.dispatchEvent(new Event('change',{bubbles:true}));await tick(80);};
        const selected=()=>path.selectedOptions[0]?.textContent;
        check([...path.options].every(o=>o.textContent&&!/[가-힣]/.test(o.textContent)),'all English folder paths');
        await go('docs');
        check(selected()?.endsWith('New document'),'address in English');
        await set('ko');
        check(path.value==='docs'&&selected()?.endsWith('새 문서'),'same address in Korean');
        await set('en');await go('all');
        if(type==='docx'){
          const input=q('#xp-search');
          for(const term of ['Spreadsheet','스프레드시트','.xlsx','']){
            input.value=term;input.dispatchEvent(new Event('input',{bubbles:true}));await tick(40);
            check(visible('.startup-choices [data-startup-action="new-xlsx"]'),'cross-language launcher search');
            if(term)check(!visible('.startup-choices [data-startup-action="new-docx"]'),'search filters unrelated tools');
          }
        }
      }
      if(options.documentsOnly){
        check(!q('.startup-studio,#startup-batch,[data-studio]'),'source build offers unavailable projects');
        const choices=Array.from(q('#xp-location')?.options??[]).map(x=>x.value);
        check(!choices.includes('studio')&&!choices.includes('office'),'project locations without engines');
        check(!performance.getEntriesByType('resource').some(x=>new URL(x.name).pathname.startsWith('/studio/')),'source build fetched a creative engine');
        if(type==='docx'){
          await keys('P',35,true,true);
          check(!visible('#studio')&&visible('#startup-open'),'unavailable shortcut opened an editor');
        }
      }
      await languageAudit('home');
      await snap('launch');
    }
    const start=performance.now();
    if(options.reference){
      const fixture=await fetch('/reference');
      check(fixture.ok,'missing reference');
      const bytes=await fixture.arrayBuffer();
      if(options.reference==='report')await artifact({bytes},'original',type);
      file('#startup-file',new File([bytes],'Reference-source.'+type));
      await wait(()=>visible('.window.'+mode+'-mode')&&q('#window-title')?.textContent.includes('Reference-source'),'open reference');
      await tick(type==='pptx'?2200:1250);
      await snap('reference-'+options.reference+'-before');
      await searchAfterReload({
        report:['결산','마감'],docx:['비교','대조'],pptx:['검증','확인'],table:['기부 금액','후원 금액'],picture:['디지털','온라인'],
      }[options.reference]);
      if(options.reference==='report'&&type==='docx'){
        const editor=q('.ProseMirror'),chart=editor.querySelector('[data-object-kind=chart] svg');
        check(chart?.getBoundingClientRect().height>10&&['자사몰','납품'].every(label=>chart.textContent.includes(label)),
          'missing cached chart after reopening the edited report');
        check(!/bookmark(Start|End)/i.test(editor.innerText),'bookmark marker leaked into the document');
      }
      return type+' '+options.reference+' import, edit, save and reopen';
    }
    if(type==='pdf'){
      const blob=await (await fetch('/fixture.pdf')).blob();
      file('#startup-file',new File([blob],'한글 검토.pdf',{type:'application/pdf'}));
    }else await click('[data-startup-action="new-'+type+'"]');
    await wait(()=>visible('.window.'+mode+'-mode')&&!visible('.startup-main'),'new '+type);
    if(options.transitionGuard){
      check(['docx','md'].includes(type),'--transition-guard requires docx or md');
      const input=visible(type==='docx'?'.ProseMirror':'#markdown-host textarea');
      const content=()=>type==='docx'?input.innerText:input.value;
      const openSheet=async()=>{
        await click('.menubar [data-menu=file]');
        await click('#menu-popup [data-action=new-xlsx]');
      };
      check(input,'missing original editor');
      await click(input,.15,.08);
      await test({compose:'남겨 둔 문장',commit:true});
      await wait(()=>content().includes('남겨 둔 문장'),'original text',5000);
      const before=content();
      await openSheet();
      await wait(()=>q('#confirm-dialog[open]'),'first discard prompt');
      await click('#confirm-yes');
      try{
        await wait(()=>visible('.document-opening')&&q('.spreadsheet-editor-frame'),'loading guard',4000);
        const mask=visible('.document-opening');
        check(mask.textContent===(options.english?'Preparing the editor…':'편집기를 준비하는 중…'),'waiting message');
        const bounds=input.getBoundingClientRect(),x=bounds.left+25,y=bounds.top+30;
        check(input.closest('[inert]')&&document.elementFromPoint(x,y)===mask,'interactive outgoing document');
        if(type==='docx'){
          const size=visible('#toolbar-size');
          check(size&&size.closest('[inert]'),'interactive font picker');
          const font=size.getBoundingClientRect();
          await point(font.left+font.width/2,font.top+font.height/2);
          check(document.activeElement!==size,'font size still focusable');
        }
        await point(x,y);
        await keys('x',7);
        check(content()===before,'outgoing editor took input while opening a spreadsheet');
        await snap('switch-wait');
      }finally{await fetch('/release-first-sheet');}
      await wait(()=>!q('.document-opening')&&!q('.sheet-loading')&&!input.closest('[inert]'),'unlock after failed switch');
      check(content()===before&&visible('.window.'+mode+'-mode'),'failed switch changed the document');
      const message=options.english?'Couldn’t start the spreadsheet editor.':'스프레드시트 편집기를 시작하지 못했습니다.';
      check(q('#status-message')?.textContent.includes(message),'failed switch did not explain how the editor failed');
      await snap('switch-recovered');
      await click(input,.15,.08);
      await test({compose:'이어쓰기',commit:true});
      await wait(()=>content().includes('이어쓰기'),'editor not writable after failed switch',5000);
      await openSheet();
      await wait(()=>q('#confirm-dialog[open]'),'untracked change after a failed switch');
      await click('#confirm-no');
      check(content().includes('이어쓰기'),'cancel lost the original document');
      await openSheet();
      await wait(()=>q('#confirm-dialog[open]'),'missing second confirmation');
      await click('#confirm-yes');
      await wait(()=>visible('.window.spreadsheet-mode')&&!q('.document-opening,.sheet-loading'),'retry sheet',60000);
      const grid=JSON.parse(await test({gridFrame:'retry'}));
      check(grid.painted&&!q('#spreadsheet-host').closest('[inert]'),'spreadsheet blank or locked after retry');
      await log('transition guard',type,grid.rows,grid.columns);
      return type+' failed spreadsheet load, input recovery, cancel, retry and first grid';
    }
    if(options.english&&!options.firstFrame&&!options.handoff){
      await wait(()=>!q('.sheet-loading,.startup-handoff'),'visible editor');
      await tick(type==='pptx'?2100:850);
      await snap('english');
      if(innerWidth===780&&['pptx','docx','md','pdf','xlsx'].includes(type)){
        const slides=type==='pptx',root=slides?q('office-kit-pptx-editor').shadowRoot:document;
        const bar=q(slides?'.topbar.compact':'.window>.menubar',root),bounds=bar.getBoundingClientRect();
        // Measure before click() can scroll a clipped control into view.
        const row=(...selectors)=>{
          let edge=Math.max(0,bounds.left);
          return selectors.map(selector=>{
            const el=q(selector,bar);
            check(el,type+' missing '+selector);
            const r=el.getBoundingClientRect(),span=selector+' '+Math.round(r.left)+'..'+Math.round(r.right);
            check(r.width>0&&r.height>0&&r.left>=edge-.5&&r.right<=Math.min(innerWidth,bounds.right)+.5&&
              r.top>=bounds.top-.5&&r.bottom<=bounds.bottom+.5,type+' clipped or overlapping '+span);
            check(el.contains(root.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),type+' blocked '+span);
            edge=r.right;
            return span;
          }).join(', ');
        };
        if(slides){
          const menu=q('.menubar',bar);
          await log('Compact',row('.menubar','.quick','.folio-commands','.right'),
            row('.right .lang select','.right .palette-btn'),'menus',menu.clientWidth,menu.scrollWidth);
          check(menu.scrollWidth<=menu.clientWidth+1,'clipped slide menu titles');
          check(q('.right .lang select',bar).selectedOptions[0].text==='English','slide language picker');
        }else{
          const first=row('[data-menu=file]','.toolbar [data-action=save]');
          if(type==='xlsx'){
            row('.toolbar [data-action=search]');
            const format=q('#spreadsheet-host iframe').contentDocument.querySelector('#sheet-formatting');
            check(format?.clientWidth>0&&format.scrollWidth<=format.clientWidth+1,'clipped sheet formatting tools');
          }
          if(type==='xlsx'&&bar.scrollWidth>bar.clientWidth){
            check(['auto','scroll'].includes(getComputedStyle(bar).overflowX),'sheet toolbar cannot scroll');
            bar.scrollLeft=bar.scrollWidth;await tick();
            check(bar.scrollLeft>0,'sheet toolbar did not scroll');
            await snap('english-toolbar-end');
          }
          const tools=type==='xlsx'?['[data-action=sort-asc]','[data-action=sort-desc]','[data-action=filter]']:[];
          await log('Compact',first,'scroll',bar.scrollLeft,
            row(...tools,'#zoom','.menubar-right #officer-legal-button'));
          if(bar.scrollLeft){bar.scrollLeft=0;await tick();row('[data-menu=file]');}
        }
      }
      await languageAudit('editor');
      const child=visible('iframe');
      if(child?.contentDocument?.body)await languageAudit('frame',child.contentDocument);
      if(visible('.menubar [data-menu=file]')){
        await click(visible('.menubar [data-menu=file]'));
        await tick(120);
        await languageAudit('menu');await snap('english-file');
        if(options.documentsOnly)check(!visible('[data-action=studio]'),'missing project command is visible');
        check(visible('#menu-popup')?.textContent.includes('Save'),'translated File menu');
      }
      if(options.details){
        const previewAction=type==='xlsx'?'print':'print-preview';
        const preview=visible('#menu-popup [data-action='+previewAction+']');
        if(preview&&['xlsx','docx','md'].includes(type)){
          await click(preview);
          const shell=()=>q('.print-preview-dialog[open]');
          await wait(()=>shell()?.querySelector('[data-print]:enabled,.print-error'),'print preview',35000);
          const panel=shell(),problem=panel.querySelector('.print-error');
          check(!problem,'preview error '+panel.querySelector('.print-message')?.textContent);
          check(panel.querySelector('iframe').title==='Print content'&&panel.querySelector('[data-print]').textContent.includes('Print'),'preview controls');
          await tick(360);await snap('english-preview');await languageAudit('preview',panel);
          if(type==='xlsx'){
            const scope=panel.querySelector('[data-scope]');
            check(scope.options[0].text.startsWith('Active sheet'),'active sheet in preview');
            scope.value='all';scope.dispatchEvent(new Event('change',{bubbles:true}));
            await wait(()=>panel.querySelector('[data-print]:enabled,.print-error'),'all sheets preview',35000);
            check(!panel.querySelector('.print-error'),'all sheets preview error');
            await languageAudit('all sheets',panel);
          }
          await click(panel.querySelector('button[data-close]'));
          await wait(()=>!shell(),'close preview');
        }else if(visible('#menu-popup'))await keys('\u001b',53);
        if(type==='pdf'){
          await click('[data-pdf-action=stamps]');
          await wait(()=>visible('.pdf-stamp-dialog[open]'),'stamp library');
          const panel=q('.pdf-stamp-dialog[open]');
          await wait(()=>panel.querySelector('.pdf-stamp-list').textContent,'empty stamps');
          await snap('english-stamps');await languageAudit('stamps',panel);
          check(panel.querySelector('[name=stamp-name]').value==='My stamp','initial stamp name');
          // Use only this synthetic red ring in WebKit's private test store.
          check(!panel.querySelector('.pdf-stamp-card'),'expected an isolated stamp library');
          const sample=document.createElement('canvas');sample.width=132;sample.height=92;
          const ctx=sample.getContext('2d');
          ctx.fillStyle='white';ctx.fillRect(0,0,132,92);
          ctx.strokeStyle='#ba272b';ctx.lineWidth=7;ctx.beginPath();ctx.arc(66,46,32,0,Math.PI*2);ctx.stroke();
          const stamp=new File([await new Promise(done=>sample.toBlob(done,'image/png'))],'저장.png',{type:'image/png'});
          const selectFile=async()=>{
            file('.pdf-stamp-dialog input[type=file]',stamp);
            await wait(()=>visible('.pdf-stamp-dialog [data-use]'),'prepare example stamp');
            const current=q('.pdf-stamp-dialog[open]');
            check(current.querySelector('[name=stamp-name]').value==='저장','translated a personal stamp name');
            return current;
          };
          await selectFile();
          const slider=panel.querySelector('[name=threshold]');
          slider.value='180';slider.dispatchEvent(new Event('input',{bubbles:true}));
          check(!visible('.pdf-stamp-dialog [data-use]')&&q('output',panel).value==='180','old image still available during change');
          await wait(()=>visible('.pdf-stamp-dialog [data-use]'),'adjusted preview');
          const img=q('.pdf-stamp-preview img',panel);
          await img.decode();ctx.clearRect(0,0,132,92);ctx.drawImage(img,0,0);
          const x=Math.floor(img.naturalWidth/2),y=Math.floor(img.naturalHeight/2);
          check(x>32&&x<40&&ctx.getImageData(x,y,1,1).data[3]===0&&ctx.getImageData(x-32,y,1,1).data[3]>245,'ink and alpha after crop');
          await snap('ink-preview');await click(panel.querySelector('[data-use]'));
          await wait(()=>!q('.pdf-stamp-dialog[open]'),'close stamp picker');
          await click('.pdf-page',.45,.38);
          await wait(()=>visible('.pdf-mark-image'),'place image without saving');
          await keys('\u001b',53);await click('.pdf-mark-image');
          await click('[data-pdf-action=edit]');
          await wait(()=>visible('.pdf-mark-dialog [name=width]'),'resize stamp');
          await languageAudit('size dialog',q('.pdf-mark-dialog'));
          await keys('\u001b',53);await tick(150);
          await click('[data-pdf-action=stamps]');
          await wait(()=>q('.pdf-stamp-list')?.textContent,'reopen stamp list');
          check(!q('.pdf-stamp-card'),'one-off stamp persisted');
          const library=await selectFile();
          await click(library.querySelector('[data-save]'));
          await wait(()=>visible('.pdf-stamp-card button'),'save synthetic stamp');
          check(!visible('.pdf-stamp-dialog [data-save]')&&q('.pdf-stamp-card span').textContent==='저장','original stamp name and no duplicate save');
          await snap('saved-stamp');
          await keys('\u001b',53);await wait(()=>!q('.pdf-stamp-dialog[open]'),'dismiss stamps');
          await click('[data-pdf-action=search]');await tick(110);
          await languageAudit('PDF search',q('.pdf-find'));
          await keys('\u001b',53);await tick(150);
        }
        for(const b of document.querySelectorAll('.window>.menubar button[data-menu]')){
          if(!b.getClientRects().length||b.disabled||b.dataset.menu==='file')continue;
          await click(b);await tick(80);
          const menu=visible('#menu-popup');
          if(menu){await languageAudit(b.dataset.menu,menu);await snap('english-'+b.dataset.menu);}
          await keys('\u001b',53);
        }
        if(type==='docx'){
          await click('[data-action=search]');await tick(140);
          await languageAudit('find',q('#search-dialog'));await snap('english-search');
          await keys('\u001b',53);await tick(130);
          for(const action of ['shape','equation','section','header']){
            await click(visible('[data-menu=insert]'));
            await click('#menu-popup [data-action='+action+']');
            await wait(()=>visible('.advanced-dialog[open]'),'open '+action);
            await tick(130);
            await languageAudit(action,q('.advanced-dialog[open]'));await snap('english-'+action);
            if(action==='header'){
              const toolbar=q('.advanced-dialog[open] .part-toolbar');
              for(const title of ['Right','Undo','Redo']){
                const control=[...toolbar.querySelectorAll('button')].find(b=>b.textContent===title);
                check(control&&!control.disabled,'header '+title);await click(control);await tick(100);
                check((q('.advanced-dialog .ProseMirror p').style.textAlign==='right')===(title!=='Undo'),'header alignment '+title);
              }
            }
            await keys('\u001b',53);await tick(130);
            check(!visible('.advanced-dialog[open]'),'Escape did not dismiss '+action);
          }
          await click('[data-tab=review]');await tick(140);
          await languageAudit('review',q('#panel-review'));await snap('english-review');
          await click('[data-tab=ai]');await tick(180);
          await languageAudit('ai',q('#panel-ai'));await snap('english-assistant');
          await click('[data-ai-quick=explain]');await tick(100);
          check(q('#ai-intent').value==='ask'&&q('#ai-prompt').value.includes('Explain'),'English quick prompts use question mode');
          check(q('#ai-submit').textContent.includes('Ask'),'question action');
          await click('[data-ai-quick=proofread]');await tick(100);
          check(q('#ai-intent').value==='edit'&&q('#ai-submit').textContent.includes('Suggest'),'edit action');
          await click('[data-action=ai-settings]');await tick(240);
          await languageAudit('ai-setup',q('#ai-settings-dialog'));await snap('english-setup');
          await keys('\u001b',53);
        }
      }
      return type+' English UI';
    }
    if(options.firstFrame){
      check(mode==='spreadsheet','--first-frame requires xlsx');
      // Check the visible WKWebView. Reading a tainted drawing canvas directly
      // is forbidden by WebKit and would miss compositor-only blank frames.
      await wait(()=>!q('.sheet-loading,.startup-handoff'),'sheet visible');
      const capture=async name=>{
        const info=await test({gridFrame:name});await log('grid frame',name,info);
        return JSON.parse(info);
      };
      const first=await capture('first');
      if(!first.painted){
        await tick(240);
        const settled=await capture('settled');
        throw Error(settled.painted?'initial grid is blank until a later paint':'grid still blank before resize');
      }
      await tick(450);
      check((await capture('stable')).painted,'grid disappeared after startup');
      return 'XLSX first frame';
    }
    if(options.handoff&&type!=='docx'){
      await wait(()=>!q('.sheet-loading,.startup-handoff'),'visible editor');
      await tick(['xlsx','hwp','hwpx','pptx','pdf'].includes(type)?2600:450);
      const original=visible('.window.'+mode+'-mode'),title=q('#window-title').textContent;
      const docFrame=visible('.spreadsheet-editor-frame,.hwp-editor-frame,office-kit-pptx-editor');
      const top=original.querySelector('.menubar')?.getBoundingClientRect().height;
      if(type==='hwp'||type==='hwpx'){
        const controls=docFrame.contentDocument;
        const lang=controls.querySelector('#font-lang'),style=controls.querySelector('#style-name');
        const builtIn=style.selectedOptions[0];
        check(builtIn?.textContent===(options.english?'Normal':'바탕글'),'document style in selected language');
        check(lang.selectedOptions[0].textContent===(options.english?'Font Set':'대표'),'font set label');
        if(options.english)check(lang.clientWidth>=82 && builtIn.title==='바탕글','full label and original style name');
      }
      docFrame?.focus();
      await keys('P',35,true,true);
      await wait(()=>visible('#studio-choose [data-studio="cad"]'),'Studio shortcut from '+type,8000);
      await click('#studio-choose [data-studio="cad"]');
      await wait(()=>!visible('#studio-progress')&&visible('#studio iframe:not([hidden])'),'CAD ready',85000);
      const drawing=q('#studio iframe:not([hidden])');
      await tick(640);await click('#studio-back');
      await wait(()=>!q('#studio[open]'),'return from drawing',4000);
      await tick(220);
      check(original.isConnected&&(!docFrame||docFrame.isConnected)&&q('#window-title').textContent===title,'same document after CAD');
      check(original.querySelector('.menubar')?.getBoundingClientRect().height===top,'extra row after CAD');
      const target=visible('#project-links .project-link')||visible('.resume-studio[data-action="studio"]');
      check(!!target,'return link from '+type);
      if(innerWidth>=760){
        check(target.dataset.tool==='cad'&&!visible('#app .resume-studio'),'one direct CAD link in '+type);
        const link=target.getBoundingClientRect();
        const close=q('.window .window-buttons').getBoundingClientRect();
        check(link.width>=82 && link.left>=0 && link.right<innerWidth && (link.bottom<=close.top || link.top>=close.bottom || link.right<=close.left),'project fits in '+type);
      }
      await snap('document-return');
      await click(target);
      await wait(()=>visible('#studio iframe:not([hidden])')===drawing,'same drawing after '+type,4000);
      check(q('#studio .studio-tabs').childElementCount===1,'recreated drawing');
      await snap('resumed-cad');
      return type+' / Studio handoff';
    }
    if(options.handoff){
      await tick(340);
      await click('.ProseMirror',.13,.09);
      await test({compose:'문서 전환 검증',commit:true});await tick(200);
      check(q('.ProseMirror').textContent.includes('문서 전환 검증'),'typed in Word');
      await keys('P',35,true,true);
      await wait(()=>visible('#studio-active-document'),'tools');
      if(options.english){
        await snap('project-chooser');await languageAudit('project-chooser');
      }
      const editors=['cad','solid','photo'];
      const frames=[];
      for(const [i,key] of editors.entries()){
        if(i)await click('#studio-new-tab');
        await click('#studio-choose [data-studio="'+key+'"]');
        await wait(()=>!visible('#studio-progress')&&visible('#studio iframe:not([hidden])'),key+' ready',85000);
        await tick(650);frames.push(q('#studio iframe:not([hidden])'));
        if(options.mixedClose&&key!=='photo'){
          const cmd=key==='cad'?'cad.plate':'solid.box';
          await click('#studio-palette-toggle');
          await wait(()=>visible('#studio-palette .studio-hit'),key+' commands',15000);
          const query=q('#studio-query');
          query.value=cmd;query.dispatchEvent(new Event('input',{bubbles:true}));
          const hit=q('.studio-hit[data-command="'+cmd+'"]');
          check(hit&&!hit.matches('.unavailable'),'available command '+cmd);
          if(hit.getAttribute('aria-selected')!=='true')await click(hit);
          await click('#studio-detail button[type=submit]');
          await wait(()=>!visible('#studio-palette[open]')&&q('.studio-caption-text')?.textContent.includes('*'),cmd+' changed the design');
        }
        if(options.english){
          await languageAudit('workspace-'+key);await snap('workspace-'+key);
          const menu=visible('.studio-navigation button[data-menu-key=F]');
          await click(menu);await snap('file-'+key);await languageAudit('file-'+key);
          await click(menu);check(!visible('.studio-popup:not([hidden])'),'close file menu');
          await click('#studio-palette-toggle');
          await wait(()=>visible('#studio-palette .studio-hit'),'initial commands',15000);
          await snap('commands-'+key);await languageAudit('commands-'+key);
          await click('#studio-palette .dialog-title button');
          await click('#studio-send');
          await wait(()=>visible('#studio-delivery[open] #studio-format'),'export options',15000);
          await snap('export-'+key);await languageAudit('export-'+key,q('#studio-delivery'));
          check(!/[가-힣]/.test(q('#studio-output-name').value),'generated project name '+key);
          await click('#studio-delivery .dialog-title button');
          if(i===0){
            await click('#studio-shelf');
            await wait(()=>visible('#studio-collection[open] .studio-section-actions small'),'project library',10000);
            await snap('library');await languageAudit('library',q('#studio-collection'));
            await click('#studio-collection .dialog-title button');
          }
        }
      }
      const retained=()=>frames.length===3&&new Set(frames).size===3&&frames.every(f=>f.isConnected)&&q('#studio').querySelectorAll('iframe').length===3;
      async function readLocales(lang){
        const data=await Promise.all(frames.map(frame=>window.readStudioLanguage(frame,lang)));
        await log('  language',lang,editors.join(' / '),'frame titles and engine locales match');
        return JSON.stringify(data);
      }
      // A blank welcome canvas cannot demonstrate that unsaved pixels or
      // the engine's undo stack survive a switch to a different document.
      const photo=frames[2],box=photo.getBoundingClientRect();
      const dirty=()=>q('.studio-caption-text')?.textContent.includes('*');
      await point(box.x+box.width/2+(box.width>=585&&box.height>=246?205:76),box.y+box.height/2+20);
      await tick(850);await keys('\r',36);await tick(3200);
      await keys('b',11);await tick(450);
      await point(box.x+box.width*.56,box.y+box.height*.5);
      await wait(dirty,'brush changed the active photo',8000);
      await tick(360);await snap('before-return');
      if(innerWidth>=760){
        const strip=q('#studio .studio-tabs'),bounds=strip.getBoundingClientRect();
        const projects=Array.from(strip.querySelectorAll('[role=tab]'));
        const boxes=projects.map(tab=>tab.getBoundingClientRect());
        await log('Studio tabs',strip.clientWidth,strip.scrollWidth,boxes.map(r=>Math.round(r.width)));
        check(boxes.length===3&&boxes.every(r=>r.width>=80&&r.left>=bounds.left-1&&r.right<=bounds.right+1),
          'three visible projects next to the document button');
        check(projects.every(tab=>{
          const b=tab.getBoundingClientRect();
          return tab.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        }),'all three project tabs are clickable');
      }
      await click('#studio-back');
      await wait(()=>!q('#studio[open]'),'return without confirmation',3500);
      check(retained()&&!q('#studio-confirm[open]')&&q('.ProseMirror').textContent.includes('문서 전환 검증'),'retained document and three workspaces');
      await tick(120);await snap('document-return');
      const links=()=>Array.from(document.querySelectorAll('#project-links .project-link'));
      check(links().length===3&&links().every((b,i)=>b.dataset.tool===editors[i]),'document has all three project names');
      check(links()[2].textContent.includes('*'),'photo unsaved indicator retained in document');
      if(visible('#project-links .project-link')){
        check(!visible('#app .resume-studio'),'no duplicate resume button');
        for(const [i,id] of editors.entries()){
          const target=links()[i];
          target.scrollIntoView({block:'nearest',inline:'nearest'});
          await tick(80);await click(target);await tick(180);
          check(retained()&&q('#studio iframe:not([hidden])')===frames[i],'directly resume '+id);
          check(q('#studio-back').textContent===q('#window-title').textContent.replace(/ - Folio$/,''),'return target identifies the document');
          check(!visible('#studio-confirm[open]'),'switch is not a close');
          await click('#studio-back');await tick(110);
        }
      }else{
        await click('.resume-studio');
        check(retained()&&q('#studio iframe:not([hidden])')===frames[2],'same active editor');
        await click('#studio-back');
      }
      if(options.mixedClose){
        // There must be a third project between the closing and active
        // projects. With only two tabs, returning to either neighbor can
        // accidentally give the right answer.
        await click(visible('#project-links [data-tool=photo]')||'.resume-studio');
        const tab=id=>q('.studio-tab[data-tool="'+id+'"]');
        const marked=id=>tab(id)?.querySelector('.studio-tab-name')?.textContent.includes('*');
        const current=()=>q('.studio-tab[aria-selected=true]')?.dataset.tool;
        await wait(()=>current()==='photo','active photograph');
        const name=q('#studio-filename').textContent;
        check(editors.every(marked),'all three projects have unsaved changes');
        for(const response of ['stay','leave']){
          await click(tab('cad').querySelector('.studio-tab-x'));
          await wait(()=>visible('#studio-confirm[open]'),'confirm closing CAD');
          await snap('mixed-'+response);
          await click('#studio-confirm button[value='+response+']');
          await wait(()=>!visible('#studio-confirm[open]')&&(response==='stay'||!tab('cad')),'finish CAD close');
          await tick(220);
          await log('after CAD '+response,current(),q('#studio-filename').textContent);
          check(current()==='photo'&&q('#studio iframe:not([hidden])')===photo&&
            q('#studio-filename').textContent===name&&marked('photo')&&marked('solid'),'close '+response+' redirected the active file');
          check(response==='stay'?retained()&&marked('cad'):!frames[0].isConnected&&frames[1].isConnected,'only confirmed tab removed');
        }
        const before=saved.length;
        await click('#studio-save');
        await wait(()=>saved.length>before,'photo project save');
        const result=saved[before];
        check(saved.length===before+1&&/\.pcraft$/i.test(result.name)&&
          new DataView(result.bytes).getUint32(0,true)===0x04034b50&&
          new TextDecoder().decode(result.bytes.slice(0,256)).includes('manifest.json'),'save targeted the wrong project');
        check(current()==='photo'&&marked('solid'),'other edits must stay unsaved');
        await snap('mixed-saved');
        await log('mixed projects saved',result.name,result.bytes.byteLength);
        const original=await pixelCount(true);
        check(original.ink>0,'brush stroke disappeared before reopen');
        file('#studio-input',new File([result.bytes],'saved-photo.pcraft'));
        await wait(()=>q('#studio-filename')?.textContent==='saved-photo.pcraft'&&
          !q('#studio-send').disabled&&document.querySelectorAll('.studio-tab[data-tool=photo]').length===2,'reopen the saved photo in its own tab');
        const reopened=await pixelCount(true);
        check(reopened.width===original.width&&reopened.height===original.height&&
          reopened.pixels.every((value,i)=>value===original.pixels[i]),'saved photo pixels changed on reopen');
        check(marked('solid')&&current()==='photo','reopen affected the 3D project');
        await log('saved photo pixels',reopened.width,reopened.height,reopened.ink);
        await snap('mixed-reopened');
        return 'Word / inactive project close and save';
      }
      await click('.close-window[data-action=close]');
      await wait(()=>q('#confirm-dialog[open]'),'Word discard guard',3200);
      if(options.english){
        await tick(60);await snap('discard');
        check(q('#confirm-text').textContent.includes('Save changes')&&q('#confirm-yes').textContent==='Discard'&&
          q('#confirm-save').textContent==='Save'&&q('#confirm-no').textContent==='Cancel','English discard dialog');
      }
      await click('#confirm-no');
      check(q('.ProseMirror').textContent.includes('문서 전환 검증')&&retained(),'cancel returns to Word');
      await click('.close-window[data-action=close]');await click('#confirm-yes');
      await wait(()=>visible('#startup-open'),'Word close keeps app');
      await snap('launcher-return');
      if(options.english){
        check(!q('.ProseMirror').textContent.includes('문서 전환 검증'),'discarded Word content still retained at home');
        const before=await readLocales('en');
        const select=q('#folio-language');
        select.value='ko';select.dispatchEvent(new Event('change',{bubbles:true}));await tick(140);
        check(visible('#officer-startup .resume-studio').textContent.includes('창작 도구'),'parked resume label');
        await click('#officer-startup .resume-studio');await tick(210);
        check(retained()&&q('#studio iframe:not([hidden])')===frames[2],'language switch recreated project');
        await snap('language-change');
        check(await readLocales('ko')===before,'language change modified a design or image');
        for(const [i,key] of editors.entries()){
          const tab=q('#studio .studio-tabs [data-tool="'+key+'"]');
          check(!!tab,'language tab for '+key);
          await click(tab);await tick(240);
          check(retained()&&q('#studio iframe:not([hidden])')===frames[i],'localized frame for '+key);
          await snap('language-'+key);
        }
        check(visible('#studio .menubar [data-menu-key=F]').textContent.includes('파일'),'parked tools localized');
        await click('#studio-back');
        select.value='en';select.dispatchEvent(new Event('change',{bubbles:true}));await tick(140);
        check(visible('#officer-startup .resume-studio').textContent.includes('Resume projects'),'resume label restored');
        check(await readLocales('en')===before,'restoring English changed a project');
      }
      await click('#officer-startup .resume-studio');
      check(retained()&&q('#studio iframe:not([hidden])')===frames[2],'launcher returns to same workspaces');
      await click('#studio-back');await click('[data-startup-action="new-docx"]');
      await wait(()=>visible('.ProseMirror'),'reopen new Word');
      check(!q('.ProseMirror').textContent.includes('문서 전환 검증'),'new document clean');
      await click(visible('#project-links [data-last]')||'.resume-studio');
      check(retained(),'tabs retained after new document');
      if(options.english)check(visible('#studio .menubar [data-menu-key=F]').textContent.includes('File'),'resumed tools in English');
      check(q('#studio iframe:not([hidden])')===photo&&dirty(),'photo lost its unsaved mark');
      await snap('resumed-tabs');
      const fileMenu=()=>visible('.studio-navigation button[data-menu-key=F]');
      await click(fileMenu());await click('.studio-popup [data-command="close-all"]');
      await wait(()=>visible('#studio-confirm[open] button[value=stay]'),'guard unsaved photo');
      await snap('cancel-close-all');await click('#studio-confirm button[value=stay]');
      check(retained()&&dirty(),'cancel close all keeps every tab');
      async function pixelCount(withPixels=false){
        const before=saved.length;
        await click('#studio-send');
        await wait(()=>q('#studio-delivery[open] #studio-format'),'photo formats');
        const fmt=q('#studio-format');fmt.value='png';fmt.dispatchEvent(new Event('change'));
        await click('#studio-delivery .studio-form-actions button:last-child');
        await wait(()=>saved.length>before,'photo PNG');
        const bitmap=await createImageBitmap(new Blob([saved[before].bytes],{type:'image/png'}));
        const preview=document.createElement('canvas');
        preview.width=bitmap.width;preview.height=bitmap.height;
        const ctx=preview.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
        const pixels=ctx.getImageData(0,0,preview.width,preview.height).data;
        let ink=0;
        for(let i=0;i<pixels.length;i+=4)if(pixels[i]<180&&pixels[i+3]>128)ink++;
        return withPixels?{width:preview.width,height:preview.height,ink,pixels}:ink;
      }
      const ink=await pixelCount();
      await click('#studio-undo');await tick(880);await snap('photo-undo');
      const undone=await pixelCount();
      await click('#studio-redo');await tick(880);await snap('photo-redone');
      const redone=await pixelCount();
      await log('brush pixels across documents',ink,undone,redone);
      check(ink>0&&undone===0&&redone===ink,'photo history after returning to Word');
      // Keep canvas focus on the first pair, then reproduce WKWebView's
      // transition through the frame body when the file sheet gives focus back.
      for(const viaBody of [false,true]){
        if(viaBody)photo.focus();
        await keys('z',6,true);await tick(850);
        const cleared=await pixelCount();
        if(viaBody)photo.focus();
        await keys('Z',6,true,true);await tick(850);
        const restored=await pixelCount();
        await log('photo history',viaBody?'frame':'canvas',cleared,restored);
        check(cleared===0&&restored===ink,'undo and redo a stroke after export');
      }
      await snap('photo-redo');
      return 'Word / Studio handoff';
    }
    await tick(['xlsx','hwp','hwpx','pptx','pdf'].includes(type)?2400:380);
    await log(type,'ready with settle',Math.round(performance.now()-start),active());
    const frame=q('iframe.'+(mode==='spreadsheet'?'spreadsheet':'hwp')+'-editor-frame'),sub=frame?.contentDocument;
    const slide=q('office-kit-pptx-editor')?.shadowRoot;
    await snap('start');
    if(options.chrome){
      const editor=slide|| (mode==='hwp'?sub:document);
      const shown=el=>el?.getBoundingClientRect().height>0;
      const all=(selector,root=editor)=>[...root.querySelectorAll(selector)].filter(shown);
      const triggers=[...all('.window>.menubar>[data-menu=file]',document),
        ...all('.folio-file,.topbar .menubar .top:first-of-type .title,.menu-item[data-menu=file] .menu-title')];
      check(triggers.length===1,'file menu count '+triggers.length);
      const fileButton=triggers[0],popup=q('#menu-popup');
      const inventory=[];
      // Capture only visible labels and shortcut hints on the new, synthetic
      // document. Never include document text or the contents of recent files.
      const recordMenu=(button,panel)=>{
        if(!options.catalog)return;
        const clean=s=>(s||'').replace(/\s+/g,' ').trim();
        const menu=clean(button.innerText);
        const entries=panel===popup?'button[data-action]':slide?'[role^=menuitem],button':'.md-item,.md-sub';
        const items=all(entries,panel).map(node=>{
          const hint=clean(q(panel===popup?'span':'.md-shortcut,kbd,.shortcut,.key',node)?.innerText);
          const full=clean(q('.md-label,.label',node)?.innerText||node.innerText);
          const label=hint&&full.endsWith(hint)?full.slice(0,-hint.length).trim():full;
          const action=node.dataset.action||node.dataset.cmd||node.dataset.command||'';
          return {action,label,hint,disabled:!!node.disabled||node.matches('.disabled,[aria-disabled=true]')};
        });
        check(menu&&items.length&&items.every(item=>item.label),type+' menu content '+menu+' '+panel.className);
        inventory.push({menu,items});
      };
      const open=async()=>{
        await click(fileButton);
        check(!popup.hidden&&q('[data-action=save]',popup)&&q('[data-action=home]',popup),'file menu');
      };
      await open();await snap('file');if(editor!==document)recordMenu(fileButton,popup);
      await click(fileButton);check(popup.hidden,'repeat click closes file');
      await open();await keys(String.fromCharCode(27),53);check(popup.hidden,'escape closes file');
      if(editor===document){
        const buttons=all('.window>.menubar>button[data-menu]');
        check(new Set(buttons.map(b=>b.dataset.menu)).size===buttons.length,'repeated menus');
        for(const b of buttons){
          await click(b);check(!popup.hidden&&popup.dataset.menu===b.dataset.menu,'open '+b.dataset.menu);
          recordMenu(b,popup);
          await click(b);check(popup.hidden,'close '+b.dataset.menu);
        }
      }else{
        const picker=q('.folio-tools',editor),fold=q('.folio-commands .folio-quick:last-child',editor);
        check(picker&&fold&&!shown(q('.tab-row',editor)),'second tool selector');
        const nativeMenus=()=>all('.menu-item.open>.menu-dropdown,.menubar .top>[role=menu]');
        const labels=all(slide?'.menubar .top .title':'#menu-bar .menu-item .menu-title');
        check(labels.length>2,'native menu titles');
        for(const title of labels){
          await click(title);const panels=nativeMenus();
          check(panels.length===1&&popup.hidden,'expected one dropdown '+title.textContent);
          recordMenu(title,panels[0]);
          const r=panels[0].getBoundingClientRect();
          check(panels[0].contains(editor.elementFromPoint(r.left+18,r.top+Math.min(36,r.height/2))),'clipped '+title.textContent);
          await open();check(!nativeMenus().length,'secondary menu remained open');
          await click(fileButton);check(popup.hidden,'file menu after '+title.textContent);
        }
        const select=async key=>{
          picker.value=key;check(picker.value===key,'tool group '+key);
          picker.dispatchEvent(new Event('change',{bubbles:true}));await tick(170);
        };
        await select(slide?'ribbon-tab-insert':'basic');
        check(slide?q('#ribbon-tab-insert.active',editor):shown(q('#icon-toolbar',editor))&&!shown(q('#style-bar',editor)),'switch tools');
        if(slide){
          const tool=label=>all('#ribbon-panel button').find(b=>b.getAttribute('aria-label')===label);
          await click(tool('도형'));
          const shapes=all('.shape-gallery button');
          const missing=shapes.filter(button=>!/[가-힣]/.test(button.getAttribute('aria-label')||'')||!/[가-힣]/.test(button.title));
          check(shapes.length===57&&!missing.length,'PPTX shape captions '+shapes.length+' / '+missing.map(b=>b.title));
          await keys(String.fromCharCode(27),53);
          check(!shown(q('.shape-gallery',editor)),'close shapes');
          const insert=tool('표');
          check(insert,'PPTX table button');
          await click(insert);
          const cell=visible('[aria-label="표 삽입"] [aria-label="2x2 표"]',editor);
          check(cell,'PPTX table grid');await click(cell);
          await wait(()=>[...picker.options].some(o=>o.value==='ribbon-tab-table'),'PPTX table context');
          await select('ribbon-tab-table');
          for(const label of ['선택','눈금선 보기','위에 행 삽입','아래에 행 삽입','왼쪽에 열 삽입','오른쪽에 열 삽입']){
            check(tool(label),'PPTX table tool '+label);
          }
          check(!/Insert (Row|Column)|View Gridlines|Select\b/i.test(q('#ribbon-panel',editor).innerText),'PPTX table English');
          await snap('table');
          await click(tool('아래에 행 삽입'));
          await click(visible('.topbar [aria-label="실행 취소"]',editor));
          await click(visible('.topbar [aria-label="실행 취소"]',editor));
          await wait(()=>![...picker.options].some(o=>o.value==='ribbon-tab-table'),'PPTX undo insert');
          const search=visible('.topbar button[title^="모든 명령 검색"]',editor);
          check(search&&(!matchMedia('(min-width: 780px)').matches||search.getBoundingClientRect().right<=innerWidth),'PPTX search clipped');
          {
            await click(search);
            const input=visible('.palette[aria-label="명령 검색"] input',editor);
            check(input,'PPTX command search');
            const commands=all('.palette .item');
            const english=commands.map(b=>b.querySelector('span')?.innerText||'').filter(s=>!/[가-힣]/.test(s));
            check(commands.length>200&&!english.length,'PPTX commands '+english.slice(0,3));
            check(commands.every(b=>q('code',b)?.hidden),'PPTX palette exposes internal IDs');
            await log('PPTX localized commands',commands.length);
            for(const term of ['addSlideTable','슬라이드에표추가'.normalize('NFD')]){
              input.value=term;input.dispatchEvent(new Event('input',{bubbles:true}));await tick(100);
              const items=all('.palette .item');
              if(term!=='addSlideTable')await snap('command');
              check(items.length===1&&items[0].innerText.includes('슬라이드에 표 추가')&&!items[0].innerText.includes('addSlideTable'),'PPTX search '+term);
            }
            await click(visible('.palette .item',editor));
            await wait(()=>visible('dialog[open][aria-label="표 삽입"]',editor),'PPTX run table command',3000);
            const prompt=visible('dialog[open]',editor);
            check(['행 수','열 수','취소'].every(text=>prompt.innerText.includes(text)),'PPTX table dialog');
            await snap('table-dialog');await click(visible('button[aria-label="닫기"]',prompt));
            check(!shown(q('.palette',editor))&&!shown(prompt),'PPTX close table dialog');
            // Table has its own window. Also exercise the generic dialog.
            await click(visible('.topbar button[title^="모든 명령 검색"]',editor));
            const query=visible('.palette input',editor);
            check(query,'PPTX reopen command search');
            query.value='addSlideShape';query.dispatchEvent(new Event('input',{bubbles:true}));await tick(100);
            const shape=all('.palette .item').find(b=>q('code',b)?.textContent==='addSlideShape');
            check(shape,'PPTX shape command missing');
            await click(shape);
            await wait(()=>visible('.dialog[role="dialog"] header strong',editor),'PPTX generic command',2400);
            const generic=visible('.dialog[role="dialog"]',editor);
            await snap('shape-dialog');
            check(q('header code',generic)?.hidden&&q('header strong',generic)?.innerText.includes('도형')&&
              !generic.innerText.includes('addSlideShape'),'PPTX command title '+generic.innerText.slice(0,120));
            // Both choices and lengths have to reach the PPTX, even when
            // generic command execution and the normal ribbon use different UI.
            const data=(selector,value,form=generic)=>{
              const b=visible(selector,form);
              check(b,'PPTX field '+selector);
              b.value=value;
              b.dispatchEvent(new Event(b.tagName==='SELECT'?'change':'input',{bubbles:true}));
            };
            const options=[...q('#p-preset',generic).options];
            const raw=options.map(o=>o.textContent).filter(s=>!/[가-힣]/.test(s));
            check(options.length>=58&&!raw.length,'PPTX untranslated shape choices '+raw.slice(0,6).join(', '));
            check(!q('textarea',generic)&&!/Choose|optional|PresetShape/.test(generic.textContent),'PPTX shape raw parameter');
            data('#p-preset','ellipse');
            data('#p-w','0');await tick(50);
            check(!q('#p-w',generic).validity.valid,'zero width accepted');
            data('#p-w','4.5');data('#p-h','2.5');data('#p-text','도형 입력');data('#p-textAnchor','ctr');
            await tick(100);await click(visible('button[type=submit]',generic));
            await wait(()=>!shown(generic),'PPTX insert shape');
            await click(visible('.topbar button[title^="모든 명령 검색"]',editor));
            const boxQuery=visible('.palette input',editor);
            boxQuery.value='addSlideTextBox';boxQuery.dispatchEvent(new Event('input',{bubbles:true}));await tick(100);
            const addBox=all('.palette .item').find(b=>q('code',b)?.textContent==='addSlideTextBox');
            check(addBox,'PPTX text box command');await click(addBox);
            const boxPrompt=visible('.dialog[role="dialog"]',editor);
            check(boxPrompt&&!q('textarea',boxPrompt)&&!q('#p-text',boxPrompt)?.validity.valid,'PPTX text box form');
            data('#p-text','글상자 입력',boxPrompt);data('#p-y','6',boxPrompt);
            await tick(100);await click(visible('button[type=submit]',boxPrompt));
            await wait(()=>!shown(boxPrompt),'PPTX insert text box');
            await tick(420);await snap('geometry');
            const result=await save('geometry');
            const zip=window.fflate.unzipSync(new Uint8Array(result.bytes),{filter:e=>/^ppt\/slides\/slide\d+\.xml$/.test(e.name)});
            const root=new DOMParser().parseFromString(new TextDecoder().decode(Object.values(zip)[0]),'application/xml');
            const nodes=[...root.getElementsByTagNameNS('*','sp')];
            const match=name=>nodes.find(el=>el.textContent.includes(name));
            const oval=match('도형 입력'),box=match('글상자 입력');
            check(oval?.getElementsByTagNameNS('*','fillRef').length>0,'unpainted command shape');
            const attr=(parent,child,name)=>parent?.getElementsByTagNameNS('*',child)[0]?.getAttribute(name);
            check(attr(oval,'prstGeom','prst')==='ellipse'&&attr(oval,'ext','cx')==='1620000'&&attr(oval,'ext','cy')==='900000'&&
              attr(oval,'bodyPr','anchor')==='ctr'&&attr(box,'off','y')==='2160000','PPTX typed geometry '+JSON.stringify([nodes.length,attr(oval,'prstGeom','prst'),attr(oval,'ext','cx'),attr(oval,'ext','cy'),attr(oval,'bodyPr','anchor'),attr(box,'off','y')]));
          }
          const showMenu=labels.find(title=>title.innerText.trim()==='슬라이드 쇼');
          const runShow=async(label,mode)=>{
            await click(showMenu);
            const entry=all('[role^=menuitem],button',nativeMenus()[0]).find(b=>b.innerText.includes(label));
            check(entry&&!entry.disabled&&!entry.matches('.disabled,[aria-disabled=true]'),'PPTX unavailable '+label);
            await click(entry);
            await wait(()=>visible('dialog.pptx-show[open]'),'PPTX '+label,5500);
            const panel=q('dialog.pptx-show[open]');
            const svg=q('.pptx-screen',panel).shadowRoot.querySelector('svg');
            check(panel.dataset.mode===mode&&svg&&svg.getBoundingClientRect().height>110,'PPTX slide frame '+mode);
            return {panel,svg};
          };
          const startShow=await runShow('처음부터 재생','start');
          check(startShow.svg.textContent.includes('도형 입력'),'PPTX slide missing edits');
          await snap('show');
          await keys(String.fromCharCode(27),53);
          check(!q('.pptx-show')&&!nativeMenus().length,'PPTX return from slide show');
          const presenter=await runShow('발표자 보기','presenter');
          check(visible('.pptx-notes',presenter.panel),'PPTX notes missing');
          await snap('presenter');
          await click(q('[data-show="close"]',presenter.panel));
          check(!q('.pptx-show'),'PPTX presenter close');
          await log('  slide show and presenter view used live geometry and returned to the editor');
          await click(labels.find(title=>title.innerText.trim()==='삽입'));
          const insertNew=all('[role^=menuitem],button',nativeMenus()[0]).find(b=>b.innerText.includes('새 슬라이드'));
          await click(insertNew);await tick(200);
          const current=await runShow('현재 슬라이드부터 재생','current');
          const screenAt=(panel,n)=>q('.pptx-screen',panel).getAttribute('aria-label')==='슬라이드 '+n;
          check(screenAt(current.panel,2),'PPTX from current');
          await keys(String.fromCharCode(63234),123);
          check(screenAt(current.panel,1),'PPTX left arrow');
          await keys(String.fromCharCode(63235),124);
          check(screenAt(current.panel,2),'PPTX right arrow');
          await keys(String.fromCharCode(27),53);
          await keys(String.fromCharCode(13),36,true,true);
          await wait(()=>visible('dialog.pptx-show[open]'),'PPTX ⇧⌘↩',3000);
          check(screenAt(q('dialog.pptx-show'),1),'PPTX shortcut start');
          await keys(String.fromCharCode(27),53);
          const rehearsal=await runShow('예행 연습','rehearse');
          check(screenAt(rehearsal.panel,1)&&q('.pptx-next-slide',rehearsal.panel).shadowRoot.querySelector('svg'),'PPTX preview');
          await snap('rehearsal');
          await click(q('[data-show="next"]',rehearsal.panel));
          check(screenAt(rehearsal.panel,2),'PPTX advance in rehearsal');
          await click(q('[data-show="close"]',rehearsal.panel));
          await wait(()=>visible('dialog[open]',editor),'PPTX offer timings',3300);
          const timing=q('dialog[open]',editor);
          check(timing.innerText.includes('새 슬라이드 시간'),'PPTX rehearsal text '+timing.innerText);
          await click(all('button',timing).find(b=>b.innerText.trim()==='예'));
          check(!q('dialog[open]',editor),'PPTX rehearsal done');
          const practiced=await save('timed');
          const pages=Object.entries(window.fflate.unzipSync(new Uint8Array(practiced.bytes),{filter:f=>/^ppt\/slides\/slide\d+\.xml$/.test(f.name)}));
          check(pages.length===2&&pages.every(([,b])=>/\badvTm="[1-9][0-9]*"/.test(new TextDecoder().decode(b))),'PPTX rehearsal stored');
          await log('  two custom timings persisted on confirmation, current, arrows and shortcut passed');
          await select('ribbon-tab-insert');
        }
        await click(fold);await snap('fold');
        check(!shown(q(slide?'#ribbon-panel':'#icon-toolbar',editor)),'collapse');
        await click(fold);await select(slide?'ribbon-tab-home':'format');
        check(slide?q('#ribbon-tab-home.active',editor):shown(q('#style-bar',editor))&&!shown(q('#icon-toolbar',editor)),'restore');
      }
      if(frame){
        // A key event in the child window never bubbles up to the app shell.
        frame.contentWindow.focus();
        if(mode==='hwp')frame.contentWindow.officerHwp.focusInput();
        await wait(()=>document.activeElement===frame,'document frame focus');
        await keys('P',35,true,true);
        await wait(()=>q('#studio[open] #studio-active-document'),'Shift+Command+P in '+type,3500);
        await click('#studio-back');
        await wait(()=>!q('#studio[open]'),'return to '+type);
        check(!q('dialog[open]'),'unexpected dialog after shortcut');
      }
      if(options.catalog)await test({catalog:prefix,rows:JSON.stringify(inventory)});
      return type+' single menu';
    }
    if(type==='pdf'&&options.cliPdf){
      await click('[data-pdf-action=page-fit]');
      await tick(480);
      const waitPage=async i=>{
        await wait(()=>q('.pdf-page-number')?.value===String(i)&&q('.pdf-mark-image')&&document.querySelectorAll('.pdf-mark').length===4,'editable PDF marks '+i);
        await tick(230);
      };
      for(let i=1;i<=4;i++){
        if(i>1)await click('[data-pdf-action=next]');
        await waitPage(i);
        const image=q('.pdf-mark-image'),text=q('.pdf-mark-text');
        check(text.textContent.normalize('NFC')===phrase,'CLI text displayed '+i);
        const box=image.getBoundingClientRect();
        check(Math.abs(box.width/box.height-2)<.001,'stamp orientation '+i);
        check(text.getBoundingClientRect().width>text.getBoundingClientRect().height*4,'text orientation '+i);
        await snap('cli-page'+i);
        await click(image);await keys('\uf703',124,false,true);
        const moved=q('.pdf-mark-image').getBoundingClientRect();
        check(moved.x>box.x+2&&Math.abs(moved.y-box.y)<1,'right arrow '+i+' '+[box.x,box.y,moved.x,moved.y]);
      }
      await click('.pdf-mark-image');await click('[data-pdf-action=edit]');
      await wait(()=>visible('.pdf-mark-dialog [name=width]'),'stamp width dialog');
      await click('.pdf-mark-dialog [name=width]');await keys('a',0,true);
      for(const [digit,code] of [['1',18],['2',19],['0',29]])await keys(digit,code);
      check(q('.pdf-mark-dialog [name=width]').value==='120','stamp width input '+q('.pdf-mark-dialog [name=width]').value);
      await click('.pdf-mark-dialog .pdf-form-actions button:last-child');
      await wait(()=>!q('.pdf-mark-dialog[open]'),'stamp update');
      await click('.pdf-mark-text');await click('[data-pdf-action=edit]');
      await wait(()=>visible('.pdf-text-field textarea'),'edit CLI text');
      await click('.pdf-text-field textarea');await keys('a',0,true);
      await test({compose:'수정한 한글 닭값',commit:true});await tick(150);
      await click('.pdf-mark-dialog [type=submit]');await tick(220);
      await snap('cli-edited');
      const out=await save('revised');
      file('#file-input',new File([out.bytes],'표식재확인.pdf'));
      // In this isolated WebKit harness the save is a downloaded copy. Leave
      // the in-memory test document only after its bytes have been captured.
      await wait(()=>q('#confirm-dialog[open]')||q('#window-title').textContent.includes('표식재확인'),'open revised PDF');
      if(q('#confirm-dialog[open]'))await click('#confirm-yes');
      await wait(()=>q('#window-title').textContent.includes('표식재확인'),'reopen CLI document');
      await tick(720);await waitPage(1);
      for(let i=2;i<=4;i++){await click('[data-pdf-action=next]');await waitPage(i);}
      check(q('.pdf-mark-text').textContent==='수정한 한글 닭값','modified text retained');
      await snap('cli-reopened');
      return 'CLI editable PDF → WebKit ×4 → revised PDF';
    }
    switch(type){
      case 'docx':await click('.ProseMirror',.13,.09);break;
      case 'md':
        await click('[data-md-view=edit]');await click('#markdown-host textarea');break;
      case 'hwpx':case 'hwp':await click(frame,.31,.32);break;
      case 'xlsx':{
        const bar=q('[data-u-comp="formula-bar"]',sub);
        const origin=frame.getBoundingClientRect();
        // Anchor the click to the sheet instead of the window title or tool rows.
        await point(origin.x+76,origin.y+bar.getBoundingClientRect().bottom+30);
        check(q('[data-u-comp="defined-name"] input',sub)?.value==='A1','click first cell');
        break;
      }
      case 'pptx':{
        check(slide,'PPT editor');
        const box=()=>slide.querySelector('.hit[data-officer-prompt]')||slide.querySelector('.hit');
        const bounds=()=>{const {x,y,width,height}=box().getBoundingClientRect();return [x,y,width,height];};
        const initial=bounds();
        const moved=()=>bounds().some((n,i)=>Math.abs(n-initial[i])>1);
        const [left,top,width,height]=initial,x=left+width/2,y=top+height/2;
        let hovers=0;const trace=[];
        for(const event of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
          slide.addEventListener(event,e=>trace.push([e.type,e.buttons,e.clientX,e.clientY].join('/')),true);
        slide.addEventListener('pointermove',e=>{if(!e.buttons)++hovers;},true);
        await point(x,y);
        await test({action:'move',track:[[x+40,y+10],[x+90,y+100],[x+150,y+140]]});
        await tick(180);
        check(!moved()&&box().hasAttribute('data-officer-prompt'),'click then hover moved title '+JSON.stringify([initial,bounds()]));
        await log('  title held position, received',hovers,'button-free moves');
        check(hovers>0,'hover not delivered');
        const beforeCancel=q('#save-state').textContent;
        for(const ending of ['Escape','contextmenu','outside-hover','release-at-origin']){
          const send=(type,buttons,cx,cy,target=box())=>target.dispatchEvent(new PointerEvent(type,{
            pointerId:91,pointerType:'mouse',isPrimary:true,button:type==='pointermove'?-1:0,
            buttons,clientX:cx,clientY:cy,composed:true,bubbles:true,cancelable:true}));
          send('pointerdown',1,x,y);send('pointermove',1,x+47,y+31);
          await wait(moved,'PPT preview '+ending,4000);
          if(ending==='Escape')await keys(String.fromCharCode(27),53);
          if(ending==='contextmenu')send('contextmenu',2,x+47,y+31);
          if(ending==='outside-hover')send('pointermove',0,10,10,document.body);
          send('pointerup',0,ending==='release-at-origin'?x+1:x+47,ending==='release-at-origin'?y:y+31);
          await wait(()=>!moved()&&q('#save-state').textContent===beforeCancel,'PPT rollback '+ending,4000);
          await tick(150);
          check(!moved()&&box().hasAttribute('data-officer-prompt'),'residual PPT drag '+ending);
        }
        check(!visible('.ctx[role=menu]',slide),'PPT context menu stayed open after outside press');
        await log('  four cancelled title drags preserved geometry and save state');
        // NSEvent cannot press the system mouse in an isolated WKWebView.
        // Keep native down, move coordinates, capture and up. Replay the
        // held moves as PointerEvents with buttons=1 for this drag test only.
        const held=e=>{
          if(e.buttons||!e.isTrusted)return;
          e.stopImmediatePropagation();
          e.target.dispatchEvent(new PointerEvent('pointermove',{pointerId:e.pointerId,pointerType:'mouse',isPrimary:true,button:-1,buttons:1,
            clientX:e.clientX,clientY:e.clientY,composed:true,bubbles:true,cancelable:true}));
        };
        slide.addEventListener('pointermove',held,true);
        await test({action:'drag',track:[[x,y],[x+10,y+20],[x+30,y+40],[x+40,y+60],[x+40,y+60]]});
        await tick(450);slide.removeEventListener('pointermove',held,true);if(!moved())await log('  drag events',trace.join(' '));check(moved(),'drag ignored');
        const placed=bounds();
        await test({action:'move',track:[[x+80,y+125],[x+210,y+90]]});await tick(120);
        check(!bounds().some((v,i)=>Math.abs(v-placed[i])>1),'stuck drag');
        await keys('z',6,true);await tick(320);
        check(!moved(),'undo move');
        await log('  drag, release, hover, undo',JSON.stringify(placed));
        await point(x,y);await point(x,y,2);
        await tick(250);await log('  double click',active());break;
      }
      case 'pdf':{
        if(options.pdfGestures){
          await click('[data-pdf-action=ink]');
          const page=q('.pdf-page');
          const r=page.getBoundingClientRect(),x=Math.round(r.left+100),y=Math.round(r.top+140);
          const events=[];
          for(const name of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
            window.addEventListener(name,e=>events.push([name,e.button,e.buttons,e.clientX,e.clientY].join('/')),true);
          const track=[[x,y],[x+28,y+22],[x+63,y+15],[x+74,y+42]];
          await test({action:'drag',track});await tick(200);
          const get=()=>q('.pdf-mark-ink')?.getBoundingClientRect(),first=get();
          await log('  ink',events.join(' '));
          check(first&&Math.abs(first.x-x)<5&&first.width>=74&&first.height>=42,'ink missing or no release point');
          await keys(String.fromCharCode(27),53);
          check(q('[data-pdf-action=select]').getAttribute('aria-pressed')==='true','ink Esc to selection');
          await test({action:'move',track:[[x+90,y+151],[x+211,y+88]]});await tick();
          check(get().x===first.x&&get().y===first.y,'ink moved on hover');
          const hit=document.elementFromPoint(x+18,y+13);
          check(hit?.closest('.pdf-mark-ink'),'PDF source text intercepted the ink object');
          events.length=0;
          await test({action:'drag',track:[[x+18,y+13],[x+35,y+23],[x+102,y+29]]});await tick();
          await log('  mark after',JSON.stringify(get()),events.join(' '));
          check(Math.abs(get().x-first.x-84)<2&&Math.abs(get().y-first.y-16)<2,'ink move');
          const b=q('.pdf-resize')?.getBoundingClientRect();check(b,'ink resize handle');
          const bx=b.left+b.width/2,by=b.top+b.height/2;
          await test({action:'drag',track:[[bx,by],[bx+4,by+7],[bx+43,by+27]]});await tick();
          check(get().width>first.width+25,'ink resize');
          await snap('moved');
          for(let i=0;i<3;i++)await keys('z',6,true);
          check(!q('.pdf-mark-ink'),'undo draw, move and resize separately');
          return type+' ink, release, hover, move, resize, undo';
        }
        await click('[data-pdf-action=text]');await point(425,530);
        await wait(()=>visible('.pdf-text-field textarea'),'text tool');
        break;
      }
    }
    await log('  focus',active());
    await compose();await snap('typed');
    if(type==='xlsx'){await keys('\r',36);await tick(450);}
    if(type==='pptx'){await point(684,600);await tick(360);}
    if(type==='pdf'){
      check(semantic(q('.pdf-text-field textarea').value)===phrase,'text dialog');
      await click('.pdf-mark-dialog [type=submit]');
      await wait(()=>visible('[data-mark]'),'apply mark');
    }
    if(type==='md')await click('[data-md-view=read]');
    await snap('applied');
    if(options.dismiss){
      if(type==='pdf'){
        await keys(String.fromCharCode(27),53);
        await keys('z',6,true);await tick(150);
        check(!q('.pdf-mark-text'),'undo before close');
        await keys('z',6,true,true);await wait(()=>q('.pdf-mark-text'),'redo before close',2000);
      }
      if(type==='pptx'){
        const shape=slide.querySelector('.hit:not([data-officer-prompt])');
        check(shape,'PPT title after typing');
        await click(shape);
        check(document.activeElement.localName==='office-kit-pptx-editor','PPT editor focus '+active());
      }
      const ask=async()=>{
        if(sub){
          const modal=sub.querySelector('dialog[open],[role="dialog"]:not([aria-hidden="true"]),.modal-overlay');
          await log('  iframe before close',modal?.outerHTML.slice(0,125)||'no modal',q('#save-state')?.textContent);
          sub.defaultView.addEventListener('keydown',e=>{queueMicrotask(()=>log('  frame close',e.key,e.code,e.isComposing,e.defaultPrevented));},{capture:true,once:true});
        }
        await keys('w',13,true);
        await wait(()=>q('#confirm-dialog[open]'),'close shortcut from '+type,1400);
        check(visible('#confirm-yes')?.textContent==='변경 버리기'&&visible('#confirm-save'),'all unsaved choices');
      };
      await ask();await click('#confirm-no');await tick(120);
      check(!q('#confirm-dialog[open]')&&visible('.window.'+mode+'-mode'),'cancel preserves editor');
      if(type==='pdf')check(semantic(q('.pdf-mark-text')?.textContent||'').includes(phrase),'cancel preserves text');
      await ask();
      const events=[];
      for(const name of ['pointerdown','pointerup','click','cancel','close','focusin'])
        document.addEventListener(name,e=>events.push(name+':'+e.target.id),true);
      await test({expectHome:true});
      await click('#confirm-yes');await tick(1000);
      await log('  discard pending',events.join(' '),document.querySelector('dialog[open]')?.innerText||'closed',active());
      await tick(10000);throw Error('did not return to home');
    }
    await log('  typed',active(),q('.ProseMirror')?.textContent?.slice(0,45),q('#markdown-host textarea')?.value?.slice(0,44));
    const out=await save();
    const parts=type==='md'?new TextDecoder().decode(out.bytes):['hwp','pdf'].includes(type)?'':Object.entries(window.fflate.unzipSync(new Uint8Array(out.bytes),{filter:f=>/(?:section\d+|document|sharedStrings|slide1|sheet1)\.xml$/.test(f.name)})).map(([,b])=>new TextDecoder().decode(b).replace(/<[^>]*>/g,'')).join(' ');
    await log('  round trip',parts.slice(0,160));
    if(!['hwp','pdf'].includes(type))check(semantic(parts).includes(phrase),'composition '+parts.slice(0,100));
    const name='다시연문서.'+type;
    file('#file-input',new File([out.bytes],name));
    await wait(()=>q('#confirm-dialog[open]')||q('#window-title').textContent.includes('다시연문서'),'reopen');
    if(q('#confirm-dialog[open]'))await click('#confirm-yes');
    await wait(()=>q('#window-title').textContent.includes('다시연문서'),'reload');
    await tick(1350);await snap('reopened');
    if(type==='hwp'||type==='hwpx'){
      const result=await q('.hwp-editor-frame').contentWindow.officerHwp.capture();
      check(semantic(JSON.stringify(result.document)).includes(phrase),'HWP text after restore');
    }
    if(type==='docx')check(semantic(q('.ProseMirror').textContent).includes(phrase),'DOCX text after restore');
    if(type==='md')check(semantic(q('#markdown-host').innerText).includes(phrase),'Markdown preview after restore');
    if(type==='pdf')await log('  reopened',q('.pdf-text-layer')?.innerText?.slice(0,100),q('[data-mark]')?.getAttribute('aria-label'));
    await log('  reopened',name);
    let currentText=phrase;
    if(options.formula&&type==='xlsx'){
      const sheet=q('iframe.spreadsheet-editor-frame').contentDocument;
      check(q('[data-u-comp="defined-name"] input',sheet)?.value==='A1','active cell after reload');
      await click(q('[data-u-comp="formula-bar"]',sheet),.64,.5);await tick(210);
      await log('  formula focus',active());
      await keys('\uf702',123);
      await test({compose:'!',commit:true});await tick(280);
      await snap('formula');await keys('\r',36);await tick(540);
      const changed=await save('formula');
      const value=Object.entries(window.fflate.unzipSync(new Uint8Array(changed.bytes),{filter:f=>/(?:sharedStrings|sheet1)\.xml$/.test(f.name)}))
        .map(([,b])=>new TextDecoder().decode(b).replace(/<[^>]*>/g,'')).join(' ');
      const expected='한글 닭값 꽃잎 읽!기';
      await log('  edited',value.slice(0,100));
      check(value.includes(options.decomposed?expected.normalize('NFD'):expected),'formula bar offset or literal text');
      currentText=expected;
    }
    if(options.search&&['hwp','hwpx','md','docx','pptx'].includes(type))currentText=await searchAfterReload();
    if(options.transfer)await transfer(currentText);
    return type;
  }catch(e){await snap('failure');await log(type+' failure',String(e).slice(0,250),active());throw e;}
}

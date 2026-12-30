// macOS arm64 integration tests. Only fixture copies enter the temporary root.
// The CLI is invoked as a process, including its real newline-framed transport.
import assert from 'node:assert/strict';
import Excel from 'exceljs';
import {checkBrief} from './cli-brief-checks.mjs';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile,readFile,copyFile,symlink,link,mkdir,stat,readdir,truncate,access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {crc32,deflateSync} from 'node:zlib';
import {zipSync,unzipSync,strToU8,strFromU8} from 'fflate';

const arg=key=>process.argv.includes(key)?resolve(process.argv[process.argv.indexOf(key)+1]):null;
const work=await mkdtemp(join(tmpdir(),'officer-tests-'));
const dir=join(work,'문서 폴더'),file=name=>join(dir,name);
const binary=arg('--binary')??join(work,'officer'),fixtures=arg('--fixtures');
const media=arg('--media');
const bench=process.argv.includes('--bench'),core=process.argv.includes('--core');
const phrase='한글 닭값 꽃잎 읽기';
const say=(...args)=>console.log(...args);
let checks=0;
const check=(ok,description)=>{assert(ok,description);checks++;};
const same=(a,b,label)=>{
  if(ArrayBuffer.isView(a)&&ArrayBuffer.isView(b)){
    assert.equal(a.byteLength,b.byteLength,(label||'binary')+' length');
    assert(Buffer.from(a).equals(Buffer.from(b)),(label||'binary')+' contents');
  }else assert.deepEqual(a,b,label);
  checks++;
};
// Snapshot only the packaged editor at the boundaries of the CLI test.
const pids=()=>{
  const result=spawnSync('/usr/bin/pgrep',['-x','(folio-desktop|folio-solid|estimate-editor)'],{encoding:'utf8'});
  if(result.error)throw result.error;
  if(![0,1].includes(result.status))throw Error('Could not inspect the Folio process list');
  return result.stdout.trim().split(/\s+/).filter(Boolean).sort();
};
const run=(args,input='',code=0)=>{
  const r=spawnSync(binary,args,{input,encoding:'utf8',maxBuffer:24*1024*1024,timeout:120000});
  if(r.error)throw r.error;
  same(r.status,code,args.join(' ').slice(0,180)+' '+(r.stderr||r.stdout).slice(0,360));
  return r.stdout;
};
const command=(name,args,ok=true)=>JSON.parse(run(['call','officer_'+name,'-','--root',dir],JSON.stringify(args),ok?0:1));
const launch=(readOnly=false)=>{
  const child=spawn(binary,['mcp','--root',dir,...readOnly?['--read-only']:[]],{stdio:'pipe'});
  const io=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const ended=once(child,'exit');
  let errors='',id=0;
  child.stderr.setEncoding('utf8').on('data',s=>{errors+=s;});
  const send=s=>child.stdin.write(s+'\n');
  async function receive(){
    const timeout=setTimeout(()=>child.kill(),160000);
    try{
      const msg=await io.next();
      check(!msg.done,'unexpected MCP exit '+errors.slice(-180));
      const body=JSON.parse(msg.value);same(body.jsonrpc,'2.0');
      return body;
    }finally{clearTimeout(timeout);}
  }
  const request=async(method,params={},modern=false)=>{
    if(modern)params={...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}};
    send(JSON.stringify({jsonrpc:'2.0',id:++id,method,params}));
    const res=await receive();
    same(res.id,id);
    if(modern&&!res.error)same(res.result.resultType,'complete');
    return res;
  };
  const call=async(name,args={},expect=true)=>{
    const res=await request('tools/call',{name:'officer_'+name,arguments:args},!!(id%2));
    check(!res.error,JSON.stringify(res.error));
    const {structuredContent,content,isError}=res.result;
    same(isError,!expect,name+' '+content[0].text.slice(0,220));
    if(expect){
      same(JSON.parse(content[0].text),structuredContent);
      return structuredContent;
    }
    return content[0].text;
  };
  const close=async()=>{
    child.stdin.end();
    const [code]=await ended;
    same(code,0,errors.slice(-160));
    check((await io.next()).done,'unexpected bytes on stdout');
  };
  return {send,receive,request,call,close,child};
};
const absent=async name=>{await assert.rejects(access(file(name)),{code:'ENOENT'});checks++;};
async function ioChecks(){
  const base=pids();
  const doctor=JSON.parse(run(['doctor']));
  check(doctor.ok&&doctor.gui===false&&Object.keys(doctor.engines).length===7,JSON.stringify(doctor));
  const notices=run(['--licenses']);
  check(['OFL','Folio HWP • Rust runtime dependencies','Folio Studio • Rust runtime dependencies']
    .every(text=>notices.includes(text))&&run(['--version']).trim()===doctor.version,'notices and version');
  const catalog=JSON.parse(run(['tools','--format','mcp'])).tools;
  const openai=JSON.parse(run(['tools','--format','openai']));
  const responses=JSON.parse(run(['tools','--format','responses']));
  const names=catalog.map(c=>c.name);
  same(new Set(names).size,names.length);
  same(openai.map(c=>c.function.name),names);
  same(responses.map(c=>c.name),names);
  for(const tool of catalog){
    same(tool.inputSchema.additionalProperties,false);
    for(const param of tool.inputSchema.required)check(Object.hasOwn(tool.inputSchema.properties,param),param);
  }
  const config=JSON.parse(run(['mcp-config','--root',dir,'--read-only'])).mcpServers.folio;
  check(config.command.startsWith('/')&&config.args[0]==='mcp'&&config.args.includes('--read-only'),'config');
  same((await stat(config.command)).ino,(await stat(binary)).ino);
  same((await stat(config.args[2])).ino,(await stat(dir)).ino);
  const toml=run(['mcp-config','--root',dir,'--format','codex','--read-only']);
  same(toml.trim(),'[mcp_servers.folio]\ncommand = '+JSON.stringify(config.command)+'\nargs = ['+config.args.map(x=>JSON.stringify(x)).join(', ')+']');
  const tuned=JSON.parse(run(['mcp-config','--root',dir,'--read-only','--idle-seconds','120'])).mcpServers.folio;
  same(tuned.args,[...config.args,'--idle-seconds','120']);
  for(const value of ['3601','no','-5','3.5']){
    same(run(['mcp','--root',dir,'--idle-seconds',value],'',2),'');
  }
  same(JSON.parse(run(['call','officer_list','{}','--root',dir,'--idle-seconds','30'],'',2)).ok,false);
  const ro=launch(true);
  try{
    same((await ro.request('tools/list')).result.tools.map(t=>t.name),['officer_list','officer_read','officer_pdf_marks','officer_inspect']);
    same((await ro.request('tools/call',{name:'officer_write',arguments:{output:'x.md',text:'금지'}})).error.code,-32602);
    await absent('x.md');
  }finally{await ro.close();}
  const badRoot=spawnSync(binary,['mcp','--root','/'],{encoding:'utf8',input:''});
  same(badRoot.status,2);same(badRoot.stdout,'');
  check(JSON.parse(badRoot.stderr).ok===false,'bad root');
  check(!JSON.parse(run(['call','officer_list','{}'],'',2)).ok,'explicit directory required');
  const raw='새 문단 '+phrase+' 🐥\n𠀀𠮷 𰻞 '+'가'.repeat(30000);
  const invoke=(obj)=>JSON.parse(run(['run','--root',dir,'-'],JSON.stringify(obj)));
  const out=invoke({id:'abc',type:'function',function:{name:'officer_write',arguments:JSON.stringify({output:'원본.md',text:raw})}});
  same(out.call_id,'abc');same(out.result.bytes,Buffer.byteLength(raw));same(await readFile(file('원본.md'),'utf8'),raw);
  const read=invoke({type:'function_call',call_id:'c1',name:'officer_read',arguments:JSON.stringify({path:'원본.md',query:'닭값'})});
  same(read.call_id,'c1');same(read.result.matchingLines,1);
  check(read.result.text.includes(phrase),'tool calling read');
  const calls=[
    {type:'function_call',call_id:'job1',name:'officer_write',arguments:{output:'한 줄.md',text:phrase}},
    {id:'job2',type:'function',function:{name:'officer_read',arguments:JSON.stringify({path:'한 줄.md'})}},
  ];
  const stream=(requests,status=0,opts=[])=>run(['run','--jsonl','--root',dir,...opts],requests.join('\r\n'),status).trim().split('\n').map(line=>JSON.parse(line));
  const [created,opened]=stream(calls.map(c=>JSON.stringify(c)));
  same(created.ok,true);same(created.call_id,'job1');
  same(opened.call_id,'job2');same(opened.result.text,phrase);
  const retry=stream(['1'.repeat(2097153),'{',JSON.stringify(calls[0]),JSON.stringify(calls[1])],1,['--read-only','-']);
  same(retry.map(r=>r.ok),[false,false,false,true]);same(retry[2].call_id,'job1');
  same(retry[3],opened);
  same(stream([JSON.stringify(calls[0]),JSON.stringify(calls[1])],1).map(r=>r.ok),[false,true]);
  check(!JSON.parse(run(['run','--root',dir,'--jsonl','{}'],'',2)).ok,'JSONL requires standard input');
  const race=n=>new Promise((resolve,reject)=>{
    execFile(binary,['call','officer_write',JSON.stringify({output:'같은파일.txt',text:String(n)}),'--root',dir],
      {timeout:20000},(error,s)=>s?resolve(JSON.parse(s).ok):reject(error));
  });
  const flags=await Promise.all([1,2,3,4].map(race));
  same(flags.filter(Boolean).length,1);same(await readFile(file('같은파일.txt'),'utf8'),String(flags.indexOf(true)+1));
  same((await stat(file('같은파일.txt'))).mode&0o777,0o600);
  await mkdir(file('폴더'));
  await writeFile(join(work,'outside.md'),'outside');
  await writeFile(file('.숨김.md'),'hidden');
  await symlink(join(work,'outside.md'),file('링크.md'));
  await symlink(work,file('바깥'));
  await link(join(work,'outside.md'),file('복제.md'));
  await writeFile(file('대용량.md'),'');await truncate(file('대용량.md'),64*1024*1024+1);
  for(const path of ['../outside.md',join(work,'outside.md'),'폴더/../원본.md','바깥/outside.md','링크.md','복제.md','.숨김.md','.\u0301의뢰.md','대용량.md']){
    same(command('read',{path},false).ok,false,path);
  }
  for(const output of ['../attack.md','바깥/attack.md','링크.md','원본.md','.숨김.md','.\u0301의뢰.md','/\u0301/경로.md']){
    same(command('write',{output,text:'금지'},false).ok,false,output);
  }
  same(await readFile(file('원본.md'),'utf8'),raw);
  same(await readFile(join(work,'outside.md'),'utf8'),'outside');
  await assert.rejects(access(join(work,'attack.md')),{code:'ENOENT'});
  const vid=await readdir(dir);
  check(!vid.some(s=>s.startsWith('.officer-')),'temporary files leaked');
  same(pids(),base,'unexpected GUI process');
  say('CLI',doctor.version,names.length,'tools, schemas, read only, agent requests, directory boundaries, atomic racing writers OK');
  return catalog;
}
async function protocol(s,catalog){
  const {send,receive,request,call}=s;
  send('{');same((await receive()).error.code,-32700);
  send('1'.repeat(2097153));same((await receive()).error.code,-32700);
  const init=await request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'officer-test',version:'1'}});
  same(init.result.protocolVersion,'2025-11-25');
  send(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}));
  same((await request('ping')).result,{});
  same((await request('tools/list')).result.tools,catalog);
  const discovery=(await request('server/discover',{},true)).result;
  check(discovery.supportedVersions.includes('2026-07-28'),'version');
  const tools=(await request('tools/list',{},true)).result;
  same(tools.tools,catalog);
  for(const response of [discovery,tools]){
    same(response.cacheScope,'private');
    same(response.ttlMs,0);
  }
  same((await request('unknown')).error.code,-32601);
  same((await request('tools/list',{_meta:{'io.modelcontextprotocol/protocolVersion':'unknown'}})).error.code,-32022);
  same((await request('tools/call',{name:'invalid'})).error.code,-32602);
  await call('read',{path:'원본.md',hack:1},false);
  await call('read',{path:'원본.md',limit:-1},false);
  const list=await call('list');
  same((await call('list')).files,list.files);
  check(!list.files.some(f=>/^(바깥|복제|링크|\.)/.test(f.name)),'hidden entries');
  same((await call('list',{limit:1})).nextOffset,1);
  const split=await call('read',{path:'원본.md',limit:'새 문단 '.length+phrase.length+2});
  check(split.text.endsWith('🐥'),'Unicode cursor');
  check((await call('read',{path:'원본.md',offset:split.nextOffset,limit:1})).text==='\n','nextOffset');
  const syllable='닭'.normalize('NFD'),family='👨‍👩‍👧‍👧',path='분해된 표제.txt';
  await writeFile(file(path),syllable+'값\n'+family+'\n닭값\n');
  const first=await call('read',{path,limit:1});
  same(first.text,syllable);same(first.nextOffset,syllable.length);
  same((await call('read',{path,offset:syllable.length+2,limit:1})).text,family);
  await call('read',{path,offset:1},false);
  for(const query of ['닭값','닭값'.normalize('NFD')]){
    const result=await call('read',{path,query});
    same(result.matchingLines,2);same(result.text,'1\t'+syllable+'값\n3\t닭값');
  }
  await call('replace',{path,find:'닭값',replace:'시세',output:'표기 교정.txt',expectedCount:2});
  same(await readFile(file('표기 교정.txt'),'utf8'),'시세\n'+family+'\n시세\n');
  await call('replace',{path,find:'👨',replace:'사람',output:'낱자 교정.txt'},false);
  await absent('낱자 교정.txt');
  say('MCP classic + discover, malformed & oversized frames, notifications, paging OK');
}

const bytes=async name=>new Uint8Array(await readFile(file(name)));
const namesOf=async name=>Object.keys(unzipSync(await bytes(name)));
const xml=(items,key)=>strFromU8(items[key]);
async function inMemory(request,path,edge=480,page=1){
  const res=await request('tools/call',{name:'officer_inspect',arguments:{path,edge,page}},true);
  const result=res.result;
  check(!res.error&&!result.isError,JSON.stringify(res.error??result?.content?.[0]?.text));
  same(result.content.length,1);
  const [{type,mimeType,data}]=result.content;
  same(type,'image');same(mimeType,'image/png');
  const image=Buffer.from(data,'base64');
  same(image.toString('ascii',1,4),'PNG');
  same(result.structuredContent.width,image.readUInt32BE(16));
  same(result.structuredContent.height,image.readUInt32BE(20));
  check(!Object.hasOwn(result.structuredContent,'data'),'no duplicate data in metadata');
  return image;
}

async function markChecks({call,request}){
  const {markFixture,rotations,pixels,label}=await import('./cli-pdf-fixtures.mjs');
  const input=await markFixture(dir),original=await bytes(input.path);
  const path=input.output;
  const meta=await call('pdf_marks',{path:input.path});
  same([meta.readOnly,meta.total,meta.widthPoints,meta.heightPoints],[false,0,620,480]);
  const start=performance.now();
  const result=await call('pdf_edit',input);
  same(result.total,16);same(result.changed.length,16);
  const elapsed=Math.round(performance.now()-start);
  let fourth;
  for(const [i,rotation] of rotations.entries()){
    const page=i+1;
    const info=await call('pdf_marks',{path,page});
    same([info.widthPoints,info.heightPoints,info.rotation,info.total],[620,480,rotation,4]);
    same(info.marks.map(m=>m.kind),['text','highlight','image','ink']);
    same(info.marks[0].text,label,'NFD retained');
    const [text,,image]=info.marks;
    same([text.x,text.y,image.width,image.x],[10,10,32,40]);
    check(Math.abs(image.height-20.666667)<.0001,'aspect ratio');
    check(!info.marks.some(m=>('imageData' in m)||('points' in m)),'no pixels in listing');
    // A green rectangle in the lower left of the cropped source must stay
    // under the same pointer when the first annotation is added. Check its
    // position, since the PNG dimensions alone do not measure the PDF scale.
    const [gx,gy]=[[19,466],[14,19],[601,14],[606,461]][i];
    for(const edge of [310,1240]){
      const scale=edge/620;
      for(const source of [input.path,path]){
        const frame=await inMemory(request,source,edge,page);
        same([frame.readUInt32BE(16),frame.readUInt32BE(20)],[edge,480*scale]);
        const [r,g,b]=pixels(frame)(Math.round(gx*scale),Math.round(gy*scale));
        check(r<85&&g>110&&g>b,'cropped page origin '+source+' '+rotation+'° at '+edge+'px');
      }
    }
    const png=await inMemory(request,path,620,page);
    same([png.readUInt32BE(16),png.readUInt32BE(20)],[620,480]);
    const at=pixels(png);
    const red=(x,y)=>{const [r,g,b]=at(x,y);return r>130&&g<95&&b<95;};
    check(red(347,230),'stamp at correct location '+page);
    const sample=at(275,208);
    check(sample[0]>205&&sample[1]>190&&sample[2]<213,'red extraction over transparent highlight '+page+' '+sample);
    let glyphs=0;
    for(let y=40;y<108;y++)for(let x=56;x<350;x++)if(at(x,y).every(v=>v<90))glyphs++;
    check(glyphs>500&&glyphs<4000,'upright Hangul '+page+' '+glyphs);
    let ink=0;
    for(let y=410;y<455;y++)for(let x=149;x<391;x++)if(red(x,y))ink++;
    check(ink>300,'rotated freehand line '+page+' '+ink);
    fourth=info.marks;
  }
  const chunk=await call('pdf_marks',{path,page:4,limit:2});
  same(chunk.nextOffset,2);
  same((await call('pdf_marks',{path,page:4,offset:chunk.nextOffset})).marks,fourth.slice(2));
  const [text,highlight,stamp,ink]=fourth;
  const moved='재편집.pdf';
  const changes=[{kind:'rewrite',id:text.id,text:'검토가 끝났습니다',fontSize:18,color:'#012345'},
    {kind:'move',id:stamp.id,x:65,y:28,width:16,height:21},{kind:'remove',id:highlight.id}];
  const updated=await call('pdf_edit',{path,output:moved,changes});
  same(updated.removed,[highlight.id]);same(updated.total,15);
  const newer=await call('pdf_marks',{path:moved,page:4});
  same(newer.marks.map(m=>m.id),[text.id,stamp.id,ink.id]);
  same(newer.marks[0].text,changes[0].text);
  same([newer.marks[1].width,newer.marks[1].x],[16,65]);
  same((await call('pdf_marks',{path,page:4})).marks,fourth);
  check((await call('read',{path:moved,page:4})).text.includes(changes[0].text),'AI reads revised text');
  const touched=await call('pdf_marks',{path:'서명보호.pdf'});
  same(touched.readOnly,true);
  const direct=input.changes[0];
  const cases=[
    {changes:[{...direct,x:85}]},{changes:[{...direct,page:5}]},{changes:[{...direct,width:2}]},
    {changes:[{...direct,kind:'other'}]},{changes:[{...direct,color:'invalid'}]},
    {changes:[{...direct,text:'😀'}]},{changes:[{...input.changes[2],path:'../공유.png'}]},
    {changes:[{kind:'remove',id:'absent'}]},{changes:[changes[0],{...changes[0],id:ink.id}]},
    {path:'서명보호.pdf',changes:[direct]}
  ];
  for(const bad of cases){
    await call('pdf_edit',{path,...bad,output:'실패.pdf'},false);await absent('실패.pdf');
  }
  await call('pdf_edit',input,false);
  same(await bytes(input.path),original);
  say('Editable PDF round trip OK, 16 marks / 4 rotations',elapsed,'ms, paper removal, ink, edits, signatures, atomic failures');
}

async function ticketChecks({call,request}){
  // The one-at-a-time and roster tools must agree on both spelling and numbering.
  const fields={titleColumn:'제목',noteColumn:'일정'},table='행사.tsv';
  const rows=[['서울 전시회','11월 2일'],[phrase,'까치와 닭'],['한글 행사','10시 30분']];
  const source='제목\t일정\n'+rows.map(r=>r.join('\t')).join('\n');
  await writeFile(file(table),source.normalize('NFD'));
  const png=await call('pass_batch',{table,...fields,output:'초대.zip'});
  same([png.format,png.documents,png.fast],['png',3,true]);
  const passes=unzipSync(await bytes('초대.zip'));
  same(Object.keys(passes),rows.map(([title],i)=>'00'+(i+1)+'_'+title+'.png'));
  for(const [i,[title,note]] of rows.entries()){
    const output='개인권'+i+'.png';
    const direct=await call('pass',{title,note,serial:'0'+(i+1),output,fast:true});
    same(direct.fast,true);
    same(await bytes(output),Object.values(passes)[i],'page '+i);
  }
  const book=new Excel.Workbook();
  book.addWorksheet('설명').addRow(['읽지 않음']);
  const sheet=book.addWorksheet('신청 명단');
  sheet.getRow(3).values=[null,'제목','일정','번호','이름'];
  for(const [i,[title,note]] of rows.entries())sheet.getRow(4+i).values=[null,title.normalize('NFD'),note,'A-000'+(i+1),'같은/이름'];
  const opts={...fields,table:'행사.xlsx',sheet:'신청 명단',range:'B3:E6',serialColumn:'번호'};
  await book.xlsx.writeFile(file(opts.table));
  const path='단체 인쇄.pdf';
  const made=await call('pass_batch',{...opts,output:path});
  same([made.documents,made.format],[3,'pdf']);
  for(const [i,[title,note]] of rows.entries()){
    const page=await call('read',{path,page:i+1});
    const actual=page.text.replace(/\s+/gu,'');
    same(actual,('['+(i+1)+'쪽]초대권/A-000'+(i+1)+title+note+'1인').replace(/\s+/gu,''),'custom serial '+i);
    const image=await inMemory(request,path,960,i+1);
    same([image.readUInt32BE(16),image.readUInt32BE(20)],[960,360]);
  }
  for(const format of ['svg','vectorcraft','pdf']){
    const output='개별'+format+'.zip';
    const result=await call('pass_batch',{...opts,format,output,nameColumn:'이름'});
    same(result.documents,3);
    same(await namesOf(output),rows.map((_,i)=>'00'+(i+1)+'_같은_이름.'+format));
  }
  const fail=async(name,args,output)=>{
    await call(name,{...args,output},false);
    await absent(output);
  };
  await fail('pass',{title:'행사',note:'정오',fast:true},'지원 안 함.pdf');
  await fail('pass',{title:'행사',note:'정오',serial:'1'.repeat(17)},'긴 번호.png');
  for(const overrides of [{titleColumn:'누락'},{serialColumn:'찾을 수 없음'},{format:'jpg'},{sheet:'명단'},{ink:'1234567'}]){
    await fail('pass_batch',{table,...fields,...overrides},'잘못된 설정.zip');
  }
  await fail('pass_batch',{...opts,format:'png'},'잘못된 인쇄.pdf');
  await fail('pass_batch',{...opts,nameColumn:'이름'},'잘못된 인쇄.pdf');
  for(const body of ['시작,아침\n다음,','시작,아침\n'+('값'.repeat(33))+',저녁',Array(101).fill('행사,새벽').join('\n')]){
    await writeFile(file('오류.csv'),'제목,일정\n'+body);
    await fail('pass_batch',{...fields,table:'오류.csv'},'중단.zip');
  }
  sheet.getCell('D6').value={formula:'1+2',result:3};
  await book.xlsx.writeFile(file('미계산.xlsx'));
  await fail('pass_batch',{...opts,table:'미계산.xlsx'},'수식.zip');
  same(await readFile(file(table),'utf8'),source.normalize('NFD'));
  say('Roster passes OK, automatic & custom numbering, print pages, image identity and atomic failures');
}

async function shapingChecks({call,request}){
  const note='서울 전시장 · 겨울 기획전';
  const decomposed=phrase.normalize('NFD');
  const slideText='# '+phrase+'\n- '+note;
  const read=async path=>(await call('read',{path})).text;
  const comparePages=async(a,b,label)=>{
    const reference=await inMemory(request,a,1080),result=await inMemory(request,b,1080);
    same(result,reference,label);
    check((await read(b)).normalize('NFC').includes(phrase),label+' text');
  };
  for(const form of ['NFC','NFD']){
    const title=phrase.normalize(form),body=note.normalize(form);
    await call('document',{title,body,output:form+'.pdf'});
    await call('pass',{title,note:body,output:form+'.png'});
    await call('slides',{text:slideText.normalize(form),output:form+'-slide.pdf'});
  }
  same(await bytes('NFC.png'),await bytes('NFD.png'),'identical ticket typography');
  await comparePages('NFC.pdf','NFD.pdf','generated page');
  await comparePages('NFC-slide.pdf','NFD-slide.pdf','generated presentation');
  await call('pass',{title:'값'.repeat(32).normalize('NFD'),note,output:'한도.png'});
  await call('pass',{title:'값'.repeat(33).normalize('NFD'),note,output:'과다.png'},false);
  await absent('과다.png');
  const split='</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>';
  await call('document',{title:note,body:phrase,output:'도형검사.docx'});
  await call('slides',{text:slideText,output:'도형검사.pptx'});
  for(const [ext,key] of [['docx','word/document.xml'],['pptx','ppt/slides/slide1.xml']]){
    const pkg=unzipSync(await bytes('도형검사.'+ext));
    const markup=xml(pkg,key);
    check(markup.includes(phrase),'source text '+ext);
    const convert=async(label,value)=>{
      const path=label+'.'+ext,output=path+'.pdf';
      const data=zipSync({...pkg,[key]:strToU8(markup.replace(phrase,value))});
      await writeFile(file(path),data);
      await call('convert',{path,output});
      same(await bytes(path),data,'shape without rewriting '+path);
      if(value===decomposed)check((await read(path)).includes(decomposed),'literal content '+path);
      return output;
    };
    const a=await convert('원형',phrase);
    await comparePages(a,await convert('분리',decomposed),'imported '+ext);
    if(ext==='docx'){
      const single=await convert('두 서식',phrase.replace('닭값','닭'+split+'값'));
      for(const [label,word] of [['받침','다'+split+'ᆰ값'],['중성','ᄃ'+split+'ᅡᆰ값'],['부분','다'+split+'ᆰ값']]){
        await comparePages(single,await convert(label,phrase.replace('닭값',word)),'styled '+label);
      }
    }
  }
  say('Hangul visual comparison OK, including imported documents and styled run boundaries');
}

async function printChecks({call,request}){
  const sequence=Array.from({length:80},(_,i)=>'줄 번호 '+(i+1)+'  '+phrase);
  sequence[0]='첫 번째 문단';sequence[79]='행사 안내 끝';
  const output='여러 쪽.hwpx';
  const info=await call('write',{output,text:sequence.join('\n')});
  check(info.pages>=2,'long HWPX');
  for(const path of [output,'초대장.hwp','초대장.hwpx']){
    const pdf=path+'.pdf',picture=path+'.png';
    const converted=await call('convert',{path,output:pdf});
    const restored=await call('read',{path:pdf});
    same(restored.pages,converted.pages);
    check(restored.text.replace(/\s/g,'').includes(phrase.replace(/\s/g,'')),'searchable Hangul '+path);
    if(path===output){
      same(converted.pages,info.pages);
      check(restored.text.includes('행사 안내 끝'),'last page of converted HWPX');
    }
    const page=converted.pages;
    const image=await inMemory(request,path,720,page);
    same(image.readUInt32BE(20),720);
    await call('preview',{path,page,output:picture,edge:720});
    same(await readFile(file(picture)),image,'in-memory and saved page');
    await call('preview',{path,page:page+1,output:'범위 밖.png'},false);
    await absent('범위 밖.png');
    const probe=spawnSync('pdfinfo',[file(pdf)],{encoding:'utf8'});
    if(probe.status===0)check(/Page size:\s+595\.\d+ x 841\.\d+ pts/.test(probe.stdout),'A4 PDF size '+path);
  }
  const before=(await readdir(dir)).sort(),ro=launch(true);
  try{
    const inline=await inMemory(ro.request,output,720,info.pages);
    same(inline,await readFile(file(output+'.png')),'read-only preview');
    const raster=await inMemory(ro.request,output+'.png',240);
    same(raster.readUInt32BE(20),240);
  }finally{await ro.close();}
  same((await readdir(dir)).sort(),before,'inspect leaves no files');
  say('A4 HWP and HWPX, searchable multi-page PDF and inline MCP images OK');
}

// A deterministic valid RGB image exceeding the old 500k preview cut-off.
function noisyPng(width,height){
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
  function chunk(type,bytes){
    const content=Buffer.concat([Buffer.from(type),bytes]);
    return Buffer.concat([u32(bytes.length),content,u32(crc32(content))]);
  }
  const stride=1+width*3;
  const raw=Buffer.alloc(stride*height);
  let seed=438719;
  for(let i=0;i<raw.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    if(i%stride)raw[i]=seed>>>24;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}

async function rasterChecks({call,request}){
  const png=noisyPng(320,240);
  await writeFile(file('호수.png'),png);
  for(const ext of ['jpeg','heic']){
    const result=spawnSync('/usr/bin/sips',['-s','format',ext,file('호수.png'),'--out',file('사진.'+ext)],{encoding:'utf8'});
    same(result.status,0,result.stderr);
  }
  // The first picture is turned 90 degrees by its EXIF orientation field.
  // Verify pixel dimensions and the absence of both the tag and test XMP data.
  const jpg=await readFile(file('사진.jpeg')),marker='OFFICER-PRIVATE-TEST';
  const app1=data=>{
    const prefix=Buffer.from([255,225,0,0]);
    prefix.writeUInt16BE(data.length+2,2);
    return Buffer.concat([prefix,data]);
  };
  const exif=app1(Buffer.from('4578696600004d4d002a00000008000101120003000000010006000000000000','hex'));
  const xmp=app1(Buffer.from('http://ns.adobe.com/xap/1.0/\0'+marker));
  const rotated=Buffer.concat([jpg.subarray(0,2),exif,xmp,jpg.subarray(2)]);
  await writeFile(file('호수.jpg'),rotated);
  const sources=['호수.jpg','호수.png','사진.heic','사진.jpeg'],sizes=[160,80];
  const batch={sources,sizes,format:'jpg',quality:82,output:'사진 묶음.zip'};
  const result=await call('image_batch',batch);
  same(result.images,8);same(result.entries.length,8);
  const files=unzipSync(await bytes(batch.output));
  same(Object.keys(files),result.entries.map(f=>f.name));
  for(const [j,item] of result.entries.entries()){
    const i=j>>1,edge=sizes[j%2],expected=i===0?[edge*0.75,edge]:[edge,edge*0.75];
    same([item.width,item.height],expected,item.name);
    same(item.name,edge+'px/00'+(i+1)+'_'+sources[i].split('.')[0]+'.jpg');
    const image=Buffer.from(files[item.name]);
    same(image.length,item.bytes);
    check(image[0]===255&&image[1]===216&&!image.includes(marker)&&!image.includes('Exif\0\0'),'JPEG metadata');
    const output='따로'+j+'.jpg';
    const one=await call('image',{path:sources[i],fast:true,edge,quality:82,output});
    same(one.fast,true);same(image,await readFile(file(output)),item.name);
    const shown=await inMemory(request,output,edge,1);
    same([shown.readUInt32BE(16),shown.readUInt32BE(20)],expected,'PNG inspection '+j);
  }
  same(await readFile(file(sources[0])),rotated);
  const tiny=await call('image_batch',{sources:['호수.jpg'],format:'png',sizes:[1024],output:'저장.png.zip'});
  same([tiny.entries[0].width,tiny.entries[0].height],[240,320],'no upscale');
  const transformed=Object.values(unzipSync(await bytes('저장.png.zip')))[0];
  same([...transformed.slice(0,4)],[137,80,78,71]);
  check(!Buffer.from(transformed).includes(marker),'PNG metadata');
  await writeFile(file('유형 오류.jpg'),png);
  for(const bad of [{sizes:[64,64]},{sizes:[4097]},{format:'png'},{sources:['호수.jpg','유형 오류.jpg']},{sources:['호수.png','미등록.png']}]){
    await call('image_batch',{...batch,...bad,output:'사진 오류.zip'},false);
    await absent('사진 오류.zip');
  }
  await call('image',{path:'호수.png',fast:true,rotate:'90cw',edge:64,output:'오류 사진.png'},false);
  await absent('오류 사진.png');
  say('JPEG orientation, HEIC, 8 individual images identical to one ZIP, inline previews, metadata and rollback OK');
}

async function sparseWorkbookChecks(call){
  // The original archive is authoritative, even for OOXML parts Grid doesn't
  // expose. In particular one-cell drawing anchors must never become two-cell.
  const book=new Excel.Workbook();
  const tab=book.addWorksheet('확인 내역',{views:[{state:'frozen',xSplit:1,ySplit:2}]});
  book.addWorksheet('별도 기록').getCell('A1').value='원본 보관';
  const image=book.addImage({base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',extension:'png'});
  tab.addImage(image,{tl:{col:4.15,row:3.25},ext:{width:211,height:93}});
  tab.getCell('B1').value='가나다'.normalize('NFD')+' 🪽';
  tab.getCell('B4').value='기존';tab.getCell('B4').alignment={wrapText:true};
  tab.getCell('B4').font={bold:true};
  tab.getCell('D4').value='남는 내용';tab.getRow(4).height=77;
  tab.getCell('D7').value=2300;tab.getCell('D7').numFmt='#,##0';
  tab.mergeCells('A10:C10');tab.getCell('A10').value='합계';
  const orig=unzipSync(new Uint8Array(await book.xlsx.writeBuffer()));
  const key='xl/worksheets/sheet1.xml',input='사진 포함.xlsx',output='행과 셀 추가.xlsx';
  // Include a self-closing empty row and an opaque (unrelated) extension node.
  const body=xml(orig,key).replace(/<row r="4"/,'<row r="3" ht="31" customHeight="1"/><row r="4"')
    .replace('</worksheet>','<extLst><ext uri="officer-test"><o:item xmlns:o="urn:officer">검증 &amp; 유지</o:item></ext></extLst></worksheet>');
  check(body.includes('ht="31"'),'empty row fixture');
  orig[key]=strToU8(body);
  const raw=zipSync(orig);
  await writeFile(file(input),raw);
  const nfd=phrase.normalize('NFD');
  const values=[['첫째',false,''],['둘째',456,' <둘>& "셋" '],[nfd,'검토\n요청','=3+4'],[true,'004',-1.25]];
  const result=await call('sheet',{path:input,start:'A2',values,output});
  same(result.sheet,tab.name);same(result.cells,12);
  const copy=await readFile(file(output)),changed=unzipSync(copy);
  for(const key2 of Object.keys(orig))if(key2!==key)same(changed[key2],orig[key2],key2);
  same(Object.keys(changed).sort(),Object.keys(orig).sort());
  check(xml(changed,key).includes('<o:item xmlns:o="urn:officer">검증 &amp; 유지</o:item>'),'missing other XML');
  const saved=new Excel.Workbook();await saved.xlsx.load(copy);
  const s=saved.getWorksheet(tab.name);
  same(s.getRow(3).height,31);same(s.getRow(4).height,77);
  same(s.getCell('B4').alignment.wrapText,true);same(s.getCell('B4').font.bold,true);
  same(s.getCell('D7').numFmt,'#,##0');same(s.getCell('D4').text,'남는 내용');
  same(s.getCell('B1').value,tab.getCell('B1').value);same(s.getImages().length,1);
  for(const [i,row] of values.entries())for(const [j,value] of row.entries())
    same(s.getCell(i+2,j+1).value??'',value,'cell '+i+'/'+j);
  const update={path:output,values:[['한글']],output:'늘리기.xlsx',start:'AA19'};
  await call('sheet',update);
  const extended=unzipSync(await readFile(file(update.output)));
  check(/<dimension ref="A1:AA19"/.test(xml(extended,key)), 'sheet dimensions');
  same((await call('read',{path:update.output,range:'AA19'})).text,'[확인 내역]\nAA19\t한글');
  await call('sheet',{...update,start:'B10',output:'병합 중간.xlsx'},false);
  await absent('병합 중간.xlsx');
  await call('sheet',{...update,start:'A10',output:'합계.xlsx'});
  const input2='보호.xlsx';
  await writeFile(file(input2),zipSync({...orig,[key]:strToU8(body.replace('</sheetData>','</sheetData><sheetProtection sheet="1"/>'))}));
  await call('sheet',{path:input2,start:'A4',values:[[1]],output:'보호 수정.xlsx'},false);
  await absent('보호 수정.xlsx');
  // Prefixes and empty sheetData are legal. New descendants need the same namespace.
  const empty='빈 표.xlsx',encoded='사용.xlsx';
  const prefix='<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:dimension ref="A1"/><x:sheetData /></x:worksheet>';
  await writeFile(file(empty),zipSync({...orig,[key]:strToU8(prefix)}));
  await call('sheet',{path:empty,output:encoded,start:'$b$4',values:[['정산',2000],[true,'읽기']]});
  const text=xml(unzipSync(await readFile(file(encoded))),key);
  for(const tag of ['row','c','is','t','v'])check(text.includes('<x:'+tag),'worksheet prefix '+tag);
  same((await call('read',{path:encoded,range:'B4:C5'})).text,'[확인 내역]\nB4\t정산\nC4\t2000\nB5\t1\nC5\t읽기');
  const grouped={
    path:input,start:'B4',values:[['작업\n완료',21000]],
    additionalRanges:[
      {start:'B15',values:[[12,true],[false,42]]},
      {start:'P4',values:[['셀 안의 한글']]},
      {start:'A4',values:[['왼쪽']]},
      {start:'C2',values:[['먼저']]},
      {sheet:'별도 기록'.normalize('NFD'),start:'B1',values:[['기록 확인'],['=1+2']]},
      {start:'E1',values:[['처음 지정한 탭']]}
    ],output:'한 번에 넣기.xlsx'
  };
  const groupResult=await call('sheet',grouped);
  same(groupResult.cells,12);same(groupResult.ranges.length,7);
  const dest=new Excel.Workbook();await dest.xlsx.load(await readFile(file(grouped.output)));
  for(const block of [grouped,...grouped.additionalRanges]){
    const sheet=dest.getWorksheet(block.sheet?.normalize('NFC')??tab.name),cell=sheet.getCell(block.start);
    for(const [i,row] of block.values.entries())for(const [j,value] of row.entries())same(sheet.getCell(cell.row+i,cell.col+j).value,value);
  }
  same(dest.getWorksheet(tab.name).getCell('B4').alignment.wrapText,true);
  same(dest.getWorksheet('별도 기록').getCell('A1').value,'원본 보관');
  for(const [i,block] of [
    {start:'C4',values:[[1]]},{start:'A3',values:[[1,2],[3,4]]},
    {start:'XFD1',values:[[10,20]]},{start:'A1',sheet:'없는 이름',values:[[32]]},
    {start:'A1',values:[[1,2],[3]]},{start:'A1',values:[[1]]},{start:'B10',values:[[1]]}
  ].entries()){
    const output='거부'+i+'.xlsx';
    await call('sheet',{...grouped,additionalRanges:[{start:'A1',values:[[1]]},block],output},false);
    await absent(output);
  }
  same(await readFile(file(input)),raw);
  say('Sparse sheet edits, one-cell drawings, shared styles, protected/merged cells and empty namespaced sheets OK');
}

async function workbookChecks(call){
  await sparseWorkbookChecks(call);
  const fresh='여러 범위.xlsx';
  await call('sheet',{output:fresh,start:'$b$2',values:[['단가',3400]],additionalRanges:[{start:'A5',values:[['별도',false]]}]});
  const first=await call('read',{path:fresh});
  for(const piece of ['B2\t단가','C2\t3400','A5\t별도','B5\t0'])check(first.text.includes(piece),'fresh sheet: '+piece+' '+first.text);
  const source='업무 기록.xlsx',output='업무 변경.xlsx';
  const original=new Excel.Workbook(),title='2월 내역';
  const a=original.addWorksheet('업무 일지'),b=original.addWorksheet(title);
  original.views=[{activeTab:1}];
  a.getCell('A1').value='인계 내용';
  a.getCell('A2').value='먼저\n나중에';
  a.getCell('A2').alignment={wrapText:true,vertical:'top'};
  a.getRow(2).height=56;
  a.getCell('A2').font={name:'맑은 고딕',size:13,bold:true};
  a.getCell('B2').value=3;
  a.getCell('C2').value=5;
  a.getCell('D2').value={formula:'SUM(B2:C2)',result:8};
  a.getCell('B2').note='청구 비용';
  a.getCell('B4').dataValidation={type:'list',allowBlank:true,formulae:['"확정,대기"']};
  a.getCell('F1').value='메모';a.mergeCells('F1:G1');
  b.getCell('A1').value='월말 합계';
  b.getCell('A2').value='여기는 유지';
  b.getCell('B2').value=500;
  for(const [row,who,where] of [[4,'이름','장소'],[5,'서현','제주'],[6,'지호','광주'],[7,'범위 밖','부산']]){
    b.getCell('C'+row).value=who;
    b.getCell('D'+row).value=where;
  }
  b.getCell('E4').value={formula:'1+1',result:2};
  const raw=Buffer.from(await original.xlsx.writeBuffer());
  await writeFile(file(source),raw);
  const args={path:source,sheet:a.name.normalize('NFD')};
  const selection=await call('read',{...args,range:'$b$2:$d$2'});
  same(selection.text,'[업무 일지]\nB2\t3\nC2\t5\nD2\t=SUM(B2:C2)\t8');
  same(selection.sheets,[a.name,title]);
  same(selection.range,'B2:D2');same(selection.activeSheet,title);same(selection.sheet,a.name);
  same((await call('read',{path:source,range:'b2'})).text,'[2월 내역]\nB2\t500');
  const result=await call('sheet',{...args,output,start:'$A$2',values:[['다음 줄\n확인',35]]});
  same(result.sheet,a.name);same(result.start,'A2');
  const multiple={path:source,sheet:'업무 일지',start:'B2',values:[[40]],
    additionalRanges:[{start:'C2',values:[[60]]},{sheet:'2월 내역',start:'A2',values:[['정산 끝']]}],output:'두 시트.xlsx'};
  await call('sheet',multiple);
  const math=new Excel.Workbook();await math.xlsx.load(await readFile(file(multiple.output)));
  same(math.getWorksheet('업무 일지').getCell('D2').value,{formula:'SUM(B2:C2)',result:100});
  same(math.getWorksheet('2월 내역').getCell('A2').value,'정산 끝');
  const saved=new Excel.Workbook();await saved.xlsx.load(await readFile(file(output)));
  same(saved.views[0].activeTab,1);
  same(saved.getWorksheet(title).getCell('A2').value,'여기는 유지');
  same(saved.getWorksheet(title).getCell('B2').value,500);
  const page=saved.getWorksheet(a.name);
  same(page.getCell('A2').value,'다음 줄\n확인');
  same(page.getCell('A2').alignment.wrapText,true);same(page.getRow(2).height,56);
  same(page.getCell('A2').font.bold,true);same(page.getCell('A2').font.name,'맑은 고딕');
  same(page.getCell('D2').value,{formula:'SUM(B2:C2)',result:40});
  const comment=page.getCell('B2').note;
  same(typeof comment==='string'?comment:comment.texts.map(r=>r.text).join(''),'청구 비용');
  same(page.getCell('B4').dataValidation.formulae,['"확정,대기"']);
  same(page.getCell('G1').master.address,'F1');
  same(await readFile(file(source)),raw);
  const exported=await call('convert',{...args,path:output,output:'특정 시트.tsv'});
  same(exported.sheet,a.name);
  const content=await readFile(file('특정 시트.tsv'),'utf8');
  check(content.includes('인계 내용')&&content.includes('35')&&!content.includes('여기는 유지'),'export named tab');
  for(const range of ['D2:B1','A2:F4:B3','XFE1','C1048577','B0','A:B'])await call('read',{...args,range},false);
  await call('write',{output:'범위 양식.md',text:'{{이름}} 님 · {{장소}}'});
  const job={table:source,path:'범위 양식.md',sheet:title.normalize('NFD'),nameColumn:'이름',range:'C4:D6'};
  const filled=await call('fill',{...job,output:'범위.zip'});
  same(filled.documents,2);
  const letters=unzipSync(await bytes('범위.zip'));
  same(Object.keys(letters),['001_서현.md','002_지호.md']);
  same(strFromU8(letters['001_서현.md']),'서현 님 · 제주');
  same(strFromU8(letters['002_지호.md']),'지호 님 · 광주');
  for(const bad of [{range:'C4:E6'},{range:'C3:D6'},{sheet:'없음'},{table:'이전.csv'}]){
    await call('fill',{...job,...bad,output:'금지.zip'},false);
    await absent('금지.zip');
  }
  const wrong={path:source,sheet:'잘못된 시트'};
  await call('read',wrong,false);
  await call('convert',{...wrong,output:'오류.tsv'},false);
  await call('sheet',{...wrong,values:[[42]],output:'오류.xlsx'},false);
  await call('sheet',{sheet:title,values:[[42]],output:'오류.xlsx'},false);
  await absent('오류.xlsx');await absent('오류.tsv');
  say('Named sheet, scoped read, formula result, wrap, format, comment, validation, merge, prior tab and TSV OK');
}

async function documents(call){
  const read=async path=>(await call('read',{path})).text;
  if(fixtures)for(const ext of ['docx','hwpx','hwp','pptx','xlsx','pdf','md']){
    const path='편집기 입력.'+ext;
    await copyFile(join(fixtures,'office'+ext+'-first.'+ext),file(path));
    check((await read(path)).includes(phrase),'native editor '+path);
  }
  if(fixtures){
    const filename='그림 문서.docx';
    await copyFile(join(fixtures,'officedocx-placed.docx'),file(filename));
    const original=unzipSync(await bytes(filename))['word/media/editor-image-1.png'];
    check(original?.length>100,'picture fixture');
    await call('convert',{path:filename,output:'그림 문서.md'});
    const markup=await readFile(file('그림 문서.md'),'utf8');
    const encoded=markup.match(/\]\(data:image\/png;base64,([A-Za-z0-9+/=]+)\)/)?.[1];
    check(!!encoded&&!markup.includes('](image.')&&markup.includes(phrase),'self-contained Markdown');
    same(new Uint8Array(Buffer.from(encoded,'base64')),original,'original image bytes in Markdown');
    const d=unzipSync(await bytes(filename));
    const key='word/document.xml',rels='word/_rels/document.xml.rels';
    const imageBlock=xml(d,key).match(/<w:p(?:\s[^>]+)?>[\s\S]*?<\/w:p>/g)?.find(p=>p.includes('r:embed="rId2"'));
    check(!!imageBlock,'native image paragraph');
    d[key]=strToU8(xml(d,key).replace(imageBlock,imageBlock+imageBlock.replace('rId2','rId3').replace('벡터 드로잉.png','두 번째.png').replace(/wp:docPr id="\d+"/,'wp:docPr id="42"')));
    d[rels]=strToU8(xml(d,rels).replace('</Relationships>','<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/two.png"/></Relationships>'));
    const big=noisyPng(820,420);
    d['word/media/two.png']=big;
    await writeFile(file('두 그림.docx'),zipSync(d));
    await call('convert',{path:'두 그림.docx',output:'두 그림.md'});
    const md=await readFile(file('두 그림.md'),'utf8');
    const images=[...md.matchAll(/\]\(data:image\/png;base64,([A-Za-z0-9+/=]+)\)/g)].map(m=>Buffer.from(m[1],'base64'));
    same(images.length,2,'two embedded PNGs');
    same(images[0],original,'image 1');same(images[1],big,'image 2');
    check(md.indexOf(phrase)>500000,'Korean after an embedded image');
    await call('convert',{path:'두 그림.md',output:'다시 연 그림.docx'});
    const reopened=unzipSync(await bytes('다시 연 그림.docx'));
    const media=Object.entries(reopened).filter(([k,v])=>k.startsWith('word/media/')&&v.length).map(([,v])=>v);
    same(media.length,2,'image count after Markdown round trip');
    for(const image of images)check(media.some(v=>image.equals(v)),'unmodified Markdown image');
    check((await read('다시 연 그림.docx')).includes(phrase),'Markdown text after round trip');
    say('Two embedded PNGs, exact bytes',images.map(x=>x.length),'and Hangul after image round trip OK');
  }
  const legacy=new Uint8Array([0xc7,0xd1,0xb1,0xdb,0x2c,0xb1,0xdd,0xbe,0xd7,10,0x41,0x2c,0x35]);
  await writeFile(file('이전.csv'),legacy);
  same((await read('이전.csv')),'한글,금액\nA,5');
  await writeFile(file('유니코드.txt'),Buffer.from('\ufeff'+phrase,'utf16le'));
  same(await read('유니코드.txt'),phrase);
  await writeFile(file('연구.markdown'),'# 제목\n\n'+phrase);
  await call('convert',{path:'연구.markdown',output:'연구 문서.docx'});
  check((await read('연구 문서.docx')).includes(phrase),'long Markdown extension');
  const conflict=await call('convert',{path:'없는 파일.hwpx',output:'연구 문서.docx'},false);
  check(conflict.includes('이미 파일'),'filename conflict detected before conversion');
  const recipients='이름,행사\r\n김서현,"전시 & 강연"\r\n이하늘,공예 모임';
  await writeFile(file('명단.csv'),recipients);
  await call('write',{output:'폴더/메모.md',text:phrase+'\n'+phrase});
  await call('replace',{path:'폴더/메모.md',output:'메모.md',find:'닭값',replace:'맞춤법',expectedCount:3},false);
  await absent('메모.md');
  const replaced=await call('replace',{path:'폴더/메모.md',output:'메모.md',find:'닭값',replace:'맞춤법',expectedCount:2});
  same(replaced.count,2);same(await read('메모.md'),(phrase+'\n'+phrase).replaceAll('닭값','맞춤법'));
  for(const ext of ['hwp','hwpx','md']){
    const path='초대장.'+ext;
    await call('write',{output:path,text:phrase+'\n{{이름}} 님\n{{행사}}에 초대합니다.'});
    check((await read(path)).includes(phrase),'Korean write '+ext);
    if(ext!=='md'){
      const output='맞춤법.'+ext;
      await call('replace',{path,output,find:'꽃잎',replace:'꽃잎과 봄날',expectedCount:1});
      check((await read(output)).includes('꽃잎과 봄날 읽기'),'Korean edit '+ext);
      await call('convert',{path,output:'다른형식.'+(ext==='hwp'?'hwpx':'hwp')});
      check((await read('다른형식.'+(ext==='hwp'?'hwpx':'hwp'))).includes(phrase),'changed format '+ext);
    }
  }
  const variant='닭'.normalize('NFD')+'값',tail='가족'.normalize('NFD');
  for(const ext of ['md','hwp','hwpx']){
    const path='세 표기.'+ext,output='동일하게.'+ext;
    const originals=variant+' 닭값 닭값 '+tail;
    await call('write',{output:path,text:originals});
    const prior=await read(path);
    same(prior.trim().normalize('NFC'),originals.normalize('NFC'),'canonical input '+ext);
    same((await call('read',{path,query:'다'})).matchingLines,0,'partial match '+ext);
    await call('replace',{path,output,find:'닭값'.normalize('NFD'),replace:'시세',expectedCount:3});
    same((await read(output)).trim(),'시세 시세 시세 '+prior.trim().split(' ').at(-1),'untouched suffix '+ext);
    same(await read(path),prior,'preserve original '+ext);
  }
  for(const ext of ['hwp','hwpx']){
    const path='한글 표기 양식.'+ext,output='한글 표기 '+ext+'.zip';
    const spelling='{{이름}}';
    await call('write',{output:path,text:spelling+' · '+spelling.normalize('NFD')+' · {{이름}}'});
    const edit='혼합 치환.'+ext;
    await call('replace',{path,find:spelling,replace:spelling+' 님',output:edit,expectedCount:3});
    same((await read(edit)).trim(),'{{이름}} 님 · {{이름}} 님 · {{이름}} 님','single pass '+ext);
    const filled=await call('fill',{path,table:'명단.csv',output,nameColumn:'이름'});
    same(filled.documents,2);same(filled.replacements,6);
    const zip=unzipSync(await bytes(output));
    for(const [i,name] of ['김서현','이하늘'].entries()){
      const target='혼합-'+name+'.'+ext;
      await writeFile(file(target),zip['00'+(i+1)+'_'+name+'.'+ext]);
      same((await read(target)).trim(),[name,name,name].join(' · '),'merged spellings '+ext);
    }
  }
  const protectedParts=unzipSync(await bytes('초대장.hwpx'));
  protectedParts['META-INF/signatures.xml']=strToU8('<signature/>');
  await writeFile(file('보호.hwpx'),zipSync(protectedParts));
  await call('replace',{path:'보호.hwpx',output:'금지.hwpx',find:'꽃잎',replace:'꽃'},false);
  await absent('금지.hwpx');
  await call('write',{output:'누락.md',text:'{{이름}} {{없는 열}}'});
  await call('fill',{path:'누락.md',table:'명단.csv',output:'누락.zip'},false);
  await absent('누락.zip');
  await call('document',{title:'겨울 문서',body:phrase+'\n{{이름}} 님, {{행사}}에 초대합니다.',output:'초대장.docx'});
  const doc=unzipSync(await bytes('초대장.docx'));
  const key='word/document.xml';
  const markup=xml(doc,key);
  const mixed=markup.replace('닭값','다</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>ᆰ값');
  await writeFile(file('나눈 글자.docx'),zipSync({...doc,[key]:strToU8(mixed)}));
  await call('replace',{path:'나눈 글자.docx',find:'닭값',replace:'시세',expectedCount:1,output:'나눈 글자 교정.docx'});
  check((await read('나눈 글자 교정.docx')).includes('한글 시세 꽃잎 읽기'),'Hangul syllable spanning styled runs');
  const corrected=unzipSync(await bytes('나눈 글자 교정.docx'));
  check(xml(corrected,key).includes('<w:b/>'),'run style preserved');
  check(markup.includes(phrase),'phrase written to docx');
  doc[key]=strToU8(markup.replace('닭값 꽃잎','닭값</w:t></w:r><w:r><w:t xml:space="preserve"> 꽃잎').replace('{{이름}}','{{이</w:t></w:r><w:r><w:t>름}}'));
  await writeFile(file('두서식.docx'),zipSync(doc));
  const change=await call('replace',{path:'두서식.docx',output:'교정.docx',find:'닭값 꽃잎',replace:' 봄 & 가을 <새> ',expectedCount:1});
  same(change.count,1);
  check((await read('교정.docx')).includes(' 봄 & 가을 <새> '),'joined runs with spaces & XML entities');
  const rewritten=unzipSync(await bytes('교정.docx'));
  for(const [name,chunk] of Object.entries(doc))if(name!==key)same(rewritten[name],chunk,name);
  for(const bad of ['vbaProject.bin','../unexpected','_xmlsignatures/sign.xml']){
    await writeFile(file('나쁜파일.docx'),zipSync({...doc,[bad]:strToU8('no')}));
    await call('read',{path:'나쁜파일.docx'},false);
  }
  await writeFile(file('나쁜파일.docx'),zipSync({...doc,[key]:strToU8('<!DOCTYPE a><a/>')}));
  await call('read',{path:'나쁜파일.docx'},false);
  await call('convert',{path:'초대장.docx',output:'문서.pdf'});
  check((await read('문서.pdf')).includes(phrase),'word pdf');
  await call('slides',{text:'# 겨울 전시\n- '+phrase+'\n- {{이름}} 님\n# 둘째 날\n- {{행사}}',output:'초대장.pptx'});
  check(xml(unzipSync(await bytes('초대장.pptx')),'ppt/slides/slide1.xml').includes('lang="ko-KR"'),'Korean slide proofing language');
  await call('replace',{path:'초대장.pptx',find:'둘째 날',replace:'마지막 날',expectedCount:1,output:'교정.pptx'});
  const slides=await call('read',{path:'교정.pptx'});
  same(slides.slides,2);check(!slides.text.includes('‹#›'),'slide number fields');check(slides.text.includes(phrase)&&slides.text.includes('마지막 날'),'slides text');
  await call('convert',{path:'교정.pptx',output:'발표.pdf'});
  await call('pdf_pages',{sources:[{path:'발표.pdf',pages:[2,1]},{path:'문서.pdf'}],output:'합본.pdf'});
  const combined=await call('read',{path:'합본.pdf'});
  same(combined.pages,3);
  for(const [i,text] of ['마지막 날','겨울 전시','겨울 문서'].entries())
    check((await call('read',{path:'합본.pdf',page:i+1})).text.includes(text),'PDF order '+i);
  await call('pdf_pages',{sources:[{path:'발표.pdf',pages:[32]}],output:'없는쪽.pdf'},false);
  await absent('없는쪽.pdf');
  await call('preview',{path:'합본.pdf',output:'검토.png',page:3,edge:840});
  const preview=await readFile(file('검토.png'));
  same(preview.toString('ascii',1,4),'PNG');same(Math.max(preview.readUInt32BE(16),preview.readUInt32BE(20)),840);
  if(fixtures){
    await call('pdf_pages',{sources:[{path:'편집기 입력.pdf',pages:[1]}],output:'주석.pdf'});
    check((await read('주석.pdf')).includes(phrase),'PDF annotation preservation');
  }
  say('Korean imports, replace, DOCX split runs, HWP + HWPX round trip, presentation, Korean PDF pages and preview OK');
  await call('convert',{path:'이전.csv',output:'한글.xlsx'});
  check((await read('한글.xlsx')).includes('금액'),'CP949 to sheet');
  await workbookChecks(call);
  await call('sheet',{output:'초기.xlsx',values:[['한글','금액','메모'],['한글\n다음 줄',21000,'=1+1']]});
  await call('sheet',{path:'초기.xlsx',output:'수정.xlsx',start:'B2',values:[[32000]]});
  const table=await read('수정.xlsx');
  for(const key of ['한글\n다음 줄','32000','=1+1'])check(table.includes(key),'cell '+key+' / '+table);
  const book=unzipSync(await bytes('수정.xlsx'));
  check(!/<(?:\w+:)?f(?:\s|>)/.test(xml(book,'xl/worksheets/sheet1.xml')),'literal formula');
  await call('convert',{path:'수정.xlsx',output:'다시.tsv'});
  check((await read('다시.tsv')).includes('32000'),'TSV');
  await call('report',{title:'지점별 매출',data:'지점,금액\n서울,12000\n강릉,7000\n서울,23000',output:'집계.xlsx'});
  const report=await read('집계.xlsx');
  for(const key of ['서울','35000','42000','금액 합계','총합계'])check(report.includes(key),'pivot total '+key);
  check((await namesOf('집계.xlsx')).some(f=>/charts\/chart\d+\.xml$/.test(f)),'chart');
  await call('report',{title:'금지',data:'지점,금액\n서울,=1+1',output:'금지.xlsx'},false);
  await absent('금지.xlsx');
  await call('sheet',{output:'명단.xlsx',values:[['이름','행사'],['김서현','전시 & 강연'],['이하늘','공예 모임']]});
  for(const [i,ext] of ['md','hwp','hwpx','docx','pptx'].entries()){
    const output='발송-'+ext+'.zip';
    const result=await call('fill',{path:(ext==='docx'?'두서식':'초대장')+'.'+ext,table:i%2?'명단.csv':'명단.xlsx',output,nameColumn:'이름'});
    same(result.documents,2);same(result.replacements,4);
    const filled=unzipSync(await bytes(output));
    for(const [i,name] of ['김서현','이하늘'].entries()){
      const filename='00'+(i+1)+'_'+name+'.'+ext;
      await writeFile(file(filename),filled[filename]);
      const s=await read(filename);
      check(s.includes(name)&&s.includes(i?'공예 모임':'전시 & 강연')&&!s.includes('{{'),'recipient '+filename+' '+s.slice(0,100));
    }
    const args={path:(ext==='docx'?'두서식':'초대장')+'.'+ext,table:'명단.xlsx'};
    const archive='개별-'+ext+'.zip',book='합본-'+ext+'.pdf';
    await call('fill',{...args,output:archive,format:'pdf',nameColumn:'이름'});
    const pdfs=unzipSync(await bytes(archive));
    same(Object.keys(pdfs).length,2);
    const printed=await call('fill',{...args,output:book});
    same(printed.documents,2);same(printed.replacements,4);
    const per=ext==='pptx'?2:1;
    same((await call('read',{path:book})).pages,per*2);
    for(const [i,name] of ['김서현','이하늘'].entries()){
      const fileName='00'+(i+1)+'_'+name+'.pdf';
      await writeFile(file(ext+fileName),pdfs[fileName]);
      let joined='';
      for(let j=0;j<per;j++)joined+=(await call('read',{path:book,page:i*per+j+1})).text;
      for(const text of [await read(ext+fileName),joined]){
        const tight=text.normalize('NFC').replace(/\s/g,'');
        check(tight.includes(name)&&tight.includes(i?'공예모임':'전시&강연')&&!tight.includes(i?'김서현':'이하늘')&&!text.includes('{{'),'print recipient '+ext+' '+name+' '+tight.slice(0,145));
      }
    }
  }
  for(const bad of [{format:'source'},{nameColumn:'이름'}]){
    await call('fill',{path:'초대장.hwpx',table:'명단.csv',output:'인쇄 오류.pdf',...bad},false);
    await absent('인쇄 오류.pdf');
  }
  const jpg=await call('image',{path:'검토.png',output:'결과.jpg',rotate:'90cw',edge:260});
  same(jpg.width,260);check(jpg.height<260&&jpg.bytes>300,'image dimensions');
  const sample=await call('image',{path:'검토.png',output:'그림.png',edge:80});
  for(const ext of ['psd','pcraft','ora']){
    const output='편집 원본.'+ext;
    const project=await call('image',{path:'그림.png',output});
    check(project.warning?.includes('메타데이터'),'layered file warning');
    const back=await call('image',{path:output,output:ext+' 다시 열기.png'});
    same([back.width,back.height],[sample.width,sample.height],ext+' size');
    const raw=await readFile(file(ext+' 다시 열기.png'));
    same([raw.readUInt32BE(16),raw.readUInt32BE(20)],[sample.width,sample.height],ext+' PNG');
  }
  say('Korean worksheet, formula literals, pivot values + chart, 10/10 source, 10/10 individual PDFs, 5/5 joined print documents and image rotate/scale OK');
}

// Check triangle coordinates and volume independently of the CAD kernels.
function verifyMesh(stl,config){
  const {length:l,width:w,height:h,diameter:d}=config;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  const count=stl.readUInt32LE(80);
  same(stl.length,84+50*count,'binary STL');
  let signed=0;
  for(let i=0;i<count;i++){
    const p=Array.from({length:9},(_,j)=>{
      const v=stl.readFloatLE(96+50*i+4*j);
      min[j%3]=Math.min(min[j%3],v);max[j%3]=Math.max(max[j%3],v);
      return v;
    });
    const [a,b,c,d,e,f,g,h,k]=p;
    signed+=(a*(e*k-f*h)-b*(d*k-f*g)+c*(d*h-e*g))/6;
  }
  const dims=max.map((value,i)=>value-min[i]);
  check([l,w,h].every((n,i)=>Math.abs(n-dims[i])<.001),'STL dimensions '+dims);
  const volume=(l*w-Math.PI*d*d)*h;
  check(Math.abs(Math.abs(signed)-volume)<volume*.0002,'four holes '+signed+' / '+volume);
  say('STL triangles',count,'extents mm',dims,'volume mm3',Math.abs(signed).toFixed(3),'expected',volume.toFixed(3));
}
async function graphics(call){
  const config={length:82.5,width:57,height:4.5,diameter:4,inset:10};
  await call('plate',{...config,inset:1.5,output:'충돌.stl'},false);await absent('충돌.stl');
  await call('plate',{...config,bodyName:'비고',output:'제외.dxf'},false);await absent('제외.dxf');
  for(const ext of ['dwg','dxf','svg','png','pdf','step','stl','3mf','sc','obj']){
    const output='판.'+ext;
    const info=await call('plate',{...config,output,...(ext==='sc'?{bodyName:'한글 장착판'.normalize('NFD')}:{})});
    same(info.steps,['dwg','dxf','svg','png','pdf'].includes(ext)?8:6);
    check(info.bytes>128,output);
  }
  check(/^AC10\d\d/.test((await readFile(file('판.dwg'))).toString('ascii',0,6)),'binary DWG');
  await call('convert',{path:'판.dwg',output:'도면 복원.dxf'});
  const roundTrip=await readFile(file('도면 복원.dxf'),'utf8');
  same((roundTrip.match(/\bCIRCLE\b/g)||[]).length,4,'DWG circle count');
  if(fixtures){
    await copyFile(join(fixtures,'cad-1.dxf'),file('한글 도면.dxf'));
    await call('convert',{path:'한글 도면.dxf',output:'한글 도면.dwg'});
    await call('convert',{path:'한글 도면.dwg',output:'한글 복원.dxf'});
    const restored=await readFile(file('한글 복원.dxf'),'utf8');
    check(restored.includes('한글 장착판'),'Hangul DWG');
    same((restored.match(/\bCIRCLE\b/g)||[]).length,5,'DWG geometry');
  }
  const dxf=(await readFile(file('판.dxf'),'utf8')).split(/\r?\n/).map(s=>s.trim());
  let entity;
  const holes=[];
  for(let i=0;i<dxf.length-1;i+=2){
    const key=dxf[i],value=dxf[i+1];
    if(key==='0'){
      if(value==='CIRCLE'){entity={};holes.push(entity);}else entity=null;
    }else if(entity&&['10','20','40'].includes(key))entity[key]=Number(value);
  }
  same(holes.map(p=>[p[10],p[20],p[40]]).sort(),[[10,10,2],[10,47,2],[72.5,10,2],[72.5,47,2]].sort(),'DXF four hole coordinates');
  await call('convert',{path:'판.dxf',output:'도면.png'});
  same(await bytes('도면.png'),await bytes('판.png'),'rendering after DXF reload');
  check((await readFile(file('판.step'),'utf8')).startsWith('ISO-10303-21;'),'STEP');
  check((await namesOf('판.3mf')).includes('3D/3dmodel.model'),'3MF');
  check((await namesOf('판.sc')).includes('document.json'),'editable model');
  verifyMesh(await readFile(file('판.stl')),config);
  const ticket={title:'한글 겨울 전시',note:'12월 20일 · 한강 전시장'};
  for(const ext of ['vectorcraft','png','svg','pdf','eps','dxf']){
    const made=await call('pass',{...ticket,output:'입장권.'+ext});same(made.steps,18);
  }
  const png=await readFile(file('입장권.png'));
  same([png.readUInt32BE(16),png.readUInt32BE(20)],[960,360]);
  await call('convert',{path:'입장권.vectorcraft',output:'재개.png'});
  same(await bytes('입장권.png'),await bytes('재개.png'),'ticket re-open');
  check((await readFile(file('입장권.svg'),'utf8')).includes('svg'),'SVG');
  same((await call('read',{path:'입장권.pdf'})).pages,1);
  say('Plate DXF/PNG/STEP/3MF/SC, editable pass, SVG/PDF/PNG/EPS/DXF OK');
}

async function jsonlTiming(){
  // A fresh CLI process on every trial. Both individual and grouped tools
  // receive the same three inputs and write to previously unused destinations.
  const timings={single:[],stream:[],fast:[],batch:[]};
  const jobs=['서울 공예전','겨울 사진전','마을 회화전'].map((title,i)=>({
    type:'function_call',call_id:String(i),name:'officer_pass',
    arguments:{title,note:'12월 '+(23+i)+'일   오후 2시   ·   시민 전시장',serial:'0'+(i+1)}
  }));
  const table='행사 벤치.tsv';
  await writeFile(file(table),'제목\t일정\n'+jobs.map(j=>[j.arguments.title,j.arguments.note].join('\t')).join('\n'));
  function series(mode,i){
    const batch=mode==='batch';
    const plan=batch?[{type:'function_call',call_id:'all',name:'officer_pass_batch',
      arguments:{table,titleColumn:'제목',noteColumn:'일정',output:'batch'+i+'.zip'}}]:
      jobs.map((job,j)=>({...job,arguments:{...job.arguments,fast:mode==='fast',output:mode+i+'-'+j+'.png'}}));
    const calls=plan.map(job=>JSON.stringify({...job,arguments:JSON.stringify(job.arguments)}));
    const start=performance.now();
    const results=mode==='single'||batch?
      calls.map(c=>JSON.parse(run(['run','--root',dir,'-'],c))):
      run(['run','--jsonl','--root',dir],calls.join('\n')).trim().split('\n').map(s=>JSON.parse(s));
    const ms=Math.round(performance.now()-start);
    same(results.map(r=>[r.call_id,r.ok]),plan.map(j=>[j.call_id,true]));
    if(i>=0)timings[mode].push(ms);
  }
  // Warm filesystem caches once. Never reuse a CLI process between trials.
  series('stream',-1);series('batch',-1);
  for(let i=0;i<3;i++){
    for(const mode of i%2?Object.keys(timings).reverse():Object.keys(timings))series(mode,i);
    const batch=Object.values(unzipSync(await bytes('batch'+i+'.zip')));
    same(batch.length,jobs.length);
    for(const j of jobs.keys()){
      same(await bytes('single'+i+'-'+j+'.png'),await bytes('stream'+i+'-'+j+'.png'),'tool calling PNG '+i+'/'+j);
      same(await bytes('fast'+i+'-'+j+'.png'),batch[j],'roster PNG '+i+'/'+j);
    }
  }
  const median=a=>[...a].sort((x,y)=>x-y)[1];
  const medians=Object.fromEntries(Object.entries(timings).map(([key,times])=>[key+'Ms',median(times)]));
  say('JSONL benchmark',JSON.stringify({...timings,...medians,identical:9,fastIdentical:9}));
}

async function sheetTiming(call){
  const excel=new Excel.Workbook(),path='한글 지점별 집계.xlsx';
  const names=['서울 지점','광주 지점','대전 지점'];
  for(const name of names){
    const sheet=excel.addWorksheet(name,{views:[{state:'frozen',ySplit:1}]});
    sheet.addRow(['구분','담당','수량','정산액','비고']);
    for(let i=1;i<=200;i++){
      sheet.addRow(['안내 '+i,name,i,11000+i,'대기']);
      sheet.getCell('D'+(i+1)).numFmt='#,##0';
    }
  }
  const source=await excel.xlsx.writeBuffer();
  await writeFile(file(path),source);
  const ranges=Array.from({length:12},(_,i)=>({sheet:names[i%3],start:'D'+(i*13+2),values:[[42000+i,'확인\n'+phrase.normalize(i%2?'NFC':'NFD')]]}));
  const args={path,...ranges[0],additionalRanges:ranges.slice(1)};
  const times={single:[],batch:[],sheets:3,ranges:ranges.length,cells:ranges.length*2,trials:3};
  await call('sheet',{...args,output:'엑셀 준비.xlsx'});
  for(let i=0;i<times.trials;i++){
    let previous=path;
    const output='지점 일괄'+i+'.xlsx';
    const one=async()=>{
      const start=performance.now();
      for(const [k,range] of ranges.entries()){
        const name='지점'+i+'-'+k+'.xlsx';
        await call('sheet',{...range,path:previous,output:name});
        previous=name;
      }
      times.single.push(Math.round(performance.now()-start));
    };
    const many=async()=>{
      const start=performance.now();
      const result=await call('sheet',{...args,output});
      times.batch.push(Math.round(performance.now()-start));
      same(result.cells,times.cells);
    };
    for(const job of i%2?[many,one]:[one,many])await job();
    const single=unzipSync(await bytes(previous)),batch=unzipSync(await bytes(output));
    same(Object.keys(single).sort(),Object.keys(batch).sort());
    for(const key of Object.keys(single))same(batch[key],single[key],key);
    const book=new Excel.Workbook();await book.xlsx.load(await bytes(output));
    for(const block of ranges){
      const cell=book.getWorksheet(block.sheet).getCell(block.start);
      same(cell.value,block.values[0][0]);same(cell.numFmt,'#,##0');
      same(cell.worksheet.getCell(cell.row,cell.col+1).value,block.values[0][1]);
    }
  }
  same(await readFile(file(path)),source);
  say('MCP XLSX benchmark',JSON.stringify(times));
}

async function timing(call){
  const names=Array.from({length:20},(_,i)=>'참가자 '+(i+1));
  const original='겨울 사진전\n{{이름}} 님, 환영합니다.';
  const data='이름\n'+names.join('\n');
  await call('write',{output:'행사.hwpx',text:original});
  await writeFile(file('행사.csv'),data);
  const individual=[],bulk=[];
  const ms=async fn=>{const start=performance.now();await fn();return Math.round(performance.now()-start);};
  const read=async path=>(await call('read',{path})).text;
  await call('fill',{path:'행사.hwpx',table:'행사.csv',output:'준비.zip'});
  await call('replace',{path:'행사.hwpx',find:'{{이름}}',replace:'시작',output:'준비.hwpx'});
  for(let i=0;i<3;i++){
    const one=async()=>individual.push(await ms(async()=>{
      for(const [k,name] of names.entries())
        await call('replace',{path:'행사.hwpx',output:'수동'+i+'-'+k+'.hwpx',find:'{{이름}}',replace:name,expectedCount:1});
    }));
    const many=async()=>bulk.push(await ms(()=>call('fill',{path:'행사.hwpx',table:'행사.csv',output:'단체'+i+'.zip'})));
    for(const job of i%2?[many,one]:[one,many])await job();
    const parts=Object.values(unzipSync(await bytes('단체'+i+'.zip')));
    same(parts.length,names.length,'all recipients in archive');
    for(const [k,part] of parts.entries()){
      const path='비교'+i+'-'+k+'.hwpx';
      await writeFile(file(path),part);
      const actual=await read(path);
      same(actual,await read('수동'+i+'-'+k+'.hwpx'));
      check(actual.includes(names[k]),'recipient in archive');
    }
  }
  say('MCP HWPX recipients',names.length,'individual calls (ms)',individual,'one fill (ms)',bulk);
}

async function printTiming({call,request}){
  const names=Array.from({length:10},(_,i)=>'참가자 '+String(i+1).padStart(2,'0'));
  const path='인쇄 초대장.hwpx',table='인쇄 명단.csv';
  await call('write',{output:path,text:'한글 사진전\n{{이름}} 님, 환영합니다.\n닭값과 꽃잎 · 서울'});
  await writeFile(file(table),'이름\n'+names.join('\n'));
  const one=[],bulk=[];
  const timed=async(times,fn)=>{
    const start=performance.now();
    await fn();
    times.push(Math.round(performance.now()-start));
  };
  await call('convert',{path,output:'인쇄 준비.pdf'});
  await call('fill',{path,table,output:'합본 준비.pdf'});
  for(let i=0;i<3;i++){
    const book='수동 인쇄 '+i+'.pdf',direct='직접 인쇄 '+i+'.pdf';
    const steps=()=>timed(one,async()=>{
      const sources=[];
      for(const [k,name] of names.entries()){
        const file='임시 '+i+'-'+k;
        await call('replace',{path,output:file+'.hwpx',find:'{{이름}}',replace:name,expectedCount:1});
        await call('convert',{path:file+'.hwpx',output:file+'.pdf'});
        sources.push({path:file+'.pdf'});
      }
      await call('pdf_pages',{sources,output:book});
    });
    const batch=()=>timed(bulk,()=>call('fill',{path,table,output:direct}));
    for(const run of i%2?[steps,batch]:[batch,steps])await run();
    const a=await call('read',{path:book}),b=await call('read',{path:direct});
    same(a.pages,names.length);same(b.pages,names.length);same(a.text,b.text,'matching printed text');
    for(let j=1;j<=names.length;j++){
      const actual=(await call('read',{path:direct,page:j})).text.replace(/\s+/g,'');
      check(actual.includes(names[j-1].replace(' ',''))&&actual.includes('닭값과꽃잎'),'printed name '+j);
      same(await inMemory(request,book,900,j),await inMemory(request,direct,900,j),'page pixels '+j);
    }
  }
  say('MCP HWPX print',names.length,'individual + join (ms)',one,'one fill (ms)',bulk,'30 text and PNG comparisons OK');
}

// Optional two-second MP4 fixture with picture and sound. Inspect actual
// post-export video/audio tracks in addition to the values returned by MCP.
async function clips(call,source) {
  const path='한글 원본.mp4';
  await copyFile(source,file(path));
  const parts=[{path,start:1.1,end:1.7},{path,start:.1,end:.7}];
  for(const [output,mute,video,audio] of [['이어붙임.mp4',false,true,true],['무음.mov',true,true,false],['오디오.m4a',false,false,true]]){
    const info=await call('media',{sources:parts,output,mute});
    same(info.audio,audio);same(info.video,video);
    check(Math.abs(info.seconds-1.2)<.06,'media duration');
    const probe=spawnSync('ffprobe',['-v','error','-show_entries','stream=codec_type,duration','-of','json',file(output)],{encoding:'utf8'});
    if(probe.status===0){
      const {streams}=JSON.parse(probe.stdout);
      same(streams.some(s=>s.codec_type==='video'),video);
      same(streams.some(s=>s.codec_type==='audio'),audio);
      for(const stream of streams)check(Math.abs(Number(stream.duration)-1.2)<.08,output+' track length');
    }else if(probe.error?.code!=='ENOENT')throw Error(probe.stderr);
  }
  await call('preview',{path:'이어붙임.mp4',seconds:.8,edge:256,output:'프레임.png'});
  const png=await readFile(file('프레임.png'));
  same(png.toString('ascii',1,4),'PNG');
  check(png.readUInt32BE(16)<=256&&png.readUInt32BE(20)<=256,'frame dimensions');
  await call('media',{sources:[{path,start:.5,end:.1}],output:'역순.mov'},false);
  await call('media',{sources:parts,output:'무음.m4a',mute:true},false);
  await writeFile(file('재생목록.mp4'),'#EXTM3U\n#EXTINF:1\nignore');
  await call('media',{sources:[{path:'재생목록.mp4'}],output:'거절.mov'},false);
  for(const output of ['역순.mov','무음.m4a','거절.mov'])await absent(output);
  same(await readFile(file(path)),await readFile(source));
  say('Clip cuts, concatenation, mute, extraction, frame preview and rejection cases OK');
}
const original=pids();
try{
  await mkdir(dir);
  if(!arg('--binary')) {
    const result=spawnSync(process.execPath,['scripts/macos/build-cli.mjs','--development','--out',binary],{stdio:'inherit'});
    assert.equal(result.status,0);
  }
  const mode=process.argv.includes('--brief-only')?'brief':process.argv.includes('--sheet-only')?'sheet':process.argv.includes('--marks-only')?'marks':process.argv.includes('--tickets-only')?'tickets':process.argv.includes('--jsonl-only')?'jsonl':process.argv.includes('--shape-only')?'shape':process.argv.includes('--bench-only')?'timing':process.argv.includes('--photos-only')?'photos':core?'core':'full';
  const catalog=['brief','jsonl','shape','timing','tickets','marks','sheet'].includes(mode)?undefined:await ioChecks(),server=launch();
  try{
    if(['brief','shape','tickets','marks','sheet'].includes(mode)){
      await server.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'shape-check',version:'1'}});
      server.send(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}));
      await ({brief:api=>checkBrief({server:api,check,same,absent,file,inMemory}),shape:shapingChecks,tickets:ticketChecks,marks:markChecks,sheet:api=>workbookChecks(api.call)})[mode](server);
    }
    if(catalog){
      await protocol(server,catalog);
      await rasterChecks(server);
      if(mode!=='photos'){
        await documents(server.call);
        await checkBrief({server,check,same,absent,file,inMemory});
        await shapingChecks(server);
        await markChecks(server);
        await ticketChecks(server);
        await printChecks(server);
        if(media)await clips(server.call,media);
        if(!core)await graphics(server.call);
      }
    }
    if(bench||mode==='jsonl')await jsonlTiming();
    if(bench||mode==='timing'){await sheetTiming(server.call);await timing(server.call);await printTiming(server);}
  }finally{await server.close();}
  same(pids(),original,'the Folio editor process list changed during the CLI test');
  say('Folio CLI OK',checks,'assertions',fixtures&&['full','core'].includes(mode)?'including editor outputs':'',mode);
}finally{
  await rm(work,{recursive:true,force:true});
}


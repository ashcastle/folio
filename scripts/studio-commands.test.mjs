import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {inspections} from './studio-inspections.mjs';

const commands=new Function('window',readFileSync('public/studio/commands.js','utf8')+'\nreturn officerCommands;')({});
function frame(id,keys,newDesign,output={}){
  const marks=[],calls=[],replies=[];
  const engine={
    officerNewDesign:newDesign,
    officerCall(op,key){
      if(op==='commands')return keys.map(id=>({id}));
      if(op==='menus')return [];
      if(op==='run'){calls.push(key);return output;}
      throw Error(op);
    }
  };
  const api=commands({id,engine,mark:v=>marks.push(v),focus(){},send:(_,reply)=>replies.push(reply)});
  async function send(op,steps){
    await api.respond({seq:1,op,steps});
    return replies.at(-1);
  }
  const run=(...steps)=>send('execute',steps.map(id=>({id,params:{}})));
  return {run,send,marks,calls};
}

it.each(Object.entries(inspections))('%s 조회는 저장 요청이나 수정 표시를 만들지 않는다',async(id,keys)=>{
  const {run,marks,calls}=frame(id,[...keys,'layer.add']);
  for(const key of keys){
    expect((await run(key)).error,key).toBeUndefined();
    expect(marks,key).toEqual([]);
  }
  expect(calls).toEqual(keys);
  await run('layer.add',keys[0]);
  expect(marks).toEqual([true]);
});

it('새 3D 설계는 이전 탭을 교체하는 명령을 호출하지 않는다',async()=>{
  const names=[];
  const {send,calls}=frame('solid',['file.new'],name=>{names.push(name);return {name};});
  const reply=await send('execute',[{id:'file.new',params:{name:'손잡이'}}]);
  expect(reply.value).toEqual({done:1,result:{name:'손잡이'}});
  expect(names).toEqual(['손잡이']);
  expect(calls).toEqual([]);
  const oldPack=frame('solid',['file.new']);
  expect((await oldPack.run('file.new')).error).toBeTruthy();
  expect(oldPack.calls).toEqual([]);
});

it.each([['sound','session.open'],['solid','doc.open'],['design','book.open'],['texture','file.new']])(
  '%s 파일을 받는 %s 명령은 경로를 쓰는 명령창으로 열지 않는다',async(id,key)=>{
    const {send,run,calls}=frame(id,[key]);
    expect((await send('catalog')).value[0].restricted).toBeTruthy();
    expect((await run(key)).error).toBeTruthy();
    expect(calls).toEqual([]);
  },
);


it('사진 일괄 선택은 열려 있는 목록에서만 쓰고, 장치나 동기화 경로 명령을 열지 않는다',async()=>{
  const {run,calls,marks}=frame('light',['library.selectAll','library.devices','library.sync','library.select']);
  expect((await run('library.selectAll')).error).toBeUndefined();
  for(const id of ['library.devices','library.sync','library.select'])expect((await run(id)).error).toBeTruthy();
  expect(calls).toEqual(['library.selectAll']);
  expect(marks).toEqual([]);
  expect((await frame('photo',['library.selectAll']).run('library.selectAll')).error).toBeTruthy();
});
it.each(['develop.sync','develop.matchExposure'])('%s 실제 보정 수가 0장이면 수정 표시를 붙이지 않는다',async key=>{
  for(const changed of [0,1]){
    const {run,marks}=frame('light',[key],undefined,{changed});
    expect((await run(key)).error).toBeUndefined();
    expect(marks).toEqual(changed?[true]:[]);
  }
});

it('파일명 검색은 허용된 검색 연산자를 안내하고 주소와 경로는 전송하지 않는다',async()=>{
  const {send,calls,marks}=frame('light',['catalog.query']);
  const search=text=>send('execute',[{id:'catalog.query',params:{filter:{text}}}]);
  expect((await search('부산 file:바다')).error).toMatch(/파일명.*name:/);
  for(const text of ['file:///private/blocked.jpg','https://example.invalid/blocked.jpg']){
    expect((await search(text)).error).toBeTruthy();
  }
  expect(calls).toEqual([]);
  expect((await search('부산 name:바다')).error).toBeUndefined();
  expect(calls).toEqual(['catalog.query']);
  expect(marks).toEqual([]);
});

it.each([
  ['word','shape.connect',{start:{path:[2],off:1},end:{path:[5],off:2}}],
  ['deck','shape.closePath',{id:7,path:0,index:2}],
  ['word','caret.set',{pos:{story:'body',path:[1,2,0,1],off:0}}],
  ['word','select.range',{anchor:{path:[0],off:0},focus:{path:[0],off:4}}],
  ['word','document.paragraph',{path:[2]}],
  ['word','equation.edit',{pos:{path:[[2,0],[1,3]],off:1}}],
  ['word','equation.move',{dir:'next'}],
  ['deck','shape.addPoint',{path:0,segment:1}],
  ['deck','format.direction',{dir:'rotate90'}],
  ['deck','arrange.distribute',{dir:'vertical'}],
  ['deck','animation.add',{path:[[12,-7],[22,10]]}],
  ['film','masks.add',{path:[[3,3],[14,4],[2,10]]}],
  ['effect','prop.addKey',{layer:1,path:'transform/opacity',time:1,value:100}],
  ['effect','keys.select',{keys:[{layer:1,path:'transform/position',time:2}]}],
  ['effect','prop.get',{layer:1,path:'text/sourceText'}],
  ['design','text.move',{dir:'storyEnd'}],
  ['vector','symbol.instance.selectPart',{path:[0,1]}],
  ['vector','text.createInPath',{path:2,text:'곡선 위의 글자'}],
])('%s의 %s 명령은 문서 안의 위치 또는 방향을 사용할 수 있다',async(id,key,params)=>{
  const {send,calls}=frame(id,[key]);
  expect((await send('execute',[{id:key,params}])).error).toBeUndefined();
  expect(calls).toEqual([key]);
});

it.each([
  ['word','caret.set',{pos:{path:'임시/문서',off:0}}],
  ['word','select.range',{anchor:{path:[0,'a']}}],
  ['word','shape.connect',{start:{path:'임시/문서'}}],
  ['deck','shape.closePath',{path:'a.txt'}],
  ['word','document.paragraph',{path:[-1]}],
  ['word','document.paragraph',{path:[0],file:'memo'}],
  ['word','document.paragraph',{path:[0],extra:{path:[1]}}],
  ['word','equation.edit',{pos:{path:[[1,2,3]]}}],
  ['deck','shape.addPoint',{path:1.5}],
  ['deck','animation.add',{path:[[1,2],['a',3]]}],
  ['deck','format.direction',{dir:'폴더'}],
  ['design','text.move',{dir:'right',path:[0]}],
  ['film','masks.add',{path:'영상 파일'}],
  ['effect','layer.newText',{path:'text/sourceText'}],
  ['effect','prop.addKey',{path:'transform/../../임시'}],
  ['effect','prop.set',{path:'transform/opacity/txt'}],
  ['effect','prop.set',{path:'transform/opacity',file:'메모'}],
  ['effect','prop.get',{path:['transform/scale']}],
  ['effect','prop.get',{nested:{path:'text/sourceText'}}],
  ['effect','keys.select',{path:'transform/opacity'}],
  ['effect','keys.select',{keys:[{path:'file:///tmp/example'}]}],
  ['effect','keys.select',{items:[{path:'transform/opacity'}]}],
  ['effect','keys.select',{keys:{0:{path:'transform/opacity'}}}],
  ['deck','prop.get',{path:'transform/opacity'}],
  ['vector','document.compare',{path:[0,1]}],
])('%s의 %s 명령은 형식이 다르거나 경로를 포함하는 값을 전달하지 않는다',async(id,key,params)=>{
  const {send,calls}=frame(id,[key]);
  expect((await send('execute',[{id:key,params}])).error).toBeTruthy();
  expect(calls).toEqual([]);
});

it.each([
  ['word','document.paragraph',{path:[1]}],
  ['word','document.text',{}],
  ['word','document.selection',{}],
  ['word','review.changes',{}],
  ['word','review.wordCount',{}],
  ['word','references.notes',{}],
  ['grid','data.validationList',{cell:'C3'}],
])('%s에서 %s 조회만으로 변경 표시가 생기지 않는다',async(id,key,params)=>{
  const {send,calls,marks}=frame(id,[key]);
  expect((await send('execute',[{id:key,params}])).error).toBeUndefined();
  expect(calls).toEqual([key]);
  expect(marks).toEqual([]);
});

it('워드에서 같은 명령도 개체 크기나 위치가 바뀔 때는 저장 경고를 남긴다',async()=>{
  for(const params of [{width:120},{x:12,y:52},{to:{path:[3],off:1}}]){
    const {send,marks}=frame('word',['arrange.bounds']);
    expect((await send('execute',[{id:'arrange.bounds',params:{}}])).error).toBeUndefined();
    expect(marks).toEqual([]);
    expect((await send('execute',[{id:'arrange.bounds',params}])).error).toBeUndefined();
    expect(marks).toEqual([true]);
  }
});

it.each([
  ['dist',{p1:[20,20],p2:[50,60]}],
  ['area',{points:[[0,0],[120,0],[120,80]]}],
  ['properties',{handles:['10C']}],
  ['layer',{}],
])('도면의 %s 측정과 조회는 수정으로 표시하지 않는다',async(key,params)=>{
  const {send,marks}=frame('cad',[key]);
  expect((await send('execute',[{id:key,params}])).error).toBeUndefined();
  expect(marks).toEqual([]);
});

it('효과 속성 조회와 키 선택은 문서를 바꾸지 않고 속성 편집은 저장 대상으로 표시한다',async()=>{
  const {send,marks}=frame('effect',['prop.get','keys.select','prop.addKey']);
  const params={layer:1,path:'transform/opacity',time:1};
  expect((await send('execute',[{id:'prop.get',params},{id:'keys.select',params:{keys:[params]}}])).error).toBeUndefined();
  expect(marks).toEqual([]);
  expect((await send('execute',[{id:'prop.addKey',params:{...params,value:20}}])).error).toBeUndefined();
  expect(marks).toEqual([true]);
});

// Distinguish document-local operation names from the external commands
// they resemble. Check both the list and the actual execution boundary.
const commandPairs=byTool=>Object.entries(byTool).flatMap(([id,keys])=>keys.split(' ').map(key=>[id,key]));
it.each(commandPairs({
  photo:'layer.arrange.sendToBack select.saveSelection select.loadSelection select.loadLuminosity channel.load.slot3 channel.load.slot4 channel.load.slot5 channel.load.slot6 channel.load.slot7 channel.load.slot8 channel.load.slot9 channel.load.slot10 channel.load.slot11',
  light:'version.restore history.restore',
  vector:'object.arrange.sendToBack object.arrange.sendToCurrentLayer path.close select.save select.savedList view.saved.new view.saved.edit view.saved.list',
  fig:'vector.edit.connect board.connector tool.connector proto.closePreview object.restoreThumbnail component.restoreMain',
  design:'object.sendToBack path.close',
  film:'sequence.closeGap graphics.sendToBack clip.restoreCaptionsFromSource',
  cad:'layerstate.save layerstate.restore',
  solid:'body.print_face motion.plot',
  material:'graph.connect',
  texture:'effect.filter.restoreDefaults',
  word:'outline.close view.printLayout insert.closeHeader shape.connect',
  grid:'formulas.evaluate formulas.evaluateFormula pageLayout.printArea pageLayout.printTitles pageLayout.printGridlines pageLayout.printHeadings',
  deck:'arrange.sendToBack shape.connect shape.closePath view.closeMaster',
}))('%s의 문서 내 명령 %s 경로는 열고 파일 매개변수는 계속 거부한다',async(id,key)=>{
  const {send,run,calls}=frame(id,[key]);
  expect((await send('catalog')).value[0].restricted).toBeFalsy();
  expect((await run(key)).error).toBeUndefined();
  expect((await send('execute',[{id:key,params:{file:'작업'}}])).error).toBeTruthy();
  expect(calls).toEqual([key]);
});
it.each(commandPairs({
  photo:'layer.arrange.sendToBackFile file.load select.saveSelectionToFile tool.presets.load channel.load.slot12',
  light:'photo.saveMetadataToFile local.restoreHidden profile.install',
  vector:'document.save object.sendTo file.export path.closeAndSave',
  fig:'session.restore collab.share collab.publish',
  film:'sequence.close sequence.closeOthers graphics.template.install',
  word:'mailings.printDocuments ui.printSubmit',
  deck:'app.close document.close',
  cad:'ui.saveas plot xref',
  material:'package.close graph.connectRemote',
  solid:'file.send_to_slicer file.save_mesh',
  grid:'automate.runScript formulas.evaluateScript pageLayout.print',
}))('%s의 비슷한 이름 %s에는 문서 내 명령 예외가 적용되지 않는다',async(id,key)=>{
  const {run,calls}=frame(id,[key]);
  expect((await run(key)).error).toBeTruthy();
  expect(calls).toEqual([]);
});

// Exercise the actual frame capture listeners without opening a document or
// changing globals such as the host's URL and HTMLAnchorElement prototypes.
function keyRoute(editor='fig',language='ko',desktopQuit=false){
  const handlers=new Map(),posts=[],parent={};
  const win={
    addEventListener(type,fn){const list=handlers.get(type)||[];list.push(fn);handlers.set(type,list)},
    removeEventListener(type,fn){handlers.set(type,handlers.get(type).filter(x=>x!==fn))},
  };
  const canvas={dataset:{},addEventListener(){},attrs:{},setAttribute(k,v){this.attrs[k]=v;}};
  const doc={body:{},documentElement:{},querySelector:s=>s==='canvas'?canvas:null,addEventListener(){}};
  const load=new Function('window','self','document','location','parent','URL','HTMLAnchorElement',readFileSync('public/studio/frame.js','utf8'));
  load(win,win,doc,{search:'?engine='+editor+'&lang='+encodeURIComponent(language)+(desktopQuit?'&ctrl-quit':'')},parent,{createObjectURL(){},revokeObjectURL(){}},class Anchor{});
  const port={postMessage:message=>posts.push(message.type)};
  handlers.get('message')[0]({source:parent,data:'officer:connect',ports:[port]});
  expect(posts.splice(0)).toEqual(['connected']);
  function fire(type,code,extra={}){
    let stopped=false,prevented=false;
    const event={key:code,code,isTrusted:true,preventDefault(){prevented=true},stopImmediatePropagation(){stopped=true},...extra};
    for(const fn of handlers.get(type)){fn(event);if(stopped)break;}
    expect(prevented).toBe(stopped);
    return stopped;
  }
  return {posts,fire,doc,canvas,language:win.folioLanguage,domLanguage:doc.documentElement.lang};
}

it('routes desktop Ctrl+Q once, including a Korean keyboard, and leaves IME and browser shortcuts alone',()=>{
  const {fire,posts}=keyRoute('cad','ko',true);
  const mods={ctrlKey:true,key:'ㅂ'};
  for(const extra of [{altKey:true},{shiftKey:true},{metaKey:true},{isComposing:true},{keyCode:229},{isTrusted:false}])
    expect(fire('keydown','KeyQ',{...mods,...extra})).toBe(false);
  expect(fire('keydown','KeyQ',{...mods,key:'a'})).toBe(false);
  expect(fire('keydown','KeyQ',mods)).toBe(true);
  expect(fire('keydown','KeyQ',{...mods,repeat:true})).toBe(true);
  expect(fire('keyup','KeyQ')).toBe(true);
  expect(fire('keyup','KeyQ')).toBe(false);
  expect(posts).toEqual(['quit']);
  expect(keyRoute().fire('keydown','KeyQ',mods)).toBe(false);
});

it('keeps each project language in its own sandbox and falls back for unknown values',()=>{
  const english=keyRoute('photo','en'),korean=keyRoute('cad','ko'),invalid=keyRoute('word','en&lang=ko');
  expect([english.language,english.domLanguage]).toEqual(['en','en']);
  expect(english.canvas.attrs['aria-label']).toBe('Workspace');
  for(const result of [korean,invalid])expect([result.language,result.domLanguage]).toEqual(['ko','ko']);
});

it.each([
  ['fig','Tab',{ctrlKey:true},'next-tab'],
  ['grid','Tab',{ctrlKey:true,shiftKey:true},'prev-tab'],
  ['word','KeyT',{metaKey:true},'new-tab'],
  ['deck','F1',{ctrlKey:true},'toggle-band'],
  ['texture','KeyP',{metaKey:true,shiftKey:true,key:'ㅔ'},'palette'],
  ['cad','KeyS',{metaKey:true,ctrlKey:true},'checkpoint'],
  ['material','KeyW',{metaKey:true},'close'],
  ['pdf','KeyO',{metaKey:true},'pick'],
  ['solid','KeyN',{metaKey:true},'new'],
  ['film','F10',{},'file-menu'],
])('keeps the host keyup out of %s on %s', (id,code,mods,action)=>{
  const {fire,posts}=keyRoute(id);
  expect(fire('keydown',code,mods)).toBe(true);
  expect(fire('keydown',code,{...mods,repeat:true})).toBe(true);
  expect(fire('keyup','ControlLeft',{key:'Control'})).toBe(false);
  expect(fire('keyup',code)).toBe(true);
  expect(fire('keyup',code)).toBe(false);
  expect(posts).toEqual([action]);
});

it('only reroutes history when focus has fallen back to the project frame body',()=>{
  const {fire,posts,doc,canvas}=keyRoute('photo');
  const keys={metaKey:true,ctrlKey:false};
  for(const target of [canvas,{tagName:'INPUT'},{tagName:'TEXTAREA'},{isContentEditable:true}]){
    expect(fire('keydown','KeyZ',{...keys,target})).toBe(false);
  }
  for(const mods of [{altKey:true},{isComposing:true},{keyCode:229},{ctrlKey:true},{isTrusted:false}]){
    expect(fire('keydown','KeyZ',{...keys,target:doc.body,...mods})).toBe(false);
  }
  doc.body.isContentEditable=true;
  expect(fire('keydown','KeyZ',{...keys,target:doc.body})).toBe(false);
  doc.body.isContentEditable=false;
  for(const mods of [{...keys,target:doc.body},{ctrlKey:true,metaKey:false,target:doc.documentElement,shiftKey:true}]){
    expect(fire('keydown','KeyZ',mods)).toBe(true);
    expect(fire('keydown','KeyZ',{...mods,repeat:true})).toBe(true);
    expect(fire('keyup','KeyZ')).toBe(true);
  }
  expect(posts).toEqual(['undo','redo']);
});

it('leaves typing, IME and editor keys alone after a tab switch, including lost releases',()=>{
  const {fire,posts}=keyRoute();
  for(const flags of [{ctrlKey:true,isComposing:true},{ctrlKey:true,keyCode:229},{ctrlKey:true,isTrusted:false},{altKey:true},{}]){
    expect(fire('keydown','Tab',flags)).toBe(false);
    expect(fire('keyup','Tab',flags)).toBe(false);
  }
  expect(fire('keydown','Tab',{ctrlKey:true})).toBe(true);
  expect(fire('keydown','Tab')).toBe(false);
  expect(fire('keyup','Tab')).toBe(false);
  expect(fire('keydown','Tab',{ctrlKey:true})).toBe(true);
  fire('blur','');
  expect(fire('keyup','Tab')).toBe(false);
  for(const code of ['KeyC','KeyV','KeyZ']){
    expect(fire('keydown',code,{metaKey:true})).toBe(false);
    expect(fire('keyup',code)).toBe(false);
  }
  expect(posts).toEqual(['next-tab','next-tab']);
});

it('3D 표준 보기는 해당 엔진에만 전달하고 도면을 수정 상태로 만들지 않는다',async()=>{
  for(const [id,standardViews] of [['solid',true],['solid',undefined],['solid','true'],['cad',true]]){
    const calls=[],marks=[],replies=[];
    const engine={
      folioRibbonState:()=>({tabs:['MODEL'],standardViews}),
      folioRibbon:action=>calls.push(action),
      officerState:()=>({revision:5,dirty:false}),
    };
    const port=commands({id,engine,mark:x=>marks.push(x),focus(){},send:(_,data)=>replies.push(data)});
    const views=['@view-iso','@view-front','@view-right','@view-top'];
    for(const action of [...views,'@view-anything','@view-front ']){
      await port.respond({op:'ribbon',action,seq:1});
      if(id==='solid'&&standardViews===true&&views.includes(action)){
        expect(replies.at(-1).value).toMatchObject({revision:5,dirty:false});
      }else{
        expect(replies.at(-1).error).toBeTruthy();
      }
    }
    expect(calls).toEqual(id==='solid'&&standardViews===true?views:[]);
    expect(marks).toEqual([]);
  }
});

it.each([
  ['solid',['diagnostics.report_issue','diagnostics.report_issue_status','diagnostics.crash_reports',
    'diagnostics.crash_report','diagnostics.crash_reports.clear','diagnostics.crash_test'],'diagnostics.validation'],
  ['fig',['image.editInPhotoCraft','image.syncEdits','collab.registerLinks','vector.generate'],'node.create'],
  ['design',['links.editOriginal','links.reveal'],'links.update'],
  ['vector',['links.reveal'],'links.editOriginal'],
  ['light',['photo.editExternal','photo.editInPhotoCraft','photo.editInExternal','photo.openOriginalInExternal'],'catalog.query']
])('keeps desktop-only launches and link registration out of %s, including recorded commands',async(id,keys,local)=>{
  const {send,run,calls}=frame(id,[...keys,local]);
  const list=await send('catalog');
  expect(list.value.map(row=>row.id)).toEqual([local]);
  for(const key of keys)expect((await run(key)).error).toBeTruthy();
  expect(calls).toEqual([]);
  expect((await run(local)).error).toBeUndefined();
  expect(calls).toEqual([local]);
});

it('routes only the texture bake mode menu and blocks conflicting sequences before the first edit',async()=>{
  const calls=[],marks=[],replies=[];
  let busy=true;
  const engine={officerCall(op,key,args){
    if(op==='commands')return [{id:'bake.run'},{id:'layer.add'}];
    if(op==='menus')return ['ui.mode.bake','ui.reset','file.close'].map(id=>({id,enabled:true}));
    if(op==='state')return {baking:busy,dirty:false,active:true};
    calls.push([op,key,JSON.parse(args)]);
    return null;
  }};
  const api=commands({id:'texture',engine,mark:v=>marks.push(v),focus(){},send:(_,r)=>replies.push(r)});
  const exec=async(...steps)=>{
    await api.respond({seq:1,op:'execute',steps});
    return replies.at(-1);
  };
  const step=(id,params={},menu=false)=>({id,params,menu});
  const kit=[step('layer.add'),step('bake.run',{ts:'all',cpu:true})];
  expect((await exec(...kit)).error).toMatch(/bake/i);
  expect(calls).toEqual([]);
  for(const item of [step('file.close',{},true),step('ui.reset',{},true),step('ui.mode.bake')]){
    expect((await exec(item)).error).toBeTruthy();
  }
  expect((await exec(step('ui.mode.bake',{},true))).error).toBeUndefined();
  expect(calls).toEqual([['menu','ui.mode.bake',{}]]);
  expect(marks).toEqual([]);
  busy=false;
  expect((await exec(...kit)).error).toBeUndefined();
  expect(calls.slice(1)).toEqual([['run','layer.add',{}],['run','bake.run',{ts:'all',cpu:true}]]);
  expect(marks).toContain(true);
});

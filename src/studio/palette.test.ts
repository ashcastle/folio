import {afterEach,expect,it,onTestFinished,vi} from 'vitest';
import {language,setLanguage} from '../ui-language';
import {installPalette} from './palette';
import type {Command,Returned,StudioBridge} from './bridge';
import type {Tool} from './catalog';

const query=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>(s)!;

function prepare(command:Partial<Command>,extra:Partial<Command>[]=[],tool:Tool='photo'){
  const dialog=document.body.appendChild(document.createElement('section'));
  dialog.innerHTML='<dialog id="studio-palette" aria-label="명령 찾기"></dialog><div id="studio-quick"></div><button id="studio-recording"></button><button id="studio-palette-toggle"></button>';
  const popup=query<HTMLDialogElement>('dialog');
  popup.showModal=()=>{popup.open=true;};
  popup.close=()=>{popup.open=false;};
  const row:Command={id:'type.create',label:'New type layer',menu:['Type','New'],shortcut:'⌘T',aliases:[],params:'{text: string}',enabled:true,...command};
  const api={catalog:async()=>[row,...extra.map(item=>({...row,...item}))]} as unknown as StudioBridge;
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({[row.id]:'문자 명령'})})));
  const run=vi.fn(async():Promise<Returned>=>({done:1}));
  const report=vi.fn();
  const controller=new AbortController();
  onTestFinished(()=>controller.abort());
  const palette=installPalette({dialog,tool,api,signal:controller.signal,run,focus:vi.fn(),report});
  return {palette,popup,run,row,api,report};
}
async function open(command:Partial<Command>,extra:Partial<Command>[]=[]){
  const {palette,row,run}=prepare(command,extra);
  palette.show(row.id);
  await vi.waitFor(()=>expect(query('#studio-detail h3')).toBeTruthy());
  return run;
}

const scroll=Element.prototype.scrollIntoView;
afterEach(()=>{
  Element.prototype.scrollIntoView=scroll;
  vi.unstubAllGlobals();document.body.replaceChildren();localStorage.clear();
});
it('명령 찾기 창의 접근성 이름만 다시 번역하고 입력한 검색어와 명령 값은 유지한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const initial=language();
  try{
    setLanguage('ko',false);
    const run=await open({});
    const search=query<HTMLInputElement>('#studio-query'),field=query<HTMLTextAreaElement>('.studio-fields textarea');
    const raw=query<HTMLTextAreaElement>('.studio-params textarea');
    search.value='선택 ⌘W';field.value='저장';field.dispatchEvent(new Event('input'));raw.value='{"text":"명령 닫기"}';
    for(const locale of ['en','ko'] as const){
      setLanguage(locale,false);
      expect(['#studio-palette','.dialog-title button','#studio-query','#studio-filter','#studio-hits'].map(s=>query(s).getAttribute('aria-label')))
        .toEqual(locale==='en'?['Find commands','Close command search','Search commands','Command scope','Search results']:
          ['명령 찾기','명령 닫기','명령 검색','명령 범위','검색 결과']);
      expect([search,field,raw].map(el=>el.isConnected&&el.value)).toEqual(['선택 ⌘W','저장','{"text":"명령 닫기"}']);
      expect(run).not.toHaveBeenCalled();
    }
  }finally{setLanguage(initial,false);}
});

it('Folio에 연결되지 않은 데스크톱 명령의 설정 예시는 표시하지 않는다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'window.theme',label:'Color theme',restricted:'Folio 파일 도구를 이용하세요.',
    params:'Choose a theme in another Craft app.'});
  expect(query('.studio-command-info').textContent).toContain('window.theme');
  expect(query('#studio-detail').textContent).not.toContain('Craft app');
  expect(run).not.toHaveBeenCalled();
});

it('명령 원문과 ID는 검색할 수 있고 세부 정보 안에서만 표시한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'type.info',enabled:false,reason:'No selection'});
  const field=query<HTMLInputElement>('#studio-query');
  for(const word of ['New type layer','type.info','문자 명령']){
    field.value=word;field.dispatchEvent(new Event('input'));
    expect(query('#studio-detail h3').textContent).toBe('문자 명령');
    const info=query<HTMLDetailsElement>('details.studio-command-info');
    expect(info.open).toBe(false);
    expect(info.querySelector('summary')?.textContent).toBe('명령 원문과 식별자');
    expect(info.textContent).toContain('No selection');
    expect(info.textContent).toContain('type.info');
    expect(query('.studio-disabled').textContent).toContain('선택');
    expect(query('.studio-path').textContent).not.toMatch(/New|type\.info/);
    expect(query('#studio-detail button[type=submit]')).toBeNull();
  }
  expect(run).not.toHaveBeenCalled();
});

it('JSON을 입력할 때 숨은 필수 입력란이 실행을 가로막지 않고 접으면 폼 검증을 복원한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({});
  const form=query<HTMLFormElement>('#studio-detail');
  const required=query<HTMLInputElement>('.studio-fields input[required]');
  required.value='';
  expect(form.checkValidity()).toBe(false);
  const details=query<HTMLDetailsElement>('.studio-params');
  const raw=query<HTMLTextAreaElement>('.studio-params textarea');
  expect(query<HTMLDetailsElement>('.studio-schema').open).toBe(false);
  details.open=true;
  raw.value='{"text":"수정"}';raw.dispatchEvent(new Event('input'));
  expect(form.checkValidity()).toBe(true);
  details.open=false;details.dispatchEvent(new Event('toggle'));
  expect(form.checkValidity()).toBe(false);
  details.open=true;raw.dispatchEvent(new Event('input'));form.requestSubmit();
  expect(run).toHaveBeenCalledWith([{id:'type.create',menu:false,params:{text:'수정'}}],'한글 글자 레이어');
});

it('작업 실패는 한국어 안내를 먼저 표시하고 원문은 접어 둔다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'type.info',params:'{}'});
  run.mockRejectedValueOnce(Error('layer 6 is not a type layer'));
  query<HTMLFormElement>('#studio-detail').requestSubmit();
  const warning=query<HTMLElement>('.studio-error');
  await vi.waitFor(()=>expect(warning.firstChild?.textContent).toBe('글자 레이어를 선택하세요.'));
  expect(query<HTMLDetailsElement>('.studio-error details').open).toBe(false);
  expect(query('.studio-error pre').textContent).toBe('layer 6 is not a type layer');
});

it('조회 성공 시 항목 수와 이름을 먼저 보여 주고 기술용 결과는 접어 둔다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'style.list',params:'{}'});
  const reply={done:1,result:[{id:1,name:'붉은 글자'},{id:2,name:'기본'}]};
  run.mockResolvedValueOnce(reply);
  query<HTMLFormElement>('#studio-detail').requestSubmit();
  await vi.waitFor(()=>expect(query('.studio-metrics')?.textContent).toBe('항목 2개'));
  expect(query('#studio-detail').textContent).toContain('붉은 글자');
  expect(query<HTMLDetailsElement>('#studio-detail details').open).toBe(false);
  expect(JSON.parse(query('details pre').textContent!)).toEqual(reply.result);
});

it.each(['image.autoTone','image.autoColor','image.autoContrast','layer.removeBackground'])('%s 에 필요한 레이어 종류를 알려 준다',async id=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id,enabled:false,reason:''});
  expect(query('.studio-disabled').textContent).toContain('픽셀 레이어');
  expect(run).not.toHaveBeenCalled();
});


it.each(['favorites','recorded','group-문자'])('선택한 %s 범위 밖의 검색 결과는 바로 실행하지 않는다',async scope=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'type.info',enabled:true,params:'{}'},[{id:'layer.lock',menu:['Layer']}]);
  const field=query<HTMLInputElement>('#studio-query'),filter=query<HTMLSelectElement>('#studio-filter');
  filter.value=scope;
  expect(filter.value).toBe(scope);
  filter.dispatchEvent(new Event('change'));
  field.value=scope==='group-문자'?'layer.lock':'type.info';
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  expect(run).not.toHaveBeenCalled();
  expect(query('#studio-hits .studio-hit')).toBeNull();
});

it('저장한 즐겨찾기는 명령창을 처음 열기 전에도 한글 제목을 사용한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const dialog=document.body.appendChild(document.createElement('section'));
  dialog.innerHTML='<dialog id="studio-palette"></dialog><div id="studio-quick"></div><button id="studio-recording"></button><button id="studio-palette-toggle"></button>';
  localStorage.setItem('officer.studio.actions.photo',JSON.stringify({favorites:['layer.lock','my-123'],sequences:[{id:'my-123',title:'제안서용 사진',steps:[{id:'layer.lock',params:{}}]}]}));
  const catalog=vi.fn();
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({'layer.lock':'레이어 잠금'})})));
  installPalette({dialog,tool:'photo',api:{catalog} as unknown as StudioBridge,signal:new AbortController().signal,run:vi.fn(),focus:vi.fn(),report:vi.fn()});
  const bar=query('#studio-quick');
  expect(bar.textContent).not.toMatch(/layer\.lock|my-123/);
  await vi.waitFor(()=>expect(bar.querySelector('[data-quick="layer.lock"]')?.textContent).toBe('레이어 잠금'));
  expect(bar.querySelector('[data-quick="my-123"]')?.textContent).toBe('제안서용 사진');
  expect(catalog).not.toHaveBeenCalled();
});


it.each([true,false])('정확한 조회 명령은 같은 제목의 변경 명령보다 먼저 선택된다 (사용 가능 %s)',async enabled=>{
  Element.prototype.scrollIntoView=vi.fn();
  const run=await open({id:'type.info',params:'{}'},[
    {id:'layer.set_effects',label:'Layer Effects',menu:[],params:'{}'},
    {id:'layer.effects',label:'Get Layer Effects',menu:[],params:'{}',enabled}
  ]);
  const field=query<HTMLInputElement>('#studio-query');
  field.value='layer.effects';
  field.dispatchEvent(new Event('input'));
  expect(query('#studio-hits [aria-selected="true"]').dataset.command).toBe('layer.effects');
  if(!enabled){
    field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    expect(run).not.toHaveBeenCalled();
  }
});


it('없어진 즐겨찾기는 다른 명령에 연결하지 않고 사용자가 지울 수 있다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const key='officer.studio.actions.photo';
  localStorage.setItem(key,JSON.stringify({favorites:['layer.retired','layer.other']}));
  const {run}=prepare({id:'layer.other',params:'{}'});
  query('[data-quick="layer.retired"]').click();
  await vi.waitFor(()=>expect(query('#studio-count').textContent).toBeTruthy());
  const input=query<HTMLInputElement>('#studio-query');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  expect(run).not.toHaveBeenCalled();
  expect(query('#studio-hits .studio-hit')).toBeNull();
  expect(query('#studio-hits').textContent).toContain('사용할 수 없는 명령');
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  expect(JSON.parse(localStorage.getItem(key)!).favorites).toHaveLength(2);
  query('#studio-hits button').click();
  expect(JSON.parse(localStorage.getItem(key)!).favorites).toEqual(['layer.other']);
  expect(query('[data-quick="layer.retired"]')).toBeNull();
});

it('목록이 바뀌는 동안 이전 문서의 명령을 다시 실행하지 않고 입력한 검색어는 유지한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const {palette,popup,run,row,api}=prepare({id:'layer.previous',params:'{}'});
  palette.show(row.id);
  await vi.waitFor(()=>expect(query('#studio-detail h3')).toBeTruthy());
  popup.close();
  let resolve!:(next:Command[])=>void;
  vi.spyOn(api,'catalog').mockImplementation(()=>new Promise<Command[]>(done=>{resolve=done;}));
  palette.show();
  const input=query<HTMLInputElement>('#studio-query');
  input.value=row.id;input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  expect(run).not.toHaveBeenCalled();
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  resolve([{...row,id:'mask.current'}]);
  await vi.waitFor(()=>expect(query('#studio-count').textContent).toContain('0개'));
  expect(input.value).toBe(row.id);
  expect(query('#studio-hits .studio-hit')).toBeNull();
  input.value='mask.current';input.dispatchEvent(new Event('input'));
  expect(query('#studio-hits [aria-selected=true]').dataset.command).toBe('mask.current');
});


it('도면에서 표로 붙여넣은 꼭짓점의 면적과 둘레를 재고 한국어로 값을 보여 준다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const {palette,run,popup}=prepare({id:'area',params:'{points}'},[],'cad');
  run.mockResolvedValue({done:1,result:{area:9600,perimeter:400,message:'Area = 9600.0000, Perimeter = 400.0000'}});
  palette.show('area');
  await vi.waitFor(()=>expect(query('[name="vertices"]')).toBeTruthy());
  const vertices=query<HTMLTextAreaElement>('[name="vertices"]');
  vertices.value='0\t0\n120\t0\n120\t80\n0\t80';
  vertices.dispatchEvent(new Event('input'));
  query<HTMLFormElement>('#studio-detail').requestSubmit();
  await vi.waitFor(()=>expect(query('.studio-metrics')).toBeTruthy());
  expect(popup.open).toBe(true);
  expect(run.mock.calls[0]).toContainEqual([{id:'area',params:{points:[[0,0],[120,0],[120,80],[0,80]]}}]);
  const visible=[...document.querySelectorAll('.studio-metrics')].map(item=>item.textContent);
  expect(visible).toEqual(['면적  9,600','둘레  400']);
});

it('도면층이 잠긴 경우 속성 변경 건수와 제외 건수를 함께 알린다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const {palette,run,report}=prepare({id:'chprop',params:'{}'},[],'cad');
  run.mockResolvedValue({done:1,result:{changed:2,locked:1,message:'1 object was on a locked layer.'}});
  palette.show('chprop');
  await vi.waitFor(()=>expect(query('#studio-detail button[type=submit]')).toBeTruthy());
  query<HTMLFormElement>('#studio-detail').requestSubmit();
  await vi.waitFor(()=>expect(report).toHaveBeenCalledWith(expect.stringContaining('2개 변경 · 잠긴 도면층의 개체 1개 제외'),true));
});

it('효과 편집기에서 선택한 레이어의 중간 불투명도와 키 수를 한국어로 확인한다',async()=>{
  Element.prototype.scrollIntoView=vi.fn();
  const {palette,run,popup}=prepare({id:'prop.get',params:'{path|prop, time?}'},[],'effect');
  run.mockResolvedValue({done:1,result:{match:'opacity',name:'Opacity',value:70.625,time:1,keys:[{},{}]}});
  palette.show('prop.get');
  await vi.waitFor(()=>expect(query('[name="property"]')).toBeTruthy());
  query<HTMLFormElement>('#studio-detail').requestSubmit();
  await vi.waitFor(()=>expect(query('.studio-metrics')).toBeTruthy());
  expect(popup.open).toBe(true);
  expect(run.mock.calls[0]).toContainEqual([{id:'prop.get',params:{path:'transform/opacity',time:1}}]);
  expect([...document.querySelectorAll('.studio-metrics')].map(item=>item.textContent)).toEqual(['불투명도 70.625%','1초 · 키프레임 2개']);
});

it.each([[0,'0'],[false,'거짓'],[null,'빈 값'],[13500,'13,500'],[.0000000123,'0.0000000123'],
  [{error:'#DIV/0!'},'수식 오류 #DIV/0!'],[[[1,2],[3,4]],'1  2 / 3  4']]as const)(
  '수식 조회가 돌려준 값 %j을 닫지 않고 보여 준다',async(result,shown)=>{
    Element.prototype.scrollIntoView=vi.fn();
    const {palette,run,popup}=prepare({id:'formulas.evaluate',params:'{formula}'},[],'grid');
    run.mockResolvedValue({done:1,result});
    palette.show('formulas.evaluate');
    await vi.waitFor(()=>expect(query('[name="formula"]')).toBeTruthy());
    query<HTMLFormElement>('#studio-detail').requestSubmit();
    await vi.waitFor(()=>expect(query('.studio-metrics')?.textContent).toBe('결과 '+shown));
    expect(popup.open).toBe(true);
    expect(run.mock.calls[0]).toContainEqual([{id:'formulas.evaluate',params:{formula:'=SUM(B2:B3)'}}]);
  });

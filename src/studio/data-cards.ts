import {studioMessage} from './feedback';
import {baseName,type StudioBridge,type Template,type CopyRow} from './bridge';
import {control,element,type Report} from './palette';
import {displaySize} from './shelf';
import {writeFile,type Output} from './files';
import {archiveBytes} from './archive';
import {autoMap,copiesFor,fieldList,maxData,parseTable,sheetsFromFile,tableOf,type Table,type TableReader} from './table';
import './data-cards.css';

type Host={root:HTMLElement;api:StudioBridge;signal:AbortSignal;focus:()=>void;report:Report;
  busy:(value:boolean)=>void;current?:TableReader;create:()=>void;changed:()=>void};
const reason=(e:unknown)=>studioMessage(e,'작업에 필요한 파일과 저장 공간을 확인하세요.');
const limit=192*1024*1024;
const tick=()=>new Promise<void>(r=>setTimeout(r,0));
const asTSV=(data:Table)=>[data.headers,...data.rows].map(r=>r.map(cell=>/["\t\r\n]/.test(cell)?'"'+cell.replaceAll('"','""')+'"':cell).join('\t')).join('\n');
const validFilename=(text:string)=>Array.from(text.normalize('NFC').replace(/[\\\/:*?"<>|\u0000-\u001f\u007f]/g,'_')).slice(0,55).join('');

export async function openCards(host:Host) {
  const {root,api,signal}=host;
  if(signal.aborted||root.querySelector('dialog[open]'))return;
  const modal=element('dialog','','studio-modal');modal.id='studio-cards';
  modal.setAttribute('aria-label','표로 시안 만들기');
  modal.innerHTML=`<div class="dialog-title"><strong>표로 시안 만들기</strong><button aria-label="닫기">×</button></div>
  <section id="cards-start"><p>선택한 프레임을 읽고 있습니다.</p></section>
  <div id="cards-body" hidden>
    <div id="cards-edit">
      <section><div class="cards-line"><strong>데이터</strong><button id="cards-current">선택한 셀 사용</button><button id="cards-pick">표 파일 열기…</button>
        <input hidden type="file" id="cards-file" accept=".csv,.tsv,.xlsx"><button id="cards-sample">예시 채우기</button></div>
        <select aria-label="사용할 시트" id="cards-sheet" hidden></select>
        <textarea id="cards-table" aria-label="붙여 넣을 표" spellcheck="false" placeholder="첫 행에 열 이름이 있는 표를 붙여 넣으세요."></textarea>
        <span id="cards-summary">Excel에서 복사하거나 XLSX, CSV, TSV 파일을 여세요.</span>
      </section>
      <section>
        <strong id="cards-title"></strong><p>연결하지 않은 레이어는 원본 문구를 유지합니다.</p>
        <div id="cards-fields"></div>
      </section>
    </div>
    <div id="cards-preview" hidden><img alt="첫 시안" hidden><div><strong>첫 시안에 들어갈 문구</strong><div id="cards-example"></div></div></div>
    <div class="cards-line" id="cards-settings"><label>파일 이름 <select id="cards-name"></select></label>
      <label>출력 <select id="cards-format"><option value="png">PNG</option><option value="jpg">JPEG</option><option value="svg">SVG</option>
        <option value="pdf">PDF</option><option value="">편집만</option></select></label>
      <label id="cards-master-label"><input id="cards-master" type="checkbox"> 편집 원본도 ZIP에 포함</label>
    </div>
    <div class="cards-line"><button id="cards-create" class="studio-primary" disabled>시안 만들기</button>
      <button id="cards-stop" hidden>출력 중단</button><button id="cards-export" hidden>다시 출력</button><button id="cards-save" hidden>ZIP으로 저장…</button></div>
    <progress id="cards-progress" hidden></progress>
  </div><p id="cards-status" role="status"></p>`;
  root.append(modal);
  const get=<T extends HTMLElement=HTMLElement>(id:string)=>modal.querySelector<T>('#cards-'+id)!;
  const button=(id:string)=>get<HTMLButtonElement>(id);
  const input=get<HTMLTextAreaElement>('table'),file=get<HTMLInputElement>('file'),names=get<HTMLSelectElement>('name');
  const formats=get<HTMLSelectElement>('format'),sheets=get<HTMLSelectElement>('sheet'),master=get<HTMLInputElement>('master');
  const progress=get<HTMLProgressElement>('progress'),preview=modal.querySelector<HTMLImageElement>('img')!;
  let active=false,cancelled=false,stamp=0,startSample=false,image='',template:Template|null;
  let table:Table|undefined,fields:Template['fields']=[],maps:HTMLSelectElement[]=[];
  let rows:CopyRow[]=[],ids:number[]=[],output:ArrayBuffer|undefined;
  const source=new AbortController();
  let packing:AbortController|undefined;
  const say=(s='',error=false)=>{
    get('status').textContent=s;get('status').classList.toggle('studio-error',error);
  };
  const release=()=>{if(image)URL.revokeObjectURL(image);image='';};
  function lock(busy:boolean){
    active=busy;host.busy(busy);
    get('edit').inert=busy||!!ids.length;get('settings').inert=busy;
    button('create').disabled=busy||!rows.length;button('create').hidden=!!ids.length;
    button('export').hidden=busy||!ids.length||!formats.value;
    button('save').hidden=busy||!output;button('stop').hidden=true;progress.hidden=true;
  }
  function close(){
    if(active){cancelled=true;packing?.abort();say('진행 중인 작업을 마친 뒤 중단합니다.');return;}
    if(modal.open)modal.close();
  }
  button('current').hidden=!host.current;
  modal.querySelector('button')!.onclick=close;
  modal.oncancel=event=>{event.preventDefault();close();};
  modal.onclose=()=>{
    source.abort();release();signal.removeEventListener('abort',abort);
    modal.remove();output=undefined;host.busy(false);
    if(!signal.aborted){if(startSample)host.create();else host.focus();}
  };
  const abort=()=>{cancelled=true;packing?.abort();modal.close();};
  signal.addEventListener('abort',abort,{once:true});
  modal.showModal();
  try{
    template=await api.template();
    if(!template||!fieldList(template).length){
      const msg=template?'선택한 프레임에 이름이 있는 텍스트 레이어가 없습니다.':'텍스트 레이어가 있는 프레임 하나를 선택하세요.';
      get('start').replaceChildren(element('p',msg),element('p','표의 각 행으로 새 시안을 만듭니다. 원본 프레임은 유지되고 모든 시안을 한 번에 실행 취소할 수 있습니다.'),
        control('홍보 카드부터 만들기',()=>{startSample=true;close();},'studio-primary'),
        control('편집기로 돌아가기',close));
      return;
    }
  }catch(e){get('start').textContent=reason(e);return;}
  if(!modal.open||signal.aborted)return;
  const frame=template;
  fields=fieldList(frame);
  get('start').hidden=true;get('body').hidden=false;
  get('title').textContent=frame.name+' · 글자 레이어 '+fields.length+'종';
  const failure=(e:unknown)=>{
    table=undefined;rows=[];maps=[];get('fields').replaceChildren();get('preview').hidden=true;
    button('create').disabled=true;get('summary').textContent='';names.replaceChildren();say(reason(e),true);
  };
  function refresh(){
    if(!table)return;
    try{
      rows=copiesFor(table,frame,maps.map(el=>+el.value),+names.value);
      button('create').disabled=false;button('create').textContent=rows.length+'장 만들기';
      get('example').replaceChildren(...rows[0].fields.map(([key,text])=>{
        const item=element('div');item.append(element('b',key),element('span',text||'빈칸'));return item;
      }));
      get('preview').hidden=false;say('원본을 유지하고 복사본을 만듭니다. 한 번에 실행 취소할 수 있습니다.');
    }catch(e){rows=[];button('create').disabled=true;get('preview').hidden=true;say(reason(e),true);}
  }
  function use(data:Table,reset=true,warning=''){
    if(ids.length)return;
    const {headers}=data;
    const preserve=!!table&&table.headers.join('\0')===headers.join('\0');
    const choices=preserve?maps.map(s=>+s.value):autoMap(fields,headers);
    const name=preserve?+names.value:0;
    table=data;
    if(reset)input.value=asTSV(data);
    const list=(target:HTMLSelectElement,n:number,empty:string)=>{
      target.replaceChildren(new Option(empty,'-1'),...headers.map((key,i)=>new Option(key,String(i))));
      target.value=String(n);target.onchange=refresh;
    };
    list(names,name,'일련번호와 프레임 이름');
    maps=[];
    get('fields').replaceChildren(...fields.map(({name,example},i)=>{
      const s=element('select'),label=element('label'),key=element('span',name);
      key.title=name+' · '+example;label.append(key,s);maps.push(s);
      list(s,choices[i],'원본 유지');return label;
    }));
    get('summary').textContent=data.rows.length+'행 · '+headers.length+'열'+(warning?' · '+warning:'');
    refresh();
  }
  input.oninput=()=>{
    stamp++;sheets.hidden=true;
    if(!input.value){failure('사용할 표를 넣으세요.');return;}
    try{
      const {data,warning}=parseTable(new TextEncoder().encode(input.value),input.value.includes('\t'));
      use(data,false,warning);
    }catch(e){failure(e);}
  };
  button('sample').onclick=()=>{
    stamp++;sheets.hidden=true;
    const sample:Record<string,string[]>={행사명:['겨울 디자인 워크숍','겨울 사진전','지역 창작 모임'],주최:['디자인 연구소','사진 동아리','지역 문화원'],
      일정:['12월 20일   오후 2시','12월 21일   오후 3시','12월 22일   오전 11시'],장소:['1층 전시실','작은 전시장','시민 회관']};
    const keys=fields.map(f=>f.name);
    try{
      use(tableOf([keys,...[0,1,2].map(i=>fields.map(f=>Object.hasOwn(sample,f.name)?sample[f.name][i]:(f.example||f.name)+' '+(i+1)))]));
      const title=keys.indexOf('행사명');if(title>=0){names.value=String(title);refresh();}
    }catch(e){failure(e);}
  };
  button('current').onclick=async()=>{
    if(!host.current)return;
    sheets.hidden=true;const n=++stamp;
    try{const cells=await host.current();if(n===stamp)use(tableOf(cells));}
    catch(e){if(n===stamp)failure(e);}
  };
  button('pick').onclick=()=>file.click();
  file.onchange=async()=>{
    const f=file.files?.[0];file.value='';if(!f)return;
    const n=++stamp;sheets.hidden=true;button('create').disabled=true;say('표를 읽고 있습니다…');
    try{
      if(/\.xlsx$/i.test(f.name)){
        const options=await sheetsFromFile(f,source.signal);
        if(n!==stamp||!modal.open)return;
        sheets.replaceChildren(...options.map((data,i)=>new Option(data.name,String(i))));
        sheets.hidden=options.length<2;
        const load=()=>{try{const sheet=options[+sheets.value];if(sheet.error)throw Error(sheet.error);use(tableOf(sheet.cells));}catch(e){failure(e);}};
        sheets.onchange=load;load();
      }else{
        if(f.size>maxData||!/\.(csv|tsv)$/i.test(f.name))throw Error('XLSX 또는 1MB 이하 CSV·TSV를 선택하세요.');
        const {data,warning}=parseTable(new Uint8Array(await f.arrayBuffer()),/\.tsv$/i.test(f.name));
        if(n===stamp)use(data,true,warning);
      }
    }catch(e){if(n===stamp)failure(e);}
  };
  function changed(){
    output=undefined;release();preview.hidden=true;get('master-label').hidden=!formats.value;
    button('save').hidden=true;button('export').hidden=!ids.length||!formats.value;
    if(ids.length)say('만들어 둔 시안으로 다시 출력할 수 있습니다.');
  }
  formats.onchange=master.onchange=changed;
  async function render(){
    const format=formats.value;
    if(frame.width*frame.height>48000000&&['png','jpg'].includes(format))throw Error('프레임이 큽니다. SVG 또는 PDF를 선택하세요.');
    if(!format){say(ids.length+'장을 만들었습니다. 편집기에서 확인하세요.');return;}
    let size=0;const entries:Output[]=[];
    const add=(key:string,data:ArrayBuffer)=>{
      size+=data.byteLength;if(size>limit)throw Error('ZIP 용량이 192MB를 넘습니다. 작은 형식으로 다시 출력하세요.');
      entries.push({name:key,bytes:data});
    };
    progress.value=0;progress.max=ids.length;progress.hidden=false;button('stop').hidden=false;
    for(let i=0;i<ids.length;i++){
      if(cancelled||signal.aborted)break;
      say((i+1)+' / '+ids.length+'장 출력 중…');
      const bytes=await api.copy(ids[i],format);
      if(cancelled||signal.aborted)break;
      add(validFilename(rows[i].name)+'.'+format,bytes);
      if(i===0&&/^(png|jpg)$/.test(format)){
        release();image=URL.createObjectURL(new Blob([bytes],{type:'image/'+(format==='jpg'?'jpeg':'png')}));
        preview.src=image;preview.hidden=false;
      }
      progress.value=i+1;await tick();
    }
    if(master.checked&&!cancelled)add(baseName(frame.name,'figcraft'),(await api.capture('figcraft')).bytes);
    if(cancelled||signal.aborted){say('출력을 중단했습니다. 만든 시안은 편집기에 남아 있습니다.');return;}
    say('시안을 한 파일로 묶고 있습니다.');
    packing=new AbortController();
    try{output=await archiveBytes(entries,packing.signal,limit);}
    catch(e){
      if(!cancelled)throw e;
      say('출력을 중단했습니다. 만든 시안은 편집기에 남아 있습니다.');return;
    }finally{packing=undefined;}
    say('시안 '+ids.length+'장 · '+displaySize(output.byteLength)+' · ZIP 저장 준비 완료');
  }
  async function generate(){
    if(active||!rows.length)return;
    lock(true);cancelled=false;output=undefined;
    try{
      if(!ids.length){
        const pixels=frame.width*frame.height;
        if(!(pixels>0)||pixels>48000000&&['png','jpg'].includes(formats.value))throw Error('이미지 출력은 프레임 크기를 4,800만 화소 이하로 줄여 주세요.');
        say(rows.length+'장 만드는 중…');await tick();
        ids=await api.copies(frame,rows);
        host.changed();host.report('표로 시안 '+ids.length+'장을 만들었습니다.');
      }
      await render();
    }catch(e){say(reason(e)+(ids.length?' 편집기에서 만든 시안을 계속 고칠 수 있습니다.':''),true);}
    finally{lock(false);}
  }
  button('create').onclick=button('export').onclick=generate;
  button('stop').onclick=()=>{cancelled=true;packing?.abort();};
  button('save').onclick=async()=>{
    if(!output||active)return;
    lock(true);
    try{
      const name=await writeFile({name:baseName(frame.name+' 시안','zip'),bytes:output});
      say(name?'시안 '+ids.length+'장을 저장했습니다.':'저장을 취소했습니다. 다시 저장할 수 있습니다.');
    }catch(e){say(reason(e),true);}
    finally{lock(false);}
  };
  input.focus();
  if(host.current)button('current').click();
}

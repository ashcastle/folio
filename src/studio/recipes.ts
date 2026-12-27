import type {Tool} from './catalog';
import {recipeSample} from './recipe-labels';
import {composeHangul} from '../hangul-display';
import {parseTable} from './table';
import type {Step,Params} from './bridge';

// The font database indexes embedded files by their internal family name.
const bundledFamily='Folio Sans';

export interface Field {
  key:string;title:string;value:string|number|boolean;min?:number;max?:number;step?:number;
  unit?:string;options?:[string,string][];color?:boolean;multiline?:boolean;displayText?:boolean;
}
export type Values=Record<string,string|number|boolean>;
export interface Recipe {
  id:string;title:string;fields:Field[];steps:(values:Values)=>Step[];description?:string;
  // The first command supplies live availability for single-step tools.
  anchor?:string;
}
const num=(key:string,title:string,value:number,min=-1e5,max=1e5,unit='',step=0.01):Field=>({key,title,value,min,max,unit,step});
const count=(key:string,title:string,value:number,min=1,max=8192,unit='')=>num(key,title,value,min,max,unit,1);
const literal=(key:string,title:string,value:string,multiline=false):Field=>({key,title,value,multiline});
const text=(key:string,title:string,value:string,multiline=false):Field=>({...literal(key,title,value,multiline),displayText:true});
const color=(value:string,key='color',title='색상'):Field=>({key,title,value,color:true});
const choice=(key:string,title:string,options:string[],labels=options):Field=>({key,title,value:options[0],options:options.map((s,i)=>[s,labels[i]])});
const pos=(x='x',y='y',label='',v=0)=>[num(x,label+' X',v),num(y,label+' Y',v)];
const size=(width=1920,height=1080)=>[count('width','너비',width,16,8192,'px'),count('height','높이',height,16,8192,'px')];
const fps=(key='fps')=>num(key,'프레임 속도',30,1,120,'fps',0.001);
const duration=(key='duration',seconds=5)=>num(key,'길이',seconds,0.01,36000,'초');
const mm=(key:string,title:string,v:number)=>num(key,title,v,0.01,10000,'mm');
const step=(id:string,params:Params={},menu=false):Step=>({id,params,...(menu?{menu:true}:{})});
const simple=(id:string,title:string,fields:Field[]=[],map?:(v:Values)=>Params):Recipe=>({id,title,fields,anchor:id,steps:v=>[step(id,map?map(v):v)]});
const chain=(id:string,title:string,description:string,fields:Field[],steps:(p:Values)=>Step[],anchor?:string):Recipe=>({id,title,description,fields,steps,anchor});
const point=(v:Values,x='x',y='y')=>[Number(v[x]),Number(v[y])];
const split=()=>simple('sequence.addEditAllTracks','모든 트랙 자르기');
function bodyName(value:Values[string]){
  const name=String(value??'').normalize('NFC').trim();
  if(!name||Array.from(name).length>100||/[\x00-\x1f\x7f]/.test(name))throw Error('부품 이름은 한 줄에 100자까지 쓸 수 있습니다.');
  return name;
}
function plate(p:Values){
  const l=+p.length,w=+p.width,h=+p.height,d=+p.diameter,m=+p.inset;
  if(m<=d/2||Math.min(w,l)<=2*m+d)throw Error('구멍끼리 겹치거나 외곽에 닿습니다. 가장자리 간격과 지름을 조정하세요.');
  return {l,w,h,d,m,holes:[[m,m],[l-m,m],[l-m,w-m],[m,w-m]]};
}
const plateFields=[mm('length','가로',80),mm('width','세로',50),mm('height','두께',4),mm('diameter','구멍 지름',5),mm('inset','가장자리에서 중심까지',8)];
const menu=(id:string,title:string):Recipe=>({id,title,fields:[],anchor:id,steps:()=>[step(id,{},true)]});
const adjustment=[num('brightness','밝기',10,-150,150,'',1),num('contrast','대비',8,-50,100,'',1)];
const caption=text('text','표시할 글자','제목',true);
// Use the drawing's own units. Accept two-column pastes from a spreadsheet.
function polygonVertices(raw:string){
  const rows=raw.trim().split(/\r\n?|\n/).filter(line=>line.trim());
  if(rows.length<3)throw Error('면적을 구하려면 꼭짓점을 세 개 이상 입력하세요.');
  return rows.map((row,i)=>{
    const values=row.trim().split(/\s*,\s*|\s+/);
    if(values.length!==2||values.some(v=>!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(v)||!Number.isFinite(Number(v)))) {
      throw Error((i+1)+'번째 줄에 X와 Y 좌표를 숫자로 입력하세요.');
    }
    return values.map(Number);
  });
}

export const recipes:Record<Tool,Recipe[]>={
  word:[
    chain('word.brief','A4 문서로 정리','새 문서에 제목과 본문, 아래쪽 페이지 번호를 채웁니다. 입력한 줄마다 문단을 만듭니다.',[
      text('title','제목','기획 회의록'),text('body','본문','일시  12월 20일 오후 2시\n장소  회의실\n\n논의 사항\n후속 작업',true),
      choice('margins','여백',['normal','moderate','narrow','wide'],['기본','보통','좁게','넓게'])],v=>[
        {...step('file.new',{template:'blank'}),suggestedTitle:String(v.title)},step('layout.size',{name:'A4'}),step('layout.margins',{preset:v.margins}),
        step('styles.apply',{style:'Title'}),step('text.insert',{text:v.title,raw:true}),step('text.newParagraph'),
        step('styles.apply',{style:'Normal'}),step('text.insert',{text:v.body,raw:true,paragraphs:true}),
        step('insert.pageNumber',{position:'bottom',align:'center'})
      ],'file.new'),
    simple('text.insert','문단 넣기',[text('text','문단','새 문단',true)],v=>({...v,raw:true,paragraphs:true})),
    simple('styles.apply','문단 스타일',[choice('style','스타일',['Heading1','Heading2','Heading3','Title','Subtitle','Normal','Quote'],['제목 1','제목 2','제목 3','제목','부제목','본문','인용'])]),
    simple('edit.find','본문 찾기',[literal('text','검색어','회의')]),
    simple('edit.replaceAll','문서 전체 바꾸기',[literal('text','찾을 표현','기존'),literal('with','바꿀 표현','수정'),{key:'matchCase',title:'대소문자 구별',value:false}]),
    simple('insert.pageNumber','쪽 번호 매기기',[choice('position','위치',['bottom','top','current'],['아래','위','커서 위치']),choice('align','정렬',['center','left','right'],['가운데','왼쪽','오른쪽'])]),
    simple('insert.header','머리글 넣기',[text('text','머리글','회의록')]),
    simple('layout.size','용지 선택',[choice('name','용지',['A4','A3','Letter','Legal'])]),
    simple('review.trackChanges','변경 내용 추적 전환'),simple('review.newComment','메모 추가',[text('text','내용','확인 부탁드립니다.',true)]),
    simple('review.nextChange','다음 변경으로 이동'),simple('review.acceptAndNext','적용 후 다음 변경 보기'),simple('review.rejectAndNext','거절 후 다음 변경 보기'),
    simple('review.wordCount','단어 수 확인'),simple('review.nextComment','다음 메모'),simple('review.resolveComment','메모 해결')
  ],
  grid:[
    simple('formulas.evaluate','셀을 바꾸지 않고 수식 계산',[literal('formula','계산할 수식','=SUM(B2:B3)')]),
    simple('formulas.evaluateFormula','수식 계산 과정 확인',[literal('formula','계산할 수식','=SUM(B2:B3)')]),
    simple('pageLayout.printArea','인쇄 영역 설정',[literal('range','셀 범위','A1:F20')]),
    simple('pageLayout.printTitles','인쇄할 때 행·열 반복',[
      choice('which','반복할 항목',['rows','cols','both'],['행','열','행과 열']),
      literal('rows','행 범위','1:1'),literal('cols','열 범위','A:A')
    ],v=>v.which==='both'?{rows:v.rows,cols:v.cols}:v.which==='rows'?{rows:v.rows}:{cols:v.cols}),
    simple('pageLayout.printGridlines','인쇄할 때 눈금선 표시',[{key:'on',title:'눈금선 인쇄',value:true}]),
    simple('pageLayout.printHeadings','인쇄할 때 행·열 머리글 표시',[{key:'on',title:'머리글 인쇄',value:true}]),
    chain('grid.report','표를 피벗 보고서와 차트로','표의 첫 열로 분류하고 두 번째 열을 합산합니다. 첫 행에 열 이름을 넣으세요. 새 통합 문서에 원본과 보고서를 함께 만듭니다.',
      [literal('data','엑셀에서 복사한 표','항목\t금액\n제작\t120000\n배송\t35000\n제작\t85000\n포장\t12000',true),text('title','차트 제목','항목별 합계'),
       choice('type','차트 종류',['column','bar','line','pie'],['세로 막대','가로 막대','선','원형'])],v=>{
        const raw=String(v.data),{data}=parseTable(new TextEncoder().encode(raw),raw.includes('\t'));
        if(data.headers.length<2||data.headers.length>26)throw Error('분류, 금액을 포함한 2~26열이 필요합니다.');
        const [category,value]=data.headers;
        if([data.headers,...data.rows].some(row=>row.some(cell=>/^\s*=/.test(cell))))throw Error('수식은 값으로 붙여 넣으세요.');
        const amounts=data.rows.map(([item,x,...rest],i)=>{
          const s=x.trim();
          if(!item.trim()||!/^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)||Math.abs(Number(s.replaceAll(',','')))>Number.MAX_SAFE_INTEGER)
            throw Error((i+2)+'행의 분류와 금액을 확인하세요.');
          return [item,Number(s.replaceAll(',','')),...rest];
        });
        const range='A1:'+String.fromCharCode(64+data.headers.length)+(amounts.length+1);
        return [{...step('file.new'),suggestedTitle:String(v.title)},step('range.setValues',{range:'A1',parse:false,values:[data.headers,...amounts]}),
          step('selection.set',{range}),step('home.autofitColumnWidth'),step('view.freezeTopRow'),
          step('insert.table',{range,header:true,name:'FolioData',style:'TableStyleMedium2'}),
          step('insert.pivotTable',{source:'FolioData',destination:'new',rows:[category],rowHeaderCaption:category,grandTotalCaption:'총합계',values:[{field:value,func:'sum',name:value+' 합계'}]}),
          step('insert.pivotChart',{type:v.type,title:v.title,at:'E3',width:550,height:340})];
      },'file.new'),
    simple('insert.pivotTable','피벗 테이블 만들기',[literal('rows','분류할 필드','항목'),literal('value','계산할 필드','금액'),
      choice('func','계산 방법',['sum','average','count','min','max'],['합계','평균','개수','최솟값','최댓값'])],v=>({rows:[v.rows],values:[{field:v.value,func:v.func}],destination:'new'})),
    simple('insert.chart','선택 범위로 차트',[text('title','제목','항목별 수치'),choice('type','종류',['column','bar','line','pie','doughnut','area','scatter','waterfall'],['세로 막대','가로 막대','선','원형','도넛','영역','분산형','폭포'])]),
    simple('insert.pivotChart','피벗 차트 만들기',[text('title','제목','요약')]),
    simple('selection.currentRegion','연결된 데이터 선택'),simple('insert.table','표로 만들기',[],()=>({header:true,style:'TableStyleMedium2'})),
    simple('view.freezeTopRow','첫 행 고정'),simple('view.freezeFirstColumn','첫 열 고정'),simple('view.freezePanes','틀 고정',[literal('cell','기준 셀','B2')]),
    simple('home.autofitColumnWidth','열 너비 자동 맞춤'),simple('home.autofitRowHeight','행 높이 자동 맞춤'),
    simple('cell.set','셀 내용 입력',[literal('cell','셀 주소','A1'),literal('input','내용','항목',true)]),
    simple('pivot.refresh','피벗 새로 고침'),simple('cell.toggleCheckbox','체크박스 전환')
  ],
  deck:[
    chain('deck.outline','개요로 발표 자료 만들기','각 # 제목을 새 슬라이드로, 그 아래 목록을 본문으로 배치합니다. 슬라이드 번호와 화면 전환도 함께 적용합니다.',[
      text('text','마크다운 개요','# 제안 배경\n- 현재 상황\n- 해결할 문제\n\n# 실행 계획\n- 담당자와 일정\n- 확인할 지표',true),
      choice('kind','화면 전환',['fade','none','push','wipe'],['페이드','없음','밀기','닦아내기']),count('duration','전환 시간',480,0,10000,'ms')],v=>{
        if(!/^#{1,6}\s+\S/m.test(String(v.text)))throw Error('슬라이드 제목 앞에 #과 공백을 넣으세요.');
        const outline=String(v.text).normalize('NFC');
        const korean=(outline.match(/\p{Script=Hangul}/gu)?.length??0)>(outline.match(/\p{Letter}/gu)?.length??0)/2;
        return [{...step('file.new',{blank:true,size:[960,540]}),suggestedTitle:/^#{1,6}[ \t]+(.+?)\s*$/m.exec(outline)?.[1]},step('slide.fromOutline',{text:outline,markdown:true}),
          ...(korean?[step('format.languageAll',{lang:'ko-KR'})]:[]),
          step('slide.first'),step('design.headerFooter',{slideNumber:true,hideOnTitle:true,all:true}),
          step('transition.set',{kind:v.kind,duration:v.duration}),step('transition.applyAll')];
      },'file.new'),
    simple('slide.new','제목과 본문 슬라이드 추가',[text('title','제목','제목'),text('body','본문','첫 번째 항목',true)],v=>({...v,layout:'titleAndContent'})),
    simple('slide.notes','발표자 노트',[text('text','노트','발표 내용을 입력하세요.',true)]),
    simple('slide.duplicate','슬라이드 복제'),simple('slide.hide','슬라이드 숨기기 전환'),
    simple('design.slideSize','화면 비율',[choice('preset','비율',['widescreen','standard'],['와이드 16∶9','표준 4∶3']),choice('orientation','방향',['landscape','portrait'],['가로','세로'])],v=>({...v,scale:'ensureFit'})),
    simple('design.background','배경 색상',[color('#f4f8ff'),{key:'all',title:'모두 적용',value:false}]),
    simple('design.headerFooter','모든 슬라이드에 번호와 바닥글',[text('footerText','바닥글','발표 자료'),{key:'hideOnTitle',title:'제목 슬라이드 제외',value:true}],
      v=>({...v,all:true,slideNumber:true,footer:true})),
    simple('transition.set','화면 전환 효과',[choice('kind','효과',['fade','morph','push','split','reveal','wipe','none'],['페이드','모핑','밀기','나누기','나타내기','닦아내기','없음']),count('duration','길이',480,0,10000,'ms')]),
    simple('transition.applyAll','모든 장에 전환 적용'),
    simple('animation.set','선택 개체에 애니메이션',[choice('effect','효과',['fade','appear','fly','zoom','wipe','spin','pulse'],['페이드','나타내기','날아오기','확대','닦아내기','회전','맥박'])]),
    simple('animation.preview','애니메이션 미리 보기'),simple('slide.first','첫 장으로'),simple('slide.last','마지막 장으로')
  ],
  pdf:[
    simple('page.blank','빈 PDF 만들기',[mm('width','너비',210),mm('height','높이',297),count('count','페이지 수',1,1,500)]),
    chain('page.copyRange','페이지 추출','지정한 구간만 새 PDF로 엽니다. 원본은 그대로 둡니다.',[count('first','시작 페이지',1,1,1000000),count('last','끝 페이지',1,1,1000000)],v=>{
      if(+v.first>+v.last)throw Error('끝 페이지를 확인하세요.');
      return [step('page.copyRange',v)];
    },'page.copyRange'),
    chain('page.compareCopy','두 PDF의 본문 차이 표시','현재 파일과 직전에 연 다른 PDF의 텍스트 차이를 새 PDF에 주석으로 표시합니다.',[],()=>[step('page.compareCopy')],'page.compareCopy')
  ],
  light:[
    chain('light.balance','사진 밝기와 색감 보정','보정 전 상태를 버전으로 남긴 뒤 사진에 적용합니다. 원본 픽셀은 보존합니다.',[
      num('exposure','노출',.2,-5,5,'EV'),num('contrast','대비',10,-100,100,'',1),
      num('highlights','밝은 영역',-25,-100,100,'',1),num('shadows','어두운 영역',20,-100,100,'',1),
      num('vibrance','생동감',10,-100,100,'',1),num('clarity','명료도',5,-100,100,'',1)
    ],v=>[step('version.create'),step('develop.set',{values:{
      'light.exposure':v.exposure,'light.contrast':v.contrast,'light.highlights':v.highlights,
      'light.shadows':v.shadows,'color.vibrance':v.vibrance,'effects.clarity':v.clarity}})],'develop.set'),
    simple('develop.auto','자동 보정'),simple('view.beforeAfterSplit','보정 전후 비교'),
    simple('develop.wb','화이트 밸런스',[choice('mode','광원',['auto','asShot','daylight','cloudy','shade','tungsten','fluorescent','flash'],
      ['자동','촬영 시 설정','태양광','흐림','그늘','백열등','형광등','플래시'])]),
    simple('develop.adjust','노출 증감',[num('delta','노출 변화',.3,-5,5,'EV')],v=>({control:'light.exposure',delta:v.delta})),
    simple('crop.aspect','사진 비율로 자르기',[choice('aspect','비율',['1x1','4x5','5x7','4x3','16x9','3x2','9x16','original','free'],
      ['정사각형','4 × 5','5 × 7','4 × 3','16 × 9','3 × 2','9 × 16','원본','자유'])],
      v=>({aspect:String(v.aspect).includes('x')?String(v.aspect).split('x').map(Number):v.aspect,orientation:'given'})),
    simple('crop.set','수평 맞추기',[num('angle','각도',0,-45,45,'°',.1)]),
    simple('develop.autoBwMix','흑백 자동 변환'),simple('photo.rotateLeft','왼쪽으로 회전'),simple('photo.rotateRight','오른쪽으로 회전'),
    simple('photo.rate','별점 매기기',[count('rating','별점',5,0,5),{key:'advance',title:'다음 사진으로',value:true}]),
    simple('photo.label','색상 분류',[choice('label','분류',['red','yellow','green','blue','purple','none'],['빨강','노랑','초록','파랑','보라','없음'])]),
    simple('photo.pick','사진 선택 표시'),simple('photo.virtualCopy','원본을 공유하는 가상 사본',[text('name','사본 이름','대안')]),
    simple('version.create','보정 버전 남기기',[text('name','버전 이름','첫 보정')]),
    simple('develop.copy','보정 복사'),simple('develop.paste','보정 붙여넣기'),simple('library.selectAll','현재 목록의 사진 모두 선택'),
    {...simple('develop.sync','선택 사진에 보정 동기화'),description:'여러 장을 선택하면 현재 사진의 보정값을 나머지 사진에 복사합니다.'},
    {...simple('develop.matchExposure','선택 사진의 노출 맞추기'),description:'촬영 정보가 있는 사진을 두 장 이상 선택하세요. 현재 사진을 기준으로 노출을 맞춥니다.'},simple('view.zoomFit','화면에 맞추기'),simple('view.zoom100','원본 크기')
  ],
  vector:[
    chain('vector.pass','행사 입장권 그리기','960 × 360 아트보드에 편집 가능한 제목과 일정, 색상 띠를 그립니다.',
      [text('title','행사명','겨울 기획전'),text('note','날짜와 장소','12월 20일   오후 2시   ·   전시실'),text('serial','입장권 번호','01'),
       color('#152b50','ink','배경'),color('#ffd272','accent','강조색')],v=>{
        const title=String(v.title),note=String(v.note),serial=String(v.serial??'01');
        if(!serial.trim()||[...serial].length>16||/[\x00-\x1f\x7f]/.test(serial))throw Error('입장권 번호는 한 줄 16자까지 입력하세요.');
        if([...title].length>32||[...note].length>65||/[\r\n]/.test(title+note))throw Error('행사명은 32자, 날짜와 장소는 65자까지 한 줄로 입력하세요.');
        const label=(text:string,x:number,y:number,size:number,color:string)=>step('text.create',{text,x,y,size,color,font:bundledFamily});
        const fill=(color:string)=>[step('paint.setFill',{color}),step('paint.setStroke',{none:true})];
        return [step('file.new',{width:960,height:360,units:'Pixels',name:title}),
          step('shape.rectangle',{x:0,y:0,width:960,height:360}),...fill(String(v.ink)),
          step('shape.rectangle',{x:784,y:0,width:176,height:360}),...fill(String(v.accent)),
          step('shape.star',{cx:872,cy:125,radius1:59,radius2:30,points:12}),...fill(String(v.ink)),
          step('shape.ellipse',{x:851,y:104,width:42,height:42}),...fill(String(v.accent)),
          label('초대권     /     '+serial,60,80,24,String(v.accent)),label(title,56,191,Math.min(76,Math.floor(660/[...title].length)),'#ffffff'),
          label(note,60,289,Math.min(30,Math.floor(654/[...note].length)),'#ffffff'),
          label('1인',840,289,35,String(v.ink)),step('select.none'),step('view.fitArtboard')];
      },'file.new'),
    simple('file.new','새 아트보드',[...size(960,540)],v=>({...v,units:'Pixels'})),
    simple('shape.rectangle','둥근 사각형',[...pos(),...size(280,160),num('radius','모서리 반지름',18,0,4096,'pt')]),
    simple('shape.ellipse','타원 그리기',[...pos(),...size(160,160)]),
    simple('shape.star','별 그리기',[...pos('cx','cy','중심',120),count('points','꼭짓점',5,3,100),num('radius1','바깥 반지름',90,1,8192,'pt'),num('radius2','안쪽 반지름',45,1,8192,'pt')]),
    simple('shape.polygon','다각형 그리기',[...pos('cx','cy','중심',120),count('sides','변 개수',6,3,100),num('radius','반지름',80,1,8192,'pt')]),
    simple('text.create','한글 글자 넣기',[caption,...pos('x','y','',80),count('size','글자 크기',40,1,1000,'pt'),color('#142f51')],v=>({...v,font:bundledFamily})),
    simple('text.setText','선택 글자 바꾸기',[caption]),simple('type.createOutlines','글자를 윤곽선으로'),
    simple('paint.setFill','채우기 색상',[color('#2050a2')]),simple('paint.setStroke','선 색상',[color('#0b173b')]),
    simple('object.rotate','개체 회전',[num('angle','반시계 방향',45,-360,360,'°')]),
    simple('object.align','아트보드에 맞춰 정렬',[choice('horizontal','가로',['center','left','right'],['가운데','왼쪽','오른쪽']),
     choice('vertical','세로',['center','top','bottom'],['가운데','위쪽','아래쪽'])],v=>({...v,to:'artboard'})),
    simple('object.group','선택 개체 묶기'),simple('view.fitArtboard','아트보드 전체 보기')
  ],
  fig:[
    chain('fig.cover','행사 홍보 카드 만들기','배경, 행사명, 일정과 장소를 한 프레임에 정리합니다. 글과 도형을 따로 고칠 수 있습니다.',
      [text('title','행사명','겨울 디자인 워크숍'),text('date','일정','12월 20일   오후 2시'),text('location','장소','1층 전시실'),
       text('group','주최','디자인 연구소'),color('#173354','color','배경'),color('#9aeee2','accent','강조색'),
       choice('ratio','출력 비율',['square','story','wide'],['정사각형 1080 × 1080','세로 1080 × 1920','가로 1600 × 900'])],v=>{
        const w=v.ratio==='wide'?1600:1080,h=v.ratio==='story'?1920:v.ratio==='wide'?900:1080;
        const glyphs=(t:unknown)=>Array.from(String(t)).reduce((n,c)=>n+(/^[ -~]$/.test(c)?.61:1),0);
        const fg=(hex:unknown)=>{
          const rgb=[1,3,5].map(i=>parseInt(String(hex).slice(i,i+2),16)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
          return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722>.179?'#101826':'#ffffff';
        };
        const ink=fg(v.color);
        const line=(name:string,value:unknown,y:number,maxSize:number,fill=ink,x=80,width=w-160)=>{
          const fontSize=Math.min(maxSize,Math.floor(width/Math.max(1,glyphs(value))));
          if(fontSize<22)throw Error(name+' 문구를 줄여 주세요.');
          return step('text.create',{parent:'@frame',name,text:value,x,y,width,props:{fill,fontFamily:bundledFamily,fontSize}});
        };
        const circle=(name:string,x:number,y:number,d:number,fill:unknown)=>step('shape.ellipse',{parent:'@frame',name,x,y,width:d,height:d,props:{fill}});
        const center=w-(v.ratio==='wide'?300:270),mid=Math.round(h*.31);
        const y=Math.max(mid+160,h-426);
        return [step('frame.create',{name:v.title,width:w,height:h,props:{fill:v.color}}),
          circle('바깥 원',center-198,mid-198,396,v.accent),circle('안쪽 원',center-124,mid-124,248,v.color),
          circle('작은 원',center-320,mid-90,126,v.accent),
          line('주최',v.group,70,35,ink,80,w-710),
          step('shape.rectangle',{parent:'@frame',name:'구분선',x:80,y:y-24,width:84,height:10,props:{fill:v.accent}}),
          line('행사명',v.title,y,100),
          line('일정',v.date,h-210,46),
          line('장소',v.location,h-130,36),
          step('select.set',{ids:['@frame']}),step('view.zoomSelection')];
      },'frame.create'),
    simple('frame.create','화면 프레임 만들기',[text('name','이름','화면'),...size(390,844)]),
    simple('frame.addBeside','옆에 화면 복제'),simple('frame.swapOrientation','가로와 세로 바꾸기'),
    simple('shape.rectangle','사각형',[...pos(),...size(320,80),color('#246794')],v=>({x:v.x,y:v.y,width:v.width,height:v.height,props:{fill:v.color}})),
    simple('text.create','텍스트 레이어',[caption,...pos(),num('size','글자 크기',32,4,512,'px'),color('#153354')],v=>({text:v.text,x:v.x,y:v.y,props:{fontSize:v.size,fontFamily:bundledFamily,fill:v.color}})),
    simple('fill.set','채우기 색',[color('#17887d')]),
    simple('layout.add','자동 배치',[choice('direction','방향',['vertical','horizontal','grid'],['세로','가로','격자'])]),
    simple('layout.fixSweep','간격을 정수 픽셀로 정리'),
    simple('component.create','컴포넌트 만들기'),simple('view.zoomSelection','선택한 프레임에 맞추기'),
    simple('view.zoomFit','화면에 맞추기'),simple('proto.present','프로토타입 재생'),
    simple('design.audit','디자인 점검',[choice('scope','범위',['page','selection','document'],['현재 페이지','선택한 개체','전체 문서'])]),
    simple('select.sameFill','같은 채우기 색 선택'),simple('select.sameFont','같은 글꼴 선택')
  ],
  material:[
    chain('material.finish','재질 한 번에 만들기','기본색, 노멀, 거칠기, 금속성, 높이, 주변광 차폐를 연결한 편집 가능한 그래프를 만듭니다.',
      [text('name','재질 이름','새 재질'),color('#b48459','color','기본색'),num('roughness','거칠기',.28,0,1),num('metallic','금속성',.85,0,1),
        choice('size','출력 해상도',['512','1024','2048','256'],['512 px','1,024 px','2,048 px','256 px'])],v=>{
        // In the pinned material template, the first, third and fourth uniform nodes feed these outputs.
        // PBR scalar channels are linear data, while the base colour field uses sRGB.
        const gray=(n:number)=>({t:'color',v:[n,n,n,1]});
        const tone=(id:number,value:unknown)=>step('graph.node.param',{id,param:'color',value});
        return [step('file.new',{name:v.name,size:+v.size,template:'pbr'}),tone(1,String(v.color)),tone(5,gray(+v.roughness)),tone(7,gray(+v.metallic))];
      },'file.new'),
    simple('file.new','노드 그래프 추가',[text('name','이름','재질'),choice('template','기본 구성',['pbr','empty','atomics'],['재질 출력','빈 그래프','기초 노드 예시']),
      choice('size','해상도',['512','256','1024','2048'])],v=>({...v,size:+v.size})),
    simple('graph.size','재질 해상도',[choice('width','가로',['512','256','1024','2048','4096']),choice('height','세로',['512','256','1024','2048','4096'])],
      v=>({width:+v.width,height:+v.height})),
    simple('graph.seed','무늬 바꾸기',[count('seed','시드',23,0,1000000)]),
    simple('graph.comment.add','주석 붙이기',[text('text','주석','재질 출력',true),...pos()],v=>({text:v.text,at:point(v)})),
    simple('graph.frame.add','노드 묶기',[text('title','영역 이름','표면 처리')]),
    simple('graph.rename','그래프 이름 변경',[text('name','이름','새 재질')]),
    simple('graph.align','선택 노드 정렬',[choice('mode','정렬',['left','right','top','bottom','hcenter','vcenter','hdistribute','vdistribute'],['왼쪽','오른쪽','위','아래','가로 중앙','세로 중앙','가로 간격','세로 간격'])]),
    simple('view.3d.frame','3D 화면에 맞춤'),simple('view.3d.resetCamera','시점 초기화'),
    simple('edit.duplicate','선택 노드 복제'),simple('edit.duplicateWithoutLinks','연결 없이 복제')
  ],
  design:[
    chain('design.brochure','A4 안내지 만들기','문서, 제목, 본문, 2단 안내선을 함께 만듭니다. 글상자와 색 띠를 따로 편집할 수 있습니다.',
      [text('title','제목','행사 안내'),text('body','본문','일시와 장소를 입력하세요.',true),color('#215b9c'),count('pages','페이지 수',1,1,250)],v=>[
        step('file.new',{preset:'A4',intent:'print',pages:v.pages,facingPages:false,title:v.title,margins:48}),
        step('layout.createGuides',{columns:2,columnGutter:18,fitTo:'margins'}),
        step('frame.create',{rect:[48,44,158,51],content:'unassigned'}),step('object.color',{color:v.color}),
        step('frame.create',{rect:[48,78,545,148],content:'text',text:v.title}),
        step('officer.story',{text:v.title}),step('type.char',{attrs:{size:30,fontFamily:bundledFamily}}),
        step('frame.create',{rect:[48,168,545,765],content:'text',text:v.body}),
        step('officer.story',{text:v.body}),step('type.char',{attrs:{size:13,fontFamily:bundledFamily}}),
        step('text.exitToFrame'),step('view.fitPage')
      ],'file.new'),
    simple('file.new','새 인쇄 문서',[choice('preset','용지',['A4','A5','A3','Letter','Legal']),count('pages','페이지',1,1,500),count('columns','단 수',1,1,10),{key:'facingPages',title:'마주 보는 페이지',value:false}]),
    simple('layout.pages.insert','페이지 추가',[count('count','추가할 페이지',1,1,500)]),
    simple('layout.createGuides','단과 격자 안내선',[count('rows','행',2,0,60),count('columns','열',3,0,60),num('gap','간격',12,0,500,'pt')],v=>({rows:v.rows,columns:v.columns,rowGutter:v.gap,columnGutter:v.gap,fitTo:'margins'})),
    simple('preflight.run','인쇄 전 점검',[count('minPpi','최소 해상도',200,1,2400,'ppi')]),
    simple('frame.create','글상자 그리기',[text('text','내용','제목',true),...pos('x','y','시작',48),count('width','너비',360,1,8192,'pt'),count('height','높이',120,1,8192,'pt')],v=>({content:'text',text:v.text,rect:[v.x,v.y,+v.x+ +v.width,+v.y+ +v.height]})),
    simple('object.color','색 지정',[choice('target','구분',['fill','stroke'],['채우기','선']),color('#2466ab')]),
    simple('object.opacity','투명도와 혼합',[num('opacity','불투명도',80,0,100,'%'),choice('blend','혼합',['normal','multiply','screen'],['표준','곱하기','스크린'])],v=>({...v,opacity:+v.opacity/100})),
    simple('object.cornerOptions','모서리 모양',[choice('shape','모양',['rounded','bevel','inset','none'],['둥글게','경사','안쪽','직각']),num('size','크기',8,0,720,'pt')]),
    simple('type.char','글꼴과 크기',[literal('fontFamily','글꼴',bundledFamily),num('size','크기',14,1,1000,'pt')],v=>({attrs:v})),
    simple('layout.marginsAndColumns','페이지 여백과 단',[num('margins','여백',42,0,1200,'pt'),count('columns','단 수',2,1,20),num('gutter','단 간격',12,0,500,'pt')]),
    simple('view.screenMode','페이지 보기',[choice('mode','화면',['preview','normal','bleed'],['미리 보기','일반','재단 여백'])]),
    simple('document.inspect','문서 정보')
  ],
  ani:[
    chain('ani.fly','움직이는 제목','현재 장면에 제목 레이어를 추가합니다. 위치와 불투명도를 바꾸는 키프레임을 만들고 멈추는 구간까지 설정합니다.',
      [text('text','제목','새로운 시작'),count('frames','길이',36,6,600,'프레임'),count('size','글자 크기',64,6,512,'px'),color('#2459c4'),num('rise','이동 거리',80,-2048,2048,'px')],v=>{
        const end=Math.max(2,Math.round((+v.frames-1)*.65));
        return [step('timeline.goto',{frame:0}),step('layer.new',{name:String(v.text).slice(0,32)}),
          step('text.create',{text:v.text,font:bundledFamily,color:v.color,size:v.size}),
          step('timeline.create_motion_tween',{frame:0}),step('timeline.resize_span',{frames:v.frames,frame:0}),
          step('motion.set_key',{property:'alpha',value:0,frame:0}),step('motion.set_key',{property:'alpha',value:100,frame:end}),
          step('officer.rise',{distance:v.rise,end}),step('motion.set_ease',{easing:'QuadOut',frame:0}),
          step('timeline.goto',{frame:end})];
      }),
    simple('doc.set_stage','스테이지 설정',[...size(1280,720),fps(),color('#ffffff','background','배경색')]),
    simple('text.create','글자 넣기',[text('text','글자','새로운 시작',true),num('size','크기',48,4,1000,'px'),color('#193455')],v=>({...v,font:bundledFamily})),
    simple('timeline.insert_keyframe','키프레임 추가',[],()=>({advance:true})),
    simple('timeline.insert_frame','프레임 늘리기',[count('count','추가할 프레임',12,1,600)]),
    simple('timeline.resize_span','프레임 구간 길이',[count('frames','길이',24,1,3600,'프레임')]),
    simple('timeline.goto','프레임 이동',[count('frame','프레임 번호',1,1,100000)],v=>({frame:+v.frame-1})),
    simple('timeline.create_motion_tween','모션 트윈 만들기'),
    simple('timeline.create_shape_tween','모양 트윈 만들기'),
    simple('motion.set_ease','속도 곡선 지정',[choice('easing','곡선',['QuadOut','QuadIn','QuadInOut','Linear','ElasticOut'],['감속','가속','가속 후 감속','일정한 속도','탄성'])]),
    simple('motion.set_key','속성 키프레임',[choice('property','속성',['x','y','rotation','scale_x','scale_y','alpha'],['가로 위치','세로 위치','회전','가로 배율','세로 배율','불투명도']),num('value','값',100)]),
    simple('layer.new','새 레이어',[text('name','이름','레이어')]),
    simple('layer.rename','레이어 이름 바꾸기',[text('name','이름','배경')]),
    simple('element.translate','선택한 요소 이동',[...pos('dx','dy','이동량')]),
    simple('element.set_fill','채우기 색 변경',[color('#256bcc')]),
    ...['rect','ellipse'].map((shape,i)=>simple('draw.'+shape,i?'타원 그리기':'사각형 그리기',
      [...pos('x','y','시작',80),count('w','너비',200),count('h','높이',160),color('#327ecc','fill')],v=>({...v,object:true}))),
    simple('camera.add','장면에 카메라 추가 또는 선택'),
    {...simple('camera.set','카메라 이동과 확대',[num('zoom','확대율',120,5,2000,'%'),...pos('dx','dy','이동')]),
      description:'카메라가 없는 장면은 먼저 ‘장면에 카메라 추가 또는 선택’을 실행하세요.'},
    simple('doc.info','장면 정보')
  ],
  cad:[
    simple('layerstate.save','도면층 상태 저장',[text('name','상태 이름','기본 배치')]),
    simple('layerstate.restore','도면층 상태 복원',[text('name','저장한 상태 이름','기본 배치')]),
    chain('drawing','새 도면','밀리미터 단위의 빈 도면을 새 탭에 엽니다.',[],()=>[step('officer.drawing')]),
    simple('line','두 점으로 선 그리기',[...pos('x','y','시작'),...pos('endX','endY','끝',50)],v=>({points:[point(v),point(v,'endX','endY')]})),
    simple('circle','중심과 반지름으로 원 그리기',[...pos('x','y','중심'),num('radius','반지름',10,0.001,1e5,'',0.001)],v=>({center:point(v),radius:v.radius})),
    simple('rectang','직사각형 그리기',[...pos(),mm('width','너비',80),mm('height','높이',50)],v=>({p1:point(v),p2:[+v.x+ +v.width,+v.y+ +v.height]})),
    simple('zoom.extents','도면 전체 보기'),
    simple('dist','두 점 사이 거리 재기',[...pos('x','y','시작'),...pos('endX','endY','끝',50)],v=>({p1:point(v),p2:point(v,'endX','endY')})),
    simple('area','면적과 둘레 재기',[literal('vertices','꼭짓점 좌표 (한 줄에 X, Y)','0, 0\n120, 0\n120, 80\n0, 80',true)],v=>({points:polygonVertices(String(v.vertices))})),
    chain('cad.plate','치수와 구멍이 있는 판 도면','외곽선과 네 개의 구멍, 가로·세로 치수를 그리고 전체를 화면에 맞춥니다. 현재 도면 단위를 사용합니다.',plateFields.filter(f=>f.key!=='height'),p=>{
      const {l,w,d,holes}=plate({...p,height:1});
      return [step('rectang',{p1:[0,0],p2:[l,w]}),...holes.map(center=>step('circle',{center,radius:d/2})),
        step('dimlinear',{p1:[0,0],p2:[l,0],at:[l/2,-10]}),step('dimlinear',{p1:[0,0],p2:[0,w],at:[-10,w/2]}),step('zoom.extents')];
    },'rectang'),
    simple('text','위치에 문자 넣기',[caption,...pos(),mm('height','글자 높이',3)],v=>({at:point(v),height:v.height,text:v.text})),
    simple('layer.new','새 도면층 만들기',[text('name','도면층 이름','치수선'),{key:'current',title:'현재 도면층으로 설정',value:true}]),
    simple('dimlinear','두 점 사이 치수 넣기',[...pos('x','y','시작'),...pos('endX','endY','끝',50),...pos('a','b','치수선',-10)],v=>({p1:point(v),p2:point(v,'endX','endY'),at:point(v,'a','b')})),
    simple('move','선택 개체 이동',[...pos('x','y','이동량',10)],v=>({delta:point(v)})),
    simple('arrayrect','선택 개체를 격자로 복제',[count('rows','행 수',2,1,50),count('cols','열 수',3,1,50),num('rowSpacing','세로 간격',20),num('colSpacing','가로 간격',20)]),
    simple('osnap','개체 스냅 전환'),simple('grid','격자 전환'),simple('zoom.in','도면 확대'),simple('zoom.out','도면 축소'),
  ],
  solid:[
    simple('solid.box','직육면체 만들기',[mm('length','가로',80),mm('width','세로',50),mm('height','높이',12)]),
    simple('solid.cylinder','원기둥 만들기',[mm('radius','반지름',10),mm('height','높이',20)]),
    simple('solid.sphere','구 만들기',[mm('radius','반지름',15)]),
    chain('solid.plate','나사 구멍이 있는 장착판','빈 설계에 판을 만들고 모서리 네 곳을 관통시킵니다. 각 작업은 설계 이력에서 편집할 수 있습니다.',[text('bodyName','부품 이름','장착판'),...plateFields],p=>{
      const {l,w,h,d,holes}=plate(p);
      return [step('solid.box',{length:l,width:w,height:h,corner:[0,0,0],body_name:bodyName(p.bodyName)}),...holes.map(pt=>step('solid.cylinder',{base:[...pt,0],radius:d/2,height:h,operation:'cut'})),step('view.home')];
    },'solid.box'),
    simple('body.rename','부품 이름 바꾸기',[literal('body','현재 이름','장착판'),text('name','새 이름','장착판 보강형')],v=>({body:bodyName(v.body),name:bodyName(v.name)})),
    simple('browser.visibility','부품 표시 또는 숨기기',[literal('body','부품 이름','장착판'),choice('state','표시 상태',['show','hide'],['표시','숨김'])],v=>({items:[bodyName(v.body)],visible:v.state==='show'})),
    simple('view.home','모델 전체 보기'),simple('view.fit','선택 영역에 맞추기'),
    simple('sketch.create','스케치 시작',[choice('plane','기준 평면',['XY','XZ','YZ'])]),
    simple('sketch.rectangle.two_point','사각 스케치',[...pos(),mm('width','너비',60),mm('height','높이',40)],v=>({p0:point(v),p1:[+v.x+ +v.width,+v.y+ +v.height]})),
    simple('sketch.circle.center','원 스케치',[...pos('x','y','중심'),mm('radius','반지름',15)],v=>({center:point(v),radius:v.radius})),
    simple('sketch.finish','스케치 마치기'),simple('solid.extrude','프로파일 돌출',[num('distance','돌출 거리',10,-10000,10000,'mm')]),
    simple('view.top','위에서 보기'),simple('view.front','정면 보기'),simple('view.right','오른쪽 보기'),simple('view.isometric','등각 보기'),
    simple('document.inspect','부피·면적과 크기 측정',[],()=>({measure:true})),
    simple('document.units','표시 단위 바꾸기',[choice('units','단위',['mm','cm','m','in','ft'])])
  ],
  film:[
    chain('film.assemble','가져온 클립으로 시퀀스 만들기','프로젝트의 영상·사진·오디오를 목록 순서대로 새 시퀀스에 놓습니다. 별도로 선택하거나 끌 필요가 없습니다.',[],()=>[step('officer.sequence')]),
    split(),simple('playhead.set','재생 위치 이동',[num('seconds','처음부터',1,0,36000,'초',.001)]),
    simple('captions.add','현재 위치에 자막 넣기',[caption,duration('durationSeconds',3)]),
    simple('file.newSequence','시퀀스 만들기',[text('name','이름','새 시퀀스'),...size(),fps()]),
    chain('film.splitAt','지정한 초에서 모두 자르기','지정한 위치로 이동하고 모든 트랙에서 클립을 분할합니다.',[num('seconds','자르는 위치',1,.001,36000,'초',.001)],v=>[step('playhead.set',v),step('sequence.addEditAllTracks')],'playhead.set'),
    simple('graphics.newText','제목 그래픽 넣기',[caption,num('size','글자 크기',64,4,1024,'px'),duration('seconds',3)],
      v=>({...v,font:bundledFamily,newClip:true})),simple('sequence.snap','맞추기 전환'),
    {...simple('timeline.setTrack','트랙 동기화 잠금',[choice('kind','종류',['V','A'],['영상','오디오']),
        count('number','트랙 번호',1,1,999),choice('mode','동기화 잠금',['lock','unlock'],['설정','해제'])],
        v=>({track:String(v.kind)+v.number,syncLock:v.mode==='lock'})),
      description:'빈 구간을 닫을 때 이 트랙도 함께 움직일지 정합니다. 잠금을 해제한 트랙은 현재 위치에 남습니다.'},
    {...simple('sequence.closeGap','빈 구간 닫기'),description:'선택한 빈 구간을 닫습니다. 선택하지 않으면 지정한 범위 안의 빈 구간을 모두 닫습니다.'},
    simple('markers.add','마커 추가',[text('name','이름','확인')],v=>({...v,target:'program'})),
    simple('markers.markIn','시작점 지정',[],()=>({target:'program'})),simple('markers.markOut','끝점 지정',[],()=>({target:'program'})),
    simple('sequence.addTracks','트랙 추가',[count('video','영상 트랙',1,0,16),count('audio','오디오 트랙',1,0,16)]),
    simple('file.newBin','미디어 폴더 만들기',[text('name','폴더 이름','소스')]),
    simple('playhead.prevEdit','이전 편집점으로'),simple('playhead.nextEdit','다음 편집점으로'),simple('playhead.start','맨 앞으로'),simple('playhead.end','맨 뒤로')
  ],
  effect:[
    simple('comp.new','컴포지션 만들기',[text('name','이름','새 컴포지션'),...size(),fps('frameRate'),duration()]),
    simple('layer.newText','텍스트 레이어',[caption,num('size','글자 크기',80,1,1000,'px')]),
    simple('layer.newSolid','단색 배경',[text('name','이름','배경'),color('#193455')]),
    simple('time.set','시간 이동',[num('time','위치',1,0,36000,'초',.001)]),
    simple('prop.addKey','불투명도 키프레임 추가',[
      num('time','컴포지션 시점',1,0,36000,'초',.001),num('value','불투명도',100,0,100,'%',.01)
    ],v=>({path:'transform/opacity',time:+v.time,timeBase:'comp',value:+v.value})),
    simple('prop.get','시점별 레이어 속성 확인',[
      choice('property','속성',['transform/opacity','transform/position','transform/rotation','transform/scale','text/sourceText'],['불투명도','위치','회전','크기 비율','텍스트']),
      num('time','컴포지션 시점',1,0,36000,'초',.001)
    ],v=>({path:String(v.property),time:+v.time})),
    simple('comp.workArea','작업 영역 지정',[
      num('start','시작',0,0,36000,'초',.001),num('end','끝',2,0,36000,'초',.001)
    ],v=>{
      if(+v.start>=+v.end)throw Error('끝 시점을 시작보다 뒤로 지정하세요.');
      return {start:+v.start,end:+v.end};
    }),
    simple('comp.addMarker','컴포지션 마커 추가',[num('time','시점',1,0,36000,'초',.001),text('comment','메모','자막 확인')]),
    chain('effect.title','제목 화면 만들기','새 컴포지션에 단색 배경과 가운데 정렬한 제목을 넣습니다.',[caption,...size(),color('#173762'),duration()],v=>[
      step('comp.new',{width:v.width,height:v.height,name:String(v.text).slice(0,80),duration:v.duration,frameRate:30}),
      step('layer.newSolid',{name:'배경',color:v.color}),
      step('layer.newText',{text:v.text,position:[+v.width/2,+v.height/2],size:Math.max(12,Math.round(+v.height/12)),justify:'center',fill:'#ffffff'})
    ],'comp.new'),
    simple('layer.newAdjustment','조정 레이어 추가'),simple('layer.newCamera','카메라 추가'),simple('layer.newLight','조명 추가'),
    simple('layer.new3dPrimitive','3D 도형 추가',[choice('kind','도형',['cube','sphere','cylinder','torus','cone','plane'],['정육면체','구','원기둥','도넛','원뿔','평면'])]),
    simple('time.previousFrame','이전 프레임'),simple('time.nextFrame','다음 프레임'),simple('view.zoomIn','확대'),simple('view.zoomOut','축소')
  ],
  sound:[
    simple('transport.toggle','재생 · 멈춤'),simple('transport.rtz','처음으로'),
    simple('track.new','트랙 만들기',[text('name','트랙 이름','음성'),choice('format','채널',['mono','stereo'],['모노','스테레오']),choice('kind','종류',['audio','aux','master','midi','instrument'],['오디오','보조 입력','마스터','MIDI','악기']),count('count','트랙 수',1,1,32)]),
    simple('mix.volume','트랙 음량',[num('db','음량',-3,-144,12,'dB',.1)]),simple('view.zoom_fit','전체 파형 보기'),
    chain('sound.podcast','대화 녹음용 트랙 구성','진행자와 게스트용 모노 트랙, 배경음용 스테레오 트랙을 만듭니다.',[text('host','진행자','진행자'),text('guest','게스트','게스트'),text('bg','배경음','배경 음악')],v=>
      ['host','guest','bg'].map(k=>step('track.new',{name:v[k],kind:'audio',format:k==='bg'?'stereo':'mono'})),'track.new'),
    simple('mix.mute','트랙 음소거 전환'),simple('mix.solo','선택 트랙만 듣기'),simple('edit.separate','현재 위치에서 분리'),simple('edit.trim_to_selection','선택 구간만 남기기'),
    simple('clip.gain','클립 음량 조절',[num('delta_db','변경량',-3,-60,30,'dB',.1)]),
    simple('transport.rewind','뒤로 이동',[duration('seconds',5)]),simple('transport.fast_forward','앞으로 이동',[duration('seconds',5)]),simple('view.zoom_in','파형 확대'),simple('view.zoom_out','파형 축소')
  ],
  photo:[
    simple('select.editInQuickMaskMode','빠른 마스크 켜기·끄기'),
    simple('select.saveSelection','선택 영역을 새 채널로 저장',[text('name','채널 이름','선택 영역')]),
    simple('select.loadSelection','채널에서 선택 영역 불러오기',[text('channel','채널 이름','선택 영역')]),
    simple('layer.arrange.sendToBack','레이어를 맨 뒤로 보내기'),
    simple('layer.newAdjustmentLayer.brightnessContrast','밝기·대비 조정 레이어',adjustment),
    simple('layer.duplicate','레이어 복제'),
    simple('layer.removeBackground','피사체만 남기기'),
    simple('image.imageSize','비율로 크기 변경',[num('percent','원본 대비',50,1,400,'%',.1),choice('resample','보간 방식',['bicubic','lanczos','nearest','bilinear'],['쌍삼차','란초스','가장 가까운 픽셀','쌍선형'])]),
    simple('image.imageRotation.90cw','오른쪽으로 90°'),
    simple('file.new','새 캔버스',[text('name','이름','새 이미지'),...size(),choice('background','배경',['transparent','white','black'],['투명','흰색','검은색']),count('resolution','해상도',96,1,1200,'ppi')]),
    simple('type.create','한글 글자 레이어',[caption,...pos('x','y','기준점',72),num('size','글자 크기',36,1,1024,'pt'),color('#173354')],
      v=>({...v,font:bundledFamily,name:String(v.text).split('\n')[0].slice(0,80)})),
    chain('photo.pop','원본을 보존하는 색감 보정','밝기·대비와 색조·채도를 각각 별도 조정 레이어로 만듭니다.',[...adjustment,num('saturation','채도',12,-100,100,'',1)],v=>[
      step('layer.newAdjustmentLayer.brightnessContrast',{brightness:v.brightness,contrast:v.contrast}),
      step('layer.newAdjustmentLayer.hueSaturation',{saturation:v.saturation})
    ],'layer.newAdjustmentLayer.brightnessContrast'),
    simple('layer.new.layer','새 레이어',[text('name','레이어 이름','레이어')]),
    simple('layer.new.group','새 레이어 그룹',[text('name','그룹 이름','그룹')]),
    simple('layer.renameLayer','레이어 이름 바꾸기',[text('name','이름','편집본')]),
    simple('layer.newAdjustmentLayer.exposure','노출 조정 레이어',[num('exposure','노출',.5,-20,20,'EV'),num('gamma','감마',1,.01,9.99)]),
    simple('layer.newAdjustmentLayer.hueSaturation','색조·채도 조정 레이어',[num('hue','색조',0,-180,180,'°',1),num('saturation','채도',10,-100,100,'',1),num('lightness','명도',0,-100,100,'',1)]),
    simple('layer.newAdjustmentLayer.blackWhite','흑백 조정 레이어'),
    simple('image.adjustments.invert','색상 반전'),simple('image.autoTone','자동 톤'),simple('image.autoContrast','자동 대비'),simple('image.autoColor','자동 색상'),
    simple('image.crop','좌표로 자르기',[count('x','왼쪽',0,0,300000,'px'),count('y','위쪽',0,0,300000,'px'),...size(256,256)]),
    simple('image.trim','투명한 여백 잘라내기',[],()=>({basedOn:'transparent'})),
    simple('image.imageRotation.90ccw','왼쪽으로 90°'),simple('image.imageRotation.180','180° 회전'),
    simple('image.imageRotation.flipCanvasHorizontal','좌우 반전'),simple('image.imageRotation.flipCanvasVertical','상하 반전'),
    simple('filter.blur.gaussianBlur','가우시안 흐림',[num('radius','반경',3,.1,256,'px',.1)]),
    simple('filter.sharpen.unsharpMask','선명하게',[count('amount','강도',50,1,500,'%'),num('radius','반경',1,.1,100,'px',.1),count('threshold','임곗값',0,0,255)]),
    simple('tools.setColors','전경색과 배경색',[color('#163368','foreground','전경색'),color('#ffffff','background','배경색')]),
    menu('edit.freeTransform','자유 변형'),menu('view.fitOnScreen','화면에 맞추기'),menu('view.actualPixels','실제 픽셀 보기')
  ],
  texture:[
    chain('texture.start','기본 모델로 시작','새 탭에서 첫 붓질 전에 모델과 해상도를 고르세요.',[
      choice('mesh','모델',['sphere','cube','rounded_cube','cylinder','torus','plane','material_ball'],['구','정육면체','모서리가 둥근 상자','원기둥','도넛','평면','재질 미리보기 구']),
      choice('resolution','텍스처 해상도',['1024','512','2048'],['1,024 px','512 px','2,048 px'])
    ],v=>[step('officer.mesh',{mesh:v.mesh,resolution:Number(v.resolution)})]),
    simple('layer.add.fill','채우기 레이어',[text('name','이름','표면'),color('#487aaf'),num('roughness','거칠기',.45,0,1),num('metallic','금속성',0,0,1)]),
    simple('layer.add.paint','페인트 레이어',[text('name','레이어 이름','붓칠')]),
    simple('tool.select','페인팅 도구 고르기',[choice('tool','도구',['paint','eraser','projection','polygonFill','smudge','clone','colorPicker','path'],['브러시','지우개','투영','다각형 채우기','문지르기','복제','색상 추출','경로'])]),
    simple('viewport.frame','모델 전체 보기'),
    chain('texture.coat','금속 바탕과 도색 레이어 만들기','바탕 재질과 덧칠할 레이어를 분리하고 브러시를 선택합니다.',[color('#c9af82'),num('roughness','거칠기',.32,0,1)],v=>[
      step('layer.add.fill',{name:'금속 바탕',metallic:1,...v}),step('layer.add.paint',{name:'표면 도색'}),step('tool.select',{tool:'paint'})
    ],'layer.add.fill'),
    simple('layer.duplicate','선택 레이어 복제'),simple('layer.visible','레이어 표시 전환'),
    simple('layer.blend','레이어 불투명도',[count('amount','불투명도',80,0,100,'%')],v=>({channel:'all',opacity:+v.amount/100})),
    simple('layer.add.group','레이어 그룹',[text('name','이름','그룹')]),simple('camera.add','현재 시점 저장',[text('name','시점 이름','정면')]),
    simple('camera.orbit','시점 회전',[num('dx','좌우',30,-360,360,'°'),num('dy','상하',0,-90,90,'°')]),
    simple('camera.view.front','정면 보기'),simple('camera.view.top','위에서 보기'),simple('camera.view.right','오른쪽 보기'),
    simple('camera.orthographic','직교 투영'),simple('camera.perspective','원근 투영')
  ]
};
export function valuesOf(fields:Field[]){
  return Object.fromEntries(fields.map(field=>[field.key,field.options?field.value:recipeSample(field.value)])) as Values;
}
export function validateFields(fields:Field[],input:Values):Values{
  const v:Values={};
  for(const f of fields){
    const value=input[f.key];
    if(typeof f.value==='number'){
      const n=Number(value);
      if(value===''||!Number.isFinite(n)||n<(f.min??-Infinity)||n>(f.max??Infinity)||(f.step===1&&!Number.isInteger(n)))
        throw Error(f.title+' 범위를 확인하세요.');
      v[f.key]=n;
    }else if(typeof f.value==='boolean')v[f.key]=!!value;
    else{
      const raw=String(value??'').trim();
      const s=f.displayText?composeHangul(raw):raw;
      if(!s||s.length>4000||f.options&&!f.options.some(([k])=>s===k)||f.color&&!/^#[0-9a-f]{6}$/i.test(s))throw Error(f.title+' 입력값을 확인하세요.');
      v[f.key]=s;
    }
  }
  return v;
}

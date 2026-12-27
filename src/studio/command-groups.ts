import type {Command} from './bridge';
import type {Tool} from './catalog';

// The category is also a filter and a search term. Use stable menu names where
// available, and the command family for entries without a native menu.
function groups(labels:Record<string,string>){
  const table=new Map<string,string>();
  for(const [label,keys] of Object.entries(labels)){
    for(const key of keys.split(' '))table.set(key,label);
  }
  return table;
}
const common=groups({
  '홈':'home','앱':'app desktop','파일':'file','편집':'edit editing clipboard cut','보기':'view display','창':'window tabgroup',
  '도움말':'help learn updates','기록':'history journal','문서':'doc document docinfo','프로젝트':'project projects',
  '도구':'tool tools utilities quickcalc','가져오기':'import','내보내기':'export publish webexport','인쇄':'print prepress',
  '화면':'ui interface','작업 영역':'workspace','확대·축소':'zoom','패널':'panels panel','탐색':'navigation browser explorer',
  '설정':'settings options pref prefs preferences config setup','단축키':'shortcuts shortcutset','도구 모음':'toolbar quickaccesstoolbar',
  '제목 표시줄':'titlebar','상태 표시줄':'statusbar','모양':'appearance','검색':'find','맞춤법':'spelling dictionary',
  '리소스':'resource assets devresource package','라이브러리':'library libraries','폴더':'folder','버전':'version branch',
  '속성':'properties info metadata','공유':'share collab activity','자동화':'automation automate macro',
  '스크립트':'script scriptui python','플러그인':'plugin plugins addon','동작':'action actions actionset','명령':'command commands',
  '에이전트':'agent agents','성능':'perf diagnostics cache engine','작업':'jobs','대화 상자':'dialog widget',
  '개발 도구':'dev developer devmode codeconnect','접근성':'a11y','사전 설정':'preset presets template templates',
  '그리기':'draw','페인팅':'paint','브러시':'brush','필터':'filter svgfilter','효과':'effect effects',
  '이미지':'image','사진':'photo','오리기':'crop','보정':'adjustment adjustments','현상':'develop raw',
  '지도':'map','키워드':'keyword','앨범':'album albums','얼굴':'face faces','프로필':'profile profiles',
  '노이즈 제거':'denoise','색수차 제거':'aidefringe','부분 보정':'local spot redeye','렌즈':'lens lensblur',
  '기하 보정':'geometry','전후 비교':'beforeafter','이미지 추적':'imagetrace','흐림':'focus',
  '레이어':'layer layers layercomp','채널':'channel alpha','마스크':'mask masks','색상':'color colors colortheme pointcolor recolor',
  '색상 견본':'swatch swatches','그레이디언트':'gradient','패턴':'pattern','투명도':'transparency','고급 개체':'smart',
  '유동화':'liquify','복제':'clonesource','선택':'select selection magicwand','선택 창':'selectionpane',
  '개체':'object item instance element','도형':'shape shaper shapebuilder','도형 서식':'shapeformat formatshape',
  '그림':'picture picturerightclickmenu','그림 서식':'pictureformat','비디오 서식':'videoformat',
  '경로':'path paths pathfinder','벡터':'vector conceptvector','심볼':'symbol','원근':'perspective','변형':'transform warp',
  '선':'stroke strokestyle','채우기':'fill livepaint contentfill','정렬':'align','배치':'arrange place anchored stack',
  '대지':'artboard','연결':'links link hyperlink connector','레이아웃':'layout responsive liquid fit',
  '캔버스':'canvas','안내선':'guide','격자':'grid','분할':'slice segment','프레임':'frame frames','노드':'node',
  '측정':'measure measurementlog','주석':'annotation','메모':'comment comments note notes','검토':'review changes compare',
  '문자':'type text ink retype wordart','글꼴':'font fonts','서식':'format','스타일':'style charstyle parastyle graphicstyle objectstyle',
  '본문':'story article','목록':'list','목차':'toc index','쪽':'page pages','구역':'section','책':'book',
  '머리글과 바닥글':'headerfooter','각주':'footnote','미주':'endnote','참조':'references xref citations bookmark',
  '표':'table','표 디자인':'tabledesign','표 레이아웃':'tablelayout','차트':'chart chartdesign','개요':'outlining',
  '디자인':'design designsystem','삽입':'insert','페이지 레이아웃':'pagelayout','편지':'mailings','셀':'cell range',
  '수식':'formulas equation math','데이터':'data dataset xml','피벗 테이블':'pivot pivottableanalyze pivottabledesign slicer',
  '양식':'form button','서명':'sign','보호':'protect redact','문자 인식':'ocr','읽기':'reading',
  '슬라이드':'slide','슬라이드 쇼':'slideshow show','슬라이드 마스터':'slidemaster handoutmaster notesmaster',
  '전환':'transition transitions','애니메이션':'animation animations animationpane anim tween','다이어그램':'diagramdesign smartartdesign',
  '키프레임':'keys ease','뼈대':'bone puppet','모션':'motion','타임라인':'timeline','클립':'clip','미디어':'media mediabrowser mediacache',
  '시퀀스':'sequence','소스':'source footage','재생 헤드':'playhead','마커':'markers','다중 카메라':'multicam',
  '자막':'captions transcript','그래픽':'graphics graphicsandtitles','오디오':'audio sound essentialsound audiosuite','영상':'video',
  '트리밍':'trim','색 보정':'lumetri lut scopes','트랙':'track','재생':'transport playback','믹싱':'mix','믹서':'mixer clipmixer meters',
  '세션':'session','이벤트':'event events','제어':'control','미디':'midi','음성':'tts','컴포지션':'comp composition',
  '렌더링':'render renderscene','렌더 대기열':'renderqueue','속성 편집':'prop essential','시간':'time','카메라':'camera',
  '로토스코핑':'roto objectmatte','스케치':'sketch','표면':'surface','솔리드':'solid body','메시':'mesh',
  '구성 요소':'component occurrence','기준 형상':'construct','결합':'joint','판금':'sheet sheetmetal','매개변수':'parameters',
  '플라스틱':'plastic','조립':'assembly contact explode parts weldments','모델':'model 3dmodel','3D 보기':'3d threed 3dview',
  '수정':'modify modify2','검사':'inspect analysis','도면':'drawing','치수':'dimension','뷰포트':'viewport',
  '재질':'material','셰이더':'shader','텍스처':'texture textureset','베이크':'bake baking','그래프':'graph','모드':'mode',
  '장면':'scene','배열':'array','보관함':'snippet conveyor','간격':'line gap flex','앵커':'anchor','하이픈 넣기':'hyphenation',
  '편집기':'editor storage','곡선':'curve curves','병합':'merge','카탈로그':'catalog','표준':'standards','최적화':'optimize',
  '카운트':'count','이동':'move','점군':'pointcloud','스포이트':'eyedropper','특성':'attributes','투명도 병합':'flattener',
  '웹 그래픽':'svginteractivity css','PDF 문서':'pdf','가져오기 설정':'importmatches',
  '보드':'board','프로토타입':'proto','변수':'variable variables expr condition','상태':'state states','태그':'label labels',
});
const solid=groups({
  '용접':'weld','케이블 경로':'route','동력 전달':'gear pulley','굽힘 주석':'bendnote','설계 메모':'designnotes',
  '조립':'assemble','표시 및 주석':'markup','선택 세트':'namedselection','작업 탭':'tab','부품 생성':'generator',
});
const cad=groups({
  '이미지':'pasteimage imageframe imagepositionlock','도면층':'layer layers layerstate laymcur layon laythw vplayer','치수 스타일':'dimstyle',
  '치수':'dimdisassociate dimtedit dimedit dimoverride dimconstraint dclinear','주석':'leader qleader mleaderedit annoupdate annovisible',
  '블록':'blocks block blockspalette minsert wblock wblockpick attdisp eattext attout attin blocklibrary blocklibraries blocklibimport refedit bsave bsaveas bclose',
  '해치':'hatch hatchgenerateboundary hatchpick','외부 참조':'xref attach imageattach xclipframe','도면 비교':'compare compareclose compareexport',
  '구속조건':'constraints constraintinfer geomconstraint','좌표계':'ucs ucsicon','뷰포트':'vports mview mspace pspace',
  '보기':'pan dview 3dorbit display menubar','파일':'whohas purge','수정':'array arrayclose reverse grip chprop change',
  '정렬':'draworder texttofront','그룹':'groups group groupedit','선택':'selectsimilar qselect pickstyle aideselect selectioncycling',
  '편집':'undo mredo oops','선 종류':'linetype ltscale lwdisplay','설정':'reinit units getvar sysvars qpmode transparencydisplay',
  '표':'pastetable tablestyle tabledit tableexport datalinkupdate','제도':'ortho snap polar otrack dynmode isodraft isoplane osnap',
  '출력':'pagesetup plot plotwindow plottermanager','측정':'measuregeom count countlist counttable',
  '개체':'entities shapes usage loops texts','스크립트':'lisp',
});

export function commandGroup(tool:Tool,command:Pick<Command,'id'|'menu'>){
  const prefix=command.id.split('.')[0];
  const raw=command.menu[0]?.trim().normalize('NFC')||'';
  if(/[가-힣]/.test(raw))return raw;
  for(const name of [raw.split('>')[0],prefix]){
    const key=name.toLowerCase().replace(/[\s_&-]/g,'');
    if(tool==='grid'&&key==='sheet')return '시트';
    if(tool==='solid'&&solid.has(key))return solid.get(key)!;
    if(tool==='cad'&&cad.has(key))return cad.get(key)!;
    if(common.has(key))return common.get(key)!;
  }
  return '기타';
}


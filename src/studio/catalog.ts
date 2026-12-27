export const tools = {
  word:{title:'문서 교정',tag:'서식 · 검토',color:'#285b9c',symbol:'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h5',engine:'WordCraft',formats:'docx dotx doc odt ott fodt rtf txt md html',tip:'변경 내용 추적과 스타일 도구로 교정한 뒤 사본을 저장하세요.',info:'문단 서식, 검토와 조판 작업을 할 수 있습니다. 서식이 복잡한 파일은 저장 전 출력본을 확인하세요.'},
  grid:{title:'데이터 분석',tag:'피벗 · 차트',color:'#237151',symbol:'M3 4h18v16H3z M3 9h18 M9 4v16 M12 16v-2m3 2v-5m3 5v-3',engine:'GridCraft',formats:'xlsx csv tsv xls xlsb ods',tip:'분석할 영역을 선택한 뒤 피벗 테이블과 차트를 만드세요.',info:'CSV 또는 통합 문서를 열어 데이터를 정리하고 분석합니다. CSV와 TSV 출력은 현재 시트의 값만 포함합니다.'},
  deck:{title:'슬라이드 디자인',tag:'마스터 · 효과',color:'#ae512e',symbol:'M3 3h18v13H3z M12 16v5 M8 21l4-3 4 3 M9 6l6 4-6 3z',engine:'DeckCraft',formats:'pptx potx ppsx deckcraft',tip:'슬라이드 마스터를 바꾸면 여러 장의 디자인을 한꺼번에 조정할 수 있습니다.',info:'슬라이드와 마스터, 발표자 노트를 편집하고 배포할 자료를 내보내세요.'},
  pdf:{title:'PDF 검토',tag:'비교 · 페이지 추출',color:'#af3743',symbol:'M4 3h11v5 M4 3v14h4 M9 8h11v13H9z M12 12h5 M12 16h5',engine:'PdfCraft',formats:'pdf',tip:'원본과 수정본을 차례로 연 뒤 본문 차이 표시를 실행하세요.',info:'파일 두 개를 열고 수정본에서 비교하세요. 본문 차이를 새 PDF에 주석으로 남깁니다. 이미지나 스캔 문서는 별도로 확인하세요.'},
  photo: {title:'사진 편집', tag:'레이어 · 보정', color:'#18639c', symbol:'M3 6h18v13H3z M4 17l5-5 4 3 3-4 5 6 M14 9h1 M7 3h10', engine:'PhotoCraft', formats:'psd psb pcraft png jpg jpeg webp bmp gif tif tiff exr ora avif ico tga pdn kra krz xcf heic heif hif dng cr2 cr3 nef nrw arw pef orf rw2 raf hdr qoi svg svgz afdesign afphoto afpub psdt dds fits dpx dcm abr grd asl aco act ase', tip:'V 이동  ·  B 브러시  ·  T 문자  ·  편집 → 자유 변형', info:'저장하면 레이어를 유지한 편집 원본이 만들어집니다. PSD, PNG, JPEG는 내보내기에서 선택하세요.'},
  film: {title:'영상 편집', tag:'컷 · 타임라인', color:'#8151b0', symbol:'M3 5h18v14H3z M4 9h16 M6 5l2 4m3-4 2 4m3-4 2 4 M10 12l4 2-4 2z', engine:'FilmCraft', formats:'fcproj fcpkg mp4 m4v mov webm mkv avi mxf mp3 wav m4a aac flac ogg png jpg jpeg srt vtt',tip:'Space 재생  ·  I 시작점  ·  O 끝점  ·  C 자르기  ·  V 선택',info:'왼쪽 아래의 소스 클립을 타임라인으로 끌어 시퀀스를 만드세요. 내보내기는 Export에서 시작합니다. FCPROJ는 편집 정보만 저장합니다. 원본도 함께 옮기려면 소스 포함을 선택하세요.'},
  solid:{title:'3D 설계',tag:'스케치 · 솔리드',color:'#246795',symbol:'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M8 4l9 5v4',engine:'SolidCraft',formats:'sc solidcraft step stp iges igs stl obj 3mf gltf glb ply dxf svg',tip:'스케치 → 치수 지정 → 돌출  ·  휠 확대  ·  Esc 도구 종료',info:'평면에서 스케치를 닫은 뒤 돌출(Extrude)로 입체를 만드세요. 치수와 설계 이력은 SC에 저장하고, 인쇄용 메시나 교환용 형식은 Export로 내보내세요.'},
  cad:{title:'CAD 도면',tag:'도면 · 치수',color:'#246989',symbol:'M3 9h12v12H3z M6 15h6 M9 12v6 M3 3v3m0-1h12m0-2v3 M18 9h3m-1 0v12m-2 0h3',engine:'CADCraft',formats:'dwg dxf dwt dws',tip:'L 선  ·  C 원  ·  TR 자르기  ·  Esc 취소  ·  ⇧+스크롤 평행 이동',info:'하단 명령줄에 LINE, CIRCLE, OFFSET 등의 명령을 입력할 수 있습니다. 설계도를 주고받으려면 DXF로 저장하세요.'},
  texture:{title:'3D 페인팅',tag:'재질 · 텍스처',color:'#117467',symbol:'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M8 10v9m-5-7 9 5 M16 16l5-3',engine:'TextureCraft',formats:'tcraft obj glb gltf fbx png jpg jpeg hdr exr dae usd usda usdc usdz abc ply stl tga tif tiff bmp webp tcmat mcmat mcraft',tip:'메시를 열고 재질을 고른 뒤 브러시로 칠하세요.',info:'UV가 있는 모델을 사용하세요. 외부 텍스처를 참조하는 파일은 모델과 이미지가 함께 들어 있는 GLB로 준비하는 편이 좋습니다.'},
  effect:{title:'모션 그래픽',tag:'합성 · 키프레임',color:'#6442a1',symbol:'M3 7h5l4 5-4 5H3 M12 12l5-5 5 5-5 5z M3 12h8',engine:'EffectCraft',formats:'ecproj ecpkg aepx aep png jpg jpeg psd mp4 mov webm wav svg',tip:'컴포지션을 만든 뒤 레이어와 키프레임을 추가하세요.',info:'Composition에서 크기와 재생 시간을 정합니다. 작업 이력은 ECPROJ로 저장하고 원본 미디어를 함께 보관하세요.'},
  sound:{title:'오디오',tag:'녹음 · 믹싱',color:'#9d5c17',symbol:'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',engine:'SoundCraft',formats:'scraftz scraft wav mp3 m4a aac flac ogg opus aiff aif mid midi',tip:'Space 재생·정지  ·  트랙에서 구간을 선택하고 믹서로 조절하세요.',info:'오디오 파일을 가져와 트랙에 놓으세요. 편집 세션과 믹싱한 결과물은 별도로 저장합니다.'},
  light:{title:'사진 현상',tag:'RAW · 원본 보존',color:'#25717a',symbol:'M3 5h18v14H3z M7 9h10 M7 15h10 M11 7v4 M15 13v4',engine:'LightCraft',formats:'olight dng cr2 cr3 nef nrw arw pef orf rw2 raf jpg jpeg png tif tiff webp heic heif avif jxl',tip:'사진을 여러 장 연 뒤 선택한 사진의 노출과 색을 조정하세요.',info:'보관하면 원본과 보정 기록이 함께 저장됩니다. 내보내기에서 완성 사진이나 보정값(XMP)을 꺼낼 수 있습니다.'},
  vector:{title:'벡터 드로잉',tag:'로고 · 일러스트',color:'#ad6116',symbol:'M4 4l15 5 2 8-4 4-8-2z M4 4l8 8 M12 12h2v2h-2z M9 19l10-10',engine:'VectorCraft',formats:'vectorcraft svg svgz ai eps pdf dxf png jpg jpeg webp',tip:'펜으로 경로 그리기  ·  직접 선택으로 앵커 편집',info:'로고와 아이콘을 만들고 SVG로 넘기세요. 편집 상태는 작업 보관함에 남길 수 있습니다.'},
  fig:{title:'화면 디자인',tag:'UI · 프로토타입',color:'#9e4d80',symbol:'M4 3h16v18H4z M4 8h16 M9 8v13 M13 12h3 M13 16h3',engine:'FigCraft',formats:'figcraft fig sketch svg png jpg jpeg',tip:'프레임을 만들고 요소를 배치해 화면을 연결하세요.',info:'프레임, 컴포넌트, 오토 레이아웃을 편집하고 시안을 그림이나 PDF로 내보내세요.'},
  design:{title:'편집 디자인',tag:'책자 · 페이지',color:'#44659f',symbol:'M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4z M12 6v15 M7 9h2 M7 13h2 M15 9h2 M15 13h2',engine:'DesignCraft',formats:'designcraft indd idml',tip:'페이지에 텍스트 프레임과 그림을 배치하세요.',info:'여러 페이지로 구성된 브로슈어와 책자를 조판하고 PDF, EPUB, PPTX로 내보낼 수 있습니다.'},
  ani:{title:'애니메이션',tag:'프레임 · 트윈',color:'#7745a2',symbol:'M3 4h18v16H3z M3 16h18 M10 7l5 3-5 3z M8 16v4 M16 16v4',engine:'AniCraft',formats:'anicraft fla xfl svg png jpg jpeg wav mp3',tip:'타임라인에서 프레임을 늘리고 키프레임을 추가하세요.',info:'장면에 요소를 배치하고 시간에 따른 움직임을 만드세요. PNG와 SVG는 현재 프레임, GIF와 APNG는 애니메이션을 저장합니다.'},
  material:{title:'재질 제작',tag:'노드 · PBR',color:'#347b47',symbol:'M3 4h7v6H3z M14 14h7v6h-7z M10 7h5v4h2v3 M4 17h10 M6 15v4',engine:'MaterialCraft',formats:'mcraft sbs mcmat png jpg jpeg tif tiff exr',tip:'노드를 연결하고 출력에 이름을 지정하세요.',info:'절차적 재질을 만들고 MCMAT로 3D 페인팅에 넘기거나 재질 맵을 ZIP으로 묶을 수 있습니다.'},
} as const;
export type Tool = keyof typeof tools;
export const ids = Object.keys(tools) as Tool[];
export function extension(name:string) {return name.includes('.') ? name.slice(name.lastIndexOf('.')+1).toLowerCase():'';}
// Hide legacy project suffixes in captions only. Storage and format dispatch use the full name.
const projectFormats=new Set(ids.flatMap(id=>tools[id].formats.split(' ')).filter(format=>/craftz?$/.test(format)));
export function projectLabel(name:string) {
  const dot=name.lastIndexOf('.');
  return dot>0&&projectFormats.has(extension(name))?name.slice(0,dot):name;
}
export function toolFor(name:string):Tool|undefined{
  const ext=extension(name);
  if(['docx','pptx','xlsx','hwp','hwpx','pdf','md','txt','csv'].includes(ext))return;
  if(['html','htm','rtf','odt','doc','xls','xlsb','tsv','ods'].includes(ext))return;
  if(['svg','svgz','ai','eps'].includes(ext))return 'vector';
  if(ext==='mcraft')return 'material';
  if(['dng','cr2','cr3','nef','nrw','arw','pef','orf','rw2','raf'].includes(ext))return 'light';
  if(['obj','gltf','glb'].includes(ext))return 'solid';
  if(['dxf','dwg'].includes(ext))return 'cad';
  if(['wav','mp3','m4a','aac','flac','ogg'].includes(ext))return 'sound';
  return ids.find(id=>tools[id].formats.split(' ').includes(ext));
}
export const documentTools:Tool[]=['word','grid','deck','pdf'];
export function studioChoices(documents=false) {
  const order:Tool[]=documents?documentTools:['photo','light','vector','fig','design','film','ani','effect','sound','cad','solid','material','texture'];
  return order.map(id=>{
    const tool=tools[id];
    return `<button type="button" data-studio="${id}" title="${tool.title} · ${tool.tag}"><svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="${tool.color}" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${tool.symbol}"/></svg><span><strong>${tool.title}</strong><small>${tool.tag}</small></span></button>`;
  }).join('');
}

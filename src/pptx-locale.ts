import { pptxAdditionalLabels, pptxOptionLabels, pptxParameterLabels } from './pptx-korean.ts';

/** Folio's UI vocabulary; document text and serialized PPTX data are untouched. */
export const pptxKo: Readonly<Record<string, string>> = {
  ...pptxAdditionalLabels,
  'File':'파일', 'Edit':'편집', 'View':'보기', 'Insert':'삽입', 'Format':'서식', 'Arrange':'정렬', 'Tools':'도구', 'Help':'도움말',
  'Home':'홈', 'Draw':'그리기', 'Design':'디자인', 'Transitions':'전환', 'Animations':'애니메이션', 'Slide Show':'슬라이드 쇼', 'Review':'검토', 'Record':'녹화',
  'Shape Format':'도형 서식', 'Picture Format':'그림 서식', 'Table Design':'표 디자인', 'Table Layout':'표 레이아웃', 'Chart Design':'차트 디자인',
  'Video Format':'비디오 서식', 'Audio Format':'오디오 서식', 'Playback':'재생', 'Graphics Format':'그래픽 서식',
  'New':'새 문서', 'New Presentation':'새 프레젠테이션', 'Open':'열기', 'Open .pptx':'PPTX 열기', 'Save':'저장', 'Save As':'다른 이름으로 저장',
  'Save a Copy':'사본 저장', 'Save as .pptx':'PPTX 저장', 'Saved .pptx':'PPTX를 저장했습니다', 'Save failed':'저장 실패', 'Open failed':'열기 실패',
  'Opened':'열었습니다', 'Unsaved changes':'저장하지 않은 변경', 'AutoSave':'자동 저장', 'More Commands':'더 많은 명령', 'Language':'언어',
  'Search (⌘?)':'명령 검색 (⌘?)', 'Search every command (⌘?)':'모든 명령 검색 (⌘?)', 'Search':'검색', 'Command palette':'명령 검색',
  'Undo':'실행 취소', 'Redo':'다시 실행', 'Undo (Ctrl+Z)':'실행 취소 (Ctrl+Z)', 'Redo (Ctrl+Y)':'다시 실행 (Ctrl+Y)',
  "Can't Undo":'실행 취소할 내용 없음', "Can't Repeat":'다시 실행할 내용 없음', 'Repeat':'다시 실행', 'Undo Paragraph Style':'문단 서식 취소', 'Repeat Preview':'미리 보기 반복',
  'Cut':'잘라내기', 'Copy':'복사', 'Paste':'붙여넣기', 'Paste and Match Formatting':'서식에 맞춰 붙여넣기', 'Paste Special':'선택하여 붙여넣기',
  'Clipboard':'클립보드', 'Select All':'모두 선택', 'Duplicate':'복제', 'Delete':'삭제', 'Remove':'제거', 'Close':'닫기',
  'Find':'찾기', 'Find Next':'다음 찾기', 'Find Previous':'이전 찾기', 'Advanced Find':'상세 찾기', 'Replace':'바꾸기', 'Replace All':'모두 바꾸기',
  'Find what':'찾을 내용', 'Replace with':'바꿀 내용', 'Match case':'대소문자 구분', 'Whole words':'단어 단위로', 'Enter text to search':'찾을 내용을 입력하세요',
  'Find and replace':'찾기 및 바꾸기', 'Find text':'찾을 내용', 'Only the starting slide':'처음 선택한 슬라이드만', 'Match':'검색 결과',
  'No matches':'일치하는 내용이 없습니다.', 'Previous match':'이전 찾기', 'Next match':'다음 찾기', 'Current match':'현재 검색 결과',
  'Replace match':'바꾸기', 'Replaced':'바꾼 개수', 'No text changed':'변경된 내용이 없습니다.',
  'Text could not be replaced':'내용을 바꾸지 못했습니다.',
  'Screenshot':'화면 캡처', 'Cameo':'카메오', 'Icons':'아이콘', 'Action':'동작', 'Text Box options':'텍스트 상자 옵션',
  'Header & Footer':'머리글 및 바닥글', 'Date & Time':'날짜 및 시간', 'Object':'개체', 'Equation':'수식',
  'Convert to SmartArt':'SmartArt로 변환', 'Set shape hyperlink':'도형에 하이퍼링크 추가', 'Set Shape Click Action':'도형 클릭 동작 설정',
  'Add Slide Comment':'슬라이드에 댓글 추가', 'Add slide text box':'텍스트 상자 추가',
  'Macros':'매크로', 'Macros (VBA) do not run in this editor.':'이 편집기에서는 VBA 매크로를 실행할 수 없습니다.',
  'The current slide is not in a section.':'현재 슬라이드는 구역에 속하지 않습니다.',
  'Paste and Match Formatting pastes into text being edited.':'텍스트를 편집할 때 주변 서식에 맞춰 붙여넣습니다.',
  'The icon library is not available here.':'이 편집기에서는 아이콘 모음을 사용할 수 없습니다.',
  'Recording is not available in the browser.':'이 환경에서는 녹화할 수 없습니다.',
  'SmartArt is not supported by the library yet.':'현재 SmartArt 편집은 지원하지 않습니다.',
  'Slide zoom is not supported by the library yet.':'현재 슬라이드 확대/축소 링크는 지원하지 않습니다.',
  'Embedded OLE objects are not supported by the library yet.':'현재 OLE 개체 삽입은 지원하지 않습니다.',
  'Equations are not supported by the library yet.':'현재 수식 삽입은 지원하지 않습니다.',
  'Previous Themes':'이전 테마', 'Next Themes':'다음 테마', 'More Themes':'테마 더 보기',
  'This theme has no variants.':'이 테마는 다른 스타일이 없습니다.', 'Standard Theme':'표준 테마', 'Classic Theme':'클래식 테마',
  'Legacy Theme':'이전 버전 테마', 'Red':'빨강', 'Green':'초록', 'Blue':'파랑', 'Violet':'보라', 'Design Suggestions':'디자인 추천',
  'Learn More':'자세히 보기',
  'Morph':'모핑', 'Fade':'페이드', 'Push':'밀어내기', 'Wipe':'닦아내기', 'Split':'나누기', 'Transition Styles':'전환 효과',
  'Entrance Effects':'나타내기 효과', 'Appear':'나타내기', 'Blinds':'블라인드', 'Checkerboard':'바둑판',
  'Dissolve In':'녹아 나타내기', 'Fly In':'날아오기', 'Peek In':'살짝 나타내기', 'Next {name} gallery':'다음 {name}',
  'Previous {name} gallery':'이전 {name}', 'Animation Painter':'애니메이션 복사',
  'Motion paths are not supported by the library yet.':'현재 이동 경로 편집은 지원하지 않습니다.',
  'Triggers are not supported by the library yet.':'현재 트리거 편집은 지원하지 않습니다.',
  'Rehearse with Coach':'발표 코치와 연습', 'Rehearse with Coach needs an online service.':'발표 코치는 온라인 서비스가 필요합니다.',
  'Set Up Slide Show':'슬라이드 쇼 설정', 'Live subtitles need an online service.':'실시간 자막은 온라인 서비스가 필요합니다.',
  'Subtitle Settings':'자막 설정',
  'New Slide':'새 슬라이드', 'Duplicate Slide':'슬라이드 복제', 'Delete Slide':'슬라이드 삭제', 'Hide Slide':'슬라이드 숨기기',
  'Double-click to add title':'두 번 눌러 제목 입력', 'Double-click to add subtitle':'두 번 눌러 부제목 입력',
  'Slides':'슬라이드', 'Slide':'슬라이드', 'Slide {n}':'슬라이드 {n}', 'Slide {n} of {count}':'{count}장 중 {n}장', 'Untitled slide':'제목 없는 슬라이드',
  'Section':'구역', 'Add Section':'구역 추가', 'Remove Section':'구역 제거', 'Rename Section':'구역 이름 바꾸기', 'Untitled Section':'제목 없는 구역',
  'Layout':'레이아웃', 'Reset':'초기화', 'Reset Slide':'슬라이드 초기화', 'Slide Layout':'슬라이드 레이아웃', 'Apply':'적용', 'Apply to All':'모두 적용',
  'Apply To Defaults':'기본값에 적용', 'Cancel':'취소', 'OK':'확인', 'Yes':'예', 'No':'아니요', 'Done':'완료', 'Back':'뒤로', 'Next':'다음', 'Previous':'이전',
  'Normal':'기본 보기', 'Slide Sorter':'여러 슬라이드 보기', 'Notes Page':'노트 페이지', 'Outline View':'개요 보기', 'Reading View':'읽기 보기',
  'Presenter View':'발표자 보기', 'Presentation Views':'프레젠테이션 보기', 'Presentation views':'프레젠테이션 보기', 'Master Views':'마스터 보기',
  'Master':'마스터', 'Slide Master':'슬라이드 마스터', 'Handout Master':'유인물 마스터', 'Notes Master':'노트 마스터', 'Close Master View':'마스터 보기 닫기',
  'Insert Slide Master':'슬라이드 마스터 삽입', 'Insert Layout':'레이아웃 삽입', 'Insert Placeholder':'개체 틀 삽입', 'Preserve':'유지',
  'Master Layout':'마스터 레이아웃', 'Background Styles':'배경 스타일', 'Hide Background Graphics':'배경 그래픽 숨기기',
  'Ribbon':'리본 메뉴', 'Expand ribbon':'리본 펼치기', 'Collapse ribbon':'리본 접기', 'Ruler':'눈금자', 'Guides':'안내선', 'Gridlines':'눈금선',
  'Grid and Guides':'눈금 및 안내선', 'Smart Guides':'맞춤 안내선', 'Snap to Grid':'눈금에 맞추기', 'Grid Options':'눈금 설정', 'Show':'표시',
  'Zoom':'확대/축소', 'Zoom In':'확대', 'Zoom Out':'축소', 'Fit to Window':'창에 맞추기', 'Fit slide to current window':'슬라이드를 현재 창에 맞추기',
  'Zoom percentage':'확대 비율', 'Zoom out (Ctrl+-)':'축소 (Ctrl+-)', 'Zoom in (Ctrl+=)':'확대 (Ctrl+=)', 'Fit (Ctrl+0)':'창에 맞추기 (Ctrl+0)',
  'Enter Full Screen':'전체 화면', 'Exit Full Screen':'전체 화면 종료', 'Window':'창', 'Print':'인쇄', 'Page Setup':'페이지 설정',
  'Compress pictures to reduce the size of this file.':'그림을 압축하여 파일 크기를 줄입니다.',
  'Picture Quality':'그림 품질', 'High Fidelity (Maximum ppi)':'최고 품질 (최대 해상도)',
  'Print (220 ppi)':'인쇄용 (220 ppi)', 'On-screen (150 ppi)':'화면용 (150 ppi)', 'Email (96 ppi)':'이메일용 (96 ppi)',
  'Use Original Quality':'원본 품질 유지', 'Delete cropped areas of pictures':'그림에서 잘려 나간 부분 삭제',
  'Apply to':'적용 대상', 'All pictures in this file':'이 파일의 모든 그림', 'Selected pictures only':'선택한 그림만',
  'Compressing pictures':'그림 압축 중', 'The presentation changed. Reopen Compress Pictures.':'프레젠테이션이 변경되었습니다. 그림 압축을 다시 열어 주세요.',
  'Properties':'속성', 'Compress Pictures':'그림 압축', 'Header and Footer':'머리글 및 바닥글', 'Date and Time':'날짜 및 시간', 'Slide Number':'슬라이드 번호',
  'Font':'글꼴', 'Font Family':'글꼴', 'Font Size':'글자 크기', 'Size':'크기', 'Color':'색상', 'Font Color':'글자 색', 'Text Color':'글자 색',
  'Bold':'굵게', 'Italic':'기울임', 'Underline':'밑줄', 'Strikethrough':'취소선', 'Superscript':'위 첨자', 'Subscript':'아래 첨자',
  'Increase Font Size':'글자 크기 키우기', 'Decrease Font Size':'글자 크기 줄이기', 'Grow Font':'글자 크기 키우기', 'Shrink Font':'글자 크기 줄이기',
  'Clear All Formatting':'모든 서식 지우기', 'Clear Formatting':'서식 지우기', 'Format Painter':'서식 복사', 'Change Case':'대소문자 바꾸기',
  'Text Highlight Color':'텍스트 강조 색', 'Character Spacing':'문자 간격', 'Paragraph':'문단', 'Bullets':'글머리 기호', 'Numbering':'번호 매기기',
  'Bullets and Numbering':'글머리 기호 및 번호', 'Increase List Level':'목록 수준 늘리기', 'Decrease List Level':'목록 수준 줄이기',
  'Increase Indent':'들여쓰기 늘리기', 'Decrease Indent':'들여쓰기 줄이기', 'Line Spacing':'줄 간격', 'Paragraph Spacing':'문단 간격',
  'Before':'앞', 'After':'뒤', 'Spacing':'간격', 'Indentation':'들여쓰기', 'Indent':'들여쓰기', 'Hanging':'내어쓰기', 'First line':'첫 줄',
  'Columns':'단', 'One Column':'1단', 'Two Columns':'2단', 'Three Columns':'3단', 'Text Direction':'텍스트 방향', 'Align Text':'텍스트 맞춤',
  'Alignment':'맞춤', 'Align Left':'왼쪽 맞춤', 'Align Right':'오른쪽 맞춤', 'Center':'가운데', 'Justify':'양쪽 맞춤', 'Distributed':'균등 분할',
  'Align Center':'가로 가운데 맞춤', 'Align Top':'위쪽 맞춤', 'Align Middle':'세로 가운데 맞춤', 'Align Bottom':'아래쪽 맞춤',
  'Distribute Horizontally':'가로 간격 동일하게', 'Distribute Vertically':'세로 간격 동일하게', 'Align to Slide':'슬라이드에 맞춤', 'Align Selected Objects':'선택 개체 맞춤',
  'Left':'왼쪽', 'Right':'오른쪽', 'Top':'위쪽', 'Bottom':'아래쪽', 'Middle':'가운데', 'Horizontal':'가로', 'Vertical':'세로',
  'Text':'텍스트', 'Text Box':'텍스트 상자', 'Text box':'텍스트 상자', 'Add text box':'텍스트 상자 추가', 'Edit text':'텍스트 편집', 'Cell text':'셀 텍스트',
  'Text Art':'워드아트', 'Text Fill':'텍스트 채우기', 'Text Outline':'텍스트 윤곽선', 'Text Effects':'텍스트 효과', 'Text Options':'텍스트 옵션',
  'Shape':'도형', 'Shapes':'도형', 'Drawing':'그리기', 'Shape Fill':'도형 채우기', 'Shape Outline':'도형 윤곽선', 'Shape Effects':'도형 효과',
  'Shape Styles':'도형 스타일', 'Quick Styles':'빠른 스타일', 'Edit Shape':'도형 편집', 'Change Shape':'도형 변경', 'Shape Options':'도형 옵션',
  'Rectangle':'사각형', 'Rounded Rectangle':'둥근 사각형', 'Triangle':'삼각형', 'Oval':'타원', 'Line':'선', 'Arrow':'화살표',
  'Fill':'채우기', 'No Fill':'채우기 없음', 'Solid Fill':'단색 채우기', 'Gradient Fill':'그라데이션 채우기', 'Picture or texture fill':'그림 또는 질감 채우기',
  'Pattern Fill':'패턴 채우기', 'No Outline':'윤곽선 없음', 'No Line':'선 없음', 'Solid line':'실선', 'Weight':'두께', 'Dashes':'대시', 'Arrows':'화살표',
  'Transparency':'투명도', 'Opacity':'불투명도', 'Shadow':'그림자', 'Reflection':'반사', 'Glow':'네온', 'Soft Edges':'부드러운 가장자리',
  'Bevel':'입체 효과', '3-D Rotation':'3차원 회전', 'Presets':'기본 효과', 'None':'없음', 'Automatic':'자동', 'Default':'기본값',
  'Bring to Front':'맨 앞으로', 'Send to Back':'맨 뒤로', 'Bring Forward':'앞으로', 'Send Backward':'뒤로',
  'Group':'그룹', 'Ungroup':'그룹 해제', 'Regroup':'다시 그룹화', 'Rotate':'회전', 'Rotate or Flip':'회전 또는 뒤집기',
  'Rotate Left 90°':'왼쪽으로 90° 회전', 'Rotate Right 90°':'오른쪽으로 90° 회전', 'Flip Horizontal':'좌우 뒤집기', 'Flip Vertical':'상하 뒤집기',
  'More Rotation Options':'회전 옵션', 'Align or Distribute':'맞춤 또는 간격', 'Selection Pane':'선택 창', 'Selection':'선택',
  'Height':'높이', 'Width':'너비', 'Position':'위치', 'Rotation':'회전', 'Lock aspect ratio':'가로세로 비율 고정', 'Aspect ratio':'가로세로 비율',
  'Picture':'그림', 'Pictures':'그림', 'Picture from File':'파일에서 그림', 'Insert Picture':'그림 삽입', 'Change Picture':'그림 바꾸기',
  'Picture Styles':'그림 스타일', 'Picture Border':'그림 테두리', 'Picture Effects':'그림 효과', 'Picture Layout':'그림 레이아웃', 'Crop':'자르기',
  'Crop to Shape':'도형에 맞춰 자르기', 'Fit':'맞추기', 'Corrections':'수정', 'Artistic Effects':'꾸밈 효과', 'Reset Picture':'그림 초기화',
  'Remove Background':'배경 제거', 'Brightness':'밝기', 'Contrast':'대비', 'Saturation':'채도', 'Recolor':'다시 칠하기',
  'Table':'표', 'Insert Table':'표 삽입', 'Table Styles':'표 스타일', 'Table Style Options':'표 스타일 옵션', 'Header Row':'머리글 행',
  'Total Row':'합계 행', 'Banded Rows':'줄무늬 행', 'First Column':'첫째 열', 'Last Column':'마지막 열', 'Banded Columns':'줄무늬 열',
  'Shading':'음영', 'Borders':'테두리', 'All Borders':'모든 테두리', 'No Border':'테두리 없음', 'Outside Borders':'바깥쪽 테두리',
  'Inside Borders':'안쪽 테두리', 'Top Border':'위쪽 테두리', 'Bottom Border':'아래쪽 테두리', 'Left Border':'왼쪽 테두리', 'Right Border':'오른쪽 테두리',
  'Draw Table':'표 그리기', 'Eraser':'지우개', 'Pen Color':'펜 색', 'Pen Style':'펜 스타일', 'Pen Weight':'펜 두께',
  'Rows & Columns':'행 및 열', 'Rows and Columns':'행 및 열', 'Row':'행', 'Rows':'행', 'Column':'열', 'Merge Cells':'셀 병합', 'Split Cells':'셀 나누기',
  'Insert Above':'위에 삽입', 'Insert Below':'아래에 삽입', 'Insert Left':'왼쪽에 삽입', 'Insert Right':'오른쪽에 삽입',
  'Delete Rows':'행 삭제', 'Delete Columns':'열 삭제', 'Delete Table':'표 삭제', 'Cell Size':'셀 크기', 'Cell Margins':'셀 여백',
  'Distribute Rows':'행 높이 같게', 'Distribute Columns':'열 너비 같게', 'Table Size':'표 크기',
  'No Style, No Grid':'스타일 없음, 눈금선 없음', 'No Style, Table Grid':'스타일 없음, 표 눈금선',
  'Themed':'테마', 'Light':'밝게', 'Medium':'보통', 'Dark':'어둡게', 'Accent':'강조',
  'Chart':'차트', 'Add Chart':'차트 추가', 'Bar':'가로 막대', 'Area':'영역', 'Pie':'원형', 'X Y (Scatter)':'분산형', 'Radar':'방사형',
  'Chart Title':'차트 제목', 'Legend':'범례', 'Data Labels':'데이터 레이블', 'Edit Data':'데이터 편집', 'Select Data':'데이터 선택',
  'Change Chart Type':'차트 종류 바꾸기', 'Chart Styles':'차트 스타일', 'Chart Layouts':'차트 레이아웃', 'Quick Layout':'빠른 레이아웃',
  'Switch Row/Column':'행/열 전환', 'Add Chart Element':'차트 요소 추가', 'Series':'계열', 'Category':'범주', 'Value':'값',
  'Audio':'오디오', 'Audio from File':'파일에서 오디오', 'Video':'비디오', 'Movie from File':'파일에서 비디오',
  'Play':'재생', 'Pause':'일시 정지', 'Stop':'정지', 'Volume':'음량', 'Mute':'음소거', 'Trim':'자르기', 'Start':'시작',
  'Automatically':'자동 실행', 'On Click':'클릭할 때', 'Play Full Screen':'전체 화면 재생', 'Loop until Stopped':'중지할 때까지 반복',
  'Hide While Not Playing':'재생하지 않을 때 숨기기', 'Play in Background':'배경에서 재생', 'Play Across Slides':'여러 슬라이드에서 재생',
  'Themes':'테마', 'Variants':'변형', 'Colors':'색', 'Fonts':'글꼴', 'Slide Size':'슬라이드 크기', 'Format Background':'배경 서식',
  'Slide Background':'슬라이드 배경', 'Format Object':'개체 서식', 'Background':'배경', 'Effects':'효과',
  'Duration':'지속 시간', 'Delay':'지연', 'Timing':'타이밍', 'Effect Options':'효과 옵션', 'Animation Pane':'애니메이션 창',
  'Add Animation':'애니메이션 추가', 'Reorder Animation':'애니메이션 순서 변경', 'Preview':'미리 보기', 'Advance Slide':'다음 슬라이드',
  'On Mouse Click':'마우스 클릭 시', 'With Previous':'이전 효과와 함께', 'After Previous':'이전 효과 다음에',
  'Play from Start':'처음부터 재생', 'Play from Current Slide':'현재 슬라이드부터 재생', 'From Beginning':'처음부터', 'From Current Slide':'현재 슬라이드부터',
  'Custom Slide Show':'사용자 지정 슬라이드 쇼', 'Custom Shows':'사용자 지정 쇼', 'Set Up Show':'슬라이드 쇼 설정',
  'Rehearse Timings':'예행 연습', 'Record Slide Show':'슬라이드 쇼 녹화', 'Show Slides':'슬라이드 표시',
  'Notes':'발표자 노트', 'Notes content':'발표자 노트 내용', 'Speaker notes':'발표자 노트', 'Click to add notes':'클릭하여 발표자 노트 추가',
  'Notes {n} of {count}':'{count}장 중 {n}장 노트', 'Comments':'댓글', 'Comment':'댓글', 'New Comment':'새 댓글', 'Show Comments':'댓글 표시',
  'Author':'작성자', 'Name':'이름', 'Reply':'답글', 'Resolve':'해결', 'Reopen':'다시 열기', 'Resolved':'해결됨', 'Show resolved':'해결된 댓글 표시',
  'No comments on this slide.':'이 슬라이드에는 댓글이 없습니다.', 'Every thread on this slide is resolved.':'이 슬라이드의 모든 댓글이 해결되었습니다.',
  'Complete or delete unfinished comments on all slides before applying.':'적용하기 전에 모든 슬라이드의 미완성 댓글을 작성하거나 삭제하세요.',
  'The comments changed elsewhere. Close and reopen Comments.':'다른 작업으로 댓글이 변경되었습니다. 댓글 창을 닫았다가 다시 열어 주세요.',
  'Proofing':'언어 교정', 'Spelling':'맞춤법', 'Thesaurus':'유의어', 'Translate':'번역', 'Accessibility':'접근성', 'Check Accessibility':'접근성 검사',
  'Accessibility: Good to go':'접근성: 문제 없음', 'Accessibility: Investigate':'접근성: 확인 필요', 'No accessibility issues found.':'접근성 문제가 없습니다.',
  'Missing alternative text':'대체 텍스트 없음', 'Missing slide title':'슬라이드 제목 없음', 'Alternative text':'대체 텍스트',
  'Spelling is checked by the browser as you type.':'입력하는 동안 브라우저에서 맞춤법을 확인합니다.', 'Select a word to look it up.':'찾아볼 단어를 선택하세요.',
  'Translation needs an online service.':'번역에는 온라인 서비스가 필요합니다.', 'Activity':'활동', 'Mark All as Read':'모두 읽음으로 표시',
  'Show Changes':'변경 내용 표시', 'Co-authoring is not available here.':'이 편집기에서는 공동 편집을 지원하지 않습니다.',
  'Protect':'보호', 'Always Open Read-Only':'항상 읽기 전용으로 열기', 'Restrict Permission':'권한 제한', 'Document protection is not available here.':'이 편집기에서는 문서 보호를 지원하지 않습니다.',
  'Ink':'잉크', 'Hide Ink':'잉크 숨기기', 'Share':'공유', 'Sharing with people needs cloud storage.':'공유하려면 클라우드 저장소가 필요합니다.',
  'Symbol':'기호', 'Hyperlink':'하이퍼링크', 'Link':'링크', 'Address':'주소', 'Display text':'표시할 텍스트', 'ScreenTip':'설명',
  'Pick Up Object Style':'개체 서식 복사', 'Apply Object Style':'개체 서식 붙여넣기', 'More Options':'기타 옵션',
  'Editor Help':'편집기 도움말', 'Feedback':'의견 보내기', 'Search commands':'명령 검색', 'No commands found.':'검색된 명령이 없습니다.',
  'Select a slide.':'슬라이드를 선택하세요.', 'Select a shape.':'개체를 선택하세요.', 'Select a table.':'표를 선택하세요.',
  'Hold Shift to preserve aspect ratio':'Shift를 누르면 가로세로 비율이 유지됩니다',
  'Toggle Drawing':'그리기 전환', 'Action Settings':'동작 설정', 'Reorder Overlapping Objects':'겹친 개체 순서 변경',
  // Common ribbon controls, their menus and accessible names. Font-family
  // values, shape presets and text written into the slide remain unchanged.
  'Menu bar':'메뉴 모음', 'Download':'다운로드', 'Agents':'에이전트',
  'Mixed':'혼합', 'Inherited':'상속됨', 'Inherit':'상속', 'Mixed or inherited':'혼합 또는 상속',
  'Font options':'글꼴 선택', 'Font size options':'글자 크기 선택', 'Search fonts':'글꼴 검색', 'No matching fonts':'일치하는 글꼴 없음',
  'Selected text':'선택한 텍스트', 'Text to type':'입력할 텍스트', 'Current paragraph':'현재 문단', 'Select text to format':'서식을 적용할 텍스트 선택',
  'Formatting applies to all selected cells':'선택한 모든 셀에 서식 적용',
  'Formatting applies to all text in selected objects':'선택한 개체의 모든 텍스트에 서식 적용',
  'Format selected cells':'선택한 셀 서식', 'Format selected objects':'선택한 개체 서식', 'Selected text formatting':'선택한 텍스트 서식',
  'Clear text formatting':'텍스트 서식 지우기', 'Copy formatting':'서식 복사', 'Paste formatting':'서식 붙여넣기', 'Edit link':'링크 편집',
  'Highlight color':'강조 색', 'Apply highlight':'강조 색 적용', 'Remove highlight':'강조 색 제거', 'Highlight color options':'강조 색 선택',
  'Paragraph alignment':'문단 맞춤', 'List style':'목록 스타일', 'No list':'목록 없음', 'Bulleted list':'글머리 기호 목록', 'Numbered list':'번호 목록',
  'List level':'목록 수준', 'Line spacing value':'줄 간격 값', 'Line spacing mode':'줄 간격 방식', 'Multiple':'배수', 'Points':'포인트',
  'Before paragraph (pt)':'문단 앞 간격 (pt)', 'After paragraph (pt)':'문단 뒤 간격 (pt)', 'Line Spacing Options':'줄 간격 옵션',
  'Tab / Shift+Tab in lists; Ctrl/Cmd+[ / ] changes level':'목록에서 Tab / Shift+Tab 또는 Ctrl/Cmd+[ / ]로 수준 변경',
  'Sentence case.':'문장의 첫 글자만 대문자', 'lowercase':'소문자', 'UPPERCASE':'대문자', 'Capitalize Each Word':'각 단어의 첫 글자를 대문자로',
  'tOGGLE cASE':'대소문자 반전', 'Very Tight':'매우 좁게', 'Tight':'좁게', 'Normal spacing':'보통', 'Loose':'넓게', 'Very Loose':'매우 넓게', 'More Spacing':'기타 문자 간격',
  'Duplicate Selected Slides':'선택한 슬라이드 복제', 'Layouts':'레이아웃', 'New Slide options':'새 슬라이드 옵션',
  'Reset the position, size, and formatting of the slide placeholders to their default settings.':'슬라이드 개체 틀의 위치·크기·서식을 기본값으로 되돌립니다.',
  'Paste failed':'붙여넣기 실패', 'Paste options':'붙여넣기 옵션', 'Keep Text Only':'텍스트만 유지',
  'Paste Special needs the system clipboard formats, which the browser does not expose.':'이 브라우저에서는 선택하여 붙여넣기에 필요한 클립보드 형식을 사용할 수 없습니다.',
  'Add-ins':'추가 기능', 'Designer':'디자이너', 'Add-ins are not available in this editor.':'이 편집기에서는 추가 기능을 지원하지 않습니다.',
  'Designer needs an online design service.':'디자이너에는 온라인 디자인 서비스가 필요합니다.',
  'Align':'맞춤', 'Reorder Objects':'개체 순서 변경', 'Group Objects':'개체 그룹화', 'Position Objects':'개체 위치',
  'Display the Selection Pane':'선택 창 열기', 'Insert Shapes':'도형 삽입', 'Shape style':'도형 스타일', 'Draw shape':'도형 그리기',
  'Draw Horizontal Text Box':'가로 텍스트 상자 그리기', 'Vertical Text Box':'세로 텍스트 상자', 'Edit Points':'점 편집',
  'Edit Points is not available in this editor yet.':'이 편집기에서는 점 편집을 아직 지원하지 않습니다.',
  'Text Art Styles':'워드아트 스타일', 'Text Art Quick Styles':'워드아트 빠른 스타일', 'Clear Text Art':'워드아트 지우기', 'No Effects':'효과 없음',
  'Merge Shapes':'도형 병합', 'Union':'통합', 'Merging shapes needs boolean geometry, which the library does not compute.':'이 편집기에서는 도형 병합을 지원하지 않습니다.',
  'Previous Shapes gallery':'이전 도형 모음', 'Next Shapes gallery':'다음 도형 모음', 'Alt Text':'대체 텍스트', 'Display the Alt Text Pane':'대체 텍스트 창 열기',
  'Format Pane':'서식 창', 'Display the Format Pane':'서식 창 열기', 'Format Shape':'도형 서식', 'Format Shape options':'도형 서식 옵션',
  'Theme Colors':'테마 색', 'Standard Colors':'표준 색', 'Texture':'질감', 'More Colors':'다른 색', 'The proportional size is too large':'비율을 유지한 크기가 너무 큽니다',
  'Lines':'선', 'Rectangles':'사각형', 'Basic Shapes':'기본 도형', 'Block Arrows':'블록 화살표', 'Equation Shapes':'수식 도형', 'Stars and Banners':'별 및 현수막',
  'Isosceles Triangle':'이등변삼각형', 'Right Triangle':'직각삼각형', '5-Point Star':'오각별', 'Right Arrow':'오른쪽 화살표',
  'Left Arrow':'왼쪽 화살표', 'Up Arrow':'위쪽 화살표', 'Down Arrow':'아래쪽 화살표', 'Hexagon':'육각형', 'Diamond':'마름모',
  'Enter Draw mode':'그리기 모드 시작', 'Eraser options':'지우개 옵션', 'Stroke Eraser':'획 지우개', 'Point Eraser':'점 지우개', 'Segment Eraser':'부분 지우개',
  'Erasing part of a stroke is not available in this editor yet.':'이 편집기에서는 획의 일부만 지우는 기능을 아직 지원하지 않습니다.',
  'Lasso Select':'올가미 선택', 'Pens':'펜', 'Pen':'펜', 'Pencil':'연필', 'Highlighter':'형광펜', 'Add':'추가',
  'Add Pen':'펜 추가', 'Add Pencil':'연필 추가', 'Add Highlighter':'형광펜 추가', 'Convert':'변환',
  'Ink to Text':'잉크를 텍스트로', 'Ink to Shape':'잉크를 도형으로', 'Ink to Math':'잉크를 수식으로',
  'Handwriting recognition is not available in the browser.':'이 브라우저에서는 필기 인식을 지원하지 않습니다.',
  'Trackpad':'트랙패드', 'Draw with Trackpad':'트랙패드로 그리기',
  'Pen: Black, 1 mm':'펜: 검정, 1 mm', 'Pen: Red, 1 mm':'펜: 빨강, 1 mm', 'Pencil: Gray, 1 mm':'연필: 회색, 1 mm', 'Highlighter: Yellow, 6 mm':'형광펜: 노랑, 6 mm',
  'Latin text font':'영문 글꼴', 'Asian text font':'한글·동아시아 글꼴', 'Font style':'글꼴 스타일', 'Regular':'보통', 'Bold Italic':'굵은 기울임',
  'Color & Underline':'색 및 밑줄', 'Underline color':'밑줄 색', 'Underline style':'밑줄 모양', '(None)':'(없음)', 'Words only':'단어에만',
  'Single underline':'한 줄 밑줄', 'Double underline':'이중 밑줄', 'Double strikethrough':'이중 취소선', 'Small caps':'작은 대문자', 'All caps':'모두 대문자',
  'Character spacing mode':'문자 간격 방식', 'Expanded':'넓게', 'Condensed':'좁게', 'By (pt)':'간격 (pt)', 'Use kerning for fonts':'글꼴 커닝 사용',
  'For fonts':'적용 글자 크기', 'points and above':'포인트 이상', 'Invalid value':'잘못된 값', 'Discard Change':'변경 취소',
  'General':'일반', 'Before text:':'텍스트 앞:', 'Special:':'첫 줄:', 'By:':'값:', 'Single':'한 줄', '1.5 lines':'1.5줄', 'Double':'두 줄',
  'Exactly':'고정', 'At:':'값:', 'Line Breaking:':'줄 바꿈:', 'Use Asian typography rules':'동아시아 문자 규칙 적용',
  'Allow Latin text to wrap in the middle of a word':'영문 단어 중간에서 줄 바꿈 허용', 'Allow hanging punctuation':'문장 부호 내어쓰기 허용',
  'Text Alignment:':'텍스트 맞춤:', 'Tabs':'탭 설정',
};

const caseInsensitive = new Map(Object.entries(pptxKo).map(([key, value]) => [key.toLowerCase(), value]));
function lookup(key: string): string | undefined {
  return Object.hasOwn(pptxKo, key) ? pptxKo[key] : caseInsensitive.get(key.toLowerCase());
}
export function translatePptxKo(key: string): string {
  const normalized = key.replace(/\s+/g, ' ').trim();
  const direct = lookup(normalized);
  if (direct) return direct;
  // The gallery generates these preset captions from point sizes and
  // theme indexes. They have no entries in the source string catalogue.
  const reflection = /^(Tight|Half|Full) Reflection: (?:Touching|(\d+) point offset)$/.exec(normalized);
  if (reflection) {
    const amount = reflection[1] === 'Tight' ? '좁은' : reflection[1] === 'Half' ? '절반' : '전체';
    return `${amount} 반사 · ${reflection[2] ? `${reflection[2]}pt 간격` : '간격 없음'}`;
  }
  const glow = /^Glow: (\d+) point; Accent color ([1-6])$/.exec(normalized);
  if (glow) return `네온 ${glow[1]}pt · 강조 ${glow[2]}`;
  if (/^\d+(?:\.\d+)? Point$/.test(normalized)) return normalized.replace(' Point', '포인트');
  if (/(?:\.\.\.|…)$/u.test(normalized)) {
    const stem = normalized.replace(/(?:\.\.\.|…)$/u, '');
    const translated = lookup(stem);
    if (translated) return `${translated}…`;
  }
  if (normalized.endsWith(':')) {
    const stem = normalized.slice(0, -1);
    const translated = lookup(stem);
    if (translated) return `${translated}:`;
  }
  return key;
}

// Command metadata also contains machine names. Keep those out of the
// general vocabulary, which includes words such as Normal (view vs speed).
export function pptxFieldLabel(spec: { label?: string; name: string }): string {
  const key = spec.label ?? spec.name;
  return Object.hasOwn(pptxParameterLabels, key) ? pptxParameterLabels[key] : translatePptxKo(key);
}
export function pptxOptionLabel(value: string): string {
  return Object.hasOwn(pptxOptionLabels, value) ? pptxOptionLabels[value] : translatePptxKo(value);
}
export function pptxSearchText(label: string): string {
  return label.normalize('NFC').toLowerCase().replace(/\s+/g, '');
}

interface Menu { label?: string; items?: (Menu | string)[]; children?: (Menu | string)[]; [key: string]: unknown }
const menuCache = new WeakMap<Menu[], Menu[]>();
/** Clone only UI labels; IDs, shortcuts, enablement and command handlers stay intact. */
export function localizePptxMenus(menus: Menu[]): Menu[] {
  const cached = menuCache.get(menus); if (cached) return cached;
  const translate = (item: Menu | string): Menu | string => typeof item === 'string' ? item : {
    ...item, ...(item.label ? { label: translatePptxKo(item.label) } : {}),
    ...(item.items ? { items: item.items.map(translate) } : {}), ...(item.children ? { children: item.children.map(translate) } : {}),
  };
  const translated = menus.map(translate) as Menu[]; menuCache.set(menus, translated); return translated;
}
export function translatePptxTableStyle(name: string): string {
  const match = /^(Themed|Light|Medium|Dark) Style (\d+)(?: - Accent (\d+)(?:\/Accent (\d+))?)?$/.exec(name);
  if (!match) return translatePptxKo(name);
  return `${translatePptxKo(match[1])} 스타일 ${match[2]}${match[3] ? ` · 강조 ${match[3]}${match[4] ? `/${match[4]}` : ''}` : ''}`;
}

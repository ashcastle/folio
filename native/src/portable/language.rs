//! Only localize product captions at presentation time. GPUI dispatch, storage,
//! command validation and icon lookup continue to use canonical control data.
use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    fs,
    io::{self, Write},
    path::Path,
    sync::OnceLock,
};

thread_local! {
    static ENGLISH: Cell<bool> = const { Cell::new(false) };
}
pub(crate) fn english() -> bool {
    ENGLISH.get()
}

fn check() -> bool {
    cfg!(feature = "visual-tests") && std::env::args_os().any(|a| a == "--native-check")
}

fn read(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == 2)
        && fs::read(path).is_ok_and(|bytes| bytes == b"en")
}

fn store(path: &Path, english: bool) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(if english { b"en" } else { b"ko" })?;
    tmp.persist(path)?;
    Ok(())
}

pub(super) fn init() {
    ENGLISH.set(if check() {
        std::env::var("FOLIO_CHECK_LANGUAGE").as_deref() == Ok("en")
    } else {
        crate::history::directory().is_some_and(|dir| read(&dir.join("ui-language")))
    });
}

pub(super) fn select(english: bool) -> io::Result<()> {
    ENGLISH.set(english);
    if check() {
        return Ok(());
    }
    let dir = crate::history::directory().ok_or(io::ErrorKind::NotFound)?;
    store(&dir.join("ui-language"), english)
}

pub(super) fn translate(source: &str) -> &str {
    static LABELS: OnceLock<HashMap<&str, &str>> = OnceLock::new();
    LABELS
        .get_or_init(|| {
            let mut labels: HashMap<_, _> = include_str!(concat!(env!("OUT_DIR"), "/english.tsv"))
                .lines()
                .filter_map(|row| row.split_once('\t'))
                .collect();
            labels.extend(EXTRA.lines().filter_map(|row| row.split_once('=')));
            labels
        })
        .get(source)
        .copied()
        .unwrap_or(source)
}

pub(crate) fn tr(source: &str) -> &str {
    if english() { translate(source) } else { source }
}

// A small number of captions are assembled in loops or depend on tool state.
// Never fall back to guessing from a label alone for a dynamic command.
pub(super) fn control<'a>(id: &str, label: &'a str) -> &'a str {
    if !english() || label.is_ascii() {
        return label;
    }
    static PAIRS: OnceLock<HashSet<(&str, &str)>> = OnceLock::new();
    let pairs = PAIRS.get_or_init(|| {
        include_str!(concat!(env!("OUT_DIR"), "/controls.tsv"))
            .lines()
            .filter_map(|row| row.split_once('\t'))
            .collect()
    });
    if pairs.contains(&(id, label))
        || matches!(
            (id, label),
            ("layers", "도면층" | "레이어")
                | ("play", "재생" | "일시 정지" | "정지")
                | ("format:align-distribute", "배분 정렬")
                | ("format:align-split", "나눔 정렬")
                | ("artboard.add", "아트보드 추가")
                | ("silence", "무음 삽입")
                | ("view:zoom-fit-width", "너비 맞춤 (100%)")
                | ("zoom+", "확대")
                | ("zoom-", "축소")
        )
        || matches!(id.split_once('.'), Some(("tone" | "preset" | "wb", _)))
    {
        translate(label)
    } else {
        label
    }
}

pub(super) fn section<'a>(
    tool: &str,
    title: &'a str,
    following: Option<&crate::studio::api::Control>,
) -> &'a str {
    use crate::studio::api::Control;
    // Photo filenames and pivot titles precede a note (pixel dimensions
    // or a data source). PDF field names can precede arbitrary widgets.
    if tool == "pdf"
        || (matches!(tool, "light" | "batch" | "grid")
            && matches!(following, None | Some(Control::Note(_))))
    {
        title
    } else {
        tr(title)
    }
}

// Short native captions and GPUI-only commands that have no legacy entry.
const EXTRA: &str = r#"
전체=All
즐겨찾기=Favorites
최근 명령=Recent
작업 순서=Sequences
기록 중=Recording
기록 제외=Skipped
작업 순서 기록=Record steps
기록 마치기=Finish
작업 순서 이름=Sequence name
계속 기록=Keep recording
기록 버리기=Discard
작업 순서 삭제=Delete sequence
삭제=Delete
즐겨찾기에서 제거=Remove from favorites
즐겨찾기에 추가=Add to favorites
지금은 사용할 수 없음=Unavailable here
명령 설정을 저장하지 못했습니다. 이번에만 적용됩니다.=Could not save your commands. They will last for this session.
여기서 실행할 수 없어 작업 순서를 멈췄습니다.=Sequence stopped. This command is unavailable here.
즐겨찾기는 28개까지 추가할 수 있습니다.=You can pin up to 28 favorites.
마지막 단계가 끝날 때까지 기다려 주세요.=Wait for the last step to finish.
이름은 1~60자입니다. 순서는 48개까지 저장할 수 있습니다.=Use a name of 1 to 60 characters. Save up to 48 sequences.
삭제를 한 번 더 누르면 기록한 순서가 지워집니다.=Click Delete again to remove this sequence.
먼저 진행 중인 기록을 마쳐 주세요.=Finish recording before playing a sequence.
일반 편집 버튼을 32단계까지 기록합니다.=Record up to 32 editing commands.
버튼만 기록합니다. 값 입력과 파일, 녹음은 제외됩니다.=Only editing buttons are recorded. Values, files and audio are excluded.
기록한 버튼이 없습니다. 계속 기록하거나 버리세요.=No steps yet. Keep recording or discard this sequence.
명령 옆의 별을 눌러 즐겨찾기에 추가하세요.=Click the star next to a command to add it to your favorites.
아직 사용한 명령이 없습니다.=No recent commands.
작업 순서 기록을 누른 다음 편집 버튼을 선택하세요.=Click Record steps, then select editing commands.
실행 중지  Esc=Stop sequence  Esc
슬라이드 쇼 설정=Slide show setup
발표 범위 (시작-끝)=Range (first-last)
전체 슬라이드=All slides
Esc까지 반복=Loop until Esc
선택한 목록 불러오기=Load selected show
발표 목록 이름=Custom show name
순서 (1, 3, 2, 1)=Order (1, 3, 2, 1)
새 발표 목록 만들기=New custom show
목록 순서 바꾸기=Update slide order
입력한 목록 삭제=Delete named show
선택 그림 압축 · 150 ppi=Compress image · 150 ppi
비율 유지 너비 (pt)=Proportional width (pt)
회전 각도 (°)=Rotation (°)
차트·도형=Charts and shapes
이상인 값=At least
이하인 값=At most
평균 초과=Above average
평균 미만=Below average
현재 열 필터 지우기=Clear column filter
개체 위치와 크기=Position and size
기준 셀=Anchor cell
개체 텍스트=Object text
도형 넣기=Insert shape
원본 범위=Data range
모든 계열의 항목 범위=Category range for all series
차트 아래 데이터 표=Show data table
표에 범례 표지 표시=Show legend keys
열 선택=Select column
현재 행부터 표 나누기=Split table here
셀 배경 지우기=Clear shading
모든 변경 적용=Accept all changes
모든 변경 거절=Reject all changes
메모 수정=Edit comment
답글 수정=Edit reply
메모 삭제=Delete comment
읽기 전용=Read-only
워드=Word
파일을 여기에 끌어 놓거나 새 작업을 선택하세요.=Drop a file here or start a project.
한글 편집=Hangul editor
쪽 · 글자 서식=Pages · Type
RAW · 원본 보존=Originals kept
사진 일괄 처리=Batch photos
문단 · 셀 간편 편집으로 열기…=Open in simple editor…
문단 · 셀 간편 편집=Simple editor
새 텍스트 파일=New text file
복구 가능한 문서=Recover files
최근 문서 목록에서 제외=Remove from recent files
새 Word 문서=New Word document
새 스프레드시트=New spreadsheet
열기 실패=Open failed
준비 중=Preparing
간편 편집=Simple edit
간편 편집 준비 중…=Preparing simple editor…
간편 편집으로 열기…=Open in simple editor…
같은 도구로 새 탭=New tab in this tool
결과 버리고 닫기=Discard and close
변환 결과를 버리고 닫을까요?=Discard the conversion and close?
양식 선택…=Choose a template…
양식으로 새 문서 만들기=New document from template
회의록=Meeting minutes
회의 정보 · 안건 · 논의 · 결정 사항과 담당자=Details · Agenda · Discussion · Decisions and owners
주간 업무보고서=Weekly report
금주 실적 · 차주 계획 · 문제점과 요청 사항=Results · Next week · Issues and requests
프로젝트 계획서=Project plan
목적 · 작업 범위 · 산출물 · 일정 · 검토 사항=Goals · Scope · Deliverables · Schedule · Review
제목 1=Heading 1
제목 2=Heading 2
제목 3=Heading 3
구분선=Horizontal rule
그림 링크=Image link
인라인 코드=Inline code
코드 블록=Code block
인용=Quote
기본 크기=Actual size
다른 이름으로…=Save as…
다음 항목=Next match
이전 항목=Previous match
닫기  Esc=Close  Esc
명령 찾기=Commands
명령 찾기  Ctrl+K=Find commands  Ctrl+K
명령 찾기  ⌘K=Find commands  ⌘K
현재 도구 명령 찾기…=Find commands in this tool…
모두=All
미리 보기=Preview
속성 창 표시 또는 숨기기=Show or hide properties
아래쪽 도구 보기=Show tools below
위쪽 도구 보기=Show tools above
열기 취소=Cancel opening
원본의 문단과 셀을 간편 편집기로 열기=Open paragraphs and cells in the simple editor
인쇄 미리 보기=Print preview
입력…=Enter…
작업 적용 중…=Applying changes…
3D 계산 중…=Computing 3D…
찾기 및 바꾸기…=Find and replace…
키보드 단축키=Keyboard shortcuts
페이지 · 서식 편집=Layout editor
페이지 · 서식 편집기로 전환=Switch to the layout editor
하나 바꾸기=Replace once
확대 또는 이전 크기로=Maximize or restore
AI 글쓰기=AI writing
AI 글쓰기 열기 또는 닫기=Show or hide AI writing
PDF로 저장…=Save as PDF…
사진 편집으로 보내기=Send to photo editor
재질로 보내기=Send to materials
PDF 편집으로 보내기=Send to PDF editor
다른 파일을 열거나 시작 화면에서 새 작업을 선택하세요.=Open another file or start a new project from Home.
내보내는 중…=Exporting…
내보냈습니다.=Exported.
저장하지 않고 닫으면 변경 사항이 사라집니다.=If you close without saving, your changes will be lost.
작업을 계속할 수 없습니다.=Cannot continue.
작업을 마치지 못했습니다.=Could not complete the action.
작업을 연 다음 저장하세요.=Open a project before saving.
변환한 문서를 확인하세요.=Review the converted document.
일치하는 항목이 없습니다.=No matches.
찾을 내용을 입력하세요.=Enter text to find.
바꿀 항목이 없습니다.=No matches to replace.
선택한 작업이 변경되었습니다. 명령을 다시 찾아보세요.=This action changed. Find the command again.
저장한 뒤 추가로 편집한 내용이 있습니다.=You have made changes since saving.
PDF로 저장했습니다.=Saved as PDF.
사본을 준비하는 중…=Preparing a copy…
언어 설정을 저장하지 못했습니다. 이 창에만 적용됩니다.=Language not saved. The change applies to this session only.
XY 스케치=XY sketch
직육면체=Box
원기둥=Cylinder
구=Sphere
돌출=Extrude
회전 돌출=Revolve
스윕=Sweep
로프트=Loft
구멍=Hole
필렛=Fillet
모따기=Chamfer
속 비우기=Shell
밀기 · 당기기=Push / pull
이동 · 복사=Move / copy
대칭=Mirror
직선 배열=Linear pattern
원형 배열=Circular pattern
모델 도구=Model
이력=History
전체 맞춤=Fit all
위에서=Top
앞에서=Front
오른쪽에서=Right
화면 이동=Pan
영역 선택=Marquee
폴리선=Polyline
스플라인=Spline
원=Circle
호=Arc
점=Point
자르기=Crop
연장=Extend
여러 줄 문자=Multiline text
블록 삽입=Insert block
정렬 치수=Aligned dim.
수평 치수=Horizontal dim.
수직 치수=Vertical dim.
반지름 치수=Radius dim.
지름 치수=Diameter dim.
각도 치수=Angular dim.
거리=Distance
격자 스냅=Snap to grid
객체 스냅=Object snap
메시 열기=Open mesh
맵 · 재질 추가=Add maps
메시·크기=Mesh & size
베이크 설정=Bake settings
지우개=Eraser
UV 선=UV edges
맞춤=Fit
복제 도장=Clone stamp
문지르기=Smudge
경로 그리기=Draw path
다각형 채우기=Fill polygon
UV 섬 채우기=Fill UV island
표면에 데칼 배치=Place decal
데칼 이미지=Decal image
새 레이어=New layer
재질 채우기=Fill material
지금 베이크=Bake now
마스크 추가=Add mask
화면 맞춤=Fit to view
3D 재질=3D material
노드 보기=Node view
노드 추가=Add node
+ 단색=+ Solid
+ 혼합=+ Blend
+ 결정=+ Crystal
+ 노멀=+ Normal
이미지·재질 노드=Image / material
PBR 맵 ZIP=PBR maps ZIP
PBR 그래프=PBR graph
노드 복제=Duplicate node
선택 삭제=Delete selection
합성 이미지로 가져오기=Import flattened
레이어 복제=Duplicate layer
페인트 통=Bucket
직선=Line
레이어 이동=Move layer
타원 선택=Ellipse select
올가미=Lasso
손 도구=Hand
자유 변형=Free transform
보정 전=Before
좌우 반전=Flip horizontal
자동 보정=Auto adjust
사진 추가=Add photos
따뜻하게=Warm
차갑게=Cool
흑백 필름=B&W film
풍경=Landscape
보정 초기화=Reset edits
기준점 편집=Edit anchors
연필=Pencil
다각형=Polygon
별=Star
아트보드 추가=Add artboard
윤곽선 보기=Outline view
섹션=Section
화살표=Arrow
텍스트 상자=Text box
그림 틀=Image frame
타원 그림 틀=Oval frame
다각형 그림 틀=Polygon frame
펜 경로=Pen path
이전 펼침면=Prev. spread
다음 펼침면=Next spread
페이지 추가=Add page
펼침면 복제=Duplicate spread
미디어 추가=Add media
5초 뒤로=Back 5 s
5초 앞으로=Forward 5 s
GIF 내보내기=Export GIF
MP4 내보내기=Export MP4
WAV 내보내기=Export WAV
구간 삭제=Delete range
구간 유지=Keep range
글 추가=Add text
끝=End
다음 편집점=Next edit
단색 레이어=Solid layer
마이크 녹음=Record mic
무음 삽입=Insert silence
반복=Loop
어니언 스킨=Onion skin
이전 편집점=Prev. edit
자동 키=Auto key
처음=Start
트랙 추가=Add track
편집점 맞춤=Snap to edits
한 프레임=One frame
출력 설정=Output
설정 불러오기=Load preset
설정 저장=Save preset
작게=Smaller
크게=Larger
배분 정렬=Distribute
나눔 정렬=Word spacing
글머리표=Bullets
문단 번호=Numbering
줄 간격 줄이기=Less spacing
줄 간격 늘리기=More spacing
문자표=Symbols
표 3 × 3=3 × 3 table
찾아 바꾸기=Replace
너비 맞춤 (100%)=Fit width (100%)
HWPX 사본=HWPX copy
PDF 내보내기=Export PDF
구역 나누기=Section break
단어 수=Word count
서식 복사=Copy format
서식 붙여넣기=Paste format
셀 편집=Edit cells
수식·이름=Formulas
피벗=Pivot
인쇄 설정=Print setup
합계=Sum
표 만들기=Create table
그림 넣기=Insert image
필터 전환=Toggle filters
오름차순=Ascending
내림차순=Descending
처음부터=From start
현재부터=From current
시간 사용=Use timings
새 슬라이드=New slide
빈 장=Blank slide
장 복제=Duplicate slide
숨김=Hide
장 삭제=Delete slide
그림…=Picture…
마스터=Master
쪽 관리=Pages
인감·도장=Stamps
비교=Compare
펜=Pen
폭 맞춤=Fit width
빠른 마스크=Quick mask
선택 적용=Apply selection
선택에서 빼기=Subtract
선택에 더하기=Add to selection
선택 반전=Invert selection
일괄 변환=Batch convert
변환 중단=Cancel conversion
ZIP으로 저장=Save ZIP
결과 닫기=Close results
결과 버리기 확인=Discard results
화이트 밸런스=White balance
자동 화이트 밸런스=Auto white balance
촬영 시 설정=As shot
태양광=Daylight
흐림=Cloudy
그늘=Shade
백열등=Tungsten
형광등=Fluorescent
플래시=Flash
이전=Previous
전후 비교=Before / after
왼쪽 90°=Rotate left
오른쪽 90°=Rotate right
자르기 해제=Reset crop
노출 −⅓ EV=−⅓ EV
노출 +⅓ EV=+⅓ EV
XMP 가져오기=Import XMP
버전 저장=Save version
별점·분류=Ratings
사진 내보내기=Export photo
반경 px=Radius (px)
길이=Length
브러시=Brush
레이어=Layers
보정=Adjust
선=Line
너비 px=Width (px)
높이 px=Height (px)
제목=Title
크기 (pt)=Size (pt)
답글=Reply
문자 변경=Edit text
값=Value
표 삽입 (행 × 열)=Table (rows × cols)
암호=Password
줄 간격 (배수)=Line spacing
높이 (pt)=Height (pt)
새 메모=New comment
시드=Seed
해상도 px=Resolution (px)
배율 %=Scale (%)
너비=Width
선 굵기=Line weight
줄 간격 (%)=Line spacing (%)
글자색 (#RRGGBB)=Text (#RRGGBB)
첫 줄 들여쓰기 (+) · 내어쓰기 (−) pt=First line (+) / hanging (−) pt
문단 위 (pt)=Above (pt)
문단 아래 (pt)=Below (pt)
문자 · 기호=Symbol
각도 °=Angle (°)
중심각 °=Sweep (°)
시작점=Start point
끝점=End point
선 두께=Stroke width
격자 간격=Grid spacing
각주 삽입=Insert footnote
미주 삽입=Insert endnote
색상 (HEX)=Color (hex)
문단 앞 (pt)=Before (pt)
문단 뒤 (pt)=After (pt)
고정 줄 간격 (pt)=Line height (pt)
수식 (선형)=Linear equation
글상자 내용=Box text
각주 내용=Footnote
미주 내용=Endnote
주소 또는 #책갈피=URL or #bookmark
새 책갈피 이름=New bookmark
지울 책갈피 이름=Delete bookmark
수식 편집=Edit equation
채우기 (HEX)=Fill (hex)
셀 나누기 (행 × 열)=Split (rows × cols)
열 너비 (pt)=Col. width (pt)
최소 행 높이 (pt)=Min. row ht. (pt)
셀 배경 (HEX)=Cell fill (hex)
단 수 (1~12)=Columns (1–12)
긴 변 px · 최대 4개=Long edges (px, up to 4)
최대 너비 px=Max width (px)
최대 높이 px=Max height (px)
파일명 앞에 추가=File prefix
JPEG 품질=JPEG quality
별점 0–5=Rating 0–5
경도 %=Hardness (%)
농도 %=Flow (%)
칠할 값 %=Paint value (%)
금속 바탕색=Metal color
금속 거칠기=Metal roughness
패턴 크기=Pattern size
패턴 색상=Pattern color
모든 채널 불투명도 %=All channels (%)
채널 불투명도 %=Channel opacity (%)
좌우 회전 °=Yaw (°)
상하 회전 °=Pitch (°)
높이 강도=Height strength
불투명도 %=Opacity (%)
가로 위치 px=X (px)
세로 위치 px=Y (px)
페더 반경 px=Feather (px)
너비 기준 %=Width (%)
왼쪽 px=Left (px)
위쪽 px=Top (px)
흐림 반경 px=Blur radius (px)
선명 반경 px=Sharpen (px)
강도 %=Amount (%)
임곗값=Threshold
값 · 수식=Value / formula
평면 오프셋=Plane offset
곡선 순서=Curve order
비틀림 °=Twist (°)
끝 배율=End scale
부품 이름=Part name
바디 이름=Body name
새 부품 이름 · 선택 사항=New part name (optional)
Z축 회전 °=Z rotation (°)
마지막 프레임=Last frame
스토리 전체 변경=Replace story
전체 여백=Margins
모서리=Corners
새 페이지=New page
자간 (1/1000 em)=Tracking (1/1000 em)
문자 높이=Text height
치수 문자 (<>는 측정값)=Dim. text (<> for value)
속성 기본값=Default value
지시선 문자=Leader text
색상 번호 / RGB=Color no. / RGB
배율=Scale
평행 복사=Offset
도면층 이동=Move to layer
선택을 블록으로 · 이름=Block name
블록 이름 검색=Find block
삽입 배율=Insert scale
삽입 각도 °=Insert angle (°)
패턴 (ANSI31, SOLID 등)=Pattern (ANSI31, SOLID…)
패턴 배율=Pattern scale
패턴 각도 °=Pattern angle (°)
새 도면층=New layer
마커 이름=Marker name
반복 (1~8)=Repeat (1–8)
트랙 번호=Track number
프레임 수=Frame count
트랙 이름=Track name
샘플 Hz=Sample rate (Hz)
초당 프레임=Frame rate
효과 불투명도 %=Effect opacity (%)
데칼 너비=Decal width
데칼 높이=Decal height
데칼 회전 °=Decal angle (°)
투영 깊이=Projection depth
투영 배율=Projection scale
영역 색상=Area color
그래프 이름=Graph name
크기 px=Size (px)
회전 °=Rotation (°)
중심 X=Center X
중심 Y=Center Y
문장=Text
확대 (%)=Zoom (%)
새 책갈피=New bookmark
선 색상=Stroke color
해상도=Resolution
밝기 (%)=Brightness (%)
대비 (%)=Contrast (%)
투명도 (%)=Transparency (%)
윤곽선 색=Outline color
선 굵기 (pt)=Line width (pt)
가로 위치=X position
세로 위치=Y position
순서 변경=Reorder
번호와 바닥글 (제목 제외)=Number and footer (except title)
전환 시간 (ms)=Transition (ms)
자동 넘김 (ms · 비우면 해제)=Auto advance (ms, clear to disable)
항목 (| 구분)=Items (use |)
계열 이름=Series name
값 (쉼표 구분)=Values (CSV)
주소=Address
값 / 수식=Value / formula
여러 열 정렬=Sort by columns
정수 범위=Integer range
숫자 범위=Number range
글자 수 범위=Length range
조건 수식=Condition
필터 값=Filter value
표 이름=Table name
기준 초과 강조=Highlight above
문자 포함 강조=Highlight text
새 이름=New name
이름 검색=Find name
스타일 (1–48)=Style (1–48)
가로축 제목=X-axis title
세로축 제목=Y-axis title
배율 (%)=Scale (%)
용지 (A4, A3, Letter 등)=Paper (A4, A3, Letter…)
반복 행 (1:2)=Repeat rows (1:2)
반복 열 (A:B)=Repeat cols (A:B)
직접 지정 (%)=Custom (%)
노출 EV=Exposure (EV)
대비=Contrast
밝은 영역=Highlights
어두운 영역=Shadows
흰색 계열=Whites
검은색 계열=Blacks
색온도=Temperature
색조=Tint
생동감=Vibrance
채도=Saturation
질감=Texture
명료도=Clarity
안개 제거=Dehaze
선명 효과=Sharpen
휘도 노이즈 감소=Luma denoise
색 노이즈 감소=Color denoise
비네팅=Vignette
필름 입자=Film grain
곡선 · 밝은 톤=Curve lights
곡선 · 어두운 톤=Curve darks
보기 설정을 저장하지 못했습니다. 이 창에만 적용됩니다.=View not saved. The change applies to this session only.
작업 찾기=Find tools
작업 찾기…=Find tools…
지금 닫으면 일괄 변환이 중단되고 결과가 사라집니다.=Closing now cancels the batch and discards the results.
아직 ZIP을 저장하지 않았습니다. 닫으면 변환 결과가 사라집니다.=The ZIP has not been saved. Closing will discard it.
글자=Text
행과 열=Rows and columns
문단 모양=Paragraph style
현재 구역 또는 셀에서 찾기=Find in section or cell
현재 구역 쪽 번호=Section page numbers
통합 문서 열기=Open workbook
링크와 책갈피=Links and bookmarks
찾기와 바꾸기=Find and replace
문서 통계=Document statistics
가져올 사진에 적용할 보정=Adjustments for import
보정 버전=Edit versions
원본 중심 기준 자르기=Crop from center
현재 사진 내보내기=Export current photo
혼합 모드=Blend mode
텍스처 채널=Texture channels
재질 세트=Material set
패턴 레이어 추가=Add pattern layer
텍스처 설정=Texture settings
기본 메시=Base mesh
레이어 편집=Edit layer
이미지 크기=Image size
좌표로 자르기=Crop by coordinates
레이어 필터=Layer filters
사진 보정=Photo adjustments
스케치 편집=Edit sketch
첫 스케치=First sketch
입체 만들기=Create solid
설계 관리=Manage design
스케치 평면=Sketch plane
표시 방식=Display style
시점=Camera view
모델 내보내기=Export model
측정 결과=Measurements
사용자 매개변수=User parameters
스케치 구속조건=Sketch constraints
바디=Bodies
재생성 오류=Rebuild errors
치수와 수식=Dimensions and formulas
피처 이력=Feature history
경로 스케치=Path sketch
단면 스케치=Profile sketch
안내 곡선 · 선택 사항=Guide curve (optional)
축=Axis
중립 평면=Neutral plane
연산=Operation
조인트=Joints
부품 위치=Part position
조인트 만들기=Create joint
바디를 부품으로 변환=Convert body to part
모션 스터디=Motion study
키프레임 편집=Edit keyframes
자동 레이아웃=Auto layout
페이지=Pages
레이어 목록=Layers
오브젝트=Objects
마이크 녹음 중=Recording
구간 선택=Select range
선택한 클립=Selected clip
클립 믹서=Clip mixer
오디오 효과=Audio effects
타이밍=Timing
화면 자르기=Crop frame
색상 보정=Color correction
클립 편집=Edit clip
트랙 믹서=Track mixer
장면과 효과=Scenes and effects
미디어 보관함=Media library
마스크 생성기=Mask generator
메시 맵 베이크=Bake mesh maps
재질 투영=Material projection
그라디언트=Gradient
곡선 · 입력, 출력=Curve · Input, output
단자 연결=Connect ports
선택 노드를 출력에 연결=Connect node to output
출력 및 미리보기=Output and preview
패턴 생성기=Pattern generator
노드 선택=Select node
문자 편집=Edit text
단락=Paragraph
화면 전환=Transitions
슬라이드·표·발표자 노트=Slides · Tables · Notes
선택 영역=Selection
표시 형식=Number format
셀 스타일=Cell style
정렬과 필터=Sort and filter
유효성 검사=Data validation
조건부 서식=Conditional formatting
계산과 채우기=Calculate and fill
선택한 차트=Selected chart
범례 위치=Legend position
시트 구성=Sheet settings
통합 문서 검색=Find in workbook
현재 시트 인쇄=Print current sheet
데이터 가져오기=Import data
그룹 해제=Ungroup
마스크 편집=Edit mask
그룹으로 묶기=Group
부품 불러오기=Import part
보조선=Construction line
맨 앞으로=Bring to front
맨 뒤로=Send to back
스케치 완료=Finish sketch
이전 메모=Previous comment
다음 메모=Next comment
들여쓰기=Indent
내어쓰기=Outdent
위쪽=Top
아래쪽=Bottom
원래 크기=Original size
열 너비 균등하게=Distribute columns
행 높이 균등하게=Distribute rows
변경 적용=Apply changes
단색 배경 제거=Remove solid background
경로에 붓칠=Stroke path
레이어 표시=Show layer
마스크 제거=Remove mask
베이크 취소=Cancel bake
변형 적용=Apply transform
자동 톤=Auto tone
선명하게=Sharpen
선택 해제=Deselect
상하 반전=Flip vertical
스케치 정면=Front of sketch
키프레임 저장=Save keyframe
미리보기=Preview
이 면에 스케치=Sketch on this face
삼각형=Triangle
애니메이션 GIF=Animated GIF
주석 삭제=Delete annotation
이미지 교체=Replace image
이전 결과=Previous result
다음 결과=Next result
개체 복제=Duplicate object
세로 가운데=Middle
현재 시트 PDF=Current sheet PDF
빨강=Red
파랑=Blue
검정=Black
선택 맞춤=Fit selection
완료=Done
닫고 완료=Close and finish
좌표로 적용=Apply coordinates
선택 영역에 적용=Apply to selection
합치기=Union
빼기=Subtract
교차=Intersect
메모 목록=Comments
"#;

#[cfg(test)]
pub(crate) fn in_english(run: impl FnOnce()) {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            ENGLISH.set(self.0);
        }
    }
    let _restore = Restore(ENGLISH.replace(true));
    run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::api::Control;

    #[test]
    fn missing_or_invalid_preferences_start_in_korean_and_explicit_choices_persist()
    -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("settings/ui-language");
        assert!(!read(&path));
        store(&path, true)?;
        assert!(read(&path));
        store(&path, false)?;
        assert!(!read(&path));
        fs::write(&path, b"en-US")?;
        assert!(!read(&path));
        Ok(())
    }

    #[test]
    fn only_approved_control_pairs_are_localized() {
        assert_eq!(tr("저장"), "저장");
        in_english(|| {
            assert_eq!(tr("저장"), "Save");
            assert_eq!(tr("파일을 열 수 없습니다."), "Could not open the file.");
            assert_eq!(control("quick-mask", "빠른 마스크"), "Quick mask");
            assert_eq!(control("brush.radius", "반경 px"), "Radius (px)");
            assert_eq!(control("preset.cool", "차갑게"), "Cool");
            assert_eq!(
                control("view:zoom-fit-width", "너비 맞춤 (100%)"),
                "Fit width (100%)"
            );
            for key in [
                "asset-1",
                "layer.0",
                "choice:42",
                "body:1",
                "graph.0",
                "object:3",
                "camera.7",
                "form:1",
                "set.2",
                "item.9",
                "page.select.1",
            ] {
                for name in [
                    "저장",
                    "레이어",
                    "도구",
                    "최근 문서",
                    "한국어 · 파일",
                    "새 레이어",
                ] {
                    assert_eq!(control(key, name), name);
                }
            }
            let detail = Control::note("12 × 20");
            for tool in ["light", "batch", "grid", "pdf"] {
                assert_eq!(section(tool, "저장", Some(&detail)), "저장");
            }
        });
        assert_eq!(tr("저장"), "저장");
    }
}

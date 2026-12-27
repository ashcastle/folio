# Officer Mac 20261222.4 편집·저장 검증

2026년 12월 22일, Apple M1 Max와 macOS 27.0.1에서 시험용 문서와 미디어로 확인했다. 신고 당시의 통합 문서와 화면 녹화는 임시 경로에 남아 있지 않았다. 표와 그림이 있는 통합 문서, 셀 안의 여러 줄 텍스트, 선택한 행과 열 등 문제 조건을 따로 만들었다.

## 검사 결과

- **설치본**에서 DOCX, HWP, HWPX, XLSX, PPTX, 마크다운 새 문서를 각각 만들었다. 임시 사용자 폴더의 최근 문서 목록에서 위 여섯 형식과 PDF 시험 파일을 열었다. 창 제목과 편집기 표시를 확인했고 열기 전후 7개 파일의 SHA-256 값은 그대로였다.
- Apple Silicon 실행 파일과 17개 엔진을 포함해 설치한 앱 안의 26개 항목을 빌드 결과와 비교했다. 로컬 서명 검사와 엔진별 압축 해제·WebAssembly 컴파일을 통과했다. 설치본 실행 파일의 SHA-256은 `517638a9fa342b2552c9ffeeb3cfdda508b8263de8f160ba975a1c09205e156d`이다.
- 자동 검사 99개 파일에서 1,159건 통과. Mac 네이티브 코드 검사 99건 통과. 실제 Codex 서비스 접속이 필요한 3건은 제외했다.
- Mac의 별도 WebKit 창에서 워드 14개 사례, 한글 97개 항목, PDF 편집기 35개 항목, 마크다운 19개 항목을 확인했다. 대화 이어가기와 검토 상태 등 AI 관련 로컬 검사 20건과 인감 도구 검사 6건도 통과했다.
- 엑셀은 실제 AppKit 우클릭·Control 클릭 8가지와 지정한 입력 순서 22가지, 행·열 이동 중단 20가지와 셀 경계·채우기 중단 28가지를 시험했다.
- 한글 엔진은 원본 소스와 패치 3개로 다시 빌드했다. WASM, JavaScript와 타입 선언 두 파일의 SHA-256 값이 두 빌드에서 모두 같았다.
- 같은 소스로 별도 빌드한 CLI의 검사 4,486건이 통과했다. 편집기에서 저장한 시험 문서, 한글 PDF, 사진, 소리 포함 영상과 3D 도면을 사용했다. 기존 설치 CLI는 변경하지 않았다.

## 마우스와 키보드

| 작업 | 재현한 문제와 수정 후 확인한 결과 |
|---|---|
| 엑셀 행·열 선택 | 단일 행·열과 여러 행·열에 Mac 우클릭 및 Control 클릭을 적용했다. 메뉴가 열린 뒤 커서만 옮겨도 기존 범위가 유지되고, 다음 클릭은 지정한 한 셀만 선택했다. 메뉴 전후의 값·수식·수정 상태가 같았다. |
| 엑셀 이동·채우기 | 마우스 버튼을 놓는 신호를 놓치거나 Esc로 취소할 때 마지막으로 보인 위치에 값이 들어가는 문제가 있었다. 이동·채우기·크기 조절 도중 취소, 창 전환, 복수 버튼, 원점 복귀와 정상 이동을 분리했다. 참조 수식의 변경과 실행 취소도 확인했다. |
| 엑셀 저장 | 원본 개체를 보존하는 문서에서 구조 편집을 실행 취소해도 저장이 막혔다. 해당 작업의 실행 취소가 끝났을 때 저장이 다시 가능하고, 그 전에 편집한 셀은 남는다. 구조 변경을 다시 실행하면 원본 보호가 복원된다. 긴 내부 진단은 화면에 표시하지 않는다. |
| 엑셀 스크롤·줄바꿈 | 스크롤 뒤 같은 위치의 이미지 비교 10건에서 픽셀 차이가 없었다. 셀의 수동 줄바꿈과 자동 줄바꿈, 채우기, 정렬은 편집 후 저장한 파일을 다시 열어 확인했다. |
| 워드 | 표에서 버튼을 놓친 뒤 마우스를 옮기면 선택이 늘어났다. 50%와 150% 배율에서 표 선택과 열 너비를 바꾸고 취소·저장·다시 열기를 확인했다. 표·번호 매기기·줄바꿈·구역 전환 등을 다룬 문서 사례 14개가 통과했다. |
| 한글 | 상단 도구 모음에서 버튼을 놓거나 창을 전환해도 선택이 늘어나지 않았다. 그림 이동·회전·크기 조절을 취소하면 기존 위치와 저장 상태를 유지한다. 한글을 조합하거나 개체를 옮기는 도중에는 복구 사본 생성을 미룬다. |
| 한글 중첩 표 | 안쪽 표에 방향키를 사용하면 바깥 표의 가로 좌표까지 바뀌었다. HWP와 HWPX에서 실제 셀을 클릭한 뒤 Esc로 선택하고 방향키와 마우스로 안쪽 표만 옮겼다. 아래로 이동하면 바깥 행 높이가 늘어날 수 있다. 실행 취소하면 높이도 복원된다. 저장 후 다시 열어 위치와 내용을 확인했고 Delete와 Backspace는 안쪽 표만 지웠다. 글자처럼 취급하는 표는 본문에 고정했다. |
| 한글 문서 전환 | 이전 문서의 표 선택이 남아 새 문서의 첫 Esc에 영향을 주던 현상을 재현했다. 문서를 교체하면 이전 선택과 한글 조합 상태가 사라지고 즉시 복구 사본을 만들 수 있다. |
| 프레젠테이션 | 제목을 클릭하고 버튼 없이 움직이기, 이동 중 취소, 정상 드래그와 실행 취소를 확인했다. 취소 뒤 도형 좌표와 수정 상태가 복원됐다. |
| PDF | 도장 이동·크기 조절·취소 후 저장한 파일을 다시 열었다. 버튼을 놓은 뒤 커서를 옮겨도 위치가 달라지지 않았다. 구형 WebKit에 없는 Map 메서드를 사용하지 못하는 환경도 재현해 호환 경로를 확인했다. |
| 마크다운 | 여러 줄을 선택하고 Tab을 누르면 선택한 내용이 공백으로 바뀌었다. 이제 Tab과 Shift+Tab으로 줄별 들여쓰기를 조절할 수 있다. 목록·코드 블록의 줄바꿈과 되돌리기도 확인했다. |

## 창작 도구

Mac 설치본의 시작 화면에서 문서 교정·데이터 분석·슬라이드 디자인·PDF 검토·사진 편집·영상 편집·3D 설계·CAD 도면·3D 페인팅·모션 그래픽·오디오·사진 현상·벡터 드로잉·화면 디자인·편집 디자인·애니메이션·재질 제작을 각각 열고 시작 화면으로 돌아왔다.

- 사진 편집기의 안내를 기본 저장 형식에 맞게 수정했다. 저장한 PCraft의 내부 파일 목록과 내보낸 PSD의 파일 서명을 구분해 검사했다.
- 4,032×3,024 JPEG 4장의 일괄 처리를 취소하고 다시 시작했다. 출력한 8장의 크기, 이름과 각 원본의 구분 색상을 확인했다. 별도로 정상 파일 12개와 손상 파일 1개를 함께 넣었을 때 정상 파일의 결과 36개를 보존했다.
- 창을 거의 가린 상태에서 벡터 편집기가 32초간 준비 화면에 머물렀다. 창이 보일 때는 약 1.4초 뒤 준비가 끝났다. WebKit이 숨긴 창의 그리기를 멈추므로 준비 시간은 보이는 동안만 센다. 사진 편집기에서 수정 전에 64초간 숨기면 시간 초과가 발생했다. 수정 후 사진과 벡터 편집기에서 같은 시간 동안 숨겨도 창을 표시하자 자동으로 준비가 끝났다. PDF도 숨김을 해제하면 열기가 이어졌다.
- 동영상 편집기에서 사진 한 장을 넣은 프로젝트는 분할할 수 없었다. 정지 이미지 클립도 선택할 수 있게 고치고 분할·한글 제목·프로젝트 재열기를 확인했다. 오디오가 있는 MP4에서는 영상과 소리 두 트랙을 분할하고 다시 연결했다.
- 별도 WebKit 검사에서 사진의 글자 레이어, 벡터 내보내기, DWG 다시 열기, 3D 모델 출력, 오디오 프로젝트와 여러 문서의 탭 보관 등을 시험했다.
- 장착판을 저장하고 다시 연 뒤 두 STL 파일에서 삼각형 1,148개와 크기 80×50×4 mm를 확인했다. 부피는 둘 다 약 15,687.72 mm³였다. 모든 변을 두 삼각형이 공유했다. DWG를 거친 DXF에는 원 5개와 한글 장착판 표기가 남았다. ZIP 기반 출력 파일 34개의 무결성도 확인했다.

## 재현 방법

프로젝트 의존성과 Mac용 빌드 도구가 준비된 환경에서 실행한다. 설치본의 엔진 파일을 사용하려면 `STUDIO_ENGINE_DIR`을 해당 앱의 `Contents/Resources/studio`로 지정한다. 일반 편집 화면 검사는 프로젝트에서 빌드한 `dist`를 읽는다.

```sh
npm run build:mac
npm test -- --maxWorkers=4
cargo test --manifest-path src-tauri/Cargo.toml --locked
node scripts/test-spreadsheet-engine-webkit.mjs
OFFICER_POINTER_CHECK=1 node scripts/test-spreadsheet-engine-webkit.mjs
node scripts/test-document-webkit.mjs
node scripts/test-hwp-drag-webkit.mjs
node scripts/test-pdf-runtime-webkit.mjs
node scripts/test-markdown-webkit.mjs
node scripts/test-ai-conversations-webkit.mjs
node scripts/test-pdf-tools-webkit.mjs
node scripts/test-studio-webkit.mjs --native
node scripts/test-studio-webkit.mjs --native --no-streams
STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --large --decomposed
for kind in docx md hwp hwpx pptx pdf xlsx; do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --search --formula --transfer --decomposed
done
for tools in "photo light vector fig design film" "solid cad texture effect sound ani material" "word grid deck pdf"; do
  STUDIO_TOOLS="$tools" node scripts/test-studio-webkit.mjs --flows --native --tabs --decomposed
done
python3 scripts/rebuild-rhwp-core.py --verify
python3 scripts/rebuild-rhwp-core.py --build
npm run release:check
```

XLSX·ODS 입력과 가져오기 성능 측정 경로는 `OFFICER_XLSX_FIXTURE`, `OFFICER_ODS_ROOT`, `OFFICER_IMPORT_BENCH`, `OFFICER_IMPORT_INPUTS`, `OFFICER_BENCH_OUTPUT`으로 지정했다. 일반 실행에서는 해당 입력이 없으면 일부 검사가 생략된다.

## 확인 범위

- 설치본은 서명과 파일 해시, 시작 화면과 편집기 전환, 시험 파일 열기를 확인했다. 편집·저장 동작은 Mac의 별도 WKWebView에서 AppKit 입력, 한글 조합, 캔버스 이벤트를 사용했다. 버튼을 놓는 신호가 사라지는 상황 등은 이벤트를 지정해 재현했다.
- 실제 트랙패드의 모든 설정, Android 기기, 타사 편집기와 프린터의 출력, 외부 AI 서비스 호출은 이번 검증 범위에 포함하지 않았다.
- 엑셀에서 그림·표 등의 참조를 안전하게 유지할 수 없는 구조 변경은 계속 저장을 막는다. 변경을 실행 취소하면 앞서 편집한 값과 서식을 저장할 수 있다.

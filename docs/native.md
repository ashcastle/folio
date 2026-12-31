# Folio GPUI 데스크톱

macOS, Windows, Linux에서 `npm start`, `npm run dev` 또는 `npm run desktop`을 실행하면 [같은 Rust 프로그램](../native/src/main.rs)이 열립니다. 실행 파일 이름은 `folio-desktop`이며 macOS 앱 식별자는 `com.estimate.editor`입니다. 다운로드 페이지의 beta.1은 이전 Tauri 설치본입니다.

## 창과 편집기

[GPUI 작업 공간](../native/src/portable.rs) 하나에서 시작 화면, 탭, 메뉴, 속성, 한글 입력, 파일 열기, 저장, 실행 취소와 복구를 처리합니다. 도구마다 [별도 작업 스레드](../native/src/studio/worker.rs)가 편집 상태를 소유합니다. 파일을 읽고, 형상을 계산하고, 미리보기를 만드는 동안 다른 탭으로 옮길 수 있습니다.

![문서와 같은 창에서 부품 72개로 구성한 조립품을 연 3D 설계 탭](assets/gpui-solid.png)

| 작업 | 시작 위치 | 편집 및 저장 |
| --- | --- | --- |
| 문서 | 새 문서 또는 파일 열기 | Word·한글의 쪽과 서식, 스프레드시트의 수식과 차트, 슬라이드와 발표, PDF의 쪽과 주석 |
| 간편 편집 | 시작 화면의 **문단 · 셀 간편 편집으로 열기** 또는 문서의 **간편 편집** | Word·한글·스프레드시트·발표 자료에서 문단이나 셀만 편집 |
| 텍스트 | 파일 열기 또는 새 Markdown | 텍스트, Markdown 원문·나란히·읽기, CSV·TSV |
| 3D 설계 | 창작 도구 또는 `.solidcraft`·STEP 열기 | 스케치, 형상, 측정, 조립품, 교환 형식 내보내기 |
| 도면과 디자인 | CAD 도면, 벡터 드로잉, 화면 디자인, 편집 디자인 | DXF, VectorCraft, FigCraft, DesignCraft |
| 이미지와 재질 | 사진 편집·현상·일괄 처리, 3D 페인팅, 재질 제작 | PCraft, OLight, FBatch, TCraft, MCraft |
| 미디어 | 영상 편집, 애니메이션, 모션 그래픽, 오디오 | OFVideo, OFAni, OFMotion, OFAudio |

- Mac은 **⌘T**, **⌘W**, **⌘S**로 새 탭, 닫기, 저장을 실행합니다. Windows와 Linux에서는 **Ctrl**을 사용합니다. **Ctrl+Tab**과 **Ctrl+Shift+Tab**으로 탭을 전환합니다. 입력란의 값은 **Enter**로 적용하고 **Esc**로 취소합니다. 암호는 **Enter**를 눌러야 제출됩니다.
- 현재 도구에 파일을 추가할 때는 캔버스에 놓거나 해당 도구의 가져오기 버튼을 사용하세요. 표준 **열기**는 새 탭에서 엽니다. 원본을 그대로 저장할 수 없는 형식, 일부만 가져온 프로젝트와 변환한 문서는 별도 사본을 권장합니다. 외부 프로그램의 고급 효과, 플러그인, 글꼴 및 링크 자원은 표시나 재편집 결과가 달라질 수 있습니다.
- [3D 설계 탭](../native/src/studio/solid.rs)이 입력과 그리기를 담당합니다. [전용 계산 프로세스](../engines/studio/native-solid/README.md)인 `folio-solid`는 창을 만들지 않습니다. 파이프로 명령과 형상 데이터를 주고받습니다. 닫힌 탭의 계산 프로세스도 종료합니다.
- 새로 설치한 계산 프로그램은 첫 응답까지 몇 초가 걸릴 수 있습니다. 홈으로 시작하면 첫 화면을 그린 뒤 백그라운드에서 빈 모델을 요청합니다. 그 사이 3D 설계를 열면 해당 탭이 계산 프로세스를 이어받습니다. 사용하지 않으면 첫 응답 뒤 종료합니다. 파일 경로를 지정해 실행할 때는 이 준비 단계를 생략합니다.
- 큰 설계를 여는 동안에는 설계 이력 진행 상황과 저장된 미리보기를 표시합니다. 미리보기가 없으면 계산을 마친 부품부터 보여 줍니다. **미리보기**가 표시되는 동안에는 다른 탭에서 작업할 수 있습니다. 설계가 다 열리면 모델을 편집할 수 있습니다.
- 속성 창에 부품과 피처가 수천 개 있어도 보이는 행과 그 주변만 화면에 배치합니다. 같은 도구로 작업하는 동안에는 목록 위치를 유지합니다. **이력**처럼 다른 패널을 열면 맨 위부터 보여 줍니다.
- 창작 도구와 고급 편집기에서 파일을 여는 중에는 **열기 취소** 또는 **Esc**로 탭을 닫을 수 있습니다. 3D 계산은 중단됩니다. 중간에 멈출 수 없는 가져오기 작업은 백그라운드에서 끝난 뒤 결과를 버립니다. 복구본을 읽는 동안에는 취소 버튼이 나타나지 않습니다.
- 데스크톱은 WebView, 별도 브라우저 창, `.wasm` 또는 `.ofw` 편집기 팩을 로드하지 않습니다. 화면 디자인과 벡터 라이브러리의 플러그인 샌드박스에는 `wasmi`가 포함됩니다. 웹 빌드와 Android는 별도 경로입니다. Apple Silicon 패키지의 선택 항목인 [CLI](cli.md)는 기존 명령을 위해 WebAssembly 엔진을 자체 실행 파일에 포함합니다. GPUI 앱 실행에는 필요하지 않습니다. AI 글쓰기는 별도로 로그인한 Codex CLI를 사용합니다.
- 한글 표시가 안 되는 시스템에서는 앱에 포함된 Folio Sans를 검증한 뒤 불러옵니다. 운영체제에 글꼴을 설치하지 않습니다.

## 버튼과 메뉴

- **F10**으로 파일 메뉴를 열고 방향키로 이동합니다. **Enter**로 실행하고 **Esc**로 닫습니다. 메뉴와 버튼은 현재 편집기 및 선택한 항목에 따라 달라집니다. 예를 들어 표 안을 선택하면 행과 열을 편집할 수 있습니다.
- **파일 → 최근 문서 열기** 또는 **⌘⇧O**로 파일명, 폴더, 확장자를 조합해 검색할 수 있습니다. 시작 화면에서는 **⌘F**로도 열립니다. 위아래 방향키로 이동해 **Enter**로 열거나 **Esc**로 돌아갑니다. **⌘⌥O**는 간편 편집으로 파일을 엽니다. Windows와 Linux에서는 각각 **Ctrl+Shift+O**, **Ctrl+F**, **Ctrl+Alt+O**입니다.
- 창이 작으면 도구 모음의 위아래 화살표로 다음 줄과 이전 줄을 볼 수 있습니다. 아이콘에 포인터를 올리면 명령 이름이 표시됩니다. 속성 창을 닫은 경우 **셀 편집**처럼 속성을 여는 버튼을 누르면 해당 항목이 다시 나타납니다.
- **인쇄 미리 보기**는 현재 편집을 반영한 읽기 전용 화면입니다. 용지 크기와 방향을 확인하고 쪽을 넘기거나 확대할 수 있습니다. **닫기** 또는 **Esc**로 원래 탭으로 돌아갑니다. Mac에서 **인쇄**를 선택하면 시스템 인쇄 창이 열립니다. Windows와 Linux에서는 프린터, 부수, 양면과 흑백 여부를 확인한 뒤 **전체 쪽 인쇄**를 눌러야 전송합니다. 미리 보기만 여는 동안에는 프린터를 조회하지 않습니다.
- 문서의 **간편 편집**과 **페이지 · 서식 편집** 사이를 오갈 수 있습니다. 변경 내용이 있으면 먼저 저장합니다. 기존 파일을 바꿀 수 없는 경우 새 이름을 선택하세요. Markdown은 **원문**, **나란히**, **읽기** 중에서 고릅니다.
- Mac에서 **⌘K**, Windows와 Linux에서 **Ctrl+K**로 현재 도구의 버튼과 속성 항목을 찾습니다. 예를 들어 3D 설계에서 `직육면체`를 찾고 **Enter**를 누릅니다. 다른 도구나 새 문서를 찾으려면 **⌘Shift+P** 또는 **Ctrl+Shift+P**를 사용합니다.
- **속성**을 닫아도 레이어, 수식, 도장, 믹서 등 패널을 여는 버튼을 누르면 해당 속성이 다시 나타납니다. 긴 목록에서 현재 단계에 필요한 항목을 찾을 때도 명령 검색을 쓸 수 있습니다.
- **사진 편집으로 보내기**는 현재 화면이나 작품을 PNG 사본으로, **재질로 보내기**는 사진을 재질의 비트맵으로 엽니다. 지원하는 문서 도구의 **PDF 편집으로 보내기**는 PDF 사본을 엽니다. 사본은 별도 탭에서 저장해야 합니다. 원본 탭의 수정 내용과 실행 취소 기록은 그대로 유지됩니다.
- **AI 글쓰기**에서 **Codex로 전송**을 누르면 표시된 요청과 원문을 Codex CLI를 통해 OpenAI에 보냅니다. 제안을 확인하고 복사하거나 적용하세요. 간편 편집과 텍스트 문서에서는 캡처한 범위가 그대로일 때만 바꿉니다. Word·한글·PDF·사진에서는 별도 확인 후 삽입하며 다른 창작 도구에서는 복사해 사용합니다. 탭을 전환하면 글쓰기 패널의 임시 내용은 사라집니다.
- 오디오 녹음은 녹음 버튼을 눌러 시작하며 기본 입력 장치를 사용합니다. 마이크 권한이 필요할 수 있습니다. 녹음을 취소하면 녹음한 내용을 타임라인에 넣지 않습니다.
- Word에서는 **링크**로 선택한 문구에 웹 주소나 문서 안의 책갈피를 연결하고 **단어 수**로 선택 범위 또는 문서의 통계를 확인합니다. 그림으로 내보내기는 첫 쪽만 PNG에 담습니다. 여러 쪽을 같이 내보낼 때는 PDF를 선택하세요.
- 사진 편집에서 **빠른 마스크** 또는 **Q**를 누릅니다. 빨간 영역은 선택에서 빠집니다. 브러시로 빼고 지우개로 더한 뒤 **Q**로 적용하거나 **Esc**로 취소합니다. 마스크를 편집하는 동안 실행 취소는 임시 선택 영역에만 적용됩니다.
- 사진의 **일괄 변환**이 끝나면 **ZIP으로 저장**을 누릅니다. 변환이나 저장 대기 중에는 설정이 잠깁니다. 저장 경로에 문제가 있으면 다시 시도할 수 있습니다. 저장 전 탭이나 앱을 닫을 때는 변환 결과를 버릴지 따로 확인합니다.
- 벡터에서 선택한 개체의 속성을 열면 **채우기 추가**와 **선 추가**를 쓸 수 있습니다. 편집 디자인의 **전체 선택**은 현재 펼침면에 표시된 개체 중 잠기지 않은 항목에 적용됩니다.

## 문서 저장과 복구

3D 설계는 다음에 더 빨리 열도록 계산 결과를 사용자별로 보관할 수 있습니다. Mac은 `~/Library/Caches/com.estimate.editor/solid`, Windows는 `%LOCALAPPDATA%\com.estimate.editor\Cache\solid`, Linux는 `${XDG_CACHE_HOME:-~/.cache}/com.estimate.editor/solid`를 사용합니다. 가져온 부품과 열어 본 설계의 캐시는 각각 최대 512 MiB, 500개입니다. 여기에는 설계 내용이 포함될 수 있습니다. 앱을 종료하고 이 폴더를 비우면 다음에 열 때 다시 계산합니다. 아래 복구 사본은 별도로 관리합니다.

큰 설계를 열고 바로 탭을 닫아도 계산한 내용을 백그라운드에서 최대 45초 동안 캐시에 기록할 수 있습니다. 기록 도중 편집하지 않은 설계를 다시 열면 원본 파일의 크기, 수정 시각, 내용이 모두 같을 때 기존 계산 결과를 이어서 씁니다. 외부 파일이 연결된 설계 등은 저장이 끝난 뒤 다시 읽습니다. 기다리는 동안 다른 탭을 쓰거나 **Esc**로 열기를 취소할 수 있습니다.

일부 큰 설계는 부품을 화면에 그리는 데 쓰는 삼각형과 윤곽선도 사용자 캐시에 보관합니다. 다시 열 때 검증을 통과한 모델에만 이 정보를 사용합니다. 부품의 순서가 바뀌어도 그대로인 부품은 다시 그릴 데이터를 만들 필요가 없습니다. 형상이 바뀐 부품은 새로 계산합니다. 화면 데이터가 손상되면 모델에서 다시 만들며, 측정·저장·내보내기는 설계 원본과 편집 내용을 사용합니다. 파일을 열기만 해도 캐시를 만들 수 있으며 이 과정에서 원본은 바뀌지 않습니다.

일반 저장 시 모델 캐시가 파일 내 허용 크기를 넘으면 여러 작업 단계에서 반복되는 부품 목록을 한 번만 기록합니다. [이 캐시 형식](../engines/studio/native-solid/README.md#large-design-histories)을 모르는 이전 버전은 원본 설계 이력에서 형상을 다시 계산할 수 있습니다.

TXT, Markdown, CSV, TSV는 8 MiB까지 편집할 수 있습니다. UTF-8, CP949와 BOM이 있는 UTF-16 문서를 읽고 기존 인코딩과 줄바꿈을 보존합니다. CP949에 없는 문자를 입력한 경우 원본을 덮어쓰기 전에 알립니다.

모든 데스크톱에서 64 KiB 이상의 텍스트와 Markdown 미리보기를 화면에 보이는 문단부터 배치합니다. 화면 밖으로 이동할 때 필요한 부분을 추가로 그립니다. 찾기·전체 선택·저장은 문서 전체에 적용되며 화면에 맞춘 자동 줄바꿈은 파일에 추가되지 않습니다.

간편 편집 또는 텍스트 탭에서 입력을 시작하면 약 1.5초마다 수정 사항을 모아 기록합니다. 원본 사본은 처음 한 번만 쓰고 이후에는 바뀐 문단과 셀을 별도 파일에 저장합니다. 앱이 예기치 않게 종료됐다면 다시 실행하고 시작 화면의 **복구 가능한 문서**에서 파일을 선택하세요. 복구본은 새 이름으로 저장합니다. 정상 저장, 변경 내용 버리기, 모든 변경 취소 시 해당 임시 사본을 지웁니다. 다른 창에서 편집 중인 사본은 그 창이 열려 있는 동안 목록에 올리지 않습니다.

3D 설계, 창작 도구, 페이지·서식 편집기는 탭마다 편집기가 다시 읽을 수 있는 프로젝트 사본을 기록합니다. 첫 편집 후 보통 2초, 사진과 재질처럼 큰 이미지가 있는 도구는 10초 동안 변경 내용을 모읍니다. 드래그 도중이거나 보호된 문서 등 안전한 사본을 만들 수 없는 경우에는 기록을 건너뜁니다. 3D 설계 복구본에는 편집 이력과 설계 데이터, 첨부 자산을 기록합니다. 평소 자동 저장 부담을 줄이기 위해 복구 시에 형상 캐시를 다시 계산합니다. 일반 저장에는 형상 캐시와 미리보기도 가능한 범위에서 함께 기록합니다. 복구본과 내보내기는 기존 파일을 덮어쓰지 않습니다. 원본이 외부에서 바뀌었다면 새 이름을 사용하세요.

복구 자료는 현재 사용자 계정의 앱 데이터 폴더에 있는 `com.estimate.editor/Recovery-v1`에 보관합니다. 별도 암호화는 하지 않습니다. Mac에서는 `~/Library/Application Support`, Windows에서는 `%LOCALAPPDATA%`, Linux에서는 `$XDG_DATA_HOME` 또는 `~/.local/share` 아래에 있습니다. 기록이 끝나지 않은 마지막 입력이나 디스크 공간이 부족할 때의 편집 내용은 복구하지 못할 수 있습니다. 이전 Tauri 앱의 임시 편집 내용은 설치 전에 파일로 저장하세요.

## 준비물

공통으로 Node.js 24.15 이상 24.x, Python 3.12 이상, Git, Rust 1.100.0과 C/C++ 빌드 도구가 필요합니다. Python 경로는 `OFFICER_PYTHON`으로 바꿀 수 있습니다.

| 환경 | 빌드 준비 |
| --- | --- |
| macOS | Xcode 명령줄 도구와 macOS SDK. Intel과 Apple Silicon용 바이너리는 같은 소스로 빌드합니다. |
| Windows x64, ARM64 | 해당 CPU용 Visual Studio C++ 데스크톱 개발 도구, Windows SDK, MSVC Rust 도구 체인. ARM64는 어셈블리 빌드에 Clang이 필요합니다. 설치 파일을 만들 때는 NSIS도 필요합니다. |
| Linux x86-64, ARM64 | Clang, CMake, pkg-config, fontconfig, ALSA 개발 헤더, X11, Wayland, xkbcommon, Vulkan 드라이버와 xdg-utils. Ubuntu 패키지 목록은 [설치본 빌드 작업](../.github/workflows/installers.yml)에서 확인할 수 있습니다. |

Windows용 편집기는 시스템 인쇄에 쓰이는 `Windows.Data.Pdf.dll`과 `prntvpt.dll`을 시작할 때 요구하지 않습니다. [패키지 검사](../scripts/desktop_binary.py)는 두 실행 파일의 시작 시점 DLL 목록을 확인합니다. MSVC와 LLVM-MinGW는 링커에서 지연 로드를 처리합니다. GNU MinGW-w64로 x64를 빌드할 때는 GNU `dlltool`이 필요하며 경로는 `DLLTOOL`로 지정할 수 있습니다.

Windows x64와 ARM64용 배포 빌드는 GPUI 편집기와 3D 계산 프로그램의 PE 섹션을 파일과 메모리 양쪽에서 4 KiB 경계에 맞춥니다. 이렇게 하면 운영체제나 Wine이 큰 코드 영역을 페이지 단위로 직접 매핑할 수 있습니다. 패키지를 만들기 전에 기호를 제거한 실행 파일의 헤더와 실제 섹션 위치를 확인합니다.

## 실행과 패키징

```sh
npm run desktop
npm run desktop -- "검토 문서.docx"
npm run build
```

첫 빌드는 [고정된 소스](../scripts/prepare-studio-native.py)와 [서체](../scripts/prepare-studio-font.py)를 준비하고 각 도구와 3D 계산 프로그램을 컴파일합니다. 네트워크와 충분한 디스크 공간이 필요합니다. 이후 `npm run desktop`은 입력 파일이 같으면 빌드한 앱을 재사용합니다. `npm run build:desktop`은 소스를 확인한 뒤 패키지를 새로 구성합니다.

- 이미 받아 둔 엔진 저장소는 `FOLIO_ENGINE_SOURCES`에 각 도구 하위 폴더가 있는 디렉터리를, 3D는 `FOLIO_SOLID_SOURCE`에 고정된 SolidCraft 체크아웃을 지정할 수 있습니다. 실행 중에 엔진이나 편집기 팩을 내려받지 않습니다.
- 결과는 기본적으로 `native/target/release/bundle`에 있습니다. Mac은 `macos/Folio.app`, Windows는 `windows/Folio/folio-desktop.exe`, Linux는 `linux/Folio/folio-desktop`을 엽니다. 실행 파일과 리소스를 같은 묶음으로 유지하세요. `CARGO_TARGET_DIR`로 출력 폴더를 바꿀 수 있습니다.
- Windows·Linux의 전체 앱은 `python scripts/package-desktop.py`로 EXE 또는 DEB·RPM을 만듭니다. Mac은 [앱·CLI 패키징 절차](open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때)를 따릅니다. `npm run build:mac`과 `npm run build:native`도 GPUI 빌드를 사용합니다.
- Linux에서 패키지를 만들 때는 기본적으로 빌드 폴더에 임시 사본을 둡니다. RPM 도구에 넘기기 어려운 공백이나 한글이 경로에 있으면 시스템 임시 폴더를 씁니다. `/tmp`가 작은 메모리 디스크라면 공백이 없고 여유 공간이 충분한 기존 폴더를 `TMPDIR`로 지정하세요.
- Windows 설치본은 시작 메뉴에 **Folio (GPUI)** 를 등록합니다. 기존 베타의 바로 가기와 제거 항목은 별도로 유지합니다. `python scripts/package-desktop.py --portable`로 설치 파일과 함께 `installers/Folio-portable.zip`을 만들 수 있습니다. 압축을 새 폴더에 모두 풀고 `Folio/folio-desktop.exe`를 실행하세요. x64용과 ARM64용 모두 편집기와 3D 실행 파일의 CPU 종류가 일치해야 합니다.
- 브라우저 미리보기는 `npm run web`, Vite 개발 서버는 `npm run web:dev`로 실행합니다. Android와 이전 호스트의 호환성 검사는 `src-tauri`를 사용합니다. 이때만 `npm run tauri:compat -- …`로 이전 명령을 실행하세요. 현재 데스크톱 실행 파일의 의존성은 `native/Cargo.lock`이 고정합니다.

## 검증과 성능 측정

```sh
python3 -B scripts/prepare-native.py
cargo fmt --manifest-path native/Cargo.toml -- --check
cargo clippy --locked --manifest-path native/Cargo.toml --all-targets --features visual-tests --no-deps -- -D warnings
cargo test --locked --manifest-path native/Cargo.toml --features visual-tests -- --test-threads=2
npm run build:solid
python3 -B engines/studio/native-solid/check.py native/target/solid/release/folio-solid --startup 3
```

Windows에서 Python은 `python`, 실행 파일은 `folio-solid.exe`를 사용하세요. 아래 추가 검사 중 첫 줄은 실제 계산 프로세스로 3D 조작을 확인합니다. 두 번째 줄은 묵음으로 오디오 장치 시작과 탭 전환 후 중지를 확인합니다.

```sh
FOLIO_TEST_SOLID="$PWD/native/target/solid/release/folio-solid" cargo test --locked --manifest-path native/Cargo.toml --features visual-tests solid_native_ -- --ignored --test-threads=1
cargo test --locked --manifest-path native/Cargo.toml --features visual-tests silent_device_clock -- --ignored
```

### 실제 창과 복구

Mac에서 다음 검사는 숨겨진 GPUI 창을 사용합니다. 결과 폴더는 없거나 비어 있어야 합니다. 도구별로 첫 화면, 편집한 화면, 저장 후 다시 연 화면과 새 파일을 남깁니다. `FOLIO_CHECK_TOOLS=solid,cad`로 일부만 실행하고 `FOLIO_CHECK_DESIGN`에 추가 검사할 설계 파일을 지정할 수 있습니다.

추가 검사는 환경 변수로 선택합니다. 여러 항목을 함께 사용할 수 있습니다.

| 환경 변수 | 확인하는 동작 |
| --- | --- |
| `FOLIO_CHECK_BUTTONS=1` | 각 편집기의 첫 화면에서 도구 모음 버튼을 모두 눌러 연결을 확인하고 이름, 아래 화살표를 누른 횟수, 클릭 좌표를 `<편집기>-buttons.json`에 기록. 파일 대화 상자나 장치 사용을 피하기 위해 명령 처리 직전에서 멈춤 |
| `FOLIO_CHECK_NARROW=1` | 625 × 380 창에서 도구 모음 이동, 패널 표시와 실제 클릭 |
| `FOLIO_CHECK_RECENT=1` | 최근 문서 검색과 이전 탭 복귀 |
| `FOLIO_CHECK_EXCHANGE=1` | 보내기 버튼, 사본의 별도 탭과 저장 경로, 원본 지문 유지 |
| `FOLIO_CHECK_PRINT=1` | 인쇄 미리 보기에서 확대, 쪽 맞춤, 여러 쪽 이동, 탭 복귀. 인쇄 작업을 전송하지 않음 |

`FOLIO_CHECK_LOADING`에 미리보기 없이 저장된 대형 설계 파일을 지정하면 이력 계산 중인 화면을 `partial.png`로 남깁니다. 이 검사는 계산이 몇 초 이상 걸리는 설계에서 탭을 바꾼 뒤 돌아와 닫고 원본 내용이 바뀌지 않았는지 확인합니다.

`FOLIO_CHECK_DESIGN`에 설계 파일을 지정하고 `FOLIO_CHECK_INSPECTOR=1`을 추가하면 부품과 피처 이력 목록을 끝까지 스크롤해 첫 행과 마지막 행의 표시 여부를 검사합니다. 형상 계산이 끝난 뒤 같은 화면을 9회 갱신해 각 목록의 중앙값을 출력합니다.

`FOLIO_CHECK_LAUNCHES=5`로 실행하면 다른 편집 검사 대신 홈에서 3D 설계를 다섯 번 열고 닫습니다. 매번 홈 버튼과 같은 동작을 실행한 시점부터 빈 격자를 그릴 때까지, 이어 직육면체를 만들고 그릴 때까지의 누적 시간을 각각 기록합니다. 첫 번째 직육면체는 `first-solid.png`로 확인할 수 있습니다. 화면 캡처 시간은 두 측정에서 제외합니다.

`FOLIO_CHECK_LAUNCHES`와 `FOLIO_CHECK_DESIGN`을 함께 지정하면 해당 파일을 지정한 횟수만큼 열고 닫습니다. 매번 탭을 여는 시점부터 편집 가능한 설계를 그릴 때까지의 시간을 기록합니다. 열기 사이에는 화면을 저장하거나 캐시 쓰기가 끝날 때까지 기다리지 않습니다. 속성 목록의 행 수와 원본 파일이 유지되는지 확인하고 마지막 화면을 `design-ready.png`로 저장합니다.

홈을 캡처한 직후 시작하는 것이 기본 동작입니다. `FOLIO_CHECK_HOME_MS=5000`을 추가하면 첫 실행 전에만 홈에서 5초 기다립니다. 새 설치 직후의 시간과 비교할 때는 이 대기 시간도 함께 기록하세요. `FOLIO_PROFILE=1`로 계산 프로세스의 첫 응답 시간과 탭 인계 여부도 볼 수 있습니다.

```sh
cargo build --locked --manifest-path native/Cargo.toml --features visual-tests
native/target/debug/folio-desktop --native-check "$(mktemp -d)"
FOLIO_CHECK_LAUNCHES=5 native/target/debug/folio-desktop --native-check "$(mktemp -d)"
python3 -B scripts/macos/check-recovery.py native/target/debug/folio-desktop
```

[Linux 창 검사](../scripts/linux/check_gpui.py)는 전용 X11 세션에서 한글 파일을 편집하고 저장·닫기·다시 열기를 확인합니다. `--expect-plate`는 검사 도구로 만든 판의 구멍 두 개가 화면에 보이는지도 확인합니다. Xvfb, xauth, xdotool, dbus-x11, Mesa와 Pillow가 필요합니다.

```sh
dir="$(mktemp -d)"
python3 -B engines/studio/native-solid/check.py /usr/lib/folio/folio-solid --startup 2 --artifacts "$dir"
python3 -B scripts/linux/check_gpui.py /usr/bin/folio-desktop   --design "$dir"/test-*/"판형 설계.solidcraft" --expect-plate --captures "$dir/screens"
```

### 탭 준비와 픽셀 변환

`FOLIO_PROFILE=1`로 앱을 시작하면 `main` 진입부터 GPUI가 첫 창을 그릴 때까지 걸린 시간, 도구가 첫 장면을 준비한 시간, 3D 미리보기 준비 시간을 표준 오류에 따로 기록합니다. 프로그램 시작 전 운영체제의 파일 검증과 화면 주사 시간은 포함하지 않습니다. 새 설계의 빈 화면과 기존 부품을 편집할 수 있는 시점을 구분해서 비교하세요.

3D 계산 시간과 저장 전후의 파일 크기는 다음과 같이 비교합니다. 원본과 저장 사본은 서로 다른 사용자 캐시에서 엽니다. 측정값에는 계산 프로세스 시작과 화면에 필요한 형상 전송이 포함됩니다. 실행이 끝나면 임시 파일을 정리합니다.

```sh
python3 -B engines/studio/native-solid/check.py native/target/solid/release/folio-solid --roundtrip-design "조립품.solidcraft"
```

```sh
rustc --edition=2024 -O native/examples/preview_pixels.rs -o /tmp/folio-pixels
/tmp/folio-pixels
```

[픽셀 변환기](../native/src/studio/pixels/convert.rs)는 ARM64 NEON과 x86-64 AVX2·SSSE3를 실행 시 선택하고 해당 기능이 없으면 일반 코드로 처리합니다. 예제는 같은 입력의 결과를 전부 비교한 뒤 720p, 1080p, 4K에서 각각 31회 중앙값을 출력합니다. `--once`는 정렬되지 않은 입력과 블록 끝부분까지 결과만 대조합니다.

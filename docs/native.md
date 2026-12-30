# Folio GPUI 데스크톱

`npm run desktop`은 macOS, Windows, Linux에서 [같은 Rust 프로그램](../native/src/main.rs)을 엽니다. 설치본의 실행 파일 이름은 `folio-desktop`입니다. macOS 앱 식별자는 기존과 같은 `com.estimate.editor`입니다. `estimate-editor`가 실행되면 이전 설치본을 연 것입니다. 소스 폴더에서 빌드하는 작업만으로 설치본이 교체되지는 않습니다.

## 창과 편집기

- GPUI에서 시작 화면, 최근 파일, 탭, 파일 열기와 저장을 처리합니다. 시작할 때 창작 도구 17개를 읽거나 웹 편집기를 실행하지 않습니다.
- **3D 설계**는 [전용 실행 파일](../engines/studio/native-solid) `folio-solid`을 별도 창으로 엽니다. 모델을 여는 동안에도 문서 창을 사용할 수 있습니다. 첫 실행에 문제가 있어 10초 이내 오류로 종료되면 기존 WebAssembly 편집기를 시도합니다. 사용자가 정상 종료한 창은 다시 열지 않습니다.
- Mac에서는 3D 엔진을 `Folio.app/Contents/Helpers/Folio 3D.app`에 함께 설치합니다. 이 보조 앱은 별도로 서명하며, Finder의 문서 연결은 바깥쪽 Folio 앱이 처리합니다. 응용 프로그램 폴더로 옮길 때는 `Folio.app` 하나만 복사하세요.
- 탐색기나 Finder의 **연결 프로그램**에서 Folio를 선택해 `.solidcraft`와 STEP 파일을 열 수 있습니다. Mac 설치 마법사는 기존 문서 17개 형식만 기본 앱 변경 대상으로 표시합니다. Linux 패키지는 파일 관리자에 `application/x-solidcraft`와 `model/step`을 등록합니다.
- Markdown은 원문과 미리보기를 함께 봅니다. DOCX, PPTX, XLSX, HWPX와 HWP는 문단이나 셀을 선택해 편집합니다. 수식 등 읽기 전용 항목은 그대로 둡니다. HWP는 새 이름으로만 저장합니다. CSV와 TSV는 원문을 편집합니다. macOS는 시스템 텍스트 입력기와 PDFKit으로 PDF 보기 및 한글 문서 미리보기를 제공합니다.
- macOS에서 32MB 이하의 DOC·RTF·ODT는 새 DOCX 사본으로, PPT·ODP는 새 PPTX 사본으로 엽니다. 원본은 바뀌지 않습니다. PPT·ODP에는 `/Applications`에 설치된 LibreOffice가 필요합니다. LibreOffice가 없으면 DOC·RTF·ODT는 macOS 기본 변환기로 가져오며 표·그림·쪽 배치가 바뀔 수 있습니다. 암호·매크로·전자서명이나 자동으로 불러오는 외부 자료가 있는 문서는 가져올 수 없습니다.
- Windows와 Linux에서는 32MB 이하의 DOC·RTF·ODT를 같은 기준으로 검사한 뒤 그 사본을 번들에 포함된 WordCraft로 엽니다. 서식과 쪽 배치를 확인한 뒤 새 DOCX로 내려받으세요. PPT·ODP는 먼저 PPTX로 저장한 뒤 열어 주세요.
- 전체 페이지에서 표와 도형을 배치하거나 다른 창작 도구를 쓰려면 고급 편집기를 엽니다. Mac에서는 필요할 때 앱 안에 WebKit 탭을 엽니다. Windows와 Linux에서는 기본 브라우저에 로컬 편집기를 엽니다. 해당 탭에서 저장을 마칠 때까지 Folio를 실행해 두세요. 이전 데스크톱 AI 제공자 로그인은 GPUI에 연결되지 않았습니다.
- macOS에서 **⌘T**로 탭을 열고 **⌘W**로 닫습니다. Windows와 Linux에서는 **Ctrl+T**, **Ctrl+W**를 사용합니다. **Ctrl+Tab**과 **Ctrl+Shift+Tab**으로 문서를 바꿉니다.
- Windows와 Linux의 저장·복구 확인 창에서 **Tab**이나 방향키로 버튼을 선택하고 **Enter**로 실행하거나 **Esc**로 취소합니다.

Windows와 Linux의 보조 편집기는 `127.0.0.1`의 임시 포트에 번들 리소스를 제공합니다. 직접 선택한 파일 하나에 대해 60초간 유효한 일회성 주소를 만듭니다. 브라우저에서는 다운로드로 저장합니다. Mac의 보조 편집기는 앱 전용 `folio://localhost` 주소와 시스템 저장 대화상자를 씁니다.

Windows와 Linux에서 도구를 다시 열면 설치된 모듈의 길이와 SHA-256을 검증합니다. 브라우저가 유효한 사본을 가지고 있다면 큰 WebAssembly 파일을 다시 보내지 않습니다. 선택한 문서의 응답에는 `Cache-Control: no-store`를 지정합니다.

Windows와 Linux의 GPUI 창은 시스템 글꼴로 한글을 표시할 수 있는지 먼저 확인합니다. 한글 글자가 누락되면 앱에 포함한 Folio Sans를 백그라운드에서 검증하고 불러옵니다. 운영체제에 글꼴을 설치하지 않습니다.

## 문서 저장과 복구

TXT, Markdown, CSV, TSV는 8 MiB까지 편집할 수 있습니다. UTF-8, CP949와 BOM이 있는 UTF-16 문서를 읽고 기존 인코딩과 줄바꿈을 보존합니다. CP949에 없는 문자를 입력한 경우 원본을 덮어쓰기 전에 알립니다.

Windows와 Linux에서는 64 KiB 이상의 텍스트와 Markdown 미리보기를 화면에 보이는 문단부터 배치합니다. 화면 밖으로 이동할 때 필요한 부분을 추가로 그립니다. 찾기·전체 선택·저장은 문서 전체에 적용되며 화면에 맞춘 자동 줄바꿈은 파일에 추가되지 않습니다.

GPUI 문서 탭에서 입력을 시작하면 약 1.5초마다 수정 사항을 모아 기록합니다. 원본 사본은 처음 한 번만 쓰고 이후에는 바뀐 문단과 셀을 별도 파일에 저장합니다. 앱이 예기치 않게 종료됐다면 다시 실행하고 시작 화면의 **복구 가능한 문서**에서 파일을 선택하세요. 복구본은 새 이름으로 저장합니다. 정상 저장, 변경 내용 버리기, 모든 변경 취소 시 해당 임시 사본을 지웁니다. 다른 창에서 편집 중인 사본은 그 창이 열려 있는 동안 목록에 올리지 않습니다.

복구 자료는 현재 사용자 계정의 앱 데이터 폴더에 있는 `com.estimate.editor/Recovery-v1`에 보관합니다. 별도 암호화는 하지 않습니다. Mac에서는 `~/Library/Application Support`, Windows에서는 `%LOCALAPPDATA%`, Linux에서는 `$XDG_DATA_HOME` 또는 `~/.local/share` 아래에 있습니다. 기록이 끝나지 않은 마지막 입력이나 디스크 공간이 부족할 때의 편집 내용은 복구하지 못할 수 있습니다. 3D 설계와 고급 편집기는 각자 복구 기능을 관리합니다. 이전 Tauri 앱의 임시 편집 내용은 설치 전에 파일로 저장하세요.

## 준비물

공통으로 Node.js 24.15 이상 24.x, Python 3.12 이상, Git, Rust 1.100.0과 C/C++ 빌드 도구가 필요합니다. Python 경로는 `OFFICER_PYTHON`으로 바꿀 수 있습니다.

| 환경 | 빌드 준비 |
| --- | --- |
| macOS | Xcode 명령줄 도구와 macOS SDK. Intel과 Apple Silicon용 바이너리는 같은 소스로 빌드합니다. |
| Windows x64, ARM64 | 해당 CPU용 Visual Studio C++ 데스크톱 개발 도구, Windows SDK, MSVC Rust 도구 체인. ARM64는 어셈블리 빌드에 Clang이 필요합니다. 설치 파일을 만들 때는 NSIS도 필요합니다. |
| Linux x86-64, ARM64 | Clang, CMake, pkg-config, fontconfig, X11, Wayland, xkbcommon, Vulkan 드라이버와 xdg-utils. Ubuntu 패키지 목록은 [설치본 빌드 작업](../.github/workflows/installers.yml)에서 확인할 수 있습니다. |

## 실행과 패키징

프로젝트 루트에서 `npm run desktop`을 실행합니다. 새 체크아웃에는 npm 의존성을 설치합니다. 첫 빌드에는 시간이 걸립니다. 그다음부터 입력이 바뀌지 않았다면 완성된 앱을 사용합니다. 인수로 파일을 넘길 수도 있습니다.

```sh
npm run desktop -- "검토 문서.docx"
```

문서 편집기만 사용하려면 엔진 팩이 없어도 됩니다. 창작 도구를 추가하려면 [엔진 17개](../engines/studio/README.md)를 빌드하거나 검증된 ZIP을 가져온 뒤 다시 빌드합니다. 일부 팩만 복사하거나 서로 다른 배포본을 섞으면 검증에 실패합니다.

```sh
npm ci
npm run studio:install -- /path/to/Folio-Studio-0.1.0-beta.1.zip
npm run studio:verify
npm run build:desktop
```

- 전체 빌드는 고정된 SolidCraft 소스와 패치를 확인해 전용 3D 실행 파일도 만듭니다. 빌드할 때 로컬 원본을 지정하려면 `FOLIO_SOLID_SOURCE`에 고정된 리비전의 체크아웃 경로를 넣습니다. 실행할 때는 엔진을 내려받지 않습니다. WebAssembly 경로만 검사할 때는 `npm run build:desktop -- --wasm-only`를 사용합니다.
- 결과는 기본적으로 `native/target/release/bundle`에 있습니다. Mac은 `macos/Folio.app`, Windows는 `windows/Folio/folio-desktop.exe`, Linux는 `linux/Folio/folio-desktop`을 엽니다. 실행 파일과 리소스를 같은 묶음으로 유지하세요. `CARGO_TARGET_DIR`로 출력 폴더를 바꿀 수 있습니다.
- Windows·Linux의 전체 앱은 `python scripts/package-desktop.py`로 EXE 또는 DEB·RPM을 만듭니다. Mac은 [앱·CLI 패키징 절차](open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때)를 따릅니다. `npm run build:mac`과 `npm run build:native`도 GPUI 빌드를 사용합니다.
- Linux에서 패키지를 만들 때는 기본적으로 빌드 폴더에 임시 사본을 둡니다. RPM 도구에 넘기기 어려운 공백이나 한글이 경로에 있으면 시스템 임시 폴더를 씁니다. `/tmp`가 작은 메모리 디스크라면 공백이 없고 여유 공간이 충분한 기존 폴더를 `TMPDIR`로 지정하세요.
- Windows 설치본은 시작 메뉴에 **Folio (GPUI)** 를 등록합니다. 기존 베타의 바로 가기와 제거 항목은 별도로 유지합니다. `python scripts/package-desktop.py --portable`로 설치 파일과 함께 `installers/Folio-portable.zip`을 만들 수 있습니다. 압축을 새 폴더에 모두 풀고 `Folio/folio-desktop.exe`를 실행하세요. x64용과 ARM64용 모두 편집기와 3D 실행 파일의 CPU 종류가 일치해야 합니다.
- `npm start`는 브라우저 미리보기입니다. Android와 이전 호스트의 호환성 검사는 `src-tauri`를 사용합니다. 이때만 `npm run tauri:compat -- …`로 이전 명령을 실행하세요. 현재 데스크톱 실행 파일의 의존성은 `native/Cargo.lock`이 고정합니다.

## 검증과 성능 측정

```sh
python3 -B scripts/prepare-native.py
cargo test --locked --manifest-path native/Cargo.toml --features visual-tests
cargo clippy --locked --manifest-path native/Cargo.toml --all-targets --features visual-tests --no-deps -- -D warnings
cargo run --locked --release --manifest-path native/Cargo.toml --example studio_load -- solid
```

마지막 명령은 팩 읽기·검증·압축 해제에 걸린 첫 요청 시간과 9회 반복한 중앙값을 출력합니다. `solid` 뒤에 팩이 있는 폴더를 지정할 수 있습니다. 생략하면 `vendor/studio`를 사용합니다. 전용 3D 창의 시작 시간과 분리해서 해석하세요.

보조 편집기는 확인된 팩을 최대 8개 작업으로 나눠 병렬로 풉니다. 첫 블록에서 WebAssembly 헤더를 검사하고 순서대로 전송합니다. 작업 하나당 최대 4 MiB짜리 출력 버퍼 두 개를 재사용합니다. 총 메모리에는 압축 데이터, 디코더와 브라우저 자체가 사용하는 공간이 더해집니다. 브라우저가 요청을 취소하면 남은 전송과 작업을 중단합니다. 같은 읽기 경로에서 전체 모듈 해시를 확인하려면 예제의 인수를 `--stream --once solid`로 바꾸세요.

모든 팩은 압축을 풀기 전에 SHA-256을 확인합니다. x64에서는 `ring`이 실행할 CPU에 맞춰 SHA-NI, AVX, SSSE3 또는 기본 명령으로 구현한 어셈블리를 선택합니다. Windows ARM64에서는 운영체제에 ARMv8 암호화 명령 지원 여부를 묻습니다. Mac·Linux ARM64에서는 RustCrypto의 SHA2 가속을 사용합니다. 전용 명령이 없는 CPU에서도 같은 파일을 열고 검증할 수 있습니다.

Windows와 Linux 설치본 빌드 작업은 `FOLIO_BUILD_LOAD_PROBE=1`로 검사 도구를 함께 빌드합니다. 도구 자체는 배포하지 않습니다. 설치된 3D 팩을 끝까지 읽고 복원한 WebAssembly의 SHA-256도 확인합니다.

Linux x64에서는 QEMU 사용자 모드로 같은 실행 파일을 네 가지 CPU 설정에서 검사합니다. 아래 명령은 소스 폴더에서 그 검사를 재현합니다. `--once`는 한 번만 실행하고 복원한 모듈의 해시를 출력합니다. 에뮬레이션 시간은 실제 CPU 간 속도 비교에 사용할 수 없습니다.

```sh
cargo build --locked --release --manifest-path native/Cargo.toml --example studio_load
for cpu in qemu64 Nehalem Haswell-v4 max; do
  qemu-x86_64 -cpu "$cpu" native/target/release/examples/studio_load --stream --once solid vendor/studio
done
```

Windows에서는 DirectX 렌더러 생성에 실패하면 문서를 열기 전에 창 표시 방식을 바꿔 한 번 다시 실행합니다. Wine에서는 DirectComposition을 거치지 않고 처음부터 창에 직접 표시합니다. 환경 변수 `GPUI_DISABLE_DIRECT_COMPOSITION`을 직접 지정하면 그 값을 따릅니다. 터치패드 제스처 서비스를 초기화할 수 없는 환경에서는 마우스와 키보드로 계속 작업할 수 있습니다. [Windows용 GPUI 변경 내역](../vendor/native/gpui/README.md)에서 소스와 검증 절차를 확인할 수 있습니다.

Windows의 3D 설계 창은 기본으로 Direct3D 12를 사용합니다. [Wine에서 Windows 실행 파일을 열 때](../engines/studio/native-solid/windows-graphics.patch)는 그래픽 API가 자동으로 설정돼 있으면 Vulkan을 선택합니다. 사용자가 지정한 그래픽 API나 `WGPU_BACKEND`는 유지합니다.

Linux는 `libbrotlidec.so.1`을 찾으면 시스템 Brotli 디코더를 사용합니다. 이 라이브러리가 없어도 내장된 Rust 디코더로 같은 팩을 열 수 있습니다. Windows와 Linux 설치본의 검증 작업은 각 CPU에서 앱을 실행하기 전에 편집기와 3D 엔진이 모두 지정한 아키텍처인지 확인합니다. 수동으로 확인하려면 설치한 폴더를 지정해 `python scripts/check-installer.py 경로 --arch x64` 또는 `--arch arm64`로 실행하세요.

세 운영체제에서 [3D 창 검사](../engines/studio/native-solid/README.md)를 실행할 수 있습니다. `--startup 3`은 새 임시 프로필에서 한 번, 같은 프로필에서 두 번 창을 열고 닫습니다. `--startup-design 파일.solidcraft`를 붙이면 원본 사본으로 검사합니다. `wall_ms`는 전용 프로세스를 시작할 때부터 3D 뷰 준비까지, `interactive_ms`는 별도 편집 검사에서 파일 로딩을 마치고 뷰포트가 열릴 때까지 걸린 시간입니다. Windows에서는 다음처럼 실행합니다.

```powershell
python -X utf8 -B engines/studio/native-solid/check.py native/target/solid/release/folio-solid.exe --startup 3 --screenshot
```

Linux에서는 GPUI를 시작한 뒤 설계가 실제로 그려질 때까지도 확인할 수 있습니다. 아래 예시는 [3D 창 검사](../engines/studio/native-solid/README.md)의 `--artifacts`로 만든 판을 사용합니다. `--expect-plate`를 쓰면 별도 Xvfb 화면에서 판과 두 구멍을 확인한 뒤 원본 보존 여부를 검사합니다. Xvfb, xdotool, D-Bus, Pillow와 Vulkan 드라이버가 필요합니다. 다른 형태의 모델을 열 때는 `--expect-plate`를 생략하세요.

```sh
python3 -B scripts/linux/check_gpui.py /usr/bin/folio-desktop \
  --design "/path/to/test-folder/판형 설계.solidcraft" --expect-plate --captures /tmp/folio-plate
```

Mac에서는 같은 소스로 다른 플랫폼의 GPUI 편집기 검사도 실행할 수 있습니다. 시각 검사는 새 출력 폴더에만 예제와 화면을 기록합니다. `FOLIO_CHECK_PANEL`에 쉼표로 구분한 도구 이름을 넣으면 보조 편집기에서 저장할 준비가 될 때까지 걸린 시간을 기록합니다.

```sh
cargo test --locked --manifest-path native/Cargo.toml --features portable-check,visual-tests
cargo build --locked --manifest-path native/Cargo.toml --features visual-tests
python3 -B scripts/macos/check-recovery.py native/target/debug/folio-desktop
FOLIO_CHECK_OFFICE=1 FOLIO_CHECK_PANEL=cad,photo,sheet native/target/debug/folio-desktop --native-check /tmp/folio-new-check
FOLIO_CHECK_MARKDOWN_ROWS=5000 native/target/debug/folio-desktop --native-check /tmp/folio-long-markdown
FOLIO_CHECK_MODEL_CLICKS=4 SOLIDCRAFT_PROFILE_STARTUP=1 native/target/debug/folio-desktop --native-check /tmp/folio-model-clicks
python3 -B engines/studio/native-solid/check.py native/target/solid/release/folio-solid --startup 3 --screenshot
```

`FOLIO_CHECK_MARKDOWN_ROWS`는 지정한 수의 제목과 본문을 만들어 원문과 미리보기를 나란히 엽니다. 문서 끝에 한글을 입력하고 저장한 뒤 전체 파일과 미리보기를 대조합니다. 다른 시각 검사와 별도로 실행하세요.

`FOLIO_CHECK_MODEL_CLICKS`는 시작 화면에서 3D 설계를 지정한 횟수만큼 클릭합니다. 먼저 `npm run build:solid`로 네이티브 설계 도구를 준비하세요. 각 빈 설계 창에서 뷰포트가 그려지면 2분 안에 해당 창만 닫으세요. 같은 GPUI 창으로 돌아와야 다음 검사가 진행됩니다. 로그의 `GPUI home click`부터 `app up (3D view ready)`까지 측정하면 프로세스 실행 시간도 포함됩니다.

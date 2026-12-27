# Folio Rust 시험판

Mac에서 Rust와 [GPUI](https://www.gpui.rs/)로 문서 창, 파일 메뉴, 탭과 편집 입력을 구현하는 별도 실행 대상입니다. 전체 편집기에는 Tauri와 WebKit이 계속 필요합니다. 시험판은 `com.estimate.folio.native`라는 별도 앱 식별자를 쓰고, 설치된 Folio와 파일 연결은 그대로 둡니다.

## 확인할 수 있는 동작

- 상단 메뉴와 열린 문서가 한 줄에 표시됩니다. **⌘T**로 새 탭을 열고 **Ctrl+Tab**, **Ctrl+Shift+Tab**으로 문서를 바꿉니다. **⌘W**로 닫고 **⌘Q**로 종료합니다.
- 한글 입력과 실행 취소는 macOS의 텍스트 편집기를 사용합니다. Markdown은 원문을 편집하면서 미리보기를 볼 수 있습니다.
- DOCX, PPTX, XLSX와 HWPX는 지원하는 문단이나 셀을 골라 편집합니다. 읽기 전용으로 표시된 항목은 수정할 수 없습니다. 표의 배치, 도형과 차트를 페이지 위에서 편집하려면 전체 앱을 사용하세요.
- HWP는 같은 소스에서 빌드한 RHWP 라이브러리를 사용합니다. 편집한 HWP는 원본에 덮어쓸 수 없으며 새 이름으로 저장합니다. PDF는 읽기 전용입니다. CSV와 TSV는 원문으로 편집합니다.
- 소스에 포함된 시험판에는 창작 도구 17개와 전체 앱의 AI 연결을 통합하지 않았습니다. 이 빌드의 저장 경로를 확인할 때는 문서 사본을 사용하세요.

## 빌드하기

Apple Silicon Mac, Xcode, Rust 1.100.0과 Node.js 24에서 확인했습니다. 저장소 루트에서 npm 의존성을 설치한 뒤 실행합니다. 별도 빌드 폴더가 필요하면 `CARGO_TARGET_DIR`을 지정하세요.

```sh
RUSTUP_TOOLCHAIN=1.100.0 npm run build:native
open "${CARGO_TARGET_DIR:-native/target}/release/bundle/macos/Folio Rust.app"
```

빌드 스크립트가 [고정된 한글 엔진 원본](../vendor/rhwp/source/manifest.json)과 패치 해시를 검사하고 `native/.deps`에 필요한 소스를 준비합니다. 기존 설치본을 교체하거나 앱을 등록하는 설치 단계는 없습니다.

```sh
python3 -B scripts/prepare-native.py
cd native
cargo +1.100.0 test --locked
cargo +1.100.0 clippy --locked --all-targets --features visual-tests -- -D warnings
```

## 검증 범위

로컬에서 단위 테스트 9개와 별도 시각 검사로 문서 전환, 좁은 창, 메뉴 이동, 한글 입력, 저장·다시 열기, 종료를 확인했습니다. 실제 한컴 및 Office와의 전체 레이아웃 일치나 다른 Mac의 설치 동작은 보증하지 않습니다. [Cargo.lock](../native/Cargo.lock)의 의존성 검토와 배포 고지는 전체 앱의 인벤토리와 별도로 확인해야 합니다. 공개 후보에는 시험판 소스만 포함합니다.

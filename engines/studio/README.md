# Folio 편집 엔진 빌드와 확인

이 문서는 웹과 이전 호환 빌드용 Studio 팩을 다룬다. [현재 데스크톱](../../docs/native.md)은 18개 도구를 GPUI로 열며 `.ofw` 팩을 설치하거나 읽지 않는다. 데스크톱은 `npm run build:desktop`으로 [3D 계산 프로그램](native-solid/README.md)까지 함께 빌드한다.

기본 소스로 문서 편집기를 빌드할 수 있다. Folio 안에서 창작 도구를 사용하려면 같은 버전의 Studio 팩 17개를 모두 설치하거나 [고정된 소스에서 직접 빌드](#엔진을-바꾸는-경우)한다. 일부만 설치하면 검증에 실패한다. [기본 개발 환경](../../README.ko.md#개발-실행)을 준비하고 프로젝트 최상위 폴더에서 실행한다.

## 같은 버전의 ZIP이 있는 경우

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run studio:install -- /path/to/Folio-Studio-0.1.0-beta.1.zip
node scripts/prepare-studio.mjs --full
npm run build
npm test -- --maxWorkers 2
```

`--full`은 압축을 해제해서 WASM도 검사한다. `vendor/studio/*.ofw`, `public/studio`의 연동 코드와 명령 목록, `vendor/studio.json`은 같은 빌드에서 나온 한 세트로 배포한다. Mac CLI도 이 모듈의 해시를 사용하므로 세트가 바뀌면 앱과 CLI를 함께 빌드한다.

### 압축과 배포

`.ofw`는 Wasm을 각각 최대 4MiB인 독립 Brotli 블록으로 묶는다. 파일 앞의 `OFB1`, 전체 길이, 블록 수, 블록 크기, 각 압축 길이 뒤에 블록이 이어진다. 수치는 리틀엔디언 32비트 정수다. 배포판은 파일 해시와 길이를 확인한 뒤 요청된 편집기만 푼다. Mac 앱과 CLI가 같은 [압축 해제 코드](packed.rs)를 사용한다. 일반 웹 서버용은 `npm run build:web`이 각 파일을 표준 gzip으로 변환한다. 웹용 `dist`를 그대로 앱에 넣으면 리소스가 중복되므로 Mac 앱은 Tauri 빌드 명령을 사용한다.

## 엔진을 바꾸는 경우

[sources.json](sources.json)이 17개 엔진의 소스, 커밋, 번역, 바인딩 버전과 호출 규약을 지정한다. `scripts/studio-pins.mjs`는 엔진이 사용하는 패치의 해시를 계산한다. 일반 빌드는 이 값이 다르면 중단한다.

### 소스 준비

`studio:fetch`는 아직 존재하지 않는 경로에 작업 폴더를 만든다. 아래 예시는 macOS·Linux용이다. **빌드는 이 복사본의 소스를 직접 수정한다.** 작업 중인 Git 저장소를 연결하지 않는다.

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
STUDIO_TMP="$(mktemp -d)" || exit 1
WORK="$STUDIO_TMP/folio-studio"
printf '임시 빌드 폴더  %s\n' "$STUDIO_TMP"
npm run studio:fetch -- "$WORK"
```

고정된 입력은 [엔진 17개, 번역 6개, 라이브러리 2개](provenance.json)로 모두 25개다. 직접 준비할 때는 각 저장소를 지정된 커밋으로 체크아웃하고 변경 사항이 없는지 확인한다.

- 엔진은 `$WORK/repos/<id>`에 `https://github.com/<repo>`의 `revision`을 체크아웃한다.
- `translations`가 있으면 [craft-i18n](https://github.com/storytold/craft-i18n)의 해당 커밋을 `$WORK/repos/lang-<id>`에 준비한다.
- CAD와 PDF는 [craft-libs](https://github.com/storytold/craft-libs)에서 각각 `dwg`, `pkcs7`에 지정된 커밋을 `$WORK/repos/dwg`, `$WORK/repos/pkcs7`에 준비한다.

### 컴파일과 패키징

1. 엔진 빌드에는 Rust 1.100.0, 해당 버전의 `wasm32-unknown-unknown` 타깃, Git과 Python 3가 필요하다. 기본 명령은 Windows에서 `python`, 다른 환경에서 `python3`이다. `OFFICER_PYTHON`으로 실행 파일을 지정할 수도 있다. 앱 빌드용 Rust 버전은 그대로 두고 엔진 스크립트가 1.100.0을 선택한다.
2. `wasm-bindgen-cli`의 `wasm-bindgen` 실행 파일을 버전별로 준비한다. 사진 편집과 재질 제작에는 `$WORK/bindgen-0.2.130`, 나머지 15개에는 `$WORK/bindgen-0.2.129`를 사용한다. `WASM_OPT`는 Binaryen 134의 `wasm-opt` 실행 파일 경로로 지정한다. 기본값은 `$WORK/binaryen-version_134.a/bin/wasm-opt`다.
3. Mac에서 3D 엔진을 빌드할 때는 WASM을 지원하는 LLVM의 `clang`과 `llvm-ar`가 필요하다. Homebrew의 LLVM 경로와 Rust `llvm-tools-preview`의 `llvm-ar` 경로를 자동으로 확인한다. 별도 도구를 쓰면 `CC_wasm32_unknown_unknown`과 `AR_wasm32_unknown_unknown`으로 지정한다.
4. 처음에는 아래 명령으로 전체를 빌드한다. 현재 버전의 팩 17개가 이미 있고 일부만 갱신할 때는 두 `node` 명령의 `"$WORK"` 뒤에 엔진 이름을 추가한다. 예를 들어 문서 교정과 슬라이드 디자인은 `word deck`이다.

```sh
node scripts/rebuild-studio.mjs --check "$WORK"
node scripts/rebuild-studio.mjs --build "$WORK"
npm run build
```

기존 `0.1.0-beta.1` ZIP의 팩 17개도 그대로 쓸 수 있다. 이 설치본을 소스에서 현재 버전으로 갱신하려면 변경된 네 엔진을 한 번에 교체한다.

```sh
node scripts/rebuild-studio.mjs --build "$WORK" solid texture effect film
```

한 엔진의 변경만 시험하려면 `--compile "$WORK" solid`처럼 실행한다. `--build`와 `scripts/adapt-studio.mjs`는 선택하지 않은 팩의 버전이 다르면 교체 전에 누락된 엔진 이름을 알려 준다. [3D 설계와 3D 페인팅의 첫 화면 측정 방법](solid-pipelines/README.md)도 참고한다.

`--check`는 버전과 입력 경로를 검사한다. `--compile`은 검증용 결과만 작업 경로에 남기고 저장소의 팩을 변경하지 않는다. `--build`는 각 엔진에 패치를 적용하고 잠긴 Cargo 의존성으로 컴파일한 후 바인딩을 생성해 `wasm-opt -Os`를 실행한다. Cargo 의존성이 로컬에 없으면 네트워크가 필요하다. 동시에 여러 도구가 동일한 저장소의 배포 세트를 갱신하지 않도록 한 프로세스에서 실행한다. 출력 경로 `$WORK/bindgen/<id>`가 이미 있으면 이전 결과와 섞이지 않도록 중단한다. 새 빌드는 별도 빈 작업 경로에서 다시 시작한다.

`officer-build.json`에는 입력 해시와 생성된 바인딩 및 최적화된 모듈의 해시가 남는다. `scripts/adapt-studio.mjs`에서 이를 대조하고 배포 세트를 만든 후 전체 검사를 실행한다. 로컬에서 수정된 소스나 컴파일러 경로까지 같다는 것을 증명하는 서명은 아니다. 배포 전 [NOTICE](../../public/studio/NOTICE.txt)와 라이선스 검사 결과도 확인한다.

같은 소스 트리로 3D 엔진을 두 번 빌드했을 때, 자바스크립트 바인딩은 일치했지만 최적화된 WebAssembly 파일의 해시는 달랐다. 이 절차로 직접 빌드한 결과가 배포 팩과 바이트 단위로 같다고 보장하지 않는다. 기존 팩을 확인할 때는 그 팩과 함께 만든 `vendor/studio.json`을 사용한다. 다시 빌드할 때는 바인딩, 팩, 해시 목록을 한 세트로 만들고 아래의 실제 편집 검사를 반복한다.

### 임시 빌드 폴더 정리

엔진을 모두 컴파일하면 임시 파일이 수십 GB까지 늘어날 수 있습니다. 빌드와 고지 확인을 마친 뒤 `du -sh "${WORK:?}"/*`로 소스와 캐시가 차지한 공간을 확인하세요. `--compile`의 결과물은 `$WORK/bindgen`에만 있으므로 필요한 파일을 먼저 옮기세요. 실행 중인 빌드가 없고 저장소의 최종 팩이 `npm run studio:verify`를 통과하면, 위에서 만든 `$STUDIO_TMP` 전용 폴더를 Finder나 파일 관리자에서 정리할 수 있습니다. 직접 지정한 `CARGO_TARGET_DIR`은 다른 프로젝트도 쓸 수 있습니다.

`prepare-studio.mjs --from`은 비교용 입력 파일을 그대로 두고 별도 폴더에 결과를 씁니다. 실패하면 이번에 만든 폴더를 지우고, 성공하면 결과 경로를 출력합니다.

## 런타임 의존성 확인

3D 설계는 원본의 `web-release` 프로필을 사용한다. 일반 코드는 용량을 줄이고 형상 처리와 화면 표시는 연산 속도를 우선한다. 웹에서 사용하지 않는 실행 파일의 디버깅 정보와 통계 수집 기능은 제외한다.

전체 빌드가 끝나면 컴파일에 사용한 Cargo 버전과 `CARGO_HOME`을 유지한 채 다음 명령을 실행한다. 수정이 적용된 17개 소스 트리가 필요하다.

```sh
RUSTUP_TOOLCHAIN=1.100.0 python3 -B engines/studio/runtime.py "$WORK/repos"
node scripts/prepare-studio.mjs --full
```

첫 명령은 오프라인으로 `wasm32-unknown-unknown`에 선택된 일반 의존성을 수집하고 [버전과 해시](runtime-dependencies.json), [런타임 고지](../../public/studio/runtime-notices.txt), [MPL 소스](dependencies/mpl/)가 일치하는지 확인한다. 개발·빌드 전용 도구와 절차적 매크로는 이 목록에서 제외한다. 두 번째 명령은 소스 트리를 다시 내려받지 않고 배포용 파일과 해시를 대조한다.

의존성을 변경하면 `dependencies/`의 패치와 [추가 고지 출처](dependencies/additional-notices.json)를 검토한다. 3D 설계 도구의 도안은 `solid-icons.py`에서 구성한다. v0.30.1의 MIT 아이콘 363개와 Folio에서 만든 270개를 사용하고, 새 버전의 브랜드 도안 경로는 참조하지 않는다. 검토가 끝난 경우에만 첫 명령에 `--write`를 붙여 목록을 재생성한다. 같은 작업 경로에서 `node scripts/adapt-studio.mjs "$WORK/bindgen"`으로 팩과 고지 해시를 갱신하고 두 검사를 다시 실행한다.

## macOS에서 편집 작업 검증

Folio는 앱에 포함된 `.ofw` 파일에서 WebAssembly 모듈을 불러온다. 아래 검사의 `--native` 옵션은 화면에 표시하지 않는 임시 WKWebView에 키보드와 마우스 이벤트를 전달한다.

원본 Rust 프로젝트에서 `cargo test`로 UI 검사를 실행하면 원본 이름을 가진 별도 프로세스가 시작되고 창이나 권한 요청이 뜰 수 있다. 이런 검사는 격리된 가상 머신에서 실행하는 편이 좋다. 원본 테스트 결과와 Folio에서 파일을 열고 편집한 결과는 구분해 기록한다.

사진 편집 탭으로 전송하는 검사는 `npm run build:web` 후 전체 창작 모듈이 준비된 환경에서 아래처럼 실행합니다. 새 WebView 생성, 외부 이동, 프레임의 창 열기 시도는 차단하고 실패로 기록합니다. 모듈 간 사본 전달에서는 모든 RGBA 값을 대조하고, 사본을 절반으로 줄인 뒤 원본 탭으로 돌아가 다시 비교합니다.

```sh
for tool in fig light cad; do
  STUDIO_TOOLS="$tool" node scripts/test-studio-webkit.mjs --flows --native --internal-transfer
done
```

`npm run build`를 마친 뒤 `SAMPLE_MP4`에 테스트 영상의 절대 경로를 지정한다. 아래 검사는 루프백 서버와 별도 WKWebView에서 테스트 문서를 사용한다. 실제 창에서 열어 둔 문서를 수정하거나 시스템 입력기를 전환하지 않는다.

```sh
OUT="$(mktemp -d)" || exit 1
printf '검사 결과 폴더  %s\n' "$OUT"
mkdir -p "$OUT/artifacts" "$OUT/shots"
export STUDIO_SNAPSHOTS="$OUT/shots" STUDIO_ARTIFACTS="$OUT/artifacts"
STUDIO_TOOLS="word grid deck pdf" node scripts/test-studio-webkit.mjs --flows --native
STUDIO_TOOLS="cad solid texture" node scripts/test-studio-webkit.mjs --flows --native
STUDIO_TOOLS="photo sound effect film" STUDIO_FILM="$SAMPLE_MP4" node scripts/test-studio-webkit.mjs --flows --native
STUDIO_TOOLS="fig design vector ani material light" node scripts/test-studio-webkit.mjs --flows --native
STUDIO_TOOLS=photo STUDIO_COVERAGE="$OUT" node scripts/test-studio-webkit.mjs --flows --native --photo-actions
STUDIO_TOOLS=photo STUDIO_COVERAGE="$OUT" node scripts/test-studio-webkit.mjs --flows --native --photo-actions --cutout
for group in "grid word deck pdf" "photo vector fig design light" "solid cad material texture" "film sound ani effect"; do
  STUDIO_TOOLS="$group" node scripts/test-studio-webkit.mjs --flows --native --languages --english || exit 1
done
for kind in docx hwpx hwp xlsx pptx pdf md; do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --transfer --native || exit 1
done
for kind in docx hwpx hwp pptx md; do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --decomposed --search || exit 1
done
STUDIO_TOOLS=xlsx node scripts/test-studio-webkit.mjs --office --native --decomposed --formula
node scripts/test-spreadsheet-engine-webkit.mjs
```

`--languages`는 여러 작업 탭을 둔 채 시작 화면으로 이동해 언어를 바꾼다. 각 탭을 다시 열어 창 이름, 파일 메뉴, 캔버스의 접근성 이름과 엔진의 실제 언어 코드를 확인하고 원래 언어로 돌린다. 같은 창이 유지되는지, 엔진이 보고하는 작업 이름과 수정 번호·수정 상태가 그대로인지 대조한다. 내부 상태를 읽는 채널은 테스트용 WebKit에만 주입한다.

창작 도구에서 실제로 그려진 한영 문구도 대조하려면 `--languages --language-paint`를 사용한다. 이 검사는 `word`, `deck`, `grid`, `fig`, `film`을 하나씩 1200 × 760 크기로 연다. [두 언어의 기준 화면을 수집하는 절차](../../docs/verification.en.md#check-the-text-drawn-after-a-language-change)를 따라 `node scripts/check-studio-language.mjs 도구 한국어폴더 영어폴더`로 확인한다.

`--decomposed --search`는 자모가 분리된 문장을 넣고 저장본을 다시 연다. ⌘F로 완성형 검색어를 찾고 ‘닭값’을 ‘닭값 수정’으로 바꿔 다시 저장한다. 마크다운은 읽기와 원문 보기를 함께 확인한다. 엑셀은 별도 엔진 검사에서 여러 줄 셀과 일반 셀의 검색, 바꾸기, 저장, 재열기 결과를 검사한다.

`--native`는 AppKit 이벤트를 보내고 지정한 필드에서 `NSTextInputClient`의 조합 및 확정 경로를 사용한다. 명령 매개변수와 일부 데이터 입력은 스크립트가 채운다. 성공 로그와 함께 화면, 저장 파일, 재열기 결과를 확인한다.

```sh
STUDIO_TOOLS=fig node scripts/test-studio-webkit.mjs --flows --native --productivity
STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --bench
STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --large
STUDIO_TOOLS=cad node scripts/test-studio-webkit.mjs --flows --native --cad-bench
```

여러 탭을 함께 저장한 뒤 일부러 저장 쓰기를 중단하고, 직전 복구본과 ZIP 순서를 확인할 수 있다. 스트리밍 API가 없는 WebKit도 별도 검사한다. Apple Silicon Mac의 `test-studio-tauri`는 임시 릴리스 앱에서 실제 Tauri 명령으로 엔진을 가져와 컴파일한다. Cargo 의존성이 로컬에 준비돼 있어야 한다.

```sh
STUDIO_TOOLS="word grid deck pdf" node scripts/test-studio-webkit.mjs --flows --native --tabs
STUDIO_TOOLS="word grid photo" node scripts/test-studio-webkit.mjs --flows --native --no-streams
node scripts/test-studio-tauri.mjs
STUDIO_TOOLS="grid photo word vector solid" STUDIO_COMPARE=5 node scripts/test-studio-tauri.mjs
```

성능을 비교할 때는 빌드와 다른 검사를 멈추고 입력, 반복 수, 준비 실행, 출력 품질을 함께 기록한다. 사진 압축 방식과 도면의 프레임 대기는 결과에 큰 영향을 준다.

## 번역과 고지

`STUDIO_CATALOG`에 빈 디렉터리를 지정해 `--flows` 검사를 실행하면 라이브 명령 카탈로그를 저장할 수 있다. 17개 JSON 파일과 고정된 소스가 준비되면 `python3 -B engines/studio/labels.py "$WORK/repos" "$STUDIO_CATALOG"`로 번역표를 갱신한다. `python3 -B engines/studio/notices.py "$WORK/repos"`는 추가 엔진과 번역 고지를 재생성한다. 원문과 라이선스를 검토한 뒤 배포 세트를 다시 만든다. 명령 번역 수와 편집기 자체 메뉴 번역률은 별개다.

[편집기 사용법](../../docs/studio.md) · [Mac CLI 연결과 사용법](../../docs/cli.md)

# Folio 공개 후보 만들기

이 문서는 저장소에 올릴 소스를 준비하는 절차입니다. 사용자의 최종 검토와 승인 전에는 업로드, 저장소 공개, 태그 생성, 설치본 배포를 진행하지 않습니다. 일반 CI는 검증만 수행합니다. 수동으로 실행하는 [설치본 워크플로](../.github/workflows/installers.yml)는 검증한 설치 파일을 릴리즈 초안에만 첨부합니다. 초안 공개는 별도 단계입니다.

## 검토 대상

| 결과물 | 포함 범위 |
| --- | --- |
| `repository/` | Git 후보 트리. 문서 편집기, CLI와 Studio 소스, 로컬 변경, 빌드 도구, 테스트, 화면 예시, 고지와 대응 소스 |
| `Folio-0.1.0-beta.1-source.tar.gz` | 같은 소스와 파일별 크기·모드·SHA-256을 기록한 `SOURCE_MANIFEST.json` |
| `Folio-Studio-0.1.0-beta.1.zip` | 선택 항목. 엔진 17개, 엔진·원본 목록, 고지와 라이선스. 같은 버전의 소스와 함께 검토 |
| `SHA256SUMS` | 이번에 생성한 압축본의 체크섬 |

기본 저장소는 Studio 팩 없이 빌드합니다. 고정된 한글 엔진의 WASM과 대응 소스, Gradle Wrapper, 글꼴 등 재현에 필요한 일부 바이너리 입력은 포함합니다. 개발자 계정, 서명 키, 사용자 문서, 네이티브 종속성 빌드 결과, Apple SDK, `.app`, CLI 실행 파일, DMG·PKG·APK는 제외합니다.

전체 작업 폴더나 과거에 만든 압축본을 공개 자료로 쓰지 마세요. 구버전의 소스와 새로 만든 공개 후보는 따로 보관하세요. 새 후보를 만들 때는 기존 검토 폴더를 덮어쓰지 않습니다.

## 작업 파일과 Git 관리

- 개인 문서와 실제 작업 원본은 저장소 밖에 두거나 `private-documents/`에 보관합니다. 앱에서 생성한 테스트 파일과 확인용 스크린샷은 `outputs/`에 둡니다. Markdown·텍스트·HTML·JSON은 제품 소스에도 쓰여서 확장자만으로 제외하지 않습니다.
- [기본 제외 규칙](../.gitignore)은 빌드·설치 결과, 개인 문서 및 미디어, Studio 팩, 최근 문서 기록, 로컬 로그인과 서명 파일을 제외합니다. 합성 예제, 런타임 아이콘, 고정된 RHWP 바이너리와 대응 소스, Gradle Wrapper 및 의존성 잠금 파일은 유지합니다. 새 예제는 내용과 공개 범위를 먼저 검토하고 해당 경로만 허용합니다.
- `npm run test:release`는 독립된 Git 인덱스로 파일명 대소문자를 구분하는 환경과 구분하지 않는 환경을 검사합니다. [문서 형식 목록을 이용한 검사](../scripts/tests/gitignore.test.mjs)는 가상 파일 경로를, [공개 범위 검사](../scripts/test_release.py)는 실제 소스 목록 전체를 대조합니다.
- Git에서 이미 추적 중인 파일은 제외 규칙을 바꿔도 이력에 남습니다. 공개 전에 `git ls-files`와 `git diff --cached --name-status`로 대상을 확인하고, 아래 절차로 후보 디렉터리와 압축 내부의 파일명·내용·해시를 다시 검사합니다. `git check-ignore -v --no-index -- 경로`로 특정 파일이 빠진 이유를 확인할 수 있습니다.

## 문서 편집기 소스만 준비하기

[기본 도구 설치](../README.ko.md#개발-실행)를 마치고 저장소 최상위에서 실행합니다.

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:frontend
npm test -- --maxWorkers=2
npm run test:release
npm run release:check -- --source-only
npm run release:source -- --source-only --out outputs/documents-review
npm run release:verify -- outputs/documents-review
```

`--source-only`는 창작 엔진이 없어도 검사를 허용하고 ZIP 생성을 생략합니다. 일부 엔진만 존재하면 오류가 납니다. 소스에 맞는 제3자 고지 인벤토리와 앱·한글·스프레드시트 번들 증거는 빌드 과정에서 새로 생성합니다. 의존성을 변경한 경우 고지와 증거를 함께 검토하세요.

## 창작 엔진까지 별도로 준비하기

[엔진 빌드 안내](../engines/studio/README.md)에 따라 전체를 빌드하거나 동일 버전의 로컬 ZIP을 사용합니다. `npm run studio:install`은 입력 파일을 검증하고 팩만 가져옵니다. 다른 내용의 기존 파일은 유지합니다.

```sh
npm run studio:verify
npm run build:frontend
npm run release:check
npm run release:source
npm run release:verify -- outputs/Folio-0.1.0-beta.1-review
```

ZIP은 소스 공개와 별도로 검토합니다. 배포할 때는 같은 태그의 Folio 소스·어댑터·빌드 도구, [원본 커밋](../engines/studio/provenance.json), [저작자 고지](../public/studio/NOTICE.txt), 적용되는 제3자 대응 소스에 함께 접근할 수 있게 하세요. 특히 DWG 변환의 [acadrust 원본](https://github.com/storytold/acadrust/tree/468b9d8e317755209020d5d3f2f1c8a76210c47f)과 MPL 원문을 확인합니다. ZIP 단독 배포를 전제로 하지 않습니다.

배포할 조합과 일치하는 [런타임 고지](../public/studio/runtime-notices.txt), [의존성 목록](../engines/studio/runtime-dependencies.json), [MPL 대응 소스](../engines/studio/dependencies/mpl/)도 검토합니다. 엔진을 새로 컴파일했다면 [빌드에 사용한 소스 트리에서 목록을 대조](../engines/studio/README.md)합니다. 기본 문서 빌드의 네이티브 고지 검사는 선택 엔진의 의존성까지 검사하지 않습니다.

## GPUI 데스크톱

[GPUI 데스크톱](native.md)의 진입점과 플랫폼 의존성은 `native/`에 있습니다. 앱은 `native-notices`, 화면 없이 동작하는 3D 계산 프로그램은 `folio-solid-notices`에 각 빌드의 의존성 목록과 고지를 포함합니다. 기존 웹·CLI 고지와 별도로 검토하세요.

## 승인 전 마지막 확인

1. `repository/`와 소스 압축본은 동일한지 확인합니다. `release:verify`는 압축을 풀지 않고 모든 파일을 다시 읽어 해시·모드·허용 범위를 대조합니다. 검토 폴더에 메모, 숨김 파일이나 빈 폴더가 추가돼도 검증에 실패합니다. 검토용 부속 자료는 폴더 밖에 보관하고 깨끗한 사본에서 검증하세요.
2. 검토 폴더의 `repository/`는 그대로 두고 사본으로 깨끗한 체크아웃을 시험합니다. 모든 입력을 다시 설치하고 빌드·테스트를 실행합니다. Git에 들어갈 파일과 검토본을 바이트 단위로 비교합니다.
3. GitHub 보안 탭의 비공개 신고 경로와 [보안 안내](../SECURITY.md)를 맞춥니다. [비공개 신고 설정](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository)은 소유자가 저장소 설정에서 확인합니다. 저장소와 공개 시점은 최종 승인에 따릅니다.
4. 게시하려는 **계정·저장소·브랜치·태그·첨부 범위와 체크섬**을 검토합니다. 승인 후 내용이 바뀌면 새 체크섬을 만들고 다시 검토합니다.
5. [의존성 검사](dependency-checks.md)와 [제3자 검토](distribution-license-review.md)의 대상과 한계를 확인합니다. 이름·로고와 자료의 권리, 고용·외주 계약의 귀속, 모든 비밀정보의 부재는 자동 검사로 확정할 수 없습니다.

체크섬은 파일 간 일치를 확인합니다. 게시자 신원이나 서명을 대체하지 않습니다. 네트워크로 수정한 프로그램을 제공할 때에는 실제 운영 버전의 대응 소스를 원격 사용자가 받을 수 있게 제공해야 합니다. [GNU AGPL v3 원문](../LICENSE)의 제6조와 제13조를 확인하세요.

## Mac에서 전체 앱과 CLI를 로컬로 빌드할 때

Apple Silicon Mac에서 [빌드 도구](native.md)를 준비한 뒤 진행합니다. 첫 명령은 GPUI 앱을 빌드합니다. 두 번째 명령은 선택 설치용 CLI도 패키징하므로 먼저 `npm ci`를 실행하고 [해당 버전의 엔진 팩](../engines/studio/README.md)을 준비하세요. CLI에 필요한 7개의 압축 엔진은 CLI의 읽기 전용 영역에 포함되고 앱 번들과 분리됩니다. `build:mac`은 컴파일 경로를 공통 경로로 바꿉니다. 설치본은 별도 권리 검토, 서명과 공증, 새 Mac에서의 실행 확인이 필요합니다. 이 단계는 Git 소스 공개 절차에 포함되지 않습니다.

```sh
npm run build:mac
python3 -B scripts/package-macos.py \
  --app "${CARGO_TARGET_DIR:-native/target}/release/bundle/macos/Folio.app" \
  --output "outputs/Folio-$(date +%Y%m%d-%H%M%S)"
```

[Apple의 macOS 소프트웨어 공증 안내](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)와 [플랫폼별 검증 기록](verification.md)을 함께 확인하세요.

## 데스크톱 설치본 준비

- **macOS**는 같은 소스로 Apple Silicon용 앱과 Intel용 앱을 각각 빌드합니다. Intel용 빌드는 Rust의 `x86_64-apple-darwin` 타깃을 준비하고 `CARGO_BUILD_TARGET=x86_64-apple-darwin MACOSX_DEPLOYMENT_TARGET=11.0 npm run build:mac`을 실행합니다. `python3 -B scripts/package-universal-mac.py --arm "$ARM_APP" --intel "$INTEL_APP" --output "$DMG"`에 두 앱 경로와 새 DMG 경로를 전달합니다. 이 도구는 로컬 서명 후 디스크 이미지를 다시 열어 두 아키텍처와 앱 내용을 확인합니다. CLI 선택이 필요한 경우 위에서 생성한 Apple Silicon용 PKG도 제공합니다.
- **Windows와 Linux**는 `v`와 `package.json`의 `officerRelease`를 합친 태그로 GitHub 릴리즈 초안을 만듭니다. 네이티브 엔진은 빌드 과정에서 준비합니다. `main`에서 **Desktop installers**에 초안의 숫자 ID를 입력해 실행합니다. Windows는 EXE, Ubuntu는 DEB를 설치한 후 창이 열리는지 확인합니다. RPM은 압축을 풀어 엔진을 검증하고 DEB와 실행 파일을 대조한 뒤 Ubuntu에서 실행합니다. RPM 배포판에서의 실행은 따로 확인해야 합니다.
- **공개 전** 소스와 설치본의 커밋, 엔진, 서명·공증 상태를 검토합니다. 최종 첨부 파일 전체의 SHA-256으로 `SHA256SUMS`를 만들고 네 언어 README의 다운로드 링크를 대조합니다.

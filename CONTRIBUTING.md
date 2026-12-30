# Folio 기여 안내 · Contributing

오류를 재현한 작은 문서, 호환성 개선, 번역과 테스트를 환영합니다. 한국어와 영어로 소통할 수 있습니다.

## 시작하기

1. 기존 이슈와 PR을 확인해 재현 조건과 영향 범위를 좁힙니다. 큰 변경은 작업 방향을 먼저 공유해 주세요.
2. [개발 환경](README.ko.md#개발-실행)을 준비하고 본인 포크에서 짧은 작업 브랜치를 만듭니다. 문서 편집기는 Studio 파일 없이 빌드할 수 있습니다.
3. 현재 동작을 재현하는 테스트를 추가하고, 수정한 뒤 같은 조건으로 확인합니다. 커밋에 개인 경로, 인증 정보, 기기 설정, 빌드 결과가 없는지 확인합니다.
4. Folio의 `main`을 대상으로 PR을 엽니다. 수정한 편집기, 재현 순서, 결과와 미검증 환경을 알려 주세요.

## 확인할 항목

데스크톱 작업은 `npm run build`로 GPUI 앱을 빌드하고 `npm start`로 실행합니다. 운영체제별 준비 과정과 3D 설계 검증 방법은 [데스크톱 안내](docs/native.md)를 참고하세요.

다음 명령으로 브라우저 및 Android 화면과 호환 백엔드, 릴리스 소스를 확인합니다.

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:frontend
npm test -- --maxWorkers=2
npm run test:release
npm run release:check -- --source-only
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
```

| 변경 영역 | 확인 방법 |
| --- | --- |
| 파일 읽기·쓰기 | 가상 입력으로 원본을 보관하고 다른 이름으로 저장합니다. 다시 열어 값·수식·스타일·그림·표·인쇄 결과를 비교합니다. |
| 키보드·마우스 | 한글 조합 중 Enter, 우클릭, 클릭 후 이동, Esc, 포커스 이탈, 잘린 드래그와 실행 취소를 확인합니다. |
| Android | 파일 앱에서 열기, 읽기 전용 URI에 사본 저장, 뒤로 가기, 가로·세로 화면과 소프트 키보드를 확인합니다. |
| 앱·CLI·AI | 개인 데이터 전송 없이 가상 입력을 사용합니다. 허용 경로, 읽기 전용 모드, 중단·취소와 덮어쓰기 방지를 확인합니다. |
| 의존성·엔진 | 고정 버전과 라이선스 원문, 출처와 체크섬을 함께 갱신합니다. [한글 엔진](vendor/rhwp/README.md)과 [Studio](engines/studio/README.md)의 재빌드 절차를 따릅니다. |

macOS의 WKWebView 검사는 [검증 안내](docs/verification.md)에 있습니다. 직접 확인하지 못한 플랫폼은 PR에 적어 주세요. GitHub Actions는 배포 파일을 업로드하지 않습니다.

## 자료와 라이선스

- 실제 계약서, 계정, 거래 내역, 서명과 인감은 올리지 마세요. 화면 녹화의 창 제목·최근 문서·알림, Office 파일 속성 및 내장 개체도 확인합니다.
- 취약점은 [비공개 신고 절차](SECURITY.md)를 따릅니다.
- 직접 작성했거나 현행 라이선스로 기여할 수 있는 자료만 제출합니다. Folio 코드에는 [AGPL-3.0-only](LICENSE)가 적용됩니다. 외부 자료는 [원 저작자와 사용 조건](THIRD_PARTY_NOTICES.md)을 유지합니다.
- 고지 검사를 통과시키기 위해 검토 대상을 삭제하거나 누락을 무시하지 마세요. 생성물은 가능한 한 소스와 재현 절차를 제출합니다.

## In English

Check existing issues and PRs, branch from `main`, reproduce the problem with fictional data and add a small regression test. Run the commands above. A fresh checkout supports document editing without the optional Studio packs. Target the Folio `main` branch and describe the reproduction, changed behavior, verification and untested platforms. Include before and after views for UI changes. For file format changes, save a copy, reopen it and compare content, structure, graphics and layout.

Only contribute material you have the right to distribute under the applicable terms. Retain third-party notices, licenses and pinned source references. Never attach private documents, keys, local paths or unredacted recordings. Follow [SECURITY.md](SECURITY.md) for private reports.

# 배포물 기준 라이선스 검토

아래 표는 Apple Silicon용 macOS 앱을 기준으로 작성했습니다. 19개 고지 항목과 7개 MPL 항목은 selectors 중복을 제외하면 25개 패키지 버전입니다. 현재 웹 번들과 소스 공개 묶음, 선택한 네이티브 의존성 그래프를 기준으로 합니다. 기존 설치 앱의 링크 결과를 검사했다는 뜻은 아닙니다.

| 패키지 | 고지 조치 | MPL 조치 |
|---|---|---|
| @pdf-lib/fontkit 1.1.1 | 내부 고지 보존 완료·세부 버전 식별 한계 | 해당 없음 |
| @resvg/resvg-js 2.6.2 | 해당 없음 | 현재 브라우저 실행 번들 제외 |
| @resvg/resvg-js-darwin-arm64 2.6.2 | 해당 없음 | 현재 브라우저 실행 번들 제외 |
| brotli 1.3.3 | 고지 보완 완료 | 해당 없음 |
| dfa 1.2.0 | 고지 보완 완료 | 해당 없음 |
| fontkit 2.0.4 | 고지 보완 완료 | 해당 없음 |
| react-remove-scroll-bar 2.3.9 | 배포 패키지의 MIT 원문 포함 | 해당 없음 |
| block2 0.6.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| cssparser 0.37.0 | 해당 없음 | 고정 버전 원본 소스·고지 동봉 |
| cssparser-macros 0.7.1 | 해당 없음 | 고정 버전 원본 소스·고지 동봉 |
| dispatch2 0.3.1 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| dtoa-short 0.3.5 | 해당 없음 | 고정 버전 원본 소스·고지 동봉 |
| objc2 0.6.5 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-app-kit 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-core-foundation 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-core-graphics 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-encode 4.1.0 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-exception-helper 0.1.1 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-foundation 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-io-surface 0.3.2 | 현재 실행 그래프 제외·고지 유지 | 해당 없음 |
| objc2-pdf-kit 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-quartz-core 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| objc2-web-kit 0.3.2 | 고지 보완·공통 권리 해석 2건 미해결 | 해당 없음 |
| option-ext 0.2.0 | 해당 없음 | 고정 버전 원본 소스·고지 동봉 |
| selectors 0.38.0 | 고지·MPL 원본 소스 동봉 | 고정 버전 원본 소스·고지 동봉 |

MPL 5개는 원본 소스·고지를 함께 제공합니다. Node 전용 resvg 2개는 현재 실행 번들에 없습니다. 19개 고지 항목 중 6개는 해당 고지 조치를 완료했고 1개는 선택한 네이티브 실행 그래프 밖입니다. 나머지 12개 Apple 계열은 원문 고지를 보완했지만, 기여자 고지 완결성과 SDK 파생 코드 권리라는 두 공통 해석 문제가 남습니다. 이를 해결됐다고 표시하지 않습니다.

폰트 라이브러리 내부에 미리 번들된 코드의 정확한 의존성 버전은 단독 lockfile 버전으로 추정하지 않습니다. 실제 포함된 Google Apache·Joyent/Niklas MIT 고지는 원본 바이트에서 보존합니다.

상세 증거는 [고지 19개](license-notice-review.json), [네이티브/MPL](mpl-review.json), `public/compliance/distribution-review.json`에서 확인할 수 있습니다. 원본 MPL 소스는 `vendor/compliance/mpl/sources/`와 앱의 소스 안내에 포함됩니다.

## 다른 플랫폼과 선택 엔진

구성별로 Cargo에서 실제 선택한 패키지와 웹 번들에 포함된 코드를 따로 조사합니다. Apple 계열 패키지를 사용하지 않는 빌드에서는 위 12개 Apple 항목을 검토 대상에서 제외합니다. macOS 배포 판단에는 [objc2의 원문 고지와 SDK 관련 설명](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md)을 함께 검토해야 합니다. 이 검사는 제품을 배포할 권리가 있는지 자동 판정하지 않습니다.

선택한 Studio 팩은 위 표와 별도로 [WASM 런타임 목록](../engines/studio/runtime-dependencies.json)을 유지합니다. 17개 엔진의 일반 의존성에서 레지스트리 패키지 762개 버전과 소스에 포함된 항목 17건을 확인했습니다. [고지 원문](../public/studio/runtime-notices.txt)은 중복을 제외해 379건입니다. [MPL 소스 36개](../engines/studio/dependencies/mpl/)에는 레지스트리 원본 35개와 DWG 변환에 쓰이는 acadrust 라이브러리 소스가 있습니다. 이와 별도로 [Git 소스와 커밋](../engines/studio/provenance.json) 및 [현지화·개작 고지](../public/studio/NOTICE.txt)를 함께 보존합니다.

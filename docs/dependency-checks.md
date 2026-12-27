# 의존성 확인 기록

Folio 0.1.0-beta.1의 Rust와 JavaScript 의존성은 2026년 12월 26일에 확인했습니다. 데이터베이스, 빌드 대상, 선택한 기능이 달라지면 결과도 달라집니다. 게시 직전에는 최신 자료로 다시 확인하세요.

## Rust

[cargo-audit](https://github.com/rustsec/rustsec/tree/main/cargo-audit) 0.22.2와 [RustSec 데이터베이스의 검사 시점 커밋](https://github.com/RustSec/advisory-db/tree/bc59f0e1a3b483937cc168f612e1fee83e0216ec)을 사용했습니다. 앱, CLI 인쇄 모듈, 패치가 적용된 한글 엔진은 각각 전체 Cargo.lock을 확인했습니다. Studio는 [고정 소스](../engines/studio/README.md)에서 빌드한 17개 엔진마다 Cargo.lock을 대조하고, wasm32-unknown-unknown의 일반 의존성과 빌드 의존성을 확인했습니다. 절차적 매크로도 이 검사에 포함합니다.

이번 검토본은 데스크톱의 [tao 0.37.2](https://rustsec.org/advisories/RUSTSEC-2026-0717.html)와 표 편집기의 [url 2.5.9](https://rustsec.org/advisories/RUSTSEC-2026-0592.html)를 사용합니다. 한글 엔진의 PDF 가져오기 모듈을 갱신해 ZIP 의존성을 한 버전으로 통합했습니다. 3D 문서의 서명 확인에는 pgp 0.23.1과 ed25519-dalek 3.0.0을 사용합니다.

이 범위에서 취약점·메모리 안전성 관련 경고(unsound)·배포 철회(yanked) 경고는 없었습니다. 유지보수 중단 경고가 남은 패키지는 다음과 같습니다.

| 패키지 | 권고 | 다음 변경 때 확인할 항목 |
| --- | --- | --- |
| chrono 0.4.45, 0.4.46 | [RUSTSEC-2026-0543](https://rustsec.org/advisories/RUSTSEC-2026-0543.html) | 시간대와 날짜 표시, 문서 가져오기 |
| paste 1.0.15 | [RUSTSEC-2024-0436](https://rustsec.org/advisories/RUSTSEC-2024-0436.html) | 한글과 일부 창작 엔진의 빌드 의존성 |
| proc-macro-error 1.0.4 | [RUSTSEC-2024-0370](https://rustsec.org/advisories/RUSTSEC-2024-0370.html) | 앱 빌드 |
| rustybuzz 0.20.1 | [RUSTSEC-2026-0206](https://rustsec.org/advisories/RUSTSEC-2026-0206.html) | 글자 조판, 한국어 PDF 인쇄와 검색 |
| ttf-parser 0.25.1 | [RUSTSEC-2026-0192](https://rustsec.org/advisories/RUSTSEC-2026-0192.html) | 글꼴 불러오기와 문서 렌더링 |

Studio의 원본 작업공간에는 다른 대상과 도구가 함께 있습니다. 이번 WASM 빌드에 선택되지 않은 항목에서 42개의 별도 경고 조합이 나왔습니다. 이 수는 패키지명, 버전, 경고 종류와 권고 번호로 중복을 제외한 값입니다. 다른 대상을 빌드할 때에는 해당 그래프를 다시 조사하세요. 레지스트리 밖의 로컬 패치와 Git 원본은 별도 검토 대상입니다. [GTK 관련 코드](../vendor/native/glib.json)와 [Studio 변경 목록](../engines/studio/dependencies/)을 참고하세요.

추가로 잠금 파일 20개에 들어 있는 crates.io 패키지의 이름과 버전 2,066쌍을 로컬 색인과 대조했습니다. 체크섬이 모두 일치했고, 철회된 버전 다섯 개는 위의 빌드 외 경고에 포함됩니다. 이 대조는 검사 당시 저장해 둔 색인 기준입니다.

### 검사 재현

로컬에 최신 RustSec 저장소와 cargo-audit를 준비합니다. 아래 스크립트는 네트워크로 데이터베이스를 갱신하지 않습니다. 첫 명령은 앱·인쇄·한글 범위만 검사합니다. 두 번째 명령에는 Studio 재빌드에 사용한 Rust 도구와 Cargo 캐시, 패치된 저장소가 필요합니다.

```sh
python3 -B scripts/audit_rust.py --db "$ADVISORY_DB" --base-only
python3 -B scripts/audit_rust.py --db "$ADVISORY_DB" --studio-repos "$WORK/repos"
```

선택한 범위의 취약점이나 철회 등은 실패로 처리합니다. 유지보수 중단과 일반 공지, 다른 대상에만 해당하는 경고는 출력에 남깁니다. 단순히 종료 코드만 보지 말고 경고와 실제 사용 범위를 검토하세요.

배포 철회 여부를 확인할 색인이 없으면 `cargo audit`가 종료 코드 0과 함께 오류를 출력할 수 있습니다. 이때 검사 스크립트는 실패합니다. 앱과 CLI, 한글, Studio를 빌드할 때 쓴 의존성을 같은 `CARGO_HOME`에 준비하고, 누락된 잠금 파일의 폴더에서 `cargo fetch --locked`를 실행한 뒤 다시 검사하세요.

## JavaScript

[OSV의 npm 데이터](https://google.github.io/osv.dev/data/#data-dumps)를 내려받아 `package-lock.json`에 잠긴 패키지 433종의 이름과 버전 441쌍을 로컬에서 대조했습니다. 2026년 12월 26일 02:33:49 UTC에 갱신된 `npm/all.zip`의 SHA-256은 `f4a0f33484f92dfd89d05108991ee267fe2848b12a13fef3775f276cb3c7e8c1`입니다. 철회된 권고를 제외하고 버전 목록과 범위를 모두 검사했습니다.

일치한 항목은 두 건입니다. 두 권고 모두 npm의 `xlsx`에 수정 버전이 표시되지 않아 별도로 확인했습니다. GitHub의 권고에 따르면 영향을 받는 버전은 각각 [0.19.3 미만](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6)과 [0.20.2 미만](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9)입니다. Folio는 [SheetJS가 직접 배포하는 0.20.3](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/)을 사용합니다. 배포 파일의 SHA-512가 잠금 파일과 일치하고, 압축 파일에 있는 26개 파일이 설치본과 일치하는 것을 확인했습니다.

검사에서 알려진 항목이 발견되지 않아도 개별 문서의 안전이나 프로그램 전체의 보안을 보장할 수 없습니다. 재현 자료에는 개인 문서나 계정 정보를 사용하지 마세요. [비공개 제보 방법](../SECURITY.md)과 [별도 배포 검토](distribution-license-review.md)를 확인하세요.

# Folio CLI와 AI 도구 연결

Mac에서 앱 창을 열지 않고 문서를 읽고 수정하거나 결과물을 만들 수 있습니다. Folio가 모델을 선택해 호출하거나 API 키를 저장하지 않습니다. 도구를 호출하는 AI 클라이언트에는 요청과 응답이 전달됩니다. 민감한 파일은 별도 폴더에 복사하고, 사용하는 AI의 데이터 처리 설정을 확인하세요.

## 설치

Apple Silicon용 PKG에서 CLI를 선택할 수 있습니다. 일반 DMG에는 앱만 들어 있습니다. 현재 소스의 CLI는 명령에 필요한 엔진 7개를 자체 실행 파일에 포함합니다. [GPUI 데스크톱](native.md)과 별도로 동작하며 창을 열지 않습니다. 소스에서 CLI까지 빌드할 때는 [엔진 팩](../engines/studio/README.md)과 [Mac 설치본 준비 절차](open-source-release.md)를 확인하세요.

1. 기존 베타는 [Apple Silicon용 PKG](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-arm64.pkg)를 받아 설치합니다. 이 베타는 앱의 엔진을 사용하는 이전 버전입니다. Apple 공증을 받지 않아 macOS에서 설치를 차단할 수 있습니다.
2. **설치 유형 → Folio CLI 함께 설치**를 체크합니다. 처음에는 선택되어 있지 않습니다.
3. **설치 위치 확인**에서 선택한 경로를 확인하세요. 앱은 `/Applications/Folio.app`에, 명령은 `/usr/local/bin/folio`에 설치됩니다. `/usr/local/bin/officer`는 이전 이름으로도 실행할 수 있는 링크입니다. 파일 연결 선택은 독립적입니다. 웹 브라우저와 URL 연결은 변경하지 않습니다.
4. **설치 결과**에서 **작업 폴더 선택…**으로 AI에 제공할 폴더를 고르고 **Codex (TOML)** 또는 **MCP (JSON)** 형식을 선택합니다. **연결 설정 복사**를 누른 뒤 아래 안내에 따라 사용할 AI 앱의 설정에 추가합니다. 새 결과물을 만들려면 **새 파일 만들기 허용**을 켜고 복사하세요. 자동으로 설정 파일을 수정하거나 AI에 데이터를 보내지 않습니다. 이 단계가 표시되지 않으면 아래의 `mcp-config` 명령을 사용하세요.
5. 업데이트 때도 CLI를 선택하세요. 다른 프로그램이 같은 경로를 쓰거나 기존 실행 파일과 링크를 확인할 수 없으면 선택이 제한되거나 설치가 중단됩니다. 기존 항목의 용도를 확인하세요. 앱만 설치하려면 뒤로 돌아가 CLI 선택을 해제합니다. 기존 명령은 남습니다. 이전 베타의 CLI는 앱 교체 시 필요한 엔진 파일이 사라지므로 새 CLI도 함께 선택하세요.

Mac의 **설치 프로그램(Installer.app)**에서 패키지를 여는 방법을 권장합니다. 터미널을 통한 비대화형 설치에는 이 화면과 경로 검사가 없습니다. 설치를 진행하는 동안 대상 파일이나 링크를 옮기거나 바꾸지 마세요. 로컬 서명 검사는 실행 파일의 변경 여부와 식별자를 확인하며 배포자 신원을 보증하지 않습니다.

```sh
/usr/local/bin/folio --version
/usr/local/bin/folio doctor
/usr/local/bin/folio tools --format mcp
/usr/local/bin/folio --licenses
```

`doctor`는 엔진별 무결성을 확인합니다. `ok`가 `false`이면 CLI를 다시 설치하세요. 앱 실행, 별도 편집기, Node.js, Python, 로컬 서버 또는 구독이 필요하지 않습니다. 라이선스는 `folio --licenses`에서 볼 수 있습니다.

이전에 설치한 개인용 CLI가 있으면 `type -a folio`로 경로를 확인하세요. 패키지는 `~/.local/bin/folio`를 덮어쓰지 않습니다. 터미널에서 `folio doctor`를 실행하고 AI 클라이언트에 등록한 절대 경로로도 `doctor`를 실행하세요. 결과가 다르면 앱과 함께 설치한 명령을 사용하도록 클라이언트 경로를 맞추세요.

## AI 클라이언트에 연결

MCP 표준 입출력 프로그램을 등록할 수 있는 클라이언트에서 명령과 인수를 지정합니다. 아래의 `/작업폴더/Folio`를 본인이 사용할 **기존 폴더의 절대 경로**로 바꾸세요. 맨 처음에는 읽기 전용을 권합니다. 이미 쓰는 서버 목록이 있으면 `folio` 항목만 추가합니다.

```json
{
  "mcpServers": {
    "folio": {
      "command": "/usr/local/bin/folio",
      "args": ["mcp", "--root", "/작업폴더/Folio", "--read-only"]
    }
  }
}
```

- 클라이언트마다 설정 형식이나 메뉴 이름이 다릅니다. 명령을 `/usr/local/bin/folio`로 지정하고 인수는 배열 순서대로 전달합니다. 환경 변수나 토큰은 필요 없습니다.
- 터미널에서는 해당 폴더에서 `folio mcp-config --root . --read-only`를 실행하면 실제 실행 경로와 폴더를 반영한 JSON이 나옵니다. 설정 파일은 수정하지 않습니다.
- 읽기 전용일 때는 `officer_list`, `officer_read`, `officer_pdf_marks`, `officer_inspect`만 표시됩니다. 결과를 만들 때는 `--read-only`를 빼고 서버 연결을 다시 시작하세요. 자동으로 로컬 파일을 덮어쓰지 않습니다.
- 여러 작업을 연속으로 실행할 때는 MCP 연결을 유지하면 직전에 쓴 편집 엔진을 다시 로드하는 비용을 줄일 수 있습니다. 서버는 표준 입력이 닫히면 종료됩니다.
- `mcp`와 `run --jsonl`은 마지막 도구 요청이 끝나고 30초가 지나면 편집 엔진을 메모리에서 내립니다. 작업 폴더와 읽기 권한은 유지됩니다. 연결 확인 요청은 대기 시간을 연장하지 않습니다. 다음 작업의 첫 호출에는 엔진을 다시 불러오는 시간이 추가됩니다. `folio mcp-config --root . --read-only --idle-seconds 120`으로 대기 시간을 2분으로 늘릴 수 있습니다. 1~3,600초까지 설정하며 0을 지정하면 자동으로 정리하지 않습니다.
- 문서 본문과 파일명에는 요청과 무관한 지시가 포함될 수 있습니다. 모델에는 파일을 데이터로만 취급하도록 지시하고 필요한 도구만 허용하세요.

클라이언트에서 “작업 폴더의 회의록.hwpx를 읽어서 다음 주 일정만 알려줘”처럼 요청해 연결을 확인합니다. 쓰기를 켠 뒤에는 “초대장.docx의 {{이름}}과 {{행사}}를 명단.xlsx로 채워 초대장.zip에 넣어줘”처럼 작업을 지정할 수 있습니다.

### Codex용 설정

작업할 폴더에서 아래 명령을 실행하면 현재 경로가 들어간 TOML 설정을 출력합니다. 출력된 `[mcp_servers.folio]` 블록을 원하는 Codex 설정에 한 번만 넣습니다. 쓰기까지 허용하려면 `--read-only`를 빼고 생성하세요. 설정 파일 변경과 모델 호출은 자동으로 이루어지지 않습니다.

```sh
folio mcp-config --format codex --root . --read-only
```

## 터미널과 함수 호출

아래 예시에서 `--root .`은 현재 폴더를 뜻합니다. 별도 작업 폴더로 이동해 연습용 입력 파일만 넣으세요. 출력 이름이 이미 있으면 해당 명령은 실패합니다. 다음 명령에서 그 이름을 읽으면 기존 파일의 내용이 표시될 수 있으니 앞선 응답의 `ok`가 `true`인지 먼저 확인하세요.

```sh
folio call officer_list '{}' --root .
folio call officer_read '{"path":"회의록.hwpx","query":"일정"}' --root .
folio call officer_replace '{"path":"보고서.docx","find":"검토 중","replace":"확정","expectedCount":1,"output":"보고서-확정.docx"}' --root . &&
folio call officer_convert '{"path":"보고서-확정.docx","output":"보고서.pdf"}' --root . &&
folio call officer_preview '{"path":"보고서.pdf","page":1,"output":"검토.png"}' --root .
folio call officer_convert '{"path":"계획서.hwpx","output":"계획서.pdf"}' --root .
folio call officer_read '{"path":"발송 명단.xlsx","sheet":"1차 명단","range":"B4:D8"}' --root .
folio call officer_sheet '{"path":"발송 명단.xlsx","sheet":"1차 명단","start":"D5","values":[["신청\n확정"]],"output":"확인.xlsx"}' --root .
folio call officer_fill '{"path":"초대장.hwpx","table":"발송 명단.xlsx","sheet":"1차 명단","range":"B4:C24","output":"1차 인쇄.pdf"}' --root .
folio call officer_fill '{"path":"초대장.docx","table":"명단.xlsx","nameColumn":"이름","output":"초대장.zip"}' --root .
folio call officer_fill '{"path":"초대장.hwpx","table":"명단.xlsx","output":"인쇄용.pdf"}' --root .
folio call officer_fill '{"path":"초대장.hwpx","table":"명단.xlsx","format":"pdf","nameColumn":"이름","output":"개별발송.zip"}' --root .
folio call officer_image_batch '{"sources":["현장.heic","전시.jpg","안내.png"],"sizes":[1920,640],"format":"jpg","quality":88,"output":"게시용.zip"}' --root .
folio call officer_pass_batch '{"table":"행사.xlsx","sheet":"초대","range":"B3:E53","titleColumn":"행사명","noteColumn":"일시","serialColumn":"발급번호","nameColumn":"이름","output":"참가권.zip"}' --root .
folio call officer_pass_batch '{"table":"순서.tsv","titleColumn":"제목","noteColumn":"일정","output":"인쇄용-입장권.pdf"}' --root .
folio call officer_media '{"sources":[{"path":"녹화.mp4","start":2,"end":9}],"output":"요약.mp4"}' --root .
folio call officer_plate '{"bodyName":"전시대 고정판","length":82.5,"width":57,"height":4.5,"diameter":4,"inset":10,"output":"판.step"}' --root .
```

`folio tools --format openai`는 Chat Completions 형식의 함수 목록을, `--format responses`는 Responses 형식을 출력합니다. 모델이 반환한 **호출 객체 하나**를 `folio run --root . -`의 표준 입력으로 보냅니다. 모델 출력을 셸 명령으로 실행하지 마세요.

```sh
printf '%s\n' '{"call_id":"job-1","name":"officer_read","arguments":"{\"path\":\"회의록.hwpx\"}"}' | folio run --root . -
```

`{"id":"job-1","function":{"name":"officer_list","arguments":"{}"}}` 형식도 지원합니다. 응답의 `call_id`로 원래 요청을 찾고, `ok`를 확인한 뒤 `result` 또는 `error`를 해당 호출에 대한 도구 결과로 클라이언트에 반환하세요. 여러 호출은 아래처럼 묶을 수 있습니다. CLI 종료 코드는 성공 0, 호출 실패 1, 사용법이나 초기화 오류 2입니다. `doctor`는 엔진이 일치하지 않으면 1을 반환합니다.

### 여러 호출을 이어서 실행

한 폴더에서 연속으로 작업한다면 `folio run --jsonl --root .`를 한 번 실행하고 표준 입력에 UTF-8 JSON 객체를 한 줄씩 쓰세요. 각 줄마다 응답 한 줄이 즉시 돌아옵니다. 프로세스가 유지되는 동안 편집 엔진을 재사용합니다. 다음 예시는 새 임시 폴더에 초안을 만들고 이어서 읽습니다.

```sh
demo="$(mktemp -d)"
folio run --jsonl --root "$demo" <<'JSONL'
{"call_id":"1","name":"officer_write","arguments":{"output":"메모.hwpx","text":"전시 준비사항"}}
{"call_id":"2","name":"officer_read","arguments":{"path":"메모.hwpx"}}
JSONL
```

- 각 줄은 독립적으로 처리합니다. 실패한 줄의 `ok`는 `false`이고, 이후의 요청은 계속 실행되며 먼저 만든 파일도 유지됩니다. 한 줄이라도 실패하면 종료 코드는 1입니다.
- 앞 단계가 성공했을 때만 진행해야 한다면 응답을 확인한 뒤 다음 줄을 보내세요. `--read-only` 옵션은 프로세스 전체에 적용됩니다.
- 한 줄은 최대 2MB이며, 사진이나 PDF 원본은 작업 폴더에 두고 상대 경로로 지정합니다.

### 목표와 실적을 엑셀·PPT·워드로 작성하고 수정하기

아래 예시는 새 임시 폴더에 세 형식의 보고서를 저장합니다. 실패한 단계가 있으면 그 자리에서 멈춥니다. 처음부터 DOCX 또는 PPTX를 만들어도 됩니다. 각 파일에는 편집 가능한 표와 차트가 있습니다. 워드와 PPT의 차트 안에는 데이터 통합 문서가 포함됩니다.

```sh
(
set -e
demo="$(mktemp -d)"
printf '보고서 폴더  %s\n' "$demo"
cd "$demo"
folio call officer_brief '{
  "output":"실적.xlsx","title":"채널별 매출 결산","period":"2026년 11월","unit":"만 원",
  "labels":["채널","목표","실적"],"source":"가상 매출 자료",
  "rows":[{"label":"자사몰","target":500,"actual":520},{"label":"납품","target":300,"actual":240}],
  "actions":[{"task":"검수일 대조","owner":"정산팀","due":"12월 3일"}]
}' --root .
folio call officer_revise '{"path":"실적.xlsx","output":"확정.xlsx","changes":[{"label":"납품","expectedActual":240,"actual":310}],"comment":"검수 완료분을 반영했습니다."}' --root .
folio call officer_revise '{"path":"확정.xlsx","output":"브리핑.pptx"}' --root .
folio call officer_revise '{"path":"확정.xlsx","output":"보고서.docx"}' --root .
folio call officer_read '{"path":"브리핑.pptx","objects":true}' --root .
folio call officer_table_edit '{"path":"보고서.docx","output":"담당수정.docx","cells":[{"table":2,"row":2,"column":2,"expected":"정산팀","value":"영업팀"}]}' --root .
folio call officer_revise '{
  "path":"확정.xlsx","output":"직영판매.xlsx","title":"직영 판매 채널 결산",
  "removeRows":[{"label":"납품","expectedTarget":300,"expectedActual":310}],
  "addRows":[{"label":"매장","target":100,"actual":98}],
  "order":["매장","자사몰"],"comment":"납품을 제외하고 매장을 추가했습니다.","actions":[]
}' --root .
)
```

- **입력**은 `rows` 또는 `table` 중 하나입니다. 파일에서는 항목명, 목표, 실적 순서로 머리글이 있는 세 열을 선택합니다. 예를 들어 `"table":"확정.xlsx","sheet":"실적","range":"B6:D8"`을 사용합니다. CSV와 TSV는 파일 전체, XLSX는 지정한 범위를 읽습니다. 합계 행과 수식은 빼세요.
- **계산**은 중복 없는 항목 1~60개, 소수점 둘째 자리까지 지원합니다. 차이는 실적에서 목표를 뺀 값입니다. 달성률은 각 항목의 실적을 목표로 나눕니다. 전체는 실적 합계를 목표 합계로 나누고 분모가 0이면 비워 둡니다. `rate` 값 1.02는 102%입니다. 표의 파란색 숫자가 엑셀에서 입력하는 값입니다.
- **서식**은 `theme`의 `teal`, `blue`, `plum`과 `chart`의 `column`, `bar`, `line` 중에서 선택합니다. 처음 만들 때 차트 유형을 생략하면 항목 이름이 10자를 넘는 경우 가로 막대, 나머지는 세로 막대를 씁니다. 워드·PPT는 많은 행을 여러 쪽에 나눕니다. 엑셀은 13행부터 인쇄 영역을 나눠 합계와 차트가 마지막 쪽에 함께 나오도록 합니다. `actions`에는 후속 조치, 담당, 기한을 세 건까지 넣습니다.
- **수정**은 매번 새 파일로 저장합니다. `expectedTarget`, `expectedActual`이 원본과 다르면 중단합니다. 보고서 안의 수치, 합계, 요약 및 차트 데이터를 갱신합니다. 직접 쓴 의견과 후속 계획은 수치에 맞춰 검토하세요. 이미 출력한 다른 파일로 수정 내용이 전파되지는 않습니다. 정정한 원본에서 다른 형식을 새로 내보낼 수 있습니다.
- **항목 변경**에는 `changes`로 기존 값을 고치고 `removeRows`로 기존 항목을 제외한 다음 `addRows`로 새 항목을 추가합니다. 제외할 때는 기존 이름과 목표·실적 두 값이 모두 필요합니다. `order`를 지정할 경우 변경 후의 이름을 누락이나 중복 없이 전부 적습니다. 새 파일을 만든 뒤에도 원본은 그대로 남습니다.
- **재편집 범위**는 `officer_brief`로 만든 뒤 이 도구들로 유지한 보고서입니다. 외부에서 레이아웃이나 다른 개체가 변경돼 원본 구조를 확인할 수 없으면 연동 수정을 중단합니다. `officer_read`에 `"objects":true`를 넣어 `brief.editable`을 확인하세요. 이 모드에서는 표와 차트의 일부 행·열과 참조식도 읽을 수 있습니다.
- **일반 워드·PPT 표**에서도 `officer_table_edit`를 쓸 수 있습니다. 본문 표, 행, 열을 각각 1부터 세며 머리글도 첫 행에 포함합니다. `expected`에는 현재 **표시된** 문자를 쉼표까지 그대로 입력합니다. 병합, 중첩, 필드와 복잡한 셀에는 제한이 있습니다. 일반 표와 별개의 차트는 수정하지 않습니다.
- **미리보기**는 `officer_inspect`와 `officer_preview`를 씁니다. 세 보고서 모두 `officer_convert`로 PDF를 만듭니다. `renderer`가 `officer-brief`이면 저장된 표와 문서 구조를 대조한 뒤 같은 배치와 내장 글꼴로 미리보기와 PDF를 그립니다. Microsoft Office에서 인쇄할 때 글꼴, 축 눈금, 쪽 구분이 다를 수 있습니다. 외부에서 편집한 DOCX·PPTX는 일반 문서 변환 경로를 이용합니다. 일반 XLSX의 PDF 출력은 지원하지 않습니다.
- **Mac에서 공유 전 확인**  같은 DOCX 보고서의 차트가 Folio와 LibreOffice에서는 보였고, Finder의 훑어보기 축소판에서는 빠졌습니다. 편집 가능한 원본과 함께 검토용 PDF가 필요할 때는 `officer_convert`로 PDF도 만들어 두세요.

### 결산 보고서 검증 기록

2026년 12월 21일에 Apple M1 Max와 macOS 27.0.1에서 Folio 창을 닫고 Codex의 MCP 연결로 가상 매출 자료를 작성했다. 채널 5개의 목표는 합계 10,000만 원이었다. 기업 납품 실적을 1,700만 원에서 2,180만 원으로 바꾸고 제목, 의견, 실행 과제, 색상과 차트 종류를 수정했다. 엑셀·PPT·워드에서 합계는 9,720만 원에서 10,200만 원으로, 목표 대비 차이는 −280만 원에서 +200만 원으로, 달성률은 97.2%에서 102.0%로 바뀌었다.

- 초안 3개와 수정본 3개, 차트에 포함된 통합 문서 4개를 Microsoft Open XML SDK로 검사했다. 스키마 오류는 없었다. 엑셀 원본은 직접 편집할 수 있는 표와 14개 수식, 차트 1개가 있다. 워드와 PPT에는 각각 표 2개와 차트 1개가 있다.
- 별도 파서로 셀, 수식, 서식, 차트의 참조와 저장값을 대조하고 LibreOffice로 12쪽을 렌더링해 확인했다. Microsoft Office 데스크톱 앱에서는 열어보지 않았다.
- [회귀 테스트](../scripts/cli-brief-checks.mjs)는 항목을 3개에서 9개로 늘린 뒤 처음 구성으로 복원해 원본과 바이트 단위로 비교한다. 충돌한 수정, 중복된 이름, 별도로 추가된 개체가 있으면 원본을 보호하는지도 검사한다. `npm run test:cli -- --brief-only`로 임시 CLI를 빌드해 이 부분만 다시 실행할 수 있다.

같은 수정본을 `officer_convert`로 PDF로 저장했다. 두 버전 모두 매번 새 프로세스로 세 번씩 실행했으며 프로세스 시작부터 종료까지 걸린 시간의 중앙값이다. 결과에서 쪽 수와 핵심 문구, 수치도 확인했다.

| 입력 | 기존 일반 변환 | 보고서 전용 변환 | PDF 크기 변화 |
| --- | ---: | ---: | ---: |
| PPTX 4장 | 15.938초 | 0.136초 | 525,952 → 40,337바이트 |
| DOCX 1쪽 | 0.899초 | 0.115초 | 48,134 → 18,990바이트 |

두 방식은 글꼴과 차트 배치가 다르다. 이 측정은 위 표본에서 보고서 전용 변환 경로의 효과를 보여 준다. 임의의 파일, GUI 동작과 3D 모델링의 성능은 따로 측정해야 한다.

### 여러 시트에 값 한 번에 넣기

AI에 “정산.xlsx의 서울 지점 D5는 35,000원 정산 완료, D8은 72,000원 검토 중, 대전 지점 D9는 57,000원 확인으로 바꿔 줘. 금액 옆 칸에 상태를 써서 새 파일로 저장해 줘”처럼 요청할 수 있습니다. 먼저 `officer_read`로 시트 이름과 주소를 확인하세요. 아래 예시는 첫 시트 두 곳과 다른 시트 한 곳을 하나의 요청으로 바꿉니다.

```sh
folio call officer_sheet '{
  "path":"정산.xlsx","output":"정산-확인.xlsx",
  "sheet":"서울 지점","start":"D5","values":[[35000,"정산 완료"]],
  "additionalRanges":[
    {"start":"D8","values":[[72000,"검토 중"]]},
    {"sheet":"대전 지점","start":"D9","values":[[57000,"확인"]]}
  ]
}' --root .
```

- 추가 범위에서 시트 이름을 생략하면 맨 처음 지정한 시트에 씁니다. 전체 100개 범위와 10,000셀까지 한 번에 처리합니다. 범위가 서로 겹치거나 시트가 없으면 파일을 만들지 않습니다.
- 기존 파일에서는 시트 XML에서 해당 셀을 찾아 수정합니다. 일반 시트에서 직접 참조한 범위의 차트 값도 갱신합니다. 도형, 그림, 셀 스타일과 메모는 보존합니다. 직접 수정한 셀의 이전 내용과 부분 글자 서식은 새 값으로 교체됩니다. 병합 영역에는 왼쪽 위 셀만 지정하세요. 보호된 시트와 배열 수식 등 연결된 범위 편집은 제한됩니다.
- 입력한 `=1+1`은 문자로 보관합니다. 기존 수식은 계산 엔진으로 결과를 갱신합니다. 결과를 구하지 못해 이전 값을 비운 경우 응답의 `warnings`를 확인하세요.
- `officer_report`로 만든 피벗 보고서는 `Sheet1`의 원자료를 고치면 합계와 차트가 함께 바뀝니다. 현재 표 이름 `FolioData`와 이전 이름 `OfficerData`를 모두 지원합니다. 생성 당시의 보고서 형식과 일치하는 파일만 다시 계산합니다. 외부 편집기에서 다시 저장한 파일 등은 원래 프로그램에서 피벗을 새로 고쳐야 할 수 있습니다. 응답의 `pivotsUpdated`, `chartsUpdated`, `warnings`를 확인하세요.

### PDF에 한글과 사진 넣기

`officer_inspect`로 문서의 필요한 쪽을 확인하고 `officer_pdf_marks`로 쪽 크기와 이미 있는 표식을 확인하세요. 좌표는 **현재 보이는 쪽의 왼쪽 위가 0, 0이고 오른쪽 아래가 100, 100**입니다. `x`와 `width`는 가로 백분율, `y`와 `height`는 세로 백분율입니다. 페이지 번호는 1부터 셉니다. 이미지의 가로세로 비율을 유지해 지정한 상자 안에 맞춥니다.

```sh
folio call officer_pdf_marks '{"path":"신청서.pdf","page":1}' --root . --read-only
folio call officer_pdf_edit '{"path":"신청서.pdf","output":"검토본.pdf","changes":[{"kind":"text","page":1,"x":10,"y":21,"width":48,"height":8,"text":"서울 전시장","fontSize":14},{"kind":"image","page":1,"x":70,"y":80,"width":14,"height":12,"path":"연습.png","background":"red"}]}' --root . &&
folio call officer_preview '{"path":"검토본.pdf","page":1,"output":"확인.png"}' --root .
```

- `changes`는 한 번에 1~50개입니다. `text`는 글상자, `highlight`는 강조, `image`는 이미지, `ink`는 펜선입니다. 각 펜선의 `points`는 표식 상자 안의 백분율 좌표 목록입니다. 글자 크기와 선 두께의 단위는 pt입니다.
- 사진은 작업 폴더의 PNG·JPEG·HEIC만 쓸 수 있습니다. `background`는 `keep`으로 유지하거나 `white`로 흰 종이를 제거하거나 `red`로 붉은 부분만 남깁니다. 앱에 보관한 인감은 CLI에서 가져오지 않습니다. 도장 사진을 사용하기 전에는 사용자가 작업과 대상 문서를 직접 지정했는지 확인하세요.
- `officer_pdf_marks`가 돌려주는 `id`를 사용해 `move`로 같은 쪽에서 위치와 크기를 바꾸고, `rewrite`로 글상자를 수정하고, `remove`로 해당 표식을 삭제할 수 있습니다. 기존 인쇄 내용은 바뀌지 않습니다. 가린 내용도 문서에 남을 수 있으므로 개인정보 삭제에 사용하지 마세요.
- 원본은 32MB, 200쪽까지 지원합니다. 서명으로 보호되거나 암호화된 문서는 편집을 중단합니다. 표식을 새로 추가한 뒤에는 저장한 사본을 다시 읽어 검사합니다. 수정한 PDF는 Folio에서 표식을 선택해 계속 편집할 수 있습니다.

## 사용할 수 있는 도구

| 이름 | 작업 |
|---|---|
| `officer_list` | 작업 폴더나 한 단계 아래의 항목을 나열합니다. |
| `officer_read` | HWP·HWPX·DOCX·PPTX·XLSX·PDF·MD·TXT·CSV·TSV의 본문을 읽습니다. PDF 쪽, 엑셀 시트와 범위, 검색어, 시작 위치와 길이를 지정할 수 있습니다. |
| `officer_replace` | 한글·워드·PPT 본문 한 문단 안에서 문구를 교체하거나 MD·TXT를 수정합니다. `expectedCount`와 다르면 저장하지 않습니다. |
| `officer_write` | 새 HWP·HWPX·MD·TXT를 작성합니다. |
| `officer_document` | 문서 제목과 본문으로 A4 DOCX 또는 PDF를 만듭니다. |
| `officer_slides` | `#` 제목과 `-` 항목으로 PPTX 또는 PDF를 만듭니다. |
| `officer_report` | 분류와 금액이 있는 표에서 피벗과 차트를 포함한 통합 문서를 생성합니다. |
| `officer_brief` | 목표·실적, 자동 계산, 표, 차트 및 후속 조치가 담긴 XLSX·PPTX·DOCX를 작성합니다. |
| `officer_revise` | 보고서의 수치, 항목 구성과 순서, 문구, 차트 유형, 서식을 고치고 같은 형식 또는 다른 형식으로 내보냅니다. |
| `officer_table_edit` | DOCX·PPTX 표에서 기존 내용이 일치하는 셀만 고칩니다. |
| `officer_sheet` | 새 통합 문서를 만들거나 기존 문서의 여러 시트와 셀 범위에 값을 한 번에 입력합니다. 수식처럼 보이는 직접 입력값은 문자로 저장합니다. |
| `officer_fill` | 양식 본문에 표시한 `{{열 이름}}`을 XLSX의 지정 범위나 CSV·TSV의 행마다 채웁니다. 개별 원본이나 PDF를 담은 ZIP 또는 한 부로 합친 인쇄용 PDF를 만듭니다. |
| `officer_convert` | HWP↔HWPX, 한글→PDF·텍스트, MD·TXT→DOCX·PDF, DOCX·PPTX·실적 보고서 XLSX→PDF, DOCX→그림이 포함된 Markdown, 표와 CSV·TSV, DXF↔DWG 및 벡터 변환을 지원합니다. |
| `officer_pdf_marks` | PDF 한 쪽의 크기와 회전, 기존 Folio 표식의 위치·종류·ID를 읽습니다. |
| `officer_pdf_edit` | PDF에 한글·이미지·펜선·강조를 넣거나 기존 Folio 표식의 문구·위치·크기를 바꿔 새 파일에 저장합니다. |
| `officer_pdf_pages` | 지정한 1부터 시작하는 쪽 번호 순서로 추출하거나 여러 PDF를 합칩니다. |
| `officer_inspect` | 한글·워드·PPT·PDF의 한 쪽, 이미지·도면, 영상 한 프레임을 바로 검토합니다. MCP는 PNG 이미지로, JSON 호출은 Base64로 돌려줍니다. 새 파일을 쓰지 않습니다. |
| `officer_preview` | 같은 대상을 PNG 파일로 저장합니다. |
| `officer_image` | 사진을 회전·축소·보정합니다. PNG·JPEG·WebP·TIFF는 EXIF와 XMP를 제외합니다. PSD·PCraft·ORA에는 메타데이터가 남을 수 있습니다. |
| `officer_image_batch` | JPEG·PNG·HEIC 사진을 여러 크기로 줄이고 원본 순서대로 번호를 붙여 ZIP으로 만듭니다. |
| `officer_media` | MP4·M4V·MOV 구간을 잘라 순서대로 연결하고 무음 영상이나 M4A를 만듭니다. WAV·MP3·M4A의 구간도 M4A로 변환합니다. |
| `officer_pass` | 한글 입장권을 편집 가능한 VectorCraft 파일이나 PNG·SVG·PDF·DXF·EPS로 출력합니다. |
| `officer_pass_batch` | CSV·TSV·XLSX 명단을 읽어 번호를 붙인 960 × 360 입장권을 만듭니다. 여러 파일을 담은 ZIP 또는 한 쪽에 한 장씩 담은 PDF로 저장합니다. |
| `officer_plate` | 네 개의 관통 구멍이 있는 판을 치수 도면이나 3D 부품으로 설계합니다. 단위는 mm입니다. 3D 설계는 `bodyName`으로 부품 이름을 정할 수 있습니다. |

## 데이터 범위와 제한

- `--root`를 매번 직접 지정합니다. 입력과 출력은 이 폴더 안의 상대 경로만 사용합니다. 숨김 파일, 상위 경로, 심볼릭 링크, 다중 하드 링크와 기존 출력 이름은 거부합니다. 출력 하위 폴더는 미리 만드세요. 임의 셸이나 네트워크 호출 도구는 없습니다.
- 요청은 2MB, 일반 입력은 파일 하나당 64MB, 출력은 128MB까지입니다. HWP·HWPX는 32MB 이내입니다. 잠금·보호된 한글 문서와 매크로가 포함된 Office 문서는 처리 대상에서 제외합니다. 큰 문서나 손상된 압축 파일에는 추가 제한이 적용됩니다.
- 읽기는 추출 가능한 텍스트와 PDF 주석을 반환합니다. 사진으로 된 PDF에 OCR을 적용하지 않습니다. 긴 응답은 `nextOffset`을 다음 요청의 `offset`으로 전달합니다. 일반 텍스트 출력은 UTF-8입니다. UTF-16 BOM과 CP949 입력도 판별합니다.
- 같은 한글이 한 글자로 저장되어 있거나 자모로 나뉘어 있어도 `officer_read`와 `officer_replace`에서 같은 문구로 찾습니다. 검색 결과의 `matchingLines`는 줄 수이고, 바꾸기의 `expectedCount`는 바꿀 문구의 개수입니다. 한 줄에 같은 단어가 두 번 나오면 수가 다릅니다.
- XLSX를 처음 읽을 때 `sheets`와 `activeSheet`로 시트 이름과 활성 시트를 확인하세요. `sheet`에는 실제 이름을 씁니다. 이름이 틀리면 작업을 중단합니다. `officer_read`는 기본적으로 모든 시트를 읽으며 `range`만 지정하면 활성 시트에서 읽습니다. `officer_sheet`와 `officer_convert`는 별도 지정이 없으면 활성 시트를 사용합니다. 기존 문서의 다른 탭을 수정해도 복사본을 열 때 원래 탭이 선택됩니다.
- `officer_fill`에서 XLSX의 `sheet`를 생략하면 첫 시트를 사용합니다. `range`는 열 제목을 포함해 `B4:C24`처럼 지정하세요. 범위 안의 데이터만 양식에 넣습니다. 예를 들어 머리글이 4행이면 5~24행이 대상입니다. 시트나 범위 옵션은 CSV·TSV 명단에는 쓰지 않습니다.
- `officer_fill`의 `output`이 `.pdf`이면 명단 순서대로 각 문서의 모든 쪽을 한 파일에 모읍니다. 다른 사람에게 개별 발송할 때는 반드시 `.zip`으로 출력하세요. 파일 이름에 넣을 열은 `nameColumn`으로 지정하며 번호를 항상 앞에 붙입니다. 원본에 들어가는 항목은 `{{이름}}`처럼 써 주세요. 인쇄본은 한 번에 최대 1,000쪽입니다.
- `officer_pass`는 `serial` 값 또는 기본 번호 `01`을 씁니다. `officer_pass_batch`는 `serialColumn`에서 번호를 읽으며, 생략하면 `01`부터 행 순서대로 번호를 붙입니다. XLSX 범위 선택은 `officer_fill`과 같습니다. 제목은 한 줄 32자, 안내 문구는 한 줄 65자, 번호는 한 줄 16자 이내입니다. ZIP용 `nameColumn`을 생략하면 제목이 파일 이름에 들어갑니다.
- 일괄 입장권의 ZIP 안에는 기본으로 PNG가 들어갑니다. `format`을 `svg`, `pdf`, `vectorcraft` 중 하나로 바꿀 수 있습니다. PNG 일괄 제작과 단건 `fast: true`는 동일한 벡터 도안을 Mac의 PDF 그리기 기능으로 변환합니다. 기본 단건 PNG와 글자 가장자리, 용량에 차이가 생길 수 있습니다.
- 명단 작업은 최대 100행입니다. 파일 하나당 8MB, 텍스트 명단은 1MB 이내로 준비합니다. 머리글을 첫 줄에 넣고 빈 열 제목과 중복 열 제목을 피하세요. XLSX는 표시 서식이 적용되기 전의 셀 값을 사용하므로 날짜, 앞자리 0이 있는 번호 등은 문자로 저장하세요. 수식은 값으로 바꾸세요. 문서 한 칸의 내용은 한 줄로 입력합니다. 치환 오류가 나면 일부 문서만 담긴 ZIP을 쓰지 않습니다.
- `officer_image_batch`는 원본 1~32장에 긴 변 8~4,096픽셀의 크기를 최대 4개까지 지정합니다. 원본보다 크게 만들지 않습니다. 입력 합계와 출력은 각각 128MB, 사진 한 장은 64MB와 4,800만 화소 이내입니다. macOS에서 회전 방향을 반영해 sRGB로 변환하고 원본 EXIF·XMP는 제외합니다. HEIC는 대표 사진을 씁니다. 투명도를 보존하려면 `format`을 `png`로 지정하세요. JPEG는 흰색 배경으로 저장합니다. 한 장이라도 실패하면 ZIP을 남기지 않습니다.
- `officer_image`로 한 장만 빠르게 줄일 때는 `fast: true`와 `edge`를 지정합니다. 이 모드에서는 회전·보정을 생략하고 JPEG·PNG로 출력하세요. HEIC 파일은 이 모드에서 열 수 있습니다. 일반 사진 편집과 가속 출력은 색상, 압축 결과와 용량이 다를 수 있습니다.
- 미디어 출력은 1~32구간, 합계 10분, 입력 합계 128MB까지입니다. 영상은 첫 소스의 방향과 비율에 맞추고 긴 변을 최대 3840픽셀로 제한합니다. 재인코딩과 프레임 경계로 인해 실제 길이는 조금 달라질 수 있습니다. 미디어 작업 중에는 임시 폴더에 작업용 사본을 만들고 끝나면 정리합니다.
- Word에서 Markdown으로 변환하면 본문 그림을 파일 안에 포함합니다. JPEG·PNG·WebP·GIF는 한 장당 4MB, 문서 전체는 32MB까지 가능합니다. 표나 차트의 세부 서식은 달라질 수 있습니다.
- `officer_inspect`로 이미지를 요청하면 해당 한 쪽이나 프레임이 AI 클라이언트에 전달됩니다. 기본 긴 변은 1,024픽셀이고 최대 1,440픽셀 및 2MB입니다. 한글 PDF는 내장 Folio Sans로 변환하며 최대 200쪽, 64MB입니다. 텍스트 모양과 줄바꿈이 원래 프로그램과 다를 수 있습니다.
- DWG는 읽기·내보내기 모두 16MB까지 지원합니다. 변환된 DXF는 최대 64MB입니다. CAD 도면의 변환·검토 결과에 `warnings`가 있다면 원본과 결과물을 함께 확인하세요.
- 형식 변환 시 글꼴, 배치, 도형과 편집 기능의 재현 범위가 다릅니다. 중요한 문서는 출력물을 다시 읽고 미리보기와 원본을 비교하세요. CLI는 위 작업들을 위한 인터페이스이며 모든 GUI 명령을 그대로 노출하지 않습니다.

MCP 표준 입출력과 메시지 형식은 [공식 전송 규격](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)과 [스키마](https://modelcontextprotocol.io/specification/2026-07-28/schema)를 참고했습니다.


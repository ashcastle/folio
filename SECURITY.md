# 보안 문제 신고 · Security policy

보안 문제는 GitHub의 **Security → Advisories → Report a vulnerability**에서 비공개로 신고해 주세요. [GitHub 신고 방법](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)

신고 버튼이 보이지 않을 때는 공개 이슈에서 비공개 연락 경로만 요청하세요. 취약점 세부 내용이나 재현 파일은 공개하지 마세요. 검토 대상은 현재 개발 브랜치와 최신 소스 베타입니다. 과거 설치본의 지원이나 응답 시한은 보장하지 않습니다.

## 신고 내용

- 사용한 커밋 또는 버전, 운영체제와 아키텍처, 파일 종류, 어떤 권한이 필요했는지
- 실제로 일어난 동작과 예상한 동작, 영향을 받는 데이터나 기능
- 개인 정보를 제거한 최소 재현 순서와 필요한 경우에만 가상 문서

실제 문서, 도장 이미지, 대화 기록, API 키, 로그인 정보, 기기 식별자와 절대 경로는 넣지 마세요. 제보는 소유하거나 검사 권한을 받은 환경에서 확인한 내용으로 한정해 주세요.

## 데이터가 이동하는 경우

일반 편집과 복구 사본은 기기에서 처리합니다. 사용자가 AI를 요청하면 선택한 서비스에 문서 문맥과 첨부, 대화, 기억이 전달될 수 있습니다. CLI와 MCP에는 전용 작업 폴더를 쓰고 필요한 경우에만 쓰기를 허용하세요. 외부 파일을 열거나 변환할 때에는 원본을 별도로 보관해 주세요.

## Reporting in English

Use **Security → Advisories → Report a vulnerability** for a private report. If the button is unavailable, ask publicly only for a private contact channel. Keep technical details and reproductions private. Include the affected revision, platform, required permissions, expected and observed behavior, impact and a minimal synthetic example. Remove credentials, personal data, stamps and local paths. Use only authorized environments.

Reports are reviewed for the current development branch and latest source beta. Optional AI requests may transmit selected context, attachments, conversations and saved instructions to the configured provider. Keep CLI and MCP access scoped to a dedicated directory and enable writing only when needed.

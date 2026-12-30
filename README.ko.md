# Folio

[English](README.md) · **한국어** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**한글(HWP·HWPX)부터 Word, Excel, PowerPoint, PDF까지 한곳에서 편집합니다.**

한글 공문을 고치고, 실적표의 차트를 다듬고, 결재용 PDF에 인감을 찍을 수 있습니다. 일반 편집은 내 기기에서 처리합니다. Markdown은 원문과 미리보기를 나란히 보며 작성할 수 있습니다.

## Folio 다운로드

**[베타 0.1.0-beta.1](https://github.com/ashcastle/folio/releases/tag/v0.1.0-beta.1)**에는 문서 편집기와 창작 도구 17개가 모두 들어 있습니다. 터미널이나 개발 도구 없이 설치할 수 있습니다.

> 아래 beta.1 설치본은 Tauri를 사용합니다. macOS, Windows, Linux용 [GPUI 버전](docs/native.md)은 이 소스 폴더에서 `npm run desktop`으로 실행하세요. 전용 3D 설계 창에는 Studio 팩이 필요합니다.

| 운영체제 | 다운로드 | 설치 방법 |
| --- | --- | --- |
| macOS · Apple Silicon 및 Intel | [**Mac용 DMG**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-universal.dmg) | DMG를 열고 **Folio**를 **응용 프로그램** 폴더로 드래그하세요. |
| Windows · x64 | [**Windows용 EXE**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Windows-x64.exe) | 설치 파일을 더블 클릭하고 안내를 따르세요. [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) 설치에 인터넷이 필요할 수 있습니다. |
| Linux · Ubuntu 24.04 · DEB | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.deb) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.deb) | 앱 센터나 소프트웨어 설치 프로그램으로 열고 **설치**를 누르세요. |
| Linux · RPM | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.rpm) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.rpm) | 배포판의 패키지 설치 프로그램으로 열어 설치하세요. |

대부분의 Intel·AMD PC는 **x64**, ARM 기반 Linux 기기는 **arm64**를 선택하세요. 이번 베타는 Windows 게시자 서명과 [Apple 공증](https://support.apple.com/ko-kr/102445)을 받지 않아 경고가 뜨거나 설치가 차단될 수 있습니다. [체크섬 확인](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/SHA256SUMS)

[![창작 도구까지 설치한 Folio의 한국어 시작 화면](docs/assets/studio-home.png)](docs/assets/studio-home.png)

[차트 편집 과정 11초 보기](docs/assets/chart-edit.gif) · [사용 가이드](docs/guide.ko.md) · [변경 기록](CHANGELOG.md)

## 열 수 있는 파일

| 형식 | 지원하는 작업 |
| --- | --- |
| **HWP, HWPX** | [RHWP](vendor/rhwp/README.md)로 한글 문서를 원래 형식에서 열고 편집하고 저장합니다. |
| DOCX | 글·표·그림·쪽 설정을 편집하고 변경 내용을 검토합니다. 지원하는 차트는 미리 볼 수 있습니다. |
| XLSX | 수식·필터·셀 서식을 적용하고 [그림과 차트의 위치와 크기](docs/verification-20261222.6.md)를 바꿉니다. |
| PPTX | 글과 도형을 편집하고 발표자 노트를 보며 슬라이드별 발표 시간을 기록합니다. |
| PDF | 지원 범위 안에서 글자를 고치고 강조 표시·그림·사진·배경을 지운 인감을 추가합니다. |
| Markdown | 읽기·원문 편집·나란히 보기로 전환합니다. |
| TXT, HTML, HTM | DOCX 사본으로 가져옵니다. |
| XLS, CSV, TSV, ODS | XLSX 사본으로 가져옵니다. |
| DOC, RTF, ODT | Mac에서 LibreOffice 또는 시스템 변환기로 DOCX 사본을 만듭니다. |
| PPT, ODP | Mac의 `/Applications`에 설치한 LibreOffice로 PPTX 사본을 만듭니다. |

문서 편집기에서 열 수 있는 파일 크기는 최대 **32 MiB**입니다. 원본을 보관하고 변환 후 글꼴·쪽 나눔·차트·삽입 개체를 확인하세요. macOS 기본 변환기는 표나 그림을 누락할 수 있습니다. 매크로·전자서명·암호화 파일은 지원이 제한됩니다.

시작 화면 오른쪽 위에서 **한국어**와 **English**를 바꿀 수 있습니다. 일부 양식과 대화상자는 원래 언어로 표시됩니다.

## 소스에서 직접 실행하기

### 바로 실행하기

브라우저에서 문서 편집기를 써보려면 [Node.js 24 LTS](https://nodejs.org/ko/download)를 설치하세요. 24.15.0 이상인 24.x 버전을 권장합니다. npm은 함께 설치됩니다.

1. GitHub에서 **Code → Download ZIP**을 누르고 압축을 풉니다.
2. 압축을 푼 폴더에서 `package.json`이 있는 위치에 터미널을 엽니다.
3. 아래 명령을 실행합니다.

```sh
npm start
```

처음 실행하면 필요한 패키지를 내려받고 편집기를 준비합니다. 브라우저가 자동으로 열리지 않으면 터미널의 **Local** 주소를 여세요. 시작 화면에서 **한글 문서**나 **Markdown**을 골라 바로 작성할 수 있습니다. 종료하려면 작업을 저장한 뒤 터미널에서 **Ctrl+C**를 누르세요.

브라우저 체험판은 내 컴퓨터에서 실행됩니다. 시스템 인쇄, 기본 파일 선택창, 운영체제별 파일 변환과 AI 서비스 로그인은 [데스크톱 앱](#folio-다운로드)을 이용하세요.

### 개발 실행

macOS, Windows, Linux에서 GPUI 앱을 빌드하려면 Git, Python 3.12 이상, Rust 1.100.0과 [운영체제별 빌드 도구](docs/native.md)를 준비한 뒤 같은 폴더에서 실행하세요.

```sh
npm run desktop
```

새 폴더라면 npm 패키지를 설치합니다. 처음 실행할 때 Rust 코드를 빌드하고, 이후에는 소스나 엔진이 바뀔 때까지 기존 앱을 바로 엽니다. Python 경로는 `OFFICER_PYTHON`으로 지정할 수 있습니다.

[빌드·테스트 명령](docs/guide.ko.md#개발-실행) · [플랫폼별 검증](docs/verification.md) · [Linux](docs/linux-verification.md) · [Android 빌드](docs/android.md)

## 창작 도구와 CLI

- **창작 도구**는 위 설치 파일에 포함되어 있습니다. 소스에서 직접 실행할 때는 [엔진을 빌드](engines/studio/README.md)하거나 [같은 버전의 팩을 추가](docs/guide.ko.md#창작-도구를-포함하려면)하세요. 브라우저 체험판과 Android 빌드에는 문서 편집기만 포함됩니다.
- **CLI와 MCP**는 선택 사항입니다. Apple Silicon Mac에서 CLI나 기본 앱 연결을 설정하려면 DMG 대신 [설치 마법사 PKG](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-arm64.pkg)를 열고 원하는 확장자를 확인하세요. CLI가 필요하면 **Folio CLI 함께 설치**를 선택한 뒤 [전용 폴더에 읽기 권한만 부여](docs/cli.md)해 시작하세요.
- **AI 편집**을 켜면 변경 제안을 검토하고 원하는 부분만 적용할 수 있습니다. 문서 문맥·첨부·대화·저장한 지침이 [선택한 AI 서비스](docs/agent-harness.md)에 전달될 수 있습니다.

## 기여하기

[소스 구조](docs/guide.en.md#where-the-code-lives) · [기여 방법](CONTRIBUTING.md) · [검수 현황과 다음 작업](docs/verification-status.md) · [보안 문제 신고](SECURITY.md)

Folio에는 [AGPL-3.0-only](LICENSE)가 적용됩니다. 제3자 코드·글꼴·엔진에는 [각각의 라이선스](THIRD_PARTY_NOTICES.md)가 적용됩니다. 설치본을 만들기 전에 [배포 안내](docs/open-source-release.md)를 확인하세요.

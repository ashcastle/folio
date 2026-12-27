# Folio

**English** · [한국어](README.ko.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**Edit documents, spreadsheets, slides and PDFs in one local workspace.**

Draft a report, adjust a chart, then mark up the PDF. Folio keeps ordinary editing on your device. You can also work in Markdown with the source and preview side by side.

[Try it locally](#try-it-locally) · [Supported files](#supported-files) · [Desktop app](#build-the-document-editors) · [User guide](docs/guide.en.md)

[![Folio start screen in English with the optional Studio tools installed](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[Watch a chart edit (11 seconds)](docs/assets/chart-edit.gif) · [Spreadsheet screenshot](docs/assets/spreadsheet.png) · [Changelog](CHANGELOG.md)

## Try it locally

**Source beta 0.1.0-beta.1** · The quickest way to try the document editors is in your browser. You only need [Node.js 24 LTS](https://nodejs.org/en/download) (24.15.0 or later in the 24.x series) with npm.

1. On GitHub, choose **Code → Download ZIP** and extract the archive.
2. Open a terminal in the extracted folder containing `package.json`.
3. Run the following command.

```sh
npm start
```

The first run downloads the locked dependencies and builds the editors. Your browser opens automatically. If it stays closed, open the **Local** URL printed in the terminal. Choose **Word document** or **Markdown** to start. Save your work before pressing **Ctrl+C** in the terminal to stop the server.

The preview runs on your computer. It needs no Git, Rust or Python. For system printing, native file dialogs, desktop conversions and provider sign-in, use the [desktop app](#build-the-document-editors). This beta ships as source, without an installer.

## Supported files

| Format | What you can do |
| --- | --- |
| DOCX | Edit text, tables, images and page layout. Review changes and preview supported charts. |
| XLSX | Use formulas, filters and formatting. Move and resize images and supported charts. |
| PPTX | Edit text and shapes, present slides, read speaker notes and save rehearsal timings. |
| PDF | Edit supported text, highlight, draw and add images or transparent stamps. |
| Markdown | Read, edit source or work in split view. |
| HWP, HWPX | Open, edit and save Hangul documents with [RHWP](vendor/rhwp/README.md). |
| TXT, HTML, HTM | Import as a DOCX copy. |
| XLS, CSV, TSV, ODS | Import as an XLSX copy. |
| DOC, RTF, ODT | On macOS, import as DOCX with LibreOffice or the system converter. |
| PPT, ODP | On macOS, import as PPTX with LibreOffice installed in `/Applications`. |

The document editors open files up to **32 MiB**. Keep the original and check fonts, pagination, charts and embedded objects after conversion. The macOS system converter can omit tables and images. Macros, signatures and encrypted files have limited support.

The app interface is available in **English** and **한국어**. Switch languages at the top right of the start screen. Some templates and dialogs retain their original language.

## Build the document editors

For the desktop development app, also install Git, Python 3.12+, Rust 1.93.1 and the [Tauri prerequisites for your platform](https://v2.tauri.app/start/prerequisites/). From the same folder, run the following command.

```sh
npm run desktop
```

This fetches the locked Rust dependencies, installs npm packages on a fresh checkout and starts Tauri in development mode. Set `OFFICER_PYTHON` if your interpreter is outside the usual search path. The first native build takes longer than the browser preview.

[Build and test commands](docs/guide.en.md#build-the-document-editors) · [Platform checks](docs/verification.en.md) · [Linux](docs/linux-verification.md) · [Android build (Korean)](docs/android.md)

## Optional Studio and CLI

- **Studio** adds 17 creative tools for photo, video, sound, CAD and 3D work. [Build the engines](engines/studio/README.md) or [import a matching local pack](docs/guide.en.md#optional-studio-and-cli). The screenshot above shows the full installation. The browser preview and Android build contain the document editors only.
- **CLI and MCP** let you work with files without opening a window. On Apple Silicon, build the [full Mac package](docs/open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때) and select the CLI during installation. Run `folio doctor` to check it. Start with [read-only access to a dedicated folder](docs/cli.md).
- **AI editing** is optional. Review suggested changes before applying them. Requests can include document context, attachments, chat history and saved instructions. Check what you share with your [chosen provider](docs/agent-harness.md).

## Contributing

[Source map](docs/guide.en.md#where-the-code-lives) · [Contribution guide](CONTRIBUTING.md) · [Current limits and roadmap (Korean)](docs/verification-status.md) · [Report a security issue](SECURITY.md)

Folio uses [AGPL-3.0-only](LICENSE). Third-party code, fonts and engines retain their [original licenses](THIRD_PARTY_NOTICES.md). Review the [distribution notes](docs/open-source-release.md) before packaging a build.

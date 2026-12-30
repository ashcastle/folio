# Folio

**English** · [한국어](README.ko.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

<img align="right" src="src-tauri/icons/128x128.png" width="80" height="80" alt="Folio">

**Edit documents, spreadsheets, slides and PDFs in one local workspace.**

Draft a report, adjust a chart, then mark up the PDF. Folio keeps ordinary editing on your device. You can also work in Markdown with the source and preview side by side.

## Download Folio

**[Beta 0.1.0-beta.1](https://github.com/ashcastle/folio/releases/tag/v0.1.0-beta.1)** includes the document editors and all 17 Studio tools. No terminal or developer tools required.

> The beta.1 installers below use Tauri. For the [GPUI desktop build](docs/native.md) on macOS, Windows or Linux, run `npm run desktop` from this checkout. The native 3D editor requires the Studio packs.

| System | Download | Install |
| --- | --- | --- |
| macOS · Apple silicon and Intel | [**Mac DMG**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-universal.dmg) | Open the disk image and drag **Folio** to **Applications**. |
| Windows · x64 | [**Windows EXE**](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Windows-x64.exe) | Double-click the installer and follow the prompts. Stay online if setup needs [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). |
| Linux · Ubuntu 24.04 · DEB | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.deb) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.deb) | Open the package with App Center or your software installer and choose **Install**. |
| Linux · RPM | [x64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-x64.rpm) · [arm64](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-Linux-arm64.rpm) | Open with your distribution’s graphical package installer. |

Most Intel and AMD PCs use **x64**. On Linux, choose **arm64** for ARM devices. This beta has no Windows publisher signature or [Apple notarization](https://support.apple.com/en-us/102445). Your system may warn you or block installation. [Checksums](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/SHA256SUMS)

[![Folio start screen in English with the optional Studio tools installed](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[Watch a chart edit (11 seconds)](docs/assets/chart-edit.gif) · [User guide](docs/guide.en.md) · [Changelog](CHANGELOG.md)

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

## Run from source

### Try it locally

The quickest way to try the document editors is in your browser. You only need [Node.js 24 LTS](https://nodejs.org/en/download) (24.15.0 or later in the 24.x series) with npm.

1. On GitHub, choose **Code → Download ZIP** and extract the archive.
2. Open a terminal in the extracted folder containing `package.json`.
3. Run the following command.

```sh
npm start
```

The first run downloads the locked dependencies and builds the editors. Your browser opens automatically. If it stays closed, open the **Local** URL printed in the terminal. Choose **Word document** or **Markdown** to start. Save your work before pressing **Ctrl+C** in the terminal to stop the server.

The preview runs on your computer. For system printing, native file dialogs, desktop conversions and provider sign-in, use the [desktop app](#download-folio).

### Build the document editors

To build the GPUI app for macOS, Windows or Linux, also install Git, Python 3.12+, Rust 1.100.0 and the [build tools for your OS](docs/native.md). Run this command in the project folder.

```sh
npm run desktop
```

This installs npm packages on a fresh checkout and opens Folio. The first build compiles the Rust code. Subsequent launches reuse the local app until its inputs change. Set `OFFICER_PYTHON` to select a Python interpreter.

[Build and test commands](docs/guide.en.md#build-the-document-editors) · [Platform checks](docs/verification.en.md) · [Linux](docs/linux-verification.md) · [Android build (Korean)](docs/android.md)

## Optional Studio and CLI

- **Studio** is built into the downloads above. For a source build, [build the engines](engines/studio/README.md) or [import a matching pack](docs/guide.en.md#optional-studio-and-cli). The browser preview and Android build contain the document editors only.
- **CLI and MCP** are optional. On Apple silicon, use the [Mac installer with CLI and file association choices](https://github.com/ashcastle/folio/releases/download/v0.1.0-beta.1/Folio-0.1.0-beta.1-macOS-arm64.pkg) instead of the DMG. Select the CLI during installation. Start with [read-only access to a dedicated folder](docs/cli.md).
- **AI editing** is optional. Review suggested changes before applying them. Requests can include document context, attachments, chat history and saved instructions. Check what you share with your [chosen provider](docs/agent-harness.md).

## Contributing

[Source map](docs/guide.en.md#where-the-code-lives) · [Contribution guide](CONTRIBUTING.md) · [Current limits and roadmap (Korean)](docs/verification-status.md) · [Report a security issue](SECURITY.md)

Folio uses [AGPL-3.0-only](LICENSE). Third-party code, fonts and engines retain their [original licenses](THIRD_PARTY_NOTICES.md). Review the [distribution notes](docs/open-source-release.md) before packaging a build.

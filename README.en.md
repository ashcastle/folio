# Folio

<img align="right" src="src-tauri/icons/128x128.png" width="96" height="96" alt="Folio">

[한국어](README.md) · [Build and verify](docs/verification.en.md) · [Linux checks](docs/linux-verification.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

**Source beta · 0.1.0-beta.1** · [Build](#build-the-document-editors) · [Studio and CLI](#optional-studio-and-cli) · [Changelog](CHANGELOG.md)

Folio is a local desktop editor for documents, spreadsheets, presentations and PDFs. Edit a Hangul document, retouch an image in a project tab and place the result back on the page. On Apple Silicon you can also edit files from the command line or an MCP client.

Choose **English** or **한국어** at the top right of the start screen. The first launch uses Korean for a Korean system locale and English elsewhere. Folio remembers the choice on this device. You can change the language on the start screen and return to open projects. An explicit language setting inside an editor takes priority. Some dialogs, engine messages and templates still use their original language.

On a Mac, press **Cmd+W** to close a document and return to the start screen. If there are changes, choose Save, Discard or Cancel. Close the start window to hide it. Click Folio in the Dock to bring it back. Both **Cmd+Q** and a normal quit request from macOS check for unsaved work before exiting. Recent files show a short location label. Removing a file from this list keeps the original.

[![Folio in English with the optional Studio tools installed](docs/assets/folio-en.png)](docs/assets/folio-en.png)

[Edit a spreadsheet chart](docs/assets/chart-edit.gif) · [See the Korean start screen](docs/assets/studio-home.png) · [Reproduce the file compatibility checks](docs/verification.en.md#import-existing-files)

## What you can edit

| File | Workflow |
| --- | --- |
| DOCX | Text, tables, images, page layout, review and previews of supported charts with cached data |
| HWP, HWPX | Native-format editing with the [pinned RHWP engine](vendor/rhwp/README.md) |
| XLSX | Formulas, formatting, filters, row and column edits, pictures and supported charts |
| PPTX | Edit text, pictures and shapes, present slides, view speaker notes and save rehearsal timings |
| PDF | Selected text edits, highlights, drawing, images and transparent stamps |
| MD | Preview, source and split views |
| TXT, HTML, HTM | Import as a DOCX copy |
| XLS, CSV, TSV, ODS | Import as an XLSX copy |
| DOC, RTF, ODT | Import as a DOCX copy on macOS using LibreOffice or the system converter if LibreOffice is absent |
| PPT, ODP | Import as a PPTX copy on macOS with LibreOffice installed in `/Applications` |

The document editors open files up to **32 MiB**. Conversion produces a new file. The macOS system converter can omit tables and images. Keep originals and compare complex documents after saving, especially fonts, pagination, charts, unsupported objects, macros, signatures and protected files. This source beta includes no desktop or Android installer.

## Build the document editors

Install **Node.js 24.x (at least 24.15.0)**, **Python 3.12+**, **Git**, **Rust 1.93.1** and the [Tauri prerequisites for your OS](https://v2.tauri.app/start/prerequisites/). Use Python 3 as `python3` on macOS and Linux or `python` on Windows. Set `OFFICER_PYTHON` if you need a different interpreter.

Run these commands at the project root. The source check uses `git` even when building from an archive. `npm run build` builds the document editors and generates third-party notices. Run `cargo fetch` first because the notice check reads Rust dependency metadata offline.

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build
cargo build --locked --offline --manifest-path src-tauri/Cargo.toml --bin estimate-editor --features tauri/custom-protocol
npm test -- --maxWorkers=2
cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --lib
npm run test:release
npm run release:check -- --source-only
```

With the default Cargo target directory, run `./src-tauri/target/debug/estimate-editor` on Linux or `.\src-tauri\target\debug\estimate-editor.exe` in Windows PowerShell. This builds a debug executable without an installer.

For the desktop development app run `npm run tauri -- dev`. For the web preview run `npm run dev`. Both commands build the document assets first. File dialogs, native conversions, provider login and system printing depend on the host. macOS on Apple Silicon is the primary development environment. The Linux ARM64 build has a desktop smoke test under Xvfb. We cross-compiled the Windows x64 app and ran the library tests in Wine. The Windows desktop UI still needs testing on Windows. See the [verification record](docs/verification.en.md) for tests and limits.

Run `npm run bench:rust` to measure document I/O, format checks and local response handling in release mode. The default run measures each case 54 times across six processes. Use `npm run -s bench:rust -- --case open --json` to collect a single case. The timings exclude rendering and network latency.

## Optional Studio and CLI

The default checkout works without the 17 large creative engines. Build all 17 from [pinned sources and Folio adapters](engines/studio/README.md), or use the commands below to import a matching local ZIP. The importer checks the manifest, licenses and pack digests and leaves conflicting files untouched. No download happens when opening an editor.

```sh
npm run studio:install -- /path/to/Folio-Studio-0.1.0-beta.1.zip
npm run studio:verify
```

**Windows and Linux desktop** — After adding the engines, close the running app and rebuild both the frontend and the executable. The desktop build includes Studio commands only when all 17 packs are present. Launch the rebuilt [debug executable](#build-the-document-editors).

```sh
npm run build
cargo build --locked --offline --manifest-path src-tauri/Cargo.toml --bin estimate-editor --features tauri/custom-protocol
```

- **macOS** — Run `npm run build:mac` for a local app. To include the [CLI and MCP tools](docs/cli.md) on Apple Silicon, follow the [Mac packaging steps](docs/open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때) with the same engine set.
- **Development** — Stop and restart `npm run tauri -- dev` for the desktop app or `npm run dev` for the browser preview.
- **Static website** — Run `npm run build:web` to include the Studio engines in `dist`.

After a CLI upgrade, check `type -a folio` in your shell and run `folio doctor`. An MCP client using an older absolute path can still point to a different CLI. See the [capability notes](docs/creative-coverage.md) for tested workflows and limitations. Android uses the document editors only. Its [build instructions](docs/android.md) are separate.

## Working in Folio

In the PPTX editor, press **F5** to start at the beginning or **Shift+F5** to start at the current slide. On a Mac, **Cmd+Shift+Return** and **Cmd+Return** do the same. **Option+Return** opens presenter view. If you’re editing text, click a blank area of the slide before using a Return shortcut. Press **Esc** to return to the editor.

In **3D modeling**, use **View → Front view** to inspect a profile or **Isometric view** to see three faces. Standard views use parallel projection and keep the original dimensions.

In Studio, the File, View and Window menus are inside the Folio window. Open projects appear beside them. On a Mac, press **Cmd+T** to open a tab and **Cmd+W** to close it. On Windows and Linux, use **Ctrl+T** and **Ctrl+W**. Switch tabs with **Ctrl+Tab** or **Ctrl+Shift+Tab**, or choose a project by name from the Window menu.

To retouch a design or drawing, choose **Export**, select **PNG**, then choose **Photo editor** under **Send to another tool**. Folio opens a copy in a new tab. Resizing it leaves the shapes and dimensions in your original project intact. Save each tab separately.

To switch between a document and a project, click the document name beside the project tabs, then click a project name on the document toolbar. If the toolbar is full, project names appear beside the window title. Each project keeps its undo history. **File → Return with tabs open** and **Resume projects** also work in a narrow window. **Close all project tabs** reviews unsaved work. Save important projects before quitting. Keeping tabs open lasts only for the current session.

In a PDF, choose **Stamp → Stamp image** and preview the extracted ink. Choose **Use without saving**, then click an empty spot on the page to place the stamp. This keeps the image out of your reusable stamp library. The document, its recovery copy and the saved PDF can still contain the stamp.

## Where the code lives

| Area | Entry points |
| --- | --- |
| Start screen, file handling, editor lifecycle | [bootstrap](src/bootstrap.ts), [main editor](src/main.ts), [recent files](src/recent-documents.ts) |
| Document formats | [DOCX](src/docx.ts), [Hangul](src/hwp-editor.ts), [spreadsheets](spreadsheet/src), [presentations](src/pptx-editor.ts), [PDF](src/pdf-editor.ts), [Markdown](src/markdown-editor.ts) |
| Native shell and OS integration | [Rust and Tauri](src-tauri/src) |
| Studio project tabs and commands | [workspace](src/studio), [adapters and rebuild steps](engines/studio/README.md), [pack manifest](vendor/studio.json) |
| Tests and release checks | [Verification guide](docs/verification.en.md), [scripts](scripts), [CI](.github/workflows/ci.yml) |

The optional Studio build integrates 17 pinned ArtCraft engines. Folio loads their WebAssembly modules in sandboxed frames inside the app. Sending an image to the photo editor opens a new Folio tab and passes the pixels in memory. The original project stays open with its undo history. Folio supplies the host, project lifecycle, cross-editor transfers, localized controls and engine patches. See [the engine inventory and attribution](public/studio/NOTICE.txt) and [feature limits](docs/creative-coverage.md) before choosing a workflow. Individual projects can use capabilities outside the scope of the current host.

The desktop editor uses Rust and Tauri with the system web view (WKWebView on macOS, WebKitGTK on Linux and WebView2 on Windows). The separate [Rust and GPUI prototype](docs/native.md) exercises native tab switching, text and cell editing, and a limited set of save paths. It has its own bundle identifier.

## Privacy and licensing

On macOS you can choose among named AI connections, use browser sign-in for OpenRouter, connect to Codex or a local server, and opt in to Keychain storage. [Saved instructions](docs/agent-harness.md) apply to one file, a format, or all documents. Check the next request, pin instructions or pause them in the current document.

Ordinary editing is local. Recovery copies, conversations and saved instructions can persist on the device. Optional AI actions can send your request, document context, attachments, conversations and saved instructions to the chosen provider. Limit CLI and MCP access to a dedicated directory. Never commit personal documents, tokens, stamps or signing material.

Folio code is available under [AGPL-3.0-only](LICENSE). [Third-party components](THIRD_PARTY_NOTICES.md) retain their original terms. Distributors must preserve notices and provide corresponding source as applicable. Consult the [release notes and remaining native distribution questions](docs/open-source-release.md) before packaging builds. Compatibility names identify file formats and tools. They do not imply endorsement.

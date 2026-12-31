# Using Folio

[English README](../README.md) · [한국어 사용법](guide.ko.md)

## Start with the current desktop app

Run `npm start` on macOS, Windows or Linux for the [GPUI desktop](native.md). Choose **English** in the upper right of the home screen. Folio remembers your choice and keeps your open tabs. Some tool panels, canvas instructions and engine messages still appear in Korean. The beta.1 installers on the download page use the earlier interface described below.

1. Choose a document under **New**. Click the home icon to choose another editor while keeping the tab open. **+** opens a Markdown tab.
2. Select **창작 도구 → 3D 설계** (Creative tools → 3D design). Select **직육면체** (Box), enter the length, width and height, then click **미리보기** (Preview) and **적용** (Apply).
3. Drag to orbit, right-drag to pan and scroll to zoom. **Fit all** frames the model. Open **Model** for more tools such as pipes and coils.
4. Choose **저장** (Save) to save the history in a `.solidcraft` project. Choose **내보내기** (Export) to create a copy for another program. Click the tabs along the top to switch between the document and your design.

On the home screen, choose **Find tools** to search by name or extension such as `.docx`. Folio remembers whether you chose **Large icons**, **Small icons** or **List**. In a wide window, click **Tasks** to hide or show recent files.

Click **Menu** at the top left or press **F10**. Use **← →** to switch categories in the left column and **↑ ↓** to select a command on the right. Press **Enter** to run it or **Esc** to close the menu.

Open, Save and Undo sit beside the tabs. Below 900 px, **Menu** and **AI writing** also appear as icons. Hover for names. If the second row fills up, scroll horizontally or click the left and right arrows at its right edge.

Open **Find commands** with **⌘K** on Mac or **Ctrl+K** on Windows and Linux. Star a button to pin it to **Favorites**. **Recent** shows up to 12 commands for this editor. Choose **Record steps**, use the editing buttons, then **Finish** and name the sequence. Open **Sequences** to run it. Press **Esc** to stop after the current step. File dialogs, field values, clipboard and recording devices are excluded.

Open **AI writing** to review the destination, model, instructions and source text before sending. You can use an existing Codex CLI sign-in, Ollama, LM Studio or a supported API with a session key. Closing the panel clears the connection settings. A local server may forward requests to other services. Only send text you want the selected service to receive.

[Build instructions](#building-and-testing) · [Mac command line](cli.md)

<details>
<summary>Earlier interface · beta.1 and compatibility builds</summary>

The instructions below describe the earlier interface. Browser sign-in and Keychain storage for AI providers are unavailable in the GPUI writing panel.

## Language and windows

Choose **English** or **한국어** at the top right of the start screen. The first launch uses Korean for a Korean system locale and English elsewhere. Folio remembers the choice on this device. You can change the language on the start screen and return to open projects. An explicit language setting inside an editor takes priority. Some dialogs, engine messages and templates still use their original language.

On a Mac, press **Cmd+W** to close a document and return to the start screen. If there are changes, choose Save, Discard or Cancel. Close the start window to hide it. Click Folio in the Dock to bring it back. Both **Cmd+Q** and a normal quit request from macOS check for unsaved work before exiting. Recent files show a short location label. Removing a file from this list keeps the original.

## Working in Folio

In the PPTX editor, press **F5** to start at the beginning or **Shift+F5** to start at the current slide. On a Mac, **Cmd+Shift+Return** and **Cmd+Return** do the same. **Option+Return** opens presenter view. If you’re editing text, click a blank area of the slide before using a Return shortcut. Press **Esc** to return to the editor.

In **3D modeling**, use **View → Front view** to inspect a profile or **Isometric view** to see three faces. Standard views use parallel projection and keep the original dimensions.

In Studio, the File, View and Window menus are inside the Folio window. Open projects appear beside them. On a Mac, press **Cmd+T** to open a tab and **Cmd+W** to close it. On Windows and Linux, use **Ctrl+T** and **Ctrl+W**. Switch tabs with **Ctrl+Tab** or **Ctrl+Shift+Tab**, or choose a project by name from the Window menu.

To retouch a design or drawing, choose **Export**, select **PNG**, then choose **Photo editor** under **Send to another tool**. Folio opens a copy in a new tab. Resizing it leaves the shapes and dimensions in your original project intact. Save each tab separately.

To switch between a document and a project, click the document name beside the project tabs, then click a project name on the document toolbar. If the toolbar is full, project names appear beside the window title. Each project keeps its undo history. **File → Return with tabs open** and **Resume projects** also work in a narrow window. **Close all project tabs** reviews unsaved work. Save important projects before quitting. Keeping tabs open lasts only for the current session.

In a PDF, choose **Stamp → Stamp image** and preview the extracted ink. Choose **Use without saving**, then click an empty spot on the page to place the stamp. This keeps the image out of your reusable stamp library. The document, its recovery copy and the saved PDF can still contain the stamp.

## AI and local files

On macOS you can choose among named AI connections, use browser sign-in for OpenRouter, connect to Codex or a local server, and opt in to Keychain storage. [Saved instructions](agent-harness.md) apply to one file, a format, or all documents. Check the next request, pin instructions or pause them in the current document.

Ordinary editing is local. Recovery copies, conversations and saved instructions can persist on the device. Optional AI actions can send your request, document context, attachments, conversations and saved instructions to the chosen provider. Limit CLI and MCP access to a dedicated directory. Never commit personal documents, tokens, stamps or signing material.

</details>

## Building and testing

### Build the document editors

Install **Node.js 24.x (at least 24.15.0)**, **Python 3.12+**, **Git**, **Rust 1.100.0** and the [GPUI build tools for your OS](native.md). Use Python 3 as `python3` on macOS and Linux or `python` on Windows. Set `OFFICER_PYTHON` if you need a different interpreter.

Run these commands at the project root. The source check uses `git` even when building from an archive. `npm run build:frontend` builds the document editors and generates third-party notices. Run `cargo fetch` first because the notice check reads Rust dependency metadata offline.

```sh
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:frontend
npm run build:desktop
npm test -- --maxWorkers=2
cargo test --locked --manifest-path native/Cargo.toml
npm run test:release
npm run release:check -- --source-only
```

Run `npm start`, `npm run dev` or `npm run desktop` for the GPUI app. Run `npm run web` for the local browser preview. Bundles are written to `native/target/release/bundle` by default. Use `npm run web:dev` for the Vite server. See the [desktop guide](native.md) for the platform requirements and test commands. The [earlier verification record](verification.en.md) covers the beta release.

Run `npm run bench:rust` to measure document I/O, format checks and local response handling in release mode. The default run measures each case 54 times across six processes. Use `npm run -s bench:rust -- --case open --json` to collect a single case. The timings exclude rendering and network latency.

### Optional Studio and CLI

The GPUI app builds its editors from pinned native sources. Only the web and compatibility targets use the 17 Studio packs. To prepare those targets, [build the packs from source](../engines/studio/README.md) or import the matching ZIP.

```sh
npm run studio:install -- /path/to/Folio-Studio-0.1.0-beta.1.zip
npm run studio:verify
```

Run `npm run desktop` to launch the native workspace on Windows, Linux or macOS. A fresh desktop checkout needs no Studio ZIP.

- **macOS** — Run `npm run build:mac` for a local app. To include the [CLI and MCP tools](cli.md) on Apple Silicon, follow the [Mac packaging steps](open-source-release.md#mac에서-전체-앱과-cli를-로컬로-빌드할-때) with the same engine set.
- **Development** — Stop and restart `npm run desktop` for the desktop app or `npm run web:dev` for the browser preview.
- **Static website** — Run `npm run build:web` to include the Studio engines in `dist`.

After a CLI upgrade, check `type -a folio` in your shell and run `folio doctor`. An MCP client using an older absolute path can still point to a different CLI. See the [capability notes](creative-coverage.md) for tested workflows and limitations. Android uses the document editors only. Its [build instructions](android.md) are separate.

## Where the code lives

| Area | Entry points |
| --- | --- |
| Desktop tabs, file handling and recovery | [GPUI workspace](../native/src/portable.rs), [documents](../native/src/document.rs), [recovery](../native/src/recovery.rs) |
| Desktop editors and modeling | [GPUI controls](../native/src/portable/studio.rs), [editor engines](../native/src/studio), [3D worker](../engines/studio/native-solid/README.md) |
| Web start screen, file handling and editor lifecycle | [bootstrap](../src/bootstrap.ts), [main editor](../src/main.ts), [recent files](../src/recent-documents.ts) |
| Web document formats | [DOCX](../src/docx.ts), [Hangul](../src/hwp-editor.ts), [spreadsheets](../spreadsheet/src), [presentations](../src/pptx-editor.ts), [PDF](../src/pdf-editor.ts), [Markdown](../src/markdown-editor.ts) |
| Native shell and OS integration | [Rust and GPUI](../native/src) |
| Web Studio project tabs and commands | [workspace](../src/studio), [adapters and rebuild steps](../engines/studio/README.md), [pack manifest](../vendor/studio.json) |
| Tests and release checks | [Verification guide](verification.en.md), [scripts](../scripts), [CI](../.github/workflows/ci.yml) |

The optional web Studio build integrates 17 pinned ArtCraft engines. The Studio panels load their WebAssembly modules in sandboxed frames. Sending an image to the photo editor opens a new Folio tab and passes the pixels in memory. The original project stays open with its undo history. Folio supplies the host, project lifecycle, cross-editor transfers, localized controls and engine patches. See [the engine inventory and attribution](../public/studio/NOTICE.txt) and [feature limits](creative-coverage.md) before choosing a workflow. Individual projects can use capabilities outside the scope of the current host.

[GPUI](native.md) owns the desktop window, tabs, input, menus and editing controls on all three systems. The 3D tab draws the model inside that same window. Its private Rust process computes geometry and has no window. The earlier desktop AI provider sign-in is unavailable in GPUI.

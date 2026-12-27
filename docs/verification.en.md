# Checking a Folio build

[English README](../README.en.md) · [Linux regression and desktop checks](linux-verification.md) · [한국어 검증 기록](verification.md) · [Source review and packaging](open-source-release.md)

## What the December 26 local review covers

These results use synthetic files and two pinned HWPX examples from RHWP. The macOS editor tests run the built UI in WKWebView and dispatch native input with a Swift harness. `--native` sends AppKit input to an offscreen WebKit window. The `--upstream` scenario exercises a reference drawing within a Folio tab. The harness serves local assets on loopback, captures the editor surface and intercepts downloads into a test directory. It uses a separate web data store. It does not send documents to an AI provider.

| Environment | Evidence | Remaining work |
| --- | --- | --- |
| Apple Silicon, macOS 27.0.1 | WebKit window and input tests. Reopened documents, checked embedded images and exercised returning from project tabs. | More real-world documents, Intel Mac and distribution signing. |
| Debian Bookworm, Linux ARM64 | Built and ran the desktop app under Xvfb. Checked first paint, cell entry, a Word save and reopen through the English file picker, and a CAD line through undo, redo and canceling the close prompt. The Rust library suite passed 115 tests and skipped 4. | Native Wayland, graphics drivers on physical machines, printing and distribution packages. |
| Windows x64 | Cross-compiled the x64 GNU desktop executable. Ran its Rust library tests under Wine 11 on macOS (108 passed, 4 ignored). | Run on Windows with WebView2, build with MSVC and check installer, file associations and printing. |
| Android 16 ARM64 emulator | Opened seven formats from Files in English and Korean sessions and returned to Files with Back. The input hashes matched after both runs. Reopened seven edited cells in a clean install of the release APK. Debug builds exercised touch selection, simulated IME composition and saving copies from read-only providers. [Detailed checks in Korean](android.md) | Physical devices, vendor keyboards and an upgrade signed with the distribution key. The system picker could leave an empty file if canceled during creation. |

On the Debian VM with software graphics, a cold 3D editor was still loading at 45 seconds and visible at the 60-second check. These are observations under concurrent build load. The desktop app lets a slow start finish while offering a retry after one minute in the foreground.

On macOS we typed into a new Word document and requested a normal quit via `NSRunningApplication.terminate()`. The previous build exited without asking about the unsaved text. On the new build Cancel left the text intact. Choosing Discard on the second request quit the application. Force Quit and power loss are outside this test.

The desktop shell uses Rust, Tauri and a platform WebView. The separate [GPUI experiment](native.md) has a smaller feature set. The Studio engines are optional and have their own [build instructions](../engines/studio/README.md). Check the [source layout](../README.en.md#where-the-code-lives) and the [third-party notices](../THIRD_PARTY_NOTICES.md) when auditing a build.

## Build and test the document core

Use the [versions and prerequisites in the README](../README.en.md#build-the-document-editors) in a fresh checkout. After installing dependencies and running the build, run the native library tests separately.

```sh
npm test -- --maxWorkers=2
cargo build --locked --offline --manifest-path src-tauri/Cargo.toml --bin estimate-editor --features tauri/custom-protocol
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
npm run test:release
npm run release:check -- --source-only
```

Keep the local source scan and the archive check separate. The archive check also reads the file list and compares bytes and modes against the review tree. See [the packaging checklist](open-source-release.md). No release upload is part of these commands.

The [CI workflow](../.github/workflows/ci.yml) is configured to link each desktop binary with the built frontend and run the Rust library tests on all three systems. The local checks above do not establish a hosted CI result.

### Keeping temporary builds small

A full Studio rebuild can use tens of gigabytes. [The engine build instructions](../engines/studio/README.md) put source checkouts, local targets and bindings under a dedicated temporary folder. After building and checking the notices and packs, keep any comparison outputs you need and remove only that temporary folder. A manually selected `CARGO_TARGET_DIR` may be shared. The capture commands below print the paths of their own result folders.

## Reproduce a round trip on macOS

Build the optional Studio set and run `npm run build:web` first. Use a Mac with Swift and WebKit. Run the following in a terminal at the repository root. Work in a fresh directory created by `mktemp` to keep test output separate from your own documents.

```sh
set -e
out="$(mktemp -d)" || exit 1
export STUDIO_SNAPSHOTS="$out"
export STUDIO_ARTIFACTS="$out/artifacts"
mkdir -p "$STUDIO_ARTIFACTS"
for kind in docx hwpx pptx
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs \
    --office --native --search --transfer --placed-reopen
done
python3 scripts/check_office_roundtrip.py "$STUDIO_ARTIFACTS"
printf 'Check test output in %s\n' "$out"
```

1. The harness composes **한글 닭값 꽃잎 읽기**, saves, reopens, finds **닭값** and replaces it with **닭값 수정**.
2. It sends a working copy to Studio, exports the copy and returns to the document. The HWPX working copy transfers text to DOCX. The original stays in HWPX.
3. It inserts a generated picture, saves the document in its own format and reopens it. The test checks edited text and samples the navy and gold regions of the rendered picture. Inspect each `-illustrated.png` for placement and legibility.
4. The Python check reads 12 ZIP packages independently of the app. It checks archive integrity, XML parsing, updated text, image relationships, HWPX manifest entries and the SHA-256 of the embedded PNG across the three final files.

The DOCX and PPTX fixtures were also rendered with LibreOffice on macOS and Linux. The renderers needed a Korean font. The isolated macOS test used Folio Sans, and the Linux test had Noto CJK. A PDF can contain extractable text while displaying blank glyphs. Inspect the pages as well as the text. The HWPX result was checked with Folio's bundled RHWP and by reading the archive. This review did not include Microsoft Office or Hancom Office. More demanding cases include fonts, tracked changes, equations, pagination, cross-sheet references and embedded objects.

## Import existing files

We also opened four existing files, changed one phrase in each through Find and Replace, saved them, and reopened them. The DOCX and PPTX fixtures were created with python-docx and python-pptx. The latter now contains Folio's icon. Their package metadata alone cannot establish which application authored them. The HWPX examples come from the [RHWP sample directory at the tested revision](https://github.com/edwardkim/rhwp/tree/d531bd3723897b2af82651c234dfa8f78dc98f2e/samples).

| Input | What the independent package comparison checks |
| --- | --- |
| DOCX with two sections | One title edit, matching paragraph and table layout, images, header and footer. The proofing cache can be marked dirty. |
| Three-slide PPTX | One title edit. Chart, embedded workbook, picture, notes and the remaining slides stay byte-identical. |
| HWPX with a table | A label changes. All 18 cells retain addresses, spans and sizes. |
| HWPX with pictures | A label changes. Four cells and both image files, references, sizes and positions survive. |

Use the macOS setup above and a local checkout of RHWP at the linked revision. Set `RHWP_SAMPLES` to its `samples` directory. Neither external HWPX file is shipped here. The test verifies the input hashes. The harness uses temporary storage, independently of Folio's recent-file list.

```sh
export STUDIO_ARTIFACTS="$out/references"
mkdir -p "$STUDIO_ARTIFACTS"
for kind in docx pptx
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --reference
done
for sample in '표-텍스트.hwpx' 'ta-pic-cell-center-pos-bottom.hwpx'
do
  FOLIO_HWPX_FIXTURE="$RHWP_SAMPLES/$sample" STUDIO_TOOLS=hwpx \
    node scripts/test-studio-webkit.mjs --office --native --reference
done
python3 scripts/check_reference_roundtrip.py "$STUDIO_ARTIFACTS" "$RHWP_SAMPLES"
```

LibreOffice rendered the two DOCX pages and three slides on macOS and Linux. Within each environment, raster comparisons at 144 dpi showed changes only in the edited titles. This comparison covers those samples with those fonts. It does not establish rendering parity across Office versions. Folio uses the original Word layout for text-only edits when the document structure, page settings and exact mapping of all text runs remain verifiable. Other edits use the full serializer.

### Two more editing cases

* **Mixed text runs.** LibreOffice exported the reference DOCX and PPTX again. In its DOCX, a paragraph can span separate Korean, Latin and whitespace runs. Before the fix, changing a single title could rewrite unrelated paragraphs and tables. After editing the exported files in Folio, only `word/document.xml` changed in the DOCX. Only one slide and the serialization of the content type list changed in the PPTX. The embedded chart was unchanged.
* **Sales report.** A synthetic Folio CLI report contains a table, a chart, an embedded workbook and a follow-up task. Find and Replace changed **결산** to **마감** in one DOCX title and four PPTX slide titles. The chart parts, relationships and embedded workbooks matched byte for byte. Word previews are drawn from the chart's cached values. They never fetch a linked workbook or recalculate the data. The screen and print tests in [document-view.test.ts](../src/document-view.test.ts) also check that bookmarks stay hidden and that chart labels are rendered as text.

In both cases we compared the before and after PDFs rendered by LibreOffice 26.8.4 for macOS at 144 dpi. The ten pages and slides matched outside the changed titles.

The DOCX sales report includes an editable chart with a workbook. The chart was visible in Folio, LibreOffice and the CLI PDF. The macOS Quick Look thumbnail omitted it. A thumbnail alone cannot establish what an Office host will show.

To reproduce the sales report comparison on macOS with the matching [Folio CLI](cli.md), set `FOLIO_BIN` to the path of the executable. The test creates synthetic inputs through `officer_brief` in its own temporary directory. It also checks the visible chart in the reopened Word document.

```sh
export STUDIO_ARTIFACTS="$out/reports"
mkdir -p "$STUDIO_ARTIFACTS"
for kind in docx pptx
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs \
    --office --native --cli-report --binary "$FOLIO_BIN"
done
python3 scripts/check_reference_roundtrip.py --cli-report "$STUDIO_ARTIFACTS"
```

## Check generated Office packages independently

For a separate schema check, install the .NET 10 SDK. The [read-only validator](../scripts/ValidateOpenXml.cs) uses [Open XML SDK 3.5.1](https://www.nuget.org/packages/DocumentFormat.OpenXml/3.5.1). Its first run restores the package from NuGet. The commands below assume the two sets of files above. Use synthetic data, since diagnostics can include XML values.

```sh
for kind in hwp md xlsx
do
  STUDIO_ARTIFACTS="$out/artifacts" STUDIO_TOOLS="$kind" \
    node scripts/test-studio-webkit.mjs --office --native --search --transfer --formula
done
dotnet run --file scripts/ValidateOpenXml.cs -- \
  "$out"/artifacts/*.docx "$out"/artifacts/*.pptx "$out"/artifacts/*.xlsx \
  "$out"/references/*.docx tests/fixtures/*.docx
dotnet run --file scripts/ValidateOpenXml.cs -- --compare \
  tests/fixtures/presentation-independent-reference.pptx \
  "$out/references/officepptx-referencepptx.pptx"
```

The strict check found no errors in these 17 files, including DOCX copies of a legacy HWP document and a Markdown note. The XLSX writer now orders generated font properties in both the style sheet and rich text. The separate slide fixture contains six references to negative chart axis identifiers from the original generator. Its chart part stays byte-identical across the title edit. Both versions have the same six findings. `--compare` reports the original findings and fails on any additional occurrence or a truncated result. Run the validator without `--compare` to require a clean file.

We checked the two additional cases separately. Both sales report files and the LibreOffice slide deck were clean. LibreOffice's DOCX had a `w:pStyle` ordering diagnostic before and after editing. The comparison detected no new findings.

The SDK checks package rules for the Microsoft 365 target. It does not render pages, run desktop Office or check HWPX. Use the separate layout and archive tests for those cases.

## Reproduce photo editing checks

Build the optional engines and frontend first. On macOS, `--native` sends mouse and keyboard events to a nonpersistent WKWebView. These checks stay inside Folio. The test harness also uses the command interface to set up synthetic images and inspect layers. Running a native UI test from an upstream repository can start a separate test executable with its own windows or permission checks. An isolated VM lets you run those tests independently.

```sh
out="$(mktemp -d)" || exit 1
printf 'Check photo output in %s\n' "$out"
for locale in en ko; do
  folder="$out/$locale"
  mkdir -p "$folder"
  flag=""
  if [ "$locale" = en ]; then flag="--english"; fi
  export STUDIO_SNAPSHOTS="$folder" STUDIO_COVERAGE="$folder"
  STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --photo-actions --photo-korean $flag || exit 1
  STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --photo-actions --cutout $flag || exit 1
done
```

The first run checks layer names, quick mask, dragging a layer onto the new layer button with and without Option, undo, tool columns and text edits. Hovering over Folio Sans previews the selected text in that face. Leaving the font picker without selecting a font restores the sampled area. The second run removes the background from a 200 × 160 image, cancels one fill, applies another, and checks the exported PNG before and after undo. The corner must read RGBA (51, 102, 204, 255), then become transparent while the center pixel stays unchanged.

### Check Korean text, fonts and background tabs

The `--photo-korean` check above composes `한글 값`, reopens the `.pcraft` file, edits the text and undoes the edit. It compares the layer name, text and exported PNG bytes after reopening and after undo. WebKit receives marked text directly. Test a real keyboard and input method separately.

For the following checks, define this function in the project root on macOS. Each call prints a fresh output directory. Run one case at a time. Append `--english` to repeat it with English controls. The sample text stays Korean.

```sh
folio_verify_studio_editor() (
  tool="$1"
  shift
  out="$(mktemp -d)" || exit 1
  printf '%s\n' "$out"
  STUDIO_TOOLS="$tool" STUDIO_SNAPSHOTS="$out" STUDIO_COVERAGE="$out" \
    STUDIO_ARTIFACTS="$out" node scripts/test-studio-webkit.mjs --flows --native "$@"
)
```

| Command | What to check |
|---|---|
| `folio_verify_studio_editor photo --preferences` | At the default window size, ⌘K opens settings. The check visits several pages and returns to General. Substitute `design` to scroll the language list and press Esc twice to dismiss the list and then settings. Inspect the captions in the captures. |
| `folio_verify_studio_editor pdf --font-sample` | In PDF review, type `한글 값` on a blank page, save, reopen and save again. On both files PDF.js extracts the text, renders with system fonts disabled and compares the three glyphs against a reference face. |
| `folio_verify_studio_editor pdf --font-sample --pdf-note` | Check a free text annotation’s contents separately from its visible appearance. Previously the note contained the right text but rendered as `?? ?`. |
| `folio_verify_studio_editor design --font-sample` | Compare a new layout with the same layout after explicitly enabling fallback. PDF.js reads `한글 값` and renders both PDFs for a separate glyph comparison. |
| `folio_verify_studio_editor light --font-sample` | Compare watermark pixels with the reference font and check the effect of changing the letter order. Substitute `fig` to test text in a design frame. |
| `folio_verify_studio_editor texture --font-sample` | Compare the stamp glyphs with the reference font and the PNG resources before and after reopening. |
| `folio_verify_studio_editor ani --font-sample` | Swap the first and last syllables of `한글 값` and compare the glyphs in both PNG exports. Use `film` or `effect` to check the deselected editor previews. The latter checks do not encode video files. |
| `folio_verify_studio_editor solid --font-sample` | Add static text to a sketch without an explicit font file, then reopen the saved `.sc` file and compare the text, curves, points and links. |
| `folio_verify_studio_editor material --material-preview` | Change the camera while a render is running and return to the same view. Compare it with the completed reference and check that hovering over it does not reveal a newer image. |
| `folio_verify_studio_editor texture --paint-bake` | Check that closing the tab is blocked during baking. Reopen the `.tcraft` project and compare the bytes of all 14 maps. Add `--paint-cancel` in a separate run to test Esc. |
| `folio_verify_studio_editor design --sibling-tabs --sibling-decisions --sibling-delivery` | Cancel closing an edited background tab, then check the output and discard. Expect a two-page layout. Substitute `photo` for a 160 × 90 PNG. Leave `--sibling-retry` for the separate interruption check. |
| `folio_verify_studio_editor solid --sibling-tabs --sibling-delivery` | Check that only the tab with the 63 × 41 × 9 box closes on save. Discard is tested on a fresh edited tab. |

The runner captures downloads in memory and only writes exports under 12,000,000 bytes to the output folder. Check the system save dialog separately.

## Material preview responsiveness

On one 1200 × 760 WebKit run we created a size-64 material and used eight samples per pixel for camera changes. A 24 ms timer measured the longest pause during creation at 9.48 s before the change and 0.82 s afterwards. The first camera turn went from 5.15 s to 0.18 s. Timing varies with hardware and load.

The editor displays a small preview while it computes the requested resolution in batches. A full image took about 10 seconds in this run. We refreshed the previous renderer until the same camera poses were visible, then compared three 164 × 149 pixel regions. All pixels matched. Hovering after rendering no longer revealed a different frame.

## Check the text drawn after a language change

Use a Mac and a full build. Start each editor with a blank file in both languages. During each run, go home, change the language, resume the same tab and then switch back. The harness checks the editor state and captures the canvas before pointer movement, after moving and after resizing the window.

```sh
(
  set -e
  out="$(mktemp -d)" || exit 1
  echo "$out"
  for id in word deck grid fig film; do
    mkdir "$out/$id-ko" "$out/$id-en"
    export STUDIO_TOOLS="$id"
    STUDIO_SNAPSHOTS="$out/$id-ko" node scripts/test-studio-webkit.mjs --flows --native --languages --language-paint
    STUDIO_SNAPSHOTS="$out/$id-en" node scripts/test-studio-webkit.mjs --flows --native --languages --language-paint --english
    node scripts/check-studio-language.mjs "$id" "$out/$id-ko" "$out/$id-en"
  done
)
```

Inspect the fresh Korean and English reference images first. The checker compares the brightness pattern of each fixed label with both references. It fails if they look too similar or the expected language is uncertain. A previous build reported the correct language while showing stale labels, and an intermediate build still showed Word at the wrong scale after a resize. The updated build matched all 110 frames across five editors. This covers 17 fixed regions on the default blank fixtures at 1200 × 760. It does not score translation quality, user content or other layouts.

## Reproduce layout and navigation checks

For a document-only checkout, build once without the optional packs. On macOS the following checks exercise the launcher and file menu, including language changes. They fail if an unavailable project command shows up.

```sh
for kind in docx xlsx pptx
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs \
    --office --native --english --english-details --documents-only || exit 1
done
```

These spreadsheet checks also work without the optional editors. The last two scroll near row 1,000,000 and compare the selection border to the cell grid. The `float` variant exercises single-precision drawing. Emulated scale changes do not establish what happens when moving a window between physical monitors.

```sh
node scripts/test-spreadsheet-engine-webkit.mjs
OFFICER_SHEET_SUITE=1 node scripts/test-spreadsheet-engine-webkit.mjs
OFFICER_DRAWING_CHECK=1 node scripts/test-spreadsheet-engine-webkit.mjs
OFFICER_DISTANT_ROW_CHECK=1 node scripts/test-spreadsheet-engine-webkit.mjs
OFFICER_DISTANT_ROW_CHECK=float node scripts/test-spreadsheet-engine-webkit.mjs
```

For project tabs and language switching across editors, install or rebuild the optional packs and run `npm run build` again.

```sh
STUDIO_TOOLS=xlsx node scripts/test-studio-webkit.mjs --office --native --first-frame --staged-grid
for kind in docx hwpx hwp xlsx pptx pdf md
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --handoff --english
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --english --english-details
done
STUDIO_TOOLS=docx node scripts/test-studio-webkit.mjs --office --native --english --compact --handoff
STUDIO_TOOLS=docx node scripts/test-studio-webkit.mjs --office --native --handoff --mixed-close
for kind in docx md
do
  STUDIO_TOOLS="$kind" node scripts/test-studio-webkit.mjs --office --native --transition-guard --english || exit 1
done
for group in "grid word deck pdf" "photo vector fig design light" "solid cad material texture" "film sound ani effect"
do
  STUDIO_TOOLS="$group" node scripts/test-studio-webkit.mjs --flows --native --languages --english || exit 1
done
STUDIO_TOOLS=solid node scripts/test-studio-webkit.mjs --flows --native --upstream
STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native --batch --english
STUDIO_TOOLS=photo node scripts/test-studio-webkit.mjs --flows --native \
  --sibling-tabs --sibling-decisions --sibling-delivery --sibling-retry
for tool in fig light cad; do
  STUDIO_TOOLS="$tool" node scripts/test-studio-webkit.mjs --flows --native --internal-transfer
done
```

The internal transfer check sends a PNG from interface design, RAW development or CAD to a photo tab. The development editor uses a synthetic PNG for this test. During this check, the WebKit harness blocks and reports attempts to open a new window or navigate outside the test origin. It samples the canvas across multiple frames, compares every RGBA value, resizes the copy to half the dimensions and compares the original again. These are flattened PNG copies. Layers and editable geometry stay in the source tab.

The retry test interrupts one download from the second photo, switches to the first photo and asks to save. Pressing Escape keeps the previous copy. The File menu must name the second photo. The test retries that download and checks for its edited size of 160 × 90 pixels. The picker returning no path is covered separately in `src/studio/workspace.test.ts`.

The mixed-tab check creates a dimensioned CAD drawing, a 3D box and a brush stroke on a photo. It returns from Word to the photo and closes the inactive CAD tab, first canceling and then confirming. It checks the active filename and the 3D project’s unsaved indicator. Finally it saves the photo as a layered project, reopens that file in a separate tab and compares all four color channels of every pixel.

The language check opens the editors in groups, changes English to Korean and back, and reads the locale directly from each running engine. It checks that the original frames survive and that the project names, revision identifiers and dirty flags exposed by each adapter stay the same. In the animation editor it also reads the saved scene and layer names. The batch photo test opens the output ZIP and checks the dimensions of 36 files from 12 images while isolating one deliberately corrupt input.

The handoff check returns to the same drawing from each document editor. It checks the label and bounds of the project shortcut and the height of the menu row. The Word test checks that the CAD, modeling and photo tabs are each visible and clickable at 780 px, then switches back to each project and checks that it retains its original editor. The HWP and HWPX checks read the default paragraph style and font selector in the selected language.

The transition test types into Word and Markdown, holds the next spreadsheet request, and clicks and types during loading. It simulates a failed load and checks that the original text survives, that editing resumes and that cancelling the next close preserves the document. A second attempt must show the grid without resizing the window.

The spreadsheet test delays showing the host and samples the grid before any window resize. The document test keeps CAD, 3D and photo projects open while returning to a modified document, cancelling close, discarding changes and returning from the start screen. It makes a brush stroke, cancels closing all tabs, saves a PNG and verifies the painted pixels after undo and redo. It tests the toolbar and keyboard shortcuts when focus returns to the canvas and when it lands between the editor and its canvas. The modeling test creates a 20 × 20 × 200 mm prism, checks its volume and compares exported OBJ vertices before and after changing the view. It samples seven rows across the visible prism to detect taper in the initial parallel projection.

When reporting an issue, include the platform, app build, UI language, a small synthetic reproducer and the exact step where the outcome diverges. Remove private filenames, paths, account details and original documents from reports.

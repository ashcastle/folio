# Rechecking Folio on Linux

> The desktop results below cover the beta.1 Tauri host. Use the [GPUI desktop instructions](native.md) for current builds. The standalone engine tests remain separate.

[Verification guide](verification.en.md) · [검수 현황과 다음 작업](verification-status.md) · [Build sources](../engines/studio/README.md)

Two separate checks cover different parts of Folio. The native run builds the pinned editor crates and replays a fixed selection of Rust tests. The desktop run drives the Linux Folio executable through X11 and WebKitGTK. A passing Rust test cannot establish that the packaged WebAssembly editor painted a usable window.

## Environment

The reference run used Debian 12 ARM64, Rust 1.100.0 for the eight engines, Rust 1.93.1 for the Tauri app, Node 24, Python 3.11 for the Linux harness, GTK 3 and WebKitGTK 2.50.6. The engine worktrees and Cargo cache can consume tens of gigabytes. Use a private scratch directory outside the source tree. Keep that directory until the report and relevant screenshots are saved.

Use an isolated Linux environment with Git, Python, GNU patch, a C/C++ toolchain, Rustup and npm. On Debian 12 the relevant system packages include the following.

```sh
apt-get update
apt-get install -y --no-install-recommends \
  build-essential pkg-config cmake clang lld git patch locales \
  libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libssl-dev libxdo-dev libdbus-1-dev libudev-dev libnotify-dev libasound2-dev \
  libfontconfig1-dev libharfbuzz-dev libxkbcommon-dev libwayland-dev \
  libxcb-shape0-dev libxcb-xfixes0-dev libxrandr-dev libxcursor-dev \
  libxi-dev libxinerama-dev libx11-xcb-dev libgl1-mesa-dev libegl-dev \
  libvulkan1 mesa-vulkan-drivers libgl1-mesa-dri xvfb xauth dbus-x11 openbox \
  xdotool wmctrl xclip python3-pil fonts-noto-cjk fonts-noto-core fonts-noto-mono \
  fonts-noto-color-emoji fonts-dejavu-core fonts-liberation fonts-liberation2
localedef -i en_US -f UTF-8 en_US.UTF-8
localedef -i ko_KR -f UTF-8 ko_KR.UTF-8
```

Run the build and checks as a regular user from the Folio project root. The default online fetch downloads pinned source inputs and Cargo dependencies. The test runner accepts `--offline` when those dependencies are already available. No AI credentials, user documents or logged-in desktop session are needed.

## Native regression selection

```sh
rustup toolchain install 1.100.0 --profile minimal
npm ci
python3 -B scripts/linux/run_native.py --catalog

scratch=$(mktemp -d)
work="$scratch/engines"
tools="deck design effect grid light pdf photo texture"
npm run studio:fetch -- "$work" $tools
node scripts/rebuild-studio.mjs --prepare "$work" $tools
export CARGO_BUILD_JOBS=2 RAYON_NUM_THREADS=2 LP_NUM_THREADS=2
export RUSTFLAGS="-C link-arg=-fuse-ld=lld"
xvfb-run -a -s '-screen 0 1680x1050x24 -nolisten tcp' \
  python3 -Bu scripts/linux/run_native.py --work "$work" --out "$scratch/native"
python3 -B scripts/linux/run_native.py --verify "$scratch/native"
```

Use a POSIX shell such as Bash for the commands above. The destination of each run must be new. To repeat a subset, add `--only photo pdf` and choose a new result directory. Prepare both repositories when checking photo alone because its font coverage includes the PDF language catalog. Keep the pinned translation and dependency checkouts beside the editor sources. Preparation applies Folio’s adapters. It does not require the WebAssembly optimizer. After an adapter change, prepare a clean copy of the relevant pins again.

The calculation workspace uses its declared development optimization level 1. Forcing level 0 in that crate overflowed a default Rust test thread when resolving 250 parentheses through another defined name. The stack size, input depth and assertions remain unchanged. On ARM64 the motion graphics tests keep the workspace dependency optimization level 2 for `gemm-f16`. At level 0 the compiler rejected FP16 assembly outside the specialized routine. The runner does not globally enable optional CPU instructions.

The runner writes per-tool `results.json` files, compiler logs and per-batch test logs. A missing expected test, truncated process, timeout, unexpected ignore, reported fixture skip or failed assertion stops a clean verdict. The result data retains each original status, target, name, language and source ID. Use the report for coverage and the logs to investigate failures. The offline `--verify` command accepts one or more result directories. It checks the exact names, source IDs, languages, expected results and complete test count. Each selected editor must appear in exactly one directory. This verifies the records, not the provenance of the binaries. Keep the compiler and test logs for review.

### How the selection is counted

[The manifest](../scripts/linux/cases.txt) records 2,066 historical cases from the December 26 review. Of those, 86 also ran with a Korean process locale. A locale run can contain a test that intentionally selects a different in-app language. The manifest excludes the earlier comparison that changed only expected strings.

| Editor | Historical cases | Same case repeated under Korean locale | Original missing on Linux | Additional cases run in both locales |
| --- | ---: | ---: | ---: | ---: |
| Slide design | 200 | 0 | 0 | 1 |
| Page layout | 30 | 30 | 0 | 1 |
| Motion graphics | 7 | 0 | 0 | 0 |
| Data analysis | 815 | 0 | 1 | 10 |
| RAW developer | 6 | 0 | 0 | 0 |
| PDF review | 692 | 0 | 13 | 16 |
| Photo editor | 260 | 0 | 1 | 1 |
| 3D painting | 56 | 56 | 0 | 0 |
| **Total** | **2,066** | **86** | **15** | **29** |

A complete replay has 2,137 historical executions, 58 supplementary executions and 15 separate `unavailable` records. One formerly ignored PDF panel test is explicitly enabled. The 15 missing originals never receive a pass from a different test.

### Scope of test adaptations

- **PDF review** uses six current behavior areas to cover the missing checks. They cover attachment metadata, light/dark and system preferences, contrast and pressed buttons, text direction, font metrics and CJK fallback. Some old checks relied on macOS font rasterization or Windows-specific metadata. Debian exercises the corresponding Linux paths. The [reviewed panel changes](../scripts/linux/pdf.panels.patch) describe accessibility tree text for 11 of 12 panels. The remaining panel keeps its existing snapshot. A separate [live panel test](../scripts/linux/pdf.validation.patch) checks controls. The runner never regenerates snapshots on a failing run. The [tab geometry check](../scripts/linux/pdf.tabs.patch) measures the Open button against Keyboard shortcuts. This is the adjacent control in Folio after the upstream Discord button was removed. It keeps the original overlap and scroll assertions.
- **Photo editor** exercises a bitmap-only Linux color font using a fox whose Debian glyph has colored pixels. The original macOS wolf test stays separate. The font picker test scrolls to the requested family before clicking because installed font counts vary. It still checks the selected family, history order and filtering.
- **Data analysis** exercises case-distinct regular files, Windows device spellings on Linux, pipes, symlinks and parent-directory confinement. Windows device semantics still require a Windows run.
- **3D painting** queries localized names, including translated failure text. It checks both the geometry of the log link and the action it invokes. Slider drags must undo and redo as one operation. Production fixes and test-only UI query changes live in separate files.
- **Page layout and slide design** exercise language selection, missing-glyph fallback and Korean text. The conversion of a locale during loading must preserve the stored user preference.

[Font fixtures](../scripts/linux/debian_fonts.py) come from the installed Debian fonts, local language catalogs and the pinned BIZ UDPGothic asset. The test records digests and face information under the report directory. It does not install fonts or ship these generated files. A missing input is a failed setup.

## Independent document readers and the full frontend suite

Install `libreoffice-writer`, `libreoffice-calc`, `python3-uno` and `poppler-utils` on Debian. Use the system Python that ships with UNO. Run `npm ci` and `npm run build:frontend` first. These tests also work in the document-only checkout. Use a new empty workspace and generated inputs to keep personal files out of test logs.

```sh
checks=$(mktemp -d)
(
  set -e
  export OFFICER_ODS_ROOT="$checks/office"
  /usr/bin/python3 -B scripts/linux/office_fixtures.py --out "$OFFICER_ODS_ROOT"
  export OFFICER_XLSX_FIXTURE="$OFFICER_ODS_ROOT/chart.xlsx"
  export OFFICER_IMPORT_BENCH=1 OFFICER_IMPORT_INPUTS="$OFFICER_XLSX_FIXTURE"
  export OFFICER_BENCH_OUTPUT="$checks/import.json"
  npm test -- --maxWorkers=2 --testTimeout=30000 --hookTimeout=30000
)
```

The generator starts a private Calc profile and creates two ODS files and a two-sheet XLSX with a chart. It refuses to reuse an existing destination. Tests check Unicode, numeric and literal text, formula, date, fill, merged cells, wrapping, and the chart workbook before and after editing. The import timing sample includes a 30,000-cell workbook, with a warm-up and five measured imports per file. Use the results only to compare runs under matching conditions.

On Linux, Writer reads the saved DOCX in an isolated profile. Poppler renders the rotated and cropped PDF pages for pixel checks. Check the skipped count if any prerequisite is missing. The generated files, edited copy and timing log belong in the private scratch directory.

## Desktop smoke check

First install or build all 17 matching engine packs as described in the [main guide](../README.md#optional-studio-and-cli). A document-only build has a different launcher. The two desktop runs need Xvfb, a session bus, Openbox, xdotool, wmctrl, xclip and Pillow. Use the executable that matches the tested assets.

```sh
rustup toolchain install 1.93.1 --profile minimal
node scripts/prepare-studio.mjs --full
npm run build:frontend
export CARGO_TARGET_DIR="$scratch/app-target"
cargo +1.93.1 build --manifest-path src-tauri/Cargo.toml --locked --release \
  --features tauri/custom-protocol --bin estimate-editor
for lang in ko en; do
  python3 -Bu scripts/linux/check_desktop.py \
    --exe "$CARGO_TARGET_DIR/release/estimate-editor" \
    --out "$scratch/desktop-$lang" --lang "$lang" || exit 1
done
```

The script starts one private display per invocation and a fresh home for each editor. It opens five document editors and 17 Studio tools, checks the launcher transition, opens File, sends Escape, then requests a clean exit with Ctrl+Q. Word also opens Insert, and the spreadsheet opens Data. Inspect Equation and Sort in those menus and the file actions in Hangul and presentations. For Markdown, the check first creates a sample note and checks the split preview and unsaved-change prompt. The scratch note is discarded. Use `--only hwpx xlsx texture` to repeat individual editors.

Read the JSON results and inspect the screenshots before accepting the run. Confirm each title, the expected canvas or page, the visible menu and its dismissal. An edge count alone can mistake controls around an empty canvas for a working editor. Startup and menu timings on a busy software renderer do not predict performance on physical GPUs. The X11 smoke test does not exercise a Wayland compositor, physical keyboard or hardware GPU.

For a separate 3D tab check, use a quiet machine and the same binary. Each tool starts with a new profile. The checker closes the blank tab with Ctrl+W, waits for the launcher, then chooses the same card in the existing process. It records the second result under `second` and keeps both sets of screenshots.

```sh
python3 -Bu scripts/linux/check_desktop.py \
  --exe "$CARGO_TARGET_DIR/release/estimate-editor" \
  --out "$scratch/repeat-3d" --lang ko --repeat-tab solid texture
```

The `open_s` measurement starts after clicking the tool. It includes three consecutive observations of a detailed editor surface, sampled about 0.8 seconds apart. Menu response is timed separately. Keep the window visible for the whole run.

## Draw and reopen a PDF

With Pillow and `poppler-utils` installed, run this separately from the Studio PDF review tool.

```sh
for lang in ko en; do
  python3 -Bu scripts/linux/check_desktop.py \
    --exe "$CARGO_TARGET_DIR/release/estimate-editor" \
    --out "$scratch/ink-$lang" --lang "$lang" --pdf-ink || exit 1
done
```

The test creates a one-page PDF and opens a copy directly. It uses the Draw toolbar button, draws a red V with the pointer, presses Escape, undoes and redoes the stroke, saves, then restarts Folio with the saved copy. It compares the red pixels on screen and the changed region of the page rendered by Poppler at 72 dpi. It also checks that the original stayed intact and the saved copy did not change on a second open. The pixel thresholds and target coordinates assume the reference setup above.

## Korean input and saved bytes

On Debian add `ibus`, `ibus-hangul`, `ibus-gtk3` and `gir1.2-ibus-1.0`. Each run gets a separate display, bus, IBus process and blank user profile. The test runs the two-set keyboard through GTK. It sends the individual Latin key events for **한글 확인 27**, then uses the real GTK save dialog. Only the output path uses the private clipboard.

```sh
for editor in docx hwpx xlsx pptx markdown; do
  python3 -Bu scripts/linux/check_desktop.py \
    --exe "$CARGO_TARGET_DIR/release/estimate-editor" \
    --out "$scratch/ime-$editor" --lang ko --ime "$editor" --reopen || exit 1
done
```

Check the result JSON, typed and saved images, and the saved sample for each editor. The checker reads the Word body, Hangul section, first slide, exact spreadsheet cells and Markdown string. Excel must contain only C2 with **한글 확인 27** and C3 with **셀 수정**, including the last composed syllable when pressing Enter. This tests the Linux input method with synthetic key events. Hardware input and other input methods still need separate checks.

With `--reopen`, the runner saves the initial sample, closes the app and opens a copy with a Korean filename containing spaces. It adds **!** to the text or inserts **103** in C4, saves, inspects the stored content and opens the copy again. It checks that a final close leaves the file digest unchanged. Inspect `review.png` as well. Word must accept the edit without a preparatory click. Markdown starts in read mode, where typing must leave the file clean before the test selects Edit.

## Spreadsheet gestures under Wayland

Install `weston` and `x11-utils` in the same test environment. The reference run used Weston 10.0.1 with its X11 backend, kiosk shell and software rendering. Run the Korean XLSX save check above first.

```sh
for lang in ko en; do
  python3 -Bu scripts/linux/check_desktop.py \
    --exe "$CARGO_TARGET_DIR/release/estimate-editor" \
    --out "$scratch/wayland-$lang" --lang "$lang" \
    --wayland-sheet "$scratch/ime-xlsx/xlsx/sample.xlsx" || exit 1
done
```

The runner opens a copy of the saved sample with `GDK_BACKEND=wayland` and removes `DISPLAY` and `XAUTHORITY` from the app environment. The outer X display provides input and screenshots to the nested compositor. This checks the Wayland client path. It does not cover physical input, high DPI or GPU drivers.

The first press must select columns B through D in one drag from the newly opened window. A later drag must select rows 2 through 4. The [gesture check](../scripts/linux/sheet_wayland.py) samples the selected region and its neighbours before, during and after a secondary click, unpressed pointer motion and Escape. It compares the rendered C2 and C3 text after scrolling away and back without clicking, then checks Ctrl+Q and the file digest. Inspect the saved screenshots alongside the JSON report. A changed layout or desktop theme may require recalibrating the test coordinates.

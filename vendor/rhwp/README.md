# Folio local HWP engine

The Rust and WebAssembly core comes from [RHWP 0.9.3](https://github.com/edwardkim/rhwp/tree/d531bd3723897b2af82651c234dfa8f78dc98f2e).
The embedded Studio uses the [0.8.7 UI](https://github.com/edwardkim/rhwp/tree/1a76570e833917d15817415a53c09ad61ab3203f/rhwp-studio)
with the Folio host bridge and selected upstream changes. The build manifest
records these two commits separately. Both distributions retain the MIT license.
The bundled Studio serves its local icons, fonts and scripts from Folio.

## Editor integration

- The table formula options API validates the full cell address and input types before evaluating a formula. Missing fields cannot silently target the first cell (upstream #9683). The positional API is unchanged.
- Composition text is highlighted over the existing Hangul glyphs. The editor no longer draws the same glyph twice during IME composition (upstream #10729).
- `selection-drag-lifecycle.ts` ends text/cell selection on button-up hover, blur, pointer cancellation and release over the parent iframe host. Capture-phase release prevents overlays from swallowing the end of a gesture. Existing selected ranges and click-to-place previews are preserved.
- Object previews are rolled back before replacing the active document. A successful swap starts with a new cursor and clears old overlays, composition and review state. `node scripts/test-hwp-drag-webkit.mjs` covers this lifecycle with HWP and HWPX files.
- Nested table paragraph formatting uses the complete cell path for queries, mutations, and shape-ID Undo/Redo. Cell blocks and multi-paragraph text selections target the inner cells; the toolbar reads the same inner paragraph. Single-level queries retain the existing caption-aware accessor.
- `officer-bridge.ts` exposes a same-origin production API; `officer-protection.ts` rejects encrypted, distribution, signed and DRM containers before loading.
- `main.ts` installs the Folio API, removes the SDK postMessage entry point and URL opening path, and rejects password opening. The iframe always uses `?chrome=embed` to leave document lifecycle to Folio.
- `wasm-bridge.ts` no longer calls `convertToEditable` when opening a document.
- `font-loader.ts` rejects external web fonts regardless of stored preferences.
- The HTML has a self-only network CSP. `officer.css` applies compact XP-like window controls without changing document canvas rendering.
- Exports use the official `WithReport` API and reject any reported content loss. Native save confirmation checks the exported revision before clearing dirty state.
- Each host load stages a separate iframe; a failed load keeps the previous live document and history.
- Inner autosave is disabled. Folio alone owns recovery and source-format saves.
- Four local Noto Sans KR / Noto Serif KR regular and bold WOFF2 files are copied from the pinned upstream assets. Their original SIL OFL 1.1 licenses are included next to the fonts. Standalone print HTML embeds these fonts as data URLs and never requests a network font.

Build with `node scripts/build-rhwp.mjs`. Input hashes and output inventory skip unchanged builds; `--force` rebuilds. Outputs live in `public/rhwp/`. No network is needed for runtime. Canvas2D is used by default; local system font availability affects exact layout when source document fonts are missing.

The Studio changes adapted from RHWP include character line shapes (#10390),
solid table backgrounds (#8738), the LOG and LN menu entries (#8484) and
two-ended equation arrows (#7600). Local font requests share a bounded load
per file (#8637). Only the four allowlisted Noto files can supply these
FontFace aliases. The CSS references the same in-memory font bytes. Offline
fallbacks remain in effect when loading fails.

## Rebuilding the patched core

Build inputs from the pinned upstream commit are included in
`source/rhwp-d531bd372-core.tar.gz`. `source/manifest.json` records the archive,
patches and artifact SHA256 hashes and build verification. This is a trimmed
build-source export with the local patches documented below. It includes the
blank HWP template embedded by the core, workspace manifests, local crate sources,
Cargo.lock, Rust toolchain configuration, vendor code and original licenses.

Use Python 3.12+, git, Rust 1.93.1 with `wasm32-unknown-unknown`, and
wasm-pack 0.15.0. Cargo may fetch the versions in Cargo.lock from crates.io.
The source archive itself needs no GitHub download.

```sh
npm ci
npm run build:rhwp
python3 scripts/rebuild-rhwp-core.py --verify
python3 scripts/rebuild-rhwp-core.py --build
```

Run from the Folio repository root. `--build` extracts the bundled archive,
applies `patches/hangul-display.patch`, `patches/nested-table-position.patch`,
`patches/large-page-height.patch`, `patches/table-border-fill.patch` and
`patches/dependency-updates.patch` in the
order recorded in the manifest, performs the locked release
build and compares all four output files with the shipped core. `--verify` checks
source, patch, artifact and notice hashes and the public HWP bundle's WASM without compiling.

The rebuild also recreates [runtime notices](RUNTIME-NOTICES.txt) from the selected
normal dependencies of the patched WebAssembly build. The generator checks
each cached crate against Cargo.lock and collects its attribution files. It
excludes build tools and procedural macros. Keep the upstream inventory in
`THIRD_PARTY_LICENSES.md` as a separate record of the original project.

The archive retains the upstream lockfile. The dependency patch updates the
PDF import backend to office_oxide 0.1.17 and uses one ZIP version (9.10.0).
The two lockfile hashes are recorded in `docs/mpl-review.json`. The runtime
inventory is generated from the patched dependency graph. The notices also cover the vendored
codecs, Unicode data, and the Latin Modern Math derivative and license.
Two registry packages omit license files from their distribution. For
`alloc-stdlib` and `taffy`, `scripts/rhwp_notices.py` checks the upstream
commit inside each registry archive and the SHA-256 of its LICENSE supplied
in `source/attribution/`.

The display patch groups modern Hangul jamo for painting and line breaking in
both the body and table cells. The source spelling and original character
offsets remain available for text editing and round trips. Find and replace
also match decomposed, partially composed and composed syllables, with the
actual source length of each hit. Replace all skips overlapping ranges in
the same paragraph. Archaic sequences retain the upstream shaping path.

The table position patch addresses floating tables by the complete path to
their containing cell. Drag previews, cancellation, and undo use the same
absolute offsets. Inline tables remain anchored to their text.

The height patch compares page coordinates in 64-bit arithmetic to avoid
overflow for large page sizes. The pinned core now covers page-anchored
tables (#7610), nested ClickHere paths (#10449), adjacent-field metadata
and character styles (#10760, #10747) and the single-line text box fixes
(#10678). `scripts/test-hwp-drag-webkit.mjs` exercises saves with the host.

The border and fill patch applies only the requested style fields to each
original cell style. Cells with distinct diagonal lines, fills and other borders
keep those differences. The Studio dialogs preserve page backgrounds and
handle all sixteen border widths (#10702, #10730). The regression suites
exercise the dialogs, character styles and 40 pt paragraph tabs (#7670).

For multi-paragraph edits the Studio groups layout work and tracks the selection
across undo and redo (#10606). Copy and cut honor nested table paths and
empty selections. Input in headers, footers and footnotes uses character
offsets for supplementary Unicode text (#7978). SVG export excludes field hints
(#7715). Rulers and scrolling share a single animation frame (#9266).

The Studio selection overlay removes covered boxes per page (#10695,
`c36035b92ae1`). The find dialog uses RHWP Find Old Hangul (#10648,
`81b147598ad9`) for the legacy PUA ranges. `studio/public/fonts/SourceHanSerifK-OFL.txt`
contains the Adobe copyright and SIL OFL 1.1 terms for that derivative subset.

For an intentional core replacement, use `--install`, then `npm run build:rhwp`
and `--verify`. It updates the manifest and artifacts only after a successful
build. Build caches stay outside the source archive. Preserve the complete source
archive, patches and manifest together when redistributing this module.


## Reproducing the sanitized build inputs

The [source manifest](source/manifest.json) identifies the upstream revision and
the original and normalized hashes of nine files. The blank HWP template and two
HWPX fallback streams clear embedded link paths, author and edit metadata.
Four example paths in comments and documentation are generic. Two binding
comments explain the expected PEM encodings in words. The transform operates only on the
pinned source tree. It never opens a saved user document. The build remaps local
compiler paths before generating WebAssembly.

To check the normalized sources from a clean checkout of
[the pinned revision](https://github.com/edwardkim/rhwp/tree/d531bd3723897b2af82651c234dfa8f78dc98f2e),
run this command at the Folio root with an unused output path.

```sh
python3 scripts/rhwp_template.py /path/to/rhwp /path/to/rebuilt.tar.gz
```

Compare member paths, modes and uncompressed bytes. Different gzip versions
may encode identical contents differently. The Folio patches are applied
after extraction, outside this transform.

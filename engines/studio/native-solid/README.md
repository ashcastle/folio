# GPUI 3D design

The 3D editor lives in the GPUI tab in
[`native/src/studio/solid.rs`](../../../native/src/studio/solid.rs). It owns
the camera, sketch input, property fields, selection, timeline and drawing.
Each tab owns one private `folio-solid --worker-v1` process for the exact
SolidCraft model, solver, undo history, import and export. It has no window
or listening port. The worker exits on pipe close.

When Folio starts on the home screen, it sends one empty state request
in the background after the window draws. This overlaps first-use OS
validation with browsing the home screen. A tab opened during validation
can claim the worker once. Its commands follow the empty request on the
same private pipe. If no tab claims it, the worker is reaped as soon as
it answers. Launching with a file path skips this preparation.

A new tab paints its grid while the OS starts the worker. For a saved
`.solidcraft`, `.sc`, `.scprt` or `.scasm` project, the tab can show the project's 512 × 384
thumbnail until the model opens. The picture is read-only. The loader
checks the document and PNG digests and caps archive reads, decoded image
size and metadata. Missing or stale pictures are skipped.

The host requests progress during file opens. If no usable saved picture
exists, the worker can also send temporary 512 × 384 RGBA frames of the
parts already evaluated. These frames never enter history, selection,
measurement or saving. A large scene can skip a frame when it exceeds
the preview budget. The last reply always contains the regular model or
an error. Clients that omit `progress` still receive a single reply.

The progress writer checks the feature counters every 250 ms, including
while a temporary picture is being rendered. It accepts at most one picture
job at a time and waits three seconds after a picture completes before
requesting another. Completing the open cancels the remaining preview work
and joins the writer before sending the editable model. The large-design
check reports the number of updates and, for two or more updates, the
longest gap between them in milliseconds. This excludes worker startup
and the final geometry transfer.

The worker sends display meshes and sketch paths after model changes.
When at least four visible bodies need new meshes, SolidCraft schedules
that work on up to eight threads. The worker reads each body's normal
mesh cache in document order to keep face and edge picks stable.
For replies of at least 1 MiB with four or more bodies, the GPUI host
can also read these meshes in parallel. It bounds each body's byte range
first, including variable-length edge paths. Each thread checks the
coordinates and triangle indices for its own bodies in place. Sketch
paths and point clouds follow the last body. Smaller replies and hosts
with a single Rayon thread use the sequential reader.
GPUI reuses the display data for
orbit, pan, zoom and picking. The display mesh carries the original B-rep
face and edge numbers. Geometry changes go through SolidCraft commands.
The inspector can preview a command on a temporary session before applying
it. A failed model change restores the previous state.

## Build

Run from the repository root with Git, Python 3, Node and the Folio Rust
toolchain. The first build fetches the pinned Git commit and Cargo packages.

```sh
node scripts/macos/build-solid.mjs
node scripts/macos/build-solid.mjs --verify
```

The same builder runs on macOS, Windows and Linux. It installs
[`worker.rs`](worker.rs) as a binary target in the upstream
`solidcraft-engine-app` crate. Cargo uses the project's pinned dependency
patch and lockfile. The build checks the target's normal dependency tree
for unexpected GUI and web runtimes. Distribute `folio-solid-notices`
alongside the worker. It includes upstream attribution, SolidCore licenses
and supplemental Rust dependency notices.

The default output is `native/target/solid/release/folio-solid` with a
`.exe` suffix on Windows. `CARGO_TARGET_DIR` replaces the `native/target`
prefix. An explicit `CARGO_BUILD_TARGET` inserts a target directory before
`release`. Use the same target and deployment settings for verification.
The builder strips a staged copy and signs it on macOS. It checks the
receipt, executable and notices before reuse. Builds of the same target
serialize publication.

Set `FOLIO_SOLID_SOURCE` to a Git repository containing the pinned commit
for local builds. Only the Git objects are read. With the Rust dependencies
cached, set `CARGO_NET_OFFLINE=true` for offline builds. The builder patches
a private checkout and removes it after compilation. Use `--prepare` to
retain a checkout for inspection. `FOLIO_SOLID_BUILD_ROOT` selects a short
working path when required by Windows tooling.

Cross builds for LLVM-MinGW use the target-specific
[QuickJS patch](quickjs-gnullvm.patch) to derive bindings from the
target headers. Supply libclang on the build machine. For ARM64 with
LLVM-MinGW in `$MINGW`, use the matching Clang and headers.

```sh
export CLANG_PATH="$MINGW/bin/aarch64-w64-mingw32-clang"
export BINDGEN_EXTRA_CLANG_ARGS_aarch64_pc_windows_gnullvm="--target=aarch64-w64-mingw32 -isystem '$MINGW/aarch64-w64-mingw32/include'"
```

## Verify the worker and GPUI editor

The Python smoke test runs without a display. It creates a drilled plate
and a sketch extrusion, checks revision identity, validates mesh records,
and verifies the measured volumes after project and STEP round trips.
Use `--artifacts` with an existing output directory to keep the generated
models. Add `--startup-design path/to/part.solidcraft` to time loading
a specific model. Reported worker wall times include OS validation and
preparing the first display data.

```sh
worker="$PWD/native/target/solid/release/folio-solid"
python3 -B engines/studio/native-solid/check.py "$worker" --startup 3
python3 -B engines/studio/native-solid/check.py "$worker" --startup 3 --startup-design path/to/part.solidcraft
FOLIO_TEST_SOLID="$worker" cargo test --manifest-path native/Cargo.toml studio::solid:: -- --include-ignored --test-threads=1 --nocapture
```

On Windows, use the full `.exe` path and set `FOLIO_TEST_SOLID` in the
test environment. The path override exists only in test builds.

In Folio, open **3D 설계**, choose **스케치** and **XY · 위**, then click
opposite rectangle corners or enter the exact coordinates and choose
**적용**. Choose **스케치 완료**, **돌출**, enter the distance and choose
**미리보기** or **적용**. Drag to orbit, right-drag to pan, use the wheel
to zoom and press **F** to fit. Click a face or edge to select it.
Double-click to select its body. Use Shift to select more than one item.
Press **Shift+F** to frame the selected bodies and **F** to see the whole
assembly. The camera also frames new arrays, mirrors and copies.
Use **선택 바디만 표시** to isolate parts and **바디 표시 복원** to restore
the previous visibility, including bodies hidden before isolation. Without
an isolation in effect the latter shows every body. Visibility changes can
be undone and saved. Framing only changes the camera.

Use **측정** or **추가 도구** to find **질량 중심** and **간섭 검사**.
The centre marker uses SolidCraft's material densities and world
placements. With one selected body the overlap check compares it with the
rest of the design. With more than one selection it compares only that
group. An empty selection checks the whole design. Numbered markers locate
the reported overlaps. The inspector lists up to 16 by volume and indicates
skipped pairs, results below tolerance or a partial check after 10 seconds.

For an interactive dimension, drag the arrows on a box, cylinder,
sphere, extrusion or move. Release to preview the exact operation, then
press Enter to apply or Esc to cancel. The same fields accept numeric
expressions and named design parameters. Pick two circular edges and
choose **측정** to read their centre spacing and minimum clearance.

To edit an STL, select its mesh in the body list. **메시를 솔리드로 변환**
uses the chosen tolerance to fit editable faces. **메시 단순화** keeps
the original and makes a lower-resolution copy, by triangle count or
percentage. Save imported work as a project to retain the feature tree.

Copy and paste of sketch geometry and features work inside the same
design. Pasting a body opens the move or copy preview so the new
position can be set before applying the edit. The system clipboard gets
a text description. Pasting arbitrary text cannot execute a command.

## Measuring project reads

Measure the saved thumbnail, first editable model and subsequent camera
motion separately. A fresh worker launch includes OS verification, which
can dominate the first launch of a newly signed build. The Python check
also validates every vertex and triangle before reporting a load.

For the mesh comparison, two already-running release workers on Apple
Silicon opened arrays of a drilled flange and translucent cover. The
request timer ran from writing the request to receiving the final display
byte. One warm-up preceded six timed reads with alternating worker order.
The serialized headers and geometry matched byte for byte.

| Model | Display triangles | Serial median | Parallel median |
| --- | ---: | ---: | ---: |
| 3 × 3 array, 18 bodies | 18,342 | 321 ms | 131 ms |
| 6 × 6 array, 72 bodies | 73,368 | 1,231 ms | 375 ms |

These local measurements include concurrent build activity. The editor
test for the six-body array separately checks hidden members, ordering,
mesh sizes, selection framing and exact volume after a project round trip.
The exchange test writes each export into the same kind of temporary file
the GPUI host uses, reopens each model, and checks the OBJ material link.

### First open with no saved model

SolidCraft ordinarily builds independent components in parallel. Moving
a body to another component disables that pass for the entire timeline.
The [cold-open patch](cold-open.patch) can still build independent solids
between transfers, including multiple solids owned by the same component.
It considers up to 256 consecutive steps at a time on a fresh evaluation.
A sketch stays with the operation that uses it. Cuts and joins on one
named body stay in order.

The timeline applies results in document order after checking their
inputs, naming depth and body names. A simple sweep can reuse work only
if the exact same two solved sketches were accepted and its new body
name is free. A failed check leaves the step to the normal evaluator.
Driven dimensions, captured poses and single-core runs keep their usual
evaluation paths. On a native project open the worker can prepare the
initial undo snapshots while drawing. It joins that work before replying.
If the helper cannot enter the project's file scope, the caller retains
the batch and prepares it inline.

When GPUI asks for a partial picture, the evaluator can offer one after
100 ms. Parallel evaluation can already have built hundreds of bodies
at the former 400 ms mark. Taking a smaller first snapshot leaves less
work for the preview renderer. The normal interval for later snapshots
and the resolution of the editable model are unchanged.

The worker check builds 260 solids, moves one to a component and cuts
four holes. It checks world order, volume, the first edit, undo, redo
and a fresh process reopening the unchanged file. For a large project,
run `check.py` with `--roundtrip-design` and a new profile for each cold
measurement. Check the recomputed feature count and the geometry.
Use the GPUI design check for time to the first editable frame, including
worker startup, transfer and display. Per-feature times overlap on
parallel evaluations and cannot be added to measure this interval.

## Data and recovery

Every request and reply starts with a little-endian 32-bit JSON length.
The reply header declares the subsequent binary payload length. Header
and geometry sizes are bounded, and the tab validates coordinates, counts
and indices before drawing. Requests are limited to modeling operations
and file actions selected by the host.

The host writes project and recovery files through a scratch copy of the
session. Saving a recovery copy leaves the live source path and history
unchanged. Exchange files require Save As. OBJ and MTL are exported
together as a single ZIP. If the worker stops, the tab can replay successful
commands while the original input files remain unchanged. Save and export
requests are excluded from that journal. The host's recovery snapshots
remain independent of this live recovery path.

## Large design histories

The [native engine patch](large-designs.patch) shares unchanged bodies
across timeline steps. A write detaches just the edited body. The
per-step lineage marker stays local. When saving, two successive steps
that reference the same body in the same slot share its record index.
Changing the body or moving it to another slot invokes the standard
record lookup.

For a long list of bodies the evaluator remembers the running hash
after each block of 64. It resumes only after checking that every body
in the prefix shares its immutable record with the preceding state.
It hashes the remaining bodies and all other state fields as usual.
Reconstructing a sparse feature history starts with the known mappings
and applies the saved entries last, so explicit names keep precedence.

Adjacent timeline snapshots also share the [ordered list of feature
outputs](feature-bodies.patch). Each page holds up to 64 feature IDs and
their immutable lists of body names. A change copies the page directory
and detaches only the affected page. Appending to a full page starts
another one. Saved projects still store entries in feature ID order,
without page boundaries. Inserting out of order, deleting an entry or
editing an earlier step leaves older snapshots unchanged.

When reopening a complete saved history, the worker admits states to
the private undo cache before registering the display meshes they hold.
Only states that survive the byte and entry limits need mesh accounting.
Shared meshes still count once. A partial history can already contain
recomputed entries that have been charged, so it keeps updating this
accounting one state at a time.

During the first evaluation, adjacent [undo snapshots](cold-open.patch)
can share a body if it has the same data in the same slot and both its
cut and section caches are separate from the live body. Only successful
name resolution can be reused. Unresolved references keep their ancestors
and are retried on every snapshot. A feature's lineage marker stays on
its own step. The optimization ends when the private batch is published.
The ancestry and kernel bookkeeping tables use the display cache's
address hasher for internal object identities. Document names and file
digests keep their original hashing rules.

When a normal model cache exceeds its byte budget, Folio tries to
store repeated, ordered lists of feature outputs once before discarding
intermediate model states. This extension is confined to the optional
`cache/model.json` entry and has a distinct format identifier.
Older readers can rebuild the model from the design. The reader checks
the indices, ranges and total expansion cost before constructing lists.
For a long timeline, a background worker prepares the disposable local
cache. An explicit save still waits for the requested project.

For the local cache of a model with at least 1,024 feature results, the
writer gathers these lists as it visits each state. It reuses an entry
only for the same feature and the same ordered names. The writer charges
the full expansion cost for every reference. If a list would exceed the
reader's budget, it falls back to the regular writer, which can retain
fewer states. Ordinary project saves keep the existing size threshold.

The [digest patch](cache-digests.patch) uses the RustCrypto `sha2` 0.11.1
already in the dependency lock for the container and model cache. This
lets the library select hardware support where available, including on
Apple Silicon. The file format and SHA-256 checks are unchanged.

Opening a design without an embedded model can populate a per-user
cache without saving the file. Folio captures the source document and
its evaluated model before assigning missing body names for editing.
This keeps the fingerprints valid on the next open. Cache validation
still checks the records, geometry and feature fingerprints. Only the
session that opens the design builds the edit history. Standalone
design snapshots skip the mass and bounds calculations used by imports.

### Reopening a project

On a normal tab close GPUI allows one worker up to 45 seconds to finish
its [optional writes](reopen.patch) in the background. The next tab can
claim that process once if the project and worker paths match. Even if
writing has already finished, the closing thread allows one 120 ms poll
interval for the next tab to claim an eligible model. It holds no lock
while waiting. The worker verifies length, timestamp and SHA-256 against the original open
before returning the model. An edit, preview or other command after
opening ends this option. Other tabs opening the same file can wait for
the write on their loading thread. Cancelling an open still terminates
its worker. A crash recovery journal always requests a fresh open.

Both this handoff and [display caching](folio/display.rs) are opt-in.
They apply to an allowlist of self-contained native design operations in
unsigned projects up to 64 MiB with at least 1,024 features. Projects with
external links, canvases or point clouds follow the normal open path.

For 128 to 100,000 bodies, Folio can keep a 1 to 96 MiB drawing in the
same local storage budget as the evaluated model. It compresses the
drawing on a background thread. The worker accepts a drawing only after
loading a validated model without recomputing features. It checks the
source, engine identity, body order, visibility, tolerance, digest and
record bounds. The GPUI reader still validates the actual vertex and
triangle data. A missing or corrupt drawing triggers fresh tessellation.
Drawing bytes never become kernel geometry or enter a saved file.

Within the tab, the worker looks up each segment by its display cell.
Inserting or reordering a body leaves other cells usable. A new or
transformed body needs its own mesh. Weak references protect the cell
identities without retaining the kernel meshes. The worker reports
`display_hits` when it uses saved segments.

The worker reports the number of recomputed features in the open reply.
The installer check requires zero on an unchanged repeat, including
from another process. It also verifies recovery from a damaged cache
and a new volume after editing the source.

To measure an existing self-contained design, use a release worker and
an empty directory for the new copies.

```sh
mkdir -p results
python3 -B engines/studio/native-solid/check.py "$worker" --artifacts results --roundtrip-design path/to/part.solidcraft
```

This reports the first progress and partial frames when available,
time to receive the entire model, recovery and regular save times, bytes
written, retained timeline states and recomputed feature counts.
It opens the original again in a new process using the same profile
(`source_reopen_ms`) and opens the saved copy in a fresh profile
(`reopen_ms`). Signed projects deliberately ignore untrusted caches.
Worker timings stop after receiving the binary payload. Python then checks
geometry indices and coordinates, compares feature and body summaries and
checks that the original file is unchanged. See the
[GPUI window checks](../../../docs/native.md) for rendering times.

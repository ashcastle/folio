# Native 3D editor

GPUI starts `folio-solid` as a separate native window. The editor uses the
pinned SolidCraft kernel, its egui editing tools and the platform wgpu backend.
The optional first argument is a design or import file. `FOLIO_LANGUAGE=ko`
or `en` supplies the system language until a user picks one in Preferences.

## Build on the target host

From the repository root, use the same Rust toolchain as Folio (Rust 1.98+
for the CAD workspace), Node, Git and Python 3. The first build downloads the
pinned Git source and Cargo dependencies.
It does not need a browser, wasm32 target or JavaScript package installation.

```sh
node scripts/macos/build-solid.mjs
node scripts/macos/build-solid.mjs --verify
```

The output under `native/target/solid/release` is `folio-solid` (with
`.exe` on Windows), its `folio-solid-notices` directory and a build receipt.
`CARGO_TARGET_DIR` replaces the `native/target` prefix. The receipt checks the
source inputs and every output before packaging. Distribute the notices
with the helper. The first build compiles a large kernel. A matching receipt
skips the build entirely.

On macOS use `CARGO_BUILD_TARGET=x86_64-apple-darwin` or
`CARGO_BUILD_TARGET=aarch64-apple-darwin` to produce a specific architecture.
The target name then appears between `solid` and `release`. Use the same
target and deployment settings for verification. Each build checks the
resulting Mach-O architecture before signing.

The build strips private symbols from the staged macOS executable before
signing. Linux and MinGW use the target's GNU strip tool when available.
For linked MinGW executables the build removes the COFF symbol table.
The PE sections still contain the runtime loader and exception information.
Set `STRIP` to select a specific GNU-compatible executable. Cargo's original
output remains available for debugging.

Windows builds support MSVC and MinGW. To cross-build with MinGW, install
the Rust target and its C compiler and linker, then set
`CARGO_BUILD_TARGET=x86_64-pc-windows-gnu`. With LLVM-MinGW on macOS or
Linux, use `aarch64-pc-windows-gnullvm` or `x86_64-pc-windows-gnullvm`.
The GNU build uses the target's `<cpu>-w64-mingw32-windres` (or `windres`
on Windows) to convert the icon and version resource to COFF. Set
`WINDRES` to use another executable.
The two linkers reserve 8 MiB for the main thread's CAD operations.

Windows uses Direct3D 12 by default. Under Wine the Direct3D probe can
succeed even if opening the window fails. The [Windows adapter](windows-graphics.patch)
selects Vulkan for the automatic setting under Wine. It leaves explicit
graphics choices and `WGPU_BACKEND` alone.

For LLVM-MinGW only, install libclang on the build machine. QuickJS does
not ship Rust bindings for the Windows `gnullvm` triples. A target-specific
[lockfile patch](quickjs-gnullvm.patch) enables its bindgen feature. This
keeps the script runtime available on both architectures. Set `LIBCLANG_PATH`
to the directory containing libclang when necessary. For an ARM64 cross
build with LLVM-MinGW in `$MINGW`, for example, use the target's own headers.

```sh
export CLANG_PATH="$MINGW/bin/aarch64-w64-mingw32-clang"
export BINDGEN_EXTRA_CLANG_ARGS_aarch64_pc_windows_gnullvm="--target=aarch64-w64-mingw32 -isystem '$MINGW/aarch64-w64-mingw32/include'"
```

For an offline rebuild set `FOLIO_SOLID_SOURCE` to a Git repository containing
the pinned commit and `CARGO_NET_OFFLINE=true` once the Rust dependencies
are cached. Only Git objects from that repository are used. To inspect the
adapted source, pass `--prepare` and keep the checkout at the printed path.
Normal builds remove their disposable checkout after compilation. Set
`FOLIO_SOLID_BUILD_ROOT` to choose a short local directory for these working
copies, for example on a Windows host with a long project path.

## Exercise a real window

Use a graphical desktop with hardware acceleration. On Windows append
`.exe` and use `python`. A screenshot requires an unobscured
window. Omit `--screenshot` if the desktop cannot guarantee that. In a VM
without a hardware GPU, add `--allow-software` to check the fallback path.
The Windows test runs with native Windows Python and the normal Windows
`icacls` utility on an interactive desktop. The edit and reopen timings
work independently of a console or screenshot capture.

```sh
python3 -B engines/studio/native-solid/check.py native/target/solid/release/folio-solid --startup 3 --screenshot
```

The optional startup pass measures ordinary launches in a fresh profile
and then in the same profile. It closes the test window between launches.
On Windows this includes the window started by the modeler's watchdog.
On Linux each run has its own process group so the signal reaches both
the supervisor and the window.
Use `--startup-design path/to/model.solidcraft` with `--startup`
to launch with a disposable copy of a known design. Wall time includes OS
executable validation and shader compilation. Existing system GPU caches
may affect the first run. The edit and reopen tests separately report
`interactive_ms` for a nonempty viewport after loading. The edit pass enables the authenticated
loopback test interface only for the windows it starts. It drills a plate,
renders it, exports STEP and saves the design. It reopens both files in
separate processes, accepts the STEP import options and checks the volume
of both models. It also saves a converted copy and checks that the exported
STEP file stayed intact. To inspect its files and logs, add
`--artifacts` followed by an existing output directory.

Production builds omit usage statistics. Automatic updates, installation
of CLI tools and registration with other apps are disabled. Preferences,
recovery data and caches use Folio's own directories.

# GPUI on Windows

`gpui_platform_windows-0.3.0.crate` is the unmodified [published crate](https://static.crates.io/crates/gpui_platform_windows/gpui_platform_windows-0.3.0.crate).
It contains its Apache-2.0 license. The desktop build also includes this license
in its native dependency inventory.

[prepare-native.py](../../../scripts/prepare-native.py) checks the archive and
patch against their pinned SHA-256 digests before extracting them to the local
build tree. The patch changes five files.

- `destination_list.rs` finds the end of a shell link description within its
  UTF-16 buffer. This removes the startup dependency on ICU's `u_strlen` export.
- `window.rs` treats a failure to start Direct Manipulation as a loss of
  touchpad gestures. Keyboard and mouse input remain available.
- `events.rs` updates DPI and polls gestures only when that service is active.
- `platform.rs` selects the window swap chain when Wine exposes
  `wine_get_version`. Wine can create a Direct3D device and still fail to
  create a DirectComposition target. Making the choice before allocating
  the device avoids relaunching the editor on every open.
- `direct_write.rs` uses DirectWrite's family lookup when either
  `GetFontSet` or `GetMatchingFonts` fails. Some implementations expose
  a set but return `E_NOTIMPL` when asked to match a family. The default
  font selection path still handles successful requests.

Folio also retries a DirectX renderer creation failure with GPUI's window-based
swap chain. This runs before opening documents. An explicit
`GPUI_DISABLE_DIRECT_COMPOSITION` setting takes precedence.

When updating GPUI, check the upstream behavior first and remove any obsolete
patches. Leave the downloaded archive intact for reproducible builds.

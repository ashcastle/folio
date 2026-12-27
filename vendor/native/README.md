# GTK 3 compatibility

The Linux desktop dependency graph uses glib 0.18.5. This directory contains
the [published crate](https://static.crates.io/crates/glib/glib-0.18.5.crate)
without Cargo's VCS metadata, with the single upstream change from
[gtk-rs-core PR 1343](https://github.com/gtk-rs/gtk-rs-core/pull/1343) applied
to `src/variant_iter.rs`. This keeps the 0.18 ABI used by the GTK 3 bindings.
The original MIT license and copyright are in the crate directory.

[glib.json](glib.json) records the original archive digest, patch digest,
original file digest and every resulting file. To compare locally, verify
those first two digests, extract the archive outside the repository, omit
`.cargo_vcs_info.json`, and run `git apply -p2 /path/to/verified.patch`
in the extracted `glib-0.18.5` directory. Compare every file to the manifest.
The inventory and release tests also verify the tree, including the notice.

[RUSTSEC-2024-0429](https://rustsec.org/advisories/RUSTSEC-2024-0429.html)
can still be reported by version-based tools. Keep the patch until the
desktop stack can use an upstream release containing this change.

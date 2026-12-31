"""Install Folio's pipe worker in a private checkout of the pinned engine.

The engine-app crate already installs every SolidCraft command family. Reuse
its package and lockfile, leaving the upstream interactive applications out
of the build. A changed upstream manifest requires an explicit review.
"""
from pathlib import Path
import shutil
import sys


def replace_once(path, before, after):
    original = path.read_text(encoding="utf-8")
    if original.count(before) != 1:
        raise ValueError(f"Unexpected SolidCraft source at {path}")
    path.write_bytes(original.replace(before, after).encode("utf-8"))


def install(repo):
    package = repo / "crates" / "engine-app"
    binary = package / "src" / "bin" / "folio-solid-worker.rs"
    if binary.exists():
        raise ValueError(f"Refusing to overwrite an existing worker at {binary}")
    replace_once(
        package / "Cargo.toml",
        'solidcraft-engine = { workspace = true }',
        'cad-values = { workspace = true }\n'
        'serde_json = { workspace = true }\n'
        'solidcraft-engine = { workspace = true, features = ["mesh-convert", "cadir", "raytrace-cpu", "bundled-render-library"] }',
    )
    header = 'name = "solidcraft-engine-app"\nversion = "0.71.0"\ndependencies = ['
    old = header + '\n "solidcraft-engine",\n "solidcraft-engine-cam",\n]'
    replace_once(repo / "Cargo.lock", old, header + '\n "cad-values",\n "serde_json",'
                 '\n "solidcraft-engine",\n "solidcraft-engine-cam",\n]')
    binary.parent.mkdir(exist_ok=True)
    shutil.copyfile(Path(__file__).with_name("worker.rs"), binary)
    support = binary.parent / "folio"
    support.mkdir()
    for name in ("loading.rs", "display.rs", "updates.rs"):
        shutil.copyfile(Path(__file__).with_name("folio") / name, support / name)
    engine = repo / "crates" / "engine" / "src"
    replace_once(engine / "lib.rs", "pub mod thumbnail;", "pub mod thumbnail;\npub mod folio_preview;")
    replace_once(
        engine / "cmd" / "file.rs",
        "let thumbnail = cache.then(|| crate::thumbnail::png(self)).flatten();",
        "let thumbnail = cache.then(|| crate::thumbnail::png(self).or_else(|| crate::folio_preview::saved(self))).flatten();",
    )
    shutil.copyfile(Path(__file__).with_name("folio") / "preview.rs", engine / "folio_preview.rs")


if __name__ == "__main__":
    install(Path(sys.argv[1]))

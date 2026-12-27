"""Verify packaged Studio files against the reviewed build, not the staging tree."""
from hashlib import file_digest
import json
from pathlib import Path
import sys

base = Path(sys.argv[1])
manifest = json.loads(Path("vendor/studio.json").read_bytes())["files"]
expected = {Path(k).name: v for k, v in manifest.items() if k.startswith("vendor/studio/")}
# Tauri resolves Linux resources from /usr/lib/<productName>, Windows from
# the directory containing the installed program.
packs = base / "studio" if sys.platform == "win32" else base / "Folio" / "studio"
if len(expected) != 17 or {p.name for p in packs.glob("*.ofw")} != set(expected):
    raise ValueError(f"Expected 17 engines in {packs}. Found {list(base.glob('*/studio'))}")
for name, digest in expected.items():
    with (packs / name).open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Engine mismatch in {name}")
print(f"Verified all {len(expected)} installed engines in {packs}")

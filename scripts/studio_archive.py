"""Build and import one matched Studio data set, without extracting arbitrary ZIP members."""

import argparse
from pathlib import Path
import json
import os
import stat
import subprocess
import tempfile
import zipfile
from release_privacy import MIB, is_link, sha_file, sha, safe_path

ROOT = Path(__file__).resolve().parents[1]
FOLDER = "vendor/studio/"
EVIDENCE = (
    "LICENSE",
    "public/studio/NOTICE.txt",
    "public/studio/runtime-notices.txt",
    "engines/studio/runtime-dependencies.json",
    "vendor/studio.json",
    "engines/studio/sources.json",
    "engines/studio/provenance.json",
)
LIMIT = 96 * MIB


def pack_map(root):
    pins = json.loads((root / "engines/studio/sources.json").read_bytes())
    manifest = json.loads((root / "vendor/studio.json").read_bytes())
    records = {file: value for file, value in manifest["files"].items() if file.startswith(FOLDER)}
    if len(pins) != 17 or set(records) != {FOLDER + key + ".ofw" for key in pins}:
        raise ValueError("Incomplete or unexpected pack manifest")
    if any(not key.isascii() or not key.isalpha() or not key.islower() for key in pins):
        raise ValueError("Unsafe pack identifier")
    return records


def evidence(root):
    return {n: sha_file(root / n) for n in EVIDENCE}


def write_archive(root, destination):
    records = {**pack_map(root), **evidence(root)}
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_STORED) as archive:
        for name, expected in sorted(records.items()):
            source = root / name
            if is_link(source) or not source.is_file() or source.stat().st_size > LIMIT:
                raise ValueError("Unexpected Studio file: " + name)
            data = source.read_bytes()
            if sha(data) != expected:
                raise ValueError("Studio input changed during packaging: " + name)
            item = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(item, data)


def validate_archive(path, records, stage=None):
    if path.stat().st_size > 512 * MIB:
        raise ValueError("Studio archive too large")
    with zipfile.ZipFile(path) as source:
        if len(source.infolist()) != len(records) or set(source.namelist()) != set(records):
            raise ValueError("Archive members differ from the pinned Studio release")
        for file in source.infolist():
            name = file.filename
            safe_path(name)
            if (
                name != file.orig_filename
                or file.file_size > LIMIT
                or file.compress_type != zipfile.ZIP_STORED
                or file.flag_bits & 1
                or stat.S_IFMT(file.external_attr >> 16) != stat.S_IFREG
            ):
                raise ValueError("Unsafe Studio member")
            data = source.read(file)
            if sha(data) != records[name]:
                raise ValueError("Studio release mismatch: " + name)
            if stage and name.startswith(FOLDER):
                with (stage / Path(name).name).open("xb") as f:
                    f.write(data)


def run_check(root):
    subprocess.run(["node", "scripts/prepare-studio.mjs", "--full"], cwd=root, check=True)


def install(root, path):
    folder = root / FOLDER
    if is_link(folder) or is_link(folder.parent) or not folder.is_dir():
        raise ValueError("Invalid Studio destination")
    pack = pack_map(root)
    with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".studio-import-") as work:
        stage = Path(work)
        validate_archive(path, {**pack, **evidence(root)}, stage)
        # Validate everything before creating a file. Hard links are exclusive and keep
        # rollback from removing a different file installed by another process.
        for name, expected in pack.items():
            dst = root / name
            if is_link(dst) or (dst.exists() and (not dst.is_file() or sha_file(dst) != expected)):
                raise ValueError("Existing Studio data differs. Use a clean checkout: " + name)
        created = []
        try:
            for name in sorted(pack):
                dst = root / name
                if dst.exists():
                    continue
                staged = stage / dst.name
                os.link(staged, dst)
                created.append((dst, staged))
            run_check(root)
        except BaseException:
            for dst, staged in created:
                if not is_link(dst) and dst.exists() and dst.samefile(staged):
                    dst.unlink()
            raise
        print(
            f"Studio verified. Added {len(created)} of {len(pack)} packs. Rebuild or restart the dev server."
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["install"])
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    install(ROOT, args.archive.resolve(strict=True))

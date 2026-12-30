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
BETA_MANIFEST = "engines/studio/compatibility/beta-1.json"
BETA_DIGEST = "467edfd6e5f4318a033fb693170a1702af5dadd03cc0c6920394380193573277"
BETA_ZIP = "bd277309a975d204a21453f4e6506a30fab211dc24397009f255e4e909a92059"


def beta_manifest(root):
    file = root / BETA_MANIFEST
    if is_link(file) or sha_file(file) != BETA_DIGEST:
        raise ValueError("Unexpected archived Studio manifest")
    return file


def installed_manifest(root, folder):
    """Match the installed release as a unit. Never add per-file exceptions."""
    solid = folder / "solid.ofw"
    if solid.is_file() and solid.stat().st_size == 70_115_351 and (root / BETA_MANIFEST).is_file():
        old = beta_manifest(root)
        if sha_file(solid) == json.loads(old.read_bytes())["files"][FOLDER + "solid.ofw"]:
            return old
    return root / "vendor/studio.json"


def pack_map(root, manifest_path=None):
    pins = json.loads((root / "engines/studio/sources.json").read_bytes())
    manifest = json.loads((manifest_path or root / "vendor/studio.json").read_bytes())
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
    # Only the original, byte-identical public ZIP can choose the beta
    # inventory. Its contents must still pass every ordinary member check.
    records = evidence(root)
    archived = (records["vendor/studio.json"] != BETA_DIGEST and path.stat().st_size == 398_450_992
                and sha_file(path) == BETA_ZIP)
    if archived:
        records["vendor/studio.json"] = BETA_DIGEST
    pack = pack_map(root, beta_manifest(root) if archived else None)
    with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".studio-import-") as work:
        stage = Path(work)
        validate_archive(path, {**pack, **records}, stage)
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

"""Catalog Rust runtime crates selected by the Studio WASM builds.

Use the same CARGO_HOME, Cargo version and adapted checkouts as rebuild-studio.
Only reads locked runtime graphs. No registry request or installation is made.
Version and license evidence is not a legal clearance or a native-app SBOM.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from hashlib import sha256
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile
import tomllib

BASE = Path(__file__).resolve().parent
DEPS = BASE / "dependencies"
NOTICE = BASE.parents[1] / "public/studio/runtime-notices.txt"
CATALOG = BASE / "runtime-dependencies.json"
PINS = json.loads((BASE / "sources.json").read_bytes())
CAD = "468b9d8e317755209020d5d3f2f1c8a76210c47f"
CAD_ARCHIVE = "acadrust-" + CAD[:7] + ".tar.gz"
TARGET = "wasm32-unknown-unknown"
LICENSE_FILE = re.compile(r"^(?:licen[cs]e|unlicense|copyright|copying|notice|ofl|ufl)(?:[-_.]|$)", re.I)
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
CRATE = re.compile(r"([a-zA-Z0-9_.-]+) v([a-zA-Z0-9.+-]+)(?: \((.+)\))?")


def digest(data: bytes) -> str:
    return sha256(data).hexdigest()


def review(ok, what):
    if not ok:
        raise ValueError("Review the Studio runtime inventory for " + str(what))


def attribution(name: str) -> bool:
    path = PurePosixPath(name)
    if path.parent.name == "fonts" and path.name in {"Hack-Regular.txt", "egui-icons.txt", "emoji-icon-font-mit-license.txt"}:
        return True
    return bool(LICENSE_FILE.match(path.name)) or (
        path.parent.name.upper() == "LICENSES" and path.suffix.lower() in {".md", ".txt"}
    )


def text_files(data: bytes):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            path = member.name.partition("/")[2]
            if member.isfile() and attribution(path):
                review(member.size < 1024 * 1024, path)
                yield path, archive.extractfile(member).read()


def graph(repo, engine):
    """A cargo tree includes local workspace paths. Only store portable identifiers."""
    package = "anicraft" if engine == "ani" else engine + "craft-web"
    args = [
        "cargo", "tree", "--locked", "--offline", "-p", package,
        "--target", TARGET, "--edges", "normal,no-proc-macro", "--prefix", "none",
        "--format", "{p}",
    ]
    result = subprocess.run(args, cwd=repo, stdout=subprocess.PIPE, check=True)
    for line in sorted({row.removesuffix(" (*)") for row in result.stdout.decode().splitlines()}):
        match = CRATE.fullmatch(line)
        review(match, engine + " package format")
        yield match.groups()


def registry_data(home: Path, filename: str, checksum: str):
    for path in sorted((home / "registry/cache").glob("index.crates.io-*/" + filename)):
        if path.is_file():
            data = path.read_bytes()
            if digest(data) == checksum:
                return data
    raise ValueError("Missing verified Cargo cache entry for " + filename)


def package_id(name, version):
    return f"{name}-{version}"


def generate(repos: Path, cargo_home: Path, write: bool):
    extra = json.loads((DEPS / "additional-notices.json").read_bytes())
    git = json.loads((BASE / "provenance.json").read_bytes())["dependencies"]
    selections = defaultdict(set)
    registry = {}
    engines = {}
    vendored = {}
    texts = {}
    materials = {}

    def register(data: bytes):
        text = data.decode("utf-8-sig").strip()
        review(text and "\0" not in text, "attribution text")
        key = digest(text.encode())
        texts[key] = text
        return key

    def evidence(paths):
        return {name: register(data) for name, data in sorted(paths)}

    for key, text in extra["texts"].items():
        review(key == register(text.encode()), key)

    for engine, pin in sorted(PINS.items()):
        repo = (repos / engine).resolve(strict=True)
        rev = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo).decode().strip()
        review(pin["revision"] == rev, engine + " source")
        lock = (repo / "Cargo.lock").read_bytes()
        index = {
            (item["name"], item["version"]): item["checksum"]
            for item in tomllib.loads(lock.decode())["package"] if item.get("source") == REGISTRY
        }
        origins = set()
        engines[engine] = {
            "revision": rev, "lockSha256": digest(lock),
            "patchSha256": digest((DEPS / (engine + ".patch")).read_bytes()),
        }
        for name, version, origin in graph(repo, engine):
            key = package_id(name, version)
            if origin is None:
                checksum = index[(name, version)]
                selections[key].add(engine)
                entry = {"name": name, "version": version, "sha256": checksum}
                review(registry.setdefault(key, entry) == entry, key)
                continue
            if origin.startswith("https://"):
                prefix = origin.rsplit("#", 1)[-1]
                matches = [ref for ref in git if ref.startswith(prefix)]
                review(len(prefix) >= 7 and len(matches) == 1, key + " Git pin")
                origins.add(matches[0])
                continue
            path = Path(origin).resolve(strict=True)
            relative = path.relative_to(repo).as_posix()
            if not relative.startswith("vendor/"):
                continue
            spec = tomllib.loads((path / "Cargo.toml").read_text(encoding="utf-8"))["package"]
            files = evidence(
                (p.relative_to(path).as_posix(), p.read_bytes())
                for p in path.rglob("*") if p.is_file() and attribution(p.as_posix())
            )
            license_spec = spec["license"]
            if relative.startswith("vendor/egui/crates/"):
                # The vendored egui crates share the workspace's license.
                # epaint_default_fonts also carries per-font notices of its own.
                shared = repo / "vendor/egui"
                if license_spec == {"workspace": True}:
                    manifest = tomllib.loads((shared / "Cargo.toml").read_text(encoding="utf-8"))
                    license_spec = manifest["workspace"]["package"]["license"]
                files.update(evidence(
                    ("vendor/egui/" + text, (shared / text).read_bytes())
                    for text in ("LICENSE-MIT", "LICENSE-APACHE")
                ))
            review(files and isinstance(license_spec, str), key)
            vendored[f"{engine}/{key}"] = {
                "license": license_spec, "path": relative, "notices": files,
                "source": f"https://github.com/{pin['repo']}/tree/{rev}/{relative}",
            }
        engines[engine]["git"] = sorted(origins)

    for key in sorted(registry):
        entry = registry[key]
        filename = key + ".crate"
        data = registry_data(cargo_home, filename, entry["sha256"])
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
            spec = tomllib.loads(archive.extractfile(f"{key}/Cargo.toml").read().decode())["package"]
        review(spec["name"] == entry["name"] and spec["version"] == entry["version"], key)
        entry["license"] = spec["license"]
        entry["engines"] = sorted(selections[key])
        entry["source"] = f"https://static.crates.io/crates/{entry['name']}/{filename}"
        files = evidence(text_files(data))
        if not files:
            upstream = extra["upstream"].get(key, {})
            review(upstream.get("sha256") in texts, key + " license")
            files[upstream["source"]] = upstream["sha256"]
        entry["notices"] = files
        if "MPL-" in entry["license"]:
            materials[filename] = data
    review(CAD in engines["cad"]["git"], "acadrust revision")
    cad_source = (DEPS / "mpl" / CAD_ARCHIVE).read_bytes()
    review(digest(cad_source) == "527095fcbb1c43f342be25889694378760cfe188390c3a8545f7d4b78931cc8c", CAD)
    with tarfile.open(fileobj=io.BytesIO(cad_source), mode="r:gz") as archive:
        paths = ["LICENSE", "THIRD_PARTY_NOTICES.md"]
        cad_text = evidence(
            (name, archive.extractfile("acadrust-" + CAD[:7] + "/" + name).read()) for name in paths
        )
    materials[CAD_ARCHIVE] = cad_source
    vendored["cad/acadrust"] = {
        "license": "MPL-2.0", "source": f"https://github.com/storytold/acadrust/tree/{CAD}",
        "notices": cad_text, "path": "dependencies/mpl/" + CAD_ARCHIVE,
    }
    resolved = {key for entry in [*registry.values(), *vendored.values()] for key in entry["notices"].values()}
    review(set(texts) == resolved, "unreferenced license text")

    def emit(path, data):
        if write:
            path.write_bytes(data)
        else:
            review(path.read_bytes() == data, path.name)

    for name, data in materials.items():
        emit(DEPS / "mpl" / name, data)
    review({p.name for p in (DEPS / "mpl").iterdir() if p.name != ".DS_Store"} == set(materials), "MPL files")

    lines = [
        "Folio Studio • Rust runtime dependencies",
        "The list covers locked normal dependencies for wasm32-unknown-unknown.",
        "Build and test tools are excluded. The companion source tree records the exact",
        "crate versions, checksums, package paths and affected editors in",
        "engines/studio/runtime-dependencies.json. See NOTICE.txt for the pinned Git projects.",
        "The MPL library sources are available under engines/studio/dependencies/mpl/ in",
        "the same Folio source release. Source download URLs are listed below.",
        "",
    ]
    for section, entries in [("Registry packages", registry), ("Embedded and CAD dependencies", vendored)]:
        lines.extend([section, "=" * len(section), ""])
        for key, entry in sorted(entries.items()):
            lines.extend([f"{key} • {entry['license']}", entry["source"]])
            for source, value in entry["notices"].items():
                lines.append(f"  {source}   [{value[:16]}]")
            lines.append("")
    lines.extend(["License and attribution texts", "=============================", ""])
    review(len({k[:16] for k in texts}) == len(texts), "text identifiers")
    for key, text in sorted(texts.items()):
        lines.extend([f"---- [{key[:16]}] ----", text, ""])
    notice = "\n".join(lines).encode()
    emit(NOTICE, notice)
    result = {
        "schema": 1, "target": TARGET, "edges": "normal,no-proc-macro",
        "engines": engines, "registry": registry, "vendored": vendored,
        "noticeSha256": digest(notice), "texts": sorted(texts),
        "mpl": {k: digest(v) for k, v in materials.items()},
    }
    emit(CATALOG, (json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode())
    print(f"Verified {len(engines)} engines, {len(registry)} registry packages, "
          f"{len(vendored)} embedded records, {len(texts)} notices, {len(materials)} MPL sources.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repos", type=Path, help="Directory of adapted repositories used for the build")
    parser.add_argument("--write", action="store_true", help="Refresh the reviewed source inventory")
    args = parser.parse_args()
    generate(args.repos, Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")), args.write)

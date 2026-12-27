"""Reproduce attribution for the exact Cargo target behind the bundled HWP engine."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
import json
import os
import re
import subprocess
import tarfile
import tomllib


TARGET = "wasm32-unknown-unknown"
NOTICE = re.compile(r"^(?:licen[cs]e|copyright|copying|notice|ofl|unlicense)(?:[-_.]|$)", re.I)


# These crates omit the monorepo's license file in the registry tarball.
# Verify the upstream commit in the checksummed .crate before using each copy.
ROOT_NOTICES = {
    "alloc-stdlib-0.3.0": ("0a81fd6928ea3b33c8cd484aa4575d50ffb98012",
                           "c0c56f26d9c051cac4d200c34c84e7ae9aaa853e01a982a1df08b09931e518ae"),
    "taffy-0.14.0": ("77f385683c1d698c91a23a259f87fdddf26925fb",
                     "f97daf1a0124413dccf399a4e6626b4b74acd05282f80b6d64ac82225650b77a"),
}


def bundled_notices(work: Path) -> list[str]:
    files = [
        "assets/fonts/MANIFEST-RHWP-LMM-VariableOutline.txt",
        "assets/fonts/licenses/LatinModernMath-GUST-FONT-LICENSE.txt",
        "assets/fonts/licenses/LPPL-1.3c.txt",
        "assets/licenses/Unicode-3.0.txt",
        "data/font-metrics/nimbus-roman/URW-FONT-NOTICE.txt",
        "licenses/intel-mediasdk/LICENSE",
        "licenses/pdfium/LICENSE",
        "licenses/pdfium/README.md",
        "vendor/rhwp-zune-jpeg/README.ijg",
        "vendor/rhwp-zune-jpeg/RHWP_PATCHES.md",
    ]
    files.extend(sorted(p.relative_to(work).as_posix() for p in (work / "vendor").rglob("*")
                        if p.is_file() and NOTICE.match(p.name)))
    texts = {}
    for name in files:
        text = (work / name).read_text(encoding="utf-8-sig").strip()
        if not text or "\0" in text:
            raise ValueError(f"Invalid notice for {name}")
        texts.setdefault(text, []).append(name)
    result = ["Embedded fonts, data and vendored sources", "========================================", ""]
    for text, names in texts.items():
        result.extend([*names, "", text, ""])
    return result


def runtime_notices(work: Path, env: dict[str, str]) -> bytes:
    home = Path(env.get("CARGO_HOME", Path.home() / ".cargo"))
    lock = (work / "Cargo.lock").read_bytes()
    packages = tomllib.loads(lock.decode())["package"]
    tree = subprocess.check_output(
        ["cargo", "tree", "--offline", "--locked", "-p", "rhwp", "--target", TARGET,
         "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"],
        cwd=work, env=env, text=True, encoding="utf-8",
    )
    selected = set()
    for line in tree.splitlines():
        row = re.fullmatch(r"([\w.-]+) v([\w.+-]+)(?: \(.+\))?(?: \(\*\))?", line)
        if not row:
            raise ValueError("Review RHWP Cargo tree output")
        selected.add(row.groups())

    texts = {}
    local, lines = [], []
    for item in sorted(packages, key=lambda p: (p["name"], p["version"])):
        name, version = item["name"], item["version"]
        if (name, version) not in selected:
            continue
        selected.remove((name, version))
        key = f"{name}-{version}"
        if "source" not in item:
            local.append(key)
            continue
        if item["source"] != "registry+https://github.com/rust-lang/crates.io-index":
            raise ValueError(f"Review RHWP source for {key}")
        for path in sorted((home / "registry/cache").glob(f"index.crates.io-*/{key}.crate")):
            data = path.read_bytes()
            if sha256(data).hexdigest() == item["checksum"]:
                break
        else:
            raise ValueError(f"Missing verified RHWP registry input for {key}")
        notices = []
        with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as tar:
            spec = tomllib.loads(tar.extractfile(key + "/Cargo.toml").read().decode())["package"]
            if (spec["name"], spec["version"]) != (name, version) or "MPL-" in spec["license"]:
                raise ValueError(f"Review source and license for {key}")
            for member in tar:
                label = PurePosixPath(member.name)
                if not member.isfile() or not (NOTICE.match(label.name) or label.parent.name.upper() == "LICENSES"):
                    continue
                # The crate's real NOTICE is at the root. This module stores
                # converter diagnostics. The enclosing crate checksum is pinned.
                if member.name == "office_oxide-0.1.17/src/core/notice.rs":
                    continue
                if member.size > 1024 * 1024 or label.suffix.lower() in {".rs", ".js"}:
                    raise ValueError(f"Review RHWP notice for {member.name}")
                text = tar.extractfile(member).read().decode("utf-8-sig").strip()
                if not text or "\0" in text:
                    raise ValueError(f"Invalid notice for {member.name}")
                digest = sha256(text.encode()).hexdigest()
                texts[digest] = text
                notices.append(f"  {member.name} [{digest[:16]}]")
            if not notices and key in ROOT_NOTICES:
                commit, approved = ROOT_NOTICES[key]
                vcs = json.loads(tar.extractfile(key + "/.cargo_vcs_info.json").read())
                path = Path(__file__).resolve().parents[1] / "vendor/rhwp/source/attribution" / (key + ".txt")
                data = path.read_bytes()
                if vcs["git"]["sha1"] != commit or sha256(data).hexdigest() != approved:
                    raise ValueError(f"Review upstream attribution for {key}")
                text = data.decode("utf-8-sig").strip()
                digest = sha256(text.encode()).hexdigest()
                texts[digest] = text
                notices.append(f"  {spec['repository']}/blob/{commit}/LICENSE [{digest[:16]}]")
        if not notices:
            raise ValueError(f"Missing RHWP notice for {key}")
        lines.extend([f"{key}  {spec['license']}", f"https://static.crates.io/crates/{name}/{key}.crate",
                      f"SHA-256 {item['checksum']}", *sorted(notices), ""])
    if selected or not texts or len(texts) != len({key[:16] for key in texts}):
        raise ValueError("Review RHWP dependency coverage")
    body = [
        "Folio HWP • Rust runtime dependencies",
        f"Selected normal dependencies for {TARGET}, excluding procedural macros and build tools.",
        "Cargo.lock SHA-256 " + sha256(lock).hexdigest(),
        "Local packages included in vendor/rhwp/source/ (see individual notices below)",
        *local, "", *bundled_notices(work), "Registry packages", "=================", "", *lines,
        "License and attribution texts", "=============================", "",
    ]
    for digest, text in sorted(texts.items()):
        body.extend([f"---- [{digest[:16]}] ----", text, ""])
    return "\n".join(body).encode()

"""Check Office and optional Studio build inputs against a local RustSec database.

This is a local release check. It never publishes results or updates the database.
Run it on the builder after fetching all dependencies for the selected targets.
"""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def report_for(lock, database):
    result = subprocess.run(
        [
            "cargo",
            "audit",
            "--no-fetch",
            "--db",
            str(database),
            "--file",
            str(lock),
            "--json",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=lock.parent,
        env={**os.environ, "CARGO_NET_OFFLINE": "true", "CARGO_TERM_COLOR": "never"},
    )
    diagnostic = result.stderr.decode("utf-8", errors="replace")
    if diagnostic:
        print(diagnostic, file=sys.stderr, end="")
    if result.returncode not in (0, 1):
        result.check_returncode()
    # cargo-audit can return valid JSON and exit 0 even when its local index
    # lacks entries for the yanked-version check. Treat that as incomplete.
    if re.search(
        r"^\s*error(?:\[|:)|couldn.t check if the package is yanked",
        diagnostic,
        flags=re.IGNORECASE | re.MULTILINE,
    ):
        raise ValueError(
            "Incomplete audit diagnostics for "
            + lock.parent.name
            + ". Fetch all locked dependencies into the same CARGO_HOME and retry."
        )
    report = json.loads(result.stdout)
    problems = report["vulnerabilities"]
    if (
        bool(result.returncode) != bool(problems["found"])
        or problems["count"] != len(problems["list"])
        or bool(problems["list"]) != bool(problems["found"])
        or not report["database"]["advisory-count"]
        or not report["lockfile"]["dependency-count"]
    ):
        raise ValueError("Incomplete audit result for " + lock.parent.name)
    return report


def studio_packages(folder, engine, inputs):
    # The unmodified upstream workspace may also contain desktop or test apps.
    # Audit the entire lockfile, then identify packages selected by this build.
    lock = folder / "Cargo.lock"
    if sha256(lock.read_bytes()).hexdigest() != inputs["lockSha256"]:
        raise ValueError("Unreviewed Studio lockfile for " + engine)
    package = "anicraft" if engine == "ani" else engine + "craft-web"
    tree = subprocess.check_output(
        [
            "cargo",
            "tree",
            "--locked",
            "--offline",
            "-p",
            package,
            "--target",
            "wasm32-unknown-unknown",
            "--edges",
            "normal,build",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ],
        cwd=folder,
        text=True,
    )
    selected = set()
    for line in tree.splitlines():
        match = re.match(r"^([a-zA-Z0-9_-]+) v(\S+)(?:\s|$)", line)
        if not match:
            raise ValueError("Unknown Cargo output for " + engine)
        selected.add(match.groups())
    if len(selected) < 2 or not any(name == package for name, _ in selected):
        raise ValueError("Missing Studio dependency tree for " + engine)
    return selected


def classify(report, selected=None):
    categories = {
        "vulnerability": report["vulnerabilities"]["list"],
        **report["warnings"],
    }
    for kind, entries in categories.items():
        for row in entries:
            package = row["package"]
            key = package["name"], package["version"]
            advisory = (row.get("advisory") or {}).get("id", "")
            yield selected is None or key in selected, (kind, *key, advisory)


def audit(database, repos):
    findings, outside = defaultdict(set), defaultdict(set)

    def check(name, lock, selected=None):
        for active, item in classify(report_for(lock, database), selected):
            (findings if active else outside)[item].add(name)

    check("desktop/mobile", ROOT / "src-tauri/Cargo.lock")
    check("cli/print", ROOT / "cli/print/Cargo.lock")
    rhwp = runpy.run_path(str(ROOT / "scripts/rebuild-rhwp-core.py"))
    manifest = json.loads(rhwp["MANIFEST"].read_bytes())
    source = rhwp["verify"](manifest, public=False)
    with tempfile.TemporaryDirectory(prefix="officer-audit-") as temp:
        lock = Path(temp) / "Cargo.lock"
        lock.write_bytes(rhwp["verify_lock"](manifest, source))
        check("rhwp", lock)
    if repos:
        catalog = json.loads(
            (ROOT / "engines/studio/runtime-dependencies.json").read_bytes()
        )
        pins = json.loads((ROOT / "engines/studio/sources.json").read_bytes())
        if set(catalog["engines"]) != set(pins) or not pins:
            raise ValueError("Incomplete Studio engine list")
        for name, inputs in sorted(catalog["engines"].items()):
            if not re.fullmatch("[a-z]+", name):
                raise ValueError("Unexpected engine name")
            repo = repos / name
            check(name, repo / "Cargo.lock", studio_packages(repo, name, inputs))
        print(f"Included {len(pins)} Studio WASM build graphs.")
    else:
        print("Base only. Studio engines excluded.")
    print("Selected advisories:", len(findings))
    for key in sorted(findings):
        print(*key, ", ".join(sorted(findings[key])))
    if outside:
        print("Separate lockfile findings outside these WASM builds:", len(outside))
        for key in sorted(outside):
            print("outside", *key, ", ".join(sorted(outside[key])))
    return int(any(key[0] not in {"unmaintained", "notice"} for key in findings))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db", required=True, type=Path, help="Local RustSec advisory-db checkout"
    )
    scope = parser.add_mutually_exclusive_group(required=True)
    scope.add_argument("--base-only", action="store_true")
    scope.add_argument(
        "--studio-repos",
        type=Path,
        help="Adapted Studio repositories, including their lockfiles",
    )
    args = parser.parse_args()
    raise SystemExit(
        audit(
            args.db.resolve(strict=True),
            args.studio_repos.resolve(strict=True) if args.studio_repos else None,
        )
    )

#!/usr/bin/env python3
"""Replay Folio's Linux native UI selection on clean, prepared engine sources."""
import argparse
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PINS = json.loads((ROOT / "engines/studio/sources.json").read_text())
LOCALES = {"en": "en_US.UTF-8", "ko": "ko_KR.UTF-8"}


def check(condition, error):
    if not condition:
        raise ValueError(error)


def catalog():
    matrix = defaultdict(lambda: defaultdict(lambda: defaultdict(dict)))
    identities = set()
    totals = Counter()
    target = None
    for line in (HERE / "cases.txt").read_text().splitlines():
        if line.startswith("#"):
            continue
        if line.startswith("["):
            tool, crate, test_bin = line[1:-1].split("/")
            check(tool in PINS and re.fullmatch(r"[\w-]+/[\w-]+", crate + "/" + test_bin), line)
            target = matrix[tool][crate][test_bin]
            continue
        flags, digest, name = line.split()
        check(target is not None and name not in target and re.fullmatch(r"[\w:]+", name), line)
        if flags == "**":
            check(digest == "+", line)
            totals["extra"] += 1
        else:
            check(re.fullmatch(r"[+xi-][.+-]", flags), line)
            check(re.fullmatch("[a-f0-9]{20}", digest) and digest not in identities, line)
            identities.add(digest)
            totals["historical"] += 1
            totals["repeated"] += flags[1] != "."
            totals["unavailable"] += flags[0] == "x"
            totals["ignored"] += flags[0] == "i"
            totals["failed"] += "-" in flags
        target[name] = (flags, digest)
    check(totals == dict(historical=2066, repeated=86, unavailable=15, ignored=1,
                         failed=172, extra=29), str(totals))
    return matrix


def configure(tool, repo, dest, env):
    for name in ("CRAFT_FONTS_DIR", "CRAFT_FONTS_REQUIRED", "CRAFT_I18N_DIR",
                 "CRAFT_I18N_REQUIRED", "UPDATE_SNAPSHOTS", "RUST_TEST_NOCAPTURE"):
        env.pop(name, None)
    lang = repo.parent / ("lang-" + tool)
    if PINS[tool].get("translations"):
        check(lang.is_dir(), f"Missing prepared language catalog for {tool}")
        env.update(CRAFT_I18N_DIR=str(lang), CRAFT_I18N_REQUIRED="1")
    if tool in {"photo", "pdf"}:
        fonts = dest / "fonts"
        cmd = [sys.executable, "-B", HERE / "debian_fonts.py", "--profile", "full",
               "--out", fonts, "--lang", repo.parent / "lang-pdf"]
        if tool == "photo":
            cmd += ["--photo", "--photo-lang", lang]
        subprocess.run(cmd, check=True)
        env["CRAFT_FONTS_DIR"] = str(fonts)
    if tool in {"grid", "deck"}:
        folder, extra = {"grid": ("engine", "grid_linux_file_access.rs"),
                         "deck": ("ui-egui", "folio_native_locale.rs")}[tool]
        test = repo / "crates" / folder / "tests" / extra
        content = (HERE / extra).read_bytes()
        check(test.resolve().is_relative_to(repo) and not test.is_symlink(), test)
        if not test.exists():
            with test.open("xb") as f:
                f.write(content)
        check(test.read_bytes() == content, f"Different test already exists at {test}")
    overlays = {
        "pdf": ("pdf.validation.patch", "pdf.panels.patch", "pdf.tabs.patch"),
        "photo": ("photo.picker.patch",),
        "texture": ("texture.locale.patch",),
    }
    for overlay in overlays.get(tool, ()):
        cmd = ["patch", "--batch", "--no-backup-if-mismatch", "--fuzz=0",
               "-p1", "-i", HERE / overlay]
        if subprocess.run(cmd + ["--dry-run", "--forward"], cwd=repo, capture_output=True).returncode == 0:
            subprocess.run(cmd + ["--forward"], cwd=repo, check=True)
        else:
            # A repeat run can use the exact overlay already in this disposable tree.
            subprocess.run(cmd + ["--dry-run", "--force", "--reverse"], cwd=repo, check=True)


def compile_tests(folder, groups, env, dest, offline):
    cmd = ["cargo", "--config", 'profile.test.package."*".opt-level=0', "test",
           "--locked", "--no-run", "--message-format=json-render-diagnostics"]
    if folder.parents[1].name == "effect" and os.uname().machine == "aarch64":
        # Keep the workspace's normal dependency optimizations here. With no
        # inlining, the FP16 assembly can escape its CPU-dispatched function.
        cmd[1:1] = ["--config", "profile.test.package.gemm-f16.opt-level=2"]
    if offline:
        cmd.append("--offline")
    for group in groups:
        cmd += ["--lib"] if group == "lib" else ["--test", group]
    with (dest / (folder.name + "-build.log")).open("w") as log:
        built = subprocess.run(cmd, cwd=folder, env=env, stdout=subprocess.PIPE, stderr=log)
        built.check_returncode()
    products = {}
    for line in built.stdout.splitlines():
        obj = json.loads(line)
        if obj.get("reason") != "compiler-artifact" or not obj.get("executable"):
            continue
        if not obj["profile"]["test"] or Path(obj["manifest_path"]).parent != folder:
            continue
        target = obj["target"]
        name = "lib" if "lib" in target["kind"] else target["name"]
        if name in groups:
            check(name not in products, f"Duplicate target {folder.name}/{name}")
            products[name] = obj["executable"]
    check(set(products) == set(groups), f"Missing test targets for {folder.name}")
    return products


def execute(exe, names, folder, env, log, timeout):
    started = time.monotonic()
    cmd = [exe, "--test-threads=1", "--show-output", "--exact", "--color=never", *names]
    if "panel_snapshots::every_panel_matches_its_snapshot" in names:
        cmd.insert(1, "--include-ignored")
    with log.open("wb") as output:
        child = subprocess.Popen(cmd, cwd=folder, env=env, stdin=subprocess.DEVNULL,
                                 stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            rc = child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            raise
    raw = log.read_text(errors="replace")
    rows = re.findall(r"^test ([\w:]+) \.\.\. (ok|FAILED|ignored)\b", raw, re.M)
    check(rc in {0, 101} and Counter(x for x, _ in rows) == Counter(names), f"Incomplete run in {log}")
    check((rc == 0) == all(status != "FAILED" for _, status in rows), f"Unexpected exit in {log}")
    # A Rust test that returned early for a missing font or language is not a pass.
    skipped = set()
    for name, body in re.findall(r"^---- ([\w:]+) stdout ----\n(.*?)(?=^---- |\Z)", raw, re.M | re.S):
        if re.search(r"^\s*skipping\b", body, re.I | re.M):
            skipped.add(name)
    print(log.name, f"{time.monotonic() - started:.1f}s", Counter(v for _, v in rows), flush=True)
    return {name: "skipped" if name in skipped and state == "ok" else state for name, state in rows}


def run_group(exe, cases, folder, env, dest, key, timeout):
    listing = subprocess.check_output([exe, "--list"], env=env, cwd=folder, text=True)
    names = {line[:-6] for line in listing.splitlines() if line.endswith(": test")}
    check(names, f"No tests in {key}")
    results = []
    for offset, (language, locale) in enumerate(LOCALES.items()):
        active = {name: value for name, value in cases.items() if value[0][offset] != "."}
        planned = []
        for name, (flags, _) in active.items():
            if flags[offset] == "x":
                check(not any(n == name or n.endswith("::" + name) for n in names),
                      f"Previously unavailable test found, review its target: {name}")
            else:
                check(name in names, f"Missing {key}/{name}")
                planned.append(name)
        current = dict(env, LANG=locale, LC_ALL=locale, LANGUAGE=language, FOLIO_EXPECT_LANGUAGE=language)
        seen = {}
        for start in range(0, len(planned), 80):
            part = planned[start:start + 80]
            log = dest / f"{key}-{language}-{start // 80}.log"
            seen.update(execute(exe, part, folder, current, log, timeout))
        for name, (flags, digest) in active.items():
            status = seen.get(name, "unavailable")
            expected = "unavailable" if flags[offset] == "x" else "ok"
            results.append(dict(target=key, name=name, case=digest, language=language,
                                original=flags[offset], status=status, expected=expected))
    return results


def replay(args, matrix, tool):
    repo = (args.work / "repos" / tool).resolve(strict=True)
    check(repo.parent == args.work / "repos" and repo.name == tool, "Unsafe engine root")
    dest = args.out / tool
    dest.mkdir()
    home = dest / "home"
    home.mkdir()
    env = dict(os.environ)
    env["RUSTUP_TOOLCHAIN"] = "1.100.0"
    env.setdefault("CARGO_TARGET_DIR", str(args.work / "targets"))
    env.setdefault("CARGO_BUILD_JOBS", "3")
    env.update(CARGO_PROFILE_TEST_DEBUG="0", CARGO_INCREMENTAL="0", CARGO_PROFILE_TEST_OPT_LEVEL="0",
               CARGO_PROFILE_DEV_DEBUG="0", PYTHONDONTWRITEBYTECODE="1")
    if tool == "grid":
        # Keep the workspace's development optimization for the formula parser.
        # Forcing opt-level 0 exhausts a default worker stack on deeply nested
        # names; do not enlarge the stack or omit the stack-size regression.
        env["CARGO_PROFILE_TEST_OPT_LEVEL"] = "1"
    configure(tool, repo, dest, env)
    results = []
    for crate, groups in matrix[tool].items():
        folder = repo / "crates" / crate
        products = compile_tests(folder, groups, env, dest, args.offline)
        test_env = dict(env, HOME=str(home), XDG_CONFIG_HOME=str(home / ".config"),
                        XDG_DATA_HOME=str(home / ".local/share"), XDG_CACHE_HOME=str(home / ".cache"),
                        LANG=LOCALES["en"], LC_ALL=LOCALES["en"], LANGUAGE="en", RUST_BACKTRACE="0")
        for group, cases in groups.items():
            results.extend(run_group(products[group], cases, folder, test_env, dest,
                                     f"{crate}-{group}", args.timeout))
            (dest / "results.json").write_text(json.dumps(results, indent=1) + "\n")
    print(tool, Counter((r["language"], r["status"]) for r in results), flush=True)
    return [r for r in results if r["status"] != r["expected"]]


def validate_records(tool, crates, rows):
    """Require each scheduled execution exactly once, preserving historical identities."""
    expected = {}
    for crate, groups in crates.items():
        for group, cases in groups.items():
            for name, (flags, digest) in cases.items():
                for language, flag in zip(LOCALES, flags):
                    if flag != ".":
                        key = (f"{crate}-{group}", name, language)
                        check(key not in expected, f"{tool}: ambiguous selection {key}")
                        expected[key] = (digest, flag, "unavailable" if flag == "x" else "ok")
    check(isinstance(rows, list), f"{tool}: expected a result list")
    counts = Counter()
    for row in rows:
        check(isinstance(row, dict), f"{tool}: invalid result")
        key = (row.get("target"), row.get("name"), row.get("language"))
        check(key in expected, f"{tool}: unknown or repeated test {key}")
        digest, flag, status = expected.pop(key)
        check((row.get("case"), row.get("original"), row.get("expected")) == (digest, flag, status),
              f"{tool}: changed selection {key}")
        check(row.get("status") == status, f"{tool}: unexpected result for {key}")
        counts["unavailable" if flag == "x" else "extra" if flag == "*" else "historical"] += 1
    check(not expected, f"{tool}: missing {len(expected)} results")
    return counts


def verify_reports(matrix, selected, directories):
    totals = Counter()
    for tool in selected:
        files = [folder / tool / "results.json" for folder in directories]
        matches = [path for path in files if path.is_file()]
        check(len(matches) == 1, f"{tool}: expected exactly one results.json, found {len(matches)}")
        counts = validate_records(tool, matrix[tool], json.loads(matches[0].read_text(encoding="utf-8")))
        totals.update(counts)
        print(tool, dict(counts))
    print("executions passed:", totals["historical"] + totals["extra"],
          "including supplementary:", totals["extra"], "unavailable:", totals["unavailable"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, help="disposable directory already prepared by rebuild-studio.mjs")
    parser.add_argument("--out", type=Path, help="new results directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify", type=Path, nargs="+", help="verify result directories against the complete selection")
    mode.add_argument("--catalog", action="store_true", help="check the selection without building or running")
    parser.add_argument("--offline", action="store_true", help="require cached Cargo dependency sources")
    parser.add_argument("--only", nargs="+", help="limit to the listed tools")
    parser.add_argument("--timeout", type=int, default=3600, help="seconds per batch of at most 80 tests")
    args = parser.parse_args()
    matrix = catalog()
    selected = args.only or list(matrix)
    check(len(selected) == len(set(selected)) and set(selected) <= set(matrix), "Unknown or duplicate selection")
    if args.verify:
        verify_reports(matrix, selected, args.verify)
        return
    if args.catalog:
        for tool in selected:
            print(tool, sum(len(v) for crate in matrix[tool].values() for v in crate.values()))
        return
    if not args.work or not args.out or args.timeout <= 0:
        parser.error("supply --work, --out and a positive timeout")
    check(sys.platform == "linux" and os.getenv("DISPLAY"), "Use a Linux display or xvfb-run -a")
    args.work = args.work.resolve(strict=True)
    args.out = args.out.absolute()
    check(args.work != ROOT, "Use a separate prepared engine checkout")
    args.out.mkdir()
    failures = []
    for tool in selected:
        for row in replay(args, matrix, tool):
            print(tool, row["target"], row["language"], row["name"], row["status"], file=sys.stderr)
            failures.append(row)
    if failures:
        sys.exit(f"{len(failures)} unexpected results. See {args.out}")


if __name__ == "__main__":
    main()

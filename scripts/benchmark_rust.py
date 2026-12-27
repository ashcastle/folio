"""Repeat the release-mode document benchmarks in fresh processes."""

import argparse
import json
import math
import os
from pathlib import Path
import re
from statistics import median
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CASES = (
    "open",
    "save",
    "save16",
    "savexlsx",
    "scan",
    "utf16",
    "zip",
    "stored",
    "deflated",
    "agent",
)
STUDIO = ("photo", "vector", "solid", "material", "cad", "grid")


def build():
    command = [
        "cargo",
        "test",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--locked",
        "--offline",
        "--release",
        "--no-run",
        "--lib",
        "--message-format=json-render-diagnostics",
    ]
    output = subprocess.check_output(command, cwd=ROOT, encoding="utf-8")
    manifest = ROOT / "src-tauri/Cargo.toml"
    for line in output.splitlines():
        row = json.loads(line)
        if (
            row.get("reason") == "compiler-artifact"
            and row.get("executable")
            and row.get("profile", {}).get("test")
            and Path(row["manifest_path"]).samefile(manifest)
        ):
            return row["executable"]
    raise ValueError("Cargo did not return a native test executable")


def samples(text, case):
    # Only accept complete results from a successful, unfiltered benchmark.
    expected = set(STUDIO if case == "studio" else [case])
    unit, scale = ("us", 1000) if case == "studio" else ("ns", 1_000_000)
    pattern = rf"^OFFICER_(?:IO|PACK) (\w+) .*?samples_{unit}=(\[[\d, ]+\])$"
    found = {}
    for name, raw in re.findall(pattern, text, flags=re.MULTILINE):
        values = json.loads(raw)
        if name not in expected or name in found or len(values) != 9 or min(values) < 0:
            raise ValueError(f"Invalid or duplicate timing samples for {name}")
        found[name] = [value / scale for value in values]
    if found.keys() != expected:
        raise ValueError(f"Incomplete timing data for {case}")
    return found


def run(binary, case, env):
    args = [binary, "io_bench::document_io", "--exact", "--ignored", "--nocapture"]
    timer = Path("/usr/bin/time")
    if sys.platform == "darwin" and timer.exists():
        args = [str(timer), "-l", *args]
    result = subprocess.run(
        args,
        cwd=ROOT,
        capture_output=True,
        encoding="utf-8",
        env={**env, "OFFICER_IO_BENCH": case, "LC_ALL": "C"},
    )
    if result.returncode:
        print(result.stderr, file=sys.stderr)
        raise ValueError(f"{case} failed, no measurements recorded")
    # macOS reports bytes. Avoid conflating the Cargo compiler with test RSS.
    peak = re.search(r"(\d+)\s+maximum resident set size", result.stderr)
    rss = int(peak[1]) / (1024**2) if peak else None
    return samples(result.stdout, case), rss


def summarize(values, peaks):
    ordered = sorted(values)
    return {
        "samples": len(ordered),
        "median_ms": round(median(ordered), 6),
        "p95_ms": round(ordered[math.ceil(len(ordered) * 0.95) - 1], 6),
        "median_peak_mib": round(median(peaks), 1) if peaks else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--rounds",
        type=int,
        default=6,
        help="1-20 processes per case, each with warmup and nine timed runs",
    )
    parser.add_argument(
        "--case",
        choices=CASES,
        action="append",
        help="Include a single built-in case (repeatable)",
    )
    parser.add_argument(
        "--workbook",
        nargs=2,
        metavar=("ORIGINAL", "EDITED"),
        type=Path,
        help="Also compare versions of a local XLSX. Only temporary copies are written.",
    )
    parser.add_argument(
        "--studio", action="store_true", help="Include six installed Studio packs"
    )
    parser.add_argument(
        "--json", action="store_true", help="Write machine-readable results to stdout"
    )
    options = parser.parse_args()
    if not 1 <= options.rounds <= 20:
        parser.error("--rounds must be between 1 and 20")
    env = os.environ.copy()
    cases = list(dict.fromkeys(options.case or CASES))
    if options.workbook:
        for key, path in zip(("BEFORE", "AFTER"), options.workbook):
            if not path.is_file() or path.suffix.lower() != ".xlsx":
                parser.error("--workbook requires two readable .xlsx files")
            env["OFFICER_IO_XLSX_" + key] = str(path.resolve())
        cases.append("workbook")
    if options.studio:
        if any(
            not (ROOT / "vendor/studio" / f"{name}.ofw").is_file() for name in STUDIO
        ):
            parser.error("Install and verify the Studio packs before using --studio")
        cases.append("studio")
    binary = build()
    results = {}
    for case in cases:
        total, peaks = {}, []
        for _ in range(options.rounds):
            timed, rss = run(binary, case, env)
            for name, series in timed.items():
                total.setdefault(name, []).extend(series)
            if rss is not None and case != "studio":
                peaks.append(rss)
        for name, times in total.items():
            # Studio measures several packs in one process. RSS would be ambiguous.
            label = f"studio/{name}" if case == "studio" else name
            results[label] = summarize(times, peaks)
    if options.json:
        print(json.dumps(results, indent=2))
    else:
        print(
            f"{'case':18} {'runs':>5} {'median ms':>12} {'p95 ms':>12} {'peak MiB':>10}"
        )
        for name, stats in results.items():
            rss = stats["median_peak_mib"]
            print(
                f"{name:18} {stats['samples']:5} {stats['median_ms']:12.4f} {stats['p95_ms']:12.4f} {rss if rss is not None else '-':>10}"
            )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))

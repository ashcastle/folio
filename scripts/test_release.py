"""Run offline with npm run test:release. No developer credentials or documents."""

import io
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import runpy
import stat
import struct
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile
from audit_rust import classify, report_for
from benchmark_rust import samples, summarize
from desktop_binary import MAC_MODELER, bundle_architecture, check_mac_build_paths, mac_modeler, required_glibc
from desktop_assets import check_resources
from linux import run_native
from macos.installer_plugins import installer_documents
from public_source import (
    MAX_SIZE,
    RHWP_BINARY,
    add_source_size,
    check_core_pair,
    collect,
    manifest,
    source_charge,
    source_files,
    mode,
    write_source,
    verify_bundle,
    verify_source,
    ANDROID,
    ROOT,
    prepare,
)
from release_privacy import check_bytes, check_filename, safe_path, sha
from rhwp_template import ORIGINAL, check_template
from studio_archive import (
    install,
    pack_map,
    write_archive,
    validate_archive,
    evidence,
    EVIDENCE,
)


def as_zip(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for name, data in files:
            z.writestr(name, data)
    return buffer.getvalue()


class LinuxReplayTests(unittest.TestCase):
    def test_catalog_preserves_historical_locales_and_separate_supplementary_runs(self):
        matrix = run_native.catalog()
        self.assertEqual(set(matrix), {"deck", "design", "effect", "grid", "light", "pdf", "photo", "texture"})
        cases = [flags for crates in matrix.values() for groups in crates.values()
                 for entries in groups.values() for flags, _ in entries.values()]
        self.assertEqual(len(cases), 2066 + 29)
        self.assertEqual(sum(f[0] == "-" for f in cases), 155)
        self.assertEqual(sum(f[1] == "-" for f in cases), 24)
        self.assertEqual(sum(f == "+-" for f in cases), 17)
        self.assertEqual(sum(c not in ".x*" for f in cases for c in f), 2137)

    def test_replay_rejects_skips_incomplete_runs_and_relabelled_results(self):
        cases = {"engine": {"it": {"old": ("-+", "one"), "new": ("**", "+"), "absent": ("x.", "two")}}}
        rows = [
            dict(target="engine-it", language=locale, name=name, original=flag, case=identity,
                 expected=result, status=result)
            for locale, name, flag, identity, result in [
                ("en", "old", "-", "one", "ok"), ("ko", "old", "+", "one", "ok"),
                ("en", "new", "*", "+", "ok"), ("ko", "new", "*", "+", "ok"),
                ("en", "absent", "x", "two", "unavailable"),
            ]
        ]
        check = lambda data: run_native.validate_records("sample", cases, data)
        self.assertEqual(check(rows), dict(historical=2, extra=2, unavailable=1))
        for data in (rows[:-1], rows + rows[:1], rows[1:] + rows[1:2], rows[:-1] + [dict(rows[-1], status="ok")]):
            with self.assertRaises(ValueError):
                check(data)
        for change in (dict(case="+"), dict(original="+"), dict(target="other"), dict(language="ko"),
                       dict(status="ignored"), dict(status="FAILED", expected="FAILED"), dict(status="skipped")):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check([dict(rows[0], **change)] + rows[1:])


class SourceTests(unittest.TestCase):
    def test_source_allowlist_survives_gitignore_on_case_sensitive_and_insensitive_hosts(self):
        # Use a disposable index even in exported trees and prior to the first git init.
        paths = source_files(ROOT)
        names = ("\0".join(paths) + "\0").encode()
        env = {k:v for k,v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
        with tempfile.TemporaryDirectory() as gitdir:
            subprocess.run(["git", "init", "--bare", "-q", gitdir], check=True, env=env)
            for ignore_case in ("false", "true"):
                with self.subTest(ignore_case=ignore_case):
                    result = subprocess.run(
                        ["git", f"--git-dir={gitdir}", f"--work-tree={ROOT}",
                         "-c", f"core.ignoreCase={ignore_case}", "-c", f"core.excludesFile={os.devnull}",
                         "check-ignore", "--no-index", "-z", "--stdin"],
                        cwd=ROOT, env=env, input=names, capture_output=True,
                    )
                    self.assertEqual(result.returncode, 1, result.stderr or result.stdout[:500])
                    self.assertFalse(result.stdout)

    def test_source_size_limit_is_inclusive_and_only_the_pinned_binary_is_exempt(self):
        self.assertEqual(MAX_SIZE, 85 * 1024 * 1024)
        self.assertEqual(add_source_size(MAX_SIZE - 1, "src/main.ts", 1), MAX_SIZE)
        self.assertEqual(add_source_size(MAX_SIZE, RHWP_BINARY, 1), MAX_SIZE)
        for path in ("src/main.ts", "src/rhwp_bg.wasm", "docs/SOURCE_MANIFEST.json"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "growth"):
                add_source_size(MAX_SIZE, path, 1)

    def test_tree_and_archive_share_the_budget_and_manifest_space_is_separate(self):
        paths = ["index.html", ANDROID + "gradle/wrapper/gradle-wrapper.properties"]
        limit = sum((ROOT / name).stat().st_size for name in paths)
        tag = "1.0.0"
        with (
            tempfile.TemporaryDirectory() as d,
            patch("public_source.source_files", return_value=paths),
            patch("public_source.REQUIRED", set(paths)),
            patch("sys.stdout", new=io.StringIO()),
        ):
            archive = Path(d) / "source.tar.gz"
            with patch("public_source.MAX_SIZE", limit):
                entries = collect(ROOT)
                write_source(ROOT, archive, tag, entries)
                manifest_limit = len(manifest(tag, entries))
                with patch("public_source.MAX_MANIFEST_SIZE", manifest_limit):
                    self.assertEqual(verify_source(archive, tag), entries)
                with (
                    patch("public_source.MAX_MANIFEST_SIZE", manifest_limit - 1),
                    self.assertRaisesRegex(ValueError, "Oversized source manifest"),
                ):
                    verify_source(archive, tag)
            with patch("public_source.MAX_SIZE", limit - 1):
                with self.assertRaisesRegex(ValueError, "growth"):
                    collect(ROOT)
                with self.assertRaisesRegex(ValueError, "growth"):
                    verify_source(archive, tag)

    def test_native_patches_preserve_reviewed_lock_with_git_autocrlf(self):
        core = runpy.run_path(str(ROOT / "scripts/rebuild-rhwp-core.py"))
        manifest = json.loads(core["MANIFEST"].read_bytes())
        config = dict(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.autocrlf", GIT_CONFIG_VALUE_0="true")
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, config):
            work = Path(temp)
            with tarfile.open(core["BASE"] / "source" / manifest["archive"]) as archive:
                archive.extractall(work, filter="data")
            lock = work / "Cargo.lock"
            original = lock.read_bytes()
            for name, _ in core["PATCHES"]:
                core["apply_patch"](work, core["BASE"] / "patches" / name)
            self.assertEqual(lock.read_bytes(), core["verify_lock"](manifest, original))

    def test_studio_native_checkout_preserves_pins_with_text_auto_and_windows_eol(self):
        # A real local upstream with WordCraft's attributes. No network access.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            src = root / 'repos/word'
            src.mkdir(parents=True)

            def git(*args):
                return subprocess.check_output(
                    ['git', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf',
                     '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
                     '-C', str(src), *args], text=True).strip()

            files = {'Cargo.toml': b'[workspace]\nmembers = []\n',
                     'Cargo.lock': b'version = 4\n', 'LICENSE': b'Fixture\n'}
            git('init', '-q', '--template=')
            (src / '.gitattributes').write_bytes(b'* text=auto\n')
            for name, data in files.items():
                (src / name).write_bytes(data)
            git('add', '.')
            git('commit', '--no-gpg-sign', '-qm', 'Fixture')
            entry = dict(repo='storytold/wordcraft', revision=git('rev-parse', 'HEAD'),
                         cargoSha256=sha(files['Cargo.toml']), lockSha256=sha(files['Cargo.lock']),
                         license=dict(path='LICENSE', sha256=sha(files['LICENSE'])))
            script = root / 'scripts/prepare-studio-native.py'
            script.parent.mkdir()
            script.write_bytes((ROOT / 'scripts' / script.name).read_bytes())
            pins = root / 'engines/studio/provenance.json'
            pins.parent.mkdir(parents=True)
            pins.write_text(json.dumps(dict(inputs=dict(word=entry))), encoding='utf-8')
            module = runpy.run_path(str(script))
            module['OUT'].mkdir(parents=True)
            with patch.dict(os.environ, FOLIO_ENGINE_SOURCES=str(src.parent), GIT_CONFIG_COUNT='2',
                            GIT_CONFIG_KEY_0='core.autocrlf', GIT_CONFIG_VALUE_0='true',
                            GIT_CONFIG_KEY_1='core.eol', GIT_CONFIG_VALUE_1='crlf'):
                module['prepare']('word')
            for name, data in files.items():
                self.assertEqual((module['OUT'] / 'word' / name).read_bytes(), data)

    def test_rhwp_profile_matches_the_rebuilt_archive(self):
        archive = "vendor/rhwp/source/rhwp-d531bd372-core.tar.gz"
        member = "vendor/rhwp-pdf-import-backend/src/compliance/srgb_profile_placeholder.bin"
        with tarfile.open(ROOT / archive) as source:
            profile = source.extractfile(member).read()
        check_bytes(archive + "!" + member, profile)
        with self.assertRaisesRegex(ValueError, "Review updated upstream fixture"):
            check_bytes(archive + "!" + member, profile + b"x")

    def test_only_the_reviewed_rhwp_binary_has_a_separate_size_budget(self):
        mib = 1024 * 1024
        self.assertEqual(source_charge(RHWP_BINARY, 30 * mib), 0)
        self.assertEqual(source_charge("src/main.ts", 4), 4)
        for path in (RHWP_BINARY.upper(), "rhwp_bg.wasm", "src/another.wasm"):
            with self.assertRaises(ValueError):
                source_charge(path, 24 * mib + 1)
        for size in (-1, 32 * mib + 1):
            with self.assertRaises(ValueError):
                source_charge(RHWP_BINARY, size)
        entries = [{"path": RHWP_BINARY, "sha256": sha(b"binary")}]
        metadata = json.dumps({"artifacts": {"rhwp_bg.wasm": sha(b"binary")}})
        check_core_pair(entries, metadata)
        for mismatch in (None, metadata.replace(sha(b"binary"), sha(b"stale"))):
            with self.assertRaises(ValueError):
                check_core_pair(entries, mismatch)

    def test_rust_benchmark_checks_units_and_incomplete_runs(self):
        line = "OFFICER_IO open median_us=1 samples_us=[1] samples_ns=" + str(
            [1250] * 9
        )
        self.assertEqual(samples(line, "open"), {"open": [0.00125] * 9})
        for invalid in (
            "",
            line + "\n" + line,
            line.replace("open", "save"),
            line[:-7] + "]",
        ):
            with self.assertRaises(ValueError):
                samples(invalid, "open")
        packs = "\n".join(
            f"OFFICER_PACK {name} median_us=2000 samples_us=" + str([2000] * 9)
            for name in ("grid", "cad", "photo", "material", "solid", "vector")
        )
        self.assertEqual(samples(packs, "studio")["cad"], [2.0] * 9)
        with self.assertRaises(ValueError):
            samples(packs.splitlines()[0], "studio")
        stats = summarize(list(reversed(range(1, 21))), [14, 30, 17])
        self.assertEqual(
            stats,
            {"samples": 20, "median_ms": 10.5, "p95_ms": 19, "median_peak_mib": 17},
        )
        self.assertIsNone(summarize([1], [])["median_peak_mib"])

    def test_android_binary_shares_do_not_claim_browsers_or_opaque_downloads(self):
        manifest = ET.parse(ROOT / ANDROID / "app/src/main/AndroidManifest.xml")
        android = "{http://schemas.android.com/apk/res/android}"
        generic = {
            "application/octet-stream",
            "application/zip",
            "application/x-zip-compressed",
        }
        typed_view, binary_share, binary_path = False, False, False
        for group in manifest.iter("intent-filter"):
            actions = {item.get(android + "name") for item in group.findall("action")}
            data = group.findall("data")
            schemes = {
                d.get(android + "scheme")
                for d in data
                if android + "scheme" in d.attrib
            }
            types = {
                d.get(android + "mimeType")
                for d in data
                if android + "mimeType" in d.attrib
            }
            self.assertFalse(schemes.intersection({"http", "https"}))
            self.assertFalse(types.intersection({"*/*", "application/*"}))
            if (
                "android.intent.action.SEND" in actions
                and "application/octet-stream" in types
            ):
                self.assertEqual(actions, {"android.intent.action.SEND"})
                binary_share = True
            if not actions.intersection(
                {"android.intent.action.VIEW", "android.intent.action.EDIT"}
            ):
                continue
            self.assertEqual(schemes, {"content"})
            typed_view |= "application/vnd.hancom.hwpx" in types
            if types.intersection(generic):
                # Android only applies paths if both authority and scheme are present.
                self.assertTrue(any(d.get(android + "host") for d in data))
                paths = [
                    d.get(android + "pathPattern")
                    for d in data
                    if android + "pathPattern" in d.attrib
                ]
                self.assertTrue(paths)
                for path in paths:
                    self.assertRegex(
                        path.lower(),
                        r"\\\\\.(pdf|docx|xlsx|pptx|xls|ods|hwp|hwpx|csv|tsv|txt|md|html?)$",
                    )
                binary_path |= "application/octet-stream" in types and any(
                    p.endswith(".hwpx") for p in paths
                )
        self.assertTrue(typed_view and binary_path and binary_share)

    def test_cargo_audit_splits_exact_versions_and_keeps_build_findings(self):
        package = {"name": "sample", "version": "1.3.1"}
        row = {"package": package, "advisory": {"id": "SAMPLE"}}
        report = {"vulnerabilities": {"list": [row]}, "warnings": {"notice": [row]}}
        self.assertEqual(
            list(classify(report, {("sample", "1.3.1")})),
            [
                (True, ("vulnerability", "sample", "1.3.1", "SAMPLE")),
                (True, ("notice", "sample", "1.3.1", "SAMPLE")),
            ],
        )
        self.assertTrue(all(active for active, _ in classify(report)))
        self.assertFalse(
            any(active for active, _ in classify(report, {("sample", "1.3.2")}))
        )

    def test_cargo_audit_does_not_accept_incomplete_evidence(self):
        report = {
            "database": {"advisory-count": 0},
            "lockfile": {"dependency-count": 42},
            "vulnerabilities": {"found": False, "count": 0, "list": []},
            "warnings": {},
        }
        with patch("audit_rust.subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stderr = b""
            run.return_value.stdout = json.dumps(report)
            with self.assertRaises(ValueError):
                report_for(Path("src-tauri/Cargo.lock"), Path("db"))
            self.assertIn("--no-fetch", run.call_args.args[0])
            self.assertEqual(run.call_args.kwargs["env"]["CARGO_NET_OFFLINE"], "true")
            report["database"]["advisory-count"] = 100
            run.return_value.stdout = json.dumps(report)
            self.assertEqual(
                report_for(Path("src-tauri/Cargo.lock"), Path("db")), report
            )
            run.return_value.stderr = (
                b"error: couldn't check if the package is yanked: not found"
            )
            with (
                patch("sys.stderr", new=io.StringIO()),
                self.assertRaisesRegex(ValueError, "CARGO_HOME"),
            ):
                report_for(Path("src-tauri/Cargo.lock"), Path("db"))
            run.return_value.stderr = b""
            report["vulnerabilities"]["found"] = True
            run.return_value.stdout = json.dumps(report)
            with self.assertRaises(ValueError):
                report_for(Path("src-tauri/Cargo.lock"), Path("db"))

    def test_changes_are_limited_to_blank_sources_and_examples(self):
        d = ROOT / "vendor/rhwp/source"
        manifest = json.loads((d / "manifest.json").read_bytes())
        normalized = manifest["metadataNormalization"]["files"]
        self.assertEqual(set(normalized), set(ORIGINAL))
        with tarfile.open(d / manifest["archive"]) as src:
            for name, before in ORIGINAL.items():
                data = src.extractfile(name).read()
                self.assertEqual(
                    normalized[name], dict(original=before, normalized=sha(data))
                )
                check_template(name, data)
                check_bytes(name, data)

    def test_forbidden_files_and_paths(self):
        for file in [
            ".env.local",
            "staging/recent-documents.json",
            "photos/AuthKey_UPLOAD.P8",
            "settings/SECRETS.private.json",
            "docs/oauth-client.json",
            "test/token-store.json",
            "test/mcp.json",
            "config/.dev.vars",
            "local/com.estimate.editor/db/notes.json",
            "mobile/com.estimate.editor.plist",
            "import/googleService-Info.plist",
            "import/secrets.yaml",
            "token.SECRET.JSON",
            "folder/internal.credentials.json",
            "signing/expiry.pk8",
            "signing/archive.P8.txt",
            "examples/development.env",
            "work/id_ecdsa",
            "data/backup.p12.zip",
            "cli/local/CREDENTIALS.toml",
            "work/secret.pem",
            "app/thing.apk",
            "my.jks",
            "a.odt",
            "a.pdf",
            "a.docx",
            "a/key.properties",
            "dir/ID_RSA",
            "credentials.json",
            "db.sqlite",
        ]:
            with self.subTest(file=file), self.assertRaises(ValueError):
                check_filename(file)
        for name in (
            "../escape",
            "/absolute",
            "C:windows",
            "path\\entry",
            "git/.git/index",
            "x//y",
            "x/./y",
            "ignored/CON.md",
            "lpt3",
        ):
            with self.subTest(name=name), self.assertRaises(ValueError):
                safe_path(name)

    def test_detects_binary_and_nested_archive_without_printing_a_secret(self):
        markers = [
            "/" + "Users/" + "example.work" + "/private",
            "/" + "home/" + "tester" + "/input",
            "/" + "root/" + "build",
            "C:" + "\\Users\\" + "case\\private",
            "sk-" + "proj-" + "q" * 44,
            "gh" + "p_" + "q" * 38,
        ]
        for token in markers:
            for encoding in ("utf-8", "utf-16le", "utf-16be"):
                raw = b"\x00asm\x01\x00\x00\x00" + token.encode(encoding) + b"\x00"
                package = as_zip(
                    [("sample.xlsx", as_zip([("xl/sharedStrings.xml", raw)]))]
                )
                for name, buf in [("engine.wasm", raw), ("synthetic.pptx", package)]:
                    with (
                        self.subTest(encoding=encoding, name=name),
                        self.assertRaises(ValueError) as error,
                    ):
                        check_bytes(name, buf)
                    self.assertNotIn(token, str(error.exception))
        check_bytes("engine.wasm", b"\0asm\x01\0\0\0crates/engine/src/home/view.rs")
        check_bytes("tokenizer.rs", b"greek/root/arg")
        with self.assertRaises(ValueError):
            check_bytes("engine.wasm", b"\0asm" + b"/private/" + b"tmp/" + b"checkout")

    def test_upstream_example_does_not_exempt_changed_or_other_members(self):
        from release_privacy import FIXED_EXAMPLES

        for name, (_, example) in FIXED_EXAMPLES.items():
            for candidate in (name, name + ".changed"):
                with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                    check_bytes(candidate, example + b"private")

    def test_unreviewed_subtrees_and_extensionless_data(self):
        for name in [
            "src/.internal/index.ts",
            "src/local",
            "docs/.hidden",
            "src/unreviewed.sql",
        ]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                path = root / name
                path.parent.mkdir(parents=True)
                path.write_bytes(b"test")
                with self.assertRaises(ValueError):
                    source_files(root, [name.split("/")[0]])

    def test_output_must_be_outside_published_source(self):
        with self.assertRaises(ValueError):
            prepare(ROOT / "docs" / "release-output", True)

    def test_review_rejects_extras_at_every_level_and_modified_sources(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            root = folder / "repository"
            name = "src/example.ts"
            file = root / name
            file.parent.mkdir(parents=True)
            file.write_bytes(b"example")
            file.chmod(mode(name))
            entries = [dict(path=name, mode=mode(name), sha256=sha(b"example"), bytes=7)]
            archive = folder / "Folio-1.0.0-source.tar.gz"
            write_source(root, archive, "1.0.0", entries)
            (folder / "SHA256SUMS").write_bytes(
                f"{sha(archive.read_bytes())}  {archive.name}\n".encode()
            )
            with (
                patch("public_source.REQUIRED", {name}),
                patch("public_source.version", return_value="1.0.0"),
                patch("sys.stdout", new=io.StringIO()),
            ):
                verify_bundle(folder)
                for extra in (folder / ".local", file.parent / ".hidden"):
                    extra.write_bytes(b"local")
                    with self.assertRaises(ValueError):
                        verify_bundle(folder)
                    extra.unlink()
                empty = root / "local"
                empty.mkdir()
                with self.assertRaisesRegex(ValueError, "Unlisted"):
                    verify_bundle(folder)
                empty.rmdir()
                file.write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "Staged source changed"):
                    verify_bundle(folder)
                file.unlink()
                with self.assertRaisesRegex(ValueError, "Missing files"):
                    verify_bundle(folder)

    def test_untrusted_archive_and_fixtures(self):
        with self.assertRaises(ValueError):
            check_bytes("a.zip", as_zip([("../file", b"a")]))
        with self.assertRaises(ValueError):
            check_bytes("tests/fixtures/office-tables.docx", as_zip([("benign", b"a")]))
        link = zipfile.ZipInfo("link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        with self.assertRaises(ValueError):
            check_bytes("a.zip", as_zip([(link, b"local")]))
        payload = b"x"
        for _ in range(7):
            payload = as_zip([("next", payload)])
        with self.assertRaises(ValueError):
            check_bytes("deep.zip", payload)

    @unittest.skipIf(
        os.name == "nt", "Windows symlink creation depends on Developer Mode"
    )
    def test_links_at_any_level_are_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "source").mkdir()
            (root / "source/example.ts").write_bytes(b"export {}")
            (root / "redirect").symlink_to(root / "source", target_is_directory=True)
            with self.assertRaises(ValueError):
                source_files(root, ["redirect/example.ts"])
            (root / "source/link.ts").symlink_to(root / "source/example.ts")
            with self.assertRaises(ValueError):
                source_files(root, ["source"])

    def test_deterministic_tar_and_rejection_of_unlisted_files(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            name = ANDROID + "gradlew"
            path = folder / name
            path.parent.mkdir(parents=True)
            path.write_bytes(b"fixture")
            entries = [
                dict(path=name, mode=mode(name), sha256=sha(path.read_bytes()), bytes=7)
            ]
            for idx in range(2):
                os.utime(path, (100000 + idx, 100000 + idx))
                write_source(folder, folder / f"{idx}.tgz", "1.0.0", entries)
            self.assertEqual(
                (folder / "0.tgz").read_bytes(), (folder / "1.tgz").read_bytes()
            )
            with patch("public_source.REQUIRED", {name}):
                self.assertEqual(verify_source(folder / "0.tgz", "1.0.0"), entries)
            with self.assertRaises(ValueError):
                verify_source(folder / "0.tgz", "1.0.0")
            with self.assertRaises(ValueError):
                verify_source(folder / "0.tgz", "9.0.0")
            path.write_bytes(b"changed during staging")
            with self.assertRaises(ValueError):
                write_source(folder, folder / "stale.tgz", "1.0.0", entries)


class DesktopTests(unittest.TestCase):
    def test_3d_window_requires_both_visible_holes_in_the_test_plate(self):
        from linux.check_gpui import plate_has_two_bores
        width, height = 112, 65
        pixels = bytearray([50]) * (width * height)

        def rectangle(x, y, w, h, lightness):
            for row in range(y, y + h):
                start = row * width + x
                pixels[start:start + w] = bytes([lightness]) * w

        self.assertFalse(plate_has_two_bores(pixels, width, height))
        rectangle(12, 12, 80, 44, 205)
        rectangle(22, 22, 6, 4, 90)
        self.assertFalse(plate_has_two_bores(pixels, width, height))
        rectangle(66, 38, 8, 5, 90)
        self.assertTrue(plate_has_two_bores(pixels, width, height))
        rectangle(68, 40, 1, 20, 50)
        self.assertFalse(plate_has_two_bores(pixels, width, height))

    def test_native_worker_rejects_stale_or_invalid_buffers(self):
        spec = importlib.util.spec_from_file_location('model_check', ROOT / 'engines/studio/native-solid/check.py')
        model = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(model)
        payload = dict(bodies=[dict(vertices=1, triangles=1, edges=0)], sketches=[], clouds=[])
        vertex = struct.pack('<3d3f', 0, 0, 0, 1, 0, 0)
        triangle = struct.pack('<4I', 0, 0, 0, 0)
        model.geometry(payload, vertex + triangle)
        with self.assertRaisesRegex(RuntimeError, 'Missing triangle'):
            model.geometry(payload, vertex + struct.pack('<4I', 0, 1, 0, 0))
        with self.assertRaisesRegex(RuntimeError, 'Invalid vertex'):
            model.geometry(payload, struct.pack('<3d3f', float('nan'), 0, 0, 0, 0, 0) + triangle)
        with self.assertRaisesRegex(RuntimeError, 'Unexpected trailing'):
            model.geometry(payload, vertex + triangle + b'x')
        with self.assertRaisesRegex(RuntimeError, 'expected bytes'):
            model.exact(io.BytesIO(vertex), len(vertex) + 1)

    def test_mac_modeler_is_a_matching_private_bundle(self):
        with tempfile.TemporaryDirectory() as temp:
            app = Path(temp) / '한글 폴더/Folio.app'
            contents = app / MAC_MODELER / 'Contents'
            exe = contents / 'MacOS/folio-solid'
            exe.parent.mkdir(parents=True)
            exe.touch()
            versions = dict(CFBundleVersion='20261230.1', CFBundleShortVersionString='0.1.0',
                            LSMinimumSystemVersion='11.0')
            info = dict(versions, CFBundleExecutable='folio-solid', CFBundlePackageType='APPL',
                        CFBundleIdentifier='com.estimate.editor.model', LSBackgroundOnly=True)
            plist = contents / 'Info.plist'
            plist.write_bytes(plistlib.dumps(info))
            self.assertEqual(mac_modeler(app, versions), exe)
            for change in [dict(LSBackgroundOnly=False), dict(CFBundleIdentifier='com.estimate.editor'), dict(CFBundleVersion='1'),
                           dict(CFBundleExecutable='folio-desktop'), dict(LSMinimumSystemVersion='99.0'),
                           dict(CFBundleDocumentTypes=[{'CFBundleTypeExtensions': ['step']}])]:
                with self.subTest(change=change), self.assertRaises(ValueError):
                    plist.write_bytes(plistlib.dumps({**info, **change}))
                    mac_modeler(app, versions)

    def test_universal_audio_input_is_preserved_only_on_the_host_in_both_slices(self):
        check = runpy.run_path(str(ROOT / "scripts/package-universal-mac.py"))["check_audio_input"]
        info = {"NSMicrophoneUsageDescription": "Record a track"}
        executables = {"folio-desktop": Path("host"), "folio-solid": Path("helper")}
        arches = ["arm64", "x86_64"]
        audio = plistlib.dumps({"com.apple.security.device.audio-input": True}).decode()
        slices = {(arch, exe): audio if name == "folio-desktop" else ""
                  for arch in arches for name, exe in executables.items()}

        def read_signature(*args):
            return slices[args[args.index("--arch") + 1], args[-1]]

        with patch.dict(check.__globals__, run=read_signature):
            check(info, executables, arches)
            with self.assertRaisesRegex(ValueError, "usage description"):
                check({}, executables, arches)
            for key, original in slices.items():
                with self.subTest(slice=key), patch.dict(slices, {key: "" if original else audio}):
                    with self.assertRaisesRegex(ValueError, "entitlement"):
                        check(info, executables, arches)

    def test_desktop_projects_registered_as_alternate_handlers(self):
        package = runpy.run_path(str(ROOT / 'scripts/package-desktop.py'))
        custom = {item['mimeType']: item['ext'] for item in package['ASSOCIATIONS']
                  if item.get('mimeType', '').startswith('application/x-folio-')}
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            package['linux_associations'](base)
            share = base / 'usr/share'
            xml = ET.parse(share / 'mime/packages/com.estimate.editor.xml')
            types = (share / 'applications/com.estimate.editor.desktop').read_text(encoding='utf8')
            with patch.dict(package['nsis_script'].__globals__, bundle_architecture=lambda *_: 'x86_64'):
                nsis = package['nsis_script'](base)
            for mime, exts in custom.items():
                glob = xml.findall(f'{{*}}mime-type[@type="{mime}"]/{{*}}glob')
                self.assertCountEqual([g.get('pattern') for g in glob], ['*.' + e for e in exts])
                self.assertIn(mime + ';', types)
                for ext in exts:
                    self.assertIn(f'".{ext}"', nsis)
            self.assertNotIn('".html"', nsis)
            self.assertNotIn('".asm"', nsis)
            self.assertTrue(all(item['rank'] == 'Alternate' for item in package['ASSOCIATIONS']))

    def test_finder_models_do_not_change_installer_document_defaults(self):
        items = json.loads((ROOT / 'native/desktop.json').read_bytes())['fileAssociations']
        types = [{'CFBundleTypeExtensions': item['ext'], 'CFBundleTypeName': item['name']}
                 for item in items]
        info = {'CFBundleDocumentTypes': types}
        self.assertIn('solidcraft', [ext for item in items for ext in item['ext']])
        selected = [item['extension'] for item in installer_documents(info)]
        self.assertCountEqual(selected, 'docx hwp hwpx xlsx xls csv ods tsv doc rtf odt txt pdf pptx ppt odp md'.split())
        for ext in ('HTML', 'DOCX'):
            with self.assertRaises(RuntimeError):
                installer_documents({'CFBundleDocumentTypes': [
                    *types, {'CFBundleTypeExtensions': [ext], 'CFBundleTypeName': 'invalid'}
                ]})
        with self.assertRaises(RuntimeError):
            installer_documents({'CFBundleDocumentTypes': types[1:]})
        with self.assertRaises(RuntimeError):
            installer_documents({**info, 'CFBundleURLTypes': ['http']})

    @patch('sys.platform', 'linux')
    def test_linux_packaging_stages_large_files_on_the_build_volume(self):
        spec = importlib.util.spec_from_file_location('package_desktop', Path(__file__).with_name('package-desktop.py'))
        package = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package)
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(package.scratch_parent('/work/build-1.0', 'linux'), '/work/build-1.0')
            self.assertEqual(package.scratch_parent('/work/build', 'windows'), '/work/build')
            self.assertIsNone(package.scratch_parent('/work/user files', 'linux'))
            self.assertIsNone(package.scratch_parent('/work/%macro', 'linux'))
            os.environ['TMPDIR'] = '/opt/tmp'
            self.assertIsNone(package.scratch_parent('/work/build', 'linux'))

    def test_linux_recognizes_designs_without_claiming_generic_archives(self):
        spec = importlib.util.spec_from_file_location('package_desktop', Path(__file__).with_name('package-desktop.py'))
        package = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package)
        with tempfile.TemporaryDirectory() as folder:
            share = Path(folder) / 'usr/share'
            package.linux_associations(Path(folder))
            desktop = (share / 'applications/com.estimate.editor.desktop').read_text(encoding='utf8')
            self.assertIn('Exec=folio-desktop %F', desktop)
            self.assertNotIn('application/zip', desktop)
            definitions = ET.parse(share / 'mime/packages/com.estimate.editor.xml').getroot()
            patterns = {glob.get('pattern'): item.get('type') for item in definitions
                        for glob in item.findall('{*}glob')}
            self.assertEqual(patterns['*.solidcraft'], 'application/x-solidcraft')
            self.assertEqual(patterns['*.step'], 'model/step')
            self.assertEqual(patterns['*.stp'], 'model/step')
            self.assertNotIn('*.sc', patterns)
            for mime in set(patterns.values()):
                self.assertIn(mime + ';', desktop)

    def test_linux_minimum_covers_both_binaries_and_only_required_versions(self):
        with patch('desktop_binary.subprocess.run') as readelf:
            readelf.side_effect = [
                subprocess.CompletedProcess([], 0, 'Name: GLIBC_2.9  Flags: none\nName: GLIBC_2.34  Flags: none'),
                subprocess.CompletedProcess([], 0, 'Name: GLIBC_2.39  Flags: none\nName: GLIBC_2.41  Flags: WEAK'),
            ]
            self.assertEqual(required_glibc(Path('image')), '2.39')
            self.assertEqual([call.args[0][-1].name for call in readelf.call_args_list], ['folio-desktop', 'folio-solid'])
        with patch('desktop_binary.subprocess.run', return_value=subprocess.CompletedProcess([], 0, '')):
            with self.assertRaisesRegex(ValueError, 'glibc requirements'):
                required_glibc(Path('image'))

    def test_windows_checks_processor_before_install_and_removes_only_its_files(self):
        spec = importlib.util.spec_from_file_location('package_desktop', Path(__file__).with_name('package-desktop.py'))
        package = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package)
        for arm in (False, True):
            with self.subTest(arm=arm), tempfile.TemporaryDirectory() as folder:
                bundle = Path(folder)
                for tool in ('folio-desktop.exe', 'folio-solid.exe'):
                    self.binary(bundle / tool, True, arm)
                script = package.nsis_script(bundle)
                self.assertEqual('Target amd64-unicode' in script, not arm)
                guard = '${IsNativeARM64}' if arm else '${RunningX64}'
                self.assertLess(script.index(guard), script.index('SetOutPath'))
                self.assertIn('SetErrorLevel 1633', script)
                self.assertIn(r'CreateShortcut "$SMPROGRAMS\Folio (GPUI).lnk" "$INSTDIR\folio-desktop.exe"', script)
                self.assertIn(r'CurrentVersion\Uninstall\Folio.GPUI"', script)
                self.assertNotIn(r'CurrentVersion\Uninstall\Folio"', script)
                self.assertNotIn(r'"Software\Folio"', script)
                self.assertNotIn(r'"$SMPROGRAMS\Folio.lnk"', script)
                self.assertNotIn('RMDir /r', script)
                self.assertIn(r'Delete "$INSTDIR\folio-solid.exe"', script)
                self.assertIn(r'\folio-desktop.exe\SupportedTypes" ".solidcraft"', script)

    def test_windows_portable_preserves_folder_and_font_bytes(self):
        spec = importlib.util.spec_from_file_location('package_desktop', Path(__file__).with_name('package-desktop.py'))
        package = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(package)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle = root / 'stage'
            (bundle / 'resources/fonts').mkdir(parents=True)
            output = root / 'out'
            output.mkdir()
            for tool in ('folio-desktop.exe', 'folio-solid.exe'):
                self.binary(bundle / tool, True, True)
            data = b'font' + bytes(range(256))
            (bundle / 'resources/fonts/FolioSans-Regular.ttf').write_bytes(data)
            package.portable_windows(bundle, output, root)
            with zipfile.ZipFile(output / 'Folio-portable.zip') as archive:
                name = 'Folio/resources/fonts/FolioSans-Regular.ttf'
                self.assertEqual(set(archive.namelist()), {'Folio/folio-desktop.exe', 'Folio/folio-solid.exe', name})
                self.assertEqual(archive.read(name), data)
                self.assertEqual(archive.getinfo(name).compress_type, zipfile.ZIP_DEFLATED)

    def test_native_package_rejects_legacy_panels_and_engines(self):
        for entry in ['web/index.html', 'studio/solid.ofw', 'other/script.mjs', 'other/engine.wasm']:
            with self.subTest(entry=entry), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / entry
                path.parent.mkdir()
                path.write_bytes(b'legacy panel')
                with self.assertRaisesRegex(ValueError, 'Unexpected desktop resource'):
                    check_resources(Path(directory))

    def test_mac_path_check_scans_beyond_modeler_constants(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'modeler'
            literals = b'/Users/\\Users\\Windows' + b'/var/folders//appdata/local/temp'
            file.write_bytes(literals * 2)
            check_mac_build_paths(file)
            for prefix in (b'/Users/', b'/private/tmp/', b'/var/folders/'):
                file.write_bytes(literals + prefix + b'checkout/src/lib.rs')
                with self.assertRaisesRegex(ValueError, 'Build paths'):
                    check_mac_build_paths(file)

    @staticmethod
    def binary(path, windows, arm, dll=b'kernel32.dll'):
        data = bytearray(8192 if windows else 1024)
        if windows:
            data[:2] = b"MZ"
            struct.pack_into("<I", data, 60, 64)
            struct.pack_into("<4sH18xH", data, 64, b"PE\0\0", 0xaa64 if arm else 0x8664, 0x20b)
            struct.pack_into('<H12xH', data, 64 + 6, 1, 240)
            struct.pack_into('<II', data, 88 + 32, 4096, 4096)
            struct.pack_into('<I8xII', data, 88 + 108, 16, 0x1000, 40)
            struct.pack_into('<III', data, 88 + 240 + 12, 0x1000, 4096, 4096)
            struct.pack_into('<I', data, 4096 + 12, 0x1040)
            data[4160:4160 + len(dll)] = dll
            # These names can also occur in the file outside the import table.
            struct.pack_into('32s', data, 690, b'Windows.Data.Pdf.dll\0prntvpt.dll')
        else:
            data[:6] = b"\x7fELF\x02\x01"
            struct.pack_into("<H", data, 18, 183 if arm else 62)
        path.write_bytes(data)
        path.chmod(0o755)

    def test_windows_package_requires_page_aligned_images(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            for arm in (False, True):
                for name in ('folio-desktop.exe', 'folio-solid.exe'):
                    for offset in (88 + 32, 88 + 36, 88 + 240 + 12, 88 + 240 + 20):
                        self.binary(base / 'folio-desktop.exe', True, arm)
                        self.binary(base / 'folio-solid.exe', True, arm)
                        with (base / name).open('r+b') as file:
                            file.seek(offset)
                            file.write(struct.pack('<I', 512))
                        with self.assertRaisesRegex(ValueError, '4 KiB page alignment'):
                            bundle_architecture(base, True)

    def test_windows_starts_without_print_components(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            for arm in (False, True):
                for name in ('folio-desktop.exe', 'folio-solid.exe'):
                    for dll in (b'Windows.Data.Pdf.dll', b'PRNTVPT.DLL'):
                        self.binary(base / 'folio-desktop.exe', True, arm)
                        self.binary(base / 'folio-solid.exe', True, arm)
                        self.binary(base / name, True, arm, dll)
                        with self.assertRaisesRegex(ValueError, 'printing DLL required at startup'):
                            bundle_architecture(base, True)

    def test_native_modeler_and_shell_must_target_the_same_cpu(self):
        for windows in (True, False):
            for arm in (True, False):
                with self.subTest(windows=windows, arm=arm), tempfile.TemporaryDirectory() as folder:
                    base = Path(folder)
                    suffix = ".exe" if windows else ""
                    shell = base / ("folio-desktop" + suffix)
                    helper = base / ("folio-solid" + suffix)
                    self.binary(shell, windows, arm)
                    self.binary(helper, windows, arm)
                    self.assertEqual(bundle_architecture(base, windows), "aarch64" if arm else "x86_64")
                    self.binary(helper, windows, not arm)
                    with self.assertRaisesRegex(ValueError, "different CPUs"):
                        bundle_architecture(base, windows)
                    helper.write_bytes(b"missing")
                    with self.assertRaisesRegex(ValueError, "unsupported"):
                        bundle_architecture(base, windows)


class StudioTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.archive = self.root / "studio.zip"
        for name in EVIDENCE:
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b"nonce")
        self.folder = self.root / "vendor/studio"
        self.folder.mkdir()
        pins = json.loads((ROOT / "engines/studio/sources.json").read_bytes())
        (self.root / "engines/studio/sources.json").write_bytes(
            json.dumps(pins).encode()
        )
        self.files = {}
        for name in pins:
            path = "vendor/studio/" + name + ".ofw"
            data = name.encode()
            (self.root / path).write_bytes(data)
            self.files[path] = sha(data)
        (self.root / "vendor/studio.json").write_bytes(
            json.dumps({"files": self.files}).encode()
        )
        write_archive(self.root, self.archive)
        for path in self.files:
            (self.root / path).unlink()

    def test_install_twice_and_protect_changed_files(self):
        with patch("studio_archive.run_check") as check:
            install(self.root, self.archive)
            install(self.root, self.archive)
            self.assertEqual(check.call_count, 2)
        for path, digest in self.files.items():
            self.assertEqual(sha((self.root / path).read_bytes()), digest)
        saved = self.folder / "cad.ofw"
        saved.write_bytes(b"local work")
        with self.assertRaises(ValueError):
            install(self.root, self.archive)
        self.assertEqual(saved.read_bytes(), b"local work")

    def test_rollback_preserves_preexisting_bytes(self):
        saved = self.folder / "cad.ofw"
        saved.write_bytes(b"cad")
        with patch(
            "studio_archive.run_check", side_effect=ValueError("invalid engine")
        ):
            with self.assertRaises(ValueError):
                install(self.root, self.archive)
        self.assertEqual(list(self.folder.iterdir()), [saved])
        self.assertEqual(saved.read_bytes(), b"cad")

    def test_reject_modified_and_unexpected_zip_before_writing(self):
        records = {**pack_map(self.root), **evidence(self.root)}
        validate_archive(self.archive, records)
        with zipfile.ZipFile(self.archive) as z:
            index = z.getinfo("vendor/studio/cad.ofw")
        tampered = self.root / "wrong.zip"
        with (
            zipfile.ZipFile(self.archive) as source,
            zipfile.ZipFile(tampered, "x") as z,
        ):
            for item in source.infolist():
                z.writestr(
                    item,
                    b"bad" if item.filename == index.filename else source.read(item),
                )
        with self.assertRaises(ValueError):
            install(self.root, tampered)
        with zipfile.ZipFile(self.archive, "a") as z:
            z.writestr("../untrusted", b"x")
        with self.assertRaises(ValueError):
            install(self.root, self.archive)
        self.assertFalse(list(self.folder.iterdir()))
        self.assertFalse((self.root / "untrusted").exists())


if __name__ == "__main__":
    unittest.main()

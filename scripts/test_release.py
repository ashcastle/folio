"""Run offline with npm run test:release. No developer credentials or documents."""

import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile
from audit_rust import classify, report_for
from benchmark_rust import samples, summarize
from linux import run_native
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
        self.assertEqual(MAX_SIZE, 84 * 1024 * 1024)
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

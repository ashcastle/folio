"""Reproducible local source review. No Git remote, installer or publishing operation."""

import argparse
import gzip
from io import BytesIO
import json
import os
from pathlib import Path
import re
import tarfile
import tempfile
from unicodedata import normalize
from release_privacy import (
    FIXTURES,
    MIB,
    WRAPPER,
    check_bytes,
    check_filename,
    is_link,
    safe_path,
    sha,
    sha_file,
)
import studio_archive

ROOT = Path(__file__).resolve().parents[1]
ANDROID = "src-tauri/gen/android/"
READMES = ("README.md", "README.ko.md", "README.zh-CN.md", "README.ja.md")
SCOPES = (
    "LICENSE",
    ".gitignore",
    ".gitattributes",
    ".github",
    *READMES,
    "CONTRIBUTING.md",
    "SECURITY.md",
    "CHANGELOG.md",
    "THIRD_PARTY_NOTICES.md",
    "index.html",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "vite.config.ts",
    "src",
    "cli",
    "scripts",
    "engines/studio",
    "native/Cargo.toml",
    "native/build.rs",
    "native/desktop.json",
    "native/examples/preview_pixels.rs",
    "native/patches",
    "native/Cargo.lock",
    "native/art",
    "native/src",
    "spreadsheet",
    "tests",
    "docs",
    "vendor/rhwp",
    "vendor/compliance",
    "vendor/native",
    "vendor/studio.json",
    "vendor/studio/README.md",
    "public/fonts",
    "public/launch-guard.js",
    "public/licenses",
    "public/native",
    "public/document-icon.png",
    "public/document-icon-128.png",
    "public/document-icon-32.png",
    "public/pdfjs/fonts",
    "public/studio",
    "public/third-party/upstream",
    "src-tauri/.gitignore",
    "src-tauri/Cargo.lock",
    "src-tauri/Cargo.toml",
    "src-tauri/build.rs",
    "src-tauri/Info.plist",
    "src-tauri/tauri.conf.json",
    "src-tauri/installer.json",
    "src-tauri/tauri.android.conf.json",
    "src-tauri/src",
    "src-tauri/icons",
    "src-tauri/capabilities",
    *(
        ANDROID + name
        for name in (
            ".gitignore",
            ".editorconfig",
            "build.gradle.kts",
            "gradlew",
            "gradlew.bat",
            "gradle.properties",
            "gradle/wrapper",
            "settings.gradle",
            "buildSrc/build.gradle.kts",
            "buildSrc/src/main",
            "app/.gitignore",
            "app/build.gradle.kts",
            "app/proguard-rules.pro",
            "app/src/main/res",
            "app/src/main/AndroidManifest.xml",
            "app/src/main/java/com/estimate/editor/MainActivity.kt",
            "app/src/main/java/com/estimate/editor/OfficerMobilePlugin.kt",
            "app/src/test/java/com/estimate/editor/OfficerMobilePluginTest.kt",
        )
    ),
)
EXCLUDED = {
    ".DS_Store",
    "node_modules",
    "target",
    "build",
    "dist",
    "outputs",
    "output",
    "coverage",
    ".gradle",
    ".tauri",
    ".idea",
    ".vscode",
    "__pycache__",
    ".cache",
    ".git",
    "jniLibs",
}
REQUIRED = {
    "docs/verification.md",
    "docs/verification-status.md",
    "docs/linux-verification.md",
    "scripts/linux/check_desktop.py",
    "scripts/linux/office_fixtures.py",
    "scripts/linux/sheet_wayland.py",
    "scripts/linux/photo.picker.patch",
    "scripts/linux/texture.locale.patch",
    "scripts/tests/gitignore.test.mjs",
    "scripts/linux/run_native.py",
    "scripts/linux/cases.txt",
    "scripts/linux/debian_fonts.py",
    "scripts/linux/folio_native_locale.rs",
    "scripts/linux/grid_linux_file_access.rs",
    "scripts/linux/pdf.validation.patch",
    "scripts/linux/pdf.panels.patch",
    "scripts/linux/pdf.tabs.patch",
    "docs/verification.en.md",
    *READMES,
    "docs/guide.en.md",
    "docs/guide.ko.md",
    "docs/assets/folio-en.png",
    "scripts/ValidateOpenXml.cs",
    "scripts/check_reference_roundtrip.py",
    "scripts/check_office_roundtrip.py",
    "docs/dependency-checks.md",
    "docs/assets/spreadsheet.png",
    "docs/assets/chart-edit.gif",
    "docs/assets/studio-home.png",
    "docs/assets/gpui-solid.png",
    "vendor/native/glib.json",
    "vendor/native/gpui/gpui_platform_windows-0.3.0.crate",
    "vendor/native/gpui/windows.patch",
    "vendor/native/gpui/README.md",
    "vendor/native/glib-0.18.5/src/variant_iter.rs",
    ".github/workflows/ci.yml",
    ".github/pull_request_template.md",
    "src/main.ts",
    "src/bootstrap.ts",
    "src-tauri/src/lib.rs",
    "src-tauri/src/studio.rs",
    "vendor/rhwp/core/rhwp_bg.wasm",
    "vendor/rhwp/source/manifest.json",
    "vendor/rhwp/RUNTIME-NOTICES.txt",
    "scripts/rhwp_notices.py",
    "src-tauri/src/office_package.rs",
    "public/third-party/upstream/provenance.json",
    "cli/index.js",
    "engines/studio/sources.json",
    "engines/studio/runtime.py",
    "engines/studio/runtime-dependencies.json",
    "engines/studio/dependencies/additional-notices.json",
    "engines/studio/solid-icons.py",
    "engines/studio/dependencies/solid-icons.json",
    "engines/studio/dependencies/FolioKeys.ttf",
    "engines/studio/dependencies/FolioKeys-OFL.txt",
    "scripts/subset-shortcut-font.py",
    "scripts/studio-runtime.mjs",
    "scripts/audit_rust.py",
    "scripts/public_source.py",
    WRAPPER,
    "spreadsheet/src/main.ts",
    "public/studio/NOTICE.txt",
    "public/studio/runtime-notices.txt",
    *FIXTURES,
}
# The native toolbar and editor review added Rust sources, tests and the
# original toolbar SVGs. Keep the same accounting for every shipped byte.
# A 1 MiB increase from the previous limit covers these reviewed additions.
MAX_SIZE = 85 * MIB
# Only the generated archive manifest and the pinned RHWP binary have
# separate budgets. Their unused space cannot be spent on other files.
MAX_MANIFEST_SIZE = 2 * MIB
RHWP_BINARY = "vendor/rhwp/core/rhwp_bg.wasm"
RHWP_MANIFEST = "vendor/rhwp/source/manifest.json"


def source_charge(name, size):
    binary = name == RHWP_BINARY
    if size < 0 or size > (32 if binary else 24) * MIB:
        raise ValueError("Oversized source entry: " + name)
    return 0 if binary else size


def add_source_size(total, name, size):
    total += source_charge(name, size)
    if total > MAX_SIZE:
        raise ValueError("Review unexpected growth of the source tree")
    return total


def check_core_pair(entries, metadata):
    binary = next((entry for entry in entries if entry["path"] == RHWP_BINARY), None)
    if binary is not None:
        expected = json.loads(metadata or b"{}").get("artifacts", {}).get("rhwp_bg.wasm")
        if expected != binary["sha256"]:
            raise ValueError("RHWP binary disagrees with its source manifest")



SOURCE_SUFFIXES = set(
    (
        "py mjs js mts ts tsx css html json svg md txt patch rs swift c h m "
        "toml lock gradle gz crate wasm woff2 xml ico icns plist kt kts pro properties "
        "ttf png hdr jar docx pptx gif yml yaml bat markdown"
    ).split()
)


def version(root):
    pkg = json.loads((root / "package.json").read_bytes())
    tag = pkg["officerRelease"]
    if (
        not re.fullmatch(r"\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?", tag)
        or tag.split("-")[0] != pkg["version"]
        or pkg.get("private") is not True
        or pkg.get("license") != "AGPL-3.0-only"
    ):
        raise ValueError("Check release version, license and npm publication protection")
    return tag


def check_source_name(name):
    check_filename(name)
    path = safe_path(name)
    for index, part in enumerate(path.parts[:-1]):
        if part in EXCLUDED or (part.startswith(".") and (index or part != ".github")):
            raise ValueError("Unapproved source directory: " + name)
    if path.name.startswith(".") and path.name not in {".gitignore", ".gitattributes", ".editorconfig"}:
        raise ValueError("Unreviewed hidden file: " + name)
    if name == "scripts/ValidateOpenXml.cs" or path.suffix.lower()[1:] in SOURCE_SUFFIXES:
        return
    if name.startswith("vendor/native/glib-0.18.5/") and (
        path.name in {"COPYRIGHT", "Cargo.toml.orig"} or path.suffix == ".stderr"
    ):
        return
    if (
        path.name in {"LICENSE", "NOTICE", ".gitignore", ".gitattributes", ".editorconfig"}
        or name == ANDROID + "gradlew"
    ):
        return
    if not re.search(r"[-_]LICENSE(?:-MIT|-APACHE)?$", path.name, re.I):
        raise ValueError("Review new source file type: " + name)


def source_files(root, scopes=SCOPES):
    files = {}

    def visit(path):
        name = path.relative_to(root).as_posix()
        if path.name in EXCLUDED or path.name.startswith("._"):
            return
        if is_link(path):
            raise ValueError("Symbolic link in source tree: " + name)
        if path.is_dir():
            for child in sorted(path.iterdir()):
                visit(child)
            return
        if not path.is_file():
            raise ValueError("Required file missing or irregular: " + name)
        check_source_name(name)
        source_charge(name, path.stat().st_size)
        key = normalize("NFC", name).casefold()
        if key in files:
            raise ValueError("Case or Unicode path conflict: " + name)
        files[key] = name

    for scope in scopes:
        path = root
        for part in safe_path(scope).parts:
            path = path / part
            if is_link(path):
                raise ValueError("Symbolic link in approved root: " + scope)
        visit(path)
    return sorted(files.values())


def validate_scope(paths):
    if missing := REQUIRED.difference(paths):
        raise ValueError("Missing required sources: " + ", ".join(sorted(missing)))
    if any(not any(path == root or path.startswith(root + "/") for root in SCOPES) for path in paths):
        raise ValueError("Unexpected file outside the approved release tree")


def mode(name):
    return 0o755 if name == ANDROID + "gradlew" else 0o644


def collect(root, dest=None):
    paths = source_files(root)
    validate_scope(paths)
    entries = []
    total = 0
    metadata = None
    for name in paths:
        src = root / name
        data = src.read_bytes()
        total = add_source_size(total, name, len(data))
        check_bytes(name, data)
        if dest:
            output = dest / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with output.open("xb") as f:
                f.write(data)
            output.chmod(mode(name))
        entries.append(dict(path=name, bytes=len(data), sha256=sha(data), mode=mode(name)))
        if name == RHWP_MANIFEST:
            metadata = data
    check_core_pair(entries, metadata)
    gradle = root / ANDROID / "gradle/wrapper/gradle-wrapper.properties"
    if (
        "distributionSha256Sum=553c78f50dafcd54d65b9a444649057857469edf836431389695608536d6b746"
        not in gradle.read_text()
    ):
        raise ValueError("Verify the approved Gradle distribution checksum")
    print(
        f"Scanned {len(entries)} source files, {sum(e['bytes'] for e in entries):,} bytes. "
        f"Source budget excluding the RHWP binary: {total:,} of {MAX_SIZE:,} bytes."
    )
    return entries


def manifest(tag, entries):
    return (
        json.dumps(
            dict(schema=1, version=tag, files=entries), ensure_ascii=False, sort_keys=True, indent=2
        )
        + "\n"
    ).encode()


def write_source(folder, dst, tag, entries):
    base = f"Folio-{tag}-source/"
    with (
        dst.open("xb") as raw,
        gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=9) as gz,
    ):
        with tarfile.open(mode="w|", fileobj=gz, format=tarfile.PAX_FORMAT) as tar:

            def append(name, data):
                entry = tarfile.TarInfo(base + name)
                entry.mode = mode(name)
                entry.size = len(data)
                entry.mtime = 0
                tar.addfile(entry, BytesIO(data))

            for record in entries:
                data = (folder / record["path"]).read_bytes()
                if sha(data) != record["sha256"]:
                    raise ValueError("Staging changed during packaging")
                append(record["path"], data)
            append("SOURCE_MANIFEST.json", manifest(tag, entries))


def verify_source(path, tag):
    prefix = f"Folio-{tag}-source/"
    size = 0
    entries = []
    seen = set()
    supplied = metadata = None
    with tarfile.open(path, mode="r|gz") as tar:
        for item in tar:
            name = item.name.removeprefix(prefix)
            key = normalize("NFC", name).casefold()
            if name == "SOURCE_MANIFEST.json":
                if not 0 <= item.size <= MAX_MANIFEST_SIZE:
                    raise ValueError("Oversized source manifest")
            else:
                size = add_source_size(size, name, item.size)
            if (
                not item.name.startswith(prefix)
                or not item.isfile()
                or key in seen
                or len(seen) > 12000
                or item.mode != mode(name)
                or item.mtime
                or item.uid
                or item.gid
                or item.uname
                or item.gname
            ):
                raise ValueError("Unexpected archive member or packaging metadata")
            check_source_name(name)
            seen.add(key)
            with tar.extractfile(item) as item_stream:
                data = item_stream.read()
            if name == RHWP_MANIFEST:
                metadata = data
            if name == "SOURCE_MANIFEST.json":
                supplied = data
            else:
                check_bytes(name, data)
                entries.append(dict(path=name, bytes=len(data), sha256=sha(data), mode=item.mode))
    check_core_pair(entries, metadata)
    names = [row["path"] for row in entries]
    validate_scope(names)
    if not supplied or manifest(tag, entries) != supplied or names != sorted(names):
        raise ValueError("Source manifest mismatch")
    return entries


def verify_staged_tree(root, entries):
    """Check every directory entry, including hidden and empty directories."""
    if is_link(root) or not root.is_dir():
        raise ValueError("Invalid or missing review directory")
    files = {entry["path"]: entry for entry in entries}
    folders = {parent.as_posix() for path in files for parent in safe_path(path).parents}
    pending = [root]
    while pending:
        for path in pending.pop().iterdir():
            name = path.relative_to(root).as_posix()
            if is_link(path):
                raise ValueError("Unexpected link in staged repository")
            if path.is_dir() and name in folders:
                pending.append(path)
                continue
            entry = files.pop(name, None)
            if entry is None or not path.is_file():
                raise ValueError("Unlisted file or folder in staged repository")
            info = path.stat()
            if (
                info.st_size != entry["bytes"]
                or (os.name != "nt" and info.st_mode & 0o7777 != entry["mode"])
                or sha_file(path) != entry["sha256"]
            ):
                raise ValueError("Staged source changed: " + name)
    if files:
        raise ValueError("Missing files in staged repository")


def verify_bundle(folder, expected=None):
    tag = version(ROOT)
    source = f"Folio-{tag}-source.tar.gz"
    studio = f"Folio-Studio-{tag}.zip"
    names = [source] + ([studio] if (folder / studio).exists() else [])
    if is_link(folder) or not folder.is_dir() or {p.name for p in folder.iterdir()} != {
        *names, "SHA256SUMS", "repository"
    }:
        raise ValueError("Review folder must contain only the exact release files and repository/")
    for name in names + ["SHA256SUMS"]:
        if is_link(folder / name) or not (folder / name).is_file():
            raise ValueError("Missing or symbolic release file: " + name)
    checks = "".join(sha_file(folder / name) + "  " + name + "\n" for name in names)
    if (folder / "SHA256SUMS").read_bytes() != checks.encode():
        raise ValueError("Release checksum mismatch")
    entries = verify_source(folder / source, tag)
    if expected is not None and entries != expected:
        raise ValueError("Packaged sources changed")
    reviewed = folder / "repository"
    verify_staged_tree(reviewed, entries)
    if studio in names:
        studio_archive.validate_archive(
            folder / studio, {**studio_archive.pack_map(reviewed), **studio_archive.evidence(reviewed)}
        )
    print("Verified release checksums, source manifest and " + str(len(names)) + " local archive(s).")


def prepare(out, source_only):
    tag = version(ROOT)
    out = out.absolute()
    resolved = out.resolve()
    if resolved.is_relative_to(ROOT) and not resolved.is_relative_to(ROOT / "outputs"):
        raise ValueError("Review artifacts must be under outputs/ or outside the source tree")
    if out.exists() or out.is_symlink():
        raise FileExistsError("Use a new output folder. Existing review artifacts are preserved.")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".officer-review-", dir=out.parent) as temp:
        folder = Path(temp) / "bundle"
        dest = folder / "repository"
        dest.mkdir(parents=True)
        entries = collect(ROOT, dest)
        source = folder / f"Folio-{tag}-source.tar.gz"
        write_source(dest, source, tag, entries)
        archives = [source]
        if not source_only:
            studio = folder / f"Folio-Studio-{tag}.zip"
            studio_archive.write_archive(ROOT, studio)
            archives.append(studio)
        checks = "".join(sha_file(path) + "  " + path.name + "\n" for path in archives)
        (folder / "SHA256SUMS").write_bytes(checks.encode())
        verify_bundle(folder, entries)
        folder.rename(out)
    print("Local review only. Nothing was uploaded.")
    print(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument("--check", action="store_true")
    mode_group.add_argument("--verify", type=Path, metavar="REVIEW_DIRECTORY")
    parser.add_argument("--source-only", action="store_true")
    parser.add_argument("--out", type=Path)
    opts = parser.parse_args()
    if opts.check:
        collect(ROOT)
    elif opts.verify:
        verify_bundle(opts.verify)
    else:
        prepare(opts.out or ROOT / "outputs" / f"Folio-{version(ROOT)}-review", opts.source_only)

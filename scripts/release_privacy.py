"""Offline checks for the approved source tree, including archives, binaries and fixtures."""

import hashlib
import io
from pathlib import Path, PurePosixPath
import re
import stat
import tarfile
import zipfile

MIB = 1024 * 1024
# Do not print the matching bytes. Tests use split literals so the scanner also checks itself.
RULES = {
    "local build path": rb"(?:/Users/|(?<![\w./-])/home/|:[\\/]+Users[\\/]+)[\w. @%+\x80-\xff-]+[\\/]|/private/var/folders/[\w-]+/|(?<![\w./-])[/]root/",
    "private key": rb"-----BEGIN (?:[a-z0-9 ]+ )?PRIVATE KEY-----",
    "access token": rb"\b(?:gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{40,}|sk-(?:proj-|or-v1-)?[a-z0-9_-]{40,}|xox[baprs]-[a-z0-9-]{22,}|AKIA[A-Z0-9]{16}|AIza[a-z0-9_-]{35}|npm_[a-z0-9]{36,})\b",
    "credential URL": rb"(?:https?|postgres(?:ql)?|mysql|mongodb)://[^/\s@:]{1,80}:[^/\s@]{6,120}@(?!localhost|example\.(?:com|org|net))",
    "local document": rb"public/template\.docx|" + ("개발견적서_" + "예시.docx").encode(),
}
PATTERNS = [(reason, re.compile(pattern, re.I)) for reason, pattern in RULES.items()]
# Unmodified third-party sources contain CI caches or a synthetic image path.
# Match the exact archive member and its full digest. Remove only that example
# prefix from the scan, never skip the rest of the file or alter the archive.
_MPL = "engines/studio/dependencies/mpl/"
_XRECORD = _MPL + "acadrust-468b9d8.tar.gz!acadrust-468b9d8/tests/fixtures/xrecord/"
ARCHIVED_FIXTURES = {
    # The 2,576-byte RGB profile compiled by RHWP's PDF converter.
    "vendor/rhwp/source/rhwp-d531bd372-core.tar.gz!"
    "vendor/rhwp-pdf-import-backend/src/compliance/srgb_profile_placeholder.bin":
        "eddaf344b5edea13269e0d20055f335610e5e0b6e33e6e536f2701bc18c5f7d5",
    _XRECORD + "autocad_2027_r2000_databytes.bin": "4b5e2896c1554dfd2c5a44703c59c23a286e3fa5940fc11d7a5c74d5326fdcb2",
    _XRECORD + "autocad_2027_r2018_databytes.bin": "0efa693847eebbb9aeb3c4e12243378750e4d86a1037213e542bb2736baa6806",
}
_TRAVIS = b"/" + b"home/travis/"
FIXED_EXAMPLES = {
    _MPL + "smartstring-1.0.1.crate!smartstring-1.0.1/.travis.yml":
        ("2aa60d26a3d02e342197b73a6351c7b4041afe2d38140582ccd54209705a33b0", _TRAVIS),
    _MPL + "imbl-7.0.2.crate!imbl-7.0.2/.travis.yml":
        ("148c8340bf637260ec16fb05dea8de07db994662cda966cda46e34ac787423cb", _TRAVIS),
    _MPL + "imbl-sized-chunks-0.2.0.crate!imbl-sized-chunks-0.2.0/.travis.yml":
        ("3d5003ecebd42cf34e436485c5d7e9615a276f13c848dfa86d936122193c7eec", _TRAVIS),
    _MPL + "acadrust-468b9d8.tar.gz!acadrust-468b9d8/src/objects/image_definition.rs":
        ("88be1928fd5d429bf9a4a1329e80e30c55bb63e2a0df8cb0da52d27925a5bf61", b"/" + b"home/user/images/photo.tiff"),
}
# The only Office files maintained in this repository are synthetic interoperability tests.
FIXTURES = {
    "tests/fixtures/office-tables.docx": "8153df60cfc1c945e82215ae712d4c728e72b8f566f4f05a6cad2245bde8d451",
    "tests/fixtures/presentation-independent-reference.pptx": "edd1572ce85dc18a8704bd4453e8544ddf8d6ee99b2701cc0fb809c17e3f4b86",
    "tests/fixtures/document-layout-reference.docx": "f480cfd238cb8da39c1b1a655a01901a2559762568cef974669bb4fabb1b6c9c",
}
WRAPPER = "src-tauri/gen/android/gradle/wrapper/gradle-wrapper.jar"
WRAPPER_SHA256 = "497c8c2a7e5031f6aa847f88104aa80a93532ec32ee17bdb8d1d2f67a194a9c7"
BANNED = re.compile(
    r"(\.env(?:\.|$)|^\.envrc(?:\.|$)|^\.dev\.vars(?:\.|$)|^\.npmrc$|^\.netrc$|^\.pypirc$|"
    r"^(?:id_rsa|id_ed25519|id_dsa|id_ecdsa|credentials|password)(?:\.|$)|"
    r"^(?:com\.estimate\.editor(?:\.plist)?|\.auth|test-artifacts|googleservice-info\.plist)$|"
    r"^secrets(?:\..*)?$|\.(?:credentials|secret)\.json$|"
    r"^(?:recent-documents|token-store|tokens?|\.?mcp|client_secret.*|service-account.*|oauth-client.*)\.json$|"
    r"\.(?:p12|pk?8|key|pem|privkey|jks|keystore|pfx)(?:\.(?:zip|bak|old|txt))?$|"
    r"\.(?:backup|bkp|tar\.gz\.sig|zip\.sig|provisionprofile)$|"
    r"^(?:auth\.json|local\.properties|keystore\.properties|key\.properties|google-services\.json)$|"
    r"\.(?:mobileprovision|der|cer|crt|log|sqlite3?|db|bak|tmp|swp|dmg|apk|aab|ipa|pkg|app|exe|so|dll|dylib|bin|ofw|pyc|pyo|tsbuildinfo)$)",
    re.I,
)
DOCUMENT = re.compile(
    r"\.(?:docx?|xlsx?|xlsm|pptx?|pptm|rtf|hwpx?|pdf|od[pts]|csv|tsv|pages|numbers|key|psd|mov|mp4|jpeg|jpg)$",
    re.I,
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def sha_file(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def is_link(path):
    # Junctions can redirect whole directory trees on Windows.
    return path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction())


def safe_path(name):
    parts = name.split("/")
    if (
        not name
        or any(x in ("", ".", "..") or x.endswith((" ", ".")) for x in parts)
        or re.search(r'[\\:\x00-\x1f<>|?*"]', name)
    ):
        raise ValueError("Unsafe or non-portable file name in source material")
    if any(x.casefold() in {".git", ".hg", ".svn"} for x in parts):
        raise ValueError("Unexpected repository metadata")
    if any(re.fullmatch(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", x, re.I) for x in parts):
        raise ValueError("Reserved Windows device name in release material")
    return PurePosixPath(name)


def check_filename(name):
    path = safe_path(name)
    if any(BANNED.search(x) for x in path.parts) or (DOCUMENT.search(name) and name not in FIXTURES):
        raise ValueError("Remove unapproved file from release scope: " + name)
    if name.endswith(".jar") and name != WRAPPER:
        raise ValueError("Unexpected bundled JAR: " + name)


def check_raw(name, data):
    if name in FIXED_EXAMPLES:
        expected, example = FIXED_EXAMPLES[name]
        if sha(data) != expected or example not in data:
            raise ValueError("Review changed upstream fixture in " + name)
        data = data.replace(example, b"EXAMPLE/")
    home = str(Path.home())
    # The rule above checks the root home at a path boundary, even off Linux. In a
    # root-owned builder a plain substring test also matches "greek/root/arg".
    if home != "/root" and len(home) > 3 and any((home + sep).encode() in data for sep in ("/", "\\")):
        raise ValueError("Local build directory in " + name)
    if name.endswith(".wasm") and any(prefix in data for prefix in (b"/tmp/", b"/var/folders/")):
        raise ValueError("Temporary build directory in " + name)
    for reason, rule in PATTERNS:
        if rule.search(data):
            raise ValueError("Possible " + reason + " in " + name)
    # UTF-16/UTF-32 strings in packaged native resources.
    if b"\0" in data:
        compact = data.replace(b"\0", b"")
        for reason, rule in PATTERNS:
            if rule.search(compact):
                raise ValueError("Possible wide " + reason + " in " + name)


def check_bytes(name, data, depth=0, budget=None):
    """Inspect uncompressed members in memory. Never extract an input archive into the project."""
    if budget is None:
        budget = [180 * MIB, 12000]
    if depth > 5 or len(data) > 64 * MIB or budget[0] < len(data) or budget[1] < 1:
        raise ValueError("Archive inspection limit in " + name)
    budget[0] -= len(data)
    budget[1] -= 1
    if name == WRAPPER and sha(data) != WRAPPER_SHA256:
        raise ValueError("Unreviewed Gradle wrapper")
    if name in FIXTURES and sha(data) != FIXTURES[name]:
        raise ValueError("Review updated synthetic fixture: " + name)
    if name in ARCHIVED_FIXTURES and sha(data) != ARCHIVED_FIXTURES[name]:
        raise ValueError("Review updated upstream fixture: " + name)
    check_raw(name, data)
    seen = set()

    def child(member, size, content, is_file):
        safe_path(member)
        known_binary = name + "!" + member in ARCHIVED_FIXTURES or (
            name == "tests/fixtures/presentation-independent-reference.pptx"
            and member == "ppt/printerSettings/printerSettings1.bin"
        ) or (
            name.startswith("vendor/rhwp/source/")
            and member.startswith("src/parser/hwpx/blank2010_assets/")
            and member.endswith(".bin")
        )
        if (
            not is_file
            or member in seen
            or size < 0
            or size > min(budget[0], 64 * MIB)
            or (BANNED.search(PurePosixPath(member).name) and not known_binary)
        ):
            raise ValueError("Review unexpected archive entry in " + name)
        seen.add(member)
        with content() as src:
            raw = src.read(size + 1)
        if len(raw) != size:
            raise ValueError("Truncated archive member in " + name)
        check_bytes(name + "!" + member, raw, depth + 1, budget)

    if data.startswith((b"PK\x03\x04", b"PK\x05\x06")) or name.lower().endswith(
        (".zip", ".docx", ".pptx", ".jar", ".xlsx", ".ods")
    ):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for member in archive.infolist():
                if member.is_dir():
                    safe_path(member.filename.rstrip("/"))
                    continue
                kind = stat.S_IFMT(member.external_attr >> 16)
                child(
                    member.filename,
                    member.file_size,
                    lambda: archive.open(member),
                    not (member.flag_bits & 1) and kind in (0, stat.S_IFREG),
                )
    elif name.lower().endswith((".tar", ".tar.gz", ".tgz", ".crate")):
        with tarfile.open(fileobj=io.BytesIO(data), mode="r|*") as archive:
            for member in archive:
                if member.isdir():
                    safe_path(member.name.rstrip("/"))
                    continue
                child(member.name, member.size, lambda: archive.extractfile(member), member.isfile())

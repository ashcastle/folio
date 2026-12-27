"""Normalize only the embedded blank templates and example comments of the pinned RHWP snapshot.

This is a build-source transform. It must never be applied to a user's document.
"""

import argparse
import gzip
import hashlib
import io
from pathlib import Path
import re
import struct
import tarfile

ASSETS = "src/parser/hwpx/blank2010_assets/"
BLANK = "saved/blank2010.hwp"
LINK = ASSETS + "doc_options_link_doc.bin"
SUMMARY = ASSETS + "hwp_summary_information.bin"
ORIGINAL = {
    BLANK: "43f472751fafefb8c66b0f831660ebed51e443a46bebe44c75bba918154ce4c9",
    LINK: "0fab9be824f6540b15651edfcbbf1bb8f5af1b5cf78dbc80e38a1a23d8a9930c",
    SUMMARY: "a573de8a9bea578b0e80cdb598c126defaccf12b5be9944a47ef1dfec4fe18c3",
    "src/bin/rhwp-q/kit/main.rs": "2f2728c5b88353340e9a8800350d0ded1c2d6bae36254c9a173c0ea3496159f4",
    "src/wasm_api.rs": "a6cfc4adc22939f1ef40f045e5a7e311c746b89c49bb26dbb4efc0fbf446e972",
    "vendor/rhwp-pdf-import-backend/src/python.rs": "ff1e12c8640ad0ef0c610ab88406b8b25e1868a0cb3f41aa03d1217eef859e4d",
    "vendor/rhwp-pdf-import-backend/src/wasm.rs": "63c90cfccaa5629db9a9944ee5759ef67817932605476a6ba9c33fc49748432e",
    "vendor/rhwp-qcms/README.md": "20bb994785e10d78a3449def2b81471595bab38b89018302e4b549282a9a54bb",
    "vendor/rhwp-zune-jpeg/src/bitstream.rs": "bead918944ed838e3726943823d43a1295beca2e69ea4a7c4b12f4f78ac41e4f",
}


def blank_properties(data):
    # Only the first 448 bytes of this pinned summary stream are contiguous.
    # Keep stream sizes, sector allocation, property offsets, type tags and all other fields.
    buf = bytearray(data)

    def u32(pos):
        return struct.unpack_from("<I", buf, pos)[0]

    if u32(24) != 1 or u32(44) != 48 or u32(52) != 14:
        raise ValueError("Unexpected template property set")
    seen = set()
    for i in range(u32(52)):
        pid = u32(56 + 8 * i)
        value = 48 + u32(60 + 8 * i)
        if pid in (4, 8, 9, 20):  # author, last editor, revision and date string
            n = u32(value + 4)
            if u32(value) != 31 or n < 1 or value + 8 + n * 2 > len(buf):
                raise ValueError("Unexpected template string field")
            struct.pack_into("<I", buf, value + 4, 1)
            buf[value + 8 : value + 8 + n * 2] = bytes(n * 2)
            seen.add(pid)
        elif pid in (11, 12, 13):
            if u32(value) != 64:
                raise ValueError("Unexpected template timestamp")
            buf[value + 4 : value + 12] = bytes(8)
            seen.add(pid)
    if seen != {4, 8, 9, 20, 11, 12, 13}:
        raise ValueError("Incomplete property list")
    return bytes(buf)


def normalize(name, data):
    if name not in ORIGINAL:
        return data
    if hashlib.sha256(data).hexdigest() != ORIGINAL[name]:
        raise ValueError("Unexpected upstream version: " + name)
    if name == LINK:
        return bytes(524)
    if name == SUMMARY:
        return blank_properties(data)
    if name == BLANK:
        # Mini sectors 1-7 contain the summary fields. The empty _LinkDoc has a
        # zero initial length but still contains a stale path in the unused buffer.
        if hashlib.sha256(data[12800:13324]).hexdigest() != ORIGINAL[LINK]:
            raise ValueError("Check blank document stream layout")
        return (
            data[:4160]
            + blank_properties(data[4160:4608])
            + data[4608:12800]
            + bytes(524)
            + data[13324:]
        )
    if name.startswith("vendor/rhwp-pdf-import-backend/"):
        # Only the PEM label examples in doc comments. Keep the number and
        # position of lines in these upstream bindings unchanged.
        examples = {
            "python.rs": (
                (7694, b"/// `key_pem` accepts PKCS#8 or PKCS#1 data."),
                (7695, b"/// Use the PEM header for the corresponding format."),
            ),
            "wasm.rs": ((1615, b"/// `keyPem` accepts PKCS#8 or PKCS#1 data in PEM format."),),
        }
        lines = data.splitlines(keepends=True)
        for line, replacement in examples[Path(name).name]:
            original = lines[line - 1]
            if not original.strip().startswith(b"///") or b"-----BEGIN" not in original:
                raise ValueError("Review updated upstream API documentation")
            lines[line - 1] = original[:original.index(b"/")] + replacement + b"\n"
        return b"".join(lines)
    if name.startswith("vendor/"):
        result, n = re.subn(rb"/Users/[^/ \n]+/(?:Desktop|Downloads)/", b"examples/", data)
        if n != 1:
            raise ValueError("Review upstream documentation paths in " + name)
        return result
    result, n = re.subn(rb"(?:[A-Za-z]:)?/Users/[^/ \n]+/", b"~/", data)
    if n != 1:
        raise ValueError("Check upstream example path: " + name)
    return result


def check_template(name, data):
    if name == BLANK and (
        len(data) != 13824
        or any(data[12800:13324])
        or blank_properties(data[4160:4608]) != data[4160:4608]
    ):
        raise ValueError("Blank HWP has residual metadata")
    if name == LINK and data != bytes(524):
        raise ValueError("HWPX fallback has a residual link")
    if name == SUMMARY and (len(data) != 461 or blank_properties(data) != data):
        raise ValueError("HWPX fallback has residual author fields")


def rebuild(snapshot, upstream, output):
    """Read original files from a pinned checkout, using the release tar only as a member list."""
    seen = set()
    with (
        tarfile.open(snapshot) as src,
        output.open("xb") as target,
        gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0, compresslevel=9) as gz,
        tarfile.open(fileobj=gz, mode="w|", format=tarfile.PAX_FORMAT) as dst,
    ):
        for old in src:
            name = old.name
            if not old.isfile() or Path(name).is_absolute() or ".." in Path(name).parts or name in seen:
                raise ValueError("Unsafe or duplicate build input")
            path = (upstream / name).resolve(strict=True)
            if not path.is_relative_to(upstream):
                raise ValueError("Input outside checkout")
            data = normalize(name, path.read_bytes())
            check_template(name, data)
            seen.add(name)
            info = tarfile.TarInfo(name)
            info.mode = old.mode
            info.size = len(data)
            dst.addfile(info, io.BytesIO(data))
    if not ORIGINAL.keys() <= seen:
        raise ValueError("Missing template inputs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("output", type=Path)
    opts = parser.parse_args()
    snapshot = Path(__file__).resolve().parents[1] / "vendor/rhwp/source/rhwp-d531bd372-core.tar.gz"
    rebuild(snapshot, opts.upstream.resolve(), opts.output)

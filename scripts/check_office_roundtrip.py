"""Independently check the synthetic DOCX, HWPX and PPTX artifacts made by office-workflows.mjs.

Run with the output directory set as STUDIO_ARTIFACTS in the WebKit test.
This reads just the test cases. It is not a general Office file validator.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import posixpath
from unicodedata import normalize
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def local(tag):
    return tag.rsplit("}", 1)[-1]


def package_image(parts, xml, section):
    if section.startswith("Contents/"):
        images = [node.get("binaryItemIDRef") for node in xml[section].iter()
                  if local(node.tag) == "img"]
        items = {node.get("id"): node.get("href") for node in xml["Contents/content.hpf"].iter()
                 if local(node.tag) == "item" and node.get("media-type") == "image/png"}
        check(len(images) == 1 and images[0] in items, "missing HWPX image reference")
        path = items[images[0]]
        check(path and path.startswith("BinData/"), "invalid HWPX image target")
    else:
        directory, name = posixpath.split(section)
        rels = xml[f"{directory}/_rels/{name}.rels"]
        items = {node.attrib["Id"]: node.attrib["Target"] for node in rels
                 if node.attrib["Type"].endswith("/image") and node.get("TargetMode") != "External"}
        embedded = [value for node in xml[section].iter() if local(node.tag) == "blip"
                    for key, value in node.attrib.items() if local(key) == "embed"]
        check(len(embedded) == 1 and embedded[0] in items, "missing OOXML image relationship")
        path = posixpath.normpath(posixpath.join(directory, items[embedded[0]])).lstrip("/")
        check(path.startswith(("word/media/", "ppt/media/")), f"unexpected media target {path}")
    data = parts.read(path)
    check(data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) > 256, "invalid image payload")
    return sha256(data).hexdigest()


def inspect(file, stage):
    sections = {".docx": "word/document.xml", ".hwpx": "Contents/section0.xml",
                ".pptx": "ppt/slides/slide1.xml"}
    section = sections[file.suffix]
    with ZipFile(file) as parts:
        names = parts.namelist()
        check(len(names) == len(set(names)), "duplicate archive entry")
        check(sum(i.file_size for i in parts.infolist()) < 32 * 1024 * 1024, "unexpectedly large fixture")
        check(parts.testzip() is None, "corrupt zip")
        xml = {k: ET.fromstring(parts.read(k)) for k in names
               if k.endswith((".xml", ".rels", ".hpf"))}
        if file.suffix == ".hwpx":
            check(parts.read("mimetype") == b"application/hwp+zip", "HWPX mimetype")
            check("Contents/header.xml" in xml, "missing Hangul header")
        else:
            check("[Content_Types].xml" in xml and "_rels/.rels" in xml, "missing package metadata")
        text = "".join(n.text or "" for n in xml[section].iter() if local(n.tag) == "t")
        text = " ".join(normalize("NFC", text).split())
        want = "한글 닭값 꽃잎 읽기" if stage == "first" else "한글 닭값 수정 꽃잎 읽기"
        check(text == want, "unexpected text, duplicate edit or missing syllable")
        if stage == "placed":
            return package_image(parts, xml, section)
    return None


def verify(folder):
    images = set()
    for fmt in ("docx", "hwpx", "pptx"):
        copy_ext = "docx" if fmt == "hwpx" else fmt
        for stage in ("first", "findedit", "copy", "placed"):
            ext = copy_ext if stage == "copy" else fmt
            file = folder / f"office{fmt}-{stage}.{ext}"
            try:
                digest = inspect(file, stage)
            except Exception as exc:
                raise ValueError(f"{file.name}: {exc}") from exc
            if digest:
                images.add(digest)
        print(f"{fmt}: initial save, find/replace, Studio copy ({copy_ext}), image placement OK")
    check(len(images) == 1, "the same generated artwork changed between formats")
    print(f"12 documents checked. Identical PNG SHA-256 {next(iter(images))}")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    verify(parser.parse_args().directory)


"""Verify import/edit/save/reopen cases in docs/verification.en.md.

Use the committed inputs, pinned RHWP fixtures or generated CLI reports. This is an
independent package comparison for the named cases, not a general validator.
"""
from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from check_office_roundtrip import check, local

FIXTURES = Path(__file__).resolve().parents[1] / "tests/fixtures"


def parts(file):
    with ZipFile(file) as archive:
        check(len(set(archive.namelist())) == len(archive.namelist()), "duplicate zip entry")
        check(sum(info.file_size for info in archive.infolist()) < 32 * 1024**2, "unexpected size")
        entries = {n: archive.read(n) for n in archive.namelist() if not n.endswith("/")}
    for name, data in entries.items():
        if name.endswith((".xml", ".rels", ".hpf")):
            ET.fromstring(data)
    return entries


def unchanged(before, after, allowed):
    check(before.keys() <= after.keys(), "missing package parts")
    for name in before.keys() - allowed:
        check(before[name] == after[name], f"unexpected change in {name}")


def shape(node):
    return (node.tag, node.attrib, node.text if (node.text or "").strip() else None,
            tuple(shape(child) for child in node))


def office(folder, fmt, fixture, main, old, new, allowed):
    before = parts(FIXTURES / fixture)
    after = parts(folder / f"office{fmt}-reference{fmt}.{fmt}")
    check(before.keys() == after.keys(), f"{fmt} package entry mismatch")
    unchanged(before, after, {main, *allowed})
    doc = ET.fromstring(before[main])
    target = [e for e in doc.iter() if local(e.tag) == "t" and old in (e.text or "")]
    check(len(target) == 1, "fixture text is not unique")
    target[0].text = target[0].text.replace(old, new)
    check(shape(doc) == shape(ET.fromstring(after[main])), f"layout or content drift in {main}")
    print(f"{fmt}: {len(before)} parts, preserved objects and formatting, one text edit OK")


def hangul(folder, original, digest, name, old, new, cells, pictures):
    check(sha256(original.read_bytes()).hexdigest() == digest, "unexpected RHWP fixture")
    before = parts(original)
    after = parts(folder / f"officehwpx-reference{name}.hwpx")
    main = "Contents/section0.xml"
    unchanged(before, after, {main, "Contents/content.hpf", "Contents/header.xml"})
    check(after.keys() - before.keys() <= {"META-INF/rhwp-byte-alpha"}, "extra HWPX part")
    tags = {"tbl", "tr", "tc", "img", "cellSz", "cellSpan", "cellAddr", "pic",
            "sz", "pos", "secPr", "pagePr", "margin"}

    def read(package):
        doc = ET.fromstring(package[main])
        text = "".join(e.text or "" for e in doc.iter() if local(e.tag) == "t")
        objects = [(e.tag, e.attrib) for e in doc.iter() if local(e.tag) in tags]
        counts = Counter(local(tag) for tag, _ in objects)
        check((counts["tc"], counts["pic"]) == (cells, pictures), "object count")
        images = {e.get("id"): e.get("href") for e in ET.fromstring(package["Contents/content.hpf"]).iter()
                  if local(e.tag) == "item" and e.get("id")}
        for e in doc.iter():
            if local(e.tag) == "img":
                path = images[e.get("binaryItemIDRef")]
                check(path in package and package[path] == before[path], "image link changed")
        return text, objects

    text, objects = read(before)
    check(text.count(old) == 1, "HWPX fixture text is not unique")
    check((text.replace(old, new), objects) == read(after), f"HWPX content or geometry drift in {name}")
    print(f"hwpx: {cells} cells, {pictures} pictures, page geometry and one text edit OK")


def check_report(folder, fmt, titles):
    before = parts(folder / f"office{fmt}-original.{fmt}")
    after = parts(folder / f"office{fmt}-referencereport.{fmt}")
    check(before.keys() == after.keys(), f"{fmt} report part mismatch")
    unchanged(before, after, titles)
    for prefix in ("/charts/", "/embeddings/"):
        check(any(prefix in n and "/_rels/" not in n for n in before), f"missing {prefix}")
    for part in sorted(titles):
        root = ET.fromstring(before[part])
        targets = [node for node in root.iter() if local(node.tag) == "t" and "결산" in (node.text or "")]
        check(len(targets) == 1 and targets[0].text.count("결산") == 1, f"report title mismatch in {part}")
        targets[0].text = targets[0].text.replace("결산", "마감")
        check(shape(root) == shape(ET.fromstring(after[part])), f"unexpected edit in {part}")
    print(f"{fmt}: {len(titles)} title edits, original chart and workbook unchanged")


def verify(folder, samples):
    office(folder, "docx", "document-layout-reference.docx", "word/document.xml",
           "비교", "대조", {"word/settings.xml"})
    office(folder, "pptx", "presentation-independent-reference.pptx", "ppt/slides/slide1.xml",
           "검증", "확인", {"[Content_Types].xml"})
    hangul(folder, samples / "표-텍스트.hwpx",
           "3f35185806f29af903a31731ed03f9f102eef747d4225ca13ac3094296d53fe6",
           "table", "기부 금액", "후원 금액", 18, 0)
    hangul(folder, samples / "ta-pic-cell-center-pos-bottom.hwpx",
           "566d00f8fba8f2e65580cc87c4217fd0cb33ec1afa615f56499b00eafcef985a",
           "picture", "디지털", "온라인", 4, 2)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("rhwp_samples", type=Path, nargs="?")
    parser.add_argument("--cli-report", action="store_true")
    args = parser.parse_args()
    if args.cli_report and args.rhwp_samples is None:
        check_report(args.directory, "docx", {"word/document.xml"})
        check_report(args.directory, "pptx", {f"ppt/slides/slide{i}.xml" for i in range(1, 5)})
    elif args.rhwp_samples is not None and not args.cli_report:
        verify(args.directory, args.rhwp_samples)
    else:
        parser.error("provide the RHWP sample directory or --cli-report")


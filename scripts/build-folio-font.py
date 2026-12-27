"""Rebuild the OFL-licensed Folio Sans fallback from pinned, local font sources.

Use fonttools==4.68.0 with brotli==1.2.1. The application ships the result.
The source font for Latin and Hangul already lives in vendor/rhwp. Pass a
pristine local checkouts of the solid and effect engines and the Noto Sans
Georgian folder listed in public/pdfjs/fonts/conversion.json.
"""
import argparse
import hashlib
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.recordingPen import DecomposingRecordingPen


def checked(path, sha):
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        raise ValueError(f"Unexpected font or license at {path}")
    return path


def extend(font, source, low, high):
    """Append missing BMP glyphs without changing existing glyph IDs or metrics."""
    local = font.getBestCmap()
    added = {}
    tables = font["cmap"].tables
    assert all(table.isUnicode() and table.format == 4 for table in tables)
    assert source["head"].unitsPerEm == font["head"].unitsPerEm == 1000
    glyphs = source.getGlyphSet()
    horizontal = font["hmtx"]
    vertical = font["vmtx"]
    for cp, old in sorted(source.getBestCmap().items()):
        if not low <= cp <= high or cp in local or 0xD800 <= cp < 0xF900:
            continue
        if old not in added:
            name = f"folio{cp:04X}"
            curve = TTGlyphPen(None)
            if "glyf" in source:
                # Preserve the quadratic contours, including composite letters.
                recording = DecomposingRecordingPen(glyphs)
                glyphs[old].draw(recording)
                recording.replay(curve)
            else:
                glyphs[old].draw(Cu2QuPen(curve, max_err=1.0, reverse_direction=True))
            font["glyf"][name] = curve.glyph()
            horizontal[name] = source["hmtx"][old]
            vertical[name] = source["vmtx"][old] if "vmtx" in source else (1000, 0)
            added[old] = name
        for table in tables:
            table.cmap[cp] = added[old]
    print("added", len(added))


def build(root, repo, effect, georgian, dest):
    base = checked(root / "vendor/rhwp/studio/public/fonts/NotoSansKR-Regular.woff2",
                   "d1bf8649914a4fe9477a8735bf056383e44e466141fb3d61897252e06d900c1a")
    source = repo / "assets/fonts"
    kr = checked(source / "noto-sans-kr/NotoSansKR-Regular.otf",
                 "69975a0ac8472717870aefeab0a4d52739308d90856b9955313b2ad5e0148d68")
    sc = checked(source / "noto-sans-sc/NotoSansSC-Regular.otf",
                 "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9")
    for path in (kr.with_name("OFL.txt"), sc.with_name("OFL.txt"), root / "public/pdfjs/fonts/NotoSans-OFL.txt"):
        checked(path, "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2")
    symbols = checked(effect / "assets/fonts/NotoSansSymbols2-Regular.ttf",
                      "7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21")
    checked(symbols.with_name("OFL-NotoSansSymbols2.txt"),
            "b118dd41337806a5d4797052c77caf3bd096aed783e5eb21b4d11154351e1ac0")
    checked(georgian / "OFL.txt",
            "8c02263c5d73d40544f9ed91e30c4e947407057a3cc430d7b786189aeceff6df")
    geo = checked(georgian / "NotoSansGeorgian[wdth,wght].ttf",
                  "dc591156f36842d38996c4a7a17fee9bb58e45da3e2cac7a31b7d33de700adb9")
    font = TTFont(base, recalcTimestamp=False)
    font.flavor = None
    font["glyf"].padding = 4  # even loca offsets are needed by the PDF subset writer
    names = {1: "Folio Sans", 3: "1.000;FOLI;FolioSans-Regular", 4: "Folio Sans Regular",
             5: "Version 1.000", 6: "FolioSans-Regular"}
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    font["head"].fontRevision = 1.0
    extend(font, TTFont(kr), 0x00A0, 0xFFEF)
    extend(font, TTFont(sc), 0x4E00, 0x9FFF)
    extend(font, TTFont(symbols), 0x2100, 0x2BFF)
    geo_face = TTFont(geo)
    for first, last in [(0x10A0, 0x10FF), (0x1C90, 0x1CBF), (0x2D00, 0x2D2F)]:
        extend(font, geo_face, first, last)
    font["OS/2"].recalcUnicodeRanges(font)
    dest.parent.mkdir(parents=True, exist_ok=True)
    font.save(dest)
    test = TTFont(dest)
    print(test["name"].getBestFamilyName(), len(test.getBestCmap()), dest.stat().st_size,
          hashlib.sha256(dest.read_bytes()).hexdigest())
    assert set(map(ord, "각한글漢字顏颜ぼカ表東京中서ქართული✦✧⌘")) <= test.getBestCmap().keys()
    for table in ("hmtx", "vmtx"):
        assert len(test[table].metrics) == test["maxp"].numGlyphs
    assert all(off % 4 == 0 for off in test["loca"].locations)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("effect", type=Path)
    parser.add_argument("georgian", type=Path)
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    build(Path.cwd(), args.repo, args.effect, args.georgian, args.dest)


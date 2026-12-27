"""Reproduce the small UI-only shortcut fallback with fonttools 4.68.0.

Pass the root of the pinned photo source checkout from engines/studio/sources.json.
Normal application builds use the checked-in, renamed subset and require no
Python packages. The original copyright and OFL are distributed with it.
"""
from hashlib import sha256
from pathlib import Path
import sys
from fontTools import subset
from fontTools.ttLib import TTFont


def checked(root, name, digest):
    file = root / "assets/fonts" / name
    if sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError("Check the original Inter source " + name)
    return file


def build(repo, output):
    src = checked(repo, "Inter-Regular.ttf", "40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82")
    notice = checked(repo, "OFL-Inter.txt", "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a")
    chars = "⌘⌥⇧⌃⎋⌫⌦⇥↩⏎⇪⏏␣↵↖↘⇞⇟⌧←↑→↓↕↔↺↻⇤⎇⌅✓⊕▶"
    font = TTFont(src, recalcTimestamp=False)
    options = subset.Options()
    options.layout_features = []
    options.hinting = False
    options.name_IDs = [0, 5, 13, 14]
    builder = subset.Subsetter(options=options)
    builder.populate(text=chars)
    builder.subset(font)
    if set(font.getBestCmap()) != set(map(ord, chars)):
        raise ValueError("Check shortcut coverage")
    for key, text in {1: "Folio Keys", 2: "Regular", 3: "FolioKeys-Regular-1",
                      4: "Folio Keys Regular", 6: "FolioKeys-Regular"}.items():
        font["name"].setName(text, key, 3, 1, 0x409)
    font.save(output / "FolioKeys.ttf")
    (output / "FolioKeys-OFL.txt").write_bytes(notice.read_bytes())


if __name__ == "__main__":
    target = Path(__file__).resolve().parents[1] / "engines/studio/dependencies"
    build(Path(sys.argv[1]), target)

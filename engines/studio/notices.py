"""Recreate license evidence in the Folio engine appendix from the pinned checkouts."""
from pathlib import Path
from subprocess import check_output
import json, re, sys

here = Path(__file__).resolve().parent
repos = Path(sys.argv[1]).resolve()
pins = json.loads((here / "sources.json").read_text())
def git(name, *params):
    return check_output(["git","-C",str(repos/name),*params]).decode("utf-8-sig")

def gather(name, rev, paths):
    if git(name,"rev-parse","HEAD").strip()!=rev:
        raise SystemExit("Check revision of "+name)
    for path in paths:
        text=git(name,"show","HEAD:"+path)
        yield f"{name} / {path}\n\n{text.strip()}\n"

sources = []
translations = ["Translation catalogs · https://github.com/storytold/craft-i18n"]
for name,pin in pins.items():
    if "translations" in pin:
        rev=pin["translations"]
        translations += [f"{name} · {rev}",*gather("lang-"+name,rev,["LICENSE-MIT","ATTRIBUTION.md"])]
    files = [path for path in git(name,"ls-files").splitlines()
        if path.startswith(("licenses/","assets/","vendor/","docs/legal/")) or "/" not in path]
    files = sorted(path for path in files if re.search(r"(LICENSE|NOTICE|ATTRIBUTION|OFL|UFL|LPPL|COPYING|CREDITS|ACKNOWLEDG|ASSETS\.md)",path,re.I)
        and not path.endswith((".rs",".js",".png",".svg",".ts")))
    assert {"NOTICE","LICENSE-MIT","LICENSE-APACHE"}<=set(files)
    sources += [f"https://github.com/{pin['repo']}/tree/{pin['revision']} (v{pin['version']}, MIT)",*gather(name,pin["revision"],files)]
# The current upstream inventory and its separate artwork licence describe the
# unmodified checkout. The Folio package does not use those icon masters.
archive = json.loads((here / "dependencies/solid-icons.json").read_text())
sources += [
    "Folio · 3D modelling toolbar (Solid)\n"
    "Folio does not load the upstream Brand Material. The current upstream inventory above "
    "is retained for reference. 363 toolbar SVGs are from the MIT-licensed v0.30.1 masters, "
    "as listed in that revision’s ATTRIBUTION.md. 270 new paths and the page monogram "
    "are original Folio artwork. Other retained assets have separate attributions.\n"
    + archive["source"] + "\n" + archive["notice"]
]
dwg = pins["cad"]["dwg"]
sources += [f"https://github.com/storytold/craft-libs/tree/{dwg} (DWG, MIT)", *gather("dwg", dwg, ["LICENSE-MIT"])]
for name,contents in (("translations",translations),("credits",sources)):
    (here/f"{name}.txt").write_text("\n".join(contents), encoding="utf-8", newline="\n")

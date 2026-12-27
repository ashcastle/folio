"""Adapt visible chrome only. Project IDs, serialized bytes and credits stay upstream."""
import json
import subprocess
import sys
from pathlib import Path

name, source = sys.argv[1:]
repo = Path(source)
pin = json.loads(Path(__file__).with_name("sources.json").read_text())[name]
if subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip() != pin["revision"]:
    raise ValueError("Check pinned UI source")
ui = repo / "crates/ui-egui/src"


def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError("Review UI source in " + str(path) + " at " + old[:70])
    path.write_text(text.replace(old, new))


def section(path, left, right, new):
    text = path.read_text()
    start = text.index(left)
    end = text.index(right, start)
    replace(path, text[start:end], new)


# One adapter per engine. Only that adapter contributes to its build stamp.
from runpy import run_path
path = Path(__file__).with_name("frame") / (name + ".py")
run_path(str(path), init_globals={"repo": repo, "ui": ui, "replace": replace, "section": section})

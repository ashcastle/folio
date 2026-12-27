"""Localize only exact UI literals that bypass an editor's translation API."""
import json
from pathlib import Path
import re


def apply_captions(ui, engine):
    path = Path(__file__).with_name("captions") / (engine + ".json")
    files = json.loads(path.read_text(encoding="utf-8"))
    for relative, rows in files.items():
        source = ui / relative
        if source.suffix != ".rs" or not source.resolve().is_relative_to(ui.resolve()):
            raise ValueError(f"Invalid UI source {relative}")
        text = source.read_text(encoding="utf-8")
        for widget, label, korean, count in rows:
            def fields(value):
                return sorted(re.findall(r"\{[^{}]*}", value))
            if not widget or not korean or count < 1 or fields(label) != fields(korean):
                raise ValueError(f"Review {relative} caption {label!r}")
            before = widget + json.dumps(label, ensure_ascii=False)
            if text.count(before) != count:
                raise ValueError(f"Review {relative} widget {widget!r}, caption {label!r}")
            text = text.replace(before, widget + json.dumps(korean, ensure_ascii=False))
        source.write_text(text, encoding="utf-8")


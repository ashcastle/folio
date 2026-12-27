"""Apply reviewed Korean labels only to the editors' own localization APIs."""
import json
import re
from pathlib import Path


def catalog(tool):
    path = Path(__file__).with_name("ko") / (tool + ".json")
    labels = json.loads(path.read_text(encoding="utf-8"))
    for source, label in labels.items():
        if not source or not label or any(c in source + label for c in "\t\r\n"):
            raise ValueError(f"Invalid {tool} label {source!r}")
        for form in source.split("|"):
            if sorted(re.findall(r"\{[^{}]*}", form)) != sorted(re.findall(r"\{[^{}]*}", label)):
                raise ValueError(f"Changed placeholders in {tool} label {source!r}")
    return labels


def expression(labels, value, fallback=None):
    """Rust match arms for a UI lookup, never the document's display list."""
    quote = lambda s: json.dumps(s, ensure_ascii=False)
    arms = ",\n".join(quote(k) + " => " + quote(v) for k, v in labels.items())
    return "match " + value + " {\n" + arms + ",\n_ => " + (fallback or value) + "\n}"


def translate_at(replace, path, signature, labels, value, guard=""):
    """Add exact overrides to a translation function while retaining its fallback."""
    quote = lambda s: json.dumps(s, ensure_ascii=False)
    arms = ",\n".join(quote(k) + " => return " + quote(v) for k, v in labels.items())
    result = "\nmatch " + value + " {\n" + arms + ",\n_ => {}\n}\n"
    if guard:
        result = "\nif " + guard + " {" + result + "}\n"
    replace(path, signature, signature + result)


def augment_tsv(path, labels):
    """Only the disposable checked-out catalog changes. Preserve context/ID rows."""
    lines = path.read_text(encoding="utf-8").splitlines()
    rows = {}
    for i, line in enumerate(lines):
        fields = line.split("\t")
        if len(fields) == 3 and fields[0] in ("", "@plural"):
            rows[tuple(fields[:2])] = i
    for key, label in labels.items():
        context = "@plural" if "|" in key else ""
        row = "\t".join([context, key, label])
        if (context, key) in rows:
            lines[rows[context, key]] = row
        else:
            lines.append(row)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")

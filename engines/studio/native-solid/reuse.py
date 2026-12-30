"""Let Cargo reuse path dependencies across fresh, disposable checkouts.

Preserve timestamps only for byte-identical files. Reuse no source from the
old checkout, and keep compiler flags, dependency checks and locking in Cargo.
"""

from hashlib import sha256
import json
import os
from pathlib import Path
from subprocess import check_output
import sys
from tempfile import NamedTemporaryFile

repo, index = map(Path, sys.argv[1:])
previous = json.loads(index.read_text()) if index.is_file() else {}
current = {}


def restore(name, path, data):
    digest = sha256(data).hexdigest()
    saved, mtime = previous.get(name, (None, None))
    info = path.stat()
    if digest == saved:
        os.utime(path, ns=(info.st_atime_ns, mtime))
    else:
        mtime = info.st_mtime_ns
    current[name] = (digest, mtime)


directories = set()
names = check_output(["git", "-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard"])
for name in names.decode().split("\0"):
    path = repo / name
    if not name or path.is_symlink() or not path.is_file():
        continue
    restore(name, path, path.read_bytes())
    directory = path.parent
    while directory != repo and directory not in directories:
        directories.add(directory)
        directory = directory.parent

# The locale and icon generators also watch whole directories. Preserve
# their time only when no entry has appeared or disappeared.
for directory in sorted(directories):
    entries = sorted(p.name.encode() for p in directory.iterdir())
    restore(directory.relative_to(repo).as_posix() + "/", directory, b"\0".join(entries))

with NamedTemporaryFile("w", dir=index.parent, delete=False) as scratch:
    json.dump(current, scratch)
Path(scratch.name).replace(index)

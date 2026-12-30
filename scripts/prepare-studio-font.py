#!/usr/bin/env python3
"""Prepare the redistributable Korean document font used by the native PDF editor."""
import hashlib
from pathlib import Path
import tempfile
import time
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]
REVISION = 'd50d12f162efc7bde4ce60f64b03949c56c9f317'
BASE = f'https://raw.githubusercontent.com/google/fonts/{REVISION}/ofl/gothica1/'
FILES = {
    'OFL.txt': (4_359, 'ed95c33f80ccca002e3a360b683c43368f9c5eb024e5b992abb51af3c10b59bc'),
    'GothicA1-Regular.ttf': (2_295_400, '211151bea98098c579610ab1114bb1bfe909057207db561f357b896d076c21ac'),
}


def obtain(name, size, digest):
    for attempt in range(3):
        try:
            with urlopen(BASE + name, timeout=45) as response:
                data = response.read(size + 1)
            break
        except OSError as error:
            if attempt == 2:
                raise SystemExit(f'Failed to fetch PDF font input {name}: {error}') from error
            time.sleep(attempt + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f'Unexpected PDF font input: {name}')
    return data


def main():
    deps = ROOT / 'native/.deps'
    out = deps / 'folio-font'
    if deps.is_symlink() or out.is_symlink():
        raise SystemExit('Expected a regular directory for the native PDF font')
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as stage:
        for name, (size, digest) in FILES.items():
            target = out / name
            if target.is_symlink() or (target.exists() and not target.is_file()):
                raise SystemExit(f'Expected a regular PDF font input: {target}')
            if target.exists() and target.stat().st_size == size:
                if hashlib.sha256(target.read_bytes()).hexdigest() == digest:
                    continue
            tmp = Path(stage) / name
            tmp.write_bytes(obtain(name, size, digest))
            tmp.replace(target)


if __name__ == '__main__':
    main()

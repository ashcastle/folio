"""Check the GPUI dependency inventory and pinned resources in a staged app."""
import json
from pathlib import Path
import re
from release_privacy import is_link, sha, sha_file
from studio_archive import FOLDER, ROOT, installed_manifest, pack_map


def required(path: Path) -> Path:
    if is_link(path) or not path.is_file() or not path.stat().st_size:
        raise ValueError(f'Missing Folio component: {path}')
    return path


def frame_digest(frame: bytes, mac: bool) -> str:
    # Undo exactly the one platform-specific substitution in desktop-assets.mjs
    # before comparing with the reviewed source digest.
    policy = b"script-src 'self' " + (b"folio://localhost " if mac else b"")
    if frame.count(policy) != 1:
        raise ValueError('Incorrect Studio frame policy')
    return sha(frame.replace(policy, b"script-src 'self' tauri://localhost "))


def check_resources(resources: Path, *, mac=False):
    web = resources / 'web'
    required(web / 'index.html')
    required(resources / 'folio-solid-notices/LICENSE-MIT')
    native = json.loads(required(resources / 'native-notices/index.json').read_bytes())
    names = {pkg['name'] for pkg in native}
    if 'gpui' not in names or 'tauri' in names:
        raise ValueError('Unexpected desktop framework in native inventory')
    panel = json.loads(required(web / 'compliance/runtime-app.json').read_bytes())
    if any((item.get('package') or {}).get('name', '').startswith('@tauri-apps/') for item in panel['modules']):
        raise ValueError('Legacy desktop runtime in GPUI panel')
    packs = resources / 'studio'
    manifest = installed_manifest(ROOT, packs)
    expected = pack_map(ROOT, manifest)
    if {p.name for p in packs.glob('*.ofw')} != {Path(name).name for name in expected}:
        raise ValueError(f'Expected {len(expected)} engines in {packs}')
    for name, digest in json.loads(manifest.read_bytes())['files'].items():
        if name.startswith(FOLDER):
            path = required(packs / Path(name).name)
        elif re.fullmatch(r'public/studio/(?:ko/)?[\w.-]+', name):
            path = required(web / name.removeprefix('public/'))
        else:
            raise ValueError(f'Unexpected Studio resource: {name}')
        actual = frame_digest(path.read_bytes(), mac) if name == 'public/studio/frame.html' else sha_file(path)
        if actual != digest:
            raise ValueError(f'Studio resource mismatch: {name}')

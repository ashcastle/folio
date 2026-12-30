"""Verify native editor dependencies, font bytes and licenses in a desktop bundle."""
import json
from pathlib import Path
import re
from release_privacy import is_link, sha_file

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = {
    'gpui', 'rhwp', 'cadcraft-engine', 'wordcraft-engine', 'gridcraft-engine',
    'deckcraft-engine', 'pdfcraft-engine', 'vectorcraft-engine', 'figcraft-engine',
    'designcraft-engine', 'texturecraft-core', 'materialcraft-eval',
    'craft-raw', 'craft-psd', 'craft-media', 'craft-video', 'craft-audio',
}
FORBIDDEN = {'tauri', 'tauri-runtime', 'wry', 'egui', 'eframe', 'webkit2gtk', 'wasmtime', 'wasmer'}


def required(path: Path) -> Path:
    if is_link(path) or not path.is_file() or not path.stat().st_size:
        raise ValueError(f'Missing Folio component: {path}')
    return path


def check_resources(resources: Path, *, mac=False):
    if is_link(resources) or not resources.is_dir():
        raise ValueError('Expected a regular GPUI resources directory')
    for item in resources.rglob('*'):
        if is_link(item) or item.suffix.lower() in {'.wasm', '.ofw', '.html', '.js', '.mjs'} or (
            item.parent == resources and item.name.lower() in {'web', 'studio'}
        ):
            raise ValueError(f'Unexpected desktop resource: {item}')
    required(resources / 'folio-solid-notices/LICENSE-MIT')
    required(resources / 'folio-solid-notices/runtime-notices.txt')
    required(resources / 'LICENSE')
    required(resources / 'THIRD_PARTY_NOTICES.md')
    if mac:
        required(resources / 'Folio.icns')
    inventory = resources / 'native-notices'
    native = json.loads(required(inventory / 'index.json').read_bytes())
    names = {pkg['name'] for pkg in native}
    if not REQUIRED <= names or FORBIDDEN & names:
        raise ValueError(f'Unexpected desktop dependencies, missing {sorted(REQUIRED-names)}, prohibited {sorted(FORBIDDEN&names)}')
    checked = set()
    for pkg in native:
        for filename in pkg['notices']:
            if filename in checked:
                continue
            if not re.fullmatch('[0-9a-f]{64}[.]txt', filename) or sha_file(required(inventory / filename)) != filename[:-4]:
                raise ValueError(f'Unexpected notice: {filename}')
            checked.add(filename)
    fonts = resources / 'fonts'
    for name in ['FolioSans-Regular.ttf', 'conversion.json', 'FolioSans-NOTICE.txt', 'NotoSans-OFL.txt']:
        if sha_file(required(fonts / name)) != sha_file(ROOT / 'public/pdfjs/fonts' / name):
            raise ValueError(f'Wrong font or attribution: {name}')
    if sha_file(required(fonts / 'GothicA1-OFL.txt')) != 'ed95c33f80ccca002e3a360b683c43368f9c5eb024e5b992abb51af3c10b59bc':
        raise ValueError('Wrong Gothic A1 license')

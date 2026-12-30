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
    for name, expected in {
        'GothicA1-OFL.txt': 'ed95c33f80ccca002e3a360b683c43368f9c5eb024e5b992abb51af3c10b59bc',
        'OFL-Inter.txt': '262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a',
        'OFL-JetBrainsMono.txt': 'a76abf002c49097d146e86740a3105a5d00450b1592e820a1109a8c5680cd697',
        'OFL-SourceSans3.txt': '56af9b9c6715597e458284a474dc118a50a4150e9d547c70f7b4a33c3e6a9328',
        'OFL-SourceSerif4.txt': 'c21d7293d87b6d7ab1d0229a2f55b77f33a7613a6a4e66f6693d68d7d8d09464',
    }.items():
        if sha_file(required(fonts / name)) != expected:
            raise ValueError(f'Wrong embedded font license: {name}')

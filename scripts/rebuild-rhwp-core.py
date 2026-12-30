#!/usr/bin/env python3
"""Verify bundled rhwp sources, or rebuild the pinned patched WASM without GitHub access.

Requires Python 3.12+, git, Rust 1.93.1 with wasm32-unknown-unknown, and wasm-pack 0.15.0.
Cargo may download dependencies from crates.io; Cargo.lock is enforced. --build compares
rebuilt files with the checked-in core. --install explicitly replaces them and updates
manifest hashes. Run npm run build:rhwp afterwards to refresh the public UI bundle.
"""
from pathlib import Path
import argparse, hashlib, json, os, shutil, subprocess, sys, tarfile, tempfile
from rhwp_template import ORIGINAL, check_template
from rhwp_notices import runtime_notices

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'vendor/rhwp'
MANIFEST = BASE / 'source/manifest.json'
NOTICES = BASE / 'RUNTIME-NOTICES.txt'
FILES = ('rhwp.js', 'rhwp.d.ts', 'rhwp_bg.wasm', 'rhwp_bg.wasm.d.ts')
PATCHES = (
    ('hangul-display.patch', 'displayPatchSha256'),
    ('nested-table-position.patch', 'tablePositionPatchSha256'),
    ('large-page-height.patch', 'largePagePatchSha256'),
    ('table-border-fill.patch', 'tableStylePatchSha256'),
    ('dependency-updates.patch', 'dependencyPatchSha256'),
)

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def remap_build_paths(env, work):
    """Panic messages in release WASM can carry Cargo's absolute file!() paths."""
    home = Path.home()
    roots = [(home, '/build/home'), (Path(env.get('CARGO_HOME', home / '.cargo')), '/build/cargo'),
             (Path(env.get('RUSTUP_HOME', home / '.rustup')), '/build/rust'),
             (Path(tempfile.gettempdir()), '/build/tmp'), (work, '/build/rhwp'),
             (Path(env['CARGO_TARGET_DIR']), '/build/target')]
    mappings = {str(p): dst for src, dst in roots for p in (src.absolute(), src.resolve()) if p.parent != p}
    flags = (env['CARGO_ENCODED_RUSTFLAGS'].split('\x1f') if 'CARGO_ENCODED_RUSTFLAGS' in env
             else env.get('RUSTFLAGS', '').split())
    flags.extend('--remap-path-prefix=' + src + '=' + mappings[src] for src in sorted(mappings, key=len))
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(filter(None, flags))

def check_wasm(path):
    data = path.read_bytes()
    if not data.startswith(b'\0asm\x01\0\0\0'):
        raise SystemExit('Expected a WebAssembly module')
    import re
    if (re.search(rb'/(?:Users|home)/[\w.-]+/|:[\\/]Users[\\/]|/private/(?:var/folders/[\w-]+|tmp)/', data)
            or ':\\Users\\'.encode('utf-16le') in data):
        raise SystemExit('Local build paths found in rhwp WASM. Rebuild the module with path remapping.')

def check_lock(manifest, lock, patched):
    review = json.loads((ROOT / 'docs/mpl-review.json').read_bytes())['rhwpWasm']
    if hashlib.sha256(lock).hexdigest() != review['baseCargoLockSha256']:
        raise SystemExit('RHWP source lockfile differs from the reviewed base')
    if patched != review['cargoLockSha256'] or patched != manifest['verification'].get('patchedLockSha256'):
        raise SystemExit('Review the patched RHWP lockfile before release')

def apply_patch(directory, patch, *, lock_only=False):
    # Extracted archives are outside the checkout, so .gitattributes cannot
    # protect the reviewed bytes from Git for Windows' automatic CRLF conversion.
    options = ['--include=Cargo.lock', '--allow-empty'] if lock_only else []
    subprocess.run(['git', '-c', 'core.autocrlf=false', 'apply', *options, str(patch)],
                   cwd=directory, check=True)

def verify_lock(manifest, lock):
    # Reconstruct the actual WASM lockfile without invoking Cargo or the network.
    with tempfile.TemporaryDirectory(prefix='officer-rhwp-lock-') as directory:
        path = Path(directory) / 'Cargo.lock'
        path.write_bytes(lock)
        for patch, _ in PATCHES:
            apply_patch(directory, BASE / 'patches' / patch, lock_only=True)
        check_lock(manifest, lock, digest(path))
        return path.read_bytes()

def verify(manifest, public=True):
    archive = BASE / 'source' / manifest['archive']
    if archive.parent != BASE / 'source':
        raise SystemExit('Invalid archive path')
    expected = [(archive, manifest['archiveSha256'])]
    expected += [(BASE / 'patches' / patch, manifest[key]) for patch, key in PATCHES]
    expected += [(BASE / 'core' / name, value) for name, value in manifest['artifacts'].items()]
    if set(manifest['artifacts']) != set(FILES):
        raise SystemExit('Incomplete core artifact manifest')
    for path, value in expected:
        if not path.is_file() or digest(path) != value:
            raise SystemExit(f'Hash mismatch: {path.relative_to(ROOT)}')
    checked = set()
    lock = None
    with tarfile.open(archive) as tar:
        for entry in tar:
            path = Path(entry.name)
            if path.is_absolute() or '..' in path.parts or not entry.isfile():
                raise SystemExit(f'Unsafe archive member: {entry.name}')
            if entry.name in ORIGINAL:
                check_template(entry.name,tar.extractfile(entry).read())
                checked.add(entry.name)
            if entry.name == 'Cargo.lock':
                if lock is not None:
                    raise SystemExit('Duplicate RHWP lockfile')
                lock = tar.extractfile(entry).read()
    if checked != set(ORIGINAL):
        raise SystemExit('Incomplete blank template or source normalization')
    if public:
        if not lock:
            raise SystemExit('Missing RHWP lockfile')
        verify_lock(manifest, lock)
        expected_notice = manifest.get('verification', {}).get('runtimeNoticesSha256')
        for path in (NOTICES, ROOT / 'public/rhwp/licenses' / NOTICES.name):
            if not path.is_file() or digest(path) != expected_notice:
                raise SystemExit('Missing or stale RHWP runtime notices. Check the rebuild and refresh the HWP bundle.')
        check_wasm(BASE / 'core' / 'rhwp_bg.wasm')
        if not manifest.get('verification', {}).get('rebuiltFromArchive'):
            raise SystemExit('Core rebuild from the published archive has not been verified')
        bundles = list((ROOT / 'public/rhwp').rglob('rhwp_bg*.wasm'))
        if not bundles or any(digest(p) != manifest['artifacts']['rhwp_bg.wasm'] for p in bundles):
            raise SystemExit('Public rhwp WASM is stale or missing; run npm run build:rhwp')
    print('Verified source archive, patch, core artifacts' + (' and public WASM.' if public else '.'))
    return lock


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--verify', action='store_true')
    mode.add_argument('--build', action='store_true')
    mode.add_argument('--install', action='store_true')
    args = parser.parse_args()
    manifest = json.loads(MANIFEST.read_text())
    verify(manifest, public=args.verify)
    if args.verify:
        return
    env = os.environ.copy()
    env.setdefault('CARGO_TARGET_DIR', str(Path(tempfile.gettempdir()) / 'officer-rhwp-build-target'))
    # Use the separately installed Command Line Tools when Xcode has pending setup.
    if sys.platform == 'darwin' and Path('/Library/Developer/CommandLineTools').is_dir():
        env.setdefault('DEVELOPER_DIR', '/Library/Developer/CommandLineTools')
    with tempfile.TemporaryDirectory(prefix='officer-rhwp-source-') as directory:
        work = Path(directory)
        remap_build_paths(env, work)
        with tarfile.open(BASE / 'source' / manifest['archive']) as tar:
            tar.extractall(work, filter='data')
        lock = (work / 'Cargo.lock').read_bytes()
        for patch, _ in PATCHES:
            apply_patch(work, BASE / 'patches' / patch)
        patched = digest(work / 'Cargo.lock')
        if not args.install:
            check_lock(manifest, lock, patched)
        rust = subprocess.check_output(['rustc', '--version'], cwd=work, env=env, text=True).strip()
        pack = subprocess.check_output(['wasm-pack', '--version'], text=True).strip()
        if not rust.startswith('rustc 1.93.1 ') or pack != 'wasm-pack 0.15.0':
            raise SystemExit(f'Expected Rust 1.93.1 and wasm-pack 0.15.0; got {rust}, {pack}')
        subprocess.run(['sh', 'scripts/wasm-pack-locked.sh', '--target', 'web', '--out-dir', 'officer-pkg'], cwd=work, env=env, check=True)
        check_wasm(work / 'officer-pkg/rhwp_bg.wasm')
        if digest(work / 'Cargo.lock') != patched:
            raise SystemExit('The RHWP build changed its lockfile')
        actual = {name: digest(work / 'officer-pkg' / name) for name in FILES}
        notices = runtime_notices(work, env)
        notice_sha = hashlib.sha256(notices).hexdigest()
        if args.install:
            NOTICES.write_bytes(notices)
            for name in FILES:
                shutil.copyfile(work / 'officer-pkg' / name, BASE / 'core' / name)
            manifest['artifacts'] = actual
            manifest['verification'] = {
                'rebuiltFromArchive': True, 'rust': '1.93.1', 'wasmPack': pack,
                'command': 'python3 scripts/rebuild-rhwp-core.py --install',
                'byteIdenticalRebuild': 'not-tested',
                'paths': 'rustc --remap-path-prefix via CARGO_ENCODED_RUSTFLAGS',
                'patchedLockSha256': patched,
                'runtimeNoticesSha256': notice_sha,
            }
            MANIFEST.write_text(json.dumps(manifest, indent=2) + '\n')
            print('Installed rebuilt core. Refresh the public HWP bundle and run engine tests.')
        elif actual != manifest['artifacts']:
            raise SystemExit('Rebuild differs from bundled core; inspect before using --install.')
        elif (notice_sha != manifest['verification'].get('runtimeNoticesSha256')
                or NOTICES.read_bytes() != notices):
            raise SystemExit('Review RHWP runtime notices and crate selections.')
        else:
            print('All four rebuilt core files and the runtime notices match the reviewed hashes.')

if __name__ == '__main__':
    main()

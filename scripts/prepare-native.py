#!/usr/bin/env python3
"""Prepare the pinned RHWP, GPUI and Studio inputs for all desktop targets."""
import json
from pathlib import Path
import runpy
import shutil
import tarfile
import tempfile

core = runpy.run_path(str(Path(__file__).with_name('rebuild-rhwp-core.py')))
source = core['BASE']
manifest = json.loads(core['MANIFEST'].read_text())
core['verify'](manifest, public=False)
patches = core['PATCHES']
key = '\n'.join([manifest['archiveSha256'], *(manifest[field] for _, field in patches)])
deps = core['ROOT'] / 'native/.deps'
out = deps / 'rhwp'
marker = '.folio-source'
deps.mkdir(exist_ok=True)
if deps.is_symlink() or out.is_symlink():
    raise SystemExit("Use a regular directory for Folio's generated native dependencies")


def prepare_windows():
    # Cargo resolves path dependencies for all target triples when reading the lock.
    root = core['ROOT'] / 'vendor/native/gpui'
    package = 'gpui_platform_windows-0.3.0'
    archive = root / (package + '.crate')
    patch = root / 'windows.patch'
    checks = {
        archive: '95287a8a84146797f782a341fabb59650cb433cb24c5b02711406c3a5b30b700',
        patch: 'ab18b11e01dd98685a1efbf91acdca23d67c89926af24b1d21c5db331e5a3b06',
    }
    for file, expected in checks.items():
        if core['digest'](file) != expected:
            raise SystemExit(f'Unexpected Windows GPUI input: {file.name}')
    stamp = '\n'.join(checks.values())
    platform = deps / 'gpui_platform_windows'
    if platform.is_symlink() or (platform.exists() and not (platform / marker).is_file()):
        raise SystemExit(f'Unrecognized Windows dependency directory: {platform}')
    if (platform / marker).is_file() and (platform / marker).read_text() == stamp:
        return
    with tempfile.TemporaryDirectory(prefix='folio-gpui-') as tmp:
        with tarfile.open(archive) as sources:
            sources.extractall(tmp, filter='data')
        directory = Path(tmp) / package
        core['apply_patch'](directory, patch)
        (directory / marker).write_text(stamp)
        with tempfile.TemporaryDirectory(dir=deps) as stage:
            target = Path(stage) / package
            shutil.copytree(directory, target)
            if platform.exists():
                platform.rename(Path(stage) / 'previous')
            target.rename(platform)


prepare_windows()
runpy.run_path(str(Path(__file__).with_name('prepare-studio-font.py')))['main']()
runpy.run_path(str(Path(__file__).with_name('prepare-studio-native.py')))['main']()
if (out / marker).is_file() and (out / marker).read_text() == key:
    raise SystemExit(0)
if out.exists() and not (out / marker).is_file():
    raise SystemExit('Unrecognized directory at native/.deps/rhwp. Move it aside to proceed.')
with tempfile.TemporaryDirectory(prefix='folio-core-') as tmp:
    work = Path(tmp)
    with tarfile.open(source / 'source' / manifest['archive']) as archive:
        archive.extractall(work, filter='data')
    lock = (work / 'Cargo.lock').read_bytes()
    for patch, _ in patches:
        core['apply_patch'](work, source / 'patches' / patch)
    core['check_lock'](manifest, lock, core['digest'](work / 'Cargo.lock'))
    # A path dependency only needs the Rust library. The cdylib duplicates it.
    project = work / 'Cargo.toml'
    project.write_text(project.read_text().replace('crate-type = ["rlib", "cdylib"]', 'crate-type = ["rlib"]'))
    (work / marker).write_text(key)
    with tempfile.TemporaryDirectory(dir=deps) as stage:
        target = Path(stage) / 'rhwp'
        shutil.copytree(work, target)
        if out.exists():
            out.rename(Path(stage) / 'previous')
        target.rename(out)

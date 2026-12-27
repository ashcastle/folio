#!/usr/bin/env python3
"""Prepare the *same* pinned RHWP sources used by the WebAssembly build for GPUI."""
import json
from pathlib import Path
import runpy
import shutil
import subprocess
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
        subprocess.run(['git', 'apply', str(source / 'patches' / patch)], cwd=work, check=True)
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

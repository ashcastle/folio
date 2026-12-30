#!/usr/bin/env python3
"""Prepare pinned headless Studio crates, without building their UI applications."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'native/.deps/studio'
INPUTS = json.loads((ROOT / 'engines/studio/provenance.json').read_bytes())['inputs']
ENGINES = 'cad vector fig design word grid deck pdf texture material'.split()
LIBS = '4db2094c60e0d3ba51f51eddf8af9f7619290e8c'
MARKER = '.folio-source'


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def prepare(name):
    spec = INPUTS[name]
    rev = spec['revision']
    if not re.fullmatch(r'[0-9a-f]{40}', rev) or not re.fullmatch(r'storytold/[a-z-]+', spec['repo']):
        raise ValueError('Invalid engine source')
    key = digest(Path(__file__)) + '\n' + json.dumps(spec, sort_keys=True)
    patch = ROOT / 'native/patches' / f'{name}.patch'
    if patch.exists():
        key += '\n' + digest(patch)
    target = OUT / name
    if target.is_symlink() or (target.exists() and not (target / MARKER).is_file()):
        raise ValueError(f'Unrecognized native engine directory: {target}')
    if (target / MARKER).is_file() and (target / MARKER).read_text() == key:
        return
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        source = Path(tmp) / name
        source.mkdir()
        repo = 'https://github.com/' + spec['repo'] + '.git'
        cache = os.environ.get('FOLIO_ENGINE_SOURCES')
        if cache and (Path(cache) / name / '.git').exists():
            repo = str((Path(cache) / name).resolve())

        def git(*args):
            # WordCraft declares text=auto. With autocrlf disabled, Git still
            # uses core.eol (native by default) for those files on Windows.
            return subprocess.check_output(
                ['git', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.longpaths=true',
                 '-C', str(source), *args], text=True).strip()

        git('init', '-q', '--template=')
        git('fetch', '--quiet', '--depth=1', '--no-tags', repo, rev)
        if git('rev-parse', '--verify', 'FETCH_HEAD^{commit}') != rev:
            raise ValueError(f'Unexpected commit for {name}')
        git('checkout', '--quiet', '--detach', rev)
        if patch.exists():
            git('apply', str(patch))
        # Never ship or depend on the checkout's local Git configuration.
        shutil.rmtree(source / '.git', onexc=remove_readonly)
        for filename, expected in [('Cargo.toml', spec['cargoSha256']), ('Cargo.lock', spec['lockSha256']),
                                   (spec['license']['path'], spec['license']['sha256'])]:
            if digest(source / filename) != expected:
                raise ValueError(f'Unexpected {name} input: {filename}')
        # One revision for the document types shared between the engines.
        # Otherwise Cargo links separate copies of the same renderer and codecs.
        for manifest in [source / 'Cargo.toml', *source.glob('crates/*/Cargo.toml')]:
            text = manifest.read_text(encoding='utf-8')
            merged = re.sub(r'(git\s*=\s*"https://github.com/storytold/craft-libs(?:\.git)?"[^\n]*?rev\s*=\s*")[0-9a-f]{10,40}"',
                            r'\g<1>' + LIBS + '"', text)
            if text != merged:
                manifest.write_bytes(merged.encode('utf-8'))
        (source / MARKER).write_text(key)
        if target.exists():
            target.rename(Path(tmp) / 'previous')
        source.rename(target)


def remove_readonly(func, path, exc):
    if not isinstance(exc, PermissionError):
        raise exc
    os.chmod(path, 0o700)
    func(path)


def main():
    if OUT.is_symlink() or OUT.parent.is_symlink():
        raise ValueError('Use a regular directory for native dependencies')
    OUT.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(prepare, ENGINES))


if __name__ == '__main__':
    main()

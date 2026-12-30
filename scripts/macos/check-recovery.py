"""Interrupt an isolated GPUI visual-test build and reopen a real draft."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--captures', type=Path)
    args = parser.parse_args()
    binary = args.binary.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix='folio-recovery-') as name:
        root = Path(name)
        data = root / 'Library/Application Support/com.estimate.editor/Recovery-v1'
        env = dict(os.environ, HOME=name, FOLIO_CHECK_RECOVERY='write')
        env.pop('FOLIO_CHECK_DESIGN', None)
        writer = subprocess.Popen([binary, '--native-check', root / 'write'], env=env, cwd=root)
        try:
            until = time.monotonic() + 120
            while not (any(data.glob('*.edits')) and any(data.glob('*.project/revision.ofani'))):
                if writer.poll() is not None or time.monotonic() >= until:
                    raise RuntimeError('Both the document and project need a complete draft')
                time.sleep(0.05)
        finally:
            writer.kill()
            writer.wait(timeout=10)
        if writer.returncode != -9:
            raise RuntimeError('The writer must be force-quit before reopening')
        env['FOLIO_CHECK_RECOVERY'] = 'read'
        out = args.captures.absolute() if args.captures else root / 'read'
        subprocess.run([binary, '--native-check', out], env=env, cwd=root, check=True, timeout=130)
        if any(data.iterdir()):
            raise RuntimeError('Saving the recovered copy left draft data behind')
        print('GPUI force-quit, restore, Save As and cleanup passed for the document and project')


if __name__ == '__main__':
    main()

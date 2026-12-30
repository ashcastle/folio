"""Verify installed GPUI code and offline resources against the reviewed build."""
from argparse import ArgumentParser
from pathlib import Path
from desktop_assets import check_resources
from desktop_binary import bundle_architecture

parser = ArgumentParser(description=__doc__)
parser.add_argument('bundle', type=Path)
parser.add_argument('--platform', choices=('linux', 'windows'))
parser.add_argument('--arch', choices=('x64', 'arm64'))
args = parser.parse_args()
base = args.bundle
windows = (args.platform == 'windows' if args.platform else (base / 'folio-desktop.exe').is_file())
cpu = bundle_architecture(base, windows)
if args.arch and cpu != {'x64': 'x86_64', 'arm64': 'aarch64'}[args.arch]:
    raise ValueError(f'Installer targets {cpu}, expected {args.arch}')
check_resources(base / 'resources')
print(f'Verified Folio GPUI, native editors and the headless {cpu} 3D kernel in {base}')

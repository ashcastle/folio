"""Read target information from the shipped files, independent of the build host."""
import os
import mmap
from pathlib import Path
import plistlib
import re
import struct
import subprocess


MAC_MODELER = Path('Contents/Helpers/Folio 3D.app')


def mac_modeler(app: Path, parent: dict) -> Path:
    """Check the private 3D app before composing or installing the Mac bundle."""
    child = app / MAC_MODELER
    info = plistlib.loads((child / 'Contents/Info.plist').read_bytes())
    executable = child / 'Contents/MacOS/folio-solid'
    if (child.is_symlink() or executable.is_symlink() or not executable.is_file()
            or info.get('CFBundleIdentifier') != 'com.estimate.editor.model'
            or info.get('CFBundleExecutable') != executable.name
            or info.get('CFBundlePackageType') != 'APPL' or info.get('CFBundleDocumentTypes')
            or info.get('LSBackgroundOnly') is not True
            or any(info.get(key) != parent[key] for key in
                   ('CFBundleShortVersionString', 'CFBundleVersion', 'LSMinimumSystemVersion'))):
        raise ValueError('Missing or incompatible Folio 3D helper application')
    return executable


def check_mac_build_paths(binary: Path) -> None:
    # The modeler includes *literal* path separators for detecting Windows
    # names and classifying temporary files. Only those exact adjacent strings
    # are expected. A concrete user, checkout or temporary path is an error.
    prefixes = {b'/Users/': b'\\Users\\', b'/var/folders/': b'/appdata/local/temp',
                b'/private/tmp/': None}
    # A universal image can exceed 1 GiB. Scan the mapping without copying it.
    with binary.open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        for prefix, literal in prefixes.items():
            start = 0
            while (offset := data.find(prefix, start)) != -1:
                start = offset + len(prefix)
                if literal is None or data[start:start + len(literal)] != literal:
                    raise ValueError('Build paths in the executable')


def architecture(binary: Path, windows: bool) -> str:
    bad = ValueError(f'Invalid or unsupported Folio binary: {binary}')
    if binary.is_symlink() or not binary.is_file():
        raise bad
    with binary.open('rb') as stream:
        header = stream.read(64)
        if len(header) != 64:
            raise bad
        if windows:
            if header[:2] != b'MZ':
                raise bad
            stream.seek(struct.unpack_from('<I', header, 60)[0])
            image = stream.read(26)
            if len(image) != 26 or image[:4] != b'PE\0\0' or image[24:26] != b'\x0b\x02':
                raise bad
            cpu = {0x8664: 'x86_64', 0xaa64: 'aarch64'}.get(struct.unpack_from('<H', image, 4)[0])
        else:
            if header[:6] != b'\x7fELF\x02\x01' or (os.name == 'posix' and not binary.stat().st_mode & 0o111):
                raise bad
            cpu = {62: 'x86_64', 183: 'aarch64'}.get(struct.unpack_from('<H', header, 18)[0])
    if not cpu:
        raise bad
    return cpu


def check_windows_print_imports(binary: Path) -> None:
    """Check a development binary, which may use the default file alignment."""
    _check_windows_image(binary, release=False)


def _check_windows_image(binary: Path, *, release: bool) -> None:
    """Check release page boundaries and reject mandatory printing components.

    Both delay imports and ordinary strings can mention these names. Inspect
    only the ordinary PE32+ import table, including when packaging on Unix.
    """
    bad = ValueError(f'Invalid Windows import table: {binary}')
    with binary.open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        def read(fmt, at):
            try:
                return struct.unpack_from('<' + fmt, data, at)
            except struct.error as exc:
                raise bad from exc

        pe, = read('I', 60)
        sections, optional_size = read('H12xH', pe + 6)
        optional = pe + 24
        if not 0 < sections <= 96 or optional_size < 128 or read('I', optional + 108)[0] < 2:
            raise bad
        table, length = read('II', optional + 120)
        ranges = [read('III', optional + optional_size + 40 * i + 12) for i in range(sections)]
        if release:
            # Verify the stripped image, including actual section offsets.
            # A zero-length section such as .bss has no data on disk.
            if read('II', optional + 32) != (4096, 4096) or any(
                start % 4096 or (size and pos % 4096) for start, size, pos in ranges
            ):
                raise ValueError(f'Windows image must use 4 KiB page alignment: {binary}')

        def offset(address, size):
            for start, raw_size, pos in ranges:
                if start <= address and address + size <= start + raw_size:
                    file_pos = pos + address - start
                    if file_pos + size <= len(data):
                        return file_pos
            raise bad

        # A Folio executable always imports functions from the Windows API.
        for i in range(0, min(length, 20 * 4096) - 19, 20):
            record = read('5I', offset(table + i, 20))
            if not any(record) and i:
                return
            pos = offset(record[3], 1)
            end = data.find(b'\0', pos, pos + 260)
            if end <= pos:
                raise bad
            name = data[pos:end].lower()
            if name in (b'windows.data.pdf.dll', b'prntvpt.dll'):
                raise ValueError(f'Optional printing DLL required at startup: {name.decode()} in {binary}')
        raise bad


def bundle_architecture(bundle: Path, windows: bool) -> str:
    suffix = '.exe' if windows else ''
    cpu = architecture(bundle / ('folio-desktop' + suffix), windows)
    if cpu != architecture(bundle / ('folio-solid' + suffix), windows):
        raise ValueError('The GPUI editor and 3D modeler target different CPUs')
    if windows:
        for name in ('folio-desktop.exe', 'folio-solid.exe'):
            _check_windows_image(bundle / name, release=True)
    return cpu


def required_glibc(bundle: Path) -> str:
    """Use the loader's version requirements, including those from the modeler."""
    versions = []
    for name in ('folio-desktop', 'folio-solid'):
        result = subprocess.run(['readelf', '--wide', '--version-info', bundle / name],
                                capture_output=True, text=True, check=True,
                                env={**os.environ, 'LC_ALL': 'C'})
        found = re.findall(r'\bName: GLIBC_(\d+(?:\.\d+)+)\s+Flags: none\b', result.stdout)
        if not found:
            raise ValueError(f'Cannot identify glibc requirements for {name}')
        versions.extend(found)
    return max(versions, key=lambda value: tuple(map(int, value.split('.'))))

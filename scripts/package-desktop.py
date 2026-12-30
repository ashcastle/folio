"""Wrap the staged Folio GPUI tree in a current-user NSIS installer or DEB and RPM."""
from argparse import ArgumentParser
import json
import os
from pathlib import Path, PureWindowsPath
import platform
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED
from xml.etree import ElementTree as ET
from desktop_binary import bundle_architecture, required_glibc

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = json.loads((ROOT / 'package.json').read_bytes())
VERSION = PACKAGE['version']
BUILD = PACKAGE['desktopBuild']
ASSOCIATIONS = json.loads((ROOT / 'native/desktop.json').read_bytes())['fileAssociations']


def run(*args, **kwargs):
    subprocess.run(list(map(str, args)), check=True, **kwargs)


def linux_associations(image):
    # Some shared-mime-info versions report SolidCraft documents as ZIP
    # and STEP models as text. Avoid generic .sc and .asm file associations.
    packages = image / 'usr/share/mime/packages'
    packages.mkdir(parents=True)
    mime_info = ET.fromstring('''<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-solidcraft">
    <comment>SolidCraft design</comment>
    <comment xml:lang="ko">SolidCraft 3D 설계</comment>
    <glob pattern="*.solidcraft"/>
    <glob pattern="*.scprt"/>
    <glob pattern="*.scasm"/>
    <glob pattern="*.scdwg"/>
  </mime-type>
  <mime-type type="model/step">
    <comment>STEP model</comment>
    <comment xml:lang="ko">STEP 모델</comment>
    <glob pattern="*.step"/>
    <glob pattern="*.stp"/>
  </mime-type>
</mime-info>
''')
    namespace = 'http://www.freedesktop.org/standards/shared-mime-info'
    ET.register_namespace('', namespace)
    for item in ASSOCIATIONS:
        mime = item.get('mimeType', '')
        if mime.startswith('application/x-folio-'):
            kind = ET.SubElement(mime_info, f'{{{namespace}}}mime-type', type=mime)
            ET.SubElement(kind, f'{{{namespace}}}comment').text = 'Folio ' + item['ext'][0].upper()
            ET.SubElement(kind, f'{{{namespace}}}comment', {'xml:lang': 'ko'}).text = item['name']
            for extension in item['ext']:
                ET.SubElement(kind, f'{{{namespace}}}glob', pattern='*.' + extension)
    ET.indent(mime_info)
    ET.ElementTree(mime_info).write(packages / 'com.estimate.editor.xml', encoding='utf-8', xml_declaration=True)
    applications = image / 'usr/share/applications'
    applications.mkdir(parents=True)
    types = [mime for item in ASSOCIATIONS
             for mime in (item.get('mimeTypes') or [item.get('mimeType')]) if mime]
    (applications / 'com.estimate.editor.desktop').write_text(
        '[Desktop Entry]\nType=Application\nName=Folio\nExec=folio-desktop %F\n'
        'Icon=folio\nTerminal=false\nCategories=Office;Graphics;\n'
        'MimeType=' + ';'.join(types) + ';\n', encoding='utf8')


def linux(bundle, output, temp):
    cpu = bundle_architecture(bundle, False)
    glibc = required_glibc(bundle)
    deb_arch, rpm_arch = {'x86_64': ('amd64', 'x86_64'), 'aarch64': ('arm64', 'aarch64')}[cpu]
    image = temp / 'image'
    dest = image / 'usr/lib/folio'
    shutil.copytree(bundle, dest)
    command = image / 'usr/bin/folio-desktop'
    command.parent.mkdir(parents=True)
    command.symlink_to('../lib/folio/folio-desktop')
    linux_associations(image)
    icons = image / 'usr/share/icons/hicolor/256x256/apps'
    icons.mkdir(parents=True)
    shutil.copyfile(dest / 'resources/Folio.png', icons / 'folio.png')
    for executable in dest.glob('folio-*'):
        if executable.is_file():
            loader = {'x86_64':'/lib64/ld-linux-x86-64.so.2', 'aarch64':'/lib/ld-linux-aarch64.so.1'}[cpu]
            command = ['ldd'] if cpu == platform.machine() else [loader, '--list']
            result = subprocess.run([*command, executable], capture_output=True, text=True, check=True)
            if 'not found' in result.stdout:
                raise ValueError('Missing library in ' + str(executable) + '\n' + result.stdout)
    # Build the RPM from the same staged files, without distro-specific
    # stripping or rewriting its already optimized Rust executables.
    spec = temp / 'folio.spec'
    spec.write_text(f'''%global debug_package %{{nil}}
%global __os_install_post %{{nil}}
%global _build_id_links none
Name: folio
Version: {VERSION}
Release: {BUILD}
Summary: Folio desktop editor
License: AGPL-3.0-only
Requires: alsa-lib, fontconfig, libxkbcommon-x11, libX11, libxcb, libwayland-client, vulkan-loader, xdg-utils, shared-mime-info

%description
GPUI document editor and creative tools.

%install
mkdir -p "%{{buildroot}}"
cp -a "%{{_topdir}}/image/usr" "%{{buildroot}}/"

%files
/usr/bin/folio-desktop
/usr/lib/folio
/usr/share/applications/com.estimate.editor.desktop
/usr/share/mime/packages/com.estimate.editor.xml
/usr/share/icons/hicolor/256x256/apps/folio.png
''', encoding='utf8')
    # A Debian build host may have no system RPM database. Package as the
    # current user without opening or creating one under /var/lib/rpm.
    database = temp / 'rpmdb'
    database.mkdir()
    run('rpm', '--dbpath', database, '--initdb')
    run('rpmbuild', '-bb', '--target', rpm_arch, '--define', f'_topdir {temp}',
        '--define', f'_dbpath {database}', '--define', '_binary_payload w3.zstdio', spec)
    [rpm] = (temp / 'RPMS' / rpm_arch).glob('*.rpm')
    run('rpm', '--dbpath', database, '-K', rpm)
    metadata = image / 'DEBIAN'
    metadata.mkdir()
    (metadata / 'control').write_text(f'''Package: folio
Version: {VERSION}-{BUILD}
Section: editors
Priority: optional
Architecture: {deb_arch}
Maintainer: Folio <noreply@users.noreply.github.com>
Depends: libc6 (>= {glibc}), libgcc-s1, libstdc++6, libasound2t64 | libasound2, libfontconfig1, libfreetype6, libxkbcommon0, libxkbcommon-x11-0, libx11-6, libx11-xcb1, libxcb1, libwayland-client0, libwayland-cursor0, libvulkan1, xdg-utils, shared-mime-info
Recommends: mesa-vulkan-drivers, xdg-desktop-portal, fonts-noto-cjk
Description: Folio GPUI document editor and creative tools
''', encoding='utf8')
    deb = temp / 'Folio.deb'
    run('dpkg-deb', '--root-owner-group', '-Zxz', '-z2', '--build', image, deb)
    shutil.copyfile(rpm, output / 'Folio.rpm')
    shutil.copyfile(deb, output / 'Folio.deb')


def nsis_script(bundle):
    arm = bundle_architecture(bundle, True) == 'aarch64'
    supported = '${IsNativeARM64}' if arm else '${RunningX64}'
    cpu = 'ARM64' if arm else 'x64'
    # Use an x64 setup launcher when the compiler ships it. ARM64 packages
    # keep the x86 launcher so they don't require x64 emulation.
    launcher = '' if arm else r'''!if /FileExists "${NSISDIR}\Stubs\lzma_solid-amd64-unicode"
Target amd64-unicode
!endif
'''
    # Delete only files installed by this exact build. Never remove an
    # arbitrary installation directory recursively, including with /D=.
    files, directories = [], []
    for path in sorted(bundle.rglob('*'), reverse=True):
        name = str(PureWindowsPath(path.relative_to(bundle)))
        if re.search(r'["$\r\n]', name) or len(name) > 190:
            raise ValueError(f'Unsupported Windows resource name: {name!r}')
        (directories if path.is_dir() else files).append(name)
    remove = '\n'.join([f'  Delete "$INSTDIR\\{name}"' for name in files]
                       + [f'  RMDir "$INSTDIR\\{name}"' for name in directories])
    association = '\n'.join(
        f'  WriteRegStr HKCU "Software\\Classes\\Applications\\folio-desktop.exe\\SupportedTypes" ".{ext}" ""'
        for item in ASSOCIATIONS for ext in item['ext'])
    # Keep the beta's shortcuts and uninstall metadata intact when both
    # desktop hosts are installed. Pin the new shortcut to the GPUI binary.
    return launcher + r'''Unicode true
!include "LogicLib.nsh"
!include "x64.nsh"
Name "Folio (GPUI)"
OutFile "Folio.exe"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Folio GPUI"
InstallDirRegKey HKCU "Software\Folio.GPUI" "InstallDir"
SetCompressor /SOLID lzma
Icon "payload\resources\Folio.ico"
UninstallIcon "payload\resources\Folio.ico"
Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Function .onInit
  ${IfNot} @SUPPORTED@
    MessageBox MB_OK|MB_ICONSTOP "This Folio package requires Windows @CPU@. Choose the installer for your processor." /SD IDOK
    SetErrorLevel 1633
    Abort
  ${EndIf}
FunctionEnd
Section "Folio"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "payload\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Folio.GPUI" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Classes\Applications\folio-desktop.exe" "FriendlyAppName" "Folio (GPUI)"
  WriteRegStr HKCU "Software\Classes\Applications\folio-desktop.exe\shell\open\command" "" '"$INSTDIR\folio-desktop.exe" "%1"'
'''.replace('@SUPPORTED@', supported).replace('@CPU@', cpu) + association + r'''
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Folio.GPUI" "DisplayName" "Folio (GPUI)"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Folio.GPUI" "DisplayVersion" "@BUILD@"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Folio.GPUI" "DisplayIcon" "$INSTDIR\resources\Folio.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Folio.GPUI" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  CreateShortcut "$SMPROGRAMS\Folio (GPUI).lnk" "$INSTDIR\folio-desktop.exe" "" "$INSTDIR\resources\Folio.ico"
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "Software\Folio.GPUI" "InstallDir"
  StrCmp $0 "$INSTDIR" 0 removeFiles
  Delete "$SMPROGRAMS\Folio (GPUI).lnk"
  DeleteRegKey HKCU "Software\Classes\Applications\folio-desktop.exe"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Folio.GPUI"
  DeleteRegValue HKCU "Software\Folio.GPUI" "InstallDir"
  DeleteRegKey /ifempty HKCU "Software\Folio.GPUI"
  removeFiles:
'''.replace('@BUILD@', BUILD) + remove + r'''
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
'''


def windows(bundle, output, temp):
    shutil.copytree(bundle, temp / 'payload')
    (temp / 'installer.nsi').write_text(nsis_script(bundle), encoding='utf-8-sig')
    run('makensis', 'installer.nsi', cwd=temp)
    shutil.copyfile(temp / 'Folio.exe', output / 'Folio.exe')


def portable_windows(bundle, output, temp):
    # Keep a single folder so unpacking into Downloads cannot mix builds.
    # Windows Explorer can extract this without running an installer.
    archive = temp / 'Folio-portable.zip'
    with ZipFile(archive, 'x', compression=ZIP_DEFLATED, compresslevel=4) as zip_file:
        for path in sorted(bundle.rglob('*')):
            if path.is_file():
                zip_file.write(path, Path('Folio') / path.relative_to(bundle))
    with ZipFile(archive) as zip_file:
        damaged = zip_file.testzip()
        if damaged:
            raise ValueError(f'Damaged portable file: {damaged}')
    shutil.copyfile(archive, output / archive.name)


def scratch_parent(root, target):
    # Concurrent builds can exhaust a small tmpfs while staging copies of
    # the 3D engine. On Linux use the build volume unless a temp location
    # was requested. Keep shell and macro syntax out of RPM's _topdir.
    if sys.platform != 'linux' or any(os.environ.get(k) for k in ('TMPDIR', 'TEMP', 'TMP')):
        return None
    if target == 'linux' and not re.fullmatch(r'[/a-zA-Z0-9_.+-]+', str(root)):
        return None
    return root


def main():
    parser = ArgumentParser(description=__doc__)
    triple = os.environ.get('CARGO_BUILD_TARGET', '')
    output = Path(os.environ.get('CARGO_TARGET_DIR', ROOT / 'native/target'))
    parser.add_argument('--bundle-root', type=Path, default=output / triple / 'release/bundle')
    parser.add_argument('--platform', choices=('linux', 'windows'),
                        default='windows' if sys.platform == 'win32' or '-windows-' in triple else 'linux')
    parser.add_argument('--portable', action='store_true', help='Include an install-free ZIP for Windows')
    args = parser.parse_args()
    root = args.bundle_root.resolve()
    target = args.platform
    if args.portable and target != 'windows':
        parser.error('--portable is only available for Windows')
    bundle = root / target / 'Folio'
    if not re.fullmatch(r'\d+\.\d+\.\d+', VERSION) or not re.fullmatch(r'\d+\.\d+', BUILD):
        raise ValueError('Unexpected application version')
    if bundle.is_symlink() or any(path.is_symlink() for path in bundle.rglob('*')):
        raise ValueError('Unexpected link in the desktop payload')
    run(sys.executable, ROOT / 'scripts/check-installer.py', bundle, '--platform', target)
    output = root / 'installers'
    output.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix='folio-package-', dir=scratch_parent(root, target)) as folder:
        temp = Path(folder)
        (windows if target == 'windows' else linux)(bundle, output, temp)
        if args.portable:
            portable_windows(bundle, output, temp)
    print('Folio packages', output)


if __name__ == '__main__':
    main()

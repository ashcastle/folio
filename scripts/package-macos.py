#!/usr/bin/env python3
"""Create a script-free macOS GUI installer and a small handoff DMG.

The source app must already be built and signed. No credentials, user profile,
quarantine changes, global security changes or post-install commands are included.
"""
import argparse
import hashlib
import json
import mmap
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from desktop_assets import check_resources
from desktop_binary import mac_modeler
from macos.installer_plugins import build_plugins
from macos.installer_cli import cli_component, choices, verify_cli, verify_choices


def run(*args):
    return subprocess.check_output([str(arg) for arg in args], stderr=subprocess.STDOUT, text=True)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def inventory(root):
    return {str(path.relative_to(root)): (sha(path), path.stat().st_mode & 0o777)
            for path in sorted(root.rglob('*')) if path.is_file()}


def build_paths_absent(expanded):
    """Check the expanded installer, including native plug-ins and bundled resources."""
    dirs = [Path.home(), Path(__file__).resolve().parents[1], Path(tempfile.gettempdir())]
    if os.environ.get('CARGO_TARGET_DIR'):
        dirs.append(Path(os.environ['CARGO_TARGET_DIR']))
    prefixes = {os.fsencode(str(path) + '/') for directory in dirs
                for path in (directory.absolute(), directory.resolve()) if path != Path('/')}
    for item in expanded.rglob('*'):
        if item.is_symlink() or not item.is_file() or not item.stat().st_size:
            continue
        with item.open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
            if any(data.find(prefix) >= 0 for prefix in prefixes):
                print('Build path detected in', item.relative_to(expanded),
                      '— use npm run build:mac to remap local source paths.')
                return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--name', help='Output basename (defaults to the version of the supplied app)')
    parser.add_argument('--keep-pkg', action='store_true', help='Also retain the standalone PKG already contained in the DMG')
    args = parser.parse_args()
    app = args.app.resolve()
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    version = info['CFBundleVersion']
    if not args.name:
        args.name = f"Folio-{info['CFBundleShortVersionString']}-{version}-AppleSilicon"
    if Path(args.name).name != args.name:
        parser.error('Use a filename without a directory for --name.')
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    pkg = output / (args.name + '.pkg')
    dmg = output / (args.name + '.dmg')
    if pkg.exists() or dmg.exists():
        raise SystemExit('Refusing to overwrite an existing release. Choose another --name.')
    identifier = info['CFBundleIdentifier']
    minimum = info['LSMinimumSystemVersion']
    executable = app / 'Contents/MacOS' / info['CFBundleExecutable']
    assert run('lipo', '-archs', executable).strip() == 'arm64'
    assert executable.name == 'folio-desktop', 'Build the GPUI application before packaging'
    helper = mac_modeler(app, info)
    assert run('lipo', '-archs', helper).strip() == 'arm64', 'The native 3D engine must match the app'
    assert identifier == 'com.estimate.editor', 'Check the app and installer destination identifiers'
    check_resources(app / 'Contents/Resources', mac=True)
    signature = run('codesign', '--verify', '--deep', '--strict', '--verbose=2', '-R=identifier "com.estimate.editor"', app)
    dependencies = run('otool', '-L', executable, helper)
    for line in dependencies.splitlines()[1:]:
        library = line.strip().split(' (')[0]
        if library != str(helper) + ':' and not library.startswith(('/System/Library/', '/usr/lib/')):
            raise SystemExit('Non-system dependency needs explicit bundling: ' + library)
    with tempfile.TemporaryDirectory(prefix='officer-package-') as temp:
        work = Path(temp)
        payload = work / 'payload'
        staged = payload / 'Applications/Folio.app'
        staged.parent.mkdir(parents=True)
        # ditto preserves executable permissions and the sealed bundle.
        run('ditto', '--noqtn', app, staged)
        assert inventory(staged) == inventory(app)
        components = work / 'components.plist'
        run('pkgbuild', '--analyze', '--root', payload, components)
        entries = plistlib.loads(components.read_bytes())
        assert len(entries) == 1
        entries[0].update(BundleIsRelocatable=False, BundleIsVersionChecked=False,
                          BundleHasStrictIdentifier=True, BundleOverwriteAction='upgrade')
        components.write_bytes(plistlib.dumps(entries))
        component = work / 'Folio-component.pkg'
        run('pkgbuild', '--root', payload, '--component-plist', components,
            '--identifier', identifier + '.pkg', '--version', version,
            '--install-location', '/', '--ownership', 'recommended', component)
        cli_package, binary = cli_component(run, app, work, identifier, version)
        requirements = work / 'requirements.plist'
        requirements.write_bytes(plistlib.dumps({'arch': ['arm64'], 'os': [minimum]}))
        plugins, plugin_tests = build_plugins(app, work, binary)
        distribution = work / 'distribution.xml'
        run('productbuild', '--synthesize', '--product', requirements,
            '--package', component, '--package', cli_package, distribution)
        tree = ET.parse(distribution)
        root = tree.getroot()
        ET.SubElement(root, 'title').text = 'Folio 설치'
        ET.SubElement(root, 'welcome', {'file': 'welcome.html', 'mime-type': 'text/html'})
        ET.SubElement(root, 'conclusion', {'file': 'conclusion.html', 'mime-type': 'text/html'})
        options = root.find('options')
        assert options is not None
        options.set('hostArchitectures', 'arm64')
        choices(root, identifier, component, cli_package)
        domains = root.find('domains')
        if domains is None:
            domains = ET.SubElement(root, 'domains')
        domains.attrib.update(enable_anywhere='false', enable_currentUserHome='false', enable_localSystem='true')
        close = ET.SubElement(ET.SubElement(root, 'pkg-ref', {'id': identifier + '.pkg'}), 'must-close')
        ET.SubElement(close, 'app', {'id': identifier})
        tree.write(distribution, encoding='utf-8', xml_declaration=True)
        resources = work / 'resources'
        resources.mkdir()
        (resources / 'welcome.html').write_text('''<!doctype html><html lang="ko"><meta charset="utf-8"><body>
<h2>Folio 설치</h2><p>Apple Silicon Mac의 응용 프로그램 폴더에 Folio를 설치합니다.</p>
<p>기존 Folio 또는 Officer가 실행 중이면 문서를 저장하고 종료하세요. 문서와 개인 설정은 유지합니다. 다른 제품의 Folio.app이 설치 위치에 있으면 설치를 중단합니다.</p>
<p>일반 편집에 Node.js, Rust, Homebrew, Rosetta 또는 별도 런타임이 필요하지 않습니다.</p>
<p>설치 과정의 ‘지원하는 파일을 Folio로 열기’ 페이지에서 확장자별 연결을 선택합니다. 문서 형식 17개는 기본 체크되어 있으며 해제할 수 있습니다. 웹 페이지와 기본 브라우저 연결은 변경하지 않습니다.</p>
<p><b>선택 사항</b>　‘설치 유형’에서 ‘Folio CLI 함께 설치’를 체크하면 AI와 터미널에서도 창 없이 편집할 수 있습니다. 일반 사용자는 체크하지 않고 진행해도 됩니다.</p>
<p>이 개인 배포본은 Apple Developer ID 서명과 공증을 받지 않았습니다. 처음 설치할 때 macOS의 ‘그래도 열기’ 허용이 필요할 수 있습니다.</p>
<p>AI 연결은 직접 설정해야 합니다. 구형 PPT나 ODP 파일을 변환하려면 LibreOffice가 필요합니다.</p>
</body></html>''', encoding='utf-8')
        (resources / 'conclusion.html').write_text('''<!doctype html><html lang="ko"><meta charset="utf-8"><body>
<h2>설치 후 Folio 열기</h2><p>Finder → 응용 프로그램 → Folio를 더블 클릭하세요.</p>
<p>문서 연결 선택과 적용은 설치 과정 안에서 끝납니다. Folio 앱 안에는 별도 연결 설정 화면이 없습니다.</p>
<p>앱만 쓰려면 명령어를 입력할 필요가 없습니다.</p>
<p>CLI를 설치했다면 ‘설치 결과’에서 작업 폴더와 형식을 선택하고 ‘연결 설정 복사’를 누를 수 있습니다. 자세한 방법은 디스크 이미지의 ‘AI 도구 연결’을 참고하세요.</p>
<p>macOS가 차단하면 한 번 실행을 시도한 뒤 시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기를 선택하세요.</p>
<p>공증되지 않은 개인 배포본이므로 보안 허용 없이 실행된다고 보장할 수는 없습니다.</p>
</body></html>''', encoding='utf-8')
        run('productbuild', '--distribution', distribution, '--package-path', work,
            '--resources', resources, '--plugins', plugins, pkg)
        cli_check = verify_choices(work, pkg, identifier)
        expanded = work / 'expanded'
        run('pkgutil', '--expand-full', pkg, expanded)
        no_build_paths = build_paths_absent(expanded)
        cli_check.update(tools=verify_cli(run, expanded, binary, inventory), executable_sha256=sha(binary))
        copies = list(expanded.glob('*/Payload/Applications/Folio.app'))
        assert len(copies) == 1, 'Unexpected installer payload'
        assert inventory(copies[0]) == inventory(app), 'Installer changed a bundle file or mode'
        run('codesign', '--verify', '--deep', '--strict', copies[0])
        assert not list(expanded.rglob('Scripts')), 'Installer must have no install scripts'
        for name in ['OfficerChoices.bundle', 'OfficerPreflight.bundle', 'OfficerApply.bundle']:
            installed_plugins = list(expanded.rglob(name))
            assert len(installed_plugins) == 1, 'Missing native installer page: ' + name
            run('codesign', '--verify', '--deep', '--strict', installed_plugins[0])
        order = list(expanded.rglob('InstallerSections.plist'))
        assert len(order) == 1 and order[0].read_bytes() == (plugins / 'InstallerSections.plist').read_bytes(), \
            'Installer page order changed during packaging'
        readme = '''Folio 설치 — Apple Silicon Mac용

1. 이 DMG 안의 ‘Folio 설치.pkg’를 더블 클릭하세요.
2. 설치 과정의 ‘지원하는 파일을 Folio로 열기’ 페이지에서 원하는 문서 확장자만 체크하세요.
   문서 형식 17개는 기본 체크 상태입니다. 체크하지 않은 형식의 기존 연결은 유지합니다.
   HTML·HTM과 웹 주소·기본 브라우저는 연결 대상에서 제외합니다.
3. 터미널이나 AI에서 창 없이 작업하고 싶으면 ‘설치 유형’에서 ‘Folio CLI 함께 설치’를 체크하세요.
   기본은 체크 해제입니다. 이전 베타의 CLI를 사용했다면 새 명령에 필요한 엔진도 설치되도록 체크하세요.
4. ‘설치 위치 확인’에서 경로를 확인한 뒤 ‘계속’ → ‘설치’를 누르세요. Mac 암호를 요청할 수 있습니다.
5. ‘설치 결과’에서 연결 내용을 확인하세요. CLI도 선택했다면 여기서 작업 폴더를 고르고
   Codex 또는 MCP용 ‘연결 설정 복사’를 누를 수 있습니다. 기본은 읽기 전용입니다.
   복사한 내용은 사용할 AI 앱의 설정에 추가하세요. AI를 쓰지 않는 경우 건너뛰세요.
   파일 연결 페이지가 생략되거나 설치가 취소·실패하면 기존 연결을 유지합니다.

이전 Folio 또는 Officer가 실행 중이면 먼저 문서를 저장하고 종료하세요.
문서·개인 설정·AI 대화는 설치 패키지에 포함되지 않으며 삭제하지 않습니다.
기존 앱이 다른 폴더에 있어도 /Applications/Folio.app에 설치됩니다.
다른 앱이 이미 같은 경로를 사용하면 덮어쓰지 않고 설치를 중단합니다.
Officer.app은 자동으로 삭제하지 않습니다. 이전 문서와 설정을 확인한 뒤 구버전을 정리하세요.

처음 설치가 차단되면
이 배포본은 Apple Developer ID 서명·공증이 없는 공개 베타입니다.
받은 설치 파일이 맞는지 확인하고, 한 번 실행을 시도한 뒤
시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기를 선택하세요.
터미널 명령이나 Mac 전체의 보안 해제는 필요하지 않습니다.
https://support.apple.com/ko-kr/102445

일반 편집에는 Node.js·Rust·Homebrew·Rosetta가 필요하지 않습니다.
Apple Silicon용 arm64 앱입니다. Intel Mac·Windows에서는 실행되지 않습니다.
앱의 선언된 최소 macOS는 11.0입니다. 다른 Mac 및 모든 구형 macOS의 동작 검증은 하지 못했습니다.
선택 기능: AI에는 개인 연결 설정, PPT·ODP 변환에는 LibreOffice가 필요합니다.

AI 도구 연결은 선택 기능입니다. CLI를 추가해도 AI에 자동 연결되거나 문서가 자동 전송되지 않습니다.
다른 프로그램이 /usr/local/bin/folio 또는 /usr/local/bin/officer를 사용하면 CLI 선택이 제한되거나
‘설치 위치 확인’에서 중단됩니다. 뒤로 돌아가 CLI 선택을 해제하면 앱만 설치할 수 있습니다.
이 확인 단계는 설치 앱의 화면에서만 실행됩니다. 터미널로 설치하면 이 검사를 거치지 않습니다.
업데이트할 때 CLI를 선택하지 않아도 이전에 설치한 명령은 삭제되지 않습니다.
'''
        image = work / 'image'
        image.mkdir()
        shutil.copy2(pkg, image / 'Folio 설치.pkg')
        (image / '설치 안내.txt').write_text(readme, encoding='utf-8')
        shutil.copyfile(Path(__file__).resolve().parents[1] / 'docs/cli.md', image / 'AI 도구 연결.txt')
        os.symlink('/Applications', image / '응용 프로그램')
        run('hdiutil', 'create', '-volname', 'Folio 설치', '-srcfolder', image,
            '-format', 'UDZO', '-ov', dmg)
        run('hdiutil', 'verify', dmg)
        mount = work / 'mounted'
        mount.mkdir()
        run('hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg)
        try:
            assert sha(mount / 'Folio 설치.pkg') == sha(pkg)
            assert os.readlink(mount / '응용 프로그램') == '/Applications'
        finally:
            run('hdiutil', 'detach', mount)
        report = dict(app_executable_sha256=sha(executable), package_sha256=sha(pkg),
                      dmg_sha256=sha(dmg), package_bytes=pkg.stat().st_size,
                      dmg_bytes=dmg.stat().st_size, architecture='arm64',
                      minimum_system_version=minimum, bundle_version=version,
                      signature_integrity_verified=True, payload_hashes_and_modes_verified=True,
                      external_dylibs=[], install_scripts=False, notarized=False,
                      developer_id_signed=False, other_mac_runtime_tested=False,
                      local_build_paths_absent=no_build_paths, dmg_mounted_and_verified=True)
        report.update(installer_plugin_tests=plugin_tests, installer_document_extensions=17,
                      installer_destination_preflight='Installer.app GUI only',
                      browser_associations_excluded=True, in_app_association_setup=False, cli=cli_check)
        (output / 'verification.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
        if not args.keep_pkg:
            pkg.unlink()
        print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()

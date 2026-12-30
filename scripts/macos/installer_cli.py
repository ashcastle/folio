"""An optional Installer.app component. No shell startup files or install hooks."""
import json
from pathlib import Path
import plistlib
import subprocess
import xml.etree.ElementTree as ET

DESTINATION = '/usr/local/bin/folio'
ALIAS = '/usr/local/bin/officer'
APP = '/Applications/Folio.app'
CLI_REQUIREMENT = '-R=identifier "com.estimate.editor.cli"'


def cli_component(run, app, work, identifier, version):
    root = work / 'cli'
    binary = root / DESTINATION[1:]
    source = Path(__file__).resolve().with_name('build-cli.mjs')
    run('node', source, '--app', app, '--out', binary)
    assert run('lipo', '-archs', binary).strip() == 'arm64'
    assert run(binary, '--version').strip() == version, 'Version mismatch between app and CLI'
    for line in run('otool', '-L', binary).splitlines()[1:]:
        assert line.strip().startswith(('/System/Library/', '/usr/lib/', '@rpath/libswift')), line
    run('codesign', '--verify', '--strict', CLI_REQUIREMENT, binary)
    (root / ALIAS[1:]).symlink_to(binary.name)
    pkg = work / 'Folio-cli.pkg'
    run('pkgbuild', '--root', root, '--identifier', identifier + '.cli.folio', '--version', version,
        '--install-location', '/', '--ownership', 'recommended', pkg)
    return pkg, binary


def guard_application(root, identifier):
    """Check the exact destination before replacing any bundle or installing tools."""
    check = root.find('installation-check')
    if check is None:
        check = ET.SubElement(root, 'installation-check')
    previous = check.get('script', 'true')
    check.set('script', '(' + previous + ') && folioDestinationOK()')
    ET.SubElement(root, 'script').text = """
function folioDestinationOK() {
    var path = %s;
    if (!system.files.fileExistsAtPath(path)) return true;
    try {
        var info = system.files.plistAtPath(path + '/Contents/Info.plist');
        if (info && info.CFBundleIdentifier === %s) return true;
    } catch (ignored) {}
    my.result.type = 'Fatal';
    my.result.title = '설치 위치 확인';
    my.result.message = '응용 프로그램 폴더에 다른 Folio.app이 있습니다. 기존 파일을 확인한 후 다시 시도하세요.';
    return false;
}
""" % (json.dumps(APP), json.dumps(identifier))


def choices(root, identifier, app_package, cli_package):
    app_id, cli_id = identifier + '.pkg', identifier + '.cli.folio'
    options = root.find('options')
    # Internal, read-only Installer predicates. External scripts remain disabled.
    options.attrib.update({'customize': 'always', 'require-scripts': 'true', 'allow-external-scripts': 'false'})
    guard_application(root, identifier)
    outline = root.find('choices-outline')
    outline.clear()
    for item in root.findall('choice'):
        root.remove(item)
    # This predicate only controls whether a choice is offered. After selection
    # OfficerPreflight checks each actual executable, receipt and link in
    # Installer.app. The noninteractive installer does not load GUI plug-ins.
    new = f"system.files.fileExistsAtPath('/var/db/receipts/{cli_id}.plist')"
    old = f"system.files.fileExistsAtPath('/var/db/receipts/{identifier}.cli.plist')"
    permitted = (f"(!system.files.fileExistsAtPath('{DESTINATION}') || {new}) && "
                 f"(!system.files.fileExistsAtPath('{ALIAS}') || {new} || {old})")
    for option_id, title, description, enabled, selected in [
        (app_id, 'Folio', '문서와 미디어 편집기를 응용 프로그램 폴더에 설치합니다.', 'false', 'true'),
        (cli_id, 'Folio CLI 함께 설치', 'AI 도구 호출과 터미널에서 창 없이 문서를 편집합니다. '
         '/usr/local/bin에 folio 명령과 호환용 officer 명령을 설치합니다. '
         '다른 명령과 충돌하면 선택이 제한되거나 설치 위치 확인 단계에서 중단됩니다.', permitted, 'false')
    ]:
        ET.SubElement(outline, 'line', choice=option_id)
        choice = ET.SubElement(root, 'choice', id=option_id, title=title, description=description,
                               visible='true', enabled=enabled, start_selected=selected)
        ET.SubElement(choice, 'pkg-ref', id=option_id)
    names = {app_id: app_package.name, cli_id: cli_package.name}
    for ref in root.findall('pkg-ref'):
        if ref.text and ref.text.strip().endswith('.pkg'):
            ref.text = names[ref.attrib['id']]


def verify_choices(work, package, identifier):
    # -show* only evaluates the choices and never installs the package.
    def show(*args):
        result = subprocess.run(['/usr/sbin/installer', *args, '-pkg', str(package), '-target', '/'],
                                check=True, capture_output=True)
        return plistlib.loads(result.stdout)

    app_id, cli_id = identifier + '.pkg', identifier + '.cli.folio'
    raw = show('-showChoicesXML')
    rows = {item['choiceIdentifier']: item for item in raw[0]['childItems']}
    assert set(rows) == {app_id, cli_id}
    app, cli = rows[app_id], rows[cli_id]
    assert app['choiceIsVisible'] and app['choiceIsSelected'] == 1 and not app['choiceIsEnabled']
    assert cli['choiceIsVisible'] and cli['choiceIsSelected'] == 0
    new = Path('/var/db/receipts/' + cli_id + '.plist').exists()
    old = Path('/var/db/receipts/' + identifier + '.cli.plist').exists()
    possible = new or (not Path(DESTINATION).exists() and (old or not Path(ALIAS).exists()))
    assert bool(cli['choiceIsEnabled']) == possible
    if possible:
        for selected in [1, 0]:
            updates = work / ('choose-' + str(selected) + '.plist')
            updates.write_bytes(plistlib.dumps([dict(choiceIdentifier=cli_id, choiceAttribute='selected',
                                                     attributeSetting=selected)]))
            applied = show('-showChoicesAfterApplyingChangesXML', str(updates))
            result = {x['choiceIdentifier']: x['attributeSetting'] for x in applied if x['choiceAttribute'] == 'selected'}
            assert result[cli_id] == selected and result[app_id] == 1
    return dict(visible=True, default_selected=False, toggle_verified=possible, destination=DESTINATION, alias=ALIAS)


def verify_cli(run, expanded, cli, inventory):
    copies = list(expanded.glob('*/Payload/' + DESTINATION[1:]))
    assert len(copies) == 1
    binary = copies[0]
    alias = binary.with_name(Path(ALIAS).name)
    assert alias.is_symlink() and alias.readlink() == Path(binary.name)
    assert run(alias, '--version') == run(binary, '--version')
    assert inventory(binary.parents[3]) == inventory(cli.parents[3])
    run('codesign', '--verify', '--strict', CLI_REQUIREMENT, binary)
    doctor = json.loads(run(binary, 'doctor'))
    assert doctor['ok'] and len(doctor['engines']) == 7 and all(doctor['engines'].values())
    metadata = list(expanded.rglob('OfficerApply.bundle/Contents/Info.plist'))
    assert len(metadata) == 1
    import hashlib
    assert plistlib.loads(metadata[0].read_bytes())['OfficerCLIHash'] == hashlib.sha256(binary.read_bytes()).hexdigest()
    return len(json.loads(run(binary, 'tools', '--format', 'mcp'))['tools'])

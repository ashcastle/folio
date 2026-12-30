"""Build native Installer.app pages; no Folio in-app setup or install scripts."""
import hashlib
import plistlib
import shutil
import subprocess
from pathlib import Path

WEB_EXTENSIONS = {'html', 'htm', 'xhtml', 'xht', 'shtml', 'mhtml', 'webarchive', 'url', 'webloc', 'http', 'https'}
# The installer offers these existing document defaults. Finder can also use
# Folio to open models, without taking over a user's CAD or other file types.
DOCUMENT_EXTENSIONS = frozenset('docx hwp hwpx xlsx xls csv ods tsv doc rtf odt txt pdf pptx ppt odp md'.split())


def preflight_fixtures(work, test):
    """Give the location tests small, ad hoc signed programs in a disposable volume."""
    folder = work / 'preflight-fixtures'
    folder.mkdir()
    app = folder / 'Folio.app'
    (app / 'Contents/MacOS').mkdir(parents=True)
    shutil.copyfile(test, app / 'Contents/MacOS/Folio')
    (app / 'Contents/MacOS/Folio').chmod(0o755)
    (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': 'com.estimate.editor', 'CFBundleVersion': '1',
        'CFBundleExecutable': 'Folio', 'CFBundlePackageType': 'APPL',
    }))
    for path, identifier in [(app, 'com.estimate.editor'), (folder / 'cli', 'com.estimate.editor.cli'),
                             (folder / 'another-program', 'invalid.example.other')]:
        if path != app:
            shutil.copy(test, path)
        subprocess.run(['codesign', '--force', '--sign', '-', '--identifier', identifier, str(path)],
                       check=True, capture_output=True)
    return folder


def installer_documents(info):
    if info.get('CFBundleURLTypes'):
        raise RuntimeError('Folio must not claim web URL schemes')
    types = []
    seen = set()
    for association in info['CFBundleDocumentTypes']:
        for extension in association['CFBundleTypeExtensions']:
            extension = extension.lower()
            if extension in WEB_EXTENSIONS:
                raise RuntimeError('The Folio app must not declare browser file associations: ' + extension)
            if extension in seen:
                raise RuntimeError('Duplicate file association: ' + extension)
            seen.add(extension)
            if extension in DOCUMENT_EXTENSIONS:
                types.append({'extension': extension, 'name': association['CFBundleTypeName']})
    if DOCUMENT_EXTENSIONS - seen:
        raise RuntimeError('Missing document associations: ' + ', '.join(sorted(DOCUMENT_EXTENSIONS - seen)))
    return types


def build_plugins(app, work, cli):
    source = Path(__file__).with_name('OfficerAssociations.m')
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    types = installer_documents(info)
    plugins = work / 'plugins'
    plugins.mkdir()
    runs = []
    for name, title in [('OfficerChoices', 'Folio로 열기'), ('OfficerPreflight', '설치 위치 확인'),
                        ('OfficerApply', '설치 결과')]:
        result = name == 'OfficerApply'
        preflight = name == 'OfficerPreflight'
        bundle = plugins / (name + '.bundle')
        binary = bundle / 'Contents/MacOS' / name
        binary.parent.mkdir(parents=True)
        resources = bundle / 'Contents/Resources'
        resources.mkdir()
        (resources / 'FileTypes.plist').write_bytes(plistlib.dumps(types))
        (bundle / 'Contents/Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier': 'com.estimate.installer.' + name.lower(), 'CFBundleVersion': info['CFBundleVersion'],
            'CFBundleExecutable': name, 'CFBundlePackageType': 'BNDL', 'NSPrincipalClass': name + 'Section',
            'InstallerSectionTitle': title,
            **({'OfficerCLIHash': hashlib.sha256(cli.read_bytes()).hexdigest()} if result else {}),
        }))
        flags = ['-arch', 'arm64', '-mmacosx-version-min=11.0', '-fobjc-arc', '-Wno-deprecated-declarations',
                 '-framework', 'Cocoa', '-framework', 'CoreServices', '-framework', 'InstallerPlugins',
                 '-DOFFICER_RESULT_PLUGIN=' + str(int(result)), '-DOFFICER_PREFLIGHT_PLUGIN=' + str(int(preflight))]
        if preflight:
            flags.extend(['-framework', 'Security'])
        subprocess.run(['xcrun', 'clang', *flags, '-bundle', str(source), '-o', str(binary)], check=True, capture_output=True)
        subprocess.run(['codesign', '--force', '--sign', '-', str(bundle)], check=True, capture_output=True)
        subprocess.run(['codesign', '--verify', '--deep', '--strict', str(bundle)], check=True, capture_output=True)
        test = work / (name + '-test')
        subprocess.run(['xcrun', 'clang', *flags, str(source.with_name('test-installer.m')), '-o', str(test)], check=True, capture_output=True)
        args = [str(test), str(bundle), str(cli)]
        if preflight:
            args.append(str(preflight_fixtures(work, test)))
        completed = subprocess.run(args, check=True, capture_output=True, text=True)
        runs.append(completed.stdout.strip())
    order = ['Introduction', 'ReadMe', 'License', 'OfficerChoices.bundle', 'Target', 'PackageSelection',
             'OfficerPreflight.bundle', 'Install', 'OfficerApply.bundle', 'Summary']
    (plugins / 'InstallerSections.plist').write_bytes(plistlib.dumps({'SectionOrder': order}))
    return plugins, runs

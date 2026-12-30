import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const android = 'src-tauri/gen/android';
// Derive the private binary/project formats from the opener. Source files
// such as Markdown stay trackable, with a private directory for local work.
const catalog = await readFile(join(root, 'src/studio/catalog.ts'), 'utf8');
const formats = new Set([...catalog.matchAll(/\bformats:\s*'([^']+)'/g)]
  .flatMap(([, exts]) => exts.split(/\s+/)));
assert.ok(formats.has('pcraft') && formats.has('pdf') && formats.has('step'));
const { identifier } = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
assert.ok(identifier);
const ignored = [
  'private-documents/README.md', 'tmp/result.json', 'test-artifacts/screen.html',
  `profile/${identifier}/indexeddb/state.dat`, `profile/${identifier}.plist`,
  'profile/.config/gh/hosts.yml', 'keys/desktop.pk8', 'private/signing.p8.txt',
  'keys/profile.mobileprovision', 'profiles/Folio.provisionprofile',
  'my-login.credentials.json', 'session/token.secret.json', 'export/secrets.yaml',
  'app/release.aab.sha256', 'Folio.AppImage.sig', 'Folio.AppImage.tar.gz.sig', 'Folio.nsis.zip.sig',
  'backup/important.xlsx.backup', 'backup/notes.ods.bkp', 'account/private.env.old',
  'session/record.sqlite3-shm', 'test/.auth/state.json', 'session/worker.pid.lock',
  ...Array.from(formats).flatMap(ext => ['html', 'md', 'txt'].includes(ext)
    ? ['private-documents/notes.' + ext]
    : ['elsewhere/작업.' + ext, 'elsewhere/작업.' + ext.toUpperCase()]),
  'exports/memo.md', 'local-work/note.txt', 'cache/server.LOG', 'export.ZIP', 'server.pid',
  'exports/temporary.jar', 'temp.har', 'coverage.lcov', 'other/local.properties', 'archive/response.jsonl', 'sub/data.db-journal',
  'test/.EnV.staging', 'old/export.env', 'personal/keys.env.production', 'src/.envrc.local',
  'work/credentials.YAML', 'local/auth.JSON', 'user/recent-documents.json', '.dev.vars.staging',
  'secrets.private.json', 'config/token-store.json', 'keys/oauth-client.json', 'mcp.json',
  '.local/share/folio/user.json', 'private-work/confidential.md', 'private-work/approved.html',
  '.officer-build-2026/data', 'build/package.dmg.sig', 'Folio.app.tar.gz.sig', 'Folio.msi.sig',
  'folio', 'officer', 'estimate-editor', 'officer-page', 'src-tauri/target-app/debug/estimate-editor',
  'release-key.KeYsToRe', 'backup/AuthKey_23AA.p8', 'upload.privkey', 'sub/notes.hwp.bak',
  'private-key.P8', 'log/trace.ndjson', 'archive.ips', 'tokens.json', 'device.PFX',
  'photo-library/scan.png', 'private-work/personal.SVG', 'my-file.tar.gz.sha256',
  'node_modules/tool/index.js', 'ext/node_modules', 'dist/app.js', 'native/.deps/rhwp/src/lib.rs',
  'native/target/release/tool', 'cli/print/target/release/print', 'src-tauri/target/tmp/state',
  'scripts/__pycache__/tool.pyc', 'tests/coverage/index.html', 'tsconfig.tsbuildinfo',
  'outputs/Folio-review/repository/README.md', 'output/screen.png', 'artifacts/app.tar.gz',
  'release/folio.zip', 'Folio.bundle', 'Folio.app/Contents/Info.plist', 'Folio.dmg',
  'Folio.AppImage', 'Folio.deb', 'Folio.msi', 'Folio.apk', 'Folio.aab', 'Folio.exe',
  'vendor/studio/photo.ofw', 'public/pdfjs/pdf.mjs', 'public/compliance/changes.json',
  'public/rhwp/app.js', 'public/pptx/app.js', 'public/spreadsheet/app.js',
  'public/third-party/dependencies.json', 'SOURCE_MANIFEST.json', 'scratch.js.orig',
  'src/.env', '.env.production', '.npmrc', '.netrc', 'private/.cargo/credentials.toml',
  'secrets/api.json', '.codex/config.toml', '.mcp.json', 'config/auth.json',
  'credentials.json', 'credentials', 'keys/credentials.toml', 'password.txt', 'internal.credible.credentials.json',
  '.ENV.production', 'tokens/client_secret-test.json', 'service-account.dev.json', 'signing/key.pem', 'signing/test.P12', 'signing/test.key',
  'id_ed25519', 'dev.mobileprovision', 'signing/release.JKS', 'signing/release.keystore',
  'src-tauri/gen/schemas/acl.json', ...[
    'local.properties', 'app/key.properties', '.gradle/caches/store', 'app/build/output.xml',
    'app/src/main/assets/tauri.conf.json', 'app/src/main/jniLibs/arm64-v8a/libapp.so',
    'app/src/main/java/example/generated/Bridge.kt', 'app/google-services.json',
    'app/tauri.build.gradle.kts', 'tauri.settings.gradle',
  ].map(name => android + '/' + name),
  'db/recent.sqlite3-wal', 'settings/private.db', 'a/.DS_Store', 'report.log', 'a/.~lock.notes#',
  'tests/fixtures/private.docx', 'tests/fixtures/sub/office-tables.docx', 'drafts/문서.HwpX',
  'drafts/file.HWP', 'drafts/file.XLSM', 'drafts/file.xlsb', 'drafts/file.PPTX',
  'drafts/file.Pdf', 'drafts/file.docm', 'drafts/file.csv', 'drafts/file.tsv',
  'drafts/scan.JPG', 'drafts/file.psd', 'drafts/file.pcraft', 'drafts/file.sc',
  'drafts/file.step', 'drafts/file.fcproj', 'drafts/file.MOV',
];

const visible = [
  '.gitignore', '.gitattributes', '.github/workflows/ci.yml', 'package-lock.json',
  'src-tauri/Cargo.lock', 'native/Cargo.lock', 'cli/print/Cargo.lock', 'src-tauri/build.rs',
  'src-tauri/tauri.conf.json', 'src-tauri/src/codex_auth.rs', 'src/ai-prompts.json', 'src/studio/catalog.ts', 'docs/verification-status.md',
  'scripts/linux/pdf.validation.patch', 'engines/studio/backports/texture.patch',
  'engines/studio/dependencies/mpl/acadrust-468b9d8.tar.gz',
  'engines/studio/dependencies/mpl/imbl-7.0.2.crate', 'vendor/rhwp/core/rhwp_bg.wasm',
  'vendor/rhwp/source/rhwp-d531bd372-core.tar.gz', 'vendor/native/glib-0.18.5/Cargo.toml.orig',
  'vendor/studio.json', 'vendor/studio/README.md', 'public/studio/frame.js',
  'src/icons/open.svg', 'src/help/image.png', 'src/feature/README.md', 'licenses/NOTICE.txt',
  'src-tauri/icons/32x32.png', 'native/art/folio.svg', 'public/studio/studio_small_09_512.hdr',
  'public/document-icon-32.png', 'docs/assets/chart-edit.gif', 'index.html', '.env.example',
  'public/pdfjs/fonts/FolioSans-Regular.ttf', 'public/third-party/upstream/provenance.json',
  'tests/fixtures/office-tables.docx', 'tests/fixtures/document-layout-reference.docx',
  'tests/fixtures/presentation-independent-reference.pptx', 'docs/assets/folio-en.png',
  'docs/assets/gpui-solid.png',
  ...['gradlew', 'gradle.properties', 'gradle/wrapper/gradle-wrapper.jar', 'app/build.gradle.kts',
    'app/src/main/AndroidManifest.xml', 'app/src/main/res/mipmap-xhdpi/ic_launcher.png',
    'app/src/main/java/example/MainActivity.kt'].map(name => android + '/' + name),
];

test('Git ignores private files and build products without hiding Folio source inputs', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'folio-ignore-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty-config');
  const git = (args, input) => {
    const result = spawnSync('git', args, {cwd, input, encoding:'utf8', env});
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git(['init', '--quiet']);
  for (const dir of ['', 'src-tauri', android, android + '/app']) {
    const file = join(dir, '.gitignore');
    await mkdir(dirname(join(cwd, file)), { recursive:true });
    await copyFile(join(root, file), join(cwd, file));
  }
  const excluded = [...new Set(ignored)];
  const paths = [...excluded, ...visible];
  for (const flag of ['false', 'true']) {
    const result = git(['-c', 'core.ignoreCase=' + flag, '-c', 'core.excludesFile=' + join(cwd, 'empty-ignore'),
      'check-ignore', '--no-index', '-z', '--stdin'], paths.join('\0') + '\0');
    assert.deepEqual(result.split('\0').filter(Boolean).sort(), [...excluded].sort(), 'core.ignoreCase=' + flag);
  }
});

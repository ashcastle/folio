import { build } from 'vite';
import { documentDrop } from './document-drop.mjs';
import { mkdir, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'darwin') throw new Error('This regression check requires macOS WebKit and Swift.');
const root = fileURLToPath(new URL('..', import.meta.url));
const output = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), 'officer-document-results-'));
const fixture = resolve(process.argv[3] || join(root, 'tests/fixtures/document-layout-reference.docx'));
const partManifest = process.argv[4] && resolve(process.argv[4]);
const partFixtures = partManifest ? await Promise.all(JSON.parse(await readFile(partManifest, 'utf8')).fixtures.map(async expected => ({ expected, source: Array.from(await readFile(join(dirname(partManifest), expected.file))) }))) : [];
const temp = await mkdtemp(join(tmpdir(), 'officer-document-webkit-'));
await mkdir(output, { recursive: true });
try {
  await build({ configFile: false, plugins:[documentDrop], root, publicDir: false, logLevel: 'error', build: {
    target: 'es2022', outDir: join(temp, 'bundle'), emptyOutDir: true,
    lib: { entry: join(root, 'scripts/test-document-webkit-entry.ts'), name: 'OfficerDocumentRegression', formats: ['iife'], fileName: () => 'document.js' },
  } });
  const styles = (await readdir(join(temp, 'bundle'))).filter(name => name.endsWith('.css'));
  const css = (await Promise.all(styles.map(name => readFile(join(temp, 'bundle', name), 'utf8')))).join('\n');
  const input = join(temp, 'input.json'), resultPath = join(temp, 'result.json');
  await writeFile(input, JSON.stringify({ reference: Array.from(await readFile(fixture)), css, partFixtures }));
  const result = spawnSync('swift', [join(root, 'scripts/test-document-webkit.swift'), join(temp, 'bundle/document.js'), input, resultPath], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 });
  await writeFile(join(output, 'webkit-document.log'), [result.stdout, result.stderr].filter(Boolean).join('\n'));
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Native document WebKit check failed (${result.status ?? result.signal}). See ${join(output, 'webkit-document.log')}`);
  const report = JSON.parse(await readFile(resultPath, 'utf8'));
  for (const artifact of report.artifacts || []) await writeFile(join(output, artifact.name), artifact.html);
  delete report.artifacts;
  await writeFile(join(output, 'webkit-document-result.json'), JSON.stringify(report, null, 2));
  for (const item of report.cases) console.log(`${item.name}: ${item.errors.length ? 'FAIL' : 'PASS'}; ${item.snapshots[0]?.pages.length ?? 0} pages; ${item.snapshots[0]?.lines.length ?? 0} lines${item.errors.length ? '\n  ' + item.errors.join('\n  ') : ''}`);
  if (report.cases.some(item => item.errors.length)) process.exitCode = 1;
} finally { await rm(temp, { recursive: true, force: true }); if (!process.argv[2]) await rm(output, { recursive: true, force: true }); }

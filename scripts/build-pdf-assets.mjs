import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const pdfjs = resolve(root, 'node_modules/pdfjs-dist');
const output = resolve(root, 'public/pdfjs');
await mkdir(output, { recursive: true });
// CJK maps, standard fonts, and image decoders stay local in the desktop bundle.
for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(resolve(pdfjs, directory), resolve(output, directory), { recursive: true });
}
await mkdir(resolve(output, 'licenses'), { recursive: true });
const seen = new Set(), notices = [];
async function license(name, parent = root) {
  let packagePath;
  try { packagePath = require.resolve(`${name}/package.json`, { paths: [parent] }); }
  catch { return; }
  const directory = dirname(packagePath), pkg = JSON.parse(await readFile(packagePath, 'utf8'));
  if (seen.has(directory)) return;
  seen.add(directory);
  const files = [];
  for (const filename of await readdir(directory)) {
    if (!/^(license|licence|copying|notice)(\.|$)/i.test(filename) || !(await stat(resolve(directory, filename))).isFile()) continue;
    const destination = `${pkg.name.replaceAll('/', '__')}--${filename}`;
    await cp(resolve(directory, filename), resolve(output, 'licenses', destination)); files.push(destination);
  }
  if (!files.length) {
    try { const filename = `${pkg.name.replaceAll('/', '__')}--README.md`; await cp(resolve(directory, 'README.md'), resolve(output, 'licenses', filename)); files.push(filename); } catch { /* Some packages publish license metadata only. */ }
  }
  notices.push({ name: pkg.name, version: pkg.version, license: pkg.license, files });
  for (const dependency of Object.keys(pkg.dependencies ?? {})) await license(dependency, directory);
}
for (const name of ['pdfjs-dist', 'pdf-lib', '@pdf-lib/fontkit']) await license(name);
// The PDF.js compatibility build embeds core-js rather than declaring it as a
// package dependency. Keep that bundled code's MIT notice in the offline app.
const legacySource = await readFile(resolve(pdfjs, 'legacy/build/pdf.mjs'), 'utf8');
const corejsVersion = legacySource.match(/core-js\/blob\/v([^/]+)\/LICENSE/)?.[1];
if (!corejsVersion) throw new Error('Cannot identify the PDF.js legacy core-js license.');
await cp(resolve(root, `public/licenses/pdfjs-core-js-${corejsVersion}-LICENSE`), resolve(output, 'licenses/core-js--LICENSE'));
notices.push({ name: 'core-js (embedded in pdfjs-dist/legacy)', version: corejsVersion, license: 'MIT', files: ['core-js--LICENSE'] });
await writeFile(resolve(output, 'licenses/NOTICE.json'), JSON.stringify(notices, null, 2) + '\n');
console.log('Local PDF maps, fonts, image decoders and licenses prepared.');

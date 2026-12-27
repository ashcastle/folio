import {cargoPackages,identifier,linkPlatformNotices} from './license-targets.mjs';
import { collectEmbeddedNotices } from './embedded-license-notices.mjs';
/** Rebuild an offline, conservative license inventory; never substitutes a license
 * inferred from a package name. Run --strict to fail on unresolved notice gaps.
 * Cargo metadata is locked/offline and restricted to the requested target. */
import { readFile, writeFile, readdir, stat, mkdir, rm, copyFile, cp } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const preview = args.includes('--browser-preview');
const output = preview ? resolve('third-party') : resolve(root, 'public/third-party');
if (preview) {
  // Only populate a new directory. Never replace the native build's inventory.
  await mkdir(output);
  await cp(resolve(root, 'public/third-party/upstream'), resolve(output, 'upstream'), {recursive:true});
}
const targetArg = args.find(a => a.startsWith('--target='));
const host = preview ? null : execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)?.[1];
const target = preview ? 'browser-preview' : targetArg?.slice('--target='.length) || process.env.OFFICER_LICENSE_TARGET || process.env.TAURI_ENV_TARGET_TRIPLE || host;
if (!target || !/^[a-zA-Z0-9_-]+$/.test(target)) throw new Error('Specify --target=<Rust target triple>.');
const inventory = [], gaps = [], omitted = [];
let supplemental = {};
try { supplemental = JSON.parse(await readFile(resolve(output, 'upstream/provenance.json'), 'utf8')); } catch { /* No reviewed upstream supplements yet. */ }
const sha256 = data => createHash('sha256').update(data).digest('hex');
const portable = value => value.split('\\').join('/');
const fullGrant = /Permission is hereby granted|Permission to use, copy, modify|Apache License\s*[,\n\r ]+Version 2\.0|Mozilla Public License Version 2\.0|Redistribution and use in source and binary forms|SIL OPEN FONT LICENSE/i;
const licenseName = /^(?:licen[cs]e|copying|notice|copyright|ofl)(?:[._-]|$)/i;
async function exists(path) { try { return (await stat(path)).isFile(); } catch { return false; } }
async function licenseFiles(directory, depth = 0) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'target'].includes(entry.name)) continue;
    const path = resolve(directory, entry.name);
    // copying.rs is an implementation of NSCopying, not the COPYING license.
    if (entry.isFile() && licenseName.test(entry.name) && !/\.(rs|cpp|c|m|swift|py|ts|java|kt)$/i.test(entry.name)) found.push(path);
    else if (entry.isDirectory() && depth < 4) found.push(...await licenseFiles(path, depth + 1));
  }
  return found.sort();
}
function selection(license) {
  if (!license) return null;
  // Retain every original text even where an upstream offers alternative terms.
  if (!/\bAND\b/.test(license) && /\bOR\b|\//.test(license)) {
    if (/(?:^|[ (\/])MIT(?:$|[ )\/])/.test(license)) return 'MIT';
    if (license.includes('Apache-2.0')) return 'Apache-2.0';
  }
  return license;
}
async function collect({ ecosystem, name, version, license, directory, source, repository, extra = {} }) {
  const key = `${ecosystem}/${identifier(name)}-${identifier(version)}`;
  if (inventory.some(entry => entry.key === key)) return;
  const files = await licenseFiles(directory);
  let readmeOnly = false;
  if (!files.length) {
    for (const filename of (await readdir(directory)).filter(name => /^readme(?:\.|$)/i.test(name))) {
      const path = resolve(directory, filename);
      if (!await exists(path)) continue;
      const body = await readFile(path, 'utf8');
      if (fullGrant.test(body)) { files.push(path); readmeOnly = true; }
    }
  }
  const originalNoticeMissing = !files.length;
  // Preserve the actual upstream license declaration/author metadata together
  // with referenced standard terms; never fill copyright template placeholders.
  if (originalNoticeMissing && supplemental[key]?.files.some(file => file.role === 'standard-terms-referenced-by-upstream')) {
    for (const filename of ['package.json', 'Cargo.toml', 'lib.rs', ...(await readdir(directory)).filter(name => /^readme(?:\.|$)/i.test(name))]) {
      const path = resolve(directory, filename);
      if (await exists(path)) files.push(path);
    }
  }
  const entry = { key, ecosystem, name, version, license: license || null, selectedLicense: selection(license), source, ...(repository ? {repository} : {}), ...extra, files: [] };
  for (const path of files) {
    const local = portable(relative(directory, path));
    const destination = `${key}/${local}`;
    await mkdir(dirname(resolve(output, destination)), { recursive: true });
    await copyFile(path, resolve(output, destination));
    entry.files.push({ path: destination, sha256: sha256(await readFile(path)), upstreamPath: local });
  }
  if (readmeOnly) entry.noticeInReadme = true;
  if (supplemental[key]?.cargoRevision) {
    const {git} = JSON.parse(await readFile(resolve(directory,'.cargo_vcs_info.json'),'utf8'));
    if(git.sha1!==supplemental[key].cargoRevision)throw Error('Unexpected upstream revision: '+key);
  }
  const supplements = supplemental[key]?.files || [];
  for (const file of supplements) {
    if (!/^[a-zA-Z0-9._-]+$/.test(file.path) || !/^https:\/\/raw\.githubusercontent\.com\//.test(file.url) || !/^[a-f0-9]{40}$/.test(file.commit)) throw new Error(`Invalid pinned upstream supplement: ${key}`);
    const content = await readFile(resolve(output, 'upstream', file.path));
    if (sha256(content) !== file.sha256) throw new Error(`Upstream notice checksum mismatch: ${key}`);
    entry.files.push({ path: `upstream/${file.path}`, sha256: file.sha256, upstreamUrl: file.url, upstreamCommit: file.commit, ...(file.role ? { role: file.role } : {}), ...(file.upstreamReference ? { upstreamReference: file.upstreamReference } : {}) });
  }
  entry.files.push(...await collectEmbeddedNotices(key, directory, output));
  if (originalNoticeMissing && supplements.some(file => file.role === 'standard-terms-referenced-by-upstream')) entry.noticeReview = 'Upstream declares the license but supplies no complete standalone notice. Original declaration/author metadata and referenced standard terms are preserved without inventing copyright holders. This addresses notice collection, not title/rights clearance.';
  if (!files.length && !supplements.length) gaps.push({ key, issue: 'No license/notice file or embedded grant found in installed package. Obtain the exact upstream notice before distributing this component.' });
  if (!files.length && supplements.length && !supplements.some(file => file.completeGrant)) gaps.push({ key, issue: 'Pinned upstream declaration is included, but only links to license terms; complete applicable permission/copyright notices still require review.' });
  if (!license) gaps.push({ key, issue: 'No declared license metadata; rights must be verified from upstream.' });
  if (entry.selectedLicense === 'MPL-2.0') entry.review = 'MPL-covered source availability and secondary-license conditions require review if this component is distributed; inclusion in this conservative inventory is not proof it is shipped.';
  inventory.push(entry);
}
const metadata = {packages:preview ? [] : cargoPackages(root,target)};
await mkdir(output, { recursive: true });
// Pinned, checksum-verified upstream supplements are input artifacts, not cache.
if (!preview) for (const entry of await readdir(output)) if (entry !== 'upstream') await rm(resolve(output, entry), { recursive: true, force: true });
const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
supplemental = linkPlatformNotices(supplemental,lock);
for (const [path, locked] of Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b))) {
  if (!path || locked.dev) continue;
  const directory = resolve(root, path), manifest = resolve(directory, 'package.json');
  if (!await exists(manifest)) {
    omitted.push({ ecosystem: 'npm', path, version: locked.version, optional: !!locked.optional, reason: 'Not installed for this host; inspect target artifact before release.' });
    if (!locked.optional) gaps.push({ key: path, issue: 'A production dependency in the lockfile is not installed.' });
    continue;
  }
  const pkg = JSON.parse(await readFile(manifest, 'utf8'));
  if (pkg.version !== locked.version) gaps.push({ key: path, issue: 'Installed version differs from lockfile.' });
  const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type || locked.license;
  await collect({ ecosystem: 'npm', name: pkg.name, version: pkg.version, license, directory,
    source: `https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,
    repository: typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url,
    extra: { lockfilePath: path, optional: !!locked.optional } });
}
for (const pkg of metadata.packages.sort((a,b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
  const patched = !pkg.source; // Only audited local packages survive cargoPackages().
  await collect({ ecosystem: 'cargo', name: pkg.name, version: pkg.version, license: pkg.license,
    directory: dirname(pkg.manifest_path), source: `https://crates.io/crates/${pkg.name}/${pkg.version}`,
    repository: pkg.repository || undefined, extra: { target,
      ...(patched?{localSource:'vendor/native/glib-0.18.5',changeManifest:'vendor/native/glib.json'}:{}) } });
}
// These distributions include fonts, WASM and embedded code beyond package.json.
// Keep their actual local notices verbatim; do not relabel them AGPL.
const resourceSets = ['public/studio', 'public/fonts', 'public/pdfjs', 'public/rhwp', 'public/spreadsheet/licenses', 'public/pptx', 'public/native', 'public/licenses', 'vendor/rhwp'];
for (const resource of resourceSets) {
  const directory = resolve(root, resource);
  const key = `resources/${resource.replaceAll('/', '_')}`;
  const entry = { key, ecosystem: 'resource', name: resource, source: resource, files: [] };
  for (const path of await licenseFiles(directory)) {
    const local = portable(relative(directory, path));
    const destination = `${key}/${local}`;
    await mkdir(dirname(resolve(output, destination)), { recursive: true });
    await copyFile(path, resolve(output, destination));
    entry.files.push({ path: destination, sha256: sha256(await readFile(path)), upstreamPath: local });
  }
  if(resource==='public/studio'&&!entry.files.some(f=>f.upstreamPath==='NOTICE.txt'))
    throw Error('Missing ArtCraft notices');
  inventory.push(entry);
}
let noticeAssessment;
try { noticeAssessment=JSON.parse(await readFile(resolve(root,'docs/license-notice-review.json'),'utf8')); } catch {}
if(noticeAssessment?.basis?.packageLockSha256===sha256(await readFile(resolve(root,'package-lock.json'))) && noticeAssessment?.basis?.cargoLockSha256===sha256(await readFile(resolve(root,'src-tauri/Cargo.lock')))) {
  for(const entry of inventory) {
    const assessed=noticeAssessment.entries.find(row=>row.key===entry.key);
    if(assessed) entry.noticeReviewResolution={status:assessed.status,remainingRiskRefs:assessed.remainingRiskRefs,report:'docs/license-notice-review.json'};
  }
}
const report = {
  schemaVersion: 1, target,
  scope: preview ? 'Local browser preview. Covers installed npm production dependencies and bundled resources. Native components are excluded.' :
    'Conservative inventory of installed npm production lockfile packages, Cargo metadata packages for the named target (including build dependencies), and local vendored resource notices. Not an artifact-level legal clearance or proof every dependency is shipped. Other targets, embedded dependencies and MPL source obligations require separate verification.',
  packageLockSha256: sha256(await readFile(resolve(root, 'package-lock.json'))),
  cargoLockSha256: sha256(await readFile(resolve(root, 'src-tauri/Cargo.lock'))),
  entries: inventory, omitted, gaps,
};
await writeFile(resolve(output, 'inventory.json'), JSON.stringify(report, null, 2) + '\n');
await writeFile(resolve(output, 'NOTICE.txt'), [
  'Folio — third-party notices',
  '',
  'Third-party components retain their original licenses. Folio AGPL-3.0-only does not replace those terms.',
  `Inventory target: ${target}`,
  report.scope,
  '',
  `Entries: ${inventory.length}; uninstalled optional/target packages: ${omitted.length}; unresolved gaps: ${gaps.length}.`,
  gaps.length ? 'This is not legal or release clearance. Do not publish affected components until the following gaps and target coverage have been resolved.' : 'No unresolved notice/metadata gaps were detected for this inventory target. This is not blanket legal or artifact-level release clearance.',
  ...gaps.map(gap => `- ${gap.key}: ${gap.issue}`),
  '',
  `${inventory.filter(entry => entry.noticeReview).length} packages rely on explicit upstream declarations plus referenced standard license terms because upstream omits complete standalone notices. Original metadata is retained; this is notice collection, not rights clearance.`,
  '',
  'MPL-2.0 packages: source availability and secondary-license conditions must be reviewed for components actually distributed.',
  ...inventory.filter(entry => entry.selectedLicense === 'MPL-2.0').map(entry => `- ${entry.name} ${entry.version}: ${entry.source}`),
  '',
  'The upstream objc2 LICENSE.md records questions about the distribution of SDK-derived bindings. See upstream/ for the original notices.',
  '',
  ...(preview ? ['MPL source archives are available at /compliance/mpl/index.html.'] : [
    'Target-specific artifact review: /compliance/distribution-review.json',
    'MPL source availability and readable sources: /compliance/mpl/index.html; complete source archives also accompany the source release.',
  ]),
  'The source-only release omits Apple SDK headers, native build outputs and platform installers. A native release requires separate review.',
  'Full local notices and source references: /third-party/index.html',
  'Machine-readable details, notice checksums and coverage gaps: /third-party/inventory.json',
  '',
  'Component summary (including conservative build/runtime dependencies):',
  ...inventory.map(entry => `${entry.name}${entry.version ? ` ${entry.version}` : ''} — ${entry.license || 'See retained resource notices'}${entry.selectedLicense && entry.selectedLicense !== entry.license ? ` (selected: ${entry.selectedLicense})` : ''}`),
].join('\n') + '\n');
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
await writeFile(resolve(output, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Folio — third-party notices</title><style>body{font:16px/1.5 system-ui;max-width:70rem;margin:2rem auto;padding:0 1rem}li{margin:.4rem 0}code{overflow-wrap:anywhere}</style><h1>Third-party notices</h1><p>These components retain their upstream licenses. Folio's AGPL license does not replace them.</p><p>${escape(report.scope)}</p><p>Target: <code>${escape(target)}</code>. <a href="inventory.json">Machine-readable inventory and unresolved gaps</a>.</p><p>Dual-license choices recorded below do not remove the original notices. ${gaps.length} notice or metadata gaps remain; this page is not release clearance.</p>${inventory.map(entry => `<section><h2>${escape(entry.name)}${entry.version ? ` ${escape(entry.version)}` : ''}</h2>${entry.license ? `<p>Upstream: ${escape(entry.license)}${entry.selectedLicense !== entry.license ? `; selected: ${escape(entry.selectedLicense)}` : ''}</p>` : ''}${entry.review ? `<p>${escape(entry.review)}</p>` : ''}${entry.noticeReview ? `<p>${escape(entry.noticeReview)}</p>` : ''}<ul>${entry.files.map(file => `<li><a href="${encodeURI(file.path)}">${escape(file.upstreamPath)}</a></li>`).join('')}</ul></section>`).join('\n')}</html>\n`);
console.log(`Third-party inventory: ${inventory.length} entries, ${omitted.length} uninstalled target/optional packages, ${gaps.length} unresolved notice/metadata gaps (${target}).`);
for (const gap of gaps) console.warn(`${gap.key}: ${gap.issue}`);
if (args.includes('--strict') && gaps.length) process.exitCode = 1;

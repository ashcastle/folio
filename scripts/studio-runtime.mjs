// Offline companion to engines/studio/runtime.py. Ordinary document builds do
// not need an engine checkout, a Cargo registry, or any network access.
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {digest, expected, pins, root} from './studio-pins.mjs';

const studio = join(root, 'engines/studio');
const deps = join(studio, 'dependencies');
const isHash = value => /^[a-f0-9]{64}$/.test(value);
const requireEntry = (condition, key) => {
  if (!condition) throw new Error('Check the Studio WASM runtime inventory: ' + key);
};
const sameKeys = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));

export async function verifyStudioRuntime(catalog = undefined) {
  const inventory = catalog ?? await readJSON(join(studio, 'runtime-dependencies.json'));
  const {schema, target, edges, engines, registry, vendored, texts, mpl, noticeSha256} = inventory;
  requireEntry(schema === 1 && target === 'wasm32-unknown-unknown' && edges === 'normal,no-proc-macro', 'scope');
  requireEntry(sameKeys(Object.keys(engines), expected), 'engine list');
  const {dependencies} = await readJSON(join(studio, 'provenance.json'));
  for (const id of expected) {
    const item = engines[id];
    const patch = await readFile(join(deps, id + '.patch'));
    requireEntry(item.revision === pins[id].revision && isHash(item.lockSha256)
      && item.patchSha256 === digest(patch) && item.git.every(rev => Object.hasOwn(dependencies, rev)), id);
  }

  const notice = await readFile(join(root, 'public/studio/runtime-notices.txt'));
  requireEntry(digest(notice) === noticeSha256, 'runtime-notices.txt');
  const sections = notice.toString('utf8').split(/\n---- \[([a-f0-9]{16})\] ----\n/);
  const actual = new Set();
  for (let i = 1; i < sections.length; i += 2) {
    const hash = digest(sections[i + 1].trim());
    requireEntry(hash.startsWith(sections[i]) && !actual.has(hash), 'notice ' + sections[i]);
    actual.add(hash);
  }
  const used = new Set();
  const covered = new Set();
  const required = new Map();
  for (const [key, item] of [...Object.entries(registry), ...Object.entries(vendored)]) {
    const refs = Object.entries(item.notices);
    requireEntry(item.license && refs.length > 0 && sections[0].includes(key + ' • ' + item.license + '\n' + item.source + '\n'), key);
    for (const [name, hash] of refs) {
      requireEntry(actual.has(hash) && sections[0].includes('  ' + name + '   [' + hash.slice(0, 16) + ']\n'), key);
      used.add(hash);
    }
    if (Object.hasOwn(registry, key)) {
      requireEntry(key === item.name + '-' + item.version && /^[-\w.+]+$/.test(key)
        && item.source === 'https://static.crates.io/crates/' + item.name + '/' + key + '.crate'
        && isHash(item.sha256) && item.engines.length > 0, key);
      for (const engine of item.engines) covered.add(engine);
      if (item.license.includes('MPL-')) required.set(key + '.crate', item.sha256);
    } else {
      requireEntry(expected.includes(key.split('/')[0]) && item.source.startsWith('https://github.com/'), key);
    }
  }
  requireEntry(sameKeys(used, actual) && sameKeys(actual, texts) && sameKeys(covered, expected), 'notice coverage');
  const cad = vendored['cad/acadrust'];
  const archive = 'acadrust-468b9d8.tar.gz';
  requireEntry(cad?.path === 'dependencies/mpl/' + archive && cad.license === 'MPL-2.0', 'acadrust');
  required.set(archive, '527095fcbb1c43f342be25889694378760cfe188390c3a8545f7d4b78931cc8c');
  const dir = join(deps, 'mpl');
  const names = (await readdir(dir)).filter(name => name !== '.DS_Store');
  requireEntry(sameKeys(names, required.keys()) && sameKeys(names, Object.keys(mpl)), 'MPL file list');
  for (const [name, hash] of required) {
    requireEntry(mpl[name] === hash && digest(await readFile(join(dir, name))) === hash, name);
  }
  const artwork = await readFile(join(deps, 'solid-icons.json'));
  requireEntry(digest(artwork) === 'a96af8931b1a344a15d05087961fe4fe3c8e5fa63c954dffd34b5db62fbc9e10', 'solid-icons');
  return {engines:expected.length, crates:Object.keys(registry).length,
    vendored:Object.keys(vendored).length, texts:actual.size, mpl:required.size};
}

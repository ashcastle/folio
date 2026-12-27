/** Retain embedded copyright notices that package-level license fields omit. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const evidenceRoot = fileURLToPath(new URL('./license-evidence/', import.meta.url));
const evidence = JSON.parse(await readFile(resolve(evidenceRoot, 'embedded-notices.json'), 'utf8'));
const sha256 = data => createHash('sha256').update(data).digest('hex');
export async function collectEmbeddedNotices(key, directory, output) {
  const entry = evidence.entries[key];
  if (!entry) return [];
  const pkg = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  if (pkg.name !== entry.packageName || pkg.version !== entry.version) throw new Error(`Embedded notice package mismatch: ${key}`);
  const verified = [];
  for (const file of entry.files) {
    if (!/^[a-zA-Z0-9._/-]+$/.test(file.path) || file.path.split('/').includes('..')) throw new Error(`Unsafe notice source path: ${key}`);
    const bytes = await readFile(resolve(directory, file.path));
    if (sha256(bytes) !== file.sha256) throw new Error(`Embedded notice source changed; review before distribution: ${key}/${file.path}`);
    const source = bytes.toString('utf8');
    for (const header of file.headers) {
      if (source.slice(header.startOffset, header.startOffset + header.text.length) !== header.text || sha256(header.text) !== header.sha256) throw new Error(`Embedded notice header mismatch: ${key}/${file.path}`);
      verified.push({sourcePath:file.path,...header});
    }
  }
  const target = `embedded/${key.replaceAll('/', '__')}`;
  const records = [];
  async function save(name, content, extra = {}) {
    const path = `${target}/${name}`;
    await mkdir(dirname(resolve(output, path)), {recursive:true});
    await writeFile(resolve(output, path), content);
    records.push({path,sha256:sha256(content),upstreamPath:name,...extra});
  }
  const text = [
    `${entry.packageName} ${entry.version} — embedded notices`,
    `Published source: ${entry.sourceUrl}`,
    `npm archive integrity: ${entry.integrity}`,
    'The following comment blocks are copied verbatim from the exact published files.',
    'Package-level MIT metadata does not replace the Apache-2.0 terms of embedded Google code.',
    entry.limits, '',
    ...verified.flatMap(header => [`Source: ${header.sourcePath} (UTF-16 offset ${header.startOffset})`, header.text, '']),
  ].join('\n');
  await save('EMBEDDED-NOTICES.txt',text,{role:'embedded-copyright-notices',licenses:entry.licenses});
  await save('evidence.json',JSON.stringify(entry,null,2)+'\n',{role:'embedded-notice-source-evidence'});
  for (const terms of evidence.standardTerms) {
    const content = await readFile(resolve(evidenceRoot,terms.path));
    if (sha256(content) !== terms.sha256) throw new Error(`Embedded notice standard terms changed: ${terms.license}`);
    await save(terms.path,content,{role:'embedded-license-terms',license:terms.license,upstreamUrl:terms.sourceUrl});
  }
  return records;
}

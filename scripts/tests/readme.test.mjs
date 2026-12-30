import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {marked} from 'marked';

const root = resolve(import.meta.dirname, '../..');
const readmes = ['README.md', 'README.ko.md', 'README.zh-CN.md', 'README.ja.md'];

test('all README translations link to one another and offer the same runnable commands', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const commands = ['npm start', 'npm run desktop'];
  for (const command of commands) assert.ok(pkg.scripts[command.split(' ').at(-1)]);
  for (const name of readmes) {
    const markdown = await readFile(resolve(root, name), 'utf8');
    const doc = JSDOM.fragment(marked.parse(markdown));
    // Only the introductory paragraph is the language switcher. The first
    // paragraph inside the release note links to the current GPUI build.
    const switches = [...doc.querySelector('p').querySelectorAll('a')].map(a => a.getAttribute('href'));
    assert.deepEqual(switches, readmes.filter(other => other !== name), name);
    const notice = doc.querySelector('blockquote');
    assert.match(notice.textContent, /Tauri/, name);
    assert.match(notice.querySelector('a[href="docs/native.md"]').textContent, /GPUI/, name);
    assert.equal(notice.querySelector('code').textContent, 'npm run desktop', name);
    assert.deepEqual([...doc.querySelectorAll('pre code')].map(el => el.textContent.trim()), commands, name);
    const [downloads, formats] = doc.querySelectorAll('table');
    assert.match(formats.textContent, /HWPX/, name);
    const version = pkg.officerRelease;
    const base = `https://github.com/ashcastle/folio/releases/download/v${version}/`;
    const installer = suffix => `${base}Folio-${version}-${suffix}`;
    const expected = ['macOS-universal.dmg', 'Windows-x64.exe', 'Linux-x64.deb',
      'Linux-arm64.deb', 'Linux-x64.rpm', 'Linux-arm64.rpm'].map(installer);
    assert.deepEqual([...downloads.querySelectorAll('a')].map(a => a.href)
      .filter(href => href.startsWith(base)), expected, name);
    assert.ok(markdown.indexOf(expected.at(-1)) < markdown.indexOf('npm start'), name);
    for (const url of [installer('macOS-arm64.pkg'), base + 'SHA256SUMS']) {
      assert.ok(doc.querySelector(`a[href="${url}"]`), name);
    }
    assert.equal(markdown.split('## ')[0].includes('HWP'), name === 'README.ko.md', name);
  }
});

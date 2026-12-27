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
    const switches = [...doc.querySelectorAll('p:first-of-type a')].map(a => a.getAttribute('href'));
    assert.deepEqual(switches, readmes.filter(other => other !== name), name);
    assert.deepEqual([...doc.querySelectorAll('pre code')].map(el => el.textContent.trim()), commands, name);
    assert.match(doc.querySelector('table').textContent, /HWPX/, name);
    assert.equal(markdown.split('## ')[0].includes('HWP'), name === 'README.ko.md', name);
  }
});

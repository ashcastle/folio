import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function python(script, args = []) {
  execFileSync(process.env.OFFICER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-X', 'utf8', '-B', resolve(import.meta.dirname, script), ...args],
    { cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [script, ...args] = process.argv.slice(2);
  if (!/^[\w-]+\.py$/.test(script)) throw Error('Specify a Python script from scripts/');
  python(script, args);
}

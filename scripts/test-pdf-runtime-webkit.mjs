import { build } from 'vite';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { spawn } from 'node:child_process';

const root = process.cwd(), output = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), 'officer-pdf-results-'));
const temp = await mkdtemp(join(tmpdir(), 'officer-pdf-runtime-'));
await mkdir(output, { recursive: true });
const server = createServer(async (request, response) => {
  try {
    const path = resolve(temp, '.' + new URL(request.url, 'http://localhost').pathname);
    if (!path.startsWith(temp + '/') || !(await stat(path)).isFile()) { response.writeHead(404).end(); return; }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
    response.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' });
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
try {
  await build({ configFile: false, publicDir: false, logLevel: 'error', build: {
    target: 'es2022', outDir: temp, emptyOutDir: true,
    rollupOptions: { input: resolve('scripts/test-pdf-runtime.html') },
  } });
  await cp(resolve('public/pdfjs'), join(temp, 'pdfjs'), { recursive: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/scripts/test-pdf-runtime.html`;
  const result = join(output, 'webkit-result.json');
  await new Promise((resolve, reject) => {
    const child = spawn('swift', [join(root, 'scripts/test-pdf-runtime-webkit.swift'), url, result], { stdio: 'inherit' });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(Error('WebKit runtime test failed: ' + code)));
  });
  const report = JSON.parse(await readFile(result, 'utf8'));
  if (report.errors.length) throw Error(report.errors.join('\n'));
  await writeFile(join(output, 'verification.txt'), report.checks.join('\n') + '\n');
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
  if (!process.argv[2]) await rm(output, { recursive: true, force: true });
}

import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runtimeLicenseEvidence } from './scripts/runtime-license-evidence.mjs';
import { documentDrop } from './scripts/document-drop.mjs';
import { webEngine } from './scripts/studio-pack.mjs';
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
// The slide renderer tokenizes East Asian words before invoking our font
// measurer. Adapt its display pieces once, including tables and print views.
const slideText: Plugin = {
  name: 'officer-pptx-hangul',
  enforce: 'pre',
  transform(code,id) {
    if(!id.replaceAll('\\','/').endsWith('/@office-kit/pptx-preview/dist/src-DoFuEaap.js'))return;
    const anchor='const layoutCore = (input, measure) => {';
    if(createHash('sha256').update(code).digest('hex')!=='117164480ddbe30ea815151a78678f9bd4756fc82b74e6418119f503aa087009'||code.split(anchor).length!==2)
      throw Error('Review the pinned PPTX preview adapter.');
    return {map:null,code:code.replace(anchor,`import { displayHangulRuns } from "../../../../src/hangul-display.ts";
      ${anchor}
      input={...input,paragraphs:input.paragraphs.map(p=>{
        const pieces=displayHangulRuns(p.pieces);
        return pieces===p.pieces?p:{...p,pieces};
      })};`)};
  }
};
const studioWeb: Plugin = {
  name: 'officer-studio-web',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const request = /^\/vendor\/studio\/([a-z]+)\.gz$/.exec(req.url ?? '');
      if (!request) return next();
      webEngine(request[1]).then(buffer => {
        res.writeHead(200, {'Content-Type':'application/octet-stream', 'Cache-Control':'no-store'});
        res.end(buffer);
      },next);
    });
  }
};
const hasPacks = existsSync(fileURLToPath(new URL('./vendor/studio/photo.ofw', import.meta.url)));
export default defineConfig({
  define: { __OFFICER_STUDIO__: JSON.stringify(hasPacks) },
  clearScreen: false, plugins: [runtimeLicenseEvidence('app'), studioWeb, slideText, documentDrop], optimizeDeps:{exclude:['@tiptap/core','@office-kit/pptx-preview','@officer/pptx-editor']}, server: { host: '127.0.0.1', port: 1420, strictPort: true }, build: { target: 'es2022' }, test: {
  // Node 26 exposes its own undefined localStorage without a backing file.
  // Let jsdom provide separate browser storage for each test worker.
  execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : [],
  exclude: ['**/node_modules/**','**/.git/**','outputs/**','output/**','scripts/tests/**','src-tauri/target/**'], environment: 'jsdom', css: { include: [/document-numbering\.css/] }, alias: { '@': fileURLToPath(new URL('./vendor/rhwp/studio/src', import.meta.url)), '@wasm': fileURLToPath(new URL('./vendor/rhwp/core', import.meta.url)) } } } as Parameters<typeof defineConfig>[0]);

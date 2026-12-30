import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runtimeLicenseEvidence } from './scripts/runtime-license-evidence.mjs';
import { documentDrop } from './scripts/document-drop.mjs';
import { localEngine } from './scripts/studio-pack.mjs';
import { installedStudio } from './scripts/studio-variants.mjs';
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
    // Keep one approved release per dev session. Verify every pack on read.
    let selected: ReturnType<typeof installedStudio> | undefined;
    server.middlewares.use(async (req, res, next) => {
      const request = /^\/vendor\/studio\/([a-z]+)\.gz$/.exec(req.url ?? '');
      if (!request) return next();
      // The local editor accepts raw WASM. Save a gzip round trip on every open.
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      try {
        const {manifest:{files}} = await (selected ??= installedStudio().catch(error => {
          // A failed first request can coincide with an incomplete install.
          selected = undefined;
          throw error;
        }));
        const buffer = await localEngine(request[1], {signal:controller.signal, files});
        res.writeHead(200, {'Content-Type':'application/wasm', 'Content-Length':buffer.length, 'Cache-Control':'no-store'});
        res.end(buffer);
      } catch (error) {
        if (!controller.signal.aborted) next(error);
      } finally {
        res.off('close', cancel);
      }
    });
  }
};
const hasPacks = existsSync(fileURLToPath(new URL('./vendor/studio/photo.ofw', import.meta.url)));
// Reuse a single prebundled copy of the real spreadsheet plugins and their
// injection tokens in jsdom. Preserve the normal cold-load test timeout.
const sheetTestDeps = [
  'presets', 'core', 'core/facade', 'docs', 'docs-ui', 'engine-render', 'ui',
  'engine-formula', 'engine-formula/facade', 'sheets-conditional-formatting',
  'sheets-data-validation', 'data-validation', 'protocol',
  ...['sheets', 'sheets-ui', 'sheets-formula', 'sheets-filter', 'sheets-sort', 'sheets-numfmt']
    .flatMap(name => [name, name + '/facade']),
  ...['core', 'filter', 'sort', 'find-replace', 'data-validation', 'conditional-formatting']
    .flatMap(name => ['', '/locales/en-US', '/locales/ko-KR'].map(suffix => 'preset-sheets-' + name + suffix)),
].map(name => '@univerjs/' + name);
export default defineConfig({
  define: { __OFFICER_STUDIO__: JSON.stringify(hasPacks) },
  clearScreen: false, plugins: [runtimeLicenseEvidence('app'), studioWeb, slideText, documentDrop], optimizeDeps:{exclude:['@tiptap/core','@office-kit/pptx-preview','@officer/pptx-editor']}, server: { host: '127.0.0.1', port: 1420, strictPort: true }, build: { target: 'es2022' }, test: {
  deps: {optimizer: {client: {enabled: true, include: sheetTestDeps}}},
  // Node 26 exposes its own undefined localStorage without a backing file.
  // Let jsdom provide separate browser storage for each test worker.
  execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : [],
  exclude: ['**/node_modules/**','**/.git/**','outputs/**','output/**','scripts/tests/**','src-tauri/target/**','native/target/**','native/.deps/**'], environment: 'jsdom', css: { include: [/document-numbering\.css/] }, alias: { '@': fileURLToPath(new URL('./vendor/rhwp/studio/src', import.meta.url)), '@wasm': fileURLToPath(new URL('./vendor/rhwp/core', import.meta.url)) } } } as Parameters<typeof defineConfig>[0]);

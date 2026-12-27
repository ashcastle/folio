import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const icons = join(root, 'src-tauri/icons');
const res = join(root, 'src-tauri/gen/android/app/src/main/res');
// Tauri writes straight into gen/android when it detects a project. Running in
// the project and copying icons/android afterwards restored the old W artwork.
const work = mkdtempSync(join(tmpdir(), 'folio-icons-'));
try {
  const output = join(work, 'icons');
  copyFileSync(join(icons, 'app-icon.png'), join(work, 'source.png'));
  writeFileSync(join(work, 'icon.json'), JSON.stringify({
    default: 'source.png', android_fg_scale: 80, bg_color: '#091AAB'
  }));
  execFileSync(resolve(root, 'node_modules/.bin/tauri'), ['icon', 'icon.json', '--output', output],
    { cwd: work, stdio: 'inherit' });
  const android = join(output, 'android');
  const densities = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
  for (const density of densities) {
    for (const variant of ['', '_round', '_foreground']) {
      const path = join('mipmap-' + density, 'ic_launcher' + variant + '.png');
      if (readFileSync(join(android, path)).toString('ascii', 1, 4) !== 'PNG') throw Error(path);
    }
  }
  cpSync(output, icons, { recursive: true });
  cpSync(android, res, { recursive: true });
  for (const size of [32, 128]) {
    copyFileSync(join(output, `${size}x${size}.png`), join(root, `public/document-icon-${size}.png`));
  }
  copyFileSync(join(output, 'icon.png'), join(root, 'public/document-icon.png'));
} finally {
  rmSync(work, { recursive: true });
}

import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {root} from '../studio-pins.mjs';
import {releaseEnvironment} from './release-env.mjs';

if(process.platform!=='darwin')throw Error('Mac용 배포 앱은 macOS에서 빌드하세요.');
execFileSync(process.execPath,[join(root,'node_modules/@tauri-apps/cli/tauri.js'),
  'build','--bundles','app',...process.argv.slice(2)],{
  cwd:root,stdio:'inherit',env:releaseEnvironment()
});

// A normal Rust installation takes precedence. Local release toolchains may be
// kept inside the checkout without changing the user's PATH or shell profile.
import {existsSync} from 'node:fs';
import {delimiter,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from './studio-pins.mjs';

// Keep the Cargo output directory, executable suffix and staged resources tied
// to the requested target. An explicit host triple is common in CI, including
// on Windows and Linux. MinGW cross builds can be staged on Unix too.
export function desktopPlatform(host=process.platform, triple=process.env.CARGO_BUILD_TARGET || '') {
  const systems={darwin:'macos', win32:'windows', linux:'linux'};
  const supported={
    darwin:/^(?:aarch64|x86_64)-apple-darwin$/,
    win32:/^(?:(?:aarch64|x86_64)-pc-windows-(?:msvc|gnullvm)|x86_64-pc-windows-gnu)$/,
    linux:/^(?:aarch64|x86_64)-unknown-linux-gnu$/,
  };
  if (['linux','darwin'].includes(host) && supported.win32.test(triple) && !triple.endsWith('-msvc')) {
    return 'windows';
  }
  if (!Object.hasOwn(systems,host) || (triple && !supported[host].test(triple))) {
    throw Error('Unsupported Folio desktop target: '+host+' '+triple);
  }
  return systems[host];
}

export function desktopEnvironment(input=process.env) {
  const env={...input};
  if(!env.CARGO_HOME && spawnSync('cargo',['--version'],{env}).error?.code==='ENOENT'){
    const local=join(root,'.git','local-build');
    if(existsSync(join(local,'cargo','bin',process.platform==='win32'?'cargo.exe':'cargo'))){
      env.CARGO_HOME=join(local,'cargo');
      env.RUSTUP_HOME=join(local,'rustup');
      env.PATH=join(env.CARGO_HOME,'bin')+delimiter+env.PATH;
    }
  }
  return env;
}

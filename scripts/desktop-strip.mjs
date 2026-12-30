import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';

// Only pass staged copies. Cargo's output keeps its symbols for debugging and
// subsequent builds. Sign the staged executable after stripping on macOS.
export function stripDesktop(binary, env = process.env, triple = env.CARGO_BUILD_TARGET || '', platform = process.platform) {
  const file = resolve(binary);
  const run = (tool, flag) => execFileSync(tool, [flag, file], {env, stdio:'inherit'});
  if (platform === 'darwin' && (!triple || triple.endsWith('-apple-darwin'))) {
    run('strip', '-ur');
    return;
  }
  if (triple.endsWith('-msvc')) return;
  const host = /^host: (\S+)/m.exec(execFileSync('rustc', ['-vV'], {env, encoding:'utf8'}))?.[1];
  const target = triple || host;
  if (!target || !/(linux-(gnu|musl)|windows-gnu(llvm)?)$/.test(target)) return;

  // Never run the host strip tool on a foreign target, even if the target
  // tool isn't installed. Both MinGW distributions use the same tool prefix.
  const prefix = target.replace(/-pc-windows-gnu(llvm)?$/, '-w64-mingw32').replace('-unknown-linux-', '-linux-');
  const tools = env.STRIP ? [env.STRIP] : [prefix + '-strip', ...(target === host ? ['strip'] : [])];
  // On linked MinGW executables --strip-unneeded can retain hundreds of
  // megabytes of COFF names. PE imports, exports and unwind records live
  // in the image sections, independently of that static symbol table.
  const flag = target.includes('-windows-') ? '--strip-all' : '--strip-unneeded';
  for (const tool of tools) {
    try {
      run(tool, flag);
      return;
    } catch (e) {
      if (e.code !== 'ENOENT' || env.STRIP) throw e;
    }
  }
  console.warn('No strip tool available for ' + target + ', keeping symbols in ' + file);
}

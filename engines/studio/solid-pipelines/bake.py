"""Bake the two standard studio environments once, using the pinned renderer itself."""
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from textwrap import indent

repo = Path(sys.argv[1]).resolve()
adapter = Path(__file__).resolve().parent
pin = json.loads((adapter.parent / 'sources.json').read_text(encoding='utf-8'))['solid']


def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args]).decode()


def remove(text, literal):
    if text.count(literal) != 1:
        raise ValueError('Review the studio environment adapter: ' + literal)
    return text.replace(literal, '')


if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected Solid revision')
src = repo / 'crates/viewport-gpu/src'
env = src / 'environment.rs'
view = src / 'view.rs'
source = git('show', 'HEAD:' + env.relative_to(repo).as_posix())
if source != env.read_text(encoding='utf-8'):
    raise ValueError('Expected the original studio lighting generator')

# Preserve the upstream constants and light switches in both builds. Keep
# the reference math and all original regression tests in the test build.
math = source[:source.index("/// What the studio's textures hold")]
switches = math[math.index('/// Which studio lights the view.'):math.index('/// The classic studio:')]
constants = re.findall(r'^(?:///.*\n)*(?:pub )?const (?:DFG_SIZE|SPECULAR_LEVELS|SPECULAR_WIDTH|IRRADIANCE_WIDTH): .*?;$', math, re.M)
if len(constants) != 4:
    raise ValueError('Review the studio map dimensions')
reference = remove(math[math.index('use std::f32'):], switches)
for line in constants:
    reference = remove(reference, line)

gpu = source[source.index('/// The prefiltered studio and'):source.index('    /// Hand over the tables')]
gpu = remove(gpu, '    ready: std::sync::Arc<std::sync::Mutex<Option<Tables>>>,\n')
gpu = remove(gpu, '            ready: Default::default(),\n')
layout = source[source.index('    /// The group-0 layout entries'):source.index('#[cfg(test)]')]
tests = source[source.index('#[cfg(test)]'):]
generator = (adapter / 'bake.rs').read_text(encoding='utf-8')
lighting = (adapter / 'lighting.rs').read_text(encoding='utf-8')
imports = '    use super::*;\n'
if tests.count(imports) != 1:
    raise ValueError('Review the studio lighting tests')
tests = tests.replace(imports, imports + indent(reference + generator, '    '))
runtime = ('\n'.join(constants) + '\n' + switches.replace('[`classic_radiance`]', '`classic_radiance`')
           + gpu + '}\n' + lighting + '\nimpl Environment {\n' + layout + tests)
renderer = remove(view.read_text(encoding='utf-8'), '            let studio = jobs.spawn(crate::environment::tables);\n')
renderer = remove(renderer, '            environment.set(studio.join());\n')

# Compile on the build host in the adapter's toolchain. No target binaries
# are executed and the generated data stays in the disposable checkout.
with TemporaryDirectory(prefix='folio-lights-') as tmp:
    host = Path(tmp) / 'bake.rs'
    exe = Path(tmp) / ('bake.exe' if sys.platform == 'win32' else 'bake')
    host.write_text(math + generator, encoding='utf-8')
    subprocess.run(['rustc', '--edition=2024', '-O', '-A', 'dead_code', host, '-o', exe], cwd=adapter, check=True)
    subprocess.run([exe], cwd=tmp, check=True)
    for name in ['folio-studio.bin', 'folio-classic.bin', 'folio-dfg.bin']:
        (src / name).write_bytes((Path(tmp) / name).read_bytes())
env.write_text(runtime, encoding='utf-8')
view.write_text(renderer, encoding='utf-8')

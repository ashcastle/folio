"""Use Effect's own per-device kernel cache for the browser compositor and workers."""
import json
from pathlib import Path
import subprocess
import sys
from textwrap import indent

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter.parent / 'sources.json').read_text(encoding='utf-8'))['effect']


def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args]).decode()


if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected Effect revision')
path = repo / 'crates/gpu/src/context.rs'
source = path.read_text(encoding='utf-8')
if source != git('show', 'HEAD:' + path.relative_to(repo).as_posix()):
    raise ValueError('Expected the unmodified Effect GPU context')


def replace(old, new):
    global source
    if source.count(old) != 1:
        raise ValueError('Review the Effect pipeline adapter: ' + old)
    source = source.replace(old, new)


# Keep native eager compilation and synchronous error handling. On WebGPU,
# every device (including each frame worker) was compiling 17 pipelines at
# launch. Use the same OnceLocks, failure reporting and dispatch lookup as
# the existing effect kernels. Family zero shares its module with the base
# kernels. Keep the additional bind group used by Classic 3D.
base = '    ("kernels", &[], EFFECT_ENTRIES),'
replace(base, base + '''
    #[cfg(target_arch = "wasm32")]
    ("effectcraft sky", &[include_str!("shaders/sky.wgsl")], crate::adv3d::SKY_KERNELS),
    #[cfg(target_arch = "wasm32")]
    ("effectcraft classic3d", &[include_str!("shaders/classic3d.wgsl")], EXT_ENTRIES),''')
replace('matches!(*e, "fxl_point" | "fxc_lumetri")',
        'matches!(*e, "fxl_point" | "fxc_lumetri") || EXT_ENTRIES.contains(e)')

# A browser cannot synchronously wait on wgpu validation scopes. Its existing
# init_resource path creates shaders directly. Defer each module as well.
module = '        let module = kernel_module(&device, "effectcraft kernels", &[])?;'
replace(module, '        #[cfg(not(target_arch = "wasm32"))]\n' + module)
start = source.index("        // The compositor's own kernels are required")
end = source.index('        #[cfg(test)]', start)
eager = source[start:end]
replace(eager, '''        #[cfg(target_arch = "wasm32")]
        let (pipelines, unavailable) = (HashMap::new(), Vec::new());
        #[cfg(not(target_arch = "wasm32"))]
        let (pipelines, unavailable) = {
''' + indent(eager, '    ') + '''            (pipelines, unavailable)
        };
        #[cfg(test)]
        let mut pipelines = pipelines;
''')
replace('        let effect_pipelines =\n', '        let effect_pipelines: EffectPipelines =\n')
start = source.index('        let modules = std::iter::once(')
end = source.index('\n', start)
modules = source[start:end]
replace(modules, '''        #[cfg(target_arch = "wasm32")]
        let effect_pipelines = {
            let mut kernels = effect_pipelines;
            kernels.extend(ENTRIES.iter().map(|e| (*e, (0, std::sync::OnceLock::new()))));
            kernels
        };
        #[cfg(target_arch = "wasm32")]
        let modules = FAMILIES.iter().map(|_| std::sync::OnceLock::new()).collect();
        #[cfg(not(target_arch = "wasm32"))]
''' + modules)
path.write_text(source, encoding='utf-8')

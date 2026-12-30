"""Build Film's browser render passes when a frame first needs them."""
import json
from pathlib import Path
import re
import subprocess
import sys

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter.parent / 'sources.json').read_text(encoding='utf-8'))['film']


def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args]).decode()


if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected Film revision')
path = repo / 'crates/gpu/src/lib.rs'
destination = path.with_name('folio_pipelines.rs')
source = path.read_text(encoding='utf-8')
if destination.exists() or source != git('show', 'HEAD:' + path.relative_to(repo).as_posix()):
    raise ValueError('Expected the unmodified Film GPU compositor')


def replace(old, new, count=1):
    global source
    if source.count(old) != count:
        raise ValueError('Review the Film pipeline adapter: ' + old)
    source = source.replace(old, new)


# These four pipelines have explicit layouts and are only read when binding a
# pass. Preserve native creation under the original initialization error guard.
source, count = re.subn(r'wgpu::RenderPipeline\b', 'folio_pipelines::Pipeline', source)
if count != 4:
    raise ValueError('Review the Film compositor pipeline handles')
replace('device.create_render_pipeline(', 'folio_pipelines::defer(device, ', 4)
replace('mod transition;', '''mod transition;
#[cfg(target_arch = "wasm32")]
mod folio_pipelines;
#[cfg(not(target_arch = "wasm32"))]
mod folio_pipelines {
    pub(super) type Pipeline = wgpu::RenderPipeline;
    pub(super) fn defer(device: &wgpu::Device, descriptor: &wgpu::RenderPipelineDescriptor<'_>) -> Pipeline {
        device.create_render_pipeline(descriptor)
    }
}''')

# This stage derives its layout from the actual pipeline. Construct it as a
# unit so reading the layout cannot force a compile before the first transition.
replace('transition: transition::TransitionStage,',
        'transition: std::sync::OnceLock<transition::TransitionStage>,')
replace('transition: transition::TransitionStage::new(device),',
        '''transition: if cfg!(target_arch = "wasm32") {
                std::sync::OnceLock::new()
            } else {
                std::sync::OnceLock::from(transition::TransitionStage::new(device))
            },''')
replace('self.transition.draw(',
        'self.transition.get_or_init(|| transition::TransitionStage::new(&self.device)).draw(')

# Film accepts an FX stage only when *both* validation scopes resolve on
# their first poll. WebGPU pops asynchronously, so the stage was compiled
# then discarded every time. Check that same contract with an empty scope
# before submitting shaders. Keep the original two checks for sync devices.
begin = 'fn capture_fx_errors(device: &wgpu::Device, build: impl FnOnce() -> fx::FxStage) -> Option<fx::FxStage> {'
replace(begin, begin + '''
    #[cfg(target_arch = "wasm32")]
    if poll_now(device.push_error_scope(wgpu::ErrorFilter::Validation).pop()).is_none() {
        return None;
    }''')
shared = (adapter.parent / 'solid-pipelines/pipeline.rs').read_text(encoding='utf-8')
destination.write_text(shared + '''
fn compile(device: &wgpu::Device, descriptor: RenderPipelineDescriptor<'_>) -> RenderPipeline {
    device.create_render_pipeline(&descriptor)
}
''', encoding='utf-8')
path.write_text(source, encoding='utf-8')

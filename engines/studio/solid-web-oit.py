"""Delay the transparency passes only on the asynchronous browser WebGPU backend."""
import json
from pathlib import Path
import subprocess
import sys

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter / 'sources.json').read_text(encoding='utf-8'))['solid']
if subprocess.check_output(['git', '-C', repo, 'rev-parse', 'HEAD']).decode().strip() != pin['revision']:
    raise ValueError('Unexpected Solid revision')


def replace(source, before, after, count=1):
    if source.count(before) != count:
        raise ValueError('Review Solid WebGPU transparency at ' + before)
    return source.replace(before, after)


view = repo / 'crates/viewport-gpu/src/view'
helpers = view / 'folio_pipelines.rs'
oit = view / 'oit.rs'
source = helpers.read_text(encoding='utf-8')
passes = oit.read_text(encoding='utf-8')
defer = "pub(super) fn defer(device: &wgpu::Device, descriptor: &RenderPipelineDescriptor<'_>) -> Pipeline {"
source = replace(source, defer, defer + """
    defer_with(device, descriptor, compile)
}

/// WebGPU reports validation asynchronously. The original crate::popped
/// polls only once and assumes success on Pending, so no synchronous
/// capability decision can depend on those five browser pipelines.
/// Keep the scopes around their actual creation on the first glass frame.
/// WebGL and native wgpu report errors synchronously. They must still
/// probe all five inside Pipelines::new and can fall back to sorted glass.
pub(super) fn transparency(device: &wgpu::Device, descriptor: &RenderPipelineDescriptor<'_>) -> Pipeline {
    #[cfg(target_arch = "wasm32")]
    if device.adapter_info().backend == wgpu::Backend::BrowserWebGpu {
        return defer_with(device, descriptor, |device, descriptor| {
            let scopes = crate::error_scopes(device);
            let result = compile(device, descriptor);
            let _ = crate::caught(scopes);
            result
        });
    }
    validated(device.create_render_pipeline(descriptor))
}

fn defer_with(
    device: &wgpu::Device,
    descriptor: &RenderPipelineDescriptor<'_>,
    compile: fn(&wgpu::Device, RenderPipelineDescriptor<'_>) -> RenderPipeline,
) -> Pipeline {""")
passes = replace(passes, 'wgpu::RenderPipeline,', 'super::folio_pipelines::Pipeline,', 3)
passes = replace(passes, 'device.create_render_pipeline(&', 'super::folio_pipelines::transparency(device, &', 2)
passes = replace(passes, '''Some(Pipelines {
            built, planned, composite, bgl,
            instanced: super::folio_pipelines::validated(instanced),
            instanced_flat: super::folio_pipelines::validated(instanced_flat),
        })''', 'Some(Pipelines { built, planned, instanced, instanced_flat, composite, bgl })')
helpers.write_text(source, encoding='utf-8')
oit.write_text(passes, encoding='utf-8')

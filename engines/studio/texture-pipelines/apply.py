"""Compile Texture's optional viewport passes only for frames that draw them."""
import json
from pathlib import Path
import re
import subprocess
import sys

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter.parent / 'sources.json').read_text(encoding='utf-8'))['texture']
head = subprocess.check_output(['git', '-C', repo, 'rev-parse', 'HEAD']).decode().strip()
if head != pin['revision']:
    raise ValueError('Unexpected Texture revision')

root = repo / 'crates/render/src'
updates = {}
for name, count in [('renderer.rs', 28), ('renderer/uv_pipelines.rs', 3)]:
    path = root / name
    source = path.read_text(encoding='utf-8')
    prefix = '' if name == 'renderer.rs' else 'super::'
    source, replaced = re.subn(r'wgpu::RenderPipeline\b', prefix + 'folio_pipelines::Pipeline', source)
    if replaced != count:
        raise ValueError('Review the Texture pipeline handles in ' + name)
    if name == 'renderer.rs':
        # Keep the HDR capability probe and the compositor's own compile/cache
        # path intact. Reuse the device-specific cache at the first draw.
        if 'pub fn officer_copy(' not in source:
            raise ValueError('Apply the Texture viewport adapter first')
        for old, new, expected in [
            # The fullscreen helpers also take eager quick-mask and auxiliary
            # pipelines. Dereference deferred ones only when drawing a pass.
            ('    pipe: &folio_pipelines::Pipeline,', '    pipe: &wgpu::RenderPipeline,', 3),
            ('mod uv_pipelines;', 'mod uv_pipelines;\nmod folio_pipelines;', 1),
            ('use crate::cached_pipelines::CachedPipelines as _;\n', '', 1),
            ('device.cached_render_pipeline(', 'folio_pipelines::defer(device, &', 2),
        ]:
            if source.count(old) != expected:
                raise ValueError('Review the Texture pipeline adapter: ' + old)
            source = source.replace(old, new)
    updates[path] = source

destination = root / 'renderer/folio_pipelines.rs'
if destination.exists():
    raise ValueError('Use a fresh copy of the pinned source')
parts = [adapter.parent / 'solid-pipelines/pipeline.rs', adapter / 'texture.rs']
updates[destination] = '\n'.join(path.read_text(encoding='utf-8') for path in parts)
for path, content in updates.items():
    path.write_text(content, encoding='utf-8')

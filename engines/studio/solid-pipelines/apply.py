"""Defer Solid's viewport pipelines to first use, for both native and browser renderers."""
import json
from pathlib import Path
import re
import subprocess
import sys

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter.parent / 'sources.json').read_text(encoding='utf-8'))['solid']


def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args]).decode()


if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected Solid revision')

root = repo / 'crates/viewport-gpu/src'
updates = {}

# Preserve the upstream scene, shader, draw order and specialization choices.
# Carry the lazy handle through the batch filters up to pass.set_pipeline(),
# so empty lists never trigger a shader compile via a premature coercion.
for name, types, constructors in [
    ('view.rs', 81, 10),
    ('view/ao.rs', 6, 2),
    ('view/clouds.rs', 1, 1),
    ('view/edges.rs', 8, 0),
    ('view/indirect.rs', 2, 0),
    ('view/product_highlights.rs', 8, 2),
    ('view/oit.rs', 2, 0),
]:
    path = root / name
    source = path.read_text(encoding='utf-8')
    if source != git('show', 'HEAD:' + path.relative_to(repo).as_posix()):
        raise ValueError('Expected the unmodified viewport source in ' + name)
    prefix = '' if name == 'view.rs' else 'super::'
    if name == 'view.rs':
        if source.count('mod ao;') != 1:
            raise ValueError('Review the viewport module tree')
        source = source.replace('mod ao;', 'mod ao;\nmod folio_pipelines;')
    if name == 'view/oit.rs':
        # Keep all targets under the original validation scopes. Only wrap
        # the two shared instanced handles *after* the capability check.
        source, count = re.subn(r'(pub instanced(?:_flat)?: )wgpu::RenderPipeline\b', r'\1super::folio_pipelines::Pipeline', source)
        needle = 'Some(Pipelines { built, planned, instanced, instanced_flat, composite, bgl })'
        if source.count(needle) != 1:
            raise ValueError('Review transparency support detection')
        source = source.replace(needle, '''Some(Pipelines {
            built, planned, composite, bgl,
            instanced: super::folio_pipelines::validated(instanced),
            instanced_flat: super::folio_pipelines::validated(instanced_flat),
        })''')
        created = 0
    else:
        source, count = re.subn(r'wgpu::RenderPipeline\b', prefix+'folio_pipelines::Pipeline', source)
        source, created = re.subn(r'device\.create_render_pipeline\(', prefix+'folio_pipelines::defer(device, ', source)
    if count != types or created != constructors:
        raise ValueError('Review the Solid pipeline adapter in ' + name)
    updates[path] = source

destination = root / 'view/folio_pipelines.rs'
if destination.exists():
    raise ValueError('Use a fresh copy of the pinned source')
updates[destination] = '\n'.join((adapter / part).read_text(encoding='utf-8') for part in ['pipeline.rs', 'solid.rs'])
for path, content in updates.items():
    path.write_text(content, encoding='utf-8')

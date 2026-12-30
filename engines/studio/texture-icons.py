"""Use catalog names for Texture's icon-only shelf buttons."""
import json
from pathlib import Path
import subprocess
import sys

repo = Path(sys.argv[1])
adapter = Path(__file__).parent
pin = json.loads((adapter / 'sources.json').read_text(encoding='utf-8'))['texture']


def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args]).decode()


if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected Texture revision')

# IconId looks up a named SVG. Passing a private-use font character silently
# leaves an empty button. Cover the collapsed filter and the wide row too.
icons = {
    'shelf_toolbar.rs': {
        'BOOKMARKS_SIMPLE': 'bookmark', 'TREE_STRUCTURE': 'network', 'PLUS': 'plus',
        'FOLDER': 'folder', 'X_CIRCLE': 'x_circle', 'ARROWS_CLOCKWISE': 'refresh',
    },
    'shelf_tabs.rs': {'FUNNEL_SIMPLE': 'funnel', 'TEXT_AA': 'text'},
    'shelf.rs': {
        'SPHERE': 'sphere', 'STACK': 'layers', 'CIRCLE_HALF': 'layer_mask',
        'FUNNEL': 'funnel', 'PAINT_BRUSH_BROAD': 'brush', 'SHAPES': 'checkerboard',
        'IMAGE': 'image', 'SUN_HORIZON': 'sun',
    },
}
updates = {}
for name, names in icons.items():
    path = repo / 'crates/ui-egui/src' / name
    source = path.read_text(encoding='utf-8')
    if source != git('show', 'HEAD:' + path.relative_to(repo).as_posix()):
        raise ValueError('Expected the unmodified Texture shelf in ' + name)
    prefix = 'egui_phosphor::regular::' if name == 'shelf_tabs.rs' else 'ic::'
    source = source.replace('use egui_phosphor::regular as ic;\n', '')
    for key, icon in names.items():
        old = prefix + key
        if source.count(old) != 1:
            raise ValueError('Review the Texture shelf icon ' + key)
        source = source.replace(old, '"' + icon + '"')
    updates[path] = source

for path, source in updates.items():
    path.write_text(source, encoding='utf-8')

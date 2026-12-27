"""Add Folio's Korean Deck strings through the editor's translation API."""
from pathlib import Path
from subprocess import check_output
import json
import sys
from frame.labels import augment_tsv, catalog

here = Path(__file__).resolve().parent
repo = Path(sys.argv[1]).resolve()
pin = json.loads((here / 'sources.json').read_text())['deck']
lang = repo.parent / 'lang-deck'
for path, key in [(repo, 'revision'), (lang, 'translations')]:
    if check_output(['git', '-C', path, 'rev-parse', 'HEAD']).decode().strip() != pin[key]:
        raise ValueError("Unexpected Deck source revision")
folder = lang / 'locales/ko'
target = folder / 'deckcraft.tsv'
if not (folder / 'common.tsv').is_file() or target.exists():
    raise ValueError("Review upstream Korean catalogs before updating Deck")
target.write_text("# Folio Korean interface strings\n", encoding='utf-8')
augment_tsv(target, catalog('deck'))

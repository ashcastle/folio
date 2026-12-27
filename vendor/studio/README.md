# Folio Studio

A source checkout builds the document editors without any `.ofw` files.
For all 17 creative engines, import the matching archive from the project root
with `npm run studio:install -- /path/to/Folio-Studio.zip` before building.
The importer verifies each pack against [the manifest](../studio.json).
Keep all 17 files together when building the full app. A partial set is rejected.

[Build from pinned upstream sources](../../engines/studio/README.md) · [Notices](../../public/studio/NOTICE.txt)

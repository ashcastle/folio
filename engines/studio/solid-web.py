"""Adapt fonts, storage prompts and assembly tracing for the embedded 3D editor."""
import json
from pathlib import Path
from subprocess import check_output
import sys

repo = Path(sys.argv[1])
pin = json.loads(Path(__file__).with_name('sources.json').read_text())['solid']
def git(*args):
    return check_output(['git', '-C', repo, *args]).decode()
if git('rev-parse', 'HEAD').strip() != pin['revision']:
    raise ValueError('Unexpected solid source')
files = {}
def replace(path, old, new):
    source = files.get(path, (repo / path).read_text())
    if path not in files and not path.endswith('/main.rs') and source != git('show', 'HEAD:' + path):
        raise ValueError('Use a clean copy of ' + path)
    if source.count(old) != 1:
        raise ValueError('Review the SolidCraft integration in ' + path)
    files[path] = source.replace(old, new)

web = 'apps/solidcraft-web/src/'
ui = 'crates/ui-egui/src/fonts.rs'
# Reuse the same Arc across weight families and language resets. The Japanese
# face can't supply Hangul, nor does our compact Korean face cover Japanese.
loader = '        eframe::WebLogger::init(log::LevelFilter::Info).ok();'
replace(web + 'main.rs', loader, '''        if let Ok(data) = js_sys::Reflect::get(&js_sys::global(), &"officerFont".into())
            && data.is_instance_of::<js_sys::Uint8Array>() {
            solidcraft_ui_egui::fonts::officer_font(data.unchecked_into::<js_sys::Uint8Array>().to_vec());
        }
''' + loader)
replace(ui, '    with_symbol_fallback(fonts)\n}', '''    #[cfg(target_arch = "wasm32")]
    if let Some(hangul) = OFFICER_FONT.get() {
        fonts.font_data.insert("folio-kr".to_owned(), hangul.clone());
        for family in all_families() {
            fonts.families.entry(family).or_default().push("folio-kr".to_owned());
        }
    }
    with_symbol_fallback(fonts)
}
#[cfg(target_arch = "wasm32")]
static OFFICER_FONT: std::sync::OnceLock<Arc<egui::FontData>> = std::sync::OnceLock::new();
#[cfg(target_arch = "wasm32")]
pub fn officer_font(data: Vec<u8>) {
    if ttf_parser::Face::parse(&data, 0).is_ok() {
        let _ = OFFICER_FONT.set(Arc::new(egui::FontData::from_owned(data)));
    }
}''')
# The host intercepts explicit saves and stores recovery copies in IndexedDB.
# The upstream OPFS alert describes the standalone browser, not this app.
replace(web + 'files.rs', '''                if local_only() {
                    files.say("This page can't use the browser's file storage (it needs https or localhost): designs are kept in local storage, a few MB at most.", false);
                }
''', '')

# Traverse dependent joints once. Preserve the upstream driver selection,
# contact-mode shortcut, parent ordering and bounded assembly input.
motion_src = "crates/engine/src/cmd/motion_trace.rs"
motion = (repo / motion_src).read_text()
start = motion.index("    // The grounded placements", motion.index("pub(super) fn graph("))
seeds = motion.index("    let mut occurrences:", start)
visit = motion.index("    loop {", seeds)
end = motion.index("    (occurrences, ids)", visit)
adapter = Path(__file__).with_name("solid-trace.rs")
replace(motion_src, motion, motion[:start] + motion[seeds:visit] + """    folio_trace::expand(
        s.doc.occurrences.iter().map(|o| (o.id, o.component, o.parent, o.grounded)),
        a.joints.iter().take(joints::MAX_JOINTS).map(|j| (j.id, j.a.occurrence, j.b.occurrence, j.suppressed)),
        a.links.iter().take(joints::MAX_JOINTS).map(|link| (link.a, link.b)),
        &mut occurrences, &mut ids,
    );
""" + motion[end:] + "\nmod folio_trace {\n" + adapter.read_text() + "\n}\n")

for path, source in files.items():
    (repo / path).write_text(source)

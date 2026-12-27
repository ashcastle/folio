"""Select the Folio UI language before creating a WebAssembly editor.

Each sandboxed frame has its own module and locale. This flag is independent
of the document language, formatting locale, file names and CJK font data.
"""
import json
from pathlib import Path
import re


def install(repo, engine, replace, root=None):
    ui = root or repo / "crates/ui-egui/src"
    base = repo / "apps" / (engine + "craft-web") / "src"
    entry = base / "web.rs"
    crate = engine + "craft_ui_egui"
    lib = ui / "lib.rs"
    start = "pub fn start() {"
    if engine == "ani":
        lib, entry, crate = ui / "main.rs", ui / "web.rs", "crate"
    if engine in {"cad", "pdf"}:
        entry = base / "main.rs"
    if engine == "pdf":
        start = 'fn main() {\n    use std::sync::Arc;'
    if engine == "film":
        entry = base / "lib.rs"
        start = "pub async fn start(canvas_id: String, asset_base: Option<String>) -> Result<(), JsValue> {"
    if engine == "effect":
        entry = base / "lib.rs"
        start = "pub fn officer_load_font(bytes:Vec<u8>)->bool {"
    if engine == "light":
        start = "pub fn start(chinese_font: Vec<u8>) {"

    replace(entry, start, start + '''
    let folio_en = js_sys::Reflect::get(&js_sys::global(), &"folioLanguage".into())
        .ok().and_then(|v| v.as_string()).as_deref() == Some("en");
    ''' + crate + '''::FOLIO_ENGLISH.store(folio_en, std::sync::atomic::Ordering::Relaxed);''')
    with lib.open("a") as output:
        output.write('''
#[doc(hidden)]
pub static FOLIO_ENGLISH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn folio_english() -> bool { FOLIO_ENGLISH.load(std::sync::atomic::Ordering::Relaxed) }
pub fn folio_locale() -> &'static str { if folio_english() { "en" } else { "ko" } }
''')

    if engine in {"word", "deck", "pdf"}:
        replace(ui / "i18n.rs", 'Lang::from_code(pref).or_else(||Lang::from_code("ko"))',
                'Lang::from_code(pref).or_else(||Lang::from_code(crate::folio_locale()))')



def apply_captions(ui, engine):
    # Only target exact source literals. Never replace the localized result,
    # since e.g. "Description" and "Description:" can have the same label.
    lib = ui / "lib.rs"
    # The two format! variants must stay literals with the same arguments.
    catalog = Path(__file__).with_name("captions") / (engine + ".json")
    if not catalog.exists():
        return
    use_macro = False
    for relative, entries in json.loads(catalog.read_text()).items():
        path = ui / relative
        if not path.resolve().is_relative_to(ui.resolve()) or path.suffix != ".rs":
            raise ValueError("Invalid widget file")
        text = path.read_text()
        for prefix, original, translated, count in entries:
            def fields(s):
                return sorted(re.findall(r"\{[^{}]*}",s))
            if not prefix or not translated or count < 1 or fields(original) != fields(translated):
                raise ValueError(f"Review {relative} caption {original!r}")
            before = prefix + json.dumps(original, ensure_ascii=False)
            # Use Folio's own label in place of upstream product names.
            original = re.sub(engine + r"craft\b", "Folio", original, flags=re.I)
            en, ko = (json.dumps(value, ensure_ascii=False) for value in (original, translated))
            if text.count(before) != count:
                raise ValueError(f"Review {engine}/{relative} widget {original!r}")
            if prefix.rstrip().endswith("format!("):
                use_macro = True
                after = prefix.rstrip()[:-len("format!(")] + "crate::folio_format!(" + en + ", " + ko
            else:
                after = prefix + "if crate::folio_english() { " + en + " } else { " + ko + " }"
            text = text.replace(before, after)
        path.write_text(text)
    if use_macro:
        with lib.open("a") as output:
            output.write('''
#[doc(hidden)]
#[macro_export]
macro_rules! folio_format {
    ($en:literal, $ko:literal $($tail:tt)*) => {{
        if $crate::folio_english() { format!($en $($tail)*) }
        else { format!($ko $($tail)*) }
    }}
}
''')

